/**
 * @fileoverview The department lead of board.json (`abteilungs_leitung`) over HTTP: it may move (owner, department),
 * assign, delete and set the milestone of the cards of ITS department, the same rule as an area's lead (one service rule);
 * the locks stay (Joe's word, a request waiting for Joe: 409); a lead of another department, no entry, or a lead that
 * does not run get what they get today; the area route keeps working. And the copy of a changed decision goes, for a card
 * WITHOUT an area, to the department lead; a card WITH an area keeps its area's lead (also when that lead is missing).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const GPL = '0aa31b5f-2222-4222-8222-222222222222'; // gameplay-leitung (Huff): the department lead
const WL = 'cccccccc-3333-4333-8333-333333333333'; // welt-chef: lead of an AREA that holds welt
const FREMD = 'dddddddd-4444-4444-8444-444444444444'; // ui-leitung: lead of the department ui
const NEUER = 'eeeeeeee-5555-4555-8555-555555555555'; // gameplay-w5: gets cards assigned
const GFS = 'ffffffff-6666-4666-8666-666666666666'; // the GF
const GPCHEF = '99999999-7777-4777-8777-777777777777'; // lead of an area that holds gameplay (case with an area)
const asOwner = { 'x-codeman-parent-session': OWNER };
const asGpl = { 'x-codeman-parent-session': GPL };
const asWl = { 'x-codeman-parent-session': WL };
const asFremd = { 'x-codeman-parent-session': FREMD };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

interface Opt {
  abtLeitung?: Record<string, string> | undefined;
  /** An area that holds gameplay, with this lead ('' = the area names no lead). */
  gpBereich?: string;
}
const config = (o: Opt): BoardConfig =>
  ({
    projekte: {
      neon: {
        name: 'Neon Getaway',
        gf: 'gf-bk',
        koordinator: 'gf-bk',
        abteilungen: ['welt', 'gameplay', 'ui'],
        ...(o.abtLeitung ? { abteilungs_leitung: o.abtLeitung } : {}),
        bereiche: [
          { key: 'level', name: 'Level', abteilungen: ['welt'], leitung: 'welt-chef' },
          ...(o.gpBereich !== undefined
            ? [
                {
                  key: 'gp-bereich',
                  name: 'Gameplay-Bereich',
                  abteilungen: ['gameplay'],
                  ...(o.gpBereich ? { leitung: o.gpBereich } : {}),
                },
              ]
            : []),
        ],
        meilensteine: [{ key: 'lv-06', bereich: 'level', name: 'Level 6' }],
      },
    },
  }) as never;

