/**
 * @fileoverview Problem board API (downstream, Randalix fork; src/board/).
 *
 *   GET  /api/board                  cards (Taskwarrior problems + protocol files), compact
 *   GET  /api/board/:task            one card with its flow (task = full uuid or unique prefix)
 *   POST /api/board/:task/eintrag    an AGENT entry {station, text, refs?, titel?}
 *   POST /api/board/:task/klick      a board CLICK {art: abnahme|nachbessern, text?, ort}
 *
 * Who may write what:
 * - `eintrag` needs a resolved calling session (the `X-Codeman-Parent-Session` header
 *   `codeman agent` sends) and takes only ursache/befund/fix/beleg/notiz. The author is the
 *   resolved session, never a body field.
 * - `klick` REFUSES a caller that resolves to a session: an agent's CLI cannot approve.
 *   Each click records whether it came from the board UI (`X-Codeman-Board-Ui: 1` and, when
 *   the browser sends it, `Sec-Fetch-Site: same-origin`) or from a direct API call, plus
 *   user agent and IP. Codeman has no password, so this marks origin, it does not prove it:
 *   a click is an approval like the approval page, NEVER a release for merge, deploy or
 *   deletion (those stay at the console).
 * - A rework click posts its reason to the owner's mailbox, marked as a board click. When the
 *   owner sleeps, is gone or has no session, a copy goes to the board.json `koordinator`.
 *
 * Nothing here writes to Taskwarrior; reads go through the cached, single-flight tw-source.
 * Every write broadcasts `board:updated {task}` so an open panel reloads that card.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse, type ApiResponse } from '../../types.js';
import { resolveParentSessionId } from '../route-helpers.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import {
  AGENT_STATIONS,
  BoardInputError,
  BoardRateLimiter,
  type AgentStation,
  type BoardStore,
} from '../../board/board-store.js';
import type {
  BoardDetail,
  BoardList,
  BoardService,
  BoardSessionView,
  ResolveResult,
} from '../../board/board-service.js';
import { deriveFlow } from '../../board/board-flow.js';
import { cardProjekt } from '../../board/board-projects.js';
import { agentInbox } from '../agent-inbox.js';
import { sessionWaits } from '../session-wait-registry.js';
import type { InboxNudger } from '../inbox-nudger.js';
import { registerBoardPlanRoutes } from './board-plan-routes.js';
import { registerBoardCommentRoutes } from './board-comment-routes.js';

export const BOARD_UPDATED_EVENT = 'board:updated';
const AGENT_STATION_SET = new Set<string>(AGENT_STATIONS);

export interface BoardRouteDeps {
  store: BoardStore;
  service: BoardService;
  limiter?: BoardRateLimiter;
  nudger?: Pick<InboxNudger, 'schedule'>;
  /** Copy target for a rework whose owner sleeps, is gone or has no session (board.json `koordinator`). */
  koordinator?: (projekt?: string | null) => BoardSessionView | null;
  /** cc target for an assignment (board.json `gf`); falls back to the coordinator. */
  gf?: (projekt?: string | null) => BoardSessionView | null;
}

