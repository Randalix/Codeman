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
const cfg = (
  seite: unknown,
  uebersicht: unknown = 'abnahme',
  abnahme: unknown = { spalten: ['kegel', 'glow'] }
): BoardConfig =>
  ({
    projekte: {
      neon: {
        name: 'Neon Getaway',
        koordinator: 'neon-koord',
        bereiche: [
          {
            key: 'autos',
            name: 'Autos',
            leitung: 'fahrzeuge-w1',
            seite,
            ...(uebersicht ? { uebersicht } : {}),
            ...(abnahme ? { abnahme } : {}),
          },
          { key: 'level', name: 'Level' },
        ],
        meilensteine: [
          ms('au-sedan', 'Sedan'),
          ms('au-muscle', 'Muscle'),
          ms('au-panzer', 'Panzer'),
          { key: 'lv-01', bereich: 'level', name: 'Level 1' },
        ],
      },
    },
  }) as never;
/** The check points: sub-points WITHOUT thema under their car (made with `board punkt … --art unterpunkt --eltern`). */
const KINDER: [string, string, string][] = [
  ['au-sedan-look', 'Look', 'au-sedan'],
  ['au-sedan-glow', 'Glow', 'au-sedan'],
  ['au-muscle-glow', 'Glow', 'au-muscle'],
  ['au-muscle-kegel', 'Kegel', 'au-muscle'],
];
const MIT_LOOK = [{ baustein: 'kopf', stand: 'look', look: 'nur-unterpunkte' }, { baustein: 'bilder' }];

