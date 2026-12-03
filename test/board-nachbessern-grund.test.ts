/**
 * @fileoverview Whose words a rework reason is (Kleinpaket A, `grundQuelle` of the station `nachbessern`): the store takes it
 * only there and only `joe` or `pruefpunkte`, a line without it counts as `joe`, an invalid value is dropped on reading, the
 * flow node carries it, a reader that does not know the field drops it and keeps the entry (a test at the reader, no copy of the old store), the owner's message
 * says whose words it is, and `board show` adds "(nur Prüfpunkte, kein eigener Text)".
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardInputError, BoardStore, parseEntryLine } from '../src/board/board-store.js';
import { deriveFlow } from '../src/board/board-flow.js';
import { nachbessernGrundText } from '../src/web/routes/board-routes.js';
import { BOARD_EXIT, agentBoardShow } from '../src/cli-agent-board.js';
import type { AgentDeps } from '../src/cli-agent.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };

describe('the store', () => {
  let dir: string;
  let store: BoardStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-grund-'));
    store = new BoardStore(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const nb = (extra: Record<string, unknown> = {}) =>
    store.append({
      task: T,
      station: 'nachbessern',
      text: 'mehr Ringe',
      autor: null,
      klick: { quelle: 'browser-ui' },
      ...extra,
    } as never);

  it.each(['joe', 'pruefpunkte'] as const)('%s is stored and read back', (q) => {
    nb({ grundQuelle: q });
    expect(store.read(T).at(-1)?.grundQuelle).toBe(q);
  });
  it('without the field nothing is added (an older line)', () => {
    nb();
    expect(store.read(T).at(-1)).not.toHaveProperty('grundQuelle');
  });
  it('another value, or another station, is refused and nothing is written', () => {
    expect(() => nb({ grundQuelle: 'agent' })).toThrow(BoardInputError);
    expect(() => nb({ grundQuelle: undefined, text: '' })).toThrow();
    expect(() =>
      store.append({
        task: T,
        station: 'notiz',
        text: 'x',
        autor: { session: A.session, name: A.name },
        grundQuelle: 'joe',
      } as never)
    ).toThrow(/only with nachbessern/);
    expect(store.read(T)).toHaveLength(0);
  });
  it('an invalid value in the file is dropped on reading, the entry stays; on another station too', () => {
    const zeile = (station: string, grundQuelle: unknown) =>
      JSON.stringify({
        v: 1,
        id: crypto.randomUUID(),
        ts: '2026-12-03T10:00:00.000Z',
        task: T,
        station,
        text: 'x',
        refs: [],
        autor: null,
        grundQuelle,
      });
    expect(parseEntryLine(zeile('nachbessern', 'pruefpunkte'), T)?.grundQuelle).toBe('pruefpunkte');
    expect(parseEntryLine(zeile('nachbessern', 'agent'), T)).not.toHaveProperty('grundQuelle');
    expect(parseEntryLine(zeile('nachbessern', 5), T)).not.toHaveProperty('grundQuelle');
    expect(parseEntryLine(zeile('abnahme', 'joe'), T)).not.toHaveProperty('grundQuelle');
  });
  it('1999 and 2000 characters are kept whole, 2001 is refused', () => {
    expect(nb({ text: 'x'.repeat(1999), grundQuelle: 'joe' }).entry.text).toHaveLength(1999);
    expect(nb({ text: 'y'.repeat(2000), grundQuelle: 'joe' }).entry.text).toHaveLength(2000);
    expect(() => nb({ text: 'z'.repeat(2001), grundQuelle: 'joe' })).toThrow(/longer than 2000/);
  });
  it('the flow node carries it; a line without the field is `joe`', () => {
    nb({ grundQuelle: 'pruefpunkte', text: 'P1 offen' });
    nb();
    nb({ grundQuelle: 'joe', text: 'eigene Worte' });
    const nodes = deriveFlow(store.read(T), { now: Date.now() }).nodes.filter((n) => n.title === 'Nachbessern');
    expect(nodes.map((n) => n.grundQuelle)).toEqual(['pruefpunkte', 'joe', 'joe']);
  });
});

describe('the way back: a reader that does not know the field keeps the entry and drops it', () => {
  // The reader builds the entry from the fields it knows (a whitelist). What the live code of 1f05ecbc4 does with a field it has
  // never heard of is therefore what today's reader does with one it does not know: a line with an invented field. (No copy of
  // the old store is kept: the Prüfer asked for a test at the reader instead.)
  const zeile = (extra: Record<string, unknown>) =>
    JSON.stringify({
      v: 1,
      id: crypto.randomUUID(),
      ts: '2026-12-03T10:00:00.000Z',
      task: T,
      station: 'nachbessern',
      text: 'mehr Ringe',
      refs: [],
      autor: null,
      ...extra,
    });
  it('an unknown field is dropped, the entry (station, text, time) stays whole', () => {
    const e = parseEntryLine(zeile({ zukunftsfeld: 'x', grundQuelle: 'pruefpunkte' }), T)!;
    expect(e).not.toBeNull();
    expect(e).not.toHaveProperty('zukunftsfeld');
    expect(e).toMatchObject({ station: 'nachbessern', text: 'mehr Ringe', ts: '2026-12-03T10:00:00.000Z' });
  });
  it('the same line without the field is the same entry, apart from the field itself', () => {
    const id = crypto.randomUUID();
    const mit = parseEntryLine(zeile({ id, grundQuelle: 'pruefpunkte' }), T) as unknown as Record<string, unknown>;
    const ohne = parseEntryLine(zeile({ id }), T) as unknown as Record<string, unknown>;
    expect(mit.grundQuelle).toBe('pruefpunkte');
    const rest = { ...mit };
    delete rest.grundQuelle;
    expect(rest).toEqual(ohne);
  });
  it('derived values do not depend on the field: the flow is the same with and without it', () => {
    const mk = (q?: 'joe' | 'pruefpunkte') => {
      const dir = mkdtempSync(join(tmpdir(), 'board-grund-rueck-'));
      try {
        const store = new BoardStore(dir);
        store.append({ task: T, station: 'ursache', text: 'U', autor: A });
        store.append({
          task: T,
          station: 'nachbessern',
          text: 'mehr Ringe',
          autor: null,
          klick: { quelle: 'browser-ui' },
          ...(q ? { grundQuelle: q } : {}),
        } as never);
        const f = deriveFlow(store.read(T), { now: Date.parse('2026-12-03T12:00:00Z') });
        return {
          category: f.category,
          dots: f.dots,
          nodes: f.nodes.map((n) => ({ station: n.station, title: n.title, text: n.text, state: n.state })),
        };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    expect(mk('pruefpunkte')).toEqual(mk());
    expect(mk('joe')).toEqual(mk());
  });
});

describe("the owner's message", () => {
  it("Joe's words in quotes; the verdicts on a line of their own when points are not ok", () => {
    expect(nachbessernGrundText('joe', 'mehr Ringe', 'P1 nachbessern: zu dunkel')).toBe(
      'Joe schreibt: „mehr Ringe“\nPrüfpunkte dazu: P1 nachbessern: zu dunkel'
    );
    expect(nachbessernGrundText('joe', 'mehr Ringe', '')).toBe('Joe schreibt: „mehr Ringe“');
  });
  it('no words of his own: it says so and gives the verdicts', () => {
    expect(nachbessernGrundText('pruefpunkte', 'P1 offen (x)', 'P1 offen (x)')).toBe(
      'Joe hat keinen eigenen Text geschrieben, der Grund kommt nur aus den Prüfpunkten: P1 offen (x)'
    );
  });
});

describe('`board show`', () => {
  const show = async (grundQuelle?: string) => {
    const out: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: A.session },
      json: false,
      now: () => Date.now(),
      io: { out: (l) => out.push(l), err: () => {} },
      request: async () => ({
        status: 200,
        text: '',
        json: {
          success: true,
          data: {
            card: {
              task: T,
              title: 'Kegel',
              abt: 'welt',
              category: 'run',
              dots: ['', '', '', '', '', 'bad'],
              owner: null,
              lastActivity: null,
              joeOk: false,
            },
            flow: {
              nodes: [
                { station: 'abnahme', title: 'Nachbessern', state: 'bad', ...(grundQuelle ? { grundQuelle } : {}) },
              ],
              notes: [],
            },
          },
        } as never,
      }),
    };
    expect(await agentBoardShow(d, '3f2a')).toBe(BOARD_EXIT.ok);
    return out.join('\n');
  };
  it("a rework with only the verdicts says so; one with Joe's words, or from an older server, does not", async () => {
    expect(await show('pruefpunkte')).toContain('Nachbessern (nur Prüfpunkte, kein eigener Text)');
    expect(await show('joe')).not.toContain('nur Prüfpunkte');
    expect(await show()).not.toContain('nur Prüfpunkte');
  });
});
