/**
 * @fileoverview The matrix "Abgenommener Stand" (board/board-abnahme.ts) and the option `spalten` of the block `abnahme` (board-seite.ts):
 * rows from the area's top points, columns from the child keys `<top>-<name>` (the option's order first, the others behind, empty ones
 * hidden, at most 12 with a note), cells from the look stage of the CHILD point only (an approval of Joe wins, a newer candidate is
 * named, withdrawn approvals are gone, no look is "offen"), "gilt nicht" for a missing child point (not counted), a top point without
 * any check point has no row and is named; field names never use the bare word `look`; the reader of `seite` keeps the page for a bad
 * `spalten`, an unknown option and an unknown block.
 */
import { describe, expect, it, vi } from 'vitest';
import { abnahmeMatrix, zelleAusLook } from '../src/board/board-abnahme.js';
import { SEITE_BAUSTEINE, seiteLookFuer, seiteLookNurUnterpunkte, seiteOf } from '../src/board/board-seite.js';
import { loadProjects } from '../src/board/board-projects.js';
import { traegtProfil, unterpunktUnterMeilenstein } from '../src/board/board-punkte.js';
import { leiteLookAb, type LookZeile } from '../src/board/board-ms-look.js';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'fahrzeuge-w1' };
const JOE = { session: '', name: 'Joe' };
let n = 0;
const zeile = (stufe: 'offen' | 'kandidat' | 'abgenommen', bild: string | null, ts: string, joe = false): LookZeile =>
  ({
    v: 1,
    art: 'look',
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ts,
    projekt: 'neon',
    key: 'x',
    stufe,
    ...(bild ? { bild } : {}),
    autor: joe ? JOE : A,
    ...(joe ? { joe: true } : {}),
  }) as LookZeile;
const zurueck = (ref: string, ts: string): LookZeile =>
  ({
    v: 1,
    art: 'look-zurueck',
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ts,
    projekt: 'neon',
    key: 'x',
    ref,
    autor: JOE,
    joe: true,
  }) as LookZeile;
const BILD = (i: number) => `c0c0c0c0-1111-4222-8333-44445555000${i}`;
const stand = (...z: LookZeile[]) => leiteLookAb(z, NOW);

// A top point is a milestone (the start list), a check point a sub-point (`board punkt … --art unterpunkt --eltern`).
const p = (key: string, name: string, eltern: string | null = null, bereich = 'autos', art?: string) => ({
  key,
  name,
  bereich,
  eltern,
  art: art ?? (eltern && eltern.startsWith('au-') ? 'unterpunkt' : 'meilenstein'),
});
const AUTOS = [
  p('au-sedan', 'Sedan'),
  p('au-sedan-look', 'Look', 'au-sedan'),
  p('au-sedan-glow', 'Glow', 'au-sedan'),
  p('au-muscle', 'Muscle'),
  p('au-muscle-glow', 'Glow', 'au-muscle'),
  p('au-muscle-kegel', 'Kegel', 'au-muscle'),
];
const ohneLook = () => null;

