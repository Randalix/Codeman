/**
 * @fileoverview Problem board routes (src/web/routes/board-routes.ts) via app.inject().
 *
 * Pins who may write what: entries only from a resolved session and only agent stations;
 * clicks never from a session, with origin (browser UI vs API), user agent and IP recorded;
 * rework posts to the owner's mailbox; a second approval is refused.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardRateLimiter, BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';

interface Harness {
  app: FastifyInstance;
  ctx: MockRouteContext;
  store: BoardStore;
  dir: string;
  nudges: string[];
}

async function createHarness(limiter?: BoardRateLimiter): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'board-routes-'));
  const app = Fastify({ logger: false });
  const ctx = createMockRouteContext({ sessionId: AGENT });
  const s = ctx.sessions.get(AGENT) as unknown as { name: string };
  s.name = 'welt-w2';
  const store = new BoardStore(dir);
  const tw = new TwSource({
    loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
    exec: async () => ({
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        ergebnis: [{ uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' }],
      }),
      stderr: '',
    }),
  });
  const service = new BoardService(store, tw, () => [...ctx.sessions.values()].map((x) => sessionView(x as never)));
  const nudges: string[] = [];
  registerBoardRoutes(app, ctx as never, {
    store,
    service,
    limiter,
    nudger: { schedule: (id: string) => void nudges.push(id) } as never,
    koordinator: () => ({ id: KOORD, name: 'gf', status: 'idle', suspended: false }),
  });
  app.addHook('preSerialization', (req, reply, payload: unknown, done) => {
    const p = payload as { success?: unknown; errorCode?: unknown } | null;
    if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string') {
      reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
    }
    done(null, payload);
  });
  installRouteErrorHandler(app);
  await app.ready();
  return { app, ctx, store, dir, nudges };
}

const asAgent = { 'x-codeman-parent-session': AGENT };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

describe('board routes', () => {
  let h: Harness;
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });

  const entry = (station: string, text: string, refs?: unknown[], task = '3f2a') =>
    h.app.inject({
      method: 'POST',
      url: `/api/board/${task}/eintrag`,
      headers: asAgent,
      payload: { station, text, refs },
    });
  const fill = async () => {
    await entry('ursache', 'U');
    await entry('befund', 'B');
    await entry('fix', 'F', [{ art: 'commit', sha: '9e1f2a7' }]);
    await entry('beleg', 'E', [{ art: 'datei', host: 'albus', pfad: '/x/a.mp4' }]);
  };

  it('lists cards and shows one by prefix', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/board' });
    expect(list.json().data.cards[0]).toMatchObject({ task: T1, abt: 'welt', owner: { name: 'welt-w2' } });
    const one = await h.app.inject({ method: 'GET', url: '/api/board/3f2a' });
    expect(one.json().data.card.task).toBe(T1);
    expect((await h.app.inject({ method: 'GET', url: '/api/board/abcd' })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: '/api/board/zz' })).statusCode).toBe(400);
  });

  it('entry: needs a session, takes only agent stations, author comes from the session', async () => {
    const anon = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/eintrag',
      payload: { station: 'fix', text: 'x' },
    });
    expect(anon.statusCode).toBe(403);
    expect((await entry('abnahme', 'ich nehme ab')).statusCode).toBe(400);
    expect((await entry('nachbessern', 'x')).statusCode).toBe(400);
    const ok = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/eintrag',
      headers: asAgent,
      payload: { station: 'ursache', text: 'Zwei Decals', autor: { name: 'Joe' } },
    });
    expect(ok.json().data).toMatchObject({ nr: 1, task: T1, station: 'ursache' });
    expect(h.store.read(T1)[0].autor).toMatchObject({ session: AGENT, name: 'welt-w2' });
    expect(h.ctx.broadcast).toHaveBeenCalledWith('board:updated', { task: T1 });
  });

  it('entry: a full unknown uuid opens a protocol-only problem, a prefix does not', async () => {
    expect((await entry('ursache', 'neu', undefined, T2)).statusCode).toBe(200);
    expect((await entry('ursache', 'neu', undefined, 'abcd1234')).statusCode).toBe(404);
  });

  it('click: refused from an agent session', async () => {
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asAgent,
      payload: { art: 'abnahme', ort: 'x' },
    });
    expect(r.statusCode).toBe(403);
    expect(h.store.read(T1).some((e) => e.station === 'abnahme')).toBe(false);
  });

  it('click: approval records origin, UA and IP; a second approval is 409', async () => {
    await fill();
    const beleg = h.store
      .read(T1)
      .filter((e) => e.station === 'beleg')
      .at(-1)!.id;
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', ort: 'Board (Kopfzeile)', beleg },
    });
    expect(r.json().data).toMatchObject({ art: 'abnahme', quelle: 'browser-ui', category: 'ok' });
    const e = h.store.read(T1).at(-1)!;
    expect(e).toMatchObject({ station: 'abnahme', autor: null, ort: 'Board (Kopfzeile)' });
    expect(e.text).toMatch(/keine Freigabe für Merge\/Deploy\/Löschen/);
    expect(e.klick).toMatchObject({ quelle: 'browser-ui', ua: 'TestBrowser/1' });
    expect(typeof e.klick?.ip).toBe('string');
    const again = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme' },
    });
    expect(again.statusCode).toBe(409);
  });

  it('click: an approval names the beleg it saw; a beleg that arrived since is 409, the record keeps the id', async () => {
    await fill();
    const seen = h.store
      .read(T1)
      .filter((e) => e.station === 'beleg')
      .at(-1)!.id;
    await entry('beleg', 'E neu', [{ art: 'datei', host: 'albus', pfad: '/x/c.mp4' }]);
    const stale = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', beleg: seen },
    });
    expect(stale.statusCode).toBe(409);
    const latest = h.store.read(T1).at(-1)!.id;
    const ok = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', beleg: latest },
    });
    expect(ok.statusCode).toBe(200);
    expect(h.store.read(T1).at(-1)).toMatchObject({ station: 'abnahme', beleg: latest });
    // A beleg after the approval: the decision is open again.
    await entry('beleg', 'E danach', [{ art: 'datei', host: 'albus', pfad: '/x/d.mp4' }]);
    const card = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.card;
    expect(card).toMatchObject({ category: 'wait', neuSeitAbnahme: true });
  });

  it('click: without the UI marker, or cross-site, the origin is "api"', async () => {
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'cross-site' },
      payload: { art: 'nachbessern', text: 'nochmal' },
    });
    expect(r.json().data.quelle).toBe('api');
    // A new round of evidence opens the next decision.
    await entry('fix', 'F2', [{ art: 'commit', sha: 'a1b2c3d' }]);
    await entry('beleg', 'E2', [{ art: 'datei', host: 'albus', pfad: '/x/b.mp4' }]);
    const r2 = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      payload: { art: 'nachbessern', text: 'nochmal' },
    });
    expect(r2.json().data.quelle).toBe('api');
  });

  it('click: rework needs a reason and posts it to the owner mailbox, marked as board click', async () => {
    await fill();
    const no = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern' },
    });
    expect(no.statusCode).toBe(400);
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'bei 0:13 sichtbar', ort: 'Board (am Beleg)' },
    });
    expect(r.json().data).toMatchObject({ category: 'run', posted: { to: AGENT, ok: true } });
    const text = agentInbox
      .unseen(AGENT)
      .map((m) => m.text)
      .join('\n');
    expect(text).toMatch(/^\[Board-Klick\] Nachbessern für Task 3f2a91c0/m);
    expect(text).toMatch(/bei 0:13 sichtbar/);
    expect(h.nudges).toEqual([AGENT]);
  });

  it('click: rework copies the coordinator when the owner sleeps; the card shows the open rework', async () => {
    await fill();
    (h.ctx.sessions.get(AGENT) as unknown as { suspendedAt?: number }).suspendedAt = Date.now();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'bei 0:13 sichtbar' },
    });
    expect(r.json().data).toMatchObject({ posted: { to: AGENT, ok: true }, cc: { to: KOORD, ok: true } });
    const copy = agentInbox
      .unseen(KOORD)
      .map((m) => m.text)
      .join('\n');
    expect(copy).toMatch(/^\[Board-Klick\] Nachbessern/);
    expect(copy).toMatch(/cc Koordinator: Owner welt-w2 schläft/);
    const card = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.card;
    expect(card).toMatchObject({ reworkOpen: true, owner: { session: { status: 'sleep' } } });
  });

  it('click: an awake owner gets the rework alone', async () => {
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'x' },
    });
    expect(r.json().data.cc).toBeNull();
    expect(agentInbox.unseen(KOORD)).toHaveLength(0);
  });

  it('click: refused for any session header, even one that does not resolve', async () => {
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: { ...asUi, 'x-codeman-parent-session': 'deadbeef-gone' },
      payload: { art: 'abnahme' },
    });
    expect(r.statusCode).toBe(403);
  });

  it('click: nothing to decide without complete evidence, and no repeated rework', async () => {
    await entry('ursache', 'U');
    const early = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme' },
    });
    expect(early.statusCode).toBe(409);
    await entry('befund', 'B');
    await entry('fix', 'F', [{ art: 'commit', sha: '9e1f2a7' }]);
    await entry('beleg', 'E', [{ art: 'datei', host: 'albus', pfad: '/x/a.mp4' }]);
    const back = {
      method: 'POST' as const,
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'x' },
    };
    expect((await h.app.inject(back)).statusCode).toBe(200);
    expect((await h.app.inject(back)).statusCode).toBe(409);
  });

  it('click: two racing approvals land once', async () => {
    await fill();
    const beleg = h.store
      .read(T1)
      .filter((e) => e.station === 'beleg')
      .at(-1)!.id;
    const req = {
      method: 'POST' as const,
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', beleg },
    };
    // Without the beleg it saw, an approval is refused once a beleg exists.
    const blind = await h.app.inject({ ...req, payload: { art: 'abnahme' } });
    expect(blind.statusCode).toBe(409);
    const codes = (await Promise.all([h.app.inject(req), h.app.inject(req)])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    expect(h.store.read(T1).filter((e) => e.station === 'abnahme')).toHaveLength(1);
  });

  it('click: rate limited in the browser pot, separate from agent entries', async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
    const keys: string[] = [];
    const limiter = { take: (k: string) => (keys.push(k), k !== 'browser') } as unknown as BoardRateLimiter;
    h = await createHarness(limiter);
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme' },
    });
    expect(r.statusCode).toBe(429);
    expect(new Set(keys)).toEqual(new Set([AGENT, 'browser']));
    expect(h.store.read(T1).some((e) => e.station === 'abnahme')).toBe(false);
  });
});
