/**
 * @fileoverview Paket S2, the units: `ruhtKarte` (day time only, 4 h, 8-22 h of the wall clock in the zone, across midnight and both
 * clock changes, never a hanging or a not-active card), the time helpers (`wandzeitZuMs`, `datumVon`), the slot (folding the lines,
 * the one slot a list shows, the written time resolved in Berlin) and the reader's shape check.
 */
import { describe, expect, it } from 'vitest';
import { RUHEND_MS, haengtKarte, ruhtKarte, tageszeitMs } from '../src/board/board-stand.js';
import { datumOk, datumPlus, datumVon, tagesanfang, uhrzeit, wandzeitZuMs } from '../src/board/board-zeit.js';
import {
  foldSlots,
  slotAnzeige,
  slotAnsicht,
  slotZeile,
  slotZeitAufloesen,
  slotsDesTages,
} from '../src/board/board-slot.js';
import { normalizeSlotZeile, SLOT_STATION, type BoardEntry } from '../src/board/board-store.js';

const TZ = 'Europe/Berlin';
/** Berlin wall clock → instant, for the tables. */
const B = (datum: string, hm: string) => {
  const [h, m] = hm.split(':').map(Number);
  return wandzeitZuMs(datum, h, m, TZ);
};
const iso = (ms: number) => new Date(ms).toISOString();
const IN_ARBEIT = { wert: 'in_arbeit' };

describe('ruhtKarte', () => {
  const ruht = (von: number, bis: number, ampel = IN_ARBEIT, category = 'run') =>
    ruhtKarte(ampel, category, iso(von), bis, TZ);

  it('3 h 59 min of day time: no; 4 h: yes', () => {
    expect(ruht(B('2026-12-02', '10:00'), B('2026-12-02', '13:59'))).toBe(false);
    expect(ruht(B('2026-12-02', '10:00'), B('2026-12-02', '14:00'))).toBe(true);
    expect(RUHEND_MS).toBe(4 * 3_600_000);
  });
  it('the night does not count: 20:00 to 09:00 next day is 2 h + 1 h', () => {
    expect(ruht(B('2026-12-02', '20:00'), B('2026-12-03', '09:00'))).toBe(false);
    expect(tageszeitMs(B('2026-12-02', '20:00'), B('2026-12-03', '09:00'), TZ)).toBe(3 * 3_600_000);
    expect(ruht(B('2026-12-02', '20:00'), B('2026-12-03', '12:00'))).toBe(true); // 2 h + 4 h
  });
  it('across midnight and a whole night: 21:00 to 8:00 is 1 h; 22:30 to 7:30 is nothing', () => {
    expect(tageszeitMs(B('2026-12-02', '21:00'), B('2026-12-03', '08:00'), TZ)).toBe(3_600_000);
    expect(tageszeitMs(B('2026-12-02', '22:30'), B('2026-12-03', '07:30'), TZ)).toBe(0);
  });
  it('a weekend has no rule of its own: Saturday counts like a weekday', () => {
    // 2026-12-05 is a Saturday
    expect(ruht(B('2026-12-05', '09:00'), B('2026-12-05', '13:00'))).toBe(true);
    expect(ruht(B('2026-12-05', '09:00'), B('2026-12-05', '12:59'))).toBe(false);
  });
  it('the clock change at the end of March (a day of 23 h) and at the end of October (25 h): the windows are wall clock', () => {
    // 2026-03-29: 02:00 -> 03:00; 08:00..22:00 are 14 h of day time on both sides of it
    expect(tageszeitMs(B('2026-03-29', '08:00'), B('2026-03-29', '22:00'), TZ)).toBe(14 * 3_600_000);
    // a night over the change: 21:00 (28th) to 09:00 (29th) = 1 h before the night + 1 h after 8:00
    expect(tageszeitMs(B('2026-03-28', '21:00'), B('2026-03-29', '09:00'), TZ)).toBe(2 * 3_600_000);
    // 2026-10-25: 03:00 -> 02:00; the same
    expect(tageszeitMs(B('2026-10-25', '08:00'), B('2026-10-25', '22:00'), TZ)).toBe(14 * 3_600_000);
    expect(tageszeitMs(B('2026-10-24', '21:00'), B('2026-10-25', '09:00'), TZ)).toBe(2 * 3_600_000);
    expect(ruht(B('2026-10-24', '21:00'), B('2026-10-25', '12:00'))).toBe(true); // 1 h + 4 h
    expect(ruht(B('2026-10-24', '21:00'), B('2026-10-25', '10:59'))).toBe(false); // 1 h + 2 h 59 min
  });
  it('a hanging card is never ruhend; a card that is not "in Arbeit" is never ruhend; no activity is not ruhend (K4)', () => {
    const lang = B('2026-12-02', '10:00');
    const spaet = lang + 30 * 24 * 3_600_000;
    expect(ruht(lang, spaet, { wert: 'haengt' }, 'stuck')).toBe(false);
    // "in Arbeit" with category stuck is stuck by `haengtKarte`: not ruhend either
    expect(haengtKarte(IN_ARBEIT, 'stuck')).toBe(true);
    expect(ruht(lang, spaet, IN_ARBEIT, 'stuck')).toBe(false);
    for (const wert of ['wartet_joe', 'wartet', 'geplant', 'geparkt', 'fertig', 'abgenommen'])
      expect(ruht(lang, spaet, { wert }, 'run'), wert).toBe(false);
    expect(ruhtKarte(IN_ARBEIT, 'run', null, spaet, TZ)).toBe(false);
    expect(ruhtKarte(IN_ARBEIT, 'run', 'kaputt', spaet, TZ)).toBe(false);
  });
  it('activity in the future (a clock skew) is not ruhend', () => {
    expect(ruht(B('2026-12-02', '12:00'), B('2026-12-02', '10:00'))).toBe(false);
  });
});

