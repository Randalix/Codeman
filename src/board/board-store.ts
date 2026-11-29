/**
 * @fileoverview Problem board protocol store (downstream, Randalix fork).
 *
 * One append-only JSONL file per problem: `<data-dir>/board/<task-uuid>.jsonl`, where the
 * task uuid is the problem's Taskwarrior task. A line is one station entry (cause, finding,
 * fix, evidence, note) written by an agent through `codeman agent board …`, or an approval /
 * rework click from the board in the browser. Nothing is ever rewritten or deleted: a later
 * entry supersedes an earlier one only in how the board DERIVES its state (board-flow.ts).
 *
 * Writes are synchronous `appendFileSync` (O_APPEND), one line per call. The server is one
 * process, so writes to one file never interleave. Reads are cached per file and re-read when
 * its size or mtime changed. A line that does not parse or fails validation is skipped, never
 * fatal: one bad line must not hide a problem's whole history.
 *
 * ⚠️ Codeman has no password. Every entry, the approval clicks included, may come from any
 * local process; `autor` is what the server resolved from the caller's session header, a hint
 * and never proof. An entry here is never Joe's word.
 */

import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/instance.js';

/** Stations an agent writes (CLI). */
export const AGENT_STATIONS = ['ursache', 'befund', 'fix', 'beleg', 'notiz'] as const;
/** Stations only the board's clicks write (browser). */
export const CLICK_STATIONS = ['abnahme', 'nachbessern'] as const;
export type AgentStation = (typeof AGENT_STATIONS)[number];
export type ClickStation = (typeof CLICK_STATIONS)[number];
export type BoardStation = AgentStation | ClickStation;

export const MAX_TEXT_CHARS = 2000;
export const MAX_TITLE_CHARS = 120;
export const MAX_REFS = 10;
export const MAX_ENTRIES_PER_PROBLEM = 300;
export const MAX_PATH_CHARS = 1024;

export type BoardRef = { art: 'datei'; host: string; pfad: string } | { art: 'commit'; sha: string; repo?: string };

export interface BoardAuthor {
  session: string;
  name: string;
  host?: string;
}

export interface BoardEntry {
  v: 1;
  id: string;
  ts: string;
  task: string;
  station: BoardStation;
  text: string;
  refs: BoardRef[];
  /** Resolved from the calling session; null for a click in the browser. */
  autor: BoardAuthor | null;
  /** Where a click came from ("Board (Kopfzeile)", "Board (am Beleg)", …); absent for CLI entries. */
  ort?: string;
  /** Optional problem title, used only while Taskwarrior does not know the task. */
  titel?: string;
  /** For a click: where the request came from (the board UI marks its own requests) plus UA/IP. */
  klick?: BoardClickOrigin;
}

export interface BoardClickOrigin {
  quelle: 'browser-ui' | 'api';
  ua?: string;
  ip?: string;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA_RE = /^[0-9a-f]{4,40}$/i;
const HOST_RE = /^[A-Za-z0-9._-]{1,64}$/;
const REPO_RE = /^[A-Za-z0-9._/-]{1,100}$/;
// Control characters except newline and tab.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/;

const CONTROL_RE_G = new RegExp(CONTROL_RE.source + '|\\n|\\t', 'g');

const STATIONS = new Set<string>([...AGENT_STATIONS, ...CLICK_STATIONS]);

/** Why a text is refused, or null. */
export function textProblem(text: unknown, max: number, field: string): string | null {
  if (typeof text !== 'string') return `${field} must be a string`;
  if (!text.trim()) return `${field} is empty`;
  if (text.length > max) return `${field} is longer than ${max} characters`;
  if (CONTROL_RE.test(text)) return `${field} contains control characters`;
  return null;
}

/** Validate one ref; returns the normalized ref or an error. */
export function normalizeRef(raw: unknown): BoardRef | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'ref must be an object' };
  const r = raw as Record<string, unknown>;
  if (r.art === 'datei') {
    if (typeof r.host !== 'string' || !HOST_RE.test(r.host)) return { error: 'ref host is invalid' };
    if (typeof r.pfad !== 'string' || !r.pfad.startsWith('/') || r.pfad.length > MAX_PATH_CHARS) {
      return { error: 'ref pfad must be an absolute path' };
    }
    if (CONTROL_RE.test(r.pfad) || r.pfad.includes('\n')) return { error: 'ref pfad contains control characters' };
    return { art: 'datei', host: r.host, pfad: r.pfad };
  }
  if (r.art === 'commit') {
    if (typeof r.sha !== 'string' || !SHA_RE.test(r.sha)) return { error: 'ref sha must be 4-40 hex characters' };
    if (r.repo !== undefined && (typeof r.repo !== 'string' || !REPO_RE.test(r.repo))) {
      return { error: 'ref repo is invalid' };
    }
    return r.repo
      ? { art: 'commit', sha: r.sha.toLowerCase(), repo: r.repo }
      : { art: 'commit', sha: r.sha.toLowerCase() };
  }
  return { error: 'ref art must be datei or commit' };
}

