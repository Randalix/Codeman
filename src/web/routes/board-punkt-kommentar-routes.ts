/**
 * @fileoverview Comments and change requests on a level's milestone (L1b; downstream, Randalix fork;
 * see board-ms-kommentar.ts, levelseite-plan.md §4.4, §13, §14).
 *
 *   POST /api/board/projekt/:p/meilenstein/:key/kommentar                 Joe, browser only: {text, typ, anker}
 *   POST /api/board/projekt/:p/meilenstein/:key/kommentar/:id/zurueck     Joe takes his own comment back
 *   POST /api/board/projekt/:p/meilenstein/:key/hinweis                   the area's lead: a blue "i" pin {text, anker}
 *   POST /api/board/projekt/:p/meilenstein/:key/joe-bild                  Joe: the rendered view of a drawing (Teil Z)
 *   POST /api/board/projekt/:p/kommentar/:id/status                       lead, GF or coordinator: {status, text?} (the level is found by the id)
 *   GET  /api/board/projekt/:p/kommentar/:id[/bild[?original=1]]          a session: one comment; its view or original as base64
 *   GET  /api/board/projekt/:p/meilenstein/:key/kommentare[?alle=1]       the comments with their state
 *
 * Joe writes only from the board in the browser: a session header is 403, so is a request without the
 * UI marker or from another site (clickOrigin, unchanged). The server sets `joe`, `autor` and `quelle`.
 * The anchor is checked here (the browser only proposes), the map is read on the write path through
 * `oeffneKartendatei`. The lead is told by the PunktKommentarMailer, never Joe.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { closeSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { MAX_ANHANG_BYTES, UUID_RE, textProblem } from '../../board/board-store.js';
import { bildPruefen } from '../../board/board-bild.js';
import { klickWeg } from '../../board/board-leitplanke.js';
import { geltendesKonzept } from '../../board/board-ms-konzept.js';
import { MsPending } from '../../board/board-ms-pending.js';
import { KEY_RE } from '../../board/board-projects.js';
import { PUNKT_KEY_RE } from '../../board/board-punkte.js';
import { MAX_MS_BYTES, felderFuer, namedKopie, type MsInfoStore } from '../../board/board-ms-info.js';
import { LEVEL_PUNKT_RE, seiteFuer } from '../../board/board-seite.js';
import {
  KOMMENTAR_TYPEN,
  MAX_KOMMENTAR_CHARS,
  ANKER_TEILE,
  ankerText,
  bildNummer,
  STATUS_DURCH_LEITUNG,
  pruefeAnker,
  pruefeZeichnung,
  teileNeuesteZuerst,
  type AnkerTeil,
  type KommentarAnker,
  type KommentarAnsicht,
  type KommentarTyp,
  type Zeichnung,
  type MsKommentar,
  type MsKommentarStore,
} from '../../board/board-ms-kommentar.js';
import {
  PUNKT_TICK_MS,
  PunktKommentarMailer,
  type PunktEmpfaenger,
  type PunktMailerDeps,
} from '../../board/board-punkt-kommentar-mailer.js';
import {
  LEVEL_KEY_RE,
  MAX_JSON_BYTES,
  leseBegrenzt,
  levelkartenRoot,
  oeffneKartendatei,
  pruefeLevelkarte,
} from '../../board/board-levelkarte.js';
import { agentInbox } from '../agent-inbox.js';
import { kommentarPunktVon, type KommentarPunkt } from './board-kommentar-punkt.js';
import { registerBoardLookRoutes, type LookDienst } from './board-look-routes.js';
import type { MsLookStore } from '../../board/board-ms-look.js';
import { sessionWaits } from '../session-wait-registry.js';
import {
  BOARD_UPDATED_EVENT,
  clickOrigin,
  istKoordinator,
  parentHeader,
  storeError,
  type BoardRouteDeps,
} from './board-routes.js';

/** Joe's bucket is the one the card comments use (30 per 10 minutes). */
export const KOMMENTAR_BUCKET = 'browser-kommentar';
const ID_RE = /^[0-9a-f]{8}(-[0-9a-f-]{0,27})?$/;

