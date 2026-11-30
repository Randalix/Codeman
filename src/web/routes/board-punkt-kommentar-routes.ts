/**
 * @fileoverview Comments and change requests on a level's milestone (L1b; downstream, Randalix fork;
 * see board-ms-kommentar.ts, levelseite-plan.md §4.4, §13, §14).
 *
 *   POST /api/board/projekt/:p/meilenstein/:key/kommentar                 Joe, browser only: {text, typ, anker}
 *   POST /api/board/projekt/:p/meilenstein/:key/kommentar/:id/zurueck     Joe takes his own comment back
 *   POST /api/board/projekt/:p/meilenstein/:key/hinweis                   the area's lead: a blue "i" pin {text, anker}
 *   POST /api/board/projekt/:p/meilenstein/:key/kommentar/:id/status      lead, GF or coordinator: {status, text?}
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
import { textProblem } from '../../board/board-store.js';
import { KEY_RE } from '../../board/board-projects.js';
import { PUNKT_KEY_RE } from '../../board/board-punkte.js';
import { namedKopie, type MsInfoStore } from '../../board/board-ms-info.js';
import {
  KOMMENTAR_TYPEN,
  MAX_KOMMENTAR_CHARS,
  STATUS_DURCH_LEITUNG,
  pruefeAnker,
  teileNeuesteZuerst,
  type KommentarAnker,
  type KommentarTyp,
  type MsKommentarStore,
} from '../../board/board-ms-kommentar.js';
import { PUNKT_TICK_MS, PunktKommentarMailer, type PunktEmpfaenger } from '../../board/board-punkt-kommentar-mailer.js';
import {
  LEVEL_KEY_RE,
  MAX_JSON_BYTES,
  leseBegrenzt,
  levelkartenRoot,
  oeffneKartendatei,
  pruefeLevelkarte,
} from '../../board/board-levelkarte.js';
import { agentInbox } from '../agent-inbox.js';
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
  take: (key: string) => boolean;
  caller: (req: FastifyRequest) => string | undefined;
  /** Tests: the bundle's wait and the clock. */
  punktMailer?: { debounceMs?: number; now?: () => number };
}

export function registerBoardPunktKommentarRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: PunktKommentarDeps
): PunktKommentarMailer {
  const ms = deps.msInfo;
  const kk = deps.kommentare;
  const base = '/api/board/projekt/:projekt/meilenstein/:key';

  const mailer = new PunktKommentarMailer({
    kommentare: kk,
    eintraege: (p, k) => ms.read(p, k),
    empfaenger: (projekt, bereich): PunktEmpfaenger | { keiner: string } => {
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
    },
    send: (session, text, { nudge }) => {
      const res = agentInbox.post(session, null, text);
      if (!res.ok) return null;
      sessionWaits.notifyInbox(session);
      if (nudge) deps.nudger?.schedule(session, 'user', { messageId: res.message.id });
      return res.message.id;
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

  /** The milestone of the request (a level point with an area), or the error to send. */
  const punkt = async (req: FastifyRequest, reply: FastifyReply) => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key))
      return { fehler: fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'projekt and milestone must be keys') };
    const found = await deps.service.meilensteinOf(projekt, key);
    if (!found)
      return { fehler: fehler(reply, 404, ApiErrorCode.NOT_FOUND, `no milestone ${key} in project ${projekt}`) };
    if (!LEVEL_KEY_RE.test(key) || !found.ms.bereich)
      return {
        fehler: fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'comments exist for level points with an area only'),
      };
    return { projekt, key, bereich: found.ms.bereich };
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

  /** Anchor, checked against the map and the milestone's pictures. */
  const anker = async (
    raw: unknown,
    p: { projekt: string; key: string },
    reply: FastifyReply
  ): Promise<{ anker: KommentarAnker } | { fehler: unknown }> => {
    let laenge: number | null = null;
    const teil = (raw as { teil?: unknown } | null)?.teil;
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
  const sessionName = (id: string) => ctx.sessions.get(id)?.name ?? id.slice(0, 8);

  app.post(`${base}/kommentar`, async (req, reply) => {
    const no = nurJoe(req, reply);
    if (no) return no;
    const p = await punkt(req, reply);
    if ('fehler' in p) return p.fehler;
    const body = (req.body ?? {}) as { text?: unknown; typ?: unknown; anker?: unknown };
    if (body.typ === 'hinweis')
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'typ hinweis: only the area’s lead sets a hint');
    if (typeof body.typ !== 'string' || !(KOMMENTAR_TYPEN as readonly string[]).includes(body.typ))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'typ: kommentar oder aenderung');
    const bad = badText(body.text, reply);
    if (bad) return bad;
    const a = await anker(body.anker, p, reply);
    if ('fehler' in a) return a.fehler;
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
      });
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

  app.post(`${base}/kommentar/:id/status`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from)
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'a status comes from a Codeman session (codeman agent board)');
    const p = await punkt(req, reply);
    if ('fehler' in p) return p.fehler;
    const r = leitungOderGf(from, p);
    if (!r.leitung && !r.gf && !r.koordinator)
      return fehler(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        `only the lead of ${p.bereich}, the GF or the coordinator of ${p.projekt} set a status`
      );
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { status?: unknown; text?: unknown };
    // A fixed list: the CLI never sets `zurueckgezogen` (that is Joe's undo).
    if (typeof body.status !== 'string' || !(STATUS_DURCH_LEITUNG as readonly string[]).includes(body.status))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, `status: ${STATUS_DURCH_LEITUNG.join(' oder ')}`);
    let text: string | undefined;
    if (body.text !== undefined && body.text !== '') {
      const bad = badText(body.text, reply);
      if (bad) return bad;
      text = body.text as string;
    }
    const kid = id.toLowerCase();
    if (!ID_RE.test(kid) || kid.length < 8)
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'comment id: at least 8 characters of it');
    const hits = kk.findePraefix(p.projekt, p.key, kid);
    if (!hits.length) return fehler(reply, 404, ApiErrorCode.NOT_FOUND, 'no such comment');
    if (hits.length > 1)
      return fehler(
        reply,
        409,
        ApiErrorCode.CONFLICT,
        `ambiguous comment id: ${hits.map((h) => h.id.slice(0, 12)).join(', ')} (nothing was changed)`
      );
    const k = hits[0];
    if (k.status === 'zurueckgezogen') return fehler(reply, 409, ApiErrorCode.CONFLICT, 'Joe took this comment back');
    if (!deps.take(from))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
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
    return { success: true, data: { id: k.id, status: body.status } };
  });

  app.get(`${base}/kommentare`, async (req, reply) => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'projekt and milestone must be keys');
    const alle = (req.query as { alle?: string }).alle === '1';
    const liste = kk.fuerSeite(projekt, key).filter((k) => alle || k.status === 'offen' || k.status === 'gesehen');
    return { success: true, data: { projekt, key, kommentare: liste } };
  });

  return mailer;
}
