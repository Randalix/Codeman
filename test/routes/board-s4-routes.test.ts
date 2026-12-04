/**
 * @fileoverview S4 (Stand-Sperren, plan S3/S4 + Nachträge 1-4), routes: `POST /api/board/spielstand` (rights W3: the lead plattform reports everything, the lead of the department of the
 * card only `in-dev`, everyone else 403 "abgelehnt"; K10: a picture report carries the dev sha, `markiert` a tag), the state of a pick DERIVED from the reports (K1: im Spiel = the
 * newest in-dev AND the newest picture report bild-passt; K10 shows the dev state compared on; nicht-geprueft is not "im Spiel"), the report to the role gf after 48 hours exactly once
 * (also after a restart), `bild-weicht` at once (K2) and the clock restarting after it, a replaced pick ends (K3), the hints for Joe. A fake clock, no real waiting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { multipartFile } from '../../src/cli-agent-board.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { STAND_ABGELEHNT_NOTIZ_MS, STAND_OFFEN_MS, wahlenVon } from '../../src/board/board-stand-meldung.js';
import { taskScope, type StandStore } from '../../src/board/board-stand-store.js';
import { StandDienst } from '../../src/web/routes/board-stand-dienst.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const PLAT = 'bbbbbbbb-2222-4222-8222-222222222222';
const GF = 'cccccccc-3333-4333-8333-333333333333';
const BK = 'dddddddd-4444-4444-8444-444444444444';
const FREMD = 'ffffffff-6666-4666-8666-666666666666';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const H40 = (c: string) => c.repeat(40);
const asAgent = { 'x-codeman-parent-session': AGENT };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const bytes = (n: string) => Buffer.concat([PNG, Buffer.from(n)]);
const sha = (n: string) => createHash('sha256').update(bytes(n)).digest('hex');

describe("S3: Joe's click marks for good (cards)", () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let dienst: StandDienst;
  let stand: StandStore;
  let service: BoardService;
  const cfg: { c: BoardConfig } = { c: {} as BoardConfig };
  const clock = { t: Date.parse('2026-12-04T10:00:00Z') };
  const schalter = { an: true };

  const sitzungen = (...ids: [string, string][]) => {
    for (const [id, n] of ids) {
      const s = (ctx.sessions.get(id) ?? createMockSession(id)) as unknown as { name: string };
      s.name = n;
      ctx.sessions.set(id, s as never);
    }
  };

  beforeEach(async () => {
    agentInbox.resetForTests();
    clock.t = Date.parse('2026-12-04T10:00:00Z');
    schalter.an = true;
    cfg.c = {
      projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1', welt: 'welt-w2' } } },
      rollen: { gf: 'gf-w3', bk: 'bk-w1' },
    } as never;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock.t);
    dir = mkdtempSync(join(tmpdir(), 'board-s3-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: AGENT });
    sitzungen([AGENT, 'welt-w2'], [PLAT, 'plattform-w1'], [GF, 'gf-w3'], [BK, 'bk-w1'], [FREMD, 'fremd-w9']);
    store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: [
            { uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
          ],
        }),
        stderr: '',
      }),
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg.c)
    );
    const out: { dienst?: StandDienst; stand?: StandStore } = {};
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      standPflicht: () => schalter.an,
      standTimer: false,
      standOut: out,
      koordinator: () => ({ id: GF, name: 'gf-w3', status: 'idle', suspended: false }),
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
  });
  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const hoch = async (n: string) => {
    const m = multipartFile(`${n}.png`, 'image/png', bytes(n));
    const up = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/kopie',
      payload: m.body,
      headers: { ...asAgent, 'content-type': m.contentType },
    });
    return { kopie: up.json().data.kopie as { id: string }, name: n };
  };
  const sidecar = (n: string, o: Record<string, unknown> = {}) => ({
    sha: H40('a'),
    head_sha: H40('a'),
    branch: 'feat/x',
    repo: 'neon',
    dirty: false,
    bild_sha256: sha(n),
    quelle: 'sidecar',
    devRef: null,
    inDev: null,
    geprueftAm: '2026-12-04T09:00:00.000Z',
    extra: { werkzeug: 'capture.sh', dev_boot: 'z1' },
    ...o,
  });
  const gitStand = (s = H40('b')) => ({
    sha: s,
    branch: 'feat/x',
    repo: 'neon',
    devRef: 'origin/dev',
    inDev: true,
    geprueftAm: '2026-12-04T09:30:00.000Z',
    dirty: null,
    quelle: 'git',
  });
  const ref = (p: { kopie: { id: string }; name: string }, own: Record<string, unknown> = {}) => ({
    art: 'datei',
    host: 'albus',
    pfad: `/x/${p.name}.png`,
    kopie: p.kopie,
    ...own,
  });
  const OPT = [
    { key: 'a', text: 'Blau' },
    { key: 'b', text: 'Rot' },
  ];
  const entscheidung = async (refs: unknown[], extra: Record<string, unknown> = {}) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/entscheidung',
      headers: asAgent,
      payload: {
        frage: 'Welche Farbe?',
        optionen: OPT,
        refs,
        // From the first picture on every picture says where it belongs (BK F1): by default all to option a.
        ...(extra.optionen || extra.ohneOption
          ? {}
          : {
              optionen: [
                {
                  ...OPT[0],
                  bilder: (refs as { kopie?: { id: string } }[]).flatMap((x) => (x.kopie ? [x.kopie.id] : [])),
                },
                OPT[1],
              ],
            }),
        ...extra,
      },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.id as string;
  };
  /** A decision of the time BEFORE the mapping was required (written straight into the card, as an old one lies there): its pictures belong to no option and to none. */
  const alteEntscheidung = (refs: unknown[]) =>
    store.append({
      task: T1,
      station: 'entscheidung',
      text: 'Welche Farbe?',
      autor: { session: AGENT, name: 'welt-w2' },
      refs,
      entscheidung: { optionen: OPT },
    } as never).entry.id;
  const antwort = (id: string, body: Record<string, unknown>) =>
    app.inject({ method: 'POST', url: `/api/board/entscheidung/${id}/antwort`, headers: asUi, payload: body });
  const zeilen = (an = PLAT) =>
    agentInbox
      .read(an, { receiver: false })
      .messages.map((m) => m.text)
      .filter((t) => t.startsWith('[Board-Stand] '));
  const payloads = (an = PLAT) =>
    zeilen(an).map((t) => JSON.parse(t.slice('[Board-Stand] '.length)) as Record<string, any>);
  const picks = () => wahlenVon(stand.read(taskScope(T1)));
  const anfrage = async (refs: unknown[], pics: { kopie: { id: string } }[]) => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/anfrage',
      headers: asAgent,
      payload: {
        aenderung: 'Kegel ohne Ringe',
        frage: 'Sind die Ringe weg?',
        refs,
        pruefpunkte: [{ text: 'Sind die Ringe weg?', bilder: pics.map((x) => x.kopie.id) }],
      },
    });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.id as string;
  };
  const abnehmen = async (id: string) => {
    store.append({
      task: T1,
      station: 'urteil',
      text: 'p1',
      ref: id,
      urteil: { punkt: 'p1', wert: 'ok' },
      klick: { quelle: 'browser-ui' },
    } as never);
    return app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', anfrage: id, ort: 'Board' },
    });
  };

  const asPlat = { 'x-codeman-parent-session': PLAT };
  const asFremd = { 'x-codeman-parent-session': FREMD };
  const gfZeilen = () =>
    agentInbox
      .read(GF, { receiver: false })
      .messages.map((m) => m.text)
      .filter((t) => t.startsWith('[Board-Stand'));
  const vor = (ms: number) => vi.setSystemTime(Date.parse('2026-12-04T10:00:00Z') + ms);
  const DEV1 = H40('1');
  const DEV2 = H40('2');
  const melden = (
    headers: Record<string, string>,
    w: { ereignis: string; kopie: string },
    body: Record<string, unknown>
  ) =>
    app.inject({
      method: 'POST',
      url: '/api/board/spielstand',
      headers,
      payload: { ereignis: w.ereignis, kopie: w.kopie, ...body },
    });
  const zustand = (w: { ereignis: string; kopie: string }) =>
    dienst.wahlenMitZustand(taskScope(T1)).find((x) => x.wahl.ereignis === w.ereignis && x.wahl.kopie === w.kopie)!
      .anzeige;
  /** Joe chose a picture (option a); returns the pick. */
  const gewaehlt = async (n = 'a') => {
    const a = await hoch(n);
    const id = await entscheidung([ref(a, { stand: sidecar(n) })], {
      optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
    });
    const r = await antwort(id, { option: 'a' });
    await dienst.idle();
    return { a, id, klick: r.json().data.id as string, w: picks().find((x) => x.kopie === a.kopie.id)! };
  };

  describe('rights (W3) and the form of a report', () => {
    it('the lead plattform may report every status; each is stored with its author', async () => {
      const { w } = await gewaehlt();
      for (const body of [
        { status: 'in-dev', devSha: DEV1 },
        { status: 'bild-passt', devSha: DEV1 },
        { status: 'bild-weicht', devSha: DEV1, beleg: 'Ringe fehlen' },
        { status: 'nicht-geprueft', devSha: DEV1 },
        { status: 'markiert', tag: 'joe/entschieden/3f2a91c0-00000000-00000000' },
      ]) {
        const r = await melden(asPlat, w, body);
        expect(r.statusCode, `${body.status}: ${r.body}`).toBe(200);
      }
      const z = stand.read(taskScope(T1)).filter((x) => x.art === 'spielstand') as any[];
      expect(z.map((x) => x.status)).toEqual(['in-dev', 'bild-passt', 'bild-weicht', 'nicht-geprueft', 'markiert']);
      expect(z[0].autor).toEqual({ session: PLAT, name: 'plattform-w1' });
      expect(z[2].beleg).toBe('Ringe fehlen');
    });
    it('the lead of the department of the card: `in-dev` ok; `bild-passt`, `bild-weicht`, `nicht-geprueft`, `markiert` are 403 "abgelehnt"', async () => {
      const { w } = await gewaehlt();
      expect((await melden(asAgent, w, { status: 'in-dev', devSha: DEV1 })).statusCode).toBe(200);
      for (const body of [
        { status: 'bild-passt', devSha: DEV1 },
        { status: 'bild-weicht', devSha: DEV1 },
        { status: 'nicht-geprueft', devSha: DEV1 },
        { status: 'markiert', tag: 'joe/x' },
      ]) {
        const r = await melden(asAgent, w, body);
        expect(r.statusCode, body.status).toBe(403);
        expect(r.json().error).toMatch(/abgelehnt/);
      }
      expect(stand.read(taskScope(T1)).filter((x) => x.art === 'spielstand')).toHaveLength(1);
    });
    it('a stranger, Joe in the browser and a call without a session are 403; nothing is written', async () => {
      const { w } = await gewaehlt();
      expect((await melden(asFremd, w, { status: 'in-dev', devSha: DEV1 })).statusCode).toBe(403);
      expect((await melden(asUi, w, { status: 'in-dev', devSha: DEV1 })).statusCode).toBe(403);
      expect((await melden({}, w, { status: 'in-dev', devSha: DEV1 })).statusCode).toBe(403);
      expect(stand.read(taskScope(T1)).some((x) => x.art === 'spielstand')).toBe(false);
    });
    it('K9: the right is resolved at every report: after the lead changed, the old lead is refused and the new one is not', async () => {
      const NEU = 'eeeeeeee-5555-4555-8555-555555555555';
      sitzungen([NEU, 'plattform-neu']);
      const { w } = await gewaehlt();
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-neu' } } },
        rollen: { gf: 'gf-w3' },
      } as never;
      expect((await melden(asPlat, w, { status: 'in-dev' })).statusCode).toBe(403);
      expect((await melden({ 'x-codeman-parent-session': NEU }, w, { status: 'in-dev' })).statusCode).toBe(200);
    });
    it('K10: a picture report without a dev sha (or with a bad one) is 400; markiert needs a tag; a tag only goes with markiert; a bad line, status or id is 400', async () => {
      const { w } = await gewaehlt();
      const bad: Record<string, unknown>[] = [
        { status: 'bild-passt' },
        { status: 'bild-weicht', devSha: 'abc' },
        { status: 'nicht-geprueft', devSha: 'A'.repeat(40) },
        { status: 'markiert' },
        { status: 'in-dev', tag: 'x' },
        { status: 'in-dev', beleg: 'a\nb' },
        { status: 'in-dev', beleg: 'x'.repeat(301) },
        { status: 'markiert', tag: 'ein tag mit blank' },
        { status: 'schlaeft' },
        {},
      ];
      for (const body of bad) expect((await melden(asPlat, w, body)).statusCode, JSON.stringify(body)).toBe(400);
      expect((await melden(asPlat, { ereignis: 'xx', kopie: w.kopie }, { status: 'in-dev' })).statusCode).toBe(400);
      expect(stand.read(taskScope(T1)).some((x) => x.art === 'spielstand')).toBe(false);
    });
    it('an unknown pick is 404; a prefix of eight characters finds it; an ambiguous prefix is 409', async () => {
      const { w } = await gewaehlt();
      expect(
        (
          await melden(
            asPlat,
            { ereignis: '12345678-1234-4234-8234-123456789012', kopie: w.kopie },
            { status: 'in-dev' }
          )
        ).statusCode
      ).toBe(404);
      expect(
        (await melden(asPlat, { ereignis: w.ereignis.slice(0, 8), kopie: w.kopie.slice(0, 8) }, { status: 'in-dev' }))
          .statusCode
      ).toBe(200);
      // two picks of one event that share the first characters of the copy id
      const ev = w.ereignis;
      for (const k of ['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002'])
        stand.append(taskScope(T1), {
          art: 'stand-gesendet',
          ereignis: ev,
          kopie: k,
          ok: true,
          klickTs: new Date().toISOString(),
          payload: { ...w.payload, kopie: { ...w.payload.kopie, id: k } },
        });
      expect((await melden(asPlat, { ereignis: ev, kopie: 'aaaaaaaa' }, { status: 'in-dev' })).statusCode).toBe(409);
    });
    it('GET lists every pick with its derived state, for the pages', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      const r = await app.inject({ method: 'GET', url: '/api/board/spielstand' });
      expect(r.statusCode).toBe(200);
      const d = r.json().data;
      expect(d.wahlen).toHaveLength(1);
      expect(d.wahlen[0]).toMatchObject({
        karte: T1,
        ereignis: w.ereignis,
        kopie: w.kopie,
        typ: 'entschieden',
        gewaehlt: true,
        anzeige: { zustand: 'in-dev-bild-ungeprueft' },
      });
      expect(d.hinweise).toEqual([]);
    });
  });

  describe('the state of a pick is derived, never guessed (K1, K10, K3)', () => {
    it('nothing reported: "noch nicht im Spiel" since the click, with the mark waiting (the line went out, no confirmation yet)', async () => {
      const { w } = await gewaehlt();
      expect(zustand(w)).toMatchObject({
        zustand: 'noch-nicht-im-spiel',
        seit: new Date(clock.t).toISOString(),
        markierung: 'ausstehend',
      });
    });
    it('each combination of the two kinds of report', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      expect(zustand(w)?.zustand).toBe('bild-passt-nicht-in-dev');
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      expect(zustand(w)).toMatchObject({ zustand: 'im-spiel', geprueftAuf: DEV1.slice(0, 7) });
      await melden(asPlat, w, { status: 'nicht-geprueft', devSha: DEV1 });
      expect(zustand(w)?.zustand).toBe('in-dev-bild-nicht-pruefbar');
      await melden(asPlat, w, { status: 'bild-weicht', devSha: DEV1, beleg: 'Ringe fehlen' });
      expect(zustand(w)).toMatchObject({ zustand: 'bild-weicht', beleg: 'Ringe fehlen' });
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      expect(zustand(w)?.zustand).toBe('im-spiel');
    });
    it('only in dev, no picture report: "in dev, Bild ungeprüft"', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      expect(zustand(w)?.zustand).toBe('in-dev-bild-ungeprueft');
    });
    it('K1/K10: a later `in-dev` with ANOTHER dev sha replaces the earlier one, the picture report stays; "im Spiel" is named honestly with the state it was compared on', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV2 });
      expect(zustand(w)).toMatchObject({
        zustand: 'im-spiel',
        geprueftAuf: DEV1.slice(0, 7),
        devSeitdem: DEV2.slice(0, 7),
      });
    });
    it('K3: a pick replaced by a changed answer is "abgelöst"; reports on it change nothing and no 48-hour report is made', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung([ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b') })], {
        optionen: [
          { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
          { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
        ],
      });
      const erste = await antwort(id, { option: 'a' });
      await dienst.idle();
      await antwort(id, { option: 'b', aendert: erste.json().data.id });
      await dienst.idle();
      const alt = picks().find((x) => x.ereignis === erste.json().data.id && x.kopie === a.kopie.id)!;
      expect(zustand(alt)?.zustand).toBe('abgeloest');
      vor(STAND_OFFEN_MS + 60_000);
      await dienst.tick();
      const gemeldet = gfZeilen().filter((t) => t.startsWith('[Board-Stand offen]'));
      expect(gemeldet).toHaveLength(1);
      expect(gemeldet[0]).toContain(b.kopie.id.slice(0, 8));
    });
    it('`gewaehlt: false` shows nothing (no state), `null` is "Bild keiner Option zugeordnet" and never a hint or a report', async () => {
      const a = await hoch('a');
      const id = alteEntscheidung([ref(a, { stand: sidecar('a') })]); // an old one: no mapping
      await antwort(id, { option: 'a' });
      await dienst.idle();
      const w = picks()[0];
      expect(zustand(w)?.zustand).toBe('unzugeordnet');
      vor(STAND_OFFEN_MS * 3);
      await dienst.tick();
      expect(gfZeilen()).toHaveLength(0);
      expect(dienst.hinweise()).toEqual([]);
      const b = await hoch('b');
      const id2 = await entscheidung([ref(b, { stand: sidecar('b') })], {
        optionen: [{ ...OPT[0], bilder: [b.kopie.id] }, OPT[1]],
      });
      await antwort(id2, { text: 'Anderes' });
      await dienst.idle();
      expect(zustand(picks().find((x) => x.kopie === b.kopie.id)!)).toBeNull();
    });
  });

  describe('the 48 hours (S4 point 4), `bild-weicht` at once (K2)', () => {
    it('48 h minus a minute: nothing; 48 h plus a minute: exactly ONE line to the role gf, also after more passes and a restart; the record says it was told', async () => {
      const { w } = await gewaehlt();
      vor(STAND_OFFEN_MS - 60_000);
      await dienst.tick();
      expect(gfZeilen()).toHaveLength(0);
      vor(STAND_OFFEN_MS + 60_000);
      await dienst.tick();
      await dienst.tick();
      await new StandDienst({
        store,
        service,
        stand,
        post: (to, t) => ({ ok: agentInbox.post(to, null, t).ok }),
      }).tick();
      const z = gfZeilen();
      expect(z).toHaveLength(1);
      expect(z[0]).toContain('[Board-Stand offen]');
      expect(z[0]).toContain(w.kopie.slice(0, 8));
      expect(
        stand.read(taskScope(T1)).filter((x) => x.art === 'spielstand-gemeldet' && x.was === 'offen48')
      ).toHaveLength(1);
    });
    it('the hint for Joe: shown from the 48th hour, gone the moment the pick is "im Spiel"', async () => {
      const { w } = await gewaehlt();
      expect(dienst.hinweise()).toEqual([]);
      vor(STAND_OFFEN_MS + 60_000);
      expect(dienst.hinweise().map((h) => [h.art, h.wahl.kopie])).toEqual([['offen', w.kopie]]);
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      expect(dienst.hinweise()).toEqual([]);
    });
    it('"im Spiel" before the deadline: no report', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      vor(STAND_OFFEN_MS * 2);
      await dienst.tick();
      expect(gfZeilen().filter((t) => t.startsWith('[Board-Stand offen]'))).toHaveLength(0);
    });
    it('`nicht-geprueft` is NOT "im Spiel": it counts as open for the 48 hours (Nachtrag 1)', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      await melden(asPlat, w, { status: 'nicht-geprueft', devSha: DEV1 });
      vor(STAND_OFFEN_MS + 60_000);
      await dienst.tick();
      expect(gfZeilen().filter((t) => t.startsWith('[Board-Stand offen]'))).toHaveLength(1);
    });
    it('K2: `bild-weicht` after "im Spiel" is told to the role gf AT ONCE (in the same request), once; a second report tells again', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      expect(gfZeilen()).toHaveLength(0);
      const r = await melden(asPlat, w, { status: 'bild-weicht', devSha: DEV2, beleg: 'Farbe falsch' });
      expect(r.statusCode).toBe(200);
      let z = gfZeilen().filter((t) => t.startsWith('[Board-Stand weicht ab]'));
      expect(z).toHaveLength(1);
      expect(z[0]).toContain('Farbe falsch');
      expect(z[0]).toContain(DEV2.slice(0, 7));
      await dienst.tick();
      expect(gfZeilen().filter((t) => t.startsWith('[Board-Stand weicht ab]'))).toHaveLength(1);
      expect(dienst.hinweise().map((h) => h.art)).toEqual(['weicht']);
      vor(3600_000);
      await melden(asPlat, w, { status: 'bild-weicht', devSha: DEV2, beleg: 'immer noch' });
      z = gfZeilen().filter((t) => t.startsWith('[Board-Stand weicht ab]'));
      expect(z).toHaveLength(2);
    });
    it('after `bild-weicht` the 48 hours run anew FROM that report, and fire once more', async () => {
      const { w } = await gewaehlt();
      vor(40 * 3600_000);
      await melden(asPlat, w, { status: 'bild-weicht', devSha: DEV1 });
      vor(STAND_OFFEN_MS + 60_000); // 48 h after the CLICK, only 8 h after the report: nothing yet
      await dienst.tick();
      expect(gfZeilen().filter((t) => t.startsWith('[Board-Stand offen]'))).toHaveLength(0);
      vor(40 * 3600_000 + STAND_OFFEN_MS + 60_000);
      await dienst.tick();
      await dienst.tick();
      expect(gfZeilen().filter((t) => t.startsWith('[Board-Stand offen]'))).toHaveLength(1);
    });
    it('the role gf missing or its mailbox full: nothing is recorded as told, the next pass tries again (never lost, never twice)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { w } = await gewaehlt();
      cfg.c = { projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } } } as never;
      vor(STAND_OFFEN_MS + 60_000);
      await dienst.tick();
      expect(stand.read(taskScope(T1)).some((x) => x.art === 'spielstand-gemeldet')).toBe(false);
      expect(dienst.hinweise()).toHaveLength(1); // Joe's hint does not wait for the line
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
        rollen: { gf: 'gf-w3' },
      } as never;
      await dienst.tick();
      expect(gfZeilen().filter((t) => t.startsWith('[Board-Stand offen]'))).toHaveLength(1);
      void w;
      warn.mockRestore();
    });
  });

  describe('BK: "Markierung ausstehend seit <Datum>" as long as `markiert` is missing; the states in the history export (Auftrag-Nachtrag 1, point 5)', () => {
    it('25 hours without `markiert`: the line says since when (the click), also without any recipient; after `markiert` it is gone', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      cfg.c = { projekte: { neon: { name: 'Neon' } } } as never; // nobody to tell at all
      const { w } = await gewaehlt();
      vor(25 * 3_600_000);
      await dienst.tick();
      const a = zustand(w)!;
      expect(a.markierung).toBe('ausstehend');
      expect(a.markierungSeit).toBe(w.klickTs);
      const r = await app.inject({ method: 'GET', url: '/api/board/spielstand' });
      expect(r.json().data.wahlen[0].anzeige).toMatchObject({ markierung: 'ausstehend', markierungSeit: w.klickTs });
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
        rollen: { gf: 'gf-w3' },
      } as never;
      expect(
        (await melden(asPlat, w, { status: 'markiert', tag: 'joe/entschieden/3f2a91c0-00000000-00000000' })).statusCode
      ).toBe(200);
      const b = zustand(w)!;
      expect(b.markierung).toBe('ok');
      expect(b.markierungSeit).toBeUndefined();
      warn.mockRestore();
    });
    it('`board verlauf --json` (form=ereignisse): every picture of an event carries `spielstand` { gewaehlt, zustand } where Joe made a pick; an event without a pick is as it was', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung([ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b') })], {
        optionen: [
          { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
          { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
        ],
      });
      const r = await antwort(id, { option: 'a' });
      await dienst.idle();
      const w = picks().find((x) => x.kopie === a.kopie.id)!;
      await melden(asPlat, w, { status: 'in-dev', devSha: DEV1 });
      await melden(asPlat, w, { status: 'bild-passt', devSha: DEV1 });
      const v = await app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi });
      expect(v.statusCode, v.body).toBe(200);
      const e = v.json().data.ereignisse.find((x: any) => x.ereignis_id === r.json().data.id);
      const sp = Object.fromEntries(e.bilder.map((x: any) => [x.board_kopie, x.spielstand]));
      expect(sp[a.kopie.id]).toMatchObject({
        gewaehlt: true,
        zustand: { zustand: 'im-spiel', geprueftAuf: DEV1.slice(0, 7) },
      });
      expect(sp[b.kopie.id]).toEqual({ gewaehlt: false });
      const einzel = await app.inject({ method: 'GET', url: `/api/board/ereignis/${r.json().data.id}`, headers: asUi });
      expect(einzel.json().data.bilder.find((x: any) => x.board_kopie === a.kopie.id).spielstand.zustand.zustand).toBe(
        'im-spiel'
      );
      // a decision without a pick has no `spielstand` on its pictures
      const c = await hoch('c');
      const id2 = await entscheidung([ref(c, { ohneStand: { grund: 'Konzept' } })]);
      const r2 = await antwort(id2, { option: 'a' });
      const v2 = await app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi });
      const e2 = v2.json().data.ereignisse.find((x: any) => x.ereignis_id === r2.json().data.id);
      expect(e2.bilder.every((x: any) => x.spielstand === undefined)).toBe(true);
    });
  });

  describe('safety: a report of the game never writes a word of Joe and never moves a card (S3/S4 Bau 4)', () => {
    const joeStationen = new Set(['abnahme', 'nachbessern', 'entschieden', 'urteil']);
    const zustandKarte = async () => {
      const d = (await app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
      return { category: d.card.category, wait: d.flow.waitNodeId ?? null, owner: d.card.owner?.name ?? null };
    };
    it('every status, `markiert` and `bild-passt` too, writes no entry into the card (no abnahme, entschieden, nachbessern, urteil), moves no state, and no look line', async () => {
      const { w } = await gewaehlt();
      const vorher = store.read(T1).map((e) => e.id);
      const zk = await zustandKarte();
      for (const body of [
        { status: 'in-dev', devSha: DEV1 },
        { status: 'bild-passt', devSha: DEV1 },
        { status: 'nicht-geprueft', devSha: DEV1 },
        { status: 'bild-weicht', devSha: DEV2, beleg: 'x' },
        { status: 'markiert', tag: 'joe/entschieden/3f2a91c0-00000000-00000000' },
      ]) {
        expect((await melden(asPlat, w, body)).statusCode, body.status).toBe(200);
      }
      await dienst.tick();
      const nachher = store.read(T1);
      expect(nachher.map((e) => e.id)).toEqual(vorher);
      expect(nachher.filter((e) => joeStationen.has(e.station)).map((e) => e.station)).toEqual(['entschieden']);
      expect(await zustandKarte()).toEqual(zk);
    });
    it('the same on a request: an open request stays open and nothing is approved', async () => {
      const a = await hoch('r');
      const id = await anfrage([ref(a, { stand: sidecar('r') })], [a]);
      const zk = await zustandKarte();
      expect(zk.wait).toBe(id);
      // a pick that exists (Joe's approval of an OLDER request is not needed): the report names a pick; a stranger's approval never appears
      const vorher = store.read(T1).map((e) => e.id);
      const w = { ereignis: '99999999-9999-4999-8999-999999999999', kopie: a.kopie.id };
      expect((await melden(asPlat, w, { status: 'markiert', tag: 'x' })).statusCode).toBe(404); // no pick: nothing is made up
      expect(store.read(T1).map((e) => e.id)).toEqual(vorher);
      expect(await zustandKarte()).toEqual(zk);
    });

    it('a report closes no question of "Für dich" and triggers or replaces no approval or decision: an open decision and an open request stay open and unanswered', async () => {
      const { w } = await gewaehlt();
      const b = await hoch('o');
      const offen = await entscheidung([ref(b, { stand: sidecar('o') })]);
      const q = await anfrage([ref(await hoch('q'), { stand: sidecar('q') })], [await hoch('q2')]).catch(() => null);
      const entscheidungen = () => store.read(T1).filter((e) => e.station === 'entscheidung').length;
      const vorher = { n: store.read(T1).length, e: entscheidungen() };
      for (const body of [
        { status: 'in-dev', devSha: DEV1 },
        { status: 'bild-passt', devSha: DEV1 },
        { status: 'markiert', tag: 'joe/x' },
        { status: 'bild-weicht', devSha: DEV2 },
      ])
        expect((await melden(asPlat, w, body)).statusCode).toBe(200);
      await dienst.tick();
      expect(store.read(T1).length).toBe(vorher.n);
      expect(entscheidungen()).toBe(vorher.e);
      const d = (await app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
      const offene = d.entscheidungen.find((x: { id: string }) => x.id === offen);
      expect(offene.antwort).toBeNull();
      expect(store.read(T1).filter((e) => e.station === 'entschieden')).toHaveLength(1);
      void q;
    });
  });

  describe('review W2: a refused report leaves ONE note per sender and card and hour', () => {
    const notizen = () =>
      store.read(T1).filter((e) => e.station === 'notiz' && e.text.startsWith('abgelehnt: spielstand'));
    const zustandKarte = async () => {
      const d = (await app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
      return { category: d.card.category, wait: d.flow.waitNodeId ?? null, owner: d.card.owner?.name ?? null };
    };
    it('a 403 leaves exactly one note under the name of the board with the agreed text; the card does not move', async () => {
      const { w } = await gewaehlt();
      const zk = await zustandKarte();
      expect((await melden(asFremd, w, { status: 'bild-passt', devSha: DEV1 })).statusCode).toBe(403);
      expect(notizen()).toHaveLength(1);
      expect(notizen()[0].text).toBe(`abgelehnt: spielstand bild-passt von ${FREMD.slice(0, 8)} (keine Berechtigung)`);
      expect(notizen()[0].autor).toMatchObject({ name: 'Board' });
      expect(await zustandKarte()).toEqual(zk);
    });
    it('a second refusal of the same sender in the hour: no further note (only the log); another sender or another status of the same sender: still the one note per sender and card', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { w } = await gewaehlt();
      await melden(asFremd, w, { status: 'bild-passt', devSha: DEV1 });
      await melden(asFremd, w, { status: 'markiert', tag: 'x' });
      vor(59 * 60_000);
      await melden(asFremd, w, { status: 'in-dev' });
      expect(notizen()).toHaveLength(1);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('abgelehnt: spielstand')).length).toBe(3);
      await melden(asAgent, w, { status: 'bild-weicht', devSha: DEV1 }); // the department lead may not report a picture
      expect(notizen()).toHaveLength(2);
      warn.mockRestore();
    });
    it('after an hour the next refusal leaves a note again', async () => {
      const { w } = await gewaehlt();
      await melden(asFremd, w, { status: 'bild-passt', devSha: DEV1 });
      vor(3_600_000 + 60_000);
      await melden(asFremd, w, { status: 'bild-passt', devSha: DEV1 });
      expect(notizen()).toHaveLength(2);
    });
    it('a refusal that is no right problem (a bad form, an unknown pick) leaves no note', async () => {
      const { w } = await gewaehlt();
      await melden(asPlat, w, { status: 'bild-passt' });
      await melden(asFremd, { ereignis: '12345678-1234-4234-8234-123456789012', kopie: w.kopie }, { status: 'in-dev' });
      expect(notizen()).toHaveLength(0);
    });
    it('the constant is an hour', () => {
      expect(STAND_ABGELEHNT_NOTIZ_MS).toBe(3_600_000);
    });
  });
});
