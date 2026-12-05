/**
 * @fileoverview Choreo head v2 (Levelkarte Nachtrag 8 and 9, reviews K25-K27, K38; field list version 2 = board-workflow/choreo-json-felder-kopie-bda0bacd.md): the fixture is built
 * from that list (every field, every form). One place tells v1 (a file WITH `dev_sha`: read as it always was, no new note) from v2 (without it: every missing field is named).
 * Server: types and `null`, a wrong type is left out and named, the new fields, `dateien` (a different name is a note, never a path to follow), the contradiction of
 * `daten_ausserhalb_repo`, `legende` with G and `farbe: null`, `muster.G` (K27). Page: "Werkzeug <9> (<branch>)", "Werkzeug: git unbekannt", "Werkzeug schmutzig" (red, K26), the data
 * lines of both cases and the unclear one (K38), "gleich dev: nein" in the warning colour, nothing of `daten_dev_sha` where the data lie outside the repo, and the grey "Feld … fehlt" notes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { JSDOM } from 'jsdom';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHOREO_PFLICHT_V2, choreoVersion, pruefeChoreo } from '../src/board/board-levelkarte-choreo.js';
import { pngKopf } from '../src/board/board-levelkarte.js';
import { registerBoardLevelkarteRoutes } from '../src/web/routes/board-levelkarte-routes.js';

const SHA40 = 'a'.repeat(40);
const SHA40B = 'b'.repeat(40);
const SHA16 = '0123456789abcdef';
const FEST = { ebene: 'L07_choreo.png', band: 'L07_choreo_band.png' };

/** A v2 file as the field list (Fassung 2) describes it: every field, no `dev_sha`. */
const V2 = (): Record<string, unknown> => ({
  level: 7,
  karte: 'Stadtrand',
  werkzeug_sha: SHA40,
  werkzeug_branch: 'feat/choreo',
  daten_dev_sha: SHA40B,
  daten_gleich_dev: true,
  schmutzig: false,
  daten_ausserhalb_repo: false,
  input_sha_gespeichert: SHA16,
  input_sha_berechnet: SHA16,
  export: 'L07_strecke.json',
  dateien: { ebene: 'L07_choreo.png', bild: 'L07_choreo_bild.png', band: 'L07_choreo_band.png' },
  levelkarte_transform: 'Neon/levelkarten/L07/transform.json',
  bild_px: [1784, 4096],
  hinweise: [],
  veraltet: false,
  kennzahlen: {
    laenge_m: 5200.4,
    szene_m: 5000,
    abschnitte: 12,
    autos: 40,
    luecken: 2,
    luecken_summe_m: 300,
    luecke_max_m: 260,
    luecken_ueber_250: [[100, 360]],
    linie_kmh_min: 20,
    linie_kmh_max: 180,
    bremsstellen: 3,
    bremsstellen_liste: [[1000, 1100, 35]],
    zeit_im_bremsen_pct: 7.25,
    aktive_bots_max: 9,
    autos_gegenrichtung: 4,
    ohne_gegenverkehr_strecken: [[2000, 2300]],
    ohne_gegenverkehr_laengste_m: 300,
    muster: { U: 3, E: 2, B: 1, V: 1, R: 2, G: 1, P: 0, '?': 1 },
  },
  legende: [
    {
      art: 'typ',
      farbe: '#ff50c8',
      farbe_bis: null,
      text: 'Gegenverkehr-Welle',
      symbol: 'quadrat',
      typ: 'G',
      von: null,
      bis: null,
      einheit: null,
    },
  ],
  linie_quelle: { datei: 'L07_linie.json', input_sha: SHA16 },
  autos: [],
  abschnitte: [],
  erzeugt: '2026-12-05 09:30:00',
  dauer_s: 12.5,
});
/** A file of the form before the rebuild: WITH `dev_sha`, none of the new fields. */
const V1 = (): Record<string, unknown> => {
  const o = V2();
  for (const f of [
    'werkzeug_sha',
    'werkzeug_branch',
    'daten_dev_sha',
    'daten_gleich_dev',
    'schmutzig',
    'daten_ausserhalb_repo',
  ])
    delete o[f];
  return { ...o, dev_sha: SHA40 };
};
const mit = (o: Record<string, unknown>, ...weg: string[]) => {
  const x = { ...V2(), ...o };
  for (const w of weg) delete x[w];
  return x;
};
const p = (raw: unknown) => pruefeChoreo(raw, FEST)!;