describe('rows and columns come from the keys', () => {
  it("one row per top point, one column per check point (the key part behind `<top>-`), in the tree's order of first appearance", () => {
    const m = abnahmeMatrix({ bereich: 'autos', punkte: AUTOS, look: ohneLook });
    expect(m.zeilen.map((z) => z.auto.key)).toEqual(['au-sedan', 'au-muscle']);
    expect(m.spalten.map((s) => s.pruefpunkt)).toEqual(['look', 'glow', 'kegel']);
    expect(m.zeilen[0].zellen.map((c) => [c.pruefpunkt, c.gilt])).toEqual([
      ['look', true],
      ['glow', true],
      ['kegel', false],
    ]);
  });
  it('the option `spalten` sets the order; names not in it come behind; names that exist nowhere are hidden (empty columns)', () => {
    const m = abnahmeMatrix({ bereich: 'autos', punkte: AUTOS, spalten: ['kegel', 'sirene', 'look'], look: ohneLook });
    expect(m.spalten.map((s) => s.pruefpunkt)).toEqual(['kegel', 'look', 'glow']);
  });
  it('a missing check point is "gilt nicht", with the key it would have for the tooltip, and is not counted', () => {
    const m = abnahmeMatrix({ bereich: 'autos', punkte: AUTOS, look: ohneLook });
    const c = m.zeilen[0].zellen[2];
    expect(c).toEqual({ pruefpunkt: 'kegel', gilt: false, erwartet: 'au-sedan-kegel' });
    expect(m.zahlen).toEqual({ abgenommen: 0, kandidat: 0, offen: 4 });
  });
  it('a top point without any check point has no row and is named; so is one with only foreign children', () => {
    const m = abnahmeMatrix({
      bereich: 'autos',
      punkte: [...AUTOS, p('au-panzer', 'Panzer'), p('au-jeep', 'Jeep'), p('anderes', 'Anderes', 'au-jeep')],
      look: ohneLook,
    });
    expect(m.zeilen.map((z) => z.auto.key)).toEqual(['au-sedan', 'au-muscle']);
    expect(m.hinweise.ohnePruefpunkte).toEqual([
      { key: 'au-panzer', name: 'Panzer' },
      { key: 'au-jeep', name: 'Jeep' },
    ]);
    expect(m.hinweise.fremdeKinder).toEqual([{ auto: 'au-jeep', key: 'anderes' }]);
  });
  it('a child whose key does not begin with `<top>-` is no column and is named (nothing dropped quietly)', () => {
    const m = abnahmeMatrix({
      bereich: 'autos',
      punkte: [...AUTOS, p('lose-glow', 'Lose', 'au-sedan')],
      look: ohneLook,
    });
    expect(m.spalten.map((s) => s.pruefpunkt)).toEqual(['look', 'glow', 'kegel']);
    expect(m.hinweise.fremdeKinder).toEqual([{ auto: 'au-sedan', key: 'lose-glow' }]);
  });
  it('cars are milestones and check points are sub-points: a child of another kind is no column and is named; a top point that is no milestone is no row', () => {
    const m = abnahmeMatrix({
      bereich: 'autos',
      punkte: [
        ...AUTOS,
        p('au-sedan-punkt', 'Punkt', 'au-sedan', 'autos', 'punkt'),
        p('au-thema', 'Ein Punkt', null, 'autos', 'punkt'),
      ],
      look: ohneLook,
    });
    expect(m.zeilen.map((z) => z.auto.key)).toEqual(['au-sedan', 'au-muscle']);
    expect(m.spalten.map((s) => s.pruefpunkt)).toEqual(['look', 'glow', 'kegel']);
    expect(m.hinweise.fremdeKinder).toEqual([{ auto: 'au-sedan', key: 'au-sedan-punkt' }]);
  });
  it('more than 12 columns: the first 12 stand and the note says how many were left out', () => {
    const viele = [p('au-x', 'X')];
    for (let i = 0; i < 15; i++) viele.push(p(`au-x-s${i}`, `S${i}`, 'au-x'));
    const m = abnahmeMatrix({ bereich: 'autos', punkte: viele, look: ohneLook });
    expect(m.spalten).toHaveLength(12);
    expect(m.hinweise.spaltenGekappt).toBe(3);
  });
  it('points of other areas are no rows; a parent that lies in another area makes the point a top point of its own area', () => {
    const m = abnahmeMatrix({
      bereich: 'autos',
      punkte: [
        ...AUTOS,
        p('lv-07', 'Level 7', null, 'level'),
        p('au-fremd', 'Fremd', 'lv-07', 'autos'),
        p('au-fremd-glow', 'G', 'au-fremd'),
      ],
      look: ohneLook,
    });
    expect(m.zeilen.map((z) => z.auto.key)).toEqual(['au-sedan', 'au-muscle', 'au-fremd']);
  });
  it('the look stage of the top point itself is never read (and no field is called just `look`)', () => {
    const gelesen: string[] = [];
    const m = abnahmeMatrix({
      bereich: 'autos',
      punkte: AUTOS,
      look: (k) => {
        gelesen.push(k);
        return null;
      },
    });
    expect(gelesen.sort()).toEqual(['au-muscle-glow', 'au-muscle-kegel', 'au-sedan-glow', 'au-sedan-look']);
    expect(gelesen).not.toContain('au-sedan');
    for (const z of m.zeilen) for (const c of z.zellen) expect(Object.keys(c)).not.toContain('look');
    // the column named "look" is a check point like the others: its cell is read from au-sedan-look
    expect(m.zeilen[0].zellen[0].key).toBe('au-sedan-look');
  });
});

