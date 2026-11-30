/**
 * @fileoverview Joe's pictures on the board (downstream, Randalix fork).
 *
 *   POST /api/board/:task/joe-bild   multipart, field "bild", one picture per call
 *
 * Joe attaches pictures in the browser to a rework click, to his answer to an approval request
 * and to his comments. No session may upload here (a session header is 403, there is no CLI
 * verb: guard rail). The type comes from the magic bytes alone (PNG, JPEG, WEBP; never SVG or
 * GIF), metadata is stripped (board-bild.ts), the file is stored under a uuid in the card's
 * dateien folder (0600, folder 0700) and is only ever named by the entry that claims it.
 *
 * The upload answers {id, mime, size}. The id waits in a map (an hour, this card, the origin of
 * the upload) until the click or comment names it in `bilder`; the entry then carries refs of the
 * same shape as a Beleg copy, so GET /api/board/:task/kopie/:id serves it unchanged.
 */

import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, rmSync, writeSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { bildPruefen } from '../../board/board-bild.js';
import { MAX_ANHANG_BYTES, MAX_KARTE_BYTES, type BoardRef, type BoardStore } from '../../board/board-store.js';
import type { KlickWeg } from '../../board/board-leitplanke.js';

export const MAX_JOE_BILDER = 6;
const TTL_MS = 3_600_000;

interface Pending {
  task: string;
  quelle: 'browser-ui' | 'api';
  weg: KlickWeg;
  mime: string;
  size: number;
  /** Where the file lies, so an expired or abandoned upload can be removed. */
  pfad: string;
  at: number;
}

/** The host name the refs carry (the board's HOST_RE: letters, digits, dot, dash, underscore). */
export function ownHost(): string {
  return (hostname().split('.')[0] || 'board').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || 'board';
}

/** Uploaded pictures no entry names yet. Only bounds its own size; it never deletes a file. */
export class JoeBilder {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  add(id: string, p: Omit<Pending, 'at'>): void {
    this.sweep();
    this.pending.set(id, { ...p, at: this.now() });
  }

  /**
   * Uploads no entry named within the hour: forgotten and their files removed. They are this
   * route's own files that no entry refers to, so removing them breaks no protocol; it keeps
   * abandoned drafts from filling the card's 50 MB.
   */
  sweep(): void {
    const t = this.now();
    for (const [k, v] of this.pending) {
      if (t - v.at <= TTL_MS) continue;
      this.pending.delete(k);
      rmSync(v.pfad, { force: true });
    }
  }

  /** The entry failed: the pictures it would have named are removed (only still-pending ones). */
  release(ids: readonly string[]): void {
    for (const id of ids) {
      const p = this.pending.get(id);
      if (!p) continue;
      this.pending.delete(id);
      rmSync(p.pfad, { force: true });
    }
  }

  /**
   * The refs for the ids a click or comment names, or an error text. Every id must be a picture
   * uploaded for this card from the same origin, not expired and named once. Nothing is consumed
   * here: `done` does that once the entry is stored.
   */
  claim(
    ids: unknown,
    task: string,
    quelle: 'browser-ui' | 'api',
    store: BoardStore
  ): { refs: BoardRef[]; ids: string[] } | { fehler: string } {
    if (ids === undefined) return { refs: [], ids: [] };
    if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string'))
      return { fehler: 'bilder must be an array of ids' };
    if (ids.length > MAX_JOE_BILDER) return { fehler: `at most ${MAX_JOE_BILDER} pictures` };
    this.sweep();
    const t = this.now();
    const refs: BoardRef[] = [];
    for (const id of ids as string[]) {
      const p = this.pending.get(id);
      if (!p || t - p.at > TTL_MS || p.task !== task || p.quelle !== quelle) {
        return { fehler: 'bilder: not a picture uploaded for this card (or expired)' };
      }
      if ((ids as string[]).indexOf(id) !== (ids as string[]).lastIndexOf(id))
        return { fehler: 'bilder: duplicate id' };
      refs.push({
        art: 'datei',
        host: ownHost(),
        pfad: store.anhangPath(task, id),
        kopie: { id, mime: p.mime, size: p.size },
      });
    }
    return { refs, ids: ids as string[] };
  }

