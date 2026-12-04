/**
 * @fileoverview Milestone profiles (Steckbrief): store, routes and the parts cards show.
 *
 * Pins: only sessions write; the milestone must be on the map; fields are the area's list (level
 * set by default); per field the newest value counts and '' clears it; jargon is refused unless
 * --trotzdem (marked); copies only as uploaded here, served only when an entry names them; the
 * pictures shown are the newest set; a card's part under a listed name shows with its card.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const asAgent = { 'x-codeman-parent-session': AGENT };
const asOther = { 'x-codeman-parent-session': OTHER };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

const CFG: BoardConfig = {
  projekte: {
    neon: {
      name: 'Neon Getaway',
      bereiche: [
        { key: 'level', name: 'Level' },
        {
          key: 'autos',
          name: 'Autos',
          steckbrief_felder: [
            { key: 'modell', label: 'Modell' },
            { key: 'stand', label: 'Stand' },
            { key: 'Böse', label: 'nie' },
          ],
        },
      ],
      meilensteine: [
        {
          key: 'lv-06',
          bereich: 'level',
          name: 'Level 6: Hafen',
          teile: ['L6', 'L6', 'a|b'],
          konzept: 'Plans/Level 06',
        },
        { key: 'lv-07', bereich: 'level', name: 'Level 7', teile: ['L7'] },
        { key: 'auto-1', bereich: 'autos', name: 'Das erste Auto' },
      ],
    },
  },
};

describe('milestone profiles (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let msInfo: MsInfoStore;
  let service: BoardService;
  let entscheide: EntscheidStore;

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-ms-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'gameplay-w1';
    const o = createMockSession(OTHER) as unknown as { name: string };
    o.name = 'welt-w2';
    ctx.sessions.set(OTHER, o as never);
    store = new BoardStore(dir);
    const tasks = [{ uuid: T1, description: 'Strecken 6 bis 10', project: 'neon.gameplay', tags: ['problem'] }];
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async (_a: string[], input: string) => {
        const p = JSON.parse(input) as { tag?: string; status?: string };
        const res = p.tag === 'meilenstein' || p.status === 'completed' ? [] : tasks;
        return { code: 0, stdout: JSON.stringify({ ok: true, ergebnis: res }), stderr: '' };
      },
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    registerBoardRoutes(app, ctx as never, { store, service, msInfo, entscheide, punkte, index });
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string') {
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      }
      done(null, payload);
    });
    installRouteErrorHandler(app);
    await app.ready();
    await service.snapshot();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const url = (key = 'lv-06', projekt = 'neon') => `/api/board/projekt/${projekt}/meilenstein/${key}`;
  const info = (payload: Record<string, unknown>, key = 'lv-06', headers: Record<string, string> = asAgent) =>
    app.inject({ method: 'POST', url: `${url(key)}/info`, headers, payload });
  const get = async (key = 'lv-06') => (await app.inject({ method: 'GET', url: url(key) })).json().data;
  const upload = async (key = 'lv-06', headers: Record<string, string> = asAgent, data = PNG) => {
    const m = multipartFile('karte.png', 'image/png', data);
    return app.inject({
      method: 'POST',
      url: `${url(key)}/kopie`,
      payload: m.body,
      headers: { ...headers, 'content-type': m.contentType },
    });
  };
  const ref = (kopie: unknown) => ({
    art: 'datei',
    host: 'albus',
    pfad: '/x/karte.png',
    kopie,
    ohneStand: { grund: 'Testbild ohne Code' },
  });

  it('reads board.json: area fields, parts (unique, no |), concept', () => {
    const p = loadProjects(CFG).list[0];
    expect(p.bereiche[0].steckbriefFelder).toBeNull();
    expect(p.bereiche[1].steckbriefFelder).toEqual([
      { key: 'modell', label: 'Modell' },
      { key: 'stand', label: 'Stand' },
    ]);
    expect(p.meilensteine[0]).toMatchObject({ teile: ['L6'], konzept: 'Plans/Level 06' });
    expect(p.meilensteine[2]).toMatchObject({ teile: [], konzept: null });
  });

  it('an empty profile shows every level field as open, with name, concept and no pictures', async () => {
    const s = await get();
    expect(s).toMatchObject({ key: 'lv-06', name: 'Level 6: Hafen', konzept: 'Plans/Level 06', bilder: null });
    expect(s.felder.map((f: { key: string }) => f.key)).toEqual([
      'strecke',
      'laenge',
      'ziel',
      'verkehr',
      'polizei',
      'stand',
    ]);
    expect(s.felder.every((f: { aktuell: unknown }) => f.aktuell === null)).toBe(true);
  });

  it('F8: the profile has a section "entscheide" over bezug ms:<key>; the index route answers per ref', async () => {
    expect((await get()).entscheide).toEqual([]);
    entscheide.append('neon', {
      datum: '2026-11-20',
      wortlaut: 'Hafen bleibt nachts',
      art: 'vorgabe',
      quelle: 'wiki:Next Steps.md:12',
      bezug: ['ms:lv-06'],
      belegt: true,
      herkunft: 'extraktor',
      erfasstVon: null,
    });
    const s = await get();
    expect(s.entscheide).toHaveLength(1);
    expect(s.entscheide[0]).toMatchObject({
      art: 'entscheid',
      text: 'Hafen bleibt nachts',
      automatisch: true,
      quelle: 'wiki:Next Steps.md:12',
    });
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/index?ref=ms:lv-06' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ ref: 'ms:lv-06', gesamt: 1 });
    // K7: upper case finds the same (keys are lower case).
    const gross = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/index?ref=MS:LV-06' });
    expect(gross.json().data).toMatchObject({ ref: 'ms:lv-06', gesamt: 1 });
    expect((await app.inject({ method: 'GET', url: '/api/board/projekt/neon/index?ref=../x' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/board/projekt/gibtsnicht/index?ref=ms:a' })).statusCode).toBe(
      404
    );
  });

  it('only a session writes; unknown milestone or project is 404', async () => {
    expect((await info({ felder: { ziel: 'Polizei abhängen' } }, 'lv-06', asUi)).statusCode).toBe(403);
    expect((await info({ felder: { ziel: 'x' } }, 'lv-99')).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: url('lv-06', 'gibtsnicht') })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: url('lv-99') })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: url('B%C3%B6se', 'neon') })).statusCode).toBe(400);
  });

  it('per field the newest value counts, empty clears, history newest first with author', async () => {
    expect((await info({ felder: { strecke: 'Hafen bis Brücke', ziel: 'Polizei abhängen' } })).statusCode).toBe(200);
    expect(
      (await info({ felder: { ziel: 'Rechtzeitig ankommen' }, joe: 'Fahr bitte einmal Level 6.' }, 'lv-06', asOther))
        .statusCode
    ).toBe(200);
    expect((await info({ felder: { strecke: '' } })).statusCode).toBe(200);
    const s = await get();
    const f = (k: string) => s.felder.find((x: { key: string }) => x.key === k);
    expect(f('ziel').aktuell).toMatchObject({ wert: 'Rechtzeitig ankommen', autor: 'welt-w2' });
    expect(f('ziel').verlauf.map((v: { wert: string }) => v.wert)).toEqual([
      'Rechtzeitig ankommen',
      'Polizei abhängen',
    ]);
    expect(f('strecke').aktuell).toBeNull();
    expect(f('strecke').verlauf).toHaveLength(2);
    expect(s.joe).toMatchObject({ wert: 'Fahr bitte einmal Level 6.', autor: 'welt-w2' });
    expect(s.eintraege).toBe(3);
    const map = (await app.inject({ method: 'GET', url: '/api/board/projekt/neon/karte' })).json().data;
    const lv6 = map.bereiche[0].meilensteine.find((m: { key: string }) => m.key === 'lv-06');
    expect(lv6).toMatchObject({ steckbrief: true, teile: ['L6'], konzept: 'Plans/Level 06' });
    expect(map.bereiche[0].meilensteine.find((m: { key: string }) => m.key === 'lv-07').steckbrief).toBe(false);
  });

  it('fields are the area list: level keys refused for an asset, its own taken and shown in order', async () => {
    const bad = await info({ felder: { strecke: 'Hafen' } }, 'auto-1');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('modell, stand');
    expect((await info({ felder: { modell: 'Kleiner Sportwagen', stand: 'Im Spiel' } }, 'auto-1')).statusCode).toBe(
      200
    );
    const s = await get('auto-1');
    expect(s.felder.map((f: { label: string }) => f.label)).toEqual(['Modell', 'Stand']);
    expect((await info({ felder: { farbe: 'rot' } })).statusCode).toBe(400);
    expect((await info({})).statusCode).toBe(400);
  });

  it('length and one line: 300 characters per field, joe one sentence up to 160', async () => {
    expect((await info({ felder: { ziel: 'a'.repeat(301) } })).statusCode).toBe(400);
    expect((await info({ felder: { ziel: 'a'.repeat(300) } })).statusCode).toBe(200);
    expect((await info({ felder: { ziel: 'zwei\nZeilen' } })).statusCode).toBe(400);
    expect((await info({ joe: 'a'.repeat(161) })).statusCode).toBe(400);
  });

  it('jargon is refused unless trotzdem, then the value is marked', async () => {
    const r = await info({ felder: { verkehr: 'Choreo aus level_starts.json' } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toContain('level_starts.json');
    expect((await info({ felder: { verkehr: 'Choreo aus level_starts.json' }, trotzdem: true })).statusCode).toBe(200);
    const v = (await get()).felder.find((x: { key: string }) => x.key === 'verkehr').aktuell;
    expect(v.uebersteuert).toBe(true);
    expect((await info({ joe: 'Siehe --help' })).statusCode).toBe(400);
  });

  it('copies: only uploaded here by this session, named once; served only when named; newest set shown', async () => {
    const k1 = (await upload()).json().data.kopie;
    // Not before an entry names it.
    expect((await app.inject({ method: 'GET', url: `${url()}/kopie/${k1.id}` })).statusCode).toBe(404);
    expect((await info({ refs: [ref(k1)] }, 'lv-06', asOther)).statusCode).toBe(400);
    expect((await info({ refs: [ref(k1)] }, 'lv-07')).statusCode).toBe(400);
    const ok = await info({
      refs: [ref(k1)],
      teile: [{ name: 'L6', zustand: 'knapp', bild: k1.id, text: 'Sperre noch offen' }],
    });
    expect(ok.statusCode).toBe(200);
    expect((await info({ refs: [ref(k1)] })).statusCode).toBe(400);
    const got = await app.inject({ method: 'GET', url: `${url()}/kopie/${k1.id}` });
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('image/png');
    expect(got.rawPayload.equals(PNG)).toBe(true);
    const k2 = (await upload()).json().data.kopie;
    await info({ refs: [ref(k2)] });
    await info({ felder: { stand: 'In Arbeit' } });
    const s = await get();
    expect(s.bilder.refs[0].kopie.id).toBe(k2.id);
    expect(s.bilderVerlauf[0].teile[0]).toMatchObject({ name: 'L6', bild: k1.id });
    // A part's picture must be a copy of the same entry.
    const k3 = (await upload()).json().data.kopie;
    expect((await info({ teile: [{ name: 'L6', zustand: 'ok', bild: k3.id }] })).statusCode).toBe(400);
    // Taken back while no entry names it; never one that an entry names.
    expect((await app.inject({ method: 'DELETE', url: `${url()}/kopie/${k3.id}`, headers: asAgent })).statusCode).toBe(
      200
    );
    expect((await app.inject({ method: 'DELETE', url: `${url()}/kopie/${k2.id}`, headers: asAgent })).statusCode).toBe(
      404
    );
    // A wrong type is refused by its bytes.
    expect((await upload('lv-06', asAgent, Buffer.from('nicht ein Bild'))).statusCode).toBe(415);
    expect((await upload('lv-99')).statusCode).toBe(404);
  });

  it('pictures stay when an entry only updates parts; abandoned uploads leave the budget; joe must be text', async () => {
    const k1 = (await upload()).json().data.kopie;
    expect((await info({ refs: [ref(k1)] })).statusCode).toBe(200);
    expect((await info({ teile: [{ name: 'L6', zustand: 'ok', text: 'passt' }] })).statusCode).toBe(200);
    expect((await get()).bilder.refs[0].kopie.id).toBe(k1.id);
    // An upload nothing named, from before a restart (no longer pending), older than an hour.
    const files = join(dir, 'projekte', 'neon', 'meilensteine', 'lv-06.files');
    const orphan = '0f0f0f0f-1111-4222-8333-444455556666';
    writeFileSync(join(files, orphan), Buffer.alloc(1024));
    const old = new Date(Date.now() - 2 * 3_600_000);
    utimesSync(join(files, orphan), old, old);
    const young = (await upload()).json().data.kopie;
    expect(existsSync(join(files, orphan))).toBe(false);
    expect(existsSync(join(files, k1.id))).toBe(true);
    expect(existsSync(join(files, young.id))).toBe(true);
    expect((await info({ joe: 42 })).statusCode).toBe(400);
  });

  it('a card part under a listed name shows with its card (newest), and the card is linked', async () => {
    const m = multipartFile('l6.png', 'image/png', PNG);
    const up = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/kopie',
      payload: m.body,
      headers: { ...asAgent, 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie;
    const ask = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/anfrage',
      headers: asAgent,
      payload: {
        aenderung: 'Strecken 6 bis 10 sind neu',
        frage: 'Passen die Strecken?',
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', kopie }],
        ohneStand: { grund: 'Test ohne Code' },
        pruefpunkte: [{ text: 'Passen die Strecken?', bilder: [kopie.id] }],
        teile: [
          { name: 'L6', zustand: 'ok', bild: kopie.id, text: 'Hafen frei' },
          { name: 'L8', zustand: 'offen' },
        ],
      },
    });
    expect(ask.statusCode).toBe(200);
    const s = await get();
    expect(s.kartenTeile).toEqual([
      expect.objectContaining({
        name: 'L6',
        zustand: 'ok',
        bild: kopie.id,
        task: T1,
        title: 'Strecken 6 bis 10',
        mime: 'image/png',
      }),
    ]);
    expect(s.karten).toEqual([expect.objectContaining({ task: T1, warum: 'teil' })]);
    expect((await get('lv-07')).kartenTeile).toEqual([]);
  });

  it('the store keeps every line and skips a broken one', async () => {
    await info({ felder: { ziel: 'Polizei abhängen' } });
    const file = join(dir, 'projekte', 'neon', 'meilensteine', 'lv-06.jsonl');
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
    const { appendFileSync } = await import('node:fs');
    appendFileSync(file, '{kaputt\n');
    await info({ felder: { stand: 'In Arbeit' } });
    expect(msInfo.read('neon', 'lv-06')).toHaveLength(2);
    expect(msInfo.keys('neon')).toEqual(['lv-06']);
  });
});
