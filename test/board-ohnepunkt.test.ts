/**
 * @fileoverview Paket D3/D4, the CLI: `board ls` and `show` show the working light's word (a parked card with old activity is
 * `geparkt`, not `in-arbeit` or `haengt`), `--haengt` goes through `haengtKarte`, `--ohne-meilenstein` through `laeuftGerade`
 * (running or stuck cards only) and the point rule `ohnePunkt` (a card with a valid relation to a point counts as linked),
 * grouped by department with the owner and a count; `show` names the way to link such a card; nothing is linked or written.
 */
import { describe, expect, it } from 'vitest';
import { agentBoardLs, agentBoardShow, zustandWort } from '../src/cli-agent-board.js';
import { ohnePunkt } from '../src/board/board-ohnepunkt.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const U = (n: number) => `a8f9fe1a-b642-434a-bc4a-5906929ff${String(n).padStart(3, '0')}`;
const NOW = Date.parse('2026-12-03T12:00:00Z');
const card = (n: number, o: Record<string, unknown> = {}) => ({
  task: U(n),
  title: `Karte ${n}`,
  abt: 'welt',
  projekt: 'neon',
  category: 'run',
  dots: ['', '', '', '', '', ''],
  owner: { name: `w${n}`, session: null },
  lastActivity: '2026-12-03T08:00:00Z',
  joeOk: false,
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  meilensteinEintrag: null,
  ...o,
});
const KARTEN = [
  card(1), // in Arbeit, no point
  card(2, { meilensteinEintrag: { key: 'lv-07' } }), // has a milestone
  card(3), // in Arbeit, but a relation to a point
  card(4, { ampel: { wert: 'geparkt', text: 'geparkt' }, category: 'stuck', lastActivity: '2026-11-01T08:00:00Z' }), // parked, old
  card(5, { abt: 'grafik', ampel: { wert: 'haengt', text: 'hängt' }, category: 'stuck' }), // stuck by light
  card(6, { ampel: { wert: 'geplant', text: 'geplant' }, category: 'run' }), // untouched
  card(7, { ampel: { wert: 'in_arbeit', text: 'in Arbeit' }, category: 'stuck' }), // active and quiet: stuck
  card(8, { projekt: 'neon', abt: 'grafik' }), // in Arbeit, assignment from the map
];
const BEZ = [
  {
    id: 'b1',
    von: `karte:${U(3)}`,
    nach: 'punkt:au-interceptor',
    art: 'bezieht_sich_auf',
    herkunft: 'agent',
    bestaetigt: false,
  },
];
const ZUORD = { [U(8)]: { meilenstein: 'st-1' } };

function fake(json = false) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json,
    now: () => NOW,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      const ok = (data: unknown) => ({ status: 200, text: '', json: { success: true, data } as never });
      if (o.path === '/api/board') return ok({ tw: { state: 'ok' }, cards: KARTEN });
      if (o.path.endsWith('/karte')) return ok({ zuordnung: ZUORD });
      if (o.path.endsWith('/beziehungen')) return ok({ beziehungen: BEZ });
      const m = o.path.match(/\/api\/board\/([0-9a-f-]{36})$/);
      if (m)
        return ok({
          card: KARTEN.find((c) => c.task === m[1]),
          flow: { nodes: [], notes: [] },
          kommentare: [],
          entscheidungen: [],
        });
      return { status: 404, text: '', json: { success: false, error: 'no' } as never };
    },
  };
  return { d, calls, out, err };
}

