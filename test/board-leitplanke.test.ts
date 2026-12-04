/**
 * @fileoverview Board click Leitplanke (src/board/board-leitplanke.ts, klick route): the `weg`
 * field (domain or lokal) from the socket's peer and the Host header, stored with `quelle`,
 * and the origin wording the card shows. Section G of the Stufe 1+2 test sketch.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { multipartFile } from '../src/cli-agent-board.js';
import { registerBoardRoutes } from '../src/web/routes/board-routes.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { TwSource } from '../src/board/tw-source.js';
import { sessionView } from '../src/board/board-wiring.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';
import { isDockerBridgePeer, isDomainHost, klickWeg, herkunftText } from '../src/board/board-leitplanke.js';
import { deriveKarte } from '../src/board/board-karte.js';
import { BoardRateLimiter } from '../src/board/board-store.js';
import { klickSchluessel } from '../src/board/board-leitplanke.js';
import { createMockRouteContext } from './mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';

describe('klickWeg (pure)', () => {
  it('loopback without a domain host is lokal', () => {
    expect(klickWeg('127.0.0.1', '127.0.0.1:3459')).toBe('lokal');
    expect(klickWeg('::1', 'localhost:3459')).toBe('lokal');
    expect(klickWeg('::ffff:127.0.0.1', undefined)).toBe('lokal');
  });
  it('docker bridge peer plus a domain host is domain', () => {
    expect(klickWeg('172.18.0.3', 'board.example.org')).toBe('domain');
    expect(klickWeg('::ffff:172.17.0.2', 'Board.Example.org:443')).toBe('domain');
  });
  it('everything else is lokal, the weaker side', () => {
    expect(klickWeg('172.18.0.3', '127.0.0.1:3459')).toBe('lokal'); // bridge peer, no domain
    expect(klickWeg('172.18.0.3', undefined)).toBe('lokal');
    expect(klickWeg('127.0.0.1', 'board.example.org')).toBe('lokal'); // curl with a forged Host
    expect(klickWeg('192.168.1.20', 'board.example.org')).toBe('lokal'); // unknown peer
    expect(klickWeg(undefined, 'board.example.org')).toBe('lokal');
    expect(klickWeg('172.32.0.1', 'board.example.org')).toBe('lokal'); // outside 172.16/12
  });
  it('host and peer helpers', () => {
    expect(isDomainHost('a.b')).toBe(true);
    expect(isDomainHost('localhost')).toBe(false);
    expect(isDomainHost('x.localhost')).toBe(false);
    expect(isDomainHost('10.0.0.1:80')).toBe(false);
    expect(isDomainHost('[::1]:80')).toBe(false);
    expect(isDomainHost('bad host.example')).toBe(false);
    expect(isDockerBridgePeer('172.16.0.1')).toBe(true);
    expect(isDockerBridgePeer('172.31.255.1')).toBe(true);
    expect(isDockerBridgePeer('172.15.0.1')).toBe(false);
  });
  it('origin wording: api and lokal are red, domain is not', () => {
    expect(herkunftText('api', 'domain')).toMatchObject({ rot: true });
    expect(herkunftText('browser-ui', 'lokal')).toMatchObject({ rot: true });
    expect(herkunftText('browser-ui', 'domain')).toMatchObject({ rot: false });
    expect(herkunftText('browser-ui', undefined)).toMatchObject({ rot: false });
  });
});

describe('click route stores weg', () => {
  let app: FastifyInstance;
  let dir: string;
  let store: BoardStore;
  let limiter: BoardRateLimiter;
  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-leitplanke-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    const ctx = createMockRouteContext({ sessionId: AGENT });
    store = new BoardStore(dir);
    limiter = new BoardRateLimiter(3, 60_000);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: [{ uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'] }],
        }),
        stderr: '',
      }),
    });
    const service = new BoardService(store, tw, () => [...ctx.sessions.values()].map((x) => sessionView(x as never)));
    registerBoardRoutes(app, ctx as never, { store, service, limiter, nudger: { schedule: () => undefined } as never });
    installRouteErrorHandler(app);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const asAgent = { 'x-codeman-parent-session': AGENT };
  const ask = async () => {
    const m = multipartFile('l6.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const up = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/kopie',
      payload: m.body,
      headers: { ...asAgent, 'content-type': m.contentType },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/anfrage',
      headers: asAgent,
      payload: {
        aenderung: 'Kegel ohne Ringe',
        frage: 'Sind die Ringe weg?',
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', kopie: up.json().data.kopie }],
        ohneStand: { grund: 'Test ohne Code' },
        pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: [up.json().data.kopie.id] }],
      },
    });
    expect(res.statusCode).toBe(200);
    const id = res.json().data.id as string;
    // Joe's ok on the one check point, straight into the store: these tests are about the click's way.
    store.append({
      task: T1,
      station: 'urteil',
      text: 'p1 ok',
      autor: null,
      ort: 'Board',
      ref: id,
      urteil: { punkt: 'p1', wert: 'ok' },
      klick: { quelle: 'browser-ui', weg: 'domain' },
    });
    return id;
  };
  const click = (headers: Record<string, string>, remoteAddress: string, anfrage: string) =>
    app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers,
      remoteAddress,
      payload: { art: 'abnahme', ort: 'Board', anfrage },
    });
  const lastKlick = () =>
    store
      .read(T1)
      .filter((e) => e.klick)
      .pop()!.klick!;

  it('a session header is still refused', async () => {
    const id = await ask();
    expect((await click(asAgent, '127.0.0.1', id)).statusCode).toBe(403);
  });

  it('curl from 127.0.0.1 without board header: quelle api, weg lokal', async () => {
    const id = await ask();
    const r = await click({ host: '127.0.0.1:3459' }, '127.0.0.1', id);
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ quelle: 'api', weg: 'lokal' });
    expect(lastKlick()).toMatchObject({ quelle: 'api', weg: 'lokal' });
  });

  it('UI click through the proxy (bridge peer, domain host): weg domain', async () => {
    const id = await ask();
    const r = await click(
      { host: 'board.example.org', 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' },
      '172.18.0.3',
      id
    );
    expect(r.statusCode).toBe(200);
    expect(lastKlick()).toMatchObject({ quelle: 'browser-ui', weg: 'domain' });
  });

  it('UI click from loopback: browser-ui but lokal', async () => {
    const id = await ask();
    await click(
      { host: 'localhost:3459', 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' },
      '127.0.0.1',
      id
    );
    expect(lastKlick()).toMatchObject({ quelle: 'browser-ui', weg: 'lokal' });
  });

  it('the card view carries weg to the flow node', async () => {
    const id = await ask();
    await click({ host: 'board.example.org', 'x-codeman-board-ui': '1' }, '172.18.0.3', id);
    const d = (await app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    const nodes = JSON.stringify(d);
    expect(nodes).toContain('"klickWeg":"domain"');
  });

  /** The card's own head (a board-owned card), so a click can set its state. */
  const kopf = (status?: 'aktiv' | 'fertig') => {
    store.append({
      task: T1,
      station: 'karte',
      text: 'Kegel-Ringe',
      autor: null,
      karte: { titel: 'Kegel-Ringe', abt: 'welt', art: 'task', tags: ['agent'] },
      projekt: 'neon',
    } as never);
    if (status)
      store.append({ task: T1, station: 'status', text: status, autor: null, status: { wert: status } } as never);
  };
  const zustand = () => deriveKarte(store.read(T1))!;

  it('B7: an approval sets the card to fertig (no chips needed), a rework to aktiv', async () => {
    kopf('aktiv');
    const id = await ask();
    const ui = { host: 'board.example.org', 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
    expect((await click(ui, '172.18.0.3', id)).statusCode).toBe(200);
    expect(zustand()).toMatchObject({ status: 'fertig' });
    // a finished card is sent back: aktiv again
    const id2 = await ask();
    const r = await app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: ui,
      remoteAddress: '172.18.0.3',
      payload: { art: 'nachbessern', text: 'zu bunt', ort: 'Board', anfrage: id2 },
    });
    expect(r.statusCode).toBe(200);
    expect(zustand()).toMatchObject({ status: 'aktiv', fertigTs: null });
  });

  it('B7: a card without a board head gets no status line', async () => {
    const id = await ask();
    await click({ host: 'board.example.org', 'x-codeman-board-ui': '1' }, '172.18.0.3', id);
    expect(store.read(T1).some((e) => e.station === 'status')).toBe(false);
  });

  it('W6: callers on the machine cannot use up the budget of Joe clicks through the domain', async () => {
    const api = klickSchluessel('api', 'lokal');
    const joe = klickSchluessel('browser-ui', 'domain');
    expect(api).not.toBe(joe);
    for (let i = 0; i < 3; i++) expect(limiter.take(api)).toBe(true);
    expect(limiter.take(api)).toBe(false); // the local caller is throttled
    const id = await ask();
    const r = await click(
      { host: 'board.example.org', 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' },
      '172.18.0.3',
      id
    );
    expect(r.statusCode).toBe(200); // Joe is not
  });
});
