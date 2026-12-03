/**
 * @fileoverview Paket S2, the CLI: `board slot` (list, `neu`, change by an id prefix; the CLI sends `zeit`/`datum`/`morgen` as typed and
 * the server resolves them; usage errors are rc 2), `board show` lists the slots; the S1 short form still finds a ruhend card (W1: the
 * cards "in Arbeit" are the same, the split is only in the browser); and the S1 behaviour held (K2): `--bild` with the answer
 * "unverändert" still writes the beleg with the picture.
 */
import { describe, expect, it } from 'vitest';
import { agentBoardShow, agentBoardSlot, agentBoardStandKurz, BOARD_EXIT } from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const ICH = 'aaaaaaaa-1111-4111-8111-111111111111';
const T = 'a8f9fe1a-b642-434a-bc4a-5906929ff001';
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '11111111-2222-4222-8222-222222222222';
const S3 = '33333333-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-12-03T12:00:00Z');
const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
const slotRow = (id: string, extra: Record<string, unknown> = {}) => ({
  slot: id,
  von: '2099-01-01T13:47:00.000Z',
  bis: '2099-01-01T14:04:00.000Z',
  wer: 'qa-w3',
  was: 'build',
  ort: 'Huff',
  status: 'geplant',
  zeile: 'Huff 14:47–15:04 build (qa-w3)',
  ueberzogen: false,
  ueberfaellig: false,
  ...extra,
});
const karte = (o: Record<string, unknown> = {}) => ({
  task: T,
  title: 'Karte 1',
  abt: 'welt',
  projekt: 'neon',
  category: 'run',
  dots: [],
  owner: { name: 'ich', session: { id: ICH, status: 'ok' } },
  lastActivity: '2026-12-02T08:00:00Z',
  joeOk: false,
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  letzterEintragVon: null,
  helfer: [],
  helferSessions: [],
  ...o,
});

interface Antworten {
  slots?: unknown[];
  post?: { status: number; json: unknown };
  stand?: unknown;
  karten?: unknown[];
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
      if (o.path === '/api/board') return ok({ tw: { state: 'ok' }, cards: a.karten ?? [karte()] });
      if (o.path.endsWith('/slot') && o.method === 'POST')
        return a.post
          ? { status: a.post.status, text: '', json: a.post.json as never }
          : ok({ task: T, slot: slotRow(S3, { status: 'laeuft' }) });
      if (o.path.endsWith('/kopie') && o.method === 'POST') return ok({ kopie: KOPIE });
      if (o.path.endsWith('/stand') && o.method === 'POST')
        return ok(a.stand ?? { task: T, stand: { laeuft: 'x' }, unveraendert: true });
      if (o.path.endsWith('/eintrag')) return ok({ id: 'e', station: 'beleg' });
      if (o.path === `/api/board/${T}`)
        return ok({
          card: karte({ slot: (a.slots ?? [])[0] ?? null }),
          flow: { nodes: [], notes: [] },
          kommentare: [],
          entscheidungen: [],
          slots: a.slots ?? [],
        });
      return { status: 404, text: '', json: { success: false, error: 'no' } as never };
    },
  };
  return { d, calls, out, err };
}
const posts = (c: RequestOptions[], ende: string) => c.filter((x) => x.method === 'POST' && x.path.endsWith(ende));

