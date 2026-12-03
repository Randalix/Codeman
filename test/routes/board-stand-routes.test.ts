/**
 * @fileoverview POST /api/board/:task/stand (F1): who may write (the card's owner, the lead of its department, the project's
 * coordinator; the SAME function as the milestone route, `darfAufKarte`), only from a Codeman session (the browser has no
 * way), 400 for bad fields, 403 for anyone else (the milestone route keeps its 409), 409 for a finished imported card, a deleted
 * one and a full pot, a technical word is a hint and no refusal, the list carries the one line and the card the fields, and
 * the history shows the line.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore, MAX_STAND_PER_CARD } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { normalizeKopf } from '../../src/board/board-karte.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const LEAD = 'bbbbbbbb-2222-4222-8222-222222222222';
const COORD = 'cccccccc-3333-4333-8333-333333333333';
const FREMD = 'dddddddd-4444-4444-8444-444444444444';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const CFG = {
  taskwarrior: { argv: ['/fake'] },
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      abteilungen: ['welt', 'gameplay'],
      abteilungs_leitung: { welt: 'welt-lead' },
      bereiche: [{ key: 'level', name: 'Level', leitung: 'welt-lead' }],
      meilensteine: [{ key: 'ms-1', bereich: 'level', name: 'Meilenstein 1' }],
    },
  },
} as unknown as BoardConfig;

describe('POST /api/board/:task/stand', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let service: BoardService;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-stand-routes-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: OWNER });
    for (const [id, name] of [
      [OWNER, 'welt-w2'],
      [LEAD, 'welt-lead'],
      [COORD, 'neon-koord'],
      [FREMD, 'fremd-w9'],
    ]) {
      const s = (ctx.sessions.get(id) ?? createMockSession(id)) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => CFG,
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: [
            {
              uuid: T1,
              description: 'Kegel-Ringe',
              project: 'neon.welt',
              status: 'pending',
              tags: ['problem'],
              owner: 'welt-w2',
            },
          ],
        }),
        stderr: '',
      }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    service.msInfo = new MsInfoStore(dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte: new PunktStore(dir),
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

  const stand = (body: unknown, headers: Record<string, string> = as(OWNER), task = T1) =>
    app.inject({ method: 'POST', url: `/api/board/${task}/stand`, headers, payload: body as never });
  const meilenstein = (headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: `/api/board/${T1}/meilenstein`,
      headers,
      payload: { meilenstein: null } as never,
    });
  const zeilen = (task = T1) => store.read(task).filter((e) => e.station === 'stand');

  describe('who may write', () => {
    it.each([
      ['the owner of the card', OWNER],
      ['the lead of its department', LEAD],
      ['the coordinator of the project', COORD],
    ])('%s: 200, the line is stored with the session as author', async (_w, id) => {
      const r = await stand({ laeuft: 'Route A', naechstes: 'Test' }, as(id));
      expect(r.statusCode, r.body).toBe(200);
      const d = r.json().data;
      expect(d).toMatchObject({ task: T1, stand: { laeuft: 'Route A', naechstes: 'Test' } });
      expect(d.hinweis).toBeUndefined();
      const e = zeilen()[0];
      expect(e.autor?.session).toBe(id);
      expect(e.text).toBe('Läuft: Route A · Als Nächstes: Test');
    });
    it('another session: 403 with the reason, nothing is written', async () => {
      const r = await stand({ laeuft: 'x' }, as(FREMD));
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toContain('owner (welt-w2)');
      expect(zeilen()).toHaveLength(0);
    });
    it('no session: 403; the browser has no way (also with the board marker): 403', async () => {
      expect((await stand({ laeuft: 'x' }, {})).statusCode).toBe(403);
      expect((await stand({ laeuft: 'x' }, asUi)).statusCode).toBe(403);
      expect(
        (await stand({ laeuft: 'x' }, { 'x-codeman-parent-session': 'ffffffff-0000-4000-8000-000000000000' }))
          .statusCode
      ).toBe(403);
      expect(zeilen()).toHaveLength(0);
    });
    it('ONE rule for both routes: the milestone route and the progress route allow and refuse the same sessions', async () => {
      for (const id of [OWNER, LEAD, COORD, FREMD]) {
        const m = (await meilenstein(as(id))).statusCode;
        const s = (await stand({ laeuft: `von ${id.slice(0, 4)}` }, as(id))).statusCode;
        expect(m === 200, `milestone ${id}`).toBe(s === 200);
        // only the way of refusing differs: 409 (with a log line) there, 403 here
        if (id === FREMD) {
          expect(m).toBe(409);
          expect(s).toBe(403);
        }
      }
    });
    it('the rule is a single function both routes call, with no third copy', () => {
      const src = readFileSync(new URL('../../src/web/routes/board-routes.ts', import.meta.url), 'utf8');
      expect(src.match(/export function darfAufKarte\(/g)).toHaveLength(1);
      expect(src.match(/darfAufKarte\(deps, card, from\)/g)?.length).toBe(3); // S1: the helper route (board helfer) asks the same rule
      expect(src).not.toContain('darfMeilenstein');
    });
  });

  describe('the fields', () => {
    it.each([
      ['nothing', {}],
      ['only empty fields', { fertig: '  ' }],
      ['an unknown field', { laeuft: 'x', text: 'y' }],
      ['a field that is too long', { laeuft: 'x'.repeat(121) }],
      ['a newline', { laeuft: 'a\nb' }],
      ['a number', { laeuft: 5 }],
      ['a list', ['x']],
    ])('%s: 400, nothing is written', async (_n, body) => {
      const r = await stand(body);
      expect(r.statusCode, r.body).toBe(400);
      expect(zeilen()).toHaveLength(0);
    });
    it('a missing body is 400 too', async () => {
      const r = await app.inject({ method: 'POST', url: `/api/board/${T1}/stand`, headers: as(OWNER) });
      expect(r.statusCode).toBe(400);
    });
    it('a technical word is a hint in the answer and no refusal; the line is written', async () => {
      const r = await stand({ laeuft: 'Pfad src/board/x.ts angepasst' });
      expect(r.statusCode).toBe(200);
      const d = r.json().data;
      expect(d.hinweis).toContain('src/board/x.ts');
      expect(d.fachwoerter).toEqual(['src/board/x.ts']);
      expect(d.uebersteuert).toBeUndefined();
      expect(zeilen()).toHaveLength(1);
    });
    it('everyday words give no hint', async () => {
      expect((await stand({ laeuft: 'Route A, Karte fertig' })).json().data.hinweis).toBeUndefined();
    });
    it('a card id by its prefix resolves like the other routes; an unknown card is 404', async () => {
      expect((await stand({ laeuft: 'x' }, as(OWNER), T1.slice(0, 8))).statusCode).toBe(200);
      expect(
        (await stand({ laeuft: 'x' }, as(OWNER), '00000000-0000-4000-8000-000000000000')).statusCode
      ).toBeGreaterThanOrEqual(400);
    });
  });

  describe('cards that take no line', () => {
    const kopf = (task: string, extra: Record<string, unknown> = {}) => {
      const k = normalizeKopf({ titel: 'Alt', abt: 'welt', art: 'task', ...extra });
      if ('error' in k) throw new Error(k.error);
      store.append({ task, station: 'karte', text: 'Alt', autor: null, projekt: 'neon', karte: k });
    };
    it('a finished imported card (read only): 409', async () => {
      const t = randomUUID();
      kopf(t, { nurLesen: true });
      const r = await stand({ laeuft: 'x' }, as(COORD), t);
      expect(r.statusCode, r.body).toBe(409);
      expect(r.json().error).toContain('read only');
      expect(zeilen(t)).toHaveLength(0);
    });
    it('a deleted card: not found for the route, refused by the store', async () => {
      const t = randomUUID();
      kopf(t);
      store.append({ task: t, station: 'geloescht', text: 'weg', autor: null, geloescht: { grund: 'doppelt' } });
      // a deleted card is gone from the lists: the route does not find it ...
      const r = await stand({ laeuft: 'x' }, as(COORD), t);
      expect(r.statusCode, r.body).toBe(404);
      // ... and the store refuses it on its own too
      expect(() => store.append({ task: t, station: 'stand', text: 'x', stand: { laeuft: 'x' }, autor: null })).toThrow(
        /deleted/
      );
      expect(zeilen(t)).toHaveLength(0);
    });
    it('the pot is full (200 lines): 409, the flow pot still takes entries', async () => {
      for (let i = 0; i < MAX_STAND_PER_CARD; i++)
        store.append({
          task: T1,
          station: 'stand',
          text: 'x',
          stand: { laeuft: `s${i}` },
          autor: { session: OWNER, name: 'welt-w2' },
        });
      const r = await stand({ laeuft: 'zu viel' }, as(COORD));
      expect(r.statusCode, r.body).toBe(409);
      expect(r.json().error).toContain('progress lines');
      const e = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: as(OWNER),
        payload: { station: 'notiz', text: 'geht noch' } as never,
      });
      expect(e.statusCode, e.body).toBe(200);
    });
  });

  describe('what the board answers', () => {
    it('the card carries the fields, their age data and the author; the list only the one line', async () => {
      await stand({ fertig: 'Karte', laeuft: 'Route A', wartet: 'auf Ton' }, as(LEAD));
      const detail = (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.card.standAnzeige;
      expect(detail).toMatchObject({
        stand: { fertig: 'Karte', laeuft: 'Route A', wartet: 'auf Ton' },
        quelle: 'stand',
        von: 'welt-lead',
        zeile: 'Läuft: Route A',
        alterStufe: 'neutral', // a Taskwarrior card without a head: category run, a fresh line
      });
      expect(detail.ts).toEqual(expect.any(String));
      const liste = (await app.inject({ method: 'GET', url: '/api/board' }))
        .json()
        .data.cards.find((c: { task: string }) => c.task === T1);
      expect(liste.standAnzeige.zeile).toBe('Läuft: Route A');
      expect(liste.standAnzeige.stand).toBeNull();
      expect(liste.standAnzeige.notiz).toBeNull();
      expect(JSON.stringify(liste.standAnzeige)).not.toContain('auf Ton');
    });
    it('a Taskwarrior card without a head and a fresh line: the chip is neutral (category run)', async () => {
      await stand({ laeuft: 'x' });
      const a = (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.card.standAnzeige;
      expect(a.alterStufe).toBe('neutral');
    });
    it('the line does not change the owner and shows in the history of the card', async () => {
      const before = (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.card.owner;
      await stand({ laeuft: 'Route A' }, as(COORD));
      const after = (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.card.owner;
      expect(after?.name).toBe(before?.name);
      store.append({
        task: T1,
        station: 'meilenstein',
        text: 'ms-1',
        autor: { session: OWNER, name: 'welt-w2' },
        meilenstein: { key: 'ms-1' },
      });
      await stand({ laeuft: 'Route A' }, as(COORD));
      const v = await app.inject({ method: 'GET', url: `/api/board/projekt/neon/knoten/punkt:ms-1/verlauf` });
      expect(v.statusCode, v.body).toBe(200);
      const e = (v.json().data.eintraege as { text?: string; art: string }[]).find((x) => x.text === 'Läuft: Route A');
      expect(e, JSON.stringify(v.json().data.eintraege)).toBeDefined();
      expect(e?.art).toBe('karte');
    });
  });
});
