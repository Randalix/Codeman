/**
 * @fileoverview Paket D5' (entries of other sessions are marked), the units: the mark's wording, the well-formedness check, the
 * bundling window (no timer of its own), the store (written and read back; a bad `fremd` falls away alone and the entry stays; a field
 * the reader does not know is dropped and the entry stays: the way back, at today's reader, no copy of an old store), the work block
 * and `show` carry the mark.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FREMD_FENSTER_MS, FremdMelder, fremdLabel, fremdOk } from '../src/board/board-fremd.js';
import { BoardStore, parseEntryLine } from '../src/board/board-store.js';
import { arbeitZusatz } from '../src/web/routes/board-arbeit-dienst.js';
import { agentBoardShow } from '../src/cli-agent-board.js';
import type { AgentDeps } from '../src/cli-agent.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'qa-w1' };

describe('wording and form', () => {
  it('QA for the qa department, the department otherwise, Koordination, andere Sitzung without one', () => {
    expect(fremdLabel('andere', 'qa')).toBe('QA');
    expect(fremdLabel('andere', 'QA')).toBe('QA');
    expect(fremdLabel('andere', 'gameplay')).toBe('gameplay');
    expect(fremdLabel('andere', null)).toBe('andere Sitzung');
    expect(fremdLabel('koordination', 'qa')).toBe('Koordination');
    expect(fremdLabel('andere', 'x'.repeat(80))).toHaveLength(40);
  });
  it('fremdOk: one short line', () => {
    for (const ok of ['QA', 'Koordination', 'andere Sitzung']) expect(fremdOk(ok)).toBe(true);
    for (const bad of ['', 'a\nb', 'x'.repeat(41), 5, null, undefined, {}]) expect(fremdOk(bad)).toBe(false);
  });
});

describe('the bundling window', () => {
  it('the first goes out, the rest inside the window are absorbed, after it the next goes out; per writer and card', () => {
    let t = 1_000_000;
    const m = new FremdMelder(FREMD_FENSTER_MS, () => t);
    expect(m.nimm('s1', 'k1')).toBe(true);
    expect(m.nimm('s1', 'k1')).toBe(false);
    expect(m.nimm('s2', 'k1')).toBe(true);
    expect(m.nimm('s1', 'k2')).toBe(true);
    t += FREMD_FENSTER_MS - 1;
    expect(m.nimm('s1', 'k1')).toBe(false);
    t += 2;
    expect(m.nimm('s1', 'k1')).toBe(true);
  });
});

describe('the store', () => {
  let dir: string;
  let store: BoardStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-fremd-'));
    store = new BoardStore(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const zeile = (extra: Record<string, unknown>) =>
    JSON.stringify({
      v: 1,
      id: crypto.randomUUID(),
      ts: '2026-12-03T10:00:00.000Z',
      task: T,
      station: 'befund',
      text: 'ok',
      refs: [],
      autor: A,
      ...extra,
    });

  it('written and read back; an entry of the owner has no `fremd` key', () => {
    store.append({ task: T, station: 'befund', text: 'a', autor: A, fremd: 'QA' } as never);
    store.append({ task: T, station: 'befund', text: 'b', autor: A } as never);
    const [x, y] = store.read(T);
    expect(x.fremd).toBe('QA');
    expect(y).not.toHaveProperty('fremd');
  });
  it('a malformed value is never written', () => {
    store.append({ task: T, station: 'befund', text: 'a', autor: A, fremd: 'a\nb' } as never);
    expect(store.read(T)[0]).not.toHaveProperty('fremd');
  });
  it('the way back (K7 style, no old store): a bad `fremd` in a line falls away alone, the entry stays', () => {
    const e = parseEntryLine(zeile({ fremd: { x: 1 } }), T)!;
    expect(e).toMatchObject({ station: 'befund', text: 'ok' });
    expect(e).not.toHaveProperty('fremd');
  });
  it('the way back: a field the reader does not know is dropped and the entry stays', () => {
    const e = parseEntryLine(zeile({ zukunft: 'x', fremd: 'QA' }), T)!;
    expect(e).toMatchObject({ station: 'befund', text: 'ok', fremd: 'QA' });
    expect(e).not.toHaveProperty('zukunft');
  });
});

describe('ownership', () => {
  it("a foreign entry does not make its writer the card's owner (the display owner is the newest agent that is not foreign)", async () => {
    const { BoardService } = await import('../src/board/board-service.js');
    const { TwSource } = await import('../src/board/tw-source.js');
    const dir = mkdtempSync(join(tmpdir(), 'board-fremd-own-'));
    try {
      const store = new BoardStore(dir);
      const OWNER = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
      store.append({
        task: T,
        station: 'karte',
        text: 'T',
        autor: OWNER,
        projekt: 'neon',
        karte: { titel: 'T', abt: 'welt', art: 'task' },
      } as never);
      store.append({ task: T, station: 'ursache', text: 'Ursache', autor: OWNER } as never);
      store.append({ task: T, station: 'befund', text: 'Test', autor: A, fremd: 'QA' } as never);
      const tw = new TwSource({
        loadConfig: () => ({ taskwarrior: 'aus' }),
        exec: async () => ({ code: 0, stdout: '[]', stderr: '' }),
        ttlMs: 0,
      } as never);
      const service = new BoardService(store, tw, () => []);
      const c = (await service.list()).cards.find((x) => x.task === T)!;
      expect(c.owner?.name).toBe('welt-w2');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('where the mark shows', () => {
  it('"Arbeit jetzt": the finding of a foreign entry carries it', () => {
    const e = (fremd?: string) =>
      [
        {
          id: '1',
          ts: '2026-12-03T10:00:00.000Z',
          task: T,
          station: 'befund',
          text: 'Tests grün',
          refs: [],
          autor: A,
          ...(fremd ? { fremd } : {}),
        },
      ] as never;
    const card = { standAnzeige: null, bildNeu: null } as never;
    expect(arbeitZusatz(card, e('QA')).befund).toMatchObject({ fremd: 'QA' });
    expect(arbeitZusatz(card, e()).befund).not.toHaveProperty('fremd');
  });
  it('`show`: the line of the station starts with "QA: "', async () => {
    const out: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: A.session },
      json: false,
      now: () => Date.parse('2026-12-03T12:00:00Z'),
      io: { out: (l) => out.push(l), err: () => {} },
      request: async () => ({
        status: 200,
        text: '',
        json: {
          success: true,
          data: {
            card: {
              task: T,
              title: 'T',
              abt: 'welt',
              category: 'run',
              dots: [],
              owner: null,
              lastActivity: null,
              joeOk: false,
            },
            flow: {
              notes: [],
              nodes: [
                { station: 'befund', title: 'Tests grün', state: 'ok', fremd: 'QA' },
                { station: 'fix', title: 'Fix', state: 'ok' },
              ],
            },
            kommentare: [],
            entscheidungen: [],
          },
        } as never,
      }),
    };
    await agentBoardShow(d, T);
    expect(out.find((l) => l.trim().startsWith('befund'))).toContain('QA: Tests grün');
    expect(out.find((l) => l.trim().startsWith('fix'))).not.toContain(': Fix');
  });
});
