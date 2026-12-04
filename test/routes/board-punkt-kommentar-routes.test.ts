/**
 * @fileoverview Level comments and change requests (L1b): who may write, the anchor checks against the map,
 * the report to the area's lead, the undo, the stored lines an older reader leaves alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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

const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'gameplay-w1' },
        { key: 'autos', name: 'Autos' },
      ],
      meilensteine: [
        { key: 'lv-06', bereich: 'level', name: 'Level 6' },
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'auto-1', bereich: 'autos', name: 'Das erste Auto' },
      ],
    },
  },
} as never;

const vorbereiten = (p: string) => mkdirSync(dirname(p), { recursive: true });

describe('level comments (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let karten: string;
  let msInfo: MsInfoStore;
  let kk: MsKommentarStore;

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
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      levelkarten: () => karten,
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
  const st = (id: string, payload: unknown, headers: Record<string, string> = asUi) =>
    app.inject({
      method: 'POST',
      url: `/api/board/projekt/neon/kommentar/${id}/status`,
      headers,
      payload: payload as never,
    });
  const joe = (payload: Record<string, unknown>, key = 'lv-07') =>
    post(
      '/kommentar',
      { typ: 'kommentar', text: 'Tunnel heller', anker: { teil: 'karte', m: 412 }, ...payload },
      asUi,
      key
    );

  describe('who may write', () => {
    it('Joe writes from the browser; the server sets joe, autor and quelle', async () => {
      const r = await joe({});
      expect(r.statusCode).toBe(200);
      const k = kk.alle('neon', 'lv-07')[0];
      expect(k).toMatchObject({
        joe: true,
        quelle: 'board-klick',
        typ: 'kommentar',
        status: 'offen',
        anker: { teil: 'karte', m: 412 },
      });
      expect(k.autor.name).toBe('Joe');
      expect(r.json().data.rueckgaengigBis).toBeTruthy();
    });
    it('a session header, no UI header and a foreign origin are 403', async () => {
      const body = { typ: 'kommentar', text: 'x', anker: { teil: 'karte', m: 1 } };
      expect((await post('/kommentar', body, { ...asUi, ...asLead })).statusCode).toBe(403);
      expect((await post('/kommentar', body, {})).statusCode).toBe(403);
      expect((await post('/kommentar', body, { ...asUi, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
      expect(kk.alle('neon', 'lv-07')).toHaveLength(0);
    });
    it('typ hinweis from the browser is 400; an unknown typ too', async () => {
      expect((await joe({ typ: 'hinweis' })).statusCode).toBe(400);
      expect((await joe({ typ: 'wunsch' })).statusCode).toBe(400);
    });
    it('only level points with an area; unknown point 404', async () => {
      expect((await joe({}, 'auto-1')).statusCode).toBe(400);
      expect((await joe({}, 'lv-99')).statusCode).toBe(404);
    });
    it('text: empty, over 500, control characters are 400', async () => {
      expect((await joe({ text: '  ' })).statusCode).toBe(400);
      expect((await joe({ text: 'x'.repeat(501) })).statusCode).toBe(400);
      expect((await joe({ text: 'a\u0007b' })).statusCode).toBe(400);
    });
  });

  describe('anchor (the server computes)', () => {
    it.each([[-1], [2400], ['4'], [NaN], [null]])('m=%s is refused', async (m) => {
      expect((await joe({ anker: { teil: 'karte', m } })).statusCode).toBe(400);
    });
    it('an anchor needs m or xz; xz must be finite numbers', async () => {
      expect((await joe({ anker: { teil: 'karte' } })).statusCode).toBe(400);
      expect((await joe({ anker: { teil: 'karte', xz: [1, 'a'] } })).statusCode).toBe(400);
      expect((await joe({ anker: { teil: 'karte', xz: [10.126, 20] } })).statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-07')[0].anker).toEqual({ teil: 'karte', xz: [10.13, 20] });
    });
    it('rounds m to whole metres, drops unknown fields, refuses an unknown teil', async () => {
      await joe({ anker: { teil: 'karte', m: 412.6, boese: 1 } });
      expect(kk.alle('neon', 'lv-07')[0].anker).toEqual({ teil: 'karte', m: 413 });
      expect((await joe({ anker: { teil: 'konzept', m: 1 } })).statusCode).toBe(400);
    });
    it('without a readable map: 409 keine Levelkarte', async () => {
      const r = await joe({}, 'lv-06');
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/keine Levelkarte/);
    });
    it('a picture anchor needs a copy of this point and takes m from its part', async () => {
      const unknown = await joe({ anker: { teil: 'bild', bild: randomUUID() } });
      expect(unknown.statusCode).toBe(400);
      const m = multipartFile('b.png', 'image/png', PNG);
      const up = await app.inject({
        method: 'POST',
        url: `${url()}/kopie`,
        payload: m.body,
        headers: { ...asLead, 'content-type': m.contentType },
      });
      const kopie = up.json().data.kopie;
      const info = await post(
        '/info',
        {
          felder: { stand: 'x' },
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }],
          teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id, m: 640 }],
        },
        asLead
      );
      expect(info.json(), JSON.stringify(info.json())).toMatchObject({ success: true });
      const r = await joe({ anker: { teil: 'bild', bild: kopie.id, m: 5 } });
      expect(r.statusCode).toBe(200);
      expect(kk.alle('neon', 'lv-07')[0].anker).toEqual({ teil: 'bild', bild: kopie.id, m: 640 });
    });
  });

  describe('status and hints', () => {
    const neu = async () => {
      await joe({});
      return kk.alle('neon', 'lv-07')[0];
    };
    it('lead, GF set a status; others and a bare request do not', async () => {
      const k = await neu();
      const s = (h: Record<string, string>, status = 'gesehen') => st(k.id.slice(0, 8), { status, text: 'ok' }, h);
      expect((await s(asOther)).statusCode).toBe(403);
      expect((await s(asUi)).statusCode).toBe(403);
      expect((await s(asLead)).statusCode).toBe(200);
      expect((await s(asGf, 'erledigt')).statusCode).toBe(200);
      const now = kk.finde('neon', 'lv-07', k.id)!;
      expect(now).toMatchObject({ status: 'erledigt', antwort: 'ok' });
    });
    it('zurueckgezogen can never be set this way; ids shorter than 8 do nothing', async () => {
      const k = await neu();
      expect((await st(k.id.slice(0, 8), { status: 'zurueckgezogen' }, asLead)).statusCode).toBe(400);
      expect((await st(k.id.slice(0, 4), { status: 'gesehen' }, asLead)).statusCode).toBe(400);
      expect(kk.finde('neon', 'lv-07', k.id)!.status).toBe('offen');
    });
    it('an ambiguous prefix changes nothing (409)', async () => {
      const a = '12345678-0000-4000-8000-000000000001';
      const b = '12345678-0000-4000-8000-000000000002';
      vorbereiten(msInfo.dateiPfad('neon', 'lv-07'));
      for (const id of [a, b])
        appendFileSync(
          msInfo.dateiPfad('neon', 'lv-07'),
          JSON.stringify({
            v: 1,
            art: 'kommentar',
            id,
            at: new Date().toISOString(),
            projekt: 'neon',
            key: 'lv-07',
            text: 't',
            typ: 'kommentar',
            anker: { teil: 'karte', m: 1 },
            autor: { session: '', name: 'Joe' },
            joe: true,
            quelle: 'board-klick',
          }) + '\n'
        );
      const r = await st('12345678', { status: 'erledigt' }, asLead);
      expect(r.statusCode).toBe(409);
      expect(kk.alle('neon', 'lv-07').every((k) => k.status === 'offen')).toBe(true);
    });
    it('a status on a taken-back comment is 409', async () => {
      const k = await neu();
      await post(`/kommentar/${k.id}/zurueck`, {});
      expect((await st(k.id.slice(0, 8), { status: 'gesehen' }, asLead)).statusCode).toBe(409);
    });
    it('hints: only the area lead, from a session; joe false, never reported', async () => {
      const body = { text: 'Hier Tunnel', anker: { teil: 'karte', m: 255 } };
      expect((await post('/hinweis', body, asOther)).statusCode).toBe(403);
      expect((await post('/hinweis', body, asGf)).statusCode).toBe(403);
      expect((await post('/hinweis', body, asUi)).statusCode).toBe(403);
      expect((await post('/hinweis', body, asLead)).statusCode).toBe(200);
      const k = kk.alle('neon', 'lv-07')[0];
      expect(k).toMatchObject({ typ: 'hinweis', joe: false, quelle: 'session', anker: { teil: 'karte', m: 255 } });
      await app.close();
      expect(agentInbox.read(LEAD, { receiver: false }).messages).toHaveLength(0);
      expect(agentInbox.read(GF, { receiver: false }).messages).toHaveLength(0);
    });
    it('GET lists open ones; ?alle=1 all; the steckbrief carries them', async () => {
      const k = await neu();
      await st(k.id.slice(0, 8), { status: 'erledigt' }, asLead);
      const offen = (await app.inject({ method: 'GET', url: `${url()}/kommentare` })).json().data.kommentare;
      const alle = (await app.inject({ method: 'GET', url: `${url()}/kommentare?alle=1` })).json().data.kommentare;
      expect(offen).toHaveLength(0);
      expect(alle).toHaveLength(1);
      const sb = (await app.inject({ method: 'GET', url: url() })).json().data;
      expect(sb.kommentare[0]).toMatchObject({ id: k.id, status: 'erledigt' });
    });
  });

  describe('report', () => {
    const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text);
    it('goes to the lead, never to Joe; change requests say the board changes nothing', async () => {
      await joe({ typ: 'aenderung', text: 'Tunnel heller' });
      await app.close();
      const lines = inbox(LEAD);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('[Board] lv-07 Karte m 412: „Tunnel heller“ (Joe, Änderungswunsch)');
      expect(lines[0]).toContain('Das Board ändert nichts selbst');
      expect(lines[0]).toContain(`punkt-kommentar erledigt ${kk.alle('neon', 'lv-07')[0].id.slice(0, 8)}`);
      expect(kk.gemeldetAn('neon', 'lv-07', kk.alle('neon', 'lv-07')[0].id)).toEqual({ an: [LEAD] });
      expect(inbox(OTHER)).toHaveLength(0);
    });
    it('without a running lead the GF gets it with the reason', async () => {
      ctx.sessions.delete(LEAD);
      await joe({});
      await app.close();
      expect(inbox(GF)).toHaveLength(1);
      expect(kk.gemeldetAn('neon', 'lv-07', kk.alle('neon', 'lv-07')[0].id)?.grund).toMatch(/keine laufende Leitung/);
    });
    it('without lead and GF nobody is told; the reason is stored', async () => {
      ctx.sessions.delete(LEAD);
      ctx.sessions.delete(GF);
      await joe({});
      await app.close();
      expect(inbox(OTHER)).toHaveLength(0);
      const g = kk.gemeldetAn('neon', 'lv-07', kk.alle('neon', 'lv-07')[0].id);
      expect(g?.an).toEqual([]);
      expect(g?.grund).toBeTruthy();
    });
    it('several in a bundle come as one line', async () => {
      await joe({ text: 'eins' });
      await joe({ text: 'zwei' });
      await app.close();
      const lines = inbox(LEAD);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/2 neue Kommentare/);
    });
  });

  describe('concept comments (L1b2 C)', () => {
    const schreibe = (teile: Record<string, unknown>, key = 'lv-07') =>
      msInfo.appendKonzept({
        projekt: 'neon',
        key,
        teile,
        maxM: 100_000,
        autor: { session: LEAD, name: 'gameplay-w1' },
      });
    const konzept = () => geltendesKonzept(msInfo.readKonzept('neon', 'lv-07'))!;
    const hid = (i: number) => konzept().interessant[i].hid;
    const auf = (ref: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = asUi) =>
      post(
        '/kommentar',
        { typ: 'aenderung', text: 'Sperre ändern', anker: { teil: 'konzept', ref }, ...extra },
        headers
      );
    beforeEach(() => {
      schreibe({
        spieltyp: 'Flucht',
        kapitel: { nr: 2, name: 'Stadtrand', details: 'Details' },
        interessant: [{ text: 'Sperre mit Ausweg', m: 600 }, { text: 'Zweiter Punkt' }],
      });
    });

    it('spieltyp, kapitel and a highlight are valid refs; the server takes the text and m, never the browser', async () => {
      expect((await auf('spieltyp')).statusCode).toBe(200);
      expect((await auf('kapitel')).statusCode).toBe(200);
      const r = await auf(`interessant-${hid(0)}`, {
        anker: { teil: 'konzept', ref: `interessant-${hid(0)}`, m: 5, refText: 'Browser' },
      });
      expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
      const [a, b, c] = kk.alle('neon', 'lv-07');
      expect(a.anker).toEqual({ teil: 'konzept', ref: 'spieltyp', refText: 'Flucht' });
      expect(b.anker).toEqual({ teil: 'konzept', ref: 'kapitel', refText: 'Kapitel 2 · Stadtrand' });
      expect(c.anker).toEqual({ teil: 'konzept', ref: `interessant-${hid(0)}`, refText: 'Sperre mit Ausweg', m: 600 });
      // a highlight without a metre has none
      await auf(`interessant-${hid(1)}`);
      expect(kk.alle('neon', 'lv-07')[3].anker.m).toBeUndefined();
    });

    it.each([
      ['an unknown word', 'bild'],
      ['a letter', 'interessant-A'],
      ['too short', 'interessant-abc'],
      ['too long', 'interessant-0123456789'],
      ['not hex', 'interessant-zzzzzzzz'],
      ['a hid that is not in the version in force', 'interessant-00000000'],
      ['a path', '../kapitel'],
    ])('refuses %s (400)', async (_n, ref) => {
      expect((await auf(ref)).statusCode).toBe(400);
      expect(kk.alle('neon', 'lv-07')).toHaveLength(0);
    });

    it('an emptied part, or no concept at all, is 400', async () => {
      schreibe({ spieltyp: '' });
      expect((await auf('spieltyp')).statusCode).toBe(400);
      schreibe({ kapitel: null });
      expect((await auf('kapitel')).statusCode).toBe(400);
      expect(
        (
          await post(
            '/kommentar',
            { typ: 'kommentar', text: 'x', anker: { teil: 'konzept', ref: 'spieltyp' } },
            asUi,
            'lv-06'
          )
        ).statusCode
      ).toBe(400);
    });

    it('no drawing at the concept; only Joe from the browser; hints by the lead work', async () => {
      expect((await auf('spieltyp', { zeichnung: { v: 1, striche: [[0, 0, 1, 1]] } })).statusCode).toBe(400);
      expect((await auf('spieltyp', {}, { ...asUi, ...asLead })).statusCode).toBe(403);
      expect(
        (await post('/hinweis', { text: 'Wichtig', anker: { teil: 'konzept', ref: 'kapitel' } }, asLead)).statusCode
      ).toBe(200);
      expect(
        (await post('/hinweis', { text: 'Wichtig', anker: { teil: 'konzept', ref: 'kapitel' } }, asOther)).statusCode
      ).toBe(403);
    });

    it('the report names the part, the letter and the text; a chapter reads "Konzept, Kapitel"', async () => {
      await auf(`interessant-${hid(0)}`);
      await app.close();
      let zeilen = agentInbox.read(LEAD, { receiver: false }).messages.map((m) => m.text);
      expect(zeilen[0]).toContain(
        '[Board] lv-07 Konzept, Höhepunkt A „Sperre mit Ausweg“: „Sperre ändern“ (Joe, Änderungswunsch)'
      );
      agentInbox.resetForTests();
      await build();
      await auf('kapitel');
      await app.close();
      zeilen = agentInbox.read(LEAD, { receiver: false }).messages.map((m) => m.text);
      expect(zeilen.some((z) => z.includes('lv-07 Konzept, Kapitel: „Sperre ändern“'))).toBe(true);
    });

    it('"(ältere Fassung)": the stored text is shown when the highlight is gone from the version in force', async () => {
      await auf(`interessant-${hid(0)}`);
      const k = kk.alle('neon', 'lv-07')[0];
      expect(ankerText(k.anker, null, konzept())).toBe('Konzept, Höhepunkt A „Sperre mit Ausweg“');
      schreibe({ interessant: [{ text: 'Ganz neu' }] });
      expect(konzept().interessant.some((h) => `interessant-${h.hid}` === k.anker.ref)).toBe(false);
      expect(ankerText(k.anker, null, konzept())).toBe('Konzept, Höhepunkt „Sperre mit Ausweg“ (ältere Fassung)');
      // the comment keeps its text and its pin metre; it is still listed
      expect(kk.finde('neon', 'lv-07', k.id)!.anker.refText).toBe('Sperre mit Ausweg');
    });

    it('the list for the CLI says where each comment points, with the letter', async () => {
      await auf(`interessant-${hid(0)}`);
      const l = (await app.inject({ method: 'GET', url: `${url()}/kommentare` })).json().data.kommentare;
      expect(l[0].ort).toBe('Konzept, Höhepunkt A „Sperre mit Ausweg“');
    });

    it('undo works as for any comment', async () => {
      await auf('spieltyp');
      const k = kk.alle('neon', 'lv-07')[0];
      expect((await post(`/kommentar/${k.id}/zurueck`, {})).statusCode).toBe(200);
    });
  });

  describe('catch-up at start', () => {
    it('a comment the dead server never reported goes out after the next start, once, with the note', async () => {
      kk.neu({
        projekt: 'neon',
        key: 'lv-07',
        text: 'Tunnel heller',
        typ: 'aenderung',
        anker: { teil: 'karte', m: 9 },
        autor: { session: '', name: 'Joe' },
        joe: true,
      });
      await app.close();
      agentInbox.resetForTests();
      await build(); // a new server over the same data
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setTimeout(r, 20));
      await app.close();
      const lines = agentInbox.read(LEAD, { receiver: false }).messages.map((m) => m.text);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('(nachgesendet nach Neustart)');
      // a third start finds the reported line and sends nothing
      agentInbox.resetForTests();
      await build();
      await new Promise((r) => setTimeout(r, 20));
      await app.close();
      expect(agentInbox.read(LEAD, { receiver: false }).messages).toHaveLength(0);
    });
  });

  describe('undo', () => {
    const neu = async () => {
      await joe({});
      return kk.alle('neon', 'lv-07')[0];
    };
    it('within 24 h and before any status: ok; the pin is gone; a second time 409', async () => {
      const k = await neu();
      const r = await post(`/kommentar/${k.id}/zurueck`, {});
      expect(r.statusCode).toBe(200);
      expect(kk.finde('neon', 'lv-07', k.id)!.status).toBe('zurueckgezogen');
      expect((await post(`/kommentar/${k.id}/zurueck`, {})).statusCode).toBe(409);
    });
    it('after a status: 409 with the reason', async () => {
      const k = await neu();
      await st(k.id.slice(0, 8), { status: 'gesehen' }, asLead);
      const r = await post(`/kommentar/${k.id}/zurueck`, {});
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/schon bearbeitet/);
    });
    it('older than 24 h: 409', async () => {
      const id = randomUUID();
      vorbereiten(msInfo.dateiPfad('neon', 'lv-07'));
      appendFileSync(
        msInfo.dateiPfad('neon', 'lv-07'),
        JSON.stringify({
          v: 1,
          art: 'kommentar',
          id,
          at: new Date(Date.now() - 25 * 3_600_000).toISOString(),
          projekt: 'neon',
          key: 'lv-07',
          text: 'alt',
          typ: 'kommentar',
          anker: { teil: 'karte', m: 1 },
          autor: { session: '', name: 'Joe' },
          joe: true,
          quelle: 'board-klick',
        }) + '\n'
      );
      expect((await post(`/kommentar/${id}/zurueck`, {})).statusCode).toBe(409);
    });
    it('a session cannot take back; a hint cannot be taken back (403)', async () => {
      const k = await neu();
      expect((await post(`/kommentar/${k.id}/zurueck`, {}, { ...asUi, ...asLead })).statusCode).toBe(403);
      await post('/hinweis', { text: 'i', anker: { teil: 'karte', m: 3 } }, asLead);
      const h = kk.alle('neon', 'lv-07').find((x) => x.typ === 'hinweis')!;
      expect((await post(`/kommentar/${h.id}/zurueck`, {})).statusCode).toBe(403);
      expect((await post(`/kommentar/${randomUUID()}/zurueck`, {})).statusCode).toBe(404);
    });
    it('still in the bundle: drops out, nothing is sent', async () => {
      const k = await neu();
      await post(`/kommentar/${k.id}/zurueck`, {});
      await app.close();
      expect(agentInbox.read(LEAD, { receiver: false }).messages).toHaveLength(0);
    });
  });

  describe('drawing (Teil Z)', () => {
    const strich = (n = 3, v = 0.5) => Array.from({ length: n * 2 }, () => v);
    const zeichnung = (striche: number[][] = [[0.1, 0.1, 0.6, 0.4]]) => ({ v: 1, striche });
    /** Joe uploads a view: the id the server waits with. */
    const lade = async (
      key = 'lv-07',
      headers: Record<string, string> = asUi,
      remoteAddress?: string,
      host?: string
    ) => {
      const boundary = '----zz';
      const png = pngWithMeta();
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="bild"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`
        ),
        png,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return app.inject({
        method: 'POST',
        url: `${url(key)}/joe-bild`,
        payload: body,
        headers: { ...headers, ...(host ? { host } : {}), 'content-type': `multipart/form-data; boundary=${boundary}` },
        ...(remoteAddress ? { remoteAddress } : {}),
      });
    };
    /** A session copy at the point with a part (metre 640): the picture a drawing is on. */
    const bildAm = async (key = 'lv-07') => {
      const m = multipartFile('b.png', 'image/png', PNG);
      const up = await app.inject({
        method: 'POST',
        url: `${url(key)}/kopie`,
        payload: m.body,
        headers: { ...asLead, 'content-type': m.contentType },
      });
      const kopie = up.json().data.kopie;
      await post(
        '/info',
        {
          felder: { stand: 'x' },
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }],
          teile: [{ name: 'Tunnel', zustand: 'ok', bild: kopie.id, m: 640, m_bis: 700 }],
        },
        asLead,
        key
      );
      return kopie.id as string;
    };
    const wunsch = (
      bild: string,
      extra: Record<string, unknown> = {},
      key = 'lv-07',
      headers: Record<string, string> = asUi
    ) =>
      post(
        '/kommentar',
        { typ: 'aenderung', text: 'Bot hier weg', anker: { teil: 'bild', bild }, zeichnung: zeichnung(), ...extra },
        headers,
        key
      );
    const dateien = (key = 'lv-07') => {
      const d = msInfo.kopiePath('neon', key, '00000000-0000-4000-8000-000000000000').replace(/[^/]+$/, '');
      return existsSync(d) ? readdirSync(d) : [];
    };

    describe('the vector (normalised, nothing clipped)', () => {
      it('accepts 0 and 1 at the edge, rounds to 3 decimals', () => {
        const r = pruefeZeichnung(zeichnung([[0, 0, 1, 1, 0.12345, 0.9999]]));
        expect(r).toEqual({ zeichnung: { v: 1, striche: [[0, 0, 1, 1, 0.123, 1]] } });
      });
      it.each([
        ['a value over 1', [[0, 0, 1.0001, 1]]],
        ['a negative value', [[0, -0.1, 1, 1]]],
        ['an odd count', [[0, 0, 1, 1, 0.5]]],
        ['one point only', [[0.5, 0.5]]],
        ['a string', [[0, 0, '1', 1]]],
        ['null', [[0, 0, null, 1]]],
      ])('refuses %s', (_n, striche) => {
        expect(pruefeZeichnung(zeichnung(striche as number[][]))).toHaveProperty('fehler');
      });
      it('refuses 31 strokes, 601 points in a stroke and 5001 points in all, never clips', () => {
        expect(pruefeZeichnung(zeichnung(Array.from({ length: 30 }, () => strich(2))))).toHaveProperty('zeichnung');
        expect(pruefeZeichnung(zeichnung(Array.from({ length: 31 }, () => strich(2))))).toHaveProperty('fehler');
        expect(pruefeZeichnung(zeichnung([strich(600)]))).toHaveProperty('zeichnung');
        expect(pruefeZeichnung(zeichnung([strich(601)]))).toHaveProperty('fehler');
        const viele = [...Array.from({ length: 8 }, () => strich(600)), strich(200)];
        expect(viele.reduce((n, x) => n + x.length / 2, 0)).toBe(ZEICHNUNG_MAX_PUNKTE);
        expect(pruefeZeichnung(zeichnung(viele))).toHaveProperty('zeichnung');
        expect(pruefeZeichnung(zeichnung([...viele, strich(2)]))).toHaveProperty('fehler');
        expect(pruefeZeichnung(zeichnung([]))).toHaveProperty('fehler');
      });
      it('P1: strokes and the box in percent come from the vector', () => {
        expect(
          zeichnungInfo({
            v: 1,
            striche: [
              [0.4, 0.1, 0.62, 0.35],
              [0.5, 0.2, 0.55, 0.3],
            ],
          })
        ).toEqual({ striche: 2, x: [40, 62], y: [10, 35] });
      });
    });

    describe('the upload of the view', () => {
      it('only from the browser: a session header, no UI header, a foreign origin are 403', async () => {
        expect((await lade('lv-07', { ...asUi, ...asLead })).statusCode).toBe(403);
        expect((await lade('lv-07', {})).statusCode).toBe(403);
        expect((await lade('lv-07', { ...asUi, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
        expect(dateien()).toHaveLength(0);
      });
      it('checks the picture by its bytes (PNG, JPEG, WEBP), strips metadata, stores 0600 under <key>.files', async () => {
        const r = await lade();
        expect(r.statusCode).toBe(200);
        const { id, mime } = r.json().data;
        expect(mime).toBe('image/png');
        const p = msInfo.kopiePath('neon', 'lv-07', id);
        expect(readFileSync(p).includes('GPS')).toBe(false);
        const boundary = '----zz';
        const svg = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="bild"; filename="a.svg"\r\nContent-Type: image/svg+xml\r\n\r\n<svg xmlns="http://www.w3.org/2000/svg"/>\r\n--${boundary}--\r\n`
          ),
        ]);
        const bad = await app.inject({
          method: 'POST',
          url: `${url()}/joe-bild`,
          payload: svg,
          headers: { ...asUi, 'content-type': `multipart/form-data; boundary=${boundary}` },
        });
        expect(bad.statusCode).toBe(415);
      });
      it('Z1: two uploads at the edge of the milestone budget: one fits, the other is 409 and leaves nothing', async () => {
        const probe = await lade();
        const groesse = probe.json().data.size as number;
        // Fill the folder (a sparse file) so that exactly one more picture fits.
        const voll = msInfo.kopiePath('neon', 'lv-07', '11111111-1111-4111-8111-111111111111');
        const fd = openSync(voll, 'w');
        ftruncateSync(fd, MAX_MS_BYTES - msInfo.filesBytes('neon', 'lv-07') - groesse);
        closeSync(fd);
        const a = await lade();
        const b = await lade();
        expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
        expect(msInfo.filesBytes('neon', 'lv-07')).toBeLessThanOrEqual(MAX_MS_BYTES);
      });
    });

    describe('the comment with a drawing', () => {
      it('is stored with the vector, the view and the original picture; m and m_bis come from the part (Z2)', async () => {
        const bild = await bildAm();
        const { id: ansicht } = (await lade()).json().data;
        const r = await wunsch(bild, { ansicht, anker: { teil: 'bild', bild, m: 5 } });
        expect(r.statusCode, JSON.stringify(r.json())).toBe(200);
        const k = kk.alle('neon', 'lv-07')[0];
        expect(k.anker).toMatchObject({
          teil: 'bild',
          bild,
          m: 640,
          m_bis: 700,
          bildRef: { id: bild, mime: 'image/png' },
        });
        expect(k.ansicht).toMatchObject({ id: ansicht, mime: 'image/png' });
        expect(k.zeichnung).toEqual(zeichnung());
        expect(k.zeichnungInfo).toEqual({ striche: 1, x: [10, 60], y: [10, 40] });
      });
      it('only a change request on a picture takes a drawing; a bad vector is 400', async () => {
        const bild = await bildAm();
        expect((await wunsch(bild, { typ: 'kommentar' })).statusCode).toBe(400);
        expect((await wunsch(bild, { anker: { teil: 'karte', m: 5 } })).statusCode).toBe(400);
        expect((await wunsch(bild, { zeichnung: zeichnung([[0, 0, 2, 1]]) })).statusCode).toBe(400);
        expect((await wunsch(bild, { zeichnung: undefined, ansicht: randomUUID() })).statusCode).toBe(400);
        expect(kk.alle('neon', 'lv-07')).toHaveLength(0);
      });
      it('a drawing without a view is fine (the vector is the truth)', async () => {
        const bild = await bildAm();
        expect((await wunsch(bild)).statusCode).toBe(200);
        expect(kk.alle('neon', 'lv-07')[0].ansicht).toBeUndefined();
      });
      it('redeems once: the same view in a second comment is 409', async () => {
        const bild = await bildAm();
        const { id } = (await lade()).json().data;
        expect((await wunsch(bild, { ansicht: id })).statusCode).toBe(200);
        const again = await wunsch(bild, { ansicht: id });
        expect(again.statusCode).toBe(409);
        expect(kk.alle('neon', 'lv-07')).toHaveLength(1);
      });
      it('a view of another point is 409, so is an unknown id and one uploaded from another origin', async () => {
        const bild = await bildAm();
        const fremd = (await lade('lv-06')).json().data.id;
        expect((await wunsch(bild, { ansicht: fremd })).statusCode).toBe(409);
        expect((await wunsch(bild, { ansicht: randomUUID() })).statusCode).toBe(409);
        const domain = (await lade('lv-07', asUi, '172.18.0.1', 'board.example.com')).json().data.id;
        expect((await wunsch(bild, { ansicht: domain })).statusCode).toBe(409);
        expect(kk.alle('neon', 'lv-07')).toHaveLength(0);
      });
      it('Z1: a sweep between upload and redeeming does not take the view, and not after, either', async () => {
        const bild = await bildAm();
        const { id } = (await lade()).json().data;
        const datei = msInfo.kopiePath('neon', 'lv-07', id);
        const alt = new Date(Date.now() - 3 * 3_600_000);
        utimesSync(datei, alt, alt);
        // a session uploads a copy: its sweep runs and must leave Joe's waiting view alone
        await bildAm();
        expect(existsSync(datei)).toBe(true);
        expect((await wunsch(bild, { ansicht: id })).statusCode).toBe(200);
        // named by a valid comment now: still safe when old, even when the comment is taken back
        utimesSync(datei, alt, alt);
        const k = kk.alle('neon', 'lv-07')[0];
        await post(`/kommentar/${k.id}/zurueck`, {});
        await bildAm();
        expect(existsSync(datei)).toBe(true);
      });
      it('an old upload nobody waits for and no comment names is swept', async () => {
        const { id } = (await lade()).json().data;
        const datei = msInfo.kopiePath('neon', 'lv-07', id);
        const alt = new Date(Date.now() - 3 * 3_600_000);
        utimesSync(datei, alt, alt);
        // after the wait is over (an hour) a session's upload sweeps it: simulate an expired wait with a new app
        await app.close();
        await build();
        await bildAm();
        expect(existsSync(datei)).toBe(false);
      });
      it('the copy route serves the view a comment names, and nothing else', async () => {
        const bild = await bildAm();
        const { id } = (await lade()).json().data;
        await wunsch(bild, { ansicht: id });
        const ok = await app.inject({ method: 'GET', url: `${url()}/kopie/${id}` });
        expect(ok.statusCode).toBe(200);
        expect(ok.headers['content-type']).toBe('image/png');
        expect(ok.headers['x-content-type-options']).toBe('nosniff');
        const lose = (await lade()).json().data.id;
        expect((await app.inject({ method: 'GET', url: `${url()}/kopie/${lose}` })).statusCode).toBe(404);
      });
      it('the report names strokes and area; ls data carries them', async () => {
        const bild = await bildAm();
        await wunsch(bild, { zeichnung: zeichnung([[0.4, 0.1, 0.62, 0.35]]) });
        await app.close();
        const zeilen = agentInbox.read(LEAD, { receiver: false }).messages.map((m) => m.text);
        expect(zeilen[0]).toContain('Bild 1 (m 640-700)');
        expect(zeilen[0]).toContain('(Joe, Änderungswunsch mit Zeichnung: 1 Strich, Bereich x 40–62 %, y 10–35 %)');
      });
    });

    describe('what the CLI reads', () => {
      it('the view and the original come as base64 for a session only', async () => {
        const bild = await bildAm();
        const { id } = (await lade()).json().data;
        await wunsch(bild, { ansicht: id });
        const kid = kk.alle('neon', 'lv-07')[0].id.slice(0, 8);
        const g = (q: string, h: Record<string, string>) =>
          app.inject({ method: 'GET', url: `/api/board/projekt/neon/kommentar/${kid}/bild${q}`, headers: h });
        expect((await g('', asUi)).statusCode).toBe(403);
        const a = (await g('', asLead)).json().data;
        expect(a).toMatchObject({ art: 'ansicht', mime: 'image/png', key: 'lv-07' });
        expect(Buffer.from(a.data, 'base64').subarray(1, 4).toString()).toBe('PNG');
        const o = (await g('?original=1', asLead)).json().data;
        expect(o).toMatchObject({ art: 'original' });
        expect(Buffer.from(o.data, 'base64').equals(PNG)).toBe(true);
      });
    });
  });

  describe('history', () => {
    it('shows comments as their own line kind, a taken-back one stays, marked', async () => {
      await joe({ text: 'Tunnel heller' });
      const k = kk.alle('neon', 'lv-07')[0];
      await post(`/kommentar/${k.id}/zurueck`, {});
      const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/knoten/punkt%3Alv-07/verlauf' });
      const e = r.json().data.eintraege.find((x: { art: string }) => x.art === 'kommentar');
      expect(e).toMatchObject({ id: `kommentar:${k.id}`, joeKlick: true });
      expect(e.text).toContain('Kommentar Karte m 412: Tunnel heller [zurückgezogen]');
    });
  });

  describe('older reader', () => {
    it('the profile reader leaves the comment lines alone and keeps writing', async () => {
      await joe({});
      await post('/info', { felder: { stand: 'läuft' } }, asLead);
      expect(msInfo.read('neon', 'lv-07')).toHaveLength(1);
      expect(readFileSync(msInfo.dateiPfad('neon', 'lv-07'), 'utf8')).toContain('"art":"kommentar"');
      expect(kk.alle('neon', 'lv-07')).toHaveLength(1);
    });
  });
});

