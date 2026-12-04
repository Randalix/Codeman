/**
 * @fileoverview Q1 K5/K6 (Prüfer e49ecb38). K5: the reader of `felderLang` goes by NAME (MS_MEHRZEILIG), the writer by the definition: they
 * must stay the same set, so EVERY field definition with `mehrzeilig` from any source in the code has its key in MS_MEHRZEILIG. K6: where the
 * kind of a point comes from for the look stage in the browser: the tree node (`punktArt`, set on every point node; a page opens only through a
 * node), and where a node carries none the server's own answer decides (the profile carries `look` only for a point that has a stage).
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MS_FELDER_KAPITEL,
  MS_FELDER_LEVEL,
  MS_MEHRZEILIG,
  felderFuer,
  type MsFeldDef,
} from '../src/board/board-ms-info.js';
import { loadProjects } from '../src/board/board-projects.js';
import { deriveBaum } from '../src/board/board-baum.js';
import { BEZUGSARTEN } from '../src/board/board-projects.js';
import { seiteOf } from '../src/board/board-seite.js';
import type { Punkt } from '../src/board/board-punkte.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

describe("K5: the reader's set (MS_MEHRZEILIG, by name) equals the writer's (def.mehrzeilig)", () => {
  const quellen = (): { quelle: string; defs: readonly MsFeldDef[] }[] => {
    const aus: { quelle: string; defs: readonly MsFeldDef[] }[] = [
      { quelle: 'MS_FELDER_LEVEL', defs: MS_FELDER_LEVEL },
      { quelle: 'MS_FELDER_KAPITEL', defs: MS_FELDER_KAPITEL },
      { quelle: 'felderFuer(kap-N)', defs: felderFuer('kap-3', null) },
      { quelle: 'felderFuer(lv-07)', defs: felderFuer('lv-07', null) },
    ];
    // The definitions board.json produces: `steckbrief_felder` of an area (feldDefs), with every key a config may try, `mehrzeilig` included.
    const p = loadProjects({
      projekte: {
        neon: {
          name: 'Neon',
          bereiche: [
            {
              key: 'a',
              name: 'A',
              steckbrief_felder: [
                { key: 'konzept', label: 'K', max: 2000, mehrzeilig: true },
                { key: 'eigen', label: 'E', max: 300, mehrzeilig: true },
                { key: 'story', label: 'S' },
              ],
            },
          ],
          meilensteine: [{ key: 'm', bereich: 'a', name: 'M' }],
        },
      },
    } as never);
    for (const pr of p.list)
      for (const b of pr.bereiche)
        aus.push({ quelle: `board.json ${pr.key}/${b.key}`, defs: b.steckbriefFelder ?? [] });
    return aus;
  };

  it('every definition with `mehrzeilig: true`, from every code source and from board.json, has its key in MS_MEHRZEILIG', () => {
    const alle = quellen();
    expect(alle.length).toBeGreaterThanOrEqual(5);
    for (const { quelle, defs } of alle)
      for (const d of defs) if (d.mehrzeilig) expect(MS_MEHRZEILIG.has(d.key), `${quelle}: ${d.key}`).toBe(true);
  });
  it('board.json cannot declare `mehrzeilig` at all (so a config can never make writer and reader differ)', () => {
    const board = quellen().find((q) => q.quelle === 'board.json neon/a')!;
    expect(board.defs.map((d) => d.key)).toEqual(['konzept', 'eigen', 'story']);
    expect(board.defs.every((d) => !d.mehrzeilig)).toBe(true);
  });
  it('MS_MEHRZEILIG is exactly the keys of the definitions that have it (derived, not a second list)', () => {
    expect([...MS_MEHRZEILIG].sort()).toEqual(
      MS_FELDER_KAPITEL.filter((f) => f.mehrzeilig)
        .map((f) => f.key)
        .sort()
    );
  });
});

describe('K6: the kind of a point for the look stage in the browser', () => {
  const punkt = (key: string, art: string, over: Partial<Punkt> = {}): Punkt =>
    ({
      key,
      art,
      name: key,
      bereich: 'autos',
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
    }) as never;

  it('every point node the tree makes carries `punktArt`: store points of every kind, a Taskwarrior-only milestone, a sub-point, a place', () => {
    const baum = deriveBaum({
      projekt: {
        key: 'neon',
        name: 'Neon',
        bereiche: [{ key: 'autos', name: 'Autos', abteilungen: [] }] as never,
        bezugsarten: BEZUGSARTEN.map((a) => ({ ...a })),
      },
      map: {
        bereiche: [
          {
            key: 'autos',
            meilensteine: [
              { key: 'au-tw', name: 'Nur TW', bereich: 'autos', status: 'offen', quelle: 'tw', karten: [], teile: [] },
            ],
          },
        ],
        ohneBereich: { meilensteine: [], karten: [] },
      } as never,
      punkte: [
        punkt('au-a', 'meilenstein'),
        punkt('au-a-look', 'unterpunkt', { eltern: 'au-a' }),
        punkt('au-lose', 'punkt'),
        punkt('au-stelle', 'stelle'),
        punkt('au-b-x', 'punkt', { eltern: 'au-b' }),
      ],
      karten: [],
      beziehungen: [],
    } as never);
    const knoten: { id: string; punktArt: string | null }[] = [];
    const geh = (n: { id: string; punktArt: string | null; kinder?: unknown[] }) => {
      if (n.id.startsWith('punkt:')) knoten.push(n);
      for (const k of (n.kinder ?? []) as (typeof n)[]) geh(k);
    };
    for (const w of baum.wurzeln) geh(w as never);
    expect(knoten.map((k) => k.id.slice(6)).sort()).toEqual(
      expect.arrayContaining(['au-a', 'au-a-look', 'au-lose', 'au-stelle', 'au-tw'])
    );
    for (const k of knoten) expect(typeof k.punktArt, k.id).toBe('string');
    expect(knoten.find((k) => k.id === 'punkt:au-a-look')!.punktArt).toBe('unterpunkt');
    expect(knoten.find((k) => k.id === 'punkt:au-tw')!.punktArt).toBe('meilenstein');
  });

  it('a page opens ONLY through a tree node: no node, no page (so every page has a node to take the kind from)', () => {
    const src = pub('board-punkt-ui.js');
    expect(src).toMatch(
      /const hit = PUNKT_SEITE_KEY_RE\.test\(key\) \? this\._boardPunktZeile\(key\) : null;\s*if \(!hit\) \{/
    );
    expect(src).toMatch(/Den Punkt \$\{key\} gibt es im Baum nicht/);
    expect(pub('board-seite-ui.js')).toMatch(/ctx\.n\?\.punktArt/);
  });

  // The rendered head, with and without the node's kind.
  const seiteLook = () => JSON.parse(JSON.stringify(seiteOf('standard-look', []).seite));
  function app() {
    const win = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' })
      .window as any;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-seite-ui.js', 'board-look-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp;`
    );
    const a = Object.create(win.__App.prototype);
    a._boardSeiteListe = () => seiteLook();
    a._boardSteckbriefLoad = () => undefined;
    return a;
  }
  /** What the server's profile answer is for the two kinds on a `nur-unterpunkte` page (test/routes/board-abnahme-routes.test.ts, P2): a milestone has no `look`, a sub-point has. */
  const antwort = (key: string, mitLook: boolean) => ({
    key,
    data: {
      projekt: 'neon',
      key,
      ...(mitLook ? { look: { stufe: 'offen', aktuell: null, abnahme: null, rueckgaengigBis: null } } : {}),
    },
  });
  const kopf = (a: any, n: Record<string, unknown>, key: string, mitLook: boolean) => {
    a._board = { steckbrief: antwort(key, mitLook) };
    return a._boardLookKopfEl(n, null);
  };

  it("a sub-point WITHOUT a kind on its node: the look line (the server's answer carries `look`)", () => {
    const a = app();
    const z = kopf(a, { id: 'punkt:au-sedan-look' }, 'au-sedan-look', true);
    expect(z).not.toBeNull();
    expect(z.querySelector('.pb-look-pille')!.textContent).toMatch(/^Look: /);
  });
  it("a milestone WITHOUT a kind on its node: no look line (the server's answer has no `look`)", () => {
    expect(kopf(app(), { id: 'punkt:au-sedan' }, 'au-sedan', false)).toBeNull();
  });
  it('with the kind on the node the twin decides, and a stale answer cannot show a line on a milestone', () => {
    const a = app();
    expect(kopf(a, { id: 'punkt:au-sedan', punktArt: 'meilenstein' }, 'au-sedan', true)).toBeNull();
    expect(kopf(a, { id: 'punkt:au-sedan-look', punktArt: 'unterpunkt' }, 'au-sedan-look', true)).not.toBeNull();
  });
  it('the marks at a picture follow the same source: no node kind, a stage in the answer → marks; no stage → none; a milestone node → none', () => {
    const a = app();
    const mitKandidat = {
      stufe: 'kandidat',
      aktuell: { id: 'k1', stufe: 'kandidat', bild: 'b1', at: '2026-12-04T10:00:00Z' },
      abnahme: null,
      rueckgaengigBis: null,
    };
    a._board = { steckbrief: { key: 'au-sedan-look', data: { look: mitKandidat } } };
    expect(a._boardLookBildMarke('b1', seiteLook(), undefined)).not.toBeNull();
    expect(a._boardLookBildMarke('b1', seiteLook(), 'unterpunkt')).not.toBeNull();
    expect(a._boardLookBildMarke('b1', seiteLook(), 'meilenstein')).toBeNull();
    a._board = { steckbrief: { key: 'au-sedan', data: {} } };
    expect(a._boardLookBildMarke('b1', seiteLook(), undefined)).toBeNull();
  });
});