describe('v1 or v2: decided in ONE place', () => {
  it('a file WITH `dev_sha` is v1, a file without it is v2', () => {
    expect(choreoVersion(V1())).toBe(1);
    expect(choreoVersion(V2())).toBe(2);
    expect(p(V1()).v).toBe(1);
    expect(p(V2()).v).toBe(2);
  });
  it('`dev_sha` of any value or type makes it v1 (it is there); `dev_sha: undefined` does not', () => {
    expect(choreoVersion({ ...V2(), dev_sha: 'x' })).toBe(1);
    expect(choreoVersion({ ...V2(), dev_sha: null })).toBe(1);
    expect(choreoVersion({ ...V2(), dev_sha: undefined })).toBe(2);
  });
  it('the decision stands in the code once: `choreoVersion` is the only place that looks at `dev_sha` to tell the forms apart', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'board', 'board-levelkarte-choreo.ts'), 'utf8');
    expect(src.match(/choreoVersion\(/g)!.length).toBe(2); // the definition and its one use
    const ui = readFileSync(join(__dirname, '..', 'src', 'web', 'public', 'board-levelkarte-ui.js'), 'utf8');
    expect(ui).not.toMatch(/choreoVersion/);
    expect(ui).toMatch(/choreo\?\.v === 2/);
  });
});

describe('v1: read as it always was, no new note (N8, N9, K25)', () => {
  it('a v1 file shows "Stand <dev_sha>" data as before, names none of the new fields, and none of the K25 fields when missing', () => {
    const d = p(V1());
    expect(d.kopf.dev_sha).toBe(SHA40);
    expect(d.fehlendKopf).toEqual([]);
    expect(d.kopfHinweise).toEqual([]);
    expect(d.ungueltig).toEqual([]);
    const weg = p(
      mit(
        { dev_sha: SHA40 },
        'werkzeug_sha',
        'export',
        'dateien',
        'levelkarte_transform',
        'bild_px',
        'hinweise',
        'veraltet',
        'legende',
        'linie_quelle',
        'autos',
        'abschnitte',
        'daten_ausserhalb_repo'
      )
    );
    expect(weg.fehlendKopf).toEqual([]);
  });
  it('a v1 file still names what it always named when missing: level, karte, erzeugt, dauer_s (and dev_sha only by its own wrong type)', () => {
    const d = p({ ...V1(), level: undefined, karte: undefined, erzeugt: undefined, dauer_s: undefined });
    expect(d.fehlendKopf).toEqual(['level', 'karte', 'erzeugt', 'dauer_s']);
    expect(p({ ...V1(), dev_sha: 'x' }).ungueltig).toEqual(['dev_sha']);
  });
  it('the new fields in a v1 file are not read (no value, no wrong-type note)', () => {
    const d = p({ ...V1(), werkzeug_sha: 7, schmutzig: 'x' });
    expect(d.kopf.werkzeug_sha).toBeUndefined();
    expect(d.ungueltig).toEqual([]);
  });
});

