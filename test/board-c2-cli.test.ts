/**
 * @fileoverview Paket C-2, the CLI: `board punkt-kommentar hinweis` (no place option = the whole point; `--konzept <feld>` with the
 * three parts of the concept, the form checked here; at most one place), `board meilenstein-info` (a chapter's `konzept` and `story`
 * take line breaks, every other field stays one line; `--feld-aus-wiki feld=verweis` goes to the server as `felderAusWiki`, its
 * form checked here; `--zeige` prints the source) with a fake transport.
 */
import { describe, expect, it } from 'vitest';
import {
  agentBoardMeilensteinInfo,
  agentBoardPunkt,
  agentBoardPunktKommentar,
  BOARD_EXIT,
} from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const ICH = 'aaaaaaaa-1111-4111-8111-111111111111';

function fake(antwort: { status?: number; json?: unknown } = {}) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const ok = (data: unknown) => ({ status: 200, text: '', json: { success: true, data } as never });
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: ICH },
    json: false,
    now: () => Date.parse('2026-12-03T12:00:00Z'),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      if (o.path === '/api/board') return ok({ standard: 'neon', cards: [], tw: { state: 'ok' } });
      if (antwort.status && antwort.status !== 200)
        return { status: antwort.status, text: '', json: (antwort.json ?? { success: false, error: 'no' }) as never };
      if (o.path.endsWith('/info')) return ok({ id: 'i1', projekt: 'neon', key: 'kap-2' });
      if (o.path.endsWith('/hinweis')) return ok({ id: 'h1' });
      if (o.path.endsWith('/punkt') && o.method === 'POST')
        return ok({ neu: false, punkt: { key: 'au-sedan-sound', name: 'Sound', art: 'unterpunkt', bereich: 'autos' } });
      if (o.method === 'GET' && o.path.includes('/meilenstein/'))
        return ok(
          antwort.json ?? {
            projekt: 'neon',
            key: 'kap-2',
            name: 'Stadtrand',
            bereich: 'kapitel',
            felder: [
              {
                key: 'konzept',
                label: 'Konzept',
                aktuell: { wert: 'Text', ts: '2026-12-03T10:00:00Z', autor: 'gp-w1', quelle: 'aus Wiki Seite#Konzept' },
              },
              { key: 'story', label: 'Story', aktuell: null },
            ],
            joe: null,
            bilder: null,
          }
        );
      return { status: 404, text: '', json: { success: false, error: 'no' } as never };
    },
  };
  return { d, calls, out, err };
}
const hinweis = (x: ReturnType<typeof fake>, o: Record<string, unknown> = {}) =>
  agentBoardPunktKommentar(x.d, {
    aktion: 'hinweis',
    key: 'lv-07',
    text: 'Hier ist etwas',
    projekt: 'neon',
    ...o,
  } as never);
const posts = (x: ReturnType<typeof fake>, ende: string) =>
  x.calls.filter((c) => c.method === 'POST' && c.path.endsWith(ende));

