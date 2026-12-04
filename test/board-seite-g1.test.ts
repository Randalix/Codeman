/**
 * @fileoverview Page builder G1, server (board-seite.ts): template names ("standard", "level"), the level blocks and the
 * options `sortiert`/`leiste` (whitelist, once only), `seiteFuer` (area list, the level transition, collection points,
 * standard), a project map with `seite: "level"`, and the way back: the parser of c5d1d63e3 reads the new forms as
 * "no list" or drops the unknown block.
 */
import { describe, expect, it } from 'vitest';
import { loadProjectMap } from '../src/board/board-projects.js';
import {
  LEVEL_PUNKT_RE,
  SAMMELPUNKT_RE,
  SEITE_VORLAGEN,
  STANDARD_SEITE,
  seiteFuer,
  seiteOf,
} from '../src/board/board-seite.js';
import { seiteOf as altSeiteOf } from './fixtures/board-seite-c5d1d63e.js';

const FELDER = [{ key: 'ziel' }];
const ids = (r: ReturnType<typeof seiteOf>) => (r.seite ?? []).map((a) => a.id);

describe('template names', () => {
  it('"level" is the level page: one column, map, pictures by metre, concept, key data, the old sections in mehr', () => {
    const r = seiteOf('level', FELDER);
    expect(r.warnungen).toEqual([]);
    expect(r.seite).toEqual([
      { id: 'kopf', baustein: 'kopf', leiste: false },
      { id: 'arbeit', baustein: 'arbeit' },
      { id: 'karte', baustein: 'karte' },
      { id: 'bilder', baustein: 'bilder', sortiert: 'm' },
      { id: 'konzept', baustein: 'konzept' },
      { id: 'eckdaten', baustein: 'eckdaten' },
      { id: 'mehr', baustein: 'mehr', inhalt: ['karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'] },
    ]);
  });
  it('"standard" is the standard page of G0a', () => {
    const r = seiteOf('standard', FELDER);
    expect(r.warnungen).toEqual([]);
    expect(r.seite).toEqual(STANDARD_SEITE);
  });
  it('the name is not case sensitive and blanks around it do not matter', () => {
    expect(seiteOf(' Level ', FELDER).seite).toEqual(seiteOf('level', FELDER).seite);
  });
  it('an unknown name is an invalid `seite`: the standard page with a warning', () => {
    for (const name of ['zauber', '', 'level2', '__proto__', 'constructor']) {
      const r = seiteOf(name, FELDER);
      expect(r.seite, name).toBeNull();
      expect(r.warnungen[0]).toMatch(/unbekannte Vorlage/);
    }
  });
  it('the templates are the only place that lists them', () => {
    expect(Object.keys(SEITE_VORLAGEN).sort()).toEqual(['kapitel', 'level', 'standard', 'standard-look']); // C-2: + kapitel; Q1: + standard-look
  });
});

describe('the level blocks and their options', () => {
  it('karte, konzept and eckdaten stand once (G1-2); the second falls away with a warning', () => {
    const r = seiteOf(
      ['karte', 'karte', 'konzept', 'konzept', 'eckdaten', 'eckdaten', 'bilder', 'bilder'].map((baustein) => ({
        baustein,
      })),
      FELDER
    );
    expect(ids(r)).toEqual(['karte', 'konzept', 'eckdaten', 'bilder', 'bilder-2']);
    expect(r.warnungen).toHaveLength(3);
  });
  it('`sortiert: "m"` only at bilder; another value or another block drops it', () => {
    const r = seiteOf(
      [
        { baustein: 'bilder', sortiert: 'm' },
        { baustein: 'bilder', sortiert: 'name' },
        { baustein: 'karte', sortiert: 'm' },
        { baustein: 'merkmale', sortiert: 'm' },
      ],
      FELDER
    );
    expect(r.seite!.map((a) => a.sortiert)).toEqual(['m', undefined, undefined, undefined]);
  });
  it('`leiste: false` only at kopf; true or a string drops it', () => {
    const r = seiteOf(
      [
        { baustein: 'kopf', leiste: false },
        { baustein: 'bilder', leiste: false },
        { baustein: 'karte', leiste: false },
      ],
      FELDER
    );
    expect(r.seite!.map((a) => a.leiste)).toEqual([false, undefined, undefined]);
    for (const v of [true, 'false', 0, null, {}])
      expect(seiteOf([{ baustein: 'kopf', leiste: v }], FELDER).seite![0].leiste, String(v)).toBeUndefined();
  });
  it('the options of a block are still the whitelist: anything else is dropped without a word', () => {
    const r = seiteOf(
      [{ baustein: 'karte', felder: ['ziel'], anordnung: 'tafel', inhalt: ['chat'], boese: 1 }],
      FELDER
    );
    expect(r.seite).toEqual([{ id: 'karte', baustein: 'karte' }]);
    expect(r.warnungen).toEqual([]);
  });
  it('a wrong block is dropped alone, the level blocks around it stay', () => {
    const r = seiteOf([{ baustein: 'karte' }, { baustein: 'zeitachse' }, { baustein: 'konzept' }], FELDER);
    expect(ids(r)).toEqual(['karte', 'konzept']);
    expect(r.warnungen).toHaveLength(1);
  });
  it('mehr does not hold what stands above (G0a-2) also for the old sections of a level list', () => {
    const r = seiteOf([{ baustein: 'karte' }, { baustein: 'verlauf' }, { baustein: 'mehr' }], FELDER);
    expect(r.seite![2].inhalt).toEqual(['karten', 'fragen', 'bezuege', 'chat', 'rechte']);
  });
});

