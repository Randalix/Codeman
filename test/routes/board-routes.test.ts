/**
 * @fileoverview Problem board routes (src/web/routes/board-routes.ts) via app.inject().
 *
 * Pins who may write what: entries only from a resolved session and only agent stations;
 * clicks never from a session, with origin (browser UI vs API), user agent and IP recorded;
 * rework posts to the owner's mailbox; a second approval is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs';
import { multipartFile } from '../../src/cli-agent-board.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardRateLimiter, BoardStore } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects, type BoardProjects } from '../../src/board/board-projects.js';
import { TwSource } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const KOORD = 'dddddddd-4444-4444-8444-444444444444';
/** The second coordinator (board.json koordinator as a list): rights, no mail. */
const KOORD2 = 'eeeeeeee-5555-4555-8555-555555555555';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';

interface Harness {
  app: FastifyInstance;
  ctx: MockRouteContext;
  store: BoardStore;
  dir: string;
  nudges: string[];
  tw: TwSource;
  service: BoardService;
  twTasks: Record<string, unknown>[];
  twFail: { on: boolean };
  clock: { t: number };
}

async function createHarness(limiter?: BoardRateLimiter, projects?: () => BoardProjects): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), 'board-routes-'));
  const app = Fastify({ logger: false });
  await app.register(fastifyMultipart);
  const ctx = createMockRouteContext({ sessionId: AGENT });
  const s = ctx.sessions.get(AGENT) as unknown as { name: string };
  s.name = 'welt-w2';
  const store = new BoardStore(dir);
  const twTasks: Record<string, unknown>[] = [
    { uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
  ];
  const twFail = { on: false };
  // Answers for the map's side reads (milestones, finished); null = the plain task list.
  const twSide: { ms: Record<string, unknown>[] | null; done: Record<string, unknown>[] | null } = {
    ms: null,
    done: null,
  };
  const clock = { t: Date.parse('2026-11-29T10:00:00Z') };
  const tw = new TwSource({
    loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
    now: () => clock.t,
    exec: async (_argv: string[], input: string) => {
      if (twFail.on) return { code: 255, stdout: '', stderr: 'ssh: connect timed out' };
      const p = JSON.parse(input) as { tag?: string; status?: string };
      const side = p.tag === 'meilenstein' ? twSide.ms : p.status === 'completed' ? twSide.done : null;
      return { code: 0, stdout: JSON.stringify({ ok: true, ergebnis: side ?? twTasks }), stderr: '' };
    },
  });
  const service = new BoardService(
    store,
    tw,
    () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
    Date.now,
    ...(projects ? [projects] : [])
  );
  const nudges: string[] = [];
  registerBoardRoutes(app, ctx as never, {
    store,
    service,
    limiter,
    nudger: { schedule: (id: string) => void nudges.push(id) } as never,
    koordinator: () => ({ id: KOORD, name: 'gf', status: 'idle', suspended: false }),
    koordinatoren: () => [
      { id: KOORD, name: 'gf', status: 'idle', suspended: false },
      { id: KOORD2, name: 'bk', status: 'idle', suspended: false },
    ],
  });
  app.addHook('preSerialization', (req, reply, payload: unknown, done) => {
    const p = payload as { success?: unknown; errorCode?: unknown } | null;
    if (p && p.success === false && reply.statusCode === 200 && typeof p.errorCode === 'string') {
      reply.code(httpStatusForErrorCode(p.errorCode as ApiErrorCode));
    }
    done(null, payload);
  });
  installRouteErrorHandler(app);
  await app.ready();
  return { app, ctx, store, dir, nudges, tw, service, twTasks, twFail, twSide, clock };
}

const asAgent = { 'x-codeman-parent-session': AGENT };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