describe('hinweis: the place options and the whole point', () => {
  it('without a place option the hint is for the whole point (anchor punkt)', async () => {
    const x = fake();
    expect(await hinweis(x)).toBe(BOARD_EXIT.ok);
    expect(posts(x, '/hinweis')[0].body).toEqual({ text: 'Hier ist etwas', anker: { teil: 'punkt' } });
  });
  it('--konzept spieltyp, --konzept kapitel and --konzept interessant-<hid> name the part of the concept', async () => {
    for (const ref of ['spieltyp', 'kapitel', 'interessant-1a2b3c4d']) {
      const x = fake();
      expect(await hinweis(x, { konzept: ref })).toBe(BOARD_EXIT.ok);
      expect(posts(x, '/hinweis')[0].body).toMatchObject({ anker: { teil: 'konzept', ref } });
    }
  });
  it('the form of --konzept is checked here (nothing is sent): other words, a short or non-hex hid', async () => {
    for (const ref of ['', 'merkmal', 'interessant-123', 'interessant-zzzzzzzz', 'Spieltyp']) {
      const x = fake();
      expect(await hinweis(x, { konzept: ref }), ref).toBe(BOARD_EXIT.refused);
      expect(x.calls.filter((c) => c.path.endsWith('/hinweis'))).toHaveLength(0);
      expect(x.err.join(' ')).toMatch(/spieltyp, kapitel oder interessant-<8 Hex-Zeichen>/);
    }
  });
  it('at most one place: --konzept with --m, --bild or --merkmal is refused', async () => {
    for (const mehr of [{ m: '5' }, { bild: 'c0c0c0c0-1111-4222-8333-444455556666' }, { merkmal: 'ziel' }]) {
      const x = fake();
      expect(await hinweis(x, { konzept: 'spieltyp', ...mehr })).toBe(BOARD_EXIT.refused);
      expect(x.calls.filter((c) => c.path.endsWith('/hinweis'))).toHaveLength(0);
    }
  });
  it('the old options stay: --m, --bild, --merkmal', async () => {
    const m = fake();
    await hinweis(m, { m: '255' });
    expect(posts(m, '/hinweis')[0].body).toMatchObject({ anker: { teil: 'karte', m: 255 } });
    const f = fake();
    await hinweis(f, { merkmal: 'leitplanken' });
    expect(posts(f, '/hinweis')[0].body).toMatchObject({ anker: { teil: 'merkmal', ref: 'leitplanken' } });
  });
  it("the server's answer for --merkmal on a level page (with the replacement) reaches the user as it is", async () => {
    const x = fake({
      status: 400,
      json: {
        success: false,
        error:
          'anker.teil merkmal: lv-07 has no block for it (karte or bild or konzept) (auf Level-Seiten: --konzept spieltyp, kapitel oder interessant-<hid>)',
      },
    });
    expect(await hinweis(x, { merkmal: 'ziel' })).toBe(BOARD_EXIT.refused);
    expect(x.err.join(' ')).toContain('--konzept spieltyp, kapitel oder interessant-<hid>');
  });
});

