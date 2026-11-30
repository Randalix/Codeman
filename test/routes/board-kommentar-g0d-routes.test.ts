/**
 * @fileoverview G0d (Review G0b K1, K2): the catch-up at start asks every file with open comments once through the one
 * check (`kommentarPunkt`) and skips a point that may no longer carry comments (a log line without the comment's text,
 * no stale reason for the GF); the status path reads the comment again after its last await, so a comment taken back
 * or marked done meanwhile is not overwritten (409).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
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
const GF = 'cccccccc-3333-4333-8333-333333333333';
const asLead = { 'x-codeman-parent-session': LEAD };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const FX = new URL('../fixtures/levelkarten/', import.meta.url).pathname;
const JOE = { session: '', name: 'Joe' };

const config = (autosMitBereich: boolean): BoardConfig =>
  ({
    projekte: {
      neon: {
        name: 'Neon Getaway',
        gf: 'gf-w3',
        bereiche: [
          { key: 'level', name: 'Level', leitung: 'gameplay-w1' },
          { key: 'autos', name: 'Autos', leitung: 'gameplay-w1' },
        ],
        meilensteine: [
          { key: 'lv-07', bereich: 'level', name: 'Level 7' },
          { key: 'auto-1', ...(autosMitBereich ? { bereich: 'autos' } : {}), name: 'Das erste Auto' },
        ],
      },
    },
  }) as never;

describe('G0d: comment routes', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let karten: string;
  let kk: MsKommentarStore;
  let msInfo: MsInfoStore;
  let service: BoardService;
  let cfg = config(true);

  const build = async () => {
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const name = (id: string, n: string) => {
      const s = (ctx.sessions.get(id) ?? createMockSession(id)) as unknown as { name: string };
      s.name = n;
      ctx.sessions.set(id, s as never);
    };
    name(LEAD, 'gameplay-w1');
    name(GF, 'gf-w3');
    const store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg)
    );
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    kk = new MsKommentarStore((p, k) => msInfo.dateiPfad(p, k));
    const entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index: new BoardIndex({ store, entscheide, punkte }, dir),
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
  };

  beforeEach(async () => {
    agentInbox.resetForTests();
    cfg = config(true);
    dir = mkdtempSync(join(tmpdir(), 'board-g0d-'));
    karten = mkdtempSync(join(tmpdir(), 'board-g0d-karten-'));
    cpSync(FX, karten, { recursive: true });
    await build();
    // the start's catch-up (setImmediate) has run before a test arms anything
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setTimeout(r, 20));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(karten, { recursive: true, force: true });
  });

  const neu = (key: string, text = 'Tunnel heller', anker: Record<string, unknown> = { teil: 'karte', m: 9 }) =>
    kk.neu({ projekt: 'neon', key, text, typ: 'aenderung', anker: anker as never, autor: JOE, joe: true });
  const st = (id: string, status: string, headers: Record<string, string> = asLead) =>
    app.inject({
      method: 'POST',
      url: `/api/board/projekt/neon/kommentar/${id.slice(0, 8)}/status`,
      headers,
      payload: { status, text: 'ok' },
    });
  const zurueck = (key: string, id: string) =>
    app.inject({
      method: 'POST',
      url: `/api/board/projekt/neon/meilenstein/${key}/kommentar/${id}/zurueck`,
      headers: asUi,
      payload: {},
    });
  /** The next call of `meilensteinOf` (the one `kommentarPunkt` makes) waits until `freigeben()`. */
  const verzoegern = () => {
    let frei: () => void = () => {};
    const tor = new Promise<void>((r) => (frei = r));
    let scharf = true;
    const orig = service.meilensteinOf.bind(service);
    service.meilensteinOf = async (...a) => {
      if (scharf) {
        scharf = false;
        await tor;
      }
      return orig(...a);
    };
    return frei;
  };
  const warten = () => new Promise((r) => setTimeout(r, 20));

  describe('A4: the status path reads the comment again after the last await', () => {
    it('a comment taken back while the check waits is not overwritten (409)', async () => {
      const k = neu('lv-07');
      const frei = verzoegern();
      const antwort = Promise.resolve(st(k.id, 'gesehen')); // waits inside kommentarPunkt
      await warten();
      expect((await zurueck('lv-07', k.id)).statusCode).toBe(200);
      frei();
      const r = await antwort;
      expect(r.statusCode).toBe(409);
      expect(kk.finde('neon', 'lv-07', k.id)!.status).toBe('zurueckgezogen');
    });

    it('a comment marked done while the check waits is not overwritten (409)', async () => {
      const k = neu('lv-07');
      const frei = verzoegern();
      const antwort = Promise.resolve(st(k.id, 'gesehen'));
      await warten();
      kk.status({
        projekt: 'neon',
        key: 'lv-07',
        ref: k.id,
        status: 'erledigt',
        text: 'fertig',
        autor: { session: LEAD, name: 'gp' },
        joe: false,
      });
      frei();
      expect((await antwort).statusCode).toBe(409);
      const nach = kk.finde('neon', 'lv-07', k.id)!;
      expect(nach.status).toBe('erledigt');
      expect(nach.antwort).toBe('fertig');
    });

    it('without a race: gesehen, then erledigt works; a second erledigt is 409', async () => {
      const k = neu('lv-07');
      expect((await st(k.id, 'gesehen')).statusCode).toBe(200);
      expect((await st(k.id, 'erledigt')).statusCode).toBe(200);
      expect((await st(k.id, 'erledigt')).statusCode).toBe(409);
    });

    it("Joe's undo itself reads after its last await: a status written while it waits wins (409)", async () => {
      const k = neu('lv-07');
      const frei = verzoegern();
      const antwort = Promise.resolve(zurueck('lv-07', k.id));
      await warten();
      kk.status({
        projekt: 'neon',
        key: 'lv-07',
        ref: k.id,
        status: 'gesehen',
        autor: { session: LEAD, name: 'gp' },
        joe: false,
      });
      frei();
      expect((await antwort).statusCode).toBe(409);
      expect(kk.finde('neon', 'lv-07', k.id)!.status).toBe('gesehen');
    });
  });

  describe('A3: the catch-up asks every file through kommentarPunkt', () => {
    const neustart = async () => {
      await app.close();
      agentInbox.resetForTests();
      await build();
      await new Promise((r) => setImmediate(r));
      await warten();
      await app.close();
    };
    const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text);

    it('a point that kept its area is caught up as before', async () => {
      neu('auto-1', 'Heck ändern', { teil: 'bild', bild: randomUUID() });
      await neustart();
      expect(inbox(LEAD)).toHaveLength(1);
    });

    it('a point that lost its area is skipped: no report, no stale GF reason, a log line without the text', async () => {
      const k = neu('auto-1', 'GEHEIMER KOMMENTARTEXT', { teil: 'bild', bild: randomUUID() });
      cfg = config(false); // auto-1 lost its area
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      await neustart();
      expect(inbox(LEAD)).toHaveLength(0);
      expect(inbox(GF)).toHaveLength(0);
      expect(kk.finde('neon', 'auto-1', k.id)!.gemeldetAn).toBeUndefined();
      const zeilen = log.mock.calls.map((c) => c.join(' ')).filter((t) => t.includes('catch-up'));
      expect(zeilen.some((t) => t.includes('neon/auto-1') && t.includes('skipped'))).toBe(true);
      expect(zeilen.join('\n')).not.toContain('GEHEIMER KOMMENTARTEXT');
    });

    it('a level point is unaffected by the area of the others', async () => {
      neu('lv-07');
      cfg = config(false);
      await neustart();
      expect(inbox(LEAD)).toHaveLength(1);
    });
  });
});
