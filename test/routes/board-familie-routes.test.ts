/**
 * @fileoverview Families and the picture board of an area (G2b, routes): `familie` in the profile answer of a page with the
 * block `familie` (the folder as family, members in tree order, the parent type from the field `gemeinsam`, the tile picture
 * rule, no inheritance, bounds), the picture board `…/bereich/:b/tafel` (404 without `uebersicht: "tafel"`, numbers, order,
 * bounds, what was left out), a comment at a tile lands at the MEMBER, and `merkmal` `gemeinsam` needs the block and the field.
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
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const GF = 'cccccccc-3333-4333-8333-333333333333';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const asOther = { 'x-codeman-parent-session': OTHER };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const FELDER = [
  { key: 'fahrbahn', label: 'Fahrbahn' },
  { key: 'gemeinsam', label: 'Was alle gemeinsam haben' },
  { key: 'unterschied', label: 'Unterschied' },
];
const FAMILIEN_SEITE = [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }, { baustein: 'familie' }];
const meilensteine = (bereich: string, keys: string[]) => keys.map((key) => ({ key, bereich, name: `Typ ${key}` }));
const cfgMit = (keysStrassen: string[], over: Record<string, unknown> = {}): BoardConfig =>
  ({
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
            steckbrief_felder: FELDER,
            seite: FAMILIEN_SEITE,
            uebersicht: 'tafel',
            ...over,
          },
          { key: 'viertel', name: 'Viertel', leitung: 'welt-w2', steckbrief_felder: FELDER, seite: FAMILIEN_SEITE },
          // a page without the block `familie`, and no `uebersicht`
          {
            key: 'autos',
            name: 'Autos',
            leitung: 'welt-w2',
            steckbrief_felder: FELDER,
            seite: [{ baustein: 'kopf' }, { baustein: 'bilder' }],
          },
          // the area has no field `gemeinsam`
          {
            key: 'ohnegem',
            name: 'Ohne gemeinsam',
            leitung: 'welt-w2',
            steckbrief_felder: [{ key: 'fahrbahn', label: 'Fahrbahn' }],
            seite: [{ baustein: 'kopf' }, { baustein: 'bilder' }, { baustein: 'familie' }],
          },
        ],
        meilensteine: [
          ...meilensteine('strassen', keysStrassen),
          ...meilensteine('viertel', ['vi-1', 'vi-2']),
          ...meilensteine('autos', ['au-1', 'au-2']),
          ...meilensteine('ohnegem', ['og-1', 'og-2']),
        ],
      },
    },
  }) as never;
const KEYS = ['st-1', 'st-2', 'st-3', 'st-4', 'st-5'];

describe('families and the picture board (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let msInfo: MsInfoStore;

  const build = async (cfg: BoardConfig = cfgMit(KEYS), extra: Record<string, unknown> = {}) => {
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
    dir = mkdtempSync(join(tmpdir(), 'board-familie-'));
    await build();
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
      refs = [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }];
      teile = [{ name: bild.name, zustand: 'ok', bild: kopie.id, ...(bild.bildart ? { bildart: bild.bildart } : {}) }];
    }
    const r = await post(key, '/info', { felder, refs, ...(teile ? { teile } : {}) }, asOther);
    expect(r.statusCode, r.body).toBe(200);
    return id;
  };
  const look = (key: string, body: unknown, headers: Record<string, string> = asUi) =>
    post(key, '/look', body, headers);

  describe('`familie` in the profile answer', () => {
    it('no folder: no field; a page without the block: no field, even in a folder', async () => {
      expect((await get('st-1')).familie).toBeUndefined();
      await ordner('Autos', 'autos', ['au-1', 'au-2']);
      expect((await get('au-1')).familie).toBeUndefined();
    });
    it('the folder is the family: its milestones in tree order, no parent type without `gemeinsam`', async () => {
      await ordner('Autobahnen', 'strassen', ['st-3', 'st-1', 'st-2']);
      const f = (await get('st-1')).familie;
      expect(f.ordner).toMatchObject({ name: 'Autobahnen' });
      expect(f.mitglieder.map((m: any) => m.key)).toEqual(['st-3', 'st-1', 'st-2']);
      expect(f.mitglieder[0].titel).toBe('Typ st-3');
      expect(f.eltern).toBeNull();
      expect(f.gemeinsam).toBeNull();
      expect(f.warnung).toBeUndefined();
      // the same family from the sibling's page
      expect((await get('st-2')).familie.mitglieder.map((m: any) => m.key)).toEqual(['st-3', 'st-1', 'st-2']);
    });
    it("only the milestones directly in the folder (a sub folder's are not members); a milestone in no folder is in no family", async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      await ordner('Landstraßen', 'strassen', ['st-3']);
      expect((await get('st-1')).familie.mitglieder.map((m: any) => m.key)).toEqual(['st-1', 'st-2']);
      expect((await get('st-3')).familie.mitglieder.map((m: any) => m.key)).toEqual(['st-3']);
      expect((await get('st-4')).familie).toBeUndefined();
    });
    it('the parent type: the one member whose `gemeinsam` is filled; its text comes with the answer', async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2', 'st-3']);
      await info('st-2', { gemeinsam: 'Zwei Spuren je Richtung; Leitplanke mittig' });
      const f = (await get('st-1')).familie;
      expect(f.eltern).toBe('st-2');
      expect(f.gemeinsam).toBe('Zwei Spuren je Richtung; Leitplanke mittig');
      expect(f.warnung).toBeUndefined();
    });
    it('several carry `gemeinsam`: the first in tree order counts, the answer carries a warning with its title', async () => {
      await ordner('Autobahnen', 'strassen', ['st-3', 'st-1', 'st-2']);
      await info('st-1', { gemeinsam: 'eins' });
      await info('st-3', { gemeinsam: 'drei' });
      const f = (await get('st-2')).familie;
      expect(f.eltern).toBe('st-3');
      expect(f.gemeinsam).toBe('drei');
      expect(f.warnung).toBe('Mehrere Typen tragen ‚gemeinsam‘, es gilt Typ st-3');
    });
    it('the area has no field `gemeinsam`: a family without rules', async () => {
      await ordner('Ohne', 'ohnegem', ['og-1', 'og-2']);
      const f = (await get('og-1')).familie;
      expect(f.eltern).toBeNull();
      expect(f.mitglieder).toHaveLength(2);
    });
    it('a member of another area is not in the family', async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      await ordner('Altstadt', 'viertel', ['vi-1', 'vi-2']);
      const keys = (await get('st-1')).familie.mitglieder.map((m: any) => m.key);
      expect(keys).toEqual(['st-1', 'st-2']);
      expect((await get('vi-1')).familie.mitglieder.map((m: any) => m.key)).toEqual(['vi-1', 'vi-2']);
    });
    it('the sentence `unterschied` comes with the member', async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      await info('st-2', { unterschied: 'Mit Tunnel' });
      const m = (await get('st-1')).familie.mitglieder;
      expect(m[0].unterschied).toBeUndefined();
      expect(m[1].unterschied).toBe('Mit Tunnel');
    });
    it('more than 40 members: 40 and `weitere` with the rest', async () => {
      const keys = Array.from({ length: 45 }, (_, i) => `t-${String(i).padStart(2, '0')}`);
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), 'board-familie-'));
      await build(cfgMit(keys));
      await ordner('Viele', 'strassen', keys);
      const f = (await get('t-00')).familie;
      expect(f.mitglieder).toHaveLength(40);
      expect(f.weitere).toBe(5);
      expect(f.mitglieder.at(-1).key).toBe('t-39');
    });
  });

  describe('the tile picture', () => {
    beforeEach(async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2', 'st-3']);
    });
    const mitglied = async (key: string, von = 'st-1') =>
      (await get(von)).familie.mitglieder.find((m: any) => m.key === key);
    it('none: no picture (no placeholder in the data)', async () => {
      expect((await mitglied('st-2')).bild).toBeUndefined();
    });
    it('the newest play picture (`spiel`) of the member; a schema picture does not count', async () => {
      const spiel = await info('st-2', {}, { name: 'Fahrt', bildart: 'spiel' });
      await info('st-3', {}, { name: 'Zeichnung', bildart: 'schema' });
      expect((await mitglied('st-2')).bild).toEqual({ id: spiel, name: 'Fahrt' });
      expect((await mitglied('st-3')).bild).toBeUndefined();
    });
    it('K1: an older entry with a play picture and a newer one without: no picture', async () => {
      await info('st-2', {}, { name: 'Alt', bildart: 'spiel' });
      await info('st-2', {}, { name: 'Neu', bildart: 'schema' });
      expect((await mitglied('st-2')).bild).toBeUndefined();
    });
    it('the last play part of the newest entry with parts wins over an earlier one of the same entry', async () => {
      const m = multipartFile('b.png', 'image/png', PNG);
      const hoch = async () => {
        const up = await app.inject({
          method: 'POST',
          url: `${url('st-2')}/kopie`,
          payload: m.body,
          headers: { ...asOther, 'content-type': m.contentType },
        });
        return up.json().data.kopie;
      };
      const k1 = await hoch();
      const k2 = await hoch();
      const r = await post(
        'st-2',
        '/info',
        {
          felder: {},
          refs: [
            { art: 'datei', host: 'albus', pfad: '/x/1.png', kopie: k1, ohneStand: { grund: 'Testbild ohne Code' } },
            { art: 'datei', host: 'albus', pfad: '/x/2.png', kopie: k2, ohneStand: { grund: 'Testbild ohne Code' } },
          ],
          teile: [
            { name: 'Erst', zustand: 'ok', bild: k1.id, bildart: 'spiel' },
            { name: 'Zuletzt', zustand: 'ok', bild: k2.id, bildart: 'spiel' },
          ],
        },
        asOther
      );
      expect(r.statusCode, r.body).toBe(200);
      expect((await mitglied('st-2')).bild).toEqual({ id: k2.id, name: 'Zuletzt' });
    });
    it('the picture of a valid approval comes first, whatever play pictures there are', async () => {
      await info('st-2', {}, { name: 'Fahrt', bildart: 'spiel' });
      const schema = await info('st-2', {}, { name: 'Schema', bildart: 'schema' });
      expect((await mitglied('st-2')).bild).toBeUndefined();
      const r = await look('st-2', { stufe: 'abgenommen', bild: schema });
      expect(r.statusCode, r.body).toBe(200);
      expect((await mitglied('st-2')).bild).toEqual({ id: schema, name: 'Schema' });
    });
    it("the picture is a copy of the member itself: it loads through the member's own copy route", async () => {
      const spiel = await info('st-2', {}, { name: 'Fahrt', bildart: 'spiel' });
      const m = await mitglied('st-2');
      const r = await app.inject({ method: 'GET', url: `${url('st-2')}/kopie/${m.bild.id}` });
      expect(r.statusCode).toBe(200);
      expect(m.bild.id).toBe(spiel);
      expect((await app.inject({ method: 'GET', url: `${url('st-1')}/kopie/${m.bild.id}` })).statusCode).not.toBe(200);
    });
  });

  describe('no inheritance', () => {
    it("Joe's approval at the parent type changes no child; the look of a member is its own", async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      await info('st-1', { gemeinsam: 'Regeln' });
      const b = await info('st-1', {}, { name: 'Fahrt', bildart: 'spiel' });
      expect((await look('st-1', { stufe: 'abgenommen', bild: b })).statusCode).toBe(200);
      const m = (await get('st-2')).familie.mitglieder;
      expect(m.find((x: any) => x.key === 'st-1').look.stufe).toBe('abgenommen');
      expect(m.find((x: any) => x.key === 'st-2').look.stufe).toBe('offen');
      expect((await get('st-2')).look.stufe).toBe('offen');
    });
    it('a member whose page has no look stage carries no `look`', async () => {
      await ordner('Ohne', 'ohnegem', ['og-1', 'og-2']);
      expect((await get('og-1')).familie.mitglieder.every((m: any) => m.look === undefined)).toBe(true);
    });
  });

  describe('the picture board of an area', () => {
    it('404 without `uebersicht: "tafel"`, for an unknown area and an unknown project; 400 for a bad key', async () => {
      expect((await tafel('autos')).statusCode).toBe(404);
      expect((await tafel('gibtsnicht')).statusCode).toBe(404);
      expect((await tafel('strassen', 'nirgends')).statusCode).toBe(404);
      expect((await tafel('Böse!')).statusCode).toBe(400);
    });
    it('numbers, families in tree order, the lead sentence, and "ohne Ordner" for the rest', async () => {
      await ordner('Landstraßen', 'strassen', ['st-3']);
      await ordner('Autobahnen', 'strassen', ['st-2', 'st-1']);
      await info('st-1', { gemeinsam: 'Zwei Spuren je Richtung. Mittige Leitplanke.' });
      const bild = await info('st-2', {}, { name: 'Fahrt', bildart: 'spiel' });
      await look('st-2', { stufe: 'abgenommen', bild });
      const t = (await tafel()).json().data;
      expect(t.familien.map((f: any) => f.ordner.name)).toEqual(['Landstraßen', 'Autobahnen']);
      expect(t.familien[1].mitglieder.map((m: any) => m.key)).toEqual(['st-2', 'st-1']);
      expect(t.familien[1].eltern).toBe('st-1');
      expect(t.familien[1].leitsatz).toBe('Zwei Spuren je Richtung.');
      expect(t.familien[0].eltern).toBeNull();
      expect(t.familien[0].leitsatz).toBeUndefined();
      expect(t.ohneOrdner.map((m: any) => m.key)).toEqual(['st-4', 'st-5']);
      expect(t.zahlen).toEqual({ typen: 5, mitBild: 1, lookAbgenommen: 1 });
      expect(t.weitere).toBeUndefined();
    });
    it("the lead sentence is the parent type's `unterschied` when it has one; at most 160 characters", async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      await info('st-1', { gemeinsam: 'x', unterschied: 'y'.repeat(200) });
      const f = (await tafel()).json().data.familien[0];
      expect(f.leitsatz).toHaveLength(160);
      expect(f.leitsatz.endsWith('…')).toBe(true);
    });
    it('several parent types: the warning stands at the family', async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      await info('st-1', { gemeinsam: 'a' });
      await info('st-2', { gemeinsam: 'b' });
      expect((await tafel()).json().data.familien[0].warnung).toBe(
        'Mehrere Typen tragen ‚gemeinsam‘, es gilt Typ st-1'
      );
    });
    it("another area's milestones are not on the board", async () => {
      await ordner('Autobahnen', 'strassen', ['st-1']);
      await ordner('Altstadt', 'viertel', ['vi-1']);
      const t = (await tafel()).json().data;
      const alle = [...t.familien.flatMap((f: any) => f.mitglieder), ...t.ohneOrdner].map((m: any) => m.key);
      expect(alle).toEqual(['st-1', 'st-2', 'st-3', 'st-4', 'st-5']);
    });
    it('13 folders: 12 shown, the milestones of the 13th are counted as left out', async () => {
      const keys = Array.from({ length: 65 }, (_, i) => `t-${String(i).padStart(2, '0')}`);
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), 'board-familie-'));
      await build(cfgMit(keys));
      for (let i = 0; i < 13; i++)
        await ordner(`Familie ${String(i).padStart(2, '0')}`, 'strassen', keys.slice(i * 5, i * 5 + 5));
      const t = (await tafel()).json().data;
      expect(t.familien).toHaveLength(12);
      expect(t.weitere).toBe(5);
      expect(t.zahlen.typen).toBe(65);
    });
    it('more than 60 milestones: 60 shown, the rest counted', async () => {
      const keys = Array.from({ length: 75 }, (_, i) => `t-${String(i).padStart(2, '0')}`);
      await app.close();
      rmSync(dir, { recursive: true, force: true });
      dir = mkdtempSync(join(tmpdir(), 'board-familie-'));
      await build(cfgMit(keys));
      for (let i = 0; i < 3; i++) await ordner(`Familie ${i}`, 'strassen', keys.slice(i * 25, i * 25 + 25));
      const t = (await tafel()).json().data;
      const gezeigt = t.familien.flatMap((f: any) => f.mitglieder).length + t.ohneOrdner.length;
      expect(gezeigt).toBe(60);
      expect(t.weitere).toBe(15);
    });
  });

  describe('comments at a tile go to the member', () => {
    it("a comment at the member's picture lands in the MEMBER's file and is reported to its lead", async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      const b = await info('st-2', {}, { name: 'Fahrt', bildart: 'spiel' });
      const r = await post('st-2', '/kommentar', {
        typ: 'kommentar',
        text: 'Zu dunkel',
        anker: { teil: 'bild', bild: b },
      });
      expect(r.statusCode, r.body).toBe(200);
      const k = (await get('st-2')).kommentare;
      expect(k).toHaveLength(1);
      expect(k[0].anker).toMatchObject({ teil: 'bild', bild: b });
      expect((await get('st-1')).kommentare ?? []).toHaveLength(0);
      await app.close();
      expect(inbox(OTHER)[0]).toContain('[Board] st-2 Bild „Fahrt“: „Zu dunkel“ (Joe, Kommentar)');
    });
    it('the picture of ANOTHER member is not a picture of this point (400)', async () => {
      await ordner('Autobahnen', 'strassen', ['st-1', 'st-2']);
      const b = await info('st-2', {}, { name: 'Fahrt', bildart: 'spiel' });
      const r = await post('st-1', '/kommentar', { typ: 'kommentar', text: 'x', anker: { teil: 'bild', bild: b } });
      expect(r.statusCode).toBe(400);
    });
  });

  describe('merkmal gemeinsam', () => {
    const gem = (key: string) =>
      post(key, '/kommentar', { typ: 'kommentar', text: 'Stimmt das?', anker: { teil: 'merkmal', ref: 'gemeinsam' } });
    it('allowed on a page with the block `familie` and the field, even without a `merkmale` block', async () => {
      const r = await gem('st-1');
      expect(r.statusCode, r.body).toBe(200);
      expect((await get('st-1')).kommentare[0].anker).toMatchObject({
        teil: 'merkmal',
        ref: 'gemeinsam',
        refText: 'Was alle gemeinsam haben',
      });
    });
    it('the other fields stay refused there (no `merkmale` block)', async () => {
      const r = await post('st-1', '/kommentar', {
        typ: 'kommentar',
        text: 'x',
        anker: { teil: 'merkmal', ref: 'fahrbahn' },
      });
      expect(r.statusCode).toBe(400);
    });
    it('a page without the field `gemeinsam` (ohnegem): 400; a page without the block `familie` (autos): 400', async () => {
      expect((await gem('og-1')).statusCode).toBe(400);
      expect((await gem('au-1')).statusCode).toBe(400);
    });
  });
});
