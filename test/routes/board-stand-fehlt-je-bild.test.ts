/**
 * @fileoverview "Stand fehlt" per picture (downstream, Randalix fork; stand-fehlt-je-bild-auftrag.md with Nachtrag 1 and 2), over the REAL way:
 * the CLI (`board abnahme`, with fake files and fake sidecars) → the routes (a real Fastify app) → the store → the export and the page data.
 *
 *   (a) `board abnahme` makes no `commit` from the other pictures while a picture has no state of its own;
 *   (b) `bilderOhneStand`: a `commit` of the request covers a picture without its own state only when NO picture has its own state,
 *       `ohneStand` covers all, a state made from the pictures never covers, a decision has no request state, a picture without a copy is not counted;
 *   the click gets `nachpruefung`, the export says `stand_fehlt` / `bilder[i].stand_fehlt`, the page data says `standFehlt` true/false per copy,
 *   K15 (the switch ON: commit + a picture with its own state + a picture without is 400), K17 (a look point has no commit).
 *
 * Everything lives in a temp dir under os.tmpdir(); no live service, no live board data.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastifyMultipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  agentBoardAbnahme,
  agentBoardEreignis,
  agentBoardVerlauf,
  multipartFile,
  type BoardAbnahmeOptions,
} from '../../src/cli-agent-board.js';
import { bilderOhneStand, mitStandFehlt } from '../../src/board/board-anfrage-stand.js';
import { pruefeBildStaende } from '../../src/board/board-bild-stand-pruefung.js';
import { BoardService } from '../../src/board/board-service.js';
import { BoardStore } from '../../src/board/board-store.js';
import type { BoardRef } from '../../src/board/board-store.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { TwSource } from '../../src/board/tw-source.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import type { AgentDeps, RequestOptions } from '../../src/cli-agent.js';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { createMockRouteContext, type MockRouteContext } from '../mocks/index.js';
import type { GitRunner } from '../../src/board-git.js';
import type { SidecarIo, SidecarLesen } from '../../src/board/board-bild-stand.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const NOW = new Date('2026-12-04T21:00:00.000Z');
const SHA = '0123456789abcdef0123456789abcdef01234567';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const inhalt = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const asAgent = { 'x-codeman-parent-session': AGENT };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

/** A sidecar as a tool writes it (the bild_sha256 is over the file the CLI reads). */
const sc = (datei: string, over: Record<string, unknown> = {}) => ({
  sha: SHA,
  head_sha: SHA,
  branch: 'feat/x',
  repo: 'neon',
  dirty: false,
  gesichert: true,
  bild_sha256: sha256(inhalt(datei)),
  profil: '-',
  schalterwerte_sha256: 'd'.repeat(64),
  werkzeug: 'capture.sh',
  repro_cmd: './c.sh',
  zeit: '2026-12-04T21:40:00+01:00',
  geraet: 'Huff',
  ...over,
});
const io = (map: Record<string, unknown>): SidecarIo => ({
  lies(pfad: string): SidecarLesen {
    const name = (pfad.split('/').pop() ?? '').replace(/\.stand\.json$/, '');
    return name in map ? { art: 'ok', text: JSON.stringify(map[name]) } : { art: 'keins' };
  },
});
const dateien = (...namen: string[]) => ({
  cwd: '/w',
  dateien: namen.map((x) => `/w/${x}`),
  fileExists: () => true,
  fileSize: () => 8,
  readFile: (p: string) => inhalt(p.split('/').pop()!),
});
/** The agent's git: knows SHA (so `--sha` works) and nothing else. */
const git: GitRunner = async (args) => {
  const [a, b] = args;
  if (a === 'check-ref-format') return { code: 0, stdout: '' };
  if (a === 'rev-parse' && b === '--show-toplevel') return { code: 0, stdout: '/work/neon\n' };
  if (a === 'rev-parse' && b === '--verify') {
    const ref = args[args.length - 1].replace('^{commit}', '');
    return ref === SHA.slice(0, 7) || ref === SHA ? { code: 0, stdout: `${SHA}\n` } : { code: 1, stdout: '' };
  }
  if (a === 'rev-parse' && b === '--abbrev-ref') return { code: 0, stdout: 'feat/x\n' };
  if (a === 'merge-base') return { code: 0, stdout: '' };
  return { code: 1, stdout: '' };
};

