/**
 * @fileoverview `codeman agent board verlauf` and `board ereignis <id>` (Pflicht-Stand, Nachtrag 1, 2, 4) with a fake transport: the options
 * (and the exit 2 for a bad or unknown one), paging on by itself with the `nach` cursor and doubles removed by `ereignis_id`, the stop after
 * 50 pages with a notice and exit 1, one line per event, `--json`, the id lookup with 404 (exit 3), 409 (exit 1 with the candidates), a short
 * id (exit 2), and the text output with the chosen option marked. Also `board abnahme` without a state (exit 2, both ways named).
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import {
  agentBoardEreignis,
  agentBoardVerlauf,
  registerBoardCommands,
  STAND_PFLICHT_HINWEIS,
} from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const ev = (i: number, extra: Record<string, unknown> = {}) => ({
  karte: '3f2a91c0-1111-4111-8111-000000000001',
  karte_titel: 'Karte eins',
  ereignis_id: `e${String(i).padStart(7, '0')}-1111-4111-8111-111111111111`,
  datum_iso: `2026-12-04T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
  typ: 'abnahme',
  joe_antwort: 'ok',
  herkunft: 'browser-ui',
  klickweg: null,
  anfrage_id: null,
  frage: null,
  stand: null,
  geloescht: false,
  ersetzt: null,
  ersetzt_durch: null,
  ...extra,
});

function fake(handler: (o: RequestOptions, n: number) => { status: number; json: unknown }) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => Date.parse('2026-12-04T12:00:00Z'),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      const r = handler(o, calls.length);
      return { status: r.status, text: '', json: r.json as never };
    },
  };
  return { d, calls, out, err };
}
const ok = (data: unknown) => ({ status: 200, json: { success: true, data } });

describe('board verlauf', () => {
  it('one line per event: date, card, kind, answer, short state; read only (GET)', async () => {
    const x = fake(() =>
      ok({
        ereignisse: [
          ev(1, { stand: { sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' } }),
          ev(2, { typ: 'nachbessern', joe_antwort: 'Zu eng', stand: { ohneStand: 'Konzeptbild' } }),
          ev(3, { geloescht: true }),
        ],
        weiter: null,
        weiterNach: null,
      })
    );
    expect(await agentBoardVerlauf(x.d, {})).toBe(0);
    expect(x.calls.every((c) => c.method === 'GET')).toBe(true);
    expect(x.calls[0].query).toMatchObject({ form: 'ereignisse' });
    expect(x.out).toHaveLength(3);
    expect(x.out[0]).toMatch(/^2026-12-04 10:00 Karte eins · abnahme · ok · a1b2c3d$/);
    expect(x.out[1]).toContain('kein Code-Stand: Konzeptbild');
    expect(x.out[2]).toContain('Stand unklar');
    expect(x.out[2]).toContain('(Karte gelöscht)');
  });

  it('--json carries the export fields: { ereignisse }', async () => {
    const x = fake(() => ok({ ereignisse: [ev(1)], weiter: null, weiterNach: null }));
    x.d.json = true;
    expect(
      await agentBoardVerlauf(x.d, {
        art: 'abnahme,urteil',
        seit: '2026-12-04',
        projekt: 'neon',
        abt: 'welt',
        suche: 'x',
      })
    ).toBe(0);
    expect(JSON.parse(x.out.join('')).ereignisse[0].ereignis_id).toBe(ev(1).ereignis_id);
    expect(x.calls[0].query).toMatchObject({
      art: 'abnahme,urteil',
      seit: '2026-12-04',
      projekt: 'neon',
      abt: 'welt',
      q: 'x',
    });
  });

  it('pages on by itself with the cursor and removes doubles by ereignis_id', async () => {
    const x = fake((o) =>
      o.query?.nach
        ? ok({ ereignisse: [ev(2), ev(3)], weiter: null, weiterNach: null })
        : ok({
            ereignisse: [ev(1), ev(2)],
            weiter: ev(2).datum_iso,
            weiterNach: `${ev(2).datum_iso}|${ev(2).ereignis_id}`,
          })
    );
    x.d.json = true;
    expect(await agentBoardVerlauf(x.d, {})).toBe(0);
    expect(x.calls).toHaveLength(2);
    expect(x.calls[1].query?.nach).toBe(`${ev(2).datum_iso}|${ev(2).ereignis_id}`);
    expect(JSON.parse(x.out.join('')).ereignisse.map((e: { ereignis_id: string }) => e.ereignis_id)).toEqual(
      [1, 2, 3].map((i) => ev(i).ereignis_id)
    );
  });

  it('after 50 pages: a notice naming --seit and exit 1; nothing is cut silently', async () => {
    let i = 0;
    const x = fake(() => {
      i++;
      return ok({
        ereignisse: [ev(i)],
        weiter: ev(i).datum_iso,
        weiterNach: `${ev(i).datum_iso}|${ev(i).ereignis_id}`,
      });
    });
    expect(await agentBoardVerlauf(x.d, {})).toBe(1);
    expect(x.calls).toHaveLength(50);
    expect(x.err.join('\n')).toContain('--seit');
    expect(x.out).toHaveLength(50);
  });

  it('bad values are exit 2 before any request: art, n, seit, an unknown option', async () => {
    for (const o of [{ art: 'unsinn' }, { n: '0' }, { n: '101' }, { seit: 'morgen' }]) {
      const x = fake(() => ok({}));
      expect(await agentBoardVerlauf(x.d, o), JSON.stringify(o)).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
    const program = new Command().exitOverride();
    const agent = program.command('agent');
    let exit = -1;
    registerBoardCommands(agent, async (_json, verb) => {
      const x = fake(() => ok({}));
      exit = await verb(x.d);
    });
    await program.parseAsync(['node', 'x', 'agent', 'board', 'verlauf', '--gibtsnicht'], { from: 'node' });
    expect(exit).toBe(2);
  });

  it('the server refusing the query (400) is exit 2; an empty answer says so', async () => {
    const x = fake(() => ({ status: 400, json: { success: false, error: 'abt: unknown' } }));
    expect(await agentBoardVerlauf(x.d, { abt: 'zzz' })).toBe(2);
    const y = fake(() => ok({ ereignisse: [], weiter: null, weiterNach: null }));
    expect(await agentBoardVerlauf(y.d, {})).toBe(0);
    expect(y.out.join('\n')).toContain('keine Ereignisse');
  });
});

describe('board ereignis', () => {
  const voll = ev(1, {
    typ: 'entscheidung',
    frage: 'Welche Farbe?',
    joe_antwort: { option: 'b', text: 'Rot' },
    optionen: [
      { key: 'a', text: 'Blau' },
      { key: 'b', text: 'Rot' },
    ],
    empfehlung: 'a',
    quelle: { herkunft: 'browser-ui', klickweg: 'domain' },
    zeit: '2026-12-04T10:00:01.000Z',
    ersetzt: ev(9).ereignis_id,
  });
  it('text output: Frage, Optionen with the chosen one marked, Antwort, Quelle, Zeit, Karte', async () => {
    const x = fake(() => ok(voll));
    expect(await agentBoardEreignis(x.d, ev(1).ereignis_id.slice(0, 8))).toBe(0);
    const t = x.out.join('\n');
    expect(t).toContain('Frage:    Welche Farbe?');
    expect(t).toMatch(/b\) Rot.*gewählt/);
    expect(t).toMatch(/a\) Blau.*empfohlen/);
    expect(t).toContain('Antwort:  b: Rot');
    expect(t).toContain('Quelle:   browser-ui (domain)');
    expect(t).toContain('Zeit:     2026-12-04T10:00:01.000Z');
    expect(t).toContain('Karte:    Karte eins');
    expect(t).toContain(`ersetzt die Antwort ${ev(9).ereignis_id}`);
  });
  it('a request event shows the Stand line; a deleted card says so; --json is the whole object', async () => {
    const x = fake(() =>
      ok(
        ev(2, {
          geloescht: true,
          stand: { ohneStand: 'Plan' },
          quelle: { herkunft: 'api', klickweg: null },
          zeit: ev(2).datum_iso,
        })
      )
    );
    expect(await agentBoardEreignis(x.d, ev(2).ereignis_id)).toBe(0);
    expect(x.out.join('\n')).toContain('Stand:    kein Code-Stand: Plan');
    expect(x.out.join('\n')).toContain('Karte gelöscht');
    const j = fake(() => ok(voll));
    j.d.json = true;
    await agentBoardEreignis(j.d, ev(1).ereignis_id);
    expect(JSON.parse(j.out.join('')).optionen).toHaveLength(2);
  });
  it('W2: an unknown source (null) reads "unbekannt", never a guessed one', async () => {
    const x = fake(() =>
      ok(ev(3, { herkunft: null, quelle: { herkunft: null, klickweg: null }, zeit: ev(3).datum_iso }))
    );
    expect(await agentBoardEreignis(x.d, ev(3).ereignis_id)).toBe(0);
    expect(x.out.join('\n')).toContain('Quelle:   unbekannt');
  });
  it('404 is exit 3, 409 is exit 1 with the candidates, a short id is exit 2 without a request', async () => {
    const n = fake(() => ({ status: 404, json: { success: false, error: 'no event' } }));
    expect(await agentBoardEreignis(n.d, 'deadbeef')).toBe(3);
    const m = fake(() => ({
      status: 409,
      json: {
        success: false,
        error: '2 events start with abcd1234',
        kandidaten: [
          { ereignis_id: 'abcd1234-1', karte_titel: 'K1', typ: 'abnahme', datum_iso: '2026-12-04T10:00:00Z' },
          { ereignis_id: 'abcd1234-2', karte_titel: 'K2', typ: 'urteil', datum_iso: '2026-12-04T10:01:00Z' },
        ],
      },
    }));
    expect(await agentBoardEreignis(m.d, 'abcd1234')).toBe(1);
    expect(m.err.join('\n')).toContain('abcd1234-2');
    const k = fake(() => ok({}));
    expect(await agentBoardEreignis(k.d, 'abc')).toBe(2);
    expect(k.calls).toHaveLength(0);
  });
});

describe('board abnahme without a state', () => {
  it('the hint names both ways, spelled as the options are', () => {
    expect(STAND_PFLICHT_HINWEIS).toContain('--sha <stand>');
    expect(STAND_PFLICHT_HINWEIS).toContain('--ohne-stand "<Grund>"');
    expect(STAND_PFLICHT_HINWEIS).toContain('git rev-parse --short HEAD');
  });
  it('--sha and --commit together, --ohne-stand with --sha, a bad sha, a bad reason: exit 2, nothing sent', async () => {
    const { agentBoardAbnahme } = await import('../src/cli-agent-board.js');
    const base = { task: '3f2a', aenderung: 'x', frage: 'Passt es?', dateien: [], pruef: [], host: 'albus', cwd: '/w' };
    for (const o of [
      { sha: 'abc1234', commit: 'abc1234' },
      { sha: 'abc1234', ohneStand: 'Plan' },
      { commit: 'abc1234', ohneStand: 'Plan' },
      { sha: 'xyz' },
      { ohneStand: '' },
      { ohneStand: 'zwei\nZeilen' },
      { ohneStand: 'x'.repeat(201) },
    ]) {
      const x = fake(() => ok({}));
      expect(await agentBoardAbnahme(x.d, { ...base, ...o } as never), JSON.stringify(o)).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
  });
});

describe('board ereignis: the state of the whole and of each picture (Stand-Sperren S2a)', () => {
  const st = (o: Record<string, unknown> = {}) => ({
    sha: 'a'.repeat(40),
    head_sha: 'b'.repeat(40),
    branch: 'feat/x',
    repo: 'neon',
    dirty: true,
    patch_sha256: 'e'.repeat(64),
    quelle: 'sidecar',
    devRef: null,
    inDev: null,
    geprueftAm: '2026-12-04T21:00:00Z',
    ...o,
  });
  it('a decision with pictures: a "Stand:" line and one "Bild:" line per picture (dirty, snapshot, in dev ungeprüft, without code, old = Stand unklar)', async () => {
    const e = ev(1, {
      typ: 'entscheidung',
      stand: { mehrere: true },
      bilder: [
        { host: 'albus', pfad: '/x/a.png', board_kopie: 'k1', stand: st() },
        { host: 'albus', pfad: '/x/b.png', board_kopie: 'k2', stand: { ohneStand: 'Foto' } },
        { host: 'albus', pfad: '/x/c.png', board_kopie: 'k3', stand: null },
      ],
      quelle: { herkunft: 'api', klickweg: null },
      zeit: ev(1).datum_iso,
    });
    const x = fake(() => ok(e));
    expect(await agentBoardEreignis(x.d, ev(1).ereignis_id)).toBe(0);
    const t = x.out.join('\n');
    expect(t).toContain('Stand:    mehrere Stände (je Bild)');
    expect(t).toContain(
      'Bild:     a.png – Stand aaaaaaa (feat/x, neon) · Snapshot von bbbbbbb · nicht committet, Patch eeeeeeee · in dev: ungeprüft'
    );
    expect(t).toContain('Bild:     b.png – kein Code-Stand: Foto');
    expect(t).toContain('Bild:     c.png – Stand unklar');
  });
  it('a decision without a picture shows no state line (as before); --json carries bilder[].stand unchanged', async () => {
    const x = fake(() =>
      ok(
        ev(2, {
          typ: 'entscheidung',
          stand: null,
          bilder: [],
          quelle: { herkunft: 'api', klickweg: null },
          zeit: ev(2).datum_iso,
        })
      )
    );
    await agentBoardEreignis(x.d, ev(2).ereignis_id);
    expect(x.out.join('\n')).not.toContain('Stand:');
    const y = fake(() =>
      ok(
        ev(3, {
          bilder: [{ host: 'h', pfad: '/x/a.png', board_kopie: null, stand: st({ extra: { dev_boot: 'z1\nz2' } }) }],
        })
      )
    );
    y.d.json = true;
    await agentBoardEreignis(y.d, ev(3).ereignis_id);
    expect(JSON.parse(y.out.join('')).bilder[0].stand.extra).toEqual({ dev_boot: 'z1\nz2' });
  });
});
