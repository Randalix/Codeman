/**
 * @fileoverview CLI points of Kleinpaket B (src/cli-agent-board.ts): B1 `meilenstein-info --zeige` (reads, writes nothing, the
 * newest value per field with its label, empty fields left out, Joe's sentence, picture ids, parts, `--json`, refused together
 * with the write options) and B10 `board meilensteine` (the folder tree, `--flach`, the old write verb unchanged).
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import {
  BOARD_EXIT,
  agentBoardMeilensteine,
  agentBoardMeilensteinInfo,
  meilensteinBaum,
  registerBoardCommands,
} from '../src/cli-agent-board.js';
import type { Punkt } from '../src/board/board-punkte.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const vor = (h: number) => new Date(NOW - h * 3600_000).toISOString();

function seq(replies: { status?: number; json: unknown }[]) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let i = 0;
  const mk = (json = false): AgentDeps => ({
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json,
    now: () => NOW,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      const r = replies[Math.min(i++, replies.length - 1)];
      return { status: r.status ?? 200, text: '', json: r.json as never };
    },
  });
  return { d: mk(), dj: mk(true), calls, out, err };
}

const standard = { json: { success: true, data: { standard: 'neon' } } };
const PROFIL = {
  success: true,
  data: {
    projekt: 'neon',
    key: 'lv-06',
    name: 'Level 6',
    bereich: 'level',
    felder: [
      {
        key: 'strecke',
        label: 'Strecke',
        aktuell: { wert: 'Hafen bis Brücke', ts: vor(5), autor: 'welt-w2' },
        verlauf: [],
      },
      { key: 'laenge', label: 'Länge', aktuell: null, verlauf: [] },
      { key: 'verkehr', label: 'Verkehr', aktuell: { wert: 'dicht', ts: vor(30), autor: 'gameplay-w1' }, verlauf: [] },
    ],
    joe: { wert: 'Hier fährt man am Wasser entlang.', ts: vor(5), autor: 'welt-w2' },
    bilder: {
      ts: vor(5),
      autor: 'welt-w2',
      refs: [
        { art: 'datei', kopie: { id: 'aaaaaaaa-1111-4111-8111-111111111111', mime: 'image/png' } },
        { art: 'datei', kopie: { id: 'bbbbbbbb-2222-4222-8222-222222222222', mime: 'video/mp4' } },
        { art: 'commit', sha: 'abc1234' },
      ],
      teile: [
        { name: 'Hafen', zustand: 'ok', text: 'schön', m: 640 },
        { name: 'Brücke', zustand: 'knapp', m: 70, m_bis: 200, bild: 'aaaaaaaa-1111-4111-8111-111111111111' },
      ],
    },
  },
};

describe('B1: meilenstein-info --zeige', () => {
  it('reads with the standard project when none is named: GET, no write', async () => {
    const x = seq([standard, { json: PROFIL }]);
    expect(await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-06', zeige: true })).toBe(BOARD_EXIT.ok);
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/board',
      'GET /api/board/projekt/neon/meilenstein/lv-06',
    ]);
    expect(x.calls.every((c) => c.method === 'GET' && c.body === undefined)).toBe(true);
  });
  it('with --projekt: one GET only', async () => {
    const x = seq([{ json: PROFIL }]);
    await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-06', projekt: 'welt', zeige: true });
    expect(x.calls.map((c) => c.path)).toEqual(['/api/board/projekt/welt/meilenstein/lv-06']);
  });
  it("prints the newest value per field with the area's label, leaves empty fields out, then Joe's sentence, picture ids, parts", async () => {
    const x = seq([{ json: PROFIL }]);
    await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-06', projekt: 'neon', zeige: true });
    expect(x.out).toEqual([
      'lv-06 Level 6 (Bereich level)',
      '  Strecke: Hafen bis Brücke  (welt-w2, vor 5h)',
      '  Verkehr: dicht  (gameplay-w1, vor 30h)',
      '  Joes Satz: Hier fährt man am Wasser entlang.  (welt-w2, vor 5h)',
      '  Bilder (welt-w2, vor 5h): aaaaaaaa-1111-4111-8111-111111111111, bbbbbbbb-2222-4222-8222-222222222222',
      '  Teil Hafen: ok – schön · m 640',
      '  Teil Brücke: knapp · m 70–200 · Bild aaaaaaaa-1111-4111-8111-111111111111',
    ]);
    expect(x.out.join('\n')).not.toContain('Länge');
  });
  it('a profile with nothing in it says so', async () => {
    const leer = {
      success: true,
      data: {
        ...PROFIL.data,
        felder: [{ key: 'strecke', label: 'Strecke', aktuell: null, verlauf: [] }],
        joe: null,
        bilder: null,
      },
    };
    const x = seq([{ json: leer }]);
    await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-06', projekt: 'neon', zeige: true });
    expect(x.out).toEqual(['lv-06 Level 6 (Bereich level)', '  noch nichts eingetragen']);
  });
  it('--json: the data as one object (only the filled fields, with label and time)', async () => {
    const x = seq([{ json: PROFIL }]);
    expect(await agentBoardMeilensteinInfo(x.dj, { meilenstein: 'lv-06', projekt: 'neon', zeige: true })).toBe(0);
    const j = JSON.parse(x.out[0]);
    expect(j.felder.map((f: { key: string }) => f.key)).toEqual(['strecke', 'verkehr']);
    expect(j.felder[0]).toMatchObject({ label: 'Strecke', wert: 'Hafen bis Brücke', autor: 'welt-w2' });
    expect(j.bilder.kopien.map((k: { id: string }) => k.id)).toHaveLength(2);
    expect(j.teile).toHaveLength(2);
  });
  it.each([
    ['--feld', { felder: ['strecke=x'] }],
    ['--joe', { joe: 'Satz' }],
    ['--datei', { dateien: ['/x/a.png'] }],
    ['--teil', { teile: ['L6|ok'] }],
    ['--spieltyp', { spieltyp: 'Flucht' }],
    ['--trotzdem', { trotzdem: true }],
  ])('together with %s: refused before any request', async (name, extra) => {
    const x = seq([{ json: PROFIL }]);
    expect(await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-06', zeige: true, ...extra })).toBe(
      BOARD_EXIT.refused
    );
    expect(x.calls).toHaveLength(0);
    expect(x.err.join('\n')).toContain(name);
  });
  it('a bad key is refused like the write path; an unknown milestone is "unknown" (404)', async () => {
    const x = seq([{ json: PROFIL }]);
    expect(await agentBoardMeilensteinInfo(x.d, { meilenstein: 'L6 10', zeige: true })).toBe(BOARD_EXIT.refused);
    const y = seq([{ status: 404, json: { success: false, error: 'no milestone', errorCode: 'NOT_FOUND' } }]);
    expect(await agentBoardMeilensteinInfo(y.d, { meilenstein: 'lv-99', projekt: 'neon', zeige: true })).toBe(
      BOARD_EXIT.unknown
    );
  });
  it('the command has the option and writing without it still works as before (refuses with nothing to save)', async () => {
    const agent = new Command();
    registerBoardCommands(agent, async () => {});
    const cmd = agent.commands
      .find((c) => c.name() === 'board')!
      .commands.find((c) => c.name() === 'meilenstein-info')!;
    expect(cmd.options.map((o) => o.long)).toContain('--zeige');
    const x = seq([{ json: PROFIL }]);
    expect(await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-06' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
  });
});

const pkt = (key: string, over: Partial<Punkt> = {}): Punkt => ({
  key,
  art: 'meilenstein',
  name: `Name ${key}`,
  bereich: null,
  eltern: null,
  ort: null,
  zustand: null,
  autor: null,
  quelle: null,
  ts: null,
  aus: 'punkte',
  thema: false,
  alias: [],
  joe: [],
  ...over,
});
const zeile = (punkte: Punkt[]) =>
  meilensteinBaum(punkte).map((z) => `${'  '.repeat(z.tiefe)}${z.p.key}${z.hinweis ? ` !${z.hinweis}` : ''}`);

describe('B10: the milestone tree (same rule as the server: elternGrund)', () => {
  it("children stand indented under their parent, in the server's order; roots in order", () => {
    expect(
      zeile([
        pkt('lv-6-10'),
        pkt('lv-07', { eltern: 'lv-6-10' }),
        pkt('lv-08', { eltern: 'lv-6-10' }),
        pkt('lv-11-14'),
        pkt('lv-12', { eltern: 'lv-11-14' }),
        pkt('lv-01'),
      ])
    ).toEqual(['lv-6-10', '  lv-07', '  lv-08', 'lv-11-14', '  lv-12', 'lv-01']);
  });
  it('several levels deep', () => {
    expect(zeile([pkt('a'), pkt('b', { eltern: 'a' }), pkt('c', { eltern: 'b' })])).toEqual(['a', '  b', '    c']);
  });
  it('a child listed before its parent still stands under it', () => {
    expect(zeile([pkt('kind', { eltern: 'vater' }), pkt('vater')])).toEqual(['vater', '  kind']);
  });
  it('an unknown parent: the point stands on top with the reason, not indented', () => {
    const r = zeile([pkt('lv-07', { eltern: 'gibtsnicht' }), pkt('lv-08')]);
    expect(r).toEqual(['lv-07 !eltern gibtsnicht gibt es nicht', 'lv-08']);
  });
  it("a parent in another area: on top with the tree's reason", () => {
    const r = meilensteinBaum([pkt('vater', { bereich: 'welt' }), pkt('kind', { eltern: 'vater', bereich: 'level' })]);
    expect(r.map((z) => z.p.key)).toEqual(['vater', 'kind']);
    expect(r[1].tiefe).toBe(0);
    expect(r[1].hinweis).toBe('eltern vater liegt im Bereich welt, dieser Punkt in level');
  });
  it('a loop: the points stand on top with the reason, nothing runs forever', () => {
    const r = meilensteinBaum([pkt('a', { eltern: 'b' }), pkt('b', { eltern: 'a' }), pkt('c', { eltern: 'c' })]);
    expect(r.map((z) => z.p.key)).toEqual(['a', 'b', 'c']);
    expect(r.every((z) => z.tiefe === 0 && /Kreis/.test(z.hinweis ?? ''))).toBe(true);
  });
  it('a parent that is no milestone: the point stands on top and says so', () => {
    const r = meilensteinBaum([pkt('thema', { art: 'unterpunkt' }), pkt('kind', { eltern: 'thema' })]);
    expect(r).toHaveLength(1);
    expect(r[0].hinweis).toBe('unter thema (kein Meilenstein)');
  });
  it('only milestones are listed (sub-points, places and others are not)', () => {
    expect(zeile([pkt('m1'), pkt('u1', { art: 'unterpunkt', eltern: 'm1' }), pkt('s1', { art: 'stelle' })])).toEqual([
      'm1',
    ]);
  });
});

describe('B10: board meilensteine', () => {
  const antwort = (punkte: Punkt[]) => ({ json: { success: true, data: { punkte, bezugsarten: [] } } });
  const PUNKTE = [
    pkt('lv-6-10', { bereich: 'level' }),
    pkt('lv-07', { eltern: 'lv-6-10', bereich: 'level' }),
    pkt('lv-01'),
  ];
  it("reads the standard project's points (two GETs, no write) and prints the indented tree", async () => {
    const x = seq([standard, antwort(PUNKTE)]);
    expect(await agentBoardMeilensteine(x.d, {})).toBe(BOARD_EXIT.ok);
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/board',
      'GET /api/board/projekt/neon/punkte',
    ]);
    expect(x.out).toEqual(['lv-6-10  Name lv-6-10  [level]', '  lv-07  Name lv-07  [level]', 'lv-01  Name lv-01']);
  });
  it('--projekt: one GET; a bad key is refused before any request', async () => {
    const x = seq([antwort(PUNKTE)]);
    await agentBoardMeilensteine(x.d, { projekt: 'welt' });
    expect(x.calls.map((c) => c.path)).toEqual(['/api/board/projekt/welt/punkte']);
    const y = seq([antwort(PUNKTE)]);
    expect(await agentBoardMeilensteine(y.d, { projekt: 'Bad Key' })).toBe(BOARD_EXIT.refused);
    expect(y.calls).toHaveLength(0);
  });
  it("--flach: one line each in the server's order, no indentation, the parent named", async () => {
    const x = seq([antwort(PUNKTE)]);
    await agentBoardMeilensteine(x.d, { projekt: 'neon', flach: true });
    expect(x.out).toEqual([
      'lv-6-10  Name lv-6-10  [level]',
      'lv-07  Name lv-07  [level]  (eltern lv-6-10)',
      'lv-01  Name lv-01',
    ]);
  });
  it('--json: the rows with their depth; flat without depth; the reason where there is one', async () => {
    const mit = pkt('x', { eltern: 'weg' });
    const x = seq([antwort([...PUNKTE, mit])]);
    await agentBoardMeilensteine(x.dj, { projekt: 'neon' });
    const j = JSON.parse(x.out[0]);
    expect(j.projekt).toBe('neon');
    expect(j.meilensteine.map((m: { key: string; tiefe: number }) => `${m.key}:${m.tiefe}`)).toEqual([
      'lv-6-10:0',
      'lv-07:1',
      'lv-01:0',
      'x:0',
    ]);
    expect(j.meilensteine[3].hinweis).toContain('gibt es nicht');
    const y = seq([antwort(PUNKTE)]);
    await agentBoardMeilensteine(y.dj, { projekt: 'neon', flach: true });
    expect(JSON.parse(y.out[0]).meilensteine[0]).not.toHaveProperty('tiefe');
  });
  it('no milestones: one line; an unknown project: unknown', async () => {
    const x = seq([antwort([pkt('u', { art: 'unterpunkt' })])]);
    await agentBoardMeilensteine(x.d, { projekt: 'neon' });
    expect(x.out).toEqual(['keine Meilensteine in neon']);
    const y = seq([{ status: 404, json: { success: false, error: 'no such project', errorCode: 'NOT_FOUND' } }]);
    expect(await agentBoardMeilensteine(y.d, { projekt: 'weg' })).toBe(BOARD_EXIT.unknown);
  });
});

describe('B10: the write verb `meilenstein <task> <key>` is unchanged next to it', () => {
  it('registered side by side; `meilenstein 3f2a lv-06` still posts the milestone of the card, `ls` is not special', async () => {
    const agent = new Command();
    let letzte: ((deps: AgentDeps) => Promise<number>) | null = null;
    registerBoardCommands(agent, async (_j, fn) => {
      letzte = fn;
    });
    const board = agent.commands.find((c) => c.name() === 'board')!;
    const namen = board.commands.map((c) => c.name());
    expect(namen).toContain('meilenstein');
    expect(namen).toContain('meilensteine');
    expect(namen.indexOf('meilensteine')).toBe(namen.indexOf('meilenstein') + 1);
    const ms = board.commands.find((c) => c.name() === 'meilenstein')!;
    expect(ms.registeredArguments.map((a) => a.name())).toEqual(['task', 'meilenstein']);
    await agent.parseAsync(['board', 'meilenstein', '3f2a', 'lv-06'], { from: 'user' });
    const x = seq([{ json: { success: true, data: { task: '3f2a', meilenstein: { key: 'lv-06' } } } }]);
    expect(await letzte!(x.d)).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/meilenstein',
      body: { meilenstein: 'lv-06' },
    });
    // "ls" is read as a card prefix, as before: there is no `meilenstein ls`
    await agent.parseAsync(['board', 'meilenstein', 'ls'], { from: 'user' });
    const y = seq([{ json: { success: true, data: {} } }]);
    expect(await letzte!(y.d)).toBe(BOARD_EXIT.refused);
    expect(y.calls).toHaveLength(0);
    // and the new verb is its own command
    await agent.parseAsync(['board', 'meilensteine', '--flach'], { from: 'user' });
    const z = seq([standard, { json: { success: true, data: { punkte: [] } } }]);
    expect(await letzte!(z.d)).toBe(0);
    expect(z.calls[1].path).toBe('/api/board/projekt/neon/punkte');
  });
});
