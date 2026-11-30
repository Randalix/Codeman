/**
 * @fileoverview The project tree (board/board-baum.ts): main place of a card, a card tied to
 * several points, folded finished cards and fixed places with their counters, the ↗ rows at both
 * ends of a relation, the area "Stellen auf der Karte".
 */
import { describe, expect, it } from 'vitest';
import { deriveBaum, type BaumKarte, type BaumKnoten } from '../src/board/board-baum.js';
import type { Beziehung, Punkt } from '../src/board/board-punkte.js';
import { BEZUGSARTEN } from '../src/board/board-projects.js';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;

const punkt = (key: string, over: Partial<Punkt> = {}): Punkt => ({
  key,
  art: 'meilenstein',
  name: `P ${key}`,
  bereich: 'level',
  eltern: null,
  ort: null,
  zustand: null,
  autor: null,
  quelle: null,
  ts: null,
  aus: 'punkte',
  ...over,
});
const karte = (n: number, over: Partial<BaumKarte> = {}): BaumKarte => ({
  task: U(n),
  title: `Karte ${n}`,
  category: 'run',
  abt: 'welt',
  erledigt: false,
  erledigtTw: false,
  meilenstein: null,
  ...over,
});
const bez = (id: string, von: string, nach: string, over: Partial<Beziehung> = {}): Beziehung => ({
  id,
  ts: '2026-11-29T10:00:00Z',
  von,
  nach,
  art: 'faehrt_ueber',
  herkunft: 'joe',
  quelle: null,
  warum: null,
  autor: null,
  bestaetigt: null,
  ...over,
});

const projekt = {
  key: 'neon',
  name: 'Neon Getaway',
  bereiche: [
    { key: 'level', name: 'Level', abteilungen: ['welt'] },
    { key: 'autos', name: 'Autos', abteilungen: ['fahrzeuge'] },
  ] as never,
  bezugsarten: BEZUGSARTEN.map((a) => ({ ...a })),
};
const map = { bereiche: [], ohneBereich: { meilensteine: [], karten: [] } } as never;

const baum = (o: { punkte?: Punkt[]; karten?: BaumKarte[]; beziehungen?: Beziehung[] }) =>
  deriveBaum({ projekt, map, punkte: o.punkte ?? [], karten: o.karten ?? [], beziehungen: o.beziehungen ?? [] });
const all = (k: BaumKnoten): BaumKnoten[] => [k, ...k.kinder.flatMap(all)];
const find = (b: ReturnType<typeof baum>, key: string) => b.wurzeln.flatMap(all).filter((k) => k.key === key);

