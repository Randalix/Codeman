/**
 * @fileoverview Projects on the Plan Board: config (new and old format), one project per card,
 * coordinators never crossing projects (assignment, copy, annotations).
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
import { loadProjects, projectOfTw } from '../../src/board/board-projects.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const NEONK = 'dddddddd-4444-4444-8444-444444444444';
const LPK = 'eeeeeeee-5555-4555-8555-555555555555';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T4 = '4e4e4e4e-1111-4111-8111-000000000004';
const T5 = '5d5d5d5d-1111-4111-8111-000000000005';
const T6 = '6c6c6c6c-1111-4111-8111-000000000006';
const T7 = '7b7b7b7b-1111-4111-8111-000000000007';

describe('loadProjects', () => {
  it('reads the old single format as project neon', () => {
    const ps = loadProjects({ koordinator: 'koord', gf: 'gf-x' });
    expect(ps.standard).toBe('neon');
    expect(ps.list).toHaveLength(1);
    expect(ps.list[0]).toMatchObject({
      key: 'neon',
      name: 'Neon Getaway',
      koordinator: 'koord',
      gf: 'gf-x',
      twProjekt: 'neon',
    });
    expect(loadProjects(null).list[0]).toMatchObject({ key: 'neon', koordinator: null });
  });

  it('koordinator as a list (Joe 30.11.): the first gets the mail, all have the rights; a string still reads', () => {
    const ps = loadProjects({ projekte: { neon: { koordinator: ['gf-x', ' ', 'bk', 'gf-x', 7] } } } as BoardConfig);
    expect(ps.list[0]).toMatchObject({ koordinator: 'gf-x', koordinatoren: ['gf-x', 'bk'] });
    expect(loadProjects({ projekte: { neon: { koordinator: 'gf-x' } } }).list[0].koordinatoren).toEqual(['gf-x']);
    expect(loadProjects({ projekte: { neon: { koordinator: [] } } }).list[0]).toMatchObject({
      koordinator: null,
      koordinatoren: [],
    });
    expect(loadProjects({ koordinator: ['a', 'b'] }).list[0].koordinatoren).toEqual(['a', 'b']);
  });

  it('reads projects; standard falls back to the first; the longest Taskwarrior prefix wins', () => {
    const cfg: BoardConfig = {
      projekte: {
        neon: { name: 'Neon Getaway', koordinator: NEONK },
        landingpage: { name: 'Landing Page', koordinator: LPK, tw_projekt: null },
        art: { tw_projekt: 'neon.art' },
        'Böse Taste': { name: 'nie' },
      },
      standard: 'gibtsnicht',
    };
    const ps = loadProjects(cfg);
    expect(ps.list.map((p) => p.key)).toEqual(['neon', 'landingpage', 'art']);
    expect(ps.standard).toBe('neon');
    expect(ps.list[0]).toMatchObject({ twProjekt: 'neon', abteilungen: expect.arrayContaining(['welt']) });
    expect(ps.list[1]).toMatchObject({ twProjekt: null, ordner: [], abteilungen: [] });
    expect(projectOfTw(ps, 'neon.welt')).toEqual({ key: 'neon', unklar: false, abt: 'welt' });
    expect(projectOfTw(ps, 'neon.art.tunnel')).toEqual({ key: 'art', unklar: false, abt: 'tunnel' });
    expect(projectOfTw(ps, 'neonx.welt')).toEqual({ key: 'neon', unklar: true, abt: 'neonx.welt' });
    expect(projectOfTw(ps, undefined)).toEqual({ key: 'neon', unklar: true, abt: null });
    expect(loadProjects({ ...cfg, standard: 'landingpage' }).standard).toBe('landingpage');
  });
});

describe('board projects (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let store: BoardStore;
  let dir: string;
  let cfg: BoardConfig;
  let nudges: string[];
  let service: BoardService;
  const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-proj-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: OWNER });
    (ctx.sessions.get(OWNER) as unknown as { name: string }).name = 'welt-w2';
    for (const [id, name] of [
      [NEONK, 'neon-koord'],
      [LPK, 'lp-koord'],
    ]) {
      const s = createMockSession(id) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    store = new BoardStore(dir);
    cfg = {
      projekte: {
        neon: { name: 'Neon Getaway', koordinator: NEONK },
        landingpage: { name: 'Landing Page', tw_projekt: 'landing' },
      },
    };
    const tasks = [
      { uuid: T1, description: 'Kegel', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
      { uuid: T4, description: 'Kalender', project: 'landing.web', tags: ['problem'], owner: 'weg-w9' },
      { uuid: T5, description: 'Privat', project: 'privat', tags: ['problem'], owner: 'welt-w2' },
      { uuid: T6, description: 'Herrenlos', project: 'privat', tags: ['problem'], owner: 'weg-w9' },
      { uuid: T7, description: 'Nur neon', project: 'neon', tags: ['problem'] },
    ];
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: tasks }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg)
    );
    nudges = [];
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      nudger: { schedule: (to: string) => void nudges.push(to) } as never,
      koordinator: (p?: string | null) => service.koordinatorOf(p),
      gf: (p?: string | null) => service.gfOf(p),
    });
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

  const draft = (payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/board/entwurf', headers: asUi, payload });
  const list = async () => (await app.inject({ method: 'GET', url: '/api/board' })).json().data;

  it('every card has one project; plans carry theirs; unknown projects are refused', async () => {
    const lp = (await draft({ titel: 'Kalender-Widget', projekt: 'landingpage' })).json().data.task as string;
    const std = (await draft({ titel: 'Ohne Wahl' })).json().data.task as string;
    expect((await draft({ titel: 'x', projekt: 'gibtsnicht' })).statusCode).toBe(400);
    const d = await list();
    const by = (t: string) => d.cards.find((c: { task: string }) => c.task === t);
    expect(by(T1)).toMatchObject({ projekt: 'neon', abt: 'welt', projektUnklar: false });
    expect(by(T4)).toMatchObject({ projekt: 'landingpage', abt: 'web', projektUnklar: false });
    expect(by(T5)).toMatchObject({ projekt: 'neon', projektUnklar: true });
    expect(by(lp)).toMatchObject({ projekt: 'landingpage' });
    // Stored explicitly: a later change of the standard does not move it.
    expect(store.read(std)[0].plan?.projekt).toBe('neon');
    expect(d.standard).toBe('neon');
    expect(d.projekte).toEqual([
      expect.objectContaining({
        key: 'neon',
        name: 'Neon Getaway',
        koordinator: 'neon-koord',
        koordinatorId: NEONK,
        koordinatorEingetragen: true,
      }),
      expect.objectContaining({
        key: 'landingpage',
        name: 'Landing Page',
        koordinator: null,
        koordinatorEingetragen: false,
      }),
    ]);
    // An edit without a project keeps it.
    await app.inject({
      method: 'POST',
      url: `/api/board/${lp}/entwurf`,
      headers: asUi,
      payload: { titel: 'Kalender' },
    });
    expect((await list()).cards.find((c: { task: string }) => c.task === lp).projekt).toBe('landingpage'); // Its project removed from board.json: shown in the standard project, marked unclear.
    // (With a single project left nothing is unclear: a third one keeps it a multi-project board.)
    cfg.projekte!.shop = { name: 'Shop' };
    delete cfg.projekte!.landingpage;
    expect((await list()).cards.find((c: { task: string }) => c.task === lp)).toMatchObject({
      projekt: 'neon',
      projektUnklar: true,
    });
  });

  it("assignment: the project's own coordinator, never another project's; the copy stays inside", async () => {
    const lp = (await draft({ titel: 'Kalender-Widget', projekt: 'landingpage' })).json().data.task as string;
    // Landing Page has no coordinator yet: no default recipient, and Neon's is never used.
    const none = await app.inject({ method: 'POST', url: `/api/board/${lp}/zuweisen`, headers: asUi, payload: {} });
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toMatch(/landingpage has no coordinator/);
    // Assigned by hand: no copy (no coordinator in that project) — Neon's coordinator gets nothing.
    const byHand = await app.inject({
      method: 'POST',
      url: `/api/board/${lp}/zuweisen`,
      headers: asUi,
      payload: { an: OWNER },
    });
    expect(byHand.json().data).toMatchObject({ an: { session: OWNER }, cc: null });
    expect(agentInbox.unseen(NEONK)).toHaveLength(0);
    // With a coordinator: it is the default, and a Neon plan copies only Neon's.
    (cfg.projekte!.landingpage as Record<string, unknown>).koordinator = LPK;
    const lp2 = (await draft({ titel: 'Footer', projekt: 'landingpage' })).json().data.task as string;
    const def = await app.inject({ method: 'POST', url: `/api/board/${lp2}/zuweisen`, headers: asUi, payload: {} });
    expect(def.json().data).toMatchObject({ an: { session: LPK }, cc: null });
    const neon = (await draft({ titel: 'Tunnel', projekt: 'neon' })).json().data.task as string;
    const n = await app.inject({
      method: 'POST',
      url: `/api/board/${neon}/zuweisen`,
      headers: asUi,
      payload: { an: OWNER },
    });
    expect(n.json().data.cc).toMatchObject({ ok: true });
    expect(agentInbox.unseen(NEONK)).toHaveLength(1);
    expect(agentInbox.unseen(LPK)).toHaveLength(1); // only its own assignment
  });

  it("annotations fall back to the card's project coordinator only; the accept check names the TW project", async () => {
    // T4 (Landing Page) has an owner without a session and no coordinator: nobody, not Neon's.
    const c1 = await app.inject({
      method: 'POST',
      url: `/api/board/${T4}/kommentar`,
      headers: asUi,
      payload: { text: 'Wer?' },
    });
    expect(c1.json().data).toMatchObject({
      an: null,
      hinweis: 'weg-w9 hat keine Session, kein Koordinator eingetragen',
    });
    (cfg.projekte!.landingpage as Record<string, unknown>).koordinator = LPK;
    const c2 = await app.inject({
      method: 'POST',
      url: `/api/board/${T4}/kommentar`,
      headers: asUi,
      payload: { text: 'Jetzt?' },
    });
    expect(c2.json().data).toMatchObject({ an: 'lp-koord' });
    // The dry accept tells the CLI which Taskwarrior project the card's project writes.
    const lp = (await draft({ titel: 'Kalender-Widget', projekt: 'landingpage' })).json().data.task as string;
    await app.inject({ method: 'POST', url: `/api/board/${lp}/zuweisen`, headers: asUi, payload: { an: OWNER } });
    const dry = await app.inject({
      method: 'POST',
      url: `/api/board/${lp}/annahme`,
      headers: { 'x-codeman-parent-session': OWNER },
      payload: { pruefen: true },
    });
    expect(dry.json().data).toMatchObject({ projekt: 'landingpage', twProjekt: 'landing' });
  });

  it("an unclear card never reaches the standard project's coordinator", async () => {
    // T6: no configured project claims `privat`, its owner has no session → nobody, not Neon's.
    const c = await app.inject({
      method: 'POST',
      url: `/api/board/${T6}/kommentar`,
      headers: asUi,
      payload: { text: 'Wer?' },
    });
    expect(c.json().data).toMatchObject({ an: null });
    expect(agentInbox.unseen(NEONK)).toHaveLength(0);
    // A plan whose project was removed: no default recipient, Neon's coordinator not used.
    (cfg.projekte!.landingpage as Record<string, unknown>).koordinator = LPK;
    const lp = (await draft({ titel: 'Kalender-Widget', projekt: 'landingpage' })).json().data.task as string;
    cfg.projekte!.shop = { name: 'Shop' };
    delete cfg.projekte!.landingpage;
    const none = await app.inject({ method: 'POST', url: `/api/board/${lp}/zuweisen`, headers: asUi, payload: {} });
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toMatch(/project unclear/);
    expect(agentInbox.unseen(NEONK)).toHaveLength(0);
    // Unknown or missing keys have no coordinator (no fallback to the standard project).
    expect(service.koordinatorOf('landingpage')).toBeNull();
    expect(service.koordinatorOf(null)).toBeNull();
    expect(service.gfOf('gibtsnicht')).toBeNull();
    expect(service.koordinatorOf('neon')).toMatchObject({ id: NEONK });
  });

  it('a second coordinator (list): both have the rights, the first one stays the coordinator for mail', () => {
    (cfg.projekte!.neon as Record<string, unknown>).koordinator = [NEONK, LPK];
    expect(service.koordinatorOf('neon')).toMatchObject({ id: NEONK });
    expect(service.koordinatorenOf('neon').map((s) => s.id)).toEqual([NEONK, LPK]);
    expect(service.istKoordinator('neon', LPK)).toBe(true);
    expect(service.istKoordinator('neon', NEONK)).toBe(true);
    expect(service.istKoordinator('landingpage', NEONK)).toBe(false);
    expect(service.istKoordinator('neon', null)).toBe(false);
    expect(service.istKoordinator('gibtsnicht', LPK)).toBe(false);
  });

  it('the old single format looks exactly as before: nothing unclear, departments as before', async () => {
    cfg = { koordinator: NEONK } as BoardConfig;
    const d = await list();
    const by = (t: string) => d.cards.find((c: { task: string }) => c.task === t);
    expect(by(T1)).toMatchObject({ projekt: 'neon', abt: 'welt', projektUnklar: false });
    expect(by(T5)).toMatchObject({ projekt: 'neon', abt: 'privat', projektUnklar: false });
    expect(by(T7)).toMatchObject({ projekt: 'neon', abt: 'neon', projektUnklar: false });
    // Routing as before: the one coordinator gets the comment on a session-less owner's card.
    const c = await app.inject({
      method: 'POST',
      url: `/api/board/${T6}/kommentar`,
      headers: asUi,
      payload: { text: 'Wer?' },
    });
    expect(c.json().data).toMatchObject({ an: 'neon-koord' });
  });

  it('a new-format board with one project still marks foreign tasks unclear and keeps them from its coordinator', async () => {
    cfg = { projekte: { neon: { name: 'Neon Getaway', koordinator: NEONK } } };
    const d = await list();
    const by = (t: string) => d.cards.find((c: { task: string }) => c.task === t);
    expect(by(T1)).toMatchObject({ projekt: 'neon', abt: 'welt', projektUnklar: false });
    expect(by(T7)).toMatchObject({ projekt: 'neon', abt: null, projektUnklar: false });
    expect(by(T6)).toMatchObject({ projekt: 'neon', projektUnklar: true });
    const c = await app.inject({
      method: 'POST',
      url: `/api/board/${T6}/kommentar`,
      headers: asUi,
      payload: { text: 'Wer?' },
    });
    expect(c.json().data).toMatchObject({ an: null });
    expect(agentInbox.unseen(NEONK)).toHaveLength(0);
  });

  it("the accept check names no project for an unclear plan (never the standard one's)", async () => {
    const lp = (await draft({ titel: 'Kalender-Widget', projekt: 'landingpage' })).json().data.task as string;
    await app.inject({ method: 'POST', url: `/api/board/${lp}/zuweisen`, headers: asUi, payload: { an: OWNER } });
    cfg.projekte!.shop = { name: 'Shop' };
    delete cfg.projekte!.landingpage;
    const dry = await app.inject({
      method: 'POST',
      url: `/api/board/${lp}/annahme`,
      headers: { 'x-codeman-parent-session': OWNER },
      payload: { pruefen: true },
    });
    expect(dry.json().data).toMatchObject({ projekt: null, projektUnklar: true, twProjekt: null });
  });

  it('moves a card between project folders: board UI or the coordinator, never another session', async () => {
    const move = (task: string, nach: string, headers: Record<string, string>) =>
      app.inject({ method: 'POST', url: `/api/board/${task}/projekt`, headers, payload: { nach } });
    const asNeonK = { 'x-codeman-parent-session': NEONK };
    expect((await move(T1, 'gibtsnicht', asUi)).statusCode).toBe(400);
    // A plain API call (no session, no board marker) and a non-coordinator session are refused.
    expect((await move(T1, 'landingpage', {})).statusCode).toBe(403);
    expect((await move(T1, 'landingpage', { 'x-codeman-parent-session': OWNER })).statusCode).toBe(403);
    // landingpage has no coordinator: neon's may not push a card there.
    expect((await move(T1, 'landingpage', asNeonK)).statusCode).toBe(403);
    expect(store.projektOf(T1)).toBeNull();

    // Joe in the board: a card without protocol gets the move as its first line, in the target.
    const ui = await move(T1, 'landingpage', asUi);
    expect(ui.statusCode).toBe(200);
    expect(ui.json().data).toEqual({ task: T1, von: 'neon', nach: 'landingpage', geaendert: true });
    expect(store.projektOf(T1)).toBe('landingpage');
    expect(service.cardNow(T1)?.card).toMatchObject({ projekt: 'landingpage', projektUnklar: false });
    expect((await move(T1, 'landingpage', asUi)).json().data.geaendert).toBe(false);

    // The target's coordinator brings it back; protocol and folder move.
    const back = await move(T1, 'neon', asNeonK);
    expect(back.json().data).toMatchObject({ von: 'landingpage', nach: 'neon', geaendert: true });
    expect(store.projektOf(T1)).toBe('neon');
    expect(store.read(T1).filter((e) => e.station === 'projekt')).toHaveLength(2);
    expect(store.read(T1)[1].autor?.name).toBe('neon-koord');

    // _ohne: the coordinator of the current project may park it there; it shows as unclear.
    expect((await move(T7, '_ohne', asNeonK)).statusCode).toBe(200);
    expect(store.projektOf(T7)).toBe('_ohne');
    expect(service.cardNow(T7)?.card.projektUnklar).toBe(true);
  });

  it('a card the board owns (head, no Taskwarrior) shows its title, department, folder project and state', async () => {
    const T8 = '8a8a8a8a-1111-4111-8111-000000000008';
    store.append({
      task: T8,
      station: 'karte',
      text: 'neu',
      autor: { session: OWNER, name: 'welt-w2' },
      projekt: 'landingpage',
      karte: { titel: 'Kalender-Widget', abt: 'web', art: 'task' },
    });
    store.append({ task: T8, station: 'status', text: 'aktiv', autor: null, status: { wert: 'aktiv' } });
    const c = service.cardNow(T8)?.card;
    expect(c).toMatchObject({
      title: 'Kalender-Widget',
      abt: 'web',
      projekt: 'landingpage',
      projektUnklar: false,
      twMissing: true,
      karte: { status: 'aktiv', kopf: { art: 'task' } },
    });
    // A Taskwarrior card has no state of its own yet.
    expect(service.cardNow(T1)?.card.karte).toBeNull();
  });
});
