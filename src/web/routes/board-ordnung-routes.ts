/**
 * @fileoverview Folders and order in the project tree: the write paths (vertrag-ordner.md §4, §5, §10–§13).
 *
 *   POST /api/board/projekt/:projekt/ordnung/ordner                 {name, eltern, index?}   → {key}
 *   POST /api/board/projekt/:projekt/ordnung/ordner/:key/name       {name}
 *   POST /api/board/projekt/:projekt/ordnung/platz                  {knoten[], heimat, index?}
 *   POST /api/board/projekt/:projekt/ordnung/folge                  {eltern, knoten, index}
 *   POST /api/board/projekt/:projekt/ordnung/ablage                 {knoten, ordner, index?} → {ablage}
 *   POST /api/board/projekt/:projekt/ordnung/ablage/:id             {ordner, index?}
 *   POST /api/board/projekt/:projekt/ordnung/ablage/:id/entfernen
 *   POST /api/board/projekt/:projekt/ordnung/ordner/:key/bestaetigen {tief?}
 *   POST /api/board/projekt/:projekt/ordnung/ordner/:key/ablehnen
 *   POST /api/board/projekt/:projekt/ordnung/ordner/:key/aufloesen
 *   POST /api/board/projekt/:projekt/ordnung/ordner/:key/wieder
 *   GET  /api/board/projekt/:projekt/ordnung/verlauf?knoten=&limit=&vor=
 *
 * Every write accepts `rueck` (the line it takes back, Strg+Z) and `gruppe`, and answers the ids of
 * the lines it wrote (`zeilen`). Rights: Joe (the board
 * UI's click) and the coordinator anywhere; a lead where every area touched is its own (the
 * order area of a node is its root in the tree without folders, W2); folders above the areas and
 * the pseudo roots only Joe and the coordinator; any other session 403 (W3b, no pre-sort session in
 * v1). Dissolving: Joe, the lead, and whoever made the empty folder (K1).
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort } from '../ports/index.js';
import type { BoardProject } from '../../board/board-projects.js';
import type { Baum, BaumKnoten } from '../../board/board-baum.js';
import {
  FOLGE_ELTERN_RE,
  GRUPPE_MAX,
  MAX_FOLGE,
  MAX_ORDNER,
  MAX_ORDNER_TIEFE,
  MAX_ORDNUNG_BYTES,
  MAX_PLATZ_KNOTEN,
  ORDNUNG_KNOTEN_RE,
  normOrdnerName,
  ordnerKey,
  ordnerSlug,
  type Ordnung,
  type OrdnungStore,
  type OrdnungZeile,
} from '../../board/board-ordnung.js';
import type { BoardAutor, PunktKlick, Rolle } from '../../board/board-punkte.js';
import { BoardRateLimiter } from '../../board/board-store.js';
import { BOARD_UPDATED_EVENT, storeError } from './board-routes.js';

type Wer = { joe: true } | { session: string; autor: BoardAutor };

export interface OrdnungRouteDeps {
  ordnung: OrdnungStore;
  projectOf: (projekt: string) => BoardProject | null;
  wer: (req: FastifyRequest) => Wer | null;
  /** The role for these areas; an area null (above the areas, no area) leaves a lead a plain agent. */
  rolleIn: (p: BoardProject, w: Wer, bereiche: (string | null | undefined)[]) => Rolle;
  /** A session's budget step (shared with its other board writes). */
  takeSession: (session: string) => boolean;
  /** Joe's own budget for the order, per way (review O1 W2); default 300 per 10 minutes. */
  limiter?: BoardRateLimiter;
  klick: (req: FastifyRequest) => PunktKlick;
  /** The tree; with `ordnung` as it shows, without as the tree puts every node by default. */
  baum: (p: BoardProject, ordnung?: Ordnung) => Promise<Baum | null>;
}

/** Where every node of the tree stands (main nodes only: a card's reference copy has the same id). */
interface Lage {
  /** Default tree: root key and parent id ('wurzel' for a root) per node. */
  root: Map<string, string>;
  parent: Map<string, string>;
  /** The tree as shown: the children of every node (and 'wurzel'), in order. */
  kinder: Map<string, string[]>;
  /** The tree as shown: how many rows lie in each node (groups of finished cards included). */
  inhalt: Map<string, number>;
  roots: Set<string>;
  o: Ordnung;
  /** The tree as shown: the parent of every node (made on first use). */
  oben?: Map<string, string>;
}

