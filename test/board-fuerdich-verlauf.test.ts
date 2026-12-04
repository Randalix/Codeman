/**
 * @fileoverview The pure core of the "Verlauf" in "Für dich" (board-fuerdich-verlauf.ts): which rows come from a card's protocol (a decision
 * with an answer, a replaced answer, withdrawn before / after the answer, open; a request with a click, with a reason, without a click,
 * replaced; the verdicts of one request as ONE row, its kind by value), deleted cards, an API click (K3), the order, the filter, the search
 * and the cursor (K2: equal times, no doubles, no gaps).
 */
import { describe, expect, it } from 'vitest';
import type { BoardEntry } from '../src/board/board-store.js';
import {
  cursorVon,
  filtereVerlauf,
  leseCursor,
  seiteVerlauf,
  vergleicheVerlauf,
  verlaufZeilen,
  type VerlaufZeile,
} from '../src/board/board-fuerdich-verlauf.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const AGENT = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const at = (m: number, s = 0) => new Date(Date.UTC(2026, 10, 30, 10, m, s)).toISOString();
const e = (station: string, m: number, extra: Partial<BoardEntry> = {}): BoardEntry =>
  ({
    v: 1,
    id: uuid(),
    ts: at(m),
    task: T,
    station,
    text: `${station} ${n}`,
    refs: [],
    autor: AGENT,
    ...extra,
  }) as BoardEntry;
const frage = (m: number, extra: Record<string, unknown> = {}, text = 'Welche Farbe?') =>
  e('entscheidung', m, {
    text,
    entscheidung: {
      titel: 'Farbe',
      worum: 'Der Himmel',
      empfehlung: 'a',
      optionen: [
        { key: 'a', text: 'Blau' },
        { key: 'b', text: 'Rot' },
      ],
      ...extra,
    },
  } as never);
const antwort = (q: BoardEntry, m: number, option: string | undefined, extra: Partial<BoardEntry> = {}) =>
  e('entschieden', m, {
    ref: q.id,
    autor: null,
    wahl: option ? { option, text: option === 'a' ? 'Blau' : 'Rot' } : { text: 'Grün, bitte' },
    klick: { quelle: 'browser-ui' },
    ...extra,
  } as never);
const karte = (entries: BoardEntry[], over: Record<string, unknown> = {}) =>
  verlaufZeilen({ task: T, projekt: 'neon', titel: 'Karte 1', abt: 'welt', entries, ...over });
const anfrage = (m: number, extra: Record<string, unknown> = {}) =>
  e('anfrage', m, {
    anfrage: {
      aenderung: 'Die Brücke ist neu',
      frage: 'Passt die Brücke?',
      pruefpunkte: [
        { id: 'p1', text: 'Sie hält' },
        { id: 'p2', text: 'Sie sieht gut aus' },
      ],
      ...extra,
    },
  } as never);
const klick = (st: 'abnahme' | 'nachbessern', a: BoardEntry, m: number, extra: Partial<BoardEntry> = {}) =>
  e(st, m, { autor: null, anfrageId: a.id, klick: { quelle: 'browser-ui' }, ...extra } as never);
const urteil = (
  a: BoardEntry,
  m: number,
  punkt: string,
  wert: string,
  text?: string,
  extra: Partial<BoardEntry> = {}
) =>
  e('urteil', m, {
    autor: null,
    ref: a.id,
    urteil: { punkt, wert, ...(text ? { text } : {}) },
    klick: { quelle: 'browser-ui' },
    ...extra,
  } as never);

