/**
 * @fileoverview The look stage of a point (G2a), routes: which points have a look (`lookAn`: `kommentarPunkt` AND a `kopf`
 * with `stand: "look"`, nothing tied to `st-*`), the CLI way (candidate and offen only, lead / GF / coordinator), Joe's way
 * from the browser (approval only, with a picture of the point, same rules as a comment), the report to the lead (GF with
 * the reason), the withdrawal (until a reaction, 24 h, once, a race gives exactly one 200), the field `look` of the profile
 * answer, and: no inheritance from a parent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { LOOK_RUECKGAENGIG_MS } from '../../src/board/board-ms-look.js';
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
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const asLead = { 'x-codeman-parent-session': LEAD };
const asOther = { 'x-codeman-parent-session': OTHER };
const asGf = { 'x-codeman-parent-session': GF };
const asKoord = { 'x-codeman-parent-session': KOORD };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'gameplay-w1' },
        {
          // the look page: its lead is welt-w2
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt-w2',
          steckbrief_felder: [{ key: 'fahrbahn', label: 'Fahrbahn' }],
          seite: [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }],
        },
        {
          // a look page without a running lead: the GF is told, with the reason
          key: 'viertel',
          name: 'Viertel',
          leitung: 'gibt-es-nicht',
          steckbrief_felder: [{ key: 'licht', label: 'Licht' }],
          seite: [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }],
        },
        {
          // the page has no look
          key: 'autos',
          name: 'Autos',
          leitung: 'welt-w2',
          steckbrief_felder: [{ key: 'modell', label: 'Modell' }],
          seite: [{ baustein: 'kopf' }, { baustein: 'bilder' }],
        },
        { key: 'plain', name: 'Plain', leitung: 'welt-w2', steckbrief_felder: [{ key: 'x', label: 'X' }] },
      ],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7' },
        { key: 'st-1', bereich: 'strassen', name: 'Autobahn' },
        { key: 'st-2', bereich: 'strassen', name: 'Landstraße' },
        { key: 'vi-1', bereich: 'viertel', name: 'Altstadt' },
        { key: 'au-1', bereich: 'autos', name: 'Das erste Auto' },
        { key: 'pl-1', bereich: 'plain', name: 'Plain eins' },
      ],
    },
  },
} as never;

describe('look stage (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let msInfo: MsInfoStore;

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
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
    dir = mkdtempSync(join(tmpdir(), 'board-look-routes-'));
    await build();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const url = (key = 'st-1') => `/api/board/projekt/neon/meilenstein/${key}`;
  const post = (path: string, payload: unknown, headers: Record<string, string> = asUi, key = 'st-1') =>
    app.inject({ method: 'POST', url: `${url(key)}${path}`, headers, payload: payload as never });
  const look = (payload: unknown, headers: Record<string, string> = asLead, key = 'st-1') =>
    post('/look', payload, headers, key);
  const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text);
  const profil = async (key = 'st-1') => (await app.inject({ method: 'GET', url: url(key) })).json().data;
  const zeilen = (key = 'st-1') =>
    readFileSync(msInfo.dateiPfad('neon', key), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  /** A picture of the point, named by a part. */
  const bildAnlegen = async (key = 'st-1', name = 'Tunnel') => {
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
        felder: {},
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/b.png', kopie, ohneStand: { grund: 'Testbild ohne Code' } }],
        teile: [{ name, zustand: 'ok', bild: kopie.id }],
      },
      asOther,
      key
    );
    expect(info.statusCode, info.body).toBe(200);
    return kopie.id as string;
  };

  describe('which points have a look (lookAn)', () => {
    it('a point of a page with `kopf { stand: "look" }`: yes, whatever its key; the profile carries `look`', async () => {
      const d = await profil('st-1');
      expect(d.look).toEqual({ stufe: 'offen', aktuell: null, abnahme: null, rueckgaengigBis: null });
      expect((await profil('vi-1')).look.stufe).toBe('offen');
    });
    it('a level point, a page without the option, the standard page, an area-less point: no `look` field and 400 on write', async () => {
      for (const key of ['lv-07', 'au-1', 'pl-1']) {
        expect((await profil(key)).look, key).toBeUndefined();
        const r = await look({ stufe: 'offen' }, asLead, key);
        expect(r.statusCode, key).toBe(400);
        expect(r.json().error).toMatch(/no look for this point/);
      }
      expect((await look({ stufe: 'offen' }, asLead, 'st-99')).statusCode).toBe(404);
      expect((await look({ stufe: 'offen' }, asLead, 'ST_1!')).statusCode).toBe(400);
    });
    // F1 (fahrzeug-abnahme, Nachtrag 7): a sub-point under a milestone IS a comment point now (the check points of the matrix); one without
    // a milestone parent is refused by the same check.
    it('a sub point under a milestone takes a look (F1); one without a milestone parent is refused by the same check', async () => {
      const a = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/punkt',
        headers: asKoord,
        payload: { key: 'st-unter', name: 'Unter', art: 'unterpunkt', eltern: 'st-1' } as never,
      });
      expect(a.statusCode, a.body).toBe(200);
      const lk = await look({ stufe: 'offen' }, asKoord, 'st-unter');
      expect(lk.statusCode, lk.body).toBe(200);
      const b = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/punkt',
        headers: asKoord,
        payload: { key: 'st-lose', name: 'Lose', art: 'unterpunkt', bereich: 'strassen' } as never,
      });
      expect(b.statusCode, b.body).toBe(200);
      expect((await look({ stufe: 'offen' }, asKoord, 'st-lose')).statusCode).toBe(404);
    });
  });

  describe('the CLI way: candidate and offen', () => {
    it('kandidat with a picture of the point: 200, stored with the picture and its name; the profile shows it', async () => {
      const b = await bildAnlegen();
      const r = await look({ stufe: 'kandidat', bild: b, text: 'neuer Asphalt' }, asOther);
      expect(r.statusCode, r.body).toBe(200);
      const d = (await profil()).look;
      expect(d.stufe).toBe('kandidat');
      expect(d.aktuell).toMatchObject({ bild: b, bildName: 'Tunnel', text: 'neuer Asphalt', autor: 'welt-w2' });
      expect(zeilen().filter((z) => z.art === 'look')).toHaveLength(1);
    });
    it('kandidat without a picture, a foreign picture, a malformed id: 400, nothing written', async () => {
      const b2 = await bildAnlegen('st-2');
      for (const bild of [undefined, randomUUID(), 'x', 5, b2]) {
        const r = await look({ stufe: 'kandidat', ...(bild !== undefined ? { bild } : {}) }, asOther);
        expect(r.statusCode, String(bild)).toBe(400);
      }
      expect((await profil()).look.stufe).toBe('offen');
    });
    it('abgenommen (and anything else) from a session: 400', async () => {
      const b = await bildAnlegen();
      for (const stufe of ['abgenommen', 'fertig', 5, undefined])
        expect((await look({ stufe, bild: b }, asOther)).statusCode, String(stufe)).toBe(400);
    });
    it('offen without a picture: 200; offen with one: 400', async () => {
      const b = await bildAnlegen();
      expect((await look({ stufe: 'offen' }, asOther)).statusCode).toBe(200);
      expect((await look({ stufe: 'offen', bild: b }, asOther)).statusCode).toBe(400);
    });
    it('who: the lead of the area, the GF and the coordinator are 200; anybody else 403', async () => {
      const b = await bildAnlegen();
      for (const h of [asOther, asGf, asKoord])
        expect((await look({ stufe: 'kandidat', bild: b }, h)).statusCode).toBe(200);
      expect((await look({ stufe: 'kandidat', bild: b }, asLead)).statusCode).toBe(403);
      // a header that names no live session
      const fremd = { 'x-codeman-parent-session': 'eeeeeeee-5555-4555-8555-555555555555' };
      expect((await look({ stufe: 'kandidat', bild: b }, fremd)).statusCode).toBe(403);
    });
    it('a text of two lines or over 300 characters: 400', async () => {
      const b = await bildAnlegen();
      expect((await look({ stufe: 'kandidat', bild: b, text: 'a\nb' }, asOther)).statusCode).toBe(400);
      expect((await look({ stufe: 'kandidat', bild: b, text: 'x'.repeat(301) }, asOther)).statusCode).toBe(400);
    });
    it('a candidate tells nobody (the report is for the approval)', async () => {
      const b = await bildAnlegen();
      await look({ stufe: 'kandidat', bild: b }, asOther);
      expect(inbox(OTHER)).toEqual([]);
    });
  });

  describe('Joe from the browser: the approval', () => {
    it("with a picture: 200, the lead is told with the picture's name and Joe's sentence; the recipients are stored after sending", async () => {
      const b = await bildAnlegen();
      const r = await look({ stufe: 'abgenommen', bild: b, text: 'so ist es gut' }, asUi);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.gemeldet).toBe(1);
      expect(inbox(OTHER)).toEqual(['[Board] st-1 Look abgenommen mit Bild „Tunnel“: „so ist es gut“ (Joe)']);
      const ab = zeilen().find((z) => z.art === 'look') as Record<string, unknown>;
      expect(ab).toMatchObject({ stufe: 'abgenommen', bild: b, bildName: 'Tunnel', joe: true, autor: { name: 'Joe' } });
      // the recipients are NOT in the look line but in their own line, written after the send
      expect(ab.an).toBeUndefined();
      expect(zeilen().find((z) => z.art === 'look-gemeldet')).toMatchObject({ ref: ab.id, an: [OTHER] });
      expect((await profil()).look).toMatchObject({ stufe: 'abgenommen', abnahme: { id: ab.id, bild: b } });
    });
    it('without a sentence the line has none', async () => {
      const b = await bildAnlegen();
      await look({ stufe: 'abgenommen', bild: b }, asUi);
      expect(inbox(OTHER)).toEqual(['[Board] st-1 Look abgenommen mit Bild „Tunnel“ (Joe)']);
    });
    it('no running lead: the GF is told with the reason, stored in the report line', async () => {
      const b = await bildAnlegen('vi-1');
      const r = await look({ stufe: 'abgenommen', bild: b }, asUi, 'vi-1');
      expect(r.statusCode, r.body).toBe(200);
      expect(inbox(GF)).toHaveLength(1);
      expect(zeilen('vi-1').find((z) => z.art === 'look-gemeldet')).toMatchObject({
        an: [GF],
        grund: expect.stringMatching(/keine laufende Leitung/),
      });
    });
    it('no header: 403; a foreign origin: 403; a session header: that is the CLI way (abgenommen 400)', async () => {
      const b = await bildAnlegen();
      const body = { stufe: 'abgenommen', bild: b };
      expect((await look(body, {})).statusCode).toBe(403);
      expect((await look(body, { ...asUi, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
      expect((await look(body, { ...asUi, ...asOther })).statusCode).toBe(400);
      expect(zeilen().filter((z) => z.art === 'look')).toHaveLength(0);
    });
    it('kandidat or offen from the browser: 400; no picture, a foreign picture: 400', async () => {
      const b = await bildAnlegen();
      const b2 = await bildAnlegen('st-2');
      expect((await look({ stufe: 'kandidat', bild: b }, asUi)).statusCode).toBe(400);
      expect((await look({ stufe: 'offen' }, asUi)).statusCode).toBe(400);
      expect((await look({ stufe: 'abgenommen' }, asUi)).statusCode).toBe(400);
      expect((await look({ stufe: 'abgenommen', bild: b2 }, asUi)).statusCode).toBe(400);
      expect((await look({ stufe: 'abgenommen', bild: randomUUID() }, asUi)).statusCode).toBe(400);
      expect(zeilen().filter((z) => z.art === 'look')).toHaveLength(0);
    });
    it('the comment bucket counts (30 per 10 minutes): the 31st is 429', async () => {
      const b = await bildAnlegen();
      let last = 200;
      for (let i = 0; i < 40 && last === 200; i++)
        last = (await look({ stufe: 'abgenommen', bild: b }, asUi)).statusCode;
      expect(last).toBe(429);
    });
  });

  describe('withdrawal', () => {
    const abnehmen = async (key = 'st-1') => {
      const b = await bildAnlegen(key);
      const r = await look({ stufe: 'abgenommen', bild: b }, asUi, key);
      return { id: r.json().data.id as string, bild: b };
    };
    const zurueck = (id: string, headers: Record<string, string> = asUi, key = 'st-1') =>
      post(`/look/${id}/zurueck`, {}, headers, key);

    it('within the period: 200, the stored recipients are told, the stage falls back', async () => {
      const { id } = await abnehmen();
      const r = await zurueck(id);
      expect(r.statusCode, r.body).toBe(200);
      expect(inbox(OTHER).at(-1)).toMatch(/Look-Abnahme zurückgezogen \(Joe\)/);
      expect((await profil()).look).toMatchObject({ stufe: 'offen', abnahme: null });
    });
    it("twice: 409; after the lead's reaction: 409; after 24 h: 409; an unknown id: 404", async () => {
      const a = await abnehmen();
      expect((await zurueck(a.id)).statusCode).toBe(200);
      expect((await zurueck(a.id)).statusCode).toBe(409);
      const b = await abnehmen('st-2');
      await look({ stufe: 'offen' }, asOther, 'st-2');
      expect((await zurueck(b.id, asUi, 'st-2')).statusCode).toBe(409);
      const c = await abnehmen();
      vi.setSystemTime(Date.now() + LOOK_RUECKGAENGIG_MS + 1000);
      expect((await zurueck(c.id)).statusCode).toBe(409);
      expect((await zurueck(randomUUID())).statusCode).toBe(404);
      expect((await zurueck('abc')).statusCode).toBe(400);
    });
    it('only Joe in the browser: a session header, no marker, a foreign origin are 403', async () => {
      const { id } = await abnehmen();
      expect((await zurueck(id, asOther)).statusCode).toBe(403);
      expect((await zurueck(id, { ...asUi, ...asOther })).statusCode).toBe(403);
      expect((await zurueck(id, {})).statusCode).toBe(403);
      expect((await zurueck(id, { ...asUi, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
      expect((await profil()).look.stufe).toBe('abgenommen');
    });
    it('a race: two requests at the same time give exactly one 200 and one 409', async () => {
      const { id } = await abnehmen();
      const [r1, r2] = await Promise.all([zurueck(id), zurueck(id)]);
      expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
      expect(zeilen().filter((z) => z.art === 'look-zurueck')).toHaveLength(1);
    });
    it('the lead cannot take an approval away: after a new candidate and offen it is still in the profile', async () => {
      const { id } = await abnehmen();
      const b2 = await bildAnlegen('st-1', 'Tunnel neu');
      await look({ stufe: 'kandidat', bild: b2 }, asOther);
      await look({ stufe: 'offen' }, asOther);
      const d = (await profil()).look;
      expect(d.stufe).toBe('offen');
      expect(d.abnahme.id).toBe(id);
    });
  });

  describe('no inheritance', () => {
    it('an approval at one point does not change the stage of another point (parent, child or sibling)', async () => {
      const k = await app.inject({
        method: 'POST',
        url: '/api/board/projekt/neon/punkt',
        headers: asKoord,
        payload: { key: 'st-kind', name: 'Kind', art: 'meilenstein', bereich: 'strassen', eltern: 'st-1' } as never,
      });
      expect(k.statusCode, k.body).toBe(200);
      const b = await bildAnlegen();
      await look({ stufe: 'abgenommen', bild: b }, asUi);
      expect((await profil()).look.stufe).toBe('abgenommen');
      expect((await profil('st-kind')).look.stufe).toBe('offen');
      expect((await profil('st-2')).look.stufe).toBe('offen');
    });
  });
});
