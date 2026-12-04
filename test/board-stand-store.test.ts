/**
 * @fileoverview The store of the S3/S4 lines (board-stand-store.ts; Auftrag-Nachtrag 1): file names only from checked ids (`../`, `/`, NUL, too long are refused for the card
 * and for the look key), one whole line per write also for two writes at the same time, the folder 0700 and the files 0600, no symbolic link at the folder or at a file
 * (never followed), nothing ever deleted (the store has no way to), no cap that stops a write, and a line that is no line is ignored on reading.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandStore, lookScope, taskScope } from '../src/board/board-stand-store.js';
import {
  STAND_DATEI_WARN_ZEILEN,
  STAND_WIEDERHOLUNG_MS,
  STAND_WIEDERHOLUNG_SPAET_MS,
} from '../src/board/board-stand-meldung.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const EV = 'a0a0a0a0-1111-4222-8333-444455556666';
const KO = 'c0c0c0c0-1111-4222-8333-444455556666';
const gemeldet = (basis: string) => ({
  art: 'spielstand-gemeldet' as const,
  ereignis: EV,
  kopie: KO,
  was: 'offen48' as const,
  basis,
});

describe('StandStore', () => {
  let dir: string;
  let s: StandStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-stand-store-'));
    s = new StandStore(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const dateien = () => (existsSync(join(dir, 'stand')) ? readdirSync(join(dir, 'stand')).sort() : []);

  it('a card scope and a look scope write to their own files, named from the checked ids', () => {
    s.append(taskScope(T), gemeldet('a'));
    s.append(lookScope('neon', 'au-sedan'), gemeldet('b'));
    expect(dateien()).toEqual([`look-neon--au-sedan.jsonl`, `task-${T}.jsonl`]);
    expect(s.scopes().sort()).toEqual([`look:neon/au-sedan`, `task:${T}`]);
    expect(s.read(taskScope(T))).toHaveLength(1);
  });
  it.each([
    ['../ in the card id', `task:../../etc/passwd`],
    ['a slash in the card id', `task:${T.slice(0, 20)}/x`],
    ['a NUL in the card id', `task:${T.slice(0, 35)}\u0000`],
    ['a too long card id', `task:${T}${'0'.repeat(200)}`],
    ['a short card id', `task:abc`],
    ['../ as the look project', 'look:../x/au'],
    ['../ as the look key', 'look:neon/../../x'],
    ['a slash in the look key', 'look:neon/a/b'],
    ['a NUL in the look key', 'look:neon/au\u0000x'],
    ['a too long look key', `look:neon/a${'b'.repeat(40)}`],
    ['an upper-case look key', 'look:neon/AU-sedan'],
    ['no kind', `${T}`],
    ['an empty scope', ''],
  ])('refused (nothing written, nothing read): %s', (_n, scope) => {
    expect(() => s.append(scope, gemeldet('x'))).toThrow(/invalid scope/);
    expect(() => s.read(scope)).toThrow(/invalid scope/);
    expect(dateien()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });
  it('a file with a name that is no scope lies there and is never listed or read', () => {
    mkdirSync(join(dir, 'stand'), { recursive: true });
    writeFileSync(join(dir, 'stand', '..evil.jsonl'), '{}\n');
    writeFileSync(join(dir, 'stand', 'task-xyz.jsonl'), '{}\n');
    s.append(taskScope(T), gemeldet('a'));
    expect(s.scopes()).toEqual([`task:${T}`]);
  });
  it('two writes at the same time: both whole lines are there, the file parses line by line, no line is torn', async () => {
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => Promise.resolve().then(() => s.append(taskScope(T), gemeldet(`b${i}`))))
    );
    const text = readFileSync(join(dir, 'stand', `task-${T}.jsonl`), 'utf8');
    const lines = text.split('\n').filter(Boolean);
    expect(lines).toHaveLength(40);
    for (const l of lines) expect(() => JSON.parse(l)).not.toThrow();
    expect(new Set(lines.map((l) => JSON.parse(l).basis)).size).toBe(40);
    expect(s.read(taskScope(T))).toHaveLength(40);
    expect(new Set(s.read(taskScope(T)).map((z) => z.id)).size).toBe(40);
  });
  it('rights: the folder 0700, the file 0600', () => {
    s.append(taskScope(T), gemeldet('a'));
    expect(statSync(join(dir, 'stand')).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'stand', `task-${T}.jsonl`)).mode & 0o777).toBe(0o600);
  });
  it('a symbolic link as the folder is refused (nothing is written through it)', () => {
    const ziel = mkdtempSync(join(tmpdir(), 'board-stand-ziel-'));
    try {
      symlinkSync(ziel, join(dir, 'stand'));
      expect(() => s.append(taskScope(T), gemeldet('a'))).toThrow(/symbolic link/);
      expect(readdirSync(ziel)).toEqual([]);
    } finally {
      rmSync(ziel, { recursive: true, force: true });
    }
  });
  it('a symbolic link as the file is never followed: not written, not read', () => {
    const ziel = mkdtempSync(join(tmpdir(), 'board-stand-ziel-'));
    try {
      mkdirSync(join(dir, 'stand'), { mode: 0o700 });
      writeFileSync(join(ziel, 'fremd.jsonl'), '');
      symlinkSync(join(ziel, 'fremd.jsonl'), join(dir, 'stand', `task-${T}.jsonl`));
      expect(() => s.append(taskScope(T), gemeldet('a'))).toThrow();
      expect(readFileSync(join(ziel, 'fremd.jsonl'), 'utf8')).toBe('');
      expect(s.read(taskScope(T))).toEqual([]);
    } finally {
      rmSync(ziel, { recursive: true, force: true });
    }
  });
  it('never deleted: the store has no way to remove a file or a line, and a file stays when its card is gone', () => {
    s.append(taskScope(T), gemeldet('a'));
    const methoden = Object.getOwnPropertyNames(StandStore.prototype);
    expect(methoden.filter((m) => /delete|remove|unlink|clear|drop|rm|purge/i.test(m))).toEqual([]);
    expect(new StandStore(dir).read(taskScope(T))).toHaveLength(1);
  });
  it('no cap stops a write: far beyond the warning threshold every line goes in', () => {
    for (let i = 0; i < STAND_DATEI_WARN_ZEILEN + 50; i++) s.append(taskScope(T), gemeldet(`b${i}`));
    expect(s.read(taskScope(T))).toHaveLength(STAND_DATEI_WARN_ZEILEN + 50);
  });
  it('a damaged line (written by hand) is ignored, the others are read', () => {
    s.append(taskScope(T), gemeldet('a'));
    writeFileSync(
      join(dir, 'stand', `task-${T}.jsonl`),
      `{kaputt\n${readFileSync(join(dir, 'stand', `task-${T}.jsonl`), 'utf8')}{"v":2}\n`
    );
    expect(s.read(taskScope(T))).toHaveLength(1);
  });
  it('the constants of the order: 30 minutes, 6 hours, 2000 lines', () => {
    expect(STAND_WIEDERHOLUNG_MS).toBe(30 * 60_000);
    expect(STAND_WIEDERHOLUNG_SPAET_MS).toBe(6 * 3_600_000);
    expect(STAND_DATEI_WARN_ZEILEN).toBe(2000);
  });
});
