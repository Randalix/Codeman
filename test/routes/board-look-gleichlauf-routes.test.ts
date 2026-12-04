/**
 * @fileoverview The look of a family member or a board tile is there exactly when `lookAn` accepts the point (G2b Gleichlauf):
 * the family and the picture board decide it with the page rule inline (one tree read instead of one project map per member),
 * `lookAn` is the one check of the look routes and the profile. If a future condition is added to `lookAn` only, this test
 * fails. The same points go through all three: a page with and without `kopf.stand: "look"`, a level point, a sub point and a
 * milestone without an area. Also: a copy of a node in a folder (`haupt: false`) is no member.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { OrdnungStore } from '../../src/board/board-ordnung.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { findeFamilie, tafelStruktur } from '../../src/board/board-familie.js';
import type { Baum, BaumKnoten } from '../../src/board/board-baum.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const GF = 'cccccccc-3333-4333-8333-333333333333';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const asOther = { 'x-codeman-parent-session': OTHER };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const FELDER = [{ key: 'fahrbahn', label: 'Fahrbahn' }];
const KOPF_LOOK = [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }, { baustein: 'familie' }];
const KOPF_OHNE = [{ baustein: 'kopf' }, { baustein: 'bilder' }, { baustein: 'familie' }];
const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      koordinator: 'neon-koord',
      bereiche: [
        // a page WITH the look stage, one WITHOUT, and a level area (the level page has none)
        {
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt-w2',
          steckbrief_felder: FELDER,
          seite: KOPF_LOOK,
          uebersicht: 'tafel',
        },
        {
          key: 'autos',
          name: 'Autos',
          leitung: 'welt-w2',
          steckbrief_felder: FELDER,
          seite: KOPF_OHNE,
          uebersicht: 'tafel',
        },
        { key: 'level', name: 'Level', leitung: 'gameplay-w1', uebersicht: 'tafel' },
      ],
      meilensteine: [
        { key: 'st-1', bereich: 'strassen', name: 'Autobahn' },
        { key: 'st-2', bereich: 'strassen', name: 'Landstraße' },
        { key: 'au-1', bereich: 'autos', name: 'Das erste Auto' },
        { key: 'au-2', bereich: 'autos', name: 'Das zweite Auto' },
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'lv-08', bereich: 'level', name: 'Level 8' },
      ],
    },
  },
} as never;

describe('look of a member = what lookAn accepts (Gleichlauf)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let msInfo: MsInfoStore;

  const build = async (cfg: BoardConfig = CFG, extra: Record<string, unknown> = {}) => {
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
      () => loadProjects(cfg)
    );
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    const entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    service.punkte = punkte;
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    const ordnung = new OrdnungStore(dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      ordnung,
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
    dir = mkdtempSync(join(tmpdir(), 'board-gleichlauf-'));
    await build(CFG);
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const url = (key: string) => `/api/board/projekt/neon/meilenstein/${key}`;
  const post = (key: string, path: string, payload: unknown, headers: Record<string, string> = asUi) =>
    app.inject({ method: 'POST', url: `${url(key)}${path}`, headers, payload: payload as never });
  const get = async (key: string) => (await app.inject({ method: 'GET', url: url(key) })).json().data;
  const tafel = (bereich = 'strassen', projekt = 'neon') =>
    app.inject({ method: 'GET', url: `/api/board/projekt/${projekt}/bereich/${bereich}/tafel` });
  const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text);
  const ordner = async (name: string, bereich: string, keys: string[]) => {
    const o = await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/ordnung/ordner',
      headers: asUi,
      payload: { name, eltern: `bereich:${bereich}` } as never,
    });
    expect(o.statusCode, o.body).toBe(200);
    const key = o.json().data.key as string;
    for (let i = 0; i < keys.length; i += 50) {
      const p = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/ordnung/platz',
        headers: asUi,
        payload: { knoten: keys.slice(i, i + 50).map((k) => `punkt:${k}`), heimat: `ordner:${key}`, index: i } as never,
      });
      expect(p.statusCode, p.body).toBe(200);
    }
    return key;
  };
  /** An info entry of a member: fields, and optionally one picture with a part (name, bildart). */
  const info = async (
    key: string,
    felder: Record<string, string>,
    bild?: { name: string; bildart?: 'spiel' | 'schema' }
  ) => {
    let refs: unknown[] = [];
    let teile: unknown[] | undefined;
    let id = '';
    if (bild) {
      const m = multipartFile('b.png', 'image/png', PNG);
      const up = await app.inject({
        method: 'POST',
        url: `${url(key)}/kopie`,
        payload: m.body,
        headers: { ...asOther, 'content-type': m.contentType },
      });
      const kopie = up.json().data.kopie;
      id = kopie.id;
      refs = [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie }];
      teile = [{ name: bild.name, zustand: 'ok', bild: kopie.id, ...(bild.bildart ? { bildart: bild.bildart } : {}) }];
    }
    const r = await post(key, '/info', { felder, refs, ...(teile ? { teile } : {}) }, asOther);
    expect(r.statusCode, r.body).toBe(200);
    return id;
  };
  const look = (key: string, body: unknown, headers: Record<string, string> = asUi) =>
    post(key, '/look', body, headers);

  const asKoord = { 'x-codeman-parent-session': KOORD };
  /** Whether `lookAn` accepts the point: a look write is not refused with "no look for this point" (or as no point at all). */
  const lookAnNimmtAn = async (key: string): Promise<boolean> => {
    const r = await look(key, { stufe: 'offen' }, asKoord);
    if (r.statusCode === 200) return true;
    expect([400, 404], `${key}: ${r.body}`).toContain(r.statusCode);
    return false;
  };
  const anlegen = (body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: '/api/board/projekt/neon/punkt', headers: asKoord, payload: body as never });

  it('the three ways agree on a page with the look stage, one without, and a level point', async () => {
    await ordner('Straßentypen', 'strassen', ['st-1', 'st-2']);
    await ordner('Autotypen', 'autos', ['au-1', 'au-2']);
    await ordner('Levelfamilie', 'level', ['lv-07', 'lv-08']);
    const erwartet: Record<string, boolean> = {
      'st-1': true,
      'st-2': true,
      'au-1': false,
      'au-2': false,
      'lv-07': false,
      'lv-08': false,
    };
    for (const [key, soll] of Object.entries(erwartet)) {
      // 1. lookAn itself
      expect(await lookAnNimmtAn(key), `lookAn ${key}`).toBe(soll);
      // 2. the profile answer
      expect((await get(key)).look !== undefined, `profile ${key}`).toBe(soll);
    }
    // 3. the picture board of each area: a member has a look exactly when lookAn accepts it
    for (const bereich of ['strassen', 'autos', 'level']) {
      const t = (await tafel(bereich)).json().data;
      const mitglieder = [...t.familien.flatMap((f: any) => f.mitglieder), ...t.ohneOrdner];
      expect(mitglieder.length, bereich).toBe(2);
      for (const m of mitglieder) expect(m.look !== undefined, `tafel ${m.key}`).toBe(erwartet[m.key]);
    }
    // 4. the family on the page of a member (blocks `familie` on the strassen and autos pages)
    for (const key of ['st-1', 'au-1']) {
      const f = (await get(key)).familie;
      expect(f, key).toBeTruthy();
      for (const m of f.mitglieder) expect(m.look !== undefined, `familie ${m.key}`).toBe(erwartet[m.key]);
    }
  });

  // F1 (fahrzeug-abnahme, Nachtrag 7): lookAn takes a sub-point under a milestone now (a check point); a milestone without an area and a
  // sub-point without a milestone parent are still refused. No family or board lists any of them.
  it('a sub point under a milestone takes a look (F1), a milestone without an area and a loose sub point do not; no family or board lists them', async () => {
    expect((await anlegen({ key: 'st-unter', name: 'Unter', art: 'unterpunkt', eltern: 'st-1' })).statusCode).toBe(200);
    expect((await anlegen({ key: 'frei-1', name: 'Frei', art: 'meilenstein' })).statusCode).toBe(200);
    await ordner('Straßentypen', 'strassen', ['st-1', 'st-2']);
    expect((await anlegen({ key: 'st-lose', name: 'Lose', art: 'unterpunkt', bereich: 'strassen' })).statusCode).toBe(
      200
    );
    expect(await lookAnNimmtAn('st-unter')).toBe(true);
    expect(await lookAnNimmtAn('st-lose')).toBe(false);
    expect(await lookAnNimmtAn('frei-1')).toBe(false);
    const t = (await tafel('strassen')).json().data;
    const keys = [...t.familien.flatMap((f: any) => f.mitglieder), ...t.ohneOrdner].map((m: any) => m.key);
    expect(keys).not.toContain('st-unter');
    expect(keys).not.toContain('frei-1');
    expect((await get('st-1')).familie.mitglieder.map((m: any) => m.key)).toEqual(['st-1', 'st-2']);
  });
});

