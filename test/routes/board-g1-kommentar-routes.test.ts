/**
 * @fileoverview The comment kinds a point may carry come from its PAGE (G1, `seiteFuer`): `lv-NN` exactly as before, a
 * level area with its own list, a collection point (`lv-11-14`) never `karte`/`konzept` (G1-W1), a picture with a metre
 * only on a page with a `karte` block, and `karte`/`konzept` only for a key with a level number.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import {
  appendFileSync,
  cpSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  closeSync,
  utimesSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import {
  MsKommentarStore,
  pruefeZeichnung,
  zeichnungInfo,
  ZEICHNUNG_MAX_PUNKTE,
} from '../../src/board/board-ms-kommentar.js';
import { geltendesKonzept } from '../../src/board/board-ms-konzept.js';
import { ankerText } from '../../src/board/board-ms-kommentar.js';
import { MAX_MS_BYTES } from '../../src/board/board-ms-info.js';
import { PunktKommentarMailer } from '../../src/board/board-punkt-kommentar-mailer.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { pngWithMeta } from '../board-bild-fixtures.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const GF = 'cccccccc-3333-4333-8333-333333333333';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const asLead = { 'x-codeman-parent-session': LEAD };
const asOther = { 'x-codeman-parent-session': OTHER };
const asGf = { 'x-codeman-parent-session': GF };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const FX = new URL('../fixtures/levelkarten/', import.meta.url).pathname;

const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const asKoord = { 'x-codeman-parent-session': KOORD };
const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      koordinator: 'neon-koord',
      bereiche: [
        // `seite: "level"`: the template; the collection points lie in this area too (G1-W1)
        { key: 'level', name: 'Level', leitung: 'gameplay-w1', seite: 'level' },
        {
          key: 'eigene',
          name: 'Eigene',
          leitung: 'welt-w2',
          steckbrief_felder: [{ key: 'ziel', label: 'Ziel' }],
          // its own list: a map, a concept and features
          seite: [
            { baustein: 'kopf', leiste: false },
            { baustein: 'karte' },
            { baustein: 'bilder', sortiert: 'm' },
            { baustein: 'konzept' },
            { baustein: 'merkmale' },
          ],
        },
        {
          key: 'ohnekarte',
          name: 'Ohne Karte',
          leitung: 'welt-w2',
          // a level key, but a list without `karte`
          seite: [{ baustein: 'kopf' }, { baustein: 'bilder' }],
        },
      ],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'lv-11-14', bereich: 'level', name: 'Level 11-14' },
        { key: 'lv-6-10', bereich: 'level', name: 'Level 6-10' },
        { key: 'lv-01', bereich: 'eigene', name: 'Level 1 (eigene Seite)' },
        { key: 'lv-12', bereich: 'ohnekarte', name: 'Level 12 ohne Karte' },
      ],
    },
  },
} as never;

const vorbereiten = (p: string) => mkdirSync(dirname(p), { recursive: true });

describe('comment kinds from the page (G1, routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let karten: string;
  let msInfo: MsInfoStore;
  let kk: MsKommentarStore;
  let kartenGelesen = 0;

  const build = async (extra: Record<string, unknown> = {}) => {
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const name = (id: string, n: string) => {
      const s = (ctx.sessions.get(id) ?? createMockSession(id)) as unknown as { name: string };
      s.name = n;
      ctx.sessions.set(id, s as never);
    };
    name(LEAD, 'gameplay-w1');
    name(OTHER, 'welt-w2');
    name(GF, 'gf-w3');
    name(KOORD, 'neon-koord');
    const store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    const service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    kk = new MsKommentarStore((p, k) => msInfo.dateiPfad(p, k));
    const entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    service.punkte = punkte;
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      levelkarten: () => {
        kartenGelesen++;
        return karten;
      },
      koordinator: () => ({ id: KOORD, name: 'neon-koord', status: 'idle', suspended: false }),
      punktMailer: { debounceMs: 0 },
      ...extra,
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

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-pk-'));
    karten = mkdtempSync(join(tmpdir(), 'board-pk-karten-'));
    cpSync(FX, karten, { recursive: true });
    kartenGelesen = 0;
    await build();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(karten, { recursive: true, force: true });
  });

  const url = (key = 'lv-07') => `/api/board/projekt/neon/meilenstein/${key}`;
  const post = (path: string, payload: unknown, headers: Record<string, string> = asUi, key = 'lv-07') =>
    app.inject({ method: 'POST', url: `${url(key)}${path}`, headers, payload: payload as never });
  const joe = (payload: Record<string, unknown>, key = 'lv-07') =>
    post('/kommentar', { typ: 'kommentar', text: 'Hier', anker: { teil: 'karte', m: 100 }, ...payload }, asUi, key);
  const bildAnlegen = async (key: string, lead: Record<string, string>) => {
    const m = multipartFile('b.png', 'image/png', PNG);
    const up = await app.inject({
      method: 'POST',
      url: `${url(key)}/kopie`,
      payload: m.body,
      headers: { ...lead, 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie;
    const info = await post(
      '/info',
      {
        felder: { ziel: 'x' },
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }],
        teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id, m: 640 }],
      },
      lead,
      key
    );
    expect(info.statusCode, info.body).toBe(200);
    return kopie.id as string;
  };

  describe('lv-NN exactly as before (template level)', () => {
    it('karte with a metre, a picture with its metre, concept refused only for want of a concept; merkmal 400', async () => {
      expect((await joe({ anker: { teil: 'karte', m: 100 } })).statusCode).toBe(200);
      const bild = await bildAnlegen('lv-07', asLead);
      expect((await joe({ anker: { teil: 'bild', bild } })).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-07')[1].anker).toEqual({ teil: 'bild', bild, m: 640 });
      const k = await joe({ anker: { teil: 'konzept', ref: 'spieltyp' } });
      expect(k.statusCode).toBe(400);
      expect(k.json().error).not.toMatch(/no block/);
      const mm = await joe({ anker: { teil: 'merkmal', ref: 'ziel' } });
      expect(mm.statusCode).toBe(400);
      expect(mm.json().error).toMatch(/no block/);
    });
  });

  describe('a collection point in a level area (G1-W1)', () => {
    it.each([['lv-11-14'], ['lv-6-10']])(
      '%s: karte and konzept are 400, no map and no concept is read',
      async (key) => {
        const kz = vi.spyOn(msInfo, 'readKonzept');
        kartenGelesen = 0;
        for (const anker of [
          { teil: 'karte', m: 5 },
          { teil: 'karte', xz: [1, 2] },
          { teil: 'konzept', ref: 'spieltyp' },
        ]) {
          const r = await joe({ anker }, key);
          expect(r.statusCode, JSON.stringify(anker)).toBe(400);
          expect(r.json().error).toMatch(/no block/);
        }
        expect(kartenGelesen).toBe(0);
        expect(kz).not.toHaveBeenCalled();
        expect(kk.alle('neon', key)).toHaveLength(0);
      }
    );
    it('it gets the standard page: a picture (no metre) and a feature are allowed, a metre is not', async () => {
      const bild = await bildAnlegen('lv-11-14', asLead);
      expect((await joe({ anker: { teil: 'bild', bild } }, 'lv-11-14')).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-11-14')[0].anker).toEqual({ teil: 'bild', bild, refText: 'Tunnel' });
      expect((await joe({ anker: { teil: 'bild', bild, m: 5 } }, 'lv-11-14')).statusCode).toBe(400);
    });
  });

  describe('an area with its own list', () => {
    it('lv-01 with karte, konzept and merkmale in its list: karte and a picture with m and a feature are allowed', async () => {
      expect((await joe({ anker: { teil: 'karte', m: 100 } }, 'lv-01')).statusCode).toBe(200);
      const bild = await bildAnlegen('lv-01', asOther);
      expect((await joe({ anker: { teil: 'bild', bild } }, 'lv-01')).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-01')[1].anker).toEqual({ teil: 'bild', bild, m: 640 });
      expect((await joe({ anker: { teil: 'merkmal', ref: 'ziel' } }, 'lv-01')).statusCode).toBe(200);
      // konzept is a kind of this page; there is no concept written, so the check refuses for that reason only
      const k = await joe({ anker: { teil: 'konzept', ref: 'spieltyp' } }, 'lv-01');
      expect(k.statusCode).toBe(400);
      expect(k.json().error).not.toMatch(/no block/);
    });
    it('lv-12 with a list without `karte`: karte 400 before any map is read; a picture with m 400, without m fine', async () => {
      kartenGelesen = 0;
      const r = await joe({ anker: { teil: 'karte', m: 5 } }, 'lv-12');
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/no block/);
      expect(kartenGelesen).toBe(0);
      const bild = await bildAnlegen('lv-12', asOther);
      expect((await joe({ anker: { teil: 'bild', bild, m: 640 } }, 'lv-12')).statusCode).toBe(400);
      expect((await joe({ anker: { teil: 'bild', bild } }, 'lv-12')).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-12')[0].anker).toEqual({ teil: 'bild', bild, refText: 'Tunnel' });
    });
  });

  describe('hints follow the page too', () => {
    it('a hint on a collection point may not name the map', async () => {
      const r = await post('/hinweis', { text: 'x', anker: { teil: 'karte', m: 5 } }, asLead, 'lv-11-14');
      expect(r.statusCode).toBe(400);
    });
    it('a hint on lv-07 may, as before', async () => {
      expect((await post('/hinweis', { text: 'x', anker: { teil: 'karte', m: 5 } }, asLead, 'lv-07')).statusCode).toBe(
        200
      );
    });
  });
});
