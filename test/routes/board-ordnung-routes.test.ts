/**
 * @fileoverview Folders and order, server side (board-ordnung-routes.ts, vertrag-ordner.md §4, §5,
 * §10–§13): who may write where, the checks before a line is written (home, area, cycle, depth,
 * names), Strg+Z (`rueck`), the tree GET with the order, the trail.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { OrdnungStore } from '../../src/board/board-ordnung.js';
import type { BaumKarte } from '../../src/board/board-baum.js';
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
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'welt-lead', abteilungen: ['welt'] },
        { key: 'autos', name: 'Autos', abteilungen: ['fahrzeuge'] },
      ],
      meilensteine: [
        { key: 'lv-06', bereich: 'level', name: 'Level 6: Hafen' },
        { key: 'lv-07', bereich: 'level', name: 'Level 7: Boulevard' },
        { key: 'auto-1', bereich: 'autos', name: 'Das erste Auto' },
      ],
    },
  },
} as unknown as BoardConfig;

const karte = (task: string, over: Partial<BaumKarte> = {}): BaumKarte => ({
  task,
  title: `Karte ${task.slice(0, 4)}`,
  category: 'run',
  abt: 'welt',
  erledigt: false,
  erledigtTw: false,
  meilenstein: null,
  ...over,
});

describe('order layer (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let karten: BaumKarte[];

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-ordnung-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
    for (const [id, name] of [
      [KOORD, 'neon-koord'],
      [LEIT, 'welt-lead'],
    ]) {
      const s = createMockSession(id) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    const store = new BoardStore(dir);
    const service = new BoardService(
      store,
      new TwSource({ loadConfig: () => CFG }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    karten = [karte(T1), karte(T2, { meilenstein: 'lv-06' })];
    const orig = service.baumQuelle.bind(service);
    service.baumQuelle = async (k: string) => {
      const q = await orig(k);
      return q && { ...q, karten };
    };
    const punkte = new PunktStore(dir);
    service.msInfo = new MsInfoStore(dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte,
      msInfo: service.msInfo,
      entscheide: new EntscheidStore(dir),
      ordnung: new OrdnungStore(dir),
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

  const post = (url: string, headers: Record<string, string>, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: `/api/board/projekt/neon/ordnung${url}`, headers, payload });
  const baum = async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/baum' });
    return (r.json() as { data: any }).data;
  };
  const flat = (k: any): any[] => [k, ...k.kinder.flatMap(flat)];
  const knoten = async (id: string) => (await baum()).wurzeln.flatMap(flat).find((k: any) => k.id === id);
  const kinder = async (id: string) => (await knoten(id)).kinder.map((k: any) => k.id);
  const anlegen = async (name: string, eltern: string | null, who: Record<string, string> = asUi) => {
    const r = await post('/ordner', who, { name, eltern });
    expect(r.statusCode).toBe(200);
    return (r.json() as { data: { key: string } }).data.key;
  };
  const zeilen = () =>
    readFileSync(join(dir, 'projekte', 'neon', 'ordnung.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));

  it('without ordnung.jsonl the tree is unchanged; Joe makes a folder and lays a milestone in it', async () => {
    const vorher = JSON.stringify(await baum());
    expect((await app.inject({ method: 'GET', url: '/api/board/projekt/neon/baum' })).statusCode).toBe(200);
    const key = await anlegen('Hafen und Boulevard', 'bereich:level');
    expect(key).toBe('hafen-und-boulevard');
    expect(JSON.stringify(await baum())).not.toBe(vorher);
    const r = await post('/platz', asUi, { knoten: ['punkt:lv-06'], heimat: `ordner:${key}`, index: 0 });
    expect(r.statusCode).toBe(200);
    expect(await kinder(`ordner:${key}`)).toEqual(['punkt:lv-06']);
    expect(await kinder('punkt:lv-06')).toEqual([`karte:${T2}`]);
    const z = zeilen();
    expect(z[0]).toMatchObject({ t: 'ordner', autor: null, klick: { quelle: 'browser-ui' }, vorschlag: false });
    expect(z[1]).toMatchObject({
      t: 'platz',
      heimat: `ordner:${key}`,
      folgeVon: `ordner:${key}`,
      folge: ['punkt:lv-06'],
    });
  });

  it('W3b: a session without role gets 403; the coordinator anywhere; the lead in its area only', async () => {
    expect((await post('/ordner', as(AGENT), { name: 'X', eltern: 'bereich:level' })).statusCode).toBe(403);
    expect((await post('/ordner', as(LEIT), { name: 'L', eltern: 'bereich:autos' })).statusCode).toBe(403);
    expect((await post('/ordner', as(LEIT), { name: 'Oben', eltern: null })).statusCode).toBe(403);
    await anlegen('L', 'bereich:level', as(LEIT));
    await anlegen('K', 'bereich:autos', as(KOORD));
    await anlegen('Oben', null, as(KOORD));
    // A session with no session header and no UI marker: 403 as well.
    expect((await post('/ordner', {}, { name: 'Y', eltern: 'bereich:level' })).statusCode).toBe(403);
  });

  it('W2: a lead lays a card of its department without milestone into a folder of its area', async () => {
    const key = await anlegen('Lose', 'bereich:level', as(LEIT));
    const r = await post('/platz', as(LEIT), { knoten: [`karte:${T1}`], heimat: `ordner:${key}` });
    expect(r.statusCode).toBe(200);
    expect(await kinder(`ordner:${key}`)).toEqual([`karte:${T1}`]);
  });

  it('W1: home punkt: or a foreign area is 409; the own area becomes null', async () => {
    const auto = await anlegen('Autos', 'bereich:autos');
    expect((await post('/platz', asUi, { knoten: [`karte:${T1}`], heimat: 'punkt:lv-06' })).statusCode).toBe(409);
    expect((await post('/platz', asUi, { knoten: [`karte:${T1}`], heimat: `ordner:${auto}` })).statusCode).toBe(409);
    expect((await post('/platz', asUi, { knoten: [`karte:${T1}`], heimat: 'bereich:autos' })).statusCode).toBe(409);
    expect((await post('/platz', asUi, { knoten: [`karte:${T1}`], heimat: 'bereich:level' })).statusCode).toBe(200);
    // Without an index no new list: the old one still knows the place (review O2 K1).
    expect(zeilen().at(-1)).toMatchObject({ t: 'platz', heimat: null, folgeVon: null, folge: [] });
  });

  it('review O2: a node beside its own ancestor is 409; heimat null with an index writes the list', async () => {
    const f = await anlegen('F', 'bereich:level');
    const g = await anlegen('G', 'bereich:level');
    await post('/platz', asUi, { knoten: ['punkt:lv-06'], heimat: `ordner:${f}` });
    const r = await post('/platz', asUi, {
      knoten: [`ordner:${f}`, 'punkt:lv-06', `karte:${T2}`],
      heimat: `ordner:${g}`,
    });
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain('nur den obersten legen');
    expect((await post('/platz', asUi, { knoten: [`ordner:${f}`], heimat: `ordner:${g}` })).statusCode).toBe(200);
    expect(await kinder(`ordner:${f}`)).toEqual(['punkt:lv-06']);
    expect((await post('/platz', asUi, { knoten: ['punkt:lv-06'], heimat: null, index: 0 })).statusCode).toBe(200);
    expect(zeilen().at(-1)).toMatchObject({ heimat: null, folgeVon: 'bereich:level' });
    expect((await baum()).wurzeln.find((w: any) => w.id === 'bereich:level').kinder[0].id).toBe('punkt:lv-06');
  });

  it('§11: a card under a milestone into a folder: ↗ row under the point, back with heimat null', async () => {
    const key = await anlegen('Ziele', 'bereich:level');
    await post('/platz', asUi, { knoten: [`karte:${T2}`], heimat: `ordner:${key}` });
    expect(await kinder('punkt:lv-06')).toEqual([`heim:karte:${T2}`]);
    expect((await knoten(`ordner:${key}`)).zaehler.offen).toBe(1);
    await post('/platz', asUi, { knoten: [`karte:${T2}`], heimat: null });
    expect(await kinder('punkt:lv-06')).toEqual([`karte:${T2}`]);
  });

  it('cycle and depth are refused; sibling names unique ignoring case', async () => {
    const a = await anlegen('A', 'bereich:level');
    const b = await anlegen('B', `ordner:${a}`);
    expect((await post('/platz', asUi, { knoten: [`ordner:${a}`], heimat: `ordner:${b}` })).statusCode).toBe(409);
    expect((await post('/ordner', asUi, { name: 'b', eltern: `ordner:${a}` })).statusCode).toBe(409);
    let e = b;
    for (let i = 3; i <= 6; i++) e = await anlegen(`T${i}`, `ordner:${e}`);
    expect((await post('/ordner', asUi, { name: 'T7', eltern: `ordner:${e}` })).statusCode).toBe(409);
    // K3: a moved folder is checked against its new home: B (height 5) under C (depth 2) would be 7.
    const c = await anlegen('C', `ordner:${a}`);
    expect((await post('/platz', asUi, { knoten: [`ordner:${b}`], heimat: `ordner:${c}` })).statusCode).toBe(409);
  });

  it('areas only into top folders; the lead cannot', async () => {
    const oben = await anlegen('Spielwelt', null);
    expect((await post('/platz', as(LEIT), { knoten: ['bereich:level'], heimat: `ordner:${oben}` })).statusCode).toBe(
      403
    );
    expect((await post('/platz', asUi, { knoten: ['bereich:level'], heimat: `ordner:${oben}` })).statusCode).toBe(200);
    const d = await baum();
    expect(d.wurzeln.map((w: any) => w.id)[0]).toBe('bereich:autos');
    expect(await kinder(`ordner:${oben}`)).toEqual(['bereich:level']);
  });

  it('W3d: the lead sorts the children of its point; another session not', async () => {
    karten.push(karte('11111111-2222-4333-8444-555555555555', { meilenstein: 'lv-06' }));
    const r = await post('/folge', as(LEIT), {
      eltern: 'punkt:lv-06',
      knoten: 'karte:11111111-2222-4333-8444-555555555555',
      index: 0,
    });
    expect(r.statusCode).toBe(200);
    expect((await kinder('punkt:lv-06'))[0]).toBe('karte:11111111-2222-4333-8444-555555555555');
    expect(
      (await post('/folge', as(AGENT), { eltern: 'punkt:lv-06', knoten: `karte:${T2}`, index: 0 })).statusCode
    ).toBe(403);
    expect(
      (await post('/folge', as(LEIT), { eltern: 'punkt:lv-06', knoten: 'punkt:lv-07', index: 0 })).statusCode
    ).toBe(409);
  });

  it('links: one per folder, not into the home; move and remove', async () => {
    const a = await anlegen('A', 'bereich:level');
    const b = await anlegen('B', 'bereich:level');
    const r = await post('/ablage', asUi, { knoten: 'punkt:auto-1', ordner: `ordner:${a}` });
    expect(r.statusCode).toBe(200);
    const id = (r.json() as { data: { ablage: string } }).data.ablage;
    expect((await post('/ablage', asUi, { knoten: 'punkt:auto-1', ordner: `ordner:${a}` })).statusCode).toBe(409);
    expect((await knoten('punkt:auto-1')).liegtAuch).toEqual([`ordner:${a}`]);
    expect((await post(`/ablage/${id}`, asUi, { ordner: `ordner:${b}` })).statusCode).toBe(200);
    expect(await kinder(`ordner:${b}`)).toEqual([`ablage:${id}`]);
    expect((await post(`/ablage/${id}/entfernen`, asUi)).statusCode).toBe(200);
    expect(await kinder(`ordner:${b}`)).toEqual([]);
  });

  it('dissolve only empty: Joe, the lead, the maker (K1); the coordinator not otherwise; wieder', async () => {
    const a = await anlegen('A', 'bereich:level');
    await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: `ordner:${a}` });
    expect((await post(`/ordner/${a}/aufloesen`, asUi)).statusCode).toBe(409);
    await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: null });
    expect((await post(`/ordner/${a}/aufloesen`, as(KOORD))).statusCode).toBe(403);
    expect((await post(`/ordner/${a}/aufloesen`, as(LEIT))).statusCode).toBe(200);
    expect((await post(`/ordner/${a}/wieder`, asUi)).statusCode).toBe(200);
    const k = await anlegen('Vom Koordinator', 'bereich:autos', as(KOORD));
    expect((await post(`/ordner/${k}/aufloesen`, as(KOORD))).statusCode).toBe(200);
    expect(await knoten(`ordner:${k}`)).toBeUndefined();
  });

  it('confirm and reject only a proposal', async () => {
    const a = await anlegen('A', 'bereich:level');
    expect((await post(`/ordner/${a}/bestaetigen`, asUi)).statusCode).toBe(409);
    expect((await post(`/ordner/${a}/ablehnen`, asUi)).statusCode).toBe(409);
  });

  it('K1: rueck must name a line of the same node; the trail shows it, newest first', async () => {
    const a = await anlegen('A', 'bereich:level');
    await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: `ordner:${a}` });
    const platzId = zeilen().at(-1).id;
    expect((await post('/platz', asUi, { knoten: ['punkt:lv-06'], heimat: null, rueck: platzId })).statusCode).toBe(
      400
    );
    expect((await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: null, rueck: platzId })).statusCode).toBe(
      200
    );
    const v = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/ordnung/verlauf?knoten=punkt:lv-07' });
    const liste = (v.json() as { data: { zeilen: any[] } }).data.zeilen;
    expect(liste.map((z) => z.rueck ?? null)).toEqual([platzId, null]);
  });

  it('review O1 W1: a sort line names the moved node only; the trail of a sibling does not show it', async () => {
    const a = await anlegen('A', 'bereich:level');
    await post('/platz', asUi, { knoten: ['punkt:lv-06', 'punkt:lv-07'], heimat: `ordner:${a}` });
    expect((await post('/folge', asUi, { eltern: `ordner:${a}`, knoten: 'punkt:lv-07', index: 0 })).statusCode).toBe(
      200
    );
    expect(zeilen().at(-1)).toMatchObject({ t: 'folge', knoten: 'punkt:lv-07', folge: ['punkt:lv-07', 'punkt:lv-06'] });
    expect(await kinder(`ordner:${a}`)).toEqual(['punkt:lv-07', 'punkt:lv-06']);
  });

  it('review O1 W2: Joe has an own budget for the order (not the shared click budget); Strg+Z is free', async () => {
    // The shared budget is 30 per 10 minutes; 40 sort steps of Joe pass.
    const a = await anlegen('A', 'bereich:level');
    await post('/platz', asUi, { knoten: ['punkt:lv-06', 'punkt:lv-07'], heimat: `ordner:${a}` });
    for (let i = 0; i < 40; i++)
      expect(
        (await post('/folge', asUi, { eltern: `ordner:${a}`, knoten: 'punkt:lv-07', index: i % 2 })).statusCode
      ).toBe(200);
  });

  it('review O1 K5: Strg+Z is free once for its own step; a second rueck on the same line pays', async () => {
    const d = new OrdnungStore(dir);
    const a = await anlegen('A', 'bereich:level');
    await post('/platz', asUi, { knoten: ['punkt:lv-06', 'punkt:lv-07'], heimat: `ordner:${a}` });
    const id = zeilen().at(-1).id;
    // Use up Joe's order budget (300 per 10 minutes, already 2 used).
    for (let i = 0; i < 298; i++)
      expect(
        (await post('/folge', asUi, { eltern: `ordner:${a}`, knoten: 'punkt:lv-07', index: i % 2 })).statusCode
      ).toBe(200);
    expect((await post('/folge', asUi, { eltern: `ordner:${a}`, knoten: 'punkt:lv-07', index: 0 })).statusCode).toBe(
      429
    );
    expect((await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: null, rueck: id })).statusCode).toBe(200);
    expect((await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: null, rueck: id })).statusCode).toBe(429);
    expect(d.zeilen('neon').length).toBeGreaterThan(300);
  });

  it('review O1 K2/K3: a folder whose only home is a conflict can be dissolved; wieder checks the name', async () => {
    const a = await anlegen('A', 'bereich:level');
    await post('/platz', asUi, { knoten: [`karte:${T1}`], heimat: `ordner:${a}` });
    karten[0] = karte(T1, { abt: 'fahrzeuge' });
    expect((await baum()).ordnungKonflikte).toHaveLength(1);
    expect((await post(`/ordner/${a}/aufloesen`, asUi)).statusCode).toBe(200);
    await anlegen('A', 'bereich:level');
    expect((await post(`/ordner/${a}/wieder`, asUi)).statusCode).toBe(409);
  });

  it('review O1 K1: two folders of the same name at once: one is made, the other hears 409', async () => {
    const [x, y] = await Promise.all([
      post('/ordner', asUi, { name: 'Gleich', eltern: 'bereich:level' }),
      post('/ordner', asUi, { name: 'Gleich', eltern: 'bereich:level' }),
    ]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([200, 409]);
    expect(zeilen().filter((z) => z.t === 'ordner')).toHaveLength(1);
  });

  it('50 nodes in one step are one line; 51 are refused', async () => {
    const a = await anlegen('A', 'bereich:level');
    const viele = Array.from(
      { length: 50 },
      (_, i) => `karte:${String(i).padStart(8, '0')}-2222-4333-8444-555555555555`
    );
    karten.push(...viele.map((k) => karte(k.slice(6))));
    expect((await post('/platz', asUi, { knoten: viele, heimat: `ordner:${a}` })).statusCode).toBe(200);
    expect(zeilen().filter((z) => z.t === 'platz')).toHaveLength(1);
    expect((await post('/platz', asUi, { knoten: [...viele, `karte:${T1}`], heimat: null })).statusCode).toBe(400);
  });

  it('bad input: unknown kinds, too many nodes, bad group', async () => {
    expect((await post('/platz', asUi, { knoten: ['wiki:x'], heimat: null })).statusCode).toBe(400);
    expect((await post('/platz', asUi, { knoten: [], heimat: null })).statusCode).toBe(400);
    expect((await post('/platz', asUi, { knoten: ['punkt:lv-07'], heimat: null, gruppe: 'a b' })).statusCode).toBe(400);
    expect((await post('/platz', asUi, { knoten: ['punkt:gibts-nicht'], heimat: null })).statusCode).toBe(404);
    expect((await post('/ordner', asUi, { name: '', eltern: 'bereich:level' })).statusCode).toBe(400);
  });
});
