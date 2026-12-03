/**
 * @fileoverview Paket S2, the server: "ruhend" on the list's cards (the server's clock decides, day time only), the slot
 * (`POST /api/board/:task/slot`: rights, shape, change lines, one slot per card in the list, the card's own view lists them, no
 * effect on activity, owner, `letzterEintragVon`, `ruhend`; the mailbox; the pot) and the timeline `GET /api/board/heute`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore, MAX_SLOT_ZEILEN, SLOT_STATION } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { loadProjects } from '../../src/board/board-projects.js';
import { TwSource, type BoardConfig } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { PunktStore } from '../../src/board/board-punkte.js';
import { MsInfoStore } from '../../src/board/board-ms-info.js';
import { EntscheidStore } from '../../src/board/board-entscheide.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { httpStatusForErrorCode, type ApiErrorCode } from '../../src/types.js';
import { createMockRouteContext, createMockSession, type MockRouteContext } from '../mocks/index.js';

const OWNER = 'aaaaaaaa-1111-4111-8111-111111111111';
const LEAD = 'bbbbbbbb-2222-4222-8222-222222222222';
const COORD = 'cccccccc-3333-4333-8333-333333333333';
const HELFER = 'dddddddd-4444-4444-8444-444444444444';
const QALEAD = 'eeeeeeee-5555-4555-8555-555555555555';
const QAW = 'ffffffff-6666-4666-8666-666666666666';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '3f2a91c0-2222-4222-8222-000000000002';
const as = (id: string) => ({ 'x-codeman-parent-session': id });
const NAMES: Record<string, string> = {
  [OWNER]: 'welt-w2',
  [LEAD]: 'welt-lead',
  [COORD]: 'neon-koord',
  [HELFER]: 'fremd-w9',
  [QALEAD]: 'qa-lead',
  [QAW]: 'qa-w3',
};

const CFG = {
  taskwarrior: { argv: ['/fake'] },
  projekte: {
    neon: {
      name: 'Neon Getaway',
      koordinator: 'neon-koord',
      abteilungen: ['welt', 'gameplay', 'qa'],
      abteilungs_leitung: { welt: 'welt-lead', qa: 'qa-lead' },
      bereiche: [{ key: 'level', name: 'Level', leitung: 'welt-lead' }],
      meilensteine: [{ key: 'ms-1', bereich: 'level', name: 'Meilenstein 1' }],
    },
  },
} as unknown as BoardConfig;

/** 10:00 Berlin on a Wednesday in winter (09:00 UTC). */
const MORGENS = Date.parse('2026-12-02T09:00:00Z');
const H = 3_600_000;