describe('seiteFuer: which page a point gets', () => {
  const eigene = seiteOf([{ baustein: 'kopf' }, { baustein: 'merkmale' }], FELDER).seite;
  const level = seiteOf('level', FELDER).seite!;
  const standard = seiteOf('standard', FELDER).seite!;
  it('the area’s valid list wins', () => {
    // D: a list without "Arbeit jetzt" gets it under `kopf` (mitArbeit); a list that has it stays the same object.
    expect(seiteFuer('st-1', eigene).filter((a) => a.baustein !== 'arbeit')).toEqual(eigene);
    expect(seiteFuer('lv-07', eigene).filter((a) => a.baustein !== 'arbeit')).toEqual(eigene);
  });
  it('TRANSITION: a level point without a list gets the template level (this line is held by this test)', () => {
    expect(seiteFuer('lv-07', null)).toEqual(level);
    expect(seiteFuer('lv-01', [])).toEqual(level);
  });
  it('anything else without a list gets the standard page', () => {
    for (const key of ['st-1', 'lv-7', 'lv-007', 'auto-1', 'lv-x1', 'xlv-07'])
      expect(seiteFuer(key, null), key).toEqual(standard);
  });
  it('a collection point always gets the standard page, also in an area with a template or a list (G1-W1)', () => {
    for (const key of ['lv-6-10', 'lv-11-14', 'lv-1-5']) {
      expect(seiteFuer(key, null), key).toEqual(standard);
      expect(seiteFuer(key, level), key).toEqual(standard);
      expect(seiteFuer(key, eigene), key).toEqual(standard);
    }
  });
  it('the key shapes', () => {
    expect(LEVEL_PUNKT_RE.test('lv-07')).toBe(true);
    expect(LEVEL_PUNKT_RE.test('lv-6-10')).toBe(false);
    expect(SAMMELPUNKT_RE.test('lv-6-10')).toBe(true);
    expect(SAMMELPUNKT_RE.test('lv-07')).toBe(false);
    expect(SAMMELPUNKT_RE.test('lv-6-10-2')).toBe(false);
  });
});

describe('a project map with `seite: "level"`', () => {
  const karte = (seite: unknown) =>
    loadProjectMap({
      bereiche: [{ key: 'level', name: 'Level', ...(seite !== undefined ? { seite } : {}) }],
      meilensteine: [],
    });
  it('carries the resolved list; the warnings of an unknown name go into seiteWarnungen', () => {
    expect(karte('level').bereiche[0].seite!.map((a) => a.baustein)).toEqual([
      'kopf',
      'arbeit',
      'karte',
      'bilder',
      'konzept',
      'eckdaten',
      'mehr',
    ]);
    const bad = karte('levl').bereiche[0];
    expect(bad.seite).toBeNull();
    expect(bad.seiteWarnungen[0]).toMatch(/unbekannte Vorlage/);
  });
});

describe('the way back (A.5): the parser of c5d1d63e3', () => {
  it('reads `seite: "level"` as "no list": the standard page with a warning, nothing else changes', () => {
    const alt = altSeiteOf('level', FELDER);
    expect(alt.seite).toBeNull();
    expect(alt.warnungen).toHaveLength(1);
    expect(alt.warnungen[0]).toMatch(/keine Liste/);
  });
  it('drops the level blocks as unknown blocks and keeps the rest', () => {
    const alt = altSeiteOf(
      [
        { baustein: 'kopf', leiste: false },
        { baustein: 'karte' },
        { baustein: 'bilder', sortiert: 'm' },
        { baustein: 'konzept' },
      ],
      FELDER
    );
    expect(alt.seite!.map((a) => a.baustein)).toEqual(['kopf', 'bilder']);
    expect(alt.seite![0]).toEqual({ id: 'kopf', baustein: 'kopf' });
    expect(alt.seite![1]).toEqual({ id: 'bilder', baustein: 'bilder' });
    expect(alt.warnungen).toHaveLength(2);
  });
});
