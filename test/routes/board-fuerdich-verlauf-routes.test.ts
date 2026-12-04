/**
 * @fileoverview `GET /api/board/verlauf` (the "Verlauf" of "Für dich"): rows from the card protocols, all projects without `projekt` (K1),
 * `abt` only with its project, the 400 answers (art, abt, q, vor, n), paging without doubles or gaps over equal times (K2), deleted cards with
 * the note and no link target change (F1), nothing written, the fingerprint (K4: a new entry shows, an unchanged read is not built again,
 * one remembered result per project whatever filters are asked). Fixtures only, in a temp folder.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const T1 = '3f2a91c0-1111-4111-8111-000000000001'; // neon.welt
const T2 = '3f2a91c0-2222-4222-8222-000000000002'; // neon.gameplay
const T3 = '3f2a91c0-3333-4333-8333-000000000003'; // zweit.x
const TD = '3f2a91c0-4444-4444-8444-000000000004'; // deleted (not in Taskwarrior)
const T4 = '3f2a91c0-5555-4555-8555-000000000005'; // zweit.welt (the department `welt` of a second project)
const T5 = '3f2a91c0-6666-4666-8666-000000000006'; // neon.qa (a department neon does not list)

const CFG = {
  taskwarrior: { argv: ['/fake'] },
  projekte: {
    neon: { name: 'Neon Getaway', tw_projekt: 'neon', koordinator: 'neon-koord', abteilungen: ['welt', 'gameplay'] },
    zweit: { name: 'Zweit', tw_projekt: 'zweit', koordinator: 'zweit-koord', abteilungen: ['x'] },
  },
} as unknown as BoardConfig;

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const at = (m: number, s = 0) => new Date(Date.UTC(2026, 10, 30, 10, m, s)).toISOString();
const line = (task: string, station: string, m: number, extra: Record<string, unknown> = {}) => ({
  v: 1,
  id: uuid(),
  ts: at(m),
  task,
  station,
  text: `${station}`,
  refs: [],
  autor: station === 'entschieden' ? null : { session: OWNER, name: 'welt-w2' },
  ...extra,
});
const frage = (task: string, m: number, text = 'Welche Farbe?') =>
  line(task, 'entscheidung', m, {
    text,
    entscheidung: {
      optionen: [
        { key: 'a', text: 'Blau' },
        { key: 'b', text: 'Rot' },
      ],
    },
  });
const antwort = (q: { id: string; task: string }, m: number, option = 'a', extra: Record<string, unknown> = {}) =>
  line(q.task, 'entschieden', m, {
    ref: q.id,
    wahl: { option, text: option === 'a' ? 'Blau' : 'Rot' },
    klick: { quelle: 'browser-ui' },
    ...extra,
  });

describe('GET /api/board/verlauf', () => {
  let app: FastifyInstance | null = null;
  let dir = '';
  let store: BoardStore;
  let service: BoardService;
  afterEach(async () => {
    await app?.close();
    app = null;
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** Seeds the card protocols (raw lines, so cards with Joe's words that the API would refuse to delete exist), then boots the route. */
  async function boot(
    karten: Record<string, Record<string, unknown>[]>,
    projektVon: Record<string, string> = {},
    cfg: BoardConfig = CFG
  ) {
    dir = mkdtempSync(join(tmpdir(), 'board-verlauf-'));
    for (const [task, lines] of Object.entries(karten)) {
      const ordner = join(dir, 'projekte', projektVon[task] ?? 'neon', 'karten');
      mkdirSync(ordner, { recursive: true });
      writeFileSync(join(ordner, `${task}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    }
    agentInbox.resetForTests();
    const ctx = createMockRouteContext({ sessionId: OWNER });
    const s = (ctx.sessions.get(OWNER) ?? createMockSession(OWNER)) as unknown as { name: string };
    s.name = 'welt-w2';
    ctx.sessions.set(OWNER, s as never);
    store = new BoardStore(dir, { now: () => new Date(at(59)) });
    const tw = new TwSource({
      loadConfig: () => cfg,
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: [
            {
              uuid: T1,
              description: 'Karte eins',
              project: 'neon.welt',
              status: 'pending',
              tags: ['problem'],
              owner: 'welt-w2',
            },
            {
              uuid: T2,
              description: 'Karte zwei',
              project: 'neon.gameplay',
              status: 'pending',
              tags: ['problem'],
              owner: 'welt-w2',
            },
            {
              uuid: T3,
              description: 'Karte drei',
              project: 'zweit.x',
              status: 'pending',
              tags: ['problem'],
              owner: 'welt-w2',
            },
            {
              uuid: T4,
              description: 'Karte vier',
              project: 'zweit.welt',
              status: 'pending',
              tags: ['problem'],
              owner: 'welt-w2',
            },
            {
              uuid: T5,
              description: 'Karte fünf',
              project: 'neon.qa',
              status: 'pending',
              tags: ['problem'],
              owner: 'welt-w2',
            },
          ],
        }),
        stderr: '',
      }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      () => Date.parse(at(59)),
      () => loadProjects(cfg)
    );
    service.msInfo = new MsInfoStore(dir);
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte: new PunktStore(dir),
      msInfo: service.msInfo,
      entscheide: new EntscheidStore(dir),
    });
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      done(null, payload);
    });
    await app.ready();
  }
  const get = async (query = '') => {
    const r = await app!.inject({ method: 'GET', url: `/api/board/verlauf${query ? `?${query}` : ''}` });
    return { status: r.statusCode, body: r.json() as any };
  };
  const zeilen = (b: any) => b.data.zeilen as any[];

  /** T1 (welt): two answered questions; T2 (gameplay): an approval and a send-back; T3 (zweit): one answer. */
  function standard() {
    const q1 = frage(T1, 0, 'Brücke oder Tunnel?');
    const q2 = frage(T1, 1, 'Welche Farbe?');
    const open = frage(T1, 2, 'Noch offen?');
    const an = line(T2, 'anfrage', 3, { anfrage: { aenderung: 'Neue Steuerung', frage: 'Fühlt sich das gut an?' } });
    const an2 = line(T2, 'anfrage', 5, { anfrage: { aenderung: 'Neue Kurve', frage: 'Passt die Kurve?' } });
    const q3 = frage(T3, 4, 'Ganz andere Frage?');
    return {
      [T1]: [q1, q2, open, antwort(q1, 6, 'a'), antwort(q2, 8, 'b')],
      [T2]: [
        an,
        an2,
        line(T2, 'abnahme', 7, { autor: null, anfrageId: an.id, klick: { quelle: 'browser-ui' }, text: 'ok' }),
        line(T2, 'nachbessern', 9, { autor: null, anfrageId: an2.id, klick: { quelle: 'browser-ui' }, text: 'Zu eng' }),
      ],
      [T3]: [q3, antwort(q3, 10, 'a')],
    };
  }
  const projekte = { [T3]: 'zweit' };

  it('K1 without `projekt` every project, newest first, each row names its project; with `projekt` only that one', async () => {
    await boot(standard(), projekte);
    const alle = await get();
    expect(alle.status).toBe(200);
    expect(alle.body.success).toBe(true);
    expect(alle.body.data.gesamt).toBe(5);
    expect(zeilen(alle.body).map((z) => z.ts)).toEqual([at(10), at(9), at(8), at(7), at(6)]);
    expect(zeilen(alle.body).map((z) => [z.projekt, z.art])).toEqual([
      ['zweit', 'entscheidung'],
      ['neon', 'nachbessern'],
      ['neon', 'entscheidung'],
      ['neon', 'abnahme'],
      ['neon', 'entscheidung'],
    ]);
    const neon = await get('projekt=neon');
    expect(neon.body.data.gesamt).toBe(4);
    expect(zeilen(neon.body).every((z) => z.projekt === 'neon')).toBe(true);
    expect(zeilen(neon.body)[0]).toMatchObject({
      kartenTitel: 'Karte zwei',
      task: T2,
      frage: 'Passt die Kurve?',
      grund: 'Zu eng',
    });
  });

  it('what a decision row carries: both options, the choice, the open question and the unanswered request are not rows', async () => {
    await boot(standard(), projekte);
    const { body } = await get('projekt=neon&art=entscheidung');
    expect(zeilen(body).map((z) => z.frage)).toEqual(['Welche Farbe?', 'Brücke oder Tunnel?']);
    expect(zeilen(body)[0]).toMatchObject({
      optionen: [{ key: 'a' }, { key: 'b' }],
      wahl: { option: 'b', text: 'Rot', ueberApi: false },
      geloescht: false,
    });
    expect(JSON.stringify(body)).not.toContain('Noch offen?');
    expect(JSON.stringify(body)).not.toContain('Neue Steuerung?'); // an unanswered request
  });

  it('filters: art (one, several, comma or repeated), abt, q', async () => {
    await boot(standard(), projekte);
    expect((await get('art=abnahme')).body.data.gesamt).toBe(1);
    expect((await get('art=abnahme,nachbessern')).body.data.gesamt).toBe(2);
    expect((await get('art=abnahme&art=nachbessern')).body.data.gesamt).toBe(2);
    expect((await get('projekt=neon&abt=welt')).body.data.gesamt).toBe(2);
    expect((await get('projekt=neon&abt=gameplay')).body.data.gesamt).toBe(2);
    expect((await get('q=TUNNEL')).body.data.gesamt).toBe(1);
    expect((await get('q=zu eng')).body.data.gesamt).toBe(1); // Joe's reason
    expect((await get('q=karte drei')).body.data.gesamt).toBe(1); // the card title
    expect((await get('projekt=neon&abt=welt&q=farbe')).body.data.gesamt).toBe(1);
    expect((await get('q=gibt-es-nicht')).body.data).toEqual({ zeilen: [], weiter: null, gesamt: 0 });
  });

  it.each([
    ['projekt=gibtsnicht', 'unknown project'],
    ['projekt=neon&abt=qa', 'no such department'],
    ['projekt=zweit&abt=welt', 'no such department'],
    ['art=entscheid', 'art:'],
    ['art=abnahme,foo', 'art:'],
    ['art=', 'art:'],
    [`q=${'x'.repeat(101)}`, 'q:'],
    ['vor=irgendwas', 'vor:'],
    ['vor=2026-11-30T10:00:00.000Z', 'vor:'],
    ['vor=2026-11-30T10:00:00.000Z|nope', 'vor:'],
    ['n=0', 'n:'],
    ['n=101', 'n:'],
    ['n=-1', 'n:'],
    ['n=1.5', 'n:'],
    ['n=abc', 'n:'],
    ['n=1e2', 'n:'],
    ['projekt=neon&projekt=zweit', 'each parameter once'],
    ['q=a&q=b', 'each parameter once'],
  ])('400 for %s', async (query, grund) => {
    await boot(standard(), projekte);
    const r = await get(query);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ success: false, errorCode: 'INVALID_INPUT' });
    expect(r.body.error).toContain(grund);
  });

  describe("the department filter also over ALL projects (Nachtrag; review K1: the filter is the CARD's department)", () => {
    // zweit has `welt` too and `qa`; neon has no `qa` in its list, but a card of neon sits in `neon.qa`.
    const CFG2 = {
      taskwarrior: { argv: ['/fake'] },
      projekte: {
        neon: {
          name: 'Neon Getaway',
          tw_projekt: 'neon',
          koordinator: 'neon-koord',
          abteilungen: ['welt', 'gameplay'],
        },
        zweit: { name: 'Zweit', tw_projekt: 'zweit', koordinator: 'zweit-koord', abteilungen: ['x', 'welt', 'qa'] },
      },
    } as unknown as BoardConfig;
    const daten = () => {
      const q4 = frage(T4, 11, 'Frage in zweit.welt?');
      const q5 = frage(T5, 12, 'Frage in neon.qa?');
      return {
        ...standard(),
        [T4]: [q4, antwort(q4, 13, 'a')],
        [T5]: [q5, antwort(q5, 14, 'b')],
      };
    };
    const projekte2 = { [T3]: 'zweit', [T4]: 'zweit' };

    it('`abt` WITHOUT `projekt` filters over all projects: a department two projects share gives the hits of both', async () => {
      await boot(daten(), projekte2, CFG2);
      const r = await get('abt=welt');
      expect(r.status).toBe(200);
      expect(
        zeilen(r.body)
          .map((z) => [z.projekt, z.task])
          .sort()
      ).toEqual(
        expect.arrayContaining([
          ['neon', T1],
          ['zweit', T4],
        ])
      );
      expect(zeilen(r.body).every((z) => z.abt === 'welt')).toBe(true);
      expect(new Set(zeilen(r.body).map((z) => z.projekt))).toEqual(new Set(['neon', 'zweit']));
      expect(r.body.data.gesamt).toBe(3); // T1's two answered questions and T4's
      // with a project: as before, only that project's cards
      const nurNeon = await get('projekt=neon&abt=welt');
      expect(zeilen(nurNeon.body).every((z) => z.projekt === 'neon')).toBe(true);
      expect(nurNeon.body.data.gesamt).toBe(2);
    });

    it("K1: the filter is the CARD's department, not the project's list: a card with abt `qa` in a project whose list has no `qa` is found", async () => {
      await boot(daten(), projekte2, CFG2);
      const r = await get('abt=qa');
      expect(r.status).toBe(200);
      expect(zeilen(r.body).map((z) => [z.projekt, z.task, z.abt])).toEqual([['neon', T5, 'qa']]);
      // `qa` is valid only because zweit lists it: for neon alone it stays unknown
      const nurNeon = await get('projekt=neon&abt=qa');
      expect(nurNeon.status).toBe(400);
      expect(nurNeon.body.error).toContain('no such department');
      // ...and zweit lists `qa` but has no card there: valid, empty
      const nurZweit = await get('projekt=zweit&abt=qa');
      expect(nurZweit.status).toBe(200);
      expect(nurZweit.body.data).toEqual({ zeilen: [], weiter: null, gesamt: 0 });
    });

    it('a department no project has is 400 "no visible project has department X"', async () => {
      await boot(daten(), projekte2, CFG2);
      for (const abt of ['nirgends', 'WELT', 'x ']) {
        const r = await get(`abt=${encodeURIComponent(abt)}`);
        expect(r.status, abt).toBe(400);
        expect(r.body).toMatchObject({ success: false, errorCode: 'INVALID_INPUT' });
        expect(r.body.error).toContain('no visible project has department');
      }
    });

    it('the other filters and paging go on top of it (kind, search, cursor), without doubles', async () => {
      await boot(daten(), projekte2, CFG2);
      expect((await get('abt=welt&art=entscheidung')).body.data.gesamt).toBe(3);
      expect((await get('abt=welt&art=abnahme')).body.data.gesamt).toBe(0);
      expect((await get('abt=welt&q=zweit.welt')).body.data.gesamt).toBe(1);
      const erste = (await get('abt=welt&n=2')).body.data;
      expect(erste.zeilen).toHaveLength(2);
      expect(erste.weiter).toBeTruthy();
      const zweite = (await get(`abt=welt&n=2&vor=${encodeURIComponent(erste.weiter)}`)).body.data;
      expect(zweite.zeilen).toHaveLength(1);
      expect(zweite.weiter).toBeNull();
      expect(new Set([...erste.zeilen, ...zweite.zeilen].map((z: any) => z.id)).size).toBe(3);
    });

    it('a deleted card keeps its department too (its own head) and is filtered with the rest', async () => {
      const q = frage(TD, 1, 'Frage auf der gelöschten Karte?');
      await boot(
        { ...daten(), [TD]: [q, antwort(q, 3, 'a'), line(TD, 'geloescht', 20, { geloescht: { grund: 'weg' } })] },
        projekte2,
        CFG2
      );
      const r = await get('abt=welt');
      expect(zeilen(r.body).some((z) => z.task === TD)).toBe(false); // no department of its own: not in `welt`
      expect(zeilen((await get()).body).some((z) => z.task === TD && z.geloescht === true)).toBe(true); // it is in the unfiltered list
    });

    it('the read-only guarantee holds: the files are not touched by a filtered read', async () => {
      await boot(daten(), projekte2, CFG2);
      const lies = () => readFileSync(join(dir, 'projekte', 'neon', 'karten', `${T1}.jsonl`), 'utf8');
      const vorher = lies();
      await get('abt=welt');
      await get('abt=qa');
      expect(lies()).toBe(vorher);
    });
  });

  it('n: 1 and 100 are fine, the default is 50', async () => {
    await boot(standard(), projekte);
    expect(zeilen((await get('n=1')).body)).toHaveLength(1);
    expect((await get('n=100')).status).toBe(200);
    const viele: Record<string, Record<string, unknown>[]> = { [T1]: [] };
    for (let i = 0; i < 60; i++) {
      const q = frage(T1, i % 50);
      viele[T1].push(q, antwort(q, i % 50, 'a'));
    }
    await app!.close();
    rmSync(dir, { recursive: true, force: true });
    await boot(viele);
    const b = (await get('projekt=neon')).body;
    expect(zeilen(b)).toHaveLength(50);
    expect(b.data.gesamt).toBe(60);
    expect(b.data.weiter).toBeTruthy();
  });

  it('K2 paging over rows with the SAME time: every row once, in order, none missing', async () => {
    const lines: Record<string, unknown>[] = [];
    for (let i = 0; i < 12; i++) {
      const q = frage(T1, 0, `Frage ${i}`);
      lines.push(q, antwort(q, 5, 'a')); // every answer at the same minute
    }
    await boot({ [T1]: lines });
    const ganz = zeilen((await get('projekt=neon&n=100')).body).map((z) => z.id);
    expect(ganz).toHaveLength(12);
    const gesehen: string[] = [];
    let vor = '';
    for (let seite = 0; seite < 20; seite++) {
      const r = await get(`projekt=neon&n=5${vor ? `&vor=${encodeURIComponent(vor)}` : ''}`);
      expect(r.status).toBe(200);
      expect(r.body.data.gesamt).toBe(12);
      gesehen.push(...zeilen(r.body).map((z) => z.id));
      if (!r.body.data.weiter) break;
      vor = r.body.data.weiter;
    }
    expect(gesehen).toEqual(ganz);
    expect(new Set(gesehen).size).toBe(12);
  });

  it('paging keeps the filters (the cursor is a position, the filters apply again)', async () => {
    await boot(standard(), projekte);
    const erste = (await get('art=entscheidung&n=2')).body.data;
    expect(erste.weiter).toBeTruthy();
    const zweite = (await get(`art=entscheidung&n=2&vor=${encodeURIComponent(erste.weiter)}`)).body.data;
    expect(zweite.zeilen.every((z: any) => z.art === 'entscheidung')).toBe(true);
    expect(zweite.gesamt).toBe(3);
    expect(zweite.weiter).toBeNull();
    expect([...erste.zeilen, ...zweite.zeilen].map((z: any) => z.task)).toHaveLength(3);
  });

  it('F1 a deleted card: its answered decision, approval and verdicts stay, marked, with the card title kept', async () => {
    const q = frage(TD, 1, 'Frage auf der gelöschten Karte?');
    const an = line(TD, 'anfrage', 2, { anfrage: { aenderung: 'x', frage: 'Passt es?' } });
    await boot(
      {
        ...standard(),
        [TD]: [
          q,
          antwort(q, 3, 'a'),
          an,
          line(TD, 'abnahme', 4, { autor: null, anfrageId: an.id, klick: { quelle: 'browser-ui' } }),
          line(TD, 'geloescht', 20, { geloescht: { grund: 'weg' } }),
        ],
      },
      projekte
    );
    const { body } = await get('projekt=neon');
    const weg = zeilen(body).filter((z) => z.task === TD);
    expect(weg).toHaveLength(2);
    expect(weg.every((z) => z.geloescht === true)).toBe(true);
    expect(
      zeilen(body)
        .filter((z) => z.task !== TD)
        .every((z) => z.geloescht === false)
    ).toBe(true);
    expect(weg.map((z) => z.frage).sort()).toEqual(['Frage auf der gelöschten Karte?', 'Passt es?']);
    expect((await get('q=gelöschten')).body.data.gesamt).toBe(1);
  });

  it("K3 an answer over the API carries the mark; the old line without an origin counts as Joe's", async () => {
    const q1 = frage(T1, 0);
    const q2 = frage(T1, 1);
    await boot({
      [T1]: [q1, q2, antwort(q1, 2, 'a', { klick: { quelle: 'api' } }), antwort(q2, 3, 'a', { klick: undefined })],
    });
    const z = zeilen((await get()).body);
    expect(z.map((x) => [x.wahl.ueberApi, x.ueberApi ?? false])).toEqual([
      [false, false],
      [true, true],
    ]);
  });

  it('a replaced answer: one row, `frueher` says "abgelöst durch"', async () => {
    const q = frage(T1, 0);
    const a1 = antwort(q, 1, 'a');
    await boot({ [T1]: [q, a1, antwort(q, 2, 'b', { aendert: a1.id })] });
    const z = zeilen((await get()).body);
    expect(z).toHaveLength(1);
    expect(z[0].frueher[0]).toMatchObject({ text: 'Blau', abgeloestDurch: { text: 'Rot' } });
  });

  it('read only: nothing is written (no file added or changed, the store unchanged), and POST is not a route', async () => {
    await boot(standard(), projekte);
    const snap = () =>
      Object.fromEntries(
        ['neon', 'zweit'].flatMap((p) =>
          readdirSync(join(dir, 'projekte', p, 'karten')).map((f) => [
            `${p}/${f}`,
            readFileSync(join(dir, 'projekte', p, 'karten', f), 'utf8') +
              statSync(join(dir, 'projekte', p, 'karten', f)).mtimeMs,
          ])
        )
      );
    const vorher = snap();
    const dateien = readdirSync(dir).sort();
    for (const q of ['', 'projekt=neon', 'art=abnahme', 'q=farbe', 'n=1']) await get(q);
    expect(snap()).toEqual(vorher);
    expect(readdirSync(dir).sort()).toEqual(dateien);
    const post = await app!.inject({ method: 'POST', url: '/api/board/verlauf', payload: {} });
    expect([404, 405]).toContain(post.statusCode);
  });

  it('K4 the fingerprint: an unchanged read is not built again, a new entry shows at once', async () => {
    await boot(standard(), projekte);
    await get('projekt=neon');
    const b1 = service.verlaufBauten;
    await get('projekt=neon&art=abnahme');
    await get('projekt=neon&q=farbe');
    await get('projekt=neon&n=1');
    expect(service.verlaufBauten).toBe(b1);
    const q = frage(T1, 20, 'Ganz neu?');
    appendFileSync(
      join(dir, 'projekte', 'neon', 'karten', `${T1}.jsonl`),
      [q, antwort(q, 21, 'a')].map((l) => JSON.stringify(l)).join('\n') + '\n'
    );
    const r = await get('projekt=neon');
    expect(service.verlaufBauten).toBe(b1 + 1);
    expect(zeilen(r.body)[0].frage).toBe('Ganz neu?');
    expect(r.body.data.gesamt).toBe(5);
  });

  it('K4 one remembered result per project, however many filters are asked', async () => {
    await boot(standard(), projekte);
    for (const q of [
      '',
      'projekt=neon',
      'projekt=zweit',
      'projekt=neon&abt=welt',
      'art=abnahme',
      'q=a',
      'q=b',
      'q=c',
      'n=1',
      'projekt=neon&q=x',
    ])
      await get(q);
    expect((service as unknown as { verlaufMerk: Map<string, unknown> }).verlaufMerk.size).toBe(2);
  });

  it('a renamed card shows its new title on the next read (the fingerprint includes title and department)', async () => {
    await boot(standard(), projekte);
    expect(zeilen((await get('projekt=neon&art=abnahme')).body)[0].kartenTitel).toBe('Karte zwei');
    // The title comes from Taskwarrior: the same file, another title.
    const alt = (service as unknown as { tw: { get: () => Promise<unknown> } }).tw;
    const get0 = alt.get.bind(alt);
    alt.get = async () => {
      const s = (await get0()) as { tasks: { uuid: string; description: string }[] };
      return { ...s, tasks: s.tasks.map((t) => (t.uuid === T2 ? { ...t, description: 'Umbenannt' } : t)) };
    };
    expect(zeilen((await get('projekt=neon&art=abnahme')).body)[0].kartenTitel).toBe('Umbenannt');
  });

  it('pictures travel as the references the card uses: the parts and the copies of the entry', async () => {
    const kopie = { id: '11111111-1111-4111-8111-111111111111', mime: 'image/png', size: 3 };
    const q = frage(T1, 0, 'Welches Bild?');
    (q as any).refs = [{ art: 'datei', host: 'huff', pfad: '/x/a.png', kopie }];
    (q as any).entscheidung.teile = [{ name: 'Links', zustand: 'offen', bild: '11111111-1111-4111-8111-111111111111' }];
    await boot({ [T1]: [q, antwort(q, 1, 'a')] });
    const z = zeilen((await get()).body)[0];
    expect(z.bilder.teile).toEqual([{ name: 'Links', zustand: 'offen', bild: '11111111-1111-4111-8111-111111111111' }]);
    expect(z.bilder.refs[0]).toMatchObject({
      art: 'datei',
      pfad: '/x/a.png',
      kopie: { id: '11111111-1111-4111-8111-111111111111', mime: 'image/png' },
    });
  });

  describe('W1: the copies of a deleted card load (GET /api/board/:task/kopie/:id)', () => {
    const KOPIE = '11111111-1111-4111-8111-111111111111';
    const ANDERE = '22222222-2222-4222-8222-222222222222';
    const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const mitBild = (task: string, kopie: string) => {
      const q = frage(task, 1, 'Mit Bild?') as Record<string, unknown>;
      q.refs = [
        { art: 'datei', host: 'huff', pfad: '/x/a.png', kopie: { id: kopie, mime: 'image/png', size: PNG.length } },
      ];
      return q;
    };
    const lege = (task: string, kopie: string) => {
      const p = store.anhangPath(task, kopie);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, PNG);
    };
    async function bootMitGeloeschter() {
      const q = mitBild(TD, KOPIE);
      const q1 = mitBild(T1, ANDERE);
      await boot({
        [TD]: [q, antwort(q as never, 2, 'a'), line(TD, 'geloescht', 9, { geloescht: { grund: 'weg' } })],
        [T1]: [q1, antwort(q1 as never, 2, 'a')],
      });
      lege(TD, KOPIE);
      lege(T1, ANDERE);
    }
    const kopie = (task: string, id: string) => app!.inject({ method: 'GET', url: `/api/board/${task}/kopie/${id}` });

    it('the picture of a deleted card by its FULL id: 200, the bytes, the same headers and CSP as for a live card', async () => {
      await bootMitGeloeschter();
      const r = await kopie(TD, KOPIE);
      expect(r.statusCode).toBe(200);
      expect(r.rawPayload.equals(PNG)).toBe(true);
      const live = await kopie(T1, ANDERE);
      for (const h of [
        'content-type',
        'x-content-type-options',
        'content-security-policy',
        'content-disposition',
        'cache-control',
      ])
        expect(r.headers[h], h).toBe(live.headers[h]);
      expect(r.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    });

    it('the same card by a prefix of its id: 404 (no prefix matching for a deleted card)', async () => {
      await bootMitGeloeschter();
      for (const kurz of [TD.slice(0, 13), TD.slice(0, 20), TD.slice(0, 35)])
        expect((await kopie(kurz, KOPIE)).statusCode, kurz).toBe(404);
    });

    it('an unknown full id: 404; a copy the deleted card does not refer to: 404 (also one that exists for another card)', async () => {
      await bootMitGeloeschter();
      expect((await kopie('3f2a91c0-9999-4999-8999-000000000009', KOPIE)).statusCode).toBe(404);
      expect((await kopie(TD, ANDERE)).statusCode).toBe(404); // the live card's copy, asked under the deleted card
      expect((await kopie(TD, '33333333-3333-4333-8333-333333333333')).statusCode).toBe(404);
      expect((await kopie(T1, KOPIE)).statusCode).toBe(404); // and the other way round
    });

    it('a deleted card whose copy file is gone: 404, not an error', async () => {
      await bootMitGeloeschter();
      rmSync(store.anhangPath(TD, KOPIE));
      expect((await kopie(TD, KOPIE)).statusCode).toBe(404);
    });

    it('a live card as before (full id and prefix)', async () => {
      await bootMitGeloeschter();
      expect((await kopie(T1, ANDERE)).statusCode).toBe(200);
      expect((await kopie(T1.slice(0, 13), ANDERE)).statusCode).toBe(200);
    });

    it('GET only: nothing of this opens another method for a deleted card (DELETE on the copy still resolves like any unknown card)', async () => {
      await bootMitGeloeschter();
      const r = await app!.inject({ method: 'DELETE', url: `/api/board/${TD}/kopie/${KOPIE}` });
      expect(r.statusCode).toBeGreaterThanOrEqual(400);
      expect((await kopie(TD, KOPIE)).statusCode).toBe(200); // still there
    });

    it('the row of the Verlauf names the copy, so the page can ask for it', async () => {
      await bootMitGeloeschter();
      const z = zeilen((await get()).body).find((x) => x.task === TD);
      expect(z.geloescht).toBe(true);
      expect(z.bilder.refs[0].kopie.id).toBe(KOPIE);
    });
  });

  it('K5 the deleted cards are read once per request, not once per project (all projects)', async () => {
    const q = frage(TD, 1);
    await boot({ [TD]: [q, antwort(q, 2), line(TD, 'geloescht', 9, { geloescht: { grund: 'weg' } })], [T1]: [] });
    const spy = vi.spyOn(service, 'card');
    await get();
    expect(spy.mock.calls.filter((c) => c[0] === TD)).toHaveLength(1);
    spy.mockClear();
    await get('projekt=neon');
    expect(spy.mock.calls.filter((c) => c[0] === TD)).toHaveLength(1);
  });

  // ─── Pflicht-Stand: `stand`, the events (`form=ereignisse`), `seit >=`, `GET /api/board/ereignis/:id` ───
  const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const commit = { sha: SHA, branch: 'feat/x', repo: 'neon', devRef: 'origin/dev', inDev: true, geprueftAm: at(1) };
  const ereignisse = (b: any) => b.data.ereignisse as any[];
  const ereignis = async (id: string) => {
    const r = await app!.inject({ method: 'GET', url: `/api/board/ereignis/${id}` });
    return { status: r.statusCode, body: r.json() as any };
  };

  it('stand: a click carries the state of ITS OWN request, also when a newer request exists; old ones read null', async () => {
    const a1 = line(T2, 'anfrage', 1, { anfrage: { aenderung: 'Eins', frage: 'Passt eins?', commit } });
    const a2 = line(T2, 'anfrage', 2, {
      anfrage: { aenderung: 'Zwei', frage: 'Passt zwei?', ohneStand: { grund: 'Konzeptbild' } },
    });
    const a3 = line(T2, 'anfrage', 3, { anfrage: { aenderung: 'Alt', frage: 'Passt alt?' } });
    const k1 = line(T2, 'abnahme', 4, { autor: null, anfrageId: a1.id, klick: { quelle: 'browser-ui' }, text: 'ok' });
    const k2 = line(T2, 'nachbessern', 5, {
      autor: null,
      anfrageId: a2.id,
      klick: { quelle: 'browser-ui' },
      text: 'Nein',
    });
    const k3 = line(T2, 'abnahme', 6, { autor: null, anfrageId: a3.id, klick: { quelle: 'browser-ui' }, text: 'ok' });
    const k4 = line(T2, 'abnahme', 7, { autor: null, klick: { quelle: 'browser-ui' }, text: 'ok' });
    await boot({ [T2]: [a1, a2, a3, k1, k2, k3, k4] });
    const r = ereignisse((await get('form=ereignisse')).body);
    const byId = Object.fromEntries(r.map((e) => [e.ereignis_id, e]));
    expect(byId[k1.id].stand).toMatchObject({ sha: SHA, branch: 'feat/x' });
    expect(byId[k1.id].commit).toBe(SHA);
    expect(byId[k2.id].stand).toEqual({ ohneStand: 'Konzeptbild' });
    expect(byId[k2.id].commit).toBeNull();
    expect(byId[k3.id].stand).toBeNull();
    expect(byId[k4.id].stand).toBeNull();
    expect(byId[k4.id].anfrage_id).toBeNull();
    const rows = zeilen((await get('abt=gameplay')).body).filter((z) => z.art !== 'entscheidung');
    expect(rows.some((z) => z.stand && z.stand.sha === SHA)).toBe(true);
  });

  it('events: every click, every verdict, every answer; two clicks on one request are two events; a replaced answer gives both', async () => {
    const an = line(T2, 'anfrage', 1, { anfrage: { aenderung: 'X', frage: 'Passt?', commit } });
    const k1 = line(T2, 'nachbessern', 2, {
      autor: null,
      anfrageId: an.id,
      klick: { quelle: 'browser-ui', weg: 'domain' },
      text: 'Eng',
    });
    const k2 = line(T2, 'abnahme', 3, { autor: null, anfrageId: an.id, klick: { quelle: 'api' }, text: 'ok' });
    const u1 = line(T2, 'urteil', 4, {
      autor: null,
      ref: an.id,
      urteil: { punkt: 'p1', wert: 'nachbessern' },
      klick: { quelle: 'browser-ui' },
    });
    const u2 = line(T2, 'urteil', 5, {
      autor: null,
      ref: an.id,
      urteil: { punkt: 'p1', wert: 'ok', text: 'doch' },
      klick: { quelle: 'browser-ui' },
    });
    const q = frage(T1, 1);
    const a1 = antwort(q, 2, 'a');
    const a2 = antwort(q, 3, 'b', { aendert: a1.id });
    await boot({ [T2]: [an, k1, k2, u1, u2], [T1]: [q, a1, a2] });
    const r = ereignisse((await get('form=ereignisse')).body);
    expect(r.filter((e) => e.typ === 'nachbessern' || e.typ === 'abnahme')).toHaveLength(2);
    expect(r.filter((e) => e.typ === 'urteil')).toHaveLength(2);
    expect(r.filter((e) => e.typ === 'entscheidung')).toHaveLength(2);
    const e1 = r.find((e) => e.ereignis_id === k1.id);
    expect(e1).toMatchObject({
      herkunft: 'browser-ui',
      klickweg: 'domain',
      karte: T2,
      abteilung: 'gameplay',
      geloescht: false,
    });
    expect(r.find((e) => e.ereignis_id === k2.id)).toMatchObject({ herkunft: 'api', klickweg: null });
    expect(r.find((e) => e.ereignis_id === u2.id).joe_antwort).toEqual({ punkt: 'p1', wert: 'ok', text: 'doch' });
    expect(r.find((e) => e.ereignis_id === a1.id).ersetzt_durch).toBe(a2.id);
    expect(r.find((e) => e.ereignis_id === a2.id).ersetzt).toBe(a1.id);
    // oldest first
    const zeiten = r.map((e) => e.datum_iso);
    expect([...zeiten].sort()).toEqual(zeiten);
    // the export form has no detail extras
    expect(r[0]).not.toHaveProperty('optionen');
  });

  it('events of a deleted card stay, marked; art=urteil is only valid for form=ereignisse', async () => {
    const an = line(TD, 'anfrage', 1, { anfrage: { aenderung: 'x', frage: 'Passt es?' } });
    await boot({
      [TD]: [
        an,
        line(TD, 'abnahme', 2, { autor: null, anfrageId: an.id, klick: { quelle: 'browser-ui' }, text: 'ok' }),
        line(TD, 'geloescht', 9, { geloescht: { grund: 'weg' } }),
      ],
    });
    const r = ereignisse((await get('form=ereignisse')).body);
    expect(r).toHaveLength(1);
    expect(r[0].geloescht).toBe(true);
    expect((await get('art=urteil')).status).toBe(400);
    expect((await get('form=ereignisse&art=urteil')).status).toBe(200);
    expect((await get('form=unsinn')).status).toBe(400);
    expect((await get('form=ereignisse&vor=x')).status).toBe(400);
  });

  it('technik_hex: the first hex run of 7-40 with a letter a-f; digits only is null; never in commit or stand', async () => {
    const mk = (m: number, technik: string) =>
      line(T2, 'anfrage', m, { anfrage: { aenderung: 'x', frage: `Passt ${m}?`, technik } });
    const anfragen = [mk(1, 'Fix in 20261204 gebaut'), mk(2, 'commit a1b2c3d4 im Spiel'), mk(3, 'kein hash hier')];
    const klicks = anfragen.map((a, i) =>
      line(T2, 'abnahme', 10 + i, { autor: null, anfrageId: a.id, klick: { quelle: 'browser-ui' }, text: 'ok' })
    );
    await boot({ [T2]: [...anfragen, ...klicks] });
    const r = ereignisse((await get('form=ereignisse')).body);
    expect(r.map((e) => e.technik_hex)).toEqual([null, 'a1b2c3d4', null]);
    expect(r.every((e) => e.commit === null && e.stand === null)).toBe(true);
  });

  it('bilder: with and without a board copy', async () => {
    const kopie = { id: '9f9f9f9f-1111-4111-8111-111111111111', mime: 'image/png', size: 8 };
    const an = line(T2, 'anfrage', 1, {
      anfrage: { aenderung: 'x', frage: 'Passt es?' },
      refs: [
        { art: 'datei', host: 'albus', pfad: '/x/a.png', typ: 'image/png', kopie },
        { art: 'datei', host: 'albus', pfad: '/x/b.png', typ: 'image/png' },
      ],
    });
    await boot({
      [T2]: [
        an,
        line(T2, 'abnahme', 2, { autor: null, anfrageId: an.id, klick: { quelle: 'browser-ui' }, text: 'ok' }),
      ],
    });
    const e = ereignisse((await get('form=ereignisse')).body)[0];
    expect(e.bilder.map((b: any) => [b.pfad, b.board_kopie])).toEqual([
      ['/x/a.png', kopie.id],
      ['/x/b.png', null],
    ]);
  });

  it('seit is >= (the event of that very time is included) and invalid is 400; nach pages without gaps over equal times', async () => {
    const an = line(T2, 'anfrage', 0, { anfrage: { aenderung: 'x', frage: 'Passt es?' } });
    const klicks = [1, 2, 2, 2, 3].map((m) =>
      line(T2, 'nachbessern', m, { autor: null, anfrageId: an.id, klick: { quelle: 'browser-ui' }, text: `m${m}` })
    );
    await boot({ [T2]: [an, ...klicks] });
    const alle = ereignisse((await get('form=ereignisse')).body);
    expect(alle).toHaveLength(5);
    const ab2 = ereignisse((await get(`form=ereignisse&seit=${encodeURIComponent(at(2))}`)).body);
    expect(ab2).toHaveLength(4);
    expect((await get('form=ereignisse&seit=morgen')).status).toBe(400);
    const seiteRows = (await get(`seit=${encodeURIComponent(at(2))}`)).body;
    expect(seiteRows.data.zeilen.every((z: any) => Date.parse(z.ts) >= Date.parse(at(2)))).toBe(true);
    // paging with n=2 over the three equal times
    const ids: string[] = [];
    let nach = '';
    for (let i = 0; i < 10; i++) {
      const b = (await get(`form=ereignisse&n=2${nach}`)).body;
      ids.push(...ereignisse(b).map((e) => e.ereignis_id));
      if (!b.data.weiterNach) break;
      nach = `&nach=${encodeURIComponent(b.data.weiterNach)}`;
    }
    expect(ids).toEqual(alle.map((e) => e.ereignis_id));
  });

  it('GET /api/board/ereignis/:id: full id or prefix; 404, 409 with candidates, 400 for a short or bad id', async () => {
    const q = frage(T1, 1, 'Welche Farbe?');
    const a = antwort(q, 2, 'b');
    const an = line(T2, 'anfrage', 3, { anfrage: { aenderung: 'x', frage: 'Passt es?', commit } });
    const k = line(T2, 'abnahme', 4, {
      id: 'abcd1234-1111-4111-8111-111111111111',
      autor: null,
      anfrageId: an.id,
      klick: { quelle: 'browser-ui', weg: 'lokal' },
      text: 'ok',
    });
    const k2 = line(T2, 'nachbessern', 5, {
      id: 'abcd1234-2222-4222-8222-222222222222',
      autor: null,
      anfrageId: an.id,
      klick: { quelle: 'browser-ui' },
      text: 'doch nicht',
    });
    await boot({ [T1]: [q, a], [T2]: [an, k, k2] });
    const voll = await ereignis(a.id);
    expect(voll.status).toBe(200);
    expect(voll.body.data).toMatchObject({
      typ: 'entscheidung',
      frage: 'Welche Farbe?',
      zeit: a.ts,
      quelle: { herkunft: 'browser-ui', klickweg: null },
    });
    expect(voll.body.data.optionen).toEqual([
      { key: 'a', text: 'Blau' },
      { key: 'b', text: 'Rot' },
    ]);
    expect(voll.body.data.joe_antwort).toEqual({ option: 'b', text: 'Rot' });
    const pre = await ereignis(k.id.slice(0, 10));
    expect(pre.status).toBe(200);
    expect(pre.body.data).toMatchObject({ typ: 'abnahme', commit: SHA, aenderung: 'x', quelle: { klickweg: 'lokal' } });
    expect((await ereignis('deadbeef')).status).toBe(404);
    expect((await ereignis('abc')).status).toBe(400);
    expect((await ereignis('zzzzzzzz')).status).toBe(400);
    // two events share the prefix abcd1234: several hits
    const mehrere = await ereignis('abcd1234');
    expect(mehrere.status).toBe(409);
    expect(mehrere.body.kandidaten.length).toBeGreaterThan(1);
    expect(mehrere.body.kandidaten[0]).toHaveProperty('karte_titel');
  });

  it('K1: the export and the id lookup share the remembered result (no second pass over the protocols)', async () => {
    const q = frage(T1, 1);
    const a = antwort(q, 2);
    await boot({ [T1]: [q, a] });
    await get('form=ereignisse');
    const bauten = (service as any).verlaufBauten;
    await get('form=ereignisse&abt=welt');
    await ereignis(a.id);
    await get();
    expect((service as any).verlaufBauten).toBe(bauten);
  });

  it('read only: the routes write nothing', async () => {
    const q = frage(T1, 1);
    await boot({ [T1]: [q, antwort(q, 2)] });
    const vorher = readFileSync(join(dir, 'projekte', 'neon', 'karten', `${T1}.jsonl`), 'utf8');
    await get('form=ereignisse');
    await ereignis(q.id);
    expect(readFileSync(join(dir, 'projekte', 'neon', 'karten', `${T1}.jsonl`), 'utf8')).toBe(vorher);
  });

  it('W2: herkunft is never guessed: no klick field = null, api = api, a browser click = browser-ui (export and board ereignis)', async () => {
    const an = line(T2, 'anfrage', 1, { anfrage: { aenderung: 'x', frage: 'Passt es?' } });
    const alt = line(T2, 'abnahme', 2, {
      id: 'aaaa0001-1111-4111-8111-111111111111',
      autor: null,
      anfrageId: an.id,
      text: 'ok',
    });
    const api = line(T2, 'abnahme', 3, {
      id: 'aaaa0002-1111-4111-8111-111111111111',
      autor: null,
      anfrageId: an.id,
      klick: { quelle: 'api' },
      text: 'ok',
    });
    const ui = line(T2, 'abnahme', 4, {
      id: 'aaaa0003-1111-4111-8111-111111111111',
      autor: null,
      anfrageId: an.id,
      klick: { quelle: 'browser-ui' },
      text: 'ok',
    });
    const q = frage(T1, 1);
    const alteAntwort = antwort(q, 2, 'a', { id: 'aaaa0004-1111-4111-8111-111111111111', klick: undefined });
    await boot({ [T2]: [an, alt, api, ui], [T1]: [q, alteAntwort] });
    const r = ereignisse((await get('form=ereignisse')).body);
    const von = (id: string) => r.find((e) => e.ereignis_id === id).herkunft;
    expect([von(alt.id), von(api.id), von(ui.id), von(alteAntwort.id)]).toEqual([null, 'api', 'browser-ui', null]);
    for (const [e, erwartet] of [
      [alt, null],
      [api, 'api'],
      [ui, 'browser-ui'],
    ] as const) {
      const d = (await ereignis(e.id)).body.data;
      expect(d.herkunft).toBe(erwartet);
      expect(d.quelle.herkunft).toBe(erwartet);
    }
  });
});
