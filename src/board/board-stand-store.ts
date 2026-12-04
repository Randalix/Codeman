/**
 * @fileoverview The store of the S3/S4 lines (`stand-gesendet`, `spielstand`, `spielstand-gemeldet`; board-stand-meldung.ts): one append-only JSONL file per scope under
 * `<board root>/stand/`, a scope being a card (`task:<uuid>`) or a point with a look (`look:<projekt>/<key>`). Nothing in the files of the cards or of the milestones
 * changes, so every older reader of those files stays as it was.
 *
 * Append-only: a line is never rewritten, and nothing is ever deleted (no method of the store removes a file or a line). No limit stops a write: a file that grows
 * to `STAND_DATEI_WARN_ZEILEN` lines is warned about by the service (a log line and ONE line to the role bk), and writing and repeating go on. A file that cannot be
 * read is never overwritten; a symbolic link at the folder or at a file is refused, never followed.
 *
 * @module board/board-stand-store
 */
import {
  closeSync,
  constants,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardInputError } from './board-store.js';
import { leseStandZeile, type StandZeileAlle } from './board-stand-meldung.js';

const SCOPE_TASK_RE = /^task:[0-9a-f-]{36}$/;
const SCOPE_LOOK_RE = /^look:([a-z][a-z0-9_-]{0,31})\/([a-z][a-z0-9_-]{0,31})$/;

export const taskScope = (task: string): string => `task:${task}`;
export const lookScope = (projekt: string, key: string): string => `look:${projekt}/${key}`;

/** The file name of a scope; throws for a scope that is none (nothing is ever joined into a path unchecked). */
function dateiName(scope: string): string {
  if (SCOPE_TASK_RE.test(scope)) return `task-${scope.slice(5)}.jsonl`;
  const m = SCOPE_LOOK_RE.exec(scope);
  if (m) return `look-${m[1]}--${m[2]}.jsonl`;
  throw new BoardInputError('invalid scope');
}

function scopeVonName(name: string): string | null {
  let m = /^task-([0-9a-f-]{36})\.jsonl$/.exec(name);
  if (m) return `task:${m[1]}`;
  m = /^look-([a-z][a-z0-9_-]{0,31})--([a-z][a-z0-9_-]{0,31})\.jsonl$/.exec(name);
  return m ? `look:${m[1]}/${m[2]}` : null;
}

/** A line as the caller gives it: everything but what the store makes (`id`, `ts`, `v`) and the scope it is written to. */
export type NeueZeile = StandZeileAlle extends infer Z
  ? Z extends unknown
    ? Omit<Z, 'id' | 'ts' | 'v' | 'scope'>
    : never
  : never;

interface Slot {
  size: number;
  mtimeMs: number;
  zeilen: StandZeileAlle[];
}

export class StandStore {
  private readonly cache = new Map<string, Slot>();

  constructor(
    private readonly root: string,
    private readonly now: () => Date = () => new Date()
  ) {}

  private dir(): string {
    return join(this.root, 'stand');
  }

  private pfad(scope: string): string {
    return join(this.dir(), dateiName(scope));
  }

  /** The lines of a scope, oldest first. */
  read(scope: string): readonly StandZeileAlle[] {
    const file = this.pfad(scope);
    let st: { size: number; mtimeMs: number };
    try {
      // A link at the file is not read (the file is ours or it is nothing).
      if (lstatSync(file).isSymbolicLink()) return [];
      st = statSync(file);
    } catch {
      this.cache.delete(scope);
      return [];
    }
    const hit = this.cache.get(scope);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.zeilen;
    const zeilen: StandZeileAlle[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const z = leseStandZeile(line);
      if (z && z.scope === scope) zeilen.push(z);
    }
    this.cache.set(scope, { size: st.size, mtimeMs: st.mtimeMs, zeilen });
    return zeilen;
  }

  /** Every scope that has a file. */
  scopes(): string[] {
    let names: string[] = [];
    try {
      names = readdirSync(this.dir());
    } catch {
      return [];
    }
    return names.map(scopeVonName).filter((s): s is string => !!s);
  }

  /**
   * Append one line; `id` and `ts` are made here. No cap stops a line (a file that grows is warned about by the service, never stopped).
   */
  append<T extends NeueZeile>(scope: string, zeile: T): T & { id: string; ts: string; v: 1 } {
    const file = this.pfad(scope);
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    // The folder is ours and no link: a symbolic link there (or at the file) is refused, never followed.
    if (lstatSync(this.dir()).isSymbolicLink()) throw new BoardInputError('the state folder is a symbolic link');
    const voll = { v: 1 as const, id: randomUUID(), ts: this.now().toISOString(), ...zeile, scope };
    // One synchronous O_APPEND write per line, as the card store does it (the server is one process: two reports at the same time give two whole lines).
    const fd = openSync(
      file,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
      0o600
    );
    try {
      writeSync(fd, `${JSON.stringify(voll)}\n`);
    } finally {
      closeSync(fd);
    }
    this.cache.delete(scope);
    return voll as never;
  }
}
