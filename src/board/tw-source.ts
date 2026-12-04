/**
 * @fileoverview Read-only Taskwarrior source for the problem board (downstream, Randalix fork).
 *
 * Taskwarrior is reached ONLY through the agents' wrapper (an ssh forced command: one JSON
 * object on stdin, one JSON answer on stdout), and only with `list` (tag `problem`). The
 * board never writes there: status changes stay with the wrapper's own callers.
 *
 * The wrapper's read budget is shared, so this source:
 * - reads only when asked (the open panel or a CLI call), never on a timer;
 * - caches the answer for `ttlMs` (default 60 s);
 * - runs at most one read at a time (concurrent callers share the in-flight promise);
 * - on failure keeps serving the last good list, marked `stale`.
 *
 * Configuration: `<data-dir>/board.json`, `{ "taskwarrior": { "argv": [...], "limit": 200 } }`.
 * `argv` is the full command, run without a shell (e.g. ssh with the read-only key the
 * platform hands out). Without it the source answers `unconfigured` and reads nothing.
 * `"taskwarrior": "aus"` (after the import, Stufe 2) switches it off for good: the source answers
 * `aus`, never reads, and the board's own store is the only truth.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dataPath } from '../config/instance.js';
import { UUID_RE } from './board-store.js';

export interface TwTask {
  uuid: string;
  description: string;
  project?: string;
  status: string;
  tags: string[];
  owner?: string;
  entry?: string;
  modified?: string;
  /** Finished at (completed tasks). */
  end?: string;
  /** Taskwarrior `depends`: tasks this one needs first ("braucht"), full uuids. */
  depends?: string[];
}

/** Recently finished problem tasks for the project map: read on demand, cached. */
export interface TwDoneSnapshot {
  /** `nicht-unterstuetzt`: the wrapper has no such command yet (or answered with other tasks). */
  state: 'ok' | 'nicht-unterstuetzt' | 'error' | 'unconfigured' | 'aus';
  tasks: TwTask[];
  fetchedAt: number | null;
  tage: number;
  error?: string;
}

export type TwState = 'ok' | 'stale' | 'error' | 'unconfigured' | 'aus';

export interface TwSnapshot {
  state: TwState;
  tasks: TwTask[];
  /** Epoch ms of the last successful read; null when there never was one. */
  fetchedAt: number | null;
  error?: string;
}

export interface BoardConfig {
  /** `"aus"`: Taskwarrior is switched off (the board's store is the only source). */
  taskwarrior?: { argv?: string[]; limit?: number } | 'aus';
  /** Session (name or 8+ id prefix) that gets a copy of a rework when the owner sleeps or is gone. */
  koordinator?: string | string[];
  /** cc for board assignments (a session name); falls back to the coordinator. */
  gf?: string;
  /** Projects (board-projects.ts); without it the top-level koordinator/gf are project `neon`. */
  projekte?: Record<string, unknown>;
  standard?: string;
  /** Evening list time "HH:MM" (server-local); absent = 21:00, `null` = off (board-abendliste.ts). */
  abendliste?: string | null;
  /** Browser notification "Board: wartet auf dich"; absent = on, `false` = off (board-melder.ts). */
  benachrichtigung?: boolean;
  /** Folder of the level maps (`Lxx/Lxx.json`, `transform.json`, `Lxx.png`); only an absolute path switches them on. */
  levelkarten?: string;
  /** `false` switches the required state of a picture off (`board entscheidung` / `board abnahme`); absent or invalid = on (board-stand-pflicht.ts). */
  stand_pflicht?: boolean;
  /** Roles the board writes to (S3/S4): `{ gf, bk }`, a session name or id prefix each; read at every use (board-projects.ts `loadRollen`). */
  rollen?: { gf?: string; bk?: string };
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type ExecFn = (argv: string[], stdin: string, timeoutMs: number) => Promise<ExecResult>;

const MAX_STDOUT = 4 * 1024 * 1024;

/** Run `argv` without a shell, write `stdin`, collect output (capped), kill on timeout. */
export const defaultExec: ExecFn = (argv, stdin, timeoutMs) =>
  new Promise((resolve) => {
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: String(err) });
      return;
    }
    let out = '';
    let err = '';
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout: out, stderr: err });
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      err += '\ntimeout';
      finish(null);
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      if (out.length < MAX_STDOUT) out += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (err.length < 64 * 1024) err += d.toString('utf8');
    });
    child.on('error', (e) => {
      err += String(e);
      finish(null);
    });
    child.on('close', (code) => finish(code));
    child.stdin.on('error', () => {
      /* the wrapper may exit before reading; the close handler reports it */
    });
    child.stdin.end(stdin);
  });