describe('meilenstein-info: chapter fields and the wiki', () => {
  const info = (x: ReturnType<typeof fake>, o: Record<string, unknown>) =>
    agentBoardMeilensteinInfo(x.d, { meilenstein: 'kap-2', projekt: 'neon', ...o } as never);

  it('konzept and story take line breaks; every other field is one line', async () => {
    const x = fake();
    expect(await info(x, { felder: ['konzept=Zeile eins\nZeile zwei', 'story=Es beginnt.'] })).toBe(0);
    expect((posts(x, '/info')[0].body as { felder: Record<string, string> }).felder.konzept).toBe(
      'Zeile eins\nZeile zwei'
    );
    const y = fake();
    expect(await info(y, { felder: ['strecke=a\nb'] })).toBe(BOARD_EXIT.refused);
    expect(y.calls.filter((c) => c.path.endsWith('/info'))).toHaveLength(0);
    expect(await info(y, { felder: ['konzept=a\tb'] })).toBe(BOARD_EXIT.refused);
  });
  it('--feld-aus-wiki sends `felderAusWiki`; with it alone the call is not "nothing to save"', async () => {
    const x = fake();
    expect(
      await info(x, {
        felderAusWiki: ['konzept=Neon Getaway/Kapitel 2#Konzept', 'story=11111111-1111-4111-8111-111111111111'],
      })
    ).toBe(0);
    expect(posts(x, '/info')[0].body).toMatchObject({
      felder: {},
      felderAusWiki: { konzept: 'Neon Getaway/Kapitel 2#Konzept', story: '11111111-1111-4111-8111-111111111111' },
    });
    expect(x.out.join(' ')).toContain('konzept, story');
  });
  it('the form is checked here: no key, no reference, the same field twice or in both ways', async () => {
    for (const bad of [['=x'], ['konzept='], ['konzept'], ['Konzept=x']]) {
      const x = fake();
      expect(await info(x, { felderAusWiki: bad }), bad.join()).toBe(BOARD_EXIT.refused);
      expect(x.calls.filter((c) => c.path.endsWith('/info'))).toHaveLength(0);
    }
    const dop = fake();
    expect(await info(dop, { felderAusWiki: ['konzept=a#b', 'konzept=c#d'] })).toBe(BOARD_EXIT.refused);
    expect(await info(dop, { felder: ['konzept=x'], felderAusWiki: ['konzept=a#b'] })).toBe(BOARD_EXIT.refused);
    expect(dop.calls.filter((c) => c.path.endsWith('/info'))).toHaveLength(0);
  });
  it("the server's refusal (several hits, too long) is shown as it is", async () => {
    const x = fake({
      status: 400,
      json: {
        success: false,
        error: 'konzept: "Seite" trifft 2 Auszüge: Seite#A (11111111), Seite#B (22222222); nimm <seite>#<abschnitt>',
      },
    });
    expect(await info(x, { felderAusWiki: ['konzept=Seite'] })).toBe(BOARD_EXIT.refused);
    expect(x.err.join(' ')).toContain('trifft 2 Auszüge');
  });
  it('--zeige prints the source after the author; it does not go with --feld-aus-wiki', async () => {
    const x = fake();
    expect(await info(x, { zeige: true })).toBe(0);
    expect(x.out.join('\n')).toMatch(/Konzept: Text {2}\(gp-w1, vor .*, aus Wiki Seite#Konzept\)/);
    const y = fake();
    expect(await info(y, { zeige: true, felderAusWiki: ['konzept=a#b'] })).toBe(BOARD_EXIT.refused);
    expect(y.err.join(' ')).toContain('--feld-aus-wiki');
  });
});

describe('board punkt --kein-thema (K13)', () => {
  const punkt = (x: ReturnType<typeof fake>, o: Record<string, unknown> = {}) =>
    agentBoardPunkt(x.d, { key: 'au-sedan-sound', name: 'Sound', projekt: 'neon', ...o } as never);
  it('sends `thema: false` and keeps art and eltern as given', async () => {
    const x = fake();
    expect(await punkt(x, { art: 'unterpunkt', eltern: 'au-sedan', keinThema: true })).toBe(BOARD_EXIT.ok);
    expect(posts(x, '/punkt')[0].body).toEqual({
      key: 'au-sedan-sound',
      name: 'Sound',
      art: 'unterpunkt',
      eltern: 'au-sedan',
      thema: false,
    });
  });
  it('--thema sends true as before; without either the field is not sent', async () => {
    const a = fake();
    await punkt(a, { thema: true });
    expect(posts(a, '/punkt')[0].body).toMatchObject({ thema: true });
    const b = fake();
    await punkt(b, {});
    expect(posts(b, '/punkt')[0].body).not.toHaveProperty('thema');
  });
  it('--thema together with --kein-thema is rc 2 before any request', async () => {
    const x = fake();
    expect(await punkt(x, { thema: true, keinThema: true })).toBe(2);
    expect(x.calls.filter((c) => c.path.endsWith('/punkt'))).toHaveLength(0);
  });
  it('the options are registered and the help warns about --art', async () => {
    const { Command } = await import('commander');
    const { registerBoardCommands } = await import('../src/cli-agent-board.js');
    const program = new Command();
    registerBoardCommands(program.command('agent'));
    const cmd = program.commands[0].commands
      .find((c) => c.name() === 'board')!
      .commands.find((c) => c.name() === 'punkt')!;
    const o = cmd.options.find((x) => x.long === '--kein-thema')!;
    expect(o).toBeTruthy();
    expect(o.description).toMatch(/--art and --eltern again/);
  });
});