describe('S2: ruhend, slot, heute', () => {
  let app: FastifyInstance;
  let ctx: MockRouteContext;
  let dir: string;
  let store: BoardStore;
  let service: BoardService;
  let clock = Date.now();
  let twTasks: Record<string, unknown>[] = [];

  beforeEach(async () => {
    agentInbox.resetForTests();
    clock = MORGENS;
    dir = mkdtempSync(join(tmpdir(), 'board-s2-routes-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    ctx = createMockRouteContext({ sessionId: OWNER });
    for (const [id, name] of Object.entries(NAMES)) {
      const s = (ctx.sessions.get(id) ?? createMockSession(id)) as unknown as { name: string };
      s.name = name;
      ctx.sessions.set(id, s as never);
    }
    store = new BoardStore(dir, { now: () => new Date(clock) });
    twTasks = [T1, T2].map((uuid, i) => ({
      uuid,
      description: `Karte ${i + 1}`,
      project: 'neon.welt',
      status: 'pending',
      tags: ['problem'],
      owner: 'welt-w2',
    }));
    const tw = new TwSource({
      loadConfig: () => CFG,
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: twTasks }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      () => clock,
      () => loadProjects(CFG)
    );
    service.msInfo = new MsInfoStore(dir);
    store.projektFor = (task) => {
      const c = service.cardNow(task)?.card;
      return !c ? service.projects().standard : c.projektUnklar ? null : c.projekt;
    };
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      punkte: new PunktStore(dir),
      msInfo: service.msInfo,
      entscheide: new EntscheidStore(dir),
    });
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
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const autor = (id: string) => ({ session: id, name: NAMES[id] });
  /** The card "runs": an agent's entry at the clock. */
  const arbeit = (task = T1, text = 'läuft') =>
    store.append({ task, station: 'befund', text, autor: autor(OWNER) } as never);
  const karte = async (task = T1) =>
    (await app.inject({ method: 'GET', url: '/api/board' }))
      .json()
      .data.cards.find((c: { task: string }) => c.task === task);
  const detail = async (task = T1) => (await app.inject({ method: 'GET', url: `/api/board/${task}` })).json().data;
  const slot = (body: unknown, from: string | null = QALEAD, task = T1) =>
    app.inject({
      method: 'POST',
      url: `/api/board/${task}/slot`,
      headers: from ? as(from) : {},
      payload: body as never,
    });
  const NEU = { zeit: '14:47-15:04', datum: '2099-01-01', wer: 'qa-w3', was: 'build', ort: 'Huff' };
  const neu = async (extra: Record<string, unknown> = {}, from = QALEAD, task = T1) => {
    const r = await slot({ neu: { ...NEU, ...extra } }, from, task);
    expect(r.statusCode, r.body).toBe(200);
    return r.json().data.slot as { slot: string; von: string; bis: string; zeile: string; status: string };
  };
  const slotZeilen = (task = T1) => store.read(task).filter((e) => e.station === SLOT_STATION);

  describe('ruhend (the server decides, day time only)', () => {
    it('3 h 59 min of day time: no; 4 h: yes; the light, the chip and the category stay', async () => {
      arbeit();
      clock = MORGENS + 4 * H - 60_000;
      let c = await karte();
      const stufe = c.standAnzeige.alterStufe;
      expect(c.ruhend).toBe(false);
      expect(c.ampel.wert).toBe('in_arbeit');
      clock = MORGENS + 4 * H;
      c = await karte();
      expect(c.ruhend).toBe(true);
      expect(c.ampel.wert).toBe('in_arbeit');
      expect(c.category).toBe('run');
      expect(c.standAnzeige.alterStufe).toBe(stufe);
    });
    it('the night does not count: 20:00 to 09:00 next day is 2 h + 1 h of day time', async () => {
      clock = Date.parse('2026-12-02T19:00:00Z'); // 20:00 Berlin
      arbeit();
      clock = Date.parse('2026-12-03T08:00:00Z'); // 09:00 Berlin
      expect((await karte()).ruhend).toBe(false);
      clock = Date.parse('2026-12-03T11:00:00Z'); // 12:00: 2 h + 4 h
      expect((await karte()).ruhend).toBe(true);
    });
    it('a card nobody touched has `ruhend` false and a hanging card is never ruhend', async () => {
      expect((await karte()).ruhend).toBe(false);
      arbeit();
      clock = MORGENS + 30 * 24 * H;
      const c = await karte();
      expect(c.category).toBe('stuck');
      expect(c.ruhend).toBe(false);
    });
  });

  describe('the slot: rights', () => {
    it('the lead of qa and the coordination may, on a card of another department', async () => {
      expect((await slot({ neu: NEU }, QALEAD)).statusCode).toBe(200);
      expect((await slot({ neu: { ...NEU, was: 'test' } }, COORD)).statusCode).toBe(200);
    });
    it('nobody else: a session only named qa-…, the owner, a helper, another lead, a session without department, no session', async () => {
      const lead = await service.detail(T1);
      expect('card' in lead).toBe(true);
      for (const id of [QAW, OWNER, HELFER, LEAD]) {
        const r = await slot({ neu: NEU }, id);
        expect(r.statusCode, NAMES[id]).toBe(403);
      }
      expect((await slot({ neu: NEU }, null)).statusCode).toBe(403);
      expect(slotZeilen()).toHaveLength(0);
    });
    it('the writer is the resolved session, a foreign id in the body changes nothing', async () => {
      const r = await slot({ neu: NEU, session: QALEAD, autor: autor(QALEAD) }, QAW);
      expect(r.statusCode).toBe(403);
      expect(slotZeilen()).toHaveLength(0);
    });
    it('the entry station `slot` is not an agent station: POST /eintrag refuses it', async () => {
      const r = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: as(QALEAD),
        payload: { station: 'slot', text: 'x' },
      });
      expect(r.statusCode).toBe(400);
    });
  });

  describe('the slot: shape', () => {
    it('each required field is refused when missing, with a 400', async () => {
      for (const k of ['zeit', 'wer', 'was', 'ort']) {
        const { [k]: _weg, ...rest } = NEU as Record<string, unknown>;
        void _weg;
        expect((await slot({ neu: rest })).statusCode, k).toBe(400);
      }
    });
    it('`ort` outside the list names the list; `was` with a blank; a bad `sha`; bad times; datum together with morgen', async () => {
      const ort = await slot({ neu: { ...NEU, ort: 'Mars' } });
      expect(ort.statusCode).toBe(400);
      expect(ort.json().error).toMatch(/Huff, Pixel, FP4, Gringotts/);
      expect((await slot({ neu: { ...NEU, was: 'zwei worte' } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, was: 'x'.repeat(25) } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, sha: 'xyz' } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, sha: 'abc12' } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, zeit: '25:00-26:00' } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, zeit: '14:47' } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, datum: '2099-02-30' } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, morgen: true } })).statusCode).toBe(400);
      expect((await slot({ neu: { ...NEU, unbekannt: 1 } })).statusCode).toBe(400);
      expect(slotZeilen()).toHaveLength(0);
    });
    it('`wer` by the helper rule: an ambiguous name is refused; an id becomes the name', async () => {
      const zweite = '99999999-7777-4777-8777-777777777777';
      const s = createMockSession(zweite) as unknown as { name: string };
      s.name = 'qa-w3';
      ctx.sessions.set(zweite, s as never);
      const r = await slot({ neu: NEU });
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toMatch(/more than one running session/);
      s.name = 'andere-w1';
      const ok = await slot({ neu: { ...NEU, wer: QAW.slice(0, 8) } });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(slotZeilen()[0].slot!.wer).toBe('qa-w3');
    });
    it('the time is resolved by the server in Berlin: winter and summer', async () => {
      const w = await neu({ zeit: '14:47-15:04', datum: '2099-01-15' });
      expect(w.von).toBe('2099-01-15T13:47:00.000Z');
      const s = await neu({ zeit: '14:47-15:04', datum: '2099-07-15' });
      expect(s.von).toBe('2099-07-15T12:47:00.000Z');
    });
    it('an end before the start ends the next day ("bis morgen"); `--morgen` is tomorrow in Berlin', async () => {
      const m = await neu({ zeit: '23:30-00:30' });
      expect(Date.parse(m.bis) - Date.parse(m.von)).toBe(H);
      expect(m.zeile).toContain('bis morgen 00:30');
      const morgen = await neu({ zeit: '10:00-11:00', datum: undefined, morgen: true });
      // the service clock is 2026-12-02 (Berlin), so tomorrow is the 3rd
      expect(morgen.von).toBe('2026-12-03T09:00:00.000Z');
    });
  });

  describe('the slot: changes', () => {
    it('moving keeps the id and the status; 25 moves are one slot with 26 lines', async () => {
      const a = await neu();
      for (let i = 0; i < 25; i++) {
        const r = await slot({ slot: a.slot, aenderung: { zeit: `10:${String(i).padStart(2, '0')}-11:00` } });
        expect(r.statusCode, r.body).toBe(200);
      }
      expect(slotZeilen()).toHaveLength(26);
      const d = await detail();
      expect(d.slots).toHaveLength(1);
      expect(d.slots[0].status).toBe('geplant');
      expect(d.slots[0].von).toBe('2099-01-01T09:24:00.000Z');
    });
    it("`zeit` without `datum` keeps the slot's day; `datum` alone moves the day and keeps the times", async () => {
      const a = await neu({ datum: '2099-03-10' });
      let r = await slot({ slot: a.slot, aenderung: { zeit: '09:00-09:30' } });
      expect(r.json().data.slot.von).toBe('2099-03-10T08:00:00.000Z');
      r = await slot({ slot: a.slot, aenderung: { datum: '2099-03-11' } });
      expect(r.json().data.slot.von).toBe('2099-03-11T08:00:00.000Z');
      expect(r.json().data.slot.bis).toBe('2099-03-11T08:30:00.000Z');
    });
    it('all four statuses are allowed, also back; `sha: null` removes the sha; an unknown id is 404; nothing to change is 400', async () => {
      const a = await neu({ sha: 'abcdef1' });
      for (const st of ['laeuft', 'fertig', 'entfallen', 'geplant', 'laeuft']) {
        const r = await slot({ slot: a.slot, aenderung: { status: st } });
        expect(r.statusCode, st).toBe(200);
        expect(r.json().data.slot.status).toBe(st);
      }
      expect((await detail()).slots[0].sha).toBe('abcdef1');
      await slot({ slot: a.slot, aenderung: { sha: null } });
      expect((await detail()).slots[0].sha).toBeUndefined();
      expect(
        (await slot({ slot: '11111111-1111-4111-8111-111111111111', aenderung: { status: 'fertig' } })).statusCode
      ).toBe(404);
      expect((await slot({ slot: a.slot, aenderung: {} })).statusCode).toBe(400);
      expect((await slot({ slot: a.slot, aenderung: { status: 'weg' } })).statusCode).toBe(400);
    });
    it('a change line for an id without a first line is ignored when reading (K8)', async () => {
      store.append({
        task: T1,
        station: SLOT_STATION,
        text: 'x',
        slot: { slot: '22222222-2222-4222-8222-222222222222', status: 'laeuft' },
        autor: autor(QALEAD),
      } as never);
      expect((await detail()).slots).toEqual([]);
      expect((await karte()).slot).toBeNull();
    });
  });

  describe('the slot: what the lists show', () => {
    it('`laeuft` before `geplant`; else the earliest planned one with its end ahead; the line reads "Huff 14:47–15:04 build (qa-w3)"', async () => {
      const spaet = await neu({ zeit: '16:00-17:00', was: 'spaet' });
      const frueh = await neu({ zeit: '09:00-10:00', was: 'frueh' });
      let c = await karte();
      expect(c.slot.slot).toBe(frueh.slot);
      expect(c.slot.zeile).toBe('Huff 09:00–10:00 frueh (qa-w3)');
      await slot({ slot: spaet.slot, aenderung: { status: 'laeuft' } });
      c = await karte();
      expect(c.slot.slot).toBe(spaet.slot);
      expect(c.slot.status).toBe('laeuft');
    });
    it('finished and cancelled ones are not shown; a planned one whose end passed is not shown and is "überfällig" in the card\'s list', async () => {
      const alt = await neu({ datum: '2020-01-01' });
      expect((await karte()).slot).toBeNull();
      const d = await detail();
      expect(d.slots.find((x: { slot: string }) => x.slot === alt.slot).ueberfaellig).toBe(true);
      await slot({ slot: alt.slot, aenderung: { status: 'fertig' } });
      expect((await karte()).slot).toBeNull();
      await slot({ slot: alt.slot, aenderung: { status: 'entfallen' } });
      expect((await karte()).slot).toBeNull();
    });
    it('a running slot whose end passed stays shown as "überzogen" (K12)', async () => {
      const a = await neu({ datum: '2020-01-01' });
      await slot({ slot: a.slot, aenderung: { status: 'laeuft' } });
      const c = await karte();
      expect(c.slot.slot).toBe(a.slot);
      expect(c.slot.ueberzogen).toBe(true);
      expect(c.slot.ueberfaellig).toBe(false);
    });
    it('the card view lists the slots of today and the open ones, not finished ones of another day', async () => {
      const heute = await neu({ datum: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(clock) });
      const fertigAlt = await neu({ datum: '2020-01-01' });
      await slot({ slot: fertigAlt.slot, aenderung: { status: 'fertig' } });
      const offen = await neu({ datum: '2020-01-02' });
      const ids = (await detail()).slots.map((x: { slot: string }) => x.slot);
      expect(ids).toContain(offen.slot);
      expect(ids).not.toContain(fertigAlt.slot);
      void heute;
    });
  });

  describe('the slot changes nothing else on the card (K3)', () => {
    it('neither lastActivity, owner, letzterEintragVon, ruhend, stuck nor the flow', async () => {
      arbeit();
      clock = MORGENS + 4 * H;
      const vorher = await karte();
      const flowVorher = (await detail()).flow.nodes.length;
      clock += 60_000;
      await neu();
      const a = (await detail()).slots[0];
      await slot({ slot: a.slot, aenderung: { status: 'laeuft' } });
      const nachher = await karte();
      expect(nachher.lastActivity).toBe(vorher.lastActivity);
      expect(nachher.owner.name).toBe(vorher.owner.name);
      expect(nachher.letzterEintragVon).toEqual(vorher.letzterEintragVon);
      expect(nachher.letzterEintragVon.session).toBe(OWNER);
      expect(nachher.ruhend).toBe(true);
      expect(nachher.category).toBe(vorher.category);
      expect((await detail()).flow.nodes.length).toBe(flowVorher);
    });
    it('a slot written by the QA lead does not make them the owner of a card with none (lastAgent)', async () => {
      twTasks = twTasks.map((t) => ({ ...t, owner: undefined }));
      await neu();
      expect((await karte()).owner).toBeNull();
    });
  });

  describe('the mailbox', () => {
    const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages;
    it('a slot written by someone who is not the owner: marked foreign; the owner and the doer get one line', async () => {
      await neu();
      expect(slotZeilen()[0].fremd).toBe('QA');
      const o = JSON.stringify(inbox(OWNER));
      const w = JSON.stringify(inbox(QAW));
      expect(o).toContain('Slot neu');
      expect(w).toContain('Slot neu');
      expect(JSON.stringify(inbox(QALEAD))).not.toContain('Slot neu');
    });
    it('bundled per writer and card (the same melder as D): the second change inside the window sends no new line', async () => {
      const a = await neu();
      const n = () => agentInbox.read(OWNER, { receiver: false }).messages.length;
      const vorher = n();
      await slot({ slot: a.slot, aenderung: { status: 'laeuft' } });
      expect(n()).toBe(vorher);
    });
    it('a doer that cannot be found gets no line and the answer says so (K9); the slot is written all the same', async () => {
      const r = await slot({ neu: { ...NEU, wer: 'gibt-es-nicht' } });
      expect(r.statusCode).toBe(200);
      expect(r.json().data.hinweis).toMatch(/not a running session/);
      expect(JSON.stringify(agentInbox.read(OWNER, { receiver: false }).messages)).toContain('Slot neu');
    });
  });

  describe('Nachtrag 5: review fixes', () => {
    const inbox = (id: string) => agentInbox.read(id, { receiver: false }).messages.map((m) => m.text as string);
    it('W1: a card without activity today but with a decision put today shows in Heute as `joe`', async () => {
      clock = MORGENS - 48 * H;
      arbeit();
      clock = MORGENS;
      store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Welche Rampe?',
        entscheidung: {
          optionen: [
            { key: 'a', text: 'Steil' },
            { key: 'b', text: 'Flach' },
          ],
        },
        autor: autor(OWNER),
      } as never);
      const e = (await app.inject({ method: 'GET', url: '/api/board/heute' })).json().data.eintraege;
      expect(e).toHaveLength(1);
      expect(e[0]).toMatchObject({ art: 'joe', ergebnis: 'offen' });
    });
    it('W1 (Ergänzung): a card that comes in only through an anfrage, or only through a beleg/befund/notiz today, is in Heute too', async () => {
      clock = MORGENS - 48 * H;
      arbeit(T1);
      arbeit(T2);
      clock = MORGENS;
      store.append({
        task: T1,
        station: 'anfrage',
        text: 'Passt?',
        anfrage: { frage: 'Passt?', aenderung: 'x' },
        autor: autor(OWNER),
      } as never);
      store.append({ task: T2, station: 'notiz', text: 'auf Gerät Pixel: Build 7', autor: autor(OWNER) } as never);
      const e = (await app.inject({ method: 'GET', url: '/api/board/heute' })).json().data.eintraege as {
        art: string;
        task: string;
      }[];
      expect(e.map((x) => `${x.task === T1 ? 'T1' : 'T2'}:${x.art}`).sort()).toEqual(['T1:joe', 'T2:geraet']);
    });
    it('W2: create and move at once: one line, without times; an earlier foreign befund mail does not swallow it', async () => {
      store.append({ task: T1, station: 'befund', text: 'x', fremd: 'QA', autor: autor(QALEAD) } as never);
      await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: as(QALEAD),
        payload: { station: 'befund', text: 'Test grün' },
      });
      const vorher = inbox(OWNER).length;
      const a = await neu();
      await slot({ slot: a.slot, aenderung: { zeit: '10:00-11:00' } });
      const neue = inbox(OWNER).slice(vorher);
      expect(neue).toHaveLength(1);
      expect(neue[0]).toContain('Slot neu');
      expect(neue[0]).not.toMatch(/\d{1,2}:\d{2}/);
      expect(neue[0]).toContain(`board slot ${T1.slice(0, 8)}`);
    });
    it('K3: the hint for an unknown doer is in the answer also inside the bundling window', async () => {
      await neu();
      const r = await slot({ neu: { ...NEU, wer: 'gibt-es-nicht' } });
      expect(r.json().data.hinweis).toMatch(/not a running session/);
    });
    it('K1: an equal end is a 400', async () => {
      expect((await slot({ neu: { ...NEU, zeit: '10:00-10:00' } })).statusCode).toBe(400);
    });
    it('K2: the day of `morgen` comes from the service clock', async () => {
      const m = await neu({ zeit: '10:00-11:00', datum: undefined, morgen: true });
      expect(m.von).toBe('2026-12-03T09:00:00.000Z');
    });
    it('W3: a stored slot line with a field the reader does not know is read, the slot stays', async () => {
      const id = '44444444-4444-4444-8444-444444444444';
      store.append({
        task: T1,
        station: SLOT_STATION,
        text: 'x',
        slot: {
          slot: id,
          von: '2099-01-01T10:00:00.000Z',
          bis: '2099-01-01T11:00:00.000Z',
          wer: 'qa-w3',
          was: 'build',
          ort: 'Huff',
        },
        autor: autor(QALEAD),
      } as never);
      const datei = join(dir, readdirRecursive(dir).find((f) => f.includes(T1)) as string);
      const text = readFileSync(datei, 'utf8').replace('"ort":"Huff"', '"ort":"Huff","zukunft":1');
      writeFileSync(datei, text);
      expect(text).toContain('zukunft');
      const s = (await detail()).slots;
      expect(s).toHaveLength(1);
      expect(s[0].slot).toBe(id);
      expect(s[0].zukunft).toBeUndefined();
    });
  });

  describe('the pot (500)', () => {
    it('is 500; a full card answers 409 with a way out', async () => {
      expect(MAX_SLOT_ZEILEN).toBe(500);
      const a = await neu();
      for (let i = 1; i < MAX_SLOT_ZEILEN; i++)
        store.append({
          task: T1,
          station: SLOT_STATION,
          text: 'x',
          slot: { slot: a.slot, status: 'geplant' },
          autor: autor(QALEAD),
        } as never);
      const r = await slot({ slot: a.slot, aenderung: { status: 'laeuft' } });
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toMatch(/follow-up card|coordination/);
    });
  });

  describe('the way back and the reader', () => {
    it('a slot line with an `ort` that is not in the list is read (K7); a malformed line is dropped', async () => {
      store.append({
        task: T1,
        station: SLOT_STATION,
        text: 'x',
        slot: {
          slot: '33333333-3333-4333-8333-333333333333',
          von: '2099-01-01T10:00:00.000Z',
          bis: '2099-01-01T11:00:00.000Z',
          wer: 'qa-w3',
          was: 'build',
          ort: 'Altgerät',
        },
        autor: autor(QALEAD),
      } as never);
      expect((await detail()).slots[0].ort).toBe('Altgerät');
      expect(() =>
        store.append({
          task: T1,
          station: SLOT_STATION,
          text: 'x',
          slot: { slot: 'kaputt' },
          autor: autor(QALEAD),
        } as never)
      ).toThrow();
    });
    it('the file keeps the slot lines as plain lines (an older reader drops the unknown station and keeps the neighbours)', async () => {
      arbeit(T1, 'davor');
      await neu();
      arbeit(T1, 'danach');
      const datei = readFileSync(join(dir, readdirRecursive(dir).find((f) => f.includes(T1)) as string), 'utf8');
      const zeilen = datei.trim().split('\n');
      expect(zeilen).toHaveLength(3);
      expect(JSON.parse(zeilen[1]).station).toBe('slot');
      expect(JSON.parse(zeilen[0]).station).toBe('befund');
    });
  });

  describe('heute', () => {
    it('only the three kinds, only today, newest first, `leise` not, and the same cards as the list', async () => {
      const gestern = clock - 24 * H;
      clock = gestern;
      store.append({ task: T1, station: 'beleg', text: 'in dev: gestern', autor: autor(OWNER) } as never);
      clock = MORGENS;
      store.append({ task: T1, station: 'beleg', text: 'in dev: merge train grün', autor: autor(OWNER) } as never);
      clock += 60_000;
      store.append({
        task: T1,
        station: 'notiz',
        text: 'auf Gerät Pixel: Build 42 drauf',
        fremd: 'QA',
        autor: autor(QAW),
      } as never);
      clock += 60_000;
      store.append({ task: T1, station: 'beleg', text: 'Nur ein Beleg ohne Vorsatz', autor: autor(OWNER) } as never);
      store.append({ task: T1, station: 'notiz', text: 'auf Gerät x', autor: autor(OWNER) } as never);
      store.append({
        task: T1,
        station: 'befund',
        text: 'Test: in dev: nicht am Anfang',
        autor: autor(OWNER),
      } as never);
      store.append({
        task: T1,
        station: 'notiz',
        text: 'auf Gerät Huff: leise',
        leise: true,
        autor: autor(OWNER),
      } as never);
      const r = await app.inject({ method: 'GET', url: '/api/board/heute' });
      expect(r.statusCode).toBe(200);
      const e = r.json().data.eintraege as { art: string; text: string; wer: string; fremd?: string }[];
      expect(e.map((x) => `${x.art}:${x.text}`)).toEqual([
        'geraet:auf Gerät Pixel: Build 42 drauf',
        'dev:in dev: merge train grün',
      ]);
      expect(e[0].fremd).toBe('QA');
      expect(r.json().data.von).toBe('2026-12-01T23:00:00.000Z');
    });
    it('the day starts at 0:00 Berlin, also on the day of a clock change', async () => {
      // 2026-03-29: 02:00 -> 03:00, Berlin midnight is 2026-03-28T23:00:00Z (still +1)
      clock = Date.parse('2026-03-29T09:00:00Z');
      store.append({ task: T1, station: 'beleg', text: 'in dev: früh', autor: autor(OWNER) } as never);
      expect((await app.inject({ method: 'GET', url: '/api/board/heute' })).json().data.von).toBe(
        '2026-03-28T23:00:00.000Z'
      );
      // 2026-10-25: 03:00 -> 02:00, Berlin midnight is 2026-10-24T22:00:00Z (+2)
      clock = Date.parse('2026-10-25T09:00:00Z');
      store.append({ task: T1, station: 'beleg', text: 'in dev: herbst', autor: autor(OWNER) } as never);
      expect((await app.inject({ method: 'GET', url: '/api/board/heute' })).json().data.von).toBe(
        '2026-10-24T22:00:00.000Z'
      );
    });
    it('Joe: a request and a decision put today, with the result: open, abgenommen, nachbessern, zurückgezogen, beantwortet', async () => {
      const anfrage = (task: string, frage: string) =>
        store.append({
          task,
          station: 'anfrage',
          text: frage,
          anfrage: { frage, aenderung: 'Änderung' },
          autor: autor(OWNER),
        } as never).entry;
      // 1 open, 2 approved, 3 rework, 4 withdrawn (each on a card of its own: one open request per card)
      const tasks = ['3f2a91c0-3333-4333-8333-000000000003', '3f2a91c0-4444-4444-8444-000000000004'];
      twTasks.push(
        ...tasks.map((uuid, i) => ({
          uuid,
          description: `Karte ${i + 3}`,
          project: 'neon.welt',
          status: 'pending',
          tags: ['problem'],
          owner: 'welt-w2',
        }))
      );
      const a1 = anfrage(T1, 'Erste?');
      clock += 1000;
      store.append({ task: T1, station: 'abnahme', text: 'ok', anfrageId: a1.id, autor: autor(OWNER) } as never);
      const a2 = anfrage(T2, 'Zweite?');
      clock += 1000;
      store.append({
        task: T2,
        station: 'nachbessern',
        text: 'nochmal',
        anfrageId: a2.id,
        autor: autor(OWNER),
      } as never);
      const a3 = anfrage(tasks[0], 'Dritte?');
      clock += 1000;
      store.append({
        task: tasks[0],
        station: 'zurueckgezogen',
        text: 'doch nicht',
        ref: a3.id,
        autor: autor(OWNER),
      } as never);
      anfrage(tasks[1], 'Vierte?');
      const e = (await app.inject({ method: 'GET', url: '/api/board/heute' })).json().data.eintraege as {
        art: string;
        text: string;
        ergebnis?: string;
      }[];
      const erg = Object.fromEntries(e.filter((x) => x.art === 'joe').map((x) => [x.text, x.ergebnis]));
      expect(erg).toEqual({
        'Erste?': 'abgenommen',
        'Zweite?': 'nachbessern',
        'Dritte?': 'zurückgezogen',
        'Vierte?': 'offen',
      });
    });
    it('is limited to 200 entries', async () => {
      for (let i = 0; i < 230; i++)
        store.append({ task: T1, station: 'beleg', text: `in dev: ${i}`, autor: autor(OWNER) } as never);
      const e = (await app.inject({ method: 'GET', url: '/api/board/heute' })).json().data.eintraege;
      expect(e).toHaveLength(200);
    });
    it('the card set is the one of `GET /api/board` (a finished imported card is not in it)', async () => {
      twTasks = [{ ...twTasks[0], status: 'completed' }, twTasks[1]];
      store.append({ task: T1, station: 'beleg', text: 'in dev: erledigte Karte', autor: autor(OWNER) } as never);
      store.append({ task: T2, station: 'beleg', text: 'in dev: laufende Karte', autor: autor(OWNER) } as never);
      const liste = (await app.inject({ method: 'GET', url: '/api/board' }))
        .json()
        .data.cards.map((c: { task: string }) => c.task);
      const heute = (await app.inject({ method: 'GET', url: '/api/board/heute' }))
        .json()
        .data.eintraege.map((x: { task: string }) => x.task);
      for (const t of heute) expect(liste).toContain(t);
    });
  });
});

function readdirRecursive(root: string, rel = ''): string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { readdirSync } = require('node:fs') as typeof import('node:fs');
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? readdirRecursive(root, join(rel, d.name)) : [join(rel, d.name)]
  );
}
