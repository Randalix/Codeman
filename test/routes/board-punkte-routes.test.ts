/**
 * @fileoverview Points and relations (Stufe 1, Block 6b): who sets points, herkunft per role,
 * proposals confirmed by the area's lead, taking back, `aufgaben?bezug=`.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { PunktStore, normRef, gilt } from '../../src/board/board-punkte.js';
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

const CFG: BoardConfig = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [
        { key: 'level', name: 'Level', leitung: 'welt-lead' },
        { key: 'autos', name: 'Autos' },
      ],
      meilensteine: [
        { key: 'lv-06', bereich: 'level', name: 'Level 6: Hafen' },
        { key: 'auto-1', bereich: 'autos', name: 'Das erste Auto' },
      ],
      bezugsarten: [{ key: 'spiegelt', name: 'spiegelt' }],
    },
  },
} as BoardConfig;

describe('points and relations (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let punkte: PunktStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-punkte-'));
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
    const store = new BoardStore(dir);
    const service = new BoardService(
      store,
      new TwSource({ loadConfig: () => CFG }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    punkte = new PunktStore(dir);
    registerBoardRoutes(app, ctx as never, { store, service, punkte, entscheide: new EntscheidStore(dir) });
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

  const post = (url: string, headers: Record<string, string>, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/board/projekt/neon${url}`, headers, payload });
  const data = <T>(r: { json: () => unknown }) => (r.json() as { data: T }).data;

  it('normRef: ms:/stelle: are points, wiki only as target and without ..', () => {
    expect(normRef('ms:LV-06', false)).toEqual({ ref: 'punkt:lv-06' });
    expect(normRef('stelle:zone-z3', true)).toEqual({ ref: 'punkt:zone-z3' });
    expect(normRef('wiki:Neon/Level 6.md', true)).toEqual({ ref: 'wiki:Neon/Level 6.md' });
    expect(normRef('wiki:Neon/Level 6.md', false)).toHaveProperty('error');
    expect(normRef('wiki:../geheim', true)).toHaveProperty('error');
    expect(normRef('level:6', true)).toHaveProperty('error');
  });

  it('points: coordinator anywhere, lead in its area, others refused; board.json is the start list', async () => {
    expect(
      (
        await post('/punkt', as(KOORD), {
          key: 'zone-z3',
          name: 'Z3 Hafenkante',
          art: 'stelle',
          bereich: 'autos',
          ort: { x: 1, y: 2, karte: 'nk_konzept' },
        })
      ).statusCode
    ).toBe(200);
    expect((await post('/punkt', as(LEIT), { key: 'lv-06-kran', name: 'Kran', eltern: 'lv-06' })).statusCode).toBe(200);
    // The lead of level is not lead of autos; an agent sets no points; nor does an unknown caller.
    expect((await post('/punkt', as(LEIT), { key: 'x1', name: 'X', bereich: 'autos' })).statusCode).toBe(403);
    expect((await post('/punkt', as(AGENT), { key: 'x2', name: 'X', bereich: 'level' })).statusCode).toBe(403);
    expect((await post('/punkt', {}, { key: 'x3', name: 'X' })).statusCode).toBe(403);
    // Joe from the board; board.json wins on its keys; no loops.
    expect((await post('/punkt', asUi, { key: 'frei', name: 'Frei' })).statusCode).toBe(200);
    expect((await post('/punkt', as(KOORD), { key: 'lv-06', name: 'Anders' })).statusCode).toBe(400);
    expect((await post('/punkt', as(KOORD), { key: 'frei', name: 'Frei', eltern: 'lv-06-kran' })).statusCode).toBe(200);
    expect((await post('/punkt', as(LEIT), { key: 'lv-06-kran', name: 'Kran', eltern: 'frei' })).statusCode).toBe(400);

    const l = data<{
      punkte: { key: string; bereich: string | null; aus: string; autor: unknown }[];
      bezugsarten: { key: string }[];
    }>(await app.inject({ method: 'GET', url: '/api/board/projekt/neon/punkte' }));
    expect(l.punkte.map((p) => p.key)).toEqual(['lv-06', 'auto-1', 'zone-z3', 'lv-06-kran', 'frei']);
    expect(l.punkte.find((p) => p.key === 'lv-06-kran')).toMatchObject({
      bereich: 'level',
      aus: 'punkte',
      autor: { name: 'welt-lead' },
    });
    expect(l.bezugsarten.map((a) => a.key)).toContain('spiegelt');
    expect(l.bezugsarten).toHaveLength(11); // 7 + verweist, verkehr (v4) + ersetzt (P1) + spiegelt
  });

  it('a changed zustand is a new line; the same point again writes nothing', async () => {
    await post('/punkt', as(KOORD), { key: 'absturz-a1-1', name: 'A1-1 Kante', zustand: 'bleibt' });
    const again = await post('/punkt', as(KOORD), { key: 'absturz-a1-1', name: 'A1-1 Kante', zustand: 'bleibt' });
    expect(data<{ neu: boolean }>(again).neu).toBe(false);
    await post('/punkt', as(KOORD), { key: 'absturz-a1-1', name: 'A1-1 Kante', zustand: 'behoben' });
    const file = join(dir, 'projekte', 'neon', 'punkte.jsonl');
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);
    expect(punkte.punkte('neon', []).find((p) => p.key === 'absturz-a1-1')?.zustand).toBe('behoben');
  });

  it('relations: from a card it counts (agent); between points an agent only proposes; the lead confirms', async () => {
    const card = await app.inject({
      method: 'POST',
      url: '/api/board/karte',
      headers: as(AGENT),
      payload: { titel: 'Kran baut', abt: 'gameplay' },
    });
    const task = data<{ task: string; projekt: string }>(card);
    expect(task.projekt).toBe('neon');
    const r1 = await post('/beziehung', as(AGENT), {
      von: `karte:${task.task}`,
      art: 'kommt_vorbei_an',
      nach: 'stelle:lv-06',
    });
    expect(data<{ beziehung: { herkunft: string; nach: string } }>(r1).beziehung).toMatchObject({
      herkunft: 'agent',
      nach: 'punkt:lv-06',
    });

    const r2 = await post('/beziehung', as(AGENT), {
      von: 'punkt:lv-06',
      art: 'haengt_ab_von',
      nach: 'punkt:auto-1',
      warum: 'braucht das Auto',
    });
    const vor = data<{ beziehung: { id: string; herkunft: string; bestaetigt: unknown } }>(r2).beziehung;
    expect(vor.herkunft).toBe('vorschlag');
    expect(gilt(vor as never)).toBe(false);
    // W2: the lead of level does not confirm it, auto-1 lies in autos; the coordinator does.
    const r3 = await post('/beziehung', as(LEIT), { von: 'punkt:lv-06', art: 'haengt_ab_von', nach: 'punkt:auto-1' });
    expect(data<{ neu: boolean; bestaetigt?: boolean }>(r3).bestaetigt).toBeFalsy();
    expect(gilt(punkte.beziehungen('neon')[1])).toBe(false);
    const r4 = await post('/beziehung', as(KOORD), { von: 'punkt:lv-06', art: 'haengt_ab_von', nach: 'punkt:auto-1' });
    expect(data<{ neu: boolean; bestaetigt: boolean }>(r4)).toMatchObject({ neu: false, bestaetigt: true });
    expect(punkte.beziehungen('neon')).toHaveLength(2);
    expect(gilt(punkte.beziehungen('neon')[1])).toBe(true);

    // Unknown kind, unknown point, wiki as source → 400; wiki as target is fine.
    expect(
      (await post('/beziehung', as(KOORD), { von: 'punkt:lv-06', art: 'beruehrt', nach: 'punkt:auto-1' })).statusCode
    ).toBe(400);
    expect(
      (await post('/beziehung', as(KOORD), { von: 'punkt:lv-99', art: 'liegt_in', nach: 'bereich:level' })).statusCode
    ).toBe(400);
    expect(
      (await post('/beziehung', as(KOORD), { von: 'wiki:a.md', art: 'liegt_in', nach: 'bereich:level' })).statusCode
    ).toBe(400);
    const w = await post('/beziehung', as(KOORD), {
      von: 'punkt:lv-06',
      art: 'spiegelt',
      nach: 'wiki:Neon/Level 6.md',
    });
    expect(data<{ beziehung: { herkunft: string } }>(w).beziehung.herkunft).toBe('board');

    // aufgaben?bezug=: the card through its relation.
    const list = await app.inject({ method: 'GET', url: '/api/board/aufgaben?bezug=ms:lv-06' });
    expect(data<{ uuid: string }[]>(list).map((t) => t.uuid)).toEqual([task.task]);
    const none = await app.inject({ method: 'GET', url: '/api/board/aufgaben?bezug=punkt:auto-1' });
    expect(data<unknown[]>(none)).toHaveLength(0);
  });

  it('a proposal counts nowhere until confirmed; taking back: the writer or a lead, not another agent', async () => {
    const r = await post('/beziehung', as(AGENT), { von: 'punkt:auto-1', art: 'liegt_in', nach: 'bereich:autos' });
    const id = data<{ beziehung: { id: string } }>(r).beziehung.id;
    // autos has no lead: the agent cannot confirm its own proposal, the coordinator can.
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/board/projekt/neon/beziehung/${id}/bestaetigen`,
          headers: as(AGENT),
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/board/projekt/neon/beziehung/${id}/bestaetigen`,
          headers: as(KOORD),
        })
      ).statusCode
    ).toBe(200);
    expect(gilt(punkte.beziehungen('neon')[0])).toBe(true);

    const r2 = await post('/beziehung', as(KOORD), { von: 'punkt:lv-06', art: 'liegt_in', nach: 'bereich:level' });
    const id2 = data<{ beziehung: { id: string } }>(r2).beziehung.id;
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/board/projekt/neon/beziehung/${id2}`, headers: as(AGENT) }))
        .statusCode
    ).toBe(403);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/board/projekt/neon/beziehung/${id}`, headers: as(AGENT) }))
        .statusCode
    ).toBe(200);
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/board/projekt/neon/beziehung/${id2}`, headers: as(LEIT) }))
        .statusCode
    ).toBe(200);
    expect(punkte.beziehungen('neon')).toHaveLength(0);
    const file = join(dir, 'projekte', 'neon', 'beziehungen.jsonl');
    // Append-only: 2 relations, 1 confirmation, 2 take-backs.
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(5);
  });

  it('computed relations stay proposals from any card and any writer; only a lead confirms them', async () => {
    const card = await app.inject({
      method: 'POST',
      url: '/api/board/karte',
      headers: as(AGENT),
      payload: { titel: 'Export', abt: 'gameplay' },
    });
    const task = data<{ task: string }>(card).task;
    const von = `karte:${task}`;
    const r = await post('/beziehung', as(AGENT), {
      von,
      art: 'kommt_vorbei_an',
      nach: 'punkt:lv-06',
      berechnet: true,
    });
    expect(data<{ beziehung: { herkunft: string } }>(r).beziehung.herkunft).toBe('berechnet');
    // The same from the card's agent without the flag does not confirm it.
    const again = await post('/beziehung', as(AGENT), { von, art: 'kommt_vorbei_an', nach: 'punkt:lv-06' });
    expect(data<{ neu: boolean; bestaetigt?: boolean }>(again)).toEqual(expect.objectContaining({ neu: false }));
    expect(gilt(punkte.beziehungen('neon')[0])).toBe(false);
    // Even the coordinator's computed relation is a proposal.
    const k = await post('/beziehung', as(KOORD), {
      von: 'punkt:lv-06',
      art: 'liegt_in',
      nach: 'bereich:level',
      berechnet: true,
    });
    expect(gilt(data<{ beziehung: never }>(k).beziehung)).toBe(false);
    // N3: a card without a milestone lies in no area: the lead of level does not confirm it.
    await post('/beziehung', as(LEIT), { von, art: 'kommt_vorbei_an', nach: 'punkt:lv-06' });
    expect(gilt(punkte.beziehungen('neon')[0])).toBe(false);
    // With its milestone in level, the card lies in level: now the lead confirms.
    const ms = await app.inject({
      method: 'POST',
      url: `/api/board/${task}/meilenstein`,
      headers: as(AGENT),
      payload: { meilenstein: 'lv-06' },
    });
    expect(ms.statusCode).toBe(200);
    await post('/beziehung', as(LEIT), { von, art: 'kommt_vorbei_an', nach: 'punkt:lv-06' });
    expect(gilt(punkte.beziehungen('neon')[0])).toBe(true);
  });

  it('W1: from a card of another department, or an unknown one, an agent only proposes', async () => {
    const card = await app.inject({
      method: 'POST',
      url: '/api/board/karte',
      headers: as(KOORD),
      payload: { titel: 'Fremde Karte', abt: 'welt' },
    });
    const task = data<{ task: string }>(card).task;
    const fremd = await post('/beziehung', as(AGENT), {
      von: `karte:${task}`,
      art: 'kommt_vorbei_an',
      nach: 'punkt:lv-06',
    });
    expect(data<{ beziehung: { herkunft: string } }>(fremd).beziehung.herkunft).toBe('vorschlag');
    const unbekannt = await post('/beziehung', as(AGENT), {
      von: 'karte:dddddddd-4444-4444-8444-444444444444',
      art: 'kommt_vorbei_an',
      nach: 'punkt:lv-06',
    });
    expect(data<{ beziehung: { herkunft: string } }>(unbekannt).beziehung.herkunft).toBe('vorschlag');
  });

  it('W3: a lead cannot take over a point of another area by naming its own', async () => {
    expect((await post('/punkt', as(KOORD), { key: 'auto-2', name: 'Auto 2', bereich: 'autos' })).statusCode).toBe(200);
    const r = await post('/punkt', as(LEIT), { key: 'auto-2', name: 'Jetzt meins', bereich: 'level' });
    expect(r.statusCode).toBe(403);
    const alle = data<{ punkte: { key: string; bereich: string | null }[] }>(
      await app.inject({ method: 'GET', url: '/api/board/projekt/neon/punkte' })
    ).punkte;
    expect(alle.find((p) => p.key === 'auto-2')?.bereich).toBe('autos');
    // In its own area it may.
    expect((await post('/punkt', as(LEIT), { key: 'lv-07', name: 'Level 7', bereich: 'level' })).statusCode).toBe(200);
    expect((await post('/punkt', as(LEIT), { key: 'lv-07a', name: 'Teil', eltern: 'auto-1' })).statusCode).toBe(403);
  });

  it('W6: points set as Joe are rate limited too (30 per 10 minutes), not unlimited', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 32; i++)
      codes.push((await post('/punkt', asUi, { key: `pt-${i}`, name: `Punkt ${i}` })).statusCode);
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    expect(codes.slice(30)).toContain(429);
  });
});
