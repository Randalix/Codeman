/**
 * @fileoverview Cards the board owns (Stufe 1, "Board = Wahrheit"; downstream, Randalix fork):
 *
 *   POST /api/board/karte                 a new card {titel, abt, projekt?, art?, meilenstein?, tags?, braucht?, plan?, next?}
 *   POST /api/board/:task/status          {wert, grund?, ohneChips?}   (aktiv also makes the caller the owner)
 *   POST /api/board/:task/braucht         {add?, del?}
 *   POST /api/board/:task/tags            {add?, del?}
 *   POST /api/board/:task/zustaendig      {session}
 *   POST /api/board/:task/bearbeiten      {titel?, text?, abt?}   the old version stays in the protocol
 *   POST /api/board/:task/loeschen        {grund}   out of lists, tree and counts (never after Joe answered)
 *   GET  /api/board/aufgaben              cards in ntask's task shape (board-ntask.ts), filtered
 *   GET  /api/board/aufgaben/:task        one card in that shape
 *
 * Writers: a Codeman session (the CLI) or the board UI. Rights (plan §4, order not security): a
 * session creates only in its department (board.json `abteilungen_sessions`), the coordinator
 * anywhere; status/needs/tags by the owner, the department or the coordinator; assigning only by
 * the coordinator or the board. `neu` is limited to 10 per hour per session. A new card with the same ns (ntask's idempotency key) in the
 * same project is not created twice: the existing one comes back with `neu: false`.
 *
 * No duplicates (Joe 30.11.: "agents dürfen keine doppelten karten machen; bei Änderungen alte Karten
 * bearbeiten oder löschen"): a session's new card whose title is close to an open card of the project
 * is refused with 409 and the candidates; `trotzdem: <grund>` creates it anyway, the reason in the
 * protocol. Title and text by the owner, the department or the coordinator; the department and the
 * owner by the coordinator or the lead (board.json `bereiche[].leitung`) of the card's department (it gives
 * the card away). Deleting by the owner, that lead or the coordinator, never once Joe left his word or
 * while a request to him is open.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { joeHatGeantwortet, UUID_RE, type BoardAuthor, type BoardEntry } from '../../board/board-store.js';
import {
  aehnlicheKarten,
  deriveKarte,
  istGeloescht,
  MAX_GRUND,
  normalizeKopf,
  STATUS_WERTE,
  TAG_RE,
  type StatusWert,
} from '../../board/board-karte.js';
import { NTASK_MAX_LIMIT, nsHash, ntaskProjekt, toNtask, type NtaskTask } from '../../board/board-ntask.js';
import { OHNE } from '../../board/board-paths.js';
import { abteilungOf } from '../../board/board-projects.js';
import { gilt, normRef } from '../../board/board-punkte.js';
import { BOARD_UPDATED_EVENT, clickOrigin, resolveError, storeError, type BoardRouteDeps } from './board-routes.js';

type Deps = BoardRouteDeps & {
  take: (key: string) => boolean;
  /** `neu` has its own budget on top of `take` (10 per hour per session). */
  takeNeu: (key: string) => boolean;
  caller: (req: FastifyRequest) => string | undefined;
};

