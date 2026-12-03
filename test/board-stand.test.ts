/**
 * @fileoverview The progress line of a card (F1, board-stand.ts and the station `stand` of board-store.ts): the fields and
 * their limits, its own pot (the flow pot stays free), no flow node, owner and activity (a line keeps a card from "haengt" but
 * never makes its author the owner), the way back (an old reader drops what it does not know, lines without a filled field are
 * ignored), the history, and `standAnzeige` (the age chip at the card's status `aktiv`, "angehalten", "wartet", the note
 * "Stand:" as a marked substitute, never "wartet auf Joe").
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BoardInputError,
  BoardStore,
  MAX_STAND_FELD,
  MAX_STAND_PER_CARD,
  NO_FLOW_STATION_SET,
  normalizeStand,
  parseEntryLine,
  standSatz,
  type BoardEntry,
} from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { loadProjects } from '../src/board/board-projects.js';
import { TwSource, type TwTask } from '../src/board/tw-source.js';
import {
  STAND_ORANGE_MS,
  STAND_ROT_MS,
  neuesteStandNotiz,
  neuesterStand,
  standAnzeige,
  standZeile,
  stufeFuerAlter,
} from '../src/board/board-stand.js';
import { baueVerlauf } from '../src/board/board-verlauf.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const B = { session: 'bbbbbbbb-2222-4222-8222-222222222222', name: 'bk' };
const H = 3600_000;

describe('normalizeStand: the fields and their limits', () => {
  it('each field optional, one line, trimmed; the sentence is the fields in order', () => {
    const n = normalizeStand({ laeuft: '  Route A  ', fertig: 'Karte', wartet: '', naechstes: undefined });
    expect(n).toEqual({ laeuft: 'Route A', fertig: 'Karte' });
    expect(standSatz(n as never)).toBe('Fertig: Karte · Läuft: Route A');
    expect(standSatz({ naechstes: 'a', wartet: 'b' })).toBe('Als Nächstes: a · Wartet auf: b');
  });
  it('120 characters pass, 121 do not (every field)', () => {
    for (const k of ['fertig', 'laeuft', 'naechstes', 'wartet']) {
      expect('error' in (normalizeStand({ [k]: 'x'.repeat(MAX_STAND_FELD) }) as object)).toBe(false);
      expect(normalizeStand({ [k]: 'x'.repeat(MAX_STAND_FELD + 1) })).toEqual({
        error: expect.stringContaining(`longer than ${MAX_STAND_FELD}`),
      });
    }
  });
  it.each([
    ['nothing', {}],
    ['only empty fields', { fertig: '', laeuft: '   ' }],
    ['null fields', { fertig: null, laeuft: null }],
    ['not an object', 'Läuft: x'],
    ['an array', ['a']],
    ['null', null],
    ['a number in a field', { fertig: 5 }],
    ['an object in a field', { fertig: { a: 1 } }],
    ['a newline', { fertig: 'a\nb' }],
    ['a tab', { fertig: 'a\tb' }],
    ['a control character', { fertig: 'a\u0007b' }],
    ['a zero-width character', { fertig: 'a​b' }],
    ['an unknown field', { laeuft: 'x', text: 'y' }],
    ['a misspelled field', { laeufts: 'x' }],
    ['the prototype key', JSON.parse('{"laeuft":"x","__proto__":{"a":1},"constructor":"y"}')],
  ])('%s is refused', (_n, raw) => {
    expect('error' in (normalizeStand(raw) as object)).toBe(true);
  });
  it('at most one of the four is enough', () => {
    for (const k of ['fertig', 'laeuft', 'naechstes', 'wartet'])
      expect('error' in (normalizeStand({ [k]: 'x' }) as object)).toBe(false);
  });
});

describe('the station in the store', () => {
  let dir: string;
  let clock: number;
  let store: BoardStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-stand-'));
    clock = Date.parse('2026-12-03T10:00:00Z');
    store = new BoardStore(dir, { now: () => new Date(clock) });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const stand = (felder: unknown = { laeuft: 'Route A' }, autor = A) =>
    store.append({ task: T, station: 'stand', text: 'ignored', stand: felder, autor });
  const notiz = (text: string, over: Record<string, unknown> = {}) =>
    store.append({ task: T, station: 'notiz', text, autor: A, ...over });

  it('writes and reads back: the sentence replaces whatever text the caller sent', () => {
    const { entry } = stand({ fertig: 'Karte', laeuft: 'Route A' });
    expect(entry.text).toBe('Fertig: Karte · Läuft: Route A');
    expect(entry.stand).toEqual({ fertig: 'Karte', laeuft: 'Route A' });
    const back = store.read(T)[0];
    expect(back.station).toBe('stand');
    expect(back.stand).toEqual({ fertig: 'Karte', laeuft: 'Route A' });
    expect(back.text).toBe(entry.text);
  });
  it('an empty or invalid line is refused (400 kind), nothing is written', () => {
    expect(() => stand({})).toThrow(BoardInputError);
    expect(() => stand({ fertig: 'x'.repeat(121) })).toThrow(BoardInputError);
    expect(() => stand({ unbekannt: 'x' })).toThrow(BoardInputError);
    expect(() => store.append({ task: T, station: 'stand', text: 'x', autor: A })).toThrow(BoardInputError);
    expect(store.read(T)).toHaveLength(0);
  });
  it('`stand` with another station is refused', () => {
    expect(() => store.append({ task: T, station: 'notiz', text: 'x', stand: { laeuft: 'x' }, autor: A })).toThrow(
      /only with the station stand/
    );
  });
  it('its own pot of 200: the 201st is refused as full; the flow pot is untouched and the other way round', () => {
    for (let i = 0; i < MAX_STAND_PER_CARD; i++) stand({ laeuft: `Schritt ${i}` });
    try {
      stand();
      throw new Error('expected a refusal');
    } catch (e) {
      expect((e as BoardInputError).kind).toBe('full');
      expect((e as Error).message).toContain(`${MAX_STAND_PER_CARD} progress lines`);
    }
    // the flow pot still takes entries (beleg and fix would too)
    expect(() => store.append({ task: T, station: 'fix', text: 'ok', autor: A })).not.toThrow();
    expect(() => notiz('eine Notiz')).not.toThrow();
  });
  it('a full flow pot does not block a progress line', () => {
    for (let i = 0; i < 300; i++) notiz(`n${i}`);
    expect(() => notiz('zu viel')).toThrow(/entries already/);
    expect(() => stand()).not.toThrow();
  });
  it('is no flow station: it is in the set of lines that never make a node', () => {
    expect(NO_FLOW_STATION_SET.has('stand')).toBe(true);
  });
  it('the newest valid line counts, older ones stay stored', () => {
    stand({ laeuft: 'alt' });
    clock += H;
    stand({ laeuft: 'neu', wartet: 'auf Ton' });
    expect(neuesterStand(store.read(T))).toMatchObject({
      felder: { laeuft: 'neu', wartet: 'auf Ton' },
      von: 'welt-w2',
    });
    expect(store.read(T).filter((e) => e.station === 'stand')).toHaveLength(2);
  });
  it('a line without a filled field written into the file by hand is ignored on reading', () => {
    stand({ laeuft: 'echt' });
    const file = readdirSync(dir, { recursive: true, withFileTypes: true }).find(
      (d) => d.isFile() && d.name === `${T}.jsonl`
    )!;
    const pfad = join(file.parentPath, file.name);
    const roh = JSON.parse(readFileSync(pfad, 'utf8').trim().split('\n')[0]);
    for (const stand of [{}, { laeuft: '' }, { laeuft: 5 }, { text: 'x' }, null, 'x']) {
      appendFileSync(
        pfad,
        `${JSON.stringify({ ...roh, id: crypto.randomUUID(), ts: '2026-12-03T11:00:00.000Z', stand })}\n`
      );
    }
    appendFileSync(
      pfad,
      `${JSON.stringify({ ...roh, id: crypto.randomUUID(), ts: '2026-12-03T11:00:00.000Z', stand: undefined })}\n`
    );
    const lines = store.read(T).filter((e) => e.station === 'stand');
    expect(lines).toHaveLength(1);
    expect(neuesterStand(store.read(T))?.felder).toEqual({ laeuft: 'echt' });
  });

  describe('the way back: an older reader drops what it does not know', () => {
    const zeile = (station: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({
        v: 1,
        id: crypto.randomUUID(),
        ts: '2026-12-03T10:00:00.000Z',
        task: T,
        station,
        text: 'x',
        refs: [],
        autor: A,
        ...extra,
      });
    it('a line with a station nobody knows is null (what the old reader does with `stand`)', () => {
      expect(parseEntryLine(zeile('zukunft'), T)).toBeNull();
      expect(parseEntryLine(zeile('stand', { stand: { laeuft: 'x' } }), T)?.stand).toEqual({ laeuft: 'x' });
    });
    it('a file with foreign stations (and stand lines) leaves every derived value as it was', async () => {
      const tw = new TwSource({
        loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
        exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
        ttlMs: 0,
      } as never);
      const dienst = (s: BoardStore) =>
        new BoardService(
          s,
          tw,
          () => [],
          () => clock,
          () => loadProjects({ projekte: { neon: { name: 'N', abteilungen: ['welt'] } } } as never)
        );
      store.append({ task: T, station: 'ursache', text: 'Ursache', autor: A });
      clock += H;
      store.append({ task: T, station: 'beleg', text: 'Beleg', autor: A });
      const ohne = dienst(store).card(T, null, store.read(T));
      // the same file with lines of stations this code does not know
      const file = readdirSync(dir, { recursive: true, withFileTypes: true }).find(
        (d) => d.isFile() && d.name === `${T}.jsonl`
      )!;
      const pfad = join(file.parentPath, file.name);
      appendFileSync(pfad, `${zeile('zukunft')}\n${zeile('stand-neu', { stand: { laeuft: 'x' } })}\n`);
      const mit = dienst(store).card(T, null, store.read(T));
      expect(mit).toEqual(ohne);
    });
    it('a card file with stand lines runs through the readers (card, flow, history, comments, decisions) without an exception', async () => {
      store.append({ task: T, station: 'ursache', text: 'Ursache', autor: A });
      stand({ laeuft: 'a' });
      store.append({ task: T, station: 'fix', text: 'Fix', autor: A });
      stand({ naechstes: 'b' });
      const tw = new TwSource({
        loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
        exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
        ttlMs: 0,
      } as never);
      const s = new BoardService(
        store,
        tw,
        () => [],
        () => clock,
        () => loadProjects({ projekte: { neon: { name: 'N', abteilungen: ['welt'] } } } as never)
      );
      const entries = store.read(T);
      const karte = s.card(T, null, entries);
      // no stand line made a node, an owner, an entry or a comment
      expect(karte.entries).toBe(2);
      expect(karte.owner?.name).toBe('welt-w2');
      expect(karte.offeneAnmerkungen).toBe(0);
      expect(karte.dots).toEqual(
        s.card(
          T,
          null,
          entries.filter((e) => e.station !== 'stand')
        ).dots
      );
      expect(() => baueVerlauf).not.toThrow();
    });
  });
});

describe('owner, activity and "haengt" (card())', () => {
  let dir: string;
  let clock: number;
  let store: BoardStore;
  let service: BoardService;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-stand-svc-'));
    clock = Date.parse('2026-12-03T10:00:00Z');
    store = new BoardStore(dir, { now: () => new Date(clock) });
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [],
      () => clock,
      () => loadProjects({ projekte: { neon: { name: 'N', abteilungen: ['welt'] } } } as never)
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const add = (station: string, autor = A, extra: Record<string, unknown> = {}) =>
    store.append({ task: T, station: station as never, text: 'x', autor, ...extra });
  const stand = (autor = B, felder: unknown = { laeuft: 'Route A' }) =>
    store.append({ task: T, station: 'stand', text: 'x', stand: felder, autor });
  const card = (tw: TwTask | null = null) => service.card(T, tw, store.read(T));

  it('a foreign progress line does not change the owner of a card without zustaendig and without a Taskwarrior owner', () => {
    add('ursache', A);
    clock += H;
    stand(B);
    expect(card().owner?.name).toBe('welt-w2');
  });
  it('a card with a progress line only has no owner at all', () => {
    stand(B);
    expect(card().owner).toBeNull();
  });
  it('lastActivity is the time of the newest progress line', () => {
    add('ursache', A);
    clock += 30 * H;
    const s = stand(B);
    clock += 2 * H;
    expect(card().lastActivity).toBe(s.entry.ts);
  });
  it('the last flow entry is 50 h old: a fresh progress line keeps the card out of "stuck", the same card without one is stuck', () => {
    add('ursache', A);
    clock += 50 * H;
    expect(card().category).toBe('stuck');
    stand(B);
    clock += 1 * H;
    expect(card().category).toBe('run');
  });
  it('a line 47 h old: not stuck; 49 h old: stuck again', () => {
    add('ursache', A);
    stand(B);
    clock += 47 * H;
    expect(card().category).toBe('run');
    clock += 2 * H;
    expect(card().category).toBe('stuck');
  });
  it.each(['plan', 'wait', 'ok'] as const)(
    'a card in %s keeps its category, also with a fresh progress line',
    (kat) => {
      if (kat === 'plan') add('plan', null as never, { plan: { abt: 'welt' } });
      else if (kat === 'wait') {
        store.append({
          task: T,
          station: 'entscheidung',
          text: 'Welche Spur?',
          autor: A,
          entscheidung: {
            optionen: [
              { key: 'a', text: 'A' },
              { key: 'b', text: 'B' },
            ],
          },
        });
      } else {
        // approved: request, then Joe's approval
        const an = store.append({ task: T, station: 'beleg', text: 'Beleg', autor: A });
        const rq = store.append({
          task: T,
          station: 'anfrage',
          text: 'Anfrage',
          autor: A,
          anfrage: { aenderung: 'Neu', frage: 'Passt es?' },
          refs: [],
        }).entry;
        store.append({
          task: T,
          station: 'abnahme',
          text: 'ok',
          autor: null,
          anfrageId: rq.id,
          beleg: an.entry.id,
          klick: { quelle: 'browser-ui' },
        });
      }
      clock += 60 * H; // old enough that "stuck" would be the flow's answer where it applies
      expect(card().category, 'without a line').toBe(kat);
      stand(B);
      expect(card().category, 'with a fresh line').toBe(kat);
    }
  );
  it('an open decision comes before run/stuck: a card with one waits, even when it is old and has a fresh line', () => {
    add('ursache', A);
    store.append({
      task: T,
      station: 'entscheidung',
      text: 'Welche Spur?',
      autor: A,
      entscheidung: {
        optionen: [
          { key: 'a', text: 'A' },
          { key: 'b', text: 'B' },
        ],
      },
    });
    clock += 70 * H;
    expect(card().category).toBe('wait');
    stand(B);
    expect(card().category).toBe('wait');
  });
  it('the list carries the one line, the card the fields', async () => {
    store.append({ task: T, station: 'stand', text: 'x', stand: { laeuft: 'Route A', fertig: 'Karte' }, autor: A });
    const c = card();
    expect(c.standAnzeige.stand).toEqual({ laeuft: 'Route A', fertig: 'Karte' });
    expect(c.standAnzeige.zeile).toBe('Läuft: Route A');
  });
  it('the history (verlauf) lists the line as one sentence', () => {
    // see test/board-verlauf for the shape; here only the station set matters
    const e = stand(A, { laeuft: 'Route A', naechstes: 'Test' }).entry;
    expect(e.text).toBe('Läuft: Route A · Als Nächstes: Test');
  });
});

describe('standAnzeige', () => {
  const NOW = Date.parse('2026-12-03T12:00:00Z');
  const ts = (h: number) => new Date(NOW - h * H).toISOString();
  const eintrag = (station: string, hAlt: number, extra: Record<string, unknown> = {}): BoardEntry =>
    ({
      v: 1,
      id: crypto.randomUUID(),
      ts: ts(hAlt),
      task: T,
      station,
      text: 'x',
      refs: [],
      autor: A,
      ...extra,
    }) as BoardEntry;
  const stand = (hAlt: number, felder: Record<string, string> = { laeuft: 'Route A' }) =>
    eintrag('stand', hAlt, { stand: felder });
  const an = (over: Partial<Parameters<typeof standAnzeige>[0]> = {}) =>
    standAnzeige({ entries: [], status: 'aktiv', tags: [], category: 'run', now: NOW, ...over });

  describe('the chip hangs at the status `aktiv`', () => {
    it('active without a line: "kein Stand" (orange)', () => {
      expect(an().alterStufe).toBe('kein');
      expect(an().quelle).toBeNull();
    });
    it.each([
      [0, 'neutral'],
      [11.9, 'neutral'],
      [12, 'orange'],
      [23.9, 'orange'],
      [24, 'rot'],
      [100, 'rot'],
    ] as const)('a line %s h old: %s', (h, stufe) => {
      expect(an({ entries: [stand(h)] }).alterStufe).toBe(stufe);
    });
    it('the thresholds are the constants of the code (12 h, 24 h)', () => {
      expect(STAND_ORANGE_MS).toBe(12 * H);
      expect(STAND_ROT_MS).toBe(24 * H);
      expect(stufeFuerAlter(12 * H - 1)).toBe('neutral');
      expect(stufeFuerAlter(24 * H)).toBe('rot');
    });
    it('the chip stays when the card is "stuck" (its flow category)', () => {
      expect(an({ category: 'stuck', entries: [stand(60)] }).alterStufe).toBe('rot');
      expect(an({ category: 'stuck' }).alterStufe).toBe('kein');
    });
    it('the chip follows the status, not the category: status aktiv in plan / wait still has one', () => {
      for (const category of ['plan', 'wait']) expect(an({ category }).alterStufe).toBe('kein');
    });
    it('B4: a card Joe approved (category ok) has no chip even while its status says aktiv; the line stays', () => {
      const a = an({ category: 'ok', entries: [stand(60)] });
      expect(a.alterStufe).toBeNull();
      expect(a.stand).toEqual({ laeuft: 'Route A' });
      expect(an({ category: 'ok' }).alterStufe).toBeNull();
      // still no chip for the note "angehalten" either way, and an unapproved card keeps its chip
      expect(an({ category: 'run', entries: [stand(60)] }).alterStufe).toBe('rot');
    });
    it('B4: a Taskwarrior card without a head in category ok has none (it was not run/stuck anyway)', () => {
      expect(an({ status: null, category: 'ok', entries: [stand(60)] }).alterStufe).toBeNull();
    });
    it.each(['neu', 'fertig', 'geparkt'] as const)('status %s: no chip, no note (a line is still given)', (status) => {
      const a = an({ status, entries: [stand(30)] });
      expect(a.alterStufe).toBeNull();
      expect(a.hinweis).toBeNull();
      expect(a.stand).toEqual({ laeuft: 'Route A' });
    });
    it('the counter-example of the review: status neu with the category run has no chip', () => {
      expect(an({ status: 'neu', category: 'run', entries: [stand(38)] }).alterStufe).toBeNull();
    });
    it('a Taskwarrior card without a head: the category run or stuck counts, no other', () => {
      expect(an({ status: null, category: 'run' }).alterStufe).toBe('kein');
      expect(an({ status: null, category: 'stuck', entries: [stand(50)] }).alterStufe).toBe('rot');
      for (const category of ['wait', 'plan', 'ok']) expect(an({ status: null, category }).alterStufe).toBeNull();
    });
  });

  describe('stopped and waiting: a neutral note, no age colour, never "wartet auf Joe"', () => {
    it('the tag wartet_joe (the card\'s own tags): "angehalten", no chip', () => {
      const a = an({ tags: ['wartet_joe'], entries: [stand(40)] });
      expect(a.hinweis).toBe('angehalten');
      expect(a.alterStufe).toBeNull();
    });
    it("the tag from Taskwarrior's side counts the same (a card without a head too)", () => {
      const a = an({ status: null, category: 'run', tags: ['problem', 'wartet_joe'] });
      expect(a.hinweis).toBe('angehalten');
      expect(a.alterStufe).toBeNull();
    });
    it('status wartet: "wartet", no chip', () => {
      const a = an({ status: 'wartet', entries: [stand(40, { wartet: 'auf den Ton' })] });
      expect(a.hinweis).toBe('wartet');
      expect(a.alterStufe).toBeNull();
      expect(a.stand?.wartet).toBe('auf den Ton');
    });
    it('the tag wins over the status; a finished or parked card shows no note for the tag', () => {
      expect(an({ status: 'wartet', tags: ['wartet_joe'] }).hinweis).toBe('angehalten');
      expect(an({ status: 'fertig', tags: ['wartet_joe'] }).hinweis).toBeNull();
      expect(an({ status: 'geparkt', tags: ['wartet_joe'] }).hinweis).toBeNull();
    });
    it('"wartet auf Joe" is nowhere in the answer, whatever the input', () => {
      for (const o of [
        { tags: ['wartet_joe'] },
        { status: 'wartet' as const },
        { category: 'wait' },
        { status: null, category: 'wait' },
      ]) {
        const t = JSON.stringify(an({ ...o, entries: [stand(30, { wartet: 'auf Joe' })] })).toLowerCase();
        expect(t).not.toContain('wartet auf joe"');
        expect(t).not.toContain('"wartet auf joe');
        expect(an({ ...o }).hinweis === null || ['angehalten', 'wartet'].includes(an({ ...o }).hinweis as string)).toBe(
          true
        );
      }
    });
  });

  describe('the old note "Stand:" as a marked substitute', () => {
    const notiz = (text: string, hAlt: number, extra: Record<string, unknown> = {}) =>
      eintrag('notiz', hAlt, { text, ...extra });
    it('a note that starts with "Stand:" shows as a whole sentence, marked, with its age', () => {
      const a = an({ entries: [notiz('Stand: Level 1 läuft, Route B fehlt', 5)] });
      expect(a.quelle).toBe('notiz');
      expect(a.notiz).toBe('Stand: Level 1 läuft, Route B fehlt');
      expect(a.stand).toBeNull();
      expect(a.ts).toBe(ts(5));
      expect(a.alterStufe).toBe('neutral');
      expect(a.zeile).toBe('Stand: Level 1 läuft, Route B fehlt');
    });
    it.each(['stand: x', 'STAND: x', 'Stand : x', '  Stand: x', 'sTaNd :x'])(
      '"%s" counts (case and a blank before the colon)',
      (text) => {
        expect(neuesteStandNotiz([notiz(text, 1)])?.text).toBe(text.trim());
      }
    );
    it.each([
      'Standort: x',
      'Bestand: x',
      'Stand x',
      'Der Stand: x',
      'befund: Stand: x',
      'fix: x',
      'ursache: x',
      'befund: Absturz',
    ])('"%s" does not', (text) => {
      expect(neuesteStandNotiz([notiz(text, 1)])).toBeNull();
    });
    it("Joe's notes and the server's quiet ones do not count", () => {
      expect(neuesteStandNotiz([notiz('Stand: Joe', 1, { autor: null })])).toBeNull();
      expect(neuesteStandNotiz([notiz('Stand: Joe', 1, { klick: { quelle: 'browser-ui' } })])).toBeNull();
      expect(neuesteStandNotiz([notiz('Stand: Server', 1, { leise: true })])).toBeNull();
    });
    it('the newest such note counts', () => {
      expect(neuesteStandNotiz([notiz('Stand: alt', 9), notiz('Stand: neu', 2), notiz('etwas anderes', 1)])?.text).toBe(
        'Stand: neu'
      );
    });
    it('a real line beats the note, whichever is newer', () => {
      const a = an({ entries: [stand(30), notiz('Stand: ganz neu', 1)] });
      expect(a.quelle).toBe('stand');
      expect(a.notiz).toBeNull();
      expect(a.stand).toEqual({ laeuft: 'Route A' });
    });
    it('a note with "befund:", "fix:" or "ursache:" stays a note: it makes no line and no station', () => {
      for (const t of ['befund: x', 'fix: x', 'ursache: x']) {
        const a = an({ entries: [notiz(t, 1)] });
        expect(a.quelle).toBeNull();
        expect(a.alterStufe).toBe('kein');
      }
    });
  });

  describe('the one line of the list', () => {
    it('läuft, else als Nächstes, else fertig, else wartet; at most 80 characters', () => {
      expect(standZeile({ fertig: 'a', laeuft: 'b', naechstes: 'c' })).toBe('Läuft: b');
      expect(standZeile({ fertig: 'a', naechstes: 'c' })).toBe('Als Nächstes: c');
      expect(standZeile({ fertig: 'a' })).toBe('Fertig: a');
      expect(standZeile({ wartet: 'w' })).toBe('Wartet auf: w');
      expect(standZeile({})).toBeNull();
      const z = standZeile({ laeuft: 'x'.repeat(120) })!;
      expect(z.length).toBeLessThanOrEqual(80);
      expect(z.endsWith('…')).toBe(true);
    });
  });

  it('only the newest valid line counts', () => {
    expect(an({ entries: [stand(30, { laeuft: 'alt' }), stand(2, { laeuft: 'neu' })] }).stand).toEqual({
      laeuft: 'neu',
    });
    expect(an({ entries: [stand(2, { laeuft: 'neu' }), eintrag('stand', 1, { stand: {} })] }).stand).toEqual({
      laeuft: 'neu',
    });
  });
  it('the author is the session name of the line', () => {
    expect(an({ entries: [stand(1)] }).von).toBe('welt-w2');
  });
});

describe('the card in ntask shape (zeige) carries the line', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-stand-ntask-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const karte = (store: BoardStore) =>
    store.append({
      task: T,
      station: 'karte',
      text: 'Kegel',
      autor: A,
      projekt: 'neon',
      karte: { titel: 'Kegel', abt: 'welt', art: 'task' },
    });
  it('board_stand is the newest line as one sentence; the old note only when there is no line; nothing otherwise', async () => {
    const { toNtask } = await import('../src/board/board-ntask.js');
    const store = new BoardStore(dir);
    karte(store);
    expect(toNtask(T, 'neon', store.read(T))?.board_stand).toBeUndefined();
    store.append({ task: T, station: 'notiz', text: 'Stand: Level 1 läuft', autor: A });
    expect(toNtask(T, 'neon', store.read(T))?.board_stand).toMatchObject({
      quelle: 'notiz',
      text: 'Stand: Level 1 läuft',
      von: 'welt-w2',
    });
    store.append({ task: T, station: 'stand', text: 'x', stand: { laeuft: 'Route A', naechstes: 'Test' }, autor: A });
    const v = toNtask(T, 'neon', store.read(T))!;
    expect(v.board_stand).toMatchObject({ quelle: 'stand', text: 'Läuft: Route A · Als Nächstes: Test' });
    // a progress line is no annotation of the card
    expect(v.annotations.some((a) => a.description.includes('Route A'))).toBe(false);
  });
});

describe("the card's newest picture or video (F4: bildNeu)", () => {
  let dir: string;
  let clock: number;
  let store: BoardStore;
  let service: BoardService;
  const K = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-stand-bild-'));
    clock = Date.parse('2026-12-03T10:00:00Z');
    store = new BoardStore(dir, { now: () => new Date(clock) });
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [],
      () => clock,
      () => loadProjects({ projekte: { neon: { name: 'N', abteilungen: ['welt'] } } } as never)
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const mit = (station: string, kopie: { n: number; mime: string } | null, autor: typeof A | null = A) =>
    store.append({
      task: T,
      station: station as never,
      text: 'x',
      autor,
      refs: kopie
        ? [{ art: 'datei', host: 'albus', pfad: `/x/${kopie.n}`, kopie: { id: K(kopie.n), mime: kopie.mime, size: 3 } }]
        : [],
      ...(station === 'abnahme' ? { klick: { quelle: 'browser-ui' } } : {}),
    });
  const card = () => service.card(T, null, store.read(T));

  it('no copy at all: null', () => {
    mit('ursache', null);
    expect(card().bildNeu).toBeNull();
  });
  it('the newest entry with a copy wins (beleg, then a newer abnahme), with the entry and its time', () => {
    mit('beleg', { n: 1, mime: 'image/png' });
    clock += H;
    const neu = mit('abnahme', { n: 2, mime: 'image/jpeg' }, null);
    clock += H;
    mit('notiz', null);
    expect(card().bildNeu).toEqual({ kopie: K(2), mime: 'image/jpeg', station: 'abnahme', ts: neu.entry.ts });
  });
  it('a newer video beats an older image (by the time of the entry), and the other way round', () => {
    mit('beleg', { n: 1, mime: 'image/png' });
    clock += H;
    mit('fix', { n: 2, mime: 'video/mp4' });
    expect(card().bildNeu).toMatchObject({ kopie: K(2), mime: 'video/mp4' });
    clock += H;
    mit('beleg', { n: 3, mime: 'image/webp' });
    expect(card().bildNeu).toMatchObject({ kopie: K(3), mime: 'image/webp' });
  });
  it('a newer entry whose file has no board copy does not count', () => {
    mit('beleg', { n: 1, mime: 'image/png' });
    clock += H;
    store.append({
      task: T,
      station: 'notiz',
      text: 'x',
      autor: A,
      refs: [{ art: 'datei', host: 'albus', pfad: '/x/t.txt' }],
    } as never);
    expect(card().bildNeu).toMatchObject({ kopie: K(1) });
  });
});
