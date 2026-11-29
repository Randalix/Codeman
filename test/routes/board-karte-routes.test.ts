/**
 * @fileoverview Board-owned cards over HTTP (Stufe 1): create (idempotent by ntask ns), status
 * (start takes the card), needs, tags, owner, and the ntask-shaped list/show.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { CHIPS } from '../../src/board/board-karte.js';
import { nsHash, toNtask, twDate } from '../../src/board/board-ntask.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const TW1 = '3f2a91c0-1111-4111-8111-000000000001';

describe('board cards (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let store: BoardStore;
  let dir: string;
  let cfg: BoardConfig;
  const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
  const asOwner = { 'x-codeman-parent-session': OWNER };
  const asOther = { 'x-codeman-parent-session': OTHER };

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-karte-r-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: OWNER });
    (ctx.sessions.get(OWNER) as unknown as { name: string }).name = 'welt-w2';
    const o = createMockSession(OTHER) as unknown as { name: string };
    o.name = 'welt-w3';
    ctx.sessions.set(OTHER, o as never);
    store = new BoardStore(dir);
    cfg = {
      projekte: {
        neon: {
          name: 'Neon Getaway',
          abteilungen: ['welt', 'ui'],
          bereiche: [{ key: 'level', name: 'Level' }],
          meilensteine: [{ key: 'lv-06', bereich: 'level', name: 'Level 6' }],
        },
        landingpage: { name: 'Landing Page', tw_projekt: 'landing' },
      },
    } as BoardConfig;
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: [{ uuid: TW1, description: 'Kegel', project: 'neon.welt', tags: ['problem'] }],
        }),
        stderr: '',
      }),
      ttlMs: 0,
    } as never);
    const service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg)
    );
    registerBoardRoutes(app, ctx as never, { store, service });
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string') {
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      }
      done(null, payload);
    });
    installRouteErrorHandler(app);
    await app.ready();
    await service.snapshot();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (url: string, payload: unknown, headers: Record<string, string> = asOwner) =>
    app.inject({ method: 'POST', url, headers, payload: payload as never });
  const neu = async (titel = 'Neue Strecke L6', extra: Record<string, unknown> = {}) => {
    await new Promise((r) => setTimeout(r, 3)); // distinct head times keep the list order fixed
    const r = await post('/api/board/karte', { titel, abt: 'welt', ...extra });
    expect(r.statusCode).toBe(200);
    return r.json().data as { task: string; neu: boolean; ns: string };
  };
  const show = async (task: string) => (await app.inject({ method: 'GET', url: `/api/board/aufgaben/${task}` })).json();

  it('creates a card with head, milestone and needs; the same title again returns it (ns)', async () => {
    const a = await neu('Neue Strecke L6', { meilenstein: 'lv-06', tags: ['agent'], braucht: [TW1] });
    expect(a.neu).toBe(true);
    expect(a.ns).toBe(nsHash('Neue Strecke L6', 'neon.welt'));
    expect(store.projektOf(a.task)).toBe('neon');
    expect(store.read(a.task).map((e) => e.station)).toEqual(['karte', 'meilenstein', 'braucht']);
    const again = await neu('neue strecke l6');
    expect(again).toEqual({ task: a.task, neu: false, ns: a.ns });
    const s = (await show(a.task)).data;
    expect(s).toMatchObject({
      uuid: a.task,
      description: 'Neue Strecke L6',
      project: 'neon.welt',
      status: 'pending',
      board_status: 'neu',
      tags: ['agent'],
      depends: [TW1],
      annotations: [{ description: `ns: ${a.ns}` }],
    });
  });

  it('refuses a bad project, department, milestone, title, unknown needs; a plain API call', async () => {
    expect((await post('/api/board/karte', { titel: 'x', abt: 'welt', projekt: 'gibts' })).statusCode).toBe(400);
    expect((await post('/api/board/karte', { titel: 'x', abt: 'kueche' })).statusCode).toBe(400);
    expect((await post('/api/board/karte', { titel: 'x', abt: 'welt', meilenstein: 'lv-99' })).statusCode).toBe(400);
    expect((await post('/api/board/karte', { titel: '', abt: 'welt' })).statusCode).toBe(400);
    expect((await post('/api/board/karte', { titel: 'x', abt: 'welt', nurLesen: true })).statusCode).toBe(200);
    const unk = await post('/api/board/karte', {
      titel: 'y',
      abt: 'welt',
      braucht: ['9e9e9e9e-1111-4111-8111-000000000009'],
    });
    expect(unk.statusCode).toBe(404);
    expect((await post('/api/board/karte', { titel: 'z', abt: 'welt' }, {})).statusCode).toBe(403);
    // A project without departments takes any key.
    expect((await post('/api/board/karte', { titel: 'Kalender', abt: 'web', projekt: 'landingpage' })).statusCode).toBe(
      200
    );
  });

  it('start takes the card; warten needs a reason; fertig needs chips or a reason; Joe may finish', async () => {
    const { task } = await neu();
    expect((await post(`/api/board/${task}/status`, { wert: 'aktiv' })).statusCode).toBe(200);
    expect((await show(task)).data).toMatchObject({ board_status: 'aktiv', zustaendig: 'welt-w2' });
    expect((await show(task)).data.start).toMatch(/^\d{8}T\d{6}Z$/);
    expect((await post(`/api/board/${task}/status`, { wert: 'aktiv' }, asOther)).statusCode).toBe(200);
    expect((await show(task)).data.zustaendig).toBe('welt-w3');
    expect((await post(`/api/board/${task}/status`, { wert: 'wartet' })).statusCode).toBe(400);
    expect((await post(`/api/board/${task}/status`, { wert: 'wartet', grund: 'Modell fehlt' })).statusCode).toBe(200);
    expect((await show(task)).data).toMatchObject({ board_status: 'wartet', board_grund: 'Modell fehlt' });
    const noChips = await post(`/api/board/${task}/status`, { wert: 'fertig' });
    expect(noChips.statusCode).toBe(400);
    expect(noChips.json().error).toContain('chips');
    expect((await post(`/api/board/${task}/tags`, { add: [...CHIPS] })).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/status`, { wert: 'fertig' })).statusCode).toBe(200);
    expect((await show(task)).data).toMatchObject({ status: 'completed', board_status: 'fertig' });
    const other = await neu('Zweite');
    expect((await post(`/api/board/${other.task}/status`, { wert: 'fertig' }, asUi)).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/status`, { wert: 'kaputt' })).statusCode).toBe(400);
  });

  it('a Taskwarrior card takes no status (409); an unknown card is 404', async () => {
    expect((await post(`/api/board/${TW1}/status`, { wert: 'aktiv' })).statusCode).toBe(409);
    expect((await post('/api/board/9e9e9e9e-1111-4111-8111-000000000009/status', { wert: 'aktiv' })).statusCode).toBe(
      404
    );
  });

  it('braucht: unknown 404, loop 400; tags: fixed tags stay, joe_ok only from the board', async () => {
    const a = await neu('A');
    const b = await neu('B');
    expect((await post(`/api/board/${a.task}/braucht`, { add: [b.task] })).statusCode).toBe(200);
    expect((await post(`/api/board/${b.task}/braucht`, { add: [a.task] })).statusCode).toBe(400);
    expect(
      (await post(`/api/board/${a.task}/braucht`, { add: ['9e9e9e9e-1111-4111-8111-000000000009'] })).statusCode
    ).toBe(404);
    const d = await post(`/api/board/${a.task}/braucht`, { del: [b.task] });
    expect(d.json().data.braucht).toEqual([]);
    expect((await post(`/api/board/${a.task}/tags`, { add: ['agent'] })).statusCode).toBe(200);
    expect((await post(`/api/board/${a.task}/tags`, { del: ['agent'] })).statusCode).toBe(400);
    expect((await post(`/api/board/${a.task}/tags`, { add: ['joe_ok'] })).statusCode).toBe(400);
    expect((await post(`/api/board/${a.task}/tags`, { add: ['joe_ok'] }, asUi)).json().data.tags).toContain('joe_ok');
  });

  it('zustaendig: one live session by its id', async () => {
    const { task } = await neu();
    expect((await post(`/api/board/${task}/zustaendig`, { session: OTHER.slice(0, 8) })).statusCode).toBe(200);
    expect((await show(task)).data).toMatchObject({ zustaendig: 'welt-w3' });
    expect((await show(task)).data.annotations.at(-1).description).toBe(`owner: ${OTHER.slice(0, 8)}`);
    expect((await post(`/api/board/${task}/zustaendig`, { session: 'cccccccc' })).statusCode).toBe(400);
  });

  it('list: ntask filters (abt, status, tag, projekt, limit, offset, seit_tage) and their limits', async () => {
    const a = await neu('A');
    const b = await neu('B', { tags: ['wartet_joe'] });
    await new Promise((r) => setTimeout(r, 3));
    await post('/api/board/karte', { titel: 'C', abt: 'ui' });
    await post(`/api/board/${b.task}/status`, { wert: 'fertig' }, asUi);
    const list = async (q = '') => (await app.inject({ method: 'GET', url: `/api/board/aufgaben${q}` })).json();
    expect((await list()).data.map((t: { description: string }) => t.description)).toEqual(['A', 'B', 'C']);
    expect((await list('?abt=ui')).data).toHaveLength(1);
    expect((await list('?status=pending')).data).toHaveLength(2);
    expect((await list('?status=completed')).data[0].uuid).toBe(b.task);
    expect((await list('?status=neu')).data).toHaveLength(2);
    expect((await list('?tag=wartet_joe')).data[0].uuid).toBe(b.task);
    expect((await list('?seit_tage=1')).data.map((t: { uuid: string }) => t.uuid)).toEqual([b.task]);
    expect((await list('?limit=1&offset=1')).data[0].uuid).toBe(b.task);
    expect((await list('?projekt=landingpage')).data).toEqual([]);
    for (const q of [
      '?limit=201',
      '?limit=0',
      '?offset=-1',
      '?seit_tage=31',
      '?status=x',
      '?projekt=gibts',
      '?tag=B!',
    ]) {
      expect((await app.inject({ method: 'GET', url: `/api/board/aufgaben${q}` })).statusCode).toBe(400);
    }
    // A Taskwarrior card is not in this list (it has no board head yet).
    expect((await list()).data.some((t: { uuid: string }) => t.uuid === TW1)).toBe(false);
    expect((await app.inject({ method: 'GET', url: `/api/board/aufgaben/${TW1}` })).statusCode).toBe(404);
    expect(a.neu).toBe(true);
  });
});

describe('ntask shape', () => {
  it('tags absent when none; the 20 oldest annotations; notes, owner and ns as ntask writes them', () => {
    const T = '7a7a7a7a-1111-4111-8111-000000000007';
    const ts = (n: number) => new Date(Date.UTC(2026, 10, 30, 9, n)).toISOString();
    const entries = [
      {
        v: 1,
        id: 'a',
        ts: ts(0),
        task: T,
        station: 'karte',
        text: 'x',
        refs: [],
        autor: null,
        karte: { titel: 'X', abt: 'welt', art: 'task', ns: 'abcdef12' },
      },
      ...Array.from({ length: 25 }, (_, i) => ({
        v: 1,
        id: `n${i}`,
        ts: ts(i + 1),
        task: T,
        station: i === 0 ? 'befund' : 'notiz',
        text: `Notiz ${i}`,
        refs: [],
        autor: null,
      })),
    ] as never;
    const t = toNtask(T, 'neon', entries)!;
    expect(t).not.toHaveProperty('tags');
    expect(t.annotations).toHaveLength(20);
    expect(t.annotations[0]).toEqual({ entry: twDate(ts(0)), description: 'ns: abcdef12' });
    expect(t.annotations[1].description).toBe('befund: Notiz 0');
    expect(t.annotations[2].description).toBe('Notiz 1');
    expect(t.entry).toBe('20261130T090000Z');
    expect(nsHash('Straße', 'neon.welt')).toBe(nsHash('STRASSE', 'neon.welt'));
  });
});
