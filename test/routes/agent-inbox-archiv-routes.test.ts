/**
 * @fileoverview `GET /api/agent-inbox/archiv` (src/web/routes/inbox-routes.ts): the filters and every 400, newest first, read only (no
 * other method, no way to delete or change), who sees which line (review W1: single-user everything; multi-user the owner of the receiver
 * OR of the sender as recorded at post time, an admin all, also after the session is gone), masked text, and the posts that really come
 * through the mailbox routes land in it (also an acknowledged one, also the user's "from user").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { registerInboxRoutes } from '../../src/web/routes/inbox-routes.js';
import { INBOX_POST_BODY_LIMIT, MAX_MESSAGE_BYTES, agentInbox } from '../../src/web/agent-inbox.js';
import { AgentInboxArchiv, MAX_ARCHIV_ZEILE } from '../../src/web/agent-inbox-archiv.js';
import { MASKE } from '../../src/web/agent-inbox-archiv-maske.js';
import { sessionWaits } from '../../src/web/session-wait-registry.js';
import { httpStatusForErrorCode, type ApiErrorCode, type AuthUser } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const A = 'aaaaaaaa-1111-4111-8111-111111111111'; // alice's
const B = 'bbbbbbbb-2222-4222-8222-222222222222'; // bob's
const C = 'cccccccc-3333-4333-8333-333333333333'; // alice's
let currentUser: AuthUser | undefined;

describe('GET /api/agent-inbox/archiv', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let archiv: AgentInboxArchiv;
  let owner: Record<string, string | undefined>;
  let datenDir: string;

  beforeEach(async () => {
    // The archive is append-only and never cleaned: every test gets a data dir of its own.
    datenDir = mkdtempSync(join(tmpdir(), 'archiv-route-'));
    process.env.CODEMAN_DATA_DIR = datenDir;
    agentInbox.resetForTests();
    currentUser = undefined;
    delete process.env.CODEMAN_MULTIUSER;
    owner = {};
    archiv = new AgentInboxArchiv({ ownerOf: (id) => (process.env.CODEMAN_MULTIUSER === '1' ? owner[id] : undefined) });
    agentInbox.onPost((e) => archiv.schreibe(e));
    app = Fastify({ logger: false });
    await app.register(fastifyCookie);
    ctx = createMockRouteContext({ sessionId: A });
    for (const id of [B, C]) ctx.sessions.set(id, createMockSession(id) as never);
    app.decorateRequest('authUser', undefined);
    app.addHook('onRequest', async (req) => {
      req.authUser = currentUser;
    });
    registerInboxRoutes(app, ctx as never);
    app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
      const p = payload as { success?: unknown; errorCode?: unknown } | null;
      if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string')
        reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
      done(null, payload);
    });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    sessionWaits.cancelEverything();
    delete process.env.CODEMAN_MULTIUSER;
    agentInbox.resetForTests();
    delete process.env.CODEMAN_DATA_DIR;
    rmSync(datenDir, { recursive: true, force: true });
  });

  const get = async (query = '') => {
    await archiv.flush();
    const r = await app.inject({ method: 'GET', url: `/api/agent-inbox/archiv${query ? `?${query}` : ''}` });
    return { status: r.statusCode, body: r.json() as any, headers: r.headers };
  };
  const texte = (b: any) => b.data.zeilen.map((z: any) => z.text);

  it('lists what was posted, newest first, with the shape of a line (no owners)', async () => {
    agentInbox.post(A, B, 'erste');
    await new Promise((r) => setTimeout(r, 5));
    agentInbox.post(B, null, 'zweite');
    const { status, body, headers } = await get();
    expect(status).toBe(200);
    expect(headers['cache-control']).toBe('no-store');
    expect(texte(body)).toEqual(['zweite', 'erste']);
    expect(body.data.zeilen[0]).toMatchObject({ v: 1, von: 'user', an: B, text: 'zweite', maskiert: 0 });
    expect(body.data).toMatchObject({ kaputt: 0, dateien: 1 });
    expect(JSON.stringify(body)).not.toMatch(/Owner/);
  });

  it('an acknowledged message, a cleared inbox and a deleted session do not remove it from the archive', async () => {
    const m = agentInbox.post(A, B, 'bleibt') as { message: { id: string } };
    agentInbox.post(A, B, 'auch');
    agentInbox.ack(A, [m.message.id]);
    agentInbox.clear(A);
    agentInbox.drop(A);
    expect(texte((await get()).body).sort()).toEqual(['auch', 'bleibt']);
  });

  it("posts that go through the MAILBOX ROUTES land in it, the user's too (from: user), and an ack changes nothing", async () => {
    const post = (to: string, text: string, from?: string) =>
      app.inject({
        method: 'POST',
        url: `/api/sessions/${to}/inbox`,
        payload: { text },
        headers: from ? { 'x-codeman-parent-session': from } : {},
      });
    expect((await post(A, 'von Joe')).statusCode).toBe(200);
    const r = (await post(A, 'von B', B)).json().data.message.id as string;
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${A}/inbox/ack`,
      payload: { ids: [r] },
      headers: { 'x-codeman-parent-session': A },
    });
    const { body } = await get();
    expect(body.data.zeilen.map((z: any) => [z.von === 'user' ? 'user' : z.von.slice(0, 8), z.text])).toEqual(
      expect.arrayContaining([
        ['user', 'von Joe'],
        ['bbbbbbbb', 'von B'],
      ])
    );
    expect((await get('von=user')).body.data.zeilen.map((z: any) => z.text)).toEqual(['von Joe']);
  });

  it('a message too large for the mailbox is REFUSED by the route (400) and still archived WHOLE: 40 KiB and the largest the route lets through are found by their end', async () => {
    const post = (text: string) =>
      app.inject({
        method: 'POST',
        url: `/api/sessions/${A}/inbox`,
        payload: { text },
        headers: { 'x-codeman-parent-session': B },
      });
    const k40 = `${'k'.repeat(40 * 1024)} ENDE-KLEIN-815`;
    const maxRoute = `${'n'.repeat(4 * 16_384 - 30)} ENDE-GROESSTE-ROUTE-007`; // the route's own schema allows 4 x 16 KiB characters
    expect(maxRoute.length).toBeLessThanOrEqual(4 * 16_384);
    for (const t of [k40, maxRoute]) {
      const r = await post(t);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/larger than/);
    }
    expect(agentInbox.pendingCount(A)).toBe(0);
    const klein = (await get('suche=ende-klein-815')).body.data;
    expect(klein.kaputt).toBe(0);
    expect(klein.zeilen).toHaveLength(1);
    expect(klein.zeilen[0]).toMatchObject({ abgelehnt: 'message-too-large', text: k40 });
    const gross = (await get('suche=ende-groesste-route-007')).body.data;
    expect(gross.zeilen).toHaveLength(1);
    expect(gross.zeilen[0]).toMatchObject({ abgelehnt: 'message-too-large', text: maxRoute });
  });
  it('a post straight into the mailbox (a caller other than the route) up to the line limit is archived whole and read back', async () => {
    const riesig = `${'r'.repeat(INBOX_POST_BODY_LIMIT - 5000)} ENDE-RIESIG-42`;
    expect(agentInbox.post(A, B, riesig).ok).toBe(false);
    const r = (await get('suche=ende-riesig-42')).body.data;
    expect(r.kaputt).toBe(0);
    expect(r.zeilen).toHaveLength(1);
    expect(r.zeilen[0].text).toBe(riesig);
  });
  it('a VALID 16 KiB message made of control characters (each a six-byte escape in the JSON body) is accepted: the body limit does not refuse it', async () => {
    const esc = String.fromCharCode(27).repeat(MAX_MESSAGE_BYTES);
    const r = await app.inject({
      method: 'POST',
      url: `/api/sessions/${A}/inbox`,
      payload: { text: esc },
      headers: { 'x-codeman-parent-session': B },
    });
    expect(r.statusCode).toBe(200);
    expect(agentInbox.pendingCount(A)).toBe(1);
    const z = (await get()).body.data.zeilen;
    expect(z).toHaveLength(1);
    expect(z[0].text).toBe(esc);
    expect(z[0].abgelehnt).toBeUndefined();
  });
  it('the largest text the schema allows, all control characters (a body of about 6 x 64 KiB), passes the body limit, is REFUSED as too large (400) and archived whole and read back', async () => {
    const esc = String.fromCharCode(27);
    const text = `${esc.repeat(4 * MAX_MESSAGE_BYTES - 40)} ENDE-ESC-9`;
    expect(text.length).toBeLessThanOrEqual(4 * MAX_MESSAGE_BYTES);
    const body = JSON.stringify({ text });
    expect(Buffer.byteLength(body)).toBeGreaterThan(6 * 60_000);
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(INBOX_POST_BODY_LIMIT);
    const r = await app.inject({
      method: 'POST',
      url: `/api/sessions/${A}/inbox`,
      payload: body,
      headers: { 'content-type': 'application/json', 'x-codeman-parent-session': B },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(/larger than/);
    const g = (await get('suche=ende-esc-9')).body.data;
    expect(g.kaputt).toBe(0);
    expect(g.zeilen).toHaveLength(1);
    expect(g.zeilen[0]).toMatchObject({ abgelehnt: 'message-too-large', text });
    expect(JSON.stringify(g.zeilen[0]).length).toBeLessThanOrEqual(MAX_ARCHIV_ZEILE);
  });
  it('a body just over the limit is refused with 413 before anything else, and nothing is archived', async () => {
    const r2 = await app.inject({
      method: 'POST',
      url: `/api/sessions/${A}/inbox`,
      payload: JSON.stringify({ text: 'x', pad: 'p'.repeat(INBOX_POST_BODY_LIMIT) }),
      headers: { 'content-type': 'application/json', 'x-codeman-parent-session': B },
    });
    expect(r2.statusCode).toBe(413);
    expect((await get()).body.data.zeilen).toEqual([]);
  });
  it("a text over the route's own schema limit never reaches the mailbox (400 from the validation): it is not a mailbox post and is not archived", async () => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/sessions/${A}/inbox`,
      payload: { text: 'v'.repeat(4 * 16_384 + 1) },
      headers: { 'x-codeman-parent-session': B },
    });
    expect(r.statusCode).toBe(400);
    expect((await get()).body.data.zeilen).toEqual([]);
  });
  it('a body over the limit never reaches the mailbox: Fastify refuses it (413) and nothing is archived', async () => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/sessions/${A}/inbox`,
      payload: { text: 'x'.repeat(INBOX_POST_BODY_LIMIT + 10) },
      headers: { 'x-codeman-parent-session': B },
    });
    expect(r.statusCode).toBe(413);
    expect((await get()).body.data.zeilen).toEqual([]);
  });

  it('filters: suche (case-insensitive), von, an (`user` or an id prefix), seit, n', async () => {
    agentInbox.post(A, B, 'Der Build ist GRÜN');
    agentInbox.post(C, null, 'rot');
    agentInbox.post(A, C, 'blau');
    expect(texte((await get('suche=grün')).body)).toEqual(['Der Build ist GRÜN']);
    expect(texte((await get('von=user')).body)).toEqual(['rot']);
    expect(texte((await get('von=cccccccc')).body)).toEqual(['blau']);
    expect(texte((await get(`an=${C}`)).body)).toEqual(['rot']);
    expect(texte((await get('an=aaaaaaaa&von=bbbbbbbb')).body)).toEqual(['Der Build ist GRÜN']);
    expect((await get('seit=2999-01-01')).body.data.zeilen).toEqual([]);
    expect((await get('seit=2000-01-01')).body.data.zeilen).toHaveLength(3);
    expect((await get('n=2')).body.data.zeilen).toHaveLength(2);
    expect((await get('suche=nirgends')).body.data).toMatchObject({ zeilen: [], kaputt: 0 });
  });
  it('the default time window is 30 days: an older line is not listed without `seit`, and is with it', async () => {
    const vor40 = Date.now() - 40 * 24 * 3_600_000;
    archiv.schreibe({
      id: '00000000-0000-4000-8000-000000000001',
      to: A,
      from: B,
      text: 'alt',
      createdAt: vor40,
      quiet: false,
      bytes: 3,
    });
    agentInbox.post(A, B, 'neu');
    expect(texte((await get()).body)).toEqual(['neu']);
    expect(texte((await get(`seit=${new Date(vor40 - 1000).toISOString()}`)).body)).toEqual(['neu', 'alt']);
  });
  it('n: 500 is the most; the default is 50', async () => {
    for (let i = 0; i < 60; i++)
      archiv.schreibe({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        to: A,
        from: B,
        text: `m${i}`,
        createdAt: Date.now() - i,
        quiet: false,
        bytes: 2,
      });
    expect((await get()).body.data.zeilen).toHaveLength(50);
    expect((await get('n=500')).body.data.zeilen).toHaveLength(60);
    expect((await get('n=1')).body.data.zeilen).toHaveLength(1);
  });

  it.each([
    ['suche=' + 'x'.repeat(201), 'suche: at most 200'],
    ['von=abc', 'von:'],
    ['an=ZZZZZZZZ', 'an:'],
    ['von=' + 'a'.repeat(37), 'von:'],
    ['seit=gestern', 'seit:'],
    ['seit=12', 'seit:'],
    ['n=0', 'n:'],
    ['n=501', 'n:'],
    ['n=-1', 'n:'],
    ['n=1.5', 'n:'],
    ['n=abc', 'n:'],
    ['suche=a&suche=b', 'each parameter once'],
    ['n=1&n=2', 'each parameter once'],
  ])('400 for %s', async (query, grund) => {
    const r = await get(query);
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ success: false, errorCode: 'INVALID_INPUT' });
    expect(r.body.error).toContain(grund);
  });

  it('READ ONLY: POST, PUT, PATCH and DELETE on the route are not routes; nothing about the archive can be changed through a route', async () => {
    agentInbox.post(A, B, 'x');
    await archiv.flush();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const r = await app.inject({ method, url: '/api/agent-inbox/archiv', payload: {} });
      expect([404, 405], method).toContain(r.statusCode);
    }
    for (const url of [
      '/api/agent-inbox/archiv/2026-12',
      '/api/agent-inbox/archiv/clear',
      '/api/agent-inbox/archiv/x',
    ]) {
      for (const method of ['GET', 'POST', 'DELETE'] as const)
        expect((await app.inject({ method, url })).statusCode, `${method} ${url}`).toBe(404);
    }
    expect(texte((await get()).body)).toEqual(['x']);
  });

  it('the secrets of a posted message are masked in the file AND in the answer', async () => {
    agentInbox.post(A, B, 'Bearer abcdefgh' + '12345 und ' + ['gh', 'p_', 'Aa1Bb2Cc3D'.repeat(4)].join(''));
    const { body } = await get();
    expect(body.data.zeilen[0].text).toBe(`Bearer ${MASKE} und ${MASKE}`);
    expect(body.data.zeilen[0].maskiert).toBe(2);
    expect((await get('suche=abcdefgh' + '12345')).body.data.zeilen).toEqual([]); // the original is not searchable either
  });

  describe('W1: who may read which line', () => {
    const mu = () => {
      process.env.CODEMAN_MULTIUSER = '1';
      owner = { [A]: 'alice', [B]: 'bob', [C]: 'alice' };
    };

    it('single-user mode: every caller sees every line', async () => {
      owner = { [A]: 'alice', [B]: 'bob' };
      agentInbox.post(A, B, 'x');
      agentInbox.post(B, A, 'y');
      expect(texte((await get()).body).sort()).toEqual(['x', 'y']);
    });
    it("multi-user: alice does not see what concerns only bob, bob does not see alice's; each sees what touches their own session", async () => {
      mu();
      agentInbox.post(A, C, 'alice an alice');
      agentInbox.post(B, null, 'Joe an bob');
      currentUser = { username: 'alice', role: 'user' };
      expect(texte((await get()).body)).toEqual(['alice an alice']);
      currentUser = { username: 'bob', role: 'user' };
      expect(texte((await get()).body)).toEqual(['Joe an bob']);
    });
    it("multi-user: a line is visible when the caller may see the receiver's OR the sender's owner", async () => {
      mu();
      agentInbox.post(B, A, 'alice an bob'); // sender alice, receiver bob
      currentUser = { username: 'alice', role: 'user' };
      expect(texte((await get()).body)).toEqual(['alice an bob']);
      currentUser = { username: 'bob', role: 'user' };
      expect(texte((await get()).body)).toEqual(['alice an bob']);
      currentUser = { username: 'carol', role: 'user' };
      expect(texte((await get()).body)).toEqual([]);
    });
    it('multi-user: an admin sees all', async () => {
      mu();
      agentInbox.post(A, C, 'a');
      agentInbox.post(B, null, 'b');
      currentUser = { username: 'root', role: 'admin' };
      expect(texte((await get()).body).sort()).toEqual(['a', 'b']);
    });
    it("multi-user: after the sessions are DELETED alice still does not see bob's lines (the owners were recorded at post time)", async () => {
      mu();
      agentInbox.post(B, null, 'Joe an bob');
      agentInbox.post(A, C, 'alice an alice');
      await archiv.flush();
      ctx.sessions.delete(B);
      ctx.sessions.delete(A);
      delete owner[B];
      delete owner[A];
      agentInbox.drop(B);
      agentInbox.drop(A);
      currentUser = { username: 'alice', role: 'user' };
      expect(texte((await get()).body)).toEqual(['alice an alice']);
      currentUser = { username: 'bob', role: 'user' };
      expect(texte((await get()).body)).toEqual(['Joe an bob']);
    });
    it('multi-user: a line without any owner (single-user days, an old session) is for an admin only; a plain caller sees nothing of it', async () => {
      mu();
      owner = {};
      agentInbox.post(A, B, 'ohne Owner');
      currentUser = { username: 'alice', role: 'user' };
      expect(texte((await get()).body)).toEqual([]);
      currentUser = { username: 'root', role: 'admin' };
      expect(texte((await get()).body)).toEqual(['ohne Owner']);
    });
    it("multi-user: the filters apply on top of the rights (alice's search does not find bob's text)", async () => {
      mu();
      agentInbox.post(B, null, 'geheimes Thema');
      currentUser = { username: 'alice', role: 'user' };
      expect((await get('suche=geheimes')).body.data.zeilen).toEqual([]);
      expect((await get('an=bbbbbbbb')).body.data.zeilen).toEqual([]);
    });
  });
});
