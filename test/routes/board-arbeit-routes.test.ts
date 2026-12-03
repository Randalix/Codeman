/**
 * @fileoverview "Arbeit jetzt" of a point (F2, Paket C-1): `arbeit { karten, weitere }` in the profile answer of a point whose page
 * has the block (the template `level` does; the standard page does not): the cards of `kartenAmPunkt` (own and through a collection
 * point), each with its light, progress line and age; sorted by the light, the oldest line first; cut only AFTER sorting, so a
 * card that waits for Joe is never the one left out (Nachtrag K2); an empty point gives an empty list; never a reason to fail.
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
import { VERLAUF_KARTEN_MAX } from '../../src/board/board-verlauf.js';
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

describe('arbeit at a point (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let punkte: PunktStore;
  let clock: number;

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
    const service = new BoardService(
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

  /** A card at a milestone: its head, its status, a progress line, optionally an open question. */
  const karte = (
    titel: string,
    ms: string,
    o: { status?: string; stand?: string; frage?: boolean; alt?: number; ohneStand?: boolean } = {}
  ) => {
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
      store.append({
        task,
        station: 'status',
        text: o.status,
        autor: A,
        status: {
          wert: o.status,
          ...(o.status === 'wartet' || o.status === 'geparkt' ? { grund: 'Grund' } : {}),
          ...(o.status === 'fertig' ? { ohneChips: 'Test' } : {}),
        },
      } as never);
    if (o.stand) store.append({ task, station: 'stand', text: 'x', stand: { laeuft: o.stand }, autor: A } as never);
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
  const arbeit = async (key = 'lv-07') => {
    const r = await app.inject({ method: 'GET', url: `/api/board/projekt/neon/meilenstein/${key}` });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.arbeit as { karten: any[]; weitere: number } | undefined;
  };

  it('every point page carries the field (D1: the standard page too)', async () => {
    karte('Route A', 'lv-07', { status: 'aktiv' });
    karte('Typ', 'st-x', { status: 'aktiv' });
    expect(await arbeit('lv-07')).toBeDefined();
    expect(await arbeit('st-x')).toBeDefined();
  });
  it('a point without cards: an empty list', async () => {
    expect(await arbeit('lv-08')).toEqual({ karten: [], weitere: 0, unterAbgeschnitten: false });
  });
  it('each row: title, light, the one line of the progress, its age and the way the card is here', async () => {
    const t = karte('Route A', 'lv-07', { status: 'aktiv', stand: 'Kurven glätten', alt: 3 });
    const a = (await arbeit())!;
    expect(a.karten).toHaveLength(1);
    expect(a.karten[0]).toMatchObject({
      task: t,
      titel: 'Route A',
      ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
      zeile: 'Läuft: Kurven glätten',
      quelle: 'stand',
      stufe: 'neutral',
      ueber: `karte:${t}`,
    });
    expect(Date.now() - Date.parse(a.karten[0].ts)).toBeLessThan(3.1 * 3600_000);
  });
  it('sorted: waits for Joe, in work, waiting, planned, then the rest; within a light the oldest line first', async () => {
    karte('geplant', 'lv-07', { status: 'neu' });
    karte('wartet', 'lv-07', { status: 'wartet' });
    karte('arbeit jung', 'lv-07', { status: 'aktiv', stand: 'a', alt: 2 });
    karte('arbeit alt', 'lv-07', { status: 'aktiv', stand: 'b', alt: 20 });
    karte('frage', 'lv-07', { status: 'aktiv', frage: true });
    karte('geparkt', 'lv-07', { status: 'geparkt' });
    karte('fertig', 'lv-07', { status: 'fertig' });
    const a = (await arbeit())!;
    expect(a.karten.map((k) => k.titel)).toEqual([
      'frage',
      'arbeit alt',
      'arbeit jung',
      'wartet',
      'geplant',
      'fertig',
      'geparkt',
    ]);
    expect(a.karten[0].ampel.wert).toBe('wartet_joe');
  });
  it('a card through a collection point above stands here too, marked', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/punkt',
      headers: { ...asUi },
      payload: { key: 'lv-6-10', name: 'Level 6–10', art: 'meilenstein' } as never,
    });
    await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/punkt',
      headers: { ...asUi },
      payload: { key: 'lv-09', name: 'Level 9', art: 'meilenstein', eltern: 'lv-6-10' } as never,
    });
    const t = karte('Gruppe', 'lv-6-10', { status: 'aktiv' });
    const a = (await arbeit('lv-09'))!;
    expect(a.karten.map((k) => k.task)).toContain(t);
    expect(a.karten.find((k) => k.task === t).ueber).toBe('sammel:lv-6-10');
  });
  it('K2: over 50 cards: sorted FIRST, then cut; the card that waits for Joe is in, the oldest one by change time too is not dropped for it', async () => {
    // the waiting card is the OLDEST changed one: cutting by change time first would have dropped it
    const wartend = karte('wartet auf Joe', 'lv-07', { status: 'aktiv', frage: true, alt: 90 });
    for (let i = 0; i < VERLAUF_KARTEN_MAX; i++)
      karte(`Karte ${i}`, 'lv-07', { status: 'aktiv', stand: `s${i}`, alt: 1 + (i % 7) });
    const a = (await arbeit())!;
    expect(a.karten).toHaveLength(VERLAUF_KARTEN_MAX);
    expect(a.weitere).toBe(1);
    expect(a.karten[0].task).toBe(wartend);
    expect(a.karten[0].ampel.wert).toBe('wartet_joe');
  });
  it('exactly 50 cards: nothing left out; 51: one more is counted', async () => {
    for (let i = 0; i < VERLAUF_KARTEN_MAX; i++) karte(`K${i}`, 'lv-07', { status: 'aktiv' });
    expect(await arbeit()).toMatchObject({ weitere: 0 });
    karte('noch eine', 'lv-07', { status: 'aktiv' });
    expect(await arbeit()).toMatchObject({ weitere: 1 });
  });
  it('the profile still comes whatever happens to the list (a card without any entry is no problem)', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/lv-07' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.key).toBe('lv-07');
  });
});