interface H {
  app: FastifyInstance;
  ctx: MockRouteContext;
  store: BoardStore;
  dir: string;
  pflicht: { an: boolean };
}
async function harness(): Promise<H> {
  const dir = mkdtempSync(join(tmpdir(), 'board-stand-fehlt-'));
  const app = Fastify({ logger: false });
  await app.register(fastifyMultipart);
  const ctx = createMockRouteContext({ sessionId: AGENT });
  (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'welt-w2';
  const store = new BoardStore(dir);
  const tw = new TwSource({
    loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
    exec: async () => ({
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        ergebnis: [{ uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' }],
      }),
      stderr: '',
    }),
  });
  const service = new BoardService(
    store,
    tw,
    () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
    Date.now
  );
  const pflicht = { an: false };
  registerBoardRoutes(app, ctx as never, { store, service, standPflicht: () => pflicht.an });
  app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
    const p = payload as { success?: unknown; errorCode?: unknown } | null;
    if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
      reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
    done(null, payload);
  });
  installRouteErrorHandler(app);
  await app.ready();
  return { app, ctx, store, dir, pflicht };
}

describe('Stand fehlt je Bild: the rule `bilderOhneStand` (pure)', () => {
  const k = (n: number) => ({
    id: `c0c0c0c0-1111-4222-8333-${String(n).padStart(12, '0')}`,
    mime: 'image/png',
    size: 8,
  });
  const stand = {
    sha: SHA,
    head_sha: SHA,
    branch: 'feat/x',
    repo: 'neon',
    dirty: false,
    quelle: 'sidecar',
    devRef: null,
    inDev: null,
    geprueftAm: '2026-12-04T21:00:00.000Z',
  };
  const bild = (n: number, own: Record<string, unknown> = {}, mitKopie = true) =>
    ({ art: 'datei', host: 'h', pfad: `/x/b${n}.png`, ...(mitKopie ? { kopie: k(n) } : {}), ...own }) as BoardRef;
  const commit = {
    sha: SHA,
    branch: 'feat/x',
    repo: 'neon',
    devRef: null,
    inDev: null,
    geprueftAm: '2026-12-04T21:00:00.000Z',
  };

  it('without a request state every picture without its own state counts, by the id of its copy', () => {
    expect(bilderOhneStand([bild(1, { stand }), bild(2), bild(3, { ohneStand: { grund: 'Foto' } })])).toEqual([
      k(2).id,
    ]);
    expect(bilderOhneStand(undefined)).toEqual([]);
    expect(bilderOhneStand([])).toEqual([]);
  });
  it('a picture without a stored copy does not count (as before)', () => {
    expect(bilderOhneStand([bild(1, {}, false), bild(2, {}, false)])).toEqual([]);
  });
  it('a commit of the request covers pictures without their own state only while NO picture has its own `stand` (Gang 2 old data)', () => {
    expect(bilderOhneStand([bild(1), bild(2)], { commit })).toEqual([]);
    expect(bilderOhneStand([bild(1, { ohneStand: { grund: 'Foto' } }), bild(2)], { commit })).toEqual([]);
    expect(bilderOhneStand([bild(1, { stand }), bild(2)], { commit })).toEqual([k(2).id]);
    expect(bilderOhneStand([bild(1, { stand }), bild(2, { stand }), bild(3)], { commit })).toEqual([k(3).id]);
  });
  it('a `stand` on a picture WITHOUT a copy still counts as "a picture with its own state" for the commit', () => {
    expect(bilderOhneStand([bild(1, { stand }, false), bild(2)], { commit })).toEqual([k(2).id]);
  });
  it('the request`s ohneStand covers every picture without its own state, also next to pictures with one', () => {
    expect(bilderOhneStand([bild(1, { stand }), bild(2)], { ohneStand: { grund: 'nur Konzept' } })).toEqual([]);
  });
  it('a state MADE from the pictures (`stand` of the request or decision, also mehrere) never covers', () => {
    const gesamt = { stand: { mehrere: true } };
    expect(bilderOhneStand([bild(1, { stand }), bild(2)], gesamt as never)).toEqual([k(2).id]);
    expect(bilderOhneStand([bild(1, { stand }), bild(2)], { stand: { ...stand } } as never)).toEqual([k(2).id]);
    expect(bilderOhneStand([bild(1), bild(2)], { stand: { ohneStand: { mehrere: true } } } as never)).toEqual([
      k(1).id,
      k(2).id,
    ]);
  });
  it('mitStandFehlt: every copy carries true or false, a copy of the ref is made, the stored ref is not touched, other refs stay as they are', () => {
    const refs = [bild(1, { stand }), bild(2), { art: 'commit', sha: SHA } as unknown as BoardRef];
    const aus = mitStandFehlt(refs, { commit })!;
    expect(aus.map((r) => (r as { standFehlt?: boolean }).standFehlt)).toEqual([false, true, undefined]);
    expect('standFehlt' in refs[0]).toBe(false);
    expect(aus[0]).not.toBe(refs[0]);
    expect(aus[2]).toBe(refs[2]);
    expect(mitStandFehlt(undefined)).toBeUndefined();
  });
  it('K16: pruefeBildStaende keeps `alleGedeckt` for the state of the whole (the whole only when EVERY picture has its own)', () => {
    const r = pruefeBildStaende({
      refs: [bild(1, { stand }), bild(2)],
      verb: 'abnahme',
      commit,
      pflichtFehler: 'x',
      pflicht: false,
    });
    expect(r).toMatchObject({ stand: null });
  });
});

