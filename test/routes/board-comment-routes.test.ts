/**
 * @fileoverview Plan Board annotations: routes (src/web/routes/board-comment-routes.ts) and the
 * delivery rules (src/board/board-comment-mailer.ts).
 *
 * Pins: a comment reaches the card's owner (task) or assignee (plan), never a cc; an unassigned
 * plan sends nothing; the author's own comment sends nothing; an owner without a session → the
 * coordinator; a sleeping owner gets it without a nudge; an awake one after the 2-min bundle;
 * nothing new while the last board post is still in the mailbox, then ONE summary line; an
 * expired unread post is re-sent once; seen via the mailbox or the first answer; done via CLI
 * or click; comments never touch a card's flow or owner.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { CommentMailer, DEBOUNCE_MS, lineFor } from '../../src/board/board-comment-mailer.js';
import { IMPORT_SESSION, deriveComments, herkunft } from '../../src/board/board-comments.js';
import { IMPORT_AUTOR } from '../../src/board/board-import.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '4e4e4e4e-1111-4111-8111-000000000002';
const T3 = '5d5d5d5d-1111-4111-8111-000000000003';

interface Harness {
  app: FastifyInstance;
  ctx: MockRouteContext;
  store: BoardStore;
  service: BoardService;
  dir: string;
  twTasks: Record<string, unknown>[];
  nudges: string[];
}

async function createHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'board-comment-'));
  const app = Fastify({ logger: false });
  const ctx = createMockRouteContext({ sessionId: OWNER });
  (ctx.sessions.get(OWNER) as unknown as { name: string }).name = 'welt-w2';
  for (const [id, name] of [
    [OTHER, 'ui-w1'],
    [KOORD, 'koord'],
  ]) {
    const s = createMockSession(id) as unknown as { name: string };
    s.name = name;
    ctx.sessions.set(id, s as never);
  }
  const store = new BoardStore(dir);
  const twTasks: Record<string, unknown>[] = [
    { uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
    { uuid: T2, description: 'Tacho', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
    { uuid: T3, description: 'Verwaist', project: 'neon.welt', tags: ['problem'], owner: 'weg-w9' },
  ];
  const tw = new TwSource({
    loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
    exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: twTasks }), stderr: '' }),
    ttlMs: 0,
  } as never);
  const service = new BoardService(store, tw, () => [...ctx.sessions.values()].map((x) => sessionView(x as never)));
  const nudges: string[] = [];
  registerBoardRoutes(app, ctx as never, {
    store,
    service,
    nudger: { schedule: (to: string) => void nudges.push(to) } as never,
    koordinator: () => ({ id: KOORD, name: 'koord', status: 'idle', suspended: false }),
  });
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
  return { app, ctx, store, service, dir, twTasks, nudges };
}

const asAgent = (id: string) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

describe('board annotations', () => {
  let h: Harness;
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });

  const comment = async (task: string, text: string, headers: Record<string, string> = asUi, ref?: string) => {
    const r = await h.app.inject({
      method: 'POST',
      url: `/api/board/${task}/kommentar`,
      headers,
      payload: { text, ...(ref ? { ref } : {}) },
    });
    return r;
  };

  it("Joe's comment on a node: stored with origin, card unchanged, not sent before the bundle ends", async () => {
    const fix = h.store.append({
      task: T1,
      station: 'fix',
      text: 'Decal-Offset',
      autor: { session: OWNER, name: 'welt-w2' },
    }).entry;
    const before = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    const r = await comment(T1.slice(0, 8), 'Bei 0:13 noch sichtbar', asUi, fix.id);
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ task: T1, an: 'welt-w2', hinweis: null });
    const after = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(after.flow.nodes).toEqual(before.flow.nodes);
    expect(after.card).toMatchObject({
      owner: before.card.owner,
      category: before.card.category,
      offeneAnmerkungen: 1,
    });
    expect(after.kommentare[0]).toMatchObject({ ref: fix.id, autor: null, quelle: 'browser-ui', status: 'offen' });
    // Awake owner: bundled, so nothing yet.
    expect(agentInbox.unseen(OWNER)).toHaveLength(0);
    // Bad ref, empty text, a header that resolves to no session: refused.
    expect((await comment(T1, 'x', asUi, T2)).statusCode).toBe(400);
    expect((await comment(T1, '  ')).statusCode).toBe(400);
    expect((await comment(T1, 'x', asAgent('ffffffff-0000-4000-8000-000000000000'))).statusCode).toBe(403);
  });

  it('routing: own comment and unassigned plan send nothing; owner without session → coordinator', async () => {
    const own = await comment(T1, 'Notiz an mich', asAgent(OWNER));
    expect(own.json().data).toMatchObject({ an: null, hinweis: 'eigene Anmerkung' });
    const orphan = await comment(T3, 'Wer macht das?');
    expect(orphan.json().data).toMatchObject({ an: 'koord', hinweis: 'weg-w9 hat keine Session' });
    const plan = await h.app.inject({
      method: 'POST',
      url: '/api/board/entwurf',
      headers: asUi,
      payload: { titel: 'Neuer Plan' },
    });
    const pid = plan.json().data.task as string;
    const onPlan = await comment(pid, 'Noch zu klären');
    expect(onPlan.json().data).toMatchObject({ an: null, hinweis: 'noch niemandem zugewiesen' });
    // An agent's comment on a foreign card goes to that card's owner.
    const foreign = await comment(T2, 'Siehe auch Kegel-Ringe', asAgent(OTHER));
    expect(foreign.json().data).toMatchObject({ an: 'welt-w2' });
  });

  it('answer, done and the open list (CLI view)', async () => {
    const kid = (await comment(T1, 'Bitte Video vom Regen')).json().data.kid as string;
    const mine = await h.app.inject({ method: 'GET', url: '/api/board/anmerkungen', headers: asAgent(OWNER) });
    expect(mine.json().data.anmerkungen).toHaveLength(1);
    expect(mine.json().data.anmerkungen[0]).toMatchObject({ kid, task: T1, wer: 'Joe', status: 'offen' });
    const none = await h.app.inject({ method: 'GET', url: '/api/board/anmerkungen', headers: asAgent(OTHER) });
    expect(none.json().data.anmerkungen).toHaveLength(0);
    const ans = await h.app.inject({
      method: 'POST',
      url: `/api/board/kommentar/${kid.slice(0, 8)}/antwort`,
      headers: asAgent(OWNER),
      payload: { text: 'Kommt heute Abend' },
    });
    expect(ans.statusCode).toBe(200);
    let d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.kommentare[0]).toMatchObject({ status: 'gesehen', antworten: [{ text: 'Kommt heute Abend' }] });
    const done = await h.app.inject({
      method: 'POST',
      url: `/api/board/kommentar/${kid}/erledigt`,
      headers: asUi,
      payload: {},
    });
    expect(done.statusCode).toBe(200);
    d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.kommentare[0]).toMatchObject({ status: 'erledigt', erledigt: { von: 'Joe' } });
    expect(d.card.offeneAnmerkungen).toBe(0);
    const again = await h.app.inject({ method: 'POST', url: `/api/board/kommentar/${kid}/erledigt`, headers: asUi });
    expect(again.statusCode).toBe(409);
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/board/kommentar/zzzz/erledigt', headers: asUi })).statusCode
    ).toBe(400);
  });

  it('imported Taskwarrior notes are shown but never open: not listed, not counted, not mailed', async () => {
    expect(IMPORT_SESSION).toBe(IMPORT_AUTOR.session);
    h.store.append({ task: T1, station: 'kommentar', text: 'plan: alte Notiz', autor: IMPORT_AUTOR });
    h.store.append({ task: T1, station: 'kommentar', text: 'next: noch eine', autor: IMPORT_AUTOR });
    const real = (await comment(T1, 'Echte Frage von Joe')).json().data.kid as string;
    const alle = await h.app.inject({ method: 'GET', url: '/api/board/anmerkungen?alle=1', headers: asAgent(OWNER) });
    expect(alle.json().data.anmerkungen.map((a: { kid: string }) => a.kid)).toEqual([real]);
    const d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.card.offeneAnmerkungen).toBe(1);
    expect(d.kommentare).toHaveLength(3);
    expect(d.kommentare.filter((k: { notiz?: boolean }) => k.notiz)).toHaveLength(2);
    expect(d.kommentare.find((k: { id: string }) => k.id === real).notiz).toBeUndefined();
    // The mailer counts only the real one.
    const sent: string[] = [];
    const now = Date.now() + DEBOUNCE_MS + 1000;
    const mailer = new CommentMailer({
      store: h.store,
      service: h.service,
      koordinator: () => ({ id: KOORD, name: 'koord', status: 'idle', suspended: false }),
      ttlMs: 12 * 3600_000,
      now: () => now,
      peek: () => [],
      send: (_to, text) => {
        sent.push(text);
        return `00000000-0000-4000-8000-${String(sent.length).padStart(12, '0')}`;
      },
    });
    mailer.tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/Anmerkungen an/);
    expect(sent[0]).toContain('Echte Frage');
  });

  it('owner name carried by two sessions: marked mehrdeutig (no jump in the UI), one session: not', async () => {
    let d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.card.owner).toMatchObject({ name: 'welt-w2', session: { id: OWNER } });
    expect(d.card.owner.mehrdeutig).toBeUndefined();
    const twin = createMockSession('eeeeeeee-5555-4555-8555-555555555555') as unknown as { name: string };
    twin.name = 'Welt-W2';
    h.ctx.sessions.set('eeeeeeee-5555-4555-8555-555555555555', twin as never);
    d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.card.owner.mehrdeutig).toBe(2);
  });

  it('import card: owner from its zustaendig line, never "Import aus Taskwarrior"', async () => {
    const T4 = '6c6c6c6c-1111-4111-8111-000000000004';
    h.twTasks.push({ uuid: T4, description: 'Ohne Owner in TW', project: 'neon.welt', tags: [] });
    const kopf = { titel: 'Ohne Owner in TW', abt: 'welt', art: 'task' as const, tw: T4 };
    h.store.append({ task: T4, station: 'karte', karte: kopf, text: 'Import aus Taskwarrior', autor: IMPORT_AUTOR });
    let d = (await h.app.inject({ method: 'GET', url: `/api/board/${T4}` })).json().data;
    expect(d.card.owner).toBeNull();
    h.store.append({
      task: T4,
      station: 'zustaendig',
      zustaendig: { session: null, name: 'welt-w2' },
      text: 'Zuständig: welt-w2',
      autor: IMPORT_AUTOR,
    });
    d = (await h.app.inject({ method: 'GET', url: `/api/board/${T4}` })).json().data;
    expect(d.card.owner).toMatchObject({ name: 'welt-w2', session: { id: OWNER } });
  });

  it('who may close: Joe, the author or the recipient; a third party may answer but that is not "seen"', async () => {
    const kid = (await comment(T1, 'Für welt-w2')).json().data.kid as string;
    const post = (url: string, headers: Record<string, string>, payload: unknown = {}) =>
      h.app.inject({ method: 'POST', url, headers, payload: payload as never });
    // ui-w1 is neither author nor recipient.
    expect((await post(`/api/board/kommentar/${kid}/erledigt`, asAgent(OTHER))).statusCode).toBe(403);
    expect(
      (await post(`/api/board/kommentar/${kid}/antwort`, asAgent(OTHER), { text: 'Ich weiß was' })).statusCode
    ).toBe(200);
    let d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.kommentare[0].status).toBe('offen');
    // The recipient may close it.
    expect((await post(`/api/board/kommentar/${kid}/erledigt`, asAgent(OWNER))).statusCode).toBe(200);
    // The author of an agent comment may close their own.
    const own = (await comment(T2, 'Siehe Tacho', asAgent(OTHER))).json().data.kid as string;
    expect((await post(`/api/board/kommentar/${own}/erledigt`, asAgent(OTHER))).statusCode).toBe(200);
    d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.kommentare[0]).toMatchObject({ status: 'erledigt', erledigt: { von: 'welt-w2' } });
    // A stale session header never lists everyone's comments.
    const stale = await h.app.inject({
      method: 'GET',
      url: '/api/board/anmerkungen',
      headers: asAgent('ffffffff-0000-4000-8000-000000000000'),
    });
    expect(stale.statusCode).toBe(403);
  });

  it('wiring: the real inbox ack reaches the mailer, the comment becomes "gesehen"', async () => {
    (h.ctx.sessions.get(OWNER) as unknown as { suspendedAt: number }).suspendedAt = Date.now();
    const kid = (await comment(T1, 'Schlafend zugestellt')).json().data.kid as string;
    const msgs = agentInbox.read(OWNER, { receiver: false }).messages;
    expect(msgs).toHaveLength(1);
    expect(h.nudges).not.toContain(OWNER);
    agentInbox.ack(OWNER, [msgs[0].id]);
    await comment(T2, 'löst einen Lauf aus', asAgent(OWNER));
    const d = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
    expect(d.kommentare.find((k: { id: string }) => k.id === kid).status).toBe('gesehen');
  });

  it('annotations have their own cap: a full discussion never blocks the flow', async () => {
    for (let i = 0; i < 300; i++) h.store.append({ task: T1, station: 'kommentar', text: `k${i}`, autor: null });
    expect(() => h.store.append({ task: T1, station: 'kommentar', text: 'zu viel', autor: null })).toThrow(/300/);
    expect(() =>
      h.store.append({ task: T1, station: 'fix', text: 'Fix', autor: { session: OWNER, name: 'welt-w2' } })
    ).not.toThrow();
  });

  describe('delivery', () => {
    let now: number;
    let sent: { to: string; text: string; nudge: boolean; id: string }[];
    let pending: Map<string, { id: string; seen: boolean }[]>;
    let mailer: CommentMailer;
    let n: number;

    beforeEach(() => {
      now = Date.parse('2026-11-29T12:00:00Z');
      sent = [];
      pending = new Map();
      n = 0;
      mailer = new CommentMailer({
        store: h.store,
        service: h.service,
        koordinator: () => ({ id: KOORD, name: 'koord', status: 'idle', suspended: false }),
        ttlMs: 12 * 3600_000,
        now: () => now,
        peek: (s) => pending.get(s) ?? [],
        send: (to, text, { nudge }) => {
          const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
          sent.push({ to, text, nudge, id });
          pending.set(to, [...(pending.get(to) ?? []), { id, seen: false }]);
          return id;
        },
      });
    });

    const joe = (task: string, text: string) =>
      h.store.append({ task, station: 'kommentar', text, autor: null, klick: { quelle: 'browser-ui' } });

    it('a comment without the UI marking is "über API", never Joe (Spieltest 1)', () => {
      h.store.append({ task: T1, station: 'kommentar', text: 'Von außen', autor: null, klick: { quelle: 'api' } });
      const k = deriveComments(h.store.read(T1)).at(-1)!;
      const line = lineFor([{ card: { task: T1 } as never, entries: h.store.read(T1), k }]);
      expect(line).toContain('(über API, Anmerkung)');
      expect(line).toMatch(/\| Herkunft: nicht Joe \(API\)$/);
      expect(line).not.toContain('Joe,');
    });

    it('awake owner: one bundled line after 2 min; nothing more while it is in the mailbox; then one summary', async () => {
      // Store timestamps are real time; let the mailer's clock run relative to them.
      now = Date.now();
      joe(T1, 'Erstens');
      joe(T1, 'Zweitens');
      expect(mailer.tick().sent).toHaveLength(0);
      now += DEBOUNCE_MS + 1000;
      const first = mailer.tick();
      expect(first.sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: OWNER, nudge: true });
      expect(sent[0].text).toBe('[Board] 2 Anmerkungen an 1 Karte offen: codeman agent board anmerkungen');
      // New comments on two cards while that post is unread: held.
      joe(T1, 'Drittens');
      joe(T2, 'Viertens');
      now += DEBOUNCE_MS + 1000;
      expect(mailer.tick().held).toContain(OWNER);
      expect(sent).toHaveLength(1);
      // Seen but not acked: still held, but recorded as seen.
      pending.set(OWNER, [{ id: sent[0].id, seen: true }]);
      const t = mailer.tick();
      expect(t.held).toContain(OWNER);
      expect(t.seen).toHaveLength(2);
      // Acked: one line for both cards.
      pending.set(OWNER, []);
      mailer.tick();
      expect(sent).toHaveLength(2);
      expect(sent[1].text).toBe('[Board] 2 Anmerkungen an 2 Karten offen: codeman agent board anmerkungen');
      const ks = deriveComments(h.store.read(T1));
      expect(ks.map((k) => k.status)).toEqual(['gesehen', 'gesehen', 'offen']);
    });

    it('sleeping owner: sent at once without a nudge; an expired unread post is re-sent once, never twice', async () => {
      (h.ctx.sessions.get(OWNER) as unknown as { suspendedAt: number }).suspendedAt = Date.now();
      now = Date.now();
      joe(T1, 'Nur eine');
      mailer.tick();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ to: OWNER, nudge: false });
      expect(sent[0].text).toMatch(
        /^\[Board\] 3f2a91c0: Nur eine \(Joe, Anmerkung\) \| antworten: codeman agent board antwort [0-9a-f]{8} "…" \| Herkunft: Joe \(Browser\)$/
      );
      // The post expires unread (dropped from the mailbox after the TTL).
      pending.set(OWNER, []);
      now += 12 * 3600_000 + 1000;
      const re = mailer.tick();
      expect(re.sent).toHaveLength(1);
      expect(re.sent[0].erneut).toBe(true);
      pending.set(OWNER, []);
      now += 12 * 3600_000 + 1000;
      expect(mailer.tick().sent).toHaveLength(0);
      expect(sent).toHaveLength(2);
    });

    it('one post over two cards: an ack marks both seen; a post lost without ack is re-sent once (both cards)', async () => {
      now = Date.now();
      joe(T1, 'Karte eins');
      joe(T2, 'Karte zwei');
      now += DEBOUNCE_MS + 1000;
      mailer.tick();
      expect(sent).toHaveLength(1);
      // Acked by the receiver: both cards' comments become "gesehen", nothing is re-sent.
      mailer.noteAcked([sent[0].id]);
      pending.set(OWNER, []);
      expect(mailer.tick().seen).toHaveLength(2);
      expect(deriveComments(h.store.read(T1))[0].status).toBe('gesehen');
      expect(deriveComments(h.store.read(T2))[0].status).toBe('gesehen');
      expect(sent).toHaveLength(1);
      // A second bundle vanishes WITHOUT an ack (restart without persistence, session deleted):
      // not "gesehen", but re-sent once, covering both cards.
      joe(T1, 'drei');
      joe(T2, 'vier');
      now += DEBOUNCE_MS + 1000;
      mailer.tick();
      expect(sent).toHaveLength(2);
      pending.set(OWNER, []);
      const re = mailer.tick();
      expect(re.seen).toHaveLength(0);
      expect(re.sent).toHaveLength(1);
      expect(re.sent[0]).toMatchObject({ erneut: true });
      expect(re.sent[0].kids).toHaveLength(2);
      expect(deriveComments(h.store.read(T1))[1].status).toBe('offen');
    });

    it('a post lost twice does not silence the recipient: new comments still go out', async () => {
      (h.ctx.sessions.get(OWNER) as unknown as { suspendedAt: number }).suspendedAt = Date.now();
      now = Date.now();
      joe(T1, 'eins');
      mailer.tick();
      pending.set(OWNER, []);
      mailer.tick(); // lost → re-sent once
      pending.set(OWNER, []);
      expect(mailer.tick().sent).toHaveLength(0); // lost again: stays on the card
      joe(T2, 'neu');
      const t = mailer.tick();
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0].text).toContain('neu');
    });

    it('answered before delivery: no post; a re-send carries only unseen comments; a fresh one keeps its own re-send', async () => {
      now = Date.now();
      const a = joe(T1, 'schon beantwortet').entry;
      h.store.append({ task: T1, station: 'gesehen', text: 'Gesehen', autor: null, kids: [a.id] });
      now += DEBOUNCE_MS + 1000;
      expect(mailer.tick().sent).toHaveLength(0);
      // A bundle of two; one gets seen (answered) while pending; then the post is lost.
      const b = joe(T1, 'b').entry;
      joe(T1, 'c');
      now += DEBOUNCE_MS + 1000;
      mailer.tick();
      expect(sent).toHaveLength(1);
      h.store.append({ task: T1, station: 'gesehen', text: 'Gesehen', autor: null, kids: [b.id] });
      pending.set(OWNER, []);
      const fresh = joe(T2, 'frisch').entry;
      const re = mailer.tick();
      expect(re.sent).toHaveLength(1);
      // Only "c" is re-sent; the fresh comment rides along, nudges, and is recorded as first delivery.
      expect(re.sent[0].kids).toHaveLength(2);
      expect(re.sent[0].kids).not.toContain(b.id);
      expect(sent[1].nudge).toBe(true);
      const kf = deriveComments(h.store.read(T2)).find((k) => k.id === fresh.id)!;
      expect(kf.zugestellt).toMatchObject({ erneut: false });
      // That post is lost too: "c" stays on the card, the fresh comment gets its one re-send.
      pending.set(OWNER, []);
      const re2 = mailer.tick();
      expect(re2.sent).toHaveLength(1);
      expect(re2.sent[0].kids).toEqual([fresh.id]);
    });

    it('an older lost post keeps its re-send when the old owner got a newer post meanwhile', async () => {
      h.twTasks[2].owner = 'ui-w1';
      await h.service.snapshot();
      now = Date.now();
      const c1 = joe(T1, 'c1').entry;
      joe(T3, 'für ui-w1');
      now += DEBOUNCE_MS + 1000;
      mailer.tick();
      const p1 = sent.find((x) => x.to === OWNER)!;
      const px = sent.find((x) => x.to === OTHER)!;
      expect(p1 && px).toBeTruthy();
      // P1 is lost; T1 moves to ui-w1, who still has an unacked post; welt-w2 gets a fresh one.
      pending.set(OWNER, []);
      h.twTasks[0].owner = 'ui-w1';
      await h.service.snapshot();
      joe(T2, 'frisch');
      now += DEBOUNCE_MS + 1000;
      const t = mailer.tick();
      expect(t.held).toContain(OTHER);
      expect(t.sent.map((x) => x.to)).toEqual([OWNER]);
      // ui-w1 acks: c1 is re-sent to the new owner, although welt-w2's newest post is another one.
      mailer.noteAcked([px.id]);
      pending.set(OTHER, []);
      const t2 = mailer.tick();
      expect(t2.sent).toHaveLength(1);
      expect(t2.sent[0]).toMatchObject({ to: OTHER, kids: [c1.id], erneut: true });
    });

    it('a re-send whose record cannot be written is never sent again', async () => {
      (h.ctx.sessions.get(OWNER) as unknown as { suspendedAt: number }).suspendedAt = Date.now();
      now = Date.now();
      joe(T1, 'eins');
      mailer.tick();
      pending.set(OWNER, []);
      const append = h.store.append.bind(h.store);
      h.store.append = ((input: Parameters<typeof append>[0]) => {
        if (input.station === 'zugestellt') throw new Error('disk full');
        return append(input);
      }) as typeof h.store.append;
      expect(mailer.tick().sent).toHaveLength(1); // the one re-send, unrecorded
      pending.set(OWNER, []);
      expect(mailer.tick().sent).toHaveLength(0);
      expect(mailer.tick().sent).toHaveLength(0);
      expect(sent).toHaveLength(2);
    });

    it('a long comment is cut to one line of 200 characters', () => {
      const long = 'x'.repeat(500);
      h.store.append({ task: T1, station: 'kommentar', text: `a\n\n${long}`, autor: null });
      const entries = h.store.read(T1);
      const k = deriveComments(entries)[0];
      const card = h.service.cardNow(T1)!.card;
      const line = lineFor([{ card, entries, k }]);
      expect(line).not.toContain('\n');
      expect(line).toContain(`a ${'x'.repeat(197)}…`);
    });

    it('flush (shutdown) skips the bundle; nothing is routed before Taskwarrior was read', async () => {
      now = Date.now();
      joe(T1, 'Kurz vor dem Neustart');
      expect(mailer.tick({ flush: true }).sent).toHaveLength(1);
      const fresh = new BoardService(
        h.store,
        new TwSource({ loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }), ttlMs: 0 } as never),
        () => []
      );
      const m2 = new CommentMailer({
        store: h.store,
        service: fresh,
        ttlMs: 1,
        peek: () => [],
        send: () => 'x',
      });
      joe(T2, 'noch nicht');
      expect(m2.tick({ flush: true }).sent).toHaveLength(0);
    });
  });

  it('Review Spieltest 1 K1: the origin of a comment carries its way (domain or lokal)', () => {
    expect(herkunft({ autor: null, quelle: 'browser-ui', weg: 'domain' })).toBe('Herkunft: Joe (Browser) · domain');
    expect(herkunft({ autor: null, klick: { quelle: 'api', weg: 'lokal' } })).toBe('Herkunft: nicht Joe (API) · lokal');
    expect(herkunft({ autor: null, quelle: 'browser-ui' })).toBe('Herkunft: Joe (Browser)');
    expect(herkunft({ autor: { session: 's', name: 'welt-w2' }, weg: 'domain' })).toBe('Herkunft: Session welt-w2');
  });
});