describe('board-zeit', () => {
  it('Berlin wall clock, winter and summer; the day of an instant', () => {
    expect(iso(B('2026-12-02', '10:00'))).toBe('2026-12-02T09:00:00.000Z');
    expect(iso(B('2026-07-02', '10:00'))).toBe('2026-07-02T08:00:00.000Z');
    expect(datumVon(Date.parse('2026-12-02T23:30:00Z'), TZ)).toBe('2026-12-03');
    expect(uhrzeit(Date.parse('2026-12-02T23:30:00Z'), TZ)).toBe('00:30');
    expect(iso(tagesanfang(Date.parse('2026-12-02T15:00:00Z'), TZ))).toBe('2026-12-01T23:00:00.000Z');
  });
  it('calendar helpers', () => {
    expect(datumPlus('2026-12-31', 1)).toBe('2027-01-01');
    expect(datumPlus('2026-03-01', -1)).toBe('2026-02-28');
    expect(datumOk('2026-02-29')).toBe(false);
    expect(datumOk('2028-02-29')).toBe(true);
    expect(datumOk('2026-1-1')).toBe(false);
  });
});

describe('slots: folding and choosing', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const ID2 = '22222222-2222-4222-8222-222222222222';
  const e = (i: number, slot: Record<string, unknown>): BoardEntry =>
    ({
      v: 1,
      id: `e${i}`,
      ts: `2099-01-01T10:0${i}:00.000Z`,
      task: 't',
      station: SLOT_STATION,
      text: 'x',
      refs: [],
      slot,
    }) as never;
  const neu = (id: string, extra: Record<string, unknown> = {}) => ({
    slot: id,
    von: '2099-01-01T13:47:00.000Z',
    bis: '2099-01-01T14:04:00.000Z',
    wer: 'qa-w3',
    was: 'build',
    ort: 'Huff',
    ...extra,
  });

  it('the newest line wins per field; `sha: null` removes the sha; the status is `geplant` at first', () => {
    const s = foldSlots([
      e(1, neu(ID, { sha: 'abcdef1' })),
      e(2, { slot: ID, status: 'laeuft' }),
      e(3, { slot: ID, was: 'test' }),
    ]);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ status: 'laeuft', was: 'test', sha: 'abcdef1', ts: '2099-01-01T10:03:00.000Z' });
    expect(foldSlots([e(1, neu(ID, { sha: 'abcdef1' })), e(2, { slot: ID, sha: null })])[0].sha).toBeUndefined();
    expect(foldSlots([e(1, neu(ID))])[0].status).toBe('geplant');
  });
  it('a change line without a first line is ignored, an incomplete first line too (K8)', () => {
    expect(foldSlots([e(1, { slot: ID, status: 'laeuft' })])).toEqual([]);
    expect(foldSlots([e(1, { slot: ID, von: neu(ID).von, bis: neu(ID).bis })])).toEqual([]);
    expect(foldSlots([e(1, { slot: ID, status: 'laeuft' }), e(2, neu(ID))])).toHaveLength(1);
  });
  it('lines of other stations and lines without a slot are not slots', () => {
    expect(
      foldSlots([{ ...e(1, neu(ID)), station: 'befund' } as never, { ...e(2, neu(ID)), slot: undefined } as never])
    ).toEqual([]);
  });
  it('the line reads "Huff 14:47–15:04 build (qa-w3)", over midnight "bis morgen"', () => {
    const [s] = foldSlots([e(1, neu(ID, { von: '2099-01-01T13:47:00.000Z', bis: '2099-01-01T14:04:00.000Z' }))]);
    expect(slotZeile(s, TZ)).toBe('Huff 14:47–15:04 build (qa-w3)');
    const [n] = foldSlots([e(1, neu(ID, { von: '2099-01-01T22:30:00.000Z', bis: '2099-01-01T23:30:00.000Z' }))]);
    expect(slotZeile(n, TZ)).toBe('Huff 23:30 bis morgen 00:30 build (qa-w3)');
  });
  it('the list shows a running one first (even over time, flagged), else the earliest planned one that is not over; never done or cancelled', () => {
    const jetzt = Date.parse('2099-01-01T13:00:00Z');
    const slots = foldSlots([
      e(1, neu(ID, { von: '2099-01-01T15:00:00.000Z', bis: '2099-01-01T16:00:00.000Z' })),
      e(2, neu(ID2, { von: '2099-01-01T14:00:00.000Z', bis: '2099-01-01T14:30:00.000Z', was: 'frueh' })),
    ]);
    expect(slotAnzeige(slots, jetzt, TZ)?.slot).toBe(ID2);
    const laeuft = foldSlots([
      e(1, neu(ID, { von: '2099-01-01T15:00:00.000Z', bis: '2099-01-01T16:00:00.000Z' })),
      e(2, neu(ID2, { von: '2099-01-01T11:00:00.000Z', bis: '2099-01-01T12:00:00.000Z' })),
      e(3, { slot: ID2, status: 'laeuft' }),
    ]);
    const a = slotAnzeige(laeuft, jetzt, TZ)!;
    expect(a.slot).toBe(ID2);
    expect(a.ueberzogen).toBe(true);
    expect(a.ueberfaellig).toBe(false);
    const aus = foldSlots([e(1, neu(ID)), e(2, { slot: ID, status: 'fertig' })]);
    expect(slotAnzeige(aus, jetzt, TZ)).toBeNull();
    expect(slotAnzeige(foldSlots([e(1, neu(ID)), e(2, { slot: ID, status: 'entfallen' })]), jetzt, TZ)).toBeNull();
    expect(slotAnzeige([], jetzt, TZ)).toBeNull();
  });
  it('a planned one whose end passed is "überfällig" in the card\'s list and not in the list line', () => {
    const jetzt = Date.parse('2099-01-02T00:00:00Z');
    const slots = foldSlots([e(1, neu(ID))]);
    expect(slotAnzeige(slots, jetzt, TZ)).toBeNull();
    expect(slotAnsicht(slots[0], jetzt, TZ).ueberfaellig).toBe(true);
  });
  it("the card's list holds the slots that start today and the open ones of other days", () => {
    const jetzt = Date.parse('2099-01-05T10:00:00Z');
    const slots = foldSlots([
      e(1, neu(ID, { von: '2099-01-05T08:00:00.000Z', bis: '2099-01-05T09:00:00.000Z' })),
      e(2, { slot: ID, status: 'fertig' }),
      e(3, neu(ID2, { von: '2099-01-02T08:00:00.000Z', bis: '2099-01-02T09:00:00.000Z' })),
      e(4, { slot: ID2, status: 'fertig' }),
    ]);
    const ids = slotsDesTages(slots, jetzt, TZ).map((x) => x.slot);
    expect(ids).toEqual([ID]);
  });
});