describe('a cell from the look stage of the child point', () => {
  it('an approval of Joe: its picture, "abgenommen", Joe\'s day; counted as approved', () => {
    const s = stand(
      zeile('kandidat', BILD(1), '2026-12-01T10:00:00.000Z'),
      zeile('abgenommen', BILD(1), '2026-12-03T09:30:00.000Z', true)
    );
    const c = zelleAusLook('glow', 'au-sedan-glow', 'Glow', s);
    expect(c).toMatchObject({
      zeigt: 'abgenommen',
      stufe: 'abgenommen',
      bild: BILD(1),
      datum: '2026-12-03T09:30:00.000Z',
      neuerKandidat: null,
    });
    expect(c.abnahme?.joe).toBe(true);
  });
  it('a newer candidate after the approval: the approval still shows, the candidate is named below', () => {
    const s = stand(
      zeile('abgenommen', BILD(1), '2026-12-02T09:00:00.000Z', true),
      zeile('kandidat', BILD(2), '2026-12-03T15:00:00.000Z')
    );
    const c = zelleAusLook('glow', 'k', 'n', s);
    expect(c.zeigt).toBe('abgenommen');
    expect(c.bild).toBe(BILD(1));
    expect(c.datum).toBe('2026-12-02T09:00:00.000Z');
    expect(c.neuerKandidat).toEqual({ at: '2026-12-03T15:00:00.000Z', bild: BILD(2) });
  });
  it('a candidate: its picture and the day of that picture; no approval', () => {
    const c = zelleAusLook('glow', 'k', 'n', stand(zeile('kandidat', BILD(3), '2026-12-03T11:00:00.000Z')));
    expect(c).toMatchObject({
      zeigt: 'kandidat',
      bild: BILD(3),
      datum: '2026-12-03T11:00:00.000Z',
      neuerKandidat: null,
    });
  });
  it('an approval Joe took back is gone: the cell is the candidate again (or open)', () => {
    const ab = zeile('abgenommen', BILD(1), '2026-12-03T09:00:00.000Z', true);
    const kand = zeile('kandidat', BILD(1), '2026-12-02T09:00:00.000Z');
    const s = stand(kand, ab, zurueck(ab.id, '2026-12-03T09:05:00.000Z'));
    expect(zelleAusLook('glow', 'k', 'n', s).zeigt).toBe('kandidat');
    const nur = stand(ab, zurueck(ab.id, '2026-12-03T09:05:00.000Z'));
    expect(zelleAusLook('glow', 'k', 'n', nur)).toMatchObject({ zeigt: 'offen', bild: null, datum: null });
  });
  it('no look at all (or no look stage on the page): open, no picture, no day', () => {
    for (const s of [null, stand()]) {
      const c = zelleAusLook('glow', 'k', 'n', s);
      expect(c).toMatchObject({ zeigt: 'offen', bild: null, datum: null, abnahme: null, neuerKandidat: null });
    }
  });
  it('the numbers count what the cells show', () => {
    const stande: Record<string, ReturnType<typeof stand>> = {
      'au-sedan-look': stand(zeile('abgenommen', BILD(1), '2026-12-03T09:00:00.000Z', true)),
      'au-sedan-glow': stand(zeile('kandidat', BILD(2), '2026-12-03T10:00:00.000Z')),
      'au-muscle-glow': stand(
        zeile('abgenommen', BILD(3), '2026-12-01T10:00:00.000Z', true),
        zeile('kandidat', BILD(4), '2026-12-03T10:00:00.000Z')
      ),
    };
    const m = abnahmeMatrix({ bereich: 'autos', punkte: AUTOS, look: (k) => stande[k] ?? null });
    expect(m.zahlen).toEqual({ abgenommen: 2, kandidat: 1, offen: 1 });
  });
});