/** Parse one stored line; null when it is not a valid entry. */
export function parseEntryLine(line: string, task: string): BoardEntry | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const e = o as Partial<BoardEntry>;
  if (e.v !== 1 || typeof e.id !== 'string' || typeof e.ts !== 'string' || e.task !== task) return null;
  if (typeof e.station !== 'string' || !STATIONS.has(e.station)) return null;
  if (typeof e.text !== 'string' || !Array.isArray(e.refs)) return null;
  if (Number.isNaN(Date.parse(e.ts))) return null;
  const refs: BoardRef[] = [];
  for (const r of e.refs) {
    const n = normalizeRef(r);
    if ('error' in n) return null;
    refs.push(n);
  }
  let autor: BoardAuthor | null = null;
  if (
    e.autor &&
    typeof e.autor === 'object' &&
    typeof e.autor.session === 'string' &&
    typeof e.autor.name === 'string'
  ) {
    autor = { session: e.autor.session, name: e.autor.name };
    if (typeof e.autor.host === 'string') autor.host = e.autor.host;
  }
  const entry: BoardEntry = { v: 1, id: e.id, ts: e.ts, task, station: e.station, text: e.text, refs, autor };
  if (typeof e.ort === 'string') entry.ort = e.ort;
  if (typeof e.titel === 'string') entry.titel = e.titel;
  if (e.klick && typeof e.klick === 'object' && (e.klick.quelle === 'browser-ui' || e.klick.quelle === 'api')) {
    entry.klick = { quelle: e.klick.quelle };
    if (typeof e.klick.ua === 'string') entry.klick.ua = e.klick.ua;
    if (typeof e.klick.ip === 'string') entry.klick.ip = e.klick.ip;
  }
  return entry;
}

export interface AppendInput {
  task: string;
  station: BoardStation;
  text: string;
  refs?: unknown[];
  autor: BoardAuthor | null;
  ort?: string;
  titel?: string;
  klick?: BoardClickOrigin;
}

export class BoardInputError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'full' = 'invalid'
  ) {
    super(message);
  }
}

interface CacheSlot {
  size: number;
  mtimeMs: number;
  entries: BoardEntry[];
}

export class BoardStore {
  private readonly cache = new Map<string, CacheSlot>();
  private readonly now: () => Date;

  constructor(
    private readonly dir: string = dataPath('board'),
    options: { now?: () => Date } = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  private fileOf(task: string): string {
    if (!UUID_RE.test(task)) throw new BoardInputError('task must be a full lowercase task uuid');
    return join(this.dir, `${task}.jsonl`);
  }

  /** Every task uuid that has a protocol file. */
  tasks(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    return names
      .filter((n) => n.endsWith('.jsonl'))
      .map((n) => n.slice(0, -'.jsonl'.length))
      .filter((n) => UUID_RE.test(n))
      .sort();
  }

  /** The entries of one problem, oldest first (file order). */
  read(task: string): BoardEntry[] {
    const file = this.fileOf(task);
    let st: { size: number; mtimeMs: number };
    try {
      st = statSync(file);
    } catch {
      this.cache.delete(task);
      return [];
    }
    const slot = this.cache.get(task);
    if (slot && slot.size === st.size && slot.mtimeMs === st.mtimeMs) return slot.entries;
    const entries: BoardEntry[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const e = parseEntryLine(line, task);
      if (e) entries.push(e);
    }
    this.cache.set(task, { size: st.size, mtimeMs: st.mtimeMs, entries });
    return entries;
  }

  /** Validate and append one entry; returns it with its 1-based number in the protocol. */
  append(input: AppendInput): { entry: BoardEntry; nr: number } {
    const file = this.fileOf(input.task);
    if (!STATIONS.has(input.station)) throw new BoardInputError(`unknown station: ${String(input.station)}`);
    const why = textProblem(input.text, MAX_TEXT_CHARS, 'text');
    if (why) throw new BoardInputError(why);
    const rawRefs = input.refs ?? [];
    if (!Array.isArray(rawRefs) || rawRefs.length > MAX_REFS) throw new BoardInputError(`at most ${MAX_REFS} refs`);
    const refs: BoardRef[] = [];
    for (const r of rawRefs) {
      const n = normalizeRef(r);
      if ('error' in n) throw new BoardInputError(n.error);
      refs.push(n);
    }
    if (input.titel !== undefined) {
      const t = textProblem(input.titel, MAX_TITLE_CHARS, 'titel');
      if (t) throw new BoardInputError(t);
      if (input.titel.includes('\n')) throw new BoardInputError('titel must be one line');
    }
    if (input.ort !== undefined) {
      const o = textProblem(input.ort, 60, 'ort');
      if (o) throw new BoardInputError(o);
    }
    const existing = this.read(input.task);
    if (existing.length >= MAX_ENTRIES_PER_PROBLEM) {
      throw new BoardInputError(`problem has ${MAX_ENTRIES_PER_PROBLEM} entries already`, 'full');
    }
    const entry: BoardEntry = {
      v: 1,
      id: randomUUID(),
      ts: this.now().toISOString(),
      task: input.task,
      station: input.station,
      text: input.text,
      refs,
      autor: input.autor,
    };
    if (input.ort !== undefined) entry.ort = input.ort;
    if (input.titel !== undefined) entry.titel = input.titel;
    if (input.klick) {
      entry.klick = { quelle: input.klick.quelle };
      // Header values are untrusted: strip control characters and cap them.
      if (input.klick.ua) entry.klick.ua = input.klick.ua.replace(CONTROL_RE_G, '').slice(0, 300);
      if (input.klick.ip) entry.klick.ip = input.klick.ip.replace(CONTROL_RE_G, '').slice(0, 64);
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(input.task);
    return { entry, nr: existing.length + 1 };
  }
}

/** Sliding-window write limit per key (a session id, or "browser"). */
export class BoardRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max = 30,
    private readonly windowMs = 10 * 60_000,
    private readonly now: () => number = Date.now
  ) {}

  /** Records a hit and returns true, or returns false when the key is over its limit. */
  take(key: string): boolean {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(t);
    this.hits.set(key, list);
    return true;
  }
}