export function loadBoardConfig(path: string = dataPath('board.json')): BoardConfig | null {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return o && typeof o === 'object' ? (o as BoardConfig) : null;
  } catch {
    return null;
  }
}

/** Taskwarrior switched off in board.json (`"taskwarrior": "aus"`). */
export function twAus(cfg: BoardConfig | null): boolean {
  return cfg?.taskwarrior === 'aus';
}

/** The wrapper command and list limit, or null (not configured, or switched off). */
function twArgv(cfg: BoardConfig | null): { argv: string[]; limit: number } | null {
  const tw = cfg?.taskwarrior;
  if (!tw || typeof tw !== 'object') return null;
  const argv = tw.argv;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === 'string' && a.length > 0))
    return null;
  return { argv, limit: Math.min(Math.max(Number(tw.limit) || 200, 1), 200) };
}

/** Only the exact form the wrapper and `start --owner` write: one token, nothing after it (no free-text notes). */
const OWNER_ANNOTATION_RE = /^owner[\s:=]+([\w.@-]+)\s*$/i;

/** One task object from the wrapper's answer (Taskwarrior export shape), or null. */
export function parseTwTask(raw: unknown): TwTask | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.uuid !== 'string' || typeof t.description !== 'string') return null;
  // One malformed row must not break the whole board (store paths need a full uuid).
  if (!UUID_RE.test(t.uuid.toLowerCase())) return null;
  const tags = Array.isArray(t.tags) ? t.tags.filter((x): x is string => typeof x === 'string') : [];
  const task: TwTask = {
    uuid: t.uuid.toLowerCase(),
    description: t.description,
    status: typeof t.status === 'string' ? t.status : 'pending',
    tags,
  };
  if (typeof t.project === 'string') task.project = t.project;
  if (typeof t.entry === 'string') task.entry = t.entry;
  if (typeof t.modified === 'string') task.modified = t.modified;
  if (typeof t.end === 'string') task.end = t.end;
  // Taskwarrior exports depends as an array (2.6+) or a comma list (older).
  const deps = Array.isArray(t.depends) ? t.depends : typeof t.depends === 'string' ? t.depends.split(',') : [];
  const dl = deps
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim().toLowerCase())
    .filter((x) => UUID_RE.test(x));
  if (dl.length) task.depends = [...new Set(dl)].slice(0, 50);
  // Owner annotations (the wrapper writes one at creation, `start --owner` adds one per takeover);
  // the newest by its `entry` time, equal or missing times keep the export order (later = newer).
  const owners: string[] = [];
  let best: { owner: string; entry: string } | null = null;
  for (const a of Array.isArray(t.annotations) ? t.annotations : []) {
    const o = a && typeof a === 'object' ? (a as { description?: unknown; entry?: unknown }) : null;
    const m = typeof o?.description === 'string' ? OWNER_ANNOTATION_RE.exec(o.description.trim()) : null;
    if (!m) continue;
    owners.push(m[1].toLowerCase());
    const entry = typeof o?.entry === 'string' ? o.entry : '';
    if (!best || entry >= best.entry) best = { owner: m[1], entry };
  }
  const field = typeof t.owner === 'string' ? t.owner.trim() : '';
  // A takeover leaves the field on an earlier owner (one of the annotations): the newest annotation
  // wins. A field naming someone no annotation mentions was set by hand later: the field wins.
  if (best && (!field || owners.includes(field.toLowerCase()))) task.owner = best.owner;
  else if (field) task.owner = field;
  return task;
}

