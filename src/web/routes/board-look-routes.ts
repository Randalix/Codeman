/**
 * @fileoverview The look stage of a point (G2a; downstream, Randalix fork; see board-ms-look.ts, seitenbaukasten-g2a-auftrag.md).
 *
 *   POST /api/board/projekt/:p/meilenstein/:key/look               ONE path, two ways in, the stage fixed per way (W2):
 *        a Codeman session (lead, GF, coordinator): {stufe: 'kandidat' | 'offen', bild?, text?}, never `abgenommen`;
 *        Joe in the browser (UI marker, same origin): {stufe: 'abgenommen', bild, text?}, never anything else.
 *   POST /api/board/projekt/:p/meilenstein/:key/look/:id/zurueck   Joe takes his newest approval back (§14: until somebody reacted, 24 h)
 *
 * Reading: the stage comes with the profile the page loads anyway (`look` in GET …/meilenstein/:key), only for a point that
 * has one (`lookAn`). One check decides which points have a look: `kommentarPunkt` accepts it AND its page (`seiteFuer`)
 * has a `kopf` with `stand: "look"`; nothing is tied to a key such as `st-*`. The approval is reported at once to the lead
 * of the area (else the GF with the reason); the recipients are stored AFTER sending in their own line, as for comments.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { UUID_RE, textProblem } from '../../board/board-store.js';
import { namedKopie } from '../../board/board-ms-info.js';
import { oneLine } from '../../board/board-comments.js';
import { teileNeuesteZuerst } from '../../board/board-ms-kommentar.js';
import { MAX_LOOK_TEXT, lookRueckgaengigErlaubt, type LookStand, type MsLookStore } from '../../board/board-ms-look.js';
import { seiteFuer, seiteHatLook, seiteLookFuer } from '../../board/board-seite.js';
import type { MsInfoStore } from '../../board/board-ms-info.js';
import type { PunktEmpfaenger, PunktMailerDeps } from '../../board/board-punkt-kommentar-mailer.js';
import {
  BOARD_UPDATED_EVENT,
  clickOrigin,
  istKoordinator,
  parentHeader,
  storeError,
  type BoardRouteDeps,
} from './board-routes.js';
import { kommentarPunktVon, type KommentarPunkt, type KommentarPunktErgebnis } from './board-kommentar-punkt.js';

/** Joe's bucket is the one the comments use (30 per 10 minutes). */
const KOMMENTAR_BUCKET = 'browser-kommentar';

/** What the page reads: the stage with Joe's approval carried along (see `LookStand`). */
export type LookAntwort = LookStand;

export interface LookDienst {
  /** THE one check: the point carries comments AND its page has a look stage; else 400 "no look for this point" (or the check's own 400/404). */
  lookAn: (projekt: string, key: string) => Promise<{ punkt: KommentarPunkt } | { code: 400 | 404; text: string }>;
  /** The stage of a point for the profile answer, or null when the point has no look. */
  fuer: (projekt: string, key: string) => Promise<LookAntwort | null>;
}

export function lookDienst(deps: Pick<BoardRouteDeps, 'service' | 'punkte'> & { looks: MsLookStore }): LookDienst {
  const kommentarPunkt = kommentarPunktVon(deps);
  const lookAn: LookDienst['lookAn'] = async (projekt, key) => {
    const r: KommentarPunktErgebnis = await kommentarPunkt(projekt, key);
    if (!('punkt' in r)) return r;
    const bereich = deps.service
      .projects()
      .list.find((x) => x.key === projekt)
      ?.bereiche.find((b) => b.key === r.punkt.bereich);
    // The page carries a look stage, and with `look: 'nur-unterpunkte'` only a sub-point has one (the rule hangs on the kind).
    if (!seiteLookFuer(seiteFuer(key, bereich?.seite ?? null), r.punkt.punktArt))
      return {
        code: 400,
        text:
          r.punkt.punktArt !== 'unterpunkt' && seiteHatLook(seiteFuer(key, bereich?.seite ?? null))
            ? 'no look for this point: the page of this area has the look stage for sub-points only'
            : 'no look for this point',
      };
    return r;
  };
  return {
    lookAn,
    fuer: async (projekt, key) => ('punkt' in (await lookAn(projekt, key)) ? deps.looks.stand(projekt, key) : null),
  };
}