describe('v1/v2 border: the KEY `dev_sha` decides (Prüfer note), the same deletions as the old head test', () => {
  it('v1: `dev_sha` there but of a wrong type, or null: the file STAYS v1 (never quietly v2), `dev_sha` is left out and named as always, no new note', () => {
    for (const w of ['x', 7, null, 'A'.repeat(40)]) {
      const d = p({ ...V1(), dev_sha: w });
      expect(d.v, String(w)).toBe(1);
      expect(d.ungueltig).toEqual(['dev_sha']);
      expect(d.kopf.dev_sha).toBeUndefined();
      expect(d.fehlendKopf).toEqual([]);
      expect(d.kopfHinweise).toEqual([]);
      const el = kopf({ ...V1(), dev_sha: w });
      expect(el.querySelector('.pb-lk-feld-fehlt')).toBeNull();
      expect(zeilen(el).join('\n')).not.toContain('Werkzeug');
    }
  });
  it('v2 with exactly the old deletions (karte, dauer_s, dev_sha) on a v2 fixture: "Feld karte fehlt" and "Feld dauer_s fehlt" stand, NO note about dev_sha, never "undefined"', () => {
    const roh = V2();
    delete roh.dauer_s;
    delete roh.dev_sha;
    delete roh.karte;
    const el = kopf(roh);
    const fehlt = [...el.querySelectorAll('.pb-lk-feld-fehlt')].map((e) => e.textContent);
    expect(fehlt).toContain('Feld karte fehlt');
    expect(fehlt).toContain('Feld dauer_s fehlt');
    expect(fehlt.join('\n')).not.toContain('dev_sha');
    expect(el.textContent).not.toContain('undefined');
    expect(el.textContent).not.toContain('dev_sha');
    // the whole head line, word for word: no ", Stand", the date of the file, and the new tool/data lines under it
    expect(el.querySelector('.pb-lk-choreo-zeile')!.textContent).toBe('Choreografie L07, erzeugt 2026-12-05 09:30:00');
    expect(el.querySelector('.pb-lk-choreo-zeile')!.textContent).not.toContain(', Stand');
  });
  it('an undefined `dev_sha` (no key) is v2', () => {
    expect(choreoVersion({ ...V2(), dev_sha: undefined })).toBe(2);
  });
});

