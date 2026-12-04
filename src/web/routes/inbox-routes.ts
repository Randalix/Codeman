/**
 * @fileoverview Agent inbox routes: post, read (optionally long-polling), ack, and an
 * owner-scoped summary of counts. Store semantics live in `agent-inbox.ts`.
 *
 * Who is calling decides what a read or an ack does, so it is resolved here and never
 * taken from the body. `resolveParentSessionId()` reads the `X-Codeman-Parent-Session`
 * header `codeman agent` sends on every request and accepts it only for a live session
 * the caller can see that has the same owner as the receiver (exact id, or a unique
 * prefix of at least 8). Anything else is "no session": a post is from the user, and a
 * read is a peek. What that buys: in multi-user mode a caller cannot name another
 * owner's session (an admin, who can see every session, can act as any session of
 * the receiver's owner, as admins can everywhere else). In single-user mode every
 * local process holds the same credentials, so the header is a hint the client sets
 * about itself.
 *
 * - `POST /api/sessions/:id/inbox` stores a message. `from` is the resolved caller or
 *   null. A full inbox is 409 CONFLICT; the oldest message is never dropped.
 * - `GET /api/sessions/:id/inbox[?wait=ms]` returns every pending message. Only the
 *   receiver's own read marks them seen. With `wait`, it parks while nothing is
 *   UNSEEN (a seen-but-unacked message does not end the wait, or a receiver holding
 *   one would spin).
 * - `POST /api/sessions/:id/inbox/ack` removes messages by id, idempotently, and only
 *   for the receiver itself (403 otherwise).
 * - `GET /api/agent-inbox/summary` reports `pending`, `unseen`, `oldestUnseenAt` and
 *   `parked` per session the caller can see. Counts only, never text, and kept out of
 *   `toState()` so a post does not fan out a `session:updated` to every browser.
 *
 * - `GET /api/agent-inbox/archiv?suche=&von=&an=&seit=&n=` (downstream, Joe 04.12.) reads the mailbox ARCHIVE (agent-inbox-archiv.ts):
 *   every message ever posted, also acknowledged ones, masked. Read only: there is no way to write or delete through a route. `suche` at
 *   most 200 characters (case-insensitive, in the stored masked text), `von`/`an` `user` or at least 8 characters of a session id,
 *   `seit` an ISO time (default: 30 days back), `n` 1-500 (default 50), newest first; any other value is 400. Who sees which line (W1):
 *   in single-user mode every caller sees everything, as a peek does today; in multi-user mode a line is visible when the caller may see
 *   the OWNER of its receiver OR of its sender as recorded at post time (so it stays visible, or hidden, after a session is deleted),
 *   and an admin sees all. Lines of the one-time backfill (`nachgetragen.jsonl`, no owners) are therefore for an admin only in multi-user
 *   mode; they carry `herkunft: "nachgetragen"`, `belegt: false`, `zeit_genau: false`, `an_quelle` and `quelle`, and the answer has
 *   `hinweis` (the gap notice) whenever one is in it.
 *
 * Nothing here writes to a pane. Downstream (Randalix fork) additions, marked below: a
 * post schedules the inbox nudger (`nudge: false` opts out; the nudger types one short
 * prompt into an idle receiver), `?peek=1` reads as a peek even for the receiver, an ack
 * without ids acknowledges everything a receiver read handed out, and
 * `DELETE /api/sessions/:id/inbox` empties the inbox (receiver only, like ack). A post
 * to the coordinator from a session with a lead in `routing.json` answers with
 * `routing: { lead }` (`direct: true` skips it; web/inbox-routing).
 *
 * @module web/routes/inbox-routes
 */

import { FastifyInstance } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { InboxAckSchema, InboxPostSchema, InboxReadQuerySchema } from '../schemas.js';
import {
  abortOnClientHangUp,
  canAccessOwned,
  findSessionOrFail,
  getAuthUser,
  ownerFor,
  parseBody,
  resolveParentSessionId,
  waitCapacityResponse,
} from '../route-helpers.js';
import {
  agentInbox,
  INBOX_POST_BODY_LIMIT,
  MAX_INBOX_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGES_PER_INBOX,
} from '../agent-inbox.js';
import { sessionWaits, WaitCapacityError, type InboxWaitResult } from '../session-wait-registry.js';
import { clampWaitMs } from '../../config/agent-wait.js';
import type { SessionPort } from '../ports/index.js';
import type { InboxNudger } from '../inbox-nudger.js';
import { suspendRegistryOf } from '../../session-suspend.js';
import { loadInboxRouting, routingLeadFor, type InboxRouting } from '../inbox-routing.js';
import { ARCHIV_N_MAX, ARCHIV_N_STANDARD, ARCHIV_SEIT_STANDARD_TAGE, lesenArchiv } from '../agent-inbox-archiv.js';

/** Per-session counts the summary route reports. */
export interface InboxSessionSummary {
  pending: number;
  unseen: number;
  oldestUnseenAt: number | null;
  /** The receiver itself is parked on `GET …/inbox?wait=` right now. */
  parked: boolean;
  /** Downstream: since when (epoch ms) it is parked, null when not. */
  parkedSince: number | null;
}

