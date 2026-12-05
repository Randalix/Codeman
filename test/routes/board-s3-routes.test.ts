/**
 * @fileoverview S3 (Stand-Sperren, plan S3/S4 + Nachträge 1-4), the click path on cards: Joe's `entschieden` and `abnahme` mark each picture WITH a state with one mailbox
 * line `[Board-Stand] {json}` to the lead of the department `plattform` (resolved at every use, also a session that is gone), `gewaehlt` true / false / null (W1, K15,
 * ohneOption), the hash of the stored copy, "geändert" with `ersetzt`, never twice for one pick, never a refused or delayed click, and a record (`stand-gesendet`) when
 * nothing could be sent. Fake clock, fake board.json; no git, no real waiting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
import {
  STAND_BK_MS,
  STAND_DATEI_WARN_ZEILEN,
  STAND_OFFEN_MS,
  STAND_WIEDERHOLUNG_MS,
  STAND_WIEDERHOLUNG_SPAET_MS,
  wahlenVon,
} from '../../src/board/board-stand-meldung.js';
import { taskScope, type StandStore } from '../../src/board/board-stand-store.js';
import { StandDienst } from '../../src/web/routes/board-stand-dienst.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const PLAT = 'bbbbbbbb-2222-4222-8222-222222222222';
const GF = 'cccccccc-3333-4333-8333-333333333333';
const BK = 'dddddddd-4444-4444-8444-444444444444';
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
      projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
      rollen: { gf: 'gf-w3', bk: 'bk-w1' },
    } as never;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock.t);
    dir = mkdtempSync(join(tmpdir(), 'board-s3-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: AGENT });
    sitzungen([AGENT, 'welt-w2'], [PLAT, 'plattform-w1'], [GF, 'gf-w3'], [BK, 'bk-w1']);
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

  describe('entschieden', () => {
    it('one picture with a sidecar state: ONE line to the lead plattform, valid one-line JSON with exactly the agreed fields; the hash is that of the stored copy', async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      const r = await antwort(id, { option: 'a' });
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      const z = zeilen();
      expect(z).toHaveLength(1);
      expect(z[0]).not.toContain('\n');
      const p = payloads()[0];
      expect(Object.keys(p)).toEqual([
        'karte',
        'ereignis',
        'typ',
        'kopie',
        'sha',
        'repo',
        'branch',
        'sidecar',
        'wahl',
        'gewaehlt',
      ]);
      expect(p.branch).toBe('feat/x');
      expect(p.karte).toBe(T1);
      expect(p.ereignis).toBe(r.json().data.id);
      expect(p.typ).toBe('entschieden');
      expect(p.kopie.id).toBe(a.kopie.id);
      expect(p.kopie.sha256).toBe(sha('a'));
      expect(p.kopie.pfad).toBe(store.anhangPath(T1, a.kopie.id));
      expect(p.sha).toBe(H40('a'));
      expect(p.repo).toBe('neon');
      expect(p.sidecar).toMatchObject({
        sha: H40('a'),
        quelle: 'sidecar',
        extra: { werkzeug: 'capture.sh', dev_boot: 'z1' },
      });
      expect(p.wahl).toBe('a');
      expect(p.gewaehlt).toBe(true);
      expect(p.ersetzt).toBeUndefined();
    });
    it('a state from git (--sha) has `sidecar: null`; the line still carries sha and repo', async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: gitStand() })]);
      await antwort(id, { option: 'a' });
      await dienst.idle();
      expect(payloads()[0]).toMatchObject({ sha: H40('b'), repo: 'neon', sidecar: null });
      expect(payloads()[0].quelle).toBeUndefined();
    });
    it('two pictures with two states: two lines; `gewaehlt` is true for the option Joe took and false for the other (W1)', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung(
        [ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b', { sha: H40('c') }) })],
        {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
            { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
          ],
        }
      );
      await antwort(id, { option: 'b' });
      await dienst.idle();
      const p = payloads();
      expect(p).toHaveLength(2);
      const byKopie = Object.fromEntries(p.map((x) => [x.kopie.id, x]));
      expect(byKopie[a.kopie.id].gewaehlt).toBe(false);
      expect(byKopie[b.kopie.id].gewaehlt).toBe(true);
      expect(byKopie[b.kopie.id].sha).toBe(H40('c'));
      expect(byKopie[a.kopie.id].wahl).toBe('b');
    });
    it('K15: Joe takes "Anderes": every picture is `gewaehlt: false`, no pick can ever be repeated', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung([ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b') })], {
        optionen: [
          { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
          { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
        ],
      });
      await antwort(id, { text: 'Ganz anders' });
      await dienst.idle();
      expect(payloads().map((x) => x.gewaehlt)).toEqual([false, false]);
      expect(payloads()[0].wahl).toBeNull();
    });
    it('a picture the agent put under "no option" (ohneOption) is `gewaehlt: false`, not null', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung([ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
        ohneOption: [b.kopie.id],
      });
      await antwort(id, { option: 'a' });
      await dienst.idle();
      const by = Object.fromEntries(payloads().map((x) => [x.kopie.id, x.gewaehlt]));
      expect(by[a.kopie.id]).toBe(true);
      expect(by[b.kopie.id]).toBe(false);
    });
    it('an OLD decision without a mapping (from before BK F1): `gewaehlt: null`: the line goes out to list it, the board does not guess', async () => {
      const a = await hoch('a');
      const id = alteEntscheidung([ref(a, { stand: sidecar('a') })]);
      await antwort(id, { option: 'a' });
      await dienst.idle();
      expect(payloads()[0].gewaehlt).toBeNull();
    });
    it('a picture without a state makes no line (a case for the list of checks); a picture "without code" neither', async () => {
      schalter.an = false;
      const a = await hoch('a');
      const b = await hoch('b');
      const c = await hoch('c');
      const id = await entscheidung(
        [ref(a), ref(b, { ohneStand: { grund: 'Konzept' } }), ref(c, { stand: sidecar('c') })],
        {
          optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id, b.kopie.id, c.kopie.id] }, OPT[1]],
        }
      );
      await antwort(id, { option: 'a' });
      await dienst.idle();
      expect(payloads().map((x) => x.kopie.id)).toEqual([c.kopie.id]);
    });
    it('a decision with no picture, and an agent entry with a picture and a state: no line', async () => {
      const id = await entscheidung([]);
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(200);
      const a = await hoch('a');
      const r = await app.inject({
        method: 'POST',
        url: '/api/board/3f2a/eintrag',
        headers: asAgent,
        payload: { station: 'beleg', text: 'fertig', refs: [ref(a, { stand: sidecar('a') })] },
      });
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
      expect(picks()).toHaveLength(0);
    });
    it('"geändert": a NEW line with the new event and `ersetzt` = the earlier event; the earlier pick stays in the record, and is over (K3)', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung(
        [ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b', { sha: H40('c') }) })],
        {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
            { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
          ],
        }
      );
      const erste = await antwort(id, { option: 'a' });
      await dienst.idle();
      const zweite = await antwort(id, { option: 'b', aendert: erste.json().data.id });
      expect(zweite.statusCode, zweite.body).toBe(200);
      await dienst.idle();
      const p = payloads();
      expect(p).toHaveLength(4);
      const neu = p.filter((x) => x.ereignis === zweite.json().data.id);
      expect(neu).toHaveLength(2);
      for (const x of neu) expect(x.ersetzt).toBe(erste.json().data.id);
      expect(neu.find((x) => x.kopie.id === b.kopie.id)!.gewaehlt).toBe(true);
      expect(p.filter((x) => x.ereignis === erste.json().data.id).every((x) => x.ersetzt === undefined)).toBe(true);
      const alt = dienst
        .wahlenMitZustand(taskScope(T1))
        .find((x) => x.wahl.ereignis === erste.json().data.id && x.wahl.kopie === a.kopie.id)!;
      expect(alt.anzeige?.zustand).toBe('abgeloest');
    });
    it('a second call for the same event, or reading it again, sends nothing more', async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      const r = await antwort(id, { option: 'a' });
      await dienst.idle();
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(409);
      await dienst.klick({
        scope: 'task',
        karte: T1,
        projekt: 'neon',
        ereignis: r.json().data.id,
        typ: 'entschieden',
        klickTs: new Date().toISOString(),
        wahl: 'a',
        bilder: [{ kopie: a.kopie.id, stand: sidecar('a') as never, gewaehlt: true }],
      });
      await dienst.idle();
      expect(zeilen()).toHaveLength(1);
      expect(stand.read(taskScope(T1)).filter((z) => z.art === 'stand-gesendet')).toHaveLength(1);
    });
  });

  describe('abnahme', () => {
    it('Joe approves the request as a whole: every picture with a state gets a line, `gewaehlt: true`, `typ: abnahme`, no `wahl`', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await anfrage(
        [ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b', { sha: H40('d') }) })],
        [a, b]
      );
      const r = await abnehmen(id);
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      const p = payloads();
      expect(p).toHaveLength(2);
      for (const x of p) {
        expect(x.typ).toBe('abnahme');
        expect(x.gewaehlt).toBe(true);
        expect(x.wahl).toBeUndefined();
        expect(x.ereignis).toBe(r.json().data.id);
        expect(x.karte).toBe(T1);
      }
      expect(p.map((x) => x.sha).sort()).toEqual([H40('a'), H40('d')]);
    });
    it('a rework (`nachbessern`) is no choice and makes no line', async () => {
      const a = await hoch('a');
      const id = await anfrage([ref(a, { stand: sidecar('a') })], [a]);
      const r = await app.inject({
        method: 'POST',
        url: '/api/board/3f2a/klick',
        headers: asUi,
        payload: { art: 'nachbessern', anfrage: id, text: 'nochmal', ort: 'Board' },
      });
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
    });
    it('a request without a state on its picture (old, the switch off) is approved all the same and makes no line', async () => {
      schalter.an = false;
      const a = await hoch('a');
      const id = await anfrage([ref(a)], [a]);
      expect((await abnehmen(id)).statusCode).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
    });
  });

  describe('nobody to tell, a mailbox that refuses, a click that must not fail', () => {
    const wahlMitBild = async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      return { a, id };
    };
    it('nothing entered for plattform: the click works, a warning is logged, the pick is recorded with the reason (`ok: false`), no mail', async () => {
      cfg.c = { projekte: { neon: { name: 'Neon' } }, rollen: { gf: 'gf-w3' } } as never;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { id } = await wahlMitBild();
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
      const g = picks()[0].ersteSendung;
      expect(g.ok).toBe(false);
      expect(g.grund).toMatch(/kein Empfänger/);
      expect(picks()[0].payload.gewaehlt).toBe(true);
      expect(warn.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/Stand-Meldung/);
      warn.mockRestore();
    });
    it('a name that matches no session: no address, same record', async () => {
      cfg.c = { projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'gibt-es-nicht' } } } } as never;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { id } = await wahlMitBild();
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(200);
      await dienst.idle();
      expect(picks()[0].ersteSendung.ok).toBe(false);
      warn.mockRestore();
    });
    it('K8: a full id of a session that is gone is posted to all the same; the line is in its mailbox and the archive hears the post', async () => {
      const WEG = '99999999-9999-4999-8999-999999999999';
      cfg.c = { projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: WEG } } } } as never;
      const archiv: string[] = [];
      agentInbox.onPost((e) => archiv.push(e.text));
      const { id } = await wahlMitBild();
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(200);
      await dienst.idle();
      expect(zeilen(WEG)).toHaveLength(1);
      expect(archiv.filter((t) => t.startsWith('[Board-Stand] '))).toHaveLength(1);
      expect(picks()[0].ersteSendung).toMatchObject({ ok: true, an: WEG });
    });
    it('a full mailbox: the click works, the pick is recorded with the reason (`ok: false`)', async () => {
      for (let i = 0; i < 200; i++) agentInbox.post(PLAT, null, `voll ${i}`);
      const { id } = await wahlMitBild();
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(200);
      await dienst.idle();
      expect(picks()[0].ersteSendung.ok).toBe(false);
      expect(picks()[0].ersteSendung.grund).toMatch(/Postfach/);
    });
    it('the record cannot be written (the folder is a file): the click still gets its 200, nothing is thrown, nothing is lost for the click itself', async () => {
      writeFileSync(join(dir, 'stand'), 'kein Ordner');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { id } = await wahlMitBild();
      const r = await antwort(id, { option: 'a' });
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      expect(store.read(T1).some((e) => e.station === 'entschieden')).toBe(true);
      warn.mockRestore();
    });
    it('a copy that cannot be read (file gone): no line with an empty hash; the pick is recorded with the reason', async () => {
      const { a, id } = await wahlMitBild();
      rmSync(store.anhangPath(T1, a.kopie.id), { force: true });
      expect((await antwort(id, { option: 'a' })).statusCode).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
      expect(picks()[0].ersteSendung).toMatchObject({ ok: false, grund: expect.stringMatching(/sha256/) });
    });
    it('K9: the lead is resolved at every click: after board.json names another session the next click goes to the new one', async () => {
      const NEU = 'eeeeeeee-5555-4555-8555-555555555555';
      sitzungen([NEU, 'plattform-neu']);
      const a = await hoch('a');
      const b = await hoch('b');
      const id1 = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      await antwort(id1, { option: 'a' });
      await dienst.idle();
      cfg.c = { projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-neu' } } } } as never;
      const id2 = await entscheidung([ref(b, { stand: sidecar('b') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [b.kopie.id] }, OPT[1]],
      });
      await antwort(id2, { option: 'a' });
      await dienst.idle();
      expect(zeilen(PLAT)).toHaveLength(1);
      expect(zeilen(NEU)).toHaveLength(1);
    });
  });

  it('no git runs in the click path: the click answers while the line is still being made (nothing awaited)', async () => {
    const a = await hoch('a');
    const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
      optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
    });
    mkdirSync(join(dir, 'x'), { recursive: true });
    const r = await antwort(id, { option: 'a' });
    expect(r.statusCode).toBe(200);
    // The answer is there; the line follows (the test waits for it explicitly).
    await dienst.idle();
    expect(zeilen()).toHaveLength(1);
  });

  describe('W2: at least once, confirmed (the timer, a fake clock)', () => {
    const vor = (ms: number) => vi.setSystemTime(Date.parse('2026-12-04T10:00:00Z') + ms);
    const bk = () =>
      agentInbox
        .read(BK, { receiver: false })
        .messages.map((m) => m.text)
        .filter((t) => t.startsWith('[Board-Stand Markierung fehlt]'));
    const bestaetigen = (w: { ereignis: string; kopie: string }) =>
      stand.append(taskScope(T1), {
        art: 'spielstand',
        ereignis: w.ereignis,
        kopie: w.kopie,
        status: 'markiert',
        tag: 'joe/entschieden/3f2a91c0-00000000-00000000',
        autor: { session: PLAT, name: 'plattform-w1' },
      });
    /** One click on a picture Joe chose; returns the pick. */
    const gewaehlt = async (n = 'a') => {
      const a = await hoch(n);
      const id = await entscheidung([ref(a, { stand: sidecar(n) })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      await antwort(id, { option: 'a' });
      await dienst.idle();
      return { a, w: picks().find((x) => x.kopie === a.kopie.id)! };
    };

    it('without `markiert` the line is sent again after 30 minutes (not after 29), each send is recorded', async () => {
      await gewaehlt();
      expect(zeilen()).toHaveLength(1);
      vor(STAND_WIEDERHOLUNG_MS - 60_000);
      await dienst.tick();
      expect(zeilen()).toHaveLength(1);
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect(zeilen()).toHaveLength(2);
      expect(payloads()[1]).toEqual(payloads()[0]);
      expect(picks()[0].versendet).toBe(2);
      // and again 30 minutes after the second send, not before
      vor(STAND_WIEDERHOLUNG_MS + 60_000);
      await dienst.tick();
      expect(zeilen()).toHaveLength(2);
      vor(2 * STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect(zeilen()).toHaveLength(3);
    });
    it('after `markiert` nothing is sent again, and no line goes to the role bk', async () => {
      const { w } = await gewaehlt();
      bestaetigen(w);
      vor(STAND_BK_MS + 3_600_000);
      await dienst.tick();
      expect(zeilen()).toHaveLength(1);
      expect(bk()).toHaveLength(0);
    });
    it('a restart between two sends: no double inside the 30 minutes, no gap after them (the record is the memory)', async () => {
      await gewaehlt();
      vor(STAND_WIEDERHOLUNG_MS - 60_000);
      const neu = new StandDienst({
        store,
        service,
        stand,
        post: (to, text) => {
          const r = agentInbox.post(to, null, text);
          return { ok: r.ok };
        },
      });
      await neu.tick();
      expect(zeilen()).toHaveLength(1);
      vor(STAND_WIEDERHOLUNG_MS + 1000);
      await neu.tick();
      expect(zeilen()).toHaveLength(2);
      await neu.tick();
      expect(zeilen()).toHaveLength(2);
    });
    it('after 24 hours without `markiert` exactly ONE line to the role bk, also after a restart and many passes', async () => {
      await gewaehlt();
      vor(STAND_BK_MS - 60_000);
      await dienst.tick();
      expect(bk()).toHaveLength(0);
      vor(STAND_BK_MS + 60_000);
      await dienst.tick();
      await dienst.tick();
      expect(bk()).toHaveLength(1);
      expect(bk()[0]).toContain(picks()[0].kopie.slice(0, 8));
      vor(STAND_BK_MS + 5 * STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      await new StandDienst({
        store,
        service,
        stand,
        post: (to, t) => ({ ok: agentInbox.post(to, null, t).ok }),
      }).tick();
      expect(bk()).toHaveLength(1);
      expect(
        stand.read(taskScope(T1)).filter((z) => z.art === 'spielstand-gemeldet' && z.was === 'markierung24')
      ).toHaveLength(1);
    });
    it('`false` and `null` go out ONCE and are never repeated, never reported to bk', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id = await entscheidung([ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b') })], {
        optionen: [
          { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
          { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
        ],
      });
      await antwort(id, { option: 'a' });
      const c = await hoch('c');
      const id2 = alteEntscheidung([ref(c, { stand: sidecar('c') })]);
      await antwort(id2, { option: 'a' });
      await dienst.idle();
      expect(zeilen()).toHaveLength(3);
      vor(STAND_BK_MS * 3);
      await dienst.tick();
      const nachher = payloads();
      // only the chosen picture (true) was repeated
      expect(nachher.filter((x) => x.gewaehlt === false)).toHaveLength(1);
      expect(nachher.filter((x) => x.gewaehlt === null)).toHaveLength(1);
      expect(bk()).toHaveLength(1);
      expect(bk()[0]).toContain(a.kopie.id.slice(0, 8));
    });
    it('K9: the lead changes between two sends: the repeat goes to the NEW one (resolved again every time)', async () => {
      const NEU = 'eeeeeeee-5555-4555-8555-555555555555';
      sitzungen([NEU, 'plattform-neu']);
      await gewaehlt();
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-neu' } } },
        rollen: { gf: 'gf-w3', bk: 'bk-w1' },
      } as never;
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect(zeilen(PLAT)).toHaveLength(1);
      expect(zeilen(NEU)).toHaveLength(1);
    });
    it('a mailbox that was full at the click: the timer sends it later (a refused post is recorded and repeated)', async () => {
      for (let i = 0; i < 200; i++) agentInbox.post(PLAT, null, `voll ${i}`);
      await gewaehlt();
      expect(zeilen()).toHaveLength(0);
      expect(picks()[0].versendet).toBe(0);
      agentInbox.resetForTests();
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect(zeilen()).toHaveLength(1);
      expect(picks()[0].versendet).toBe(1);
    });
    it('without an address nothing is repeated and nothing is recorded; once an address is there the repeat goes out', async () => {
      cfg.c = { projekte: { neon: { name: 'Neon' } }, rollen: { gf: 'gf-w3', bk: 'bk-w1' } } as never;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await gewaehlt();
      const vorher = stand.read(taskScope(T1)).length;
      vor(STAND_WIEDERHOLUNG_MS * 2);
      await dienst.tick();
      expect(stand.read(taskScope(T1)).length).toBe(vorher);
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
        rollen: { gf: 'gf-w3', bk: 'bk-w1' },
      } as never;
      await dienst.tick();
      expect(zeilen()).toHaveLength(1);
      warn.mockRestore();
    });
    it('the role bk missing: nothing is recorded as told, the next pass tries again (a warning in the log)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      cfg.c = { projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } } } as never;
      await gewaehlt();
      vor(STAND_BK_MS + 60_000);
      await dienst.tick();
      expect(bk()).toHaveLength(0);
      expect(stand.read(taskScope(T1)).some((z) => z.art === 'spielstand-gemeldet')).toBe(false);
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
        rollen: { bk: 'bk-w1' },
      } as never;
      await dienst.tick();
      expect(bk()).toHaveLength(1);
      warn.mockRestore();
    });
    it('a pick that was replaced (changed) is not repeated and not reported (K3)', async () => {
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
      vor(STAND_BK_MS * 2);
      await dienst.tick();
      const alt = payloads().filter((x) => x.ereignis === erste.json().data.id);
      expect(alt).toHaveLength(2); // the two first sends, no repeat
      expect(bk()).toHaveLength(1); // only the new choice
      expect(bk()[0]).toContain(b.kopie.id.slice(0, 8));
    });
    it('the timer is one `setInterval` and is cleared when the server closes', async () => {
      vi.useRealTimers();
      const spy = vi.spyOn(globalThis, 'setInterval');
      const clear = vi.spyOn(globalThis, 'clearInterval');
      const d = new StandDienst({ store, service, stand, post: () => ({ ok: true }) });
      d.start();
      d.start();
      const mine = spy.mock.calls.filter((c) => c[1] === 15 * 60_000);
      expect(mine).toHaveLength(1);
      d.stop();
      expect(clear).toHaveBeenCalled();
      spy.mockRestore();
      clear.mockRestore();
      vi.useFakeTimers({ toFake: ['Date'] });
    });
    it("the periods are the order's: 30 minutes, 24 hours, 48 hours", () => {
      expect(STAND_WIEDERHOLUNG_MS).toBe(30 * 60_000);
      expect(STAND_BK_MS).toBe(24 * 3_600_000);
      expect(STAND_OFFEN_MS).toBe(48 * 3_600_000);
    });
  });

  describe('Auftrag-Nachtrag 1: after 24 hours every 6 hours, without an end; the big file; the restart', () => {
    const vor = (ms: number) => vi.setSystemTime(Date.parse('2026-12-04T10:00:00Z') + ms);
    const H = 3_600_000;
    const neuerDienst = () =>
      new StandDienst({ store, service, stand, post: (to, t) => ({ ok: agentInbox.post(to, null, t).ok }) });
    const gewaehlt = async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      await antwort(id, { option: 'a' });
      await dienst.idle();
      return picks()[0];
    };
    const bkZeilen = (t: string) =>
      agentInbox
        .read(BK, { receiver: false })
        .messages.map((m) => m.text)
        .filter((x) => x.startsWith(t));

    it('under 24 hours every 30 minutes; from the 24th hour on every 6 hours, and it never ends (a week later it still repeats), the mark missing', async () => {
      await gewaehlt();
      let n = 1;
      for (let t = STAND_WIEDERHOLUNG_MS; t < 24 * H; t += STAND_WIEDERHOLUNG_MS) {
        vor(t);
        await dienst.tick();
        n++;
      }
      expect(zeilen()).toHaveLength(n);
      const bis24 = n;
      // after the boundary: nothing before 6 hours have passed since the last send
      vor(24 * H + 10 * 60_000);
      await dienst.tick();
      expect(zeilen()).toHaveLength(bis24);
      const letzte = Date.parse(picks()[0].letzteSendung.ts) - Date.parse('2026-12-04T10:00:00Z');
      vor(letzte + STAND_WIEDERHOLUNG_SPAET_MS - 60_000);
      await dienst.tick();
      expect(zeilen()).toHaveLength(bis24);
      let m = bis24;
      for (let k = 1; k <= 28; k++) {
        vor(letzte + k * STAND_WIEDERHOLUNG_SPAET_MS);
        await dienst.tick();
        m++;
        expect(zeilen(), `repeat ${k}`).toHaveLength(m);
      }
      // seven days on, still not ended
      expect(letzte + 28 * STAND_WIEDERHOLUNG_SPAET_MS).toBeGreaterThan(7 * 24 * H);
    });
    it('the one line to the role bk after 24 hours stays ONE line while the 6-hour repeats go on', async () => {
      await gewaehlt();
      for (let t = 1; t <= 6; t++) {
        vor(24 * H + t * STAND_WIEDERHOLUNG_SPAET_MS);
        await dienst.tick();
      }
      expect(bkZeilen('[Board-Stand Markierung fehlt]')).toHaveLength(1);
    });
    it('restart across the 24-hour boundary with a fake clock: no double, no gap; the state is rebuilt from the store', async () => {
      await gewaehlt();
      // run until 23:30 with the first service
      for (let t = STAND_WIEDERHOLUNG_MS; t <= 23 * H + 30 * 60_000; t += STAND_WIEDERHOLUNG_MS) {
        vor(t);
        await dienst.tick();
      }
      const vorher = zeilen().length;
      dienst.stop();
      const neu = neuerDienst(); // the restart: nothing in memory, only the files
      vor(23 * H + 40 * 60_000);
      await neu.tick();
      expect(zeilen()).toHaveLength(vorher); // no double inside the interval
      vor(24 * H + 5 * 60_000);
      await neu.tick();
      expect(zeilen()).toHaveLength(vorher); // the late interval (6 h) started with the last send: nothing owed yet
      expect(bkZeilen('[Board-Stand Markierung fehlt]')).toHaveLength(1);
      const letzte = Date.parse(picks()[0].letzteSendung.ts) - Date.parse('2026-12-04T10:00:00Z');
      vor(letzte + STAND_WIEDERHOLUNG_SPAET_MS - 60_000);
      await neu.tick();
      expect(zeilen()).toHaveLength(vorher);
      vor(letzte + STAND_WIEDERHOLUNG_SPAET_MS + 60_000); // no gap: the next send is on time
      await neu.tick();
      await neu.tick();
      expect(zeilen()).toHaveLength(vorher + 1);
      await neuerDienst().tick();
      expect(bkZeilen('[Board-Stand Markierung fehlt]')).toHaveLength(1);
    });
    it('a state file with STAND_DATEI_WARN_ZEILEN lines: a log warning and ONE line to the role bk (recorded as `stand-warnung`); writing and repeating go on', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const w = await gewaehlt();
      const n0 = stand.read(taskScope(T1)).length;
      for (let i = 0; i < STAND_DATEI_WARN_ZEILEN - n0 - 1; i++)
        stand.append(taskScope(T1), {
          art: 'spielstand-gemeldet',
          ereignis: w.ereignis,
          kopie: w.kopie,
          was: 'offen48',
          basis: `fuell${i}`,
        });
      await dienst.tick();
      expect(bkZeilen('[Board-Stand Datei groß]')).toHaveLength(0);
      stand.append(taskScope(T1), {
        art: 'spielstand-gemeldet',
        ereignis: w.ereignis,
        kopie: w.kopie,
        was: 'offen48',
        basis: 'fuell-letzte',
      });
      await dienst.tick();
      await dienst.tick();
      expect(bkZeilen('[Board-Stand Datei groß]')).toHaveLength(1);
      expect(stand.read(taskScope(T1)).filter((z) => z.art === 'stand-warnung')).toHaveLength(1);
      expect(warn.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/Warnschwelle/);
      // it goes on: a repeat is still sent and written
      const vorher = zeilen().length;
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect(zeilen()).toHaveLength(vorher + 1);
      await neuerDienst().tick();
      expect(bkZeilen('[Board-Stand Datei groß]')).toHaveLength(1);
      warn.mockRestore();
    });
    it('the role bk missing when the file is big: told at a later pass, never lost', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const w = await gewaehlt();
      cfg.c = { projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } } } as never;
      const n0 = stand.read(taskScope(T1)).length;
      for (let i = 0; i < STAND_DATEI_WARN_ZEILEN - n0; i++)
        stand.append(taskScope(T1), {
          art: 'spielstand-gemeldet',
          ereignis: w.ereignis,
          kopie: w.kopie,
          was: 'offen48',
          basis: `fuell${i}`,
        });
      await dienst.tick();
      expect(stand.read(taskScope(T1)).some((z) => z.art === 'stand-warnung')).toBe(false);
      cfg.c = {
        projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
        rollen: { bk: 'bk-w1' },
      } as never;
      await dienst.tick();
      expect(bkZeilen('[Board-Stand Datei groß]')).toHaveLength(1);
      warn.mockRestore();
    });
    it('a card that is marked deleted (and a project that moved) leaves its state file where it is; the timer still reads it', async () => {
      const w = await gewaehlt();
      const datei = join(dir, 'stand', `task-${T1}.jsonl`);
      expect(existsSync(datei)).toBe(true);
      try {
        store.append({
          task: T1,
          station: 'geloescht',
          text: 'doppelt',
          autor: null,
          geloescht: { grund: 'doppelt' },
        } as never);
      } catch {
        /* a card without its own head cannot be marked here; the file is checked all the same */
      }
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect(existsSync(datei)).toBe(true);
      expect(stand.read(taskScope(T1)).length).toBeGreaterThan(1);
      expect(wahlenVon(stand.read(taskScope(T1)))[0].ereignis).toBe(w.ereignis);
      expect(readdirSync(join(dir, 'stand'))).toContain(`task-${T1}.jsonl`);
    });
  });

  describe("review W1: only Joe's own click in the browser marks; an API click gets the note `ueber-api` and nothing else", () => {
    const asApi = { 'user-agent': 'curl/8' };
    const antwortApi = (id: string, body: Record<string, unknown>) =>
      app.inject({ method: 'POST', url: `/api/board/entscheidung/${id}/antwort`, headers: asApi, payload: body });
    const vermerke = () => stand.read(taskScope(T1)).filter((z) => z.art === 'stand-vermerk');

    it('a browser click marks (the line is there); the same decision answered over the API makes no line, no record of a send, only the note; the click works as before', async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      const r = await antwortApi(id, { option: 'a' });
      expect(r.statusCode, r.body).toBe(200);
      expect(r.json().data.quelle).toBe('api');
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
      expect(stand.read(taskScope(T1)).filter((z) => z.art === 'stand-gesendet')).toHaveLength(0);
      expect(vermerke()).toHaveLength(1);
      expect(vermerke()[0]).toMatchObject({ ereignis: r.json().data.id, ok: false, grund: 'ueber-api' });
      expect(store.read(T1).some((e) => e.station === 'entschieden' && e.id === r.json().data.id)).toBe(true);
    });
    it('no timer, no repeat, no game, no report for it, much later', async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      await antwortApi(id, { option: 'a' });
      await dienst.idle();
      vi.setSystemTime(Date.parse('2026-12-04T10:00:00Z') + 10 * 24 * 3_600_000);
      await dienst.tick();
      expect(zeilen()).toHaveLength(0);
      expect(agentInbox.read(BK, { receiver: false }).messages).toHaveLength(0);
      expect(agentInbox.read(GF, { receiver: false }).messages).toHaveLength(0);
      expect(picks()).toHaveLength(0);
      expect(dienst.hinweise()).toEqual([]);
      expect(vermerke()).toHaveLength(1);
    });
    it('the history export names it: `stand_meldung` { ok: false, grund: "ueber-api" } at the event; a browser click has none', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const id1 = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      const api = await antwortApi(id1, { option: 'a' });
      const id2 = await entscheidung([ref(b, { stand: sidecar('b') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [b.kopie.id] }, OPT[1]],
      });
      const ui = await antwort(id2, { option: 'a' });
      await dienst.idle();
      const v = await app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi });
      const es = v.json().data.ereignisse as { ereignis_id: string; stand_meldung?: unknown }[];
      expect(es.find((e) => e.ereignis_id === api.json().data.id)!.stand_meldung).toEqual({
        ok: false,
        grund: 'ueber-api',
      });
      expect(es.find((e) => e.ereignis_id === ui.json().data.id)!.stand_meldung).toBeUndefined();
    });
    it('an approval over the API: no line, the note; a click without pictures with a state leaves no note', async () => {
      const a = await hoch('a');
      const id = await anfrage([ref(a, { stand: sidecar('a') })], [a]);
      store.append({
        task: T1,
        station: 'urteil',
        text: 'p1',
        ref: id,
        urteil: { punkt: 'p1', wert: 'ok' },
        klick: { quelle: 'browser-ui' },
      } as never);
      const r = await app.inject({
        method: 'POST',
        url: '/api/board/3f2a/klick',
        headers: asApi,
        payload: { art: 'abnahme', anfrage: id, ort: 'Board' },
      });
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
      expect(vermerke()).toHaveLength(1);
    });
    it('a click over the API on a decision without any picture makes no note (nothing to mark)', async () => {
      const id = await entscheidung([]);
      expect((await antwortApi(id, { option: 'a' })).statusCode).toBe(200);
      await dienst.idle();
      expect(vermerke()).toHaveLength(0);
    });
    it("a header of another origin does not count as Joe's click either", async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      const r = await app.inject({
        method: 'POST',
        url: `/api/board/entscheidung/${id}/antwort`,
        headers: { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'cross-site' },
        payload: { option: 'a' },
      });
      expect(r.statusCode, r.body).toBe(200);
      await dienst.idle();
      expect(zeilen()).toHaveLength(0);
      expect(vermerke()).toHaveLength(1);
    });
  });

  describe('platform 2764b8c6: `branch` on top, a line over 16 KiB, nothing else cut', () => {
    const grosseExtra = () =>
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`dev_log_${i}`, 'x'.repeat(900)]));
    const wahlMit = async (stand: Record<string, unknown>, n = 'a') => {
      const a = await hoch(n);
      const id = await entscheidung([ref(a, { stand })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      await antwort(id, { option: 'a' });
      await dienst.idle();
      return a;
    };
    it("branch: a sidecar's branch; a state from git: the branch the agent's git gave", async () => {
      await wahlMit(sidecar('a', { branch: 'feat/sidecar' }), 'a');
      await wahlMit(gitStand(), 'b');
      const p = payloads();
      expect(p).toHaveLength(2);
      expect(p.map((x) => x.branch).sort()).toEqual(['feat/sidecar', 'feat/x']);
      expect(p.find((x) => x.branch === 'feat/x')!.sidecar).toBeNull();
    });
    it('branch is null when the state does not know it, never guessed; a handed-in state brings its own branch', async () => {
      const { standPayload } = await import('../../src/board/board-stand-meldung.js');
      const basis = {
        karte: T1,
        ereignis: 'e',
        typ: 'abnahme' as const,
        kopie: { id: 'k', pfad: '/p', sha256: 'a'.repeat(64) },
        gewaehlt: true as const,
      };
      const p = standPayload({ ...basis, stand: { ...gitStand(), branch: '' } as never });
      expect(p.branch).toBeNull();
      expect(Object.keys(p)).toContain('branch');
      const q = standPayload({
        ...basis,
        stand: { ...gitStand(), branch: 'feat/nach', quelle: 'nachgereicht' } as never,
      });
      expect(q).toMatchObject({ branch: 'feat/nach', sidecar: null, quelle: 'nachgereicht' });
    });
    it('a sidecar with a big `extra`: the line goes out WITHOUT extra and with `extra_weggelassen: true`, every other field whole, valid and one line; the record and the event keep the full state', async () => {
      await wahlMit(sidecar('a', { extra: grosseExtra() }));
      const z = zeilen();
      expect(z).toHaveLength(1);
      expect(Buffer.byteLength(z[0], 'utf8')).toBeLessThanOrEqual(16_384);
      expect(z[0]).not.toContain('\n');
      const p = payloads()[0];
      expect(p.extra_weggelassen).toBe(true);
      expect(p.sidecar.extra).toBeUndefined();
      expect(p.sidecar).toMatchObject({
        sha: H40('a'),
        branch: 'feat/x',
        repo: 'neon',
        quelle: 'sidecar',
        bild_sha256: sha('a'),
        dirty: false,
      });
      expect(p).toMatchObject({
        karte: T1,
        typ: 'entschieden',
        sha: H40('a'),
        repo: 'neon',
        branch: 'feat/x',
        wahl: 'a',
        gewaehlt: true,
      });
      expect(p.kopie.sha256).toBe(sha('a'));
      expect(Object.keys(picks()[0].payload.sidecar!.extra ?? {})).toHaveLength(30);
      const v = await app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi });
      const b = v.json().data.ereignisse.find((e: { ereignis_id: string }) => e.ereignis_id === picks()[0].ereignis)
        .bilder[0];
      expect(Object.keys(b.stand.extra)).toHaveLength(30);
      expect(picks()[0].ersteSendung.ok).toBe(true);
    });
    it('a line too large even without extra: `ok: false`, "Zeile zu gross", nothing sent, nothing else cut', async () => {
      const gesendet: string[] = [];
      const d = new StandDienst({ store, service, stand, post: (_to, t) => (gesendet.push(t), { ok: true }) });
      const a = await hoch('a');
      const EV = '77777777-7777-4777-8777-777777777777';
      await d.klick({
        quelle: 'browser-ui',
        scope: 'task',
        karte: T1,
        projekt: 'neon',
        ereignis: EV,
        typ: 'abnahme',
        klickTs: new Date().toISOString(),
        bilder: [
          { kopie: a.kopie.id, stand: { ...sidecar('a'), branch: 'b'.repeat(20_000) } as never, gewaehlt: true },
        ],
      });
      expect(gesendet).toHaveLength(0);
      const g = picks().find((w) => w.ereignis === EV)!.ersteSendung;
      expect(g.ok).toBe(false);
      expect(g.grund).toMatch(/^Zeile zu gross/);
    });
    it('a line that fits is never changed: no `extra_weggelassen`, extra whole', async () => {
      await wahlMit(sidecar('a'));
      const p = payloads()[0];
      expect(p.extra_weggelassen).toBeUndefined();
      expect(p.sidecar.extra).toEqual({ werkzeug: 'capture.sh', dev_boot: 'z1' });
    });
  });

  describe('BK F1 (7fcac22d): a decision with a picture says where the picture belongs, from the first picture on', () => {
    const roh = (refs: unknown[], extra: Record<string, unknown> = {}) =>
      app.inject({
        method: 'POST',
        url: '/api/board/3f2a/entscheidung',
        headers: asAgent,
        payload: { frage: 'Welche Farbe?', optionen: OPT, refs, ...extra },
      });
    it('server: one picture in no option and not under "no option" is 400 naming the file and both ways, also with the switch off; nothing is written', async () => {
      const a = await hoch('a');
      for (const an of [true, false]) {
        schalter.an = an;
        const r = await roh([ref(a, { stand: sidecar('a') })]);
        expect(r.statusCode, String(an)).toBe(400);
        expect(r.json().error).toContain(
          'a.png: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei> (gehört zu keiner Option)'
        );
      }
      expect(store.read(T1).some((e) => e.station === 'entscheidung')).toBe(false);
    });
    it('one picture under a key: `gewaehlt` true when Joe takes that option, false for the other; under "-": false either way', async () => {
      const a = await hoch('a');
      const id = (
        await roh([ref(a, { stand: sidecar('a') })], { optionen: [{ ...OPT[0], bilder: [a.kopie.id] }, OPT[1]] })
      ).json().data.id;
      await antwort(id, { option: 'b' });
      const b = await hoch('b');
      const id2 = (await roh([ref(b, { stand: sidecar('b') })], { ohneOption: [b.kopie.id] })).json().data.id;
      await antwort(id2, { option: 'a' });
      const c = await hoch('c');
      const id3 = (
        await roh([ref(c, { stand: sidecar('c') })], { optionen: [{ ...OPT[0], bilder: [c.kopie.id] }, OPT[1]] })
      ).json().data.id;
      await antwort(id3, { option: 'a' });
      await dienst.idle();
      const by = Object.fromEntries(payloads().map((x) => [x.kopie.id, x.gewaehlt]));
      expect(by[a.kopie.id]).toBe(false);
      expect(by[b.kopie.id]).toBe(false);
      expect(by[c.kopie.id]).toBe(true);
    });
    it('an OLD one-picture decision without a mapping is still read: `gewaehlt: null` (the list of checks, W4)', async () => {
      const a = await hoch('a');
      const id = alteEntscheidung([ref(a, { stand: sidecar('a') })]);
      await antwort(id, { option: 'a' });
      await dienst.idle();
      expect(payloads()[0].gewaehlt).toBeNull();
    });
  });

  describe('review (Fix S3/S4-2): `bilder[i].stand_meldung` when the mark did not arrive (Plan N1 F2)', () => {
    const vor = (ms: number) => vi.setSystemTime(Date.parse('2026-12-04T10:00:00Z') + ms);
    const ereignisse = async () => {
      const v = await app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi });
      return v.json().data.ereignisse as {
        ereignis_id: string;
        stand_meldung?: unknown;
        bilder: { board_kopie: string; stand_meldung?: any; spielstand?: any }[];
      }[];
    };
    const wahl = async (n: string, extra: Record<string, unknown> = {}) => {
      const a = await hoch(n);
      const id = await entscheidung([ref(a, { stand: sidecar(n) })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
        ...extra,
      });
      const r = await antwort(id, { option: 'a' });
      await dienst.idle();
      return { a, klick: r.json().data.id as string };
    };
    const bildVon = async (klick: string, kopie: string) =>
      (await ereignisse()).find((e) => e.ereignis_id === klick)!.bilder.find((b) => b.board_kopie === kopie)!;

    it('no recipient: `{ ok: false, grund, seit }` at the picture', async () => {
      cfg.c = { projekte: { neon: { name: 'Neon' } } } as never;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { a, klick } = await wahl('a');
      const sm = (await bildVon(klick, a.kopie.id)).stand_meldung;
      expect(sm).toMatchObject({
        ok: false,
        grund: expect.stringMatching(/kein Empfänger/),
        seit: '2026-12-04T10:00:00.000Z',
      });
      warn.mockRestore();
    });
    it('a full mailbox: `ok: false` with the reason of the mailbox', async () => {
      for (let i = 0; i < 200; i++) agentInbox.post(PLAT, null, `voll ${i}`);
      const { a, klick } = await wahl('a');
      expect((await bildVon(klick, a.kopie.id)).stand_meldung).toMatchObject({
        ok: false,
        grund: expect.stringMatching(/Postfach/),
      });
    });
    it('a line too large (also without extra): `ok: false` with "Zeile zu gross" (the failing send as the store holds it)', async () => {
      const { a, klick } = await wahl('a');
      stand.append(taskScope(T1), {
        art: 'stand-gesendet',
        ereignis: klick,
        kopie: a.kopie.id,
        ok: false,
        an: PLAT,
        grund: 'Zeile zu gross (20000 Byte, höchstens 16384)',
      });
      expect((await bildVon(klick, a.kopie.id)).stand_meldung).toMatchObject({
        ok: false,
        grund: expect.stringMatching(/^Zeile zu gross/),
      });
    });
    it('a later success: `{ ok: true, seit }` with the time of that success; `seit` of a failure stays at the first one while it goes on', async () => {
      for (let i = 0; i < 200; i++) agentInbox.post(PLAT, null, `voll ${i}`);
      const { a, klick } = await wahl('a');
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      const noch = (await bildVon(klick, a.kopie.id)).stand_meldung;
      expect(noch).toMatchObject({ ok: false, seit: '2026-12-04T10:00:00.000Z' }); // the second failure does not move it
      agentInbox.resetForTests();
      vor(2 * STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      const sm = (await bildVon(klick, a.kopie.id)).stand_meldung;
      expect(sm).toEqual({
        ok: true,
        seit: new Date(Date.parse('2026-12-04T10:00:00Z') + 2 * STAND_WIEDERHOLUNG_MS).toISOString(),
      });
      expect(sm.grund).toBeUndefined();
    });
    it('a delivered line: `ok: true` from the click on, `seit` stays at the first success when repeated', async () => {
      const { a, klick } = await wahl('a');
      expect((await bildVon(klick, a.kopie.id)).stand_meldung).toEqual({ ok: true, seit: '2026-12-04T10:00:00.000Z' });
      vor(STAND_WIEDERHOLUNG_MS);
      await dienst.tick();
      expect((await bildVon(klick, a.kopie.id)).stand_meldung).toEqual({ ok: true, seit: '2026-12-04T10:00:00.000Z' });
    });
    it('two pictures, one delivered and one not: each picture says its own', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      for (let i = 0; i < 199; i++) agentInbox.post(PLAT, null, `voll ${i}`); // room for exactly one line
      const id = await entscheidung([ref(a, { stand: sidecar('a') }), ref(b, { stand: sidecar('b') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id, b.kopie.id] }, OPT[1]],
      });
      const r = await antwort(id, { option: 'a' });
      await dienst.idle();
      const e = (await ereignisse()).find((x) => x.ereignis_id === r.json().data.id)!;
      const sm = Object.fromEntries(e.bilder.map((x) => [x.board_kopie, x.stand_meldung.ok]));
      expect(Object.values(sm).sort()).toEqual([false, true]);
    });
    it('"ueber-api" stays event-wide, with no field at the pictures; an event whose pictures have no state has no field at all', async () => {
      const a = await hoch('a');
      const id = await entscheidung([ref(a, { stand: sidecar('a') })], {
        optionen: [{ key: 'a', text: 'Blau', bilder: [a.kopie.id] }, OPT[1]],
      });
      const r = await app.inject({
        method: 'POST',
        url: `/api/board/entscheidung/${id}/antwort`,
        headers: { 'user-agent': 'curl/8' },
        payload: { option: 'a' },
      });
      await dienst.idle();
      const e = (await ereignisse()).find((x) => x.ereignis_id === r.json().data.id)!;
      expect(e.stand_meldung).toEqual({ ok: false, grund: 'ueber-api' });
      expect(e.bilder.every((x) => x.stand_meldung === undefined)).toBe(true);
      schalter.an = false;
      const b = await hoch('b');
      const id2 = await entscheidung([ref(b)], { ohneOption: [b.kopie.id] });
      const r2 = await antwort(id2, { option: 'a' });
      await dienst.idle();
      const e2 = (await ereignisse()).find((x) => x.ereignis_id === r2.json().data.id)!;
      expect(e2.stand_meldung).toBeUndefined();
      expect(e2.bilder.every((x) => x.stand_meldung === undefined && x.spielstand === undefined)).toBe(true);
    });
    it('`ereignis/<id>` carries the same field; `markiert` is another thing (the line reached the mailbox, the mark is still outstanding)', async () => {
      const { a, klick } = await wahl('a');
      const einzel = await app.inject({ method: 'GET', url: `/api/board/ereignis/${klick}`, headers: asUi });
      const b = einzel.json().data.bilder.find((x: { board_kopie: string }) => x.board_kopie === a.kopie.id);
      expect(b.stand_meldung.ok).toBe(true);
      expect(b.spielstand.zustand.markierung).toBe('ausstehend');
    });
  });
});
