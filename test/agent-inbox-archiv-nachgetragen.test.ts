/**
 * @fileoverview The archive reader and the backfill file `nachgetragen.jsonl` (postfach-nachtrag-protokolle-plan.md, part 5; review K3; K4 of
 * the script review): the file is read ON PURPOSE (it does not match the month pattern), always in full, filtered by `seit` and the other
 * filters, sorted in with the months; its lines count as `nachgetragen` / `belegt: false` / `zeit_genau: false` whatever they say themselves;
 * `an_quelle` and `quelle` are passed through; the gap notice (with the K4 sentence) is there exactly when such a line is in the answer; in
 * multi-user mode only an admin sees them; a link is not followed; a broken line is counted; the CLI marks the line and prints the notice last.
 * Invented fixtures in a temp folder only: no real session log, no live data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ARCHIV_ZEILE, NACHGETRAGEN_HINWEIS, lesenArchiv } from '../src/web/agent-inbox-archiv.js';
import { registerInboxRoutes } from '../src/web/routes/inbox-routes.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { canAccessOwned } from '../src/web/route-helpers.js';
import { agentArchivSuche, type AgentDeps } from '../src/cli-agent.js';
import { createMockRouteContext } from './mocks/index.js';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const monatZeile = (n: number, zeit: string, text = `Monat ${n}`, extra: Record<string, unknown> = {}) => ({
  v: 1,
  id: id(n),
  von: B,
  an: A,
  zeit,
  text,
  maskiert: 0,
  ...extra,
});
const nachZeile = (n: number, zeit: string, text = `Nachgetragen ${n}`, extra: Record<string, unknown> = {}) => ({
  v: 1,
  herkunft: 'nachgetragen',
  belegt: false,
  id: id(n),
  von: B.slice(0, 8),
  an: A,
  an_quelle: 'claude-sitzung',
  zeit,
  zeit_genau: false,
  text,
  maskiert: 0,
  quelle: 'sitzung-1.jsonl',
  ...extra,
});
const jl = (zeilen: unknown[]) => zeilen.map((z) => (typeof z === 'string' ? z : JSON.stringify(z))).join('\n') + '\n';

describe('the reader and nachgetragen.jsonl', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'archiv-nach-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const monat = (m: string, zeilen: unknown[]) => writeFileSync(join(dir, `${m}.jsonl`), jl(zeilen));
  const nach = (zeilen: unknown[]) => writeFileSync(join(dir, 'nachgetragen.jsonl'), jl(zeilen));
  const frage = (o: Partial<Parameters<typeof lesenArchiv>[0]> = {}) =>
    lesenArchiv({ dir, seit: Date.parse('2026-11-01T00:00:00Z'), n: 50, ...o });
  const ids = (r: Awaited<ReturnType<typeof frage>>) => r.zeilen.map((z) => Number(z.id.slice(-12)));

  it('K3: a backfilled line lies right between month lines (newest first, sorted together); `n` cuts the merged list', async () => {
    monat('2026-11', [monatZeile(1, '2026-11-20T10:00:00.000Z'), monatZeile(3, '2026-11-30T10:00:00.000Z')]);
    monat('2026-12', [monatZeile(4, '2026-12-02T10:00:00.000Z')]);
    nach([nachZeile(2, '2026-11-25T10:00:00.000Z'), nachZeile(5, '2026-12-01T10:00:00.000Z')]);
    expect(ids(await frage())).toEqual([4, 5, 3, 2, 1]);
    expect(ids(await frage({ n: 3 }))).toEqual([4, 5, 3]);
  });
  it('K3: `seit` filters the backfilled lines too', async () => {
    monat('2026-12', [monatZeile(4, '2026-12-02T10:00:00.000Z')]);
    nach([nachZeile(2, '2026-11-25T10:00:00.000Z'), nachZeile(5, '2026-12-01T10:00:00.000Z')]);
    expect(ids(await frage({ seit: Date.parse('2026-11-28T00:00:00Z') }))).toEqual([4, 5]);
    expect(ids(await frage({ seit: Date.parse('2026-12-01T12:00:00Z') }))).toEqual([4]);
  });
  it('K3: it is read IN FULL: the "older months hold older lines" stop never applies (a newer backfilled line is found although the months already gave n)', async () => {
    monat('2026-11', [monatZeile(1, '2026-11-20T10:00:00.000Z')]);
    monat('2026-12', [monatZeile(2, '2026-12-01T10:00:00.000Z'), monatZeile(3, '2026-12-02T10:00:00.000Z')]);
    nach([nachZeile(9, '2026-12-03T10:00:00.000Z'), nachZeile(8, '2026-10-15T10:00:00.000Z')]);
    expect(ids(await frage({ n: 2 }))).toEqual([9, 3]);
    // a backfilled line of a month that has no month file at all, and one older than every month file, are found too
    expect(ids(await frage({ seit: Date.parse('2026-10-01T00:00:00Z') }))).toEqual([9, 3, 2, 1, 8]);
  });
  it('the reader sets the marks itself: whatever a line says, it is `nachgetragen`, `belegt: false`, `zeit_genau: false`', async () => {
    nach([nachZeile(1, '2026-12-01T10:00:00.000Z', 'x', { belegt: true, zeit_genau: true })]);
    expect((await frage()).zeilen[0]).toMatchObject({ herkunft: 'nachgetragen', belegt: false, zeit_genau: false });
  });
  it('a line of that file without `herkunft: "nachgetragen"` is counted as broken, never shown; a month line cannot claim the marks (stripped)', async () => {
    nach([
      { ...nachZeile(1, '2026-12-01T10:00:00.000Z'), herkunft: 'belegt' },
      nachZeile(2, '2026-12-02T10:00:00.000Z'),
    ]);
    monat('2026-12', [
      monatZeile(3, '2026-12-03T10:00:00.000Z', 'Monat', {
        herkunft: 'nachgetragen',
        belegt: false,
        zeit_genau: false,
        an_quelle: 'x',
        quelle: 'y',
      }),
    ]);
    const r = await frage();
    expect(ids(r)).toEqual([3, 2]);
    expect(r.kaputt).toBe(1);
    for (const k of ['herkunft', 'belegt', 'zeit_genau', 'an_quelle', 'quelle'])
      expect(k in r.zeilen[0], k).toBe(false);
  });
  it('K4: `an_quelle` and `quelle` are passed through as stored; a line without `an_quelle` has none (nothing invented); no owners go out', async () => {
    nach([
      nachZeile(1, '2026-12-02T10:00:00.000Z'),
      { ...nachZeile(2, '2026-12-01T10:00:00.000Z'), an_quelle: undefined, quelle: undefined, anOwner: 'alice' },
    ]);
    const z = (await frage()).zeilen;
    expect(z[0]).toMatchObject({ an_quelle: 'claude-sitzung', quelle: 'sitzung-1.jsonl' });
    expect('an_quelle' in z[1] || 'quelle' in z[1] || 'anOwner' in z[1]).toBe(false);
  });
  it('the gap notice (with the K4 sentence) is there exactly when a backfilled line is in the ANSWER', async () => {
    monat('2026-12', [monatZeile(1, '2026-12-05T10:00:00.000Z'), monatZeile(2, '2026-12-06T10:00:00.000Z')]);
    nach([nachZeile(3, '2026-12-01T10:00:00.000Z')]);
    const mit = await frage();
    expect(mit.hinweis).toBe(NACHGETRAGEN_HINWEIS);
    expect(NACHGETRAGEN_HINWEIS).toBe(
      'Nachgetragen aus Sitzungsprotokollen: nur von Claude-Sitzungen per CLI gelesene Nachrichten, Absender 8 Zeichen, Zeit geschätzt; abgelehnte und ungelesen abgelaufene fehlen. Empfänger ist die Claude-Sitzungs-Id des Protokolls; sie kann von der Codeman-Id abweichen.'
    );
    expect('hinweis' in (await frage({ n: 2 }))).toBe(false); // the backfilled line is cut off by n: not in the answer, no notice
    expect('hinweis' in (await frage({ suche: 'Monat' }))).toBe(false);
  });
  it('without the file everything is as before: no notice, no extra file counted, no marks', async () => {
    monat('2026-12', [monatZeile(1, '2026-12-05T10:00:00.000Z')]);
    const r = await frage();
    expect(r).toEqual({ zeilen: [expect.objectContaining({ id: id(1) })], kaputt: 0, dateien: 1 });
  });
  it('the file counts as one more file looked at', async () => {
    monat('2026-12', [monatZeile(1, '2026-12-05T10:00:00.000Z')]);
    nach([nachZeile(2, '2026-12-01T10:00:00.000Z')]);
    expect((await frage()).dateien).toBe(2);
  });
  it('the filters von / an / suche work on backfilled lines (the sender is the 8 characters)', async () => {
    nach([
      nachZeile(1, '2026-12-01T10:00:00.000Z', 'Brücke fertig'),
      nachZeile(2, '2026-12-02T10:00:00.000Z', 'Tunnel', { von: 'user' }),
      nachZeile(3, '2026-12-03T10:00:00.000Z', 'Brücke', { an: B }),
    ]);
    expect(ids(await frage({ suche: 'brücke' }))).toEqual([3, 1]);
    expect(ids(await frage({ von: 'user' }))).toEqual([2]);
    expect(ids(await frage({ von: 'bbbbbbbb' }))).toEqual([3, 1]);
    expect(ids(await frage({ an: 'bbbbbbbb' }))).toEqual([3]);
  });
  it('the same id in a month file and in the backfill: the month line (proven) stays, the twin is dropped', async () => {
    monat('2026-12', [monatZeile(1, '2026-12-05T10:00:00.000Z')]);
    nach([nachZeile(1, '2026-12-05T09:59:00.000Z')]);
    const r = await frage();
    expect(r.zeilen).toHaveLength(1);
    expect('herkunft' in r.zeilen[0]).toBe(false);
    expect('hinweis' in r).toBe(false);
  });
  it('a link is not followed (nothing read, nothing counted as broken); a folder with the name is no file; the months stay readable', async () => {
    const ziel = mkdtempSync(join(tmpdir(), 'archiv-nach-ziel-'));
    try {
      writeFileSync(join(ziel, 'fremd.jsonl'), jl([nachZeile(7, '2026-12-01T10:00:00.000Z')]));
      symlinkSync(join(ziel, 'fremd.jsonl'), join(dir, 'nachgetragen.jsonl'));
      monat('2026-12', [monatZeile(1, '2026-12-05T10:00:00.000Z')]);
      const r = await frage();
      expect(ids(r)).toEqual([1]);
      expect(r.kaputt).toBe(0);
      rmSync(join(dir, 'nachgetragen.jsonl'));
      mkdirSync(join(dir, 'nachgetragen.jsonl'));
      expect(ids(await frage())).toEqual([1]);
    } finally {
      rmSync(ziel, { recursive: true, force: true });
    }
  });
  it('a broken line and a line over the limit are skipped and counted like in a month file; the rest is read', async () => {
    writeFileSync(
      join(dir, 'nachgetragen.jsonl'),
      jl([
        nachZeile(1, '2026-12-01T10:00:00.000Z'),
        '{kaputt',
        JSON.stringify(nachZeile(2, '2026-12-02T10:00:00.000Z', 'x'.repeat(MAX_ARCHIV_ZEILE + 10))),
        nachZeile(3, '2026-12-03T10:00:00.000Z'),
        '{"v":2}',
      ])
    );
    const r = await frage();
    expect(ids(r)).toEqual([3, 1]);
    expect(r.kaputt).toBe(3);
  });
  it('the text is masked once more on the way out', async () => {
    nach([nachZeile(1, '2026-12-01T10:00:00.000Z', 'Bearer abcdefgh' + '12345678 im Text')]);
    expect((await frage()).zeilen[0].text).not.toContain('abcdefgh' + '12345678');
  });
});

describe('the route, the rights and the CLI', () => {
  let app: FastifyInstance;
  let datenDir: string;
  beforeEach(async () => {
    datenDir = mkdtempSync(join(tmpdir(), 'archiv-nach-route-'));
    process.env.CODEMAN_DATA_DIR = datenDir;
    const ordner = join(datenDir, 'agent-inbox-archiv');
    mkdirSync(ordner, { recursive: true });
    writeFileSync(
      join(ordner, `${new Date().toISOString().slice(0, 7)}.jsonl`),
      jl([monatZeile(1, new Date().toISOString(), 'Monatszeile', { anOwner: 'alice' })])
    );
    writeFileSync(
      join(ordner, 'nachgetragen.jsonl'),
      jl([nachZeile(2, new Date(Date.now() - 3600_000).toISOString(), 'Nachtrag Zeile')])
    );
    agentInbox.resetForTests();
    app = Fastify({ logger: false });
    app.addHook('onRequest', (req, _r, done) => {
      const wer = req.headers['x-test-user'];
      if (typeof wer === 'string') (req as any).authUser = { username: wer, role: wer === 'admin' ? 'admin' : 'user' };
      done();
    });
    registerInboxRoutes(app, createMockRouteContext({ sessionId: A }) as never);
    await app.ready();
  });
  afterEach(async () => {
    delete process.env.CODEMAN_MULTIUSER;
    await app.close();
    delete process.env.CODEMAN_DATA_DIR;
    rmSync(datenDir, { recursive: true, force: true });
  });
  const get = (headers: Record<string, string> = {}, q = '') =>
    app.inject({ method: 'GET', url: `/api/agent-inbox/archiv${q}`, headers });

  it('single-user: the route carries the fields of a backfilled line, `hinweis` and the month line without marks', async () => {
    const d = (await get()).json().data;
    expect(d.hinweis).toBe(NACHGETRAGEN_HINWEIS);
    const nz = d.zeilen.find((z: any) => z.herkunft === 'nachgetragen');
    expect(nz).toMatchObject({
      belegt: false,
      zeit_genau: false,
      an_quelle: 'claude-sitzung',
      quelle: 'sitzung-1.jsonl',
    });
    expect('herkunft' in d.zeilen.find((z: any) => z.text === 'Monatszeile')).toBe(false);
  });
  it('N2: in multi-user mode a backfilled line (no owner) is for an admin only; the owner of a month line still sees that', async () => {
    process.env.CODEMAN_MULTIUSER = '1';
    const alice = (await get({ 'x-test-user': 'alice' })).json().data;
    expect(alice.zeilen.map((z: any) => z.text)).toEqual(['Monatszeile']);
    expect('hinweis' in alice).toBe(false);
    const bob = (await get({ 'x-test-user': 'bob' })).json().data;
    expect(bob.zeilen).toEqual([]);
    const admin = (await get({ 'x-test-user': 'admin' })).json().data;
    expect(admin.zeilen.map((z: any) => z.text).sort()).toEqual(['Monatszeile', 'Nachtrag Zeile']);
    expect(admin.hinweis).toBe(NACHGETRAGEN_HINWEIS);
    // the same decision, as the route takes it
    expect(canAccessOwned({ username: 'alice', role: 'user' } as never, undefined)).toBe(false);
  });

  const lauf = async (json: boolean, o: Parameters<typeof agentArchivSuche>[1]) => {
    const out: string[] = [];
    const d = {
      ctx: { apiUrl: 'http://localhost:1', selfId: A },
      json,
      now: () => Date.now(),
      io: { out: (l: string) => out.push(l), err: () => undefined },
      request: async (_c: unknown, r: { path: string; query?: Record<string, unknown> }) => {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined) q.set(k, String(v));
        const res = await app.inject({ method: 'GET', url: `${r.path.replace('/api/v1/', '/api/')}?${q}` });
        return { status: res.statusCode, text: res.body, json: res.json() };
      },
    } as unknown as AgentDeps;
    const rc = await agentArchivSuche(d, o);
    return { rc, out };
  };
  it('CLI: the backfilled line says "(nachgetragen, nicht belegt)", the month line does not; the notice is the LAST line, once', async () => {
    const { rc, out } = await lauf(false, { text: 'Zeile' });
    expect(rc).toBe(0);
    const nz = out.find((l) => l.includes('Nachtrag Zeile'))!;
    expect(nz.endsWith('(nachgetragen, nicht belegt)')).toBe(true);
    expect(out.find((l) => l.includes('Monatszeile'))!).not.toContain('nachgetragen');
    expect(out.filter((l) => l.includes('Nachgetragen aus Sitzungsprotokollen'))).toHaveLength(1);
    expect(out[out.length - 1]).toContain(NACHGETRAGEN_HINWEIS);
    expect(out[out.length - 1]).toContain(
      'Empfänger ist die Claude-Sitzungs-Id des Protokolls; sie kann von der Codeman-Id abweichen.'
    );
  });
  it('CLI: without a backfilled line in the output there is no notice and no marker', async () => {
    const { out } = await lauf(false, { text: 'Monatszeile' });
    expect(out.join('\n')).not.toContain('nachgetragen');
    expect(out.join('\n')).not.toContain('Nachgetragen aus');
  });
  it('CLI --json: herkunft, belegt, zeit_genau, an_quelle, quelle and `hinweis` are there', async () => {
    const { out } = await lauf(true, { text: 'Zeile' });
    const d = JSON.parse(out.join(''));
    expect(d.hinweis).toBe(NACHGETRAGEN_HINWEIS);
    expect(d.zeilen.find((z: any) => z.text === 'Nachtrag Zeile')).toMatchObject({
      herkunft: 'nachgetragen',
      belegt: false,
      zeit_genau: false,
      an_quelle: 'claude-sitzung',
      quelle: 'sitzung-1.jsonl',
    });
  });
});
