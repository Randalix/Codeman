/**
 * @fileoverview Joe's recorded decisions (Stufe 1, Block 6): entscheide.jsonl per project, the
 * route (session only, source required, never an approval), idempotency, and the bulk check over
 * the extractor's candidates (dry run writes nothing, a second run adds nothing).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerBoardRoutes } from '../src/web/routes/board-routes.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../src/board/tw-source.js';
import { sessionView } from '../src/board/board-wiring.js';
import { loadProjects } from '../src/board/board-projects.js';
import { BoardIndex } from '../src/board/board-index.js';
import { EntscheidStore, kandidatQuelle, kandidatZuEntscheid } from '../src/board/board-entscheide.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../src/types.js';
import { createMockRouteContext, type MockRouteContext } from './mocks/index.js';

const W = 'aaaaaaaa-1111-4111-8111-111111111111';

const kandidat = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    id,
    zitat: `Satz ${id}`,
    quelle: `Next Steps.md:${id.length}`,
    quelle_typ: 'wiki',
    art_vorschlag: 'entscheidung',
    datum: '2026-11-20',
    belegt: true,
    unklar: false,
    unklar_grund: null,
    vorschlag_bezug: ['level:6', 'ms:lv-06'],
    ...extra,
  });

describe('Entscheide', () => {
  let dir: string;
  let ent: EntscheidStore;
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  const asW = { 'x-codeman-parent-session': W };
  const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-ent-'));
    ent = new EntscheidStore(dir, { now: () => new Date('2026-11-29T12:00:00Z') });
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: W });
    (ctx.sessions.get(W) as unknown as { name: string }).name = 'welt-w2';
    const cfg = { projekte: { neon: { name: 'Neon' }, landingpage: { name: 'LP' } } } as BoardConfig;
    const store = new BoardStore(dir);
    const service = new BoardService(
      store,
      new TwSource({ loadConfig: () => cfg }),
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg)
    );
    registerBoardRoutes(app, ctx as never, { store, service, entscheide: ent });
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

  const post = (payload: Record<string, unknown>, headers: Record<string, string> = asW, p = 'neon') =>
    app.inject({ method: 'POST', url: `/api/board/projekt/${p}/entscheid`, headers, payload });

  it('F1: POST writes to projekte/<p>/entscheide.jsonl with the session as recorder', async () => {
    const r = await post({
      wortlaut: 'Ampel bleibt rot',
      quelle: 'mailbox:abc',
      datum: '2026-11-29',
      bezug: ['ms:lv-06'],
    });
    expect(r.statusCode, r.body).toBe(200);
    const d = (r.json() as { data: { neu: boolean; entscheid: Record<string, unknown> } }).data;
    expect(d.neu).toBe(true);
    expect(d.entscheid).toMatchObject({
      wortlaut: 'Ampel bleibt rot',
      art: 'entscheidung',
      quelle: 'mailbox:abc',
      datum: '2026-11-29',
      bezug: ['ms:lv-06'],
      erfasstVon: { session: W, name: 'welt-w2' },
      belegt: true,
      herkunft: 'session',
    });
    const file = join(dir, 'projekte', 'neon', 'entscheide.jsonl');
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
    // The same source and wortlaut again: the existing entry, no second line.
    const again = await post({ wortlaut: 'Ampel bleibt rot', quelle: 'mailbox:abc' });
    expect((again.json() as { data: { neu: boolean } }).data.neu).toBe(false);
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1);
    // The list, filtered by bezug.
    const l = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/entscheide?bezug=ms:lv-06' });
    expect((l.json() as { data: { gesamt: number } }).data.gesamt).toBe(1);
    const none = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/entscheide?bezug=ms:lv-07' });
    expect((none.json() as { data: { gesamt: number } }).data.gesamt).toBe(0);
  });

  it('F6 (#feld): a point field in bezug is kept, listed under the point, filed with feld; an unknown field → 400', async () => {
    const r = await post({ wortlaut: 'Verkehr dünner', quelle: 'mailbox:f6', bezug: ['punkt:lv-07#verkehr'] });
    expect(r.statusCode, r.body).toBe(200);
    expect((r.json() as { data: { entscheid: { bezug: string[] } } }).data.entscheid.bezug).toEqual([
      'punkt:lv-07#verkehr',
    ]);
    const l = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/entscheide?bezug=punkt:lv-07' });
    expect((l.json() as { data: { gesamt: number } }).data.gesamt).toBe(1);
    const bad = await post({ wortlaut: 'x', quelle: 'mailbox:f6b', bezug: ['punkt:lv-07#gibtsnicht'] });
    expect(bad.statusCode).toBe(400);
    expect(bad.body).toContain('gibtsnicht');
    // Review P1 K2: the same point with and without a field is unclear → 400.
    const mix = await post({ wortlaut: 'z', quelle: 'mailbox:mix', bezug: ['ms:lv-07', 'punkt:lv-07#verkehr'] });
    expect(mix.statusCode).toBe(400);
    expect(mix.body).toContain('mit und ohne Feld');
    // Only points carry a field; a card or an area with # is no reference.
    for (const b of ['karte:abc#verkehr', 'bereich:level#verkehr', 'punkt:lv-07#Verkehr!', 'punkt:lv-07#a#b']) {
      const x = await post({ wortlaut: 'y', quelle: `mailbox:${b.length}`, bezug: [b] });
      expect(x.statusCode, b).toBe(400);
    }
    const idx = new BoardIndex({ store: new BoardStore(dir), entscheide: ent });
    const e = idx.zu('neon', 'punkt:lv-07');
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ art: 'entscheid', feld: 'verkehr' });
  });

  it('F2: no wortlaut or no source → 400; approval and send-back → 400 (click only); no session → 403', async () => {
    expect((await post({ quelle: 'mailbox:abc' })).statusCode).toBe(400);
    expect((await post({ wortlaut: 'x' })).statusCode).toBe(400);
    expect((await post({ wortlaut: 'x', quelle: 'hab ich gehört' })).statusCode).toBe(400);
    for (const art of ['abnahme', 'nachbessern']) {
      const r = await post({ wortlaut: 'passt', quelle: 'mailbox:abc', art });
      expect(r.statusCode).toBe(400);
      expect(r.body).toContain('Klick');
    }
    expect((await post({ wortlaut: 'x', quelle: 'mailbox:abc' }, asUi)).statusCode).toBe(403);
    expect((await post({ wortlaut: 'x', quelle: 'mailbox:abc' }, asW, 'unbekannt')).statusCode).toBe(404);
    expect(existsSync(join(dir, 'projekte', 'neon', 'entscheide.jsonl'))).toBe(false);
  });

  it('F3: bulk --trocken reports neu / schon da / abgelehnt and changes no file', async () => {
    ent.append('neon', {
      ...(kandidatZuEntscheid(JSON.parse(kandidat('ex-1'))) as never),
      erfasstVon: null,
    });
    const file = ent.fileOf('neon');
    const before = statSync(file);
    const r = ent.bulk(
      'neon',
      [
        kandidat('ex-1'),
        kandidat('ex-2'),
        kandidat('ex-3', { art_vorschlag: 'abnahme' }),
        kandidat('ex-4', { quelle_typ: 'gerücht' }),
        'kein json',
        kandidat('ex-2'),
      ],
      true
    );
    expect(r.neu.map((x) => x.id)).toEqual(['ex-2']);
    expect(r.schonDa.map((x) => x.id)).toEqual(['ex-1', 'ex-2']);
    expect(r.abgelehnt.map((x) => [x.zeile, x.id])).toEqual([
      [3, 'ex-3'],
      [4, 'ex-4'],
      [5, null],
    ]);
    expect(r.mitFeld).toEqual([]);
    const after = statSync(file);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.size).toBe(before.size);
    // Review P1 K3: a candidate naming a field is listed (its field set is not checked in bulk).
    const f = ent.bulk('neon', [kandidat('ex-9', { vorschlag_bezug: ['punkt:lv-07#verkehr', 'level:7'] })], true);
    expect(f.mitFeld).toEqual([{ zeile: 1, id: 'ex-9', bezug: ['punkt:lv-07#verkehr'] }]);
  });

  it('F4: a real bulk run twice adds nothing the second time (quelle + id)', () => {
    const lines = [kandidat('ex-1'), kandidat('ex-22'), kandidat('ex-333')];
    expect(ent.bulk('neon', lines, false).neu).toHaveLength(3);
    const second = ent.bulk('neon', lines, false);
    expect(second.neu).toHaveLength(0);
    expect(second.schonDa).toHaveLength(3);
    expect(ent.read('neon')).toHaveLength(3);
    expect(ent.read('neon')[0]).toMatchObject({
      quelle: 'wiki:Next Steps.md:4',
      externId: 'ex-1',
      herkunft: 'extraktor',
      bezug: ['ms:lv-06'],
      bezugVorschlag: ['level:6'],
      erfasstVon: null,
    });
  });

  it('F5: an unclear candidate is stored as a proposal (belegt false), never as belegt', () => {
    ent.bulk('neon', [kandidat('ex-9', { unklar: true, unklar_grund: 'kein Datum am Treffer', datum: null })], false);
    ent.bulk('neon', [kandidat('ex-10', { art_vorschlag: 'unklar' })], false);
    const [a, b] = ent.read('neon');
    expect(a).toMatchObject({ belegt: false, unklarGrund: 'kein Datum am Treffer', datum: null });
    expect(b).toMatchObject({ belegt: false, art: 'entscheidung', unklarGrund: 'art unklar' });
  });

  it('candidate sources: wiki → wiki:, git → commit:, the import gives tw:<uuid> itself', () => {
    expect(kandidatQuelle({ quelle: 'a.md:3', quelle_typ: 'wiki' })).toBe('wiki:a.md:3');
    expect(kandidatQuelle({ quelle: 'abc123', quelle_typ: 'git' })).toBe('commit:abc123');
    const tw = 'tw:3f2a91c0-1111-4111-8111-000000000001';
    expect(kandidatQuelle({ quelle: tw, quelle_typ: 'tw' })).toBe(tw);
    expect(kandidatQuelle({ quelle: 'x', quelle_typ: 'sonstwas' })).toBeNull();
    const k = kandidatZuEntscheid({
      id: 'tw-3f2a91c0-1',
      zitat: 'joe: so',
      quelle: tw,
      quelle_typ: 'tw',
      belegt: true,
      unklar: false,
    });
    expect(k).toMatchObject({ herkunft: 'import', belegt: true });
  });
});

describe('scripts/board/entscheide-bulk.mjs (the real run as a Joe script)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-bulk-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...a: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts/board/entscheide-bulk.mjs'), ...a], {
      encoding: 'utf8',
      env: { ...process.env, BOARD_UMZUG_SRC: '1' },
    });

  it('probe writes nothing; echt backs up first, writes once; a second run adds nothing; zurueck restores', () => {
    const daten = join(dir, 'board');
    const k = join(dir, 'k.jsonl');
    writeFileSync(k, [kandidat('k1'), kandidat('k2', { unklar: true, unklar_grund: 'vage' }), '{kaputt'].join('\n'));
    const base = ['--daten', daten, '--projekt', 'neon'];
    const file = join(daten, 'projekte', 'neon', 'entscheide.jsonl');
    const probe = run(...base, '--datei', k, '--probe');
    expect(probe.status, probe.stderr).toBe(0);
    expect(probe.stdout).toContain('Probe: neu 2 (belegt 1, Vorschlag unbelegt 1), schon da 0, abgelehnt 1');
    expect(existsSync(file)).toBe(false);
    expect(run(...base, '--datei', k, '--echt').status).toBe(2);
    const b1 = join(dir, 'b1');
    const echt = run(...base, '--datei', k, '--echt', '--backup', b1);
    expect(echt.status, echt.stderr).toBe(0);
    expect(echt.stdout).toContain('Geschrieben: neu 2');
    expect(readFileSync(b1, 'utf8')).toBe('');
    const rows = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(rows.map((r) => [r.herkunft, r.belegt])).toEqual([
      ['extraktor', true],
      ['extraktor', false],
    ]);
    // An existing backup is never overwritten; a second run with a new one adds nothing.
    expect(run(...base, '--datei', k, '--echt', '--backup', b1).status).toBe(1);
    const again = run(...base, '--datei', k, '--echt', '--backup', join(dir, 'b2'));
    expect(again.stdout).toContain('neu 0');
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);
    const zur = run(...base, '--zurueck', b1);
    expect(zur.status, zur.stderr).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(zur.stdout).toContain('vor-zurueck-');
  });
});