describe('`levelkarte_transform` is only checked: a text (one line, at most 300 characters), never opened, never shown, never used to place anything (w1: the field list rules)', () => {
  it('a path as text is fine and is not kept; an object, a list, a number, two lines or 301 characters is a wrong type: left out and named', () => {
    expect(p(mit({ levelkarte_transform: '/etc/passwd' })).ungueltig).toEqual([]);
    expect(p(mit({ levelkarte_transform: '/etc/passwd' })).kopf).not.toHaveProperty('levelkarte_transform');
    for (const w of [{}, { pfad: 'x' }, ['x'], 7, 'a\nb', 'x'.repeat(301), '']) {
      const d = p(mit({ levelkarte_transform: w }));
      expect(d.ungueltig, JSON.stringify(w)).toEqual(['levelkarte_transform']);
      expect(d.fehlendKopf).toEqual([]);
    }
    expect(p(mit({ levelkarte_transform: 'x'.repeat(300) })).ungueltig).toEqual([]);
  });
  it('the path is never opened: the checking module imports no file module, and no other file of the board names the field (nothing can read it)', () => {
    const root = join(__dirname, '..', 'src');
    const choreo = readFileSync(join(root, 'board', 'board-levelkarte-choreo.ts'), 'utf8');
    expect(choreo).not.toMatch(/from 'node:(fs|path|child_process)/);
    for (const f of [
      'board/board-levelkarte.ts',
      'web/routes/board-levelkarte-routes.ts',
      'web/public/board-levelkarte-ui.js',
      'web/public/board-levelseite-ui.js',
    ])
      expect(readFileSync(join(root, f), 'utf8'), f).not.toContain('levelkarte_transform');
  });
  it('through the route: a path that points anywhere is neither opened nor shown (the answer does not contain it)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lk-transform-'));
    try {
      cpSync(new URL('./fixtures/levelkarten/', import.meta.url).pathname, root, { recursive: true });
      cpSync(join(root, 'L07', 'L07.png'), join(root, 'L07', 'L07_choreo.png'));
      writeFileSync(
        join(root, 'L07', 'L07_choreo.json'),
        JSON.stringify(mit({ levelkarte_transform: '../../../../etc/passwd' }))
      );
      const app = Fastify();
      registerBoardLevelkarteRoutes(app, { levelkarten: () => root });
      await app.ready();
      const r = await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07/ebene/choreo' });
      expect(r.statusCode).toBe(200);
      expect(r.body).not.toContain('etc/passwd');
      await app.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('v2: the new head (N8 §1, N9)', () => {
  it('every field of the list: read as given, nothing missing, nothing wrong, no note', () => {
    const d = p(V2());
    expect(d.kopf).toMatchObject({
      level: 7,
      werkzeug_sha: SHA40,
      werkzeug_branch: 'feat/choreo',
      daten_dev_sha: SHA40B,
      daten_gleich_dev: true,
      schmutzig: false,
      daten_ausserhalb_repo: false,
    });
    expect(d.kopf.dev_sha).toBeUndefined();
    expect(d.fehlendKopf).toEqual([]);
    expect(d.fehlend).toEqual([]);
    expect(d.kopfHinweise).toEqual([]);
    expect(d.ungueltig).toEqual([]);
  });
  it('`dev_sha` is no longer required: a new file without it gets NO note about it', () => {
    expect(p(V2()).fehlendKopf).not.toContain('dev_sha');
  });
  it('every `null` that the list allows is a value, not a missing field and no wrong type', () => {
    const d = p(mit({ werkzeug_sha: null, werkzeug_branch: null, daten_dev_sha: null, daten_gleich_dev: null }));
    expect(d.kopf).toMatchObject({
      werkzeug_sha: null,
      werkzeug_branch: null,
      daten_dev_sha: null,
      daten_gleich_dev: null,
    });
    expect(d.fehlendKopf).toEqual([]);
    expect(d.ungueltig).toEqual([]);
  });
  it.each([
    ['werkzeug_sha', 7],
    ['werkzeug_sha', 'abc'],
    ['werkzeug_sha', 'A'.repeat(40)],
    ['werkzeug_branch', 7],
    ['werkzeug_branch', 'a\nb'],
    ['daten_dev_sha', 'zz'],
    ['daten_dev_sha', 123],
    ['daten_gleich_dev', 'ja'],
    ['daten_gleich_dev', 1],
    ['schmutzig', null],
    ['schmutzig', 'x'],
    ['daten_ausserhalb_repo', null],
    ['daten_ausserhalb_repo', 'x'],
    ['export', 7],
    ['export', 'a\nb'],
    ['export', 'x'.repeat(201)],
    ['dateien', 'x'],
    ['dateien', { ebene: 'a.png' }],
    ['levelkarte_transform', 7],
  ])('a wrong type of %s (%j): left out and named, the rest stands; it is not "missing"', (feld, wert) => {
    const d = p(mit({ [feld]: wert }));
    expect(d.ungueltig).toEqual([feld]);
    expect(d.fehlendKopf).not.toContain(feld);
    expect((d.kopf as Record<string, unknown>)[feld]).toBeUndefined();
    expect(d.kopf.level).toBe(7);
  });
  it('K25: every field of the list that is missing in v2 is named (none stays quiet), in the order of the list; `kennzahlen` is named by `fehlend`', () => {
    for (const f of CHOREO_PFLICHT_V2) {
      const d = p(mit({}, f));
      expect(d.fehlendKopf, f).toEqual([f]);
    }
    const alle = p({ level: 7 } as never);
    expect(alle.fehlendKopf).toEqual(CHOREO_PFLICHT_V2.filter((f) => f !== 'level'));
    expect(alle.fehlend).toEqual(['kennzahlen']);
    expect(CHOREO_PFLICHT_V2).toEqual([
      'level',
      'karte',
      'werkzeug_sha',
      'werkzeug_branch',
      'daten_dev_sha',
      'daten_gleich_dev',
      'schmutzig',
      'daten_ausserhalb_repo',
      'input_sha_gespeichert',
      'input_sha_berechnet',
      'export',
      'dateien',
      'levelkarte_transform',
      'bild_px',
      'hinweise',
      'veraltet',
      'legende',
      'linie_quelle',
      'autos',
      'abschnitte',
      'erzeugt',
      'dauer_s',
    ]);
  });
  it('K25: `hinweise` and `autos` may be empty lists (not missing); `export`, `levelkarte_transform` and `dateien` are only checked, never kept as values for placing', () => {
    const d = p(mit({ hinweise: [], autos: [], abschnitte: [] }));
    expect(d.fehlendKopf).toEqual([]);
    expect(d.kopf).not.toHaveProperty('export');
    expect(d.kopf).not.toHaveProperty('levelkarte_transform');
    expect(d.kopf).not.toHaveProperty('dateien');
  });
  it('K25: `legende` missing: the fixed values and the note (`legende.z` stays "fehlt" for the page, the head names the field)', () => {
    const d = p(mit({}, 'legende'));
    expect(d.legende.z).toBe('fehlt');
    expect(d.fehlendKopf).toEqual(['legende']);
    expect(p({ ...V1(), legende: undefined }).fehlendKopf).toEqual([]);
  });
});

describe('N8 §3: `dateien` never leads the board to another file', () => {
  it('a different name for `ebene` or `band` gives a grey note naming both; `bild` is not read; the fixed names give none', () => {
    expect(
      p(mit({ dateien: { ebene: 'L07_choreo.png', bild: 'was-auch-immer.png', band: 'L07_choreo_band.png' } }))
        .kopfHinweise
    ).toEqual([]);
    expect(
      p(mit({ dateien: { ebene: 'L07_andere.png', bild: 'b.png', band: 'L07_choreo_band.png' } })).kopfHinweise
    ).toEqual(['dateien nennt L07_andere.png, das Board liest L07_choreo.png']);
    expect(
      p(mit({ dateien: { ebene: 'L07_choreo.png', bild: 'b.png', band: '../../etc/passwd' } })).kopfHinweise
    ).toEqual(['dateien nennt ../../etc/passwd, das Board liest L07_choreo_band.png']);
  });
  it('without the fixed names given (a caller that does not know them) there is no note; a name over the limit is cut in the note', () => {
    expect(pruefeChoreo(mit({ dateien: { ebene: 'x.png', bild: 'b', band: 'y.png' } }))!.kopfHinweise).toEqual([]);
    const lang = p(mit({ dateien: { ebene: 'e'.repeat(300), bild: 'b', band: 'L07_choreo_band.png' } }))
      .kopfHinweise[0];
    expect(lang.length).toBeLessThan(200);
  });
});

describe('N9: `daten_ausserhalb_repo`', () => {
  it('true with `daten_gleich_dev` null: no note; the head holds the flag (the page then shows grey text and no data sha)', () => {
    const d = p(mit({ daten_ausserhalb_repo: true, daten_gleich_dev: null }));
    expect(d.kopf.daten_ausserhalb_repo).toBe(true);
    expect(d.kopfHinweise).toEqual([]);
  });
  it('true with `daten_gleich_dev` not null: the contradiction note; the value is kept in the file but the page does not show it', () => {
    for (const g of [true, false])
      expect(p(mit({ daten_ausserhalb_repo: true, daten_gleich_dev: g })).kopfHinweise).toEqual([
        'daten_gleich_dev widerspricht daten_ausserhalb_repo',
      ]);
  });
  it('false: as in N8, no note; a missing field is named in a v2 file and not in a v1 file', () => {
    expect(p(mit({ daten_ausserhalb_repo: false })).kopfHinweise).toEqual([]);
    expect(p(mit({}, 'daten_ausserhalb_repo')).fehlendKopf).toEqual(['daten_ausserhalb_repo']);
    expect(p(V1()).fehlendKopf).toEqual([]);
  });
});

describe('N8 §2 and K27: legend with G and `farbe: null`; `muster.G`', () => {
  const leg = (o: Record<string, unknown>) => ({
    art: 'typ',
    farbe: '#ff50c8',
    text: 'G',
    symbol: 'quadrat',
    typ: 'G',
    von: null,
    bis: null,
    einheit: null,
    ...o,
  });
  it('a legend entry of type G is valid (it no longer drops out as unreadable)', () => {
    const l = p(mit({ legende: [leg({})] })).legende;
    expect(l.z).toBe('ok');
    expect(l.eintraege).toHaveLength(1);
    expect(l.ungueltig).toEqual([]);
  });
  it('`farbe: null` and `farbe_bis: null` are valid: the entry is kept, no note', () => {
    const l = p(
      mit({
        legende: [
          leg({ farbe: null }),
          {
            ...leg({
              art: 'linie_tempo',
              typ: null,
              symbol: 'linie',
              von: 0,
              bis: 200,
              einheit: 'km/h',
              farbe: '#3c78ff',
            }),
            farbe_bis: null,
          },
        ],
      })
    ).legende;
    expect(l.eintraege.map((e) => e.farbe)).toEqual([null, '#3c78ff']);
    expect(l.eintraege[1].farbe_bis).toBeNull();
    expect(l.ungueltig).toEqual([]);
  });
  it('a missing `farbe` (no key) and a bad colour are still unreadable', () => {
    const o = leg({});
    delete (o as Record<string, unknown>).farbe;
    expect(p(mit({ legende: [o, leg({ farbe: 'rot' })] })).legende.ungueltig).toEqual([1, 2]);
  });
  it('K27: `kennzahlen.muster.G` is valid and kept; an unknown letter is still a wrong field', () => {
    const k = (m: unknown) => p(mit({ kennzahlen: { ...(V2().kennzahlen as object), muster: m } }));
    expect(k({ G: 2, U: 1 }).werte.muster).toEqual({ G: 2, U: 1 });
    expect(k({ G: 2, U: 1 }).ungueltig).toEqual([]);
    expect(k({ X: 1 }).ungueltig).toEqual(['kennzahlen.muster']);
  });
});

describe('the route passes the fixed names of the layer', () => {
  let app: FastifyInstance;
  let root: string;
  const FX = new URL('./fixtures/levelkarten/', import.meta.url).pathname;
  const f = (n: string) => join(root, 'L07', n);
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lk-kopf-v2-'));
    cpSync(FX, root, { recursive: true });
    expect((await pngKopf(f('L07.png')))!.breite).toBeGreaterThan(0);
    cpSync(f('L07.png'), f('L07_choreo.png'));
    app = Fastify();
    registerBoardLevelkarteRoutes(app, { levelkarten: () => root });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  it('a v2 file served by the route: the answer has v 2, the head, no missing field; another file name in `dateien` is a note (never followed)', async () => {
    writeFileSync(f('L07_choreo.json'), JSON.stringify(V2()));
    const ok = (await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07/ebene/choreo' })).json();
    expect(ok.choreo.v).toBe(2);
    expect(ok.choreo.kopf.werkzeug_sha).toBe(SHA40);
    expect(ok.choreo.fehlendKopf).toEqual([]);
    expect(ok.choreo.kopfHinweise).toEqual([]);
    writeFileSync(
      f('L07_choreo.json'),
      JSON.stringify(mit({ dateien: { ebene: 'andere.png', bild: 'b.png', band: 'L07_choreo_band.png' } }))
    );
    const j = (await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07/ebene/choreo' })).json();
    expect(j.choreo.kopfHinweise).toEqual(['dateien nennt andere.png, das Board liest L07_choreo.png']);
    writeFileSync(f('L07_choreo.json'), JSON.stringify(V1()));
    expect((await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07/ebene/choreo' })).json().choreo.v).toBe(
      1
    );
  });
});

// ─── The page ───────────────────────────────────────────────────────────────────────────────────────────────────────
const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js'].map(read).join('\n')}\nwindow.__kopf = boardLkChoreoKopf; window.__leg = boardLkChoreoLegende; window.__kenn = boardLkChoreoKennzahlen;`
  );
  return win;
}
const kopf = (raw: unknown) => {
  const win = boot();
  return win.__kopf(p(raw), 'L07') as HTMLElement;
};
const zeilen = (el: Element) => [...el.querySelectorAll('p')].map((x) => x.textContent);

describe('the page: the head of a v2 file', () => {
  it('the tool line and the data line: "Werkzeug <sha9> (<branch>)", "Daten <sha9> · gleich dev: ja"', () => {
    const el = kopf(V2());
    const z = zeilen(el);
    expect(z[0]).toBe('Choreografie L07 – Stadtrand, erzeugt 2026-12-05 09:30:00 (12,5 s)');
    expect(z).toContain(`Werkzeug ${SHA40.slice(0, 9)} (feat/choreo)`);
    expect(z).toContain(`Daten ${SHA40B.slice(0, 9)} · gleich dev: ja`);
    expect(z.join('\n')).not.toContain('Stand ');
    expect(el.querySelector('.pb-lk-feld-fehlt')).toBeNull();
  });
  it('null forms: "Werkzeug: git unbekannt", "Daten: git unbekannt · gleich dev: unbekannt"; a branch that is null leaves the bare sha', () => {
    const z = zeilen(
      kopf(mit({ werkzeug_sha: null, werkzeug_branch: null, daten_dev_sha: null, daten_gleich_dev: null }))
    );
    expect(z).toContain('Werkzeug: git unbekannt');
    expect(z).toContain('Daten: git unbekannt · gleich dev: unbekannt');
    expect(zeilen(kopf(mit({ werkzeug_branch: null }))).some((t) => t === `Werkzeug ${SHA40.slice(0, 9)}`)).toBe(true);
  });
  it('K26: "Werkzeug schmutzig" in red when `schmutzig` is true, nothing when false', () => {
    const el = kopf(mit({ schmutzig: true }));
    const s = el.querySelector('.pb-lk-werkzeug-schmutzig')!;
    expect(s.textContent).toBe('Werkzeug schmutzig');
    expect(s.classList.contains('pb-lk-rot')).toBe(true);
    expect(kopf(V2()).querySelector('.pb-lk-werkzeug-schmutzig')).toBeNull();
    expect(zeilen(kopf(V2())).join('\n')).not.toContain('schmutzig');
  });
  it('"gleich dev: nein" is in the warning colour, ja and unbekannt are not', () => {
    const nein = kopf(mit({ daten_gleich_dev: false })).querySelector('.pb-lk-daten span')!;
    expect(nein.textContent).toBe('nein');
    expect(nein.classList.contains('pb-lk-warn')).toBe(true);
    expect(kopf(V2()).querySelector('.pb-lk-daten span')!.classList.contains('pb-lk-warn')).toBe(false);
    expect(
      kopf(mit({ daten_gleich_dev: null }))
        .querySelector('.pb-lk-daten span')!
        .classList.contains('pb-lk-warn')
    ).toBe(false);
  });
  it('N9: data OUTSIDE the repo: grey text, NO sha of the data anywhere (also not shortened), no "gleich dev"', () => {
    const el = kopf(mit({ daten_ausserhalb_repo: true, daten_gleich_dev: null, daten_dev_sha: SHA40B }));
    const g = el.querySelector('.pb-lk-daten-aussen')!;
    expect(g.textContent).toBe('Daten außerhalb des Repos (kein git-Stand der Daten)');
    expect(g.classList.contains('pb-note')).toBe(true);
    expect(el.textContent).not.toContain(SHA40B.slice(0, 9));
    expect(el.textContent).not.toContain('gleich dev');
    expect(el.querySelector('.pb-lk-daten')).toBeNull();
  });
  it('N9: outside the repo AND `daten_gleich_dev` set: the same grey text, the contradiction note, the value not shown', () => {
    const el = kopf(mit({ daten_ausserhalb_repo: true, daten_gleich_dev: true }));
    expect(el.querySelector('.pb-lk-daten-aussen')!.textContent).toBe(
      'Daten außerhalb des Repos (kein git-Stand der Daten)'
    );
    expect(el.querySelector('.pb-lk-kopf-hinweis')!.textContent).toBe(
      'daten_gleich_dev widerspricht daten_ausserhalb_repo'
    );
    expect(el.textContent).not.toContain('gleich dev:');
  });
  it('K38: `daten_ausserhalb_repo` missing: "Daten <sha9> (ob im Repo: unklar)", "gleich dev: unbekannt" (even if the file says ja) and the note "Feld daten_ausserhalb_repo fehlt"; never like false', () => {
    const el = kopf(mit({ daten_gleich_dev: true }, 'daten_ausserhalb_repo'));
    const z = zeilen(el);
    expect(z).toContain(`Daten ${SHA40B.slice(0, 9)} (ob im Repo: unklar) · gleich dev: unbekannt`);
    expect(z).toContain('Feld daten_ausserhalb_repo fehlt');
    expect(z.join('\n')).not.toContain('gleich dev: ja');
  });
  it('K38: a wrong type (also null) is left out: the same unclear display and the "ungültig" note of the page, never like false', () => {
    for (const w of [null, 'x', 1]) {
      const win = boot();
      const d = p(mit({ daten_ausserhalb_repo: w }));
      const el = win.__kopf(d, 'L07') as HTMLElement;
      expect(zeilen(el), String(w)).toContain(
        `Daten ${SHA40B.slice(0, 9)} (ob im Repo: unklar) · gleich dev: unbekannt`
      );
      expect(d.ungueltig).toEqual(['daten_ausserhalb_repo']);
      const kenn = win.__kenn(d) as HTMLElement;
      expect(kenn.textContent).toContain('ungültig: daten_ausserhalb_repo');
    }
  });
  it('the grey "Feld <name> fehlt" notes of a v2 file: one per missing field, in the order of the list', () => {
    const el = kopf(mit({}, 'export', 'schmutzig', 'hinweise'));
    expect([...el.querySelectorAll('.pb-lk-feld-fehlt')].map((e) => e.textContent)).toEqual([
      'Feld schmutzig fehlt',
      'Feld export fehlt',
      'Feld hinweise fehlt',
    ]);
    expect(el.querySelector('.pb-lk-feld-fehlt')!.classList.contains('pb-note')).toBe(true);
  });
  it('`dateien` that names another file: a grey note; a v2 file without `dev_sha` is never told "Feld dev_sha fehlt"', () => {
    const el = kopf(mit({ dateien: { ebene: 'x.png', bild: 'b.png', band: 'L07_choreo_band.png' } }));
    expect(el.querySelector('.pb-lk-kopf-hinweis')!.textContent).toBe(
      'dateien nennt x.png, das Board liest L07_choreo.png'
    );
    expect(zeilen(kopf(V2())).join('\n')).not.toContain('dev_sha');
  });
});

describe('the page: a v1 file looks as before', () => {
  it('"Stand <dev_sha9>" in the line, none of the v2 lines, no note for the new fields', () => {
    const el = kopf(V1());
    const z = zeilen(el);
    expect(z[0]).toBe(`Choreografie L07 – Stadtrand, erzeugt 2026-12-05 09:30:00 (12,5 s), Stand ${SHA40.slice(0, 9)}`);
    expect(z.join('\n')).not.toContain('Werkzeug');
    expect(z.join('\n')).not.toContain('Daten');
    expect(el.querySelector('.pb-lk-feld-fehlt')).toBeNull();
  });
});

describe('the page: legend with G and `farbe: null`; the table of muster with G', () => {
  it('an entry with `farbe: null` shows only its text (no colour symbol, no note); an entry with G is listed', () => {
    const win = boot();
    const d = p(
      mit({
        legende: [
          {
            art: 'typ',
            farbe: null,
            farbe_bis: null,
            text: 'Gegenverkehr-Welle',
            symbol: 'quadrat',
            typ: 'G',
            von: null,
            bis: null,
            einheit: null,
          },
        ],
      })
    );
    const box = win.__leg(d) as HTMLElement;
    const li = box.querySelector('li[data-art="typ"]')!;
    expect(li.textContent).toBe('Gegenverkehr-Welle');
    expect(li.querySelector('svg, .pb-lk-leg-farbe, .pb-lk-leg-balken')).toBeNull();
    expect(box.querySelector('.pb-lk-leg-hinweis')).toBeNull();
  });
  it('the fixed legend (no `legende` in the file) has NO entry for G; the notes of the page name the missing field in the head', () => {
    const win = boot();
    const box = win.__leg(p(mit({}, 'legende'))) as HTMLElement;
    expect(
      [...box.querySelectorAll('li')].some(
        (l) => (l as HTMLElement).dataset.art === 'typ' && l.textContent?.includes('Gegenverkehr')
      )
    ).toBe(false);
    expect(box.querySelectorAll('li').length).toBeGreaterThan(5);
    expect(zeilen(kopf(mit({}, 'legende')))).toContain('Feld legende fehlt');
    expect(zeilen(kopf({ ...V1(), legende: undefined })).join('\n')).not.toContain('legende');
  });
  it('K27: `muster.G` is listed with its count; a G entry of the file gives its text, one with `farbe: null` no colour dot', () => {
    const win = boot();
    const d = p(
      mit({
        legende: [
          { art: 'typ', farbe: null, text: 'Welle', symbol: null, typ: 'G', von: null, bis: null, einheit: null },
        ],
      })
    );
    const kenn = win.__kenn(d) as HTMLElement;
    const g = [...kenn.querySelectorAll('.pb-lk-muster')].find((x) => x.textContent?.startsWith('G'))!;
    expect(g.textContent).toBe('G Welle: 1');
    expect(g.querySelector('.pb-lk-leg-farbe')).toBeNull();
    const ohne = win.__kenn(p(V2())) as HTMLElement;
    const g2 = [...ohne.querySelectorAll('.pb-lk-muster')].find((x) => x.textContent?.startsWith('G'))!;
    expect(g2.textContent).toContain(': 1');
  });
});