describe('board slot', () => {
  it('`neu`: the CLI sends zeit, datum, morgen as typed (the server resolves them) and prints the slot id', async () => {
    const x = fake();
    const rc = await agentBoardSlot(x.d, {
      task: T,
      id: 'neu',
      zeit: '14:47-15:04',
      datum: '2099-01-01',
      wer: 'qa-w3',
      was: 'build',
      ort: 'Huff',
      sha: 'abcdef1',
    });
    expect(rc).toBe(BOARD_EXIT.ok);
    expect(posts(x.calls, '/slot')[0].body).toEqual({
      neu: { zeit: '14:47-15:04', datum: '2099-01-01', wer: 'qa-w3', was: 'build', ort: 'Huff', sha: 'abcdef1' },
    });
    expect(x.out).toEqual([S3]);
  });
  it('`neu --morgen` sends `morgen: true`; `--json` prints task and slot id', async () => {
    const x = fake({}, true);
    await agentBoardSlot(x.d, {
      task: T,
      id: 'neu',
      zeit: '09:00-10:00',
      morgen: true,
      wer: 'a',
      was: 'b',
      ort: 'Pixel',
    });
    expect((posts(x.calls, '/slot')[0].body as { neu: Record<string, unknown> }).neu.morgen).toBe(true);
    expect(JSON.parse(x.out[0])).toEqual({ task: T, slot: S3 });
  });
  it('`neu` without a required field is rc 2 before any request; `--datum` with `--morgen` is rc 2', async () => {
    for (const weg of ['zeit', 'wer', 'was', 'ort']) {
      const x = fake();
      const o: Record<string, unknown> = { task: T, id: 'neu', zeit: '09:00-10:00', wer: 'a', was: 'b', ort: 'Huff' };
      delete o[weg];
      expect(await agentBoardSlot(x.d, o as never), weg).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
    const y = fake();
    expect(
      await agentBoardSlot(y.d, {
        task: T,
        id: 'neu',
        zeit: '09:00-10:00',
        datum: '2099-01-01',
        morgen: true,
        wer: 'a',
        was: 'b',
        ort: 'Huff',
      })
    ).toBe(2);
    expect(y.calls).toHaveLength(0);
  });
  it("a change by an id prefix of 8+ characters; the id is resolved through the card's list", async () => {
    const x = fake({ slots: [slotRow(S1), slotRow(S3)] });
    expect(await agentBoardSlot(x.d, { task: T, id: S3.slice(0, 8), status: 'laeuft' })).toBe(BOARD_EXIT.ok);
    expect(posts(x.calls, '/slot')[0].body).toEqual({ slot: S3, aenderung: { status: 'laeuft' } });
  });
  it('an ambiguous prefix is refused with the candidates; an unknown one is "unknown"; a short one and no change are rc 2', async () => {
    const x = fake({ slots: [slotRow(S1), slotRow(S2)] });
    expect(await agentBoardSlot(x.d, { task: T, id: '11111111', status: 'fertig' })).toBe(BOARD_EXIT.refused);
    expect(x.err.join('\n')).toMatch(/nicht eindeutig/);
    expect(posts(x.calls, '/slot')).toHaveLength(0);
    expect(await agentBoardSlot(x.d, { task: T, id: '99999999', status: 'fertig' })).toBe(BOARD_EXIT.unknown);
    expect(await agentBoardSlot(x.d, { task: T, id: '1111', status: 'fertig' })).toBe(2);
    expect(await agentBoardSlot(x.d, { task: T, id: S1 })).toBe(2);
  });
  it('`--sha -` sends null (removes it); a full id needs no lookup', async () => {
    const x = fake();
    await agentBoardSlot(x.d, { task: T, id: S1, sha: '-' });
    expect(posts(x.calls, '/slot')[0].body).toEqual({ slot: S1, aenderung: { sha: null } });
    expect(x.calls.filter((c) => c.method === 'GET')).toHaveLength(0);
  });
  it('a refusal of the server (403) is passed on with exit 4', async () => {
    const x = fake({ post: { status: 403, json: { success: false, error: 'slots are set by the coordination' } } });
    expect(await agentBoardSlot(x.d, { task: T, id: S1, status: 'fertig' })).toBe(BOARD_EXIT.refused);
    expect(x.err.join('\n')).toMatch(/coordination/);
  });
  it('the list: one line per slot with the status and what the server flagged; `--json` the array; none says so', async () => {
    const x = fake({
      slots: [slotRow(S1, { ueberfaellig: true }), slotRow(S3, { status: 'laeuft', ueberzogen: true })],
    });
    expect(await agentBoardSlot(x.d, { task: T })).toBe(0);
    expect(x.out[0]).toContain('Huff 14:47–15:04 build (qa-w3) [geplant]');
    expect(x.out[0]).toContain('überfällig');
    expect(x.out[1]).toContain('[laeuft]');
    expect(x.out[1]).toContain('überzogen');
    const j = fake({ slots: [slotRow(S1)] }, true);
    await agentBoardSlot(j.d, { task: T });
    expect(JSON.parse(j.out[0])).toHaveLength(1);
    const leer = fake();
    await agentBoardSlot(leer.d, { task: T });
    expect(leer.out).toEqual(['(keine Slots)']);
  });
  it('`show` lists the slots', async () => {
    const x = fake({ slots: [slotRow(S1, { status: 'laeuft' })] });
    expect(await agentBoardShow(x.d, T)).toBe(0);
    expect(x.out.join('\n')).toMatch(/slot 11111111 Huff 14:47–15:04 build \(qa-w3\) \[laeuft\]/);
  });
});

describe('W1: the short form finds a ruhend card; K2 of S1: --bild with "unverändert"', () => {
  it('a card the server marks `ruhend` is a running card of mine like any other (the split is only in the browser)', async () => {
    const x = fake({ karten: [karte({ ruhend: true })] });
    expect(await agentBoardStandKurz(x.d, { satz: 'weiter geht es' })).toBe(BOARD_EXIT.ok);
    expect(posts(x.calls, '/stand')[0].path).toBe(`/api/board/${T}/stand`);
  });
  it('`--bild` and the answer "unverändert": the beleg with the picture is written all the same', async () => {
    const x = fake({ stand: { task: T, stand: { laeuft: 'Rampe steht' }, unveraendert: true } });
    const rc = await agentBoardStandKurz(x.d, {
      satz: 'Rampe steht',
      bild: 'rampe.png',
      host: 'albus',
      cwd: '/work',
      fileExists: () => true,
      fileSize: () => 8,
      readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
    });
    expect(rc).toBe(0);
    const belege = posts(x.calls, '/eintrag');
    expect(belege).toHaveLength(1);
    expect(belege[0].body).toMatchObject({ station: 'beleg', text: 'Stand: Rampe steht' });
  });
});