describe('the matrix is an overview of the area: `uebersicht: "abnahme"` with `abnahme.spalten` (K7)', () => {
  const lies = (uebersicht: unknown, abnahme?: unknown) =>
    loadProjects({
      projekte: {
        neon: {
          name: 'N',
          bereiche: [{ key: 'autos', name: 'Autos', uebersicht, ...(abnahme !== undefined ? { abnahme } : {}) }],
        },
      },
    } as never).list[0].bereiche[0];

  it('`abnahme` is no block of a page (the matrix is an overview, not a building block)', () => {
    expect(SEITE_BAUSTEINE).not.toContain('abnahme');
    const r = seiteOf([{ baustein: 'kopf' }, { baustein: 'abnahme' }], []);
    expect(r.seite!.map((a) => a.baustein)).toEqual(['kopf']);
    expect(r.warnungen.join(' ')).toMatch(/unbekannter Baustein/);
  });
  it('`uebersicht: "abnahme"` is read next to "tafel"; the columns in the given order', () => {
    const b = lies('abnahme', { spalten: ['look', 'lack', 'kegel'] });
    expect(b.uebersicht).toBe('abnahme');
    expect(b.abnahmeSpalten).toEqual(['look', 'lack', 'kegel']);
    expect(lies('tafel').uebersicht).toBe('tafel');
    expect(lies('abnahme').abnahmeSpalten).toBeNull(); // no list: the tree's order
  });
  it("the way back at today's reader: an unknown `uebersicht` falls back to the standard overview with a warning (the area stays)", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const b = lies('zukunft');
      expect(b.uebersicht).toBeNull();
      expect(b.abnahmeSpalten).toBeNull();
      expect(b.seiteWarnungen.join(' ')).toMatch(/uebersicht "zukunft" unbekannt/);
    } finally {
      warn.mockRestore();
    }
  });
  it('invalid names, duplicates and more than 12 fall away with a warning; the area and the overview stay', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const lang = Array.from({ length: 14 }, (_, i) => `s${i}`);
      const b = lies('abnahme', { spalten: ['look', 'LOOK', 'a b', '', 5, 'x'.repeat(33), 'look', ...lang] });
      expect(b.abnahmeSpalten).toEqual(['look', ...lang.slice(0, 11)]);
      const w = b.seiteWarnungen.join('\n');
      expect(w).toMatch(/LOOK ist kein Name/);
      expect(w).toMatch(/look doppelt/);
      expect(w).toMatch(/mehr als 12 Spalten/);
      expect(b.uebersicht).toBe('abnahme');
    } finally {
      warn.mockRestore();
    }
  });
  it("`spalten` that is no list, or has no valid name, means the tree's order, with a warning; `abnahme` without the overview is ignored", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const a = lies('abnahme', { spalten: 'look' });
      expect(a.abnahmeSpalten).toBeNull();
      expect(a.seiteWarnungen.join(' ')).toMatch(/keine Liste/);
      expect(lies('abnahme', { spalten: ['A B'] }).abnahmeSpalten).toBeNull();
      expect(lies('tafel', { spalten: ['look'] }).abnahmeSpalten).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the look stage for sub-points only (`kopf.look: "nur-unterpunkte"`, P2)', () => {
  const seite = (kopf: Record<string, unknown>) => seiteOf([{ baustein: 'kopf', ...kopf }], []);
  it('is read with `stand: "look"`; the rule hangs on the KIND of the point', () => {
    const r = seite({ stand: 'look', look: 'nur-unterpunkte' });
    expect(r.seite![0]).toMatchObject({ stand: 'look', look: 'nur-unterpunkte' });
    expect(seiteLookFuer(r.seite!, 'unterpunkt')).toBe(true);
    expect(seiteLookFuer(r.seite!, 'meilenstein')).toBe(false);
    expect(seiteLookNurUnterpunkte(r.seite!)).toBe(true);
    const ohne = seite({ stand: 'look' });
    expect(seiteLookFuer(ohne.seite!, 'meilenstein')).toBe(true);
    expect(seiteLookFuer(ohne.seite!, 'unterpunkt')).toBe(true);
    expect(seiteLookFuer(seite({}).seite!, 'unterpunkt')).toBe(false);
  });
  it('an unknown value, or the option without `stand: "look"`, falls away with a warning; the page stays', () => {
    const a = seite({ stand: 'look', look: 'alle' });
    expect(a.seite![0].look).toBeUndefined();
    expect(a.seite![0].stand).toBe('look');
    expect(a.warnungen.join(' ')).toMatch(/look "alle" unbekannt|look alle unbekannt/);
    const b = seite({ look: 'nur-unterpunkte' });
    expect(b.seite![0].look).toBeUndefined();
    expect(b.warnungen.join(' ')).toMatch(/nur zusammen mit stand/);
  });
  it("the way back at today's reader: the option is ignored (a milestone then has the stage again), nothing breaks", () => {
    // At the reader before this package `look` on a `kopf` is an option it does not know: the page and `stand: "look"` stay.
    const r = seite({ stand: 'look', look: 'nur-unterpunkte' });
    expect(r.seite!.map((x) => x.baustein)).toEqual(['kopf']);
  });
});

