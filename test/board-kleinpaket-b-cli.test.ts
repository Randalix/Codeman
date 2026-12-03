/**
 * @fileoverview CLI points of Kleinpaket B (src/cli-agent-board.ts): B1 `meilenstein-info --zeige` (reads, writes nothing, the
 * newest value per field with its label, empty fields left out, Joe's sentence, picture ids, parts, `--json`, refused together
 * with the write options) and B10 `board meilensteine` (the folder tree, `--flach`, the old write verb unchanged).
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { BOARD_EXIT, agentBoardMeilensteinInfo, registerBoardCommands } from '../src/cli-agent-board.js';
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
