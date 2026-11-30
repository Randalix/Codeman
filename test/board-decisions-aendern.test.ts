/**
 * @fileoverview Joe changes an answer (`aendert`): the chain rule (antwortKette, deriveDecisions) and
 * "somebody acted after the answer" (gehandeltNach). One chain implementation; stale or missing
 * `aendert` lines are ignored; the old answers stay as `frueher`.
 */
import { describe, expect, it } from 'vitest';
import type { BoardEntry } from '../src/board/board-store.js';
import { antwortKette, deriveDecisions, gehandeltNach, openDecisions } from '../src/board/board-decisions.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
let n = 0;
const at = (m: number) => new Date(Date.UTC(2026, 10, 30, 10, m)).toISOString();
const e = (station: string, m: number, extra: Partial<BoardEntry> = {}): BoardEntry =>
  ({
    v: 1,
    id: `e${++n}`,
    ts: at(m),
    task: T,
    station,
    text: `${station} ${n}`,
    refs: [],
    autor: A,
    ...extra,
  }) as BoardEntry;
const frage = (m = 0) =>
  e('entscheidung', m, {
    entscheidung: {
      optionen: [
        { key: 'a', text: 'A' },
        { key: 'b', text: 'B' },
      ],
    },
  } as never);
const antwort = (q: BoardEntry, m: number, option: string, aendert?: string, extra: Partial<BoardEntry> = {}) =>
  e('entschieden', m, {
    ref: q.id,
    autor: null,
    wahl: { option, text: option.toUpperCase() },
    klick: { quelle: 'browser-ui' },
    ...(aendert ? { aendert } : {}),
    ...extra,
  });

describe('antwortKette / deriveDecisions', () => {
  it('a first answer and two changes: the newest is valid, `frueher` holds the older ones, oldest first', () => {
    const q = frage();
    const a1 = antwort(q, 1, 'a');
    const a2 = antwort(q, 2, 'b', a1.id);
    const a3 = antwort(q, 3, 'a', a2.id);
    const [d] = deriveDecisions([q, a1, a2, a3]);
    expect(d.antwort).toMatchObject({ id: a3.id, option: 'a', ts: a3.ts, quelle: 'browser-ui' });
    expect(d.antwort!.frueher.map((x) => [x.option, x.ts])).toEqual([
      ['a', a1.ts],
      ['b', a2.ts],
    ]);
    expect(openDecisions([d])).toEqual([]);
    const k = antwortKette([q, a1, a2, a3]);
    expect([...k.keys()]).toEqual([a1.id, a2.id, a3.id]);
    expect(k.get(a1.id)).toEqual({ frage: q.id, gueltig: a3.id, ersetztDurch: a2.id });
    expect(k.get(a2.id)).toEqual({ frage: q.id, gueltig: a3.id, ersetztDurch: a3.id });
    expect(k.get(a3.id)).toEqual({ frage: q.id, gueltig: a3.id });
  });

  it('an unanswered question has no chain; frueher is empty after one answer', () => {
    const q = frage();
    expect(antwortKette([q]).size).toBe(0);
    const a1 = antwort(q, 1, 'a');
    expect(deriveDecisions([q, a1])[0].antwort).toMatchObject({ id: a1.id, frueher: [] });
  });

  it('a line with a stale or missing aendert is ignored; a change of nothing is ignored', () => {
    const q = frage();
    const a1 = antwort(q, 1, 'a');
    const a2 = antwort(q, 2, 'b', a1.id);
    const ohne = antwort(q, 3, 'a'); // answered already, no aendert
    const veraltet = antwort(q, 4, 'a', a1.id); // names the replaced line
    const ins = antwort(q, 5, 'a', 'nirgends');
    const [d] = deriveDecisions([q, a1, a2, ohne, veraltet, ins]);
    expect(d.antwort).toMatchObject({ id: a2.id, option: 'b' });
    expect(d.antwort!.frueher).toHaveLength(1);
    expect(antwortKette([q, a1, a2, ohne, veraltet, ins]).has(ohne.id)).toBe(false);
    const q2 = frage(10);
    const nichts = antwort(q2, 11, 'a', a1.id);
    expect(deriveDecisions([q2, nichts])[0].antwort).toBeNull();
  });

  it('chains of two questions stay apart; a withdrawn question takes no answer', () => {
    const q1 = frage();
    const q2 = frage(1);
    const a1 = antwort(q1, 2, 'a');
    const b1 = antwort(q2, 3, 'b');
    const a2 = antwort(q1, 4, 'b', a1.id);
    const k = antwortKette([q1, q2, a1, b1, a2]);
    expect(k.get(b1.id)).toEqual({ frage: q2.id, gueltig: b1.id });
    expect(k.get(a1.id)?.gueltig).toBe(a2.id);
    const q3 = frage(5);
    const weg = e('zurueckgezogen', 6, { ref: q3.id, text: 'nicht mehr' });
    const spaet = antwort(q3, 7, 'a');
    const [d] = deriveDecisions([q3, weg, spaet]);
    expect(d.antwort).toBeNull();
    expect(d.zurueckgezogen).toBeDefined();
  });
});

describe('gehandeltNach', () => {
  const q = frage();
  const a1 = antwort(q, 5, 'a');
  const fix = e('fix', 10, { text: 'Himmel gefärbt' });

  it('names the newest agent action after the answer; the answer line itself does not count', () => {
    const spaeter = e('beleg', 20, { text: 'x'.repeat(200) });
    const g = gehandeltNach([q, a1, fix, spaeter], a1.ts)!;
    expect(g).toMatchObject({ station: 'beleg', autor: 'welt-w2', ts: spaeter.ts });
    expect(g.text.length).toBeLessThanOrEqual(80);
    expect(gehandeltNach([q, a1], a1.ts)).toBeNull();
    // Before the answer: nothing.
    expect(gehandeltNach([e('fix', 1), q, a1], a1.ts)).toBeNull();
  });

  it("comments, answers, done, delivery records, Joe titles, quiet notes and Joe's own lines do not count", () => {
    const lines = [
      e('kommentar', 10),
      e('antwort', 11),
      e('erledigt', 12),
      e('zugestellt', 13),
      e('gesehen', 14),
      e('joetitel', 15),
      e('notiz', 16, { leise: true }),
      e('abnahme', 17, { autor: null, klick: { quelle: 'browser-ui' } as never }),
      antwort(q, 18, 'b', a1.id),
    ];
    expect(gehandeltNach([q, a1, ...lines], a1.ts)).toBeNull();
    // A loud note by an agent does count.
    expect(gehandeltNach([q, a1, ...lines, e('notiz', 19)], a1.ts)).toMatchObject({ station: 'notiz' });
  });
});