describe('which points carry a profile (F1, one function)', () => {
  const P = (key: string, art: string, eltern: string | null, extra: Record<string, unknown> = {}) => ({
    key,
    art,
    eltern,
    bereich: null,
    ...extra,
  });
  const alle = [
    P('au', 'meilenstein', null, { bereich: 'autos' }),
    P('au-glow', 'unterpunkt', 'au'),
    P('au-thema', 'unterpunkt', 'au', { thema: true }),
    P('lose', 'unterpunkt', null),
    P('lose-thema', 'unterpunkt', null, { thema: true }),
    P('au-punkt', 'punkt', 'au'),
    P('au-glow-x', 'unterpunkt', 'au-glow'),
    P('ohne-bereich', 'meilenstein', null),
    P('ohne-bereich-kind', 'unterpunkt', 'ohne-bereich'),
  ] as never[];
  const trifft = (key: string) => alle.find((x) => (x as { key: string }).key === key) as never;
  it('a sub-point under a milestone with an area (thema or not): `unterpunktUnterMeilenstein`; a plain sub-point without a parent, a point of kind `punkt`, a sub-point under a sub-point: no', () => {
    expect(unterpunktUnterMeilenstein(trifft('au-glow'), alle)).toBe(true);
    expect(unterpunktUnterMeilenstein(trifft('au-thema'), alle)).toBe(true);
    for (const k of ['lose', 'lose-thema', 'au-punkt', 'au-glow-x', 'au', 'ohne-bereich-kind'])
      expect(unterpunktUnterMeilenstein(trifft(k), alle), k).toBe(false);
  });
  it('`traegtProfil` (the profile) = milestone, a topic, or such a sub-point; the topic alone still carries a profile as before', () => {
    for (const k of ['au', 'au-glow', 'au-thema', 'lose-thema', 'ohne-bereich'])
      expect(traegtProfil(trifft(k), alle), k).toBe(true);
    for (const k of ['lose', 'au-punkt', 'au-glow-x', 'ohne-bereich-kind'])
      expect(traegtProfil(trifft(k), alle), k).toBe(false);
  });
});

describe('no side effects', () => {
  it('the matrix does not touch the console or the input', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const punkte = JSON.stringify(AUTOS);
    abnahmeMatrix({ bereich: 'autos', punkte: AUTOS, look: ohneLook });
    expect(JSON.stringify(AUTOS)).toBe(punkte);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
