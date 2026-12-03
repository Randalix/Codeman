/**
 * @fileoverview `GET /api/board/:task` carries `leitung` (C-1b, K4): the area's lead and the department's lead, each only when it is
 * one running session (a missing one is left out, nothing is guessed); the same session as both shows once.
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
      abteilungen: ['welt', 'gameplay', 'grafik'],
      abteilungs_leitung: { grafik: 'welt-w2', gameplay: 'gibt-es-nicht' },
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'gameplay-w1', abteilungen: ['gameplay'] },
        { key: 'sonst', name: 'Sonst', leitung: 'welt-w2', abteilungen: ['welt'] },
      ],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'lv-08', bereich: 'level', name: 'Level 8' },
        { key: 'st-x', bereich: 'sonst', name: 'Typ X' },
      ],
    },
  },
} as unknown as BoardConfig;

describe('leitung in the card GET', () => {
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

  const karte = (abt: string) => {
    const task = randomUUID();
    store.append({
      task,
      station: 'karte',
      text: 'T',
      autor: A,
      projekt: 'neon',
      karte: { titel: 'T', abt, art: 'task' },
    } as never);
    return task;
  };
  const leitung = async (task: string) => {
    const r = await app.inject({ method: 'GET', url: `/api/board/${task}` });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.leitung;
  };
  it('the area lead runs: it is named as the area lead', async () => {
    expect(await leitung(karte('welt'))).toEqual([{ name: 'welt-w2', art: 'bereich' }]);
  });
  it('the area lead is not running and nobody leads the department: an empty list', async () => {
    expect(await leitung(karte('gameplay'))).toEqual([]);
  });
  it('a department lead of a card without an area is named as such', async () => {
    expect(await leitung(karte('grafik'))).toEqual([{ name: 'welt-w2', art: 'abteilung' }]);
  });
});
