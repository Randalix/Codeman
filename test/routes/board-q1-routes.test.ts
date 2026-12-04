/**
 * @fileoverview Q1 (Regel 18), the server side with the real routes: (1) `--feld-aus-wiki` of a multi-line extract into a ONE-line field
 * is 400 "must be one line" and nothing is stored or cut; (8) a multi-line field is stored as its first line and " …" in `felder` and as
 * the whole text in `felderLang`, one-line values only in `felder`; every reader of a field's text (the profile = the page and `--zeige`,
 * the topic texts, the family's `feldAktuell`, the point's history) shows the WHOLE text; a stored `felderLang` the reader cannot use is
 * dropped and the entry stays.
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
import { MsInfoStore, feldWert } from '../../src/board/board-ms-info.js';
import { aktuelleFelder } from '../../src/board/board-thema.js';
import { feldAktuell } from '../../src/board/board-familie.js';
import { deriveVerlauf } from '../../src/board/board-verlauf.js';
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

describe('Q1: wiki extract into a one-line field (K14), felderLang and its readers (8)', () => {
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

  const rohZeilen = (key: string) =>
    readFileSync(msInfo.dateiPfad('neon', key), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, any>);

  describe('K14: --feld-aus-wiki of a multi-line extract into a ONE-line field', () => {
    it('is 400 "must be one line"; nothing is stored, nothing is cut (the store file is as it was)', async () => {
      wiki('lv-07'); // an extract with line breaks: "Der Stadtrand.\nZweite Zeile."
      const vorher = readFileSync(msInfo.dateiPfad('neon', 'lv-07'), 'utf8');
      const feld = (await steckbrief('lv-07')).felder.find((f: { mehrzeilig?: boolean }) => !f.mehrzeilig).key;
      const r = await info('lv-07', { felderAusWiki: { [feld]: 'Neon Getaway/Kapitel 2#Konzept' } });
      expect(r.statusCode, r.body).toBe(400);
      expect(r.json().error).toMatch(new RegExp(`${feld} must be one line`));
      expect(readFileSync(msInfo.dateiPfad('neon', 'lv-07'), 'utf8')).toBe(vorher);
      expect(msInfo.read('neon', 'lv-07')).toHaveLength(0);
      expect((await steckbrief('lv-07')).felder.find((f: { key: string }) => f.key === feld).aktuell).toBeNull();
    });
    it('the same extract into a chapter field (multi-line) is taken whole', async () => {
      wiki('kap-2');
      expect((await info('kap-2', { felderAusWiki: { konzept: 'Neon Getaway/Kapitel 2#Konzept' } })).statusCode).toBe(
        200
      );
      expect(feldWert(msInfo.read('neon', 'kap-2')[0], 'konzept')).toBe('Der Stadtrand.\nZweite Zeile.');
    });
  });

  describe('(8) writing: first line in `felder`, the whole text in `felderLang`', () => {
    it('a multi-line value: felder holds the first line and " …", felderLang the whole text; a one-line value only felder', async () => {
      const r = await info('kap-2', {
        felder: { konzept: 'Erste Zeile\nZweite Zeile\n\nDritte', story: 'Es beginnt.' },
      });
      expect(r.statusCode, r.body).toBe(200);
      const [z] = rohZeilen('kap-2');
      expect(z.felder).toEqual({ konzept: 'Erste Zeile …', story: 'Es beginnt.' });
      expect(z.felderLang).toEqual({ konzept: 'Erste Zeile\nZweite Zeile\n\nDritte' });
    });
    it('only one-line values: no `felderLang` at all (as before)', async () => {
      await info('kap-2', { felder: { konzept: 'Eine Zeile', story: 'Auch eine' } });
      expect('felderLang' in rohZeilen('kap-2')[0]).toBe(false);
    });
    it('the first line is one line and the whole entry fits the ceiling with the " …"', async () => {
      await info('kap-2', { felder: { konzept: `${'x'.repeat(1990)}\nzweite` } });
      const z = rohZeilen('kap-2')[0];
      expect(z.felder.konzept.length).toBeLessThanOrEqual(2000);
      expect(z.felder.konzept.endsWith(' …')).toBe(true);
      expect(z.felder.konzept).not.toContain('\n');
      expect(z.felderLang.konzept).toBe(`${'x'.repeat(1990)}\nzweite`);
    });
    it('an empty value clears the field: no `felderLang` for it', async () => {
      await info('kap-2', { felder: { konzept: 'a\nb' } });
      await info('kap-2', { felder: { konzept: '' } });
      const z = rohZeilen('kap-2')[1];
      expect(z.felder).toEqual({ konzept: '' });
      expect('felderLang' in z).toBe(false);
      expect(feldWert(msInfo.read('neon', 'kap-2')[1], 'konzept')).toBe('');
    });
  });

  describe('(8) reading: ONE function `feldWert`, and every reader goes through it', () => {
    const lang = 'Erste Zeile\nZweite Zeile\nDritte Zeile';
    const schreibe = async () => {
      expect((await info('kap-2', { felder: { konzept: lang } })).statusCode).toBe(200);
    };

    it('the page and `--zeige` (the profile): the whole text, with its line breaks', async () => {
      await schreibe();
      const f = (await steckbrief('kap-2')).felder.find((x: { key: string }) => x.key === 'konzept');
      expect(f.aktuell.wert).toBe(lang);
      expect(f.verlauf[0].wert).toBe(lang);
    });
    it('the topic texts (`aktuelleFelder`): the whole text', async () => {
      await schreibe();
      expect(aktuelleFelder(msInfo.read('neon', 'kap-2')).konzept).toBe(lang);
    });
    it('the family (`feldAktuell`): the whole text', async () => {
      await schreibe();
      expect(feldAktuell(msInfo.read('neon', 'kap-2'), 'konzept')).toBe(lang);
    });
    it('the point\'s history (`deriveVerlauf`): the whole text, not the first line with " …"', async () => {
      await schreibe();
      const v = deriveVerlauf({
        key: 'kap-2',
        punkte: [],
        felder: [{ key: 'konzept', label: 'Konzept', max: 2000, mehrzeilig: true }],
        msInfo: msInfo.read('neon', 'kap-2'),
        entscheide: [],
        beziehungen: [],
        karten: [],
        protokoll: () => [],
        punktZeilen: [],
        stimmt: [],
        ordnung: [],
      } as never);
      const feld = v.eintraege.find((e) => e.art === 'feld' && e.feld === 'konzept')!;
      expect(feld.text).toContain('Zweite Zeile');
      expect(feld.text).toContain('Dritte Zeile');
      expect(feld.text).not.toMatch(/…$/);
    });
    it('the newest entry wins: a later one-line value replaces the long text everywhere', async () => {
      await schreibe();
      await info('kap-2', { felder: { konzept: 'kurz' } });
      const es = msInfo.read('neon', 'kap-2');
      expect(aktuelleFelder(es).konzept).toBe('kurz');
      expect(feldAktuell(es, 'konzept')).toBe('kurz');
      expect((await steckbrief('kap-2')).felder[0].aktuell.wert).toBe('kurz');
    });
    it('a wiki extract with line breaks: whole in the profile, the source stays', async () => {
      wiki('kap-2');
      await info('kap-2', { felderAusWiki: { konzept: 'Neon Getaway/Kapitel 2#Konzept' } });
      const f = (await steckbrief('kap-2')).felder[0];
      expect(f.aktuell.wert).toBe('Der Stadtrand.\nZweite Zeile.');
      expect(f.aktuell.quelle).toBe('aus Wiki Neon Getaway/Kapitel 2#Konzept');
      expect(rohZeilen('kap-2').find((z) => z.art === 'info')!.felder.konzept).toBe('Der Stadtrand. …');
    });
  });

  describe('(8) a stored `felderLang` the reader cannot use is dropped; the entry stays', () => {
    const schreibeRoh = (zeile: Record<string, unknown>) => {
      const e = {
        v: 1,
        art: 'info',
        id: '3f2a91c0-1111-4111-8111-00000000aaaa',
        ts: '2026-12-04T10:00:00.000Z',
        projekt: 'neon',
        key: 'kap-2',
        felder: {},
        refs: [],
        autor: { session: LEAD, name: 'gameplay-w1' },
        ...zeile,
      };
      appendFileSync(msInfo.dateiPfad('neon', 'kap-2'), `${JSON.stringify(e)}\n`);
      return msInfo.read('neon', 'kap-2');
    };
    beforeEach(() => {
      msInfo.append({
        projekt: 'neon',
        key: 'kap-2',
        felder: { story: 'x' },
        autor: { session: LEAD, name: 'gameplay-w1' },
      });
      rmSync(msInfo.dateiPfad('neon', 'kap-2'));
    });
    it("`felderLang` WITHOUT `felder[k]`: dropped; the entry (here with Joe's sentence) stays", () => {
      const es = schreibeRoh({ joe: 'Für Joe', felderLang: { konzept: 'a\nb' } });
      expect(es).toHaveLength(1);
      expect(es[0].joe).toBe('Für Joe');
      expect(es[0].felderLang).toBeUndefined();
      expect(feldWert(es[0], 'konzept')).toBeUndefined();
    });
    it('`felderLang` on a field that is ONE-line by name: dropped, `felder[k]` stands', () => {
      const es = schreibeRoh({ felder: { strecke: 'Hafen …' }, felderLang: { strecke: 'Hafen\nund mehr' } });
      expect(es[0].felderLang).toBeUndefined();
      expect(feldWert(es[0], 'strecke')).toBe('Hafen …');
    });
    it('`felderLang` for a CLEARED field, a text without line breaks, with a tab, or beyond the ceiling: dropped', () => {
      for (const [felder, lang] of [
        [{ konzept: '' }, { konzept: 'a\nb' }],
        [{ konzept: 'a …' }, { konzept: 'ohne Umbruch' }],
        [{ konzept: 'a …' }, { konzept: 'a\tb\nc' }],
        [{ konzept: 'a …' }, { konzept: `${'y'.repeat(2001)}\nz` }],
        [{ konzept: 'a …' }, { konzept: 42 }],
      ] as const) {
        const es = schreibeRoh({ felder, felderLang: lang });
        const e = es[es.length - 1];
        expect(e.felderLang, JSON.stringify(lang).slice(0, 40)).toBeUndefined();
        expect(feldWert(e, 'konzept')).toBe((felder as Record<string, string>).konzept);
      }
    });
    it('`felderLang` that is no object, or with an invalid key: dropped', () => {
      for (const lang of ['text', [1], null, { 'BAD KEY': 'a\nb' }]) {
        const es = schreibeRoh({ felder: { konzept: 'a …' }, felderLang: lang });
        expect(es[es.length - 1].felderLang).toBeUndefined();
      }
    });
    it('a good `felderLang` is taken: the whole text before the first line', () => {
      const es = schreibeRoh({ felder: { konzept: 'a …' }, felderLang: { konzept: 'a\nb' } });
      expect(feldWert(es[0], 'konzept')).toBe('a\nb');
      expect(es[0].felder.konzept).toBe('a …');
    });
  });
});
