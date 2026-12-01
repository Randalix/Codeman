/**
 * @fileoverview The road profile in the family and board answers (G2c on G2b): each member of `familie` and of the picture
 * board carries `profil` (only what the small drawing needs) and `breite` when its type has a profile, nothing when it has none,
 * and a missing, broken or unreachable file (G2c-3) only takes those two fields away, the answers themselves always come.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { OrdnungStore } from '../../src/board/board-ordnung.js';
import { BoardIndex } from '../../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const haengt = vi.hoisted(() => ({ teil: '' }));
vi.mock('../../src/utils/bounded-path-probe.js', async (orig) => {
  const echt = await orig<typeof import('../../src/utils/bounded-path-probe.js')>();
  return {
    ...echt,
    probePathKind: (p: string, o?: unknown) =>
      haengt.teil && p.includes(haengt.teil) ? Promise.resolve('unknown') : echt.probePathKind(p, o as never),
  };
});

const LEAD = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
const FIX = new URL('../fixtures/strassenprofile/strassenprofile.json', import.meta.url).pathname;
// the keys of the fixture: st-autobahn and st-autobahn-tunnel have profiles, st-gasse-und-weg none
const KEYS = ['st-autobahn', 'st-autobahn-tunnel', 'st-gasse-und-weg', 'st-ohne-eintrag'];
const FELDER = [
  { key: 'gemeinsam', label: 'Was alle gemeinsam haben' },
  { key: 'unterschied', label: 'Unterschied' },
];

const cfg = (pfad: string): BoardConfig =>
  ({
    projekte: {
      neon: {
        name: 'Neon Getaway',
        gf: 'gf-w3',
        koordinator: 'neon-koord',
        strassenprofile: pfad,
        bereiche: [
          {
            key: 'strassen',
            name: 'Straßen',
            leitung: 'welt-w2',
            steckbrief_felder: FELDER,
            seite: [{ baustein: 'kopf' }, { baustein: 'familie' }],
            uebersicht: 'tafel',
          },
        ],
        meilensteine: KEYS.map((key) => ({ key, bereich: 'strassen', name: `Typ ${key}` })),
      },
    },
  }) as never;

describe('profil and breite per member (G2c)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let ordnerDir: string;
  let datei: string;
  let pfad: string;

  const build = async () => {
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: LEAD });
    const s = (ctx.sessions.get(LEAD) ?? createMockSession(LEAD)) as unknown as { name: string };
    s.name = 'welt-w2';
    ctx.sessions.set(LEAD, s as never);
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
      () => loadProjects(cfg(pfad))
    );
    const msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    const entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    service.punkte = punkte;
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    const ordnung = new OrdnungStore(dir);
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      msInfo,
      entscheide,
      punkte,
      index,
      ordnung,
      koordinator: () => ({ id: KOORD, name: 'neon-koord', status: 'idle', suspended: false }),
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

  const ordner = async (name: string, keys: string[]) => {
    const o = await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/ordnung/ordner',
      headers: asUi,
      payload: { name, eltern: 'bereich:strassen' } as never,
    });
    expect(o.statusCode, o.body).toBe(200);
    const key = o.json().data.key as string;
    const p = await app.inject({
      method: 'POST',
      url: '/api/board/projekt/neon/ordnung/platz',
      headers: asUi,
      payload: { knoten: keys.map((k) => `punkt:${k}`), heimat: `ordner:${key}`, index: 0 } as never,
    });
    expect(p.statusCode, p.body).toBe(200);
  };

  beforeEach(async () => {
    agentInbox.resetForTests();
    haengt.teil = '';
    dir = mkdtempSync(join(tmpdir(), 'board-strfam-'));
    ordnerDir = mkdtempSync(join(tmpdir(), 'board-strfam-datei-'));
    datei = join(ordnerDir, 'strassenprofile.json');
    copyFileSync(FIX, datei);
    pfad = datei;
    await build();
    await ordner('Autobahnen', ['st-autobahn', 'st-autobahn-tunnel', 'st-gasse-und-weg']);
  });
  afterEach(async () => {
    haengt.teil = '';
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(ordnerDir, { recursive: true, force: true });
  });

  const familie = async (key = 'st-autobahn') => {
    const r = await app.inject({ method: 'GET', url: `/api/board/projekt/neon/meilenstein/${key}` });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.familie as { mitglieder: { key: string; profil?: Record<string, any>; breite?: number }[] };
  };
  const tafel = async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/bereich/strassen/tafel' });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data as {
      familien: { mitglieder: { key: string; profil?: Record<string, any>; breite?: number }[] }[];
      ohneOrdner: { key: string; profil?: unknown; breite?: number }[];
    };
  };
  const je = (liste: { key: string }[], key: string) => liste.find((m) => m.key === key) as any;

  it('a member whose type has a profile carries profil and breite, one without has neither', async () => {
    const f = await familie();
    const a = je(f.mitglieder, 'st-autobahn');
    expect(a.breite).toBe(18);
    expect(a.profil).toMatchObject({ breite: 18, gesamtbreite: 18, deck: true, tunnel: false, hang: false });
    expect(a.profil.spuren).toHaveLength(4);
    expect(je(f.mitglieder, 'st-autobahn-tunnel').profil.tunnel).toBe(true);
    const ohne = je(f.mitglieder, 'st-gasse-und-weg');
    expect(ohne.profil).toBeUndefined();
    expect(ohne.breite).toBeUndefined();
  });
  it('only what the small drawing needs: no type, lamp spacing, deck share or built flag', async () => {
    const p = je((await familie()).mitglieder, 'st-autobahn').profil;
    expect(Object.keys(p).sort()).toEqual(
      [
        'breite',
        'deck',
        'gehweg',
        'gesamtbreite',
        'hang',
        'mittelstreifen',
        'planke',
        'spuren',
        'standstreifen',
        'standstreifen_seite',
        'tunnel',
      ].sort()
    );
  });
  it('the picture board: the members of every family and the points without a folder', async () => {
    const t = await tafel();
    expect(je(t.familien[0].mitglieder, 'st-autobahn').breite).toBe(18);
    expect(je(t.familien[0].mitglieder, 'st-gasse-und-weg').profil).toBeUndefined();
    // a type the file does not know at all: no fields, no error
    expect(je(t.ohneOrdner, 'st-ohne-eintrag').profil).toBeUndefined();
    expect(je(t.ohneOrdner, 'st-ohne-eintrag').breite).toBeUndefined();
  });
  it('the file is switched off, missing, broken or on a drive that does not answer: the answers still come, without the two fields', async () => {
    for (const vorbereiten of [
      () => {
        pfad = 'relativ.json';
      },
      () => {
        pfad = join(ordnerDir, 'gibt-es-nicht.json');
      },
      () => {
        pfad = datei;
        writeFileSync(datei, '{kaputt');
      },
      () => {
        copyFileSync(FIX, datei);
        haengt.teil = 'board-strfam-datei-';
      },
    ]) {
      vorbereiten();
      const f = await familie();
      expect(f.mitglieder).toHaveLength(3);
      expect(f.mitglieder.every((m) => m.profil === undefined && m.breite === undefined)).toBe(true);
      const t = await tafel();
      expect(t.familien[0].mitglieder.every((m) => m.profil === undefined)).toBe(true);
    }
    // and it is back as soon as the file answers again
    haengt.teil = '';
    pfad = datei;
    copyFileSync(FIX, datei);
    expect(je((await familie()).mitglieder, 'st-autobahn').breite).toBe(18);
  });
});
