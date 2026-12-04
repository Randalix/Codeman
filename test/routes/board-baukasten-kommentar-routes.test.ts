/**
 * @fileoverview Comments on any milestone with an area (page builder G0b): `kommentarPunkt` (level / block page), the
 * kind `merkmal`, the page type bearing the kind (checked when writing only), a picture without a place on a block page,
 * the report "Merkmal „…“", status and the id search for non-level points, the catch-up at start, the older reader.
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
import { parseKommentarZeile as altParse } from '../fixtures/board-ms-kommentar-e0189b01.js';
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
        { key: 'level', name: 'Level', leitung: 'gameplay-w1' },
        {
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt-w2',
          steckbrief_felder: [
            { key: 'fahrbahn', label: 'Fahrbahn' },
            { key: 'leitplanken', label: 'Leitplanken' },
            { key: 'licht', label: 'Licht' },
          ],
        },
        {
          key: 'viertel',
          name: 'Viertel',
          steckbrief_felder: [
            { key: 'licht', label: 'Licht' },
            { key: 'fahrbahn', label: 'Fahrbahn' },
          ],
          // no `bilder` block, and `merkmale` only names `licht`
          seite: [{ baustein: 'kopf' }, { baustein: 'merkmale', felder: ['licht'] }, { baustein: 'kinder' }],
        },
        {
          key: 'autos',
          name: 'Autos',
          leitung: 'welt-w2',
          steckbrief_felder: [
            { key: 'modell', label: 'Modell' },
            { key: 'antrieb', label: 'Antrieb' },
          ],
          // only pictures: no `merkmale` block
          seite: [{ baustein: 'kopf' }, { baustein: 'bilder' }],
        },
      ],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'st-1', bereich: 'strassen', name: 'Autobahn' },
        { key: 'vi-1', bereich: 'viertel', name: 'Altstadt' },
        { key: 'au-1', bereich: 'autos', name: 'Das erste Auto' },
      ],
    },
  },
} as never;

const vorbereiten = (p: string) => mkdirSync(dirname(p), { recursive: true });

describe('comments on block pages (routes)', () => {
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

  const url = (key = 'st-1') => `/api/board/projekt/neon/meilenstein/${key}`;
  const post = (path: string, payload: unknown, headers: Record<string, string> = asUi, key = 'st-1') =>
    app.inject({ method: 'POST', url: `${url(key)}${path}`, headers, payload: payload as never });
  const joe = (payload: Record<string, unknown>, key = 'st-1') =>
    post(
      '/kommentar',
      { typ: 'kommentar', text: 'Zu hell', anker: { teil: 'merkmal', ref: 'licht' }, ...payload },
      asUi,
      key
    );
  const st = (id: string, payload: unknown, headers: Record<string, string> = asOther) =>
    app.inject({
      method: 'POST',
      url: `/api/board/projekt/neon/kommentar/${id}/status`,
      headers,
      payload: payload as never,
    });
  const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text);
  const konzeptSpy = () => vi.spyOn(msInfo, 'readKonzept');
  /** A picture of the point: uploaded by the area's lead, named by a part (with a metre, which a block page must ignore). */
  const bildAnlegen = async (key = 'st-1') => {
    const m = multipartFile('b.png', 'image/png', PNG);
    const up = await app.inject({
      method: 'POST',
      url: `${url(key)}/kopie`,
      payload: m.body,
      headers: { ...asOther, 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie;
    const info = await post(
      '/info',
      {
        felder: { licht: 'orange' },
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }],
        teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id, m: 640 }],
      },
      asOther,
      key
    );
    expect(info.statusCode, info.body).toBe(200);
    return kopie.id as string;
  };

  describe('which points carry comments (kommentarPunkt)', () => {
    it('lv-07 is a level point: its three kinds as before', async () => {
      expect((await joe({ anker: { teil: 'karte', m: 100 } }, 'lv-07')).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-07')[0].anker).toEqual({ teil: 'karte', m: 100 });
    });
    it('a milestone with an area (st-1) is a block point', async () => {
      const r = await joe({});
      expect(r.statusCode, r.body).toBe(200);
      expect(kk.alle('neon', 'st-1')).toHaveLength(1);
    });
    it('unknown point: 404; a malformed key: 400', async () => {
      expect((await joe({}, 'st-99')).statusCode).toBe(404);
      expect((await joe({}, 'ST_1!')).statusCode).toBe(400);
    });
    // F1 (fahrzeug-abnahme, Nachtrag 7, W5): a sub-point WITHOUT thema under a milestone with an area is a comment point now; a TOPIC is not
    // (as before), and a plain one without such a parent is unknown (404).
    it('a plain sub point under a milestone is a comment point; a topic is not (400); a loose one is unknown (404)', async () => {
      const p = (body: Record<string, unknown>) =>
        app.inject({ method: 'POST', url: '/api/board/projekt/neon/punkt', headers: asKoord, payload: body as never });
      const a = await p({ key: 'st-thema', name: 'Thema', art: 'unterpunkt', eltern: 'st-1', thema: true });
      expect(a.statusCode, a.body).toBe(200);
      const b = await p({ key: 'st-unter', name: 'Unter', art: 'unterpunkt', eltern: 'st-1' });
      expect(b.statusCode, b.body).toBe(200);
      expect((await joe({}, 'st-thema')).statusCode).toBe(400);
      expect((await joe({}, 'st-unter')).statusCode).toBe(200);
      const d = await p({ key: 'st-lose', name: 'Lose', art: 'unterpunkt', bereich: 'strassen' });
      expect(d.statusCode, d.body).toBe(200);
      expect((await joe({}, 'st-lose')).statusCode).toBe(404);
      const e = await p({
        key: 'st-lose-thema',
        name: 'Lose Thema',
        art: 'unterpunkt',
        bereich: 'strassen',
        thema: true,
      });
      expect(e.statusCode, e.body).toBe(200);
      expect((await joe({}, 'st-lose-thema')).statusCode).toBe(400);
      // a milestone made through the point store counts
      const c = await p({ key: 'st-neu', name: 'Neu', art: 'meilenstein', bereich: 'strassen' });
      expect(c.statusCode, c.body).toBe(200);
      expect((await joe({}, 'st-neu')).statusCode).toBe(200);
    });
    it('who may write is unchanged: a session header, no UI marker, a foreign origin are 403 on a block point too', async () => {
      const body = { typ: 'kommentar', text: 'x', anker: { teil: 'merkmal', ref: 'licht' } };
      expect((await post('/kommentar', body, { ...asUi, ...asOther })).statusCode).toBe(403);
      expect((await post('/kommentar', body, {})).statusCode).toBe(403);
      expect((await post('/kommentar', body, { ...asUi, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
      expect(kk.alle('neon', 'st-1')).toHaveLength(0);
    });
  });

  describe('kind merkmal', () => {
    it('a field of the area: stored with its label, no place', async () => {
      expect((await joe({ anker: { teil: 'merkmal', ref: 'leitplanken' } })).statusCode).toBe(200);
      expect(kk.alle('neon', 'st-1')[0].anker).toEqual({ teil: 'merkmal', ref: 'leitplanken', refText: 'Leitplanken' });
    });
    it('a field of another area, a malformed key, no ref: 400', async () => {
      for (const ref of ['strecke', 'modell', 'Böse', '', 5, null]) {
        expect((await joe({ anker: { teil: 'merkmal', ref } })).statusCode, String(ref)).toBe(400);
      }
      expect((await joe({ anker: { teil: 'merkmal' } })).statusCode).toBe(400);
      expect(kk.alle('neon', 'st-1')).toHaveLength(0);
    });
    it('with a place or a picture: 400', async () => {
      for (const extra of [{ m: 5 }, { xz: [1, 2] }, { bild: randomUUID() }, { m_bis: 9 }])
        expect((await joe({ anker: { teil: 'merkmal', ref: 'licht', ...extra } })).statusCode).toBe(400);
    });
    it('with a drawing: 400', async () => {
      const r = await joe({
        typ: 'aenderung',
        zeichnung: { v: 1, striche: [[0.1, 0.1, 0.5, 0.5]] },
      });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/drawing/);
    });
    it('a `merkmale` block that names `felder` limits the fields to those', async () => {
      expect((await joe({ anker: { teil: 'merkmal', ref: 'fahrbahn' } }, 'vi-1')).statusCode).toBe(400);
      expect((await joe({ anker: { teil: 'merkmal', ref: 'licht' } }, 'vi-1')).statusCode).toBe(200);
    });
    it('a page without a `merkmale` block bears no merkmal (au-1)', async () => {
      const r = await joe({ anker: { teil: 'merkmal', ref: 'modell' } }, 'au-1');
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/no block/);
    });
    it('a level point: merkmal is 400, its own kinds work as before', async () => {
      expect((await joe({ anker: { teil: 'merkmal', ref: 'ziel' } }, 'lv-07')).statusCode).toBe(400);
      expect((await joe({ anker: { teil: 'karte', m: 5 } }, 'lv-07')).statusCode).toBe(200);
    });
  });

  describe('the page type bears the kind (checked when writing)', () => {
    it('karte and konzept at a block point: 400, BEFORE a map or a concept is read', async () => {
      const kz = konzeptSpy();
      kartenGelesen = 0;
      for (const anker of [
        { teil: 'karte', m: 5 },
        { teil: 'karte', xz: [1, 2] },
        { teil: 'konzept', ref: 'spieltyp' },
      ]) {
        const r = await joe({ anker });
        expect(r.statusCode, JSON.stringify(anker)).toBe(400);
        expect(r.json().error).toMatch(/no block/);
      }
      expect(kartenGelesen).toBe(0);
      expect(kz).not.toHaveBeenCalled();
      expect(kk.alle('neon', 'st-1')).toHaveLength(0);
    });
    it('a page without a `bilder` block bears no picture (vi-1)', async () => {
      const r = await joe({ anker: { teil: 'bild', bild: randomUUID() } }, 'vi-1');
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/no block/);
    });
    it('an unknown kind keeps its own message', async () => {
      expect((await joe({ anker: { teil: 'zauber' } })).json().error).toMatch(/anker.teil/);
    });
    it('the standard page (st-1: no `seite`) bears both picture and merkmal', async () => {
      const bild = await bildAnlegen();
      expect((await joe({ anker: { teil: 'bild', bild } })).statusCode).toBe(200);
      expect((await joe({})).statusCode).toBe(200);
    });
    it('stored comments stay readable when the block is gone later (reading checks no page type)', async () => {
      await joe({ anker: { teil: 'merkmal', ref: 'licht' } }, 'vi-1');
      // the area’s page changes: no `merkmale` block any more
      const cfg = CFG as unknown as { projekte: { neon: { bereiche: { key: string; seite?: unknown }[] } } };
      cfg.projekte.neon.bereiche.find((b) => b.key === 'viertel')!.seite = [{ baustein: 'kopf' }];
      const r = await app.inject({ method: 'GET', url: `${url('vi-1')}/kommentare` });
      expect(r.statusCode).toBe(200);
      expect(r.json().data.kommentare).toHaveLength(1);
      expect(r.json().data.kommentare[0].ort).toBe('Merkmal „Licht“');
      // … but a new one is refused
      expect((await joe({ anker: { teil: 'merkmal', ref: 'licht' } }, 'vi-1')).statusCode).toBe(400);
      cfg.projekte.neon.bereiche.find((b) => b.key === 'viertel')!.seite = [
        { baustein: 'kopf' },
        { baustein: 'merkmale', felder: ['licht'] },
        { baustein: 'kinder' },
      ];
    });
  });

  describe('a picture on a block page', () => {
    it('without a place: no m/m_bis from the part, the part’s name is kept', async () => {
      const bild = await bildAnlegen();
      const r = await joe({ anker: { teil: 'bild', bild } });
      expect(r.statusCode, r.body).toBe(200);
      expect(kk.alle('neon', 'st-1')[0].anker).toEqual({ teil: 'bild', bild, refText: 'Tunnel' });
    });
    it('with m, m_bis or xz: 400', async () => {
      const bild = await bildAnlegen();
      for (const extra of [{ m: 640 }, { m_bis: 700 }, { xz: [1, 2] }])
        expect((await joe({ anker: { teil: 'bild', bild, ...extra } })).statusCode).toBe(400);
    });
    it('a picture of another point or an unknown id: 400', async () => {
      await bildAnlegen();
      expect((await joe({ anker: { teil: 'bild', bild: randomUUID() } })).statusCode).toBe(400);
    });
    it('with a drawing (rules Z1-Z3 as before): the original comes from the point, the vector is checked', async () => {
      const bild = await bildAnlegen();
      const r = await joe({
        typ: 'aenderung',
        text: 'Hier ändern',
        anker: { teil: 'bild', bild },
        zeichnung: { v: 1, striche: [[0.1, 0.1, 0.5, 0.5]] },
      });
      expect(r.statusCode, r.body).toBe(200);
      const k = kk.alle('neon', 'st-1')[0];
      expect(k.zeichnung?.striche).toHaveLength(1);
      expect(k.anker.bildRef?.id).toBe(bild);
      const bad = await joe({
        typ: 'aenderung',
        anker: { teil: 'bild', bild },
        zeichnung: { v: 1, striche: [[0.1, 2, 0.5, 0.5]] },
      });
      expect(bad.statusCode).toBe(400);
      // a plain comment may not carry a drawing
      const kommentar = await joe({
        anker: { teil: 'bild', bild },
        zeichnung: { v: 1, striche: [[0.1, 0.1, 0.5, 0.5]] },
      });
      expect(kommentar.statusCode).toBe(400);
    });
    it('on a level page the picture keeps its metre, as before', async () => {
      const bild = await bildAnlegen('st-1');
      void bild;
      const m = multipartFile('b.png', 'image/png', PNG);
      const up = await app.inject({
        method: 'POST',
        url: `${url('lv-07')}/kopie`,
        payload: m.body,
        headers: { ...asLead, 'content-type': m.contentType },
      });
      const kopie = up.json().data.kopie;
      await post(
        '/info',
        {
          felder: { stand: 'x' },
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }],
          teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id, m: 640 }],
        },
        asLead,
        'lv-07'
      );
      expect((await joe({ anker: { teil: 'bild', bild: kopie.id } }, 'lv-07')).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-07')[0].anker).toEqual({ teil: 'bild', bild: kopie.id, m: 640 });
    });
  });

  describe('hints of the lead (G0b-2)', () => {
    it('at st-1 only on a picture or a feature; karte and konzept are 400', async () => {
      const bild = await bildAnlegen();
      const hint = (anker: unknown) => post('/hinweis', { text: 'Achtung', anker }, asOther);
      expect((await hint({ teil: 'karte', m: 5 })).statusCode).toBe(400);
      expect((await hint({ teil: 'konzept', ref: 'spieltyp' })).statusCode).toBe(400);
      expect((await hint({ teil: 'merkmal', ref: 'licht' })).statusCode).toBe(200);
      expect((await hint({ teil: 'bild', bild })).statusCode).toBe(200);
      const alle = kk.alle('neon', 'st-1');
      expect(alle.map((k) => k.typ)).toEqual(['hinweis', 'hinweis']);
      expect(alle[0].anker).toMatchObject({ teil: 'merkmal', ref: 'licht' });
    });
    it('only the lead of the area; a session of another area is 403', async () => {
      expect((await post('/hinweis', { text: 'x', anker: { teil: 'merkmal', ref: 'licht' } }, asLead)).statusCode).toBe(
        403
      );
    });
  });

  describe('status and the id search for a block point', () => {
    it('the lead sets a status by the kid; the search finds the point', async () => {
      await joe({ typ: 'aenderung', anker: { teil: 'merkmal', ref: 'leitplanken' } });
      const k = kk.alle('neon', 'st-1')[0];
      const r = await st(k.id.slice(0, 8), { status: 'erledigt', text: 'Leitplanken sind jetzt hell.' });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.key).toBe('st-1');
      expect(kk.finde('neon', 'st-1', k.id)).toMatchObject({
        status: 'erledigt',
        antwort: 'Leitplanken sind jetzt hell.',
      });
      // a session of another area may not
      expect((await st(k.id.slice(0, 8), { status: 'gesehen' }, asLead)).statusCode).toBe(403);
    });
    it('GET one comment and its picture view work for a block point', async () => {
      const bild = await bildAnlegen();
      await joe({
        typ: 'aenderung',
        anker: { teil: 'bild', bild },
        zeichnung: { v: 1, striche: [[0.1, 0.1, 0.5, 0.5]] },
      });
      const k = kk.alle('neon', 'st-1')[0];
      const g = await app.inject({
        method: 'GET',
        url: `/api/board/projekt/neon/kommentar/${k.id.slice(0, 8)}`,
        headers: asOther,
      });
      expect(g.statusCode, g.body).toBe(200);
      expect(g.json().data.key).toBe('st-1');
      const o = await app.inject({
        method: 'GET',
        url: `/api/board/projekt/neon/kommentar/${k.id.slice(0, 8)}/bild?original=1`,
        headers: asOther,
      });
      expect(o.statusCode, o.body).toBe(200);
      expect(o.json().data.art).toBe('original');
    });
    it('an id that is found only at a point that cannot carry comments is unknown', async () => {
      // a stray comment file of a point without an area is not found
      const id = randomUUID();
      const p = msInfo.dateiPfad('neon', 'st-thema');
      vorbereiten(p);
      appendFileSync(
        p,
        JSON.stringify({
          v: 1,
          art: 'kommentar',
          id,
          at: new Date().toISOString(),
          projekt: 'neon',
          key: 'st-thema',
          text: 'x',
          typ: 'kommentar',
          anker: { teil: 'merkmal', ref: 'licht' },
          autor: { session: '', name: 'Joe' },
          joe: true,
          quelle: 'board-klick',
        }) + '\n'
      );
      expect((await st(id.slice(0, 8), { status: 'gesehen' })).statusCode).toBe(404);
    });
  });

  describe('report', () => {
    it('Merkmal „Leitplanken“ goes to the area’s lead', async () => {
      await joe({ typ: 'aenderung', text: 'Heller', anker: { teil: 'merkmal', ref: 'leitplanken' } });
      await app.close();
      const lines = inbox(OTHER);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('[Board] st-1 Merkmal „Leitplanken“: „Heller“ (Joe, Änderungswunsch)');
      expect(lines[0]).toContain('Das Board ändert nichts selbst');
      expect(inbox(LEAD)).toHaveLength(0);
    });
    it('a picture without a number is named: Bild „Tunnel“', async () => {
      const bild = await bildAnlegen();
      await joe({ text: 'Zu dunkel', anker: { teil: 'bild', bild } });
      await app.close();
      expect(inbox(OTHER)[0]).toContain('[Board] st-1 Bild „Tunnel“: „Zu dunkel“ (Joe, Kommentar)');
    });
    it('an area without a lead: the GF gets it with the reason', async () => {
      await joe({ anker: { teil: 'merkmal', ref: 'licht' } }, 'vi-1');
      await app.close();
      expect(inbox(GF)).toHaveLength(1);
      expect(inbox(GF)[0]).toContain('Merkmal „Licht“');
      expect(kk.gemeldetAn('neon', 'vi-1', kk.alle('neon', 'vi-1')[0].id)?.grund).toMatch(
        /Bereich viertel hat keine laufende Leitung/
      );
    });
    it('the CLI list names the same place (ort)', async () => {
      await joe({ anker: { teil: 'merkmal', ref: 'licht' } });
      const r = await app.inject({ method: 'GET', url: `${url()}/kommentare` });
      expect(r.json().data.kommentare[0].ort).toBe('Merkmal „Licht“');
    });
  });

  describe('undo and the bundle', () => {
    it('Joe takes a block comment back within 24 h; the lead is told when it was reported already', async () => {
      await joe({});
      const k = kk.alle('neon', 'st-1')[0];
      expect((await post(`/kommentar/${k.id}/zurueck`, {})).statusCode).toBe(200);
      expect(kk.finde('neon', 'st-1', k.id)!.status).toBe('zurueckgezogen');
      expect((await post(`/kommentar/${k.id}/zurueck`, {})).statusCode).toBe(409);
      await app.close();
      expect(inbox(OTHER)).toHaveLength(0);
    });
    it('after a status the undo is refused; a session cannot take it back', async () => {
      await joe({});
      const k = kk.alle('neon', 'st-1')[0];
      expect((await post(`/kommentar/${k.id}/zurueck`, {}, { ...asUi, ...asOther })).statusCode).toBe(403);
      await st(k.id.slice(0, 8), { status: 'gesehen' });
      expect((await post(`/kommentar/${k.id}/zurueck`, {})).statusCode).toBe(409);
    });
    it('several in a row come as one line', async () => {
      await joe({});
      await joe({ anker: { teil: 'merkmal', ref: 'leitplanken' } });
      await app.close();
      expect(inbox(OTHER)).toHaveLength(1);
      expect(inbox(OTHER)[0]).toMatch(/2 neue Kommentare/);
    });
  });

  describe('catch-up at start for a block point', () => {
    it('an unreported comment on st-1 is put back in the bundle and reported once', async () => {
      await app.close();
      const p = new MsInfoStore(dir).dateiPfad('neon', 'st-1');
      vorbereiten(p);
      const id = randomUUID();
      appendFileSync(
        p,
        JSON.stringify({
          v: 1,
          art: 'kommentar',
          id,
          at: new Date().toISOString(),
          projekt: 'neon',
          key: 'st-1',
          text: 'Zu hell',
          typ: 'aenderung',
          anker: { teil: 'merkmal', ref: 'licht', refText: 'Licht' },
          autor: { session: '', name: 'Joe' },
          joe: true,
          quelle: 'board-klick',
        }) + '\n'
      );
      agentInbox.resetForTests();
      await build();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setTimeout(r, 20));
      await app.close();
      const lines = inbox(OTHER);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('Merkmal „Licht“');
      expect(lines[0]).toContain('nachgesendet nach Neustart');
    });
  });

  describe('the older reader (B6)', () => {
    it('the reader of e0189b01 drops a `merkmal` line without a crash and reads the rest', async () => {
      await joe({});
      const bild = await bildAnlegen();
      await joe({ anker: { teil: 'bild', bild } });
      const datei = msInfo.dateiPfad('neon', 'st-1');
      const text = readFileSync(datei, 'utf8');
      expect(text).toContain('"teil":"merkmal"');
      const zeilen = text.split('\n').filter((l) => l.trim());
      const alt = zeilen.map((l) => altParse(l, 'neon', 'st-1'));
      const merkmale = zeilen.filter((l) => l.includes('"teil":"merkmal"'));
      expect(merkmale).toHaveLength(1);
      for (const [i, l] of zeilen.entries()) {
        if (l.includes('"teil":"merkmal"')) expect(alt[i]).toBeNull();
        else if (l.includes('"art":"kommentar"')) expect(alt[i]?.art).toBe('kommentar');
      }
      // and the new reader reads both
      expect(kk.alle('neon', 'st-1')).toHaveLength(2);
    });
  });
});