/** The wrapper's stdout → tasks, or an error message. */
export function parseWrapperAnswer(stdout: string): TwTask[] | { error: string } {
  let o: unknown;
  try {
    o = JSON.parse(stdout.trim());
  } catch {
    return { error: 'wrapper answer is not JSON' };
  }
  if (!o || typeof o !== 'object') return { error: 'wrapper answer is not an object' };
  const a = o as { ok?: unknown; ergebnis?: unknown; fehler?: unknown };
  if (typeof a.fehler === 'string') return { error: `wrapper: ${a.fehler.slice(0, 200)}` };
  let list: unknown = a.ergebnis;
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    const inner = (list as { tasks?: unknown; aufgaben?: unknown }).tasks ?? (list as { aufgaben?: unknown }).aufgaben;
    list = inner;
  }
  if (!Array.isArray(list)) return { error: 'wrapper answer has no task list' };
  return list.map(parseTwTask).filter((t): t is TwTask => t !== null);
}

export interface TwSourceOptions {
  loadConfig?: () => BoardConfig | null;
  exec?: ExecFn;
  now?: () => number;
  ttlMs?: number;
  timeoutMs?: number;
}

export class TwSource {
  private last: TwSnapshot = { state: 'unconfigured', tasks: [], fetchedAt: null };
  private lastAttemptAt: number | null = null;
  private inFlight: Promise<TwSnapshot> | null = null;
  private readonly loadConfig: () => BoardConfig | null;
  private readonly exec: ExecFn;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly timeoutMs: number;
  /** Reads actually started (tests and the budget note in the panel). */
  reads = 0;

  constructor(options: TwSourceOptions = {}) {
    this.loadConfig = options.loadConfig ?? (() => loadBoardConfig());
    this.exec = options.exec ?? defaultExec;
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? 60_000;
    this.timeoutMs = options.timeoutMs ?? 70_000;
  }

