/**
 * @fileoverview Joe's recorded decisions per project (downstream, Randalix fork; see
 * board-entscheide.ts).
 *
 *   POST /api/board/projekt/:projekt/entscheid    {wortlaut, quelle, datum?, art?, bezug?}
 *   GET  /api/board/projekt/:projekt/entscheide   ?bezug=ms:lv-06 &herkunft= &limit= &offset=
 *
 * Writing needs a Codeman session (`codeman agent board entscheid`); it records who wrote it and
 * where Joe said it. An approval or a send-back is refused: those come only as a click. A bulk
 * run over candidates is checked by the CLI against this list (`--bulk … --trocken`); the real
 * run is a Joe script, never this route.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { KEY_RE } from '../../board/board-projects.js';
import {
  BEZUG_RE,
  bezugFeld,
  bezugOhneFeld,
  normalizeEntscheid,
  type EntscheidStore,
} from '../../board/board-entscheide.js';
import { MS_FELDER_LEVEL } from '../../board/board-ms-info.js';
import { bereichVonPunkt, startPunkte } from '../../board/board-punkte.js';
import { BOARD_UPDATED_EVENT, storeError, type BoardRouteDeps } from './board-routes.js';

export function registerBoardEntscheidRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & {
    entscheide: EntscheidStore;
    take: (key: string) => boolean;
    caller: (req: FastifyRequest) => string | undefined;
  }
): void {
  const base = '/api/board/projekt/:projekt';
  const known = (projekt: string) =>
    KEY_RE.test(projekt) && deps.service.projects().list.some((p) => p.key === projekt);

  app.post(`${base}/entscheid`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'decisions are recorded by a Codeman session (codeman agent board entscheid)'
      );
    }
    const { projekt } = req.params as { projekt: string };
    if (!known(projekt)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `no project ${projekt}`);
    }
    const n = normalizeEntscheid((req.body ?? {}) as Record<string, unknown>);
    if ('error' in n) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, n.error);
    }
    // A field after `#` must be one of the profile fields of the point's area (W3).
    const p = deps.service.projects().list.find((x) => x.key === projekt)!;
    for (const r of n.bezug) {
      const feld = bezugFeld(r);
      if (!feld) continue;
      const key = bezugOhneFeld(r).replace(/^[a-z]+:/, '');
      const punkte = deps.punkte ? deps.punkte.punkte(projekt, startPunkte(p)) : startPunkte(p);
      const b = bereichVonPunkt(key, punkte);
      const defs = p.bereiche.find((x) => x.key === b)?.steckbriefFelder ?? MS_FELDER_LEVEL;
      if (!defs.some((d) => d.key === feld)) {
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          `bezug ${r}: das Feld ${feld} gibt es im Steckbrief dieses Bereichs nicht (${defs.map((d) => d.key).join(', ')})`
        );
      }
    }
    if (!deps.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board writes from this session');
    }
    const s = ctx.sessions.get(from) as { name?: string } | undefined;
    try {
      const r = deps.entscheide.append(projekt, {
        ...n,
        erfasstVon: { session: from, name: s?.name || from.slice(0, 8) },
        belegt: true,
        herkunft: 'session',
      });
      if (r.neu) ctx.broadcast(BOARD_UPDATED_EVENT, { projekt, entscheid: r.entscheid.id });
      return { success: true, data: r };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.get(`${base}/entscheide`, async (req, reply) => {
    const { projekt } = req.params as { projekt: string };
    if (!known(projekt)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `no project ${projekt}`);
    }
    const q = (req.query ?? {}) as { bezug?: string; herkunft?: string; limit?: string; offset?: string };
    const bezug = typeof q.bezug === 'string' && q.bezug ? q.bezug.trim().toLowerCase() : null;
    if (bezug && !BEZUG_RE.test(bezug)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'bezug: wie ms:lv-06 oder karte:<uuid>');
    }
    let list = deps.entscheide.read(projekt);
    if (bezug) list = list.filter((e) => e.bezug.some((r) => bezugOhneFeld(r) === bezug));
    if (q.herkunft) list = list.filter((e) => e.herkunft === q.herkunft);
    const limit = Math.min(Math.max(Math.trunc(Number(q.limit)) || 200, 1), 10_000);
    const offset = Math.max(Math.trunc(Number(q.offset)) || 0, 0);
    return { success: true, data: { gesamt: list.length, entscheide: list.slice(offset, offset + limit) } };
  });

  // The index (Block 7): everything filed under one reference, newest first. Each entry says
  // whether a person clicked it or it was recorded automatically (automatisch, quelle).
  app.get(`${base}/index`, async (req, reply) => {
    const { projekt } = req.params as { projekt: string };
    if (!deps.index || !known(projekt)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `no project ${projekt}`);
    }
    // Keys and uuids are lower case; a wiki path keeps its case (Review K7).
    const roh = String((req.query as { ref?: unknown } | null)?.ref ?? '').trim();
    const i = roh.indexOf(':');
    const art = roh.slice(0, i).toLowerCase();
    const ref = art === 'wiki' ? `${art}${roh.slice(i)}` : roh.toLowerCase();
    if (!INDEX_REF_RE.test(ref) || ref.includes('..')) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'ref: wie ms:lv-06, karte:<uuid> oder bereich:level');
    }
    const eintraege = deps.index.zu(projekt, ref);
    return { success: true, data: { ref, gesamt: eintraege.length, eintraege } };
  });
}

const INDEX_REF_RE = /^(ms|stelle|punkt|karte|entscheid|bereich|projekt|wiki):[A-Za-z0-9._/:-]{1,200}$/;