describe('board routes', () => {
  let h: Harness;
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });

  const entry = (station: string, text: string, refs?: unknown[], task = '3f2a') =>
    h.app.inject({
      method: 'POST',
      url: `/api/board/${task}/eintrag`,
      headers: asAgent,
      payload: { station, text, refs },
    });
  /** The agent's approval request with one stored picture; returns its id. */
  const ask = async (aenderung = 'Kegel ohne Ringe', frage = 'Sind die Ringe weg?', code = 200, ok = true) => {
    const m = multipartFile('l6.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const up = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/kopie',
      payload: m.body,
      headers: { ...asAgent, 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/anfrage',
      headers: asAgent,
      payload: {
        aenderung,
        frage,
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', kopie }],
        ohneStand: { grund: 'Test ohne Code' },
        pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: [kopie.id] }],
      },
    });
    expect(res.statusCode).toBe(code);
    const id = res.json().data?.id as string;
    // Joe's ok on the one check point (straight into the store, no click budget): approval stays possible.
    if (id && ok)
      h.store.append({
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
  const fill = async () => {
    await entry('ursache', 'U');
    await entry('befund', 'B');
    await entry('fix', 'F', [{ art: 'commit', sha: '9e1f2a7' }]);
    await entry('beleg', 'E', [{ art: 'datei', host: 'albus', pfad: '/x/a.mp4' }]);
    return ask();
  };

  it('parts (teile): pictures must be copies this entry names, sentences checked, shown on request and decision', async () => {
    const up = async () => {
      const m = multipartFile('l6.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      return r.json().data.kopie as { id: string };
    };
    const k1 = await up();
    const k2 = await up();
    const refs = [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', kopie: k1 }];
    const send = (teile: unknown, url = '/api/board/3f2a/anfrage', extra: Record<string, unknown> = {}) =>
      h.app.inject({
        method: 'POST',
        url,
        headers: asAgent,
        payload: {
          aenderung: 'Strecken L6 bis L10',
          frage: 'Passen die Strecken?',
          refs,
          ohneStand: { grund: 'Test ohne Code' },
          pruefpunkte: [{ text: 'Passt die Strecke L6?', bilder: [k1.id] }],
          teile,
          ...extra,
        },
      });
    const bad = await send([{ name: 'L6', zustand: 'ok', bild: k2.id }]);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('teil.bild');
    expect((await send([{ name: 'L6', zustand: 'super' }])).statusCode).toBe(400);
    expect((await send([{ name: 'L6', zustand: 'ok', text: 'renderFlow kaputt' }])).statusCode).toBe(400);
    // The name is checked too; names are trimmed, so "L6" and "L6 " are one part.
    expect((await send([{ name: 'cone_ring.wgsl', zustand: 'ok' }])).statusCode).toBe(400);
    const twice = await send([
      { name: 'L6', zustand: 'ok' },
      { name: 'L6 ', zustand: 'ok' },
    ]);
    expect(twice.json().error).toContain('twice');
    const teile = [
      { name: 'L6', zustand: 'knapp', bild: k1.id, text: 'Die Kurve am Hafen ist eng.' },
      { name: 'L7', zustand: 'geht-nicht' },
    ];
    expect((await send(teile)).statusCode).toBe(200);
    const det = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    const node = det.flow.nodes.find((n: { anfrage?: unknown }) => n.anfrage);
    expect(node.anfrage.teile).toEqual(teile);
    // A decision carries parts too.
    const k3 = await up();
    const ent = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/entscheidung',
      headers: asAgent,
      payload: {
        frage: 'Welche Strecke zuerst?',
        optionen: [
          { key: 'a', text: 'L6' },
          { key: 'b', text: 'L7' },
        ],
        // Pflicht-Stand bei Bild (Stand-Sperren S2a, Plan Bau 3/4): the input only; the expectation stays.
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/l7.png', kopie: k3, ohneStand: { grund: 'Test ohne Code' } }],
        // Zuordnung ab dem ersten Bild (BK F1): the input only.
        ohneOption: [k3.id],
        teile: [{ name: 'L7', zustand: 'offen', bild: k3.id }],
      },
    });
    expect(ent.statusCode).toBe(200);
    const d2 = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    expect(d2.entscheidungen[0].teile).toEqual([{ name: 'L7', zustand: 'offen', bild: k3.id }]);
  });

  it('card: wartet names the open request (then the open decision), vorschau the newest picture', async () => {
    const card = async () => (await h.app.inject({ method: 'GET', url: '/api/board' })).json().data.cards[0];
    expect(await card()).toMatchObject({ wartet: null, vorschau: null });
    const id = await ask();
    const c = await card();
    expect(c.wartet).toMatchObject({ art: 'abnahme', text: 'Sind die Ringe weg?', id });
    expect(c.vorschau).toMatchObject({ mime: 'image/png' });
    await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/entscheidung',
      headers: asAgent,
      payload: {
        frage: 'Welche Farbe?',
        optionen: [
          { key: 'a', text: 'Blau' },
          { key: 'b', text: 'Rot' },
        ],
      },
    });
    await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', ort: 'Board', anfrage: id },
    });
    expect((await card()).wartet).toMatchObject({ art: 'entscheidung', text: 'Welche Farbe?' });
  });

  it('lists cards and shows one by prefix', async () => {
    const list = await h.app.inject({ method: 'GET', url: '/api/board' });
    expect(list.json().data.cards[0]).toMatchObject({ task: T1, abt: 'welt', owner: { name: 'welt-w2' } });
    const one = await h.app.inject({ method: 'GET', url: '/api/board/3f2a' });
    expect(one.json().data.card.task).toBe(T1);
    expect((await h.app.inject({ method: 'GET', url: '/api/board/abcd' })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: '/api/board/zz' })).statusCode).toBe(400);
  });

  it('entry: needs a session, takes only agent stations, author comes from the session', async () => {
    const anon = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/eintrag',
      payload: { station: 'fix', text: 'x' },
    });
    expect(anon.statusCode).toBe(403);
    expect((await entry('abnahme', 'ich nehme ab')).statusCode).toBe(400);
    expect((await entry('nachbessern', 'x')).statusCode).toBe(400);
    const ok = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/eintrag',
      headers: asAgent,
      payload: { station: 'ursache', text: 'Zwei Decals', autor: { name: 'Joe' } },
    });
    expect(ok.json().data).toMatchObject({ nr: 1, task: T1, station: 'ursache' });
    expect(h.store.read(T1)[0].autor).toMatchObject({ session: AGENT, name: 'welt-w2' });
    expect(h.ctx.broadcast).toHaveBeenCalledWith('board:updated', { task: T1 });
  });

  it('entry: --joe is stored on the node; jargon refused unless overridden, then marked', async () => {
    const j = (payload: Record<string, unknown>) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/eintrag',
        headers: asAgent,
        payload: { station: 'ursache', text: 'U', ...payload },
      });
    expect((await j({ joe: 'renderFlow kaputt' })).statusCode).toBe(400);
    expect((await j({ joe: 'Zwei Aufkleber lagen übereinander.' })).statusCode).toBe(200);
    expect((await j({ joe: 'renderFlow kaputt', trotzdem: true })).statusCode).toBe(200);
    const nodes = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow.nodes;
    const own = nodes.filter((n: { station: string; empty?: boolean }) => n.station === 'ursache' && !n.empty);
    expect(own.map((n: { joe?: string }) => n.joe)).toEqual([
      'Zwei Aufkleber lagen übereinander.',
      'renderFlow kaputt',
    ]);
    expect(own[1].joeUebersteuert).toEqual(['renderFlow']);
  });

  it('entry: --joe refused empty, too long, not a string, on a note; the override goes back to the agent', async () => {
    const j = (payload: Record<string, unknown>, station = 'ursache') =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/eintrag',
        headers: asAgent,
        payload: { station, text: 'U', ...payload },
      });
    expect((await j({ joe: '   ' })).json().error).toContain('joe is empty');
    expect((await j({ joe: 'x'.repeat(161) })).statusCode).toBe(400);
    expect((await j({ joe: 'Zeile\nzwei' })).statusCode).toBe(400);
    expect((await j({ joe: 7 })).statusCode).toBe(400);
    expect((await j({ joe: 'Ein Satz.' }, 'notiz')).statusCode).toBe(400);
    expect(h.store.read(T1)).toHaveLength(0);
    const ok = await j({ joe: 'renderFlow kaputt', trotzdem: true });
    expect(ok.json().data.uebersteuert).toEqual(['renderFlow']);
    expect((await j({ joe: 'Alles ruhig.', trotzdem: true })).json().data.uebersteuert).toBeUndefined();
  });

  it('entry: an unknown full uuid opens no card (fresh Taskwarrior read first), a prefix neither', async () => {
    await h.service.snapshot();
    h.clock.t += 6_000;
    const before = h.tw.reads;
    const r = await entry('notiz', 'x', undefined, '9777d3e4-ffff-0000-0000-000000000000');
    expect(r.statusCode).toBe(404);
    expect(h.tw.reads).toBe(before + 1);
    expect(h.store.tasks()).not.toContain('9777d3e4-ffff-0000-0000-000000000000');
    expect((await entry('ursache', 'neu', undefined, 'abcd1234')).statusCode).toBe(404);
    // A second try within 5 s does not hit Taskwarrior again.
    await entry('notiz', 'x', undefined, '9777d3e4-ffff-0000-0000-000000000000');
    expect(h.tw.reads).toBe(before + 1);
  });

  it('entry: a task Taskwarrior lists only since the last read is found by the fresh read', async () => {
    await h.service.snapshot();
    h.twTasks.push({ uuid: T2, description: 'Neu', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' });
    h.clock.t += 6_000;
    expect((await entry('ursache', 'neu', undefined, T2)).statusCode).toBe(200);
  });

  it('entry: an unreachable Taskwarrior answers 503 instead of opening a card', async () => {
    await h.service.snapshot();
    h.twFail.on = true;
    h.clock.t += 6_000;
    const r = await entry('notiz', 'x', undefined, T2);
    expect(r.statusCode).toBe(503);
    expect(h.store.tasks()).not.toContain(T2);
  });

  it('click: refused from an agent session', async () => {
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asAgent,
      payload: { art: 'abnahme', ort: 'x' },
    });
    expect(r.statusCode).toBe(403);
    expect(h.store.read(T1).some((e) => e.station === 'abnahme')).toBe(false);
  });

  it('click: approval records origin, UA and IP; a second approval is 409', async () => {
    const anfrage = await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', ort: 'Board (Kopfzeile)', anfrage },
    });
    expect(r.json().data).toMatchObject({ art: 'abnahme', quelle: 'browser-ui', category: 'ok' });
    const e = h.store.read(T1).at(-1)!;
    expect(e).toMatchObject({ station: 'abnahme', autor: null, ort: 'Board (Kopfzeile)', anfrageId: anfrage });
    expect(e.text).toBe('Board-Abnahme (Merge main, Play, Löschen nur an der Konsole)');
    expect(e.klick).toMatchObject({ quelle: 'browser-ui', ua: 'TestBrowser/1' });
    expect(typeof e.klick?.ip).toBe('string');
    // Spieltest 1: an approval reaches the owner too, with its event id and origin.
    expect(r.json().data.posted).toMatchObject({ to: AGENT, ok: true });
    const mail = agentInbox
      .unseen(AGENT)
      .map((m) => m.text)
      .join('\n');
    expect(mail).toMatch(
      new RegExp(
        `^\\[Board-Klick\\] Abgenommen: Task 3f2a91c0.*\\(Ereignis ${e.id.slice(0, 8)}\\) \\(Prüfpunkte: 1 ok\\)$`,
        'm'
      )
    );
    expect(mail).toMatch(/Herkunft: Joe \(Browser\) · lokal; Merge main, Play, Löschen nur an der Konsole\./);
    const again = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme' },
    });
    expect(again.statusCode).toBe(409);
  });

  it('click: an approval answers the request it saw; a newer request is 409; a later beleg waits for a new request', async () => {
    const seen = await fill();
    const latest = await ask('Kegel ohne Ringe, auch nachts', 'Passt es jetzt auch nachts?');
    const stale = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', anfrage: seen },
    });
    expect(stale.statusCode).toBe(409);
    let flow = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow;
    expect(flow.waitNodeId).toBe(latest);
    expect(flow.nodes.find((n: { id: string }) => n.id === seen)).toMatchObject({ ersetzt: true });
    const ok = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', anfrage: latest },
    });
    expect(ok.statusCode).toBe(200);
    expect(h.store.read(T1).at(-1)).toMatchObject({ station: 'abnahme', anfrageId: latest });
    // A beleg after the approval: marked, but nothing to decide until the agent asks again.
    await entry('beleg', 'E danach', [{ art: 'datei', host: 'albus', pfad: '/x/d.mp4' }]);
    const d = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    expect(d.card).toMatchObject({ category: 'run', neuSeitAbnahme: true });
    expect(d.flow.waitNodeId).toBeNull();
    expect(d.flow.nodes.at(-1)).toMatchObject({
      title: 'wartet auf Abnahme-Anfrage des Agenten',
      wartetAufAnfrage: true,
    });
    // A beleg while a request is open is marked "neu seit Anfrage".
    await ask();
    await entry('beleg', 'E noch einer', [{ art: 'datei', host: 'albus', pfad: '/x/e.mp4' }]);
    flow = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow;
    expect(flow.nodes.filter((n: { station: string }) => n.station === 'beleg').at(-1)).toMatchObject({
      neuSeitAnfrage: true,
    });
  });

  it('click: without the UI marker, or cross-site, the origin is "api"', async () => {
    const a1 = await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'cross-site' },
      payload: { art: 'nachbessern', text: 'nochmal', anfrage: a1 },
    });
    expect(r.json().data.quelle).toBe('api');
    // A new round of evidence opens the next decision.
    await entry('fix', 'F2', [{ art: 'commit', sha: 'a1b2c3d' }]);
    await entry('beleg', 'E2', [{ art: 'datei', host: 'albus', pfad: '/x/b.mp4' }]);
    const a2 = await ask();
    const r2 = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      payload: { art: 'nachbessern', text: 'nochmal', anfrage: a2 },
    });
    expect(r2.json().data.quelle).toBe('api');
    // Spieltest 1: a click without the UI's marking never speaks as Joe in the owner's line.
    const lines = agentInbox.unseen(AGENT).map((m) => m.text);
    expect(lines.filter((t) => t.startsWith('[Board-Klick] Nachbessern'))).toHaveLength(2);
    for (const t of lines.filter((x) => x.startsWith('[Board-Klick]'))) {
      expect(t).toContain('Herkunft: nicht Joe (API)');
      expect(t).not.toContain('browser-ui');
    }
  });

  describe('Prüfpunkte (vertrag-pruefpunkte §4/§7)', () => {
    const urteil = (payload: Record<string, unknown>, headers: Record<string, string> = asUi) =>
      h.app.inject({ method: 'POST', url: '/api/board/3f2a/urteil', headers, payload });
    const klick = (payload: Record<string, unknown>) =>
      h.app.inject({ method: 'POST', url: '/api/board/3f2a/klick', headers: asUi, payload });
    const mail = () =>
      agentInbox
        .unseen(AGENT)
        .map((m) => m.text)
        .join('\n');

    it('urteil: gates like a click (403 header, 409 old request, 400 unknown point or value)', async () => {
      await fill();
      const old = await ask(undefined, undefined, 200, false);
      expect((await urteil({ anfrage: old, punkt: 'p1', wert: 'ok' }, { ...asUi, ...asAgent })).statusCode).toBe(403);
      const neu = await ask('Kegel ohne Ringe, zweiter Versuch', undefined, 200, false);
      const stale = await urteil({ anfrage: old, punkt: 'p1', wert: 'ok' });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error).toMatch(/newer approval request/);
      expect((await urteil({ anfrage: neu, punkt: 'p2', wert: 'ok' })).statusCode).toBe(400);
      expect((await urteil({ anfrage: neu, punkt: 'p1', wert: 'super' })).statusCode).toBe(400);
      expect(h.store.read(T1).some((e) => e.station === 'urteil' && (e.ref === old || e.ref === neu))).toBe(false);
    });

    it('abnahme is 409 until every point is ok; ok and offen send nothing, nachbessern goes to the owner', async () => {
      await fill();
      const a = await ask(undefined, undefined, 200, false);
      agentInbox.resetForTests();
      const zu = await klick({ art: 'abnahme', anfrage: a });
      expect(zu.statusCode).toBe(409);
      expect(zu.json().error).toBe('noch nicht alle Prüfpunkte ok (0 von 1): p1 offen');
      const nb = await urteil({ anfrage: a, punkt: 'p1', wert: 'nachbessern', text: 'links noch ein Ring' });
      expect(nb.statusCode).toBe(200);
      expect(nb.json().data).toMatchObject({
        punkt: 'p1',
        wert: 'nachbessern',
        quelle: 'browser-ui',
        posted: { to: AGENT },
      });
      expect(mail()).toMatch(
        /^\[Board-Prüfpunkt\] Task 3f2a91c0 „Kegel-Ringe“ P1 „Sind die Ringe am Kegel weg\?“: nachbessern – links noch ein Ring \(Ereignis [0-9a-f]{8}; 1 nachbessern\) \| Herkunft: Joe \(Browser\) · lokal; Merge main, Play, Löschen nur an der Konsole\.$/
      );
      expect((await klick({ art: 'abnahme', anfrage: a })).json().error).toMatch(/p1 nachbessern/);
      agentInbox.resetForTests();
      const ok = await urteil({ anfrage: a, punkt: 'p1', wert: 'ok' });
      expect(ok.json().data).toMatchObject({ stand: { n: 1, ok: 1 }, posted: null });
      expect(mail()).toBe('');
      const r = await klick({ art: 'abnahme', anfrage: a });
      expect(r.statusCode).toBe(200);
      expect(mail()).toMatch(/Abgenommen: Task 3f2a91c0 .*\(Prüfpunkte: 1 ok\)/);
      // Decided: no more verdicts.
      expect((await urteil({ anfrage: a, punkt: 'p1', wert: 'offen' })).statusCode).toBe(409);
    });

    it('nachbessern without a reason takes it from the verdicts; with nothing to rework it stays 400', async () => {
      await fill();
      const a = await ask(undefined, undefined, 200, false);
      expect((await klick({ art: 'nachbessern', anfrage: a })).statusCode).toBe(400);
      await urteil({ anfrage: a, punkt: 'p1', wert: 'nachbessern', text: 'zu dunkel' });
      agentInbox.resetForTests();
      const r = await klick({ art: 'nachbessern', anfrage: a });
      expect(r.statusCode).toBe(200);
      expect(
        h.store
          .read(T1)
          .filter((e) => e.station === 'nachbessern')
          .at(-1)
      ).toMatchObject({ text: 'P1 nachbessern: zu dunkel', anfrageId: a });
      // Kleinpaket A: no words of his own, the message says so (the reason comes only from the verdicts)
      expect(mail()).toMatch(
        /Nachbessern für Task 3f2a91c0 .*\(Prüfpunkte: 1 nachbessern\): Joe hat keinen eigenen Text geschrieben, der Grund kommt nur aus den Prüfpunkten: P1 nachbessern: zu dunkel/
      );
    });

    describe("nachbessern: Joe's own words and where the reason comes from (Kleinpaket A)", () => {
      const letzte = () =>
        h.store
          .read(T1)
          .filter((e) => e.station === 'nachbessern')
          .at(-1);
      const mitOffenemPunkt = async () => {
        await fill();
        const a = await ask(undefined, undefined, 200, false);
        await urteil({ anfrage: a, punkt: 'p1', wert: 'nachbessern', text: 'zu dunkel' });
        agentInbox.resetForTests();
        return a;
      };
      it("with Joe's text and an open point: his words are stored whole as `joe`, the message quotes them and gives the verdicts on a line of their own", async () => {
        const a = await mitOffenemPunkt();
        const r = await klick({ art: 'nachbessern', anfrage: a, text: 'Die Ringe sollen größer sein.' });
        expect(r.statusCode, r.body).toBe(200);
        expect(letzte()).toMatchObject({ text: 'Die Ringe sollen größer sein.', grundQuelle: 'joe' });
        const m = mail();
        expect(m).toMatch(
          /Nachbessern für Task 3f2a91c0 .*\(Prüfpunkte: 1 nachbessern\): Joe schreibt: „Die Ringe sollen größer sein\.“\nPrüfpunkte dazu: P1 nachbessern: zu dunkel/
        );
        expect(m).not.toContain('keinen eigenen Text');
      });
      it('with Joe\'s text and every point ok: only his words, no line "Prüfpunkte dazu"', async () => {
        await fill();
        agentInbox.resetForTests();
        const a = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow.waitNodeId as string;
        const r = await klick({ art: 'nachbessern', anfrage: a, text: 'Noch ein Ring links.' });
        expect(r.statusCode, r.body).toBe(200);
        expect(letzte()).toMatchObject({ text: 'Noch ein Ring links.', grundQuelle: 'joe' });
        expect(mail()).toContain('Joe schreibt: „Noch ein Ring links.“');
        expect(mail()).not.toContain('Prüfpunkte dazu');
      });
      it('without text: the reason comes from the verdicts, `pruefpunkte`, and the message says Joe wrote nothing', async () => {
        const a = await mitOffenemPunkt();
        const r = await klick({ art: 'nachbessern', anfrage: a });
        expect(r.statusCode, r.body).toBe(200);
        expect(letzte()).toMatchObject({ text: 'P1 nachbessern: zu dunkel', grundQuelle: 'pruefpunkte' });
        expect(mail()).toMatch(
          /: Joe hat keinen eigenen Text geschrieben, der Grund kommt nur aus den Prüfpunkten: P1 nachbessern: zu dunkel/
        );
        expect(mail()).not.toContain('Joe schreibt');
      });
      it('text of blanks only counts as no text', async () => {
        const a = await mitOffenemPunkt();
        await klick({ art: 'nachbessern', anfrage: a, text: '   \n  ' });
        expect(letzte()?.grundQuelle).toBe('pruefpunkte');
      });
      it('1999 characters plus an open point: stored whole, sent whole; 2001: refused, nothing stored', async () => {
        const a = await mitOffenemPunkt();
        const lang = 'ö'.repeat(1999);
        const r = await klick({ art: 'nachbessern', anfrage: a, text: lang });
        expect(r.statusCode, r.body).toBe(200);
        expect(letzte()?.text).toBe(lang);
        expect(mail()).toContain(`Joe schreibt: „${lang}“`);
      });
      it('2001 characters: refused (400), no line is stored', async () => {
        const a = await mitOffenemPunkt();
        const r = await klick({ art: 'nachbessern', anfrage: a, text: 'x'.repeat(2001) });
        expect(r.statusCode).toBe(400);
        expect(letzte()).toBeUndefined();
      });
      it('`nurPruefpunkte` is no input: it neither makes the reason the verdicts nor the other way round', async () => {
        const a = await mitOffenemPunkt();
        const r = await klick({ art: 'nachbessern', anfrage: a, text: 'meine Worte', nurPruefpunkte: true });
        expect(r.statusCode).toBe(200);
        expect(letzte()).toMatchObject({ text: 'meine Worte', grundQuelle: 'joe' });
      });
      it('`nurPruefpunkte: false` without text is still the verdicts', async () => {
        const a = await mitOffenemPunkt();
        await klick({ art: 'nachbessern', anfrage: a, nurPruefpunkte: false });
        expect(letzte()?.grundQuelle).toBe('pruefpunkte');
      });
      it('the card carries it: the node says `pruefpunkte`, an older line without the field reads as `joe`', async () => {
        const a = await mitOffenemPunkt();
        await klick({ art: 'nachbessern', anfrage: a });
        const nodes = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow.nodes as {
          title: string;
          grundQuelle?: string;
        }[];
        expect(nodes.filter((n) => n.title === 'Nachbessern').map((n) => n.grundQuelle)).toEqual(['pruefpunkte']);
        // an older line (no field) in the file
        h.store.append({
          task: T1,
          station: 'nachbessern',
          text: 'alt',
          autor: null,
          klick: { quelle: 'browser-ui' },
        } as never);
        const nodes2 = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow.nodes as {
          title: string;
          grundQuelle?: string;
        }[];
        expect(nodes2.filter((n) => n.title === 'Nachbessern').at(-1)?.grundQuelle).toBe('joe');
      });
      it('an approval keeps its message and has no `grundQuelle`', async () => {
        await fill();
        agentInbox.resetForTests();
        const a = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.flow.waitNodeId as string;
        expect((await klick({ art: 'abnahme', anfrage: a })).statusCode).toBe(200);
        expect(
          h.store
            .read(T1)
            .filter((e) => e.station === 'abnahme')
            .at(-1)
        ).not.toHaveProperty('grundQuelle');
        expect(mail()).toMatch(/Abgenommen: Task 3f2a91c0/);
      });
    });

    it('a verdict without the UI marking says "nicht Joe (API)"', async () => {
      await fill();
      const a = await ask(undefined, undefined, 200, false);
      agentInbox.resetForTests();
      const r = await urteil({ anfrage: a, punkt: 'p1', wert: 'nachbessern' }, {});
      expect(r.json().data.quelle).toBe('api');
      expect(mail()).toMatch(/Herkunft: nicht Joe \(API\)/);
    });

    it('§12 vorschau: every check, nothing written; the view as Joe sees it', async () => {
      await fill();
      const vor = h.store.read(T1).length;
      const post = (p: Record<string, unknown>) =>
        h.app.inject({
          method: 'POST',
          url: '/api/board/3f2a/anfrage',
          headers: asAgent,
          payload: {
            vorschau: true,
            aenderung: 'Kegel ohne Ringe',
            frage: 'Sind die Ringe weg?',
            refs: [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', typ: 'image/png' }],
            ohneStand: { grund: 'Test ohne Code' },
            pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', dateien: ['/x/l6.png'] }],
            teile: [{ name: 'L6', zustand: 'knapp', text: 'Die Kurve ist eng.' }],
            technik: 'commit a1b2c3d',
            ...p,
          },
        });
      const ok = await post({});
      expect(ok.statusCode).toBe(200);
      expect(ok.json().data).toEqual({
        ok: true,
        fehler: [],
        anzeige:
          'Änderung: Kegel ohne Ringe\nFrage: Sind die Ringe weg?\nkein Code-Stand: Test ohne Code\nPrüfpunkte:\n  P1 Sind die Ringe am Kegel weg? (l6.png)\nTeile:\n  L6: knapp – Die Kurve ist eng.\nTechnik (klein): commit a1b2c3d',
      });
      const bad = await post({
        aenderung: 'Fix in board-flow.ts',
        refs: [
          { art: 'datei', host: 'albus', pfad: '/x/l6.png', typ: 'image/png' },
          { art: 'datei', host: 'albus', pfad: '/x/l7.png', typ: 'image/png' },
        ],
      });
      expect(bad.json().data.ok).toBe(false);
      expect(bad.json().data.fehler).toEqual([
        expect.stringMatching(/^Fachbegriffe im Text für Joe: board-flow\.ts/),
        'Bild l7.png hat keinen Prüfpunkt (worauf achten?)',
      ]);
      expect((await post({ pruefpunkte: [] })).json().data.fehler[0]).toMatch(/^pruefpunkte: 1 bis 8/);
      expect(h.store.read(T1).length).toBe(vor);
    });

    it('W1: 64 verdicts per request, then 409; approval still works', async () => {
      await fill();
      const a = await ask(undefined, undefined, 200, false);
      for (let i = 0; i < 64; i++)
        h.store.append({
          task: T1,
          station: 'urteil',
          text: 'p1',
          autor: null,
          ort: 'Board',
          ref: a,
          urteil: { punkt: 'p1', wert: i % 2 ? 'ok' : 'offen' },
          klick: { quelle: 'browser-ui', weg: 'domain' },
        });
      expect((await urteil({ anfrage: a, punkt: 'p1', wert: 'ok' })).statusCode).toBe(409);
      expect((await klick({ art: 'abnahme', anfrage: a })).statusCode).toBe(200);
    });

    it('K2: verdicts have their own pot (120 per 10 min), the 30 board clicks stay for approvals', async () => {
      await fill();
      const a = await ask(undefined, undefined, 200, false);
      for (let i = 0; i < 40; i++)
        expect((await urteil({ anfrage: a, punkt: 'p1', wert: i % 2 ? 'ok' : 'offen' })).statusCode).toBe(200);
      expect((await klick({ art: 'abnahme', anfrage: a })).statusCode).toBe(200);
    });
  });

  describe('zurueckziehen (BK 30.11.)', () => {
    const OTHER = 'cccccccc-3333-4333-8333-333333333333';
    const zurueck = (ziel: string, grund: unknown = 'Anfrage ungültig', headers: Record<string, string> = asAgent) =>
      h.app.inject({ method: 'POST', url: '/api/board/zurueckziehen', headers, payload: { ziel, grund } });
    const detail = async () => (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    const sessionAs = (id: string, name: string) => {
      const base = h.ctx.sessions.get(AGENT) as unknown as Record<string, unknown>;
      h.ctx.sessions.set(id, { ...base, id, name } as never);
      return { 'x-codeman-parent-session': id };
    };

    it('the owner withdraws the open request by card: logged, marked, nothing waits; the coordinator hears it', async () => {
      const a = await fill();
      expect((await detail()).card.wartet).toMatchObject({ art: 'abnahme', id: a });
      const r = await zurueck('3f2a91c0');
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toMatchObject({ task: T1, anfrage: a, posted: [{ to: KOORD, ok: true }] });
      const d = await detail();
      expect(d.card.wartet).toBe(null);
      expect(d.flow.waitNodeId).toBe(null);
      const n = d.flow.nodes.find((x: { id: string }) => x.id === a);
      expect(n.zurueckgezogen).toMatchObject({ grund: 'Anfrage ungültig', von: 'welt-w2' });
      expect(n.state).toBeUndefined();
      const e = h.store.read(T1).at(-1)!;
      expect(e).toMatchObject({
        station: 'zurueckgezogen',
        ref: a,
        text: 'Anfrage ungültig',
        autor: { session: AGENT },
      });
      const line = agentInbox.unseen(KOORD).at(-1)!.text;
      expect(line).toMatch(
        new RegExp(
          `^\\[Board-Zurückgezogen\\] Anfrage ${a.slice(0, 8)} auf Task 3f2a91c0 „Kegel-Ringe“ \\(Ereignis ${e.id.slice(0, 8)}\\): Anfrage ungültig \\| Herkunft: Session welt-w2$`
        )
      );
      // A board click can no longer decide it; a second withdraw is a conflict.
      const k = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/klick',
        headers: asUi,
        payload: { art: 'abnahme', anfrage: a },
      });
      expect(k.statusCode).toBe(409);
      expect((await zurueck(a)).statusCode).toBe(409);
    });

    it('the second coordinator of a list may withdraw; mail for the coordinator still goes to the first', async () => {
      const a = await fill();
      const r = await zurueck(a, 'doppelt', sessionAs(KOORD2, 'bk'));
      expect(r.statusCode).toBe(200);
      expect(r.json().data.posted).toEqual([{ to: AGENT, ok: true }]);
      expect(agentInbox.unseen(KOORD2)).toHaveLength(0);
    });

    it('by request id: an older, replaced request is marked without touching the open newer one', async () => {
      const a1 = await fill();
      const a2 = await ask('Kegel neu', 'Jetzt weg?');
      const koord = sessionAs(KOORD, 'gf');
      const r = await zurueck(a1.slice(0, 8), 'alte Runde', koord);
      expect(r.statusCode).toBe(200);
      // The coordinator withdrew: the owner and the asker (one session here) hear it.
      expect(r.json().data.posted).toEqual([{ to: AGENT, ok: true }]);
      const d = await detail();
      expect(d.flow.waitNodeId).toBe(a2);
      expect(d.flow.nodes.find((x: { id: string }) => x.id === a1).zurueckgezogen).toMatchObject({ von: 'gf' });
    });

    it('refuses: no session (a board click), someone else, a decided request, no open request, unknown, bad reason', async () => {
      const a = await fill();
      expect((await zurueck(a, 'x', asUi)).statusCode).toBe(403);
      expect((await zurueck(a, 'x', sessionAs(OTHER, 'fremd-w9'))).statusCode).toBe(403);
      expect((await zurueck(a, '')).statusCode).toBe(400);
      expect((await zurueck('zz')).statusCode).toBe(400);
      expect((await zurueck('99999999')).statusCode).toBe(404);
      await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/klick',
        headers: asUi,
        payload: { art: 'abnahme', anfrage: a },
      });
      expect((await zurueck(a)).json().error).toMatch(/schon entschieden/);
      expect((await zurueck('3f2a91c0')).json().error).toMatch(/keine offene Abnahme-Anfrage/);
      expect(h.store.read(T1).some((e) => e.station === 'zurueckgezogen')).toBe(false);
    });

    const frage = async (text: string) =>
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/board/3f2a/entscheidung',
          headers: asAgent,
          payload: {
            frage: text,
            optionen: [
              { key: 'a', text: 'Blau' },
              { key: 'b', text: 'Rot' },
            ],
          },
        })
      ).json().data.id as string;
    const antworte = (id: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/board/entscheidung/${id}/antwort`,
        headers: asUi,
        payload: { option: 'a' },
      });

    it('an open decision question (BK 4f0389e7): by id, marked, no longer waits, Joe cannot answer it', async () => {
      const f1 = await frage('Welche Farbe?');
      const f2 = await frage('Welche Form?');
      expect((await detail()).card.wartet).toMatchObject({ art: 'entscheidung', id: f1 });
      // By card: two open questions → name the id.
      const amb = await zurueck('3f2a91c0');
      expect(amb.statusCode).toBe(409);
      expect(amb.json().error).toContain(`2 offene Fragen: ${f1.slice(0, 8)}, ${f2.slice(0, 8)}`);
      const r = await zurueck(f1, 'Frage hat sich erledigt', sessionAs(KOORD, 'gf'));
      expect(r.statusCode).toBe(200);
      expect(r.json().data).toMatchObject({ anfrage: f1, art: 'entscheidung', posted: [{ to: AGENT, ok: true }] });
      const line = agentInbox.unseen(AGENT).at(-1)!.text;
      expect(line).toMatch(
        /^\[Board-Zurückgezogen\] Frage [0-9a-f]{8} auf Task 3f2a91c0 .*Frage hat sich erledigt \| Herkunft: Session gf$/
      );
      const d = await detail();
      expect(d.card.wartet).toMatchObject({ art: 'entscheidung', id: f2 });
      expect(d.entscheidungen.find((e: { id: string }) => e.id === f1)).toMatchObject({
        antwort: null,
        zurueckgezogen: { grund: 'Frage hat sich erledigt', von: 'gf' },
      });
      const no = await antworte(f1);
      expect(no.statusCode).toBe(409);
      expect(no.json().error).toMatch(/zurückgezogen/);
      expect((await zurueck(f1, 'nochmal', sessionAs(KOORD, 'gf'))).json().error).toMatch(/schon zurückgezogen/);
      // Now the card has one open question: the card id finds it.
      const r2 = await zurueck('3f2a91c0', 'auch erledigt');
      expect(r2.json().data).toMatchObject({ anfrage: f2, art: 'entscheidung' });
      expect((await detail()).card.wartet).toBe(null);
    });

    it('an answered question is a conflict; someone else may not withdraw a question', async () => {
      const f = await frage('Welche Farbe?');
      expect((await zurueck(f, 'x', sessionAs(OTHER, 'fremd-w9'))).statusCode).toBe(403);
      expect((await antworte(f)).statusCode).toBe(200);
      const r = await zurueck(f);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/schon beantwortet/);
      expect(h.store.read(T1).some((e) => e.station === 'zurueckgezogen')).toBe(false);
    });
  });

  it('click: rework needs a reason and posts it to the owner mailbox, marked as board click', async () => {
    const a = await fill();
    const no = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', anfrage: a },
    });
    expect(no.statusCode).toBe(400);
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'bei 0:13 sichtbar', ort: 'Board (am Beleg)', anfrage: a },
    });
    expect(r.json().data).toMatchObject({ category: 'run', posted: { to: AGENT, ok: true } });
    const text = agentInbox
      .unseen(AGENT)
      .map((m) => m.text)
      .join('\n');
    expect(text).toMatch(/^\[Board-Klick\] Nachbessern für Task 3f2a91c0/m);
    expect(text).toMatch(/bei 0:13 sichtbar/);
    expect(h.nudges).toEqual([AGENT]);
  });

  it('click: rework copies the coordinator when the owner sleeps; the card shows the open rework', async () => {
    const a = await fill();
    (h.ctx.sessions.get(AGENT) as unknown as { suspendedAt?: number }).suspendedAt = Date.now();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'bei 0:13 sichtbar', anfrage: a },
    });
    expect(r.json().data).toMatchObject({ posted: { to: AGENT, ok: true }, cc: { to: KOORD, ok: true } });
    const copy = agentInbox
      .unseen(KOORD)
      .map((m) => m.text)
      .join('\n');
    // Review Spieltest 1, K3: the coordinator's copy says it is for his knowledge.
    expect(copy).toMatch(/^\[Board-Klick, Kopie zur Kenntnis\] Nachbessern/);
    expect(copy).toMatch(/cc Koordinator: Owner welt-w2 schläft/);
    const card = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.card;
    expect(card).toMatchObject({ reworkOpen: true, owner: { session: { status: 'sleep' } } });
  });

  it('click: an awake owner gets the rework alone', async () => {
    const a = await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'x', anfrage: a },
    });
    expect(r.json().data.cc).toBeNull();
    expect(agentInbox.unseen(KOORD)).toHaveLength(0);
  });

  it('click: refused for any session header, even one that does not resolve', async () => {
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: { ...asUi, 'x-codeman-parent-session': 'deadbeef-gone' },
      payload: { art: 'abnahme' },
    });
    expect(r.statusCode).toBe(403);
  });

  it('click: nothing to decide without a request (evidence alone opens nothing), and no repeated rework', async () => {
    await entry('ursache', 'U');
    const early = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme' },
    });
    expect(early.statusCode).toBe(409);
    await entry('befund', 'B');
    await entry('fix', 'F', [{ art: 'commit', sha: '9e1f2a7' }]);
    await entry('beleg', 'E', [{ art: 'datei', host: 'albus', pfad: '/x/a.mp4' }]);
    const back = {
      method: 'POST' as const,
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'nachbessern', text: 'x' } as Record<string, unknown>,
    };
    expect((await h.app.inject(back)).statusCode).toBe(409);
    const open = await ask();
    // While a request is open, rework names it too.
    expect((await h.app.inject(back)).statusCode).toBe(409);
    back.payload.anfrage = open;
    expect((await h.app.inject(back)).statusCode).toBe(200);
    expect((await h.app.inject(back)).statusCode).toBe(409);
  });

  it('click: two racing approvals land once', async () => {
    const anfrage = await fill();
    const req = {
      method: 'POST' as const,
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', anfrage },
    };
    // Without the request it saw, an approval is refused.
    const blind = await h.app.inject({ ...req, payload: { art: 'abnahme' } });
    expect(blind.statusCode).toBe(409);
    const codes = (await Promise.all([h.app.inject(req), h.app.inject(req)])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    expect(h.store.read(T1).filter((e) => e.station === 'abnahme')).toHaveLength(1);
  });

  it('request: required fields, one question, a stored picture; jargon refused unless overridden (marked)', async () => {
    const m = multipartFile('l6.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const kopie = async () =>
      (
        await h.app.inject({
          method: 'POST',
          url: '/api/board/3f2a/kopie',
          payload: m.body,
          headers: { ...asAgent, 'content-type': m.contentType },
        })
      ).json().data.kopie;
    const post = async (p: Record<string, unknown>, withPic = true) => {
      const k = withPic ? await kopie() : null;
      return h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel ohne Ringe',
          frage: 'Sind die Ringe weg?',
          refs: k ? [{ art: 'datei', host: 'h', pfad: '/x/l6.png', kopie: k }] : [],
          ohneStand: { grund: 'Test ohne Code' },
          pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', ...(k ? { bilder: [k.id] } : {}) }],
          ...p,
        },
      });
    };
    expect((await post({ aenderung: '' })).statusCode).toBe(400);
    expect((await post({ aenderung: 'x'.repeat(81) })).statusCode).toBe(400);
    expect((await post({ frage: 'Passt das' })).statusCode).toBe(400);
    expect((await post({ frage: 'Passt das? Und das?' })).statusCode).toBe(400);
    expect((await post({}, false)).json().error).toMatch(/mindestens ein Bild oder Video/);
    const jargon = await post({ aenderung: 'Fix in board-flow.ts (a1b2c3d)' });
    expect(jargon.statusCode).toBe(400);
    expect(jargon.json().error).toMatch(/Fachbegriffe im Text für Joe: .*board-flow\.ts/);
    const forced = await post({ aenderung: 'Fix in board-flow.ts', trotzdem: true, technik: 'commit a1b2c3d' });
    expect(forced.statusCode).toBe(200);
    expect(h.store.read(T1).at(-1)).toMatchObject({
      station: 'anfrage',
      anfrage: { aenderung: 'Fix in board-flow.ts', technik: 'commit a1b2c3d', uebersteuert: ['board-flow.ts'] },
    });
    const card = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.card;
    expect(card.category).toBe('wait');
    expect(
      (await h.app.inject({ method: 'POST', url: '/api/board/3f2a/anfrage', headers: asUi, payload: {} })).statusCode
    ).toBe(403);
  });

  it('request: refused on a plan nobody has accepted yet', async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
    h = await createHarness();
    h.store.append({
      task: T1,
      station: 'plan',
      text: 'Ampel\nnachts gelb',
      autor: null,
      klick: { quelle: 'browser-ui' },
      plan: { abt: 'welt' },
    });
    await ask(undefined, undefined, 409);
    expect(h.store.read(T1).some((e) => e.station === 'anfrage')).toBe(false);
  });

  it('click: rate limited in its own bucket (way and origin), separate from agent entries', async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
    const keys: string[] = [];
    const limiter = { take: (k: string) => (keys.push(k), !k.startsWith('klick:')) } as unknown as BoardRateLimiter;
    h = await createHarness(limiter);
    await fill();
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme' },
    });
    expect(r.statusCode).toBe(429);
    expect(new Set(keys)).toEqual(new Set([AGENT, `${AGENT}:kopie`, 'klick:browser-ui:lokal']));
    expect(h.store.read(T1).some((e) => e.station === 'abnahme')).toBe(false);
  });
});

describe('board copies of station files (kopie)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });
  const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const upload = (data: Buffer, mime = 'image/png', headers: Record<string, string> = asAgent) => {
    const m = multipartFile('l6.png', mime, data);
    return h.app.inject({
      method: 'POST',
      url: `/api/board/${T1}/kopie`,
      payload: m.body,
      headers: { ...headers, 'content-type': m.contentType },
    });
  };

  it('an agent uploads, the entry names the copy, the board serves it with ranges', async () => {
    const res = await upload(PNG);
    expect(res.statusCode).toBe(200);
    const kopie = res.json().data.kopie;
    expect(kopie).toMatchObject({ mime: 'image/png', size: PNG.length });
    expect(readdirSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1))).toEqual([kopie.id]);
    const entry = await h.app.inject({
      method: 'POST',
      url: `/api/board/${T1}/eintrag`,
      headers: asAgent,
      payload: {
        station: 'beleg',
        text: 'Strecke L6',
        refs: [{ art: 'datei', host: 'albus', pfad: '/w/l6.png', kopie }],
      },
    });
    expect(entry.statusCode).toBe(200);
    const get = await h.app.inject({ method: 'GET', url: `/api/board/${T1}/kopie/${kopie.id}` });
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toBe('image/png');
    expect(get.headers['x-content-type-options']).toBe('nosniff');
    expect(get.headers['cache-control']).toBe('private, max-age=86400, immutable');
    expect(get.rawPayload.equals(PNG)).toBe(true);
    const part = await h.app.inject({
      method: 'GET',
      url: `/api/board/${T1}/kopie/${kopie.id}`,
      headers: { range: 'bytes=0-3' },
    });
    expect(part.statusCode).toBe(206);
    expect(part.rawPayload.equals(PNG.subarray(0, 4))).toBe(true);
  });

  it('refuses a browser, a wrong type, a fake picture; serves only copies an entry names', async () => {
    expect((await upload(PNG, 'image/png', asUi)).statusCode).toBe(403);
    expect((await upload(PNG, 'application/pdf')).statusCode).toBe(415);
    expect((await upload(Buffer.from('<script>x</script>'))).statusCode).toBe(415);
    expect(() => readdirSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1))).not.toThrow();
    expect(readdirSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1))).toEqual([]);
    // Uploaded but never named by an entry: not served.
    const id = (await upload(PNG)).json().data.kopie.id;
    expect((await h.app.inject({ method: 'GET', url: `/api/board/${T1}/kopie/${id}` })).statusCode).toBe(404);
    // An entry may only name a copy this card holds.
    const bad = await h.app.inject({
      method: 'POST',
      url: `/api/board/${T1}/eintrag`,
      headers: asAgent,
      payload: {
        station: 'befund',
        text: 'x',
        refs: [
          {
            art: 'datei',
            host: 'albus',
            pfad: '/w/a.png',
            kopie: { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 },
          },
        ],
      },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('a copy is named once, with its stored type; a failed entry lets the session take it back', async () => {
    const kopie = (await upload(PNG)).json().data.kopie;
    const name = (k: unknown) =>
      h.app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: asAgent,
        payload: { station: 'befund', text: 'x', refs: [{ art: 'datei', host: 'h', pfad: '/w/a.png', kopie: k }] },
      });
    expect((await name({ ...kopie, mime: 'video/mp4' })).statusCode).toBe(400);
    expect((await name(kopie)).statusCode).toBe(200);
    expect((await name(kopie)).statusCode).toBe(400);
    // Named: no take-back.
    const del = (id: string) =>
      h.app.inject({ method: 'DELETE', url: `/api/board/${T1}/kopie/${id}`, headers: asAgent });
    expect((await del(kopie.id)).statusCode).toBe(404);
    // Not named: the uploader takes it back, the file is gone, a browser cannot.
    const loose = (await upload(PNG)).json().data.kopie;
    expect(
      (await h.app.inject({ method: 'DELETE', url: `/api/board/${T1}/kopie/${loose.id}`, headers: asUi })).statusCode
    ).toBe(404);
    expect((await del(loose.id)).statusCode).toBe(200);
    expect(readdirSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1))).toEqual([kopie.id]);
  });

  it('a card over 50 MB takes no more copies (409)', async () => {
    mkdirSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1), { recursive: true });
    const fd = openSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1, 'c0c0c0c0-1111-4222-8333-444455556666'), 'w');
    writeSync(fd, Buffer.from([0]), 0, 1, 50 * 1024 * 1024 - 4);
    closeSync(fd);
    const res = await upload(PNG);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('card limit 50 MB reached');
    expect(readdirSync(join(h.dir, 'projekte', '_ohne', 'dateien', T1))).toHaveLength(1);
  });
});

describe('board titel (Joe title)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });
  const titel = (text: unknown, headers: Record<string, string> = asAgent) =>
    h.app.inject({ method: 'POST', url: `/api/board/3f2a/titel`, headers, payload: { text } });

  it('any session sets it, newest wins, the card keeps the Taskwarrior title and shows the author', async () => {
    expect((await titel('Ringe am Kegel weg')).statusCode).toBe(200);
    expect((await titel('  Kegel ohne Ringe  ')).statusCode).toBe(200);
    const card = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.card;
    expect(card.title).toBe('Kegel-Ringe');
    expect(card.titelJoe).toMatchObject({ text: 'Kegel ohne Ringe', autor: 'welt-w2' });
    // Not a flow node, no owner change, no activity.
    const flow = (await h.app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.flow;
    expect(flow.nodes.filter((n: { station: string }) => n.station === 'joetitel')).toHaveLength(0);
  });

  it('refuses a browser, over 80 characters, more than one line, empty', async () => {
    expect((await titel('x', asUi)).statusCode).toBe(403);
    expect((await titel('x'.repeat(81))).statusCode).toBe(400);
    expect((await titel('a\nb')).statusCode).toBe(400);
    expect((await titel('   ')).statusCode).toBe(400);
    expect((await titel('x'.repeat(80))).statusCode).toBe(200);
  });
});

describe('board decisions (entscheidung)', () => {
  let h: Harness;
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness();
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });
  const ask = (p: Record<string, unknown> = {}, headers: Record<string, string> = asAgent) =>
    h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/entscheidung',
      headers,
      payload: {
        frage: 'Welche Farbe soll der Himmel nachts haben?',
        optionen: [
          { key: 'a', text: 'Dunkelblau' },
          { key: 'b', text: 'Schwarz mit Sternen' },
        ],
        empfehlung: 'b',
        ...p,
      },
    });
  const answer = (id: string, payload: Record<string, unknown>, headers: Record<string, string> = asUi) =>
    h.app.inject({ method: 'POST', url: `/api/board/entscheidung/${id}/antwort`, headers, payload });
  const detail = async () => (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;

  it('titel and worum are stored and shown; bad ones and jargon are refused', async () => {
    const r = await ask({ titel: 'Nachthimmel', worum: 'Der Himmel ist nachts zu hell. Joe hat es bemerkt.' });
    expect(r.statusCode).toBe(200);
    const d = await detail();
    expect(d.entscheidungen[0]).toMatchObject({
      titel: 'Nachthimmel',
      worum: 'Der Himmel ist nachts zu hell. Joe hat es bemerkt.',
    });
    for (const bad of [
      { titel: 'x'.repeat(81) },
      { titel: 'eins\nzwei' },
      { worum: 'x'.repeat(601) },
      { worum: '' },
      { worum: 'Im sky_shader.wgsl ist es falsch.' },
    ]) {
      expect((await ask(bad)).statusCode, JSON.stringify(bad)).toBeGreaterThanOrEqual(400);
    }
    expect((await detail()).entscheidungen).toHaveLength(1);
  });

  it('several open per card; the card waits for Joe; an option click answers once and mails the owner', async () => {
    const a = (await ask()).json().data.id as string;
    const b = (await ask({ frage: 'Soll der Mond sichtbar sein?', empfehlung: undefined })).json().data.id as string;
    let d = await detail();
    expect(d.card).toMatchObject({ category: 'wait', entscheidungenOffen: 2 });
    expect(d.entscheidungen.map((x: { id: string }) => x.id)).toEqual([a, b]);
    expect(d.entscheidungen[0]).toMatchObject({ empfehlung: 'b', antwort: null });
    // An agent cannot answer.
    expect((await answer(a, { option: 'a' }, { ...asUi, ...asAgent })).statusCode).toBe(403);
    const r = await answer(a.slice(0, 8), { option: 'b' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toMatchObject({ quelle: 'browser-ui', posted: { to: AGENT, ok: true } });
    expect((await answer(a, { option: 'a' })).statusCode).toBe(409);
    expect(h.store.read(T1).at(-1)).toMatchObject({
      station: 'entschieden',
      ref: a,
      wahl: { option: 'b', text: 'Schwarz mit Sternen' },
      klick: { quelle: 'browser-ui' },
    });
    const mail = agentInbox
      .unseen(AGENT)
      .map((m) => m.text)
      .join('\n');
    expect(mail).toBe(
      `[Board-Entscheidung] 3f2a91c0 Welche Farbe soll der Himmel nachts haben?: b) Schwarz mit Sternen (Ereignis ${h.store
        .read(T1)
        .find((e) => e.station === 'entschieden')!
        .id.slice(0, 8)}) | Herkunft: Joe (Browser) · lokal`
    );
    d = await detail();
    expect(d.card.entscheidungenOffen).toBe(1);
    expect(d.entscheidungen[0].antwort).toMatchObject({ option: 'b', text: 'Schwarz mit Sternen' });
    // "Anderes …": own words, at most 500 characters.
    expect((await answer(b, { text: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await answer(b, { option: 'z' })).statusCode).toBe(400);
    expect((await answer(b, { text: 'Nur bei Vollmond\nsonst nicht' })).statusCode).toBe(200);
    expect(agentInbox.unseen(AGENT).at(-1)!.text).toContain(': Anderes: Nur bei Vollmond sonst nicht (Ereignis ');
    d = await detail();
    expect(d.card.entscheidungenOffen).toBe(0);
    expect(d.card.category).not.toBe('wait');
  });

  it('an approved card stays approved with an open decision; a helper who asked hears the answer too', async () => {
    const entry = (station: string, text: string, refs?: unknown[]) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/eintrag',
        headers: asAgent,
        payload: { station, text, refs },
      });
    await entry('ursache', 'U');
    await entry('befund', 'B');
    await entry('fix', 'F', [{ art: 'commit', sha: '9e1f2a7' }]);
    await entry('beleg', 'E', [{ art: 'datei', host: 'albus', pfad: '/x/a.mp4' }]);
    const m = multipartFile('l6.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const up = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/kopie',
      payload: m.body,
      headers: { ...asAgent, 'content-type': m.contentType },
    });
    const kopie = up.json().data.kopie;
    const req = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/anfrage',
      headers: asAgent,
      payload: {
        aenderung: 'Kegel ohne Ringe',
        frage: 'Sind die Ringe weg?',
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', kopie }],
        ohneStand: { grund: 'Test ohne Code' },
        pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: [kopie.id] }],
      },
    });
    h.store.append({
      task: T1,
      station: 'urteil',
      text: 'p1 ok',
      autor: null,
      ort: 'Board',
      ref: req.json().data.id,
      urteil: { punkt: 'p1', wert: 'ok' },
      klick: { quelle: 'browser-ui', weg: 'domain' },
    });
    const klick = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/klick',
      headers: asUi,
      payload: { art: 'abnahme', anfrage: req.json().data.id },
    });
    expect(klick.statusCode).toBe(200);
    const HELPER = 'bbbbbbbb-2222-4222-8222-222222222222';
    const base = h.ctx.sessions.get(AGENT) as unknown as Record<string, unknown>;
    h.ctx.sessions.set(HELPER, { ...base, id: HELPER, name: 'helfer-w3' } as never);
    const id = (await ask({}, { 'x-codeman-parent-session': HELPER })).json().data.id as string;
    expect((await detail()).card).toMatchObject({ category: 'ok', entscheidungenOffen: 1 });
    const r = await answer(id, { option: 'a' });
    expect(r.json().data).toMatchObject({ posted: { to: AGENT }, auchAn: { to: HELPER } });
  });

  it('refuses a browser, one option, an unknown recommendation, jargon (unless overridden)', async () => {
    expect((await ask({}, asUi)).statusCode).toBe(403);
    expect((await ask({ optionen: [{ key: 'a', text: 'x' }] })).statusCode).toBe(400);
    expect((await ask({ empfehlung: 'c' })).statusCode).toBe(400);
    expect((await ask({ frage: 'Welche Farbe?\nZweite Zeile' })).statusCode).toBe(400);
    const j = await ask({
      optionen: [
        { key: 'a', text: 'sky_shader.wgsl' },
        { key: 'b', text: 'Schwarz' },
      ],
    });
    expect(j.statusCode).toBe(400);
    const t = await ask({
      optionen: [
        { key: 'a', text: 'sky_shader.wgsl' },
        { key: 'b', text: 'Schwarz' },
      ],
      trotzdem: true,
    });
    expect(t.json().data.uebersteuert).toEqual(['sky_shader.wgsl']);
  });
});

describe('board milestones (meilenstein) and the project map', () => {
  let h: Harness;
  const T2 = '7b7b7b7b-1111-4222-8333-444455556666';
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness(undefined, () =>
      loadProjects({
        projekte: {
          neon: {
            tw_projekt: 'neon',
            bereiche: [
              { key: 'welt', name: 'Welt', abteilungen: ['welt'], baut_auf: ['release'], leitung: 'welt-chef' },
              { key: 'level', name: 'Level' },
              { key: 'release', name: 'Release' },
            ],
            koordinator: 'gf',
            meilensteine: [
              { key: 'l6-10', bereich: 'level', name: 'Strecken L6–L10' },
              { key: 'sicher', bereich: 'welt', name: 'Karte sicher', status: 'fertig' },
            ],
          },
          zweit: { name: 'Zweites Spiel', tw_projekt: 'anderes' },
        },
      })
    );
    h.twTasks.push({ uuid: T2, description: 'Leitplanken', project: 'neon.welt', tags: ['problem'] });
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });
  const setMs = (task: string, payload: Record<string, unknown>, headers: Record<string, string> = asAgent) =>
    h.app.inject({ method: 'POST', url: `/api/board/${task}/meilenstein`, headers, payload });
  const map = async () => (await h.app.inject({ method: 'GET', url: '/api/board/projekt/neon/karte' })).json().data;

  it('a session sets a milestone and folgt; the map shows them vorläufig; unknown keys and self-follow refused', async () => {
    expect((await setMs('3f2a', { meilenstein: 'l6-10' }, {})).statusCode).toBe(403);
    const bad = await setMs('3f2a', { meilenstein: 'gibtsnicht' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('open: l6-10');
    expect((await setMs('3f2a', { folgt: ['3f2a'] })).statusCode).toBe(400);
    const ok = await setMs('3f2a', { meilenstein: 'l6-10', folgt: ['7b7b'] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().data.meilenstein).toEqual({ key: 'l6-10', folgt: [T2] });
    let m = await map();
    expect(m.quelle).toBe('vorlaeufig');
    expect(m.zuordnung[T1]).toEqual({ meilenstein: 'l6-10', bereich: 'level', herkunft: 'board' });
    expect(m.zuordnung[T2]).toEqual({ meilenstein: null, bereich: 'welt', herkunft: null });
    expect(m.pfeile).toEqual([{ von: T2, nach: T1, art: 'folgt', herkunft: 'board' }]);
    expect(m.erledigt.state).toBe('nur-board');
    // "-" clears the milestone, folgt stays.
    await setMs('3f2a', { meilenstein: null });
    m = await map();
    expect(m.zuordnung[T1].meilenstein).toBeNull();
    expect(m.pfeile).toHaveLength(1);
    // The card itself carries the newest entry.
    const card = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.card;
    expect(card.meilensteinEintrag).toMatchObject({ key: null, folgt: [T2], autor: 'welt-w2' });
    // Joe from the board (the map's "+ Aufgabe") sets it too, as Board.
    expect((await setMs('3f2a', { meilenstein: 'l6-10' }, asUi)).statusCode).toBe(200);
    const viaUi = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data.card;
    expect(viaUi.meilensteinEintrag).toMatchObject({ key: 'l6-10', autor: 'Board' });
    expect((await h.app.inject({ method: 'GET', url: '/api/board/projekt/gibtsnicht/karte' })).statusCode).toBe(404);
  });

  it('Taskwarrior milestones and finished tasks of another project stay off the map', async () => {
    const O = (n: number) => `0${n}0${n}0${n}0${n}-1111-4222-8333-444455556666`;
    h.twSide.ms = [
      {
        uuid: O(1),
        description: 'MS Neon',
        project: 'neon.welt',
        tags: ['meilenstein'],
        status: 'pending',
        depends: [T2],
      },
      { uuid: O(2), description: 'MS fremd', project: 'anderes', tags: ['meilenstein'], status: 'pending' },
    ];
    h.twSide.done = [
      {
        uuid: O(3),
        description: 'Neon fertig',
        project: 'neon',
        tags: ['problem'],
        status: 'completed',
        end: '2026-11-28T10:00:00Z',
      },
      {
        uuid: O(4),
        description: 'Fremd fertig',
        project: 'anderes.x',
        tags: ['problem'],
        status: 'completed',
        end: '2026-11-28T10:00:00Z',
      },
    ];
    const m = await map();
    expect(m.quelle).toBe('tw');
    expect(m.ohneBereich.meilensteine.map((x: { name: string }) => x.name)).toEqual(['MS Neon']);
    expect(m.erledigt).toMatchObject({ state: 'ok', karten: [{ task: O(3), title: 'Neon fertig' }] });
  });

  it('a milestone on a task created a moment ago (not yet in the cache) is accepted', async () => {
    await h.app.inject({ method: 'GET', url: '/api/board' });
    const FRESH = 'f1f1f1f1-1111-4222-8333-444455556666';
    h.twTasks.push({ uuid: FRESH, description: 'Neu', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' });
    h.clock.t += 6_000;
    const r = await setMs(FRESH, { meilenstein: 'l6-10', folgt: [T2] });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.task).toBe(FRESH);
    // An empty folgt clears the arrows (with a readable label).
    const c = await setMs(FRESH, { folgt: [] });
    expect(c.statusCode).toBe(200);
    expect(c.json().data.meilenstein).toEqual({ folgt: [] });
  });

  it('Joe (BK 2cff1807): only owner, lead of the card department, coordinator or the board set it; others 409, logged', async () => {
    const base = h.ctx.sessions.get(AGENT) as unknown as Record<string, unknown>;
    const as = (id: string, name: string) => {
      h.ctx.sessions.set(id, { ...base, id, name } as never);
      return { 'x-codeman-parent-session': id };
    };
    const fremd = as('cccccccc-3333-4333-8333-333333333333', 'level-w5');
    const chef = as('bbbbbbbb-2222-4222-8222-222222222222', 'welt-chef');
    const koord = as(KOORD, 'gf');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const r = await setMs('3f2a', { meilenstein: 'l6-10' }, fremd);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/its owner \(welt-w2\), the lead of welt or the coordinator of neon \(gf\)/);
      expect(warn.mock.calls.flat().join('\n')).toMatch(
        /\[board\] meilenstein verweigert: level-w5 \(cccccccc\) auf Karte 3f2a91c0/
      );
      expect((await setMs('3f2a', { folgt: [T2] }, fremd)).statusCode).toBe(409);
      expect(h.store.read(T1).some((e) => e.station === 'meilenstein')).toBe(false);
      // BK 675aafab: the refusal stands on the card as a plain note, once per card and session in 10 min.
      const notiz = () => h.store.read(T1).filter((e) => e.station === 'notiz' && e.text.startsWith('abgelehnt:'));
      expect(notiz()).toHaveLength(1);
      expect(notiz()[0]).toMatchObject({
        text: 'abgelehnt: Meilenstein keiner → l6-10 durch level-w5',
        autor: { session: 'cccccccc-3333-4333-8333-333333333333', name: 'level-w5' },
        leise: true,
      });
      h.clock.t += 10 * 60_000;
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000);
      try {
        expect((await setMs('3f2a', { folgt: [T2] }, fremd)).statusCode).toBe(409);
      } finally {
        vi.mocked(Date.now).mockRestore();
      }
      expect(notiz().map((e) => e.text)).toEqual([
        'abgelehnt: Meilenstein keiner → l6-10 durch level-w5',
        'abgelehnt: folgt (1 Karte) durch level-w5',
      ]);
    } finally {
      warn.mockRestore();
    }
    expect((await setMs('3f2a', { meilenstein: 'l6-10' })).statusCode).toBe(200); // owner
    expect((await setMs('3f2a', { meilenstein: null }, chef)).statusCode).toBe(200); // lead of welt
    expect((await setMs('3f2a', { meilenstein: 'l6-10' }, koord)).statusCode).toBe(200); // coordinator
    expect((await setMs('3f2a', { meilenstein: null }, asUi)).statusCode).toBe(200); // the board
  });

  it('a Taskwarrior milestone task is not a card', async () => {
    h.twTasks.push({
      uuid: 'aaaaaaaa-1111-4222-8333-444455556666',
      description: 'MS',
      project: 'neon.welt',
      tags: ['problem', 'meilenstein'],
    });
    h.clock.t += 120_000;
    const list = (await h.app.inject({ method: 'GET', url: '/api/board' })).json().data;
    expect(list.cards.map((c: { task: string }) => c.task)).not.toContain('aaaaaaaa-1111-4222-8333-444455556666');
  });
});

describe('board decisions: Joe changes an answer (aendert)', () => {
  let h: Harness;
  const CHEF = 'bbbbbbbb-2222-4222-8222-222222222222';
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness(undefined, () =>
      loadProjects({
        projekte: {
          neon: {
            tw_projekt: 'neon',
            bereiche: [
              { key: 'welt', name: 'Welt', abteilungen: ['welt'], leitung: 'welt-chef' },
              { key: 'release', name: 'Release' },
            ],
            koordinator: 'gf',
          },
        },
      })
    );
    const base = h.ctx.sessions.get(AGENT) as unknown as Record<string, unknown>;
    h.ctx.sessions.set(CHEF, { ...base, id: CHEF, name: 'welt-chef' } as never);
    h.ctx.sessions.set(KOORD, { ...base, id: KOORD, name: 'gf' } as never);
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });
  const ask = async () =>
    (
      await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/entscheidung',
        headers: asAgent,
        payload: {
          frage: 'Welche Farbe soll der Himmel nachts haben?',
          optionen: [
            { key: 'a', text: 'Dunkelblau' },
            { key: 'b', text: 'Schwarz mit Sternen' },
          ],
        },
      })
    ).json().data.id as string;
  const answer = (id: string, payload: Record<string, unknown>, headers: Record<string, string> = asUi) =>
    h.app.inject({ method: 'POST', url: `/api/board/entscheidung/${id}/antwort`, headers, payload });
  const detail = async () => (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
  const validId = async () => (await detail()).entscheidungen[0].antwort.id as string;
  const mail = (id: string) => agentInbox.unseen(id).map((m) => m.text);

  it('without aendert a second answer stays a 409; with the valid id the change is a new line, nothing overwritten', async () => {
    const q = await ask();
    expect((await answer(q, { option: 'a' })).statusCode).toBe(200);
    expect((await answer(q, { option: 'b' })).statusCode).toBe(409);
    const erste = await validId();
    const r = await answer(q, { option: 'b', aendert: erste });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.geaendert).toBe(true);
    const lines = h.store.read(T1).filter((e) => e.station === 'entschieden');
    expect(lines).toHaveLength(2);
    expect(lines[0].wahl).toMatchObject({ option: 'a' });
    expect(lines[1]).toMatchObject({ aendert: erste, wahl: { option: 'b' }, klick: { quelle: 'browser-ui' } });
    const a = (await detail()).entscheidungen[0].antwort;
    expect(a).toMatchObject({ id: lines[1].id, option: 'b' });
    expect(a.frueher).toEqual([expect.objectContaining({ option: 'a', text: 'Dunkelblau' })]);
    // The owner (and asker) hear: old → new, with the question id.
    expect(mail(AGENT).at(-1)).toBe(
      `[Board-Entscheidung geändert] 3f2a91c0 entscheid:${q.slice(0, 8)} Welche Farbe soll der Himmel nachts haben?: Joe hat geändert: a) Dunkelblau → b) Schwarz mit Sternen (Ereignis ${lines[1].id.slice(0, 8)}) | Herkunft: Joe (Browser) · lokal`
    );
  });

  it('a change that is not allowed: unanswered 409, stale aendert 409, same choice 400, withdrawn 409, bad id 400', async () => {
    const q = await ask();
    expect((await answer(q, { option: 'a', aendert: 'a1a1a1a1-1111-4222-8333-444455556666' })).statusCode).toBe(409);
    await answer(q, { option: 'a' });
    const erste = await validId();
    expect((await answer(q, { option: 'a', aendert: erste })).statusCode).toBe(400);
    expect((await answer(q, { text: 'Anderes', aendert: 'nope' })).statusCode).toBe(400);
    expect((await answer(q, { option: 'b', aendert: erste })).statusCode).toBe(200);
    // Two tabs: the second still holds the first id.
    expect((await answer(q, { option: 'a', aendert: erste })).statusCode).toBe(409);
    // Own words: the same words again are no change.
    const zweite = await validId();
    expect((await answer(q, { text: 'Violett', aendert: zweite })).statusCode).toBe(200);
    expect((await answer(q, { text: 'Violett', aendert: await validId() })).statusCode).toBe(400);
    // A withdrawn question takes no answer at all.
    const q2 = await ask();
    const w = await h.app.inject({
      method: 'POST',
      url: '/api/board/zurueckziehen',
      headers: asAgent,
      payload: { ziel: q2, grund: 'Erledigt' },
    });
    expect(w.statusCode).toBe(200);
    // Neither a first answer nor a change is taken.
    expect((await answer(q2, { option: 'a' })).statusCode).toBe(409);
    expect((await answer(q2, { option: 'a', aendert: erste })).statusCode).toBe(409);
  });

  it('header 403 and the click limit stay: a change counts as a click', async () => {
    const q = await ask();
    await answer(q, { option: 'a' });
    expect((await answer(q, { option: 'b', aendert: await validId() }, { ...asUi, ...asAgent })).statusCode).toBe(403);
    await h.app.close();
    h = await createHarness(new BoardRateLimiter(1, 60_000));
    const q3 = await ask();
    expect((await answer(q3, { option: 'a' })).statusCode).toBe(200);
    expect((await answer(q3, { option: 'b', aendert: await validId() })).statusCode).toBe(429);
  });

  it('somebody acted after the answer: the lead of the department and the GF get a copy, once each', async () => {
    const q = await ask();
    await answer(q, { option: 'a' });
    await sleep(5);
    h.store.append({
      task: T1,
      station: 'fix',
      text: 'Himmel gefärbt',
      refs: [{ art: 'commit', sha: '9e1f2a7' }],
      autor: { session: AGENT, name: 'welt-w2' },
    });
    const r = await answer(q, { option: 'b', aendert: await validId() });
    expect(r.statusCode).toBe(200);
    const d = r.json().data;
    expect(d.cc).toEqual([
      { rolle: 'leitung', an: CHEF },
      { rolle: 'gf', an: KOORD },
    ]);
    for (const id of [CHEF, KOORD]) {
      const m = mail(id);
      expect(m).toHaveLength(1);
      expect(m[0]).toMatch(
        /^\[Board-Entscheidung geändert\] .* → b\) Schwarz mit Sternen .* · welt-w2 hat schon danach gehandelt: fix \d\d:\d\d$/
      );
    }
    // The owner got the plain line, not the extra.
    expect(mail(AGENT).at(-1)).not.toContain('hat schon danach gehandelt');
  });

  it("nobody acted (only comments, quiet notes, Joe's own clicks): no copies; the detail says gehandelt: null", async () => {
    const q = await ask();
    await answer(q, { option: 'a' });
    await sleep(5);
    h.store.append({ task: T1, station: 'kommentar', text: 'Frage dazu', autor: { session: AGENT, name: 'welt-w2' } });
    h.store.append({
      task: T1,
      station: 'notiz',
      text: 'leise',
      autor: { session: AGENT, name: 'welt-w2' },
      leise: true,
    });
    h.store.append({ task: T1, station: 'notiz', text: 'Joes Notiz', autor: null });
    expect((await detail()).entscheidungen[0].gehandelt).toBeNull();
    const r = await answer(q, { option: 'b', aendert: await validId() });
    expect(r.json().data.cc).toEqual([]);
    expect(mail(CHEF)).toEqual([]);
    expect(mail(KOORD)).toEqual([]);
  });

  it('the lead or the GF cannot be found (not running, ambiguous): no copy, the reason is in cc', async () => {
    h.ctx.sessions.delete(CHEF);
    const base = h.ctx.sessions.get(AGENT) as unknown as Record<string, unknown>;
    h.ctx.sessions.set('ffffffff-6666-4666-8666-666666666666', {
      ...base,
      id: 'ffffffff-6666-4666-8666-666666666666',
      name: 'gf',
    } as never);
    const q = await ask();
    await answer(q, { option: 'a' });
    await sleep(5);
    h.store.append({
      task: T1,
      station: 'fix',
      text: 'F',
      refs: [{ art: 'commit', sha: '9e1f2a7' }],
      autor: { session: AGENT, name: 'welt-w2' },
    });
    const r = await answer(q, { option: 'b', aendert: await validId() });
    expect(r.json().data.cc).toEqual([
      { rolle: 'leitung', an: null, grund: expect.any(String) },
      { rolle: 'gf', an: null, grund: expect.any(String) },
    ]);
  });
});

describe("board entries of other sessions are marked (Paket D5', no new lock)", () => {
  let h: Harness;
  const QA = 'bbbbbbbb-2222-4222-8222-222222222222';
  const LEITUNG = 'cccccccc-3333-4333-8333-333333333333';
  const GF = 'dddddddd-4444-4444-8444-444444444444';
  const FREMD = 'ffffffff-7777-4777-8777-777777777777';
  const as = (id: string) => ({ 'x-codeman-parent-session': id });
  const post = (who: string, station: string, text = 'Tests grün: 12/12') =>
    h.app.inject({ method: 'POST', url: '/api/board/3f2a/eintrag', headers: as(who), payload: { station, text } });
  const entries = () => h.store.read(T1);
  const mails = (id: string) => agentInbox.unseen(id).map((m) => m.text);
  beforeEach(async () => {
    agentInbox.resetForTests();
    h = await createHarness(undefined, () =>
      loadProjects({
        projekte: {
          neon: {
            tw_projekt: 'neon',
            bereiche: [
              { key: 'welt', name: 'Welt', abteilungen: ['welt'], leitung: 'welt-chef' },
              { key: 'qa', name: 'QA', abteilungen: ['qa'] },
              { key: 'release', name: 'Release' },
            ],
            koordinator: 'gf',
          },
        },
      })
    );
    const base = h.ctx.sessions.get(AGENT) as unknown as Record<string, unknown>;
    for (const [id, name] of [
      [QA, 'qa-w1'],
      [LEITUNG, 'welt-chef'],
      [GF, 'gf'],
      [FREMD, 'blumen-w9'],
    ])
      h.ctx.sessions.set(id, { ...base, id, name } as never);
  });
  afterEach(async () => {
    await h.app.close();
    rmSync(h.dir, { recursive: true, force: true });
  });

  it('the owner writes: no mark, no mail', async () => {
    expect((await post(AGENT, 'befund')).statusCode).toBe(200);
    expect(entries().at(-1)).not.toHaveProperty('fremd');
    expect(mails(AGENT)).toEqual([]);
  });
  it('QA writes a befund on a foreign card: 200, marked "QA", the owner gets one line', async () => {
    const r = await post(QA, 'befund');
    expect(r.statusCode).toBe(200);
    expect(entries().at(-1)).toMatchObject({ station: 'befund', fremd: 'QA' });
    const m = mails(AGENT);
    expect(m).toHaveLength(1);
    expect(m[0]).toContain('QA: qa-w1');
    expect(m[0]).toContain('befund');
    expect(m[0]).toContain('codeman agent board show 3f2a91c0');
  });
  it('every station of the five is marked; the line only for ursache, befund, fix, beleg (K4)', async () => {
    for (const st of ['ursache', 'befund', 'fix', 'beleg', 'notiz']) {
      agentInbox.resetForTests();
      h.ctx.sessions.set(`${st}-0000-4000-8000-000000000000`, {
        ...(h.ctx.sessions.get(AGENT) as object),
        id: `${st}-0000-4000-8000-000000000000`,
        name: 'qa-w1',
      } as never);
      const r = await post(`${st}-0000-4000-8000-000000000000`, st);
      expect(r.statusCode, st).toBe(200);
      expect(entries().at(-1), st).toMatchObject({ station: st, fremd: 'QA' });
      expect(mails(AGENT).length, st).toBe(st === 'notiz' ? 0 : 1);
    }
  });
  it('K4: two quick entries of one session on one card give ONE line; another session or card does its own', async () => {
    await post(QA, 'befund', 'eins');
    await post(QA, 'fix', 'zwei');
    expect(mails(AGENT)).toHaveLength(1);
    expect(entries().filter((e) => e.fremd)).toHaveLength(2);
    await post(FREMD, 'beleg', 'drei');
    expect(mails(AGENT)).toHaveLength(2);
  });
  it('K5: the lead of the card\'s department is NOT foreign (no mark, no mail); a coordinator is ("Koordination")', async () => {
    expect((await post(LEITUNG, 'fix')).statusCode).toBe(200);
    expect(entries().at(-1)).not.toHaveProperty('fremd');
    expect(mails(AGENT)).toEqual([]);
    expect((await post(GF, 'befund')).statusCode).toBe(200);
    expect(entries().at(-1)).toMatchObject({ fremd: 'Koordination' });
    expect(mails(AGENT)[0]).toContain('Koordination: gf');
  });
  it('a session of no department is marked "andere Sitzung"', async () => {
    expect((await post(FREMD, 'befund')).statusCode).toBe(200);
    expect(entries().at(-1)).toMatchObject({ fremd: 'andere Sitzung' });
  });
  it('the mark comes from the resolved session, never from the body', async () => {
    const r = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/eintrag',
      headers: as(QA),
      payload: { station: 'befund', text: 'x', fremd: 'Owner', autor: { session: AGENT } },
    });
    expect(r.statusCode).toBe(200);
    expect(entries().at(-1)).toMatchObject({ fremd: 'QA' });
    const o = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/eintrag',
      headers: as(AGENT),
      payload: { station: 'befund', text: 'y', fremd: 'QA' },
    });
    expect(o.statusCode).toBe(200);
    expect(entries().at(-1)).not.toHaveProperty('fremd');
  });
  it('no new lock: every foreign write that went through before still does (all five stations, other rights unchanged)', async () => {
    for (const st of ['ursache', 'befund', 'fix', 'beleg', 'notiz'])
      expect((await post(FREMD, st)).statusCode, st).toBe(200);
    // the existing locks stay: a foreign session still cannot set the status or write the progress line
    const stand = await h.app.inject({
      method: 'POST',
      url: '/api/board/3f2a/stand',
      headers: as(FREMD),
      payload: { laeuft: 'x' },
    });
    expect(stand.statusCode).toBe(403);
  });
  it('W1: a card with no owner at all: the first writer is no foreigner and becomes the owner, a second writer is foreign', async () => {
    const T3 = '9a9a9a9a-3333-4333-8333-000000000003';
    h.twTasks.push({ uuid: T3, description: 'Ohne Owner', project: 'neon.welt', tags: ['problem'] });
    const eintrag = (who: string, station = 'befund') =>
      h.app.inject({
        method: 'POST',
        url: `/api/board/${T3}/eintrag`,
        headers: as(who),
        payload: { station, text: `von ${who.slice(0, 4)}` },
      });
    const lesen = () => h.store.read(T3);
    expect((await eintrag(QA)).statusCode).toBe(200);
    expect(lesen().at(-1)).not.toHaveProperty('fremd');
    expect(mails(QA)).toEqual([]);
    const d = (await h.app.inject({ method: 'GET', url: `/api/board/${T3}` })).json().data;
    expect(d.card.owner).toMatchObject({ name: 'qa-w1' });
    expect((await eintrag(FREMD)).statusCode).toBe(200);
    expect(lesen().at(-1)).toMatchObject({ fremd: 'andere Sitzung' });
    expect(mails(QA)).toHaveLength(1);
    // the first writer stays the owner after the second one wrote
    const d2 = (await h.app.inject({ method: 'GET', url: `/api/board/${T3}` })).json().data;
    expect(d2.card.owner.name).toBe('qa-w1');
  });
  it('W2: an IMPORTED card without `zustaendig` (head by the import) has no owner either: the first befund is no foreigner and its writer becomes the owner, a second writer is foreign', async () => {
    const T4 = '7b7b7b7b-4444-4444-8444-000000000004';
    h.store.append({
      task: T4,
      station: 'karte',
      text: 'Alte Karte',
      autor: { session: 'tw-import', name: 'Import aus Taskwarrior' },
      projekt: 'neon',
      karte: { titel: 'Alte Karte', abt: 'welt', art: 'task' },
    } as never);
    const eintrag = (who: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/board/${T4}/eintrag`,
        headers: as(who),
        payload: { station: 'befund', text: 'Test läuft' },
      });
    const stand = (who: string) =>
      h.app.inject({ method: 'POST', url: `/api/board/${T4}/stand`, headers: as(who), payload: { laeuft: 'x' } });
    // the rights are as before: nobody but the coordination (and leads) writes the progress line of a card without an owner
    expect((await stand(FREMD)).statusCode).toBe(403);
    expect((await stand(AGENT)).statusCode).toBe(403);
    expect((await stand(GF)).statusCode).toBe(200);
    expect((await eintrag(QA)).statusCode).toBe(200);
    expect(
      h.store
        .read(T4)
        .filter((e) => e.station === 'befund')
        .at(-1)
    ).not.toHaveProperty('fremd');
    expect(mails(QA)).toEqual([]);
    expect((await h.app.inject({ method: 'GET', url: `/api/board/${T4}` })).json().data.card.owner.name).toBe('qa-w1');
    expect((await eintrag(FREMD)).statusCode).toBe(200);
    expect(
      h.store
        .read(T4)
        .filter((e) => e.station === 'befund')
        .at(-1)
    ).toMatchObject({ fremd: 'andere Sitzung' });
    expect(mails(QA)).toHaveLength(1);
  });
  it('K1: the mailbox line says that more entries may follow without a new line', async () => {
    await post(QA, 'befund');
    expect(mails(AGENT)[0]).toMatch(
      /Weitere Einträge dieser Sitzung in den nächsten 2 Minuten können folgen, ohne neue Zeile/
    );
  });
  it('the entry shows on the flow node and in the card detail', async () => {
    await post(QA, 'befund');
    const d = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    expect(d.flow.nodes.find((n: { station: string }) => n.station === 'befund')).toMatchObject({ fremd: 'QA' });
  });

  describe('Pflicht-Stand: POST …/anfrage needs a commit or ohneStand', () => {
    const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const commit = {
      sha: SHA,
      branch: 'feat/x',
      repo: 'neon',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T09:00:00Z',
    };
    const post = async (extra: Record<string, unknown>) => {
      const m = multipartFile('l6.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
      const up = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      const kopie = up.json().data.kopie;
      return h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel ohne Ringe',
          frage: 'Sind die Ringe weg?',
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', kopie }],
          pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: [kopie.id] }],
          ...extra,
        },
      });
    };
    it('neither: 400, the message names BOTH ways literally; nothing is stored', async () => {
      const r = await post({});
      expect(r.statusCode).toBe(400);
      const msg = JSON.stringify(r.json());
      expect(msg).toContain('--sha <stand>');
      expect(msg).toContain('--ohne-stand \\"<Grund>\\"');
      expect(h.store.read(T1).filter((e) => e.station === 'anfrage')).toHaveLength(0);
    });
    it('both: 400; a bad reason (empty, two lines, over 200 characters): 400', async () => {
      expect((await post({ commit, ohneStand: { grund: 'Plan' } })).statusCode).toBe(400);
      for (const grund of ['', 'a\nb', 'x'.repeat(201)])
        expect((await post({ ohneStand: { grund } })).statusCode, grund.slice(0, 5)).toBe(400);
    });
    it('a commit is stored and read back as `stand` on the request flow, ohneStand likewise; the preview line shows it', async () => {
      const ok = await post({ commit });
      expect(ok.statusCode).toBe(200);
      const vor = await post({ ohneStand: { grund: 'Konzeptbild' }, vorschau: true });
      expect(vor.statusCode).toBe(200);
      expect(JSON.stringify(vor.json())).toContain('kein Code-Stand: Konzeptbild');
      const sp = h.store.read(T1).filter((e) => e.station === 'anfrage');
      expect(sp).toHaveLength(1); // the preview wrote nothing
      expect(sp[0].anfrage?.commit?.sha).toBe(SHA);
    });
    it('ohneStand is stored, read back and shown by board show --json as stand on the click and the verdict', async () => {
      const ok = await post({ ohneStand: { grund: 'Konzeptbild' } });
      expect(ok.statusCode).toBe(200);
      const id = ok.json().data.id as string;
      h.store.append({
        task: T1,
        station: 'urteil',
        text: 'p1',
        ref: id,
        urteil: { punkt: 'p1', wert: 'ok' },
        klick: { quelle: 'browser-ui' },
      } as never);
      h.store.append({
        task: T1,
        station: 'abnahme',
        text: 'ok',
        anfrageId: id,
        klick: { quelle: 'browser-ui' },
      } as never);
      const d = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
      const abnahme = d.flow.nodes.find(
        (n: { station: string; autor?: unknown }) => n.station === 'abnahme' && !n.autor
      );
      expect(abnahme.stand).toEqual({ ohneStand: 'Konzeptbild' });
      const anfrage = d.flow.nodes.find((n: { station: string }) => n.station === 'anfrage' || n.station === 'abnahme');
      expect(JSON.stringify(d.flow)).toContain('"stand":{"ohneStand":"Konzeptbild"}');
      expect(anfrage).toBeTruthy();
    });
    it('an OLD request (written straight into the store, no commit, no ohneStand) reads as "Stand unklar" (stand null) and a click without anfrageId too', async () => {
      const alt = h.store.append({
        task: T1,
        station: 'anfrage',
        text: 'alt',
        autor: { session: AGENT, name: 'welt-w2' },
        anfrage: { aenderung: 'Alt', frage: 'Passt alt?', pruefpunkte: [{ id: 'p1', text: 'Passt alt?' }] },
      } as never);
      h.store.append({ task: T1, station: 'abnahme', text: 'ok', klick: { quelle: 'browser-ui' } } as never);
      const d = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
      const knoten = d.flow.nodes.filter(
        (n: { station: string; autor?: unknown }) => n.station === 'abnahme' && !n.autor
      );
      for (const n of knoten) expect(n.stand ?? null).toBeNull();
      expect(alt).toBeTruthy();
    });
  });

  describe('Stand-Sperren S2a: the state of each picture (decision and request)', () => {
    const H40 = (c: string) => c.repeat(40);
    const H64 = (c: string) => c.repeat(64);
    const bytes = (n: string) =>
      Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from(n)]);
    const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
    /** Uploads a picture (own bytes, so own hash) and returns its copy and its hash. */
    const hoch = async (n: string) => {
      const b = bytes(n);
      const m = multipartFile(`${n}.png`, 'image/png', b);
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      return { kopie: r.json().data.kopie as { id: string }, hash: sha(b), name: n };
    };
    const stand = (over: Record<string, unknown> = {}) => ({
      sha: H40('a'),
      head_sha: H40('a'),
      branch: 'feat/x',
      repo: 'neon',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T21:00:00.000Z',
      ...over,
    });
    const ref = (p: { kopie: { id: string }; name: string; hash: string }, own: Record<string, unknown>) => ({
      art: 'datei',
      host: 'albus',
      pfad: `/x/${p.name}.png`,
      kopie: p.kopie,
      ...own,
    });
    const entscheidung = (refs: unknown[], extra: Record<string, unknown> = {}) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/entscheidung',
        headers: asAgent,
        payload: {
          frage: 'Welche Farbe?',
          optionen: [
            { key: 'a', text: 'Blau' },
            { key: 'b', text: 'Rot' },
          ],
          refs,
          // N6 (from the first picture on, BK F1): every picture must belong to an option or to none; these tests are about the STATE, so they say "none".
          ...(refs.length >= 1
            ? { ohneOption: (refs as { kopie?: { id: string } }[]).flatMap((x) => (x.kopie ? [x.kopie.id] : [])) }
            : {}),
          ...extra,
        },
      });
    const anfrage = (refs: unknown[], pics: { kopie: { id: string } }[], extra: Record<string, unknown> = {}) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel ohne Ringe',
          frage: 'Sind die Ringe weg?',
          refs,
          pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: pics.map((x) => x.kopie.id) }],
          ...extra,
        },
      });
    const lies = async () => (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
    const eintrag = (station: string) => h.store.read(T1).filter((e) => e.station === station);

    it('decision: a picture without a state is 400 (the sentence names every way); a picture state that is badly formed is 400; both at once is 400', async () => {
      const a = await hoch('a');
      const r = await entscheidung([ref(a, {})]);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toContain('--ohne-stand-fuer');
      expect(r.json().error).toContain('a.png');
      for (const bad of [
        { stand: stand({ sha: 'x' }) },
        { stand: stand({ dirty: true }) },
        { stand: stand({ dirty: 'ja' }) },
        { stand: { ...stand(), unbekannt: 1 } },
        { stand: stand({ quelle: 'raten' }) },
        { stand: stand({ extra: { liste: [1] } }) },
        { ohneStand: { grund: '' } },
        { stand: stand(), ohneStand: { grund: 'x' } },
      ])
        expect((await entscheidung([ref(a, bad)])).statusCode, JSON.stringify(bad)).toBe(400);
      expect(eintrag('entscheidung')).toHaveLength(0);
    });
    it('the earlier input of "parts (teile)" (a decision with a picture and parts, NO state) is now 400', async () => {
      const k3 = await hoch('l7');
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/entscheidung',
        headers: asAgent,
        payload: {
          frage: 'Welche Strecke zuerst?',
          optionen: [
            { key: 'a', text: 'L6' },
            { key: 'b', text: 'L7' },
          ],
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/l7.png', kopie: k3.kopie }],
          teile: [{ name: 'L7', zustand: 'offen', bild: k3.kopie.id }],
        },
      });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toContain('l7.png');
      expect(eintrag('entscheidung')).toHaveLength(0);
    });
    it("decision: everything valid is stored with the picture; the state of the whole is made from the pictures (one state: that one, without the picture's hash and extras)", async () => {
      const a = await hoch('a');
      const extra = { dev_boot: 'z1\nz2', profil: '-', zahl: 3, an: true, nichts: null };
      const r = await entscheidung([ref(a, { stand: stand({ bild_sha256: a.hash, extra }) })]);
      expect(r.statusCode).toBe(200);
      const e = eintrag('entscheidung')[0];
      expect(e.refs[0]).toMatchObject({
        stand: { sha: H40('a'), dirty: false, quelle: 'sidecar', bild_sha256: a.hash, extra },
      });
      expect(e.entscheidung?.stand).toMatchObject({ sha: H40('a'), dirty: false, quelle: 'sidecar' });
      expect(e.entscheidung?.stand).not.toHaveProperty('bild_sha256');
      expect(e.entscheidung?.stand).not.toHaveProperty('extra');
      const d = await lies();
      expect(d.entscheidungen[0].stand.sha).toBe(H40('a'));
      expect(d.entscheidungen[0].refs[0].stand.extra).toEqual(extra);
    });
    it('decision: two pictures, two states: the whole is `{ mehrere: true }`, each state stays on its picture; the same state twice stays one state', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      expect(
        (
          await entscheidung([
            ref(a, { stand: stand() }),
            ref(b, { stand: stand({ sha: H40('b'), head_sha: H40('b') }) }),
          ])
        ).statusCode
      ).toBe(200);
      const e = eintrag('entscheidung')[0];
      expect(e.entscheidung?.stand).toEqual({ mehrere: true });
      expect(e.refs.map((r) => (r as { stand?: { sha: string } }).stand?.sha)).toEqual([H40('a'), H40('b')]);
      const c = await hoch('c');
      const dd = await hoch('d');
      expect(
        (
          await entscheidung([
            ref(c, { stand: stand({ bild_sha256: c.hash }) }),
            ref(dd, { stand: stand({ bild_sha256: dd.hash, extra: { x: 1 } }) }),
          ])
        ).statusCode
      ).toBe(200);
      expect(eintrag('entscheidung')[1].entscheidung?.stand).toMatchObject({ sha: H40('a') });
    });
    it('decision: pictures without code: one reason = that reason; different reasons = `ohneStand: { mehrere: true }`; a reason that reads "mehrere" stays a reason (K10); a state beside a "no code" = `{ mehrere: true }`', async () => {
      const paar = async (n: string) => [await hoch(`${n}1`), await hoch(`${n}2`)];
      const [a1, a2] = await paar('p');
      await entscheidung([ref(a1, { ohneStand: { grund: 'Plan' } }), ref(a2, { ohneStand: { grund: 'Plan' } })]);
      const [b1, b2] = await paar('q');
      await entscheidung([ref(b1, { ohneStand: { grund: 'Plan' } }), ref(b2, { ohneStand: { grund: 'Foto' } })]);
      const [c1] = await paar('r');
      await entscheidung([ref(c1, { ohneStand: { grund: 'mehrere' } })]);
      const [d1, d2] = await paar('s');
      await entscheidung([ref(d1, { ohneStand: { grund: 'Foto' } }), ref(d2, { stand: stand() })]);
      expect(eintrag('entscheidung').map((e) => e.entscheidung?.stand)).toEqual([
        { ohneStand: { grund: 'Plan' } },
        { ohneStand: { mehrere: true } },
        { ohneStand: { grund: 'mehrere' } },
        { mehrere: true },
      ]);
    });
    it('decision: a global `ohneStand` covers the pictures that have no state of their own; without a picture nothing is needed and nothing is stored', async () => {
      const a = await hoch('a');
      expect((await entscheidung([ref(a, {})], { ohneStand: { grund: 'Konzept' } })).statusCode).toBe(200);
      expect(eintrag('entscheidung')[0].refs[0]).toMatchObject({ ohneStand: { grund: 'Konzept' } });
      expect((await entscheidung([])).statusCode).toBe(200);
      expect(eintrag('entscheidung')[1].entscheidung?.stand).toBeUndefined();
    });
    it('decision: the state of the whole is never taken from a client (a `stand` in the body or in the decision is ignored)', async () => {
      const a = await hoch('a');
      expect(
        (
          await entscheidung([ref(a, { stand: stand() })], {
            stand: { mehrere: true },
            entscheidung: { stand: { mehrere: true } },
          })
        ).statusCode
      ).toBe(200);
      expect(eintrag('entscheidung')[0].entscheidung?.stand).toMatchObject({ sha: H40('a') });
    });
    it('W4: `bild_sha256` that does not match the STORED copy is 400 (the CLI check bypassed), for a decision and a request', async () => {
      const a = await hoch('a');
      const r = await entscheidung([ref(a, { stand: stand({ bild_sha256: H64('0') }) })]);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toContain('Bild passt nicht zu seinem Stand');
      const q = await anfrage([ref(a, { stand: stand({ bild_sha256: H64('0') }) })], [a]);
      expect(q.statusCode).toBe(400);
      expect(q.json().error).toContain('Bild passt nicht zu seinem Stand');
      expect(eintrag('entscheidung')).toHaveLength(0);
      expect(eintrag('anfrage')).toHaveLength(0);
    });
    it("W4: the board copy is stored byte for byte (its sha256 is the uploaded file's)", async () => {
      const a = await hoch('a');
      expect((await entscheidung([ref(a, { ohneStand: { grund: 'Plan' } })])).statusCode).toBe(200);
      const kopie = await h.app.inject({ method: 'GET', url: `/api/board/3f2a/kopie/${a.kopie.id}`, headers: asUi });
      expect(sha(kopie.rawPayload)).toBe(a.hash);
    });
    it('request: states on every picture and no `commit`: 200; the state of the whole is made by the server (`anfrage.stand`)', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const r = await anfrage(
        [
          ref(a, { stand: stand({ bild_sha256: a.hash }) }),
          ref(b, { stand: stand({ sha: H40('b'), head_sha: H40('b'), bild_sha256: b.hash }) }),
        ],
        [a, b]
      );
      expect(r.statusCode).toBe(200);
      const e = eintrag('anfrage')[0];
      expect(e.anfrage?.stand).toEqual({ mehrere: true });
      expect(e.anfrage?.commit).toBeUndefined();
      expect(e.refs).toHaveLength(2);
      const node = (await lies()).flow.nodes.find((n: { anfrage?: unknown }) => n.anfrage);
      expect(node.refs[1].stand.sha).toBe(H40('b'));
    });
    it("request: all pictures in ONE state without a `commit`: the request reads as that state; a click inherits it through `anfrageId`; two states: the click reads `mehrere` with the pictures' states", async () => {
      const a = await hoch('a');
      const ein = await anfrage([ref(a, { stand: stand() })], [a]);
      expect(ein.statusCode).toBe(200);
      h.store.append({
        task: T1,
        station: 'urteil',
        text: 'p1',
        ref: ein.json().data.id,
        urteil: { punkt: 'p1', wert: 'ok' },
        klick: { quelle: 'browser-ui' },
      } as never);
      h.store.append({
        task: T1,
        station: 'abnahme',
        text: 'ok',
        anfrageId: ein.json().data.id,
        klick: { quelle: 'browser-ui' },
      } as never);
      let klick = (await lies()).flow.nodes.find(
        (n: { station: string; autor?: unknown }) => n.station === 'abnahme' && !n.autor
      );
      expect(klick.stand).toMatchObject({ sha: H40('a'), branch: 'feat/x' });
      const b = await hoch('b');
      const c = await hoch('c');
      const zwei = await anfrage(
        [ref(b, { stand: stand() }), ref(c, { stand: stand({ sha: H40('c'), head_sha: H40('c') }) })],
        [b, c]
      );
      h.store.append({
        task: T1,
        station: 'nachbessern',
        text: 'nein',
        anfrageId: zwei.json().data.id,
        klick: { quelle: 'browser-ui' },
      } as never);
      klick = (await lies()).flow.nodes.find(
        (n: { title: string; autor?: unknown }) => n.title === 'Nachbessern' && !n.autor
      );
      expect(klick.stand.mehrere).toBe(true);
      expect(klick.stand.bilder.map((x: { stand: { sha: string } }) => x.stand.sha)).toEqual([H40('a'), H40('c')]);
    });
    it('request, K7: a picture without a state and no global one is 400 (the old sentence); a `commit` beside pictures that carry the SAME sha is fine, another sha is 400; a global `ohneStand` beside a picture with a state is 400; a "no code" picture beside a commit is fine', async () => {
      const a = await hoch('a');
      const b = await hoch('b');
      const commit = {
        sha: H40('a'),
        branch: 'feat/x',
        repo: 'neon',
        devRef: null,
        inDev: null,
        geprueftAm: '2026-12-04T21:00:00.000Z',
      };
      const ohne = await anfrage([ref(a, {})], [a]);
      expect(ohne.statusCode).toBe(400);
      expect(ohne.json().error).toContain('--ohne-stand "<Grund>"');
      const halb = await anfrage([ref(a, { stand: stand() }), ref(b, {})], [a, b]);
      expect(halb.statusCode).toBe(400);
      expect((await anfrage([ref(a, { stand: stand() })], [a], { commit })).statusCode).toBe(200);
      const widerspruch = await anfrage([ref(b, { stand: stand({ sha: H40('b'), head_sha: H40('b') }) })], [b], {
        commit,
      });
      expect(widerspruch.statusCode).toBe(400);
      expect(widerspruch.json().error).toContain('contradict');
      const c = await hoch('c');
      expect((await anfrage([ref(c, { stand: stand() })], [c], { ohneStand: { grund: 'Konzept' } })).statusCode).toBe(
        400
      );
      const d = await hoch('d');
      const e = await hoch('e');
      expect(
        (await anfrage([ref(d, { stand: stand() }), ref(e, { ohneStand: { grund: 'Foto' } })], [d, e], { commit }))
          .statusCode
      ).toBe(200);
    });
    it('request: the old way (a `commit` or an `ohneStand`, pictures without a state of their own) is unchanged and stores no `anfrage.stand`', async () => {
      const a = await hoch('a');
      const commit = {
        sha: H40('a'),
        branch: 'feat/x',
        repo: 'neon',
        devRef: 'origin/dev',
        inDev: true,
        geprueftAm: '2026-12-04T21:00:00.000Z',
      };
      expect((await anfrage([ref(a, {})], [a], { commit })).statusCode).toBe(200);
      const b = await hoch('b');
      expect((await anfrage([ref(b, {})], [b], { ohneStand: { grund: 'Plan' } })).statusCode).toBe(200);
      for (const e of eintrag('anfrage')) {
        expect(e.anfrage?.stand).toBeUndefined();
        expect((e.refs[0] as { stand?: unknown }).stand).toBeUndefined();
      }
    });
    it("request preview: the pictures' own states are checked and shown; a picture without any is a problem; nothing is written", async () => {
      const refsV = (own: Record<string, unknown>) => [
        { art: 'datei', host: 'albus', pfad: '/x/l6.png', typ: 'image/png', ...own },
      ];
      const post = (refs: unknown[], extra: Record<string, unknown> = {}) =>
        h.app.inject({
          method: 'POST',
          url: '/api/board/3f2a/anfrage',
          headers: asAgent,
          payload: {
            vorschau: true,
            aenderung: 'Kegel ohne Ringe',
            frage: 'Sind die Ringe weg?',
            refs,
            pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', dateien: ['/x/l6.png'] }],
            ...extra,
          },
        });
      const gut = (await post(refsV({ stand: stand({ dirty: null, quelle: 'git' }) }))).json().data;
      expect(gut.ok).toBe(true);
      expect(gut.anzeige).toContain('Bild l6.png: Stand aaaaaaa');
      const schlecht = (await post(refsV({}))).json().data;
      expect(schlecht.ok).toBe(false);
      expect(schlecht.fehler.some((f: string) => f.includes('--ohne-stand "<Grund>"'))).toBe(true);
      const kaputt = (await post(refsV({ stand: stand({ sha: 'x' }) }))).json().data;
      expect(kaputt.ok).toBe(false);
      expect(eintrag('anfrage')).toHaveLength(0);
    });
    it('Verlauf and Ereignis: `stand` and `bilder[].stand` of a decision are exported, `extra` unchanged; a picture of an old decision has `stand: null` (nothing guessed)', async () => {
      const a = await hoch('a');
      const extra = { dev_boot: 'z1\nz2', geraet: 'Huff' };
      await entscheidung([ref(a, { stand: stand({ bild_sha256: a.hash, extra }) })]);
      const alt = await hoch('alt');
      h.store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Alt?',
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/alt.png', kopie: alt.kopie }],
        entscheidung: {
          optionen: [
            { key: 'a', text: 'A' },
            { key: 'b', text: 'B' },
          ],
        },
        autor: { session: AGENT, name: 'welt-w2' },
      } as never);
      for (const q of eintrag('entscheidung'))
        h.store.append({
          task: T1,
          station: 'entschieden',
          text: 'a',
          ref: q.id,
          wahl: { option: 'a', text: 'A' },
          klick: { quelle: 'browser-ui' },
        } as never);
      const ereignisse = (
        await h.app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi })
      ).json().data.ereignisse;
      const neu = ereignisse.find((e: { frage: string; bilder: unknown[] }) => e.frage === 'Welche Farbe?');
      expect(neu.stand).toMatchObject({ sha: H40('a') });
      expect(neu.commit).toBe(H40('a'));
      expect(neu.bilder[0].stand.extra).toEqual(extra);
      const altE = ereignisse.find((e: { frage: string }) => e.frage === 'Alt?');
      expect(altE.stand).toBeNull();
      expect(altE.commit).toBeNull();
      expect(altE.bilder[0].stand).toBeNull();
      const einzel = (
        await h.app.inject({ method: 'GET', url: `/api/board/ereignis/${neu.ereignis_id}`, headers: asUi })
      ).json().data;
      expect(einzel.bilder[0].stand.bild_sha256).toBe(a.hash);
    });
  });

  describe('Stand-Sperren S2a N5/N6: the switch, "Stand fehlt", Joe\'s click, option → picture', () => {
    const H40 = (c: string) => c.repeat(40);
    const bytes = (n: string) =>
      Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from(n)]);
    const hoch = async (n: string) => {
      const m = multipartFile(`${n}.png`, 'image/png', bytes(n));
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      return { kopie: r.json().data.kopie as { id: string }, name: n };
    };
    const stand = (o: Record<string, unknown> = {}) => ({
      sha: H40('a'),
      head_sha: H40('a'),
      branch: 'feat/x',
      repo: 'neon',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T21:00:00.000Z',
      ...o,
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
    const entscheidung = (refs: unknown[], extra: Record<string, unknown> = {}) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/entscheidung',
        headers: asAgent,
        payload: { frage: 'Welche Farbe?', optionen: OPT, refs, ...extra },
      });
    const anfrage = (refs: unknown[], pics: { kopie: { id: string } }[], extra: Record<string, unknown> = {}) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel ohne Ringe',
          frage: 'Sind die Ringe weg?',
          refs,
          pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: pics.map((x) => x.kopie.id) }],
          ...extra,
        },
      });
    const eintrag = (station: string) => h.store.read(T1).filter((e) => e.station === station);
    const antworte = (id: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/board/entscheidung/${id}/antwort`,
        headers: asUi,
        payload: { option: 'a' },
      });
    const verlauf = async () =>
      (await h.app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi })).json().data
        .ereignisse as any[];

    describe('the switch stand_pflicht (board.json, read per request)', () => {
      let datenDir = '';
      let vorher: string | undefined;
      beforeEach(() => {
        vorher = process.env.CODEMAN_DATA_DIR;
        datenDir = mkdtempSync(join(tmpdir(), 'stand-pflicht-'));
        process.env.CODEMAN_DATA_DIR = datenDir;
      });
      afterEach(() => {
        if (vorher === undefined) delete process.env.CODEMAN_DATA_DIR;
        else process.env.CODEMAN_DATA_DIR = vorher;
        rmSync(datenDir, { recursive: true, force: true });
      });
      const schreibe = (wert: unknown) =>
        writeFileSync(join(datenDir, 'board.json'), JSON.stringify(wert === undefined ? {} : { stand_pflicht: wert }));
      const route = async () =>
        (await h.app.inject({ method: 'GET', url: '/api/board/stand-pflicht', headers: asUi })).json().data
          .an as boolean;

      it('without the key (also without board.json) it is ON; false is OFF; an invalid value is ON', async () => {
        expect(await route()).toBe(true);
        schreibe(undefined);
        expect(await route()).toBe(true);
        schreibe(true);
        expect(await route()).toBe(true);
        schreibe(false);
        expect(await route()).toBe(false);
        for (const v of ['nein', 0, null, [], 'false']) {
          schreibe(v);
          expect(await route(), JSON.stringify(v)).toBe(true);
        }
      });
      it('K12: a change of the file is seen by the NEXT request, by the route and by the checks alike, without a restart', async () => {
        const a = await hoch('a');
        schreibe(true);
        expect(await route()).toBe(true);
        expect((await entscheidung([ref(a)])).statusCode).toBe(400);
        schreibe(false);
        expect(await route()).toBe(false);
        const b = await hoch('b');
        expect((await entscheidung([ref(b)], { ohneOption: [b.kopie.id] })).statusCode).toBe(200);
        schreibe(true);
        expect(await route()).toBe(true);
        const c = await hoch('c');
        expect((await entscheidung([ref(c)])).statusCode).toBe(400);
      });
      it('OFF: a decision and an approval request are taken WITHOUT a state; the pictures have none and the whole has none ("Stand fehlt")', async () => {
        schreibe(false);
        const a = await hoch('a');
        expect((await entscheidung([ref(a)], { ohneOption: [a.kopie.id] })).statusCode).toBe(200);
        const b = await hoch('b');
        expect((await anfrage([ref(b)], [b])).statusCode).toBe(200);
        expect(eintrag('entscheidung')[0].entscheidung?.stand).toBeUndefined();
        expect(eintrag('anfrage')[0].anfrage?.stand).toBeUndefined();
        const ev = await verlauf();
        expect(ev.length).toBe(0); // nothing answered yet: no event
      });
      it('OFF: a state that IS sent is still checked and stored; a bad one is 400; with a mix the whole has no state', async () => {
        schreibe(false);
        const a = await hoch('a');
        expect((await entscheidung([ref(a, { stand: stand({ sha: 'x' }) })])).statusCode).toBe(400);
        expect((await entscheidung([ref(a, { stand: stand(), ohneStand: { grund: 'x' } })])).statusCode).toBe(400);
        const b = await hoch('b');
        expect((await entscheidung([ref(b, { stand: stand() })], { ohneOption: [b.kopie.id] })).statusCode).toBe(200);
        expect(eintrag('entscheidung')[0].refs[0]).toMatchObject({ stand: { sha: H40('a') } });
        const c = await hoch('c');
        const d = await hoch('d');
        expect(
          (await entscheidung([ref(c, { stand: stand() }), ref(d)], { ohneOption: [c.kopie.id, d.kopie.id] }))
            .statusCode
        ).toBe(200);
        expect(eintrag('entscheidung')[1].entscheidung?.stand).toBeUndefined();
      });
      it('OFF: the preview of a request takes a picture without a state too, ON refuses it', async () => {
        const vor = (refs: unknown[]) =>
          h.app.inject({
            method: 'POST',
            url: '/api/board/3f2a/anfrage',
            headers: asAgent,
            payload: {
              vorschau: true,
              aenderung: 'Kegel ohne Ringe',
              frage: 'Sind die Ringe weg?',
              refs,
              pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', dateien: ['/x/l6.png'] }],
            },
          });
        const refsV = [{ art: 'datei', host: 'albus', pfad: '/x/l6.png', typ: 'image/png' }];
        expect((await vor(refsV)).json().data.ok).toBe(false);
        schreibe(false);
        expect((await vor(refsV)).json().data.ok).toBe(true);
      });
      it('the old Pflicht-Stand of the request (commit / ohneStand) is gone when OFF and back when ON', async () => {
        const a = await hoch('a');
        schreibe(false);
        expect((await anfrage([ref(a)], [a])).statusCode).toBe(200);
        schreibe(true);
        const b = await hoch('b');
        expect((await anfrage([ref(b)], [b])).statusCode).toBe(400);
      });
    });

    describe("Joe's click on something with a picture without a state is never refused (it gets a note)", () => {
      /** A question from before the state was required: a picture, no state (written straight into the store). */
      const alteFrage = async (n: string) => {
        const k = await hoch(n);
        return h.store.append({
          task: T1,
          station: 'entscheidung',
          text: 'Alte Frage?',
          refs: [{ art: 'datei', host: 'albus', pfad: `/x/${n}.png`, kopie: k.kopie }],
          entscheidung: { optionen: OPT },
          autor: { session: AGENT, name: 'welt-w2' },
        } as never).entry.id;
      };
      it('an old decision: the answer succeeds and the answer line carries `nachpruefung: { grund: "stand-fehlt" }`', async () => {
        const id = await alteFrage('alt');
        const r = await antworte(id);
        expect(r.statusCode).toBe(200);
        expect(eintrag('entschieden')[0].nachpruefung).toEqual({ grund: 'stand-fehlt' });
      });
      it('a new decision with a state, and an old one WITHOUT a picture: no note', async () => {
        const a = await hoch('neu');
        await entscheidung([ref(a, { stand: stand() })], { ohneOption: [a.kopie.id] });
        const neu = eintrag('entscheidung')[0].id;
        expect((await antworte(neu)).statusCode).toBe(200);
        const ohneBild = h.store.append({
          task: T1,
          station: 'entscheidung',
          text: 'Ohne Bild?',
          entscheidung: { optionen: OPT },
          autor: { session: AGENT, name: 'welt-w2' },
        } as never).entry.id;
        expect((await antworte(ohneBild)).statusCode).toBe(200);
        expect(eintrag('entschieden').map((e) => e.nachpruefung)).toEqual([undefined, undefined]);
      });
      it('an old approval request (picture, no commit, no state): approving and sending back succeed, both with the note; one WITH a commit: no note', async () => {
        const k = await hoch('altanf');
        const alt = h.store.append({
          task: T1,
          station: 'anfrage',
          text: 'Alt',
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/altanf.png', kopie: k.kopie }],
          anfrage: {
            aenderung: 'Alt',
            frage: 'Passt alt?',
            pruefpunkte: [{ id: 'p1', text: 'Passt alt?', bilder: [k.kopie.id] }],
          },
          autor: { session: AGENT, name: 'welt-w2' },
        } as never).entry.id;
        h.store.append({
          task: T1,
          station: 'urteil',
          text: 'p1',
          ref: alt,
          urteil: { punkt: 'p1', wert: 'ok' },
          klick: { quelle: 'browser-ui' },
        } as never);
        const klick = (anfrageId: string, art: string, text = 'weil') =>
          h.app.inject({
            method: 'POST',
            url: '/api/board/3f2a/klick',
            headers: asUi,
            payload: { art, ort: 'Board', anfrage: anfrageId, text },
          });
        const r = await klick(alt, 'abnahme');
        expect(r.statusCode).toBe(200);
        expect(eintrag('abnahme').at(-1)?.nachpruefung).toEqual({ grund: 'stand-fehlt' });
        const k2 = await hoch('altanf2');
        const alt2 = h.store.append({
          task: T1,
          station: 'anfrage',
          text: 'Alt2',
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/altanf2.png', kopie: k2.kopie }],
          anfrage: {
            aenderung: 'Alt2',
            frage: 'Passt alt2?',
            pruefpunkte: [{ id: 'p1', text: 'Passt?', bilder: [k2.kopie.id] }],
          },
          autor: { session: AGENT, name: 'welt-w2' },
        } as never).entry.id;
        expect((await klick(alt2, 'nachbessern', 'zu dunkel')).statusCode).toBe(200);
        expect(eintrag('nachbessern').at(-1)?.nachpruefung).toEqual({ grund: 'stand-fehlt' });
        const k3 = await hoch('neuanf');
        const neu = await anfrage([ref(k3)], [k3], {
          commit: {
            sha: H40('a'),
            branch: 'feat/x',
            repo: 'neon',
            devRef: null,
            inDev: null,
            geprueftAm: '2026-12-04T21:00:00.000Z',
          },
        });
        expect((await klick(neu.json().data.id, 'nachbessern', 'nein')).statusCode).toBe(200);
        expect(eintrag('nachbessern').at(-1)?.nachpruefung).toBeUndefined();
      });
    });

    it('K13 / N5: an event of a picture without a state says `stand_fehlt: true` in verlauf --json and ereignis (`bilder[].stand` null); with a state false', async () => {
      const k = await hoch('alt');
      const alt = h.store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Alte Frage?',
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/alt.png', kopie: k.kopie }],
        entscheidung: { optionen: OPT },
        autor: { session: AGENT, name: 'welt-w2' },
      } as never).entry.id;
      const a = await hoch('neu');
      await entscheidung([ref(a, { stand: stand() })], { ohneOption: [a.kopie.id] });
      await antworte(alt);
      await antworte(eintrag('entscheidung')[1].id);
      const ev = await verlauf();
      const e1 = ev.find((e) => e.frage === 'Alte Frage?');
      const e2 = ev.find((e) => e.frage === 'Welche Farbe?');
      expect(e1).toMatchObject({ stand_fehlt: true, stand: null, commit: null });
      expect(e1.bilder[0].stand).toBeNull();
      expect(e2.stand_fehlt).toBe(false);
      const einzel = (
        await h.app.inject({ method: 'GET', url: `/api/board/ereignis/${e1.ereignis_id}`, headers: asUi })
      ).json().data;
      expect(einzel.stand_fehlt).toBe(true);
    });
    it('K13: an event WITHOUT a picture keeps "Stand unklar" semantics: `stand_fehlt` false, stand null', async () => {
      const q = h.store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Ohne Bild?',
        entscheidung: { optionen: OPT },
        autor: { session: AGENT, name: 'welt-w2' },
      } as never).entry.id;
      await antworte(q);
      const e = (await verlauf()).find((x) => x.frage === 'Ohne Bild?');
      expect(e).toMatchObject({ stand_fehlt: false, stand: null });
    });

    describe('N6: --option-bild (which picture belongs to which option)', () => {
      it('pictures without a mapping: 400 naming the files, also a single one (from the first picture on, BK F1); a single one WITH a mapping is fine', async () => {
        const a = await hoch('a');
        const b = await hoch('b');
        const r = await entscheidung([ref(a, { ohneStand: { grund: 'x' } }), ref(b, { ohneStand: { grund: 'x' } })]);
        expect(r.statusCode).toBe(400);
        expect(r.json().error).toContain('a.png, b.png');
        const c = await hoch('c');
        const ein = await entscheidung([ref(c, { ohneStand: { grund: 'x' } })]);
        expect(ein.statusCode).toBe(400);
        expect(ein.json().error).toContain(
          'c.png: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei>'
        );
        expect(
          (await entscheidung([ref(c, { ohneStand: { grund: 'x' } })], { ohneOption: [c.kopie.id] })).statusCode
        ).toBe(200);
      });
      it('a picture to option a, one to "no option": stored as `optionen[i].bilder` and `ohneOption`; also when the switch is off (the rule is not the state)', async () => {
        const a = await hoch('a');
        const b = await hoch('b');
        const r = await entscheidung([ref(a, { ohneStand: { grund: 'x' } }), ref(b, { ohneStand: { grund: 'x' } })], {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
            { key: 'b', text: 'Rot' },
          ],
          ohneOption: [b.kopie.id],
        });
        expect(r.statusCode).toBe(200);
        const e = eintrag('entscheidung')[0].entscheidung!;
        expect(e.optionen[0].bilder).toEqual([a.kopie.id]);
        expect(e.optionen[1].bilder).toBeUndefined();
        expect(e.ohneOption).toEqual([b.kopie.id]);
        const d = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' })).json().data;
        expect(d.entscheidungen[0].optionen[0].bilder).toEqual([a.kopie.id]);
        expect(d.entscheidungen[0].ohneOption).toEqual([b.kopie.id]);
      });
      it('a picture may belong to several options (a shared "before" picture), an option may have several pictures', async () => {
        const a = await hoch('a');
        const b = await hoch('b');
        const r = await entscheidung([ref(a, { ohneStand: { grund: 'x' } }), ref(b, { ohneStand: { grund: 'x' } })], {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id, b.kopie.id] },
            { key: 'b', text: 'Rot', bilder: [a.kopie.id] },
          ],
        });
        expect(r.statusCode).toBe(200);
      });
      it('an id that is no copy of this decision: 400; K16: the same picture under an option AND under "no option": 400', async () => {
        const a = await hoch('a');
        const b = await hoch('b');
        const fremd = await hoch('fremd');
        const refs = [ref(a, { ohneStand: { grund: 'x' } }), ref(b, { ohneStand: { grund: 'x' } })];
        const r1 = await entscheidung(refs, {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id, fremd.kopie.id] },
            { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
          ],
        });
        expect(r1.statusCode).toBe(400);
        expect(r1.json().error).toContain('not a copy this decision names');
        const r2 = await entscheidung(refs, {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
            { key: 'b', text: 'Rot', bilder: [b.kopie.id] },
          ],
          ohneOption: [a.kopie.id],
        });
        expect(r2.statusCode).toBe(400);
        expect(r2.json().error).toContain('a.png');
        expect(r2.json().error).toContain('OR to no option');
        expect(
          (
            await entscheidung(refs, {
              optionen: [
                { key: 'a', text: 'Blau', bilder: 'x' },
                { key: 'b', text: 'Rot' },
              ],
            })
          ).statusCode
        ).toBe(400);
        expect(eintrag('entscheidung')).toHaveLength(0);
      });
      it('verlauf --json and ereignis carry `optionen[].bilder` and `ohne_option`', async () => {
        const a = await hoch('a');
        const b = await hoch('b');
        await entscheidung([ref(a, { ohneStand: { grund: 'x' } }), ref(b, { ohneStand: { grund: 'x' } })], {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [a.kopie.id] },
            { key: 'b', text: 'Rot' },
          ],
          ohneOption: [b.kopie.id],
        });
        await antworte(eintrag('entscheidung')[0].id);
        const e = (await verlauf()).find((x) => x.frage === 'Welche Farbe?');
        expect(e.optionen[0].bilder).toEqual([a.kopie.id]);
        expect(e.ohne_option).toEqual([b.kopie.id]);
        const einzel = (
          await h.app.inject({ method: 'GET', url: `/api/board/ereignis/${e.ereignis_id}`, headers: asUi })
        ).json().data;
        expect(einzel.optionen[0].bilder).toEqual([a.kopie.id]);
        expect(einzel.ohne_option).toEqual([b.kopie.id]);
      });
    });
  });

  describe('Fix S2a-1: W1 in verlauf/ereignis, W2 branch up to 1000, K30', () => {
    const H40 = (c: string) => c.repeat(40);
    const bytes = (n: string) =>
      Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from(n)]);
    const hoch = async (n: string) => {
      const m = multipartFile(`${n}.png`, 'image/png', bytes(n));
      const r = await h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/kopie',
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      });
      return { kopie: r.json().data.kopie as { id: string }, name: n };
    };
    const stand = (o: Record<string, unknown> = {}) => ({
      sha: H40('a'),
      head_sha: H40('a'),
      branch: 'feat/x',
      repo: 'neon',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T21:00:00.000Z',
      ...o,
    });
    const ref = (p: { kopie: { id: string }; name: string }, own: Record<string, unknown> = {}) => ({
      art: 'datei',
      host: 'albus',
      pfad: `/x/${p.name}.png`,
      kopie: p.kopie,
      ...own,
    });
    const anfrage = (refs: unknown[], pics: { kopie: { id: string } }[], extra: Record<string, unknown> = {}) =>
      h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/anfrage',
        headers: asAgent,
        payload: {
          aenderung: 'Kegel ohne Ringe',
          frage: 'Sind die Ringe weg?',
          refs,
          pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: pics.map((x) => x.kopie.id) }],
          ...extra,
        },
      });
    const eintrag = (station: string) => h.store.read(T1).filter((e) => e.station === station);
    const klickAb = async (id: string, art = 'nachbessern') => {
      h.store.append({
        task: T1,
        station: 'urteil',
        text: 'p1',
        ref: id,
        urteil: { punkt: 'p1', wert: 'ok' },
        klick: { quelle: 'browser-ui' },
      } as never);
      return h.app.inject({
        method: 'POST',
        url: '/api/board/3f2a/klick',
        headers: asUi,
        payload: { art, ort: 'Board', anfrage: id, text: 'weil' },
      });
    };
    const verlauf = async () =>
      (await h.app.inject({ method: 'GET', url: '/api/board/verlauf?form=ereignisse', headers: asUi })).json().data
        .ereignisse as any[];

    it('W1: an approval with the global commit and a state per picture (quelle git, dirty null): verlauf and ereignis show the state per picture, never "Stand fehlt"; the same with only the global reason', async () => {
      const a = await hoch('a');
      const commit = {
        sha: H40('a'),
        branch: 'feat/x',
        repo: 'neon',
        devRef: 'origin/dev',
        inDev: true,
        geprueftAm: '2026-12-04T21:00:00.000Z',
      };
      const git = stand({ head_sha: undefined, dirty: null, quelle: 'git', devRef: 'origin/dev', inDev: true });
      const r = await anfrage([ref(a, { stand: git })], [a], { commit });
      expect(r.statusCode).toBe(200);
      expect((await klickAb(r.json().data.id)).statusCode).toBe(200);
      const b = await hoch('b');
      const r2 = await anfrage([ref(b, { ohneStand: { grund: 'Konzept' } })], [b], { ohneStand: { grund: 'Konzept' } });
      expect(r2.statusCode).toBe(200);
      expect((await klickAb(r2.json().data.id)).statusCode).toBe(200);
      const ev = (await verlauf()).filter((e) => e.typ === 'nachbessern');
      expect(ev).toHaveLength(2);
      for (const e of ev) expect(e.stand_fehlt).toBe(false);
      const mitCommit = ev.find((e) => e.stand && 'sha' in e.stand)!;
      expect(mitCommit.bilder[0].stand).toMatchObject({ quelle: 'git', dirty: null, sha: H40('a') });
      const ohne = ev.find((e) => !e.stand || !('sha' in e.stand))!;
      expect(ohne.bilder[0].stand).toEqual({ ohneStand: 'Konzept' });
      const einzel = (
        await h.app.inject({ method: 'GET', url: `/api/board/ereignis/${mitCommit.ereignis_id}`, headers: asUi })
      ).json().data;
      expect(einzel.bilder[0].stand.quelle).toBe('git');
      expect(einzel.stand_fehlt).toBe(false);
    });
    it('W1: with a global commit and a picture whose own state names ANOTHER sha: 400 (K7 stays)', async () => {
      const a = await hoch('a');
      const commit = {
        sha: H40('a'),
        branch: 'feat/x',
        repo: 'neon',
        devRef: null,
        inDev: null,
        geprueftAm: '2026-12-04T21:00:00.000Z',
      };
      expect((await anfrage([ref(a, { stand: stand({ sha: H40('c') }) })], [a], { commit })).statusCode).toBe(400);
    });
    it('W2: a state with branch 500 and NO commit: taken; `anfrage.stand` is the full state (branch 500); the click reads it; 1000 is fine, 1001 and a space at the edge are 400', async () => {
      const a = await hoch('a');
      const lang = 'b'.repeat(500);
      const r = await anfrage([ref(a, { stand: stand({ branch: lang }) })], [a]);
      expect(r.statusCode).toBe(200);
      const e = eintrag('anfrage')[0];
      expect(e.anfrage?.commit).toBeUndefined();
      expect(e.anfrage?.stand).toMatchObject({ sha: H40('a'), branch: lang });
      expect(e.refs[0]).toMatchObject({ stand: { branch: lang } });
      expect((await klickAb(r.json().data.id)).statusCode).toBe(200);
      const node = (await h.app.inject({ method: 'GET', url: '/api/board/3f2a' }))
        .json()
        .data.flow.nodes.find((n: { title: string; autor?: unknown }) => n.title === 'Nachbessern' && !n.autor);
      expect(node.stand).toMatchObject({ sha: H40('a'), branch: lang });
      const b = await hoch('b');
      expect(
        (await anfrage([ref(b, { stand: stand({ branch: 'b'.repeat(1000), repo: 'r'.repeat(1000) }) })], [b]))
          .statusCode
      ).toBe(200);
      const c = await hoch('c');
      for (const bad of [{ branch: 'b'.repeat(1001) }, { repo: 'r'.repeat(1001) }, { branch: ' x' }, { repo: 'x ' }]) {
        const x = await anfrage([ref(c, { stand: stand(bad) })], [c]);
        expect(x.statusCode, JSON.stringify(Object.keys(bad))).toBe(400);
        expect(x.json().error).toContain(Object.keys(bad)[0]);
      }
    });
    it("W2: the state of the whole of a DECISION (`entscheidung.stand`) takes branch 500 too; the request's own `commit` keeps its 120 / 80 (`normalizeCommit` is untouched)", async () => {
      const a = await hoch('a');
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
          refs: [ref(a, { stand: stand({ branch: 'b'.repeat(500) }) })],
          ohneOption: [a.kopie.id],
        },
      });
      expect(r.statusCode).toBe(200);
      expect(eintrag('entscheidung')[0].entscheidung?.stand).toMatchObject({ branch: 'b'.repeat(500) });
      const c = await hoch('c');
      const zuLang = {
        sha: H40('a'),
        branch: 'b'.repeat(121),
        repo: 'neon',
        devRef: null,
        inDev: null,
        geprueftAm: '2026-12-04T21:00:00.000Z',
      };
      expect((await anfrage([ref(c, {})], [c], { commit: zuLang })).statusCode).toBe(400);
    });
  });
});
