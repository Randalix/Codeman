/**
 * @fileoverview Paket C-2, the units: the chapter page (`seiteFuer` for `kap-N`, before the area's own page; the level rule `lv-NN` and
 * the collection points unchanged), `zustand` at a board.json milestone (one line of at most 40 characters, else left out with a
 * warning, never cut; carried through `startPunkte`), the tree (a point whose state begins "abgelöst" is marked; the parent point wins
 * over a folder and the assignment shows as a conflict; a parent in another area does not count, the folder rules), `board
 * meilensteine` with the project's area keys, the anchor `punkt`, and `slot --help` naming the characters of `--was`.
 */
import { describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import {
  SEITE_VORLAGEN,
  LEVEL_PUNKT_RE,
  seiteFuer,
  seiteOf,
  mitArbeit,
  type SeitenAbschnitt,
} from '../src/board/board-seite.js';
import { KAPITEL_PUNKT_RE } from '../src/board/board-ms-info.js';
import { loadProjects } from '../src/board/board-projects.js';
import { startPunkte, ZUSTAND_MAX, type Punkt } from '../src/board/board-punkte.js';
import { deriveBaum, type BaumKnoten } from '../src/board/board-baum.js';
import { deriveOrdnung, type OrdnungZeile } from '../src/board/board-ordnung.js';
import { BEZUGSARTEN } from '../src/board/board-projects.js';
import { ANKER_TEILE, ankerText, pruefeAnker } from '../src/board/board-ms-kommentar.js';
import { SLOT_WAS_BEREICHE, SLOT_WAS_RE } from '../src/board/board-store.js';
import { meilensteinBaum, registerBoardCommands } from '../src/cli-agent-board.js';
import type { BoardConfig } from '../src/board/tw-source.js';

const ids = (s: readonly SeitenAbschnitt[]) => s.map((a) => a.baustein);

describe('the chapter page', () => {
  it('the template `kapitel` is the list from the order; the block `anweisung` stands once', () => {
    expect(SEITE_VORLAGEN.kapitel.map((a) => a.baustein)).toEqual([
      'kopf',
      'merkmale',
      'anweisung',
      'arbeit',
      'kinder',
      'bilder',
      'mehr',
    ]);
    const r = seiteOf([{ baustein: 'anweisung' }, { baustein: 'anweisung' }], []);
    expect(ids(r.seite!)).toEqual(['anweisung']);
    expect(r.warnungen.join(' ')).toMatch(/anweisung steht nur einmal/);
  });
  it('seiteFuer gives `kap-N` the chapter page, also when the area names a page of its own (like a collection point)', () => {
    const eigene = seiteOf([{ baustein: 'kopf' }, { baustein: 'bilder' }], []).seite;
    expect(ids(seiteFuer('kap-3', eigene))).toEqual(ids(mitArbeit(seiteOf('kapitel', []).seite!)));
    expect(ids(seiteFuer('kap-3', null))).toEqual([
      'kopf',
      'merkmale',
      'anweisung',
      'arbeit',
      'kinder',
      'bilder',
      'mehr',
    ]);
    expect(ids(seiteFuer('kap-12', null))).toContain('anweisung');
  });
  it('other keys are untouched: a level keeps the level page, a collection point the standard page, an area its own page', () => {
    expect(ids(seiteFuer('lv-07', null))).toEqual(ids(mitArbeit(seiteOf('level', []).seite!)));
    expect(ids(seiteFuer('lv-11-14', null))).toEqual(ids(mitArbeit(seiteOf('standard', []).seite!)));
    const eigene = seiteOf([{ baustein: 'kopf' }, { baustein: 'bilder' }], []).seite;
    expect(ids(seiteFuer('kap-123', eigene))).toEqual(['kopf', 'arbeit', 'bilder']);
    expect(ids(seiteFuer('kapitel-3', null))).not.toContain('anweisung');
    expect(KAPITEL_PUNKT_RE.test('kap-3') && !KAPITEL_PUNKT_RE.test('kap-') && !KAPITEL_PUNKT_RE.test('kap-123')).toBe(
      true
    );
    expect(LEVEL_PUNKT_RE.test('lv-07')).toBe(true);
  });
});

describe('zustand at a board.json milestone (K10)', () => {
  const cfg = (zustand: unknown): BoardConfig =>
    ({
      projekte: {
        neon: {
          name: 'Neon',
          bereiche: [{ key: 'level', name: 'Level' }],
          meilensteine: [{ key: 'lv-11', bereich: 'level', name: 'Level 11', zustand }],
        },
      },
    }) as never;
  const lies = (zustand: unknown) => loadProjects(cfg(zustand)).list[0].meilensteine[0];

  it('one line up to the limit is kept and goes through `startPunkte` into the point', () => {
    expect(ZUSTAND_MAX).toBe(40);
    const m = lies('abgelöst durch kap-3');
    expect(m.zustand).toBe('abgelöst durch kap-3');
    expect(startPunkte(loadProjects(cfg('abgelöst durch kap-3')).list[0])[0].zustand).toBe('abgelöst durch kap-3');
    expect(lies('x'.repeat(40)).zustand).toBe('x'.repeat(40));
  });
  it('none, null and empty mean no state', () => {
    expect(lies(undefined).zustand).toBeNull();
    expect(lies(null).zustand).toBeNull();
    expect(lies('').zustand).toBeNull();
  });
  it('too long, several lines or no text: the field is left out with a warning, nothing is cut', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(lies('y'.repeat(41)).zustand).toBeNull();
      expect(lies('zwei\nZeilen').zustand).toBeNull();
      expect(lies(5).zustand).toBeNull();
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toMatch(/\[board\] meilenstein lv-11: zustand/);
    } finally {
      warn.mockRestore();
    }
  });
  it('an older reader ignores the key (the loader reads only the keys it knows)', () => {
    const m = lies('abgelöst durch kap-3') as unknown as Record<string, unknown>;
    expect(Object.keys(m)).toContain('zustand');
    // Reading a milestone without the key gives the same shape as before, with `zustand` null.
    expect(lies(undefined)).toMatchObject({ key: 'lv-11', name: 'Level 11', status: 'offen' });
  });
});

