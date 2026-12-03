/**
 * @fileoverview Paket D, the server side: "Arbeit jetzt" on every point page with the cards of the SUB-POINTS (by `eltern`, marked
 * with where they hang, a waiting card never left out), the extras only of the shown cards (finding text, commit, picture; never in
 * the list's card, K1), the short cache of built cards (second call without a rebuild, dropped on `board:updated`, parallel calls
 * share one build, W2), and the pure `nachfahren` (loop, foreign area, bounds, K3).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { VERLAUF_KARTEN_MAX, nachfahren, NACHFAHREN_MAX, NACHFAHREN_TIEFE } from '../../src/board/board-verlauf.js';
import { arbeitZusatz } from '../../src/web/routes/board-arbeit-dienst.js';
import type { Punkt } from '../../src/board/board-punkte.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const A = { session: LEAD, name: 'welt-w2' };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const CFG = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'gameplay-w1', seite: 'level' },
        { key: 'sonst', name: 'Sonst', leitung: 'welt-w2' },
      ],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'lv-08', bereich: 'level', name: 'Level 8' },
        { key: 'st-x', bereich: 'sonst', name: 'Typ X' },
      ],
    },
  },
} as unknown as BoardConfig;

describe('Paket D: arbeit with sub-points (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let punkte: PunktStore;
  let clock: number;
  let service: BoardService;

  beforeEach(async () => {
    agentInbox.resetForTests();
    clock = Date.now() - 100 * 3600_000;
    dir = mkdtempSync(join(tmpdir(), 'board-arbeit-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(LEAD) ?? createMockSession(LEAD)) as unknown as { name: string };
    s.name = 'welt-w2';
    ctx.sessions.set(LEAD, s as never);
    store = new BoardStore(dir, { now: () => new Date(clock) });
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: 'aus' }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      () => clock,
      () => loadProjects(CFG)
    );
    const msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    punkte = new PunktStore(dir);
    service.punkte = punkte;
    const entscheide = new EntscheidStore(dir);
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      koordinator: () => null as never,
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

  const karte = (titel: string, ms: string, o: { status?: string; frage?: boolean; alt?: number } = {}) => {
    const task = randomUUID();
    clock = Date.now() - (o.alt ?? 5) * 3600_000;
    store.append({
      task,
      station: 'karte',
      text: titel,
      autor: A,
      projekt: 'neon',
      karte: { titel, abt: 'welt', art: 'task' },
    } as never);
    store.append({ task, station: 'meilenstein', text: ms, autor: A, meilenstein: { key: ms } } as never);
    if (o.status)
      store.append({ task, station: 'status', text: o.status, autor: A, status: { wert: o.status } } as never);
    if (o.frage)
      store.append({
        task,
        station: 'entscheidung',
        text: 'Welche Spur?',
        autor: A,
        entscheidung: {
          optionen: [
            { key: 'a', text: 'A' },
            { key: 'b', text: 'B' },
          ],
        },
      } as never);
    return task;
  };
  const punkt = async (key: string, eltern?: string) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/punkt',
      headers: asUi,
      payload: { key, name: `Punkt ${key}`, art: 'meilenstein', ...(eltern ? { eltern } : {}) } as never,
    });
    expect(r.statusCode, r.body).toBe(200);
  };
  const arbeit = async (key: string) => {
    const r = await app.inject({ method: 'GET', url: `/api/board/projekt/neon/meilenstein/${key}` });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.arbeit as { karten: any[]; weitere: number; unterAbgeschnitten: boolean };
  };

  it('a card at a sub-point shows at the parent, marked with where it hangs; an unrelated card does not', async () => {
    await punkt('lv-6-10');
    await punkt('lv-09', 'lv-6-10');
    await punkt('lv-1x-1', 'lv-09');
    const t = karte('Unten', 'lv-1x-1', { status: 'aktiv' });
    const f = karte('Fremd', 'lv-08', { status: 'aktiv' });
    const a = await arbeit('lv-6-10');
    const z = a.karten.find((k) => k.task === t);
    expect(z).toBeDefined();
    expect(z.ueber).toBe('unter:lv-1x-1');
    expect(z.unter.pfad).toEqual(['Punkt lv-09', 'Punkt lv-1x-1']);
    expect(a.karten.some((k) => k.task === f)).toBe(false);
    expect(a.unterAbgeschnitten).toBe(false);
  });
  it('K2 as in C-1: over 50 cards from sub-points, the card that waits for Joe stays in', async () => {
    await punkt('lv-6-10');
    await punkt('lv-09', 'lv-6-10');
    const wartend = karte('wartet auf Joe', 'lv-09', { status: 'aktiv', frage: true, alt: 90 });
    for (let i = 0; i < VERLAUF_KARTEN_MAX; i++) karte(`K${i}`, 'lv-09', { status: 'aktiv', alt: 1 });
    const a = await arbeit('lv-6-10');
    expect(a.karten).toHaveLength(VERLAUF_KARTEN_MAX);
    expect(a.weitere).toBe(1);
    expect(a.karten[0].task).toBe(wartend);
  });
  it('K1: the extras (finding, commit, who, Stand box) come with the shown cards; the list card has none of them', async () => {
    const t = karte('Mit Befund', 'lv-07', { status: 'aktiv' });
    clock = Date.now() - 4 * 3600_000;
    store.append({ task: t, station: 'befund', text: 'Zeile eins\nZeile zwei', autor: A } as never);
    clock = Date.now() - 2 * 3600_000;
    store.append({ task: t, station: 'fix', text: 'Tests grün: 12/12', autor: A } as never);
    const sha = '0123456789abcdef0123456789abcdef01234567';
    store.append({
      task: t,
      station: 'anfrage',
      text: 'Passt?',
      autor: A,
      anfrage: {
        aenderung: 'Neu',
        frage: 'Passt?',
        commit: {
          sha,
          branch: 'feat/x',
          repo: 'neon',
          devRef: null,
          inDev: null,
          geprueftAm: new Date().toISOString(),
        },
      },
    } as never);
    const z = (await arbeit('lv-07')).karten.find((k) => k.task === t);
    expect(z.befund).toMatchObject({ station: 'fix', text: 'Tests grün: 12/12', gekuerzt: false });
    expect(z.commit.sha).toBe(sha);
    expect(z.owner.name).toBe('welt-w2');
    expect(z.standAnzeige).not.toBeNull();
    const liste = (await (await app.inject({ method: 'GET', url: '/api/board' })).json()).data.cards.find(
      (c: any) => c.task === t
    );
    for (const f of ['befund', 'commit']) expect(liste, f).not.toHaveProperty(f);
    expect(JSON.stringify(liste)).not.toContain('Tests grün');
  });
  it("arbeitZusatz: newest of befund/fix/beleg, newest request commit, the card's own newest picture; a long text is cut and says so", () => {
    const e = (station: string, text: string, i: number, extra = {}) =>
      ({
        id: String(i),
        ts: `2026-12-03T10:0${i}:00.000Z`,
        task: 't',
        station,
        text,
        refs: [],
        autor: A,
        ...extra,
      }) as never;
    const card = {
      standAnzeige: { zeile: 'x' },
      bildNeu: { kopie: 'k', mime: 'image/png', station: 'beleg', ts: 't' },
    } as never;
    const lang = 'x'.repeat(5000);
    const z = arbeitZusatz(card, [e('befund', 'alt', 1), e('beleg', lang, 2), e('notiz', 'egal', 3)]);
    expect(z.befund).toMatchObject({ station: 'beleg', gekuerzt: true });
    expect(z.befund!.text).toHaveLength(4000);
    expect(z.bild).toEqual({ kopie: 'k', mime: 'image/png', station: 'beleg', ts: 't' });
    expect(z.commit).toBeNull();
    expect(arbeitZusatz({ standAnzeige: null, bildNeu: null } as never, []).befund).toBeNull();
    expect(arbeitZusatz({ standAnzeige: null } as never, []).bild).toBeNull();
  });
  it('a card without any station stays a line (nothing to show is nothing)', async () => {
    karte('Leer', 'lv-07', { status: 'neu' });
    const z = (await arbeit('lv-07')).karten[0];
    expect(z.befund).toBeNull();
    expect(z.commit).toBeNull();
  });

  describe('W2: the short cache of built cards', () => {
    it('off by default; on: the second call within the time builds nothing, after `board:updated` it builds again', async () => {
      await service.list();
      await service.list();
      expect(service.kartenBauten).toBe(2);
      service.kartenCacheMs = 60_000;
      service.forget();
      const vor = service.kartenBauten;
      await service.list();
      await service.list();
      expect(service.kartenBauten - vor).toBe(1);
      // a real write through a route broadcasts board:updated, which drops it
      karte('Neu', 'lv-07', { status: 'aktiv' });
      const r = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/punkt',
        headers: asUi,
        payload: { key: 'lv-6-10', name: 'S', art: 'meilenstein' } as never,
      });
      expect(r.statusCode, r.body).toBe(200);
      const nach = service.kartenBauten;
      await service.list();
      expect(service.kartenBauten - nach).toBe(1);
    });
    it('parallel calls share one build', async () => {
      service.kartenCacheMs = 60_000;
      service.forget();
      const vor = service.kartenBauten;
      await Promise.all([service.list(), service.list(), service.list(), service.list(), service.list()]);
      expect(service.kartenBauten - vor).toBe(1);
    });
    it('after the time has passed it builds again', async () => {
      service.kartenCacheMs = 1;
      await service.list();
      await new Promise((r) => setTimeout(r, 5));
      const vor = service.kartenBauten;
      await service.list();
      expect(service.kartenBauten - vor).toBe(1);
    });
  });
});

describe('nachfahren (pure)', () => {
  const p = (key: string, eltern: string | null, bereich: string | null = null, name = key): Punkt =>
    ({
      key,
      art: 'meilenstein',
      name,
      bereich,
      eltern,
      ort: null,
      zustand: null,
      autor: null,
      quelle: null,
      ts: null,
      aus: 'punkte',
      thema: false,
      alias: [],
      joe: [],
    }) as Punkt;
  it('children by eltern, nearest first, with the path of names', () => {
    const r = nachfahren('a', [p('a', null), p('b', 'a', null, 'B'), p('c', 'b', null, 'C'), p('x', null)]);
    expect(r.liste.map((n) => [n.key, n.pfad])).toEqual([
      ['b', ['B']],
      ['c', ['B', 'C']],
    ]);
    expect(r.abgeschnitten).toBe(false);
  });
  it('a loop ends (nothing twice, nothing endless)', () => {
    const r = nachfahren('a', [p('a', 'c'), p('b', 'a'), p('c', 'b')]);
    expect(r.liste.map((n) => n.key)).toEqual([]);
    const r2 = nachfahren('a', [p('a', null), p('b', 'a'), p('c', 'b'), p('b2', 'c')]);
    expect(r2.liste.map((n) => n.key)).toEqual(['b', 'c', 'b2']);
  });
  it('a child of another area does not count (the tree rule elternGrund)', () => {
    const r = nachfahren('a', [p('a', null, 'welt'), p('b', 'a', 'grafik'), p('c', 'a', 'welt')], ['welt', 'grafik']);
    expect(r.liste.map((n) => n.key)).toEqual(['c']);
  });
  it('a missing parent ends the branch; the point itself is never its own child', () => {
    expect(nachfahren('a', [p('a', 'a'), p('b', 'nirgends')]).liste).toEqual([]);
  });
  it('K3: depth and count are bounded while collecting and it says so', () => {
    const kette = [p('p0', null)];
    for (let i = 1; i <= NACHFAHREN_TIEFE + 2; i++) kette.push(p(`p${i}`, `p${i - 1}`));
    const r = nachfahren('p0', kette);
    expect(r.liste).toHaveLength(NACHFAHREN_TIEFE);
    expect(r.abgeschnitten).toBe(true);
    const breit = [
      p('w', null),
      ...Array.from({ length: NACHFAHREN_MAX + 10 }, (_, i) => p(`k${String(i).padStart(3, '0')}`, 'w')),
    ];
    const b = nachfahren('w', breit);
    expect(b.liste).toHaveLength(NACHFAHREN_MAX);
    expect(b.abgeschnitten).toBe(true);
    expect(nachfahren('w', breit.slice(0, 5)).abgeschnitten).toBe(false);
  });
});
