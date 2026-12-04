/**
 * @fileoverview S4 (downstream, Randalix fork; stand-sperren-s3s4-plan.md, Nachträge 1-4): how far a pick of Joe is in the game.
 *
 *   POST /api/board/spielstand   the platform reports (`board spielstand`): {ereignis, kopie, status, devSha?, beleg?, tag?}, a session only.
 *        Rights (W3): the bild statuses (`bild-passt`, `bild-weicht`, `nicht-geprueft`) and `markiert`: ONLY the lead `plattform` of the project;
 *        `in-dev`: that lead or the lead of the department of the card (of the area of the point). Anyone else: 403 with the reason "abgelehnt".
 *        A bild status needs `devSha` (the dev state it compared on, K10); `markiert` needs `tag`; `bild-weicht` is reported to the role `gf` at once (K2).
 *   GET  /api/board/spielstand   what the pages show: every pick with its derived state, and the hints for Joe ("Für dich"). Read-only.
 *
 * Nothing here writes a card file: the lines live in the store of board-stand-store.ts.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { BoardInputError } from '../../board/board-store.js';
import { istBildStatus, SPIELSTAND_STATUS, wahlenVon, type SpielstandStatus } from '../../board/board-stand-meldung.js';
import type { StandStore } from '../../board/board-stand-store.js';
import type { StandDienst } from './board-stand-dienst.js';
import { BOARD_UPDATED_EVENT, storeError, type BoardRouteDeps } from './board-routes.js';

export interface SpielstandRouteDeps extends BoardRouteDeps {
  dienst: StandDienst;
  stand: StandStore;
  take: (key: string) => boolean;
  caller: (req: FastifyRequest) => string | undefined;
  /** The area lead's right for a point with a look (the lead of its area), asked by project, key and session. */
  punktLeitung?: (projekt: string, key: string, session: string) => Promise<boolean>;
}

const TAG_RE = /^[A-Za-z0-9._/@-]{1,120}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const KEY8 = /^[0-9a-f-]{8,36}$/;