describe('mailer after a restart', () => {
  it('a reported comment taken back tells exactly the stored recipients', () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-pk-mail-'));
    try {
      const ms = new MsInfoStore(dir);
      const kk = new MsKommentarStore((p, k) => ms.dateiPfad(p, k));
      const sent: [string, string][] = [];
      const mk = (lead: string) =>
        new PunktKommentarMailer({
          kommentare: kk,
          eintraege: () => [],
          empfaenger: () => ({ id: lead, name: lead, nudge: false }),
          send: (s, t) => (sent.push([s, t]), 'm'),
          debounceMs: 0,
        });
      const z = kk.neu({
        projekt: 'neon',
        key: 'lv-07',
        text: 'Tunnel',
        typ: 'kommentar',
        anker: { teil: 'karte', m: 9 },
        autor: { session: '', name: 'Joe' },
        joe: true,
      });
      const m1 = mk('alt-lead');
      m1.melden('neon', 'lv-07', 'level', z.id);
      expect(m1.tick().sent).toHaveLength(1);
      // restart: a new mailer, and the lead has changed meanwhile
      const m2 = mk('neue-leitung');
      const k = kk.finde('neon', 'lv-07', z.id)!;
      expect(m2.zurueckgezogen(k)).toMatchObject({ art: 'nachgemeldet', an: ['alt-lead'] });
      expect(sent.at(-1)![0]).toBe('alt-lead');
      expect(sent.at(-1)![1]).toContain('zurückgezogen (Joe)');
      // never reported: no line
      const z2 = kk.neu({
        projekt: 'neon',
        key: 'lv-07',
        text: 'neu',
        typ: 'kommentar',
        anker: { teil: 'karte', m: 9 },
        autor: { session: '', name: 'Joe' },
        joe: true,
      });
      const n = sent.length;
      expect(m2.zurueckgezogen(kk.finde('neon', 'lv-07', z2.id)!).art).toBe('nichts');
      expect(sent).toHaveLength(n);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
