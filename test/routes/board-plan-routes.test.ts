/**
 * @fileoverview Problem board plan phase (src/web/routes/board-plan-routes.ts) via app.inject().
 *
 * Pins: drafts, uploads and assignments are board clicks (refused from a session) with their
 * origin recorded; attachments are type-checked and stored only under two uuids; an assignment
 * posts to the recipient with cc to the GF; only the assignee (or the coordinator) accepts,
 * once; an accepted draft merges into its Taskwarrior task's card; one reminder after 2 h.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { remindOverdue } from '../../src/web/routes/board-plan-routes.js';
import { multipartFile } from '../../src/cli-agent-board.js';
import { BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
const GF = 'eeeeeeee-5555-4555-8555-555555555555';
const TWNEW = '7a7a7a7a-9999-4999-8999-000000000009';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

interface Harness {
  app: FastifyInstance;
  ctx: MockRouteContext;
  store: BoardStore;
  dir: string;
  twTasks: Record<string, unknown>[];
  deps: Parameters<typeof registerBoardRoutes>[2];
}

async function createHarness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'board-plan-'));
  const app = Fastify({ logger: false });
  await app.register(fastifyMultipart);
  const ctx = createMockRouteContext({ sessionId: AGENT });
  (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'welt-w2';
  const other = createMockSession(OTHER) as unknown as { name: string };
  other.name = 'ui-w1';
  ctx.sessions.set(OTHER, other as never);
  const koord = createMockSession(KOORD) as unknown as { name: string };
  koord.name = 'koord';
  ctx.sessions.set(KOORD, koord as never);
  const store = new BoardStore(dir);
  const twTasks: Record<string, unknown>[] = [];
  const tw = new TwSource({
    loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
    exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: twTasks }), stderr: '' }),
    ttlMs: 0,
  } as never);
  const service = new BoardService(store, tw, () => [...ctx.sessions.values()].map((x) => sessionView(x as never)));
  const deps = {
    store,
    service,
    nudger: { schedule: () => {} } as never,
    koordinator: () => ({ id: KOORD, name: 'koord', status: 'idle', suspended: false }),
    gf: () => ({ id: GF, name: 'gf', status: 'idle', suspended: false }),
  };
  registerBoardRoutes(app, ctx as never, deps);
  app.addHook('preSerialization', (_req, reply, payload: unknown, done) => {
    const p = payload as { success?: unknown; errorCode?: unknown } | null;
    if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string') {
      reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
    }
    done(null, payload);
  });
  installRouteErrorHandler(app);
  await app.ready();
  return { app, ctx, store, dir, twTasks, deps };
}

const asAgent = (id = AGENT) => ({ 'x-codeman-parent-session': id });
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

function multipart(name: string, mime: string, data: Buffer, field = 'datei') {
  const b = '----boardtest';
  const head = `--${b}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`;
  return {
    payload: Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${b}--\r\n`)]),
    headers: { ...asUi, 'content-type': `multipart/form-data; boundary=${b}` },
  };
}

describe('board plan phase', () => {
  let h: Harness;
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });

  const draft = async (
    payload: Record<string, unknown> = { titel: 'Ampel blinkt falsch', text: 'Nachts gelb', abt: 'welt' }
  ) => {
    const r = await h.app.inject({ method: 'POST', url: '/api/board/entwurf', headers: asUi, payload });
    expect(r.statusCode).toBe(200);
    return r.json().data.task as string;
  };

  it('draft: a board click with origin, refused from a session, shows as a plan card', async () => {
    const fromAgent = await h.app.inject({
      method: 'POST',
      url: '/api/board/entwurf',
      headers: asAgent(),
      payload: { titel: 'x' },
    });
    expect(fromAgent.statusCode).toBe(403);
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/board/entwurf', headers: asUi, payload: {} })).statusCode
    ).toBe(400);
    const id = await draft();
    const e = h.store.read(id)[0];
    expect(e).toMatchObject({
      station: 'plan',
      titel: 'Ampel blinkt falsch',
      klick: { quelle: 'browser-ui', ua: 'TestBrowser/1' },
    });
    const list = (await h.app.inject({ method: 'GET', url: '/api/board' })).json().data;
    expect(list.cards[0]).toMatchObject({
      task: id,
      category: 'plan',
      title: 'Ampel blinkt falsch',
      abt: 'welt',
      entwurf: id,
    });
    expect(list.cards[0].dots[0]).toBe('wait');
  });

  it('draft: links only to known board ids; an edit keeps one plan node', async () => {
    const a = await draft();
    const bad = await h.app.inject({
      method: 'POST',
      url: '/api/board/entwurf',
      headers: asUi,
      payload: { titel: 'B', verbunden: ['00000000-0000-4000-8000-000000000000'] },
    });
    expect(bad.statusCode).toBe(400);
    const b = await draft({ titel: 'B', verbunden: [a] });
    const edit = await h.app.inject({
      method: 'POST',
      url: `/api/board/${b}/entwurf`,
      headers: asUi,
      payload: { titel: 'B neu', verbunden: [a] },
    });
    expect(edit.statusCode).toBe(200);
    const d = (await h.app.inject({ method: 'GET', url: `/api/board/${b}` })).json().data;
    expect(d.flow.nodes.filter((n: { station: string }) => n.station === 'plan')).toHaveLength(1);
    expect(d.card).toMatchObject({ title: 'B neu', plan: { verbunden: [a] } });
  });

  it('attachment: type-checked by content, stored under two uuids, served with nosniff, origin kept', async () => {
    const id = await draft();
    const fake = multipart('x.png', 'image/png', Buffer.from('<script>alert(1)</script>'));
    expect((await h.app.inject({ method: 'POST', url: `/api/board/${id}/anhang`, ...fake })).statusCode).toBe(415);
    const html = multipart('x.html', 'text/html', Buffer.from('<b>'));
    expect((await h.app.inject({ method: 'POST', url: `/api/board/${id}/anhang`, ...html })).statusCode).toBe(415);
    const asSession = multipart('a.png', 'image/png', PNG);
    asSession.headers = { ...asSession.headers, ...asAgent() } as never;
    expect((await h.app.inject({ method: 'POST', url: `/api/board/${id}/anhang`, ...asSession })).statusCode).toBe(403);

    const ok = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/anhang`,
      ...multipart('../../a.png', 'image/png', PNG),
    });
    expect(ok.statusCode).toBe(200);
    const a = ok.json().data.anhang;
    expect(a).toMatchObject({ mime: 'image/png', size: PNG.length, quelle: 'browser-ui' });
    expect(readdirSync(dirname(h.store.anhangPath(id, a.id)))).toEqual([a.id]);
    expect(() => h.store.anhangPath(id, '../x')).toThrow();
    expect(() => h.store.anhangPath('..', a.id)).toThrow();

    const get = await h.app.inject({ method: 'GET', url: `/api/board/${id}/anhang/${a.id}` });
    expect(get.statusCode).toBe(200);
    expect(get.headers['x-content-type-options']).toBe('nosniff');
    expect(get.headers['content-type']).toBe('image/png');
    expect(get.rawPayload.equals(PNG)).toBe(true);
    // Cached under its id, byte ranges for video previews (seek instead of a full download).
    expect(get.headers['cache-control']).toBe('private, max-age=86400, immutable');
    expect(get.headers['accept-ranges']).toBe('bytes');
    const part = await h.app.inject({
      method: 'GET',
      url: `/api/board/${id}/anhang/${a.id}`,
      headers: { range: 'bytes=0-3' },
    });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-range']).toBe(`bytes 0-3/${PNG.length}`);
    expect(part.rawPayload.equals(PNG.subarray(0, 4))).toBe(true);
    expect(part.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect((await h.app.inject({ method: 'GET', url: `/api/board/${id}/anhang/${id}` })).statusCode).toBe(404);
    // Both rejected uploads left no file behind.
    expect(readdirSync(dirname(h.store.anhangPath(id, a.id)))).toHaveLength(1);
  });

  it("assign: default coordinator, cc GF; a named live session; marked as an order, not Joe's word", async () => {
    const id = await draft();
    const r = await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asUi, payload: {} });
    expect(r.json().data).toMatchObject({
      an: { session: KOORD, name: 'koord' },
      posted: { to: KOORD },
      cc: { to: GF },
    });
    const text = agentInbox.unseen(KOORD)[0].text;
    expect(text).toContain('[Board-Auftrag]');
    expect(text).toContain(`codeman agent board annehmen ${id.slice(0, 8)}`);
    expect(text).toContain('Herkunft: Joe (Browser). Merge main, Play, Löschen nur an der Konsole.');
    const direct = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/zuweisen`,
      headers: asUi,
      payload: { an: OTHER },
    });
    expect(direct.json().data.an).toEqual({ session: OTHER, name: 'ui-w1' });
    expect(
      (await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asUi, payload: { an: 'nope' } }))
        .statusCode
    ).toBe(404);
    expect(
      (await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asAgent(), payload: {} }))
        .statusCode
    ).toBe(403);
    const card = (await h.app.inject({ method: 'GET', url: `/api/board/${id}` })).json().data.card;
    expect(card.owner).toMatchObject({ name: 'ui-w1', session: { id: OTHER } });
  });

  it("weitergeben: coordinator or assignee hands a draft to a lead of the project (area key, name, id) or back; never Joe's word", async () => {
    const LEAD = 'cccccccc-3333-4333-8333-333333333333';
    const lead = createMockSession(LEAD) as unknown as { name: string };
    lead.name = 'gameplay-leitung (Huff)';
    h.ctx.sessions.set(LEAD, lead as never);
    const bereich = (key: string, leitung: string | null) => ({
      key,
      name: key,
      leitung,
      abteilungen: [],
      meilensteine: [],
    });
    (h.deps.service as unknown as { projects: () => unknown }).projects = () => ({
      standard: 'neon',
      legacy: false,
      list: [
        {
          key: 'neon',
          name: 'Neon',
          koordinator: 'koord',
          gf: null,
          twProjekt: 'neon',
          ordner: [],
          abteilungen: ['welt'],
          abteilungenSessions: { praefixe: {}, ausnahmen: {} },
          bereiche: [bereich('verkehr', 'gameplay-leitung'), bereich('ui', OTHER), bereich('leer', null)],
        },
      ],
    });
    const id = await draft();
    const geben = (an: unknown, headers: Record<string, string> = asAgent(KOORD)) =>
      h.app.inject({ method: 'POST', url: `/api/board/${id}/weitergeben`, headers, payload: { an } });
    // Joe uses "Zuweisen" in the board; a session that is neither coordinator nor assignee is refused.
    expect((await geben('verkehr', asUi)).statusCode).toBe(403);
    expect((await geben('verkehr', asAgent(AGENT))).statusCode).toBe(403);
    expect((await geben('')).statusCode).toBe(400);
    // Area key → its lead (name with suffix); posted to the lead, cc GF, an order with the sender named.
    const r = await geben('verkehr');
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({
      an: { session: LEAD, name: 'gameplay-leitung (Huff)' },
      posted: { to: LEAD },
      cc: { to: GF },
    });
    const e = h.store.read(id).at(-1);
    expect(e).toMatchObject({ station: 'zuweisung', autor: { session: KOORD, name: 'koord' }, an: { session: LEAD } });
    expect(e?.klick).toBeUndefined();
    const text = agentInbox.unseen(LEAD)[0].text;
    expect(text).toContain(`codeman agent board annehmen ${id.slice(0, 8)}`);
    expect(text).toContain('Weitergegeben von koord');
    expect(text).toContain('Herkunft: Session koord. Merge main, Play, Löschen nur an der Konsole.');
    expect((await geben('verkehr')).statusCode).toBe(409); // already assigned to that lead
    // Not a lead of the project (an ordinary session), an area without a lead, nobody by that name.
    expect((await geben(AGENT)).statusCode).toBe(409);
    expect((await geben('leer')).statusCode).toBe(409);
    expect((await geben('niemand')).statusCode).toBe(409);
    // The assignee (now the lead) hands it on by the other lead's id, then back to the coordinator.
    const weiter = await geben(OTHER.slice(0, 8), asAgent(LEAD));
    expect(weiter.json().data.an).toEqual({ session: OTHER, name: 'ui-w1' });
    expect((await geben('verkehr', asAgent(LEAD))).statusCode).toBe(403); // no longer the assignee
    const zurueck = await geben('koord', asAgent(OTHER));
    expect(zurueck.json().data.an).toEqual({ session: KOORD, name: 'koord' });
    const card = (await h.app.inject({ method: 'GET', url: `/api/board/${id}` })).json().data.card;
    expect(card.plan.an).toMatchObject({ session: KOORD });
    // Accepted: no more handing on.
    h.store.append({ task: id, station: 'annahme', text: 'x', autor: { session: KOORD, name: 'koord' }, tw: TWNEW });
    expect((await geben('verkehr')).statusCode).toBe(409);
  });

  it('a copy made on the draft still shows on the accepted task card; the card limit counts both', async () => {
    const id = await draft();
    await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asUi, payload: { an: OTHER } });
    const m = multipartFile('l6.png', 'image/png', PNG);
    const up = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/kopie`,
      payload: m.body,
      headers: { ...asAgent(OTHER), 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie;
    const e = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/eintrag`,
      headers: asAgent(OTHER),
      payload: { station: 'befund', text: 'Ampel', refs: [{ art: 'datei', host: 'h', pfad: '/w/l6.png', kopie }] },
    });
    expect(e.statusCode).toBe(200);
    await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(OTHER),
      payload: { tw: TWNEW },
    });
    h.twTasks.push({ uuid: TWNEW, description: 'Ampel', project: 'neon.welt', tags: ['problem'], owner: 'ui-w1' });
    await h.app.inject({ method: 'GET', url: '/api/board' });
    const get = await h.app.inject({ method: 'GET', url: `/api/board/${TWNEW}/kopie/${kopie.id}` });
    expect(get.statusCode).toBe(200);
    expect(get.rawPayload.equals(PNG)).toBe(true);
    expect(h.deps.service.fileTasks(TWNEW)).toEqual([TWNEW, id]);
  });

  it('accept: only the assignee or the coordinator, once; then the task card carries the draft', async () => {
    const id = await draft();
    await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asUi, payload: { an: OTHER } });
    const anon = await h.app.inject({ method: 'POST', url: `/api/board/${id}/annahme`, payload: { tw: TWNEW } });
    expect(anon.statusCode).toBe(403);
    const wrong = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(),
      payload: { tw: TWNEW },
    });
    expect(wrong.statusCode).toBe(403);
    const dry = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id.slice(0, 8)}/annahme`,
      headers: asAgent(OTHER),
      payload: { pruefen: true },
    });
    expect(dry.json().data).toEqual({
      task: id,
      titel: 'Ampel blinkt falsch',
      abt: 'welt',
      name: 'ui-w1',
      projekt: 'neon',
      projektUnklar: false,
      twProjekt: 'neon',
    });
    expect(h.store.read(id).some((e) => e.station === 'annahme')).toBe(false);
    const bad = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(OTHER),
      payload: { tw: '7a7a' },
    });
    expect(bad.statusCode).toBe(400);
    const ok = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(OTHER),
      payload: { tw: TWNEW },
    });
    expect(ok.json().data).toEqual({ task: id, tw: TWNEW });
    const again = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(OTHER),
      payload: { tw: TWNEW },
    });
    expect(again.statusCode).toBe(409);
    // Accepted, not yet in Taskwarrior: the draft card leaves the plan column.
    let list = (await h.app.inject({ method: 'GET', url: '/api/board' })).json().data;
    expect(list.cards.find((c: { task: string }) => c.task === id).category).not.toBe('plan');
    // Taskwarrior lists the task: one card, the task's, with the draft's entries in front.
    h.twTasks.push({
      uuid: TWNEW,
      description: 'Ampel blinkt falsch',
      project: 'neon.welt',
      tags: ['problem'],
      owner: 'ui-w1',
    });
    list = (await h.app.inject({ method: 'GET', url: '/api/board' })).json().data;
    expect(list.cards.map((c: { task: string }) => c.task)).toEqual([TWNEW]);
    expect(list.cards[0]).toMatchObject({ entwurf: id, plan: { tw: TWNEW, angenommen: { name: 'ui-w1' } } });
    const viaDraft = (await h.app.inject({ method: 'GET', url: `/api/board/${id.slice(0, 8)}` })).json().data;
    expect(viaDraft.card.task).toBe(TWNEW);
    expect(viaDraft.flow.nodes[0].station).toBe('plan');
    const edit = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/entwurf`,
      headers: asUi,
      payload: { titel: 'x' },
    });
    expect(edit.statusCode).toBe(409);
  });

  it('accept: unassigned only by the coordinator; a task already taken by another plan is refused', async () => {
    const id = await draft();
    const early = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(OTHER),
      payload: { tw: TWNEW },
    });
    expect(early.statusCode).toBe(409);
    const byKoord = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(KOORD),
      payload: { tw: TWNEW },
    });
    expect(byKoord.statusCode).toBe(200);
    const second = await draft({ titel: 'Ampel blinkt falsch', abt: 'welt' });
    const dup = await h.app.inject({
      method: 'POST',
      url: `/api/board/${second}/annahme`,
      headers: asAgent(KOORD),
      payload: { tw: TWNEW },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error).toContain('another plan');
    // A plan id is never a task id.
    const intoPlan = await h.app.inject({
      method: 'POST',
      url: `/api/board/${second}/annahme`,
      headers: asAgent(KOORD),
      payload: { tw: id },
    });
    expect(intoPlan.statusCode).toBe(409);
  });

  it("agent text never reaches Joe's order; uploads: none after acceptance, fresh state kept", async () => {
    const id = await draft();
    // An agent writes a station with its own title onto the open plan.
    const note = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/eintrag`,
      headers: asAgent(OTHER),
      payload: { station: 'notiz', text: 'n', titel: 'AGENT TITEL' },
    });
    expect(note.statusCode).toBe(200);
    const card = (await h.app.inject({ method: 'GET', url: `/api/board/${id}` })).json().data.card;
    expect(card.title).toBe('Ampel blinkt falsch');
    await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asUi, payload: {} });
    const order = agentInbox.unseen(KOORD)[0].text;
    expect(order).toContain('„Ampel blinkt falsch“');
    expect(order).not.toContain('AGENT TITEL');
    // Edit, then upload: the upload keeps the edit (fresh read before the append).
    await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/entwurf`,
      headers: asUi,
      payload: { titel: 'Neu', text: 'T' },
    });
    const up = multipart('a.png', 'image/png', PNG);
    expect((await h.app.inject({ method: 'POST', url: `/api/board/${id}/anhang`, ...up })).statusCode).toBe(200);
    const last = h.store
      .read(id)
      .filter((e) => e.station === 'plan')
      .at(-1)!;
    expect(last.titel).toBe('Neu');
    await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/annahme`,
      headers: asAgent(KOORD),
      payload: { tw: TWNEW },
    });
    const late = await h.app.inject({
      method: 'POST',
      url: `/api/board/${id}/anhang`,
      ...multipart('b.png', 'image/png', PNG),
    });
    expect(late.statusCode).toBe(409);
  });

  it('links may point at a Taskwarrior-only card', async () => {
    h.twTasks.push({ uuid: TWNEW, description: 'nur in TW', project: 'neon.welt', tags: ['problem'] });
    await h.app.inject({ method: 'GET', url: '/api/board' });
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/entwurf',
      headers: asUi,
      payload: { titel: 'mit Link', verbunden: [TWNEW] },
    });
    expect(r.statusCode).toBe(200);
  });

  it('reminder: once, to the coordinator, only for an assigned draft over 2 h', async () => {
    const id = await draft();
    const idle = await draft({ titel: 'nie zugewiesen' });
    await h.app.inject({ method: 'POST', url: `/api/board/${id}/zuweisen`, headers: asUi, payload: { an: OTHER } });
    agentInbox.resetForTests();
    const later = Date.now() + 2 * 3600_000 + 60_000;
    expect(remindOverdue(h.deps, h.ctx as never, Date.now())).toEqual([]);
    expect(remindOverdue(h.deps, h.ctx as never, later)).toEqual([id]);
    expect(remindOverdue(h.deps, h.ctx as never, later)).toEqual([]);
    expect(agentInbox.unseen(KOORD)).toHaveLength(1);
    expect(agentInbox.unseen(KOORD)[0].text).toContain('[Board-Erinnerung]');
    expect(h.store.read(idle).some((e) => e.station === 'erinnerung')).toBe(false);
    // No project folder got a copies folder (a reminder writes no files).
    expect(readdirSync(join(h.dir, 'projekte')).some((p) => existsSync(join(h.dir, 'projekte', p, 'dateien')))).toBe(
      false
    );
  });
});
