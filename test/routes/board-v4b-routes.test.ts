/**
 * @fileoverview Projektbaum v4b, server side: paths and "Kenne ich", level stretches, wiki extracts,
 * proposals from words (confirm, reject).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { WegStore } from '../../src/board/board-wege.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'bbbbbbbb-2222-4222-8222-222222222222';
const LEIT = 'cccccccc-3333-4333-8333-333333333333';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'welt-lead' },
        { key: 'autos', name: 'Autos' },
        {
          key: 'verkehr',
          name: 'Verkehrsgestaltung',
          leitung: 'gameplay-lead',
          steckbrief_felder: [
            { key: 'kurz', label: 'Kurz gesagt', max: 300 },
            { key: 'genauer', label: 'Genauer', max: 1200 },
            { key: 'beispiel', label: 'Am Beispiel', max: 600 },
          ],
        },
      ],
      meilensteine: [{ key: 'lv-07', bereich: 'level', name: 'Level 7: Boulevard' }],
    },
  },
} as unknown as BoardConfig;

describe('Projektbaum v4b (server)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let service: BoardService;
  let msInfo: MsInfoStore;
  let punkte: PunktStore;
  let entscheide: EntscheidStore;
  let wege: WegStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-v4a-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
    for (const [id, name] of [
      [KOORD, 'neon-koord'],
      [LEIT, 'gameplay-lead'],
    ]) {
      const s = createMockSession(id) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    store = new BoardStore(dir);
    store.projektFor = () => 'neon';
    service = new BoardService(
      store,
      new TwSource({ loadConfig: () => CFG }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    punkte = new PunktStore(dir);
    entscheide = new EntscheidStore(dir);
    wege = new WegStore(dir);
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    service.punkte = punkte;
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte,
      msInfo,
      entscheide,
      wege,
      koordinator: () => ({ id: KOORD, name: 'neon-koord', status: 'idle', suspended: false }),
    });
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
  });

  const base = '/api/board/projekt/neon';
  const post = (url: string, headers: Record<string, string>, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `${base}${url}`, headers, payload });
  const get = async (url: string) => {
    const r = await app.inject({ method: 'GET', url: `${base}${url}` });
    return { status: r.statusCode, data: (r.json() as { data: any }).data, body: r.json() as any };
  };
  const punkt = (body: Record<string, unknown>, who = KOORD) => post('/punkt', as(who), body);
  const info = (key: string, felder: Record<string, string>, who = LEIT) =>
    app.inject({ method: 'POST', url: `${base}/meilenstein/${key}/info`, headers: as(who), payload: { felder } });
  const steckbrief = async (key: string) => (await get(`/meilenstein/${key}`)).data;

  /** The topics of the example: Choreografie (milestone) with the sub-topic Brems-Slalom, Gegenverkehr. */
  const themen = async () => {
    expect(
      (await punkt({ key: 'choreografie', name: 'Choreografie', art: 'meilenstein', bereich: 'verkehr', thema: true }))
        .statusCode
    ).toBe(200);
    expect(
      (
        await punkt({
          key: 'brems-slalom',
          name: 'Brems-Slalom',
          art: 'unterpunkt',
          eltern: 'choreografie',
          thema: true,
          alias: ['Slalom', 'Bremsen'],
        })
      ).statusCode
    ).toBe(200);
    expect(
      (await punkt({ key: 'gegenverkehr', name: 'Gegenverkehr', art: 'meilenstein', bereich: 'verkehr', thema: true }))
        .statusCode
    ).toBe(200);
  };

  const kartenKopf = (task: string, titel: string) =>
    store.append({ task, station: 'ursache', text: 'U', titel, autor: { session: AGENT, name: 'gameplay-w1' } });

  describe('§7 paths', () => {
    const weg = (payload: Record<string, unknown>, headers: Record<string, string> = as(KOORD)) =>
      post('/weg', headers, payload);
    const grund = {
      key: 'grundkurs',
      name: 'Grundkurs Verkehr',
      schritte: [
        { knoten: 'punkt:gegenverkehr' },
        { knoten: 'punkt:choreografie' },
        { knoten: 'punkt:brems-slalom', abstecher: true },
      ],
    };

    it('the coordinator and Joe write; the answer; the list has name and kind per step; the same again is not new', async () => {
      await themen();
      const r = await weg({ ...grund, ziel: 'bereich:verkehr' });
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toEqual({
        key: 'grundkurs',
        name: 'Grundkurs Verkehr',
        schritte: 3,
        ziel: 'bereich:verkehr',
        neu: true,
      });
      expect((await weg({ ...grund, ziel: 'bereich:verkehr' }, asUi)).json().data.neu).toBe(false);
      const l = (await get('/wege')).data;
      expect(Array.isArray(l)).toBe(true);
      expect(l).toEqual([
        {
          key: 'grundkurs',
          name: 'Grundkurs Verkehr',
          ziel: 'bereich:verkehr',
          schritte: [
            { knoten: 'punkt:gegenverkehr', abstecher: false, name: 'Gegenverkehr', art: 'thema' },
            { knoten: 'punkt:choreografie', abstecher: false, name: 'Choreografie', art: 'thema' },
            { knoten: 'punkt:brems-slalom', abstecher: true, name: 'Brems-Slalom', art: 'thema' },
          ],
        },
      ]);
    });

    it('the lead of the area of EVERY step writes; one step of another area, a card without area or an agent do not', async () => {
      await themen();
      expect((await weg(grund, as(LEIT))).statusCode).toBe(200);
      expect(
        (
          await weg(
            { ...grund, key: 'mit-fremdem', schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'punkt:lv-07' }] },
            as(LEIT)
          )
        ).statusCode
      ).toBe(403);
      kartenKopf(T1, 'Eine Karte');
      expect(
        (
          await weg(
            { ...grund, key: 'mit-karte', schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: `karte:${T1}` }] },
            as(LEIT)
          )
        ).statusCode
      ).toBe(403);
      expect((await weg(grund, as(AGENT))).statusCode).toBe(403);
      expect((await weg(grund, {})).statusCode).toBe(403);
      // The coordinator may anywhere.
      expect(
        (
          await weg({
            ...grund,
            key: 'mit-karte',
            schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: `karte:${T1.slice(0, 8)}` }],
          })
        ).statusCode
      ).toBe(200);
      expect((await get('/wege')).data.find((x: any) => x.key === 'mit-karte').schritte[1]).toMatchObject({
        knoten: `karte:${T1}`,
        art: 'karte',
        name: 'Eine Karte',
      });
    });

    it('a step a lead cannot place: a card decision counts for the area of its card', async () => {
      await themen();
      const d = store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Wie stark?',
        autor: { session: AGENT, name: 'gameplay-w1' },
        entscheidung: {
          optionen: [
            { key: 'a', text: 'a' },
            { key: 'b', text: 'b' },
          ],
        },
      }).entry;
      kartenKopf(T1, 'Karte');
      await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/meilenstein`,
        headers: as(AGENT),
        payload: { meilenstein: 'choreografie' },
      });
      const r = await weg(
        {
          key: 'hintergrund',
          name: 'Hintergrund',
          schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: `entscheid:${d.id.slice(0, 8)}` }],
          ziel: `entscheid:${d.id}`,
        },
        as(LEIT)
      );
      expect(r.statusCode).toBe(200);
      expect((await get('/wege')).data[0]).toMatchObject({
        ziel: `entscheid:${d.id}`,
        schritte: [{}, { knoten: `entscheid:${d.id}`, art: 'entscheidung', name: 'Wie stark?' }],
      });
    });

    it('refuses: key, name, step count, twice, first side trip, unknown node, short prefix; one step in the list is not enough', async () => {
      await themen();
      const bad = async (b: Record<string, unknown>, status = 400) =>
        expect((await weg({ ...grund, ...b })).statusCode, JSON.stringify(b).slice(0, 80)).toBe(status);
      await bad({ key: 'Böse Taste' });
      await bad({ name: '' });
      await bad({ schritte: [{ knoten: 'punkt:gegenverkehr' }] });
      await bad({ schritte: Array.from({ length: 21 }, (_, i) => ({ knoten: 'punkt:gegenverkehr', i })) });
      await bad({ schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'punkt:gegenverkehr' }] });
      await bad({ schritte: [{ knoten: 'punkt:gegenverkehr', abstecher: true }, { knoten: 'punkt:choreografie' }] });
      await bad({ schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'punkt:nirgends' }] });
      await bad({ schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'karte:3f2a91' }] });
      await bad({ schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'wiki:Seite' }] });
      await bad({ ziel: 'punkt:nirgends' });
      expect((await get('/wege')).data).toEqual([]);
    });

    it('take it back: {key, loesch: true} with the same rights; a missing path is 404; a step that vanished shows art null', async () => {
      await themen();
      await weg(grund);
      expect((await weg({ key: 'grundkurs', loesch: true }, as(AGENT))).statusCode).toBe(403);
      expect((await weg({ key: 'gibtsnicht', loesch: true })).statusCode).toBe(404);
      expect((await weg({ key: 'grundkurs', loesch: true }, as(LEIT))).statusCode).toBe(200);
      expect((await get('/wege')).data).toEqual([]);
      // A stored path whose step is gone: still listed, art null.
      const { appendFileSync } = await import('node:fs');
      appendFileSync(
        join(dir, 'projekte', 'neon', 'wege.jsonl'),
        `${JSON.stringify({ v: 1, ts: '2026-11-30T10:00:00Z', key: 'alt', name: 'Alt', schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'punkt:weg' }], autor: null })}\n`
      );
      expect((await get('/wege')).data[0].schritte[1]).toEqual({
        knoten: 'punkt:weg',
        abstecher: false,
        name: 'punkt:weg',
        art: null,
      });
    });
  });

  describe('Nachgang v4b-nach', () => {
    const weg = (payload: Record<string, unknown>, headers: Record<string, string> = as(KOORD)) =>
      post('/weg', headers, payload);

    it('K3: taking a path back counts its goal too, as writing it does', async () => {
      await themen();
      kartenKopf(T1, 'Karte');
      const d = store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Wie stark?',
        autor: { session: AGENT, name: 'gameplay-w1' },
        entscheidung: {
          optionen: [
            { key: 'a', text: 'a' },
            { key: 'b', text: 'b' },
          ],
        },
      }).entry;
      // The goal is a decision on a card with no area: the lead writes steps of its own area only, so the coordinator writes it.
      const pfad = {
        key: 'mit-ziel',
        name: 'Mit Ziel',
        schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'punkt:choreografie' }],
        ziel: `entscheid:${d.id}`,
      };
      expect((await weg(pfad, as(LEIT))).statusCode).toBe(403); // goal outside the lead's area
      expect((await weg(pfad)).statusCode).toBe(200);
      // The lead leads every STEP, but not the goal: it may not take it back either.
      expect((await weg({ key: 'mit-ziel', loesch: true }, as(LEIT))).statusCode).toBe(403);
      expect((await get('/wege')).data).toHaveLength(1);
      expect((await weg({ key: 'mit-ziel', loesch: true }, asUi)).statusCode).toBe(200);
      // A path whose goal lies in the lead's area: the lead writes and takes back.
      const eigen = {
        key: 'eigen',
        name: 'Eigen',
        schritte: [{ knoten: 'punkt:gegenverkehr' }, { knoten: 'punkt:choreografie' }],
        ziel: 'bereich:verkehr',
      };
      expect((await weg(eigen, as(LEIT))).statusCode).toBe(200);
      expect((await weg({ key: 'eigen', loesch: true }, as(LEIT))).statusCode).toBe(200);
    });

    describe('K1: a proposal confirmed or rejected by Joe leaves its trace', () => {
      const welt = async () => {
        await themen();
        kartenKopf(T1, 'Der Gegenverkehr ist zu schnell');
        return (await steckbrief('gegenverkehr')).vorschlaege[0];
      };
      const zeilen = () =>
        readFileSync(join(dir, 'projekte', 'neon', 'beziehungen.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l));
      const spur = { quelle: 'browser-ui', weg: expect.stringMatching(/^(domain|lokal)$/) };

      it('confirm by Joe: klick on the relation line and on the confirmation, shown in bestaetigt.klick', async () => {
        const v = await welt();
        const r = await post(`/beziehung/${v.id}/bestaetigen`, asUi, {});
        expect(r.statusCode).toBe(200);
        expect(r.json().data.beziehung).toMatchObject({ klick: spur, bestaetigt: { autor: null, klick: spur } });
        const rows = zeilen();
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ herkunft: 'berechnet', klick: spur });
        expect(rows[1]).toMatchObject({ bestaetigt: rows[0].id, klick: spur });
        // The tree and the list show the confirmed relation as before.
        expect((await get('/beziehungen')).data.beziehungen[0]).toMatchObject({ bestaetigt: { klick: spur } });
      });

      it('reject by Joe: klick on the line', async () => {
        const v = await welt();
        expect((await post(`/beziehung/${v.id}/ablehnen`, asUi, {})).statusCode).toBe(200);
        expect(zeilen()).toEqual([expect.objectContaining({ id: v.id, abgelehnt: true, autor: null, klick: spur })]);
      });

      it('by a session: the author as before, no klick', async () => {
        const v = await welt();
        expect((await post(`/beziehung/${v.id}/bestaetigen`, as(KOORD), {})).statusCode).toBe(200);
        const rows = zeilen();
        expect(rows.every((x) => !('klick' in x))).toBe(true);
        expect(rows[1]).toMatchObject({ autor: { session: KOORD } });
        const w2 = (await steckbrief('gegenverkehr')).vorschlaege;
        expect(w2).toEqual([]);
        kartenKopf(T2, 'Noch ein Gegenverkehr');
        const v2 = (await steckbrief('gegenverkehr')).vorschlaege[0];
        expect((await post(`/beziehung/${v2.id}/ablehnen`, as(KOORD), {})).statusCode).toBe(200);
        expect(zeilen().at(-1)).toMatchObject({ abgelehnt: true, autor: { session: KOORD } });
        expect(zeilen().at(-1)).not.toHaveProperty('klick');
      });
    });

    it("K2: the extract carries who put it there (wiki[].autor is the lead's name)", async () => {
      await themen();
      const r = await app.inject({
        method: 'POST',
        url: `${base}/meilenstein/gegenverkehr/wiki`,
        headers: as(LEIT),
        payload: {
          pfad: 'Neon/V.md',
          abschnitt: 'A',
          text: 'Text',
          sha256: 'b'.repeat(64),
          mtime: '2026-11-28T10:00:00Z',
        },
      });
      expect(r.statusCode).toBe(200);
      expect((await steckbrief('gegenverkehr')).wiki[0].autor).toBe('gameplay-lead');
    });
  });

  describe('§7 "Kenne ich"', () => {
    const kenne = (payload: Record<string, unknown>, headers: Record<string, string> = asUi) =>
      post('/kenne', headers, payload);
    it("only Joe's browser click: no marker, a session header, a header with the marker are all 403", async () => {
      await themen();
      expect((await kenne({ knoten: 'punkt:gegenverkehr', an: true }, {})).statusCode).toBe(403);
      expect((await kenne({ knoten: 'punkt:gegenverkehr', an: true }, as(KOORD))).statusCode).toBe(403);
      expect((await kenne({ knoten: 'punkt:gegenverkehr', an: true }, { ...asUi, ...as(KOORD) })).statusCode).toBe(403);
      expect((await get('/kenne')).data).toEqual({});
      const ok = await kenne({ knoten: 'punkt:gegenverkehr', an: true });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data).toEqual({ knoten: 'punkt:gegenverkehr', an: true });
      expect((await get('/kenne')).data).toEqual({ 'punkt:gegenverkehr': true });
      await kenne({ knoten: 'punkt:gegenverkehr', an: false });
      expect((await get('/kenne')).data).toEqual({});
    });

    it('the line carries quelle and weg; an unknown node is 404, a bad form or `an` 400', async () => {
      await themen();
      await kenne({ knoten: 'ms:choreografie', an: true });
      const rows = readFileSync(join(dir, 'projekte', 'neon', 'kenne.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(rows).toEqual([
        {
          v: 1,
          ts: expect.any(String),
          knoten: 'punkt:choreografie',
          an: true,
          nutzer: 'joe',
          quelle: 'browser-ui',
          weg: expect.stringMatching(/^(domain|lokal)$/),
        },
      ]);
      expect((await kenne({ knoten: 'punkt:nirgends', an: true })).statusCode).toBe(404);
      expect((await kenne({ knoten: 'quatsch', an: true })).statusCode).toBe(400);
      expect((await kenne({ knoten: 'punkt:gegenverkehr', an: 'ja' })).statusCode).toBe(400);
      expect((await kenne({ knoten: 'wiki:Seite', an: true })).statusCode).toBe(400);
      expect((await kenne({ knoten: 'bereich:verkehr', an: true })).statusCode).toBe(200);
      expect((await kenne({ knoten: 'bereich:nirgends', an: true })).statusCode).toBe(404);
    });

    it('its own budget (30 per 10 minutes per way); the browser budget stays free', async () => {
      await themen();
      let last = 0;
      for (let i = 0; i < 31; i++) last = (await kenne({ knoten: 'punkt:gegenverkehr', an: i % 2 === 0 })).statusCode;
      expect(last).toBe(429);
      expect((await post('/punkt', asUi, { key: 'noch-frei', name: 'Noch frei' })).statusCode).toBe(200);
    });
  });

  describe('§8 level stretches', () => {
    const abschnitte = (key: string, liste: unknown, who: string | null = LEIT) =>
      app.inject({
        method: 'POST',
        url: `${base}/meilenstein/${key}/abschnitte`,
        headers: who ? as(who) : asUi,
        payload: { abschnitte: liste },
      });
    const liste = [
      { von: 70, bis: 200, art: 'U', name: 'l7_gen_u1', thema: 'gegenverkehr' },
      { von: 429, bis: 565, art: 'B', name: 'l7_gen_b1' },
    ];
    it('a session writes; the profile has the newest list; a new list replaces, [] clears; text state and version stay', async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'k' });
      const fassung = (await steckbrief('gegenverkehr')).fassung;
      expect((await steckbrief('lv-07')).abschnitte).toBeNull();
      const r = await abschnitte('lv-07', liste);
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toMatchObject({ projekt: 'neon', key: 'lv-07', abschnitte: 2 });
      const s = await steckbrief('lv-07');
      expect(s.abschnitte).toEqual({ liste, ts: expect.any(String), autor: 'gameplay-lead' });
      await abschnitte('lv-07', [liste[1]]);
      expect((await steckbrief('lv-07')).abschnitte.liste).toEqual([liste[1]]);
      await abschnitte('lv-07', []);
      expect((await steckbrief('lv-07')).abschnitte).toBeNull();
      // A level's stretches are no text version.
      expect((await steckbrief('gegenverkehr')).fassung).toBe(fassung);
    });
    it('refuses: Joe/anonymous, bad lists, a topic that does not exist, an unknown level; a limit of 60', async () => {
      await themen();
      expect((await abschnitte('lv-07', liste, null)).statusCode).toBe(403);
      expect((await abschnitte('lv-07', [{ von: 5, bis: 1, art: 'U' }])).statusCode).toBe(400);
      expect((await abschnitte('lv-07', [{ von: 1, bis: 2, art: 'U', thema: 'lv-07' }])).statusCode).toBe(400); // no topic
      expect(
        (
          await abschnitte(
            'lv-07',
            Array.from({ length: 61 }, () => ({ von: 1, bis: 2, art: 'U' }))
          )
        ).statusCode
      ).toBe(400);
      expect(
        (
          await abschnitte(
            'lv-07',
            Array.from({ length: 60 }, (_, i) => ({ von: i, bis: i + 1, art: 'U' }))
          )
        ).statusCode
      ).toBe(200);
      expect((await abschnitte('gibtsnicht', liste)).statusCode).toBe(404);
    });
  });

  describe('§9 wiki extract', () => {
    const sha = 'a'.repeat(64);
    const auszug = (over: Record<string, unknown> = {}) => ({
      pfad: 'Neon Getaway/Verkehr.md',
      abschnitt: 'Gegenverkehr',
      text: 'Absatz eins.\n\n- Eins\n- Zwei',
      sha256: sha,
      mtime: '2026-11-28T10:00:00Z',
      seitenStatus: 'Entwurf',
      ...over,
    });
    const wiki = (key: string, payload: Record<string, unknown>, headers: Record<string, string> = as(LEIT)) =>
      app.inject({ method: 'POST', url: `${base}/meilenstein/${key}/wiki`, headers, payload });

    it("the lead of the point's area stores it: entry, relation point → wiki:<pfad> (origin board), profile lists it", async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'k' });
      const fassung = (await steckbrief('gegenverkehr')).fassung;
      const r = await wiki('gegenverkehr', auszug());
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toMatchObject({
        key: 'gegenverkehr',
        pfad: 'Neon Getaway/Verkehr.md',
        abschnitt: 'Gegenverkehr',
        beziehungNeu: true,
      });
      const s = await steckbrief('gegenverkehr');
      expect(s.wiki).toEqual([
        {
          pfad: 'Neon Getaway/Verkehr.md',
          abschnitt: 'Gegenverkehr',
          text: 'Absatz eins.\n\n- Eins\n- Zwei',
          sha256: sha,
          mtime: '2026-11-28T10:00:00.000Z',
          seitenStatus: 'Entwurf',
          ts: expect.any(String),
          autor: 'gameplay-lead',
          veraltet: false,
        },
      ]);
      expect(s.fassung).toBe(fassung); // no text version
      const b = (await get('/beziehungen?ref=punkt:gegenverkehr')).data.beziehungen;
      expect(b).toEqual([
        expect.objectContaining({
          von: 'punkt:gegenverkehr',
          nach: 'wiki:Neon Getaway/Verkehr.md',
          art: 'bezieht_sich_auf',
          herkunft: 'board',
          bestaetigt: null,
        }),
      ]);
      // Same page again: no second relation.
      expect(
        (await wiki('gegenverkehr', auszug({ abschnitt: 'Anderes', mtime: '2026-11-28T10:00:00Z' }))).json().data
          .beziehungNeu
      ).toBe(false);
    });

    it('newest per (page, section); veraltet once a newer change of the page was reported', async () => {
      await themen();
      await wiki('gegenverkehr', auszug({ abschnitt: 'A', text: 'Alt A', mtime: '2026-11-20T10:00:00Z' }));
      await wiki('gegenverkehr', auszug({ abschnitt: 'B', text: 'B', mtime: '2026-11-20T10:00:00Z' }));
      expect((await steckbrief('gegenverkehr')).wiki.map((w: any) => [w.abschnitt, w.veraltet])).toEqual([
        ['A', false],
        ['B', false],
      ]);
      await wiki('gegenverkehr', auszug({ abschnitt: 'A', text: 'Neu A', mtime: '2026-11-25T10:00:00Z' }));
      const w = (await steckbrief('gegenverkehr')).wiki;
      expect(w.map((x: any) => [x.abschnitt, x.text, x.veraltet])).toEqual([
        ['A', 'Neu A', false],
        ['B', 'B', true],
      ]);
    });

    it("rights as for points: coordinator and the area's lead; another area, an agent, Joe's browser, anonymous are 403", async () => {
      await themen();
      expect((await wiki('gegenverkehr', auszug(), as(KOORD))).statusCode).toBe(200);
      expect((await wiki('lv-07', auszug(), as(LEIT))).statusCode).toBe(403); // level is led by welt-lead? no: LEIT leads verkehr
      expect((await wiki('gegenverkehr', auszug(), as(AGENT))).statusCode).toBe(403);
      expect((await wiki('gegenverkehr', auszug(), asUi)).statusCode).toBe(403);
      expect((await wiki('gegenverkehr', auszug(), {})).statusCode).toBe(403);
    });

    it('refuses a path with .., an absolute path, a long extract, a bad hash or time; an unknown point is 404', async () => {
      await themen();
      for (const bad of [
        { pfad: '../x.md' },
        { pfad: '/etc/passwd' },
        { text: 'x'.repeat(4001) },
        { sha256: 'abc' },
        { mtime: 'gestern' },
        { text: '' },
      ]) {
        expect((await wiki('gegenverkehr', auszug(bad))).statusCode, JSON.stringify(bad).slice(0, 40)).toBe(400);
      }
      expect((await wiki('nirgends', auszug())).statusCode).toBe(404);
      expect((await get('/beziehungen')).data.beziehungen).toEqual([]);
    });
  });

  describe('§10 proposals', () => {
    /** A card titled with the topic's word, a card decision asking about it, a card already related, a card standing at the topic. */
    const welt = async () => {
      await themen();
      expect(
        (
          await punkt({
            key: 'gegenverkehr',
            name: 'Gegenverkehr',
            art: 'meilenstein',
            bereich: 'verkehr',
            thema: true,
            alias: ['Gegenverkehrs-Autos'],
          })
        ).statusCode
      ).toBe(200);
      kartenKopf(T1, 'Der Gegenverkehr ist zu schnell');
      kartenKopf(T2, 'Slalom vor der Kurve');
      const d = store.append({
        task: T2,
        station: 'entscheidung',
        text: 'Wie viele Gegenverkehrs-Autos pro Abschnitt?',
        autor: { session: AGENT, name: 'gameplay-w1' },
        entscheidung: {
          optionen: [
            { key: 'a', text: 'drei' },
            { key: 'b', text: 'fünf' },
          ],
        },
      }).entry;
      return { d: d.id };
    };
    const vorschlaege = async (key: string) => (await steckbrief(key)).vorschlaege;

    it('words of a title or a decision name a topic: proposals with stable ids, listed at the topic, not stored, not in the tree', async () => {
      const w = await welt();
      const v = await vorschlaege('gegenverkehr');
      expect(v.map((x: any) => [x.von, x.nach, x.vonArt, x.treffer])).toEqual(
        expect.arrayContaining([
          [`karte:${T1}`, 'punkt:gegenverkehr', 'karte', 'Gegenverkehr'],
          [`entscheid:${w.d}`, 'punkt:gegenverkehr', 'entscheidung', 'Gegenverkehrs-Autos'],
        ])
      );
      expect(v).toHaveLength(2);
      expect(v[0]).toMatchObject({
        id: expect.stringMatching(/^ber:[0-9a-f]{40}$/),
        art: 'bezieht_sich_auf',
        artName: 'bezieht sich auf',
        herkunft: 'berechnet',
        bestaetigt: false,
      });
      expect(v.find((x: any) => x.vonArt === 'karte')).toMatchObject({
        vonName: 'Der Gegenverkehr ist zu schnell',
        warum: 'Titel nennt „Gegenverkehr“',
      });
      expect((await vorschlaege('brems-slalom')).map((x: any) => x.von)).toEqual([`karte:${T2}`]); // alias Slalom
      expect(await vorschlaege('choreografie')).toEqual([]);
      expect((await get('/beziehungen')).data.beziehungen).toEqual([]);
      const tree = (await get('/baum')).data;
      expect(tree.summe.bezuege).toBe(0);
      expect((await get('/knoten/punkt%3Agegenverkehr/fragen')).data).toEqual([]);
      // Stable: the same ids on the next read.
      expect((await vorschlaege('gegenverkehr')).map((x: any) => x.id)).toEqual(v.map((x: any) => x.id));
    });

    it("no proposal where a relation (any kind, any direction) or the card's own place already ties them", async () => {
      await welt();
      await post('/beziehung', as(KOORD), { von: 'ms:gegenverkehr', art: 'haengt_ab_von', nach: `karte:${T1}` });
      expect((await vorschlaege('gegenverkehr')).map((x: any) => x.vonArt)).toEqual(['entscheidung']);
      await app.inject({
        method: 'POST',
        url: `/api/board/${T2}/meilenstein`,
        headers: as(AGENT),
        payload: { meilenstein: 'gegenverkehr' },
      });
      // T2's decision still proposes (it is no card place); T2 itself would not.
      expect((await vorschlaege('gegenverkehr')).map((x: any) => x.vonArt)).toEqual(['entscheidung']);
    });

    it('confirm: Joe, the coordinator; a real line (origin berechnet, confirmed) with a new id; counts in the tree and in questions; the ber id is gone', async () => {
      const w = await welt();
      const v = (await vorschlaege('gegenverkehr')).find((x: any) => x.vonArt === 'entscheidung');
      expect((await post(`/beziehung/${v.id}/bestaetigen`, as(AGENT), {})).statusCode).toBe(403);
      expect((await post(`/beziehung/${v.id}/bestaetigen`, {}, {})).statusCode).toBe(403);
      expect((await post(`/beziehung/ber:${'0'.repeat(40)}/bestaetigen`, as(KOORD), {})).statusCode).toBe(404);
      const r = await post(`/beziehung/${v.id}/bestaetigen`, as(KOORD), {});
      expect(r.statusCode).toBe(200);
      const b = r.json().data.beziehung;
      expect(b).toMatchObject({
        von: `entscheid:${w.d}`,
        nach: 'punkt:gegenverkehr',
        art: 'bezieht_sich_auf',
        herkunft: 'berechnet',
        bestaetigt: { ts: expect.any(String) },
      });
      expect(b.id).not.toMatch(/^ber:/);
      expect((await get('/beziehungen')).data.beziehungen).toHaveLength(1);
      expect((await vorschlaege('gegenverkehr')).map((x: any) => x.vonArt)).toEqual(['karte']);
      expect((await post(`/beziehung/${v.id}/bestaetigen`, as(KOORD), {})).statusCode).toBe(404);
    });

    it('a card proposal confirmed shows its questions at the topic and in the tree; Joe confirms from the browser', async () => {
      await welt();
      const v = (await vorschlaege('gegenverkehr')).find((x: any) => x.vonArt === 'karte');
      expect((await post(`/beziehung/${v.id}/bestaetigen`, asUi, {})).statusCode).toBe(200);
      const tree = (await get('/baum')).data;
      const flat = (k: any): any[] => [k, ...k.kinder.flatMap(flat)];
      const g = tree.wurzeln.flatMap(flat).find((k: any) => k.id === 'punkt:gegenverkehr');
      expect(g.bezuege).toEqual([
        expect.objectContaining({ richtung: 'ein', ziel: `karte:${T1}`, herkunft: 'berechnet', bestaetigt: true }),
      ]);
    });

    it('reject: a line with abgelehnt, no relation, never proposed again, never in the tree or in questions; same rights', async () => {
      await welt();
      const v = (await vorschlaege('gegenverkehr'))[0];
      expect((await post(`/beziehung/${v.id}/ablehnen`, as(AGENT), {})).statusCode).toBe(403);
      expect((await post(`/beziehung/${v.id}/ablehnen`, {}, {})).statusCode).toBe(403);
      expect((await post('/beziehung/irgendeine-id/ablehnen', as(KOORD), {})).statusCode).toBe(400);
      expect((await post(`/beziehung/ber:${'1'.repeat(40)}/ablehnen`, as(KOORD), {})).statusCode).toBe(404);
      const r = await post(`/beziehung/${v.id}/ablehnen`, asUi, {});
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toEqual({ abgelehnt: v.id });
      expect((await vorschlaege('gegenverkehr')).map((x: any) => x.id)).not.toContain(v.id);
      expect((await get('/beziehungen')).data.beziehungen).toEqual([]);
      expect((await get('/baum')).data.summe.bezuege).toBe(0);
      const rows = readFileSync(join(dir, 'projekte', 'neon', 'beziehungen.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(rows).toEqual([
        expect.objectContaining({
          id: v.id,
          von: v.von,
          nach: v.nach,
          herkunft: 'berechnet',
          abgelehnt: true,
          quelle: v.quelle,
        }),
      ]);
      // Not twice, and it stays away.
      expect((await post(`/beziehung/${v.id}/ablehnen`, asUi, {})).statusCode).toBe(404);
      expect((await vorschlaege('gegenverkehr')).map((x: any) => x.id)).not.toContain(v.id);
    });

    it('the lead of an area confirms only where both ends lie in it (a card has no area here): refused', async () => {
      await welt();
      const v = (await vorschlaege('gegenverkehr')).find((x: any) => x.vonArt === 'karte');
      expect((await post(`/beziehung/${v.id}/bestaetigen`, as(LEIT), {})).statusCode).toBe(403);
    });
  });
});
