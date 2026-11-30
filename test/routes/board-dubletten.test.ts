/**
 * @fileoverview No duplicate cards (Joe 30.11.): `board neu` refuses a title close to an open card
 * (409 with the candidates, `trotzdem` with a reason), `bearbeiten` changes title/text/department
 * (old version kept), the owner moves by the coordinator or the department lead, `loeschen` takes a
 * card out of lists and counts but never one Joe answered on.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore, joeHatGeantwortet } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { aehnlicheKarten, titelAehnlichkeit, titelWorte } from '../../src/board/board-karte.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const OTHER = 'bbbbbbbb-2222-4222-8222-222222222222';
const KOORD = 'cccccccc-3333-4333-8333-333333333333';
const STRAY = 'dddddddd-4444-4444-8444-444444444444';
const UIW = 'eeeeeeee-5555-4555-8555-555555555555';
const TW1 = '3f2a91c0-1111-4111-8111-000000000001';

/** Switchable budgets for the K2 test: the general one can refuse, the `neu` one counts what it was asked. */
const budget = { general: true, neuTaken: 0 };
/** 10 per key and hour like the real one, and counts every ask. */
class CountingNeu {
  private readonly per = new Map<string, number>();
  take(key: string): boolean {
    budget.neuTaken++;
    const n = (this.per.get(key) ?? 0) + 1;
    this.per.set(key, n);
    return n <= 10;
  }
}

