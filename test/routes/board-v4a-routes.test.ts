/**
 * @fileoverview Projektbaum v4a, server side: topics on points (thema, alias, joe), field limits,
 * the text state and "Stimmt so", links in texts as derived relations, begriffe, "Fragen dazu",
 * and the two stragglers of the tree review (point keys in the profile routes, `board meilenstein`
 * with a milestone of punkte.jsonl).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'bbbbbbbb-2222-4222-8222-222222222222';
const LEIT = 'cccccccc-3333-4333-8333-333333333333';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'welt-lead' },
        {
          key: 'verkehr',
          name: 'Verkehrsgestaltung',
          leitung: 'gameplay-lead',
          steckbrief_felder: [
            { key: 'kurz', label: 'Kurz gesagt', max: 300 },
            { key: 'genauer', label: 'Genauer', max: 1200 },
            { key: 'beispiel', label: 'Am Beispiel', max: 600 },
          ],
        },
      ],
      meilensteine: [{ key: 'lv-07', bereich: 'level', name: 'Level 7: Boulevard' }],
    },
  },
} as unknown as BoardConfig;

describe('Projektbaum v4a (server)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let service: BoardService;
  let msInfo: MsInfoStore;
  let punkte: PunktStore;
  let entscheide: EntscheidStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-v4a-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
    for (const [id, name] of [
      [KOORD, 'neon-koord'],
      [LEIT, 'gameplay-lead'],
    ]) {
      const s = createMockSession(id) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    store = new BoardStore(dir);
    store.projektFor = () => 'neon';
    service = new BoardService(
      store,
      new TwSource({ loadConfig: () => CFG }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    punkte = new PunktStore(dir);
    entscheide = new EntscheidStore(dir);
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    service.punkte = punkte;
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte,
      msInfo,
      entscheide,
      koordinator: () => ({ id: KOORD, name: 'neon-koord', status: 'idle', suspended: false }),
    });
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      done(null, payload);
    });
    installRouteErrorHandler(app);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const base = '/api/board/projekt/neon';
  const post = (url: string, headers: Record<string, string>, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `${base}${url}`, headers, payload });
  const get = async (url: string) => {
    const r = await app.inject({ method: 'GET', url: `${base}${url}` });
    return { status: r.statusCode, data: (r.json() as { data: any }).data, body: r.json() as any };
  };
  const punkt = (body: Record<string, unknown>, who = KOORD) => post('/punkt', as(who), body);
  const info = (key: string, felder: Record<string, string>, who = LEIT) =>
    app.inject({ method: 'POST', url: `${base}/meilenstein/${key}/info`, headers: as(who), payload: { felder } });
  const steckbrief = async (key: string) => (await get(`/meilenstein/${key}`)).data;

  /** The topics of the example: Choreografie (milestone) with the sub-topic Brems-Slalom, Gegenverkehr. */
  const themen = async () => {
    expect(
      (await punkt({ key: 'choreografie', name: 'Choreografie', art: 'meilenstein', bereich: 'verkehr', thema: true }))
        .statusCode
    ).toBe(200);
    expect(
      (
        await punkt({
          key: 'brems-slalom',
          name: 'Brems-Slalom',
          art: 'unterpunkt',
          eltern: 'choreografie',
          thema: true,
          alias: ['Slalom', 'Bremsen'],
        })
      ).statusCode
    ).toBe(200);
    expect(
      (await punkt({ key: 'gegenverkehr', name: 'Gegenverkehr', art: 'meilenstein', bereich: 'verkehr', thema: true }))
        .statusCode
    ).toBe(200);
  };

  describe('§1 topic on a point', () => {
    it('thema only on a milestone or sub-point; the fields come back in the points list; old points are no topic', async () => {
      await themen();
      expect((await punkt({ key: 'normal', name: 'Normal', art: 'punkt', thema: true })).statusCode).toBe(400);
      expect((await punkt({ key: 'stelle-1', name: 'S', art: 'stelle', thema: true })).statusCode).toBe(400);
      const { data } = await get('/punkte');
      const bs = data.punkte.find((p: any) => p.key === 'brems-slalom');
      expect(bs).toMatchObject({ thema: true, alias: ['Slalom', 'Bremsen'], joe: [], art: 'unterpunkt' });
      expect(data.punkte.find((p: any) => p.key === 'lv-07')).toMatchObject({ thema: false, alias: [], joe: [] });
    });

    it('Rückweg: a line of 407b87fab (no topic fields) reads as no topic; a v4 line only adds optional keys', async () => {
      const { mkdirSync, appendFileSync } = await import('node:fs');
      mkdirSync(join(dir, 'projekte', 'neon'), { recursive: true });
      const alt = {
        v: 1,
        ts: '2026-11-29T10:00:00Z',
        key: 'altpunkt',
        art: 'meilenstein',
        name: 'Alt',
        bereich: 'level',
        eltern: null,
        ort: null,
        zustand: null,
        autor: null,
        quelle: null,
      };
      appendFileSync(join(dir, 'projekte', 'neon', 'punkte.jsonl'), `${JSON.stringify(alt)}\n`);
      expect((await get('/punkte')).data.punkte.find((p: any) => p.key === 'altpunkt')).toMatchObject({
        thema: false,
        alias: [],
        joe: [],
      });
      await punkt({
        key: 'neuthema',
        name: 'Neu',
        art: 'meilenstein',
        bereich: 'verkehr',
        thema: true,
        alias: ['Neuwort'],
      });
      const zeilen = readFileSync(join(dir, 'projekte', 'neon', 'punkte.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      const neu = zeilen.find((z) => z.key === 'neuthema');
      // Every key of an old line is still there with the old meaning; the rest is new and optional.
      expect(Object.keys(alt).every((k) => k in neu)).toBe(true);
      expect(
        Object.keys(neu)
          .filter((k) => !(k in alt))
          .sort()
      ).toEqual(['alias', 'joe', 'thema']);
    });

    it('aliases: at most 12, 2-40 characters, one line, unique in the project without case; the other topic is named', async () => {
      await themen();
      const alias = async (a: unknown, key = 'gegenverkehr') =>
        punkt({ key, name: 'Gegenverkehr', art: 'meilenstein', bereich: 'verkehr', thema: true, alias: a });
      expect((await alias(Array.from({ length: 13 }, (_, i) => `wort${i}`))).statusCode).toBe(400);
      expect((await alias(['x'])).statusCode).toBe(400);
      expect((await alias(['y'.repeat(41)])).statusCode).toBe(400);
      expect((await alias(['zwei\nzeilen'])).statusCode).toBe(400);
      expect((await alias(['Doppelt', 'doppelt'])).statusCode).toBe(400);
      const clash = await alias(['SLALOM']);
      expect(clash.statusCode).toBe(400);
      expect(clash.json().error).toContain('Brems-Slalom');
      expect((await alias(['Gegner', 'Entgegen'])).statusCode).toBe(200);
      // Without thema there are no aliases.
      expect((await punkt({ key: 'plain', name: 'P', art: 'punkt', alias: ['xx'] })).statusCode).toBe(400);
    });

    it("unsent alias/joe stay, `[]` clears them, thema false takes the topic back; an update keeps a topic's kind", async () => {
      await themen();
      await punkt({ key: 'brems-slalom', name: 'Brems-Slalom neu', eltern: 'choreografie' }); // no art, no alias
      let bs = (await get('/punkte')).data.punkte.find((p: any) => p.key === 'brems-slalom');
      expect(bs).toMatchObject({
        name: 'Brems-Slalom neu',
        art: 'unterpunkt',
        thema: true,
        alias: ['Slalom', 'Bremsen'],
      });
      await punkt({ key: 'brems-slalom', name: 'Brems-Slalom neu', eltern: 'choreografie', alias: [] });
      bs = (await get('/punkte')).data.punkte.find((p: any) => p.key === 'brems-slalom');
      expect(bs.alias).toEqual([]);
      await punkt({ key: 'brems-slalom', name: 'Brems-Slalom neu', eltern: 'choreografie', thema: false });
      bs = (await get('/punkte')).data.punkte.find((p: any) => p.key === 'brems-slalom');
      expect(bs.thema).toBe(false);
    });

    it("only Joe, the coordinator and the area's lead set topics (an agent is refused)", async () => {
      expect(
        (await punkt({ key: 'th', name: 'T', art: 'meilenstein', bereich: 'verkehr', thema: true }, AGENT)).statusCode
      ).toBe(403);
      expect(
        (await punkt({ key: 'th', name: 'T', art: 'meilenstein', bereich: 'verkehr', thema: true }, LEIT)).statusCode
      ).toBe(200);
      expect(
        (await punkt({ key: 'th2', name: 'T', art: 'meilenstein', bereich: 'level', thema: true }, LEIT)).statusCode
      ).toBe(403);
    });

    describe('joe references', () => {
      /** A card with a decision Joe answered, a comment of Joe's and one of an agent, and a click. */
      const karte = async () => {
        const e = (station: string, text: string, extra: Record<string, unknown> = {}) =>
          store.append({
            task: T1,
            station: station as never,
            text,
            autor: { session: AGENT, name: 'gameplay-w1' },
            ...extra,
          });
        e('ursache', 'U');
        const d = e('entscheidung', 'Wie schnell darf der Gegenverkehr sein?', {
          entscheidung: {
            optionen: [
              { key: 'a', text: 'langsam' },
              { key: 'b', text: 'schnell' },
            ],
          },
        }).entry;
        const antwort = await app.inject({
          method: 'POST',
          url: `/api/board/entscheidung/${d.id.slice(0, 8)}/antwort`,
          headers: asUi,
          payload: { option: 'b' },
        });
        expect(antwort.statusCode).toBe(200);
        const joeKomm = (
          await app.inject({
            method: 'POST',
            url: `/api/board/${T1}/kommentar`,
            headers: asUi,
            payload: { text: 'Nicht zu schnell bitte' },
          })
        ).json().data.kid as string;
        const agentKomm = (
          await app.inject({
            method: 'POST',
            url: `/api/board/${T1}/kommentar`,
            headers: as(AGENT),
            payload: { text: 'Ich finde das schnell' },
          })
        ).json().data.kid as string;
        return { d: d.id, joeKomm, agentKomm };
      };

      it('refs must exist in the project; a prefix (8+) is completed; only the reference is stored, never the wording', async () => {
        await themen();
        const k = await karte();
        const bad = await punkt({
          key: 'gegenverkehr',
          name: 'Gegenverkehr',
          art: 'meilenstein',
          bereich: 'verkehr',
          thema: true,
          joe: ['entscheid:deadbeef'],
        });
        expect(bad.statusCode).toBe(400);
        expect(
          (
            await punkt({
              key: 'gegenverkehr',
              name: 'Gegenverkehr',
              art: 'meilenstein',
              bereich: 'verkehr',
              thema: true,
              joe: ['wort:x'],
            })
          ).statusCode
        ).toBe(400);
        expect(
          (
            await punkt({
              key: 'gegenverkehr',
              name: 'Gegenverkehr',
              art: 'meilenstein',
              bereich: 'verkehr',
              thema: true,
              joe: Array.from({ length: 21 }, () => `kommentar:${k.joeKomm}`),
            })
          ).statusCode
        ).toBe(400);
        const ok = await punkt({
          key: 'gegenverkehr',
          name: 'Gegenverkehr',
          art: 'meilenstein',
          bereich: 'verkehr',
          thema: true,
          joe: [`entscheid:${k.d.slice(0, 8)}`, `kommentar:${k.joeKomm}`],
        });
        expect(ok.statusCode).toBe(200);
        const stored = (await get('/punkte')).data.punkte.find((p: any) => p.key === 'gegenverkehr');
        expect(stored.joe).toEqual([`entscheid:${k.d}`, `kommentar:${k.joeKomm}`]);
        const raw = readFileSync(join(dir, 'projekte', 'neon', 'punkte.jsonl'), 'utf8');
        expect(raw).not.toContain('Nicht zu schnell bitte');
        expect(raw).not.toContain('schnell');
      });

      it("joeWorte: live wording of Joe's answer and comment; an agent's comment gives text null; the sender is warned", async () => {
        await themen();
        const k = await karte();
        const r = await punkt({
          key: 'gegenverkehr',
          name: 'Gegenverkehr',
          art: 'meilenstein',
          bereich: 'verkehr',
          thema: true,
          joe: [`entscheid:${k.d}`, `kommentar:${k.joeKomm}`, `kommentar:${k.agentKomm}`],
        });
        expect(r.statusCode).toBe(200);
        expect(r.json().data.warnungen).toEqual([expect.stringContaining(k.agentKomm)]);
        await info('gegenverkehr', { kurz: 'Gegenverkehr' });
        const w = (await steckbrief('gegenverkehr')).joeWorte;
        expect(w.map((x: any) => [x.ref, x.text])).toEqual([
          [`entscheid:${k.d}`, 'schnell'],
          [`kommentar:${k.joeKomm}`, 'Nicht zu schnell bitte'],
          [`kommentar:${k.agentKomm}`, null],
        ]);
        expect(w[0]).toMatchObject({ ts: expect.any(String), quelle: expect.stringContaining('Gegenverkehr') });
      });

      it('an unanswered card decision is marked offen and has no wording; an answered one is not offen', async () => {
        await themen();
        const k = await karte();
        const offen = store.append({
          task: T1,
          station: 'entscheidung' as never,
          text: 'Wie dicht soll der Verkehr in L6 sein?',
          autor: { session: AGENT, name: 'gameplay-w1' },
          entscheidung: {
            optionen: [
              { key: 'a', text: 'dünn' },
              { key: 'b', text: 'dicht' },
            ],
          },
        } as never).entry;
        expect(
          (
            await punkt({
              key: 'gegenverkehr',
              name: 'Gegenverkehr',
              art: 'meilenstein',
              bereich: 'verkehr',
              thema: true,
              joe: [`entscheid:${k.d}`, `entscheid:${offen.id}`],
            })
          ).statusCode
        ).toBe(200);
        await info('gegenverkehr', { kurz: 'Gegenverkehr' });
        const w = (await steckbrief('gegenverkehr')).joeWorte;
        expect(w[0].offen).toBeUndefined();
        expect(w[1]).toMatchObject({ text: null, offen: true });
      });

      it('a recorded decision (entscheide.jsonl) never shows its wording as Joe’s word: agents and the import write it', async () => {
        await themen();
        const rec = new EntscheidStore(dir).append('neon', {
          datum: '2026-11-28',
          wortlaut: 'Joe will Gegenverkehr in L6',
          art: 'entscheidung',
          quelle: 'mailbox:abc',
          bezug: [],
          belegt: false,
          herkunft: 'session',
          erfasstVon: 'gameplay-leitung',
        }).entscheid;
        expect(
          (
            await punkt({
              key: 'gegenverkehr',
              name: 'Gegenverkehr',
              art: 'meilenstein',
              bereich: 'verkehr',
              thema: true,
              joe: [`entscheid:${rec.id}`],
            })
          ).statusCode
        ).toBe(200);
        await info('gegenverkehr', { kurz: 'Gegenverkehr' });
        const w = (await steckbrief('gegenverkehr')).joeWorte;
        expect(w).toEqual([
          {
            ref: `entscheid:${rec.id}`,
            ts: rec.ts,
            text: null,
            quelle: 'mailbox:abc',
            erfasst: { text: 'Joe will Gegenverkehr in L6', von: 'gameplay-leitung', herkunft: 'session' },
          },
        ]);
      });
    });
  });

  describe('§2 fields and profile', () => {
    it('each field has its own limit (kurz 300, genauer 1200, beispiel 600); unknown fields are refused', async () => {
      await themen();
      expect(
        (await info('gegenverkehr', { kurz: 'k'.repeat(300), genauer: 'g'.repeat(1200), beispiel: 'b'.repeat(600) }))
          .statusCode
      ).toBe(200);
      for (const f of [
        { kurz: 'k'.repeat(301) },
        { genauer: 'g'.repeat(1201) },
        { beispiel: 'b'.repeat(601) },
        { quatsch: 'x' },
      ]) {
        expect((await info('gegenverkehr', f)).statusCode, JSON.stringify(Object.keys(f))).toBe(400);
      }
      const s = await steckbrief('gegenverkehr');
      expect(s.felder.map((f: any) => f.key)).toEqual(['kurz', 'genauer', 'beispiel']);
      expect(s.felder[1].aktuell.wert).toHaveLength(1200);
    });

    // F1 (fahrzeug-abnahme, Nachtrag 7): a sub-point WITHOUT thema under a milestone with an area now has a profile too (the check points
    // of the matrix); one without such a parent still has none.
    it('a sub-point that is a topic has a profile; one under a milestone too (F1); one without a milestone parent does not', async () => {
      await themen();
      await punkt({ key: 'kein-thema', name: 'Kein Thema', art: 'unterpunkt', eltern: 'choreografie' });
      await punkt({ key: 'lose-unter', name: 'Lose', art: 'unterpunkt', bereich: 'verkehr' });
      expect((await info('brems-slalom', { kurz: 'Vor der Kurve bremsen' })).statusCode).toBe(200);
      const s = await steckbrief('brems-slalom');
      expect(s).toMatchObject({ key: 'brems-slalom', thema: true, bereich: 'verkehr' });
      expect(s.felder[0].aktuell.wert).toBe('Vor der Kurve bremsen');
      expect((await info('kein-thema', { kurz: 'x' })).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: `${base}/meilenstein/kein-thema` })).statusCode).toBe(200);
      expect((await info('lose-unter', { kurz: 'x' })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `${base}/meilenstein/lose-unter` })).statusCode).toBe(404);
    });

    it('beispiel_level: default lv-07, label "Am Beispiel <Name>"; a chosen level must be a point of the project', async () => {
      await themen();
      await info('gegenverkehr', { beispiel: 'Auf dem Boulevard' });
      let s = await steckbrief('gegenverkehr');
      expect(s.beispielLevel).toEqual({ key: 'lv-07', name: 'Level 7: Boulevard' });
      expect(s.felder.find((f: any) => f.key === 'beispiel').label).toBe('Am Beispiel Level 7: Boulevard');
      await punkt({ key: 'lv-02', name: 'Level 2', art: 'meilenstein', bereich: 'level' });
      expect((await info('gegenverkehr', { beispiel_level: 'lv-99' })).statusCode).toBe(400);
      expect((await info('gegenverkehr', { beispiel_level: 'lv-02' })).statusCode).toBe(200);
      s = await steckbrief('gegenverkehr');
      expect(s.beispielLevel).toEqual({ key: 'lv-02', name: 'Level 2' });
      expect(s.felder.find((f: any) => f.key === 'beispiel').label).toBe('Am Beispiel Level 2');
      // The hidden field is not listed as a field of its own.
      expect(s.felder.map((f: any) => f.key)).toEqual(['kurz', 'genauer', 'beispiel']);
    });

    it("zustaendig: an area's lead (session and name), else the coordinator; a lead without a running session keeps its name", async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'x' });
      expect((await steckbrief('gegenverkehr')).zustaendig).toEqual({
        rolle: 'leitung',
        session: LEIT,
        name: 'gameplay-lead',
      });
      ctx.sessions.delete(LEIT);
      expect((await steckbrief('gegenverkehr')).zustaendig).toEqual({
        rolle: 'leitung',
        session: null,
        name: 'gameplay-lead',
      });
      await punkt({ key: 'frei', name: 'Frei', art: 'meilenstein', thema: true });
      await info('frei', { kurz: 'x' }, AGENT);
      expect((await steckbrief('frei')).zustaendig).toEqual({
        rolle: 'koordinator',
        session: KOORD,
        name: 'neon-koord',
      });
    });

    it('§5.1 profile routes take point keys: 7a.b and 64 characters', async () => {
      const lang = `a${'b'.repeat(62)}c`; // 64
      for (const key of ['7a.b', lang]) {
        expect(
          (await punkt({ key, name: 'Lang', art: 'meilenstein', bereich: 'verkehr', thema: true })).statusCode,
          key
        ).toBe(200);
        expect((await info(key, { kurz: 'ok' })).statusCode, key).toBe(200);
        expect((await app.inject({ method: 'GET', url: `${base}/meilenstein/${key}` })).statusCode, key).toBe(200);
      }
      expect((await app.inject({ method: 'GET', url: `${base}/meilenstein/${'x'.repeat(65)}` })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: `${base}/meilenstein/.hidden` })).statusCode).toBe(400);
    });
  });

  describe('text state and "Stimmt so"', () => {
    const stimmt = (key: string, fassung: unknown, headers: Record<string, string> = asUi) =>
      post(`/punkt/${key}/stimmt`, headers, { fassung });

    it("luecke → entwurf → joe_ok (Joe's click) → entwurf again with a new version; stale click is 409", async () => {
      await themen();
      expect((await steckbrief('gegenverkehr')).textStand).toBe('luecke'); // a topic without text
      await info('gegenverkehr', { genauer: 'nur genauer' });
      expect((await steckbrief('gegenverkehr')).textStand).toBe('luecke'); // kurz is empty
      await info('gegenverkehr', { kurz: 'Kurz.' });
      let s = await steckbrief('gegenverkehr');
      expect(s.textStand).toBe('entwurf');
      const fassung = s.fassung;
      expect(typeof fassung).toBe('string');

      // Nobody but Joe's click: no marker, an agent's header, an agent's header with the marker.
      expect((await stimmt('gegenverkehr', fassung, {})).statusCode).toBe(403);
      expect((await stimmt('gegenverkehr', fassung, as(LEIT))).statusCode).toBe(403);
      expect((await stimmt('gegenverkehr', fassung, { ...asUi, ...as(LEIT) })).statusCode).toBe(403);
      expect((await steckbrief('gegenverkehr')).textStand).toBe('entwurf');

      const ok = await stimmt('gegenverkehr', fassung);
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data).toEqual({ knoten: 'punkt:gegenverkehr', fassung, textStand: 'joe_ok' });
      expect((await steckbrief('gegenverkehr')).textStand).toBe('joe_ok');
      expect((await stimmt('gegenverkehr', fassung)).statusCode).toBe(200); // again: the same

      // A new version resets the state, whoever writes it; the old fassung is a conflict now.
      await info('gegenverkehr', { kurz: 'Kurz, neu.' });
      s = await steckbrief('gegenverkehr');
      expect(s.textStand).toBe('entwurf');
      expect(s.fassung).not.toBe(fassung);
      const stale = await stimmt('gegenverkehr', fassung);
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error).toBe('Der Text hat sich inzwischen geändert.');
      expect((await stimmt('gegenverkehr', s.fassung)).statusCode).toBe(200);
      expect((await steckbrief('gegenverkehr')).textStand).toBe('joe_ok');
    });

    it('W3: a line without quelle browser-ui is no joe_ok; the click has its own limiter key, a full browser counter does not block it', async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'k' });
      const f = (await steckbrief('gegenverkehr')).fassung;
      const { appendFileSync } = await import('node:fs');
      const file = join(dir, 'projekte', 'neon', 'stimmt.jsonl');
      // An old line, or one an agent wrote by hand: no quelle, or another one.
      for (const extra of [{}, { quelle: 'api' }]) {
        appendFileSync(
          file,
          `${JSON.stringify({ v: 1, ts: '2026-11-30T10:00:00Z', knoten: 'punkt:gegenverkehr', nutzer: 'joe', fassung: f, ...extra })}\n`
        );
      }
      expect((await steckbrief('gegenverkehr')).textStand).toBe('entwurf');
      expect(punkte.stimmtFassung('neon', 'punkt:gegenverkehr')).toBeNull();
      // Joe's browser writes fill the shared 'browser' budget (30 per 10 minutes) ...
      let last = 0;
      for (let i = 0; i < 31; i++)
        last = (await punkt({ key: `frei-${i}`, name: 'F', art: 'meilenstein' }, KOORD)).statusCode;
      for (let i = 0; i < 31; i++) last = (await post('/punkt', asUi, { key: `joe-${i}`, name: 'J' })).statusCode;
      expect(last).toBe(429);
      // ... and "Stimmt so" still goes through.
      expect((await stimmt('gegenverkehr', f)).statusCode).toBe(200);
      expect((await steckbrief('gegenverkehr')).textStand).toBe('joe_ok');
    });

    it('W3: the click budget is its own (30 per 10 minutes) and does not eat the browser budget', async () => {
      await themen();
      let r = 0;
      for (let i = 0; i < 31; i++) {
        await info('gegenverkehr', { kurz: `Fassung ${i}` }, [LEIT, KOORD, AGENT][i % 3]); // three writers: no writer limit
        r = (await stimmt('gegenverkehr', (await steckbrief('gegenverkehr')).fassung)).statusCode;
      }
      expect(r).toBe(429);
      expect((await post('/punkt', asUi, { key: 'noch-frei', name: 'Noch frei' })).statusCode).toBe(200);
    });

    it('refusals: no topic, no text, bad body, unknown point or project', async () => {
      await themen();
      await punkt({ key: 'ohne', name: 'Ohne', art: 'meilenstein', bereich: 'verkehr' });
      expect((await stimmt('ohne', 'x')).statusCode).toBe(400);
      expect((await stimmt('gegenverkehr', 'x')).statusCode).toBe(400); // no text yet
      await info('gegenverkehr', { kurz: 'k' });
      expect((await stimmt('gegenverkehr', undefined)).statusCode).toBe(400);
      expect((await stimmt('nirgends', 'x')).statusCode).toBe(404);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/board/projekt/gibtsnicht/punkt/x/stimmt',
            headers: asUi,
            payload: { fassung: 'x' },
          })
        ).statusCode
      ).toBe(404);
    });

    it('joe_ok is never written by anything but the click: stimmt.jsonl holds Joe only', async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'k' });
      const f = (await steckbrief('gegenverkehr')).fassung;
      await stimmt('gegenverkehr', f);
      const rows = readFileSync(join(dir, 'projekte', 'neon', 'stimmt.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(rows).toEqual([
        {
          v: 1,
          ts: expect.any(String),
          knoten: 'punkt:gegenverkehr',
          nutzer: 'joe',
          fassung: f,
          quelle: 'browser-ui',
          weg: expect.stringMatching(/^(domain|lokal)$/),
        },
      ]);
    });

    it('a link into nowhere makes the text a gap, and joe_ok stays reachable once the click is on the newest version', async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'Siehe [[m:gibtsnicht|Ding]].' });
      expect((await steckbrief('gegenverkehr')).textStand).toBe('luecke');
      await info('gegenverkehr', { kurz: 'Siehe [[m:brems-slalom|Slalom]].' });
      expect((await steckbrief('gegenverkehr')).textStand).toBe('entwurf');
    });
  });

  describe('§3 links in texts', () => {
    it('fields carry teile; links list both directions; dead links carry the note; nothing is stored', async () => {
      await themen();
      await info('gegenverkehr', {
        kurz: 'Siehe [[m:brems-slalom|Brems-Slalom]] und [[m:nirgends|Nichts]] sowie [[k:3f2a91c0|Karte]].',
      });
      await info('brems-slalom', { kurz: 'Kommt aus [[m:gegenverkehr|Gegenverkehr]].' });
      store.append({ task: T1, station: 'ursache', text: 'U', autor: { session: AGENT, name: 'x' } });
      const g = await steckbrief('gegenverkehr');
      const teile = g.felder[0].teile;
      expect(teile[0]).toBe('Siehe ');
      expect(teile[1]).toEqual({
        ziel: 'punkt:brems-slalom',
        wort: 'Brems-Slalom',
        name: 'Brems-Slalom',
        art: 'thema',
      });
      expect(teile[3]).toEqual({ ziel: null, wort: 'Nichts', hinweis: 'Link ins Leere: nirgends' });
      expect(teile[5]).toMatchObject({ ziel: `karte:${T1}`, wort: 'Karte', art: 'karte' });
      expect(g.links.map((l: any) => [l.richtung, l.ziel, l.quelle, l.hinweis ?? null])).toEqual([
        ['ein', 'punkt:brems-slalom', 'kurz', null], // topics are read by key: brems-slalom first
        ['aus', 'punkt:brems-slalom', 'kurz', null],
        ['aus', null, 'kurz', 'Link ins Leere: nirgends'],
        ['aus', `karte:${T1}`, 'kurz', null],
      ]);
      expect(g.links[1]).toMatchObject({
        art: 'verweist',
        artName: 'verweist auf',
        herkunft: 'text',
        bestaetigt: null,
        zielName: 'Brems-Slalom',
      });
      expect(g.links[0]).toMatchObject({ artName: 'erwähnt in', zielName: 'Brems-Slalom' });
      // The other end sees the opposite direction.
      const b = await steckbrief('brems-slalom');
      expect(b.links.map((l: any) => [l.richtung, l.ziel, l.artName])).toEqual([
        ['aus', 'punkt:gegenverkehr', 'verweist auf'],
        ['ein', 'punkt:gegenverkehr', 'erwähnt in'],
      ]);
      // Never stored.
      expect(() => readFileSync(join(dir, 'projekte', 'neon', 'beziehungen.jsonl'), 'utf8')).toThrow();
    });

    it('the tree shows them as relation rows with origin text at both ends; the writing route refuses that origin', async () => {
      await themen();
      await info('gegenverkehr', { kurz: 'Siehe [[m:brems-slalom|Slalom]].' });
      const { data } = await get('/baum');
      const flat = (k: any): any[] => [k, ...k.kinder.flatMap(flat)];
      const nodes = data.wurzeln.flatMap(flat);
      const g = nodes.find((k: any) => k.id === 'punkt:gegenverkehr');
      const b = nodes.find((k: any) => k.id === 'punkt:brems-slalom');
      expect(g).toMatchObject({ thema: true, textStand: 'entwurf', punktArt: 'meilenstein' });
      expect(b).toMatchObject({ thema: true, textStand: 'luecke', punktArt: 'unterpunkt' });
      expect(nodes.find((k: any) => k.id === 'punkt:lv-07')).toMatchObject({ thema: false, textStand: null });
      expect(g.bezuege).toEqual([
        expect.objectContaining({
          richtung: 'aus',
          art: 'verweist',
          artName: 'verweist auf',
          herkunft: 'text',
          bestaetigt: true,
          zielKnoten: 'punkt:brems-slalom',
          id: expect.stringMatching(/^text:/),
        }),
      ]);
      expect(b.bezuege).toEqual([
        expect.objectContaining({
          richtung: 'ein',
          artName: 'erwähnt in',
          zielKnoten: 'punkt:gegenverkehr',
          herkunft: 'text',
        }),
      ]);
      expect(data.summe.bezuege).toBe(1);
      const w = await post('/beziehung', as(KOORD), {
        von: 'ms:gegenverkehr',
        art: 'verweist',
        nach: 'ms:brems-slalom',
        herkunft: 'text',
      });
      expect(w.statusCode).toBe(400);
    });

    it('the two new standard kinds exist in code (no board.json entry); a stored line with origin text is ignored when reading', async () => {
      await themen();
      const { data } = await get('/punkte');
      expect(data.bezugsarten.slice(-3, -1)).toEqual([
        { key: 'verweist', name: 'verweist auf', rueck: 'erwähnt in' },
        { key: 'verkehr', name: 'Verkehr gebaut aus', rueck: 'liefert Verkehr für' },
      ]);
      const r = await post('/beziehung', as(KOORD), { von: 'ms:lv-07', art: 'verkehr', nach: 'ms:gegenverkehr' });
      expect(r.statusCode).toBe(200);
      const tree = (await get('/baum')).data;
      const flat = (k: any): any[] => [k, ...k.kinder.flatMap(flat)];
      const lv = tree.wurzeln.flatMap(flat).find((k: any) => k.id === 'punkt:lv-07');
      const gv = tree.wurzeln.flatMap(flat).find((k: any) => k.id === 'punkt:gegenverkehr');
      expect(lv.bezuege[0]).toMatchObject({ artName: 'Verkehr gebaut aus', richtung: 'aus' });
      expect(gv.bezuege[0]).toMatchObject({ artName: 'liefert Verkehr für', richtung: 'ein' });
      // A forged stored line with origin text does not count.
      const { appendFileSync } = await import('node:fs');
      appendFileSync(
        join(dir, 'projekte', 'neon', 'beziehungen.jsonl'),
        `${JSON.stringify({ v: 1, id: randomUUID(), ts: '2026-11-30T10:00:00Z', von: 'punkt:lv-07', nach: 'punkt:choreografie', art: 'verweist', herkunft: 'text', autor: null })}\n`
      );
      expect((await get('/beziehungen')).data.beziehungen).toHaveLength(1);
    });
  });

  describe('§4 begriffe', () => {
    it("one entry per alias, the topic's name counts as one; short text, example and the picture path; only topics", async () => {
      await themen();
      expect((await get('/begriffe')).data).toEqual([
        expect.objectContaining({ alias: 'Brems-Slalom', knoten: 'punkt:brems-slalom' }),
        expect.objectContaining({ alias: 'Slalom', knoten: 'punkt:brems-slalom' }),
        expect.objectContaining({ alias: 'Bremsen', knoten: 'punkt:brems-slalom' }),
        expect.objectContaining({ alias: 'Choreografie', knoten: 'punkt:choreografie' }),
        expect.objectContaining({ alias: 'Gegenverkehr', knoten: 'punkt:gegenverkehr' }),
      ]);
      await info('brems-slalom', { kurz: 'Vor der Kurve bremsen.', beispiel: 'Level 7, Kurve 3' });
      const kopie = randomUUID();
      msInfo.append({
        projekt: 'neon',
        key: 'brems-slalom',
        refs: [{ art: 'datei', host: 'h', pfad: '/x/y.png', kopie: { id: kopie, mime: 'image/png', size: 10 } }],
        autor: { session: AGENT, name: 'x' },
      });
      const b = (await get('/begriffe')).data.find((x: any) => x.alias === 'Slalom');
      expect(b).toEqual({
        alias: 'Slalom',
        knoten: 'punkt:brems-slalom',
        name: 'Brems-Slalom',
        kurz: 'Vor der Kurve bremsen.',
        bild: kopie,
        bildUrl: `/api/board/projekt/neon/meilenstein/brems-slalom/kopie/${kopie}`,
        beispiel: 'Level 7, Kurve 3',
        textStand: 'entwurf',
      });
      const ohneBild = (await get('/begriffe')).data.find((x: any) => x.alias === 'Gegenverkehr');
      expect(ohneBild.bildUrl).toBeNull();
      expect(ohneBild).not.toHaveProperty('bild');
      expect(ohneBild.textStand).toBe('luecke');
    });

    it("a word is only ever one topic's: the first (by key) keeps a contested name", async () => {
      await themen();
      // A second topic cannot take an alias, but may be NAMED like an alias of another: the alias wins by order of key.
      await punkt({ key: 'aaa', name: 'Slalom', art: 'meilenstein', bereich: 'verkehr', thema: true });
      const list = (await get('/begriffe')).data.filter((x: any) => x.alias.toLowerCase() === 'slalom');
      expect(list).toHaveLength(1);
      expect(list[0].knoten).toBe('punkt:aaa');
    });

    it('404 for an unknown project', async () => {
      expect((await app.inject({ method: 'GET', url: '/api/board/projekt/gibtsnicht/begriffe' })).statusCode).toBe(404);
    });
  });

  describe('§0 fragen dazu', () => {
    /** Card T1 at Brems-Slalom with a decision Joe answered and an approval request Joe sent back; card T2 elsewhere. */
    const karten = async () => {
      await themen();
      const e = (task: string, station: string, text: string, extra: Record<string, unknown> = {}) =>
        store.append({
          task,
          station: station as never,
          text,
          autor: { session: AGENT, name: 'gameplay-w1' },
          ...extra,
        });
      e(T1, 'ursache', 'U');
      e(T2, 'ursache', 'U2');
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/board/${T1}/meilenstein`,
            headers: as(AGENT),
            payload: { meilenstein: 'choreografie' },
          })
        ).statusCode
      ).toBe(200);
      const d = e(T1, 'entscheidung', 'Wie stark bremsen?', {
        entscheidung: {
          optionen: [
            { key: 'a', text: 'wenig' },
            { key: 'b', text: 'viel' },
          ],
        },
      }).entry;
      const d2 = e(T2, 'entscheidung', 'Andere Frage?', {
        entscheidung: {
          optionen: [
            { key: 'a', text: 'ja' },
            { key: 'b', text: 'nein' },
          ],
        },
      }).entry;
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/board/entscheidung/${d.id.slice(0, 8)}/antwort`,
            headers: asUi,
            payload: { option: 'b' },
          })
        ).statusCode
      ).toBe(200);
      const a = e(T1, 'anfrage', 'Abnahme', {
        anfrage: { aenderung: 'Bremsen geändert', frage: 'Passt das so?' },
      }).entry;
      store.append({
        task: T1,
        station: 'nachbessern',
        text: 'Noch zu hart',
        autor: null,
        anfrageId: a.id,
        klick: { quelle: 'browser-ui' },
      });
      return { d: d.id, d2: d2.id, a: a.id };
    };
    const pfad = (id: string) => `/knoten/${encodeURIComponent(id)}/fragen`;

    it('a point lists the decisions and approvals of the cards placed at it, oldest first, with the answers', async () => {
      const k = await karten();
      const { status, data } = await get(pfad('punkt:choreografie'));
      expect(status).toBe(200);
      expect(Array.isArray(data)).toBe(true);
      expect(data.map((x: any) => [x.art, x.id])).toEqual([
        ['entscheidung', k.d],
        ['abnahme', k.a],
      ]);
      expect(data[0]).toMatchObject({
        task: T1,
        frage: 'Wie stark bremsen?',
        optionen: [
          { key: 'a', text: 'wenig' },
          { key: 'b', text: 'viel' },
        ],
        antwort: { text: 'viel', option: 'b', ts: expect.any(String), quelle: 'browser-ui' },
      });
      expect(data[1]).toMatchObject({
        task: T1,
        frage: 'Passt das so?',
        antwort: { option: 'nachbessern', text: 'Noch zu hart', quelle: 'browser-ui' },
      });
      expect(data[1]).not.toHaveProperty('optionen');
      expect(data[0].ts <= data[1].ts).toBe(true);
    });

    it('questions of a sub-point show on its parent; a card shows its own; an area all of its cards; the other card stays out', async () => {
      const k = await karten();
      expect((await get(pfad('punkt:brems-slalom'))).data).toEqual([]);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/board/${T2}/meilenstein`,
            headers: as(AGENT),
            payload: { meilenstein: 'brems-slalom' },
          })
        ).statusCode
      ).toBe(400); // a sub-point is no milestone
      // Tie T2 to the sub-point by a relation instead.
      await post('/beziehung', as(KOORD), { von: `karte:${T2}`, art: 'bezieht_sich_auf', nach: 'ms:brems-slalom' });
      expect((await get(pfad('punkt:brems-slalom'))).data.map((x: any) => x.id)).toEqual([k.d2]);
      expect((await get(pfad('punkt:choreografie'))).data.map((x: any) => x.id).sort()).toEqual(
        [k.d, k.a, k.d2].sort()
      );
      expect((await get(pfad(`karte:${T1}`))).data.map((x: any) => x.id)).toEqual([k.d, k.a]);
      expect((await get(pfad(`karte:${T2.slice(0, 8)}`))).data.map((x: any) => x.id)).toEqual([k.d2]);
      expect((await get(pfad('bereich:verkehr'))).data).toHaveLength(3);
      expect((await get(pfad('bereich:level'))).data).toEqual([]);
    });

    it('one decision by its id (8+ characters); unknown nodes 404, bad ids 400', async () => {
      const k = await karten();
      const one = await get(pfad(`entscheid:${k.d.slice(0, 8)}`));
      expect(one.data.map((x: any) => x.id)).toEqual([k.d]);
      expect((await app.inject({ method: 'GET', url: `${base}${pfad('entscheid:deadbeef')}` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `${base}${pfad('entscheid:abc')}` })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: `${base}${pfad('punkt:nirgends')}` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `${base}${pfad('bereich:nirgends')}` })).statusCode).toBe(404);
      expect((await app.inject({ method: 'GET', url: `${base}${pfad('quatsch')}` })).statusCode).toBe(400);
      expect((await app.inject({ method: 'GET', url: `${base}${pfad('wiki:Seite')}` })).statusCode).toBe(400);
      expect(
        (await app.inject({ method: 'GET', url: `/api/board/projekt/gibtsnicht${pfad('punkt:x')}` })).statusCode
      ).toBe(404);
    });

    it('an open decision is listed without an answer', async () => {
      await themen();
      store.append({ task: T1, station: 'ursache', text: 'U', autor: { session: AGENT, name: 'x' } });
      await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/meilenstein`,
        headers: as(AGENT),
        payload: { meilenstein: 'choreografie' },
      });
      store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Offen?',
        autor: { session: AGENT, name: 'x' },
        entscheidung: {
          optionen: [
            { key: 'a', text: 'a' },
            { key: 'b', text: 'b' },
          ],
        },
      });
      const l = (await get(pfad('punkt:choreografie'))).data;
      expect(l).toHaveLength(1);
      expect(l[0]).not.toHaveProperty('antwort');
    });
  });

  describe('§5.2 `board meilenstein` takes milestones of punkte.jsonl', () => {
    it('a milestone from punkte.jsonl is accepted (the card shows in the tree and the profile); a sub-point is not', async () => {
      await themen();
      store.append({ task: T1, station: 'ursache', text: 'U', autor: { session: AGENT, name: 'x' } });
      const r = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/meilenstein`,
        headers: as(AGENT),
        payload: { meilenstein: 'choreografie' },
      });
      expect(r.statusCode).toBe(200);
      const bad = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/meilenstein`,
        headers: as(AGENT),
        payload: { meilenstein: 'brems-slalom' },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toContain('choreografie');
      await app
        .inject({
          method: 'POST',
          url: `/api/board/${T1}/meilenstein`,
          headers: asUi,
          payload: { meilenstein: 'unbekannt' },
        })
        .then((x) => expect(x.statusCode).toBe(400));
      const s = await steckbrief('choreografie');
      expect(s.karten.map((c: any) => c.task)).toEqual([T1]);
      const flat = (k: any): any[] => [k, ...k.kinder.flatMap(flat)];
      const ch = (await get('/baum')).data.wurzeln.flatMap(flat).find((k: any) => k.id === 'punkt:choreografie');
      expect(ch.kinder.some((c: any) => c.id === `karte:${T1}`)).toBe(true);
      // A milestone of board.json still works.
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/board/${T1}/meilenstein`,
            headers: as(AGENT),
            payload: { meilenstein: 'lv-07' },
          })
        ).statusCode
      ).toBe(200);
    });
  });
});