describe('D4: the word of the light', () => {
  it('a parked card with old activity is geparkt in ls, not in-arbeit and not haengt', async () => {
    const x = fake();
    await agentBoardLs(x.d);
    const z = x.out.find((l) => l.endsWith('Karte 4'))!;
    expect(z).toContain('geparkt');
    expect(z).not.toMatch(/in-arbeit|haengt/);
  });
  it("every card shows the light's word; a card without a light (older server) keeps the raw category word", async () => {
    expect(zustandWort({ category: 'run', ampel: { wert: 'in_arbeit', text: '' } })).toBe('in-arbeit');
    expect(zustandWort({ category: 'stuck', ampel: { wert: 'geparkt', text: '' } })).toBe('geparkt');
    expect(zustandWort({ category: 'wait', ampel: { wert: 'wartet_joe', text: '' } })).toBe('wartet-auf-joe');
    expect(zustandWort({ category: 'run' })).toBe('in-arbeit');
    expect(zustandWort({ category: 'stuck' })).toBe('haengt');
  });
  it("show: the header word is the light's too", async () => {
    const x = fake();
    await agentBoardShow(x.d, U(4));
    expect(x.out[0]).toContain('[geparkt]');
  });
  it('--haengt goes through haengtKarte: the light haengt and active + stuck, not a parked stuck card', async () => {
    const x = fake();
    await agentBoardLs(x.d, { haengt: true });
    expect(x.out.map((l) => l.match(/Karte (\d)$/)?.[1]).filter(Boolean)).toEqual(['5', '7']);
  });
  it('--json carries category and ampel', async () => {
    const x = fake(true);
    await agentBoardLs(x.d);
    const j = JSON.parse(x.out.join(''));
    expect(j.cards[3]).toMatchObject({ category: 'stuck', ampel: { wert: 'geparkt' } });
  });
});

describe('D3: ls --ohne-meilenstein', () => {
  it('ohnePunkt: milestone, map assignment or a valid relation count as linked; a proposed relation does not', () => {
    const r = ohnePunkt(
      [{ task: 'a' }, { task: 'b', meilensteinEintrag: { key: 'x' } }, { task: 'c' }, { task: 'd' }, { task: 'e' }],
      { c: { meilenstein: 'm' } },
      [
        { von: 'karte:d', nach: 'punkt:p', herkunft: 'agent', bestaetigt: false },
        { von: 'punkt:p', nach: 'karte:e', herkunft: 'vorschlag', bestaetigt: false },
      ] as never
    );
    expect([...r].sort()).toEqual(['a', 'e']);
  });
  it('only running or stuck cards without a point, grouped by department, with the owner and a count', async () => {
    const x = fake();
    expect(await agentBoardLs(x.d, { ohneMeilenstein: true })).toBe(0);
    const t = x.out.join('\n');
    // 1 (in Arbeit, nothing), 5 (haengt, nothing), 7 (active+stuck, nothing); 2/3/8 have a point; 4 parked and 6 planned are not work
    for (const n of [1, 5, 7])
      expect(t, `Karte ${n}`).toContain(U(n).slice(0, 8) === U(1).slice(0, 8) ? `w${n}` : `w${n}`);
    for (const n of [2, 3, 4, 6, 8]) expect(t, `Karte ${n}`).not.toContain(`Karte ${n}`);
    expect(t).toContain('ohne Punkt: 3');
    expect(t).toContain('grafik (1)');
    expect(t).toContain('welt (2)');
    expect(t).toContain('codeman agent board meilenstein <task> <punkt>');
  });
  it('--abt narrows, --json carries the summary per department; nothing is written', async () => {
    const x = fake(true);
    await agentBoardLs(x.d, { ohneMeilenstein: true, abt: 'welt' });
    const j = JSON.parse(x.out.join(''));
    expect(j.summary).toEqual({ welt: 2 });
    expect(j.ohnePunkt.map((c: { task: string }) => c.task).sort()).toEqual([U(1), U(7)]);
    expect(x.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('nothing without a point: one line says so', async () => {
    const x = fake();
    expect(await agentBoardLs(x.d, { ohneMeilenstein: true, abt: 'gibts-nicht' })).toBe(0);
    expect(x.out.join('\n')).toContain('keine laufende Karte ohne Punkt');
  });
});

describe('D3: show names the way to link', () => {
  it('a running card at no point: "hängt an keinem Punkt – … board meilenstein <task> <punkt>"', async () => {
    const x = fake();
    await agentBoardShow(x.d, U(1));
    expect(x.out.join('\n')).toContain(
      `hängt an keinem Punkt – codeman agent board meilenstein ${U(1).slice(0, 8)} <punkt>`
    );
  });
  it('a card with a milestone, a relation or no work shows no such line (and asks for nothing extra)', async () => {
    for (const n of [2, 3, 4, 6, 8]) {
      const x = fake();
      await agentBoardShow(x.d, U(n));
      expect(x.out.join('\n'), `Karte ${n}`).not.toContain('keinem Punkt');
    }
    const x = fake();
    await agentBoardShow(x.d, U(2));
    expect(x.calls.map((c) => c.path)).toEqual([`/api/board/${U(2)}`]);
  });
});
