/**
 * @fileoverview `GET /api/board/projekt/:p/bereich/:b/abnahme` (the matrix "Abgenommener Stand"): rows, columns and cells from the points
 * and the look stage of the child points, the option `spalten` of the area's block, the same cell rules as the unit test over real stores,
 * the stage of the top point not read, an area without a look stage, 404 / 400, reading only (no way to write), and the existing look
 * route as the only way to approve or take back.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { MsLookStore } from '../../src/board/board-ms-look.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const asLead = { 'x-codeman-parent-session': LEAD };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const A = { session: LEAD, name: 'fahrzeuge-w1' };
const JOE = { session: '', name: 'Joe' };
const BILD = (i: number) => `c0c0c0c0-1111-4222-8333-44445555000${i}`;

const ms = (key: string, name: string, extra: Record<string, unknown> = {}) => ({
  key,
  bereich: 'autos',
  name,
  ...extra,
});
const cfg = (seite: unknown): BoardConfig =>
  ({
    projekte: {
      neon: {
        name: 'Neon Getaway',
        bereiche: [
          { key: 'autos', name: 'Autos', leitung: 'fahrzeuge-w1', seite },
          { key: 'level', name: 'Level' },
        ],
        meilensteine: [
          ms('au-sedan', 'Sedan'),
          ms('au-sedan-look', 'Look', { eltern: 'au-sedan' }),
          ms('au-sedan-glow', 'Glow', { eltern: 'au-sedan' }),
          ms('au-muscle', 'Muscle'),
          ms('au-muscle-glow', 'Glow', { eltern: 'au-muscle' }),
          ms('au-muscle-kegel', 'Kegel', { eltern: 'au-muscle' }),
          ms('au-panzer', 'Panzer'),
          { key: 'lv-01', bereich: 'level', name: 'Level 1' },
        ],
      },
    },
  }) as never;
const MIT_LOOK = [
  { baustein: 'kopf', stand: 'look' },
  { baustein: 'abnahme', spalten: ['kegel', 'glow'] },
  { baustein: 'bilder' },
];

describe('GET …/bereich/:bereich/abnahme', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let looks: MsLookStore;
  let uhr = Date.parse('2026-12-04T10:00:00Z');

  const bauen = async (seite: unknown) => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-abn-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(LEAD) ?? createMockSession(LEAD)) as unknown as { name: string };
    s.name = 'fahrzeuge-w1';
    ctx.sessions.set(LEAD, s as never);
    const store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    const c = cfg(seite);
    const service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(c)
    );
    const msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    looks = new MsLookStore(
      (p, k) => msInfo.dateiPfad(p, k),
      () => new Date(uhr)
    );
    const entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      punktMailer: { debounceMs: 0 },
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
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const hole = async (projekt = 'neon', bereich = 'autos') =>
    app.inject({ method: 'GET', url: `/api/board/projekt/${projekt}/bereich/${bereich}/abnahme` });
  const kand = (key: string, bild: string, ts?: number) => {
    if (ts) uhr = ts;
    return looks.neu({ projekt: 'neon', key, stufe: 'kandidat', bild, autor: A, joe: false });
  };
  const abn = (key: string, bild: string, ts?: number) => {
    if (ts) uhr = ts;
    return looks.neu({ projekt: 'neon', key, stufe: 'abgenommen', bild, autor: JOE, joe: true });
  };

  beforeEach(async () => {
    uhr = Date.parse('2026-12-04T10:00:00Z');
    await bauen(MIT_LOOK);
  });

  it('rows from the top points, columns in the order of the option then the rest, a point without check points named, the numbers over the cells', async () => {
    kand('au-sedan-glow', BILD(1));
    abn('au-muscle-glow', BILD(2));
    const r = await hole();
    expect(r.statusCode, r.body).toBe(200);
    const d = r.json().data;
    expect(d.zeilen.map((z: { auto: { key: string } }) => z.auto.key)).toEqual(['au-sedan', 'au-muscle']);
    expect(d.spalten.map((s: { pruefpunkt: string }) => s.pruefpunkt)).toEqual(['kegel', 'glow', 'look']);
    expect(d.hinweise.ohnePruefpunkte).toEqual([{ key: 'au-panzer', name: 'Panzer' }]);
    expect(d.zahlen).toEqual({ abgenommen: 1, kandidat: 1, offen: 2 }); // sedan-look + muscle-kegel are open, three cells "gilt nicht"
    expect(d.lookStufe).toBe(true);
    const sedan = d.zeilen[0].zellen;
    expect(sedan[0]).toMatchObject({ pruefpunkt: 'kegel', gilt: false, erwartet: 'au-sedan-kegel' });
    expect(sedan[1]).toMatchObject({ pruefpunkt: 'glow', zeigt: 'kandidat', bild: BILD(1), key: 'au-sedan-glow' });
    expect(d.zeilen[1].zellen[1]).toMatchObject({ zeigt: 'abgenommen', bild: BILD(2) });
  });
  it('an approval with a newer candidate: the approval shows, the candidate is named; a taken-back approval is gone', async () => {
    abn('au-sedan-glow', BILD(1), Date.parse('2026-12-02T09:00:00Z'));
    kand('au-sedan-glow', BILD(2), Date.parse('2026-12-04T08:00:00Z'));
    let c = (await hole()).json().data.zeilen[0].zellen[1];
    expect(c).toMatchObject({ zeigt: 'abgenommen', bild: BILD(1), datum: '2026-12-02T09:00:00.000Z' });
    expect(c.neuerKandidat).toEqual({ at: '2026-12-04T08:00:00.000Z', bild: BILD(2) });
    const ab = looks.stand('neon', 'au-muscle-glow');
    expect(ab.abnahme).toBeNull();
    const a2 = abn('au-muscle-glow', BILD(3));
    looks.zurueck({ projekt: 'neon', key: 'au-muscle-glow', ref: a2.id, autor: JOE });
    c = (await hole()).json().data.zeilen[1].zellen[1];
    expect(c.zeigt).toBe('offen');
    expect(c.bild).toBeNull();
  });
  it('the look stage of the TOP point is not read: a candidate on the car itself changes nothing', async () => {
    kand('au-sedan', BILD(1));
    const d = (await hole()).json().data;
    expect(d.zahlen).toEqual({ abgenommen: 0, kandidat: 0, offen: 4 });
    for (const z of d.zeilen) for (const c of z.zellen) expect(c.key).not.toBe('au-sedan');
  });
  it('no `look` as a field name in the answer; the look stage is `stufe` and `abnahme`', async () => {
    kand('au-sedan-glow', BILD(1));
    const text = (await hole()).body;
    expect(text).not.toMatch(/"look"\s*:/);
    expect(text).toContain('"stufe"');
    expect(text).toContain('"abnahme"');
  });
  it("without the option `spalten` the tree's order stands", async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    await bauen([{ baustein: 'kopf', stand: 'look' }, { baustein: 'abnahme' }]);
    expect((await hole()).json().data.spalten.map((s: { pruefpunkt: string }) => s.pruefpunkt)).toEqual([
      'look',
      'glow',
      'kegel',
    ]);
  });
  it('an area whose page has no look stage: every cell is open, `lookStufe` says so (nothing can be approved)', async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    await bauen([{ baustein: 'bilder' }]);
    kand('au-sedan-glow', BILD(1));
    const d = (await hole()).json().data;
    expect(d.lookStufe).toBe(false);
    expect(d.zahlen).toEqual({ abgenommen: 0, kandidat: 0, offen: 4 });
  });
  it('unknown project or area is 404, a bad key 400; the level area has no matrix rows of cars', async () => {
    expect((await hole('gibtsnicht')).statusCode).toBe(404);
    expect((await hole('neon', 'gibtsnicht')).statusCode).toBe(404);
    expect((await hole('Neon', 'autos')).statusCode).toBe(400);
    const level = (await hole('neon', 'level')).json().data;
    expect(level.zeilen).toEqual([]);
    expect(level.hinweise.ohnePruefpunkte).toEqual([{ key: 'lv-01', name: 'Level 1' }]);
  });
  it('reading only: there is no POST on the route; the way to approve stays the look route of the child point (Joe only, UI marker)', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/bereich/autos/abnahme',
      payload: {},
    });
    expect(post.statusCode).toBe(404);
    kand('au-sedan-glow', BILD(1));
    const joeOhne = await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/meilenstein/au-sedan-glow/look',
      headers: asLead,
      payload: { stufe: 'abgenommen', bild: BILD(1) },
    });
    expect(joeOhne.statusCode).toBeGreaterThanOrEqual(400);
    expect((await hole()).json().data.zahlen.abgenommen).toBe(0);
    void asUi;
  });
});