describe('GET …/bereich/:bereich/abnahme', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let looks: MsLookStore;
  let boardStore: BoardStore;
  let uhr = Date.parse('2026-12-04T10:00:00Z');

  const bauen = async (
    seite: unknown,
    uebersicht: unknown = 'abnahme',
    abnahme: unknown = { spalten: ['kegel', 'glow'] }
  ) => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-abn-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(LEAD) ?? createMockSession(LEAD)) as unknown as { name: string };
    s.name = 'fahrzeuge-w1';
    ctx.sessions.set(LEAD, s as never);
    const store = new BoardStore(dir);
    boardStore = store;
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    const c = cfg(seite, uebersicht, abnahme);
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
    // The check points: made the way the CLI makes them (`board punkt <key> <name> --art unterpunkt --eltern <car>`).
    for (const [key, name, eltern] of KINDER) {
      const r = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/punkt',
        headers: asLead,
        payload: { key, name, art: 'unterpunkt', eltern },
      });
      if (r.statusCode !== 200) throw new Error(`could not make ${key}: ${r.statusCode} ${r.body}`);
    }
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
    await bauen([{ baustein: 'kopf', stand: 'look' }], 'abnahme', null);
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
    // only an area with the overview `uebersicht: "abnahme"` has a matrix (like the picture board)
    expect((await hole('neon', 'level')).statusCode).toBe(404);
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

  describe('F1 (b): the check points are sub-points without thema under a milestone; P2: the look only for sub-points', () => {
    const look = (key: string, body: Record<string, unknown>, headers: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: `/api/board/projekt/neon/meilenstein/${key}/look`,
        headers,
        payload: body as never,
      });
    const kommentar = (key: string, headers: Record<string, string> = asUi) =>
      app.inject({
        method: 'POST',
        url: `/api/board/projekt/neon/meilenstein/${key}/kommentar`,
        headers,
        payload: { typ: 'kommentar', text: 'Glow zu schwach', anker: { teil: 'punkt' } },
      });
    const bildDa = (key: string) => {
      // a copy the point knows: an info entry that names it
      const id = '33333333-3333-4333-8333-333333333333';
      return id + key;
    };
    void bildDa;

    it('the sub-point carries a profile: the profile answer exists, and so do comments from Joe', async () => {
      expect(
        (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/au-sedan-glow' })).statusCode
      ).toBe(200);
      const r = await kommentar('au-sedan-glow');
      expect(r.statusCode, r.body).toBe(200);
    });
    it('a sub-point WITHOUT a milestone parent still gets no comments (404 / 400 as before); so does a point of kind `punkt` with a parent', async () => {
      const mk = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'POST',
          url: '/api/board/projekt/neon/punkt',
          headers: asLead,
          payload: payload as never,
        });
      expect((await mk({ key: 'lose-eins', name: 'Lose', art: 'unterpunkt', bereich: 'autos' })).statusCode).toBe(200);
      // as before this change: a plain sub-point is not found as a milestone at all (404); a point of kind `punkt` and a sub-point under a sub-point likewise; a topic without a milestone parent gets 400
      expect((await kommentar('lose-eins')).statusCode).toBe(404);
      expect(
        (await mk({ key: 'lose-thema', name: 'Lose Thema', art: 'unterpunkt', bereich: 'autos', thema: true }))
          .statusCode
      ).toBe(200);
      expect((await kommentar('lose-thema')).statusCode).toBe(400);
      expect((await mk({ key: 'au-sedan-punkt', name: 'Punkt', art: 'punkt', eltern: 'au-sedan' })).statusCode).toBe(
        200
      );
      expect((await kommentar('au-sedan-punkt')).statusCode).toBe(404);
      // a sub-point under a sub-point (no milestone parent) is no check point either
      expect(
        (await mk({ key: 'au-sedan-glow-x', name: 'X', art: 'unterpunkt', eltern: 'au-sedan-glow' })).statusCode
      ).toBe(200);
      expect((await kommentar('au-sedan-glow-x')).statusCode).toBe(404);
    });
    it('the stage on a check point: the lead sets a candidate, only Joe in the browser approves (the rights are unchanged)', async () => {
      const nein = await look('au-sedan-glow', { stufe: 'kandidat' }, asLead);
      expect(nein.statusCode).toBe(400); // a candidate needs a picture: the route is reached (not "no look for this point")
      expect(nein.json().error).not.toMatch(/no look for this point/);
      const abgenommenVonSession = await look('au-sedan-glow', { stufe: 'abgenommen', bild: BILD(1) }, asLead);
      expect(abgenommenVonSession.statusCode).toBeGreaterThanOrEqual(400);
      expect(abgenommenVonSession.json().error).not.toMatch(/no look for this point/);
    });
    it('P2: the car (a milestone) has NO stage with `look: nur-unterpunkte`: 400 with the reason; the check point has one', async () => {
      const auto = await look('au-sedan', { stufe: 'kandidat', bild: BILD(1) }, asLead);
      expect(auto.statusCode).toBe(400);
      expect(auto.json().error).toMatch(/sub-points only/);
      const kind = await look('au-sedan-glow', { stufe: 'offen' }, asLead);
      expect(kind.statusCode, kind.body).toBe(200);
      // the profile answer of the car carries no look; the one of the check point does
      const a = (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/au-sedan' })).json().data;
      const k = (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/au-sedan-glow' })).json()
        .data;
      expect(a.look).toBeUndefined();
      expect(k.look).toMatchObject({ stufe: 'offen' });
    });
    it('without the option `look: nur-unterpunkte` a milestone keeps its stage as before', async () => {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      await bauen([{ baustein: 'kopf', stand: 'look' }]);
      const r = await look('au-sedan', { stufe: 'offen' }, asLead);
      expect(r.statusCode, r.body).toBe(200);
    });
    it('"Sound": a check point named like a common word is no topic; a card that says "Sound" makes no suggestion for it', async () => {
      const mk = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/punkt',
        headers: asLead,
        payload: { key: 'au-sedan-sound', name: 'Sound', art: 'unterpunkt', eltern: 'au-sedan' },
      });
      expect(mk.statusCode, mk.body).toBe(200);
      const task = '3f2a91c0-1111-4111-8111-000000000001';
      boardStore.append({
        task,
        station: 'karte',
        text: 'Sound klingt flach',
        autor: A,
        projekt: 'neon',
        karte: { titel: 'Sound klingt flach', abt: 'fahrzeuge', art: 'task' },
      } as never);
      boardStore.append({
        task,
        station: 'befund',
        text: 'Der Sound im Sedan ist zu leise, Sound fehlt',
        autor: A,
      } as never);
      const d = (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/au-sedan-sound' })).json()
        .data;
      expect(d.thema).toBeFalsy();
      expect(d.vorschlaege ?? []).toEqual([]);
      const baum = (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/baum' })).json().data;
      const alle = (k: { kinder: unknown[] }): { key: string; thema?: boolean; textStand?: unknown }[] => [
        k as never,
        ...(k.kinder as never[]).flatMap(alle),
      ];
      const n = baum.wurzeln.flatMap(alle).find((x: { key: string }) => x.key === 'punkt:au-sedan-sound');
      expect(n.thema).toBe(false);
      expect(n.textStand).toBeNull();
    });
    it('W5: a TOPIC under a milestone gets no comments and no look (as before the package); its profile stays', async () => {
      const mk = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'POST',
          url: '/api/board/projekt/neon/punkt',
          headers: asLead,
          payload: payload as never,
        });
      expect(
        (await mk({ key: 'au-sedan-sound', name: 'Sound', art: 'unterpunkt', eltern: 'au-sedan', thema: true }))
          .statusCode
      ).toBe(200);
      expect((await kommentar('au-sedan-sound')).statusCode).toBe(400);
      expect((await look('au-sedan-sound', { stufe: 'offen' }, asLead)).statusCode).toBe(400);
      expect(
        (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/meilenstein/au-sedan-sound' })).statusCode
      ).toBe(200);
    });
    it('K13: the same key again with `thema: false` (and art and eltern) makes it a check point: look and comments go, the files stay', async () => {
      const mk = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'POST',
          url: '/api/board/projekt/neon/punkt',
          headers: asLead,
          payload: payload as never,
        });
      await mk({ key: 'au-sedan-sound', name: 'Sound', art: 'unterpunkt', eltern: 'au-sedan', thema: true });
      expect((await kommentar('au-sedan-sound')).statusCode).toBe(400);
      const r = await mk({ key: 'au-sedan-sound', name: 'Sound', art: 'unterpunkt', eltern: 'au-sedan', thema: false });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.punkt).toMatchObject({ art: 'unterpunkt', eltern: 'au-sedan', thema: false });
      expect((await kommentar('au-sedan-sound')).statusCode).toBe(200);
      expect((await look('au-sedan-sound', { stufe: 'offen' }, asLead)).statusCode).toBe(200);
      // an update WITHOUT `art` keeps the kind only for a topic: a plain sub-point would become a `punkt` (so the CLI help says: give art and eltern)
      const ohneArt = await mk({ key: 'au-sedan-sound', name: 'Sound', eltern: 'au-sedan', thema: false });
      expect(ohneArt.json().data.punkt.art).toBe('punkt');
    });
    it('topics and suggestions stay as they are: a sub-point without thema is no topic', async () => {
      const baum = (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/baum' })).json().data;
      const alle = (k: { thema?: boolean; kinder: unknown[] }): { key: string; thema?: boolean }[] => [
        k as never,
        ...(k.kinder as never[]).flatMap(alle),
      ];
      const kind = baum.wurzeln.flatMap(alle).find((k: { key: string }) => k.key === 'punkt:au-sedan-glow');
      expect(kind.thema).toBe(false);
      expect(kind.textStand).toBeNull();
    });
  });
});
