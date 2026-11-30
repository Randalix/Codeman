/**
 * @fileoverview Level comments and change requests (L1b): who may write, the anchor checks against the map,
 * the report to the area's lead, the undo, the stored lines an older reader leaves alone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { MsKommentarStore } from '../../src/board/board-ms-kommentar.js';
import { PunktKommentarMailer } from '../../src/board/board-punkt-kommentar-mailer.js';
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
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie }],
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
      const s = (h: Record<string, string>, status = 'gesehen') =>
        post(`/kommentar/${k.id.slice(0, 8)}/status`, { status, text: 'ok' }, h);
      expect((await s(asOther)).statusCode).toBe(403);
      expect((await s(asUi)).statusCode).toBe(403);
      expect((await s(asLead)).statusCode).toBe(200);
      expect((await s(asGf, 'erledigt')).statusCode).toBe(200);
      const now = kk.finde('neon', 'lv-07', k.id)!;
      expect(now).toMatchObject({ status: 'erledigt', antwort: 'ok' });
    });
    it('zurueckgezogen can never be set this way; ids shorter than 8 do nothing', async () => {
      const k = await neu();
      expect(
        (await post(`/kommentar/${k.id.slice(0, 8)}/status`, { status: 'zurueckgezogen' }, asLead)).statusCode
      ).toBe(400);
      expect((await post(`/kommentar/${k.id.slice(0, 4)}/status`, { status: 'gesehen' }, asLead)).statusCode).toBe(400);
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
      const r = await post('/kommentar/12345678/status', { status: 'erledigt' }, asLead);
      expect(r.statusCode).toBe(409);
      expect(kk.alle('neon', 'lv-07').every((k) => k.status === 'offen')).toBe(true);
    });
    it('a status on a taken-back comment is 409', async () => {
      const k = await neu();
      await post(`/kommentar/${k.id}/zurueck`, {});
      expect((await post(`/kommentar/${k.id.slice(0, 8)}/status`, { status: 'gesehen' }, asLead)).statusCode).toBe(409);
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
      await post(`/kommentar/${k.id.slice(0, 8)}/status`, { status: 'erledigt' }, asLead);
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
      await post(`/kommentar/${k.id.slice(0, 8)}/status`, { status: 'gesehen' }, asLead);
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