describe('abteilungs_leitung (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let store: BoardStore;
  let dir: string;

  const boot = async (o: Opt) => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-abt-routes-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: OWNER });
    (ctx.sessions.get(OWNER) as unknown as { name: string }).name = 'welt-w2';
    for (const [id, name] of [
      [GPL, 'gameplay-leitung (Huff)'],
      [WL, 'welt-chef'],
      [FREMD, 'ui-leitung'],
      [NEUER, 'gameplay-w5'],
      [GFS, 'gf-bk'],
      [GPCHEF, 'gp-bereichschef'],
    ]) {
      const x = createMockSession(id) as unknown as { name: string };
      x.name = name;
      ctx.sessions.set(id, x as never);
    }
    store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    const cfg = config(o);
    const service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg)
    );
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      limiter: { take: () => true } as never,
      limiterNeu: { take: () => true } as never,
      nudger: { schedule: () => {} } as never,
    });
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      done(null, payload);
    });
    installRouteErrorHandler(app);
    await app.ready();
    await service.snapshot();
  };
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const post = (url: string, payload: unknown, headers: Record<string, string> = asOwner) =>
    app.inject({ method: 'POST', url, headers, payload: payload as never });
  let n = 0;
  /** The session that makes the cards of a department (new cards only in one's own department). */
  const MACHER: Record<string, Record<string, string>> = {
    welt: asOwner,
    gameplay: { 'x-codeman-parent-session': NEUER },
    ui: asFremd,
  };
  /** A card of a department, made by a session of that department (its owner until somebody else is assigned). */
  const karte = async (abt: string) => {
    await new Promise((r) => setTimeout(r, 3));
    const r = await post('/api/board/karte', { titel: `Karte ${abt} ${++n}`, abt }, MACHER[abt]);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.task as string;
  };

  describe('rights over the cards of the department', () => {
    beforeEach(() => boot({ abtLeitung: { gameplay: 'gameplay-leitung' } }));

    it('the department lead may change the department and the owner, assign, set the milestone and delete (200)', async () => {
      const a = await karte('gameplay');
      expect((await post(`/api/board/${a}/zustaendig`, { session: OWNER }, asGpl)).statusCode).toBe(200);
      expect((await post(`/api/board/${a}/bearbeiten`, { abt: 'ui' }, asGpl)).statusCode).toBe(200);
      const b = await karte('gameplay');
      expect((await post(`/api/board/${b}/meilenstein`, { meilenstein: 'lv-06' }, asGpl)).statusCode).toBe(200);
      const c = await karte('gameplay');
      const del = await post(`/api/board/${c}/loeschen`, { grund: 'Dublette' }, asGpl);
      expect(del.statusCode, del.body).toBe(200);
      expect(del.json().data.geloescht).toBe(true);
    });

    it('a card of ANOTHER department: 403 as today (move, assign, delete), 409 for the milestone', async () => {
      const w = await karte('welt');
      expect((await post(`/api/board/${w}/zustaendig`, { session: OWNER }, asGpl)).statusCode).toBe(403);
      expect((await post(`/api/board/${w}/bearbeiten`, { abt: 'ui' }, asGpl)).statusCode).toBe(403);
      expect((await post(`/api/board/${w}/loeschen`, { grund: 'x' }, asGpl)).statusCode).toBe(403);
      expect((await post(`/api/board/${w}/meilenstein`, { meilenstein: 'lv-06' }, asGpl)).statusCode).toBe(409);
    });

    it('the lead of ANOTHER department (ui) gets nothing on a gameplay card: 403 / 409 as today', async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      await boot({ abtLeitung: { gameplay: 'gameplay-leitung', ui: 'ui-leitung' } });
      const a = await karte('gameplay');
      expect((await post(`/api/board/${a}/bearbeiten`, { abt: 'welt' }, asFremd)).statusCode).toBe(403);
      expect((await post(`/api/board/${a}/loeschen`, { grund: 'x' }, asFremd)).statusCode).toBe(403);
      expect((await post(`/api/board/${a}/meilenstein`, { meilenstein: 'lv-06' }, asFremd)).statusCode).toBe(409);
      // ... but on a card of its own department it works
      const u = await karte('ui');
      expect((await post(`/api/board/${u}/bearbeiten`, { abt: 'welt' }, asFremd)).statusCode).toBe(200);
    });

    it("Joe's word on the card or a request waiting for Joe keeps the lock: deleting is 409 for the department lead, too", async () => {
      const a = await karte('gameplay');
      store.append({ task: a, station: 'kommentar', text: 'Joe sagt etwas', autor: null });
      const d1 = await post(`/api/board/${a}/loeschen`, { grund: 'weg' }, asGpl);
      expect(d1.statusCode).toBe(409);
      expect(d1.body).toContain("Joe's");
      const b = await karte('gameplay');
      const q = await post(`/api/board/${b}/entscheidung`, {
        frage: 'Welche Farbe?',
        optionen: [
          { key: 'a', text: 'Blau' },
          { key: 'b', text: 'Rot' },
        ],
      });
      expect(q.statusCode, q.body).toBe(200);
      const d2 = await post(`/api/board/${b}/loeschen`, { grund: 'weg' }, asGpl);
      expect(d2.statusCode).toBe(409);
      expect(d2.body).toContain('waits for Joe');
    });

    it('the area route works as before: the lead of the area that holds welt moves, deletes and sets the milestone', async () => {
      const w = await karte('welt');
      expect((await post(`/api/board/${w}/bearbeiten`, { abt: 'ui' }, asWl)).statusCode).toBe(200);
      const w2 = await karte('welt');
      expect((await post(`/api/board/${w2}/meilenstein`, { meilenstein: 'lv-06' }, asWl)).statusCode).toBe(200);
      const w3 = await karte('welt');
      expect((await post(`/api/board/${w3}/loeschen`, { grund: 'Dublette' }, asWl)).statusCode).toBe(200);
      // and it has no say over gameplay cards
      const a = await karte('gameplay');
      expect((await post(`/api/board/${a}/bearbeiten`, { abt: 'welt' }, asWl)).statusCode).toBe(403);
    });

    it('the owner of a card still deletes it; a session of no role does not', async () => {
      const a = await karte('gameplay');
      expect((await post(`/api/board/${a}/loeschen`, { grund: 'x' }, asFremd)).statusCode).toBe(403);
      expect((await post(`/api/board/${a}/loeschen`, { grund: 'Dublette' }, MACHER.gameplay)).statusCode).toBe(200);
    });
  });

  describe('without an entry, or with a lead that does not run', () => {
    it('no abteilungs_leitung in board.json: 403 / 409 as today', async () => {
      await boot({ abtLeitung: undefined });
      const a = await karte('gameplay');
      expect((await post(`/api/board/${a}/bearbeiten`, { abt: 'ui' }, asGpl)).statusCode).toBe(403);
      expect((await post(`/api/board/${a}/loeschen`, { grund: 'x' }, asGpl)).statusCode).toBe(403);
      expect((await post(`/api/board/${a}/meilenstein`, { meilenstein: 'lv-06' }, asGpl)).statusCode).toBe(409);
    });

    it('the entry names a session that does not run, or two: nobody gets the right', async () => {
      await boot({ abtLeitung: { gameplay: 'gibt-es-nicht' } });
      const a = await karte('gameplay');
      expect((await post(`/api/board/${a}/bearbeiten`, { abt: 'ui' }, asGpl)).statusCode).toBe(403);
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      await boot({ abtLeitung: { gameplay: 'gameplay-leitung' } });
      const b = await karte('gameplay');
      const zwei = createMockSession('12345678-9999-4999-8999-999999999999') as unknown as { name: string };
      zwei.name = 'gameplay-leitung (Albus)';
      ctx.sessions.set('12345678-9999-4999-8999-999999999999', zwei as never);
      expect((await post(`/api/board/${b}/bearbeiten`, { abt: 'ui' }, asGpl)).statusCode).toBe(403);
    });
  });

  describe('the copy of a changed decision (cc) when somebody already acted', () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const mail = (id: string) => agentInbox.unseen(id).map((m) => m.text);
    /** Joe answers, somebody acts, Joe changes his answer: the response's cc list. */
    const aendern = async (task: string, fragender: Record<string, string> = asOwner) => {
      const q = (
        await post(
          `/api/board/${task}/entscheidung`,
          {
            frage: 'Welche Farbe soll der Himmel nachts haben?',
            optionen: [
              { key: 'a', text: 'Dunkelblau' },
              { key: 'b', text: 'Schwarz mit Sternen' },
            ],
          },
          fragender
        )
      ).json().data.id as string;
      expect((await post(`/api/board/entscheidung/${q}/antwort`, { option: 'a' }, asUi)).statusCode).toBe(200);
      await sleep(5);
      store.append({
        task,
        station: 'fix',
        text: 'Himmel gefärbt',
        refs: [{ art: 'commit', sha: '9e1f2a7' }],
        autor: { session: OWNER, name: 'welt-w2' },
      });
      const detail = (await app.inject({ method: 'GET', url: `/api/board/${task}` })).json().data;
      const r = await post(
        `/api/board/entscheidung/${q}/antwort`,
        { option: 'b', aendert: detail.entscheidungen[0].antwort.id },
        asUi
      );
      expect(r.statusCode, r.body).toBe(200);
      return r.json().data.cc as { rolle: string; an: string | null; grund?: string }[];
    };

    it('a card WITHOUT an area, with a department lead: the copy goes to it (and the GF as before)', async () => {
      await boot({ abtLeitung: { gameplay: 'gameplay-leitung' } });
      const t = await karte('gameplay');
      const cc = await aendern(t);
      expect(cc).toEqual([
        { rolle: 'leitung', an: GPL },
        { rolle: 'gf', an: GFS },
      ]);
      const m = mail(GPL);
      expect(m).toHaveLength(1);
      expect(m[0]).toContain('welt-w2 hat schon danach gehandelt');
      expect(mail(GFS)).toHaveLength(1);
    });

    it('without an entry: no copy, the reason says there is no area and no department lead', async () => {
      await boot({ abtLeitung: undefined });
      const cc = await aendern(await karte('gameplay'));
      expect(cc[0]).toEqual({
        rolle: 'leitung',
        an: null,
        grund: 'Karte hat keinen Bereich und keine Abteilungs-Leitung',
      });
      expect(mail(GPL)).toEqual([]);
    });

    it('an entry exists but no session matches: "Leitung nicht eindeutig oder läuft nicht"', async () => {
      await boot({ abtLeitung: { gameplay: 'gibt-es-nicht' } });
      const cc = await aendern(await karte('gameplay'));
      expect(cc[0]).toEqual({ rolle: 'leitung', an: null, grund: 'Leitung nicht eindeutig oder läuft nicht' });
    });

    it("a card WITH an area keeps the AREA's lead, even when abteilungs_leitung names another session", async () => {
      await boot({ abtLeitung: { gameplay: 'gameplay-leitung' }, gpBereich: 'gp-bereichschef' });
      const cc = await aendern(await karte('gameplay'));
      expect(cc[0]).toEqual({ rolle: 'leitung', an: GPCHEF });
      expect(mail(GPCHEF)).toHaveLength(1);
      expect(mail(GPL)).toEqual([]);
    });

    it('a deliberate limit: an area whose lead is missing gives NO fallback to the department lead', async () => {
      await boot({ abtLeitung: { gameplay: 'gameplay-leitung' }, gpBereich: '' });
      const cc = await aendern(await karte('gameplay'));
      expect(cc[0]).toEqual({ rolle: 'leitung', an: null, grund: 'Leitung nicht eindeutig oder läuft nicht' });
      expect(mail(GPL)).toEqual([]);
    });

    it('the department lead is the asker: no second copy (once per session)', async () => {
      await boot({ abtLeitung: { gameplay: 'gameplay-leitung' } });
      const t = await karte('gameplay');
      const cc = await aendern(t, asGpl);
      expect(cc[0]).toEqual({ rolle: 'leitung', an: GPL, grund: 'hat sie schon' });
      const m = mail(GPL);
      expect(m.length).toBeGreaterThan(0);
      expect(m.filter((x) => x.includes('hat schon danach gehandelt'))).toEqual([]);
    });
  });
});
