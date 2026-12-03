/**
 * @fileoverview Paket S1, the CLI: `board stand "<Satz>" [--bild] [--karte]` (S1a/S1c) with a fake transport. The card is found from
 * the session's own running cards (exactly one; several only where its newest entry lies on exactly one, the others are printed; else
 * an error with the list), `--karte` forces, a hex-like first argument is a card (K1) and a sentence otherwise, the picture goes
 * up first, then the line, then the beleg (K3: a refused line writes no beleg and takes the copy back; a failed beleg says "Stand
 * gespeichert, Bild NICHT angehängt"), `board helfer`, `show` lists helpers, `ls` counts full cards.
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import {
  agentBoardHelfer,
  agentBoardLs,
  agentBoardShow,
  agentBoardStandKurz,
  agentBoardUebernehmen,
  BOARD_EXIT,
  istKartenId,
  registerBoardCommands,
} from '../src/cli-agent-board.js';
import { MAX_STAND_PER_CARD } from '../src/board/board-store.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const ICH = 'aaaaaaaa-1111-4111-8111-111111111111';
const U = (n: number) => `a8f9fe1a-b642-434a-bc4a-5906929ff${String(n).padStart(3, '0')}`;
const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
const NOW = Date.parse('2026-12-03T12:00:00Z');
const card = (n: number, o: Record<string, unknown> = {}) => ({
  task: U(n),
  title: `Karte ${n}`,
  abt: 'welt',
  projekt: 'neon',
  category: 'run',
  dots: [],
  owner: { name: 'ich', session: { id: ICH, status: 'ok' } },
  lastActivity: '2026-12-03T08:00:00Z',
  joeOk: false,
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  letzterEintragVon: null,
  helfer: [],
  helferSessions: [],
  ...o,
});
const FREMDER = { name: 'andere', session: { id: 'bbbbbbbb-2222-4222-8222-222222222222', status: 'ok' } };

interface Antworten {
  karten?: unknown[];
  stand?: { status: number; json: unknown };
  kopie?: { status: number; json: unknown };
  eintrag?: { status: number; json: unknown };
  detail?: unknown;
}
function fake(a: Antworten = {}, json = false) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const ok = (data: unknown) => ({ status: 200, text: '', json: { success: true, data } as never });
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: ICH },
    json,
    now: () => NOW,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      if (o.path === '/api/board') return ok({ tw: { state: 'ok' }, cards: a.karten ?? [card(1)] });
      if (o.path.endsWith('/kopie') && o.method === 'POST')
        return a.kopie ? { status: a.kopie.status, text: '', json: a.kopie.json as never } : ok({ kopie: KOPIE });
      if (o.method === 'DELETE') return ok({});
      if (o.path.endsWith('/stand') && o.method === 'POST')
        return a.stand
          ? { status: a.stand.status, text: '', json: a.stand.json as never }
          : ok({ task: o.path.split('/')[3], stand: { laeuft: (o.body as { laeuft: string }).laeuft } });
      if (o.path.endsWith('/eintrag'))
        return a.eintrag
          ? { status: a.eintrag.status, text: '', json: a.eintrag.json as never }
          : ok({ id: 'e', station: 'beleg' });
      if (o.path.endsWith('/helfer')) return ok({ task: U(1), helfer: ['fremd-w9'] });
      const m = o.path.match(/^\/api\/board\/([^/]+)$/);
      if (m)
        return a.detail
          ? ok(a.detail)
          : { status: 404, text: '', json: { success: false, error: 'unknown task' } as never };
      return { status: 404, text: '', json: { success: false, error: 'no' } as never };
    },
  };
  return { d, calls, out, err };
}
const posts = (c: RequestOptions[], ende: string) => c.filter((x) => x.method === 'POST' && x.path.endsWith(ende));
const base = {
  host: 'albus',
  cwd: '/work',
  fileExists: () => true,
  fileSize: () => 8,
  readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
};

describe('S1a: which card', () => {
  it('exactly one running card of mine: that one, the line carries `uebernehmen`, the output names the card', async () => {
    const x = fake({
      karten: [
        card(1),
        card(2, { owner: FREMDER }),
        card(3, { ampel: { wert: 'geplant', text: '' }, category: 'plan' }),
      ],
    });
    expect(await agentBoardStandKurz(x.d, { satz: 'Ampeln, Phase 2' })).toBe(BOARD_EXIT.ok);
    const p = posts(x.calls, '/stand');
    expect(p).toHaveLength(1);
    expect(p[0].path).toBe(`/api/board/${U(1)}/stand`);
    expect(p[0].body).toEqual({ laeuft: 'Ampeln, Phase 2', uebernehmen: true });
    expect(x.out[0]).toBe(`→ Karte ${U(1).slice(0, 8)} Karte 1`);
    expect(x.out[1]).toContain('ok Stand gespeichert');
  });
  it('a stuck card counts as running; a parked, planned or finished one does not', async () => {
    const x = fake({
      karten: [
        card(1, { ampel: { wert: 'haengt', text: '' }, category: 'stuck' }),
        card(2, { ampel: { wert: 'geparkt', text: '' } }),
        card(3, { ampel: { wert: 'fertig', text: '' } }),
      ],
    });
    expect(await agentBoardStandKurz(x.d, { satz: 'x' })).toBe(0);
    expect(posts(x.calls, '/stand')[0].path).toContain(U(1));
  });
  it('several: the one where my newest entry lies; the others are printed', async () => {
    const x = fake({
      karten: [
        card(1, { letzterEintragVon: { session: 'zzz', ts: '2026-12-03T09:00:00Z' } }),
        card(2, { letzterEintragVon: { session: ICH, ts: '2026-12-03T10:00:00Z' } }),
        card(3),
      ],
    });
    expect(await agentBoardStandKurz(x.d, { satz: 'x' })).toBe(0);
    expect(posts(x.calls, '/stand')[0].path).toContain(U(2));
    const hinweis = x.err.join('\n');
    expect(hinweis).toContain('2 weitere laufende Karte');
    expect(hinweis).toContain(U(1).slice(0, 8));
    expect(hinweis).toContain('Karte 3');
  });
  it('several without a clear newest (none or two of mine): an error with the list and the way out, nothing written', async () => {
    for (const karten of [
      [card(1), card(2)],
      [
        card(1, { letzterEintragVon: { session: ICH, ts: 'a' } }),
        card(2, { letzterEintragVon: { session: ICH, ts: 'b' } }),
      ],
    ]) {
      const x = fake({ karten });
      expect(await agentBoardStandKurz(x.d, { satz: 'x' })).toBe(BOARD_EXIT.refused);
      expect(x.err.join('\n')).toContain('--karte <id>');
      expect(x.err.join('\n')).toContain('Karte 1');
      expect(posts(x.calls, '/stand')).toHaveLength(0);
    }
  });
  it('none: an error with the hint `board neu` and `--karte`', async () => {
    const x = fake({ karten: [card(1, { owner: FREMDER })] });
    expect(await agentBoardStandKurz(x.d, { satz: 'x' })).toBe(BOARD_EXIT.refused);
    expect(x.err.join('\n')).toMatch(/board neu/);
    expect(x.err.join('\n')).toMatch(/--karte/);
    expect(posts(x.calls, '/stand')).toHaveLength(0);
  });
  it('a card I am a named helper on is a candidate for me (and only for me)', async () => {
    const x = fake({ karten: [card(1, { owner: FREMDER, helferSessions: [ICH] })] });
    expect(await agentBoardStandKurz(x.d, { satz: 'x' })).toBe(0);
    expect(posts(x.calls, '/stand')[0].path).toContain(U(1));
    const y = fake({ karten: [card(1, { owner: FREMDER, helferSessions: ['bbbbbbbb-2222-4222-8222-222222222222'] })] });
    expect(await agentBoardStandKurz(y.d, { satz: 'x' })).toBe(BOARD_EXIT.refused);
  });
  it("`--karte` forces the card without looking at the list; the rights are the server's (a 403 stays one)", async () => {
    const x = fake({ stand: { status: 403, json: { success: false, error: 'the progress of this card: its owner' } } });
    expect(await agentBoardStandKurz(x.d, { satz: 'x', karte: U(7) })).toBe(BOARD_EXIT.refused);
    expect(x.calls.some((c) => c.path === '/api/board')).toBe(false);
    expect(posts(x.calls, '/stand')[0].path).toBe(`/api/board/${U(7)}/stand`);
    expect(x.err.join('\n')).toContain('the progress of this card');
  });
  it('other fields can ride along; `unverändert` is said and not an error; --json carries the task', async () => {
    const x = fake({
      stand: {
        status: 200,
        json: { success: true, data: { task: U(1), unveraendert: true, stand: { laeuft: 'x', fertig: 'A' } } },
      },
    });
    expect(await agentBoardStandKurz(x.d, { satz: 'x', fertig: 'A', naechstes: '-' })).toBe(0);
    expect(posts(x.calls, '/stand')[0].body).toEqual({ laeuft: 'x', fertig: 'A', naechstes: '-', uebernehmen: true });
    expect(x.out.join('\n')).toContain('Stand unverändert, nichts geschrieben');
    const j = fake({}, true);
    await agentBoardStandKurz(j.d, { satz: 'x' });
    expect(JSON.parse(j.out.join(''))).toMatchObject({ task: U(1) });
  });
  it('an empty sentence is refused', async () => {
    const x = fake();
    expect(await agentBoardStandKurz(x.d, { satz: '   ' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
  });
});

describe('K1: the first argument', () => {
  it('a card id is hex and dashes, at least 8 characters; anything else is a sentence', () => {
    for (const ja of ['deadbeef', 'a8f9fe1a-b642', U(1), 'A8F9FE1A']) expect(istKartenId(ja), ja).toBe(true);
    for (const nein of ['Rampe', 'fertig mit allem', 'deadbee', 'deadbeeg', 'cafe', 'Ampeln, Phase 2', ''])
      expect(istKartenId(nein), nein).toBe(false);
  });
  const lauf = async (args: string[], a: Antworten = {}) => {
    const x = fake(a);
    const agent = new Command();
    agent.exitOverride();
    registerBoardCommands(agent, async (_json, fn) => {
      await fn(x.d);
    });
    await agent.parseAsync(['board', ...args], { from: 'user' });
    return x;
  };
  it('`stand deadbeef` without a hit is an error and is NOT written as a sentence', async () => {
    const x = await lauf(['stand', 'deadbeef']);
    expect(posts(x.calls, '/stand')).toHaveLength(0);
    expect(x.calls[0].method).toBe('GET');
    expect(x.calls[0].path).toBe('/api/board/deadbeef');
  });
  it('a sentence goes to the short form; the old long form `stand <id> --laeuft` stays as it was (no `uebernehmen`)', async () => {
    const kurz = await lauf(['stand', 'Rampe fertig']);
    expect(posts(kurz.calls, '/stand')[0].body).toEqual({ laeuft: 'Rampe fertig', uebernehmen: true });
    const lang = await lauf(['stand', U(1), '--laeuft', 'x', '--fertig', 'y']);
    expect(posts(lang.calls, '/stand')[0].body).toEqual({ fertig: 'y', laeuft: 'x' });
    expect(posts(lang.calls, '/stand')[0].path).toBe(`/api/board/${U(1)}/stand`);
  });
  it('a hex word as the sentence needs --karte', async () => {
    const x = await lauf(['stand', 'deadbeef', '--karte', U(1)]);
    expect(posts(x.calls, '/stand')[0].body).toEqual({ laeuft: 'deadbeef', uebernehmen: true });
  });
});

describe('S1c: --bild', () => {
  it('upload first, then the line, then a beleg "Stand: <Satz>" with the copy; the order is fixed', async () => {
    const x = fake();
    expect(await agentBoardStandKurz(x.d, { ...base, satz: 'Rampe steht', bild: 'rampe.png' })).toBe(0);
    const reihenfolge = x.calls
      .filter((c) => c.method === 'POST')
      .map((c) => c.path.replace(/^\/api\/board\/[^/]+/, ''));
    expect(reihenfolge).toEqual(['/kopie', '/stand', '/eintrag']);
    const beleg = posts(x.calls, '/eintrag')[0].body as {
      station: string;
      text: string;
      refs: { kopie: { id: string }; pfad: string }[];
    };
    expect(beleg).toMatchObject({ station: 'beleg', text: 'Stand: Rampe steht' });
    expect(beleg.refs[0].kopie.id).toBe(KOPIE.id);
    expect(beleg.refs[0].pfad).toBe('/work/rampe.png');
  });
  it('the picture cannot be saved: an error and NO line', async () => {
    const x = fake({ kopie: { status: 500, json: { success: false, error: 'kaputt' } } });
    expect(await agentBoardStandKurz(x.d, { ...base, satz: 'x', bild: 'a.png' })).toBe(BOARD_EXIT.refused);
    expect(posts(x.calls, '/stand')).toHaveLength(0);
    expect(posts(x.calls, '/eintrag')).toHaveLength(0);
    expect(x.err.join('\n')).toContain('kein Stand geschrieben');
  });
  it('a missing file or a wrong type: an error before anything is sent', async () => {
    const a = fake();
    expect(await agentBoardStandKurz(a.d, { ...base, fileExists: () => false, satz: 'x', bild: 'weg.png' })).toBe(
      BOARD_EXIT.refused
    );
    const b = fake();
    expect(await agentBoardStandKurz(b.d, { ...base, satz: 'x', bild: 'a.exe' })).toBe(BOARD_EXIT.refused);
    expect(a.calls).toHaveLength(0);
    expect(b.calls).toHaveLength(0);
  });
  it('K3: a refused line (a foreign card, 403) writes NO beleg and takes the copy back', async () => {
    const x = fake({ stand: { status: 403, json: { success: false, error: 'not yours' } } });
    expect(await agentBoardStandKurz(x.d, { ...base, satz: 'x', bild: 'a.png', karte: U(9) })).toBe(BOARD_EXIT.refused);
    expect(posts(x.calls, '/eintrag')).toHaveLength(0);
    expect(x.calls.some((c) => c.method === 'DELETE' && c.path.endsWith(`/kopie/${KOPIE.id}`))).toBe(true);
  });
  it('K3: a failed beleg after a saved line: "Stand gespeichert, Bild NICHT angehängt", exit 1', async () => {
    const x = fake({ eintrag: { status: 429, json: { success: false, error: 'too many board entries' } } });
    expect(await agentBoardStandKurz(x.d, { ...base, satz: 'x', bild: 'a.png' })).toBe(BOARD_EXIT.error);
    expect(posts(x.calls, '/stand')).toHaveLength(1);
    expect(x.err.join('\n')).toContain('Stand gespeichert, Bild NICHT angehängt');
  });
  it('--bild only with the short form', async () => {
    const x = fake();
    const agent = new Command();
    agent.exitOverride();
    registerBoardCommands(agent, async (_j, fn) => {
      await fn(x.d);
    });
    const before = process.exitCode;
    const orig = console.error;
    console.error = () => {};
    try {
      await agent.parseAsync(['board', 'stand', U(1), '--bild', 'a.png'], { from: 'user' });
      expect(process.exitCode).toBe(BOARD_EXIT.refused);
    } finally {
      console.error = orig;
      process.exitCode = before;
    }
    expect(x.calls).toHaveLength(0);
  });
});

describe('helpers in the CLI', () => {
  it('`board helfer <karte> <id>` sends the id (the server stores the name), a name goes as the name, --weg ends', async () => {
    const a = fake();
    expect(await agentBoardHelfer(a.d, { task: U(1), wer: 'bbbbbbbb-2222' })).toBe(0);
    expect(posts(a.calls, '/helfer')[0].body).toEqual({ session: 'bbbbbbbb-2222' });
    const b = fake();
    await agentBoardHelfer(b.d, { task: U(1), wer: 'qa-w1', weg: true });
    expect(posts(b.calls, '/helfer')[0].body).toEqual({ name: 'qa-w1', weg: true });
    expect(a.out.join('\n')).toContain('Helfer der Karte');
  });
  it('a refusal of the server stays a refusal', async () => {
    const x = fake();
    x.d.request = async () => ({
      status: 403,
      text: '',
      json: { success: false, error: 'helpers of this card: its owner' } as never,
    });
    expect(await agentBoardHelfer(x.d, { task: U(1), wer: 'qa-w1' })).toBe(BOARD_EXIT.refused);
  });
  it('`show` lists the helpers', async () => {
    const x = fake({
      detail: {
        card: card(1, { helfer: ['qa-w1', 'fremd-w9'] }),
        flow: { nodes: [], notes: [] },
        kommentare: [],
        entscheidungen: [],
      },
    });
    await agentBoardShow(x.d, U(1));
    expect(x.out.join('\n')).toContain('helfer: qa-w1, fremd-w9');
  });
});

describe('ls: full cards', () => {
  it('counts the cards whose progress lines are used up; nothing without any', async () => {
    const voll = card(1, { standAnzeige: { anzahl: MAX_STAND_PER_CARD } });
    const x = fake({ karten: [voll, card(2)] });
    await agentBoardLs(x.d);
    expect(x.out.join('\n')).toContain(`Stand voll: 1 Karte(n) mit ${MAX_STAND_PER_CARD} Zeilen: ${U(1).slice(0, 8)}`);
    const y = fake({ karten: [card(2)] });
    await agentBoardLs(y.d);
    expect(y.out.join('\n')).not.toContain('Stand voll');
  });
});

describe('uebernehmen (Nachtrag 6/8, CLI)', () => {
  const antwort = (status: number, json: unknown) => async (_c: unknown, o: RequestOptions) => {
    calls.push(o);
    return { status, text: '', json: json as never };
  };
  const calls: RequestOptions[] = [];
  const deps = (reply: ReturnType<typeof antwort>, json = false) => {
    calls.length = 0;
    const out: string[] = [];
    const err: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: ICH },
      json,
      now: () => NOW,
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      request: reply as never,
    };
    return { d, out, err };
  };
  const ok = { success: true, data: { task: U(1), abt: 'welt', titel: 'Kegel-Ringe', geparkt: false } };

  it("sends abt, titel and parken to the card's route; one hit, nothing else", async () => {
    const x = deps(antwort(200, { ...ok, data: { ...ok.data, geparkt: true } }));
    expect(await agentBoardUebernehmen(x.d, { task: U(1), abt: 'welt', titel: 'Neu', parken: 'alt' })).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: `/api/board/${U(1)}/uebernehmen`,
      body: { abt: 'welt', titel: 'Neu', parken: 'alt' },
    });
    expect(x.out[0]).toContain('übernommen');
    expect(x.out[0]).toContain('geparkt');
  });
  it('without the optional fields only abt goes; --json passes the answer through', async () => {
    const x = deps(antwort(200, ok), true);
    await agentBoardUebernehmen(x.d, { task: U(1), abt: 'welt' });
    expect(calls[0].body).toEqual({ abt: 'welt' });
    expect(JSON.parse(x.out.join(''))).toMatchObject({ task: U(1), abt: 'welt' });
  });
  it('the server\'s refusals stay refusals (403, 409, 400) and 404 is "unknown"', async () => {
    for (const [status, code] of [
      [403, BOARD_EXIT.refused],
      [409, BOARD_EXIT.refused],
      [400, BOARD_EXIT.refused],
      [404, BOARD_EXIT.unknown],
    ] as const) {
      const x = deps(antwort(status, { success: false, error: 'nein' }));
      expect(await agentBoardUebernehmen(x.d, { task: U(1), abt: 'welt' }), String(status)).toBe(code);
    }
  });
  it('an empty --abt is refused before any request', async () => {
    const x = deps(antwort(200, ok));
    expect(await agentBoardUebernehmen(x.d, { task: U(1), abt: ' ' })).toBe(BOARD_EXIT.refused);
    expect(calls).toHaveLength(0);
  });
  it('the verb is registered and --abt is required', () => {
    const agent = new Command();
    registerBoardCommands(agent, async () => {});
    const v = agent.commands.find((c) => c.name() === 'board')!.commands.find((c) => c.name() === 'uebernehmen')!;
    expect(v.options.find((o) => o.long === '--abt')!.required).toBe(true);
    expect(v.options.map((o) => o.long)).toEqual(['--abt', '--titel', '--parken', '--json']);
  });
  it('`show` of a card without a board head names the way out; with a head or a plan it does not', async () => {
    const mk = (karte: unknown, plan?: unknown) =>
      fake({
        detail: {
          card: card(1, { karte, ...(plan ? { plan } : {}) }),
          flow: { nodes: [], notes: [] },
          kommentare: [],
          entscheidungen: [],
        },
      });
    const ohne = mk(null);
    await agentBoardShow(ohne.d, U(1));
    expect(ohne.out.join('\n')).toContain(
      `ohne Board-Kopf – codeman agent board uebernehmen ${U(1).slice(0, 8)} --abt <abteilung>`
    );
    for (const x of [mk({ status: 'aktiv' }), mk(null, { an: null }), mk(undefined)]) {
      await agentBoardShow(x.d, U(1));
      expect(x.out.join('\n')).not.toContain('ohne Board-Kopf');
    }
  });
});