describe('no duplicate cards (routes)', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let store: BoardStore;
  let dir: string;
  let cfg: BoardConfig;
  let service: BoardService;
  const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin' };
  const asOwner = { 'x-codeman-parent-session': OWNER };
  const asOther = { 'x-codeman-parent-session': OTHER };
  const asKoord = { 'x-codeman-parent-session': KOORD };
  const asStray = { 'x-codeman-parent-session': STRAY };
  const asUiW = { 'x-codeman-parent-session': UIW };

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-dubletten-'));
    app = Fastify({ logger: false });
    ctx = createMockRouteContext({ sessionId: OWNER });
    (ctx.sessions.get(OWNER) as unknown as { name: string }).name = 'welt-w2';
    const o = createMockSession(OTHER) as unknown as { name: string };
    o.name = 'welt-w3';
    ctx.sessions.set(OTHER, o as never);
    for (const [id, name] of [
      [KOORD, 'neon-bk'],
      [STRAY, 'hilfs-agent'],
      [UIW, 'ui-meta-w1'],
    ]) {
      const x = createMockSession(id) as unknown as { name: string };
      x.name = name;
      ctx.sessions.set(id, x as never);
    }
    store = new BoardStore(dir);
    cfg = {
      projekte: {
        neon: {
          name: 'Neon Getaway',
          koordinator: KOORD,
          abteilungen_sessions: {
            praefixe: { 'welt-': 'welt', 'ui-': 'ui', 'kaputt-': 'kueche' },
            ausnahmen: { [STRAY.slice(0, 8)]: 'ui' },
          },
          abteilungen: ['welt', 'ui'],
          bereiche: [
            { key: 'level', name: 'Level' },
            // Leads as board.json names them today: an 8-character id, a session name (matchRolle, Review W1b).
            { key: 'oberflaeche', name: 'Oberfläche', abteilungen: ['ui'], leitung: UIW.slice(0, 8) },
            { key: 'strassen', name: 'Straßen', abteilungen: ['welt'], leitung: 'welt-w3' },
          ],
          meilensteine: [{ key: 'lv-06', bereich: 'level', name: 'Level 6' }],
        },
        landingpage: { name: 'Landing Page', tw_projekt: 'landing' },
      },
    } as BoardConfig;
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          ergebnis: [{ uuid: TW1, description: 'Kegel', project: 'neon.welt', tags: ['problem'] }],
        }),
        stderr: '',
      }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(cfg)
    );
    budget.general = true;
    budget.neuTaken = 0;
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      limiter: { take: () => budget.general } as never,
      limiterNeu: new CountingNeu() as never,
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
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (url: string, payload: unknown, headers: Record<string, string> = asOwner) =>
    app.inject({ method: 'POST', url, headers, payload: payload as never });
  const neu = async (titel: string, headers: Record<string, string> = asOwner, extra: Record<string, unknown> = {}) => {
    await new Promise((r) => setTimeout(r, 3));
    return post('/api/board/karte', { titel, abt: 'welt', ...extra }, headers);
  };
  const neuOk = async (titel: string) => {
    const r = await neu(titel);
    expect(r.statusCode).toBe(200);
    return (r.json().data as { task: string }).task;
  };
  const liste = async () =>
    (
      (await app.inject({ method: 'GET', url: '/api/board/aufgaben?projekt=neon' })).json().data as { uuid: string }[]
    ).map((t) => t.uuid);

  it('refuses a close title with 409 and the candidates; trotzdem creates it with the reason in the protocol', async () => {
    const alt = await neuOk('Ampeln an der Kreuzung Hafenstraße reparieren');
    const r = await neu('Ampel Kreuzung Hafenstrasse reparieren', asOther);
    expect(r.statusCode).toBe(409);
    const a = r.json().data.aehnlich as { task: string; titel: string; wert: number }[];
    expect(a.map((x) => x.task)).toEqual([alt]);
    expect(a[0].wert).toBeGreaterThanOrEqual(0.6);
    // A different job with one shared word goes through.
    expect((await neu('Hafenstraße neu asphaltieren', asOther)).statusCode).toBe(200);
    // trotzdem: created, the reason and the candidates in the protocol.
    const t = await neu('Ampel Kreuzung Hafenstrasse reparieren', asOther, {
      trotzdem: 'zweite Kreuzung, gleicher Name',
    });
    expect(t.statusCode).toBe(200);
    const task = t.json().data.task as string;
    const note = store.read(task).find((e) => e.station === 'notiz');
    expect(note?.text).toBe(`trotzdem neu (ähnlich: ${alt.slice(0, 8)}): zweite Kreuzung, gleicher Name`);
    expect((await neu('x y z', asOther, { trotzdem: '  ' })).statusCode).toBe(400);
  });

  it('ignores finished and deleted cards when looking for duplicates; the board UI is not checked', async () => {
    const alt = await neuOk('Kegel im Tunnel aufstellen');
    expect((await post(`/api/board/${alt}/status`, { wert: 'fertig', ohneChips: 'test' })).statusCode).toBe(200);
    expect((await neu('Kegel Tunnel aufstellen')).statusCode).toBe(200);
    const x = await neuOk('Brücke Nord streichen');
    expect((await post(`/api/board/${x}/loeschen`, { grund: 'doppelt' })).statusCode).toBe(200);
    expect((await neu('Brücke Nord neu streichen')).statusCode).toBe(200);
    await neuOk('Laternen Altstadt tauschen');
    expect((await neu('Laternen Altstadt tauschen bitte', asUi)).statusCode).toBe(200);
  });

  it('edits title and text (owner, department, coordinator), keeps the old version, refuses others', async () => {
    const task = await neuOk('Strecke L6 bauen');
    const r = await post(`/api/board/${task}/bearbeiten`, { titel: 'Strecke L6 mit Tunnel bauen' });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.bearbeitet).toEqual({
      titel: 'Strecke L6 mit Tunnel bauen',
      alt: { titel: 'Strecke L6 bauen' },
    });
    expect((await post(`/api/board/${task}/bearbeiten`, { text: 'Tunnel nach Westen' }, asOther)).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/bearbeiten`, { text: 'Tunnel nach Osten' }, asKoord)).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/bearbeiten`, { titel: 'fremd' }, asStray)).statusCode).toBe(403);
    expect((await post(`/api/board/${task}/bearbeiten`, {})).statusCode).toBe(400);
    expect((await post(`/api/board/${task}/bearbeiten`, { titel: 'a\nb' })).statusCode).toBe(400);
    const lines = store.read(task).filter((e) => e.station === 'bearbeitet');
    expect(lines.map((e) => e.bearbeitet?.alt)).toEqual([
      { titel: 'Strecke L6 bauen' },
      { text: null },
      { text: 'Tunnel nach Westen' },
    ]);
    const t = (await app.inject({ method: 'GET', url: `/api/board/aufgaben/${task}` })).json().data;
    expect(t.description).toBe('Strecke L6 mit Tunnel bauen');
    expect(service.cardsNow().find((c) => c.card.task === task)?.card.title).toBe('Strecke L6 mit Tunnel bauen');
  });

  it('moves a card out of a department only by the coordinator or the lead of that department (BK 3899090e)', async () => {
    const task = await neuOk('Menü Pause zeichnen');
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'ui' })).statusCode).toBe(403); // owner, no lead
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'ui' }, asUiW)).statusCode).toBe(403); // lead of the target
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'kueche' }, asKoord)).statusCode).toBe(400);
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'welt' }, asKoord)).statusCode).toBe(400); // already there
    const r = await post(`/api/board/${task}/bearbeiten`, { abt: 'ui' }, asOther); // welt-w3 leads welt (by name)
    expect(r.statusCode).toBe(200);
    expect(r.json().data.bearbeitet.alt).toEqual({ abt: 'welt' });
    const t = (await app.inject({ method: 'GET', url: `/api/board/aufgaben/${task}` })).json().data;
    expect(t.project).toBe('neon.ui');
    // Now the ui department writes it, welt no longer, not even its lead.
    expect((await post(`/api/board/${task}/bearbeiten`, { text: 'drei Knöpfe' }, asStray)).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/bearbeiten`, { text: 'vier Knöpfe' }, asOther)).statusCode).toBe(403);
    // The lead of ui (an 8-character id in board.json) gives it back.
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'welt' }, asUiW)).statusCode).toBe(200);
  });

  it('never lets a move carry a title change past the edit rights (Review W1a)', async () => {
    const task = await neuOk('Schild Bahnhof');
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'ui' }, asKoord)).statusCode).toBe(200);
    // welt-w3 leads welt, not ui: neither the move nor the title.
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'welt', titel: 'fremd' }, asOther)).statusCode).toBe(
      403
    );
    // ui-meta-w1 leads ui and is of ui: both.
    expect(
      (await post(`/api/board/${task}/bearbeiten`, { abt: 'welt', titel: 'Schild Bahnhof Nord' }, asUiW)).statusCode
    ).toBe(200);
    // The lead of ui is not of welt: a title change there is refused although it may move it.
    expect((await post(`/api/board/${task}/bearbeiten`, { titel: 'wieder fremd' }, asUiW)).statusCode).toBe(403);
  });

  it('assigns the owner by the coordinator or the lead of the card department, not by the department', async () => {
    const task = await neuOk('Knöpfe Startbild');
    expect((await post(`/api/board/${task}/bearbeiten`, { abt: 'ui' }, asKoord)).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/zustaendig`, { session: STRAY.slice(0, 8) }, asStray)).statusCode).toBe(403);
    expect((await post(`/api/board/${task}/zustaendig`, { session: STRAY.slice(0, 8) }, asUiW)).statusCode).toBe(200);
    expect((await post(`/api/board/${task}/zustaendig`, { session: OWNER.slice(0, 8) }, asKoord)).statusCode).toBe(200);
  });

  it('deletes a card: out of the list, the tree and further writes; the lines stay', async () => {
    const task = await neuOk('Altes Schild entfernen');
    expect((await post(`/api/board/${task}/loeschen`, { grund: '' })).statusCode).toBe(400);
    expect((await post(`/api/board/${task}/loeschen`, { grund: 'doppelt' }, asStray)).statusCode).toBe(403);
    expect(await liste()).toContain(task);
    const r = await post(`/api/board/${task}/loeschen`, { grund: 'doppelt zu einer anderen' });
    expect(r.statusCode).toBe(200);
    expect(await liste()).not.toContain(task);
    expect(service.cardsNow().some((c) => c.card.task === task)).toBe(false);
    expect((await post(`/api/board/${task}/loeschen`, { grund: 'nochmal' })).statusCode).toBe(404);
    expect((await post(`/api/board/${task}/bearbeiten`, { titel: 'zurück' })).statusCode).toBe(404);
    const g = store.read(task).find((e) => e.station === 'geloescht');
    expect(g?.geloescht).toEqual({ grund: 'doppelt zu einer anderen' });
    expect(store.read(task)[0].station).toBe('karte');
  });

  it('deletes only by the owner, the lead of the department or the coordinator (BK 3899090e)', async () => {
    const a = await neuOk('Zaun Park A');
    const b = await neuOk('Bank Park B');
    const c = await neuOk('Brunnen Park C');
    // welt-w2 (OWNER) gives a and b away: then it is only of the department, no longer the owner.
    for (const t of [a, b, c])
      expect((await post(`/api/board/${t}/zustaendig`, { session: STRAY.slice(0, 8) }, asKoord)).statusCode).toBe(200);
    expect((await post(`/api/board/${a}/loeschen`, { grund: 'doppelt' })).statusCode).toBe(403); // department only
    expect((await post(`/api/board/${a}/loeschen`, { grund: 'doppelt' }, asStray)).statusCode).toBe(200); // owner
    expect((await post(`/api/board/${b}/loeschen`, { grund: 'doppelt' }, asOther)).statusCode).toBe(200); // lead of welt
    expect((await post(`/api/board/${c}/loeschen`, { grund: 'doppelt' }, asKoord)).statusCode).toBe(200);
  });

  it("never deletes a card carrying Joe's word: a click, his draft or title or comment (409, Review W2)", async () => {
    const lines: Record<string, unknown>[] = [
      { station: 'abnahme', text: 'Board-Abnahme', ort: 'Board', klick: { quelle: 'browser-ui' } },
      { station: 'kommentar', text: 'gefällt mir', klick: { quelle: 'browser-ui' } },
      { station: 'kommentar', text: 'von der Konsole' },
    ];
    for (const line of lines) {
      const task = await neuOk(`Rampe Hafen ${String(line.text)}`);
      store.append({ task, autor: null, projekt: 'neon', ...line } as never);
      const r = await post(`/api/board/${task}/loeschen`, { grund: 'weg damit' }, asKoord);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toContain("Joe's");
      expect(() =>
        store.append({ task, station: 'geloescht', text: 'x', autor: null, geloescht: { grund: 'x' } })
      ).toThrow(/stays/);
    }
    expect(joeHatGeantwortet([{ station: 'joetitel', autor: null } as never])).toBe("Joe's joetitel");
    expect(joeHatGeantwortet([{ station: 'plan', autor: null } as never])).toBe("Joe's plan");
    expect(joeHatGeantwortet([{ station: 'zuweisung', autor: null } as never])).toBe("Joe's zuweisung");
    expect(joeHatGeantwortet([{ station: 'urteil', autor: null } as never])).toBe("Joe's urteil");
    // An agent's own note or comment does not lock.
    expect(joeHatGeantwortet([{ station: 'kommentar', autor: { session: OWNER, name: 'w' } } as never])).toBeNull();
    expect(joeHatGeantwortet([{ station: 'notiz', autor: null } as never])).toBeNull();
  });

  it('refuses to delete a card waiting for Joe: withdraw the question first (409, Review W2)', async () => {
    const task = await neuOk('Farbe der Ampel');
    store.append({
      task,
      station: 'entscheidung',
      text: 'Welche Farbe?',
      autor: { session: OWNER, name: 'welt-w2' },
      entscheidung: {
        optionen: [
          { key: 'a', text: 'rot' },
          { key: 'b', text: 'gelb' },
        ],
      },
    } as never);
    const r = await post(`/api/board/${task}/loeschen`, { grund: 'doch nicht' });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toContain('zurueckziehen');
  });
});