  /** The cached list when it is younger than the TTL, else one (shared) read. */
  async get(): Promise<TwSnapshot> {
    if (this.inFlight) return this.inFlight;
    // A failed read is also cached for the TTL: an unreachable wrapper is not retried per request.
    if (this.lastAttemptAt !== null && this.now() - this.lastAttemptAt < this.ttlMs) return this.last;
    this.inFlight = this.read().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /**
   * A read past the TTL (a write names a uuid the cached list does not know yet): at most one
   * per `minGapMs`, shared with a read already running.
   */
  async refresh(minGapMs = 5_000): Promise<TwSnapshot> {
    if (this.inFlight) return this.inFlight;
    if (this.lastAttemptAt !== null && this.now() - this.lastAttemptAt < minGapMs) return this.last;
    this.inFlight = this.read().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private extra = new Map<string, { at: number; snap: TwDoneSnapshot; inFlight?: Promise<TwDoneSnapshot> }>();
  /** How long side lists (finished tasks, milestones) are kept: they change slowly, each read is a wrapper call. */
  static readonly SIDE_TTL_MS = 5 * 60_000;

  /**
   * One cached side list through the wrapper's read key. A wrapper without the command answers
   * with an error or with tasks of another status: then `nicht-unterstuetzt`, nothing from it.
   */
  private async side(
    key: string,
    payload: Record<string, unknown>,
    accept: (t: TwTask) => boolean,
    tage = 0
  ): Promise<TwDoneSnapshot> {
    const hit = this.extra.get(key);
    if (hit?.inFlight) return hit.inFlight;
    if (hit && this.now() - hit.at < TwSource.SIDE_TTL_MS) return hit.snap;
    const cfg = this.loadConfig();
    if (twAus(cfg)) return { state: 'aus', tasks: [], fetchedAt: null, tage };
    const conf = twArgv(cfg);
    if (!conf) return { state: 'unconfigured', tasks: [], fetchedAt: null, tage };
    const { argv, limit } = conf;
    const at = this.now();
    this.reads++;
    const run = (async (): Promise<TwDoneSnapshot> => {
      const res = await this.exec(argv, JSON.stringify({ cmd: 'list', ...payload, limit }), this.timeoutMs);
      const parsed = res.code === 0 ? parseWrapperAnswer(res.stdout) : { error: describeExecFailure(res) };
      if (Array.isArray(parsed)) {
        return parsed.every(accept)
          ? { state: 'ok', tasks: parsed, fetchedAt: this.now(), tage }
          : { state: 'nicht-unterstuetzt', tasks: [], fetchedAt: null, tage };
      }
      const unknown = /unbekannt|unknown|nicht unterstützt|not supported|unsupported/i.test(parsed.error);
      return {
        state: unknown ? 'nicht-unterstuetzt' : 'error',
        tasks: hit?.snap.tasks ?? [],
        fetchedAt: hit?.snap.fetchedAt ?? null,
        tage,
        error: parsed.error,
      };
    })();
    this.extra.set(key, { at, snap: hit?.snap ?? { state: 'error', tasks: [], fetchedAt: null, tage }, inFlight: run });
    const snap = await run.finally(() => {
      const cur = this.extra.get(key);
      if (cur) delete cur.inFlight;
    });
    this.extra.set(key, { at, snap });
    return snap;
  }

  /** Problem tasks finished in the last `tage` days (≤ 30). Wrapper v8.5 filters by status; the window is cut here by `end`. */
  async erledigt(tage = 14): Promise<TwDoneSnapshot> {
    const n = Math.min(Math.max(Math.round(tage) || 14, 1), 30);
    const snap = await this.side(
      'erledigt',
      { tag: 'problem', status: 'completed' },
      (t) => t.status === 'completed',
      n
    );
    const since = this.now() - n * 86_400_000;
    return { ...snap, tage: n, tasks: snap.tasks.filter((t) => !t.end || !(twTime(t.end) < since)) };
  }

  /** Milestone tasks (tag `meilenstein`), open and finished: two cached reads. */
  async meilensteine(): Promise<TwDoneSnapshot> {
    const open = await this.side('ms-offen', { tag: 'meilenstein' }, (t) => t.tags.includes('meilenstein'));
    const done = await this.side(
      'ms-fertig',
      { tag: 'meilenstein', status: 'completed' },
      (t) => t.tags.includes('meilenstein') && t.status === 'completed'
    );
    const byId = new Map<string, TwTask>();
    for (const t of [...open.tasks, ...done.tasks]) byId.set(t.uuid, t);
    return { ...open, tasks: [...byId.values()] };
  }

  /** What is known right now, without reading. */
  peek(): TwSnapshot {
    return this.last;
  }

  /** At least one read finished (ok, error or unconfigured), so `peek()` is not just the initial value. */
  get attempted(): boolean {
    return this.readDone;
  }

  private readDone = false;

  private async read(): Promise<TwSnapshot> {
    try {
      return await this.readOnce();
    } finally {
      this.readDone = true;
    }
  }

  private async readOnce(): Promise<TwSnapshot> {
    const cfg = this.loadConfig();
    // Switched off: nothing from the last read survives (no second truth next to the store).
    const conf = twAus(cfg) ? null : twArgv(cfg);
    if (!conf) {
      this.last = { state: twAus(cfg) ? 'aus' : 'unconfigured', tasks: [], fetchedAt: null };
      this.lastAttemptAt = null; // a config written later is picked up on the next request
      return this.last;
    }
    const { argv, limit } = conf;
    this.lastAttemptAt = this.now();
    this.reads++;
    const res = await this.exec(argv, JSON.stringify({ cmd: 'list', tag: 'problem', limit }), this.timeoutMs);
    const parsed = res.code === 0 ? parseWrapperAnswer(res.stdout) : { error: describeExecFailure(res) };
    if (Array.isArray(parsed)) {
      this.last = { state: 'ok', tasks: parsed, fetchedAt: this.now() };
    } else {
      this.last = {
        state: this.last.fetchedAt !== null ? 'stale' : 'error',
        tasks: this.last.tasks,
        fetchedAt: this.last.fetchedAt,
        error: parsed.error,
      };
    }
    return this.last;
  }
}

/** Taskwarrior's compact time (20261129T101500Z) or ISO → epoch ms (NaN when unreadable). */
function twTime(v: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.parse(v);
}

function describeExecFailure(res: ExecResult): string {
  const fromJson = parseWrapperAnswer(res.stdout);
  if (!Array.isArray(fromJson) && fromJson.error.startsWith('wrapper:')) {
    return `${fromJson.error} (exit ${res.code ?? 'none'})`;
  }
  const tail = res.stderr.trim().split('\n').slice(-1)[0] ?? '';
  return `wrapper exit ${res.code ?? 'none'}${tail ? `: ${tail.slice(0, 200)}` : ''}`;
}
