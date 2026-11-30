/**
 * @fileoverview Level concept of a level point (Auftrag L3): the store line `art:'konzept'` (parts named per line,
 * emptying, stable hid, metre limit, copies of the point), the route and the CLI values `--spieltyp`, `--kapitel`,
 * `--interessant`. Way back: the profile reader of an older build drops the line and nothing else changes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../src/web/routes/board-routes.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../src/board/tw-source.js';
import { sessionView } from '../src/board/board-wiring.js';
import { loadProjects } from '../src/board/board-projects.js';
import { PunktStore } from '../src/board/board-punkte.js';
import { MsInfoStore } from '../src/board/board-ms-info.js';
import { geltendesKonzept, meterGrenze, normalizeKonzept, parseKonzeptLine } from '../src/board/board-ms-konzept.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../src/types.js';
import { agentBoardMeilensteinInfo, type AgentDeps } from '../src/cli-agent-board.js';
import { parseInteressant, parseKapitel, parseKonzeptOptionen, parseSpieltyp } from '../src/cli-board-konzept.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from './mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const LEIT = 'cccccccc-3333-4333-8333-333333333333';
const KOPIE = 'c0c0c0c0-1111-4222-8333-444455556666';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      bereiche: [{ key: 'level', name: 'Level', leitung: 'welt-lead' }],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7: Boulevard' },
        { key: 'lv-08', bereich: 'level', name: 'Level 8' },
      ],
    },
  },
} as unknown as BoardConfig;

describe('Level concept (server)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let karten: string;
  let msInfo: MsInfoStore;
  let kartenAn = true;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-konzept-'));
    karten = mkdtempSync(join(tmpdir(), 'board-konzept-karten-'));
    mkdirSync(join(karten, 'L07'));
    for (const f of ['L07.json', 'transform.json'])
      copyFileSync(new URL(`./fixtures/levelkarten/L07/${f}`, import.meta.url), join(karten, 'L07', f));
    kartenAn = true;
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
    const s = createMockSession(LEIT) as unknown as { name: string };
    s.name = 'gameplay-lead';
    ctx.sessions.set(LEIT, s as never);
    const store = new BoardStore(dir);
    store.projektFor = () => 'neon';
    const service = new BoardService(
      store,
      new TwSource({ loadConfig: () => CFG }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    const punkte = new PunktStore(dir);
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    service.punkte = punkte;
    registerBoardRoutes(
      app,
      ctx as never,
      {
        store,
        service,
        punkte,
        msInfo,
        levelkarten: () => (kartenAn ? karten : undefined),
        koordinator: () => null,
      } as never
    );
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      done(null, payload);
    });
    installRouteErrorHandler(app);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(karten, { recursive: true, force: true });
  });

  const base = '/api/board/projekt/neon/meilenstein';
  const konzept = (key: string, payload: Record<string, unknown>, who: string | null = LEIT) =>
    app.inject({ method: 'POST', url: `${base}/${key}/konzept`, headers: who ? as(who) : asUi, payload });
  const daten = async (key: string) =>
    (await app.inject({ method: 'GET', url: `${base}/${key}` })).json().data as Record<string, any>;
  /** A copy this point holds: an older profile entry that names it. */
  const kopieAnlegen = (key = 'lv-07') =>
    msInfo.append({
      projekt: 'neon',
      key,
      refs: [{ art: 'datei', host: 'albus', pfad: '/x/bild.png', kopie: { id: KOPIE, mime: 'image/png', size: 8 } }],
      autor: { session: LEIT, name: 'gameplay-lead' },
    });

  describe('N1 parts count one by one', () => {
    it('a part not named keeps the version in force; the newest naming line wins per part', async () => {
      expect(
        (await konzept('lv-07', { spieltyp: 'Training', kapitel: { nr: 1, name: 'Ankommen', details: 'D1' } }))
          .statusCode
      ).toBe(200);
      expect((await konzept('lv-07', { interessant: [{ text: 'Brücke' }] })).statusCode).toBe(200);
      expect((await konzept('lv-07', { spieltyp: 'Flucht' })).statusCode).toBe(200);
      const g = (await daten('lv-07')).levelkonzept;
      expect(g).toMatchObject({
        spieltyp: 'Flucht',
        kapitel: { nr: 1, name: 'Ankommen', details: 'D1' },
        interessant: [{ text: 'Brücke' }],
        autor: 'gameplay-lead',
      });
    });
    it('each part is emptied on its own: --spieltyp "", --kapitel "", --interessant ""', async () => {
      await konzept('lv-07', { spieltyp: 'Flucht', kapitel: { name: 'K', details: '' }, interessant: [{ text: 'A' }] });
      await konzept('lv-07', { spieltyp: '' });
      let g = (await daten('lv-07')).levelkonzept;
      expect(g).toMatchObject({ spieltyp: null, kapitel: { name: 'K' }, interessant: [{ text: 'A' }] });
      await konzept('lv-07', { kapitel: null });
      g = (await daten('lv-07')).levelkonzept;
      expect(g).toMatchObject({ spieltyp: null, kapitel: null, interessant: [{ text: 'A' }] });
      await konzept('lv-07', { interessant: [] });
      g = (await daten('lv-07')).levelkonzept;
      expect(g).toMatchObject({ spieltyp: null, kapitel: null, interessant: [] });
    });
    it('a list replaces the whole list; old versions stay in the history', async () => {
      await konzept('lv-07', { interessant: [{ text: 'A' }, { text: 'B' }] });
      await konzept('lv-07', { interessant: [{ text: 'C' }] });
      const d = await daten('lv-07');
      expect(d.levelkonzept.interessant.map((h: { text: string }) => h.text)).toEqual(['C']);
      expect(d.levelkonzeptFassungen).toHaveLength(2);
      expect(d.levelkonzeptFassungen[0].teile).toEqual(['interessant']);
      const v = (
        await app.inject({ method: 'GET', url: '/api/board/projekt/neon/knoten/punkt%3Alv-07/verlauf' })
      ).json();
      const texte = (v.data?.eintraege ?? []).filter((e: { art: string }) => e.art === 'konzept');
      expect(texte.map((e: { text: string }) => e.text)).toEqual([
        'Konzept geändert: Was das Level interessant macht',
        'Konzept geändert: Was das Level interessant macht',
      ]);
    });
    it('no concept yet: null', async () => {
      const d = await daten('lv-07');
      expect(d.levelkonzept).toBeNull();
      expect(d.levelkonzeptFassungen).toEqual([]);
    });
  });

  describe('N2 kapitel', () => {
    it('a "|" in the details stays in the details; nr is a small whole number', async () => {
      expect(parseKapitel('2|Stadtrand|erst | dann | zuletzt')).toEqual({
        kapitel: { nr: 2, name: 'Stadtrand', details: 'erst | dann | zuletzt' },
      });
      expect(parseKapitel('|Name|')).toEqual({ kapitel: { name: 'Name', details: '' } });
      expect(parseKapitel('0|Null|x')).toMatchObject({ kapitel: { nr: 0 } });
      expect(parseKapitel('Name nur')).toHaveProperty('error');
      for (const bad of ['100|N|d', '-1|N|d', 'x|N|d', '1.5|N|d', '2||d'])
        expect(parseKapitel(bad), bad).toHaveProperty('error');
      expect(parseKapitel('1|' + 'n'.repeat(81) + '|d')).toHaveProperty('error');
      expect(parseKapitel('1|N|' + 'd'.repeat(1001))).toHaveProperty('error');
      expect(parseKapitel('')).toEqual({ kapitel: null });
      const r = await konzept('lv-07', { kapitel: { nr: 100, name: 'N', details: '' } });
      expect(r.statusCode).toBe(400);
    });
  });

  describe('N4 stable hid', () => {
    it('the same text keeps its hid in the next version, a new text gets a new one', async () => {
      await konzept('lv-07', { interessant: [{ text: 'A' }, { text: 'B', m: 100 }] });
      const v1 = (await daten('lv-07')).levelkonzept.interessant as { hid: string; text: string }[];
      expect(v1.every((h) => /^[0-9a-f]{8}$/.test(h.hid))).toBe(true);
      expect(v1[0].hid).not.toBe(v1[1].hid);
      await konzept('lv-07', { interessant: [{ text: 'B', m: 150 }, { text: 'C' }, { text: 'A' }] });
      const v2 = (await daten('lv-07')).levelkonzept.interessant as { hid: string; text: string; m?: number }[];
      expect(v2.find((h) => h.text === 'A')!.hid).toBe(v1[0].hid);
      expect(v2.find((h) => h.text === 'B')!.hid).toBe(v1[1].hid);
      expect(v2.find((h) => h.text === 'B')!.m).toBe(150);
      const c = v2.find((h) => h.text === 'C')!;
      expect([v1[0].hid, v1[1].hid]).not.toContain(c.hid);
    });
    it('an edited text is a new highlight; a removed one does not come back with its hid after being gone', async () => {
      await konzept('lv-07', { interessant: [{ text: 'A' }] });
      const a = (await daten('lv-07')).levelkonzept.interessant[0].hid;
      await konzept('lv-07', { interessant: [{ text: 'A2' }] });
      const a2 = (await daten('lv-07')).levelkonzept.interessant[0].hid;
      expect(a2).not.toBe(a);
    });
  });

  describe('Nachtrag 1: the same text twice', () => {
    it('is refused with a clear message, in the route and in the CLI', async () => {
      const r = await konzept('lv-07', { interessant: [{ text: 'Gleich' }, { text: ' Gleich ' }] });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/derselbe Satz/);
      expect(parseInteressant(['Gleich', 'Gleich'])).toMatchObject({ error: expect.stringMatching(/zweimal/) });
      expect(msInfo.readKonzept('neon', 'lv-07')).toEqual([]);
    });
  });

  describe('N6 / Nachtrag 2 metre limit', () => {
    it('0 to the route length of the level map; beyond it is refused', async () => {
      expect(
        (
          await konzept('lv-07', {
            interessant: [
              { text: 'A', m: 0 },
              { text: 'B', m: 2300 },
            ],
          })
        ).statusCode
      ).toBe(200);
      const r = await konzept('lv-07', { interessant: [{ text: 'C', m: 2400 }] });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/0 to 2324/);
      for (const m of [-1, 'x', null as unknown as number]) {
        const x = await konzept('lv-07', { interessant: [{ text: 'D', m }] });
        expect(x.statusCode, String(m)).toBe(m === null ? 200 : 400);
      }
    });
    it('without a level map (point has no map file, or the way is off) the fallback 0..100000 holds and the answer says so', async () => {
      const r = await konzept('lv-08', { interessant: [{ text: 'A', m: 5000 }] });
      expect(r.statusCode).toBe(200);
      expect(r.json().data.hinweis).toMatch(/0 bis 100000.*fehlt/);
      expect((await konzept('lv-08', { interessant: [{ text: 'B', m: 100001 }] })).statusCode).toBe(400);
      kartenAn = false;
      const r2 = await konzept('lv-07', { interessant: [{ text: 'A', m: 5000 }] });
      expect(r2.statusCode).toBe(200);
      expect(r2.json().data.hinweis).toMatch(/aus/);
      // No metre given: no hint needed.
      const r3 = await konzept('lv-08', { spieltyp: 'Flucht' });
      expect(r3.json().data.hinweis).toBeUndefined();
    });
    it('meterGrenze: a hanging drive (unknown) and an unreadable file give the fallback, never a refusal', async () => {
      expect(await meterGrenze('lv-07', karten)).toMatchObject({ ersatz: false });
      expect(await meterGrenze('lv-07', '/nicht/da/levelkarten')).toMatchObject({ max: 100000, ersatz: true });
      expect(await meterGrenze('lv-07', 'relativ')).toMatchObject({ ersatz: true, grund: 'Levelkarten sind aus' });
      expect(await meterGrenze('abc', karten)).toMatchObject({ ersatz: true });
      appendFileSync(join(karten, 'L07', 'L07.json'), 'kaputt');
      expect(await meterGrenze('lv-07', karten)).toMatchObject({
        ersatz: true,
        grund: expect.stringMatching(/nicht lesbar/),
      });
    });
  });

  describe('K4 bild is a copy of this point', () => {
    it('takes a copy an entry of the point names; a foreign or unknown id is an error', async () => {
      kopieAnlegen();
      const r = await konzept('lv-07', { interessant: [{ text: 'A', bild: KOPIE, m: 10 }] });
      expect(r.statusCode).toBe(200);
      expect((await daten('lv-07')).levelkonzept.interessant[0]).toMatchObject({ text: 'A', bild: KOPIE, m: 10 });
      // The same id at another point is not that point's copy.
      const x = await konzept('lv-08', { interessant: [{ text: 'A', bild: KOPIE }] });
      expect(x.statusCode).toBe(400);
      expect(x.json().error).toMatch(/keine Kopie dieses Punkts/);
      expect((await konzept('lv-07', { interessant: [{ text: 'B', bild: 'nicht-uuid' }] })).statusCode).toBe(400);
      expect(
        (await konzept('lv-07', { interessant: [{ text: 'B', bild: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa' }] }))
          .statusCode
      ).toBe(400);
    });
  });

  describe('limits and rights', () => {
    it('at most 6 highlights, 200 characters, spieltyp 40, one line', async () => {
      const sieben = Array.from({ length: 7 }, (_, i) => ({ text: `H${i}` }));
      expect((await konzept('lv-07', { interessant: sieben })).statusCode).toBe(400);
      expect((await konzept('lv-07', { interessant: sieben.slice(0, 6) })).statusCode).toBe(200);
      expect((await konzept('lv-07', { interessant: [{ text: 'x'.repeat(201) }] })).statusCode).toBe(400);
      expect((await konzept('lv-07', { interessant: [{ text: 'x'.repeat(200) }] })).statusCode).toBe(200);
      expect((await konzept('lv-07', { spieltyp: 'x'.repeat(41) })).statusCode).toBe(400);
      expect((await konzept('lv-07', { spieltyp: 'a\nb' })).statusCode).toBe(400);
      expect((await konzept('lv-07', {})).statusCode).toBe(400);
    });
    it('like meilenstein-info: a session writes, Joe (browser) and anonymous get 403; an unknown point is 404', async () => {
      expect((await konzept('lv-07', { spieltyp: 'Flucht' }, null)).statusCode).toBe(403);
      expect(
        (await app.inject({ method: 'POST', url: `${base}/lv-07/konzept`, payload: { spieltyp: 'x' } })).statusCode
      ).toBe(403);
      expect((await konzept('lv-99', { spieltyp: 'Flucht' })).statusCode).toBe(404);
      expect(msInfo.readKonzept('neon', 'lv-07')).toEqual([]);
    });
    it('the jargon check applies unless --trotzdem, which marks the line', async () => {
      const r = await konzept('lv-07', { interessant: [{ text: 'Der spawn_wave startet' }] });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/Fachbegriffe: spawn_wave/);
      const t = await konzept('lv-07', { interessant: [{ text: 'Der spawn_wave startet' }], trotzdem: true });
      expect(t.statusCode).toBe(200);
      expect(msInfo.readKonzept('neon', 'lv-07')[0].uebersteuert).toEqual(['spawn_wave']);
    });
  });

  describe('way back: an older reader leaves the lines lying', () => {
    it('read() (art info only) ignores concept lines and keeps the profile; the file keeps them', async () => {
      await konzept('lv-07', { spieltyp: 'Flucht' });
      msInfo.append({ projekt: 'neon', key: 'lv-07', felder: { stand: 'läuft' }, autor: { session: LEIT, name: 'x' } });
      expect(msInfo.read('neon', 'lv-07')).toHaveLength(1);
      expect(msInfo.read('neon', 'lv-07')[0].felder).toEqual({ stand: 'läuft' });
      const raw = readFileSync(join(dir, 'projekte', 'neon', 'meilensteine', 'lv-07.jsonl'), 'utf8')
        .trim()
        .split('\n');
      expect(raw).toHaveLength(2);
      expect(JSON.parse(raw[0])).toMatchObject({ art: 'konzept', spieltyp: 'Flucht' });
      // An old parseMsLine drops any line whose art is not info (written down here as that rule).
      expect(JSON.parse(raw[0]).art).not.toBe('info');
    });
    it('the profile of the point stays what it was (konzept string and fields untouched)', async () => {
      const vorher = await daten('lv-07');
      await konzept('lv-07', { spieltyp: 'Flucht' });
      const nachher = await daten('lv-07');
      expect(nachher.konzept).toBe(vorher.konzept);
      expect(nachher.felder).toEqual(vorher.felder);
      expect(nachher.eintraege).toBe(vorher.eintraege);
    });
  });
});

describe('normalizeKonzept / parseKonzeptLine / geltendesKonzept (pure)', () => {
  const rahmen = { maxM: 1000, kopie: () => true, vorher: [] };
  it('refuses nothing named and wrong shapes', () => {
    expect(normalizeKonzept({}, rahmen)).toHaveProperty('error');
    expect(normalizeKonzept({ kapitel: 5 }, rahmen)).toHaveProperty('error');
    expect(normalizeKonzept({ interessant: 'x' }, rahmen)).toHaveProperty('error');
    expect(normalizeKonzept({ interessant: [{ text: '' }] }, rahmen)).toHaveProperty('error');
    expect(normalizeKonzept({ interessant: [null] }, rahmen)).toHaveProperty('error');
  });
  it('a stored line that is malformed reads as none; a valid one round-trips', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const e = {
      v: 1,
      art: 'konzept',
      id,
      ts: 't',
      projekt: 'neon',
      key: 'lv-07',
      spieltyp: 'x',
      autor: { session: 's', name: 'n' },
    };
    expect(parseKonzeptLine(JSON.stringify(e), 'neon', 'lv-07')).toMatchObject({ spieltyp: 'x' });
    expect(parseKonzeptLine(JSON.stringify(e), 'neon', 'lv-08')).toBeNull();
    expect(
      parseKonzeptLine(JSON.stringify({ ...e, interessant: [{ hid: 'zz', text: 'a' }] }), 'neon', 'lv-07')
    ).toBeNull();
    expect(parseKonzeptLine(JSON.stringify({ ...e, spieltyp: undefined }), 'neon', 'lv-07')).toBeNull();
    expect(parseKonzeptLine('{kaputt "art":"konzept"', 'neon', 'lv-07')).toBeNull();
    expect(geltendesKonzept([])).toBeNull();
  });
});

describe('CLI values', () => {
  it('--spieltyp: one line up to 40, "" empties', () => {
    expect(parseSpieltyp(undefined)).toBeNull();
    expect(parseSpieltyp(' Flucht ')).toEqual({ spieltyp: 'Flucht' });
    expect(parseSpieltyp('')).toEqual({ spieltyp: '' });
    expect(parseSpieltyp('x'.repeat(41))).toHaveProperty('error');
  });
  describe('--interessant (N3)', () => {
    const U = '3f2a91c0-1111-4222-8333-444455556666';
    it('reads bild= then m= at the end only, in that order', () => {
      expect(parseInteressant(['Satz'])).toEqual({ interessant: [{ text: 'Satz' }] });
      expect(parseInteressant(['Satz|m=600'])).toEqual({ interessant: [{ text: 'Satz', m: 600 }] });
      expect(parseInteressant([`Satz|bild=${U}`])).toEqual({ interessant: [{ text: 'Satz', bild: U }] });
      expect(parseInteressant([`Satz|bild=${U}|m=70.5`])).toEqual({
        interessant: [{ text: 'Satz', bild: U, m: 70.5 }],
      });
      expect(parseInteressant(['erst|dann'])).toEqual({ interessant: [{ text: 'erst|dann' }] });
      expect(parseInteressant(['Bei m=5 knapp'])).toEqual({ interessant: [{ text: 'Bei m=5 knapp' }] });
    });
    it('refuses wrong order, twice, a wrong key, a wrong value', () => {
      for (const bad of [
        `Satz|m=5|bild=${U}`,
        'Satz|m=5|m=6',
        `Satz|bild=${U}|bild=${U}`,
        'Satz|m=',
        'Satz|m=abc',
        'Satz|m=-5',
        'Satz|m=100001',
        'Satz|m=70-200',
        'Satz|m=1.25',
        'Satz|bild=keine-uuid',
        'Satz|bild=',
        '|m=5',
      ]) {
        expect(parseInteressant([bad]), bad).toHaveProperty('error');
      }
    });
    it('at most 6; "" alone empties; "" with others is a mistake; the same text twice is refused', () => {
      expect(parseInteressant(Array.from({ length: 7 }, (_, i) => `H${i}`))).toHaveProperty('error');
      expect(parseInteressant(Array.from({ length: 6 }, (_, i) => `H${i}`))).not.toHaveProperty('error');
      expect(parseInteressant([''])).toEqual({ interessant: [] });
      expect(parseInteressant(['', 'A'])).toHaveProperty('error');
      expect(parseInteressant(['x'.repeat(201)])).toHaveProperty('error');
      expect(parseInteressant(['A', 'A'])).toHaveProperty('error');
      expect(parseInteressant(undefined)).toBeNull();
    });
  });
  it('parseKonzeptOptionen: none given is null, the first error wins', () => {
    expect(parseKonzeptOptionen({})).toBeNull();
    expect(parseKonzeptOptionen({ spieltyp: 'x'.repeat(50), kapitel: 'zzz' })).toMatchObject({
      error: expect.stringMatching(/spieltyp/),
    });
    expect(parseKonzeptOptionen({ spieltyp: 'A', kapitel: '', interessant: [''] })).toEqual({
      spieltyp: 'A',
      kapitel: null,
      interessant: [],
    });
  });
});

describe('meilenstein-info with a concept (CLI)', () => {
  function lauf(
    konzeptAntwort: { status: number; json: unknown } = {
      status: 200,
      json: {
        success: true,
        data: {
          id: 'k1',
          genannt: ['spieltyp', 'interessant'],
          hinweis: 'm nur gegen 0 bis 100000 geprüft (Karte L08 fehlt)',
          levelkonzept: { spieltyp: 'Flucht', kapitel: null, interessant: [{}, {}] },
        },
      },
    }
  ) {
    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    const out: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: AGENT },
      json: false,
      now: () => 0,
      io: { out: (l) => out.push(l), err: (l) => out.push(`ERR ${l}`) },
      request: async (_c, o) => {
        calls.push(o as never);
        if (o.method === 'GET')
          return { status: 200, text: '', json: { success: true, data: { standard: 'neon' } } as never };
        if (o.path.endsWith('/konzept'))
          return { status: konzeptAntwort.status, text: '', json: konzeptAntwort.json as never };
        return {
          status: 200,
          text: '',
          json: { success: true, data: { id: 'e1', projekt: 'neon', key: 'lv-07' } } as never,
        };
      },
    };
    return { d, calls, out };
  }
  it('only a concept: no copy, no profile entry, one POST …/konzept with the parts named; the answer names the version', async () => {
    const x = lauf();
    const code = await agentBoardMeilensteinInfo(x.d, {
      meilenstein: 'lv-07',
      spieltyp: 'Flucht',
      interessant: ['Brücke|m=600', 'Tunnel'],
    });
    expect(code).toBe(0);
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/board',
      'POST /api/board/projekt/neon/meilenstein/lv-07/konzept',
    ]);
    expect(x.calls[1].body).toEqual({
      spieltyp: 'Flucht',
      interessant: [{ text: 'Brücke', m: 600 }, { text: 'Tunnel' }],
    });
    expect(x.out.join('\n')).toMatch(/gilt jetzt: Spieltyp Flucht · Kapitel leer · 2 Höhepunkt/);
    expect(x.out.join('\n')).toMatch(/Hinweis: m nur gegen 0 bis 100000/);
  });
  it('emptying goes over the wire as "", null and []', async () => {
    const x = lauf();
    await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-07', spieltyp: '', kapitel: '', interessant: [''] });
    expect(x.calls[1].body).toEqual({ spieltyp: '', kapitel: null, interessant: [] });
  });
  it('a bad value is refused before anything is sent', async () => {
    const x = lauf();
    expect(await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-07', interessant: ['A|m=5|bild=x'] })).not.toBe(0);
    expect(await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-07', kapitel: 'Name nur' })).not.toBe(0);
    expect(x.calls).toEqual([]);
  });
  it('a refusal of the server is shown and exits non-zero', async () => {
    const x = lauf({
      status: 400,
      json: {
        success: false,
        errorCode: 'INVALID_INPUT',
        error: 'interessant 1: bild x ist keine Kopie dieses Punkts',
      },
    });
    const code = await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-07', interessant: ['A'] });
    expect(code).not.toBe(0);
    expect(x.out.join('\n')).toMatch(/keine Kopie dieses Punkts/);
  });
  it('with fields too: the profile entry goes first, then the concept; nothing to save at all is refused', async () => {
    const x = lauf();
    const code = await agentBoardMeilensteinInfo(x.d, {
      meilenstein: 'lv-07',
      felder: ['stand=läuft'],
      spieltyp: 'Flucht',
    });
    expect(code).toBe(0);
    expect(x.calls.map((c) => `${c.method} ${c.path.split('/').pop()}`)).toEqual([
      'GET board',
      'POST info',
      'POST konzept',
    ]);
    const y = lauf();
    expect(await agentBoardMeilensteinInfo(y.d, { meilenstein: 'lv-07' })).not.toBe(0);
    expect(y.calls).toEqual([]);
  });
});
