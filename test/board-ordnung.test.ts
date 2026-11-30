/**
 * @fileoverview Order layer (board/board-ordnung.ts) and how the tree shows it (board-baum.ts):
 * folders, one home per node, links, lists, proposals (confirm deep, reject), dissolve and back,
 * conflicts (other area, cycle, depth), the ↗ row under a point (§11), counting at home only.
 */
import { describe, expect, it } from 'vitest';
import { deriveBaum, type BaumKarte, type BaumKnoten } from '../src/board/board-baum.js';
import {
  deriveOrdnung,
  isOrdnungZeile,
  normOrdnerName,
  ordnerSlug,
  type OrdnungZeile,
} from '../src/board/board-ordnung.js';
import type { Punkt } from '../src/board/board-punkte.js';
import { BEZUGSARTEN } from '../src/board/board-projects.js';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
let seq = 0;
const z = (x: Record<string, unknown>): OrdnungZeile =>
  ({
    v: 1,
    id: `z${++seq}`,
    ts: `2026-11-30T12:${String(seq % 60).padStart(2, '0')}:00Z`,
    autor: null,
    ...x,
  }) as OrdnungZeile;
const ordner = (key: string, eltern: string | null, over: Record<string, unknown> = {}) =>
  z({ t: 'ordner', key, name: `O ${key}`, eltern, vorschlag: false, ...over });
const platz = (knoten: string[], heimat: string | null, over: Record<string, unknown> = {}) =>
  z({ t: 'platz', knoten, heimat, folgeVon: null, folge: [], ...over });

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
  thema: false,
  alias: [],
  joe: [],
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
const baum = (o: { punkte?: Punkt[]; karten?: BaumKarte[]; zeilen?: OrdnungZeile[] }) =>
  deriveBaum({
    projekt,
    map,
    punkte: o.punkte ?? [],
    karten: o.karten ?? [],
    beziehungen: [],
    ...(o.zeilen ? { ordnung: deriveOrdnung(o.zeilen) } : {}),
  });
const all = (k: BaumKnoten): BaumKnoten[] => [k, ...k.kinder.flatMap(all)];
const find = (b: ReturnType<typeof baum>, key: string) => b.wurzeln.flatMap(all).find((k) => k.key === key);
const kinder = (b: ReturnType<typeof baum>, key: string) => find(b, key)!.kinder.map((k) => k.key);

