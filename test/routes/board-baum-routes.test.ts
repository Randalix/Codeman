/**
 * @fileoverview GET /api/board/projekt/:key/baum (Baum 6a): the tree from points, relations and
 * cards; taken-back relations are gone; the route writes nothing.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'bbbbbbbb-2222-4222-8222-222222222222';
const LEIT = 'cccccccc-3333-4333-8333-333333333333';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'welt-lead' },
        { key: 'autos', name: 'Autos' },
      ],
      meilensteine: [
        { key: 'lv-06', bereich: 'level', name: 'Level 6: Hafen' },
        { key: 'auto-1', bereich: 'autos', name: 'Das erste Auto' },
      ],
      bezugsarten: [{ key: 'spiegelt', name: 'spiegelt' }],
    },
  },
} as BoardConfig;

describe('project tree (route)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let punkte: PunktStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-punkte-'));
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
    punkte = new PunktStore(dir);
    service.msInfo = new MsInfoStore(dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte,
      msInfo: service.msInfo,
      entscheide: new EntscheidStore(dir),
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

  const post = (url: string, headers: Record<string, string>, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/board/projekt/neon${url}`, headers, payload });
  const baum = async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/baum' });
    return { status: r.statusCode, data: (r.json() as { data: any }).data };
  };
  const flat = (k: any): any[] => [k, ...k.kinder.flatMap(flat)];

  it('answers the outline: areas in order, the milestones of board.json, the places area', async () => {
    await post('/punkt', as(KOORD), { key: 'zone-z3', name: 'Z3', art: 'stelle' });
    const { status, data } = await baum();
    expect(status).toBe(200);
    expect(data.projekt).toBe('neon');
    expect(data.wurzeln.map((w: any) => w.id)).toEqual(['bereich:level', 'bereich:autos', 'bereich:stellen']);
    expect(data.wurzeln[0].kinder.map((k: any) => k.id)).toEqual(['punkt:lv-06']);
    expect(data.wurzeln[2].name).toBe('Stellen auf der Karte');
  });

  it('a relation shows at both ends with its kind name; a taken-back one is gone', async () => {
    await post('/punkt', as(KOORD), { key: 'zone-z3', name: 'Z3', art: 'stelle' });
    const r = await post('/beziehung', asUi, { von: 'ms:lv-06', art: 'spiegelt', nach: 'stelle:zone-z3' });
    expect(r.statusCode).toBe(200);
    const id = (r.json() as { data: { beziehung: { id: string } } }).data.beziehung.id;
    let { data } = await baum();
    let nodes = data.wurzeln.flatMap(flat);
    const ms = nodes.find((k: any) => k.id === 'punkt:lv-06');
    const zone = nodes.find((k: any) => k.id === 'punkt:zone-z3');
    expect(ms.bezuege).toEqual([
      expect.objectContaining({
        richtung: 'aus',
        artName: 'spiegelt',
        ziel: 'punkt:zone-z3',
        zielKnoten: 'punkt:zone-z3',
        herkunft: 'joe',
      }),
    ]);
    expect(zone.bezuege).toEqual([
      expect.objectContaining({ richtung: 'ein', ziel: 'punkt:lv-06', zielName: 'Level 6: Hafen' }),
    ]);
    expect(data.summe.bezuege).toBe(1);
    const del = await app.inject({ method: 'DELETE', url: `/api/board/projekt/neon/beziehung/${id}`, headers: asUi });
    expect(del.statusCode).toBe(200);
    ({ data } = await baum());
    nodes = data.wurzeln.flatMap(flat);
    expect(nodes.every((k: any) => k.bezuege.length === 0)).toBe(true);
    expect(data.summe.bezuege).toBe(0);
  });

  it('the Steckbrief knows a milestone only punkte.jsonl has (made with board punkt)', async () => {
    const made = await post('/punkt', as(KOORD), {
      key: 'lv-08',
      name: 'Level 8: Brücke',
      art: 'meilenstein',
      bereich: 'level',
    });
    expect(made.statusCode).toBe(200);
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/lv-08' });
    expect(r.statusCode).toBe(200);
    expect((r.json() as { data: unknown }).data).toMatchObject({
      key: 'lv-08',
      name: 'Level 8: Brücke',
      bereich: 'level',
      status: 'offen',
    });
    // a key that is neither on the map nor a milestone point stays unknown
    await post('/punkt', as(KOORD), { key: 'frei', name: 'Frei', art: 'punkt' });
    expect((await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/frei' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/nix' })).statusCode).toBe(404);
  });

  it('an unknown project is a 404, and reading the tree writes nothing', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/board/projekt/nix/baum' })).statusCode).toBe(404);
    const names = () => readdirSync(dir, { recursive: true }).map(String).sort();
    const before = names();
    await baum();
    expect(names()).toEqual(before);
  });
});