export function resolveError(r: Exclude<ResolveResult, { task: string }>): { code: number; body: ApiResponse<never> } {
  if (r.error === 'invalid') {
    return {
      code: 400,
      body: createErrorResponse(ApiErrorCode.INVALID_INPUT, 'task must be a uuid or a prefix of 4+ hex'),
    };
  }
  if (r.error === 'ambiguous') {
    return {
      code: 409,
      body: createErrorResponse(ApiErrorCode.CONFLICT, `ambiguous task prefix: ${(r.matches ?? []).join(', ')}`),
    };
  }
  return { code: 404, body: createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such task or plan') };
}

export function parentHeader(req: FastifyRequest): string {
  const h = req.headers['x-codeman-parent-session'];
  const raw = Array.isArray(h) ? h[0] : h;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Whether the request carries the board UI's own marker (and is not cross-site). */
export function clickOrigin(req: FastifyRequest): 'browser-ui' | 'api' {
  const ui = req.headers['x-codeman-board-ui'];
  const site = req.headers['sec-fetch-site'];
  const sameOrigin = site === undefined || site === 'same-origin';
  return ui === '1' && sameOrigin ? 'browser-ui' : 'api';
}

export function registerBoardRoutes(app: FastifyInstance, ctx: SessionPort & EventPort, deps: BoardRouteDeps): void {
  const limiter = deps.limiter ?? new BoardRateLimiter();
  // The calling session: resolved like a spawn's parent, with the session's own owner so an
  // owned session (multi-user) resolves too; canAccessOwned still guards foreign ones.
  const caller = (req: FastifyRequest): string | undefined => {
    const raw = parentHeader(req);
    if (!raw) return undefined;
    const direct = resolveParentSessionId(ctx, req, undefined, undefined);
    if (direct) return direct;
    const hits = [...ctx.sessions.values()].filter((s) => s.id === raw || (raw.length >= 8 && s.id.startsWith(raw)));
    return hits.length === 1 ? resolveParentSessionId(ctx, req, undefined, hits[0].owner) : undefined;
  };

  app.get('/api/board', async (): Promise<ApiResponse<BoardList>> => {
    return { success: true, data: await deps.service.list() };
  });

  app.get('/api/board/:task', async (req, reply): Promise<ApiResponse<BoardDetail>> => {
    const { task } = req.params as { task: string };
    const d = await deps.service.detail(task);
    if (!('card' in d)) {
      const e = resolveError(d as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    return { success: true, data: d };
  });

  app.post('/api/board/:task/eintrag', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as { station?: unknown; text?: unknown; refs?: unknown; titel?: unknown };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'board entries come from a Codeman session (codeman agent board)'
      );
    }
    if (typeof body.station !== 'string' || !AGENT_STATION_SET.has(body.station)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `station must be one of ${AGENT_STATIONS.join(', ')}`);
    }
    if (body.refs !== undefined && !Array.isArray(body.refs)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'refs must be an array');
    }
    if (body.titel !== undefined && typeof body.titel !== 'string') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'titel must be a string');
    }
    const snap = await deps.service.snapshot();
    const r = deps.service.resolve(typed, snap, { allowNew: true });
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    const remote = session?.remote;
    try {
      const { entry, nr } = deps.store.append({
        task: r.task,
        station: body.station as AgentStation,
        text: body.text as string, // validated by the store
        refs: body.refs as unknown[] | undefined,
        titel: body.titel as string | undefined,
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(remote?.hostId ? { host: remote.hostId } : {}),
        },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      return { success: true, data: { id: entry.id, nr, task: r.task, station: entry.station } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/:task/klick', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as { art?: unknown; text?: unknown; ort?: unknown; beleg?: unknown };
    // Any session header refuses, resolvable or not: a click never comes from an agent's CLI.
    if (parentHeader(req)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'an agent session cannot approve or send back: board clicks are for Joe in the browser'
      );
    }
    if (body.art !== 'abnahme' && body.art !== 'nachbessern') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'art must be abnahme or nachbessern');
    }
    const ort = typeof body.ort === 'string' && body.ort.trim() ? body.ort.trim().slice(0, 60) : 'Board';
    const grund = typeof body.text === 'string' ? body.text.trim() : '';
    if (body.art === 'nachbessern' && !grund) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'nachbessern needs a reason');
    }
    const detail = await deps.service.detail(typed);
    if (!('card' in detail)) {
      const e = resolveError(detail as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const { card } = detail;
    // Decide only what is open (evidence complete, nobody decided): no approval without
    // evidence, no second approval, no repeated rework.
    if (!detail.flow.waitNodeId) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        card.category === 'ok' ? 'already approved' : 'nothing to decide: evidence incomplete or already sent back'
      );
    }
    if (!limiter.take('browser')) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
    }
    const ua = req.headers['user-agent'];
    // Re-check without an await before the append: two clicks racing past the check above
    // must not both land.
    const now = deriveFlow(deps.service.entriesFor(card.task));
    if (!now.waitNodeId) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'already decided');
    }
    // The decision is for the evidence on screen: a beleg that arrived since is not approved blind.
    const lastBeleg = [...now.nodes].reverse().find((n) => n.station === 'beleg' && !n.empty)?.id;
    // An approval names the beleg it saw (required once there is one); a rework click may omit it.
    const mustBind = body.art === 'abnahme' && lastBeleg !== undefined;
    if ((mustBind || typeof body.beleg === 'string') && body.beleg !== lastBeleg) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'a new beleg arrived since this view: reload and look again');
    }
    try {
      const { entry } = deps.store.append({
        task: card.task,
        station: body.art,
        text: body.art === 'abnahme' ? 'Board-Abnahme – keine Freigabe für Merge/Deploy/Löschen' : grund,
        autor: null,
        ort,
        klick: { quelle: clickOrigin(req), ...(typeof ua === 'string' ? { ua } : {}), ip: req.ip },
        ...(body.art === 'abnahme' && lastBeleg ? { beleg: lastBeleg } : {}),
      });
      let posted: PostResult | null = null;
      let cc: PostResult | null = null;
      if (body.art === 'nachbessern') {
        // The title only when Taskwarrior gave it: an agent-set `titel` must not speak in a board click.
        const head = `[Board-Klick] Nachbessern für Task ${card.task.slice(0, 8)}${card.twMissing ? '' : ` „${card.title}“`}: ${grund}\n`;
        const tail = `Herkunft ${entry.klick?.quelle} (Angabe, kein Beweis); keine Freigabe für Merge/Deploy/Löschen. Karte: codeman agent board show ${card.task.slice(0, 8)}`;
        const owner = card.owner?.session;
        if (owner) posted = postTo(owner.id, head + `(${tail})`, deps);
        // A sleeping, gone or session-less owner would leave Joe's reason unnoticed: copy the coordinator.
        if (!owner || owner.status === 'sleep' || owner.status === 'gone') {
          const k = deps.koordinator?.(cardProjekt(card));
          if (k && k.id !== owner?.id) {
            const why = !owner
              ? `Owner ${card.owner?.name ?? '?'} hat keine Codeman-Session`
              : `Owner ${card.owner?.name} ${owner.status === 'sleep' ? 'schläft' : 'ist offline'}, der Post wartet in dessen Mailbox`;
            cc = postTo(k.id, head + `(cc Koordinator: ${why}. ${tail})`, deps);
          }
        }
      }
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      const flow = deriveFlow(deps.service.entriesFor(card.task));
      return {
        success: true,
        data: {
          id: entry.id,
          task: card.task,
          art: body.art,
          quelle: entry.klick?.quelle,
          posted,
          cc,
          category: flow.category,
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  registerBoardPlanRoutes(app, ctx, { ...deps, take: (key) => limiter.take(key), caller });
  registerBoardCommentRoutes(app, ctx, { ...deps, take: (key) => limiter.take(key), caller });
}

export interface PostResult {
  to: string;
  ok: boolean;
  reason?: string;
}

export function postTo(to: string, text: string, deps: BoardRouteDeps): PostResult {
  const res = agentInbox.post(to, null, text);
  if (!res.ok) return { to, ok: false, reason: res.reason };
  sessionWaits.notifyInbox(to);
  deps.nudger?.schedule(to, 'user', { messageId: res.message.id });
  return { to, ok: true };
}

export function storeError(err: unknown, reply: { code: (n: number) => unknown }) {
  if (err instanceof BoardInputError) {
    reply.code(err.kind === 'full' ? 409 : 400);
    return createErrorResponse(err.kind === 'full' ? ApiErrorCode.CONFLICT : ApiErrorCode.INVALID_INPUT, err.message);
  }
  throw err;
}
