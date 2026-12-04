/**
 * @fileoverview Stand-Sperren S2b, routes: the state of a point's pictures (`POST …/info`: required for every picture like in an approval, `bild_sha256`
 * checked against the stored copy, copied to the part, the switch `stand_pflicht`) and the state of the pictures of a look candidate (`POST …/look`: the stored
 * state, or one handed in `nachgereicht`, no contradiction, up to MAX_KANDIDAT_BILDER pictures, Joe's approval inherits the whole candidate with every state,
 * an older line reads as "Stand fehlt").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { MAX_KANDIDAT_BILDER } from '../../src/board/board-ms-look.js';
import { standPflichtAn } from '../../src/board/board-stand-pflicht.js';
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
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const asOther = { 'x-codeman-parent-session': OTHER };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const H40 = (c: string) => c.repeat(40);

const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      koordinator: 'neon-koord',
      bereiche: [
        {
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt-w2',
          steckbrief_felder: [{ key: 'fahrbahn', label: 'Fahrbahn' }],
          seite: [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }],
        },
      ],
      meilensteine: [{ key: 'st-1', bereich: 'strassen', name: 'Autobahn' }],
    },
  },
} as never;

describe('Stand-Sperren S2b (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let msInfo: MsInfoStore;
  const schalter = { an: true };

  beforeEach(async () => {
    agentInbox.resetForTests();
    schalter.an = true;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    dir = mkdtempSync(join(tmpdir(), 'board-s2b-routes-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(OTHER) ?? createMockSession(OTHER)) as unknown as { name: string };
    s.name = 'welt-w2';
    ctx.sessions.set(OTHER, s as never);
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
      standPflicht: () => schalter.an,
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
  });
  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const url = '/api/board/projekt/neon/meilenstein/st-1';
  const post = (path: string, payload: unknown, headers: Record<string, string> = asOther) =>
    app.inject({ method: 'POST', url: `${url}${path}`, headers, payload: payload as never });
  const profil = async () => (await app.inject({ method: 'GET', url })).json().data;
  const zeilen = () =>
    readFileSync(msInfo.dateiPfad('neon', 'st-1'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, any>);
  const bytes = (n: string) => Buffer.concat([PNG, Buffer.from(n)]);
  const sidecarStand = (n: string, o: Record<string, unknown> = {}) => ({
    sha: H40('a'),
    head_sha: H40('a'),
    branch: 'feat/x',
    repo: 'neon',
    dirty: false,
    bild_sha256: createHash('sha256').update(bytes(n)).digest('hex'),
    quelle: 'sidecar',
    devRef: null,
    inDev: null,
    geprueftAm: '2026-12-04T09:00:00.000Z',
    ...o,
  });
  const gitStand = (sha = H40('b')) => ({
    sha,
    branch: 'feat/x',
    repo: 'neon',
    devRef: 'origin/dev',
    inDev: true,
    geprueftAm: '2026-12-04T09:30:00.000Z',
    dirty: null,
    quelle: 'git',
  });
  const hoch = async (n: string) => {
    const m = multipartFile(`${n}.png`, 'image/png', bytes(n));
    const up = await app.inject({
      method: 'POST',
      url: `${url}/kopie`,
      payload: m.body,
      headers: { ...asOther, 'content-type': m.contentType },
    });
    expect(up.statusCode, up.body).toBe(200);
    return up.json().data.kopie as { id: string; mime: string; size: number };
  };
  /** A picture of the point WITH the state the upload gave it (or none, written straight to the file: a picture from before S2b). */
  const bildMit = async (n: string, angabe: Record<string, unknown> | null, teilName?: string) => {
    const kopie = await hoch(n);
    const ref = { art: 'datei', host: 'albus', pfad: `/x/${n}.png`, kopie, ...(angabe ?? {}) };
    const teile = teilName ? [{ name: teilName, zustand: 'ok', bild: kopie.id }] : undefined;
    if (angabe) {
      const r = await post('/info', { felder: {}, refs: [ref], ...(teile ? { teile } : {}) });
      expect(r.statusCode, r.body).toBe(200);
    } else {
      msInfo.append({
        projekt: 'neon',
        key: 'st-1',
        felder: {},
        refs: [ref],
        ...(teile ? { teile } : {}),
        autor: { session: OTHER, name: 'welt-w2' },
      });
    }
    return kopie.id;
  };
  const look = (payload: unknown, headers: Record<string, string> = asOther) => post('/look', payload, headers);
  const lookZeilen = () => zeilen().filter((z) => z.art === 'look');

  describe('POST …/info: the state of a point picture (N9 W1, K17)', () => {
    it('a picture with a sidecar state: 200, the state stays with the copy (refs) and is copied to its part (teile)', async () => {
      const kopie = await hoch('a');
      const stand = sidecarStand('a');
      const r = await post('/info', {
        felder: {},
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie, stand }],
        teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id }],
      });
      expect(r.statusCode, r.body).toBe(200);
      const e = zeilen()[0];
      expect(e.refs[0].stand).toMatchObject({ sha: H40('a'), quelle: 'sidecar', bild_sha256: stand.bild_sha256 });
      expect(e.teile[0].stand).toMatchObject({ sha: H40('a'), quelle: 'sidecar' });
      expect(e.teile[0].ohneStand).toBeUndefined();
      expect(((await profil()).bilder.teile[0] as any).stand.sha).toBe(H40('a'));
    });
    it('a picture without code (ohneStand): 200, the reason stays with the copy and its part', async () => {
      const kopie = await hoch('a');
      const r = await post('/info', {
        felder: {},
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie, ohneStand: { grund: 'Konzeptbild' } }],
        teile: [{ name: 'Konzept', zustand: 'ok', bild: kopie.id }],
      });
      expect(r.statusCode, r.body).toBe(200);
      expect(zeilen()[0].refs[0].ohneStand).toEqual({ grund: 'Konzeptbild' });
      expect(zeilen()[0].teile[0].ohneStand).toEqual({ grund: 'Konzeptbild' });
    });
    it('a picture without any state: 400 naming the file and every way to give one, nothing written; with the switch OFF: 200 and stored without one', async () => {
      const kopie = await hoch('a');
      const body = { felder: {}, refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie }] };
      const r = await post('/info', body);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/Bild: a\.png/);
      expect(r.json().error).toMatch(/Sidecar.*--sha.*--ohne-stand/s);
      expect(existsSync(msInfo.dateiPfad('neon', 'st-1'))).toBe(false);
      schalter.an = false;
      const r2 = await post('/info', body);
      expect(r2.statusCode, r2.body).toBe(200);
      expect(zeilen()[0].refs[0].stand).toBeUndefined();
      expect(zeilen()[0].refs[0].ohneStand).toBeUndefined();
    });
    it('the switch: a read that fails (no board.json) counts as ON', () => {
      expect(standPflichtAn(null)).toBe(true);
      expect(standPflichtAn({} as never)).toBe(true);
      expect(standPflichtAn({ stand_pflicht: false } as never)).toBe(false);
    });
    it('K17: a state whose bild_sha256 differs from the stored copy: 400, nothing written; a state that is sent is checked when the switch is OFF too', async () => {
      const kopie = await hoch('a');
      const falsch = sidecarStand('a', { bild_sha256: 'f'.repeat(64) });
      const body = { felder: {}, refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie, stand: falsch }] };
      const r = await post('/info', body);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/bild_sha256/);
      expect(r.json().error).toMatch(/a\.png/);
      schalter.an = false;
      expect((await post('/info', body)).statusCode).toBe(400);
      expect(existsSync(msInfo.dateiPfad('neon', 'st-1'))).toBe(false);
    });
    it('a malformed state, or a state AND a reason, is 400', async () => {
      const kopie = await hoch('a');
      const ref = { art: 'datei', host: 'albus', pfad: '/x/a.png', kopie };
      expect(
        (await post('/info', { felder: {}, refs: [{ ...ref, stand: sidecarStand('a', { sha: 'xyz' }) }] })).statusCode
      ).toBe(400);
      expect(
        (
          await post('/info', {
            felder: {},
            refs: [{ ...ref, stand: sidecarStand('a'), ohneStand: { grund: 'x' } }],
          })
        ).statusCode
      ).toBe(400);
    });
    it('K36: every part with a picture has exactly the state of its ref (deep equal, source: the ref); a part without a picture gets none', async () => {
      const kopie = await hoch('a');
      const stand = sidecarStand('a');
      const r = await post('/info', {
        felder: {},
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie, stand }],
        teile: [
          { name: 'Mit', zustand: 'ok', bild: kopie.id },
          { name: 'Ohne', zustand: 'offen', stand: sidecarStand('a', { sha: H40('d') }), ohneStand: { grund: 'x' } },
        ],
      });
      expect(r.statusCode, r.body).toBe(200);
      const e = zeilen()[0];
      expect(e.teile[0].stand).toEqual(e.refs[0].stand);
      expect(e.teile[1].stand).toBeUndefined();
      expect(e.teile[1].ohneStand).toBeUndefined();
    });
    it('K37: the checked refs are stored: an unknown field on a ref is not kept; the state is its normalized form', async () => {
      const kopie = await hoch('a');
      const r = await post('/info', {
        felder: {},
        refs: [
          { art: 'datei', host: 'albus', pfad: '/x/a.png', kopie, stand: sidecarStand('a'), geheim: 'x', extra: 1 },
        ],
      });
      expect(r.statusCode, r.body).toBe(200);
      const ref = zeilen()[0].refs[0];
      expect(Object.keys(ref).sort()).toEqual(['art', 'host', 'kopie', 'pfad', 'stand']);
      expect(ref.stand.geprueftAm).toBe('2026-12-04T09:00:00.000Z');
    });
    it("a part's state is the state of its picture; one the client puts on the part itself is not taken", async () => {
      const kopie = await hoch('a');
      const r = await post('/info', {
        felder: {},
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie, ohneStand: { grund: 'Konzeptbild' } }],
        teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id, stand: sidecarStand('a', { sha: H40('c') }) }],
      });
      expect(r.statusCode, r.body).toBe(200);
      expect(zeilen()[0].teile[0].stand).toBeUndefined();
      expect(zeilen()[0].teile[0].ohneStand).toEqual({ grund: 'Konzeptbild' });
    });
  });

  describe('POST …/look kandidat: the state of its pictures (N7 point 2, N8, N9, K18)', () => {
    it('a picture with its own stored state: 200, `bilder` holds it with its origin ("vom Bild", the upload day); `bild` and `bildName` are the first picture', async () => {
      const id = await bildMit('a', { stand: sidecarStand('a') }, 'Heck links');
      const r = await look({ stufe: 'kandidat', bild: id });
      expect(r.statusCode, r.body).toBe(200);
      const z = lookZeilen()[0];
      expect(z.bild).toBe(id);
      expect(z.bildName).toBe('Heck links');
      expect(z.bilder).toHaveLength(1);
      expect(z.bilder[0]).toMatchObject({
        bild: id,
        bildName: 'Heck links',
        stand: { sha: H40('a'), quelle: 'sidecar' },
      });
      expect(z.bilder[0].herkunft).toEqual({ art: 'bild', at: '2026-12-04T10:00:00.000Z' });
      const look2 = (await profil()).look;
      expect(look2.aktuell.bilder[0].stand.sha).toBe(H40('a'));
    });
    it('a picture without a state, nothing handed in: 400 (switch ON), nothing written; with the switch OFF: 200 and stored without a state', async () => {
      const id = await bildMit('a', null, 'Alt');
      const r = await look({ stufe: 'kandidat', bild: id });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/Stand/);
      expect(lookZeilen()).toHaveLength(0);
      schalter.an = false;
      expect((await look({ stufe: 'kandidat', bild: id })).statusCode).toBe(200);
      const z = lookZeilen()[0];
      expect(z.bilder[0].stand).toBeUndefined();
      expect(z.bilder[0].ohneStand).toBeUndefined();
      expect(z.bilder[0].herkunft).toBeUndefined();
    });
    it('an old picture with a state handed in: stored as `nachgereicht` (no bild_sha256, dirty null, the day of the candidate), shown as handed in', async () => {
      const id = await bildMit('a', null, 'Alt');
      const r = await look({ stufe: 'kandidat', bilder: [{ bild: id, stand: gitStand() }] });
      expect(r.statusCode, r.body).toBe(200);
      const b = lookZeilen()[0].bilder[0];
      expect(b.stand).toMatchObject({
        sha: H40('b'),
        quelle: 'nachgereicht',
        dirty: null,
        devRef: 'origin/dev',
        inDev: true,
      });
      expect(b.stand.bild_sha256).toBeUndefined();
      expect(b.stand.head_sha).toBeUndefined();
      expect(b.herkunft).toEqual({ art: 'nachgereicht', at: lookZeilen()[0].ts });
    });
    it('an old picture handed in "without code": stored with the reason, as handed in', async () => {
      const id = await bildMit('a', null);
      expect(
        (await look({ stufe: 'kandidat', bilder: [{ bild: id, ohneStand: { grund: 'Konzeptbild' } }] })).statusCode
      ).toBe(200);
      const b = lookZeilen()[0].bilder[0];
      expect(b.ohneStand).toEqual({ grund: 'Konzeptbild' });
      expect(b.herkunft.art).toBe('nachgereicht');
    });
    it('K18: a state handed in that contradicts the stored one is 400, naming both; the same sha (a short one too) is fine', async () => {
      const id = await bildMit('a', { stand: sidecarStand('a') });
      const r = await look({ stufe: 'kandidat', bilder: [{ bild: id, stand: gitStand(H40('b')) }] });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/Widerspruch/);
      expect(r.json().error).toContain('aaaaaaa');
      expect(r.json().error).toContain('bbbbbbb');
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: id, ohneStand: { grund: 'x' } }] })).statusCode).toBe(
        400
      );
      expect(lookZeilen()).toHaveLength(0);
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: id, stand: gitStand(H40('a')) }] })).statusCode).toBe(
        200
      );
      // the stored state stays the picture's own (the handed-in one is not taken over)
      expect(lookZeilen()[0].bilder[0].stand.quelle).toBe('sidecar');
    });
    it('a picture that says "no code" with a state handed in is 400 too', async () => {
      const id = await bildMit('a', { ohneStand: { grund: 'Konzeptbild' } });
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: id, stand: gitStand() }] })).statusCode).toBe(400);
      expect(
        (await look({ stufe: 'kandidat', bilder: [{ bild: id, ohneStand: { grund: 'anderer' } }] })).statusCode
      ).toBe(200);
      expect(lookZeilen()[0].bilder[0].ohneStand).toEqual({ grund: 'Konzeptbild' });
    });
    it(`up to ${MAX_KANDIDAT_BILDER} pictures, each with its own state; the first one is \`bild\`; one more is 400 and nothing is written`, async () => {
      const ids: string[] = [];
      for (let i = 0; i < MAX_KANDIDAT_BILDER + 1; i++)
        ids.push(await bildMit(`p${i}`, { stand: sidecarStand(`p${i}`, { sha: H40(String(i)) }) }, `Teil ${i}`));
      const neun = await look({ stufe: 'kandidat', bilder: ids.map((bild) => ({ bild })) });
      expect(neun.statusCode).toBe(400);
      expect(neun.json().error).toMatch(/at most 8/);
      expect(lookZeilen()).toHaveLength(0);
      const acht = await look({ stufe: 'kandidat', bild: ids[0], bilder: ids.slice(0, 8).map((bild) => ({ bild })) });
      expect(acht.statusCode, acht.body).toBe(200);
      const z = lookZeilen()[0];
      expect(z.bilder).toHaveLength(8);
      expect(z.bild).toBe(ids[0]);
      expect(z.bilder.map((b: any) => b.stand.sha)).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => H40(String(i))));
    });
    it('a list with a picture twice, an empty list, `bild` that is not the first picture of `bilder`: 400', async () => {
      const a = await bildMit('a', { stand: sidecarStand('a') });
      const b = await bildMit('b', { stand: sidecarStand('b') });
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: a }, { bild: a }] })).statusCode).toBe(400);
      expect((await look({ stufe: 'kandidat', bilder: [] })).statusCode).toBe(400);
      expect((await look({ stufe: 'kandidat', bild: b, bilder: [{ bild: a }, { bild: b }] })).statusCode).toBe(400);
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: randomUUID() }] })).statusCode).toBe(400);
      expect(lookZeilen()).toHaveLength(0);
    });
    it('only `bild` (the way it always was) with a stored state works: one picture in `bilder`', async () => {
      const id = await bildMit('a', { stand: sidecarStand('a') });
      expect((await look({ stufe: 'kandidat', bild: id, text: 'neuer Asphalt' })).statusCode).toBe(200);
      expect(lookZeilen()[0].bilder).toHaveLength(1);
      expect(lookZeilen()[0].text).toBe('neuer Asphalt');
    });
    it('offen takes no picture, in either form', async () => {
      const id = await bildMit('a', { stand: sidecarStand('a') });
      expect((await look({ stufe: 'offen', bilder: [{ bild: id }] })).statusCode).toBe(400);
      expect((await look({ stufe: 'offen' })).statusCode).toBe(200);
    });
  });

  describe("Joe's approval inherits the candidate as a whole (N7 point 2/3)", () => {
    it('the approval of one picture of the newest candidate takes ALL its pictures, each with its state and origin (a handed-in one keeps the candidate day)', async () => {
      const a = await bildMit('a', { stand: sidecarStand('a') }, 'Heck links');
      const b = await bildMit('b', null, 'Heck rechts');
      expect(
        (await look({ stufe: 'kandidat', bilder: [{ bild: a }, { bild: b, stand: gitStand() }] })).statusCode
      ).toBe(200);
      const kandidat = lookZeilen()[0];
      vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
      const r = await post('/look', { stufe: 'abgenommen', bild: b }, asUi);
      expect(r.statusCode, r.body).toBe(200);
      const ab = lookZeilen()[1];
      expect(ab.stufe).toBe('abgenommen');
      expect(ab.bild).toBe(a); // the first picture of the candidate, for readers that know one picture
      expect(ab.bilder.map((x: any) => x.bild)).toEqual([a, b]);
      expect(ab.bilder[0].stand.sha).toBe(H40('a'));
      expect(ab.bilder[0].herkunft).toEqual({ art: 'bild', at: '2026-12-04T10:00:00.000Z' });
      expect(ab.bilder[1].stand).toMatchObject({ quelle: 'nachgereicht', sha: H40('b') });
      expect(ab.bilder[1].herkunft).toEqual({ art: 'nachgereicht', at: kandidat.ts });
      const l = (await profil()).look;
      expect(l.abnahme.bilder).toHaveLength(2);
      expect(l.abnahme.bilder[1].herkunft.at).toBe(kandidat.ts);
    });
    it('with several candidates of one picture and DIFFERENT states, the newest candidate line counts', async () => {
      const a = await bildMit('a', null, 'Alt');
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: a, stand: gitStand(H40('c')) }] })).statusCode).toBe(
        200
      );
      vi.setSystemTime(new Date('2026-12-04T11:00:00Z'));
      expect((await look({ stufe: 'kandidat', bilder: [{ bild: a, stand: gitStand(H40('d')) }] })).statusCode).toBe(
        200
      );
      expect((await post('/look', { stufe: 'abgenommen', bild: a }, asUi)).statusCode).toBe(200);
      expect(lookZeilen()[2].bilder[0].stand.sha).toBe(H40('d'));
    });
    it('an approval of a picture no candidate line names: stored with the one picture and no state ("Stand fehlt"), nothing guessed', async () => {
      const a = await bildMit('a', { stand: sidecarStand('a') }, 'Heck');
      expect((await post('/look', { stufe: 'abgenommen', bild: a }, asUi)).statusCode).toBe(200);
      const ab = lookZeilen()[0];
      expect(ab.bilder).toEqual([{ bild: a, bildName: 'Heck' }]);
      expect((await profil()).look.abnahme.bilder[0].stand).toBeUndefined();
    });
    it('an older line (no `bilder`) reads as its one picture without a state', async () => {
      const a = await bildMit('a', { stand: sidecarStand('a') }, 'Heck');
      appendFileSync(
        msInfo.dateiPfad('neon', 'st-1'),
        `${JSON.stringify({
          v: 1,
          art: 'look',
          id: randomUUID(),
          ts: '2026-12-03T10:00:00.000Z',
          projekt: 'neon',
          key: 'st-1',
          stufe: 'kandidat',
          bild: a,
          bildName: 'Heck',
          autor: { session: OTHER, name: 'welt-w2' },
        })}\n`
      );
      const l = (await profil()).look;
      expect(l.stufe).toBe('kandidat');
      expect(l.aktuell.bild).toBe(a);
      expect(l.aktuell.bilder).toEqual([{ bild: a, bildName: 'Heck' }]);
    });
  });

  it("N7 point 5: look lines are not events of the Verlauf (it reads the cards' stations), so it stays as it was with candidates and approvals present", async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'Heck');
    expect((await look({ stufe: 'kandidat', bild: a })).statusCode).toBe(200);
    expect((await post('/look', { stufe: 'abgenommen', bild: a }, asUi)).statusCode).toBe(200);
    const v = await app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi });
    expect(v.statusCode, v.body).toBe(200);
    expect(JSON.stringify(v.json().data)).not.toMatch(/"look"|abgenommen/);
    expect(v.json().data.ereignisse).toEqual([]);
  });
});
