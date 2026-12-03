/**
 * @fileoverview `codeman agent board stand` (F1, src/cli-agent-board.ts): without a field it only reads (exit 0, no write),
 * with fields it writes only those, the hint for a technical word, the exit codes (403/409 → refused, 404 → unknown, 429),
 * `--json`; and `show` / `zeige` carry the current line with its age (and the status next to it) in a line of their own.
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import {
  BOARD_EXIT,
  agentBoardShow,
  agentBoardStand,
  agentBoardZeige,
  registerBoardCommands,
} from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const NOW = Date.parse('2026-12-03T12:00:00Z');
const vor = (h: number) => new Date(NOW - h * 3600_000).toISOString();

function deps(reply: { status?: number; json: unknown }, json = false) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json,
    now: () => NOW,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_ctx, o) => {
      calls.push(o);
      return { status: reply.status ?? 200, text: '', json: reply.json as never };
    },
  };
  return { d, calls, out, err };
}

const anzeige = (over: Record<string, unknown> = {}) => ({
  stand: { laeuft: 'Route A', naechstes: 'Test' },
  notiz: null,
  quelle: 'stand',
  ts: vor(3),
  von: 'welt-w2',
  alterStufe: 'neutral',
  hinweis: null,
  zeile: 'Läuft: Route A',
  ...over,
});
const karte = (standAnzeige: unknown, status: string | null = 'aktiv') => ({
  success: true,
  data: {
    card: {
      task: T1,
      title: 'Kegel-Ringe',
      abt: 'welt',
      category: 'run',
      dots: ['', '', '', '', '', ''],
      owner: { name: 'welt-w2', session: null },
      lastActivity: vor(3),
      joeOk: false,
      karte: status ? { status } : null,
      standAnzeige,
    },
    flow: { nodes: [], notes: [] },
  },
});

describe('agent board stand: reading', () => {
  it('without a field it reads (GET), writes nothing, exit 0', async () => {
    const x = deps({ json: karte(anzeige()) });
    expect(await agentBoardStand(x.d, { task: '3f2a' })).toBe(BOARD_EXIT.ok);
    expect(x.calls).toHaveLength(1);
    expect(x.calls[0]).toMatchObject({ method: 'GET', path: '/api/board/3f2a' });
    expect(x.out.join('\n')).toContain('Läuft: Route A');
    expect(x.out.join('\n')).toContain('Als Nächstes: Test');
    expect(x.out.join('\n')).toContain('Status aktiv');
    expect(x.out.join('\n')).toContain('vor 3h, von welt-w2');
  });
  it('shows "kein Stand" for an active card without a line, the old note marked, and the notes "angehalten" / "wartet"', async () => {
    const kein = deps({
      json: karte(anzeige({ stand: null, quelle: null, ts: null, von: null, zeile: null, alterStufe: 'kein' })),
    });
    await agentBoardStand(kein.d, { task: '3f2a' });
    expect(kein.out.join('\n')).toContain('noch kein Stand geschrieben');
    expect(kein.out.join('\n')).toContain('kein Stand');
    const notiz = deps({ json: karte(anzeige({ stand: null, quelle: 'notiz', notiz: 'Stand: Level 1 läuft' })) });
    await agentBoardStand(notiz.d, { task: '3f2a' });
    expect(notiz.out.join('\n')).toContain('aus Notiz (alt)');
    expect(notiz.out.join('\n')).toContain('Stand: Level 1 läuft');
    for (const h of ['angehalten', 'wartet']) {
      const x = deps({ json: karte(anzeige({ hinweis: h, alterStufe: null })) });
      await agentBoardStand(x.d, { task: '3f2a' });
      expect(x.out.join('\n')).toContain(h);
      expect(x.out.join('\n').toLowerCase()).not.toContain('wartet auf joe');
    }
  });
  it('an old chip is said in words (12 h and more)', async () => {
    const x = deps({ json: karte(anzeige({ ts: vor(30), alterStufe: 'rot' })) });
    await agentBoardStand(x.d, { task: '3f2a' });
    expect(x.out.join('\n')).toContain('vor 30h');
    expect(x.out.join('\n')).toContain('alt');
  });
  it('--json gives the answer as one object', async () => {
    const x = deps({ json: karte(anzeige()) }, true);
    expect(await agentBoardStand(x.d, { task: '3f2a' })).toBe(0);
    const j = JSON.parse(x.out[0]);
    expect(j).toMatchObject({ task: T1, status: 'aktiv', stand: { zeile: 'Läuft: Route A', quelle: 'stand' } });
  });
  it('an unknown card: exit unknown', async () => {
    const x = deps({ status: 404, json: { success: false, error: 'none', errorCode: 'NOT_FOUND' } });
    expect(await agentBoardStand(x.d, { task: 'zzzz' })).toBe(BOARD_EXIT.unknown);
  });
});

describe('agent board stand: writing', () => {
  const ok = (extra: Record<string, unknown> = {}) => ({
    json: {
      success: true,
      data: { id: 'x', task: T1, ts: vor(0), stand: { laeuft: 'Route A', naechstes: 'Test' }, ...extra },
    },
  });
  it('POSTs exactly the given fields, nothing else', async () => {
    const x = deps(ok());
    expect(await agentBoardStand(x.d, { task: '3f2a', laeuft: 'Route A', naechstes: 'Test' })).toBe(0);
    expect(x.calls).toHaveLength(1);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/stand',
      body: { laeuft: 'Route A', naechstes: 'Test' },
    });
    expect(Object.keys(x.calls[0].body as object).sort()).toEqual(['laeuft', 'naechstes']);
    expect(x.out[0]).toBe(`ok Stand gespeichert (3f2a91c0): Läuft: Route A · Als Nächstes: Test`);
    expect(x.err).toEqual([]);
  });
  it('each of the four options goes under its own key', async () => {
    const x = deps(ok());
    await agentBoardStand(x.d, { task: 'a', fertig: '1', laeuft: '2', naechstes: '3', wartet: '4' });
    expect(x.calls[0].body).toEqual({ fertig: '1', laeuft: '2', naechstes: '3', wartet: '4' });
  });
  it('a technical word: the hint comes on stderr, the exit is 0', async () => {
    const x = deps(ok({ hinweis: 'Fachbegriffe im Stand: src/x.ts. Joe liest ihn direkt: besser in Alltagssprache.' }));
    expect(await agentBoardStand(x.d, { task: '3f2a', laeuft: 'src/x.ts' })).toBe(0);
    expect(x.err.join('\n')).toContain('Hinweis: Fachbegriffe im Stand: src/x.ts');
  });
  it('--json prints the data including the hint', async () => {
    const x = deps(ok({ hinweis: 'h' }), true);
    await agentBoardStand(x.d, { task: '3f2a', laeuft: 'x' });
    expect(JSON.parse(x.out[0])).toMatchObject({ task: T1, hinweis: 'h' });
  });
  it.each([
    [403, BOARD_EXIT.refused],
    [409, BOARD_EXIT.refused],
    [400, BOARD_EXIT.refused],
    [404, BOARD_EXIT.unknown],
    [429, BOARD_EXIT.rateLimited],
    [500, BOARD_EXIT.error],
  ])('status %i gives the exit code %i', async (status, code) => {
    const x = deps({ status, json: { success: false, error: 'nein', errorCode: 'X' } });
    expect(await agentBoardStand(x.d, { task: '3f2a', laeuft: 'x' })).toBe(code);
    expect(x.err.join('\n')).toContain('nein');
  });
  it('the refusal of a stranger is said as it is (403 → refused)', async () => {
    const x = deps({
      status: 403,
      json: { success: false, error: 'the progress of this card: its owner (welt-w2) …', errorCode: 'FORBIDDEN' },
    });
    expect(await agentBoardStand(x.d, { task: '3f2a', laeuft: 'x' })).toBe(BOARD_EXIT.refused);
  });
});

describe('the verb is registered, in German', () => {
  it('"stand" has the four options, --json and a German help text', () => {
    const agent = new Command();
    registerBoardCommands(agent, async () => {});
    const stand = agent.commands.find((c) => c.name() === 'board')!.commands.find((c) => c.name() === 'stand')!;
    expect(stand.options.map((o) => o.long)).toEqual([
      '--fertig',
      '--laeuft',
      '--naechstes',
      '--wartet',
      '--karte',
      '--bild',
      '--json',
    ]); // S1: the short form's two options
    expect(stand.description()).toContain('Stand einer Karte');
    expect(stand.description()).toContain('Ohne Option zeigt der Befehl den aktuellen Stand');
  });
});

describe('show and zeige carry the line of the progress', () => {
  it('show: its own line with the status, the age and the author, then the fields', async () => {
    const x = deps({ json: karte(anzeige()) });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    const text = x.out.join('\n');
    expect(text).toContain('  stand    Status aktiv · vor 3h, von welt-w2');
    expect(text).toContain('           Läuft: Route A');
    expect(text).toContain('           Als Nächstes: Test');
  });
  it('show: a card without a head says so; an answer without the field (older server) adds nothing', async () => {
    const ohneKopf = deps({
      json: karte(anzeige({ stand: null, quelle: null, ts: null, von: null, zeile: null, alterStufe: null }), null),
    });
    await agentBoardShow(ohneKopf.d, '3f2a');
    expect(ohneKopf.out.join('\n')).toContain('ohne Kartenkopf');
    const alt = deps({ json: karte(undefined) });
    await agentBoardShow(alt.d, '3f2a');
    expect(alt.out.join('\n')).not.toContain('stand ');
  });
  it('zeige: the line from the card view, with the note marked when it comes from an old note', async () => {
    const view = (board_stand: unknown) => ({
      json: {
        success: true,
        data: {
          uuid: T1,
          description: 'Kegel-Ringe',
          project: 'neon.welt',
          status: 'pending',
          board_status: 'aktiv',
          depends: [],
          annotations: [],
          ...(board_stand ? { board_stand } : {}),
        },
      },
    });
    const x = deps(view({ text: 'Läuft: Route A', ts: vor(5), von: 'welt-w2', quelle: 'stand' }));
    await agentBoardZeige(x.d, '3f2a');
    expect(x.out.join('\n')).toContain('stand: Läuft: Route A (vor 5h, von welt-w2)');
    const n = deps(view({ text: 'Stand: alt', ts: vor(5), von: 'welt-w2', quelle: 'notiz' }));
    await agentBoardZeige(n.d, '3f2a');
    expect(n.out.join('\n')).toContain('stand: aus Notiz (alt): Stand: alt');
    const keiner = deps(view(null));
    await agentBoardZeige(keiner.d, '3f2a');
    expect(keiner.out.join('\n')).not.toContain('stand:');
  });
});

describe('B3: the answer field is called `fachwoerter`', () => {
  it('--json passes it through as it is; the plain output still shows only the hint', async () => {
    const data = {
      id: 'x',
      task: T1,
      ts: vor(0),
      stand: { laeuft: 'src/x.ts' },
      hinweis: 'Fachbegriffe im Stand: src/x.ts.',
      fachwoerter: ['src/x.ts'],
    };
    const j = deps({ json: { success: true, data } }, true);
    await agentBoardStand(j.d, { task: '3f2a', laeuft: 'src/x.ts' });
    expect(JSON.parse(j.out[0])).toMatchObject({ fachwoerter: ['src/x.ts'] });
    expect(JSON.parse(j.out[0])).not.toHaveProperty('uebersteuert');
    const t = deps({ json: { success: true, data } });
    await agentBoardStand(t.d, { task: '3f2a', laeuft: 'src/x.ts' });
    expect(t.err.join('\n')).toContain('Hinweis: Fachbegriffe im Stand: src/x.ts.');
  });
});
