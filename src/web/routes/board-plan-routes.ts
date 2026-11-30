/**
 * @fileoverview Problem board, plan phase (downstream, Randalix fork; see board-routes.ts).
 *
 *   POST /api/board/entwurf                 Joe creates a draft {titel, text?, abt?, verbunden?}
 *   POST /api/board/:task/entwurf           edit a draft (until it is accepted)
 *   POST /api/board/:task/anhang            upload one attachment (multipart field `datei`)
 *   GET  /api/board/:task/anhang/:id        an attachment's bytes
 *   POST /api/board/:task/zuweisen          assign {an?: session id}; default the coordinator
 *   POST /api/board/:task/annahme           the recipient accepts {tw: task uuid}
 *
 * A draft has its own board uuid and no Taskwarrior task: the board server only reads
 * Taskwarrior. The recipient creates the task with its own wrapper when it accepts
 * (`codeman agent board annehmen`) and reports the uuid here.
 *
 * Draft, upload and assignment are board clicks: refused with any session header, origin and
 * user agent recorded like an approval click. An assignment is an ordinary order (mailbox post
 * to the recipient, cc the GF), never Joe's word for a gate. A draft assigned for 2 h without
 * acceptance turns yellow and reminds the coordinator once (`remindOverdue`).
 */

import { createWriteStream, existsSync, mkdirSync, openSync, readSync, closeSync, rmSync, statSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { sendFileBody } from './file-routes.js';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { cardProjekt, projectByKey } from '../../board/board-projects.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import {
  ALLOWED_MIME,
  MAX_ANHAENGE,
  MAX_ANHANG_BYTES,
  MAX_TITLE_CHARS,
  UUID_RE,
  sniffOk,
  type BoardAnhang,
  type BoardEntry,
  type BoardPlan,
} from '../../board/board-store.js';
import { deriveFlow, type Flow } from '../../board/board-flow.js';
import type { BoardCard, BoardSessionView } from '../../board/board-service.js';
import { sessionView } from '../../board/board-wiring.js';
import { herkunft, KONSOLE_HINWEIS } from '../../board/board-comments.js';
import { istGeloescht } from '../../board/board-karte.js';
import {
  BOARD_UPDATED_EVENT,
  clickOrigin,
  parentHeader,
  postTo,
  resolveError,
  storeError,
  istKoordinator,
  type BoardRouteDeps,
  type PostResult,
} from './board-routes.js';

const REMIND_EVERY_MS = 5 * 60_000;
/** Drafts, edits and assignments share a bucket; uploads have their own. Approval clicks keep 'browser'. */
const PLAN_BUCKET = 'browser-plan';
const UPLOAD_BUCKET = 'browser-upload';

function lastPlan(entries: readonly BoardEntry[]): BoardEntry | undefined {
  return [...entries].reverse().find((e) => e.station === 'plan');
}

/** Title (one line) and body from a draft request; null when the title is missing. */
function draftText(body: { titel?: unknown; text?: unknown }): { titel: string; text: string } | null {
  const titel = typeof body.titel === 'string' ? body.titel.replace(/\s+/g, ' ').trim() : '';
  if (!titel || titel.length > MAX_TITLE_CHARS) return null;
  const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim() : titel;
  return { titel, text };
}