describe('decisions', () => {
  it("an answered decision is a row: when, card, question, all options, the recommendation, Joe's choice", () => {
    const q = frage(0);
    const a = antwort(q, 5, 'b');
    const [z] = karte([q, a]);
    expect(z).toMatchObject({
      id: a.id,
      art: 'entscheidung',
      ts: a.ts,
      frageTs: q.ts,
      task: T,
      projekt: 'neon',
      kartenTitel: 'Karte 1',
      abt: 'welt',
      geloescht: false,
      frage: 'Welche Farbe?',
      titel: 'Farbe',
      worum: 'Der Himmel',
      empfehlung: 'a',
      optionen: [
        { key: 'a', text: 'Blau' },
        { key: 'b', text: 'Rot' },
      ],
      wahl: { option: 'b', text: 'Rot', ueberApi: false },
    });
    expect(z.frueher).toBeUndefined();
    expect(z.zurueckgezogen).toBeUndefined();
  });

  it('his own words ("Anderes") have no option', () => {
    const q = frage(0);
    const [z] = karte([q, antwort(q, 1, undefined)]);
    expect(z.wahl).toEqual({ text: 'Grün, bitte', ueberApi: false });
  });

  it('an open question is no row', () => {
    expect(karte([frage(0)])).toEqual([]);
  });

  it('a replaced answer: ONE row with the valid answer; the earlier ones "früher … abgelöst durch …", each with its successor', () => {
    const q = frage(0);
    const a1 = antwort(q, 1, 'a');
    const a2 = antwort(q, 2, 'b', { aendert: a1.id });
    const a3 = antwort(q, 3, undefined, { aendert: a2.id });
    const rows = karte([q, a1, a2, a3]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: a3.id, ts: a3.ts, wahl: { text: 'Grün, bitte' } });
    expect(rows[0].frueher).toEqual([
      {
        text: 'Blau',
        option: 'a',
        ts: a1.ts,
        ueberApi: false,
        abgeloestDurch: { text: 'Rot', option: 'b', ts: a2.ts },
      },
      { text: 'Rot', option: 'b', ts: a2.ts, ueberApi: false, abgeloestDurch: { text: 'Grün, bitte', ts: a3.ts } },
    ]);
  });

  it('withdrawn WITHOUT an answer: no row (V1)', () => {
    const q = frage(0);
    expect(karte([q, e('zurueckgezogen', 1, { ref: q.id, text: 'doch nicht' })])).toEqual([]);
    // an answer line after the withdrawal is not in the chain: still no row
    const q2 = frage(0);
    expect(karte([q2, e('zurueckgezogen', 1, { ref: q2.id }), antwort(q2, 2, 'a')])).toEqual([]);
  });

  it('answered and withdrawn AFTER: a row with the note "zurückgezogen" (time, reason), sorted by the answer time', () => {
    const q = frage(0);
    const a = antwort(q, 5, 'a');
    const w = e('zurueckgezogen', 9, { ref: q.id, text: 'Frage war falsch gestellt' });
    const [z] = karte([q, a, w]);
    expect(z.ts).toBe(a.ts);
    expect(z.zurueckgezogen).toEqual({ grund: 'Frage war falsch gestellt', ts: w.ts });
    expect(z.wahl?.option).toBe('a');
  });

  it('a withdrawal that stands before the answer in the file but belongs to ANOTHER question does not mark this row', () => {
    const q1 = frage(0);
    const q2 = frage(1);
    const rows = karte([q1, q2, e('zurueckgezogen', 2, { ref: q1.id }), antwort(q2, 3, 'a')]);
    expect(rows).toHaveLength(1);
    expect(rows[0].zurueckgezogen).toBeUndefined();
  });

  it('the pictures: parts and the copies of the question, nothing else (commit references are not pictures)', () => {
    const kopie = { id: 'c1', mime: 'image/png', size: 3, sha256: 'x'.repeat(64) };
    const q = frage(0, { teile: [{ name: 'Links', zustand: 'offen', bild: 'c1' }] }, 'Welche?');
    q.refs = [
      { art: 'datei', host: 'huff', pfad: '/x/a.png', kopie } as never,
      { art: 'commit', sha: 'a'.repeat(40) } as never,
    ];
    const [z] = karte([q, antwort(q, 1, 'a')]);
    expect(z.bilder.teile).toEqual([{ name: 'Links', zustand: 'offen', bild: 'c1' }]);
    expect(z.bilder.refs).toHaveLength(1);
    expect(z.bilder.refs[0].kopie?.id).toBe('c1');
  });
});