describe('project tree', () => {
  it('area → milestone → sub-point → card; the card sits at its milestone (main place)', () => {
    const b = baum({
      punkte: [punkt('lv-06'), punkt('lv-06-kran', { art: 'unterpunkt', eltern: 'lv-06' })],
      karten: [karte(1, { meilenstein: 'lv-06' }), karte(2, { meilenstein: 'lv-06' })],
    });
    expect(b.wurzeln.map((w) => w.id)).toEqual(['bereich:level', 'bereich:autos']);
    const level = b.wurzeln[0];
    const ms = level.kinder[0];
    expect([ms.art, ms.id]).toEqual(['meilenstein', 'punkt:lv-06']);
    expect(ms.kinder.map((k) => [k.art, k.haupt])).toEqual([
      ['unterpunkt', true],
      ['karte', true],
      ['karte', true],
    ]);
    expect(ms.zaehler).toEqual({ offen: 2, erledigt: 0 });
    expect(level.zaehler).toEqual({ offen: 2, erledigt: 0 });
  });

  it('a card without a known milestone sits in its area by department, else under "ohne Bereich"', () => {
    const b = baum({ karten: [karte(1, { abt: 'fahrzeuge' }), karte(2, { abt: 'qa' })] });
    expect(b.wurzeln.map((w) => [w.id, w.kinder.map((k) => k.id)])).toEqual([
      ['bereich:level', []],
      ['bereich:autos', [`karte:${U(1)}`]],
      ['bereich:ohne-bereich', [`karte:${U(2)}`]],
    ]);
  });

  it('a card tied to several points stands under each as a reference, once at its main place', () => {
    const s1 = punkt('a1-1', { art: 'stelle', bereich: 'stellen' });
    const s2 = punkt('a1-2', { art: 'stelle', bereich: 'stellen' });
    const b = baum({
      punkte: [punkt('lv-06'), s1, s2],
      karten: [karte(1, { meilenstein: 'lv-06' })],
      beziehungen: [
        bez('b1', `karte:${U(1)}`, 'punkt:a1-1', { art: 'bezieht_sich_auf' }),
        bez('b2', `karte:${U(1)}`, 'punkt:a1-2', { art: 'bezieht_sich_auf' }),
        bez('b3', `karte:${U(1)}`, 'punkt:a1-2', { art: 'liegt_in' }),
      ],
    });
    const copies = b.wurzeln.flatMap(all).filter((k) => k.id === `karte:${U(1)}`);
    expect(copies.map((k) => [k.haupt, k.key])).toEqual([
      [true, `karte:${U(1)}`],
      [false, `karte:${U(1)}~punkt:a1-1`],
      [false, `karte:${U(1)}~punkt:a1-2`],
    ]);
    // references are not counted
    const stellen = b.wurzeln.find((w) => w.id === 'bereich:stellen')!;
    expect(stellen.zaehler).toEqual({ offen: 0, erledigt: 0 });
    expect(b.wurzeln.find((w) => w.id === 'bereich:level')!.zaehler.offen).toBe(1);
    // the reference copy carries the card's rows
    expect(copies[1].bezuege).toHaveLength(3);
  });

  it('every relation is a ↗ row at BOTH ends, with kind name, origin, confirmed and the other end', () => {
    const b = baum({
      punkte: [punkt('lv-06')],
      karten: [karte(1, { meilenstein: 'lv-06' })],
      beziehungen: [
        bez('b1', `karte:${U(1)}`, 'punkt:lv-06', { herkunft: 'vorschlag', warum: 'weil' }),
        bez('b2', `karte:${U(1)}`, 'wiki:Neon/Plan.md', { herkunft: 'agent', art: 'bezieht_sich_auf' }),
      ],
    });
    const [kartenKnoten] = find(b, `karte:${U(1)}`);
    expect(kartenKnoten.bezuege.map((r) => [r.richtung, r.artName, r.ziel, r.zielKnoten, r.bestaetigt])).toEqual([
      ['aus', 'fährt über', 'punkt:lv-06', 'punkt:lv-06', false],
      ['aus', 'bezieht sich auf', 'wiki:Neon/Plan.md', null, true],
    ]);
    expect(kartenKnoten.bezuege[0]).toMatchObject({ herkunft: 'vorschlag', warum: 'weil', zielName: 'P lv-06' });
    const [ms] = find(b, 'punkt:lv-06');
    expect(ms.bezuege).toEqual([
      expect.objectContaining({
        richtung: 'ein',
        ziel: `karte:${U(1)}`,
        zielKnoten: `karte:${U(1)}`,
        zielName: 'Karte 1',
      }),
    ]);
  });

  it('a confirmed proposal counts as confirmed', () => {
    const b = baum({
      punkte: [punkt('lv-06')],
      beziehungen: [
        bez('b1', 'punkt:lv-06', 'bereich:autos', { herkunft: 'berechnet', bestaetigt: { autor: null, ts: 't' } }),
      ],
    });
    expect(find(b, 'punkt:lv-06')[0].bezuege[0].bestaetigt).toBe(true);
    expect(b.wurzeln.find((w) => w.id === 'bereich:autos')!.bezuege[0]).toMatchObject({
      richtung: 'ein',
      ziel: 'punkt:lv-06',
    });
  });

  it('finished cards (also from TW) fold into a counted group; open cards stay; counters keep them', () => {
    const b = baum({
      punkte: [punkt('lv-06')],
      karten: [
        karte(1, { meilenstein: 'lv-06' }),
        karte(2, { meilenstein: 'lv-06', erledigt: true }),
        karte(3, { meilenstein: 'lv-06', erledigt: true, erledigtTw: true }),
      ],
    });
    const [ms] = find(b, 'punkt:lv-06');
    expect(ms.zaehler).toEqual({ offen: 1, erledigt: 2 });
    expect(ms.kinder.map((k) => [k.art, k.gruppe, k.anzahl, k.name])).toEqual([
      ['karte', null, 0, 'Karte 1'],
      ['gruppe', 'erledigt', 2, '2 erledigt'],
    ]);
    expect(ms.kinder[1].kinder.map((k) => k.erledigtTw)).toEqual([false, true]);
  });

  it('the area "Stellen auf der Karte": zones, a point with places, fixed ones fold ("n behoben")', () => {
    const b = baum({
      punkte: [
        punkt('zone-z3', { art: 'stelle', bereich: null, name: 'Z3' }),
        punkt('absturz', { art: 'punkt', bereich: null, name: 'Absturzstellen' }),
        punkt('a1-1', { art: 'stelle', eltern: 'absturz', zustand: 'bleibt' }),
        punkt('a1-2', { art: 'stelle', eltern: 'absturz', zustand: 'behoben' }),
        punkt('a1-3', { art: 'stelle', eltern: 'absturz', zustand: 'behoben' }),
      ],
    });
    const stellen = b.wurzeln.find((w) => w.id === 'bereich:stellen')!;
    expect(stellen.name).toBe('Stellen auf der Karte');
    const ab = stellen.kinder.find((k) => k.id === 'punkt:absturz')!;
    expect(ab.kinder.map((k) => [k.id, k.gruppe, k.anzahl])).toEqual([
      ['punkt:a1-1', null, 0],
      ['gruppe:punkt:absturz:behoben', 'behoben', 2],
    ]);
    expect(ab.kinder[1].name).toBe('2 behoben');
    expect(b.summe.stellen).toBe(4);
  });

  it('a kind the derivation does not know is kept raw and named, never turned into "Punkt"', () => {
    const b = deriveBaum({
      projekt: { ...projekt, punktArten: [{ key: 'zettel', name: 'Zettelkasten-Thema' }] },
      map,
      karten: [],
      beziehungen: [],
      punkte: [
        punkt('t1', { art: 'thema' as never, name: 'Verkehr' }),
        punkt('t2', { art: 'thema' as never, name: 'Unterthema', eltern: 't1' }),
        punkt('w1', { art: 'weg_leiste' as never, name: 'Weg' }),
        punkt('z1', { art: 'zettel' as never, name: 'Z' }),
        punkt('lv-06'),
        punkt('p1', { art: 'punkt', name: 'Plain' }),
        punkt('p2', { art: 'punkt', name: 'Child', eltern: 'p1' }),
      ],
    });
    const k = (key: string) => find(b, `punkt:${key}`)[0];
    expect([k('t1').punktArt, k('t1').artName, k('t1').art]).toEqual(['thema', 'thema', 'punkt']);
    expect([k('t2').punktArt, k('t2').artName, k('t2').art]).toEqual(['thema', 'thema', 'unterpunkt']);
    expect(k('w1').artName).toBe('weg leiste');
    expect(k('z1').artName).toBe('Zettelkasten-Thema');
    expect([k('lv-06').punktArt, k('lv-06').artName]).toEqual(['meilenstein', 'Meilenstein']);
    expect([k('p1').artName, k('p2').artName]).toEqual(['Punkt', 'Unterpunkt']);
    expect(b.wurzeln[0].punktArt).toBeNull();
  });

  it('a parent loop or a missing parent puts the point under its area, never loops', () => {
    const b = baum({
      punkte: [punkt('x', { eltern: 'y' }), punkt('y', { eltern: 'x' }), punkt('z', { eltern: 'weg' })],
    });
    const ids = b.wurzeln.find((w) => w.id === 'bereich:level')!.kinder.map((k) => k.id);
    expect(ids).toEqual(['punkt:x', 'punkt:y', 'punkt:z']);
    expect(b.elternKonflikte).toEqual([
      { knoten: 'punkt:x', grund: 'eltern y: das wäre ein Kreis' },
      { knoten: 'punkt:y', grund: 'eltern x: das wäre ein Kreis' },
    ]);
  });

  it('P1b K3: a parent in another area does not count; the point stays under its own area with a hint', () => {
    const b = baum({
      punkte: [
        punkt('lv-6-10'),
        punkt('lv-07', { eltern: 'lv-6-10' }),
        punkt('auto-1', { bereich: 'autos', eltern: 'lv-6-10' }),
        // No area of its own: it lives in its parent's area, as before.
        punkt('teil', { art: 'punkt', bereich: null, eltern: 'lv-07' }),
        // Own area, parent without one but a grandparent in another area: the first area up counts.
        punkt('auto-2', { bereich: 'autos', eltern: 'teil' }),
      ],
    });
    const level = b.wurzeln.find((w) => w.id === 'bereich:level')!;
    const autos = b.wurzeln.find((w) => w.id === 'bereich:autos')!;
    expect(level.kinder.map((k) => k.id)).toEqual(['punkt:lv-6-10']);
    expect(level.kinder[0].kinder.map((k) => k.id)).toEqual(['punkt:lv-07']);
    expect(level.kinder[0].kinder[0].kinder.map((k) => k.id)).toEqual(['punkt:teil']);
    expect(autos.kinder.map((k) => k.id)).toEqual(['punkt:auto-1', 'punkt:auto-2']);
    expect(autos.kinder[0].elternKonflikt).toBe('eltern lv-6-10 liegt im Bereich level, dieser Punkt in autos');
    expect(b.elternKonflikte?.map((k) => k.knoten)).toEqual(['punkt:auto-1', 'punkt:auto-2']);
    expect(level.kinder[0].kinder[0].elternKonflikt).toBeUndefined();
  });

  it('Review Eltern-Bereich: a point below a loop is told so, not that it would be one', () => {
    const b = baum({ punkte: [punkt('x', { eltern: 'y' }), punkt('y', { eltern: 'x' }), punkt('u', { eltern: 'x' })] });
    expect(b.elternKonflikte?.find((k) => k.knoten === 'punkt:u')?.grund).toBe(
      'eltern x: die Kette darüber läuft in einen Kreis'
    );
  });

  it('no parent conflicts: the field stays away', () => {
    const b = baum({ punkte: [punkt('a'), punkt('b', { eltern: 'a' })] });
    expect('elternKonflikte' in b).toBe(false);
  });
});