export function registerBoardPlanRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & { take: (key: string) => boolean; caller: (req: FastifyRequest) => string | undefined }
): void {
  const refuseSession = (req: FastifyRequest, reply: FastifyReply) => {
    if (!parentHeader(req)) return null;
    reply.code(403);
    return createErrorResponse(ApiErrorCode.FORBIDDEN, 'drafts and assignments are board clicks, not agent calls');
  };
  const rateLimited = (reply: FastifyReply) => {
    reply.code(429);
    return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
  };
  const origin = (req: FastifyRequest) => {
    const ua = req.headers['user-agent'];
    return { quelle: clickOrigin(req), ...(typeof ua === 'string' ? { ua } : {}), ip: req.ip };
  };

  /** The draft behind a typed id, or the reply to send. */
  const draftOf = async (
    typed: string,
    reply: FastifyReply
  ): Promise<{ card: BoardCard; flow: Flow; entries: BoardEntry[]; plan: BoardEntry } | { error: unknown }> => {
    const d = await deps.service.detail(typed);
    if (!('card' in d)) {
      const e = resolveError(d as Exclude<typeof d, { task: string }>);
      reply.code(e.code);
      return { error: e.body };
    }
    const draftId = d.card.entwurf;
    const entries = draftId ? deps.store.read(draftId) : [];
    const plan = lastPlan(entries);
    if (!draftId || !plan) {
      reply.code(409);
      return { error: createErrorResponse(ApiErrorCode.CONFLICT, 'not a draft') };
    }
    return { card: { ...d.card, task: draftId }, flow: d.flow, entries, plan };
  };

  /** The order a recipient of a draft gets in its mailbox; `herkunft` is the last line. */
  const auftragText = (d: { card: BoardCard; plan: BoardEntry }, herkunft: string): string => {
    const id8 = d.card.task.slice(0, 8);
    // Joe's own draft title, never a title an agent entry set on the card.
    const titel = d.plan.titel ?? d.plan.text.split('\n')[0];
    const files = (d.plan.plan?.anhaenge ?? []).length;
    return (
      `[Board-Auftrag] Plan ${id8} „${titel}“${d.card.abt ? ` (Abteilung ${d.card.abt})` : ''}\n` +
      `${d.plan.text === titel ? '' : `${d.plan.text.slice(0, 600)}\n`}` +
      `Annehmen legt die Taskwarrior-Aufgabe über deinen Wrapper an: codeman agent board annehmen ${id8}` +
      `${files ? ` · ${files} Anhang/Anhänge im Board` : ''}\n` +
      herkunft
    );
  };

  const validLinks = (raw: unknown, self: string): string[] | null => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) return null;
    const known = deps.service.knownIds();
    const out = raw.filter((v): v is string => typeof v === 'string' && v !== self && known.has(v));
    return out.length === raw.length || raw.every((v) => v === self || known.has(v as string)) ? out : null;
  };

  /** A configured project key, null when none was given, false when it names no project. */
  const projectKey = (raw: unknown): string | null | false => {
    if (raw === undefined || raw === null || raw === '') return null;
    return typeof raw === 'string' && deps.service.projects().list.some((p) => p.key === raw) ? raw : false;
  };
  const badProject = (reply: FastifyReply) => {
    reply.code(400);
    return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'projekt must be a configured project (board.json)');
  };

  app.post('/api/board/entwurf', async (req, reply) => {
    const refused = refuseSession(req, reply);
    if (refused) return refused;
    const body = (req.body ?? {}) as {
      titel?: unknown;
      text?: unknown;
      abt?: unknown;
      verbunden?: unknown;
      projekt?: unknown;
    };
    const t = draftText(body);
    if (!t) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `titel is required (one line, ≤ ${MAX_TITLE_CHARS})`);
    }
    const task = randomUUID();
    const verbunden = validLinks(body.verbunden, task);
    if (!verbunden) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'verbunden must list known board ids');
    }
    const projekt = projectKey(body.projekt);
    if (projekt === false) return badProject(reply);
    if (!deps.take(PLAN_BUCKET)) return rateLimited(reply);
    try {
      const plan: BoardPlan = {
        verbunden,
        // Stored explicitly: a later change of the standard project does not move this plan.
        projekt: projekt ?? deps.service.projects().standard,
        ...(typeof body.abt === 'string' && body.abt ? { abt: body.abt } : {}),
      };
      const { entry } = deps.store.append({
        task,
        station: 'plan',
        text: t.text,
        titel: t.titel,
        autor: null,
        ort: 'Board (Plan)',
        klick: origin(req),
        plan,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task });
      return { success: true, data: { task, id: entry.id, quelle: entry.klick?.quelle } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/:task/entwurf', async (req, reply) => {
    const refused = refuseSession(req, reply);
    if (refused) return refused;
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as {
      titel?: unknown;
      text?: unknown;
      abt?: unknown;
      verbunden?: unknown;
      projekt?: unknown;
    };
    const d = await draftOf(typed, reply);
    if ('error' in d) return d.error;
    if (d.flow.plan?.angenommen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'draft already accepted: changes go to the task now');
    }
    const t = draftText(body);
    const verbunden = validLinks(body.verbunden, d.card.task);
    if (!t || !verbunden) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'titel (one line) and known verbunden ids are required');
    }
    const projekt = projectKey(body.projekt);
    if (projekt === false) return badProject(reply);
    if (!deps.take(PLAN_BUCKET)) return rateLimited(reply);
    try {
      const plan: BoardPlan = {
        verbunden,
        ...(projekt ? { projekt } : d.flow.plan?.projekt ? { projekt: d.flow.plan.projekt } : {}),
        ...(typeof body.abt === 'string' && body.abt ? { abt: body.abt } : {}),
        ...(d.plan.plan?.anhaenge ? { anhaenge: d.plan.plan.anhaenge } : {}),
      };
      const { entry } = deps.store.append({
        task: d.card.task,
        station: 'plan',
        text: t.text,
        titel: t.titel,
        autor: null,
        ort: 'Board (Plan geändert)',
        klick: origin(req),
        plan,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: d.card.task });
      return { success: true, data: { task: d.card.task, id: entry.id } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/:task/anhang', async (req, reply) => {
    const refused = refuseSession(req, reply);
    if (refused) return refused;
    const { task: typed } = req.params as { task: string };
    if (!String(req.headers['content-type'] ?? '').includes('multipart/form-data')) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected multipart/form-data with field "datei"');
    }
    const d = await draftOf(typed, reply);
    if ('error' in d) return d.error;
    if (d.flow.plan?.angenommen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'draft already accepted');
    }
    if ((d.plan.plan?.anhaenge ?? []).length >= MAX_ANHAENGE) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, `at most ${MAX_ANHAENGE} attachments per draft`);
    }
    if (!deps.take(UPLOAD_BUCKET)) return rateLimited(reply);
    let part: import('@fastify/multipart').MultipartFile | undefined;
    try {
      part = await req.file({ limits: { fileSize: MAX_ANHANG_BYTES, files: 1 }, throwFileSizeLimit: false });
    } catch {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'invalid multipart payload');
    }
    if (!part || part.fieldname !== 'datei') {
      if (part) part.file.resume();
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected one file in field "datei"');
    }
    const mime = (part.mimetype || '').toLowerCase().split(';')[0].trim();
    if (!ALLOWED_MIME.has(mime)) {
      part.file.resume();
      reply.code(415);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `type not allowed: ${[...ALLOWED_MIME].join(', ')}`);
    }
    const id = randomUUID();
    const path = deps.store.anhangPath(d.card.task, id);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      await pipeline(part.file, createWriteStream(path, { mode: 0o600, flags: 'wx' }));
    } catch {
      rmSync(path, { force: true });
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not store the file');
    }
    let size = 0;
    const head = Buffer.alloc(16);
    try {
      size = statSync(path).size;
      const fd = openSync(path, 'r');
      try {
        readSync(fd, head, 0, 16, 0);
      } finally {
        closeSync(fd);
      }
    } catch {
      rmSync(path, { force: true });
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not read the stored file');
    }
    if (part.file.truncated || size === 0 || !sniffOk(mime, head.subarray(0, Math.min(16, size)))) {
      rmSync(path, { force: true });
      reply.code(part.file.truncated ? 413 : 415);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        part.file.truncated ? 'file larger than 10 MB' : 'file content does not match its type'
      );
    }
    const quelle = clickOrigin(req);
    const anhang: BoardAnhang = { id, name: part.filename || 'Anhang', mime, size, quelle };
    // The upload took a while: re-read the draft (no await from here to the append) so an edit,
    // another upload or an acceptance in the meantime is neither lost nor overridden.
    const fresh = deps.store.read(d.card.task);
    const now = lastPlan(fresh) ?? d.plan;
    const current = now.plan?.anhaenge ?? [];
    if (deriveFlow(fresh).plan?.angenommen || current.length >= MAX_ANHAENGE) {
      rmSync(path, { force: true });
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'draft accepted or full meanwhile');
    }
    try {
      const prev = now.plan ?? {};
      const { entry } = deps.store.append({
        task: d.card.task,
        station: 'plan',
        text: now.text,
        ...(now.titel ? { titel: now.titel } : {}),
        autor: null,
        ort: 'Board (Anhang)',
        klick: origin(req),
        plan: { ...prev, anhaenge: [...current, anhang] },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: d.card.task });
      const stored = entry.plan?.anhaenge?.find((a) => a.id === id);
      return { success: true, data: { task: d.card.task, anhang: stored } };
    } catch (err) {
      rmSync(path, { force: true });
      return storeError(err, reply);
    }
  });

  app.get('/api/board/:task/anhang/:id', async (req, reply) => {
    const { task: typed, id } = req.params as { task: string; id: string };
    const d = await draftOf(typed, reply);
    if ('error' in d) return d.error;
    const all = d.entries.flatMap((e) => e.plan?.anhaenge ?? []);
    const a = all.find((x) => x.id === id);
    if (!a) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such attachment');
    }
    const path = deps.store.anhangPath(d.card.task, a.id);
    if (!existsSync(path)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'attachment file missing');
    }
    // Only allowlisted types, never sniffed, sandboxed: an upload cannot run script on this origin.
    const inline = a.mime.startsWith('image/') || a.mime.startsWith('video/');
    reply
      .header('Content-Type', a.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header(
        'Content-Disposition',
        `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`
      )
      // An attachment never changes under its id: the flowchart's previews come from the cache
      // on every re-render instead of a new download.
      .header('Cache-Control', 'private, max-age=86400, immutable');
    // Byte ranges: a video preview (preload=metadata, #t=0.1) seeks instead of downloading it all,
    // and Safari plays a video only from a range-capable route.
    sendFileBody(reply, statSync(path).size, req.headers.range, (range) => ({
      content: createReadStream(path, range),
    }));
    return reply;
  });

  app.post('/api/board/:task/zuweisen', async (req, reply) => {
    const refused = refuseSession(req, reply);
    if (refused) return refused;
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as { an?: unknown };
    const d = await draftOf(typed, reply);
    if ('error' in d) return d.error;
    if (d.flow.plan?.angenommen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'draft already accepted');
    }
    let to: BoardSessionView | null = null;
    if (typeof body.an === 'string' && body.an) {
      const s = ctx.sessions.get(body.an);
      to = s ? sessionView(s as never) : null;
      if (!to) {
        reply.code(404);
        return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such live session');
      }
    } else {
      to = deps.koordinator?.(cardProjekt(d.card)) ?? null;
      if (!to) {
        reply.code(409);
        return createErrorResponse(
          ApiErrorCode.CONFLICT,
          d.card.projektUnklar
            ? 'project unclear: no coordinator, pick a recipient'
            : `project ${d.card.projekt} has no coordinator (board.json) and no recipient given`
        );
      }
    }
    if (!deps.take(PLAN_BUCKET)) return rateLimited(reply);
    try {
      const { entry } = deps.store.append({
        task: d.card.task,
        station: 'zuweisung',
        text: `Zugewiesen an ${to.name}`,
        autor: null,
        ort: 'Board (Zuweisen)',
        klick: origin(req),
        an: { session: to.id, name: to.name },
      });
      const text = auftragText(d, `(Zuweisung per Board. ${herkunft(entry)}. ${KONSOLE_HINWEIS}.)`);
      const posted = postTo(to.id, text, deps);
      let cc: PostResult | null = null;
      // The copy stays inside the card's project: its gf or coordinator, never another project's.
      const gf = deps.gf?.(cardProjekt(d.card)) ?? deps.koordinator?.(cardProjekt(d.card)) ?? null;
      if (gf && gf.id !== to.id) cc = postTo(gf.id, `${text}\n(cc GF: zugewiesen an ${to.name})`, deps);
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: d.card.task });
      return { success: true, data: { task: d.card.task, an: entry.an, posted, cc } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  /**
   * `codeman agent board weitergeben <plan> <an>`: the project's coordinator, or the session the draft is
   * assigned to, hands a not yet accepted draft on to a lead of an area of the same project (an area key,
   * or the lead's name or id) or back to the coordinator. Same entry and mailbox order as Joe's assignment,
   * with the session as author instead of a click. Never Joe's word.
   */
  app.post('/api/board/:task/weitergeben', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as { an?: unknown };
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'handing on comes from a Codeman session (codeman agent board weitergeben); Joe assigns in the board'
      );
    }
    const wer = typeof body.an === 'string' ? body.an.trim() : '';
    if (!wer || wer.length > 100) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'an: an area key, or the name or id of its lead');
    }
    const d = await draftOf(typed, reply);
    if ('error' in d) return d.error;
    // Sync re-read: the draft's current state, not the one the card view was built from.
    const plan = deriveFlow(deps.store.read(d.card.task)).plan;
    if (plan?.angenommen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, `already accepted by ${plan.angenommen.name}`);
    }
    if (d.card.projektUnklar) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'project unclear (not in board.json): Joe assigns it');
    }
    const projekt = cardProjekt(d.card) as string;
    const k = deps.koordinator?.(projekt) ?? null;
    if (!istKoordinator(deps, projekt, from) && plan?.an?.session !== from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `the coordinator of ${projekt} or the session it is assigned to hands it on${plan?.an ? ` (now: ${plan.an.name})` : ''}`
      );
    }
    // The recipient: an area's lead (by area key, or a name/id that is a lead) or the coordinator.
    const bereiche = deps.service.projects().list.find((p) => p.key === projekt)?.bereiche ?? [];
    const leads = bereiche.map((b) => deps.service.leitungOf(projekt, b.key)).filter((s): s is BoardSessionView => !!s);
    const area = bereiche.find((b) => b.key === wer.toLowerCase());
    const to = area ? deps.service.leitungOf(projekt, area.key) : deps.service.sessionDerRolle(wer);
    if (!to) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        area
          ? `area ${area.key} has no running lead (none in board.json, not running, or the name is ambiguous)`
          : `${wer}: no running session (or the name is ambiguous)`
      );
    }
    if (!istKoordinator(deps, projekt, to.id) && !leads.some((s) => s.id === to.id)) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        `${to.name} is neither a lead of an area of ${projekt} nor its coordinator`
      );
    }
    if (plan?.an?.session === to.id) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, `already assigned to ${to.name}`);
    }
    if (!deps.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const self = ctx.sessions.get(from);
    const name = self?.name ?? from.slice(0, 8);
    try {
      const { entry } = deps.store.append({
        task: d.card.task,
        station: 'zuweisung',
        text: `Weitergegeben an ${to.name}`,
        autor: { session: from, name, ...(self?.remote?.hostId ? { host: self.remote.hostId } : {}) },
        ort: 'Board (weitergeben)',
        an: { session: to.id, name: to.name },
      });
      const text = auftragText(
        d,
        `(Weitergegeben von ${name} per Board. Herkunft: Session ${name}. ${KONSOLE_HINWEIS}.)`
      );
      const posted = postTo(to.id, text, deps);
      let cc: PostResult | null = null;
      const gf = deps.gf?.(projekt) ?? k ?? null;
      if (gf && gf.id !== to.id && gf.id !== from)
        cc = postTo(gf.id, `${text}\n(cc GF: weitergegeben an ${to.name})`, deps);
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: d.card.task });
      return { success: true, data: { task: d.card.task, an: entry.an, posted, cc } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post('/api/board/:task/annahme', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as { tw?: unknown; pruefen?: unknown };
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'accepting comes from a Codeman session (codeman agent board annehmen)'
      );
    }
    const dry = body.pruefen === true;
    if (!dry && (typeof body.tw !== 'string' || !UUID_RE.test(body.tw))) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'tw must be the full uuid of the Taskwarrior task you created'
      );
    }
    const d = await draftOf(typed, reply);
    if ('error' in d) return d.error;
    // Sync re-read before the write: two acceptances must not both land.
    const plan = deriveFlow(deps.store.read(d.card.task)).plan;
    if (plan?.angenommen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, `already accepted by ${plan.angenommen.name}`);
    }
    // The assignee accepts; so may the coordinator (it hands drafts on). Nobody else, and an
    // unassigned draft only the coordinator.
    if (!istKoordinator(deps, cardProjekt(d.card), from)) {
      if (!plan?.an) {
        reply.code(409);
        return createErrorResponse(
          ApiErrorCode.CONFLICT,
          'not assigned yet: Joe assigns it first (or the coordinator accepts)'
        );
      }
      if (plan.an.session !== from) {
        reply.code(403);
        return createErrorResponse(ApiErrorCode.FORBIDDEN, `assigned to ${plan.an.name}, not to this session`);
      }
    }
    const session = ctx.sessions.get(from);
    // A dry run checks everything before the caller creates a Taskwarrior task with its wrapper.
    if (dry) {
      return {
        success: true,
        data: {
          task: d.card.task,
          titel: d.plan.titel ?? d.plan.text.split('\n')[0],
          abt: d.plan.plan?.abt ?? null,
          name: session?.name ?? from.slice(0, 8),
          // An unclear plan names no project: the wrapper must not file it under the standard one.
          projekt: d.card.projektUnklar ? null : d.card.projekt,
          projektUnklar: d.card.projektUnklar,
          twProjekt: d.card.projektUnklar ? null : projectByKey(deps.service.projects(), d.card.projekt).twProjekt,
        },
      };
    }
    if (!deps.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const tw = body.tw as string;
    // One task per draft: a task another draft was already accepted into is refused (no silent
    // merge of two drafts into one card); a draft id is never a task id.
    const claimed = deps.store
      .tasks()
      .some((u) => u !== d.card.task && deps.store.read(u).some((e) => e.station === 'annahme' && e.tw === tw));
    if (claimed || deps.store.read(tw).some((e) => e.station === 'plan')) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, `task ${tw.slice(0, 8)} already belongs to another plan`);
    }
    try {
      const { entry } = deps.store.append({
        task: d.card.task,
        station: 'annahme',
        text: `Angenommen, Taskwarrior-Aufgabe ${tw.slice(0, 8)}`,
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
        tw,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: d.card.task });
      return { success: true, data: { task: d.card.task, tw: entry.tw } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  const timer = setInterval(() => {
    try {
      remindOverdue(deps, ctx);
    } catch (err) {
      console.error('[board] reminder failed:', err);
    }
  }, REMIND_EVERY_MS);
  timer.unref?.();
  app.addHook('onClose', async () => clearInterval(timer));
}

/**
 * One reminder to the coordinator per assignment that nobody accepted within PLAN_ACCEPT_MS.
 * Returns the drafts reminded about. Reads only protocol files (no Taskwarrior call).
 */
export function remindOverdue(deps: BoardRouteDeps, ctx: EventPort, now: number = Date.now()): string[] {
  const done: string[] = [];
  for (const task of deps.store.tasks()) {
    const entries = deps.store.read(task);
    if (!entries.some((e) => e.station === 'plan') || istGeloescht(entries)) continue;
    const plan = deriveFlow(entries, { now }).plan;
    if (!plan?.ueberfaellig || plan.erinnert || !plan.an) continue;
    // The plan's own project's coordinator; none there (or the project was removed) → no reminder,
    // never another project's. A plan from before projects has none recorded: the standard project.
    const k = deps.koordinator?.(plan.projekt ?? deps.service.projects().standard);
    if (!k) continue;
    const title = lastPlan(entries)?.titel ?? task.slice(0, 8);
    // Marked as reminded only once the post went out: a failed post is retried next round.
    const sent = postTo(
      k.id,
      `[Board-Erinnerung] Plan ${task.slice(0, 8)} „${title}“ ist seit über 2 h ${plan.an.name} zugewiesen und nicht angenommen. ` +
        `Karte: codeman agent board show ${task.slice(0, 8)}`,
      deps
    );
    if (!sent.ok) continue;
    try {
      deps.store.append({
        task,
        station: 'erinnerung',
        text: `Erinnerung an ${k.name}: seit über 2 h nicht angenommen`,
        autor: null,
      });
    } catch {
      continue;
    }
    ctx.broadcast(BOARD_UPDATED_EVENT, { task });
    done.push(task);
  }
  return done;
}