const GRUPPE_RE = /^[A-Za-z0-9_-]{1,40}$/;

class Fehler extends Error {
  constructor(
    readonly code: number,
    msg: string
  ) {
    super(msg);
  }
}
const nein = (code: number, msg: string): never => {
  throw new Fehler(code, msg);
};

/** The children as a list can name them: no reference copies, no ↗ rows of points, no groups. */
const listbar = (k: BaumKnoten): boolean =>
  !(k.art === 'karte' && !k.haupt) && k.art !== 'gruppe' && !k.id.startsWith('heim:');

export function registerBoardOrdnungRoutes(app: FastifyInstance, ctx: EventPort, deps: OrdnungRouteDeps): void {
  const base = '/api/board/projekt/:projekt/ordnung';
  const limiter = deps.limiter ?? new BoardRateLimiter(300, 10 * 60_000);
  /** Joe sorts in long runs: an own budget per way, his first Strg+Z of a step free; a session pays as for every write. */
  const budget = (req: FastifyRequest, w: Wer, rueck: boolean): boolean =>
    'joe' in w
      ? rueck || limiter.take(`ordnung:browser-ui:${deps.klick(req).weg ?? 'lokal'}`)
      : deps.takeSession(w.session);
  /** One write at a time per project: check and append see the same state (review O1 K1). */
  const kette = new Map<string, Promise<unknown>>();
  const nacheinander = <T>(projekt: string, fn: () => Promise<T>): Promise<T> => {
    const jetzt = (kette.get(projekt) ?? Promise.resolve()).then(fn, fn);
    kette.set(
      projekt,
      jetzt.catch(() => undefined)
    );
    return jetzt;
  };

  const lageVon = async (p: BoardProject): Promise<Lage> => {
    const o = deps.ordnung.ordnung(p.key);
    const [roh, gezeigt] = await Promise.all([deps.baum(p), deps.baum(p, o)]);
    if (!roh || !gezeigt) return nein(404, 'no such project');
    const root = new Map<string, string>();
    const parent = new Map<string, string>();
    const walk = (k: BaumKnoten, par: string, r: string) => {
      if (k.art === 'karte' && !k.haupt) return;
      if (!root.has(k.id)) {
        root.set(k.id, r);
        parent.set(k.id, par);
      }
      for (const c of k.kinder) walk(c, k.id, r);
    };
    for (const w of roh.wurzeln) walk(w, 'wurzel', w.id.slice('bereich:'.length));
    const kinder = new Map<string, string[]>([['wurzel', gezeigt.wurzeln.filter(listbar).map((k) => k.id)]]);
    const inhalt = new Map<string, number>();
    const kids = (k: BaumKnoten) => {
      if (k.art === 'karte' && !k.haupt) return;
      if (!inhalt.has(k.id)) inhalt.set(k.id, k.kinder.filter((c) => !c.id.startsWith('heim:')).length);
      if (!kinder.has(k.id))
        kinder.set(
          k.id,
          k.kinder.filter(listbar).map((c) => c.id)
        );
      for (const c of k.kinder) kids(c);
    };
    for (const w of gezeigt.wurzeln) kids(w);
    return { root, parent, kinder, inhalt, roots: new Set(roh.wurzeln.map((w) => w.id)), o };
  };

  /** Whether an ancestor of `id` in the tree as shown is in `ids`. */
  const vorfahrIn = (l: Lage, id: string, ids: Set<string>): boolean => {
    if (!l.oben) {
      l.oben = new Map();
      for (const [par, ks] of l.kinder) for (const k of ks) if (!l.oben.has(k)) l.oben.set(k, par);
    }
    const seen = new Set<string>();
    for (let p = l.oben.get(id); p && p !== 'wurzel' && !seen.has(p); p = l.oben.get(p)) {
      if (ids.has(p)) return true;
      seen.add(p);
    }
    return false;
  };

  /** A standing folder, else 404/409. */
  const ordnerVon = (l: Lage, ref: string) => {
    const f = l.o.ordner.get(ordnerKey(ref) ?? ref);
    if (!f) return nein(404, `Ordner ${ref} gibt es nicht`);
    if (f.weg) return nein(409, `Ordner ${f.name} ist aufgelöst oder abgelehnt`);
    return f;
  };

  /**
   * The order area of a node (W2): a folder's own area, null for an area (it can only go into a folder
   * above the areas), else its root in the default tree. A node the tree does not know: 404.
   */
  const bereichVon = (l: Lage, ref: string): string | null => {
    if (ref.startsWith('ordner:')) return ordnerVon(l, ref).bereich;
    if (ref.startsWith('bereich:')) {
      if (!l.roots.has(ref)) return nein(404, `${ref} gibt es im Baum nicht`);
      return null;
    }
    const r = l.root.get(ref);
    if (r === undefined) return nein(404, `${ref} gibt es im Baum nicht`);
    return r;
  };

  /** The folder chain above a folder (its parent first), as it stands. */
  const tiefeVon = (l: Lage, key: string): number => {
    let n = 1;
    const seen = new Set([key]);
    for (let e = l.o.ordner.get(key)?.eltern ?? null; e && ordnerKey(e); ) {
      const k = ordnerKey(e)!;
      if (seen.has(k)) break;
      seen.add(k);
      n++;
      e = l.o.ordner.get(k)?.eltern ?? null;
    }
    return n;
  };
  /** Height of a folder's subtree of folders (1 for a folder without sub-folders). */
  const hoeheVon = (l: Lage, key: string, seen = new Set<string>()): number => {
    if (seen.has(key)) return 0;
    seen.add(key);
    let h = 0;
    for (const f of l.o.ordner.values())
      if (!f.weg && f.eltern === `ordner:${key}`) h = Math.max(h, hoeheVon(l, f.key, seen));
    return h + 1;
  };
  const unter = (l: Lage, key: string): Set<string> => {
    const out = new Set([key]);
    let more = true;
    while (more) {
      more = false;
      for (const f of l.o.ordner.values())
        if (!f.weg && f.eltern && out.has(ordnerKey(f.eltern) ?? '') && !out.has(f.key)) {
          out.add(f.key);
          more = true;
        }
    }
    return out;
  };

  /** Joe and the coordinator, or a lead of every area named (null: none may but those two). */
  const darf = (p: BoardProject, w: Wer, bereiche: (string | null)[], was: string): Rolle => {
    const r = deps.rolleIn(p, w, bereiche);
    if (r === 'agent') nein(403, `${was}: Joe, der Koordinator und die Leitung des Bereichs`);
    return r;
  };

  /** A list with `ids` taken out and put at `index` (clamped) of the parent's shown children. */
  const neueFolge = (l: Lage, eltern: string, ids: string[], index: unknown): string[] => {
    const rest = (l.kinder.get(eltern) ?? []).filter((k) => !ids.includes(k));
    const i =
      typeof index === 'number' && Number.isInteger(index) ? Math.max(0, Math.min(index, rest.length)) : rest.length;
    const out = [...rest.slice(0, i), ...ids, ...rest.slice(i)];
    if (out.length > MAX_FOLGE) nein(409, `höchstens ${MAX_FOLGE} Einträge je Ebene`);
    return out;
  };

  /** The refs a line touches (for `rueck` and the trail of a node). */
  const beruehrt = (z: OrdnungZeile): string[] => {
    switch (z.t) {
      case 'ordner':
        return [`ordner:${z.key}`, ...(z.eltern ? [z.eltern] : [])];
      case 'platz':
        return [...z.knoten, ...(z.heimat ? [z.heimat] : [])];
      case 'folge':
        return [z.eltern, ...(z.knoten ? [z.knoten] : [])];
      case 'ablage':
        return [z.knoten, z.ordner, `ablage:${z.ablage}`];
      default:
        return [`ordner:${z.key}`];
    }
  };

  type Neu = {
    [K in OrdnungZeile['t']]: Omit<Extract<OrdnungZeile, { t: K }>, 'v' | 'id' | 'ts' | 'autor' | 'klick'>;
  }[OrdnungZeile['t']];

  /** Shared frame of every write: project, writer, size, budget, `rueck`/`gruppe`, append, broadcast. */
  const schreib = (
    pfad: string,
    tu: (a: { p: BoardProject; w: Wer; l: Lage; body: Record<string, unknown>; params: Record<string, string> }) => {
      zeilen: Neu[];
      data?: Record<string, unknown>;
    }
  ) =>
    app.post(`${base}${pfad}`, async (req: FastifyRequest, reply: FastifyReply) => {
      const params = (req.params ?? {}) as Record<string, string>;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const fail = (code: number, msg: string) => {
        reply.code(code);
        const e =
          code === 403
            ? ApiErrorCode.FORBIDDEN
            : code === 404
              ? ApiErrorCode.NOT_FOUND
              : code === 409
                ? ApiErrorCode.CONFLICT
                : code === 429
                  ? ApiErrorCode.RATE_LIMITED
                  : code === 507
                    ? ApiErrorCode.OPERATION_FAILED
                    : ApiErrorCode.INVALID_INPUT;
        return createErrorResponse(e, msg);
      };
      const p = deps.projectOf(params.projekt ?? '');
      if (!p) return fail(404, 'no such project');
      const w = deps.wer(req);
      if (!w) return fail(403, 'Ordnung schreiben Joe aus dem Board und Sessions mit Rolle');
      if (body.gruppe !== undefined && (typeof body.gruppe !== 'string' || !GRUPPE_RE.test(body.gruppe)))
        return fail(400, `gruppe: 1 bis ${GRUPPE_MAX} Zeichen aus A-Z a-z 0-9 _ -`);
      if (body.rueck !== undefined && typeof body.rueck !== 'string') return fail(400, 'rueck: die id einer Zeile');
      if (deps.ordnung.bytes(p.key) >= MAX_ORDNUNG_BYTES)
        return fail(507, 'ordnung.jsonl ist voll (20 MB), sie wird erst verdichtet');
      try {
        return await nacheinander(p.key, async () => {
          const l = await lageVon(p);
          const r = tu({ p, w, l, body, params });
          let frei = false;
          if (typeof body.rueck === 'string') {
            const alle = deps.ordnung.zeilen(p.key);
            const ziel = alle.find((z) => z.id === body.rueck);
            const mein = new Set(r.zeilen.flatMap((z) => beruehrt(z as OrdnungZeile)));
            if (!ziel || !beruehrt(ziel).some((x) => mein.has(x)))
              return fail(400, 'rueck: keine Zeile mit demselben Knoten');
            // Free only for taking back one's own step once (review O1 K5); anything else pays.
            const eigen =
              'joe' in w
                ? ziel.autor === null && ziel.klick?.quelle === 'browser-ui'
                : ziel.autor?.session === w.session;
            frei = eigen && !alle.some((z) => z.rueck === ziel.id);
          }
          if (!budget(req, w, frei)) return fail(429, 'Zu viele Schreibzugriffe, bitte kurz warten.');
          const ts = new Date().toISOString();
          const autor = 'joe' in w ? null : w.autor;
          const gruppe = typeof body.gruppe === 'string' ? body.gruppe : r.zeilen.length > 1 ? randomUUID() : undefined;
          const ids: string[] = [];
          for (const z of r.zeilen)
            deps.ordnung.append(p.key, {
              v: 1,
              id: ids[ids.push(randomUUID()) - 1],
              ts,
              autor,
              ...('joe' in w ? { klick: deps.klick(req) } : {}),
              ...(typeof body.rueck === 'string' ? { rueck: body.rueck } : {}),
              ...(gruppe ? { gruppe } : {}),
              ...z,
            } as OrdnungZeile);
          ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, ordnung: true });
          // The ids of the lines written: the client's Strg+Z names the first as `rueck`.
          return { success: true, data: { ...(r.data ?? {}), zeilen: ids } };
        });
      } catch (err) {
        if (err instanceof Fehler) return fail(err.code, err.message);
        return storeError(err, reply);
      }
    });

  const nameFrei = (l: Lage, eltern: string | null, name: string, ausser?: string) => {
    const n = name.toLowerCase();
    for (const f of l.o.ordner.values())
      if (!f.weg && f.key !== ausser && f.eltern === eltern && f.name.toLowerCase() === n)
        nein(409, `Unter diesem Elternknoten gibt es schon den Ordner „${f.name}“`);
  };
  const nameAus = (raw: unknown): string => {
    const n = normOrdnerName(raw);
    return typeof n === 'string' ? n : nein(400, n.error);
  };

  schreib('/ordner', ({ p, w, l, body }) => {
    const name = nameAus(body.name);
    const eltern = body.eltern === null || body.eltern === undefined ? null : body.eltern;
    if (eltern !== null && (typeof eltern !== 'string' || !/^(bereich|ordner):/.test(eltern)))
      nein(400, 'eltern: null (ganz oben), bereich:<key> oder ordner:<key>');
    const e = eltern as string | null;
    let bereich: string | null;
    if (e === null) bereich = null;
    else if (e.startsWith('bereich:')) {
      if (!l.roots.has(e)) nein(404, `${e} gibt es im Baum nicht`);
      bereich = e.slice(8);
    } else {
      bereich = ordnerVon(l, e).bereich;
      if (tiefeVon(l, ordnerKey(e)!) + 1 > MAX_ORDNER_TIEFE)
        nein(409, `höchstens ${MAX_ORDNER_TIEFE} Ordner übereinander`);
    }
    if (l.o.ordner.size >= MAX_ORDNER) nein(409, `höchstens ${MAX_ORDNER} Ordner je Projekt`);
    darf(p, w, [bereich], 'Ordner anlegen');
    nameFrei(l, e, name);
    const key = ordnerSlug(name, (k) => l.o.ordner.has(k));
    const zeilen: Neu[] = [{ t: 'ordner', key, name, eltern: e, vorschlag: false }];
    if (body.index !== undefined) {
      const von = e ?? 'wurzel';
      zeilen.push({
        t: 'folge',
        eltern: von,
        knoten: `ordner:${key}`,
        folge: neueFolge(l, von, [`ordner:${key}`], body.index),
      });
    }
    return { zeilen, data: { key } };
  });

  schreib('/ordner/:key/name', ({ p, w, l, body, params }) => {
    const f = ordnerVon(l, params.key ?? '');
    const name = nameAus(body.name);
    darf(p, w, [f.bereich], 'Ordner umbenennen');
    nameFrei(l, f.eltern, name, f.key);
    return { zeilen: [{ t: 'name', key: f.key, name }] };
  });

  schreib('/platz', ({ p, w, l, body }) => {
    const knoten = body.knoten;
    if (!Array.isArray(knoten) || !knoten.length || knoten.length > MAX_PLATZ_KNOTEN)
      nein(400, `knoten: 1 bis ${MAX_PLATZ_KNOTEN} Knoten`);
    const ks = knoten as unknown[];
    if (!ks.every((k): k is string => typeof k === 'string' && ORDNUNG_KNOTEN_RE.test(k)))
      nein(400, 'knoten: punkt:, karte:<uuid>, bereich: oder ordner:');
    const ids = ks as string[];
    if (new Set(ids).size !== ids.length) nein(400, 'knoten: jeder nur einmal');
    // Review O2 W1: a node goes with its ancestor, never on its own beside it.
    const vorfahr = ids.find((k) => vorfahrIn(l, k, new Set(ids)));
    if (vorfahr) nein(409, `${vorfahr}: liegt in einem anderen Knoten der Liste (nur den obersten legen)`);
    const bereiche = ids.map((k) => bereichVon(l, k));
    // W1: a home is null or a folder; the own root becomes null; anything else is refused.
    let heimat: string | null;
    if (body.heimat === null) heimat = null;
    else if (typeof body.heimat === 'string' && body.heimat.startsWith('bereich:')) {
      const b = body.heimat.slice(8);
      if (!ids.every((k, i) => !k.startsWith('bereich:') && bereiche[i] === b))
        nein(409, 'Heimat: nur ein Ordner oder der eigene Bereich');
      heimat = null;
    } else if (typeof body.heimat === 'string' && body.heimat.startsWith('ordner:')) heimat = body.heimat;
    else return nein(409, 'Heimat: nur ein Ordner oder der eigene Bereich (nie unter einen Punkt)');
    const zielBereich = heimat ? ordnerVon(l, heimat).bereich : undefined;
    ids.forEach((k, i) => {
      if (heimat === null) return;
      if (bereiche[i] !== zielBereich)
        nein(
          409,
          k.startsWith('bereich:')
            ? 'Ein Bereich liegt nur in einem Ordner ganz oben'
            : `${k}: der Ordner liegt in einem anderen Bereich`
        );
      const ok = ordnerKey(k);
      if (ok) {
        if (unter(l, ok).has(ordnerKey(heimat)!)) nein(409, 'Ein Ordner kann nicht in sich selbst liegen');
        if (tiefeVon(l, ordnerKey(heimat)!) + hoeheVon(l, ok) > MAX_ORDNER_TIEFE)
          nein(409, `höchstens ${MAX_ORDNER_TIEFE} Ordner übereinander`);
      }
    });
    darf(p, w, [...bereiche, ...(heimat ? [zielBereich ?? null] : [])], 'Knoten legen');
    // The list of the target: the home, or the default parent all share (else no list).
    const standard = (k: string) => {
      const f = ordnerKey(k) ? l.o.ordner.get(ordnerKey(k)!) : undefined;
      if (f) return f.bereich ? `bereich:${f.bereich}` : 'wurzel';
      return l.parent.get(k) ?? 'wurzel';
    };
    // Back to the default place without an index: the old list still knows the place (review O2 K1).
    const folgeVon =
      heimat ?? (body.index === undefined ? null : new Set(ids.map(standard)).size === 1 ? standard(ids[0]) : null);
    const folge = folgeVon ? neueFolge(l, folgeVon, ids, body.index) : [];
    return { zeilen: [{ t: 'platz', knoten: ids, heimat, folgeVon, folge }] };
  });

  schreib('/folge', ({ p, w, l, body }) => {
    const eltern = body.eltern;
    if (typeof eltern !== 'string' || !FOLGE_ELTERN_RE.test(eltern))
      nein(400, 'eltern: wurzel, punkt:, bereich: oder ordner:');
    const e = eltern as string;
    const kinder = l.kinder.get(e);
    if (!kinder) nein(404, `${e} gibt es im Baum nicht`);
    if (typeof body.knoten !== 'string' || !kinder!.includes(body.knoten))
      nein(409, 'knoten: kein Kind dieses Elternknotens');
    // W3d: a point's children are sorted by the lead of the point's area.
    const bereich = e === 'wurzel' ? null : bereichVon(l, e);
    darf(p, w, [e.startsWith('bereich:') ? e.slice(8) : bereich], 'Sortieren');
    const knoten = body.knoten as string;
    return { zeilen: [{ t: 'folge', eltern: e, knoten, folge: neueFolge(l, e, [knoten], body.index) }] };
  });

  const ablageVon = (l: Lage, id: string) => {
    const a = l.o.ablagen.get(id);
    return a ?? nein(404, `Verknüpfung ${id} gibt es nicht`);
  };
  const ablageFrei = (l: Lage, knoten: string, ordner: string) => {
    if (l.o.heimat.get(knoten)?.heimat === ordner) nein(409, 'Der Knoten liegt dort schon (Heimat)');
    if (ordnerKey(knoten) && l.o.ordner.get(ordnerKey(knoten)!)?.eltern === ordner)
      nein(409, 'Der Ordner liegt dort schon');
    if (knoten === ordner) nein(409, 'Ein Ordner kann nicht in sich selbst liegen');
    for (const a of l.o.ablagen.values())
      if (a.knoten === knoten && a.ordner === ordner) nein(409, 'Die Verknüpfung gibt es schon');
  };

  schreib('/ablage', ({ p, w, l, body }) => {
    if (typeof body.knoten !== 'string' || !ORDNUNG_KNOTEN_RE.test(body.knoten)) nein(400, 'knoten: ein Knoten');
    if (typeof body.ordner !== 'string' || !body.ordner.startsWith('ordner:')) nein(400, 'ordner: ordner:<key>');
    const [knoten, ordner] = [body.knoten as string, body.ordner as string];
    bereichVon(l, knoten);
    const f = ordnerVon(l, ordner);
    darf(p, w, [f.bereich], 'Verknüpfen');
    ablageFrei(l, knoten, ordner);
    const ablage = randomUUID();
    const zeilen: Neu[] = [{ t: 'ablage', ablage, knoten, ordner }];
    if (body.index !== undefined)
      zeilen.push({
        t: 'folge',
        eltern: ordner,
        knoten: `ablage:${ablage}`,
        folge: neueFolge(l, ordner, [`ablage:${ablage}`], body.index),
      });
    return { zeilen, data: { ablage } };
  });

  schreib('/ablage/:id', ({ p, w, l, body, params }) => {
    const a = ablageVon(l, params.id ?? '');
    if (typeof body.ordner !== 'string' || !body.ordner.startsWith('ordner:')) nein(400, 'ordner: ordner:<key>');
    const ordner = body.ordner as string;
    const alt = l.o.ordner.get(ordnerKey(a.ordner)!);
    const f = ordnerVon(l, ordner);
    darf(p, w, [alt?.bereich ?? null, f.bereich], 'Verknüpfung verschieben');
    if (ordner !== a.ordner) ablageFrei(l, a.knoten, ordner);
    const zeilen: Neu[] = [{ t: 'ablage', ablage: a.id, knoten: a.knoten, ordner }];
    if (body.index !== undefined)
      zeilen.push({
        t: 'folge',
        eltern: ordner,
        knoten: `ablage:${a.id}`,
        folge: neueFolge(l, ordner, [`ablage:${a.id}`], body.index),
      });
    return { zeilen };
  });

  schreib('/ablage/:id/entfernen', ({ p, w, l, params }) => {
    const a = ablageVon(l, params.id ?? '');
    const f = l.o.ordner.get(ordnerKey(a.ordner)!);
    darf(p, w, [f?.bereich ?? null], 'Verknüpfung entfernen');
    return { zeilen: [{ t: 'ablage', ablage: a.id, knoten: a.knoten, ordner: a.ordner, entfernt: true }] };
  });

  schreib('/ordner/:key/bestaetigen', ({ p, w, l, body, params }) => {
    const f = ordnerVon(l, params.key ?? '');
    if (!f.vorschlag) nein(409, `Ordner ${f.name} ist kein Vorschlag`);
    darf(p, w, [f.bereich], 'Bestätigen');
    return { zeilen: [{ t: 'bestaetigt', key: f.key, tief: body.tief !== false }] };
  });

  schreib('/ordner/:key/ablehnen', ({ p, w, l, params }) => {
    const f = ordnerVon(l, params.key ?? '');
    if (!f.vorschlag) nein(409, `Ordner ${f.name} ist kein Vorschlag`);
    darf(p, w, [f.bereich], 'Ablehnen');
    return { zeilen: [{ t: 'abgelehnt', key: f.key }] };
  });

  /** F1/K1: Joe, the lead of the area, or whoever made the folder (Strg+Z of its making). */
  const darfAufloesen = (p: BoardProject, w: Wer, f: { bereich: string | null; von: string }) => {
    if ('joe' in w) return;
    if (f.von === w.session) return;
    if (f.bereich && deps.rolleIn(p, w, [f.bereich]) === 'leitung') return;
    nein(403, 'Auflösen: Joe, die Leitung des Bereichs oder wer den Ordner angelegt hat');
  };

  schreib('/ordner/:key/aufloesen', ({ p, w, l, params }) => {
    const f = ordnerVon(l, params.key ?? '');
    darfAufloesen(p, w, f);
    const id = f.id;
    // Empty as shown (review O1 K2): a home that is a conflict today or a link to a gone node is no content.
    if ((l.inhalt.get(id) ?? 0) > 0) nein(409, `Ordner ${f.name} ist nicht leer`);
    return { zeilen: [{ t: 'aufgeloest', key: f.key }] };
  });

  schreib('/ordner/:key/wieder', ({ p, w, l, params }) => {
    const f = l.o.ordner.get(params.key ?? '');
    if (!f) return nein(404, `Ordner ${params.key} gibt es nicht`);
    if (!f.aufgeloest) nein(409, `Ordner ${f.name} ist nicht aufgelöst`);
    darfAufloesen(p, w, f);
    nameFrei(l, f.eltern, f.name, f.key);
    return { zeilen: [{ t: 'wieder', key: f.key }] };
  });

  // The trail: newest first; with `knoten` only the lines touching it; `vor` pages back.
  app.get(`${base}/verlauf`, async (req, reply) => {
    const p = deps.projectOf((req.params as { projekt: string }).projekt);
    if (!p) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such project');
    }
    const q = (req.query ?? {}) as { knoten?: string; limit?: string; vor?: string };
    const limit = Math.max(1, Math.min(200, Number.parseInt(q.limit ?? '50', 10) || 50));
    let zeilen = deps.ordnung.zeilen(p.key).slice().reverse();
    if (q.vor) {
      const i = zeilen.findIndex((z) => z.id === q.vor);
      zeilen = i >= 0 ? zeilen.slice(i + 1) : [];
    }
    if (q.knoten) zeilen = zeilen.filter((z) => beruehrt(z).includes(q.knoten!));
    return { success: true, data: { zeilen: zeilen.slice(0, limit), mehr: zeilen.length > limit } };
  });
}
