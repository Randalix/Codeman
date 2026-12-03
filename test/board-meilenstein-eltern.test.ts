/**
 * @fileoverview Punkt-Seite P1b: a board.json milestone may name its parent point (`eltern`), so
 * lv-06..lv-10 hang under lv-6-10 by meaning and its cards count as collective cards (§5, §13).
 * An unknown parent leaves the milestone under its area; a loop is refused when writing the point;
 * a home in a folder (ordnung.jsonl) still decides where the tree shows it.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../src/web/routes/board-routes.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../src/board/tw-source.js';
import { sessionView } from '../src/board/board-wiring.js';
import { loadProjects } from '../src/board/board-projects.js';
import { normalizeKopf } from '../src/board/board-karte.js';
import { PunktStore, startPunkte } from '../src/board/board-punkte.js';
import { MsInfoStore } from '../src/board/board-ms-info.js';
import { EntscheidStore } from '../src/board/board-entscheide.js';
import { OrdnungStore } from '../src/board/board-ordnung.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from './mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'bbbbbbbb-2222-4222-8222-222222222222';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const W = { session: AGENT, name: 'gameplay-w1' };

const CFG = {
  taskwarrior: 'aus',
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      bereiche: [{ key: 'level', name: 'Level' }],
      meilensteine: [
        { key: 'lv-07', bereich: 'level', name: 'Level 7', eltern: 'lv-6-10' },
        { key: 'lv-08', bereich: 'level', name: 'Level 8', eltern: 'ms:LV-6-10' },
        { key: 'lv-09', bereich: 'level', name: 'Level 9', eltern: 'lv-09' },
        { key: 'lv-10', bereich: 'level', name: 'Level 10', eltern: 'kein key!' },
        { key: 'lv-11', bereich: 'level', name: 'Level 11' },
      ],
    },
  },
} as unknown as BoardConfig;

describe('board.json: eltern of a milestone', () => {
  it('is read as a point key (punkt:/ms: allowed), never itself, else null', () => {
    const p = loadProjects(CFG).list.find((x) => x.key === 'neon')!;
    expect(p.meilensteine.map((m) => [m.key, m.eltern])).toEqual([
      ['lv-07', 'lv-6-10'],
      ['lv-08', 'lv-6-10'],
      ['lv-09', null],
      ['lv-10', null],
      ['lv-11', null],
    ]);
    expect(startPunkte(p).find((x) => x.key === 'lv-07')?.eltern).toBe('lv-6-10');
  });

  describe('tree, point writes and history', () => {
    let app: FastifyInstance;
    let ctx: MockRouteContext;
    let dir: string;
    let store: BoardStore;
    let ordnung: OrdnungStore;

    beforeEach(async () => {
      agentInbox.resetForTests();
      dir = mkdtempSync(join(tmpdir(), 'board-ms-eltern-'));
      app = Fastify({ logger: false });
      ctx = createMockRouteContext({ sessionId: AGENT });
      (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
      const k = createMockSession(KOORD) as unknown as { name: string };
      k.name = 'neon-koord';
      ctx.sessions.set(KOORD, k as never);
      store = new BoardStore(dir);
      const service = new BoardService(
        store,
        new TwSource({ loadConfig: () => CFG }),
        () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
        Date.now,
        () => loadProjects(CFG)
      );
      const msInfo = new MsInfoStore(dir);
      service.msInfo = msInfo;
      ordnung = new OrdnungStore(dir);
      registerBoardRoutes(app, ctx as never, {
        store,
        service,
        punkte: new PunktStore(dir),
        msInfo,
        entscheide: new EntscheidStore(dir),
        ordnung,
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

    const get = async (url: string) => {
      const r = await app.inject({ method: 'GET', url: `/api/board/projekt/neon${url}` });
      return { status: r.statusCode, data: (r.json() as { data: any }).data };
    };
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/board/projekt/neon${url}`, headers: as(KOORD), payload });
    const parentOf = async (id: string) => {
      const { data } = await get('/baum');
      const find = (k: any, parent: string | null): string | null | undefined => {
        if (k.id === id) return parent;
        for (const c of k.kinder) {
          const r = find(c, k.id);
          if (r !== undefined) return r;
        }
        return undefined;
      };
      for (const w of data.wurzeln) {
        const r = find(w, null);
        if (r !== undefined) return r;
      }
      return undefined;
    };
    const karte = (titel: string, ms: string): string => {
      const task = randomUUID();
      const kopf = normalizeKopf({ titel, abt: 'gameplay', art: 'task' });
      if ('error' in kopf) throw new Error(kopf.error);
      store.append({ task, station: 'karte', text: titel, autor: W, projekt: 'neon', karte: kopf });
      store.append({ task, station: 'meilenstein', text: ms, autor: W, meilenstein: { key: ms } });
      return task;
    };

    it('an unknown parent leaves the milestone under its area; once the point exists it hangs under it', async () => {
      expect(await parentOf('punkt:lv-07')).toBe('bereich:level');
      const r = await post('/punkt', { key: 'lv-6-10', name: 'Level 6–10', art: 'meilenstein', bereich: 'level' });
      expect(r.statusCode, r.body).toBe(200);
      expect(await parentOf('punkt:lv-07')).toBe('punkt:lv-6-10');
      expect(await parentOf('punkt:lv-08')).toBe('punkt:lv-6-10');
      expect(await parentOf('punkt:lv-11')).toBe('bereich:level');
    });

    it('a loop through a board.json parent is refused when writing the point', async () => {
      const r = await post('/punkt', { key: 'lv-6-10', name: 'Level 6–10', art: 'meilenstein', eltern: 'lv-07' });
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('Kreis');
    });

    it("the parent's card is a collective card in lv-07's history (sammel:lv-6-10)", async () => {
      await post('/punkt', { key: 'lv-6-10', name: 'Level 6–10', art: 'meilenstein', bereich: 'level' });
      const t = karte('Strecken L6 bis L10', 'lv-6-10');
      store.append({ task: t, station: 'kommentar', text: 'gilt für alle', autor: W } as never);
      const { status, data } = await get('/knoten/punkt:lv-07/verlauf');
      expect(status).toBe(200);
      expect(data.eintraege.filter((e: any) => e.task === t).every((e: any) => e.ueber === 'sammel:lv-6-10')).toBe(
        true
      );
      expect(data.eintraege.some((e: any) => e.task === t)).toBe(true);
      const elf = await get('/knoten/punkt:lv-11/verlauf');
      expect(elf.data.eintraege.some((e: any) => e.task === t)).toBe(false);
    });

    // C-2 (C3e, Joe: "Elternpunkt gilt"): this test said the folder wins; now the parent point wins and the home shows as a conflict.
    it('the parent point wins over a home in a folder; the assignment shows as a conflict (C3e)', async () => {
      await post('/punkt', { key: 'lv-6-10', name: 'Level 6–10', art: 'meilenstein', bereich: 'level' });
      const basis = { v: 1 as const, autor: null, ts: '2026-11-30T10:00:00.000Z' };
      ordnung.append('neon', {
        ...basis,
        id: 'o1',
        t: 'ordner',
        key: 'l6-l10',
        name: 'L6–L10',
        eltern: 'bereich:level',
        vorschlag: false,
      });
      ordnung.append('neon', {
        ...basis,
        id: 'o2',
        t: 'platz',
        knoten: ['punkt:lv-07'],
        heimat: 'ordner:l6-l10',
        folgeVon: 'ordner:l6-l10',
        folge: ['punkt:lv-07'],
      });
      expect(await parentOf('punkt:lv-07')).toBe('punkt:lv-6-10');
      expect(await parentOf('punkt:lv-08')).toBe('punkt:lv-6-10');
      // No ↗ row any more: the node did not leave its parent.
      expect(await parentOf('heim:punkt:lv-07')).toBeUndefined();
      const { data } = await get('/baum');
      expect(data.ordnungKonflikte).toContainEqual({
        knoten: 'punkt:lv-07',
        grund: expect.stringMatching(/Ordner L6–L10.*Elternpunkt Level 6–10/),
      });
    });
  });
});