export function registerInboxRoutes(
  app: FastifyInstance,
  ctx: SessionPort,
  options: { nudger?: Pick<InboxNudger, 'schedule'>; routing?: () => InboxRouting | null } = {}
): void {
  const loadRouting = options.routing ?? (() => loadInboxRouting());
  /** The resolved caller is the receiving session itself. */
  const callerIsReceiver = (req: Parameters<typeof resolveParentSessionId>[1], id: string, owner?: string) =>
    resolveParentSessionId(ctx, req, undefined, owner) === id;

  app.post('/api/sessions/:id/inbox', { bodyLimit: INBOX_POST_BODY_LIMIT }, async (req) => {
    const { id } = req.params as { id: string };
    const session = findSessionOrFail(ctx, id, req);
    const { text, nudge, direct } = parseBody(InboxPostSchema, req.body, 'Invalid inbox message');
    const from = resolveParentSessionId(ctx, req, undefined, session.owner) ?? null;
    // Downstream: read before posting, the post releases a parked receiver.
    const receiverWaiting = sessionWaits.inboxWaiterCount(id, true) > 0;

    const result = agentInbox.post(id, from, text);
    if (!result.ok) {
      switch (result.reason) {
        case 'empty':
          return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'text must not be empty');
        case 'message-too-large':
          return createErrorResponse(
            ApiErrorCode.INVALID_INPUT,
            `Message is larger than ${MAX_MESSAGE_BYTES} bytes (UTF-8). Write it to a file in the workspace and post the path.`
          );
        case 'inbox-full-count':
          return createErrorResponse(
            ApiErrorCode.CONFLICT,
            `Inbox of ${id} is full (${MAX_MESSAGES_PER_INBOX} messages). Nothing was stored; the receiver has to ack before more can be posted.`
          );
        case 'inbox-full-bytes':
          return createErrorResponse(
            ApiErrorCode.CONFLICT,
            `Inbox of ${id} is full (${MAX_INBOX_BYTES} bytes of pending text). Nothing was stored; the receiver has to ack before more can be posted.`
          );
      }
    }
    // After the store, so a parked reader that wakes finds the message.
    sessionWaits.notifyInbox(id);
    // Downstream: an idle receiver that never reads gets one short nudge (web/inbox-nudger).
    const scheduleNudge = () =>
      options.nudger?.schedule(id, from ?? 'user', { nudge, messageId: result.message.id, receiverWaiting });
    // Downstream: a post brings a suspended receiver back (session-suspend.ts), then the
    // nudge tells it to read. Only here, on the post request itself: the nudger's timers
    // and its boot rearm() never resume (a remote resume wakes the host). `--no-nudge`
    // opts out of both, the mail then waits for the next input.
    const suspend = suspendRegistryOf(ctx);
    const resuming = nudge !== false && !!suspend?.isHolding(session);
    if (resuming) {
      void suspend!
        .resume(session)
        .then((ok) => {
          if (ok) scheduleNudge();
        })
        .catch(() => {
          // resume() logs its own failures; the mail waits for the next input
        });
    } else {
      scheduleNudge();
    }
    // Downstream: delivered as asked, but tell the sender its lead is the right address
    // (web/inbox-routing). `direct` = posting to the coordinator on purpose.
    const lead = direct ? null : routingLeadFor(loadRouting(), from, id);
    return {
      success: true,
      data: {
        sessionId: id,
        message: result.message,
        pending: result.pending,
        unseen: result.unseen,
        ...(resuming ? { resuming: true } : {}),
        ...(lead ? { routing: { lead } } : {}),
      },
    };
  });

  app.get('/api/sessions/:id/inbox', async (req, reply) => {
    const { id } = req.params as { id: string };
    const session = findSessionOrFail(ctx, id, req);
    const query = parseBody(InboxReadQuerySchema, req.query);
    const self = callerIsReceiver(req, id, session.owner);
    // Downstream: `peek=1` keeps even the receiver's own read from marking anything seen.
    // Its wait still counts as the receiver's (`parked`, the nudger's "already waiting").
    const receiver = query.peek !== 1 && self;
    // A receiver loops on this URL with identical parameters; a cached 200 would turn
    // the loop into a busy spin (same reason as GET …/wait).
    reply.header('Cache-Control', 'no-store');

    let wait: InboxWaitResult | undefined;
    if (query.wait !== undefined) {
      const timeoutMs = clampWaitMs(query.wait);
      // Downstream: quiet status lines (coordinator reports) never end a wait.
      if (agentInbox.loudUnseenCount(id) > 0) {
        wait = {
          posted: false,
          timedOut: false,
          immediate: true,
          ended: false,
          aborted: false,
          waitedMs: 0,
          timeoutMs,
        };
      } else {
        const abort = abortOnClientHangUp(reply);
        try {
          wait = await sessionWaits.waitForInbox(id, {
            timeoutMs,
            owner: ownerFor(req),
            abortSignal: abort.signal,
            receiver: self,
          });
        } catch (err) {
          if (err instanceof WaitCapacityError) return waitCapacityResponse(err);
          throw err;
        }
      }
    }

    // Read AFTER the wait: this is what the caller gets, so it must be current. A wait
    // that ended because the session was deleted reads an empty inbox. A client that
    // hung up never sees this answer, so its read must not mark anything seen.
    const read = agentInbox.read(id, { receiver: receiver && !wait?.aborted });
    return { success: true, data: { sessionId: id, receiver, ...read, ...(wait ? { wait } : {}) } };
  });

  app.post('/api/sessions/:id/inbox/ack', async (req) => {
    const { id } = req.params as { id: string };
    const session = findSessionOrFail(ctx, id, req);
    const { ids } = parseBody(InboxAckSchema, req.body);
    if (!callerIsReceiver(req, id, session.owner)) {
      // A no-op here would let a coordinator believe it cleared a worker's mail, and
      // would hide a client that forgot the header. Refusing says both out loud.
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `Only ${id} itself can acknowledge its inbox (X-Codeman-Parent-Session must resolve to it). Reading as anyone else is a peek.`
      );
    }
    // Downstream: no ids = everything a receiver read handed out.
    const removed = ids ? agentInbox.ack(id, ids) : agentInbox.ackSeen(id);
    return {
      success: true,
      data: { sessionId: id, removed, pending: agentInbox.pendingCount(id), unseen: agentInbox.unseenCount(id) },
    };
  });

  // Downstream: empty the inbox. Receiver only, for the same reason as ack.
  app.delete('/api/sessions/:id/inbox', async (req) => {
    const { id } = req.params as { id: string };
    const session = findSessionOrFail(ctx, id, req);
    if (!callerIsReceiver(req, id, session.owner)) {
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `Only ${id} itself can clear its inbox (X-Codeman-Parent-Session must resolve to it).`
      );
    }
    return { success: true, data: { sessionId: id, removed: agentInbox.clear(id), pending: 0, unseen: 0 } };
  });

  app.get('/api/agent-inbox/summary', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = getAuthUser(req);
    const counts = agentInbox.summary();
    const sessions: Record<string, InboxSessionSummary> = {};
    for (const session of ctx.sessions.values()) {
      if (!canAccessOwned(user, session.owner)) continue;
      const c = counts.get(session.id);
      const parkedSince = sessionWaits.inboxParkedSince(session.id);
      const parked = parkedSince !== null;
      if (!c && !parked) continue;
      sessions[session.id] = {
        pending: c?.pending ?? 0,
        unseen: c?.unseen ?? 0,
        oldestUnseenAt: c?.oldestUnseenAt ?? null,
        parked,
        parkedSince,
      };
    }
    return { success: true, data: { sessions } };
  });

  // Downstream: the mailbox archive, read only.
  app.get('/api/agent-inbox/archiv', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const q = req.query as Record<string, unknown>;
    const bad = (error: string) => reply.code(400).send({ success: false, error, errorCode: 'INVALID_INPUT' });
    const einzeln = (v: unknown): string | null | undefined =>
      v === undefined ? undefined : typeof v === 'string' ? v : null;
    const suche = einzeln(q.suche);
    const von = einzeln(q.von);
    const an = einzeln(q.an);
    const seitRoh = einzeln(q.seit);
    const nRoh = einzeln(q.n);
    if (suche === null || von === null || an === null || seitRoh === null || nRoh === null)
      return bad('each parameter once, as text');
    if (suche !== undefined && suche.length > 200) return bad('suche: at most 200 characters');
    for (const [name, v] of [
      ['von', von],
      ['an', an],
    ] as const)
      if (v !== undefined && v !== 'user' && !/^[0-9a-fA-F-]{8,36}$/.test(v))
        return bad(`${name}: "user" or at least 8 characters of a session id`);
    let seit = Date.now() - ARCHIV_SEIT_STANDARD_TAGE * 24 * 3_600_000;
    if (seitRoh !== undefined) {
      const t = Date.parse(seitRoh);
      if (!Number.isFinite(t) || !/^\d{4}-\d{2}-\d{2}/.test(seitRoh)) return bad('seit: an ISO date or time');
      seit = t;
    }
    let n = ARCHIV_N_STANDARD;
    if (nRoh !== undefined) {
      if (!/^\d{1,3}$/.test(nRoh) || Number(nRoh) < 1 || Number(nRoh) > ARCHIV_N_MAX)
        return bad(`n: 1 to ${ARCHIV_N_MAX}`);
      n = Number(nRoh);
    }
    const user = getAuthUser(req);
    const antwort = await lesenArchiv({
      ...(suche ? { suche } : {}),
      ...(von ? { von } : {}),
      ...(an ? { an } : {}),
      seit,
      n,
      // W1: the owners recorded at post time decide; single-user mode has no owners and `canAccessOwned` lets everyone in.
      sichtbar: (z) => canAccessOwned(user, z.anOwner) || canAccessOwned(user, z.vonOwner),
    });
    return { success: true, data: antwort };
  });
}