describe('requests, send-backs and verdicts', () => {
  it('a request with the click "abnahme": a row of kind abnahme with the question, what changes, the time of the click', () => {
    const a = anfrage(0);
    const k = klick('abnahme', a, 4);
    const [z] = karte([a, k]);
    expect(z).toMatchObject({
      id: k.id,
      art: 'abnahme',
      ts: k.ts,
      frageTs: a.ts,
      frage: 'Passt die Brücke?',
      aenderung: 'Die Brücke ist neu',
    });
    expect(z.grund).toBeUndefined();
    expect(z.urteile).toBeUndefined();
  });

  it('"nachbessern" carries Joe\'s reason (the click\'s text)', () => {
    const a = anfrage(0);
    const [z] = karte([a, klick('nachbessern', a, 4, { text: '  Die Kurve ist zu eng  ' })]);
    expect(z).toMatchObject({ art: 'nachbessern', grund: 'Die Kurve ist zu eng' });
  });

  it('a request without a click is no row, also when a newer request took its place', () => {
    const a1 = anfrage(0);
    const a2 = anfrage(2);
    expect(karte([a1])).toEqual([]);
    expect(karte([a1, a2])).toEqual([]);
    const rows = karte([a1, a2, klick('abnahme', a2, 5)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].frageTs).toBe(a2.ts);
  });

  it('a click that names no request of the card is no row', () => {
    const a = anfrage(0);
    expect(karte([klick('abnahme', { ...a, id: uuid() } as BoardEntry, 3)])).toEqual([]);
  });

  it('two clicks on one request: the newest one is the row', () => {
    const a = anfrage(0);
    const k1 = klick('nachbessern', a, 3, { text: 'erst nein' });
    const k2 = klick('abnahme', a, 6);
    const rows = karte([a, k1, k2]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: k2.id, art: 'abnahme' });
  });

  it("verdicts: ONE row per request with all points (the newest per point), the point's text from the request, in point order", () => {
    const a = anfrage(0);
    const rows = karte([a, urteil(a, 2, 'p2', 'offen'), urteil(a, 3, 'p1', 'ok', 'läuft'), urteil(a, 4, 'p2', 'ok')]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ art: 'abnahme', urteile: true, ts: at(4), frage: 'Passt die Brücke?' });
    expect(rows[0].pruefpunkte).toEqual([
      { id: 'p1', text: 'Sie hält', wert: 'ok', urteilText: 'läuft' },
      { id: 'p2', text: 'Sie sieht gut aus', wert: 'ok' },
    ]);
  });

  it('the kind of a verdict row: "nachbessern" as soon as one verdict says so, else "abnahme" (also with open points)', () => {
    const a = anfrage(0);
    expect(karte([a, urteil(a, 1, 'p1', 'ok'), urteil(a, 2, 'p2', 'nachbessern', 'zu dunkel')])[0].art).toBe(
      'nachbessern'
    );
    expect(karte([a, urteil(a, 1, 'p1', 'ok'), urteil(a, 2, 'p2', 'offen')])[0].art).toBe('abnahme');
    // the newest verdict per point decides: nachbessern, then ok
    expect(karte([a, urteil(a, 1, 'p1', 'nachbessern'), urteil(a, 2, 'p1', 'ok')])[0].art).toBe('abnahme');
  });

  it('a verdict for a request the card does not have is no row; the click and the verdicts of one request are two rows', () => {
    const a = anfrage(0);
    expect(karte([urteil({ ...a, id: uuid() } as BoardEntry, 1, 'p1', 'ok')])).toEqual([]);
    const rows = karte([a, urteil(a, 1, 'p1', 'ok'), klick('abnahme', a, 5)]);
    expect(rows.map((r) => [r.art, !!r.urteile])).toEqual(
      expect.arrayContaining([
        ['abnahme', false],
        ['abnahme', true],
      ])
    );
    expect(rows).toHaveLength(2);
  });
});

