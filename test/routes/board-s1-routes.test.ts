/**
 * @fileoverview Paket S1, the server: `POST /api/board/:task/stand` with `uebernehmen` (the fields not named come from the newest line,
 * on the server, in one step with no await between read and write; `-` clears; the same line again writes nothing and costs no
 * pot), an old call without it behaves as before, every field shows when it last changed, the pot is 1000 with a way out in the 409;
 * the helpers (`POST .../helfer`: the lead names a session BY NAME, at most 5, an ambiguous name is refused; a helper writes the
 * progress line and nothing else; `darfAufKarte` is unchanged); and `letzterEintragVon` on the list's cards.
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

describe('S1: stand with uebernehmen, helpers, letzterEintragVon', () => {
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
  const detail = async () => (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
  const helfer = (body: unknown, headers: Record<string, string> = as(OWNER)) =>
    app.inject({ method: 'POST', url: `/api/board/${T1}/helfer`, headers, payload: body as never });
  const letzter = () => zeilen().at(-1)!.stand;

  describe('uebernehmen', () => {
    it('the sentence is `laeuft`, the other fields come from the newest line', async () => {
      await stand({ fertig: 'Rampe steht', laeuft: 'Ampeln', naechstes: 'Test' });
      const r = await stand({ laeuft: 'Ampeln, Phase 2', uebernehmen: true });
      expect(r.statusCode, r.body).toBe(200);
      expect(letzter()).toEqual({ fertig: 'Rampe steht', laeuft: 'Ampeln, Phase 2', naechstes: 'Test' });
      expect(zeilen()).toHaveLength(2);
    });
    it('"-" clears a field; clearing everything is refused', async () => {
      await stand({ fertig: 'A', laeuft: 'B', naechstes: 'C' });
      expect((await stand({ naechstes: '-', uebernehmen: true })).statusCode).toBe(200);
      expect(letzter()).toEqual({ fertig: 'A', laeuft: 'B' });
      expect((await stand({ fertig: '-', laeuft: '-', uebernehmen: true })).statusCode).toBe(400);
      expect(zeilen()).toHaveLength(2);
    });
    it('the same line again: "unverändert", NO entry, no pot, no activity', async () => {
      await stand({ fertig: 'A', laeuft: 'B' });
      const vorher = (await detail()).card.lastActivity;
      const r = await stand({ laeuft: 'B', uebernehmen: true });
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toMatchObject({ unveraendert: true, stand: { fertig: 'A', laeuft: 'B' } });
      expect(zeilen()).toHaveLength(1);
      expect((await detail()).card.lastActivity).toBe(vorher);
    });
    it('without a line before: the sentence alone is the line', async () => {
      expect((await stand({ laeuft: 'Erster Satz', uebernehmen: true })).statusCode).toBe(200);
      expect(letzter()).toEqual({ laeuft: 'Erster Satz' });
    });
    it('an old call without `uebernehmen` is a whole new line as before (the rest is cleared); "-" there is an empty field', async () => {
      await stand({ fertig: 'A', laeuft: 'B', naechstes: 'C' });
      expect((await stand({ laeuft: 'X' })).statusCode).toBe(200);
      expect(letzter()).toEqual({ laeuft: 'X' });
      expect((await stand({ laeuft: 'Y', fertig: '-' })).statusCode).toBe(200);
      expect(letzter()).toEqual({ laeuft: 'Y' });
    });
    it('bad fields stay refused: unknown key, too long, not a string, nothing', async () => {
      expect((await stand({ laeuft: 'x', text: 'y', uebernehmen: true })).statusCode).toBe(400);
      expect((await stand({ laeuft: 'x'.repeat(121), uebernehmen: true })).statusCode).toBe(400);
      expect((await stand({ laeuft: 5, uebernehmen: true })).statusCode).toBe(400);
      expect((await stand({ uebernehmen: true })).statusCode).toBe(400);
    });
    it('K2: two reports at once do not lose a field (read, merge and write without an await in between)', async () => {
      await stand({ laeuft: 'Start' });
      const [a, b] = await Promise.all([
        stand({ fertig: 'F', uebernehmen: true }),
        stand({ naechstes: 'N', uebernehmen: true }),
      ]);
      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect(letzter()).toEqual({ laeuft: 'Start', fertig: 'F', naechstes: 'N' });
    });
    it('a technical word is still only a hint', async () => {
      const r = await stand({ laeuft: 'Fix in board-flow.ts', uebernehmen: true });
      expect(r.statusCode).toBe(200);
      expect(r.json().data.hinweis).toBeDefined();
    });
  });

  describe('the age of each field (K1)', () => {
    it('a carried-over field keeps its own time, a changed one gets the new time, a cleared and set again one the newest', async () => {
      await stand({ fertig: 'A', laeuft: 'B' });
      await new Promise((r) => setTimeout(r, 5));
      await stand({ laeuft: 'B2', uebernehmen: true });
      const [e1, e2] = zeilen();
      const ts = (await detail()).card.standAnzeige.feldTs;
      expect(ts.fertig).toBe(e1.ts);
      expect(ts.laeuft).toBe(e2.ts);
      await new Promise((r) => setTimeout(r, 5));
      await stand({ fertig: '-', uebernehmen: true });
      expect((await detail()).card.standAnzeige.feldTs.fertig).toBeUndefined();
      await stand({ fertig: 'A', uebernehmen: true });
      expect((await detail()).card.standAnzeige.feldTs.fertig).toBe(zeilen().at(-1)!.ts);
    });
  });

  describe('the pot (1000)', () => {
    it('is 1000 and the refusal names the way out; a repeated line at the limit writes nothing and is no error', async () => {
      expect(MAX_STAND_PER_CARD).toBe(1000);
      for (let i = 0; i < MAX_STAND_PER_CARD; i++)
        store.append({
          task: T1,
          station: 'stand',
          text: 'x',
          stand: { laeuft: `s${i}` },
          autor: { session: OWNER, name: 'welt-w2' },
        } as never);
      const r = await stand({ laeuft: 'neu', uebernehmen: true });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/new card|board neu/);
      expect(r.json().error).toMatch(/coordination/);
      const gleich = await stand({ laeuft: `s${MAX_STAND_PER_CARD - 1}`, uebernehmen: true });
      expect(gleich.statusCode).toBe(200);
      expect(gleich.json().data.unveraendert).toBe(true);
      expect((await detail()).card.standAnzeige.anzahl).toBe(MAX_STAND_PER_CARD);
    });
  });

  describe('helpers', () => {
    it('the owner names a session; it writes the progress line (200) and nothing else', async () => {
      expect((await stand({ laeuft: 'x' }, as(FREMD))).statusCode).toBe(403);
      const r = await helfer({ session: FREMD });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.helfer).toEqual(['fremd-w9']);
      expect((await stand({ laeuft: 'Test läuft', uebernehmen: true }, as(FREMD))).statusCode).toBe(200);
      expect(zeilen().at(-1)!.autor!.session).toBe(FREMD);
      // the milestone keeps its rule: 409 for anyone who is not owner, lead or coordination
      expect((await meilenstein(as(FREMD))).statusCode).toBe(409);
    });
    it('a helper does not own the card: no owner change, no activity, no flow node from the helper line', async () => {
      const vorher = await detail();
      await helfer({ name: 'fremd-w9' });
      const nachher = await detail();
      expect(nachher.card.owner.name).toBe(vorher.card.owner.name);
      expect(nachher.card.lastActivity).toBe(vorher.card.lastActivity);
      expect(nachher.flow.nodes.length).toBe(vorher.flow.nodes.length);
      expect(nachher.card.helfer).toEqual(['fremd-w9']);
    });
    it('only the owner, the lead or the coordination name helpers (a helper does not)', async () => {
      expect((await helfer({ name: 'x-w1' }, as(FREMD))).statusCode).toBe(403);
      expect((await helfer({ name: 'x-w1' }, as(LEAD))).statusCode).toBe(200);
      expect((await helfer({ name: 'y-w1' }, as(COORD))).statusCode).toBe(200);
      await helfer({ name: 'fremd-w9' });
      expect((await helfer({ name: 'z-w1' }, as(FREMD))).statusCode).toBe(403);
    });
    it('the NAME is stored, not the id; the same name twice is one; `weg` ends it', async () => {
      await helfer({ session: FREMD });
      expect((await helfer({ name: 'FREMD-W9' })).json().data.unveraendert).toBe(true);
      const zeilenH = store.read(T1).filter((e) => e.station === 'helfer');
      expect(zeilenH).toHaveLength(1);
      expect(JSON.stringify(zeilenH)).not.toContain(FREMD.slice(0, 8));
      expect((await helfer({ name: 'fremd-w9', weg: true })).json().data.helfer).toEqual([]);
      expect((await stand({ laeuft: 'x' }, as(FREMD))).statusCode).toBe(403);
    });
    it('at most 5 helpers per card (409), removing one makes room', async () => {
      for (let i = 1; i <= 5; i++) expect((await helfer({ name: `h-w${i}` })).statusCode).toBe(200);
      expect((await helfer({ name: 'h-w6' })).statusCode).toBe(409);
      await helfer({ name: 'h-w1', weg: true });
      expect((await helfer({ name: 'h-w6' })).statusCode).toBe(200);
    });
    it('Nachtrag 4: an id whose current name is ambiguous is refused at once (no name that never works)', async () => {
      const zweite = 'eeeeeeee-5555-4555-8555-555555555555';
      const s = createMockSession(zweite) as unknown as { name: string };
      s.name = 'fremd-w9';
      ctx.sessions.set(zweite, s as never);
      const r = await helfer({ session: FREMD });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/more than one running session/);
      expect(store.read(T1).filter((e) => e.station === 'helfer')).toHaveLength(0);
    });
    it('a name that becomes ambiguous later (a second worker with it) pauses the right: ambiguous = no', async () => {
      await helfer({ name: 'fremd-w9' });
      const zweite = 'eeeeeeee-5555-4555-8555-555555555555';
      const s = createMockSession(zweite) as unknown as { name: string };
      s.name = 'fremd-w9';
      ctx.sessions.set(zweite, s as never);
      expect((await stand({ laeuft: 'x' }, as(FREMD))).statusCode).toBe(403);
    });
    it('the 403 of the progress line names both ways out', async () => {
      const r = await stand({ laeuft: 'x' }, as(FREMD));
      expect(r.statusCode).toBe(403);
      expect(r.json().error).toContain('board helfer');
      expect(r.json().error).toMatch(/as owner/);
    });
    it('a bad name or an unknown id is a 400; a browser gets 403', async () => {
      expect((await helfer({})).statusCode).toBe(400);
      expect((await helfer({ session: 'ffffffff' })).statusCode).toBe(400);
      expect((await helfer({ name: 'a\nb' })).statusCode).toBe(400);
      expect((await helfer({ name: 'x' }, asUi)).statusCode).toBe(403);
    });
  });

  describe('letzterEintragVon on the list (K5)', () => {
    const karte = async () =>
      (await app.inject({ method: 'GET', url: '/api/board' }))
        .json()
        .data.cards.find((c: { task: string }) => c.task === T1);
    it('the session of the newest entry; a quiet note does not count; head and progress lines do', async () => {
      store.append({ task: T1, station: 'befund', text: 'a', autor: { session: OWNER, name: 'welt-w2' } } as never);
      expect((await karte()).letzterEintragVon).toMatchObject({ session: OWNER });
      store.append({
        task: T1,
        station: 'notiz',
        text: 'leise',
        leise: true,
        autor: { session: FREMD, name: 'fremd-w9' },
      } as never);
      expect((await karte()).letzterEintragVon.session).toBe(OWNER);
      store.append({ task: T1, station: 'befund', text: 'b', autor: { session: LEAD, name: 'welt-lead' } } as never);
      expect((await karte()).letzterEintragVon.session).toBe(LEAD);
      store.append({
        task: T1,
        station: 'stand',
        text: 'x',
        stand: { laeuft: 'x' },
        autor: { session: COORD, name: 'neon-koord' },
      } as never);
      expect((await karte()).letzterEintragVon.session).toBe(COORD);
    });
    it('a card without any entry of a session has null', async () => {
      expect((await karte()).letzterEintragVon).toBeNull();
    });
  });
});