describe('title similarity', () => {
  it('folds umlauts, cuts endings the same on both sides, keeps tags with digits, drops filler', () => {
    expect([...titelWorte('Die Ampeln an der Kreuzung für Hafenstraße')]).toEqual(['ampel', 'kreuzung', 'hafenstrass']);
    expect([...titelWorte('Kurve L3 zu eng')]).toEqual(['kurv', 'l3', 'eng']);
    expect([...titelWorte('Kurven L3')]).toEqual(['kurv', 'l3']);
    expect([...titelWorte('Absturzstelle A1-57 bei Level 7, Bug-Fix')]).toEqual(['absturzstell', 'a1-57']);
  });
  // The pairs of the review's tsx probe (review-dubletten.md W3), plus the near misses that must stay apart.
  it.each([
    ['Kurve L3 zu eng', 'Kurven L3 zu eng', true],
    ['Crash bei Absturzstelle A1-57', 'Absturzstelle A1-57 Leitplanke fehlt', true],
    ['Ampeln an der Kreuzung Hafenstraße reparieren', 'Ampel Kreuzung Hafenstrasse reparieren', true],
    ['Tunnel im Westen graben', 'Tunnel Westen graben und sichern', true],
    ['Ampeln', 'Ampeln an der Kreuzung Süd blinken falsch', false],
    ['Level 7 Verkehr: Ampeln schalten falsch', 'Level 7 Verkehr: Bots fahren falsch', false],
    ['Hafenstraße neu asphaltieren', 'Ampeln an der Kreuzung Hafenstraße reparieren', false],
    ['Strecke L6 Tunnel', 'Strecke L7 Tunnel', false],
    ['Ampel bauen', 'Ampel streichen', false],
  ])('%s ↔ %s: duplicate %s', (a, b, dup) => {
    const v = titelAehnlichkeit(titelWorte(a), titelWorte(b));
    expect(v >= 0.6).toBe(dup);
    expect(titelAehnlichkeit(titelWorte(b), titelWorte(a))).toBe(v);
  });
  it('lists open close cards, closest first, at most five', () => {
    const karte = (task: string, titel: string, status?: string) => ({
      task,
      entries: [
        { station: 'karte', ts: '2026-11-30T10:00:00.000Z', karte: { titel, abt: 'welt', art: 'task' } },
        ...(status
          ? [{ station: 'status', ts: '2026-11-30T11:00:00.000Z', status: { wert: status, ohneChips: 'x' } }]
          : []),
      ],
    });
    const cards = [
      karte('a', 'Tunnel Westen graben'),
      karte('b', 'Tunnel Westen graben und sichern'),
      karte('c', 'Tunnel Westen graben', 'fertig'),
      karte('d', 'Brücke Osten'),
    ];
    expect(aehnlicheKarten('Tunnel im Westen graben', cards as never).map((k) => k.task)).toEqual(['a', 'b']);
  });
});