describe('the tree: abgelöst, Elternpunkt gilt, a foreign area', () => {
  let seq = 0;
  const z = (x: Record<string, unknown>): OrdnungZeile =>
    ({
      v: 1,
      id: `z${++seq}`,
      ts: `2026-12-03T12:${String(seq % 60).padStart(2, '0')}:00Z`,
      autor: null,
      ...x,
    }) as OrdnungZeile;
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
  const projekt = {
    key: 'neon',
    name: 'Neon',
    bereiche: [
      { key: 'level', name: 'Level', abteilungen: [] },
      { key: 'autos', name: 'Autos', abteilungen: [] },
    ] as never,
    bezugsarten: BEZUGSARTEN.map((a) => ({ ...a })),
  };
  const map = { bereiche: [], ohneBereich: { meilensteine: [], karten: [] } } as never;
  const baum = (punkte: Punkt[], zeilen?: OrdnungZeile[]) =>
    deriveBaum({
      projekt,
      map,
      punkte,
      karten: [],
      beziehungen: [],
      ...(zeilen ? { ordnung: deriveOrdnung(zeilen) } : {}),
    });
  const all = (k: BaumKnoten): BaumKnoten[] => [k, ...k.kinder.flatMap(all)];
  const find = (b: ReturnType<typeof baum>, key: string) => b.wurzeln.flatMap(all).find((k) => k.key === key);
  const elternVon = (b: ReturnType<typeof baum>, key: string) =>
    b.wurzeln.flatMap(all).find((k) => k.kinder.some((c) => c.key === key))?.key;
  const ordner = z({ t: 'ordner', key: 'ablage', name: 'Ablage', eltern: 'bereich:level', vorschlag: false });
  const platz = (knoten: string[]) => z({ t: 'platz', knoten, heimat: 'ordner:ablage', folgeVon: null, folge: [] });

  it('a point whose state begins "abgelöst" carries it (dimmed in the browser); other states do not', () => {
    const b = baum([
      punkt('lv-11', { zustand: 'abgelöst durch kap-3' }),
      punkt('lv-12', { zustand: 'Abgelöst durch kap-3' }),
      punkt('lv-13', { zustand: 'behoben' }),
      punkt('lv-14'),
    ]);
    expect(find(b, 'punkt:lv-11')!.abgeloest).toBe('abgelöst durch kap-3');
    expect(find(b, 'punkt:lv-12')!.abgeloest).toBe('Abgelöst durch kap-3');
    expect(find(b, 'punkt:lv-13')!.abgeloest).toBeUndefined();
    expect(find(b, 'punkt:lv-14')!.abgeloest).toBeUndefined();
  });
  it('the parent point wins over a folder (same area): the point stays under its parent, the folder does not show it, a conflict says so', () => {
    const b = baum(
      [punkt('audit'), punkt('absturz-a1', { art: 'punkt', eltern: 'audit' })],
      [ordner, platz(['punkt:absturz-a1'])]
    );
    expect(elternVon(b, 'punkt:absturz-a1')).toBe('punkt:audit');
    expect(find(b, 'ordner:ablage')!.kinder.map((k) => k.key)).toEqual([]);
    expect(b.ordnungKonflikte).toEqual([
      {
        knoten: 'punkt:absturz-a1',
        grund: 'steht im Ordner O ablage, gilt aber Elternpunkt P audit'.replace('O ablage', 'Ablage'),
      },
    ]);
    // No ↗ row either: the point did not leave its parent.
    expect(find(b, 'heim:punkt:absturz-a1')).toBeUndefined();
  });
  it('a parent in ANOTHER area does not count: the point stands under its own area and the folder rules as before', () => {
    const b = baum(
      [punkt('fremd', { bereich: 'autos' }), punkt('kind', { art: 'punkt', eltern: 'fremd', bereich: 'level' })],
      [ordner, platz(['punkt:kind'])]
    );
    expect(elternVon(b, 'punkt:kind')).toBe('ordner:ablage');
    expect(b.ordnungKonflikte ?? []).toEqual([]);
  });
  it('a point without a parent keeps its folder; a card in a folder is not a point with a parent', () => {
    const b = baum([punkt('lv-07')], [ordner, platz(['punkt:lv-07'])]);
    expect(elternVon(b, 'punkt:lv-07')).toBe('ordner:ablage');
    expect(b.ordnungKonflikte ?? []).toEqual([]);
  });
});

