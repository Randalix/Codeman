/**
 * @fileoverview The road profile in the answers (G2c, server): `strasse { profil, imSpiel, ohneLevel, stand }` joins the
 * profile answer of a point whose PAGE has a `zeichnung` or `imspiel` block; the bundling runs on every request against the
 * CURRENT milestones (G2c-1: a level made later shows although the file did not change); a file that is off, missing,
 * broken or on a drive that does not answer (G2c-3) only takes the field away, the profile always comes; and the anchor
 * `querschnitt` is allowed on a page with a `zeichnung` block only, with an optional `x` from 0 to 1.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { MsKommentarStore, ankerText } from '../../src/board/board-ms-kommentar.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

// A drive that does not answer: the probe says `unknown` for every path under a folder named in `haengt`.
const haengt = vi.hoisted(() => ({ teil: '' }));
vi.mock('../../src/utils/bounded-path-probe.js', async (orig) => {
  const echt = await orig<typeof import('../../src/utils/bounded-path-probe.js')>();
  return {
    ...echt,
    probePathKind: (p: string, o?: unknown) =>
      haengt.teil && p.includes(haengt.teil) ? Promise.resolve('unknown') : echt.probePathKind(p, o as never),
  };
});

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const FIX = new URL('../fixtures/strassenprofile/strassenprofile.json', import.meta.url).pathname;

const cfg = (pfad: string | undefined, level: string[]): BoardConfig =>
  ({
    projekte: {
      neon: {
        name: 'Neon Getaway',
        gf: 'gf-w3',
        koordinator: 'neon-koord',
        ...(pfad !== undefined ? { strassenprofile: pfad } : {}),
        bereiche: [
          {
            key: 'strasse',
            name: 'Straßen',
            leitung: 'welt-w2',
            seite: [{ baustein: 'kopf' }, { baustein: 'zeichnung' }, { baustein: 'imspiel' }, { baustein: 'mehr' }],
          },
          // only the drawing, no list of places
          {
            key: 'nurzeichnung',
            name: 'Nur Zeichnung',
            leitung: 'welt-w2',
            seite: [{ baustein: 'kopf' }, { baustein: 'zeichnung', art: 'querschnitt' }],
          },
          // the standard page: no drawing, no places
          { key: 'sonst', name: 'Sonst', leitung: 'welt-w2' },
          { key: 'level', name: 'Level', leitung: 'gameplay-w1', seite: 'level' },
        ],
        meilensteine: [
          { key: 'st-avenue', bereich: 'strasse', name: 'Avenue' },
          { key: 'st-autobahn', bereich: 'strasse', name: 'Autobahn' },
          { key: 'st-gasse-und-weg', bereich: 'strasse', name: 'Gasse und Weg' },
          { key: 'st-zeichnung', bereich: 'nurzeichnung', name: 'Nur Zeichnung' },
          { key: 'st-sonst', bereich: 'sonst', name: 'Sonst' },
          ...level.map((k) => ({ key: k, bereich: 'level', name: k })),
        ],
      },
    },
  }) as never;

interface StrasseFeld {
  profil: Record<string, unknown> | null;
  imSpiel: { level: string; von: number; bis: number }[];
  ohneLevel: number;
  stand: { erzeugt: string | null; roads_md5: string | null };
}

describe('the road profile (G2c, routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let ordner: string;
  let datei: string;
  let level: string[];
  let pfad: string | undefined;
  let kk: MsKommentarStore;

  const build = async () => {
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(LEAD) ?? createMockSession(LEAD)) as unknown as { name: string };
    s.name = 'welt-w2';
    ctx.sessions.set(LEAD, s as never);
    const store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    // The config is read per call, so a milestone made later (`level.push`) is there without a restart.
    const service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg(pfad, level))
    );
    const msInfo = new MsInfoStore(dir);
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
      koordinator: () => ({ id: LEAD, name: 'neon-koord', status: 'idle', suspended: false }),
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

  beforeEach(async () => {
    agentInbox.resetForTests();
    haengt.teil = '';
    dir = mkdtempSync(join(tmpdir(), 'board-strasse-'));
    ordner = mkdtempSync(join(tmpdir(), 'board-strasse-datei-'));
    datei = join(ordner, 'strassenprofile.json');
    copyFileSync(FIX, datei);
    pfad = datei;
    level = ['lv-02', 'lv-03', 'lv-04'];
    await build();
  });
  afterEach(async () => {
    haengt.teil = '';
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(ordner, { recursive: true, force: true });
  });

  const get = async (key: string) => app.inject({ method: 'GET', url: `/api/board/projekt/neon/meilenstein/${key}` });
  const strasse = async (key: string) => {
    const r = await get(key);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data as { strasse?: StrasseFeld; key: string };
  };

  describe('the field in the profile answer', () => {
    it('a type on a page with `zeichnung` and `imspiel`: profile, sections of the levels the project has, stand', async () => {
      const d = await strasse('st-avenue');
      expect(d.strasse?.profil).toMatchObject({ breite: expect.any(Number), spuren: expect.any(Array) });
      const lv = new Set(d.strasse?.imSpiel.map((a) => a.level));
      expect([...lv].sort()).toEqual(['lv-02', 'lv-03', 'lv-04']);
      for (const a of d.strasse?.imSpiel ?? []) expect(a.bis).toBeGreaterThanOrEqual(a.von);
      // the avenue lies in more levels than the project has (06…14 are not milestones here): counted, not shown
      expect(d.strasse?.ohneLevel).toBeGreaterThan(0);
      expect(d.strasse?.stand).toEqual({
        erzeugt: '2026-12-01T10:41:58Z',
        roads_md5: '70e80f0eebeb1f10182ea3eabb5c888a',
      });
    });
    it('a type without a profile (null) has the field with `profil: null`', async () => {
      const d = await strasse('st-gasse-und-weg');
      expect(d.strasse).toBeDefined();
      expect(d.strasse?.profil).toBeNull();
      expect(d.strasse?.imSpiel).toEqual([]);
    });
    it('a page with only a drawing carries the field too; the standard page and a level page do not', async () => {
      expect((await strasse('st-zeichnung')).strasse).toBeDefined();
      expect((await strasse('st-sonst')).strasse).toBeUndefined();
      expect((await strasse('lv-02')).strasse).toBeUndefined();
    });
    it('nothing is tied to the key: a point named st-* on the standard page has no field, whatever the file holds', async () => {
      expect((await strasse('st-sonst')).strasse).toBeUndefined();
    });
    it('the profile fields are only the whitelisted ones', async () => {
      const p = (await strasse('st-autobahn')).strasse?.profil ?? {};
      expect(Object.keys(p).sort()).toEqual(
        [
          'breite',
          'deck',
          'deck_anteil',
          'gebaut',
          'gehweg',
          'gesamtbreite',
          'hang',
          'laterne_abstand',
          'mittelstreifen',
          'planke',
          'spuren',
          'standstreifen',
          'standstreifen_seite',
          'tunnel',
          'typ',
        ].sort()
      );
    });
  });

  describe('G2c-1: the bundling runs against the CURRENT milestones', () => {
    it('a milestone made later shows with the file unchanged', async () => {
      const v = (await strasse('st-avenue')).strasse;
      const vorher = v?.imSpiel.map((a) => a.level);
      expect(vorher).not.toContain('lv-12');
      level.push('lv-12');
      const nachher = await strasse('st-avenue');
      expect(nachher.strasse?.imSpiel.map((a) => a.level)).toContain('lv-12');
      // the points of lv-12 are no longer counted as "without a level"
      expect(nachher.strasse?.ohneLevel).toBeLessThan(v?.ohneLevel);
    });
    it('a milestone taken away disappears again', async () => {
      level.splice(level.indexOf('lv-03'), 1);
      const d = await strasse('st-avenue');
      expect(d.strasse?.imSpiel.map((a) => a.level)).not.toContain('lv-03');
    });
  });

  describe('no file is no error (G2c-3), the profile answer always comes', () => {
    it('the way is off: no key, a relative path', async () => {
      for (const p of [undefined, 'relativ/strassenprofile.json', '']) {
        pfad = p;
        const r = await get('st-avenue');
        expect(r.statusCode).toBe(200);
        expect(r.json().data.strasse).toBeUndefined();
        expect(r.json().data.key).toBe('st-avenue');
      }
    });
    it('the file is missing, no JSON, a wrong version, a link out of its folder', async () => {
      pfad = join(ordner, 'gibt-es-nicht.json');
      expect((await strasse('st-avenue')).strasse).toBeUndefined();
      pfad = datei;
      writeFileSync(datei, '{kaputt');
      expect((await strasse('st-avenue')).strasse).toBeUndefined();
      writeFileSync(datei, JSON.stringify({ v: 2 }));
      expect((await strasse('st-avenue')).strasse).toBeUndefined();
      const fremd = mkdtempSync(join(tmpdir(), 'board-strasse-fremd-'));
      try {
        copyFileSync(FIX, join(fremd, 'echt.json'));
        symlinkSync(join(fremd, 'echt.json'), join(ordner, 'link.json'));
        pfad = join(ordner, 'link.json');
        expect((await strasse('st-avenue')).strasse).toBeUndefined();
      } finally {
        rmSync(fremd, { recursive: true, force: true });
      }
    });
    it('a drive that does not answer: no field, status 200 and the whole answer (no 503)', async () => {
      haengt.teil = 'board-strasse-datei-';
      const r = await get('st-avenue');
      expect(r.statusCode).toBe(200);
      const d = r.json().data;
      expect(d.strasse).toBeUndefined();
      expect(d.key).toBe('st-avenue');
      expect(d.felder).toBeDefined();
      // and when it answers again the field is back
      haengt.teil = '';
      expect((await strasse('st-avenue')).strasse).toBeDefined();
    });
    it('a broken profile alone falls away: the type with it has no profile, the rest stays', async () => {
      const d = JSON.parse(await (await import('node:fs/promises')).readFile(FIX, 'utf8'));
      d.profile.avenue.breite = -3;
      writeFileSync(datei, JSON.stringify(d));
      const a = await strasse('st-avenue');
      expect(a.strasse?.profil).toBeNull();
      expect((await strasse('st-autobahn')).strasse?.profil).not.toBeNull();
    });
  });

  describe('the anchor `querschnitt`', () => {
    const post = (key: string, anker: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/api/board/projekt/neon/meilenstein/${key}/kommentar`,
        headers: asUi,
        payload: { typ: 'kommentar', text: 'Die Planke fehlt', anker } as never,
      });

    it('on a page with a `zeichnung` block: with x, without x, x at both edges', async () => {
      expect((await post('st-avenue', { teil: 'querschnitt', x: 0.42 })).statusCode).toBe(200);
      expect((await post('st-avenue', { teil: 'querschnitt' })).statusCode).toBe(200);
      expect((await post('st-avenue', { teil: 'querschnitt', x: 0 })).statusCode).toBe(200);
      expect((await post('st-avenue', { teil: 'querschnitt', x: 1 })).statusCode).toBe(200);
      expect((await post('st-zeichnung', { teil: 'querschnitt', x: 0.5 })).statusCode).toBe(200);
      const alle = kk.alle('neon', 'st-avenue').map((e) => e.anker);
      expect(alle).toEqual([
        { teil: 'querschnitt', x: 0.42 },
        { teil: 'querschnitt' },
        { teil: 'querschnitt', x: 0 },
        { teil: 'querschnitt', x: 1 },
      ]);
    });
    it('x is rounded to three decimals', async () => {
      await post('st-avenue', { teil: 'querschnitt', x: 0.123456 });
      expect(kk.alle('neon', 'st-avenue')[0].anker).toEqual({ teil: 'querschnitt', x: 0.123 });
    });
    it.each([[-0.01], [1.01], [2], ['0.5'], [true]])('x = %j is 400', async (x) => {
      const r = await post('st-avenue', { teil: 'querschnitt', x });
      expect(r.statusCode, JSON.stringify(x)).toBe(400);
      expect(kk.alle('neon', 'st-avenue')).toHaveLength(0);
    });
    it('x = null (as JSON has it for "none") means no place: the drawing as a whole', async () => {
      expect((await post('st-avenue', { teil: 'querschnitt', x: null })).statusCode).toBe(200);
      expect(kk.alle('neon', 'st-avenue')[0].anker).toEqual({ teil: 'querschnitt' });
    });
    it.each([
      [{ ref: 'ziel' }],
      [{ m: 100 }],
      [{ m_bis: 200 }],
      [{ xz: [1, 2] }],
      [{ bild: '11111111-1111-4111-8111-111111111111' }],
    ])('with %j (a map or picture part) is 400', async (extra) => {
      const r = await post('st-avenue', { teil: 'querschnitt', ...extra });
      expect(r.statusCode).toBe(400);
      expect(kk.alle('neon', 'st-avenue')).toHaveLength(0);
    });
    it('on a page without a `zeichnung` block (the standard page, a level page): 400, nothing stored', async () => {
      for (const key of ['st-sonst', 'lv-02']) {
        const r = await post(key, { teil: 'querschnitt', x: 0.5 });
        expect(r.statusCode, key).toBe(400);
        expect(kk.alle('neon', key)).toHaveLength(0);
      }
    });
    it('the level anchors on a road type stay 400 (no map, no concept there)', async () => {
      for (const anker of [
        { teil: 'karte', m: 5 },
        { teil: 'konzept', ref: 'spieltyp' },
      ]) {
        const r = await post('st-avenue', anker);
        expect(r.statusCode, JSON.stringify(anker)).toBe(400);
      }
    });
    it('the notice text names the cross-section', () => {
      expect(ankerText({ teil: 'querschnitt' })).toBe('Querschnitt');
      expect(ankerText({ teil: 'querschnitt', x: 0.25 })).toBe('Querschnitt (25 % von links)');
    });
  });
});