describe('slotZeitAufloesen', () => {
  const jetzt = Date.parse('2026-12-02T09:00:00Z');
  const r = (inp: Record<string, unknown>, heute: string | null = null) => slotZeitAufloesen(inp, jetzt, heute, TZ);
  it('today in Berlin; with `datum`; `morgen`; a kept day', () => {
    expect(r({ zeit: '14:47-15:04' })).toEqual({ von: '2026-12-02T13:47:00.000Z', bis: '2026-12-02T14:04:00.000Z' });
    expect(r({ zeit: '14:47-15:04', datum: '2027-07-01' })).toEqual({
      von: '2027-07-01T12:47:00.000Z',
      bis: '2027-07-01T13:04:00.000Z',
    });
    expect(r({ zeit: '09:00-10:00', morgen: true })).toEqual({
      von: '2026-12-03T08:00:00.000Z',
      bis: '2026-12-03T09:00:00.000Z',
    });
    expect(r({ zeit: '09:00-10:00' }, '2026-12-10')).toEqual({
      von: '2026-12-10T08:00:00.000Z',
      bis: '2026-12-10T09:00:00.000Z',
    });
  });
  it('an end before the start ends on the next day; an equal end is the same instant', () => {
    expect(r({ zeit: '23:30-00:30' })).toEqual({ von: '2026-12-02T22:30:00.000Z', bis: '2026-12-02T23:30:00.000Z' });
    expect(r({ zeit: '10:00-10:00' })).toEqual({ von: '2026-12-02T09:00:00.000Z', bis: '2026-12-02T09:00:00.000Z' });
  });
  it('errors: shape, ranges, datum together with morgen, a wrong datum', () => {
    for (const bad of [
      {},
      { zeit: 5 },
      { zeit: '14:47' },
      { zeit: '14:47-15' },
      { zeit: '24:00-25:00' },
      { zeit: '10:60-11:00' },
      { zeit: '10:00-11:00', datum: '2026-13-01' },
      { zeit: '10:00-11:00', datum: '2026-12-02', morgen: true },
      { zeit: '10:00-11:00', morgen: 'ja' },
    ])
      expect('error' in r(bad), JSON.stringify(bad)).toBe(true);
  });
});

