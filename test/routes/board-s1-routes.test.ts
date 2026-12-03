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
  let twTasks: Record<string, unknown>[] = [];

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
    twTasks = [
      {
        uuid: T1,
        description: 'Kegel-Ringe',
        project: 'neon.welt',
        status: 'pending',
        tags: ['problem'],
        owner: 'welt-w2',
      },
    ];
    const tw = new TwSource({
      loadConfig: () => CFG,
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: twTasks,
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
    // as the wiring does: a card's first line lands in the project the board shows it in
    store.projektFor = (task) => {
      const c = service.cardNow(task)?.card;
      return !c ? service.projects().standard : c.projektUnklar ? null : c.projekt;
    };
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

  describe('uebernehmen (Nachtrag 6/8)', () => {
    const uebernehmen = (body: unknown, headers: Record<string, string> = as(COORD), task = T1) =>
      app.inject({ method: 'POST', url: `/api/board/${task}/uebernehmen`, headers, payload: body as never });
    const kopf = () => store.read(T1).find((e) => e.station === 'karte');
    const T9 = '9c9c9c9c-9999-4999-8999-000000000009';

    it("the coordination adopts: the head has the import's form and author; the old owner stays the owner; a note says who", async () => {
      const r = await uebernehmen({ abt: 'welt' });
      expect(r.statusCode, r.body).toBe(200);
      expect(kopf()).toMatchObject({
        autor: { session: 'tw-import' },
        karte: { titel: 'Kegel-Ringe', abt: 'welt', art: 'task', tw: T1 },
      });
      const note = store.read(T1).find((e) => e.station === 'notiz')!;
      expect(note).toMatchObject({ text: 'übernommen von neon-koord', fremd: 'Übernahme', autor: { session: COORD } });
      const d = await detail();
      expect(d.card.owner.name).toBe('welt-w2');
      expect(d.card.karte).not.toBeNull();
      // worker X is the owner: his befund is not foreign; the coordination did not become the owner
      const b = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: as(OWNER),
        payload: { station: 'befund', text: 'Test grün' },
      });
      expect(b.statusCode).toBe(200);
      expect(
        store
          .read(T1)
          .filter((e) => e.station === 'befund')
          .at(-1)
      ).not.toHaveProperty('fremd');
    });
    it('afterwards it can be parked and edited like any board card (the old 409 is gone)', async () => {
      const vorher = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/status`,
        headers: as(COORD),
        payload: { wert: 'geparkt', grund: 'später' },
      });
      expect(vorher.statusCode).toBe(409);
      expect(vorher.json().error).toContain('board uebernehmen');
      await uebernehmen({ abt: 'welt' });
      const nachher = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/status`,
        headers: as(COORD),
        payload: { wert: 'geparkt', grund: 'später' },
      });
      expect(nachher.statusCode, nachher.body).toBe(200);
      expect((await detail()).card.ampel.wert).toBe('geparkt');
    });
    it('--parken adopts and parks in one call (two lines in the log)', async () => {
      const r = await uebernehmen({ abt: 'welt', parken: 'alte Karte, nicht mehr gebraucht' });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.geparkt).toBe(true);
      const karte = store.read(T1);
      expect(karte.filter((e) => e.station === 'status').at(-1)).toMatchObject({
        status: { wert: 'geparkt', grund: 'alte Karte, nicht mehr gebraucht' },
      });
      expect((await detail()).card.ampel.wert).toBe('geparkt');
    });
    it('both or none: a bad reason is refused before anything is written', async () => {
      for (const parken of ['', 'x'.repeat(301), 'a\nb']) {
        expect((await uebernehmen({ abt: 'welt', parken })).statusCode, parken.slice(0, 5)).toBe(400);
        expect(kopf()).toBeUndefined();
      }
    });
    it('the lead of the target department may; the lead of another department or another session may not (403)', async () => {
      expect((await uebernehmen({ abt: 'gameplay' }, as(LEAD))).statusCode).toBe(403);
      expect((await uebernehmen({ abt: 'welt' }, as(FREMD))).statusCode).toBe(403);
      expect((await uebernehmen({ abt: 'welt' }, as(OWNER))).statusCode).toBe(403);
      expect(kopf()).toBeUndefined();
      expect((await uebernehmen({ abt: 'welt' }, as(LEAD))).statusCode).toBe(200);
    });
    it('a second adoption is 409 "schon übernommen"; an unknown card 404; a browser 403', async () => {
      expect((await uebernehmen({ abt: 'welt' })).statusCode).toBe(200);
      const zweite = await uebernehmen({ abt: 'welt' });
      expect(zweite.statusCode).toBe(409);
      expect(zweite.json().error).toContain('schon übernommen');
      expect((await uebernehmen({ abt: 'welt' }, as(COORD), 'ffffffff-ffff-4fff-8fff-ffffffffffff')).statusCode).toBe(
        404
      );
      expect((await uebernehmen({ abt: 'welt' }, asUi)).statusCode).toBe(403);
    });
    it('K11: an unknown or missing department is a 400', async () => {
      expect((await uebernehmen({ abt: 'erfunden' })).statusCode).toBe(400);
      expect((await uebernehmen({})).statusCode).toBe(400);
      expect((await uebernehmen({ abt: 'Welt Klein' })).statusCode).toBe(400);
      expect(kopf()).toBeUndefined();
    });
    it('--titel replaces the Taskwarrior description; a bad title is 400', async () => {
      expect((await uebernehmen({ abt: 'welt', titel: 'Kegel ohne Ringe' })).statusCode).toBe(200);
      expect(kopf()).toMatchObject({ karte: { titel: 'Kegel ohne Ringe' } });
      expect((await uebernehmen({ abt: 'welt', titel: 'a\nb' })).statusCode).toBe(400);
    });
    it('K10: a finished Taskwarrior task is not adopted (409); a waiting one gets the status wartet', async () => {
      twTasks.push({
        uuid: T9,
        description: 'Fertige alte Karte',
        project: 'neon.welt',
        status: 'completed',
        tags: [],
        owner: 'welt-w2',
      });
      const fertig = await uebernehmen({ abt: 'welt' }, as(COORD), T9);
      expect(fertig.statusCode, fertig.body).toBe(409);
      expect(fertig.json().error).toMatch(/finished/);
      expect(store.read(T9)).toHaveLength(0);
      twTasks[0].status = 'waiting';
      expect((await uebernehmen({ abt: 'welt' })).statusCode).toBe(200);
      expect(store.read(T1).find((e) => e.station === 'status')).toMatchObject({
        status: { wert: 'wartet' },
        autor: { session: 'tw-import' },
      });
    });
    it('a card without any owner: the one who adopts does not become the owner (the import author is nobody)', async () => {
      twTasks[0].owner = undefined;
      expect((await uebernehmen({ abt: 'welt' })).statusCode).toBe(200);
      const d = await detail();
      expect(d.card.owner).toBeNull();
      // the first writer then becomes the owner, as for any ownerless card
      const b = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: as(FREMD),
        payload: { station: 'befund', text: 'x' },
      });
      expect(b.statusCode).toBe(200);
      expect(
        store
          .read(T1)
          .filter((e) => e.station === 'befund')
          .at(-1)
      ).not.toHaveProperty('fremd');
    });
    it('Taskwarrior is not touched: only reads', async () => {
      await uebernehmen({ abt: 'welt' });
      expect(store.read(T1).every((e) => e.station !== 'karte' || e.karte?.tw === T1)).toBe(true);
    });
  });
});
