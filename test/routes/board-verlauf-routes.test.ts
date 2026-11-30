/**
 * @fileoverview GET …/knoten/:id/verlauf (Punkt-Seite P1, Test 2): answers, refusals, writes
 * nothing, fast enough; plus the kind `ersetzt` (§12 W4): only between decisions, a card answer
 * may be an end, another card entry is refused, a lead does not confirm.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { normalizeKopf } from '../../src/board/board-karte.js';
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
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const W = { session: AGENT, name: 'gameplay-w1' };

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [{ key: 'level', name: 'Level', leitung: 'welt-lead' }],
      meilensteine: [{ key: 'lv-6-10', bereich: 'level', name: 'Level 6–10' }],
    },
  },
} as BoardConfig;

describe('Verlauf (route) and ersetzt', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let punkte: PunktStore;
  let msInfo: MsInfoStore;
  let ent: EntscheidStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-verlauf-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
    for (const [id, name] of [
      [KOORD, 'neon-koord'],
      [LEIT, 'welt-lead'],
    ]) {
      const s = createMockSession(id) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    store = new BoardStore(dir);
    const service = new BoardService(
      store,
      new TwSource({ loadConfig: () => CFG }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    punkte = new PunktStore(dir);
    msInfo = new MsInfoStore(dir);
    ent = new EntscheidStore(dir);
    service.msInfo = msInfo;
    registerBoardRoutes(app, ctx as never, { store, service, punkte, msInfo, entscheide: ent });
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      done(null, payload);
    });
    installRouteErrorHandler(app);
    await app.ready();
  });
  // Level 7 is a point under lv-6-10 (punkte.jsonl), as the coordinator sets it.
  beforeEach(async () => {
    const r = await post('/punkt', as(KOORD), { key: 'lv-07', name: 'Level 7', art: 'meilenstein', eltern: 'lv-6-10' });
    expect(r.statusCode, r.body).toBe(200);
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const get = (q: string) => app.inject({ method: 'GET', url: `/api/board/projekt/neon/knoten/${q}` });
  const post = (url: string, headers: Record<string, string>, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/board/projekt/neon${url}`, headers, payload });
  const data = <T>(r: { json: () => unknown }) => (r.json() as { data: T }).data;

  /** A card in neon at a milestone, written like the card route does. */
  const karte = (titel: string, ms: string): string => {
    const task = randomUUID();
    const kopf = normalizeKopf({ titel, abt: 'gameplay', art: 'task' });
    if ('error' in kopf) throw new Error(kopf.error);
    store.append({ task, station: 'karte', text: titel, autor: W, projekt: 'neon', karte: kopf });
    store.append({ task, station: 'meilenstein', text: ms, autor: W, meilenstein: { key: ms } });
    return task;
  };
  /** A question with an answer by Joe's click: [question id, answer id]. */
  const frageMitAntwort = (task: string): [string, string] => {
    const f = store.append({
      task,
      station: 'entscheidung',
      text: 'Welcher Verkehr?',
      autor: W,
      entscheidung: {
        optionen: [
          { key: 'a', text: 'dünn' },
          { key: 'b', text: 'dicht' },
        ],
      },
    } as never).entry;
    const a = store.append({
      task,
      station: 'entschieden',
      text: 'dünn',
      autor: null,
      ref: f.id,
      wahl: { option: 'a', text: 'dünn' },
      klick: { quelle: 'browser-ui' },
    } as never).entry;
    return [f.id, a.id];
  };

  it('200 with entries, veraltet and Sammel; filter and paging by weiter', async () => {
    msInfo.append({ projekt: 'neon', key: 'lv-07', felder: { verkehr: 'dicht', polizei: 'zwei' }, autor: W });
    const t = karte('Gruppe 6–10', 'lv-6-10');
    frageMitAntwort(t);
    const r = await get('punkt:lv-07/verlauf');
    expect(r.statusCode, r.body).toBe(200);
    const d = data<any>(r);
    expect(d.knoten).toBe('punkt:lv-07');
    expect(d.eintraege.map((e: any) => e.art)).toEqual(
      expect.arrayContaining(['feld', 'feld', 'karte', 'board-entscheidung', 'punkt'])
    );
    expect(d.eintraege.find((e: any) => e.art === 'board-entscheidung')).toMatchObject({
      ueber: 'sammel:lv-6-10',
      joeKlick: true,
      task: t,
    });
    expect(d.veraltet.map((v: any) => v.feld).sort()).toEqual(['polizei', 'verkehr']);
    expect(d.gekuerzt).toBe(false);
    const worte = data<any>(await get('punkt:lv-07/verlauf?art=worte'));
    expect(worte.eintraege.every((e: any) => e.joeKlick || e.erfasst)).toBe(true);
    const s1 = data<any>(await get('punkt:lv-07/verlauf?limit=2'));
    expect(s1.eintraege).toHaveLength(2);
    expect(s1.weiter).toBeTruthy();
    const s2 = data<any>(await get(`punkt:lv-07/verlauf?limit=500&vor=${encodeURIComponent(s1.weiter)}`));
    expect(s2.eintraege.map((e: any) => e.id)).toEqual(d.eintraege.slice(2).map((e: any) => e.id));
    expect(s2.weiter).toBeNull();
    // ms: is the same point.
    expect((await get('ms:lv-07/verlauf')).statusCode).toBe(200);
  });

  it('400 for other nodes, art, cursor, limit; 404 for an unknown point or project', async () => {
    for (const q of [
      'bereich:level/verlauf',
      `karte:${AGENT}/verlauf`,
      'entscheid:abcdef12/verlauf',
      'wiki:Neon%2FLevel.md/verlauf',
      'quatsch/verlauf',
      'punkt:lv-07/verlauf?art=alles',
      'punkt:lv-07/verlauf?vor=gestern',
      'punkt:lv-07/verlauf?limit=501',
      'punkt:lv-07/verlauf?limit=0',
    ])
      expect((await get(q)).statusCode, q).toBe(400);
    expect((await get('punkt:gibts-nicht/verlauf')).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'GET', url: '/api/board/projekt/nix/knoten/punkt:lv-07/verlauf' })).statusCode
    ).toBe(404);
  });

  it('writes nothing; under 200 ms with 200 ms-info lines and 20 cards', async () => {
    for (let i = 0; i < 200; i++)
      msInfo.append({ projekt: 'neon', key: 'lv-07', felder: { verkehr: `v${i}`, polizei: `p${i % 7}` }, autor: W });
    for (let i = 0; i < 20; i++) {
      const t = karte(`Karte ${i}`, i % 2 ? 'lv-07' : 'lv-6-10');
      for (let j = 0; j < 10; j++) store.append({ task: t, station: 'kommentar', text: `k${j}`, autor: W } as never);
    }
    ent.append('neon', {
      datum: null,
      wortlaut: 'Verkehr dünn',
      art: 'entscheidung',
      quelle: 'mailbox:p',
      bezug: ['punkt:lv-07#verkehr'],
      belegt: true,
      herkunft: 'session',
      erfasstVon: W,
    });
    const stand = () => {
      const out: string[] = [];
      const walk = (d: string) => {
        for (const f of readdirSync(d, { withFileTypes: true })) {
          const p = join(d, f.name);
          if (f.isDirectory()) walk(p);
          else out.push(`${p}:${statSync(p).mtimeMs}:${statSync(p).size}`);
        }
      };
      walk(dir);
      return out.sort().join('\n');
    };
    await get('punkt:lv-07/verlauf'); // warm (caches, JIT)
    const vorher = stand();
    const t0 = performance.now();
    const r = await get('punkt:lv-07/verlauf?limit=500');
    const ms = performance.now() - t0;
    expect(r.statusCode).toBe(200);
    expect(data<any>(r).eintraege.length).toBeGreaterThan(400);
    expect(ms).toBeLessThan(200);
    expect(stand()).toBe(vorher);
  });

  it('ersetzt: a standard kind, only between decisions; a card answer is an end, another card entry 400; a lead does not confirm', async () => {
    const t = karte('Verkehr 7', 'lv-07');
    const [frage, antwort] = frageMitAntwort(t);
    const notiz = store.append({ task: t, station: 'notiz', text: 'nur eine Notiz', autor: W } as never).entry;
    const alt = ent.append('neon', {
      datum: null,
      wortlaut: 'Verkehr dicht',
      art: 'entscheidung',
      quelle: 'mailbox:a',
      bezug: ['punkt:lv-07'],
      belegt: true,
      herkunft: 'session',
      erfasstVon: W,
    }).entscheid;
    expect(data<any>(await app.inject({ method: 'GET', url: '/api/board/projekt/neon/punkte' })).bezugsarten).toEqual(
      expect.arrayContaining([{ key: 'ersetzt', name: 'ersetzt', rueck: 'abgelöst durch' }])
    );
    const bad1 = await post('/beziehung', as(AGENT), {
      von: 'punkt:lv-07',
      art: 'ersetzt',
      nach: `entscheid:${alt.id}`,
    });
    expect(bad1.statusCode).toBe(400);
    const bad2 = await post('/beziehung', as(AGENT), {
      von: `entscheid:${notiz.id}`,
      art: 'ersetzt',
      nach: `entscheid:${alt.id}`,
    });
    expect(bad2.statusCode).toBe(400);
    expect(bad2.body).toContain('keine Antwort');
    const ok = await post('/beziehung', as(AGENT), {
      von: `entscheid:${antwort}`,
      art: 'ersetzt',
      nach: `entscheid:${alt.id}`,
    });
    expect(ok.statusCode, ok.body).toBe(200);
    const b = data<any>(ok).beziehung;
    expect(b.herkunft).toBe('vorschlag');
    // The question id is a known end too (links already name card decisions by it).
    expect(
      (await post('/beziehung', as(AGENT), { von: `entscheid:${frage}`, art: 'ersetzt', nach: `entscheid:${alt.id}` }))
        .statusCode
    ).toBe(200);
    let v = data<any>(await get('punkt:lv-07/verlauf'));
    expect(v.ersetzt).toEqual(
      expect.arrayContaining([{ id: b.id, von: `entscheid:${antwort}`, nach: `entscheid:${alt.id}`, gilt: false }])
    );
    expect((await post(`/beziehung/${b.id}/bestaetigen`, as(LEIT), {})).statusCode).toBe(403);
    expect((await post(`/beziehung/${b.id}/bestaetigen`, asUi, {})).statusCode).toBe(200);
    v = data<any>(await get('punkt:lv-07/verlauf'));
    expect(v.ersetzt.find((x: any) => x.id === b.id).gilt).toBe(true);
  });

  it('Joe confirming a relation records the browser click (history shows it as his)', async () => {
    const r = await post('/beziehung', as(AGENT), {
      von: 'punkt:lv-07',
      art: 'bezieht_sich_auf',
      nach: 'punkt:lv-6-10',
    });
    const id = data<any>(r).beziehung.id;
    expect((await post(`/beziehung/${id}/bestaetigen`, asUi, {})).statusCode).toBe(200);
    const v = data<any>(await get('punkt:lv-07/verlauf'));
    expect(v.eintraege.find((e: any) => e.id === `bez:${id}#bestaetigt`)).toMatchObject({ joeKlick: true });
  });
});
