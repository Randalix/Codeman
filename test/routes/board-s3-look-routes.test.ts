/**
 * @fileoverview S3 (Stand-Sperren), the click path of a look: Joe's `look abgenommen` approves the candidate as a whole (Joe's choice d03a652f a), so ALL its pictures with a
 * state get one `[Board-Stand]` line each, `typ: abnahme`, `gewaehlt: true`, each with its OWN state (`sidecar` for a sidecar, null for git, null + `quelle: nachgereicht` for a state handed
 * in at the candidate); a picture without a state gets none; the line goes to the lead plattform; a taken-back approval ends the pick (K3). Fake clock, no git.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { wahlenVon } from '../../src/board/board-stand-meldung.js';
import { lookScope, type StandStore } from '../../src/board/board-stand-store.js';
import type { StandDienst } from '../../src/web/routes/board-stand-dienst.js';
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
const PLAT = 'cccccccc-3333-4333-8333-333333333333';
const asOther = { 'x-codeman-parent-session': OTHER };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const H40 = (c: string) => c.repeat(40);

const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      abteilungs_leitung: { plattform: 'plattform-w1' },
      gf: 'gf-w3',
      koordinator: 'neon-koord',
      bereiche: [
        {
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt-w2',
          steckbrief_felder: [{ key: 'fahrbahn', label: 'Fahrbahn' }],
          seite: [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }],
        },
      ],
      meilensteine: [{ key: 'st-1', bereich: 'strassen', name: 'Autobahn' }],
    },
  },
} as never;

describe('Stand-Sperren S2b (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let msInfo: MsInfoStore;
  const schalter = { an: true };
  let dienst: StandDienst;
  let stand: StandStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    schalter.an = true;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-04T10:00:00Z'));
    dir = mkdtempSync(join(tmpdir(), 'board-s2b-routes-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(OTHER) ?? createMockSession(OTHER)) as unknown as { name: string };
    s.name = 'welt-w2';
    ctx.sessions.set(OTHER, s as never);
    const pl = (ctx.sessions.get(PLAT) ?? createMockSession(PLAT)) as unknown as { name: string };
    pl.name = 'plattform-w1';
    ctx.sessions.set(PLAT, pl as never);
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
    const out: { dienst?: StandDienst; stand?: StandStore } = {};
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      standPflicht: () => schalter.an,
      standTimer: false,
      standOut: out,
      punktMailer: { debounceMs: 0 },
    });
    dienst = out.dienst!;
    stand = out.stand!;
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
    vi.useRealTimers();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const url = '/api/board/projekt/neon/meilenstein/st-1';
  const post = (path: string, payload: unknown, headers: Record<string, string> = asOther) =>
    app.inject({ method: 'POST', url: `${url}${path}`, headers, payload: payload as never });
  const bytes = (n: string) => Buffer.concat([PNG, Buffer.from(n)]);
  const hash = (n: string) => createHash('sha256').update(bytes(n)).digest('hex');
  const sidecarStand = (n: string, o: Record<string, unknown> = {}) => ({
    sha: H40('a'),
    head_sha: H40('a'),
    branch: 'feat/x',
    repo: 'neon',
    dirty: false,
    bild_sha256: hash(n),
    quelle: 'sidecar',
    devRef: null,
    inDev: null,
    geprueftAm: '2026-12-04T09:00:00.000Z',
    ...o,
  });
  const gitStand = (sha = H40('b')) => ({
    sha,
    branch: 'feat/x',
    repo: 'neon',
    devRef: 'origin/dev',
    inDev: true,
    geprueftAm: '2026-12-04T09:30:00.000Z',
    dirty: null,
    quelle: 'git',
  });
  const bildMit = async (n: string, angabe: Record<string, unknown> | null, teilName: string) => {
    const m = multipartFile(`${n}.png`, 'image/png', bytes(n));
    const up = await app.inject({
      method: 'POST',
      url: `${url}/kopie`,
      payload: m.body,
      headers: { ...asOther, 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie as { id: string; mime: string; size: number };
    const ref = { art: 'datei', host: 'albus', pfad: `/x/${n}.png`, kopie, ...(angabe ?? {}) };
    const teile = [{ name: teilName, zustand: 'ok', bild: kopie.id }];
    if (angabe) expect((await post('/info', { felder: {}, refs: [ref], teile })).statusCode).toBe(200);
    else
      msInfo.append({
        projekt: 'neon',
        key: 'st-1',
        felder: {},
        refs: [ref],
        teile,
        autor: { session: OTHER, name: 'welt-w2' },
      });
    return kopie.id;
  };
  const kandidat = (bilder: unknown[]) => post('/look', { stufe: 'kandidat', bilder });
  const abnehmen = (bild: string) => post('/look', { stufe: 'abgenommen', bild }, asUi);
  const zeilen = () =>
    agentInbox
      .read(PLAT, { receiver: false })
      .messages.map((m) => m.text)
      .filter((t) => t.startsWith('[Board-Stand] '));
  const payloads = () => zeilen().map((t) => JSON.parse(t.slice('[Board-Stand] '.length)) as Record<string, any>);

  it('a candidate of three pictures with three states, approved by Joe as a whole: THREE lines, every one true, each with its own state and origin', async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'Heck links');
    const b = await bildMit('b', { stand: sidecarStand('b', { sha: H40('c') }) }, 'Heck rechts');
    const c = await bildMit('c', null, 'Lichtspur');
    expect((await kandidat([{ bild: a }, { bild: b }, { bild: c, stand: gitStand(H40('d')) }])).statusCode).toBe(200);
    const r = await abnehmen(b);
    expect(r.statusCode, r.body).toBe(200);
    await dienst.idle();
    const p = payloads();
    expect(p).toHaveLength(3);
    const by = Object.fromEntries(p.map((x) => [x.kopie.id, x]));
    for (const x of p) {
      expect(x.typ).toBe('abnahme');
      expect(x.gewaehlt).toBe(true);
      expect(x.wahl).toBeUndefined();
      expect(x.karte).toBe('st-1');
      expect(x.ereignis).toBe(r.json().data.id);
    }
    // a sidecar state: the whole stored state in `sidecar`
    expect(by[a].sha).toBe(H40('a'));
    expect(by[a].sidecar).toMatchObject({ quelle: 'sidecar', bild_sha256: hash('a') });
    expect(by[b].sha).toBe(H40('c'));
    // a state handed in at the candidate: no sidecar, and the line says it is not tied to the picture
    expect(by[c].sidecar).toBeNull();
    expect(by[c].quelle).toBe('nachgereicht');
    expect(by[c].sha).toBe(H40('d'));
    expect(by[a].quelle).toBeUndefined();
    expect(by[c].kopie.sha256).toBe(hash('c'));
    expect(by[c].kopie.pfad).toBe(msInfo.kopiePath('neon', 'st-1', c));
  });
  it('a state from git (uploaded with --sha) has `sidecar: null` and no `quelle`', async () => {
    const a = await bildMit('a', { stand: gitStand() }, 'Heck');
    await kandidat([{ bild: a }]);
    await abnehmen(a);
    await dienst.idle();
    expect(payloads()[0]).toMatchObject({ sha: H40('b'), sidecar: null });
    expect(payloads()[0].quelle).toBeUndefined();
  });
  it('a picture without a state in the candidate (switch off) gets no line; a picture "without code" neither', async () => {
    schalter.an = false;
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'A');
    const b = await bildMit('b', null, 'B');
    const c = await bildMit('c', { ohneStand: { grund: 'Konzept' } }, 'C');
    expect((await kandidat([{ bild: a }, { bild: b }, { bild: c }])).statusCode).toBe(200);
    await abnehmen(a);
    await dienst.idle();
    expect(payloads().map((x) => x.kopie.id)).toEqual([a]);
  });
  it('an approval without any candidate line (nothing inherited, "Stand fehlt"): no line', async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'A');
    expect((await abnehmen(a)).statusCode).toBe(200);
    await dienst.idle();
    expect(zeilen()).toHaveLength(0);
  });
  it("the lead only candidates: a candidate (the lead's own line) sends nothing, only Joe's approval does", async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'A');
    await kandidat([{ bild: a }]);
    await dienst.idle();
    expect(zeilen()).toHaveLength(0);
  });
  it('the approval is recorded as a pick (noch nicht im Spiel); taking it back ends the pick (K3)', async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'A');
    await kandidat([{ bild: a }]);
    const r = await abnehmen(a);
    expect(r.statusCode).toBe(200);
    await dienst.idle();
    const w = wahlenVon(stand.read(lookScope('neon', 'st-1')));
    expect(w).toHaveLength(1);
    expect(dienst.wahlenMitZustand(lookScope('neon', 'st-1'))[0].anzeige?.zustand).toBe('noch-nicht-im-spiel');
    const z = await post(`/look/${r.json().data.id}/zurueck`, {}, asUi);
    expect(z.statusCode, z.body).toBe(200);
    expect(dienst.wahlenMitZustand(lookScope('neon', 'st-1'))[0].anzeige?.zustand).toBe('abgeloest');
  });

  it('review W1: a look approval over the API (no board header) is refused (403) and makes no line, no pick and no note', async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'A');
    await kandidat([{ bild: a }]);
    const r = await post('/look', { stufe: 'abgenommen', bild: a }, { 'user-agent': 'curl/8' });
    expect(r.statusCode).toBe(403);
    await dienst.idle();
    expect(zeilen()).toHaveLength(0);
    expect(wahlenVon(stand.read(lookScope('neon', 'st-1')))).toHaveLength(0);
    expect(stand.read(lookScope('neon', 'st-1')).some((z) => z.art === 'stand-vermerk')).toBe(false);
  });
  it('review W2: a refused report of the game on a look point leaves ONE hint of the board on the point per sender and hour', async () => {
    const a = await bildMit('a', { stand: sidecarStand('a') }, 'A');
    await kandidat([{ bild: a }]);
    const ab = await abnehmen(a);
    await dienst.idle();
    const w = wahlenVon(stand.read(lookScope('neon', 'st-1')))[0];
    const fremd = { 'x-codeman-parent-session': OTHER };
    const hinweise = () =>
      readFileSync(msInfo.dateiPfad('neon', 'st-1'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, any>)
        .filter((z) => z.art === 'kommentar' && z.typ === 'hinweis');
    const melde = () =>
      app.inject({
        method: 'POST',
        url: '/api/board/spielstand',
        headers: fremd,
        payload: { ereignis: w.ereignis, kopie: w.kopie, status: 'bild-passt', devSha: 'a'.repeat(40) },
      });
    expect((await melde()).statusCode).toBe(403);
    expect(hinweise()).toHaveLength(1);
    expect(hinweise()[0].text).toBe(`abgelehnt: spielstand bild-passt von ${OTHER.slice(0, 8)} (keine Berechtigung)`);
    expect(hinweise()[0].autor.name).toBe('Board');
    expect((await melde()).statusCode).toBe(403);
    expect(hinweise()).toHaveLength(1);
    void ab;
  });
});
