/**
 * @fileoverview The store of the S3/S4 lines (`stand-gesendet`, `spielstand`, `spielstand-gemeldet`; board-stand-meldung.ts): one append-only JSONL file per scope under
 * `<board root>/stand/`, a scope being a card (`task:<uuid>`) or a point with a look (`look:<projekt>/<key>`). Nothing in the files of the cards or of the milestones
 * changes, so every older reader of those files stays as it was.
 *
 * Append-only: a line is never rewritten. A file that is full (`MAX_STAND_ZEILEN`) refuses a REPORT of the platform (409) but never loses a record of the board
 * itself (the board's own lines must not fail, or a sent line would go unrecorded); a file that cannot be read is never overwritten.
 *
 * @module board/board-stand-store
 */
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardInputError } from './board-store.js';
import { leseStandZeile, type StandZeileAlle } from './board-stand-meldung.js';

/** Lines per scope: one pick makes a handful (a send, reports, notes); the cap stops a runaway repeat, not a normal card. */
export const MAX_STAND_ZEILEN = 5000;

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
   * Append one line; `id` and `ts` are made here. `streng`: a full file refuses (a report of the platform); otherwise the line goes in whatever the count
   * (a record of the board itself).
   */
  append<T extends NeueZeile>(scope: string, zeile: T, streng = false): T & { id: string; ts: string; v: 1 } {
    if (streng && this.read(scope).length >= MAX_STAND_ZEILEN)
      throw new BoardInputError(`the state lines of this card are full (${MAX_STAND_ZEILEN})`, 'full');
    const file = this.pfad(scope);
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    const voll = { v: 1 as const, id: randomUUID(), ts: this.now().toISOString(), ...zeile, scope };
    appendFileSync(file, `${JSON.stringify(voll)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(scope);
    return voll as never;
  }
}