export interface PunktKommentarDeps extends BoardRouteDeps {
  msInfo: MsInfoStore;
  kommentare: MsKommentarStore;
  pending: MsPending;
  take: (key: string) => boolean;
  caller: (req: FastifyRequest) => string | undefined;
  /** Tests: the bundle's wait and the clock. */
  punktMailer?: { debounceMs?: number; now?: () => number };
  /** The look stage (G2a): its store and its one check; the look routes exist only when both are given. */
  looks?: MsLookStore;
  lookDienst?: LookDienst;
}

export function registerBoardPunktKommentarRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: PunktKommentarDeps
): PunktKommentarMailer {
  const ms = deps.msInfo;
  const kk = deps.kommentare;
  const base = '/api/board/projekt/:projekt/meilenstein/:key';

  /** Who is told: the lead of the area, else the GF with the reason, else nobody (also asked by the look stage). */
  const empfaengerVon = (projekt: string, bereich: string | null): PunktEmpfaenger | { keiner: string } => {
    const lead = bereich ? deps.service.leitungOf(projekt, bereich) : null;
    if (lead)
      return {
        id: lead.id,
        name: lead.name,
        nudge: lead.status !== 'sleep' && lead.status !== 'gone' && !lead.suspended,
      };
    const gf = deps.gf?.(projekt) ?? deps.service.gfOf(projekt);
    const grund = bereich ? `Bereich ${bereich} hat keine laufende Leitung` : 'der Punkt hat keinen Bereich';
    if (gf)
      return {
        id: gf.id,
        name: gf.name,
        nudge: gf.status !== 'sleep' && gf.status !== 'gone' && !gf.suspended,
        grund,
      };
    return { keiner: `${grund}, und keine GF oder Koordination läuft` };
  };
  /** One line into a session's mailbox; the message id, or null when the mailbox refused it. */
  const sendeAn: PunktMailerDeps['send'] = (session, text, { nudge }) => {
    const res = agentInbox.post(session, null, text);
    if (!res.ok) return null;
    sessionWaits.notifyInbox(session);
    if (nudge) deps.nudger?.schedule(session, 'user', { messageId: res.message.id });
    return res.message.id;
  };

  const mailer = new PunktKommentarMailer({
    kommentare: kk,
    eintraege: (p, k) => ms.read(p, k),
    konzept: (p, k) => geltendesKonzept(ms.readKonzept(p, k)),
    empfaenger: empfaengerVon,
    send: sendeAn,
    projekte: () => deps.service.projects().list.map((x) => x.key),
    // Every milestone file: the catch-up only acts on a file with open comments, which only a comment point can have.
    punkte: (projekt) => ms.keys(projekt),
    // Every file with open comments goes once through the one check (G0b K1).
    punktPruefen: async (projekt, key) => {
      const r = await kommentarPunkt(projekt, key);
      return 'punkt' in r ? { bereich: r.punkt.bereich } : { abgelehnt: r.text };
    },
    warnen: (projekt, text) => {
      const gf = deps.gf?.(projekt) ?? deps.service.gfOf(projekt);
      if (!gf) return;
      const res = agentInbox.post(gf.id, null, text);
      if (res.ok) sessionWaits.notifyInbox(gf.id);
    },
    ...(deps.punktMailer?.now ? { now: deps.punktMailer.now } : {}),
    ...(deps.punktMailer?.debounceMs !== undefined ? { debounceMs: deps.punktMailer.debounceMs } : {}),
  });
  const laufen = (flush = false) => {
    try {
      if (mailer.tick({ flush }).sent.length) ctx.broadcast(BOARD_UPDATED_EVENT, { task: null });
    } catch (err) {
      console.error('[board] punkt comment delivery failed:', err);
    }
  };
  const timer = setInterval(() => laufen(), PUNKT_TICK_MS);
  timer.unref?.();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    laufen(true);
  });

  const fehler = (reply: FastifyReply, code: number, errorCode: ApiErrorCode, text: string) => {
    reply.code(code);
    return createErrorResponse(errorCode, text);
  };

  /** THE check of which points carry comments (board-kommentar-punkt.ts; also asked by the look stage). */
  const kommentarPunkt = kommentarPunktVon(deps);

  /** The milestone of the request (a milestone with an area), or the error to send. */
  const punkt = async (req: FastifyRequest, reply: FastifyReply): Promise<KommentarPunkt | { fehler: unknown }> => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    const r = await kommentarPunkt(projekt, key);
    if ('punkt' in r) return r.punkt;
    return {
      fehler: fehler(reply, r.code, r.code === 404 ? ApiErrorCode.NOT_FOUND : ApiErrorCode.INVALID_INPUT, r.text),
    };
  };

  /**
   * What a point's comments may name, from its page (B2, G1; only checked when WRITING): `seiteFuer` says which page the
   * point has. `karte` and `konzept` need their block AND a level number in the key (`lv-NN`: a collection point such as
   * `lv-11-14` has no map, whatever its area says); `bild` needs a `bilder` block, `merkmal` a `merkmale` block. The
   * fields are the area's (the union of the blocks' `felder`, all of them when one block names none). A picture may carry
   * a place (`m`) only on a page with a `karte` block.
   */
  const seiteDes = (p: KommentarPunkt) => {
    const bereich = deps.service
      .projects()
      .list.find((x) => x.key === p.projekt)
      ?.bereiche.find((b) => b.key === p.bereich);
    const felder = felderFuer(p.key, bereich?.steckbriefFelder);
    const seite = seiteFuer(p.key, bereich?.seite ?? null);
    const hat = (b: string) => seite.some((a) => a.baustein === b);
    const levelNr = LEVEL_PUNKT_RE.test(p.key);
    const bloecke = seite.filter((a) => a.baustein === 'merkmale');
    const alle = bloecke.some((b) => !b.felder);
    const namen = new Set(bloecke.flatMap((b) => b.felder ?? []));
    // G2b: a page with the block `familie` bears comments at the field `gemeinsam` (the family's common rules) when the
    // area has that field, with or without a `merkmale` block.
    const gemeinsam = hat('familie') ? (felder.find((f) => f.key === 'gemeinsam') ?? null) : null;
    const merkmale = [
      ...(bloecke.length ? felder.filter((f) => alle || namen.has(f.key)) : []),
      ...(gemeinsam && !(bloecke.length && (alle || namen.has('gemeinsam'))) ? [gemeinsam] : []),
    ].map((f) => ({ key: f.key, label: f.label }));
    return {
      teile: [
        ...(hat('karte') && levelNr ? ['karte'] : []),
        ...(hat('bilder') ? ['bild'] : []),
        ...(hat('konzept') && levelNr ? ['konzept'] : []),
        ...(bloecke.length || gemeinsam ? ['merkmal'] : []),
        // G2c: a comment on the cross-section drawing, only on a page that has one
        ...(hat('zeichnung') ? ['querschnitt'] : []),
        // C-2 (W4): the whole point, on every page
        'punkt',
      ] as AnkerTeil[],
      bildMitStelle: hat('karte'),
      merkmale,
    };
  };

  /** The route's length from the level map (read on the write path), or the error to send. */
  const kartenlaenge = async (key: string): Promise<{ laenge: number | null } | { code: 503 }> => {
    const root = levelkartenRoot(deps.levelkarten?.());
    const lv = `L${LEVEL_KEY_RE.exec(key)?.[1] ?? '00'}`;
    if (!root) return { laenge: null };
    const j = await oeffneKartendatei(root, lv, 'json');
    if (!j.ok) return j.fehler === 'unlesbar' ? { code: 503 } : { laenge: null };
    const text = await leseBegrenzt(j.pfad, j.size, MAX_JSON_BYTES);
    if (text === 'zu gross') return { laenge: null };
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { laenge: null };
    }
    const karte = pruefeLevelkarte(raw);
    if ('error' in karte) return { laenge: null };
    const letzte = karte.route.length ? karte.route[karte.route.length - 1][0] : null;
    return { laenge: karte.route_length_m ?? letzte };
  };

  /** Anchor, checked against the page type first, then against the map, the pictures or the fields. */
  const anker = async (
    raw: unknown,
    p: KommentarPunkt,
    reply: FastifyReply
  ): Promise<{ anker: KommentarAnker } | { fehler: unknown }> => {
    const teil = (raw as { teil?: unknown } | null)?.teil;
    const seite = seiteDes(p);
    // B2: the block must bear the kind. Asked BEFORE any map or concept is read (a block page has none).
    if (
      typeof teil === 'string' &&
      (ANKER_TEILE as readonly string[]).includes(teil) &&
      !seite.teile.includes(teil as AnkerTeil)
    )
      return {
        fehler: fehler(
          reply,
          400,
          ApiErrorCode.INVALID_INPUT,
          `anker.teil ${teil}: ${p.key} has no block for it${seite.teile.length ? ` (${seite.teile.join(' or ')})` : ''}` +
            // A level page has no `merkmale` block: its concept parts take the place (C-2c).
            (teil === 'merkmal' && seite.teile.includes('konzept')
              ? ' (auf Level-Seiten: --konzept spieltyp, kapitel oder interessant-<hid>)'
              : '')
        ),
      };
    let laenge: number | null = null;
    if (teil === 'karte') {
      const r = await kartenlaenge(p.key);
      if ('code' in r) return { fehler: fehler(reply, 503, ApiErrorCode.OPERATION_FAILED, 'levelkarten nicht lesbar') };
      laenge = r.laenge;
      if (laenge === null) return { fehler: fehler(reply, 409, ApiErrorCode.CONFLICT, 'keine Levelkarte') };
    }
    const entries = ms.read(p.projekt, p.key);
    const a = pruefeAnker(raw, {
      laenge,
      kopieBekannt: (id) => !!namedKopie(entries, id),
      teile: teileNeuesteZuerst(entries),
      // The concept belongs to a level page only.
      ...(teil === 'konzept' ? { konzept: geltendesKonzept(ms.readKonzept(p.projekt, p.key)) } : {}),
      bildMitStelle: seite.bildMitStelle,
      merkmale: seite.merkmale,
    });
    if ('fehler' in a)
      return {
        fehler: fehler(
          reply,
          a.status,
          a.status === 409 ? ApiErrorCode.CONFLICT : ApiErrorCode.INVALID_INPUT,
          a.fehler
        ),
      };
    return { anker: a.anker };
  };

  const badText = (raw: unknown, reply: FastifyReply) => {
    const why = textProblem(raw, MAX_KOMMENTAR_CHARS, 'text');
    return why ? fehler(reply, 400, ApiErrorCode.INVALID_INPUT, why) : null;
  };

  /** Joe only: the board in the browser. A session header or a foreign origin is 403. */
  const nurJoe = (req: FastifyRequest, reply: FastifyReply) => {
    if (parentHeader(req))
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'comments from Joe come from the board in the browser');
    if (clickOrigin(req) !== 'browser-ui')
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'comments from Joe need the board UI (same origin)');
    return null;
  };
  const JOE = { session: '', name: 'Joe' };
  /** Who an upload of Joe's is bound to: the browser's way in (a redeeming comment must come the same way). */
  const joeVon = (req: FastifyRequest) => `joe:browser-ui:${klickWeg(req.raw.socket.remoteAddress, req.headers.host)}`;
  const sessionName = (id: string) => ctx.sessions.get(id)?.name ?? id.slice(0, 8);

  app.post(`${base}/kommentar`, async (req, reply) => {
    const no = nurJoe(req, reply);
    if (no) return no;
    const p = await punkt(req, reply);
    if ('fehler' in p) return p.fehler;
    const body = (req.body ?? {}) as {
      text?: unknown;
      typ?: unknown;
      anker?: unknown;
      zeichnung?: unknown;
      ansicht?: unknown;
    };
    if (body.typ === 'hinweis')
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'typ hinweis: only the area’s lead sets a hint');
    if (typeof body.typ !== 'string' || !(KOMMENTAR_TYPEN as readonly string[]).includes(body.typ))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'typ: kommentar oder aenderung');
    const bad = badText(body.text, reply);
    if (bad) return bad;
    const a = await anker(body.anker, p, reply);
    if ('fehler' in a) return a.fehler;
    // A drawing (Teil Z): only a change request on a picture; the vector is checked, the view must be Joe's own upload.
    let zeichnung: Zeichnung | undefined;
    let ansicht: KommentarAnsicht | undefined;
    if (body.zeichnung !== undefined || body.ansicht !== undefined) {
      if (body.typ !== 'aenderung' || a.anker.teil !== 'bild')
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'a drawing belongs to a change request on a picture');
      const zz = pruefeZeichnung(body.zeichnung);
      if ('fehler' in zz) return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, zz.fehler);
      zeichnung = zz.zeichnung;
      if (body.ansicht !== undefined) {
        if (typeof body.ansicht !== 'string' || !UUID_RE.test(body.ansicht))
          return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'ansicht: the id the upload answered');
        const e = deps.pending.einloesbar(body.ansicht, p.projekt, p.key, joeVon(req));
        if ('grund' in e) return fehler(reply, 409, ApiErrorCode.CONFLICT, e.grund);
        ansicht = { id: body.ansicht, mime: e.mime, size: e.size };
      }
      // Z2: the original picture's copy comes from the milestone, not from the browser.
      const orig = namedKopie(ms.read(p.projekt, p.key), a.anker.bild as string);
      if (orig) a.anker.bildRef = { id: orig.id, mime: orig.mime, size: orig.size };
    }
    if (!deps.take(KOMMENTAR_BUCKET))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
    try {
      const z = kk.neu({
        projekt: p.projekt,
        key: p.key,
        text: body.text as string,
        typ: body.typ as KommentarTyp,
        anker: a.anker,
        autor: JOE,
        joe: true,
        ...(ansicht ? { ansicht } : {}),
        ...(zeichnung ? { zeichnung } : {}),
      });
      // Redeemed once: from now on the comment names the view, the wait is over.
      if (ansicht) deps.pending.delete(ansicht.id);
      mailer.melden(p.projekt, p.key, p.bereich, z.id);
      ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.projekt}/${p.key}` });
      const k = kk.finde(p.projekt, p.key, z.id);
      return {
        success: true,
        data: {
          id: z.id,
          projekt: p.projekt,
          key: p.key,
          typ: z.typ,
          anker: z.anker,
          rueckgaengigBis: k?.rueckgaengigBis ?? null,
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post(`${base}/kommentar/:id/zurueck`, async (req, reply) => {
    const no = nurJoe(req, reply);
    if (no) return no;
    const p = await punkt(req, reply);
    if ('fehler' in p) return p.fehler;
    const { id } = req.params as { id: string };
    if (!deps.take(KOMMENTAR_BUCKET))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
    // Check and write with no await between the two: a status written meanwhile cannot slip in.
    const k = kk.finde(p.projekt, p.key, id);
    const ok = kk.rueckgaengigErlaubt(k);
    if (!ok.ok)
      return fehler(
        reply,
        ok.code,
        ok.code === 403 ? ApiErrorCode.FORBIDDEN : ok.code === 404 ? ApiErrorCode.NOT_FOUND : ApiErrorCode.CONFLICT,
        ok.grund
      );
    try {
      kk.status({ projekt: p.projekt, key: p.key, ref: id, status: 'zurueckgezogen', autor: JOE, joe: true });
    } catch (err) {
      return storeError(err, reply);
    }
    const m = mailer.zurueckgezogen(k as NonNullable<typeof k>);
    ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.projekt}/${p.key}` });
    return { success: true, data: { id, status: 'zurueckgezogen', gemeldet: m.art, an: m.an.length } };
  });

  /** The calling session and whether it may set a status here; or the error to send. */
  const leitungOderGf = (
    from: string,
    p: { projekt: string; bereich: string }
  ): { leitung: boolean; gf: boolean; koordinator: boolean } => ({
    leitung: deps.service.istLeitung(p.projekt, p.bereich, from),
    gf: (deps.gf?.(p.projekt) ?? deps.service.gfOf(p.projekt))?.id === from,
    koordinator: istKoordinator(deps, p.projekt, from),
  });

  app.post(`${base}/hinweis`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from)
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'hints come from a Codeman session (codeman agent board)');
    const p = await punkt(req, reply);
    if ('fehler' in p) return p.fehler;
    if (!leitungOderGf(from, p).leitung)
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, `only the lead of ${p.bereich} sets a hint on ${p.key}`);
    const body = (req.body ?? {}) as { text?: unknown; anker?: unknown };
    const bad = badText(body.text, reply);
    if (bad) return bad;
    const a = await anker(body.anker, p, reply);
    if ('fehler' in a) return a.fehler;
    if (!deps.take(from))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    try {
      // A hint is no wish of Joe's: no wait mark, no report, not Joe's word.
      const z = kk.neu({
        projekt: p.projekt,
        key: p.key,
        text: body.text as string,
        typ: 'hinweis',
        anker: a.anker,
        autor: { session: from, name: sessionName(from) },
        joe: false,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.projekt}/${p.key}` });
      return { success: true, data: { id: z.id, projekt: p.projekt, key: p.key, typ: 'hinweis', anker: z.anker } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  /** A comment of the project by its id or a prefix of 8+; the point it lies at comes with it (K2: ambiguous = nothing). */
  const suche = async (
    projekt: string,
    id: string
  ): Promise<{ key: string; k: MsKommentar } | { code: 400 | 404 | 409; text: string }> => {
    const kid = id.toLowerCase();
    if (!ID_RE.test(kid) || kid.length < 8)
      return { code: 400, text: 'comment id: at least 8 characters of it; nothing was changed' };
    const hits: { key: string; k: MsKommentar }[] = [];
    for (const key of ms.keys(projekt)) {
      const gefunden = kk.findePraefix(projekt, key, kid);
      // Only a point that may carry comments counts (the one check, kommentarPunkt).
      if (gefunden.length && 'punkt' in (await kommentarPunkt(projekt, key)))
        for (const k of gefunden) hits.push({ key, k });
    }
    if (!hits.length) return { code: 404, text: 'no such comment' };
    if (hits.length > 1)
      return {
        code: 409,
        text: `ambiguous comment id: ${hits.map((h) => h.k.id.slice(0, 12)).join(', ')} (nothing was changed)`,
      };
    return hits[0];
  };
  const projektOk = (req: FastifyRequest, reply: FastifyReply) => {
    const { projekt } = req.params as { projekt: string };
    if (!KEY_RE.test(projekt))
      return { fehler: fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'projekt must be a key') };
    if (!deps.service.projects().list.some((x) => x.key === projekt))
      return { fehler: fehler(reply, 404, ApiErrorCode.NOT_FOUND, `no project ${projekt}`) };
    return { projekt };
  };

  const kommentarBase = '/api/board/projekt/:projekt/kommentar/:id';
  app.post(`${kommentarBase}/status`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from)
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'a status comes from a Codeman session (codeman agent board)');
    const pr = projektOk(req, reply);
    if ('fehler' in pr) return pr.fehler;
    const body = (req.body ?? {}) as { status?: unknown; text?: unknown };
    // A fixed list: the CLI never sets `zurueckgezogen` (that is Joe's undo).
    if (typeof body.status !== 'string' || !(STATUS_DURCH_LEITUNG as readonly string[]).includes(body.status))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, `status: ${STATUS_DURCH_LEITUNG.join(' oder ')}`);
    const hit = await suche(pr.projekt, (req.params as { id: string }).id);
    if ('code' in hit)
      return fehler(
        reply,
        hit.code,
        hit.code === 404
          ? ApiErrorCode.NOT_FOUND
          : hit.code === 409
            ? ApiErrorCode.CONFLICT
            : ApiErrorCode.INVALID_INPUT,
        hit.text
      );
    const kp = await kommentarPunkt(pr.projekt, hit.key);
    if (!('punkt' in kp)) return fehler(reply, kp.code, ApiErrorCode.INVALID_INPUT, kp.text);
    const p = kp.punkt;
    const r = leitungOderGf(from, p);
    if (!r.leitung && !r.gf && !r.koordinator)
      return fehler(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        `only the lead of ${p.bereich}, the GF or the coordinator of ${p.projekt} set a status`
      );
    let text: string | undefined;
    if (body.text !== undefined && body.text !== '') {
      const bad = badText(body.text, reply);
      if (bad) return bad;
      text = body.text as string;
    }
    if (!deps.take(from))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    // Read again AFTER the last await (G0b K2): `suche` and `kommentarPunkt` waited, and Joe may have taken the comment
    // back or somebody marked it done meanwhile. Nothing awaits between this read and the write.
    const k = kk.finde(p.projekt, p.key, hit.k.id);
    if (!k) return fehler(reply, 404, ApiErrorCode.NOT_FOUND, 'no such comment');
    if (k.status === 'zurueckgezogen') return fehler(reply, 409, ApiErrorCode.CONFLICT, 'Joe took this comment back');
    if (k.status === 'erledigt') return fehler(reply, 409, ApiErrorCode.CONFLICT, 'this comment is done already');
    try {
      kk.status({
        projekt: p.projekt,
        key: p.key,
        ref: k.id,
        status: body.status as 'gesehen' | 'erledigt',
        ...(text ? { text } : {}),
        autor: { session: from, name: sessionName(from) },
        joe: false,
      });
    } catch (err) {
      return storeError(err, reply);
    }
    ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.projekt}/${p.key}` });
    return { success: true, data: { id: k.id, key: p.key, status: body.status } };
  });

  // One comment with its point (the CLI looks a kid up here); a session only, like every agent read of the board.
  app.get(kommentarBase, async (req, reply) => {
    if (!deps.caller(req))
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'from a Codeman session (codeman agent board)');
    const pr = projektOk(req, reply);
    if ('fehler' in pr) return pr.fehler;
    const hit = await suche(pr.projekt, (req.params as { id: string }).id);
    if ('code' in hit)
      return fehler(
        reply,
        hit.code,
        hit.code === 404
          ? ApiErrorCode.NOT_FOUND
          : hit.code === 409
            ? ApiErrorCode.CONFLICT
            : ApiErrorCode.INVALID_INPUT,
        hit.text
      );
    return { success: true, data: { key: hit.key, kommentar: hit.k } };
  });

  // The rendered view of a drawing, or with ?original=1 the original picture, as base64 (Z3: the CLI saves it locally).
  app.get(`${kommentarBase}/bild`, async (req, reply) => {
    if (!deps.caller(req))
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'from a Codeman session (codeman agent board)');
    const pr = projektOk(req, reply);
    if ('fehler' in pr) return pr.fehler;
    const hit = await suche(pr.projekt, (req.params as { id: string }).id);
    if ('code' in hit)
      return fehler(
        reply,
        hit.code,
        hit.code === 404
          ? ApiErrorCode.NOT_FOUND
          : hit.code === 409
            ? ApiErrorCode.CONFLICT
            : ApiErrorCode.INVALID_INPUT,
        hit.text
      );
    const original = (req.query as { original?: string }).original === '1';
    const kopie = original ? hit.k.anker.bildRef : hit.k.ansicht;
    if (!kopie)
      return fehler(
        reply,
        404,
        ApiErrorCode.NOT_FOUND,
        original ? 'this comment has no original picture' : 'this comment has no drawing view'
      );
    let data: Buffer;
    try {
      data = readFileSync(ms.kopiePath(pr.projekt, hit.key, kopie.id));
    } catch {
      return fehler(reply, 404, ApiErrorCode.NOT_FOUND, 'the file is gone');
    }
    return {
      success: true,
      data: {
        key: hit.key,
        id: hit.k.id,
        art: original ? 'original' : 'ansicht',
        mime: kopie.mime,
        size: data.length,
        data: data.toString('base64'),
      },
    };
  });

  // Joe's upload: the rendered view of a drawing. The rules are those of /api/board/:task/joe-bild (board-joe-bild.ts).
  app.post(`${base}/joe-bild`, async (req, reply) => {
    if (parentHeader(req))
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'pictures from Joe come from the board in the browser');
    if (clickOrigin(req) !== 'browser-ui')
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'pictures from Joe need the board UI (same origin)');
    if (!String(req.headers['content-type'] ?? '').includes('multipart/form-data'))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'expected multipart/form-data with field "bild"');
    const p = await punkt(req, reply);
    if ('fehler' in p) return p.fehler;
    const weg = klickWeg(req.raw.socket.remoteAddress, req.headers.host);
    if (!deps.take(`joebild:browser-ui:${weg}`))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many pictures (30 per 10 min)');
    let part: import('@fastify/multipart').MultipartFile | undefined;
    let raw: Buffer;
    try {
      part = await req.file({ limits: { fileSize: MAX_ANHANG_BYTES, files: 1 }, throwFileSizeLimit: false });
      if (!part || part.fieldname !== 'bild') {
        if (part) part.file.resume();
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'expected one picture in field "bild"');
      }
      raw = await part.toBuffer();
    } catch {
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'invalid multipart payload');
    }
    if (part.file.truncated) return fehler(reply, 413, ApiErrorCode.INVALID_INPUT, 'picture larger than 10 MB');
    const bild = bildPruefen(raw);
    if ('fehler' in bild)
      return fehler(reply, bild.fehler === 'typ' ? 415 : 422, ApiErrorCode.INVALID_INPUT, bild.text);
    // From here on nothing awaits: the wait is entered first, then budget and file are handled in one go, so no
    // sweep and no second upload can come in between (Z1).
    const id = randomUUID();
    const von = joeVon(req);
    deps.pending.add(id, { ms: `${p.projekt}/${p.key}`, von, mime: bild.mime, size: bild.data.length });
    let path: string;
    try {
      path = ms.kopiePath(p.projekt, p.key, id);
      ms.sweep(p.projekt, p.key, deps.pending.pendingFor(p.projekt, p.key));
      if (ms.filesBytes(p.projekt, p.key) + bild.data.length > MAX_MS_BYTES) {
        deps.pending.delete(id);
        return fehler(reply, 409, ApiErrorCode.CONFLICT, 'milestone limit 50 MB reached');
      }
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(fd, bild.data);
      } finally {
        closeSync(fd);
      }
    } catch {
      deps.pending.delete(id);
      return fehler(reply, 500, ApiErrorCode.OPERATION_FAILED, 'could not store the picture');
    }
    return { success: true, data: { id, mime: bild.mime, size: bild.data.length } };
  });

  app.get(`${base}/kommentare`, async (req, reply) => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'projekt and milestone must be keys');
    const alle = (req.query as { alle?: string }).alle === '1';
    const liste = kk.fuerSeite(projekt, key).filter((k) => alle || k.status === 'offen' || k.status === 'gesehen');
    // "ort": where a comment points, in words as the report says it (letter of a concept highlight, picture number).
    const konzept = geltendesKonzept(ms.readKonzept(projekt, key));
    const eintraege = ms.read(projekt, key);
    const mitOrt = liste.map((k) => ({
      ...k,
      ort: ankerText(k.anker, k.anker.bild ? bildNummer(eintraege, k.anker.bild) : null, konzept),
    }));
    return { success: true, data: { projekt, key, kommentare: mitOrt } };
  });

  // The look stage of a point (G2a): its own routes, the same recipients and mailbox as the comments.
  if (deps.looks && deps.lookDienst)
    registerBoardLookRoutes(
      app,
      ctx,
      { ...deps, looks: deps.looks },
      { dienst: deps.lookDienst, empfaenger: empfaengerVon, send: sendeAn }
    );

  // Catch-up after a start (A2): only now, with the routes and the mailer registered, and without holding the start up.
  setImmediate(() => {
    mailer
      .nachlegen()
      .then((r) => {
        if (r.gelegt || r.zuViele)
          console.log(`[board] catch-up of level comments: ${r.gelegt} put in the bundle, ${r.zuViele} over the limit`);
      })
      .catch((err) => console.error('[board] catch-up of level comments failed:', err));
  });

  return mailer;
}
