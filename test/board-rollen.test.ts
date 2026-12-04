/**
 * @fileoverview `rollen` of board.json (S3/S4, Nachtrag 1 F2, Nachtrag 2 F6): `{ gf, bk }` at the top level, each one line of at most 64 characters (like
 * `abteilungs_leitung`); anything else is ignored with ONE warning that names no value; resolved at EVERY use with the same matchRolle rule (name or id
 * prefix, two hits = nobody, a session that does not run = nobody) and never remembered: a changed board.json is the next call's answer (K9).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjects, loadRollen, resetRollenWarnungen } from '../src/board/board-projects.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService, type BoardSessionView } from '../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../src/board/tw-source.js';

describe('loading rollen', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetRollenWarnungen();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());
  const warnungen = () => warn.mock.calls.map((c) => c.join(' ')).filter((t) => t.includes('rollen'));

  it('valid roles are kept; a missing key is {}', () => {
    expect(loadRollen({ gf: 'gf-w3', bk: '0aa31b5f' })).toEqual({ gf: 'gf-w3', bk: '0aa31b5f' });
    expect(loadRollen(undefined)).toEqual({});
    expect(loadProjects({ rollen: { gf: 'gf-w3' } } as never).rollen).toEqual({ gf: 'gf-w3' });
    expect(loadProjects(null).rollen).toEqual({});
    expect(warnungen()).toEqual([]);
  });
  it.each([
    ['a number', 7],
    ['an empty text', ''],
    ['blanks only', '   '],
    ['a list', ['gf']],
    ['null', null],
    ['an object', { a: 1 }],
    ['two lines', 'gf\nw3'],
  ])('a role that is %s is ignored with one warning (no value in it)', (_n, wert) => {
    expect(loadRollen({ gf: wert, bk: 'bk-w1' })).toEqual({ bk: 'bk-w1' });
    const w = warnungen();
    expect(w.length).toBeGreaterThan(0);
    expect(w.join('\n')).not.toContain('x'.repeat(40));
  });
  it("a value longer than 64 characters is cut to 64, exactly as `abteilungs_leitung` and an area's leitung do", () => {
    expect(loadRollen({ gf: 'x'.repeat(100) }).gf).toHaveLength(64);
  });
  it('an unknown role and a blocked name are ignored; the rest stays; rollen that is no object is ignored', () => {
    expect(loadRollen({ koch: 'x', __proto__: 'y', gf: 'gf-w3' })).toEqual({ gf: 'gf-w3' });
    expect(loadRollen('gf-w3')).toEqual({});
    expect(loadRollen(['gf'])).toEqual({});
    expect(warnungen().join('\n')).toContain('koch');
    expect(warnungen().join('\n')).not.toContain('x"');
  });
  it('the same bad value warns once, not on every read', () => {
    loadRollen({ gf: 7 });
    loadRollen({ gf: 7 });
    expect(warnungen()).toHaveLength(1);
  });
});

describe('BoardService.rolleOf: resolved at every use', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-rollen-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const s = (id: string, name: string): BoardSessionView => ({ id, name, status: 'idle', suspended: false }) as never;
  const service = (cfg: { c: BoardConfig }, sessions: () => BoardSessionView[]) =>
    new BoardService(
      new BoardStore(dir),
      new TwSource({
        loadConfig: () => ({ taskwarrior: 'aus' }),
        exec: async () => ({ code: 0, stdout: '', stderr: '' }),
        ttlMs: 0,
      } as never),
      sessions,
      Date.now,
      () => loadProjects(cfg.c)
    );

  it('by name and by id prefix; none entered, none running and two hits give no session; what is entered is still reported', () => {
    const cfg = { c: { rollen: { gf: 'gf-w3', bk: 'aaaaaaaa' } } as BoardConfig };
    const list = [
      s('aaaaaaaa-1111-4111-8111-111111111111', 'gf-w3'),
      s('bbbbbbbb-2222-4222-8222-222222222222', 'bk-w1'),
    ];
    const v = service(cfg, () => list);
    expect(v.rolleOf('gf')).toMatchObject({ eingetragen: 'gf-w3', session: { id: list[0].id } });
    expect(v.rolleOf('bk')).toMatchObject({ eingetragen: 'aaaaaaaa', session: { id: list[0].id } });
    cfg.c = { rollen: { gf: 'weg-w9' } } as BoardConfig;
    expect(v.rolleOf('gf')).toEqual({ eingetragen: 'weg-w9', session: null });
    expect(v.rolleOf('bk')).toEqual({ eingetragen: null, session: null });
    cfg.c = { rollen: { gf: 'gf' } } as BoardConfig;
    const zwei = service(cfg, () => [
      s('11111111-1111-4111-8111-111111111111', 'gf-a'),
      s('22222222-2222-4222-8222-222222222222', 'gf-b'),
    ]);
    expect(zwei.rolleOf('gf').session).toBeNull();
  });
  it('K9: a changed board.json is the answer of the very next call (nothing is remembered)', () => {
    const cfg = { c: { rollen: { gf: 'gf-w3' } } as BoardConfig };
    const list = [
      s('aaaaaaaa-1111-4111-8111-111111111111', 'gf-w3'),
      s('bbbbbbbb-2222-4222-8222-222222222222', 'gf-neu'),
    ];
    const v = service(cfg, () => list);
    expect(v.rolleOf('gf').session!.id).toBe(list[0].id);
    cfg.c = { rollen: { gf: 'gf-neu' } } as BoardConfig;
    expect(v.rolleOf('gf').session!.id).toBe(list[1].id);
  });
});