describe('a copy in a folder is no member (K1)', () => {
  const knoten = (
    id: string,
    art: string,
    name: string,
    over: Partial<BaumKnoten> = {},
    kinder: BaumKnoten[] = []
  ): BaumKnoten =>
    ({
      key: id,
      id,
      art,
      name,
      status: null,
      haupt: true,
      punktArt: null,
      artName: null,
      thema: false,
      textStand: null,
      gruppe: null,
      anzahl: 0,
      erledigtTw: false,
      zaehler: { offen: 0, erledigt: 0 },
      bezuege: [],
      kinder,
      ...over,
    }) as BaumKnoten;
  const baum = (): Baum => ({
    projekt: 'neon',
    name: 'Neon',
    summe: { punkte: 0, karten: 0, bezuege: 0, stellen: 0 },
    wurzeln: [
      knoten('bereich:strassen', 'bereich', 'Straßen', {}, [
        knoten('ordner:fam', 'ordner', 'Familie', {}, [
          knoten('punkt:st-1', 'meilenstein', 'Echt'),
          // the same milestone shown a second time: a copy (reference row), not a member
          knoten('punkt:st-2', 'meilenstein', 'Kopie', { haupt: false }),
          knoten('punkt:st-3', 'meilenstein', 'Auch echt'),
        ]),
        knoten('punkt:st-4', 'meilenstein', 'Ohne Ordner'),
        knoten('punkt:st-5', 'meilenstein', 'Kopie ohne Ordner', { haupt: false }),
      ]),
    ],
  });
  it('the family lists only the main nodes; a copy has no family of its own', () => {
    const f = findeFamilie(baum(), 'st-1');
    expect(f?.mitglieder.map((m) => m.key)).toEqual(['st-1', 'st-3']);
    expect(findeFamilie(baum(), 'st-2')).toBeNull();
  });
  it("the board: the folder's members and the ones without a folder are main nodes only", () => {
    const t = tafelStruktur(baum(), 'strassen');
    expect(t.familien[0].mitglieder.map((m) => m.key)).toEqual(['st-1', 'st-3']);
    expect(t.ohneOrdner.map((m) => m.key)).toEqual(['st-4']);
  });
});