export function registerBoardKarteRoutes(app: FastifyInstance, ctx: SessionPort & EventPort, deps: Deps): void {
  /** The writer: a resolved session (its author) or the board UI (null); else the refusal sent. */
  const writer = (
    req: FastifyRequest,
    reply: FastifyReply
  ): { from: string | null; autor: BoardAuthor | null } | null => {
    const from = deps.caller(req);
    if (from) {
      const s = ctx.sessions.get(from);
      return {
        from,
        autor: {
          session: from,
          name: s?.name ?? from.slice(0, 8),
          ...(s?.remote?.hostId ? { host: s.remote.hostId } : {}),
        },
      };
    }
    if (clickOrigin(req) === 'browser-ui') return { from: null, autor: null };
    reply.code(403);
    return null;
  };
  const forbidden = () =>
    createErrorResponse(
      ApiErrorCode.FORBIDDEN,
      'board cards are written by a Codeman session (codeman agent board) or the board'
    );
  const limited = (reply: FastifyReply) => {
    reply.code(429);
    return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
  };
  const refuse = (reply: FastifyReply, msg: string) => {
    reply.code(403);
    return createErrorResponse(ApiErrorCode.FORBIDDEN, msg);
  };
  const koordName = (projekt: string) => deps.service.koordinatorOf(projekt)?.name ?? 'kein Koordinator in board.json';
  /** The session's department in a project; null = none recognized. */
  const abtOf = (projekt: string, from: string): string | null => {
    const p = deps.service.projects().list.find((x) => x.key === projekt);
    return p ? abteilungOf(p, { id: from, name: ctx.sessions.get(from)?.name ?? '' }) : null;
  };
  const isKoord = (projekt: string, from: string) => deps.service.istKoordinator(projekt, from);
  /** Whether a session leads a department: one rule in the service (an area's lead, or the department's own lead). */
  const istLeitungVon = (projekt: string, abt: string | null, from: string): boolean =>
    deps.service.istLeitungDerAbteilung(projekt, abt, from);
  /** Moving a card (department, owner): the coordinator, or the lead of the card's current department (it gives the card away; BK 3899090e). */
  const mayMove = (projekt: string, from: string, abt: string | null): boolean =>
    isKoord(projekt, from) || istLeitungVon(projekt, abt, from);

  /**
   * Status, needs and tags (plan §4): the board, the owner, a session of the card's department, the
   * project's coordinator. A card without a board head is left to the store (409).
   */
  const mayWrite = (task: string, from: string | null, reply: FastifyReply): unknown | null => {
    if (!from) return null;
    const z = deriveKarte(deps.store.read(task));
    if (!z) return null;
    const projekt = deps.store.projektOf(task) ?? OHNE;
    if (z.zustaendig?.session === from || isKoord(projekt, from)) return null;
    if (z.kopf.abt && abtOf(projekt, from) === z.kopf.abt) return null;
    return refuse(
      reply,
      `this card belongs to ${z.kopf.abt ?? 'no department'} in ${projekt}: its owner, that department or the coordinator (${koordName(projekt)}) may change it`
    );
  };

  const bad = (reply: FastifyReply, msg: string) => {
    reply.code(400);
    return createErrorResponse(ApiErrorCode.INVALID_INPUT, msg);
  };

  /** A card the board owns, by a typed id; else the reply. */
  const ownCard = async (typed: string, reply: FastifyReply): Promise<{ task: string } | { error: unknown }> => {
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return { error: e.body };
    }
    return { task: r.task };
  };

  /** Cards with a board head in a project folder, with their entries. */
  const ownCards = (projekt?: string): { task: string; projekt: string; entries: BoardEntry[] }[] =>
    deps.store
      .tasks()
      .map((task) => ({ task, projekt: deps.store.projektOf(task) ?? OHNE, entries: deps.store.read(task) }))
      .filter(
        (c) =>
          (!projekt || c.projekt === projekt) &&
          c.entries.some((e) => e.station === 'karte') &&
          !istGeloescht(c.entries)
      );

  app.post('/api/board/karte', async (req, reply) => {
    const w = writer(req, reply);
    if (!w) return forbidden();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const ps = deps.service.projects();
    const projekt = b.projekt === undefined ? ps.standard : b.projekt;
    const p = ps.list.find((x) => x.key === projekt);
    if (typeof projekt !== 'string' || !p)
      return bad(reply, `projekt must be a project of board.json (${ps.list.map((x) => x.key).join(', ')})`);
    if (typeof b.abt !== 'string' || (p.abteilungen.length && !p.abteilungen.includes(b.abt)))
      return bad(
        reply,
        `abt must be a department of ${projekt}${p.abteilungen.length ? ` (${p.abteilungen.join(', ')})` : ''}`
      );
    const art = b.art ?? (w.from ? 'task' : 'plan');
    const titel = typeof b.titel === 'string' ? b.titel.trim() : b.titel;
    const ns = typeof titel === 'string' ? nsHash(titel, ntaskProjekt(projekt, b.abt)) : undefined;
    const kopf = normalizeKopf({ titel, abt: b.abt, art, ns, tags: b.tags });
    if ('error' in kopf) return bad(reply, kopf.error);
    if (kopf.nurLesen) return bad(reply, 'nurLesen comes only from the import');
    let meilenstein: string | undefined;
    if (b.meilenstein !== undefined) {
      if (
        typeof b.meilenstein !== 'string' ||
        !p.meilensteine.some((m) => m.key === b.meilenstein && m.status === 'offen')
      )
        return bad(reply, `meilenstein must be an open milestone of ${projekt}`);
      meilenstein = b.meilenstein;
    }
    // ntask add --plan/--next: notes "plan: …" / "next: …" (annotations in ntask's shape).
    const notes: string[] = [];
    for (const [k, max] of [
      ['plan', 200],
      ['next', 300],
    ] as const) {
      const v = b[k];
      if (v === undefined) continue;
      if (typeof v !== 'string' || !v.trim() || v.length > max || /[\n\r\t]/.test(v))
        return bad(reply, `${k}: one line, 1-${max} characters`);
      notes.push(`${k}: ${v.trim()}`);
    }
    const braucht = b.braucht === undefined ? [] : b.braucht;
    if (!Array.isArray(braucht) || !braucht.every((t) => typeof t === 'string' && UUID_RE.test(t)))
      return bad(reply, 'braucht: full card uuids');
    const known = deps.service.knownIds();
    const unknown = (braucht as string[]).filter((t) => !known.has(t));
    if (unknown.length) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `braucht: unknown card ${unknown.join(', ')}`);
    }
    // Only in one's own department (Joe's word); the coordinator anywhere; the board as Joe.
    if (w.from && !isKoord(projekt, w.from) && p.abteilungen.length) {
      const own = abtOf(projekt, w.from);
      if (!own)
        return refuse(
          reply,
          `no department of ${projekt} recognized for this session (board.json abteilungen_sessions): ask the coordinator (${koordName(projekt)}) to create the card or to add you`
        );
      if (own !== b.abt) return refuse(reply, `new cards only in your own department (${own}), not ${b.abt as string}`);
    }
    // Idempotent as `ntask add`: the same title in the same project and department → that card.
    const karten = ownCards(projekt);
    const same = karten.find((c) => deriveKarte(c.entries)?.kopf.ns === ns);
    if (same) return { success: true, data: { task: same.task, neu: false, ns, projekt } };
    // No duplicates from agents: a close open card → 409 with the candidates, unless `trotzdem: <grund>`.
    let trotzdem: string | null = null;
    if (b.trotzdem !== undefined) {
      if (
        typeof b.trotzdem !== 'string' ||
        !b.trotzdem.trim() ||
        b.trotzdem.length > MAX_GRUND ||
        /[\n\r\t]/.test(b.trotzdem)
      )
        return bad(reply, `trotzdem: the reason, one line, 1-${MAX_GRUND} characters`);
      trotzdem = b.trotzdem.trim();
    }
    const aehnlich = w.from ? aehnlicheKarten(kopf.titel, karten) : [];
    if (aehnlich.length && !trotzdem) {
      reply.code(409);
      return {
        ...createErrorResponse(
          ApiErrorCode.CONFLICT,
          `similar open cards in ${projekt}: change one of them (board bearbeiten), or create it anyway with a reason (trotzdem)`
        ),
        data: { aehnlich },
      };
    }
    // The general budget first: a refusal there must not spend one of the 10 new cards per hour.
    if (!deps.take(w.from ?? 'browser')) return limited(reply);
    if (!deps.takeNeu(w.from ?? 'browser')) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many new cards from this session (10 per hour)');
    }
    const task = randomUUID();
    try {
      deps.store.append({ task, station: 'karte', text: kopf.titel, autor: w.autor, projekt, karte: kopf });
      if (meilenstein)
        deps.store.append({
          task,
          station: 'meilenstein',
          text: meilenstein,
          autor: w.autor,
          meilenstein: { key: meilenstein },
        });
      if ((braucht as string[]).length)
        deps.store.append({ task, station: 'braucht', text: 'braucht', autor: w.autor, braucht: { add: braucht } });
      for (const text of notes) deps.store.append({ task, station: 'notiz', text, autor: w.autor });
      if (trotzdem && aehnlich.length)
        deps.store.append({
          task,
          station: 'notiz',
          text: `trotzdem neu (ähnlich: ${aehnlich.map((a) => a.task.slice(0, 8)).join(', ')}): ${trotzdem}`.slice(
            0,
            2000
          ),
          autor: w.autor,
        });
    } catch (err) {
      return storeError(err, reply);
    }
    ctx.broadcast(BOARD_UPDATED_EVENT, { task });
    return { success: true, data: { task, neu: true, ns, projekt } };
  });

  app.post('/api/board/:task/status', async (req, reply) => {
    const w = writer(req, reply);
    if (!w) return forbidden();
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.wert !== 'string' || !(STATUS_WERTE as readonly string[]).includes(b.wert))
      return bad(reply, `wert: ${STATUS_WERTE.join(', ')}`);
    const c = await ownCard((req.params as { task: string }).task, reply);
    if ('error' in c) return c.error;
    const no = mayWrite(c.task, w.from, reply);
    if (no) return no;
    if (b.wert === 'neu') {
      const cur = deriveKarte(deps.store.read(c.task))?.status;
      if (cur && cur !== 'aktiv' && cur !== 'wartet') {
        reply.code(409);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, `stop only from aktiv or wartet (the card is ${cur})`);
      }
    }
    if (!deps.take(w.from ?? 'browser')) return limited(reply);
    const status: { wert: StatusWert; grund?: unknown; ohneChips?: unknown } = { wert: b.wert as StatusWert };
    if (b.grund !== undefined) status.grund = b.grund;
    if (b.ohneChips !== undefined) status.ohneChips = b.ohneChips;
    try {
      const z = deriveKarte(deps.store.read(c.task));
      // `start`: the caller takes the card.
      if (status.wert === 'aktiv' && w.autor && z && z.zustaendig?.session !== w.autor.session) {
        deps.store.append({
          task: c.task,
          station: 'zustaendig',
          text: w.autor.name,
          autor: w.autor,
          zustaendig: { session: w.autor.session, name: w.autor.name },
        });
      }
      const { entry } = deps.store.append({
        task: c.task,
        station: 'status',
        text: status.wert,
        autor: w.autor,
        status,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: c.task });
      return { success: true, data: { task: c.task, status: entry.status } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  for (const what of ['braucht', 'tags'] as const) {
    app.post(`/api/board/:task/${what}`, async (req, reply) => {
      const w = writer(req, reply);
      if (!w) return forbidden();
      const b = (req.body ?? {}) as { add?: unknown; del?: unknown };
      const c = await ownCard((req.params as { task: string }).task, reply);
      if ('error' in c) return c.error;
      const no = mayWrite(c.task, w.from, reply);
      if (no) return no;
      if (what === 'braucht' && Array.isArray(b.add)) {
        const known = deps.service.knownIds();
        const unknown = b.add.filter((t) => typeof t === 'string' && UUID_RE.test(t) && !known.has(t));
        if (unknown.length) {
          reply.code(404);
          return createErrorResponse(ApiErrorCode.NOT_FOUND, `braucht: unknown card ${unknown.join(', ')}`);
        }
      }
      if (!deps.take(w.from ?? 'browser')) return limited(reply);
      try {
        deps.store.append({
          task: c.task,
          station: what,
          text: what,
          autor: w.autor,
          [what]: { add: b.add, del: b.del },
        });
        const z = deriveKarte(deps.store.read(c.task));
        ctx.broadcast(BOARD_UPDATED_EVENT, { task: c.task });
        return { success: true, data: { task: c.task, [what]: what === 'braucht' ? z?.braucht : z?.tags } };
      } catch (err) {
        return storeError(err, reply);
      }
    });
  }

  app.post('/api/board/:task/zustaendig', async (req, reply) => {
    const w = writer(req, reply);
    if (!w) return forbidden();
    const raw = (req.body as { session?: unknown } | null)?.session;
    const hits =
      typeof raw === 'string' && raw.length >= 8
        ? [...ctx.sessions.values()].filter((s) => s.id === raw || s.id.startsWith(raw))
        : [];
    if (hits.length !== 1) return bad(reply, 'session: an 8-character session id of exactly one live session');
    const c = await ownCard((req.params as { task: string }).task, reply);
    if ('error' in c) return c.error;
    // Assigning is the coordinator's, the department lead's (or Joe's in the board); `start` is how a session takes a card.
    const projekt = deps.store.projektOf(c.task) ?? OHNE;
    if (w.from && !mayMove(projekt, w.from, deriveKarte(deps.store.read(c.task))?.kopf.abt ?? null))
      return refuse(
        reply,
        `only the coordinator of ${projekt} (${koordName(projekt)}), the lead of the card's department or the board assigns a card`
      );
    if (!deps.take(w.from ?? 'browser')) return limited(reply);
    try {
      const s = hits[0];
      deps.store.append({
        task: c.task,
        station: 'zustaendig',
        text: s.name,
        autor: w.autor,
        zustaendig: { session: s.id, name: s.name },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: c.task });
      return { success: true, data: { task: c.task, zustaendig: { session: s.id, name: s.name } } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/:task/bearbeiten', async (req, reply) => {
    const w = writer(req, reply);
    if (!w) return forbidden();
    const b = (req.body ?? {}) as Record<string, unknown>;
    const felder: { titel?: unknown; text?: unknown; abt?: unknown } = {};
    for (const k of ['titel', 'text', 'abt'] as const) if (b[k] !== undefined) felder[k] = b[k];
    if (!Object.keys(felder).length) return bad(reply, 'bearbeiten needs titel, text or abt');
    const c = await ownCard((req.params as { task: string }).task, reply);
    if ('error' in c) return c.error;
    const z = deriveKarte(deps.store.read(c.task));
    if (!z) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        'card is still a Taskwarrior card (no board head yet): codeman agent board uebernehmen <task> --abt <abteilung>'
      );
    }
    const projekt = deps.store.projektOf(c.task) ?? OHNE;
    if (felder.abt !== undefined) {
      const p = deps.service.projects().list.find((x) => x.key === projekt);
      if (typeof felder.abt !== 'string' || (p?.abteilungen.length && !p.abteilungen.includes(felder.abt)))
        return bad(
          reply,
          `abt must be a department of ${projekt}${p?.abteilungen.length ? ` (${p.abteilungen.join(', ')})` : ''}`
        );
      if (felder.abt === z.kopf.abt) return bad(reply, `the card is in ${felder.abt} already`);
      if (w.from && !mayMove(projekt, w.from, z.kopf.abt ?? null))
        return refuse(
          reply,
          `moving a card out of ${z.kopf.abt ?? 'no department'}: the coordinator of ${projekt} (${koordName(projekt)}) or the lead of ${z.kopf.abt ?? 'its department'}`
        );
    }
    // Title and text always by the owner, the department or the coordinator (Review W1), moved or not.
    if (felder.titel !== undefined || felder.text !== undefined) {
      const no = mayWrite(c.task, w.from, reply);
      if (no) return no;
    }
    if (!deps.take(w.from ?? 'browser')) return limited(reply);
    const was = Object.keys(felder).join(', ');
    try {
      const e = deps.store.append({
        task: c.task,
        station: 'bearbeitet',
        text: was,
        autor: w.autor,
        bearbeitet: felder,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: c.task });
      return { success: true, data: { task: c.task, bearbeitet: e.entry.bearbeitet } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/:task/loeschen', async (req, reply) => {
    const w = writer(req, reply);
    if (!w) return forbidden();
    const grund = (req.body as { grund?: unknown } | null)?.grund;
    if (typeof grund !== 'string' || !grund.trim() || grund.length > MAX_GRUND || /[\n\r\t]/.test(grund))
      return bad(reply, `grund: one line, 1-${MAX_GRUND} characters`);
    const c = await ownCard((req.params as { task: string }).task, reply);
    if ('error' in c) return c.error;
    const entries = deps.store.read(c.task);
    if (!deriveKarte(entries)) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        'card is still a Taskwarrior card (no board head yet): codeman agent board uebernehmen <task> --abt <abteilung>'
      );
    }
    // Deleting: the owner (a duplicate one made), the lead of the card's department, the coordinator (BK 3899090e).
    const z = deriveKarte(entries)!;
    const projekt = deps.store.projektOf(c.task) ?? OHNE;
    // Without an owner yet the session that created the card counts as it (it deletes its own duplicate).
    const owner = z.zustaendig
      ? z.zustaendig.session
      : (entries.find((e) => e.station === 'karte')?.autor?.session ?? null);
    if (w.from && owner !== w.from && !mayMove(projekt, w.from, z.kopf.abt ?? null))
      return refuse(
        reply,
        `deleting this card: its owner, the lead of ${z.kopf.abt ?? 'its department'} or the coordinator of ${projekt} (${koordName(projekt)})`
      );
    const joe = joeHatGeantwortet(entries);
    if (joe) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        `the card carries ${joe}: it stays (park it, or set it fertig)`
      );
    }
    // An open request to Joe (approval, decision) goes away only by `board zurueckziehen` (Review W2).
    const wartet = deps.service.cardNow(c.task)?.card.wartet;
    if (wartet) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        `the card waits for Joe (${wartet.art}): withdraw that first (board zurueckziehen), then delete`
      );
    }
    if (!deps.take(w.from ?? 'browser')) return limited(reply);
    try {
      deps.store.append({
        task: c.task,
        station: 'geloescht',
        text: grund.trim(),
        autor: w.autor,
        geloescht: { grund: grund.trim() },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: c.task });
      return { success: true, data: { task: c.task, geloescht: true } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.get('/api/board/aufgaben', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const limit = q.limit === undefined ? 50 : Number(q.limit);
    const offset = q.offset === undefined ? 0 : Number(q.offset);
    const seit = q.seit_tage === undefined ? null : Number(q.seit_tage);
    if (!Number.isInteger(limit) || limit < 1 || limit > NTASK_MAX_LIMIT)
      return bad(reply, `limit: 1-${NTASK_MAX_LIMIT}`);
    if (!Number.isInteger(offset) || offset < 0) return bad(reply, 'offset: 0 or more');
    if (seit !== null && (!Number.isInteger(seit) || seit < 1 || seit > 30)) return bad(reply, 'seit_tage: 1-30');
    if (q.tag !== undefined && !TAG_RE.test(q.tag)) return bad(reply, 'tag: a-z, 0-9, _ -');
    const ps = deps.service.projects();
    if (q.projekt !== undefined && q.projekt !== OHNE && !ps.list.some((p) => p.key === q.projekt))
      return bad(reply, 'projekt: a project of board.json');
    const status = q.status;
    if (status !== undefined && !['pending', 'completed', ...STATUS_WERTE].includes(status))
      return bad(reply, `status: pending, completed, ${STATUS_WERTE.join(', ')}`);
    const cutoff = seit === null ? null : Date.now() - seit * 86_400_000;
    // bezug: cards with a relation to it in force, or (for a point) whose milestone it is.
    let bezug: { ref: string; karten: Set<string> } | null = null;
    if (q.bezug !== undefined) {
      const r = normRef(q.bezug, true);
      if ('error' in r) return bad(reply, `bezug: ${r.error}`);
      const karten = new Set<string>();
      for (const p of ps.list) {
        if (q.projekt !== undefined && q.projekt !== p.key) continue;
        for (const b of deps.punkte?.beziehungenZu(p.key, r.ref) ?? []) {
          if (!gilt(b)) continue;
          for (const x of [b.von, b.nach]) if (x.startsWith('karte:') && x !== r.ref) karten.add(x.slice(6));
        }
      }
      bezug = { ref: r.ref, karten };
    }
    const list: (NtaskTask & { _k: string })[] = [];
    for (const c of ownCards(q.projekt)) {
      const t = toNtask(c.task, c.projekt, c.entries);
      if (!t) continue;
      if (q.abt !== undefined && t.project !== ntaskProjekt(c.projekt, q.abt)) continue;
      if (status === 'pending' || status === 'completed' ? t.status !== status : status && t.board_status !== status)
        continue;
      if (q.tag !== undefined && !t.tags?.includes(q.tag)) continue;
      if (bezug && !bezug.karten.has(c.task)) {
        const ms = bezug.ref.startsWith('punkt:')
          ? c.entries.filter((e) => e.station === 'meilenstein').at(-1)?.text
          : undefined;
        if (ms !== bezug.ref.slice(6)) continue;
      }
      if (cutoff !== null) {
        const end = deriveKarte(c.entries)?.fertigTs;
        if (!end || Date.parse(end) < cutoff) continue;
      }
      list.push({ ...t, _k: c.entries.find((e) => e.station === 'karte')!.ts });
    }
    // Oldest head first (full ISO time, then uuid), as the wrapper lists by entry.
    list.sort((a, b) => (a._k < b._k ? -1 : a._k > b._k ? 1 : a.uuid < b.uuid ? -1 : 1));
    return { success: true, data: list.slice(offset, offset + limit).map(({ _k, ...t }): NtaskTask => t) };
  });

  app.get('/api/board/aufgaben/:task', async (req, reply) => {
    const r = await deps.service.resolveForWrite((req.params as { task: string }).task);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const t = toNtask(r.task, deps.store.projektOf(r.task) ?? OHNE, deps.store.read(r.task));
    if (!t) {
      reply.code(404);
      return createErrorResponse(
        ApiErrorCode.NOT_FOUND,
        'card is still a Taskwarrior card (no board head yet): codeman agent board uebernehmen <task> --abt <abteilung>'
      );
    }
    return { success: true, data: t };
  });
}
