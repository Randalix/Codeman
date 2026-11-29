/**
 * @fileoverview A card's own state (Stufe 1): head, status, owner, needs and tags as protocol
 * lines, newest wins; the rules the store enforces on them (board-karte.ts, BoardStore.append).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardInputError, BoardStore, type AppendInput } from '../src/board/board-store.js';
import { CHIPS, brauchtZyklus, deriveKarte, normalizeDelta, normalizeKopf } from '../src/board/board-karte.js';
import { deriveFlow } from '../src/board/board-flow.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';
const T3 = '8c41d2e7-3333-4333-8333-000000000003';
const TW = '9d9d9d9d-4444-4444-8444-000000000009';
const AUTOR = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };

let dir: string;
let clock: number;
let store: BoardStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'board-karte-'));
  clock = Date.parse('2026-11-30T09:00:00Z');
  store = new BoardStore(dir, { now: () => new Date(clock) });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (
  task: string,
  station: AppendInput['station'],
  extra: Partial<AppendInput> = {},
  autor = AUTOR as typeof AUTOR | null
) => {
  clock += 60_000;
  return store.append({ task, station, text: station, autor, projekt: 'neon', ...extra });
};
const kopf = (task: string, extra: Record<string, unknown> = {}) =>
  put(task, 'karte', { karte: { titel: 'Neue Strecke L6', abt: 'welt', art: 'task', ...extra } });
const zustand = (task: string) => deriveKarte(store.read(task));
const err = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e as BoardInputError;
  }
  throw new Error('did not throw');
};

describe('card state lines', () => {
  it('a head exactly once; a second head is refused (409)', () => {
    kopf(T1, { tags: ['agent'] });
    expect(zustand(T1)).toMatchObject({
      kopf: { titel: 'Neue Strecke L6', abt: 'welt', art: 'task', tags: ['agent'] },
      status: 'neu',
      zustaendig: null,
      braucht: [],
      tags: ['agent'],
    });
    const e = err(() => kopf(T1));
    expect(e).toBeInstanceOf(BoardInputError);
    expect(e.kind).toBe('full');
  });

  it('status: newest wins; neu → aktiv → wartet → aktiv → fertig → aktiv (rework)', () => {
    kopf(T1, { tags: [...CHIPS] });
    put(T1, 'status', { status: { wert: 'aktiv' } });
    const start = store.read(T1).at(-1)!.ts;
    put(T1, 'status', { status: { wert: 'wartet', grund: 'auf Heli-Modell' } });
    expect(zustand(T1)).toMatchObject({ status: 'wartet', statusGrund: 'auf Heli-Modell', startTs: start });
    put(T1, 'status', { status: { wert: 'aktiv' } });
    put(T1, 'status', { status: { wert: 'fertig' } });
    expect(zustand(T1)?.fertigTs).toBe(store.read(T1).at(-1)!.ts);
    put(T1, 'status', { status: { wert: 'aktiv' } }, null);
    expect(zustand(T1)).toMatchObject({ status: 'aktiv', fertigTs: null, startTs: start });
  });

  it('wartet and geparkt need a reason; unknown values are refused', () => {
    kopf(T1);
    expect(err(() => put(T1, 'status', { status: { wert: 'wartet' } })).message).toContain('reason');
    expect(err(() => put(T1, 'status', { status: { wert: 'geparkt' } })).message).toContain('reason');
    expect(err(() => put(T1, 'status', { status: { wert: 'pending' } })).message).toContain('status:');
  });

  it('fertig needs the chips (as ntask done) or a reason; Joe’s click needs none; a plan needs none', () => {
    kopf(T1, { tags: ['plan', 'impl'] });
    const e = err(() => put(T1, 'status', { status: { wert: 'fertig' } }));
    expect(e.kind).toBe('invalid');
    expect(e.message).toContain('tests, commit, review, wiki');
    put(T1, 'status', { status: { wert: 'fertig', ohneChips: 'nur Doku' } });
    expect(zustand(T1)?.status).toBe('fertig');
    kopf(T2);
    put(T2, 'status', { status: { wert: 'fertig' } }, null);
    expect(zustand(T2)?.status).toBe('fertig');
    kopf(T3, { art: 'plan' });
    put(T3, 'status', { status: { wert: 'fertig' } });
    expect(zustand(T3)?.status).toBe('fertig');
  });

  it('zustaendig: newest wins, null session allowed (a name only)', () => {
    kopf(T1);
    put(T1, 'zustaendig', { zustaendig: { session: AUTOR.session, name: 'welt-w2' } });
    put(T1, 'zustaendig', { zustaendig: { session: null, name: 'Leitung Welt' } });
    expect(zustand(T1)?.zustaendig).toEqual({ session: null, name: 'Leitung Welt' });
    expect(err(() => put(T1, 'zustaendig', { zustaendig: { session: 'kurz', name: 'x' } })).message).toContain(
      'session'
    );
  });

  it('braucht: add and remove; a loop and a self-need are refused', () => {
    kopf(T1);
    kopf(T2);
    kopf(T3);
    put(T1, 'braucht', { braucht: { add: [T2] } });
    put(T2, 'braucht', { braucht: { add: [T3] } });
    expect(err(() => put(T3, 'braucht', { braucht: { add: [T1] } })).message).toContain('loop');
    expect(err(() => put(T1, 'braucht', { braucht: { add: [T1] } })).message).toContain('loop');
    put(T1, 'braucht', { braucht: { add: [T3], del: [T2] } });
    expect(zustand(T1)?.braucht).toEqual([T3]);
    expect(brauchtZyklus(T1, [T2], (t) => (t === T2 ? [T1] : []))).toBe(true);
    expect(normalizeDelta({ add: ['x'] }, 'braucht')).toHaveProperty('error');
  });

  it('tags: agent/joe/geparkt stay; joe_ok only by a click', () => {
    kopf(T1, { tags: ['agent'] });
    put(T1, 'tags', { tags: { add: ['impl', 'tests'] } });
    put(T1, 'tags', { tags: { del: ['tests'] } });
    expect(zustand(T1)?.tags).toEqual(['agent', 'impl']);
    expect(err(() => put(T1, 'tags', { tags: { del: ['agent'] } })).message).toContain('stay');
    expect(err(() => put(T1, 'tags', { tags: { add: ['joe_ok'] } })).message).toContain('click');
    put(T1, 'tags', { tags: { add: ['joe_ok'] } }, null);
    expect(zustand(T1)?.tags).toContain('joe_ok');
    expect(err(() => put(T1, 'tags', { tags: { add: ['Böse'] } })).message).toContain('tags:');
  });

  it('a Taskwarrior card (no head) takes no state lines', () => {
    put(TW, 'notiz');
    const e = err(() => put(TW, 'status', { status: { wert: 'aktiv' } }));
    expect(e.kind).toBe('full');
    expect(e.message).toContain('Taskwarrior');
    expect(zustand(TW)).toBeNull();
  });

  it('an imported finished card: status, stations and needs → 409; comments still go', () => {
    kopf(T1, { nurLesen: true, tw: TW });
    for (const [st, extra] of [
      ['status', { status: { wert: 'aktiv' } }],
      ['braucht', { braucht: { add: [T2] } }],
      ['befund', {}],
      ['anfrage', {}],
    ] as const) {
      expect(err(() => put(T1, st, extra as Partial<AppendInput>)).kind).toBe('full');
    }
    put(T1, 'kommentar');
    expect(store.read(T1).map((e) => e.station)).toEqual(['karte', 'kommentar']);
    // Finished from its head on.
    expect(zustand(T1)?.status).toBe('fertig');
    expect(zustand(T1)?.fertigTs).toBe(store.read(T1)[0].ts);
  });

  it('state lines never make a flow node', () => {
    kopf(T1);
    put(T1, 'status', { status: { wert: 'aktiv' } });
    put(T1, 'befund');
    const flow = deriveFlow(
      store.read(T1).filter((e) => e.station !== 'kommentar'),
      { now: () => new Date(clock) } as never
    );
    expect(flow.nodes.some((n) => ['karte', 'status'].includes(n.station as string))).toBe(false);
    expect(flow.nodes[0].station).toBe('befund');
  });

  it('a broken state line is skipped on read; the head validates its fields', () => {
    expect(normalizeKopf({ titel: '', art: 'task' })).toHaveProperty('error');
    expect(normalizeKopf({ titel: 'x', art: 'idee' })).toHaveProperty('error');
    expect(normalizeKopf({ titel: 'x', art: 'task', ns: 'zz' })).toHaveProperty('error');
    expect(normalizeKopf({ titel: 'x', art: 'task', abt: 'Welt' })).toHaveProperty('error');
    kopf(T1);
    const fresh = new BoardStore(dir);
    expect(deriveKarte(fresh.read(T1))?.kopf.titel).toBe('Neue Strecke L6');
  });
});