describe('deleted cards and clicks over the API', () => {
  it('a deleted card still gives its rows, marked `geloescht` (F1)', () => {
    const q = frage(0);
    const a = anfrage(1);
    const rows = karte([q, antwort(q, 2, 'a'), a, klick('abnahme', a, 3), e('geloescht', 9, { text: 'weg' })]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.geloescht === true)).toBe(true);
    expect(karte([q, antwort(q, 2, 'a')])[0].geloescht).toBe(false);
  });

  it("K3: an answer over the API is a row marked `ueberApi`, the choice carries the mark (the page must not show it as Joe's own)", () => {
    const q = frage(0);
    const [z] = karte([q, antwort(q, 1, 'a', { klick: { quelle: 'api' } } as never)]);
    expect(z.ueberApi).toBe(true);
    expect(z.wahl).toMatchObject({ option: 'a', ueberApi: true });
    const q2 = frage(0);
    expect(karte([q2, antwort(q2, 1, 'a', { klick: undefined })])[0].wahl?.ueberApi).toBe(false); // an old line without an origin: Joe's
  });

  it('an earlier answer over the API keeps its mark in "früher"', () => {
    const q = frage(0);
    const a1 = antwort(q, 1, 'a', { klick: { quelle: 'api' } } as never);
    const a2 = antwort(q, 2, 'b', { aendert: a1.id });
    expect(karte([q, a1, a2])[0].frueher?.[0].ueberApi).toBe(true);
  });

  it('a click or verdict over the API marks the row, and it counts in its kind like any other', () => {
    const a = anfrage(0);
    const rows = karte([
      a,
      klick('nachbessern', a, 2, { klick: { quelle: 'api' } } as never),
      urteil(a, 3, 'p1', 'ok', undefined, { klick: { quelle: 'api' } } as never),
    ]);
    expect(rows.every((r) => r.ueberApi === true)).toBe(true);
    expect(rows.map((r) => r.art).sort()).toEqual(['abnahme', 'nachbessern']);
  });
});