describe("`board meilensteine` with the project's area keys (C3f)", () => {
  const p = (key: string, over: Partial<Punkt> = {}): Punkt => ({
    key,
    art: 'meilenstein',
    name: key,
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
  const zeilen = (punkte: Punkt[], bereiche?: string[]) =>
    meilensteinBaum(punkte, bereiche).map(
      (z) => `${'  '.repeat(z.tiefe)}${z.p.key}${z.hinweis ? ` !${z.hinweis}` : ''}`
    );

  it('a parent whose "area" is no area of the project is no conflict, as on the server; without the keys it was', () => {
    const punkte = [p('vater', { bereich: 'stellen' }), p('kind', { eltern: 'vater', bereich: 'level' })];
    expect(zeilen(punkte, ['level', 'autos'])).toEqual(['vater', '  kind']);
    expect(zeilen(punkte)).toEqual(['vater', 'kind !eltern vater liegt im Bereich stellen, dieser Punkt in level']);
  });
  it('a parent in another real area is still a conflict', () => {
    const punkte = [p('vater', { bereich: 'autos' }), p('kind', { eltern: 'vater', bereich: 'level' })];
    expect(zeilen(punkte, ['level', 'autos'])[1]).toMatch(/kind !eltern vater liegt im Bereich autos/);
  });
});

describe('the anchor `punkt`', () => {
  const ctx = { laenge: null, kopieBekannt: () => false, teile: [] };
  it('is in the list of kinds and accepted without any place', () => {
    expect(ANKER_TEILE).toContain('punkt');
    expect(pruefeAnker({ teil: 'punkt' }, ctx)).toEqual({ anker: { teil: 'punkt' } });
    expect(ankerText({ teil: 'punkt' }, null)).toBe('zum ganzen Punkt');
  });
  it('a place on it is refused', () => {
    for (const extra of [{ ref: 'spieltyp' }, { m: 1 }, { m_bis: 2 }, { xz: [1, 2] }, { bild: 'x' }, { x: 0.5 }])
      expect('fehler' in pruefeAnker({ teil: 'punkt', ...extra }, ctx), JSON.stringify(extra)).toBe(true);
  });
});

describe('`slot --help` names the characters of --was (K12)', () => {
  const hilfe = () => {
    const program = new Command();
    registerBoardCommands(program.command('agent'));
    const board = program.commands[0].commands.find((c) => c.name() === 'board')!;
    const slot = board.commands.find((c) => c.name() === 'slot')!;
    return slot.options.find((o) => o.long === '--was')!.description;
  };
  it('the help lists exactly the classes the rule is built from, and says there is no blank', () => {
    const h = hilfe();
    for (const b of SLOT_WAS_BEREICHE) expect(h, b).toContain(b);
    expect(h).toMatch(/ohne Leerzeichen/);
    expect(h).toMatch(/1–24/);
  });
  it('every listed character is accepted by the rule, a blank and other characters are not (help and rule cannot drift apart)', () => {
    const beispiele = ['A', 'z', '7', 'ä', 'ö', 'ü', 'Ä', 'Ö', 'Ü', 'ß', '_', '.', '-'];
    for (const c of beispiele) expect(SLOT_WAS_RE.test(`a${c}b`), c).toBe(true);
    for (const c of [' ', '/', ':', '+', 'é', '\n']) expect(SLOT_WAS_RE.test(`a${c}b`), JSON.stringify(c)).toBe(false);
    expect(SLOT_WAS_RE.test('x'.repeat(24))).toBe(true);
    expect(SLOT_WAS_RE.test('x'.repeat(25))).toBe(false);
    expect(SLOT_WAS_RE.test('')).toBe(false);
  });
});