describe('deriveOrdnung', () => {
  it('a folder takes its area from where it was made; newest name and home count', () => {
    const o = deriveOrdnung([
      ordner('a', 'bereich:level'),
      ordner('b', 'ordner:a'),
      ordner('top', null),
      z({ t: 'name', key: 'a', name: 'Neu' }),
      platz([`karte:${U(1)}`], 'ordner:a'),
      platz([`karte:${U(1)}`], 'ordner:b'),
    ]);
    expect(o.ordner.get('a')).toMatchObject({ name: 'Neu', bereich: 'level' });
    expect(o.ordner.get('b')!.bereich).toBe('level');
    expect(o.ordner.get('top')!.bereich).toBeNull();
    expect(o.heimat.get(`karte:${U(1)}`)!.heimat).toBe('ordner:b');
  });

  it('a folder moved by a platz line: its parent is the newest home (K3); null is the root of its area', () => {
    const o = deriveOrdnung([
      ordner('a', 'bereich:level'),
      ordner('b', 'bereich:level'),
      platz(['ordner:b'], 'ordner:a'),
    ]);
    expect(o.ordner.get('b')!.eltern).toBe('ordner:a');
    const o2 = deriveOrdnung([ordner('a', 'bereich:level'), ordner('b', 'ordner:a'), platz(['ordner:b'], null)]);
    expect(o2.ordner.get('b')!.eltern).toBe('bereich:level');
  });

  it('confirm deep: proposal sub-folders and every "? prüfen" below lose their marks', () => {
    const o = deriveOrdnung([
      ordner('a', 'bereich:level', { vorschlag: true }),
      ordner('b', 'ordner:a', { vorschlag: true }),
      platz([`karte:${U(1)}`], 'ordner:b', { unsicher: true, herkunft: 'import' }),
      z({ t: 'ablage', ablage: 'l1', knoten: `karte:${U(2)}`, ordner: 'ordner:b', unsicher: true }),
      z({ t: 'bestaetigt', key: 'a', tief: true }),
    ]);
    expect(o.ordner.get('a')!.vorschlag).toBe(false);
    expect(o.ordner.get('b')!.vorschlag).toBe(false);
    expect(o.heimat.get(`karte:${U(1)}`)!.unsicher).toBe(false);
    expect(o.ablagen.get('l1')!.unsicher).toBe(false);
  });

  it('reject: proposal parts go, their content back home; a confirmed folder inside moves up (W3c)', () => {
    const o = deriveOrdnung([
      ordner('a', 'bereich:level', { vorschlag: true }),
      ordner('b', 'ordner:a', { vorschlag: true }),
      ordner('c', 'ordner:b'),
      platz([`karte:${U(1)}`], 'ordner:b'),
      platz([`karte:${U(2)}`], 'ordner:c'),
      z({ t: 'ablage', ablage: 'l1', knoten: `karte:${U(3)}`, ordner: 'ordner:a' }),
      z({ t: 'abgelehnt', key: 'a' }),
    ]);
    expect(o.ordner.get('a')!.weg).toBe(true);
    expect(o.ordner.get('b')!.weg).toBe(true);
    expect(o.ordner.get('c')).toMatchObject({ weg: false, eltern: 'bereich:level' });
    expect(o.heimat.has(`karte:${U(1)}`)).toBe(false);
    expect(o.heimat.get(`karte:${U(2)}`)!.heimat).toBe('ordner:c');
    expect(o.ablagen.size).toBe(0);
  });

  it('a confirmed folder cannot be rejected; dissolve and back', () => {
    const o = deriveOrdnung([ordner('a', 'bereich:level'), z({ t: 'abgelehnt', key: 'a' })]);
    expect(o.ordner.get('a')!.weg).toBe(false);
    const o2 = deriveOrdnung([ordner('a', 'bereich:level'), z({ t: 'aufgeloest', key: 'a' })]);
    expect(o2.ordner.get('a')!.weg).toBe(true);
    const o3 = deriveOrdnung([
      ordner('a', 'bereich:level'),
      z({ t: 'aufgeloest', key: 'a' }),
      z({ t: 'wieder', key: 'a' }),
    ]);
    expect(o3.ordner.get('a')!.weg).toBe(false);
  });

  it('a removed link is gone; a later step of a person takes "? prüfen" away', () => {
    const o = deriveOrdnung([
      ordner('a', 'bereich:level'),
      z({ t: 'ablage', ablage: 'l1', knoten: `karte:${U(1)}`, ordner: 'ordner:a' }),
      z({ t: 'ablage', ablage: 'l1', knoten: `karte:${U(1)}`, ordner: 'ordner:a', entfernt: true }),
      platz([`karte:${U(2)}`], 'ordner:a', { unsicher: true, herkunft: 'import' }),
      z({ t: 'folge', eltern: 'ordner:a', knoten: `karte:${U(2)}`, folge: [`karte:${U(2)}`] }),
    ]);
    expect(o.ablagen.size).toBe(0);
    expect(o.heimat.get(`karte:${U(2)}`)).toMatchObject({ unsicher: false, import: false });
  });

  it('review O1 W1: sorting one node keeps "? prüfen" and the import mark of its siblings', () => {
    const imp = { unsicher: true, herkunft: 'import' };
    const o = deriveOrdnung([
      ordner('a', 'bereich:level'),
      platz([`karte:${U(1)}`, `karte:${U(2)}`, `karte:${U(3)}`], 'ordner:a', imp),
      z({
        t: 'folge',
        eltern: 'ordner:a',
        knoten: `karte:${U(3)}`,
        folge: [`karte:${U(1)}`, `karte:${U(3)}`, `karte:${U(2)}`],
      }),
    ]);
    expect(o.heimat.get(`karte:${U(3)}`)).toMatchObject({ unsicher: false, import: false });
    expect(o.heimat.get(`karte:${U(1)}`)).toMatchObject({ unsicher: true, import: true });
    expect(o.heimat.get(`karte:${U(2)}`)).toMatchObject({ unsicher: true, import: true });
  });

  it('lines: foreign ones are skipped; names and keys', () => {
    expect(isOrdnungZeile({ id: 'x', ts: 't', t: 'unbekannt' })).toBe(false);
    expect(isOrdnungZeile({ id: 'x', ts: 't', t: 'platz', knoten: 'nein', heimat: null, folge: [] })).toBe(false);
    expect(normOrdnerName('  Ziele  ')).toBe('Ziele');
    expect(normOrdnerName('a\u0007b')).toEqual({ error: 'name: keine Steuerzeichen' });
    expect(normOrdnerName('x'.repeat(61))).toHaveProperty('error');
    expect(ordnerSlug('Straßen & Highway', () => false)).toBe('strassen-highway');
    expect(ordnerSlug('Ziele', (k) => k === 'ziele' || k === 'ziele-2')).toBe('ziele-3');
  });
});