export function registerBoardSpielstandRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: SpielstandRouteDeps
): void {
  const fehler = (reply: FastifyReply, code: number, errorCode: ApiErrorCode, text: string) => {
    reply.code(code);
    return createErrorResponse(errorCode, text);
  };

  app.get('/api/board/spielstand', async () => {
    const wahlen = deps.dienst.alle().map(({ scope, wahl, anzeige }) => ({
      scope,
      karte: wahl.payload.karte,
      ereignis: wahl.ereignis,
      kopie: wahl.kopie,
      typ: wahl.payload.typ,
      gewaehlt: wahl.payload.gewaehlt,
      klickTs: wahl.klickTs,
      anzeige,
    }));
    const hinweise = deps.dienst.hinweise().map((h) => ({
      scope: h.scope,
      karte: h.wahl.payload.karte,
      ereignis: h.wahl.ereignis,
      kopie: h.wahl.kopie,
      typ: h.wahl.payload.typ,
      art: h.art,
      anzeige: h.anzeige,
    }));
    return { success: true, data: { wahlen, hinweise } };
  });

  app.post('/api/board/spielstand', async (req, reply) => {
    const from = deps.caller(req);
    if (!from)
      return fehler(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        'abgelehnt: the state of the game comes from a Codeman session (codeman agent board spielstand)'
      );
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status = body.status;
    if (typeof status !== 'string' || !(SPIELSTAND_STATUS as readonly string[]).includes(status))
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, `status: ${SPIELSTAND_STATUS.join(' | ')}`);
    const st = status as SpielstandStatus;
    if (
      typeof body.ereignis !== 'string' ||
      !KEY8.test(body.ereignis) ||
      typeof body.kopie !== 'string' ||
      !KEY8.test(body.kopie)
    )
      return fehler(
        reply,
        400,
        ApiErrorCode.INVALID_INPUT,
        'ereignis and kopie: the ids of the pick (at least 8 hex characters)'
      );
    let devSha: string | undefined;
    if (body.devSha !== undefined) {
      if (typeof body.devSha !== 'string' || !HEX40.test(body.devSha))
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'devSha: 40 lowercase hex characters');
      devSha = body.devSha;
    }
    // K10: a report about the picture says on which state of dev it compared.
    if (istBildStatus(st) && !devSha)
      return fehler(
        reply,
        400,
        ApiErrorCode.INVALID_INPUT,
        `${st} needs devSha (the dev state the picture was compared on, 40 hex characters)`
      );
    let tag: string | undefined;
    if (body.tag !== undefined) {
      if (typeof body.tag !== 'string' || !TAG_RE.test(body.tag))
        return fehler(
          reply,
          400,
          ApiErrorCode.INVALID_INPUT,
          'tag: the name of the tag (letters, digits, . _ / @ -, at most 120 characters)'
        );
      tag = body.tag;
    }
    if (st === 'markiert' && !tag)
      return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'markiert needs tag (the name of the tag that was set)');
    if (tag && st !== 'markiert') return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'tag only with markiert');
    let beleg: string | undefined;
    if (body.beleg !== undefined) {
      if (typeof body.beleg !== 'string' || body.beleg.length > 300 || /[\r\n]/.test(body.beleg))
        return fehler(reply, 400, ApiErrorCode.INVALID_INPUT, 'beleg: one line, at most 300 characters');
      beleg = body.beleg.trim() || undefined;
    }
    // The pick: unique by the ids (a prefix of 8 or more is enough), over every scope.
    const treffer = deps.dienst
      .alle()
      .filter(
        (x) => x.wahl.ereignis.startsWith(body.ereignis as string) && x.wahl.kopie.startsWith(body.kopie as string)
      );
    if (treffer.length !== 1)
      return fehler(
        reply,
        treffer.length ? 409 : 404,
        treffer.length ? ApiErrorCode.CONFLICT : ApiErrorCode.NOT_FOUND,
        treffer.length
          ? 'ambiguous ids: give more characters'
          : 'no such pick with a state (ereignis and kopie of a [Board-Stand] line)'
      );
    const { scope, wahl } = treffer[0];
    // Rights, resolved NOW (K9). The project and the department of a card; for a point with a look, the project and the lead of its area.
    const projekt = wahl.projekt ?? '';
    const istPlattform = (() => {
      const a = deps.service.leitungAdresse(projekt, 'plattform');
      return 'an' in a && matchtId(a.an, from, ctx);
    })();
    let darf = istPlattform;
    if (!darf && st === 'in-dev') {
      if (scope.startsWith('task:')) {
        const card = deps.service.cardsNow().find((c) => c.card.task === scope.slice(5))?.card;
        const abt = card?.abt ?? null;
        if (card && abt) {
          const a = deps.service.leitungAdresse(card.projekt, abt);
          darf = 'an' in a && matchtId(a.an, from, ctx);
          if (!darf) darf = deps.service.istLeitungDerAbteilung(card.projekt, abt, from);
        }
      } else {
        const m = /^look:([^/]+)\/(.+)$/.exec(scope);
        darf = !!m && !!deps.punktLeitung && (await deps.punktLeitung(m[1], m[2], from));
      }
    }
    if (!darf) {
      // One note on the card or the point per sender and hour (review W2); every refusal goes to the log.
      deps.dienst.notizAbgelehnt(scope, from, st);
      ctx.broadcast(BOARD_UPDATED_EVENT, { spielstand: wahl.ereignis });
      return fehler(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        st === 'in-dev'
          ? 'abgelehnt: in-dev is reported by the lead of the department plattform or of the department of the card'
          : `abgelehnt: ${st} is reported only by the lead of the department plattform`
      );
    }
    if (!deps.take(from))
      return fehler(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    const session = ctx.sessions.get(from);
    let z;
    try {
      z = deps.stand.append(scope, {
        art: 'spielstand',
        ereignis: wahl.ereignis,
        kopie: wahl.kopie,
        status: st,
        ...(devSha ? { devSha } : {}),
        ...(beleg ? { beleg } : {}),
        ...(tag ? { tag } : {}),
        autor: { session: from, name: session?.name ?? from.slice(0, 8) },
      });
    } catch (err) {
      if (err instanceof BoardInputError) return storeError(err, reply);
      throw err;
    }
    // K2: a picture that differs is reported to the role gf at once, not after two days (the timer would find it too).
    if (st === 'bild-weicht') await deps.dienst.tick();
    ctx.broadcast(BOARD_UPDATED_EVENT, { spielstand: wahl.ereignis });
    const jetzt = wahlenVon(deps.stand.read(scope)).find((w) => w.ereignis === wahl.ereignis && w.kopie === wahl.kopie);
    const anzeige = jetzt
      ? deps.dienst
          .wahlenMitZustand(scope)
          .find((x) => x.wahl.ereignis === wahl.ereignis && x.wahl.kopie === wahl.kopie)?.anzeige
      : null;
    return {
      success: true,
      data: { id: z.id, ereignis: wahl.ereignis, kopie: wahl.kopie, status: st, zustand: anzeige?.zustand ?? null },
    };
  });
}

/** The session id `an` is the calling session (ids compared whole; `an` came from the role resolution of this very request). */
function matchtId(an: string, from: string, _ctx: unknown): boolean {
  return an.toLowerCase() === from.toLowerCase();
}