describe('Stand fehlt je Bild: CLI → route → store → export', () => {
  let h: H;
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await harness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });

  /** A CLI whose transport is the real app (`inject`); `log` has what the CLI sent. */
  function cli() {
    const log: RequestOptions[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: AGENT },
      json: false,
      now: () => 0,
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      request: async (_c, o) => {
        log.push(o);
        const qs = o.query
          ? `?${new URLSearchParams(Object.entries(o.query).flatMap(([a, b]) => (b === undefined ? [] : [[a, String(b)]]))).toString()}`
          : '';
        const r = await h.app.inject({
          method: o.method,
          url: `${o.path}${qs}`,
          headers: { ...asAgent, ...(o.raw ? { 'content-type': o.raw.contentType } : {}) },
          payload: o.raw ? o.raw.body : (o.body as never),
        });
        let json: unknown;
        try {
          json = r.json();
        } catch {
          json = undefined;
        }
        return { status: r.statusCode, text: r.body, json: json as never };
      },
    };
    return { d, log, out, err };
  }
  const abn = (extra: Partial<BoardAbnahmeOptions>): BoardAbnahmeOptions => ({
    task: '3f2a',
    aenderung: 'Kegel ohne Ringe',
    frage: 'Sind die Ringe weg?',
    now: () => NOW,
    git,
    ...(extra as object),
  });
  const pruef = (...namen: string[]) => [`Passt es?|${namen.join(',')}`];
  const anfrageBody = (x: ReturnType<typeof cli>) =>
    x.log.find((c) => c.method === 'POST' && c.path.endsWith('/anfrage'))!.body as Record<string, any>;
  /** Joe judges the one check point (ok), then approves the newest request. */
  const klick = (art = 'abnahme') => {
    const an = h.store
      .read(T1)
      .filter((e) => e.station === 'anfrage')
      .at(-1)!.id;
    h.store.append({
      task: T1,
      station: 'urteil',
      text: 'p1',
      ref: an,
      urteil: { punkt: 'p1', wert: 'ok' },
      klick: { quelle: 'browser-ui' },
    } as never);
    return h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art, ort: 'Board', anfrage: an },
    });
  };
  const klickEintrag = () =>
    h.store
      .read(T1)
      .filter((e) => e.station === 'abnahme')
      .at(-1)!;
  const ereignisse = async () =>
    (await h.app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi })).json().data
      .ereignisse as any[];
  const detail = async () => (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
  const seitenZeilen = async () =>
    (await h.app.inject({ method: 'GET', url: '/api/board/verlauf', headers: asUi })).json().data;
  const refsDerKarte = async () => {
    const d = await detail();
    return d.flow.nodes.find((n: any) => n.station === 'abnahme' && n.anfrage).refs as any[];
  };

  describe('the switch OFF: two pictures with a sidecar, a third without', () => {
    async function laufe() {
      h.pflicht.an = false;
      const x = cli();
      const rc = await agentBoardAbnahme(
        x.d,
        abn({
          ...dateien('a.png', 'b.png', 'c.png'),
          pruef: pruef('a.png', 'b.png', 'c.png'),
          sidecar: io({ 'a.png': sc('a.png'), 'b.png': sc('b.png') }),
        })
      );
      return { x, rc };
    }

    it('(a) the CLI sends NO `commit` and no ohneStand; two pictures carry their own state, the third none', async () => {
      const { x, rc } = await laufe();
      expect(rc).toBe(0);
      const b = anfrageBody(x);
      expect(b.commit).toBeUndefined();
      expect(b.ohneStand).toBeUndefined();
      expect(b.refs.map((r: any) => r.stand?.quelle)).toEqual(['sidecar', 'sidecar', undefined]);
      expect(b.refs[2].ohneStand).toBeUndefined();
    });

    it('Joe`s click is taken, with the note `nachpruefung: stand-fehlt`; the stored request is not changed', async () => {
      await laufe();
      const vorher = JSON.stringify(h.store.read(T1).filter((e) => e.station === 'anfrage'));
      expect((await klick()).statusCode).toBe(200);
      expect(klickEintrag().nachpruefung).toEqual({ grund: 'stand-fehlt' });
      expect(JSON.stringify(h.store.read(T1).filter((e) => e.station === 'anfrage'))).toBe(vorher);
    });

    it('the export: `stand_fehlt` true on the event, `bilder[2].stand_fehlt` true, the other pictures have NO such field', async () => {
      await laufe();
      await klick();
      const e = (await ereignisse()).find((z) => z.typ === 'abnahme');
      expect(e.stand_fehlt).toBe(true);
      expect(e.bilder).toHaveLength(3);
      expect(e.bilder[2].stand_fehlt).toBe(true);
      expect('stand_fehlt' in e.bilder[0]).toBe(false);
      expect('stand_fehlt' in e.bilder[1]).toBe(false);
    });

    it('the page data (card, "Für dich" = the card detail, Verlauf rows): every copy carries `standFehlt`, true only on the third; nothing is stored', async () => {
      await laufe();
      await klick();
      expect((await refsDerKarte()).map((r) => r.standFehlt)).toEqual([false, false, true]);
      const z = (await seitenZeilen()).zeilen.find((r: any) => r.art === 'abnahme');
      expect(z.bilder.refs.map((r: any) => r.standFehlt)).toEqual([false, false, true]);
      for (const e of h.store.read(T1)) for (const r of e.refs ?? []) expect('standFehlt' in r).toBe(false);
    });

    it('the CLI shows "Stand fehlt" at the third picture only (`board ereignis`), the line of the state shows it, the others show their state', async () => {
      await laufe();
      await klick();
      const id = (await ereignisse()).find((z) => z.typ === 'abnahme').ereignis_id as string;
      const y = cli();
      expect(await agentBoardEreignis(y.d, id)).toBe(0);
      const text = y.out.join('\n');
      expect(text).toContain('Stand:    Stand fehlt');
      expect(text).toMatch(/Bild: {5}a\.png – Stand 0123456/);
      expect(text).toMatch(/Bild: {5}b\.png – Stand 0123456/);
      expect(text).toMatch(/Bild: {5}c\.png – Stand fehlt/);
      expect(text.match(/Stand fehlt/g)).toHaveLength(2);
    });

    it('the CLI against an older server (no `bilder[i].stand_fehlt`): the flag of the event decides for the pictures without a state, as before', async () => {
      const y = cli();
      y.d.request = async () => ({
        status: 200,
        text: '',
        json: {
          success: true,
          data: {
            ereignis_id: 'e1',
            datum_iso: '2026-12-04T21:00:00Z',
            karte: T1,
            karte_titel: 'K',
            typ: 'abnahme',
            joe_antwort: 'abgenommen',
            herkunft: 'browser-ui',
            klickweg: 'lokal',
            anfrage_id: 'x',
            frage: 'F',
            stand: null,
            stand_fehlt: true,
            bilder: [{ host: 'h', pfad: '/x/c.png', board_kopie: 'k', stand: null }],
            geloescht: false,
            ersetzt: null,
            ersetzt_durch: null,
          },
        } as never,
      });
      expect(await agentBoardEreignis(y.d, 'e1e1e1e1')).toBe(0);
      expect(y.out.join('\n')).toMatch(/Bild: {5}c\.png – Stand fehlt/);
    });

    it('the verlauf list of the CLI is not broken by the new field', async () => {
      await laufe();
      await klick();
      const y = cli();
      expect(await agentBoardVerlauf(y.d, { json: true } as never)).toBe(0);
    });
  });

  describe('(b) over the API: the same entry as before (a), a commit and two own states and one picture without', () => {
    const refs = (mit: { kopie: any; name: string }[], eigen: boolean[]) =>
      mit.map((p, i) => ({
        art: 'datei',
        host: 'albus',
        pfad: `/x/${p.name}.png`,
        kopie: p.kopie,
        ...(eigen[i]
          ? {
              stand: {
                sha: SHA,
                head_sha: SHA,
                branch: 'feat/x',
                repo: 'neon',
                dirty: false,
                quelle: 'sidecar',
                devRef: null,
                inDev: null,
                geprueftAm: '2026-12-04T21:00:00.000Z',
              },
            }
          : {}),
      }));
    const hoch = async (n: string) => {
      const m = multipartFile(`${n}.png`, 'image/png', inhalt(n));
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      return { kopie: r.json().data.kopie as { id: string }, name: n };
    };
    const COMMIT = {
      sha: SHA,
      branch: 'feat/x',
      repo: 'neon',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T21:00:00.000Z',
    };
    const post = (pics: { kopie: any; name: string }[], eigen: boolean[], extra: Record<string, unknown>) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel ohne Ringe',
          frage: 'Sind die Ringe weg?',
          refs: refs(pics, eigen),
          pruefpunkte: [{ text: 'Sind die Ringe weg?', bilder: pics.map((p) => p.kopie.id) }],
          ...extra,
        },
      });

    it('the switch OFF: accepted; the picture without a state is NOT covered by the commit (note on the click, stand_fehlt, bilder[2])', async () => {
      h.pflicht.an = false;
      const pics = [await hoch('a'), await hoch('b'), await hoch('c')];
      expect((await post(pics, [true, true, false], { commit: COMMIT })).statusCode).toBe(200);
      expect((await klick()).statusCode).toBe(200);
      expect(klickEintrag().nachpruefung).toEqual({ grund: 'stand-fehlt' });
      const e = (await ereignisse()).find((z) => z.typ === 'abnahme');
      expect(e.stand_fehlt).toBe(true);
      expect(e.bilder.map((b: any) => b.stand_fehlt)).toEqual([undefined, undefined, true]);
      expect((await refsDerKarte()).map((r) => r.standFehlt)).toEqual([false, false, true]);
    });

    it('K15, the switch ON: the same call is 400 with the sentence of the missing state, nothing is stored', async () => {
      h.pflicht.an = true;
      const pics = [await hoch('a'), await hoch('b'), await hoch('c')];
      const r = await post(pics, [true, true, false], { commit: COMMIT });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toContain('c.png');
      expect(h.store.read(T1).filter((e) => e.station === 'anfrage')).toHaveLength(0);
    });

    it('K15, the switch ON: the preview (vorschau) refuses the same thing', async () => {
      h.pflicht.an = true;
      const pics = [await hoch('a'), await hoch('b'), await hoch('c')];
      const r = await post(pics, [true, true, false], { commit: COMMIT, vorschau: true });
      expect(JSON.stringify(r.json())).toContain('c.png');
      expect(h.store.read(T1).filter((e) => e.station === 'anfrage')).toHaveLength(0);
    });

    it('Gang 2 old: a commit and NO picture with its own state is covered: no note, no flag, no field, `standFehlt` false', async () => {
      for (const pflicht of [true, false]) {
        h.pflicht.an = pflicht;
        const pics = [await hoch(`p${pflicht}`), await hoch(`q${pflicht}`)];
        expect((await post(pics, [false, false], { commit: COMMIT })).statusCode).toBe(200);
      }
      expect((await klick()).statusCode).toBe(200);
      expect(klickEintrag().nachpruefung).toBeUndefined();
      const e = (await ereignisse()).find((z) => z.typ === 'abnahme');
      expect(e.stand_fehlt).toBe(false);
      for (const b of e.bilder) expect('stand_fehlt' in b).toBe(false);
      expect((await refsDerKarte()).map((r) => r.standFehlt)).toEqual([false, false]);
    });

    it('`ohneStand` of the request covers all pictures without their own state, also next to one with its own', async () => {
      h.pflicht.an = false;
      const pics = [await hoch('a'), await hoch('b')];
      // a state of a picture AND a request reason contradict each other (K7): the reason is for pictures without a state only; so two pictures without.
      expect((await post(pics, [false, false], { ohneStand: { grund: 'nur Konzept' } })).statusCode).toBe(200);
      expect((await klick()).statusCode).toBe(200);
      expect(klickEintrag().nachpruefung).toBeUndefined();
      expect((await ereignisse()).find((z) => z.typ === 'abnahme').stand_fehlt).toBe(false);
    });

    it('a picture without a stored copy does not count: no note, no flag', async () => {
      h.pflicht.an = false;
      const a = await hoch('a');
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel',
          frage: 'Passt?',
          refs: [
            { art: 'datei', host: 'albus', pfad: '/x/a.png', kopie: a.kopie },
            { art: 'datei', host: 'albus', pfad: '/x/ohne-kopie.png' },
          ],
          pruefpunkte: [{ text: 'Passt?', bilder: [a.kopie.id] }],
          ohneStand: { grund: 'nur Konzept' },
        },
      });
      expect(r.statusCode).toBe(200);
      expect((await klick()).statusCode).toBe(200);
      expect(klickEintrag().nachpruefung).toBeUndefined();
    });
  });

  describe('the CLI ways that must stay covered', () => {
    it('`--sha` (new): every picture gets its own state (quelle git): nothing is missing', async () => {
      h.pflicht.an = false;
      const x = cli();
      expect(
        await agentBoardAbnahme(
          x.d,
          abn({ ...dateien('a.png', 'b.png', 'c.png'), pruef: pruef('a.png', 'b.png', 'c.png'), sha: SHA.slice(0, 7) })
        )
      ).toBe(0);
      expect(anfrageBody(x).refs.map((r: any) => r.stand?.quelle)).toEqual(['git', 'git', 'git']);
      await klick();
      expect(klickEintrag().nachpruefung).toBeUndefined();
      const e = (await ereignisse()).find((z) => z.typ === 'abnahme');
      expect(e.stand_fehlt).toBe(false);
      for (const b of e.bilder) expect('stand_fehlt' in b).toBe(false);
    });

    it('`--ohne-stand` covers all pictures', async () => {
      h.pflicht.an = false;
      const x = cli();
      expect(
        await agentBoardAbnahme(
          x.d,
          abn({
            ...dateien('a.png', 'b.png'),
            pruef: pruef('a.png', 'b.png'),
            ohneStand: 'nur Konzept',
          })
        )
      ).toBe(0);
      await klick();
      expect(klickEintrag().nachpruefung).toBeUndefined();
      expect((await ereignisse()).find((z) => z.typ === 'abnahme').stand_fehlt).toBe(false);
    });

    it('all pictures with a sidecar of ONE state: the CLI still forms the `commit` (nothing changes there), nothing is missing', async () => {
      h.pflicht.an = false;
      const x = cli();
      expect(
        await agentBoardAbnahme(
          x.d,
          abn({
            ...dateien('a.png', 'b.png'),
            pruef: pruef('a.png', 'b.png'),
            sidecar: io({ 'a.png': sc('a.png'), 'b.png': sc('b.png') }),
          })
        )
      ).toBe(0);
      expect(anfrageBody(x).commit).toMatchObject({ sha: SHA });
      await klick();
      expect(klickEintrag().nachpruefung).toBeUndefined();
    });

    it('the switch ON: the CLI refuses a picture without a state as before (rc 2, nothing sent)', async () => {
      h.pflicht.an = true;
      const x = cli();
      const rc = await agentBoardAbnahme(
        x.d,
        abn({
          ...dateien('a.png', 'b.png'),
          pruef: pruef('a.png', 'b.png'),
          sidecar: io({ 'a.png': sc('a.png') }),
        })
      );
      expect(rc).toBe(2);
      expect(x.log.some((c) => c.method === 'POST')).toBe(false);
    });
  });

  describe('a decision', () => {
    const hoch = async (n: string) => {
      const m = multipartFile(`${n}.png`, 'image/png', inhalt(n));
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      return { kopie: r.json().data.kopie as { id: string }, name: n };
    };
    const stand = {
      sha: SHA,
      head_sha: SHA,
      branch: 'feat/x',
      repo: 'neon',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T21:00:00.000Z',
    };
    it('the switch OFF, a picture without a state beside one with: "Stand fehlt" as today, now per picture too (export and page data)', async () => {
      h.pflicht.an = false;
      const a = await hoch('a');
      const b = await hoch('b');
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/entscheidung',
        headers: asAgent,
        payload: {
          frage: 'Welche Farbe?',
          optionen: [
            { key: 'a', text: 'Blau' },
            { key: 'b', text: 'Rot' },
          ],
          refs: [
            { art: 'datei', host: 'albus', pfad: '/x/a.png', kopie: a.kopie, stand },
            { art: 'datei', host: 'albus', pfad: '/x/b.png', kopie: b.kopie },
          ],
          ohneOption: [a.kopie.id, b.kopie.id],
        },
      });
      expect(r.statusCode).toBe(200);
      const id = h.store.read(T1).filter((e) => e.station === 'entscheidung')[0].id;
      expect(
        (
          await h.app.inject({
            method: 'POST',
            url: `/api/board/entscheidung/${id}/antwort`,
            headers: asUi,
            payload: { option: 'a' },
          })
        ).statusCode
      ).toBe(200);
      expect(
        h.store
          .read(T1)
          .filter((e) => e.station === 'entschieden')
          .at(-1)!.nachpruefung
      ).toEqual({
        grund: 'stand-fehlt',
      });
      const e = (await ereignisse()).find((z) => z.typ === 'entscheidung');
      expect(e.stand_fehlt).toBe(true);
      expect(e.bilder.map((x: any) => x.stand_fehlt)).toEqual([undefined, true]);
      const d = await detail();
      expect(d.entscheidungen[0].refs.map((x: any) => x.standFehlt)).toEqual([false, true]);
      const z = (await seitenZeilen()).zeilen.find((q: any) => q.art === 'entscheidung');
      expect(z.bilder.refs.map((x: any) => x.standFehlt)).toEqual([false, true]);
    });
  });
});
