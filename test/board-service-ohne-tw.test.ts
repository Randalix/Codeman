/**
 * @fileoverview Views without Taskwarrior (Stufe 1, Block 5): with board.json `taskwarrior: "aus"`
 * the list, "Für dich", the Zielkarte and Erledigtes come from the board's own store only; the
 * status lines decide what is finished. Finished cards imported from Taskwarrior show collapsed
 * (a count in the list, rows only when the group is opened).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../src/web/routes/board-routes.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService, istErledigtTw } from '../src/board/board-service.js';
import { TwSource, type BoardConfig, type ExecFn } from '../src/board/tw-source.js';
import { sessionView } from '../src/board/board-wiring.js';
import { loadProjects } from '../src/board/board-projects.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../src/types.js';
import { createMockRouteContext, type MockRouteContext } from './mocks/index.js';

const KOORD = 'cccccccc-3333-4333-8333-333333333333';
const TWU = '3f2a91c0-1111-4111-8111-00000000000a';
const DAY = 86_400_000;

describe('board views without Taskwarrior', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let store: BoardStore;
  let service: BoardService;
  let dir: string;
  let exec: ReturnType<typeof vi.fn>;
  let shift = 0;
  const asKoord = { 'x-codeman-parent-session': KOORD };
  const cfg = {
    taskwarrior: 'aus',
    projekte: {
      neon: {
        name: 'Neon Getaway',
        koordinator: KOORD,
        abteilungen: ['welt', 'ui'],
        bereiche: [{ key: 'level', name: 'Level', abteilungen: ['welt'] }],
        meilensteine: [{ key: 'lv-06', bereich: 'level', name: 'Level 6' }],
      },
      landingpage: { name: 'Landing Page', koordinator: KOORD },
    },
  } as BoardConfig;

  beforeEach(async () => {
    agentInbox.resetForTests();
    shift = 0;
    dir = mkdtempSync(join(tmpdir(), 'board-ohne-tw-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: KOORD });
    (ctx.sessions.get(KOORD) as unknown as { name: string }).name = 'neon-bk';
    store = new BoardStore(dir);
    exec = vi.fn<ExecFn>(async () => ({ code: 0, stdout: '{"ok":true,"ergebnis":[]}', stderr: '' }));
    const tw = new TwSource({ loadConfig: () => cfg, exec: exec as unknown as ExecFn, ttlMs: 0 });
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      () => Date.now() + shift,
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
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const neu = async (titel: string, extra: Record<string, unknown> = {}) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/board/karte',
      headers: asKoord,
      payload: { titel, abt: 'welt', ...extra },
    });
    expect(r.statusCode, r.body).toBe(200);
    return (r.json() as { data: { task: string } }).data.task;
  };
  const status = (task: string, wert: string) =>
    store.append({ task, station: 'status', text: wert, autor: null, status: { wert } } as never);
  const get = async <T>(url: string) => {
    const r = await app.inject({ method: 'GET', url, headers: asKoord });
    expect(r.statusCode, r.body).toBe(200);
    return (r.json() as { data: T }).data;
  };
  /** A finished card the import brought from Taskwarrior (history). */
  const importiert = (task: string, titel: string) => {
    store.append({
      task,
      station: 'karte',
      text: titel,
      autor: null,
      projekt: 'neon',
      karte: { titel, abt: 'welt', art: 'task', tw: task, nurLesen: true },
    } as never);
  };

  it('E1: the list comes from the store only, Taskwarrior is never called', async () => {
    const a = await neu('Kegel versetzen');
    const list = await get<{ tw: { state: string }; cards: { task: string }[] }>('/api/board');
    expect(list.tw.state).toBe('aus');
    expect(list.cards.map((c) => c.task)).toEqual([a]);
    await get('/api/board/projekt/neon/karte');
    await get(`/api/board/${a}`);
    expect(exec).not.toHaveBeenCalled();
    // A typed uuid nobody created opens no card when Taskwarrior is off.
    const r = await service.resolveForWrite('9e9e9e9e-1111-4111-8111-000000000009');
    expect(r).toEqual({ error: 'none' });
    expect(service.twKnown()).toBe(true);
  });

  it('E2: Zielkarte counters and Erledigt (14 days) follow the status lines', async () => {
    const a = await neu('Rampe glätten', { meilenstein: 'lv-06' });
    const b = await neu('Ampel prüfen', { meilenstein: 'lv-06' });
    const c = await neu('Laterne setzen');
    status(a, 'aktiv');
    status(b, 'fertig');
    type Map = {
      erledigt: { state: string; karten: { task: string; end: string | null }[] };
      bereiche: {
        key: string;
        zaehler: { offen: number };
        meilensteine: { key: string; karten: string[]; kartenFertig: number }[];
      }[];
    };
    let map = await get<Map>('/api/board/projekt/neon/karte');
    const lvl = map.bereiche.find((x) => x.key === 'level')!;
    const ms = lvl.meilensteine.find((m) => m.key === 'lv-06')!;
    expect(ms.karten).toEqual([a]);
    expect(ms.kartenFertig).toBe(1);
    expect(lvl.zaehler.offen).toBe(2); // a and c (welt → level), b is finished
    expect(map.erledigt.state).toBe('nur-board');
    expect(map.erledigt.karten.map((k) => k.task)).toEqual([b]);
    expect(map.erledigt.karten[0].end).toBeTruthy();
    // A card set back from fertig is open again.
    status(b, 'aktiv');
    map = await get<Map>('/api/board/projekt/neon/karte');
    expect(map.erledigt.karten).toEqual([]);
    status(b, 'fertig');
    // 15 days later it has left the 14-day window; the milestone still counts it.
    shift = 15 * DAY;
    map = await get<Map>('/api/board/projekt/neon/karte?tage=14');
    expect(map.erledigt.karten).toEqual([]);
    expect(map.bereiche[0].meilensteine[0].kartenFertig).toBe(1);
    void c;
  });

  it('E3: the list carries every project (Für dich shows them together, the choice filters)', async () => {
    const a = await neu('Kegel versetzen');
    const r = await app.inject({
      method: 'POST',
      url: '/api/board/karte',
      headers: asKoord,
      payload: { titel: 'Hero-Text', abt: 'web', projekt: 'landingpage' },
    });
    expect(r.statusCode, r.body).toBe(200);
    const b = (r.json() as { data: { task: string } }).data.task;
    const list = await get<{ cards: { task: string; projekt: string }[] }>('/api/board');
    expect(list.cards.map((c) => [c.task, c.projekt]).sort()).toEqual(
      [
        [a, 'neon'],
        [b, 'landingpage'],
      ].sort()
    );
  });

  it('E4: finished imported Taskwarrior cards are only counted in the list, rows load when opened', async () => {
    const a = await neu('Kegel versetzen');
    importiert(TWU, 'Alte Brücke');
    const list = await get<{ cards: { task: string }[]; erledigtTw: Record<string, number> }>('/api/board');
    expect(list.cards.map((c) => c.task)).toEqual([a]);
    expect(list.erledigtTw).toEqual({ neon: 1 });
    const rows = await get<{ gesamt: number; zeilen: { task: string; title: string; fertig: string | null }[] }>(
      '/api/board/projekt/neon/erledigt-tw'
    );
    expect(rows.gesamt).toBe(1);
    expect(rows.zeilen[0]).toMatchObject({ task: TWU, title: 'Alte Brücke' });
    expect(rows.zeilen[0].fertig).toBeTruthy();
    // Opening one still shows its whole card.
    const d = await get<{ card: { task: string } }>(`/api/board/${TWU}`);
    expect(istErledigtTw(d.card as never)).toBe(true);
    // Unknown project → 404.
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/xx/erledigt-tw', headers: asKoord });
    expect(r.statusCode).toBe(404);
    expect(exec).not.toHaveBeenCalled();
  });
});