describe('order, filter, search, cursor', () => {
  const zeile = (id: string, ts: string, over: Partial<VerlaufZeile> = {}): VerlaufZeile => ({
    id,
    ts,
    art: 'entscheidung',
    task: T,
    projekt: 'neon',
    kartenTitel: 'Karte',
    abt: 'welt',
    geloescht: false,
    frage: 'Frage',
    bilder: { refs: [] },
    ...over,
  });
  const ids = (l: VerlaufZeile[]) => l.map((z) => z.id);

  it('newest first by the answer time, the same time by id (larger first): a total order', () => {
    const l = [
      zeile('00000000-0000-4000-8000-00000000000a', at(1)),
      zeile('00000000-0000-4000-8000-00000000000c', at(2)),
      zeile('00000000-0000-4000-8000-00000000000b', at(2)),
    ];
    expect(ids([...l].sort(vergleicheVerlauf))).toEqual([
      '00000000-0000-4000-8000-00000000000c',
      '00000000-0000-4000-8000-00000000000b',
      '00000000-0000-4000-8000-00000000000a',
    ]);
  });

  it('sorted by the ANSWER time, not the time of the question (V2)', () => {
    const q1 = frage(0);
    const q2 = frage(1);
    const rows = karte([q1, q2, antwort(q2, 2, 'a'), antwort(q1, 5, 'a')]).sort(vergleicheVerlauf);
    expect(rows.map((r) => r.frageTs)).toEqual([q1.ts, q2.ts]);
  });

  it('the filter: kind (several), department, search without case in question, title, background, options, choice, reason, card title', () => {
    const l = [
      zeile('a', at(1), { frage: 'Brücke oder Tunnel?', abt: 'welt' }),
      zeile('b', at(2), { art: 'abnahme', abt: 'gameplay', aenderung: 'Neue Steuerung' }),
      zeile('c', at(3), { art: 'nachbessern', abt: 'welt', grund: 'Zu LAUT' }),
      zeile('d', at(4), {
        optionen: [{ key: 'a', text: 'Mit Nebel' }],
        wahl: { text: 'Mit Nebel', ueberApi: false },
        kartenTitel: 'Hafen',
      }),
    ];
    expect(ids(filtereVerlauf(l, {}))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(filtereVerlauf(l, { art: ['abnahme', 'nachbessern'] }))).toEqual(['b', 'c']);
    expect(ids(filtereVerlauf(l, { abt: 'welt' }))).toEqual(['a', 'c', 'd']);
    expect(ids(filtereVerlauf(l, { q: 'tunnel' }))).toEqual(['a']);
    expect(ids(filtereVerlauf(l, { q: 'steuerung' }))).toEqual(['b']);
    expect(ids(filtereVerlauf(l, { q: 'zu laut' }))).toEqual(['c']);
    expect(ids(filtereVerlauf(l, { q: 'NEBEL' }))).toEqual(['d']);
    expect(ids(filtereVerlauf(l, { q: 'hafen' }))).toEqual(['d']);
    expect(ids(filtereVerlauf(l, { q: '  ' }))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(filtereVerlauf(l, { q: 'brücke', abt: 'gameplay' }))).toEqual([]);
  });

  it('the search finds verdict texts too', () => {
    const a = anfrage(0);
    const [z] = karte([a, urteil(a, 1, 'p1', 'nachbessern', 'Kante flackert')]);
    expect(filtereVerlauf([z], { q: 'kante' })).toHaveLength(1);
    expect(filtereVerlauf([z], { q: 'sie hält' })).toHaveLength(1);
  });

  it('K2 the cursor is `<ISO time>|<uuid>` and nothing else', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(leseCursor(`2026-11-30T10:00:00.000Z|${id}`)).toEqual({ ts: '2026-11-30T10:00:00.000Z', id });
    expect(leseCursor(`2026-11-30T10:00:00Z|${id}`)).toBeTruthy();
    for (const bad of [
      '',
      'x',
      `2026-11-30|${id}`,
      `2026-11-30T10:00:00.000Z|nicht-eine-uuid`,
      `2026-11-30T10:00:00.000Z|${id}|mehr`,
      `2026-13-45T10:00:00.000Z|${id}`,
      `2026-11-30T10:00:00.000Z|ABCDEF01-0000-4000-8000-000000000001`,
      `${'x'.repeat(100)}`,
      ` 2026-11-30T10:00:00.000Z|${id}`,
      null,
      42,
      ['a'],
    ])
      expect(leseCursor(bad as never), String(bad)).toBeNull();
  });

  it('paging over rows with the SAME time: no doubles, no gaps, `weiter` null at the end', () => {
    const l: VerlaufZeile[] = [];
    for (let i = 1; i <= 7; i++) l.push(zeile(`00000000-0000-4000-8000-00000000000${i}`, i <= 5 ? at(1) : at(2)));
    const sortiert = [...l].sort(vergleicheVerlauf);
    const gesehen: string[] = [];
    let vor: { ts: string; id: string } | null = null;
    for (let seite = 0; seite < 10; seite++) {
      const s = seiteVerlauf(sortiert, vor, 3);
      gesehen.push(...ids(s.zeilen));
      if (!s.weiter) break;
      vor = leseCursor(s.weiter);
      expect(vor).toBeTruthy();
    }
    expect(gesehen).toEqual(ids(sortiert));
    expect(new Set(gesehen).size).toBe(7);
    expect(seiteVerlauf(sortiert, null, 7).weiter).toBeNull();
    expect(seiteVerlauf(sortiert, null, 6).weiter).toBe(cursorVon(sortiert[5]));
  });

  it('a cursor behind the last row gives an empty page; one for a row that is gone still pages by position in the order', () => {
    const l = [
      zeile('00000000-0000-4000-8000-000000000001', at(1)),
      zeile('00000000-0000-4000-8000-000000000003', at(3)),
    ].sort(vergleicheVerlauf);
    expect(seiteVerlauf(l, { ts: at(0), id: '00000000-0000-4000-8000-000000000009' }, 5).zeilen).toEqual([]);
    expect(ids(seiteVerlauf(l, { ts: at(2), id: '00000000-0000-4000-8000-000000000002' }, 5).zeilen)).toEqual([
      '00000000-0000-4000-8000-000000000001',
    ]);
  });
});
