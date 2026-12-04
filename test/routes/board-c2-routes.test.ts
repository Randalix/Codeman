/**
 * @fileoverview Paket C-2, the server: the profile fields of a chapter `kap-N` (`felderFuer`: konzept and story, running text of up to
 * 2000 characters; a level keeps its fields and its one-line rule), fields filled from a stored wiki extract (`felderAusWiki`: by
 * `seite#abschnitt` or id, the newest version, several hits is an error with the list, too long is an error with the lengths, the
 * source stays at the entry), the anchor `punkt` (the whole point: Joe's instruction to a chapter, a hint without a place; reported
 * to the lead like the other anchors), the hint of the level page that names `--konzept` instead of a feature.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore, MS_FELDER_KAPITEL, MS_FELDER_LEVEL, felderFuer } from '../../src/board/board-ms-info.js';
import { MsKommentarStore } from '../../src/board/board-ms-kommentar.js';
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
const asLead = { 'x-codeman-parent-session': LEAD };
const asOther = { 'x-codeman-parent-session': OTHER };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const FX = new URL('../fixtures/levelkarten/', import.meta.url).pathname;

const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      gf: 'gf-w3',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'gameplay-w1' },
        { key: 'kapitel', name: 'Kapitel', leitung: 'gameplay-w1' },
      ],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7', eltern: 'kap-2' },
        { key: 'kap-2', bereich: 'kapitel', name: 'Stadtrand' },
        { key: 'kap-3', bereich: 'kapitel', name: 'Hafen' },
      ],
    },
  },
} as never;

const WIKI = (extra: Record<string, unknown> = {}) => ({
  pfad: 'Neon Getaway/Kapitel 2',
  abschnitt: 'Konzept',
  text: 'Der Stadtrand.\nZweite Zeile.',
  sha256: 'a'.repeat(64),
  mtime: '2026-12-01T10:00:00.000Z',
  ...extra,
});

describe('C-2: kapitel fields, wiki extracts, the anchor punkt', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let karten: string;
  let msInfo: MsInfoStore;
  let kk: MsKommentarStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-c2-'));
    karten = mkdtempSync(join(tmpdir(), 'board-c2-karten-'));
    cpSync(FX, karten, { recursive: true });
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    for (const [id, n] of [
      [LEAD, 'gameplay-w1'],
      [OTHER, 'welt-w2'],
      [GF, 'gf-w3'],
    ] as const) {
      const s = (ctx.sessions.get(id) ?? createMockSession(id)) as unknown as { name: string };
      s.name = n;
      ctx.sessions.set(id, s as never);
    }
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
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(karten, { recursive: true, force: true });
  });

  const url = (key: string) => `/api/board/projekt/neon/meilenstein/${key}`;
  const info = (key: string, payload: Record<string, unknown>, headers: Record<string, string> = asLead) =>
    app.inject({ method: 'POST', url: `${url(key)}/info`, headers, payload: payload as never });
  const steckbrief = async (key: string) => (await app.inject({ method: 'GET', url: url(key) })).json().data;
  const post = (key: string, path: string, payload: unknown, headers: Record<string, string> = asUi) =>
    app.inject({ method: 'POST', url: `${url(key)}${path}`, headers, payload: payload as never });
  const wiki = (key: string, extra: Record<string, unknown> = {}) =>
    msInfo.appendWiki({
      projekt: 'neon',
      key,
      wiki: WIKI(extra) as never,
      autor: { session: LEAD, name: 'gameplay-w1' },
    });

  describe('felderFuer (one function for every place)', () => {
    it('a chapter has konzept and story, every other point the fields of its area; the word Notiz is no field', () => {
      expect(felderFuer('kap-3', null)).toBe(MS_FELDER_KAPITEL);
      expect(felderFuer('kap-12', MS_FELDER_LEVEL)).toBe(MS_FELDER_KAPITEL);
      expect(felderFuer('lv-07', null)).toBe(MS_FELDER_LEVEL);
      expect(felderFuer('lv-07', [{ key: 'x', label: 'X' }])).toEqual([{ key: 'x', label: 'X' }]);
      expect(felderFuer('kap-123', null)).toBe(MS_FELDER_LEVEL); // not a chapter key
      expect(MS_FELDER_KAPITEL.map((f) => `${f.key}:${f.label}:${f.max}:${f.mehrzeilig}`)).toEqual([
        'konzept:Konzept:2000:true',
        'story:Story:2000:true',
      ]);
      expect(JSON.stringify(MS_FELDER_KAPITEL).toLowerCase()).not.toContain('notiz');
    });
    it('writing: konzept and story take running text with line breaks; the profile shows them with max and mehrzeilig', async () => {
      const r = await info('kap-2', { felder: { konzept: 'Erste Zeile\nZweite Zeile', story: 'Es beginnt.' } });
      expect(r.statusCode, r.body).toBe(200);
      const sb = await steckbrief('kap-2');
      expect(sb.felder.map((f: { key: string }) => f.key)).toEqual(['konzept', 'story']);
      expect(sb.felder[0]).toMatchObject({ label: 'Konzept', max: 2000, mehrzeilig: true });
      expect(sb.felder[0].aktuell.wert).toBe('Erste Zeile\nZweite Zeile');
    });
    it('a chapter takes only konzept and story: a level field is an error', async () => {
      const r = await info('kap-2', { felder: { strecke: 'Hafen bis Brücke' } });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/unknown field strecke: konzept, story/);
    });
    it('limits: 2000 are fine, 2001 are refused (nothing cut); a tab is refused', async () => {
      expect((await info('kap-2', { felder: { story: 'x'.repeat(2000) } })).statusCode).toBe(200);
      const zu = await info('kap-2', { felder: { story: 'x'.repeat(2001) } });
      expect(zu.statusCode).toBe(400);
      expect(zu.json().error).toMatch(/longer than 2000/);
      expect((await info('kap-2', { felder: { story: 'a\tb' } })).statusCode).toBe(400);
    });
    it('a level keeps its fields and its one-line rule; the chapter fields are no level fields', async () => {
      expect((await info('lv-07', { felder: { strecke: 'Hafen bis Brücke' } })).statusCode).toBe(200);
      const zeilen = await info('lv-07', { felder: { strecke: 'a\nb' } });
      expect(zeilen.statusCode).toBe(400);
      expect(zeilen.json().error).toMatch(/one line/);
      expect((await info('lv-07', { felder: { konzept: 'x' } })).statusCode).toBe(400);
      const sb = await steckbrief('lv-07');
      expect(sb.felder.map((f: { key: string }) => f.key)).toEqual(MS_FELDER_LEVEL.map((f) => f.key));
      expect(sb.felder.every((f: { mehrzeilig?: boolean }) => f.mehrzeilig === undefined)).toBe(true);
    });
  });

  describe('--feld-aus-wiki (the server takes the stored extract)', () => {
    const ausWiki = (key: string, feld: Record<string, string>, extra: Record<string, unknown> = {}) =>
      info(key, { felderAusWiki: feld, ...extra });

    it('`<seite>#<abschnitt>`: the text is taken whole (line breaks kept), the source stays at the entry and shows in the profile', async () => {
      wiki('kap-2');
      const r = await ausWiki('kap-2', { konzept: 'Neon Getaway/Kapitel 2#Konzept' });
      expect(r.statusCode, r.body).toBe(200);
      const sb = await steckbrief('kap-2');
      const f = sb.felder.find((x: { key: string }) => x.key === 'konzept');
      expect(f.aktuell.wert).toBe('Der Stadtrand.\nZweite Zeile.');
      expect(f.aktuell.quelle).toBe('aus Wiki Neon Getaway/Kapitel 2#Konzept');
      expect(msInfo.read('neon', 'kap-2')[0].quellen).toEqual({ konzept: 'aus Wiki Neon Getaway/Kapitel 2#Konzept' });
    });
    it('the page alone works when it has exactly one section; the extract id works too', async () => {
      const w = wiki('kap-2');
      expect((await ausWiki('kap-2', { konzept: 'Neon Getaway/Kapitel 2' })).statusCode).toBe(200);
      expect((await ausWiki('kap-2', { story: w.id })).statusCode).toBe(200);
    });
    it('the newest version of a section counts', async () => {
      wiki('kap-2', { text: 'alt' });
      wiki('kap-2', { text: 'neu', sha256: 'b'.repeat(64) });
      await ausWiki('kap-2', { konzept: 'Neon Getaway/Kapitel 2#Konzept' });
      const sb = await steckbrief('kap-2');
      expect(sb.felder[0].aktuell.wert).toBe('neu');
    });
    it('several hits (a page alone with two sections) is an error with the list, never the first one', async () => {
      wiki('kap-2', { abschnitt: 'Konzept' });
      wiki('kap-2', { abschnitt: 'Story' });
      const r = await ausWiki('kap-2', { konzept: 'Neon Getaway/Kapitel 2' });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/trifft 2 Auszüge/);
      expect(r.json().error).toContain('Neon Getaway/Kapitel 2#Konzept');
      expect(r.json().error).toContain('Neon Getaway/Kapitel 2#Story');
      expect(msInfo.read('neon', 'kap-2')).toHaveLength(0);
    });
    it('an unknown page or id is an error (with what exists); a point without extracts says so', async () => {
      wiki('kap-2');
      const a = await ausWiki('kap-2', { konzept: 'Nirgends#X' });
      expect(a.statusCode).toBe(400);
      expect(a.json().error).toMatch(/kein Wiki-Auszug "Nirgends#X".*Neon Getaway\/Kapitel 2#Konzept/);
      expect((await ausWiki('kap-2', { konzept: '11111111-1111-4111-8111-111111111111' })).statusCode).toBe(400);
      const leer = await ausWiki('kap-3', { konzept: 'X' });
      expect(leer.statusCode).toBe(400);
      expect(leer.json().error).toMatch(/hat keinen/);
    });
    it('too long is an error that names both lengths; nothing is cut or stored', async () => {
      wiki('kap-2', { text: 'y'.repeat(2500) });
      const r = await ausWiki('kap-2', { konzept: 'Neon Getaway/Kapitel 2#Konzept' });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/hat 2500 Zeichen, erlaubt sind 2000.*nichts gekürzt/);
      expect(msInfo.read('neon', 'kap-2')).toHaveLength(0);
    });
    it('only fields of the point (a chapter: konzept, story); the same field in --feld and --feld-aus-wiki is refused', async () => {
      wiki('kap-2');
      expect((await ausWiki('kap-2', { strecke: 'Neon Getaway/Kapitel 2' })).statusCode).toBe(400);
      const doppelt = await info('kap-2', {
        felder: { konzept: 'x' },
        felderAusWiki: { konzept: 'Neon Getaway/Kapitel 2#Konzept' },
      });
      expect(doppelt.statusCode).toBe(400);
      expect(doppelt.json().error).toMatch(/entweder --feld oder --feld-aus-wiki/);
    });
    it('a field set by hand afterwards has no source any more', async () => {
      wiki('kap-2');
      await ausWiki('kap-2', { konzept: 'Neon Getaway/Kapitel 2#Konzept' });
      await info('kap-2', { felder: { konzept: 'von Hand' } });
      const f = (await steckbrief('kap-2')).felder[0];
      expect(f.aktuell.wert).toBe('von Hand');
      expect(f.aktuell.quelle).toBeUndefined();
      expect(f.verlauf[1].quelle).toBe('aus Wiki Neon Getaway/Kapitel 2#Konzept');
    });
    it('the reader keeps the entry when `quellen` is malformed and drops only the source (and an older reader ignores the field)', () => {
      wiki('kap-2');
      const f = msInfo.dateiPfad('neon', 'kap-2');
      const zeile = JSON.stringify({
        v: 1,
        art: 'info',
        id: '22222222-2222-4222-8222-222222222222',
        ts: '2026-12-02T10:00:00.000Z',
        projekt: 'neon',
        key: 'kap-2',
        felder: { story: 'Text' },
        quellen: { story: 5, konzept: 'x', anderes: 'y' },
        refs: [],
        autor: { session: LEAD, name: 'gameplay-w1' },
      });
      appendFileSync(f, `${zeile}\n`);
      const e = new MsInfoStore(dir).read('neon', 'kap-2');
      expect(e).toHaveLength(1);
      expect(e[0].felder).toEqual({ story: 'Text' });
      expect(e[0].quellen).toBeUndefined();
      // The file keeps its lines as they are.
      expect(readFileSync(f, 'utf8')).toContain('"quellen"');
    });
  });

  describe('the anchor `punkt` (the whole point)', () => {
    const joe = (key: string, payload: Record<string, unknown> = {}) =>
      post(key, '/kommentar', { typ: 'kommentar', text: 'Mehr Hafen bitte', anker: { teil: 'punkt' }, ...payload });
    const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text as string);

    it('Joe writes an instruction to a chapter (and to any other page); the server keeps teil punkt and nothing else', async () => {
      const r = await joe('kap-2');
      expect(r.statusCode, r.body).toBe(200);
      expect(kk.alle('neon', 'kap-2')[0]).toMatchObject({
        joe: true,
        anker: { teil: 'punkt' },
        text: 'Mehr Hafen bitte',
      });
      expect((await joe('lv-07')).statusCode).toBe(200);
      expect((await steckbrief('kap-2')).kommentare[0].anker).toEqual({ teil: 'punkt' });
    });
    it('a place on it is refused (ref, m, xz, bild, x)', async () => {
      for (const extra of [
        { ref: 'spieltyp' },
        { m: 5 },
        { xz: [1, 2] },
        { bild: '11111111-1111-4111-8111-111111111111' },
        { x: 0.5 },
      ]) {
        const r = await joe('kap-2', { anker: { teil: 'punkt', ...extra } });
        expect(r.statusCode, JSON.stringify(extra)).toBe(400);
      }
      expect(kk.alle('neon', 'kap-2')).toHaveLength(0);
    });
    it('the same rights as every comment: a session header, no UI header, a foreign origin are 403', async () => {
      const body = { typ: 'kommentar', text: 'x', anker: { teil: 'punkt' } };
      expect((await post('kap-2', '/kommentar', body, { ...asUi, ...asLead })).statusCode).toBe(403);
      expect((await post('kap-2', '/kommentar', body, {})).statusCode).toBe(403);
      expect((await post('kap-2', '/kommentar', body, { ...asUi, 'sec-fetch-site': 'cross-site' })).statusCode).toBe(
        403
      );
    });
    it('the report goes to the lead with the place in words; without a running lead the GF gets it (forwarding)', async () => {
      await joe('kap-2');
      await app.close();
      const lines = inbox(LEAD);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('kap-2');
      expect(lines[0]).toContain('zum ganzen Punkt');
      expect(lines[0]).toContain('Mehr Hafen bitte');
    });
    it('without a running lead the GF is told, with the reason', async () => {
      ctx.sessions.delete(LEAD);
      await joe('kap-3');
      await app.close();
      expect(inbox(GF)).toHaveLength(1);
      expect(kk.gemeldetAn('neon', 'kap-3', kk.alle('neon', 'kap-3')[0].id)?.grund).toMatch(/keine laufende Leitung/);
    });
    it('an agent hint without a place option is a hint on the whole point (only the lead sets it)', async () => {
      const body = { text: 'Bitte das Konzept prüfen', anker: { teil: 'punkt' } };
      expect((await post('kap-2', '/hinweis', body, asOther)).statusCode).toBe(403);
      expect((await post('kap-2', '/hinweis', body, asLead)).statusCode).toBe(200);
      expect(kk.alle('neon', 'kap-2')[0]).toMatchObject({ typ: 'hinweis', joe: false, anker: { teil: 'punkt' } });
    });
    it("the reader at today's code drops a line with a kind it does not know (the line stays in the file)", async () => {
      await joe('kap-2');
      const f = msInfo.dateiPfad('neon', 'kap-2');
      const vorher = readFileSync(f, 'utf8');
      // The reader before this package did not know the kind `punkt`: an unknown kind is dropped, the file is not touched.
      const alt = vorher.replace('"teil":"punkt"', '"teil":"zukunft"');
      writeFileSync(f, alt);
      expect(new MsKommentarStore((p, k) => msInfo.dateiPfad(p, k)).alle('neon', 'kap-2')).toHaveLength(0);
      expect(readFileSync(f, 'utf8')).toBe(alt);
    });
  });

  describe('the hint on a level page names the concept, not a feature', () => {
    it('`--merkmal` on a level page is refused with the replacement (spieltyp, kapitel or interessant-<hid>)', async () => {
      const r = await post('lv-07', '/hinweis', { text: 'x', anker: { teil: 'merkmal', ref: 'konzept' } }, asLead);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/auf Level-Seiten: --konzept spieltyp, kapitel oder interessant-<hid>/);
    });
    it('a chapter page has `merkmale` (konzept, story): the anchor merkmal works there', async () => {
      const r = await post(
        'kap-2',
        '/hinweis',
        { text: 'Das Konzept ist zu knapp', anker: { teil: 'merkmal', ref: 'konzept' } },
        asLead
      );
      expect(r.statusCode, r.body).toBe(200);
      expect(kk.alle('neon', 'kap-2')[0].anker).toMatchObject({ teil: 'merkmal', ref: 'konzept', refText: 'Konzept' });
      expect(
        (await post('kap-2', '/hinweis', { text: 'x', anker: { teil: 'merkmal', ref: 'strecke' } }, asLead)).statusCode
      ).toBe(400);
    });
  });
});