describe('tree with folders', () => {
  const punkte = [punkt('lv-01'), punkt('lv-02'), punkt('lv-03'), punkt('auto-a', { bereich: 'autos' })];
  // Review b4: the category that waits for Joe is 'wait' (board-flow.ts), not 'joe'.
  const karten = [karte(1), karte(2, { category: 'wait' }), karte(3, { meilenstein: 'lv-01' })];

  it('without an order the tree is byte for byte the tree of before', () => {
    const vorher = JSON.stringify(baum({ punkte, karten }));
    expect(JSON.stringify(baum({ punkte, karten, zeilen: [] }))).toBe(vorher);
  });

  it('a node moves into its folder with what is below it; old ids stay; counts at home only', () => {
    const b = baum({
      punkte,
      karten,
      zeilen: [
        ordner('alt', 'bereich:level'),
        platz(['punkt:lv-01', `karte:${U(2)}`], 'ordner:alt'),
        z({ t: 'ablage', ablage: 'l1', knoten: `karte:${U(1)}`, ordner: 'ordner:alt' }),
      ],
    });
    expect(kinder(b, 'ordner:alt')).toEqual(['punkt:lv-01', `karte:${U(2)}`, 'ablage:l1']);
    expect(kinder(b, 'punkt:lv-01')).toEqual([`karte:${U(3)}`]);
    const o = find(b, 'ordner:alt')!;
    expect(o.zaehler).toEqual({ offen: 2, erledigt: 0 });
    expect(o.wartet).toBe(1);
    // A category the flow does not know ('joe') never counts.
    const alt = baum({
      punkte,
      karten: [karte(1), karte(2, { category: 'joe' })],
      zeilen: [ordner('alt', 'bereich:level'), platz(['punkt:lv-01', `karte:${U(2)}`], 'ordner:alt')],
    });
    expect(find(alt, 'ordner:alt')!.wartet).toBe(0);
    // An open decision waits too (card.wartet), whatever the category.
    const ent = baum({
      punkte,
      karten: [karte(1), karte(2, { category: 'run', wartet: true })],
      zeilen: [ordner('alt', 'bereich:level'), platz(['punkt:lv-01', `karte:${U(2)}`], 'ordner:alt')],
    });
    expect(find(ent, 'ordner:alt')!.wartet).toBe(1);
    expect(find(b, `karte:${U(1)}`)!.liegtAuch).toEqual(['ordner:alt']);
    expect(find(b, 'bereich:level')!.zaehler.offen).toBe(3);
    expect(b.summe.punkte).toBe(4);
  });

  it('a folder above the areas holds areas; an area cannot go into an area folder', () => {
    const b = baum({
      punkte,
      karten,
      zeilen: [
        ordner('oben', null),
        platz(['bereich:level'], 'ordner:oben'),
        ordner('x', 'bereich:autos'),
        platz(['bereich:autos'], 'ordner:x'),
      ],
    });
    expect(b.wurzeln.map((w) => w.key)).toContain('ordner:oben');
    expect(kinder(b, 'ordner:oben')).toEqual(['bereich:level']);
    expect(b.ordnungKonflikte).toEqual([{ knoten: 'bereich:autos', grund: 'Ordner liegt in einem anderen Bereich' }]);
  });

  it('conflicts: another area, a gone folder, a cycle; the node stays where the tree puts it', () => {
    const b = baum({
      punkte,
      karten,
      zeilen: [
        ordner('a', 'bereich:autos'),
        platz(['punkt:lv-02'], 'ordner:a'),
        ordner('weg', 'bereich:level'),
        z({ t: 'aufgeloest', key: 'weg' }),
        platz(['punkt:lv-03'], 'ordner:weg'),
        ordner('k1', 'bereich:level'),
        ordner('k2', 'ordner:k1'),
        platz(['ordner:k1'], 'ordner:k2'),
      ],
    });
    expect(kinder(b, 'bereich:level')).toEqual(expect.arrayContaining(['punkt:lv-02', 'punkt:lv-03']));
    expect(b.ordnungKonflikte!.map((k) => k.knoten).sort()).toEqual([
      'ordner:k1',
      'ordner:k2',
      'punkt:lv-02',
      'punkt:lv-03',
    ]);
  });

  it('depth: a seventh folder is a conflict', () => {
    const z7 = [ordner('t1', 'bereich:level')];
    for (let i = 2; i <= 7; i++) z7.push(ordner(`t${i}`, `ordner:t${i - 1}`));
    const b = baum({ punkte, karten, zeilen: z7 });
    expect(b.ordnungKonflikte!.map((k) => k.knoten)).toEqual(['ordner:t7']);
  });

  it('§11: a card under a point lives in a folder; the point shows one ↗ row; back home removes it', () => {
    const zeilen = [ordner('ziele', 'bereich:level'), platz([`karte:${U(3)}`], 'ordner:ziele')];
    const b = baum({ punkte, karten, zeilen });
    expect(kinder(b, 'ordner:ziele')).toEqual([`karte:${U(3)}`]);
    const heim = find(b, `heim:karte:${U(3)}`)!;
    expect(heim).toMatchObject({ art: 'verweis', ziel: `karte:${U(3)}`, heimat: 'ordner:ziele', haupt: false });
    expect(find(b, 'punkt:lv-01')!.inOrdnern).toBe(1);
    expect(find(b, 'punkt:lv-01')!.zaehler.offen).toBe(0);
    const zurueck = baum({ punkte, karten, zeilen: [...zeilen, platz([`karte:${U(3)}`], null)] });
    expect(find(zurueck, `heim:karte:${U(3)}`)).toBeUndefined();
    expect(kinder(zurueck, 'punkt:lv-01')).toEqual([`karte:${U(3)}`]);
  });

  it('K9: a new milestone in the same area keeps the card in its folder', () => {
    const zeilen = [ordner('ziele', 'bereich:level'), platz([`karte:${U(3)}`], 'ordner:ziele')];
    const k2 = [karte(1), karte(2), karte(3, { meilenstein: 'lv-02' })];
    const b = baum({ punkte, karten: k2, zeilen });
    expect(kinder(b, 'ordner:ziele')).toEqual([`karte:${U(3)}`]);
    expect(find(b, 'punkt:lv-02')!.inOrdnern).toBe(1);
    const k3 = [karte(1), karte(2), karte(3, { meilenstein: 'auto-a' })];
    const b3 = baum({ punkte, karten: k3, zeilen });
    expect(b3.ordnungKonflikte).toEqual([{ knoten: `karte:${U(3)}`, grund: 'Ordner liegt in einem anderen Bereich' }]);
  });

  it('lists: the newest list counts, the rest behind it, "Sonstiges" always last', () => {
    const b = baum({
      punkte,
      karten,
      zeilen: [
        ordner('sonst', 'bereich:level', { sonstiges: true }),
        ordner('a', 'bereich:level'),
        z({
          t: 'folge',
          eltern: 'bereich:level',
          folge: ['ordner:sonst', 'punkt:lv-03', 'ordner:a', 'punkt:gibts-nicht'],
        }),
      ],
    });
    const k = kinder(b, 'bereich:level');
    expect(k.slice(0, 2)).toEqual(['punkt:lv-03', 'ordner:a']);
    expect(k[k.length - 1]).toBe('ordner:sonst');
  });

  it('a proposal folder and "? prüfen" are marked', () => {
    const b = baum({
      punkte,
      karten,
      zeilen: [
        ordner('v', 'bereich:level', { vorschlag: true }),
        platz(['punkt:lv-02'], 'ordner:v', { unsicher: true, herkunft: 'import' }),
      ],
    });
    expect(find(b, 'ordner:v')!.vorschlag).toBe(true);
    expect(find(b, 'punkt:lv-02')!.unsicher).toBe(true);
  });
});