  /** The entry is stored: the pictures are named now. */
  done(ids: readonly string[]): void {
    for (const id of ids) this.pending.delete(id);
  }
}

/** " Bilder: <pfad>, <pfad>" for a mailbox line; empty without pictures. */
export function bilderZeile(refs: readonly BoardRef[] | undefined): string {
  const pfade = (refs ?? []).flatMap((r) => (r.art === 'datei' && r.kopie ? [r.pfad] : []));
  return pfade.length ? `Bilder: ${pfade.join(', ')}` : '';
}

export interface JoeBildDeps {
  store: BoardStore;
  /** Taskwarrior-independent write resolve (the same one the other writes use). */
  resolveTask: (typed: string) => Promise<{ task: string } | { code: number; body: unknown }>;
  cardBytes: (task: string) => number;
  take: (key: string) => boolean;
  bilder: JoeBilder;
  origin: (req: FastifyRequest) => { quelle: 'browser-ui' | 'api'; weg: KlickWeg };
  hasSessionHeader: (req: FastifyRequest) => boolean;
}

export function registerJoeBildRoute(app: FastifyInstance, deps: JoeBildDeps): void {
  app.post('/api/board/:task/joe-bild', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    // Any session header refuses, resolvable or not: an agent uploads nothing here.
    if (deps.hasSessionHeader(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'pictures from Joe come from the board in the browser');
    }
    if (!String(req.headers['content-type'] ?? '').includes('multipart/form-data')) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected multipart/form-data with field "bild"');
    }
    const r = await deps.resolveTask(typed);
    if (!('task' in r)) {
      reply.code(r.code);
      return r.body;
    }
    const origin = deps.origin(req);
    const declared = Number(req.headers['content-length'] ?? 0);
    if (
      deps.cardBytes(r.task) + Math.min(Number.isFinite(declared) ? declared : 0, MAX_ANHANG_BYTES) >
      MAX_KARTE_BYTES
    ) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'card limit 50 MB reached');
    }
    if (!deps.take(`joebild:${origin.quelle}:${origin.weg}`)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many pictures (30 per 10 min)');
    }
    let part: import('@fastify/multipart').MultipartFile | undefined;
    let raw: Buffer;
    try {
      part = await req.file({ limits: { fileSize: MAX_ANHANG_BYTES, files: 1 }, throwFileSizeLimit: false });
      if (!part || part.fieldname !== 'bild') {
        if (part) part.file.resume();
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected one picture in field "bild"');
      }
      raw = await part.toBuffer();
    } catch {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'invalid multipart payload');
    }
    if (part.file.truncated) {
      reply.code(413);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'picture larger than 10 MB');
    }
    const bild = bildPruefen(raw);
    if ('fehler' in bild) {
      reply.code(bild.fehler === 'typ' ? 415 : 422);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, bild.text);
    }
    const id = randomUUID();
    let path: string;
    try {
      path = deps.store.anhangPath(r.task, id);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const fd = openSync(path, 'wx', 0o600);
      try {
        writeSync(fd, bild.data);
      } finally {
        closeSync(fd);
      }
    } catch {
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not store the picture');
    }
    // Concurrent uploads may have filled the card meanwhile: the stored total decides.
    if (deps.cardBytes(r.task) > MAX_KARTE_BYTES) {
      rmSync(path, { force: true });
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'card limit 50 MB reached');
    }
    deps.bilder.add(id, { task: r.task, ...origin, mime: bild.mime, size: bild.data.length, pfad: path });
    return { success: true, data: { id, mime: bild.mime, size: bild.data.length } };
  });
}
