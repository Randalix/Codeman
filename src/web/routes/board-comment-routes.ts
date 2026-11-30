/**
 * @fileoverview Plan Board annotations (downstream, Randalix fork; see board-comments.ts and
 * board-comment-mailer.ts).
 *
 *   POST /api/board/:task/kommentar           {text, ref?}: a comment on a card or one node
 *   POST /api/board/kommentar/:kid/antwort    {text}: an answer in the comment's thread
 *   POST /api/board/kommentar/:kid/erledigt   mark it done
 *   GET  /api/board/anmerkungen[?alle=1]      open comments addressed to the caller (all: every)
 *
 * The author is resolved like every board write: a session header → that agent; none → a board
 * click (Joe, by the UI's own marking, origin recorded; an indication, never proof). A header
 * that resolves to no session is refused, never taken for Joe. A comment is never Joe's word
 * for a gate. Delivery runs in the CommentMailer: right after a write and every TICK_MS.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { NO_FLOW_STATION_SET, MAX_TEXT_CHARS, textProblem, type BoardAuthor } from '../../board/board-store.js';
import { deriveComments, oneLine, wer, type BoardKommentar } from '../../board/board-comments.js';
import { CommentMailer, nodeLabel, recipientOf, TICK_MS } from '../../board/board-comment-mailer.js';
import type { BoardCard } from '../../board/board-service.js';
import { cardProjekt } from '../../board/board-projects.js';
import { klickWeg } from '../../board/board-leitplanke.js';
import { JoeBilder } from './board-joe-bild.js';
import { agentInbox, MESSAGE_TTL_MS } from '../agent-inbox.js';
import { sessionWaits } from '../session-wait-registry.js';
import {
  BOARD_UPDATED_EVENT,
  clickOrigin,
  parentHeader,
  resolveError,
  storeError,
  type BoardRouteDeps,
} from './board-routes.js';

const COMMENT_BUCKET = 'browser-kommentar';
const KID_RE = /^[0-9a-f-]{4,36}$/;

export interface AnmerkungView {
  kid: string;
  task: string;
  titel: string;
  knoten: string | null;
  text: string;
  wer: string;
  status: BoardKommentar['status'];
  ts: string;
  antworten: number;
  an: string | null;
  hinweis: string | null;
}

export function registerBoardCommentRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & {
    take: (key: string) => boolean;
    caller: (req: FastifyRequest) => string | undefined;
    bilder: JoeBilder;
  }
): CommentMailer {
  const mailer = new CommentMailer({
    store: deps.store,
    service: deps.service,
    koordinator: deps.koordinator,
    ttlMs: MESSAGE_TTL_MS,
    peek: (session) => agentInbox.read(session, { receiver: false }).messages.map((m) => ({ id: m.id, seen: m.seen })),
    send: (session, text, { nudge }) => {
      const res = agentInbox.post(session, null, text);
      if (!res.ok) return null;
      sessionWaits.notifyInbox(session);
      // A sleeping or offline recipient is not woken: the line waits in its mailbox.
      if (nudge) deps.nudger?.schedule(session, 'user', { messageId: res.message.id });
      return res.message.id;
    },
  });
  const runMailer = (flush = false) => {
    try {
      const r = mailer.tick({ flush });
      const touched = new Set<string>();
      for (const s of r.sent) for (const k of s.kids) touched.add(k);
      if (touched.size || r.seen.length) ctx.broadcast(BOARD_UPDATED_EVENT, { task: null });
    } catch (err) {
      console.error('[board] annotation delivery failed:', err);
    }
  };
  const timer = setInterval(() => runMailer(), TICK_MS);
  timer.unref?.();
  // Only a real ack counts as "seen"; a post lost on restart or session delete is re-sent once.
  const offAck = agentInbox.onAck((_session, ids) => mailer.noteAcked(ids));
  app.addHook('onClose', async () => {
    offAck();
    clearInterval(timer);
    runMailer(true);
  });

  /** The writer: an agent session, a board click (null), or the reply to send. */
  const authorOf = (req: FastifyRequest, reply: FastifyReply): { autor: BoardAuthor | null } | { error: unknown } => {
    if (!parentHeader(req)) {
      if (!deps.take(COMMENT_BUCKET)) {
        reply.code(429);
        return { error: createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)') };
      }
      return { autor: null };
    }
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return { error: createErrorResponse(ApiErrorCode.FORBIDDEN, 'session header does not resolve to a session') };
    }
    if (!deps.take(from)) {
      reply.code(429);
      return {
        error: createErrorResponse(
          ApiErrorCode.RATE_LIMITED,
          'too many board entries from this session (30 per 10 min)'
        ),
      };
    }
    const s = ctx.sessions.get(from);
    return {
      autor: {
        session: from,
        name: s?.name ?? from.slice(0, 8),
        ...(s?.remote?.hostId ? { host: s.remote.hostId } : {}),
      },
    };
  };
  const klick = (req: FastifyRequest, autor: BoardAuthor | null) => {
    if (autor) return {};
    const ua = req.headers['user-agent'];
    return {
      klick: {
        quelle: clickOrigin(req),
        weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host),
        ...(typeof ua === 'string' ? { ua } : {}),
        ip: req.ip,
      },
    };
  };
  const badText = (raw: unknown, reply: FastifyReply) => {
    const why = textProblem(raw, MAX_TEXT_CHARS, 'text');
    if (!why) return null;
    reply.code(400);
    return createErrorResponse(ApiErrorCode.INVALID_INPUT, why);
  };

  /** A comment by its id or a unique prefix (4+), across every card. */
  const findComment = (typed: string): { k: BoardKommentar; card: BoardCard } | { code: number; error: string } => {
    const key = typed.trim().toLowerCase();
    if (!KID_RE.test(key)) return { code: 400, error: 'comment id must be 4-36 hex characters' };
    const hits: { k: BoardKommentar; card: BoardCard }[] = [];
    for (const { card, entries } of deps.service.cardsNow()) {
      for (const k of deriveComments(entries)) if (k.id.startsWith(key)) hits.push({ k, card });
    }
    if (hits.length === 1) return hits[0];
    if (hits.length > 1)
      return { code: 409, error: `ambiguous comment id: ${hits.map((h) => h.k.id.slice(0, 8)).join(', ')}` };
    return { code: 404, error: 'no such comment' };
  };

  app.post('/api/board/:task/kommentar', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as { text?: unknown; ref?: unknown; bilder?: unknown };
    const bad = badText(body.text, reply);
    if (bad) return bad;
    const snap = await deps.service.snapshot();
    const r = deps.service.resolve(typed, snap);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const entries = deps.service.entriesFor(r.task);
    let ref: string | undefined;
    if (body.ref !== undefined && body.ref !== null && body.ref !== '') {
      const target = typeof body.ref === 'string' ? entries.find((e) => e.id === body.ref) : undefined;
      if (!target || NO_FLOW_STATION_SET.has(target.station)) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'ref must be an entry id on this card');
      }
      ref = target.id;
    }
    // Pictures belong to Joe's comments only; a session never uploads (no joe-bild for it).
    if (body.bilder !== undefined && parentHeader(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'pictures come from Joe in the browser, not from a session');
    }
    const bilder = deps.bilder.claim(body.bilder, r.task, clickOrigin(req), deps.store);
    if ('fehler' in bilder) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, bilder.fehler);
    }
    const who = authorOf(req, reply);
    if ('error' in who) {
      deps.bilder.release(bilder.ids);
      return who.error;
    }
    try {
      const { entry } = deps.store.append({
        task: r.task,
        station: 'kommentar',
        text: body.text as string,
        autor: who.autor,
        ...(ref ? { ref } : {}),
        ...(bilder.refs.length ? { refs: bilder.refs } : {}),
        ...klick(req, who.autor),
      });
      deps.bilder.done(bilder.ids);
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      const now = deps.service.cardNow(r.task);
      const route = now
        ? recipientOf(now.card, entry, deps.koordinator?.(cardProjekt(now.card)) ?? null)
        : { none: 'keine Karte' };
      runMailer();
      return {
        success: true,
        data: {
          kid: entry.id,
          task: r.task,
          an: 'none' in route ? null : route.name,
          hinweis: 'none' in route ? route.none : (route.via ?? null),
        },
      };
    } catch (err) {
      deps.bilder.release(bilder.ids); // a no-op once the entry named them
      return storeError(err, reply);
    }
  });

  app.post('/api/board/kommentar/:kid/antwort', async (req, reply) => {
    const { kid } = req.params as { kid: string };
    const body = (req.body ?? {}) as { text?: unknown };
    const bad = badText(body.text, reply);
    if (bad) return bad;
    const f = findComment(kid);
    if ('error' in f) {
      reply.code(f.code);
      return createErrorResponse(f.code === 404 ? ApiErrorCode.NOT_FOUND : ApiErrorCode.INVALID_INPUT, f.error);
    }
    const who = authorOf(req, reply);
    if ('error' in who) return who.error;
    try {
      const { entry } = deps.store.append({
        task: f.k.task,
        station: 'antwort',
        text: body.text as string,
        autor: who.autor,
        ref: f.k.id,
        ...klick(req, who.autor),
      });
      // The recipient answering counts as seen (a third party's answer does not).
      const route = recipientOf(f.card, f.k, deps.koordinator?.(cardProjekt(f.card)) ?? null);
      const fromRecipient = who.autor && !('none' in route) && route.id === who.autor.session;
      if (fromRecipient && f.k.status === 'offen') {
        try {
          deps.store.append({ task: f.k.task, station: 'gesehen', text: 'Gesehen', autor: null, kids: [f.k.id] });
        } catch {
          /* the answer itself is stored */
        }
      }
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: f.card.task });
      return { success: true, data: { id: entry.id, kid: f.k.id, task: f.card.task } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/kommentar/:kid/erledigt', async (req, reply) => {
    const { kid } = req.params as { kid: string };
    const f = findComment(kid);
    if ('error' in f) {
      reply.code(f.code);
      return createErrorResponse(f.code === 404 ? ApiErrorCode.NOT_FOUND : ApiErrorCode.INVALID_INPUT, f.error);
    }
    if (f.k.status === 'erledigt') {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, `already done (${f.k.erledigt?.von ?? '?'})`);
    }
    const who = authorOf(req, reply);
    if ('error' in who) return who.error;
    if (who.autor) {
      // An agent closes only what was addressed to it, or its own comment. Joe's click closes any.
      const route = recipientOf(f.card, f.k, deps.koordinator?.(cardProjekt(f.card)) ?? null);
      const mine = f.k.autor?.session === who.autor.session;
      const addressed = !('none' in route) && route.id === who.autor.session;
      if (!mine && !addressed) {
        reply.code(403);
        return createErrorResponse(
          ApiErrorCode.FORBIDDEN,
          'only the recipient or the author may close this annotation'
        );
      }
    }
    try {
      deps.store.append({
        task: f.k.task,
        station: 'erledigt',
        text: `Erledigt (${who.autor ? who.autor.name : 'Joe'})`,
        autor: who.autor,
        ref: f.k.id,
        ...klick(req, who.autor),
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: f.card.task });
      return { success: true, data: { kid: f.k.id, task: f.card.task } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.get('/api/board/anmerkungen', async (req, reply) => {
    const q = (req.query ?? {}) as { alle?: string };
    const me = parentHeader(req) ? deps.caller(req) : undefined;
    if (parentHeader(req) && !me) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'session header does not resolve to a session');
    }
    const alle = q.alle === '1' || !me;
    const out: AnmerkungView[] = [];
    for (const { card, entries } of deps.service.cardsNow()) {
      for (const c of deriveComments(entries)) {
        if (c.status === 'erledigt' || c.notiz) continue;
        const route = recipientOf(card, c, deps.koordinator?.(cardProjekt(card)) ?? null);
        const an = 'none' in route ? null : route;
        if (!alle && an?.id !== me) continue;
        out.push({
          kid: c.id,
          task: card.task,
          titel: card.title,
          knoten: nodeLabel(entries, c.ref),
          text: oneLine(c.text, 300),
          wer: wer(c),
          status: c.status,
          ts: c.ts,
          antworten: c.antworten.length,
          an: an?.name ?? null,
          hinweis: 'none' in route ? route.none : (route.via ?? null),
        });
      }
    }
    out.sort((a, b) => a.ts.localeCompare(b.ts));
    return { success: true, data: { anmerkungen: out, fuer: alle ? null : me } };
  });

  return mailer;
}
