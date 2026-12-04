/**
 * @fileoverview The state an approval request hangs on (C2, server side): `normalizeCommit` (sha 40 hex, short texts, `inDev` true /
 * false / null, a time), the request line carries it (route, store, flow node), a bad one is refused with its reason, reading keeps
 * the request when only the commit is bad, a request without it is unchanged, an unknown field inside the request is dropped
 * and the entry stays (the way back, K7: no copy of the old store), and `commitZeile` never says "in dev: ja" without the time.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore, normalizeCommit, parseEntryLine, type AnfrageCommit } from '../src/board/board-store.js';
import { commitZeile, kurzSha, pruefZeit } from '../src/board/board-commit.js';
import { deriveFlow } from '../src/board/board-flow.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const SHA = '0123456789abcdef0123456789abcdef01234567';
const gut = (over: Record<string, unknown> = {}) => ({
  sha: SHA,
  branch: 'feat/x',
  repo: 'neon-game',
  devRef: 'origin/dev',
  inDev: true,
  geprueftAm: '2026-12-03T10:41:00.000Z',
  ...over,
});

describe('normalizeCommit', () => {
  it('a valid commit is kept; the time is written as ISO', () => {
    expect(normalizeCommit(gut({ geprueftAm: '2026-12-03T11:41:00+01:00' }))).toEqual(gut());
  });
  it.each([
    ['a short sha', { sha: 'abc1234' }],
    ['uppercase', { sha: SHA.toUpperCase() }],
    ['a leading dash', { sha: `-${SHA.slice(1)}` }],
    ['not hex', { sha: `${'g'.repeat(40)}` }],
    ['no sha', { sha: undefined }],
    ['an empty branch', { branch: '' }],
    ['a branch over 120', { branch: 'b'.repeat(121) }],
    ['a branch with a newline', { branch: 'a\nb' }],
    ['a branch that is no text', { branch: 5 }],
    ['an empty repo', { repo: '  ' }],
    ['a repo over 80', { repo: 'r'.repeat(81) }],
    ['a devRef over 120', { devRef: 'd'.repeat(121) }],
    ['a devRef with a newline', { devRef: 'a\nb' }],
    ['inDev as a text', { inDev: 'ja' }],
    ['inDev missing', { inDev: undefined }],
    ['no time', { geprueftAm: undefined }],
    ['a time that is none', { geprueftAm: 'gestern' }],
    ['a time that is too long', { geprueftAm: `2026-12-03T10:41:00.000Z${' '.repeat(30)}` }],
  ])('%s is refused', (_n, over) => {
    expect('error' in (normalizeCommit(gut(over)) as object)).toBe(true);
  });
  it('inDev false and null, devRef null: kept (unknown is allowed, "in dev: ja" needs a ref only by the agent\'s own claim)', () => {
    expect(normalizeCommit(gut({ inDev: false }))).toMatchObject({ inDev: false });
    expect(normalizeCommit(gut({ inDev: null, devRef: null }))).toMatchObject({ inDev: null, devRef: null });
    expect(normalizeCommit(gut({ devRef: undefined }))).toMatchObject({ devRef: null });
  });
  it('not an object: refused', () => {
    for (const raw of [null, undefined, 'x', 5, [], [SHA]])
      expect('error' in (normalizeCommit(raw) as object)).toBe(true);
  });
  it('unknown fields are dropped (a whitelist)', () => {
    const c = normalizeCommit({ ...gut(), geheim: 'x', __proto__: { a: 1 } }) as AnfrageCommit &
      Record<string, unknown>;
    expect(c).not.toHaveProperty('geheim');
    expect(Object.keys(c).sort()).toEqual(['branch', 'devRef', 'geprueftAm', 'inDev', 'repo', 'sha']);
  });
});

describe('the request line carries it', () => {
  let dir: string;
  let store: BoardStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-commit-'));
    store = new BoardStore(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const anfrage = (extra: Record<string, unknown> = {}) =>
    store.append({
      task: T,
      station: 'anfrage',
      text: 'Passt es?',
      autor: A,
      anfrage: { aenderung: 'Neu', frage: 'Passt es?', ...extra },
    } as never);

  it('written, read back and on the flow node', () => {
    anfrage({ commit: gut() });
    expect(store.read(T)[0].anfrage?.commit).toEqual(gut());
    const node = deriveFlow(store.read(T), { now: Date.now() }).nodes.find((n) => n.anfrage);
    expect(node?.anfrage?.commit?.sha).toBe(SHA);
  });
  it('a bad commit on writing is refused, nothing is written', () => {
    expect(() => anfrage({ commit: gut({ sha: 'zzz' }) })).toThrow(/commit\.sha/);
    expect(store.read(T)).toHaveLength(0);
  });
  it('without it nothing changes: the request has no `commit` key', () => {
    anfrage();
    expect(store.read(T)[0].anfrage).not.toHaveProperty('commit');
  });

  describe('the way back and bad lines in the file', () => {
    const zeile = (anfrageFelder: Record<string, unknown>) =>
      JSON.stringify({
        v: 1,
        id: crypto.randomUUID(),
        ts: '2026-12-03T10:00:00.000Z',
        task: T,
        station: 'anfrage',
        text: 'Passt es?',
        refs: [],
        autor: A,
        anfrage: { aenderung: 'Neu', frage: 'Passt es?', ...anfrageFelder },
      });
    it('a field inside the request that the reader does not know is dropped, the entry and the request stay', () => {
      const e = parseEntryLine(zeile({ zukunftsfeld: 'x', commit: gut() }), T)!;
      expect(e.anfrage).toBeDefined();
      expect(e.anfrage).not.toHaveProperty('zukunftsfeld');
      expect(e.anfrage).toMatchObject({ aenderung: 'Neu', frage: 'Passt es?' });
    });
    it('a bad commit in the file falls away alone: the request stays', () => {
      const e = parseEntryLine(zeile({ commit: gut({ sha: 'kaputt' }) }), T)!;
      expect(e.anfrage).toMatchObject({ aenderung: 'Neu' });
      expect(e.anfrage).not.toHaveProperty('commit');
    });
    it('the same line without the commit is the same request apart from that field', () => {
      const id = crypto.randomUUID();
      const mit = parseEntryLine(zeile({ commit: gut() }).replace(/"id":"[^"]+"/, `"id":"${id}"`), T)!;
      const ohne = parseEntryLine(zeile({}).replace(/"id":"[^"]+"/, `"id":"${id}"`), T)!;
      const rest = { ...mit, anfrage: { ...mit.anfrage } } as Record<string, any>;
      delete rest.anfrage.commit;
      expect(rest).toEqual(ohne);
    });
  });
});

describe('commitZeile', () => {
  it('the three answers, always with the time of the check', () => {
    const c = gut() as AnfrageCommit;
    expect(commitZeile(c, 'vor 2 h')).toBe(
      'Stand: 0123456 (feat/x, neon-game) · in dev: ja (vom Agenten geprüft, vor 2 h)'
    );
    expect(commitZeile({ ...c, inDev: false }, 'vor 2 h')).toContain('in dev: nein (vom Agenten geprüft, vor 2 h)');
    expect(commitZeile({ ...c, inDev: null, devRef: null }, 'vor 2 h')).toContain(
      'in dev: unbekannt (vom Agenten geprüft, vor 2 h)'
    );
  });
  it('K6: "in dev: ja" never stands without the time', () => {
    const c = gut() as AnfrageCommit;
    for (const inDev of [true, false, null])
      expect(commitZeile({ ...c, inDev }, pruefZeit(c.geprueftAm))).toMatch(
        /\(vom Agenten geprüft, 2026-12-03 10:41\)$/
      );
  });
  it('no commit: "Stand unklar", or "kein Code-Stand: <Grund>" with ohneStand', () => {
    expect(commitZeile(undefined, 'x')).toBe('Stand unklar');
    expect(commitZeile(null, 'x')).toBe('Stand unklar');
    expect(commitZeile(undefined, 'x', { grund: 'Plan' })).toBe('kein Code-Stand: Plan');
  });
  it('the short sha is 7 characters', () => {
    expect(kurzSha(SHA)).toBe('0123456');
  });
});