export interface LookRouteDeps extends BoardRouteDeps {
  msInfo: MsInfoStore;
  looks: MsLookStore;
  take: (key: string) => boolean;
  caller: (req: FastifyRequest) => string | undefined;
}

/** What the comment routes share with the look routes: the recipients and the mailbox (one place each). */
export interface LookGemeinsam {
  dienst: LookDienst;
  empfaenger: (projekt: string, bereich: string | null) => PunktEmpfaenger | { keiner: string };
  send: PunktMailerDeps['send'];
}

export function registerBoardLookRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: LookRouteDeps,
  gem: LookGemeinsam
): void {
  const ms = deps.msInfo;
  const looks = deps.looks;
  const base = '/api/board/projekt/:projekt/meilenstein/:key';

  const fehler = (reply: FastifyReply, code: number, errorCode: ApiErrorCode, text: string) => {
    reply.code(code);
    return createErrorResponse(errorCode, text);
  };
  const sessionName = (id: string) => ctx.sessions.get(id)?.name ?? id.slice(0, 8);

  /** The point of the request when it has a look stage, or the error to send. */
  const punktMitLook = async (req: FastifyRequest, reply: FastifyReply) => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    const r = await gem.dienst.lookAn(projekt, key);
    if ('punkt' in r) return r.punkt;
    return {
      fehler: fehler(reply, r.code, r.code === 404 ? ApiErrorCode.NOT_FOUND : ApiErrorCode.INVALID_INPUT, r.text),
    };
  };

  /** The picture of a candidate or an approval: a named copy of THIS point, with the name it has on the page. */
  const bildPruefen = (
    p: KommentarPunkt,
    raw: unknown
  ): { bild: string; bildName: string | undefined } | { fehler: string } => {
    if (typeof raw !== 'string' || !UUID_RE.test(raw)) return { fehler: 'bild: die Id eines Bildes dieses Punkts' };
    const entries = ms.read(p.projekt, p.key);
    if (!namedKopie(entries, raw)) return { fehler: 'bild: kein Bild dieses Punkts' };
    const teil = teileNeuesteZuerst(entries).find((t) => t.bild === raw);
    return { bild: raw, bildName: teil?.name };
  };

  const textPruefen = (raw: unknown): { text?: string } | { fehler: string } => {
    if (raw === undefined || raw === null || raw === '') return {};
    const why = textProblem(raw, MAX_LOOK_TEXT, 'text');
    if (why) return { fehler: why };
    if (/[\r\n]/.test(raw as string)) return { fehler: 'text must be one line' };
    return { text: (raw as string).trim() };
  };

  app.post(`${base}/look`, async (req, reply) => {
    const body = (req.body ?? {}) as { stufe?: unknown; bild?: unknown; text?: unknown };
    const session = parentHeader(req);
    let from: string | undefined;
    if (session) {
      from = deps.caller(req);
      if (!from)
        return fehler(
          reply,
          403,
          ApiErrorCode.FORBIDDEN,
          'a candidate comes from a Codeman session (codeman agent board look)'
        );
    } else if (clickOrigin(req) !== 'browser-ui')
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'Joe approves from the board in the browser (same origin)');
    const p = await punktMitLook(req, reply);
    if ('fehler' in p) return p.fehler;
    if (from) {
      // The lead of the area, the GF or a coordinator.
      const gf = (deps.gf?.(p.projekt) ?? deps.service.gfOf(p.projekt))?.id === from;
      if (!deps.service.istLeitung(p.projekt, p.bereich, from) && !gf && !istKoordinator(deps, p.projekt, from))
        return fehler(
          reply,
          403,
          ApiErrorCode.FORBIDDEN,
          `only the lead of ${p.bereich}, the GF or the coordinator of ${p.projekt} set a look stage`
        );
      if (body.stufe === 'abgenommen')
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'stufe abgenommen: only Joe approves, in the board');
      if (body.stufe !== 'kandidat' && body.stufe !== 'offen')
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'stufe: kandidat oder offen');
    } else if (body.stufe !== 'abgenommen')
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'stufe: from the board only abgenommen');
    const stufe = body.stufe as 'kandidat' | 'offen' | 'abgenommen';
    let bild: { bild: string; bildName: string | undefined } | null = null;
    if (stufe === 'offen') {
      if (body.bild !== undefined && body.bild !== null)
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'stufe offen: no picture');
    } else {
      const b = bildPruefen(p, body.bild);
      if ('fehler' in b) return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, b.fehler);
      bild = b;
    }
    const t = textPruefen(body.text);
    if ('fehler' in t) return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, t.fehler);
    if (!deps.take(from ?? KOMMENTAR_BUCKET))
      return fehler(
        reply,
        429,
        ApiErrorCode.RATE_LIMITED,
        from ? 'too many board entries from this session (30 per 10 min)' : 'too many board clicks (30 per 10 min)'
      );
    let z;
    try {
      z = looks.neu({
        projekt: p.projekt,
        key: p.key,
        stufe,
        ...(bild ? { bild: bild.bild, ...(bild.bildName ? { bildName: bild.bildName } : {}) } : {}),
        ...(t.text ? { text: t.text } : {}),
        autor: from ? { session: from, name: sessionName(from) } : { session: '', name: 'Joe' },
        joe: !from,
      });
    } catch (err) {
      return storeError(err, reply);
    }
    // Joe's approval is told to the lead at once; what really went out is stored AFTER sending (own line).
    let gemeldet = 0;
    if (stufe === 'abgenommen') {
      const r = gem.empfaenger(p.projekt, p.bereich);
      let an: string[] = [];
      let grund: string | undefined;
      if ('keiner' in r) grund = r.keiner;
      else {
        const name = z.bildName ?? (z.bild ?? '').slice(0, 8);
        const text =
          `[Board] ${p.key} Look abgenommen mit Bild „${oneLine(name, 80)}“` +
          `${z.text ? `: „${oneLine(z.text, 120)}“` : ''} (Joe)`;
        if (gem.send(r.id, text, { nudge: r.nudge })) an = [r.id];
        if (r.grund) grund = r.grund;
      }
      try {
        looks.gemeldet({ projekt: p.projekt, key: p.key, ref: z.id, an, ...(grund ? { grund } : {}) });
      } catch {
        /* the line went out; a full file only loses the withdrawal's follow-up */
      }
      gemeldet = an.length;
    }
    ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.projekt}/${p.key}` });
    const stand = looks.stand(p.projekt, p.key);
    return {
      success: true,
      data: { id: z.id, projekt: p.projekt, key: p.key, stufe, gemeldet, rueckgaengigBis: stand.rueckgaengigBis },
    };
  });

  app.post(`${base}/look/:id/zurueck`, async (req, reply) => {
    if (parentHeader(req))
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'Joe takes his approval back in the board in the browser');
    if (clickOrigin(req) !== 'browser-ui')
      return fehler(reply, 403, ApiErrorCode.FORBIDDEN, 'Joe takes his approval back from the board (same origin)');
    const p = await punktMitLook(req, reply);
    if ('fehler' in p) return p.fehler;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'id: the id of the approval');
    if (!deps.take(KOMMENTAR_BUCKET))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
    // Check and write with no await between the two: a second request at the same time finds the first one's line (409).
    const ok = lookRueckgaengigErlaubt(looks.zeilen(p.projekt, p.key), id, looks.jetzt());
    if (!ok.ok)
      return fehler(
        reply,
        ok.code,
        ok.code === 403 ? ApiErrorCode.FORBIDDEN : ok.code === 404 ? ApiErrorCode.NOT_FOUND : ApiErrorCode.CONFLICT,
        ok.grund
      );
    try {
      looks.zurueck({ projekt: p.projekt, key: p.key, ref: id, autor: { session: '', name: 'Joe' } });
    } catch (err) {
      return storeError(err, reply);
    }
    let an = 0;
    const g = looks.gemeldetAn(p.projekt, p.key, id);
    if (g)
      for (const s of g.an)
        if (
          gem.send(
            s,
            `[Board] ${p.key} Look-Abnahme zurückgezogen (Joe) | nichts mehr zu tun, die Abnahme gilt nicht mehr.`,
            { nudge: false }
          )
        )
          an++;
    ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.projekt}/${p.key}` });
    return { success: true, data: { id, key: p.key, zurueckgezogen: true, gemeldet: an } };
  });
}