describe("the reader's shape check for a slot line", () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  it('takes a valid new line and a change line; `ort` is not checked against the list (K7)', () => {
    expect(
      normalizeSlotZeile({
        slot: ID,
        von: '2099-01-01T10:00:00Z',
        bis: '2099-01-01T11:00:00Z',
        wer: 'qa-w3',
        was: 'build',
        ort: 'Altgerät',
      })
    ).toMatchObject({ ort: 'Altgerät', von: '2099-01-01T10:00:00.000Z' });
    expect(normalizeSlotZeile({ slot: ID, status: 'laeuft' })).toEqual({ slot: ID, status: 'laeuft' });
    expect(normalizeSlotZeile({ slot: ID, sha: null })).toEqual({ slot: ID, sha: null });
  });
  it('drops what is malformed', () => {
    for (const bad of [
      null,
      [],
      {},
      { slot: 'x', status: 'laeuft' },
      { slot: ID },
      { slot: ID, status: 'weg' },
      { slot: ID, was: 'zwei worte' },
      { slot: ID, was: '' },
      { slot: ID, von: 'gestern' },
      { slot: ID, wer: '' },
      { slot: ID, ort: 'a\nb' },
      { slot: ID, sha: 'zz' },
      { slot: ID, status: 'laeuft', extra: 1 },
    ])
      expect('error' in (normalizeSlotZeile(bad) as object), JSON.stringify(bad)).toBe(true);
  });
});
