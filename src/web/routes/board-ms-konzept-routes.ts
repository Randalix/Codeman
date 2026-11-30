/**
 * @fileoverview The level concept of a level point (downstream, Randalix fork; Auftrag L3, see board-ms-konzept.ts).
 *
 *   POST /api/board/projekt/:projekt/meilenstein/:key/konzept   {spieltyp?, kapitel?, interessant?, trotzdem?}
 *
 * Needs a Codeman session (`codeman agent board meilenstein-info --spieltyp/--kapitel/--interessant`), like the profile.
 * Parts not named keep their version in force; `spieltyp: ''`, `kapitel: null` and `interessant: []` empty a part. A
 * highlight's metre is judged against the level map's route length (board-levelkarte.ts, bounded read); without a map
 * it is 0..100000 and the answer says so. The texts go through the jargon check (`trotzdem` marks it).
 * Reading is part of GET .../meilenstein/:key (`levelkonzept`, `levelkonzeptFassungen`).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import type { MsInfoStore } from '../../board/board-ms-info.js';
import { type MsKonzeptEntry, geltendesKonzept, konzeptTeile, meterGrenze } from '../../board/board-ms-konzept.js';
import { jargonIn } from '../../board/joe-text.js';
import { BOARD_UPDATED_EVENT, storeError, type BoardRouteDeps } from './board-routes.js';

/** What GET .../meilenstein/:key adds: the version in force and every version for the history (newest first). */
export function konzeptDaten(ms: MsInfoStore, projekt: string, key: string) {
  const alle = ms.readKonzept(projekt, key);
  const g = geltendesKonzept(alle);
  return {
    levelkonzept: g,
    levelkonzeptFassungen: [...alle].reverse().map((e: MsKonzeptEntry) => ({
      id: e.id,
      ts: e.ts,
      autor: e.autor.name,
      teile: konzeptTeile(e),
    })),
  };
}

export function registerBoardKonzeptRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & {
    msInfo: MsInfoStore;
    take: (key: string) => boolean;
    caller: (req: FastifyRequest) => string | undefined;
  },
  known: (req: FastifyRequest, reply: FastifyReply) => Promise<{ projekt: string; key: string } | { error: unknown }>
): void {
  app.post('/api/board/projekt/:projekt/meilenstein/:key/konzept', async (req, reply) => {
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'profiles come from a Codeman session (codeman agent board)');
    }
    const k = await known(req, reply);
    if ('error' in k) return k.error;
    const body = (req.body ?? {}) as {
      spieltyp?: unknown;
      kapitel?: unknown;
      interessant?: unknown;
      trotzdem?: unknown;
    };
    const teile = {
      ...(body.spieltyp !== undefined ? { spieltyp: body.spieltyp } : {}),
      ...(body.kapitel !== undefined ? { kapitel: body.kapitel } : {}),
      ...(body.interessant !== undefined ? { interessant: body.interessant } : {}),
    };
    // Words Joe reads: play type, chapter, highlights.
    const texte: string[] = [];
    if (typeof body.spieltyp === 'string') texte.push(body.spieltyp);
    const kap = body.kapitel as { name?: unknown; details?: unknown } | null | undefined;
    if (kap && typeof kap === 'object') texte.push(String(kap.name ?? ''), String(kap.details ?? ''));
    if (Array.isArray(body.interessant))
      for (const x of body.interessant) texte.push(String((x as { text?: unknown } | null)?.text ?? ''));
    const words = [...new Set(jargonIn(texte.join(' \n ')))];
    if (words.length && body.trotzdem !== true) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `Fachbegriffe: ${words.join(', ')} (Alltagssprache, oder --trotzdem, dann markiert)`
      );
    }
    const grenze = await meterGrenze(k.key, deps.levelkarten?.());
    if (!deps.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    try {
      const e = deps.msInfo.appendKonzept({
        projekt: k.projekt,
        key: k.key,
        teile,
        maxM: grenze.max,
        ...(words.length ? { uebersteuert: words } : {}),
        autor: { session: from, name: ctx.sessions.get(from)?.name ?? from.slice(0, 8) },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${k.projekt}/${k.key}` });
      const hatM = Array.isArray(e.interessant) && e.interessant.some((h) => h.m !== undefined);
      return {
        success: true,
        data: {
          id: e.id,
          projekt: k.projekt,
          key: k.key,
          genannt: konzeptTeile(e),
          levelkonzept: geltendesKonzept(deps.msInfo.readKonzept(k.projekt, k.key)),
          ...(grenze.ersatz && hatM ? { hinweis: `m nur gegen 0 bis ${grenze.max} geprüft (${grenze.grund})` } : {}),
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });
}
