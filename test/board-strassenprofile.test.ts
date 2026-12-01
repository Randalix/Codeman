/**
 * @fileoverview Road profiles (G2c, board-strassenprofile.ts): the check with its whitelist and limits (a bad profile falls
 * away alone, prototype keys are refused), reading the file like the level maps (off, missing, link out of the folder,
 * 1 MB, cache by mtime and size), and "Wo im Spiel" bundled on the server (a gap of 15 m stays one section, 15,1 m
 * splits; levels without a milestone are counted; 200 sections at most; the bundling runs against the CURRENT milestones).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MAX_ABSCHNITTE,
  MAX_PROFIL_BYTES,
  StrassenprofileLeser,
  imSpielAbschnitte,
  pruefeStrassenprofile,
  strasseAntwort,
} from '../src/board/board-strassenprofile.js';

const FIX = join(__dirname, 'fixtures', 'strassenprofile', 'strassenprofile.json');
const echt = () => JSON.parse(readFileSync(FIX, 'utf8'));
const profil = (over: Record<string, unknown> = {}) => ({
  gebaut: true,
  typ: 'st-test',
  breite: 8,
  gesamtbreite: 8,
  spuren: [
    { breite: 4, richtung: 'vor' },
    { breite: 4, richtung: 'gegen' },
  ],
  mittelstreifen: 0,
  gehweg: 0,
  standstreifen: 0,
  standstreifen_seite: 'keine',
  planke: null,
  laterne_abstand: 32,
  deck: false,
  tunnel: false,
  hang: false,
  ...over,
});
const datei = (profile: Record<string, unknown> = { a: profil() }, extra: Record<string, unknown> = {}) => ({
  v: 1,
  roads_md5: '70e80f0eebeb1f10182ea3eabb5c888a',
  erzeugt: '2026-12-01T10:41:58Z',
  profile,
  typ_zu_profil: { 'st-test': 'a' },
  wo_im_spiel: {},
  ...extra,
});
const ok = (raw: unknown) => {
  const r = pruefeStrassenprofile(raw);
  if (!('datei' in r)) throw new Error(`abgelehnt: ${r.fehler}`);
  return r.datei;
};

describe('the check', () => {
  it('the real export (shortened): all 11 profiles valid, the 12th type has none, no warning', () => {
    const d = ok(echt());
    expect(Object.keys(d.profile)).toHaveLength(11);
    expect(d.warnungen).toEqual([]);
    expect(d.typ_zu_profil['st-gasse-und-weg']).toBe(null);
    expect(d.typ_zu_profil['st-autobahn']).toBe('autobahn');
    expect(d.profile.autobahn).toMatchObject({ breite: 18, deck: true, planke: { art: 'ab_abfall', meter: 2 } });
    expect(d.profile.avenue_tunnel.tunnel).toBe(true);
    expect(d.profile.hangstrasse.hang).toBe(true);
    expect(d.roads_md5).toBe('70e80f0eebeb1f10182ea3eabb5c888a');
  });
  it('unknown fields are left out (karten_profil, varianten, anmerkung)', () => {
    const d = ok(echt());
    expect(d.profile.autobahn_zusatz).not.toHaveProperty('varianten');
    expect(d.profile.autobahn).not.toHaveProperty('karten_profil');
    expect(JSON.stringify(d)).not.toContain('Laternenregel');
  });
  it.each([[0], [2], ['1'], [null], [undefined]])('v=%s is refused whole', (v) => {
    expect('fehler' in pruefeStrassenprofile({ ...datei(), v })).toBe(true);
  });
  it('not an object: refused', () => {
    for (const raw of [null, [], 'x', 5]) expect('fehler' in pruefeStrassenprofile(raw)).toBe(true);
  });

  describe('each field wrong: the profile falls away alone, the rest stays', () => {
    const falsch: [string, unknown][] = [
      ['breite', -1],
      ['breite', 101],
      ['breite', NaN],
      ['breite', '8'],
      ['breite', null],
      ['gesamtbreite', 1e9],
      ['mittelstreifen', -0.1],
      ['gehweg', 100.5],
      ['standstreifen', 'x'],
      ['standstreifen_seite', 'mitte'],
      ['standstreifen_seite', 7],
      ['planke', 'immer'],
      ['planke', { art: 'oft' }],
      ['planke', { art: 'ab_abfall' }],
      ['planke', { art: 'ab_abfall', meter: -2 }],
      ['planke', { art: 'ab_abfall', meter: 2, anstieg_meter: 500 }],
      ['laterne_abstand', -5],
      ['laterne_abstand', '32'],
      ['deck', 'ja'],
      ['tunnel', 1],
      ['hang', 'steil'],
      ['deck_anteil', 1.5],
      ['spuren', 'vier'],
      ['spuren', [{ breite: 4, richtung: 'quer' }]],
      ['spuren', [{ breite: -4, richtung: 'vor' }]],
      ['spuren', [{ richtung: 'vor' }]],
      ['spuren', [null]],
    ];
    it.each(falsch)('%s = %j', (feld, wert) => {
      const d = ok(datei({ schlecht: profil({ [feld]: wert }), gut: profil() }));
      expect(Object.keys(d.profile)).toEqual(['gut']);
      expect(d.warnungen).toHaveLength(1);
      expect(d.warnungen[0]).toMatch(/^profil schlecht: /);
    });
    it('more than 12 lanes', () => {
      const spuren = Array.from({ length: 13 }, () => ({ breite: 1, richtung: 'vor' }));
      expect(Object.keys(ok(datei({ a: profil({ spuren }) })).profile)).toEqual([]);
      expect(Object.keys(ok(datei({ a: profil({ spuren: spuren.slice(0, 12) }) })).profile)).toEqual(['a']);
    });
    it('a profile that is no object', () => {
      expect(Object.keys(ok(datei({ a: 5, b: null, c: [], d: profil() })).profile)).toEqual(['d']);
    });
  });

  it('optional fields get their defaults', () => {
    const d = ok(datei({ a: { breite: 6, spuren: [] } }));
    expect(d.profile.a).toEqual({
      gebaut: true,
      breite: 6,
      gesamtbreite: 6,
      spuren: [],
      mittelstreifen: 0,
      gehweg: 0,
      standstreifen: 0,
      standstreifen_seite: 'keine',
      planke: null,
      laterne_abstand: null,
      deck: false,
      tunnel: false,
      hang: false,
    });
  });
  it('numbers are rounded to two decimals (a metre is no more exact than that)', () => {
    expect(ok(datei({ a: profil({ breite: 7.123456 }) })).profile.a.breite).toBe(7.12);
  });

  describe('names and prototype keys', () => {
    it('a profile named __proto__, constructor or prototype is refused by name, not stored', () => {
      const text = `{"v":1,"profile":{"__proto__":${JSON.stringify(profil())},"constructor":${JSON.stringify(
        profil()
      )},"prototype":${JSON.stringify(profil())},"gut":${JSON.stringify(profil())}},"typ_zu_profil":{"__proto__":"gut","st-x":"gut"},"wo_im_spiel":{"__proto__":[],"st-x":[]}}`;
      const d = ok(JSON.parse(text));
      expect(Object.keys(d.profile)).toEqual(['gut']);
      expect(Object.keys(d.typ_zu_profil)).toEqual(['st-x']);
      expect(Object.keys(d.wo_im_spiel)).toEqual(['st-x']);
      expect(d.warnungen.length).toBeGreaterThanOrEqual(5);
      // nothing leaked onto Object.prototype
      expect(({} as Record<string, unknown>).breite).toBeUndefined();
      expect(Object.getPrototypeOf(d.profile)).toBe(null);
      expect(Object.getPrototypeOf(d.typ_zu_profil)).toBe(null);
    });
    it('names outside [a-z0-9_]{1,40} fall away', () => {
      const d = ok(
        datei({ Gross: profil(), 'mit-strich': profil(), '': profil(), ['x'.repeat(41)]: profil(), ok_1: profil() })
      );
      expect(Object.keys(d.profile)).toEqual(['ok_1']);
    });
    it('at most 40 profiles: the 41st is dropped with a warning, the first 40 stay', () => {
      const profile = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`p${i}`, profil()]));
      const d = ok(datei(profile));
      expect(Object.keys(d.profile)).toHaveLength(40);
      expect(d.warnungen.some((w) => /mehr als 40/.test(w))).toBe(true);
    });
  });

  describe('typ_zu_profil', () => {
    it('only point keys; a name that is no profile is null', () => {
      const d = ok(
        datei(
          { a: profil() },
          { typ_zu_profil: { 'st-x': 'a', 'st-y': 'gibtsnicht', 'st-z': null, 'st-w': 5, 'Ungueltig!': 'a' } }
        )
      );
      expect(d.typ_zu_profil).toEqual({ 'st-x': 'a', 'st-y': null, 'st-z': null, 'st-w': null });
    });
    it('a profile that fell away leaves its types without a profile', () => {
      const d = ok(datei({ schlecht: profil({ breite: -1 }) }, { typ_zu_profil: { 'st-x': 'schlecht' } }));
      expect(d.typ_zu_profil['st-x']).toBe(null);
    });
  });

  describe('wo_im_spiel', () => {
    it('only lv-NN levels and metres >= 0; bad entries are skipped and counted in a warning', () => {
      const d = ok(
        datei(
          { a: profil() },
          {
            wo_im_spiel: {
              'st-x': [
                { level: 'lv-01', meter: 0 },
                { level: 'lv-1', meter: 5 },
                { level: 'lv-02', meter: -1 },
                { level: 'lv-02', meter: NaN },
                { level: 'lv-03', meter: '5' },
                { level: 'lv-03', meter: 1e7 },
                null,
                { level: 'lv-04', meter: 7.5 },
              ],
            },
          }
        )
      );
      expect(d.wo_im_spiel['st-x']).toEqual([
        { level: 'lv-01', meter: 0 },
        { level: 'lv-04', meter: 7.5 },
      ]);
      expect(d.warnungen).toEqual(['wo_im_spiel st-x: 6 ungültige Einträge übersprungen']);
    });
    it('20 000 entries are fine, 20 001 refuse that type’s list (never cut silently); other types stay', () => {
      const liste = (n: number) => Array.from({ length: n }, (_, i) => ({ level: 'lv-01', meter: i }));
      const d = ok(
        datei({ a: profil() }, { wo_im_spiel: { 'st-a': liste(20_000), 'st-b': liste(20_001), 'st-c': liste(3) } })
      );
      expect(d.wo_im_spiel['st-a']).toHaveLength(20_000);
      expect(d.wo_im_spiel['st-b']).toBeUndefined();
      expect(d.wo_im_spiel['st-c']).toHaveLength(3);
      expect(d.warnungen.some((w) => /st-b.*20001/.test(w))).toBe(true);
    });
    it('a list that is no list falls away', () => {
      expect(ok(datei({ a: profil() }, { wo_im_spiel: { 'st-x': 'viel' } })).wo_im_spiel['st-x']).toBeUndefined();
    });
  });
});

describe('bundling "Wo im Spiel"', () => {
  const punkte = (level: string, meter: number[]) => meter.map((m) => ({ level, meter: m }));
  const vorhanden = new Set(['lv-01', 'lv-02', 'lv-03']);
  it('a gap of exactly 15 m stays one section, 15,1 m splits', () => {
    expect(imSpielAbschnitte(punkte('lv-01', [0, 15, 30]), vorhanden).abschnitte).toEqual([
      { level: 'lv-01', von: 0, bis: 30 },
    ]);
    expect(imSpielAbschnitte(punkte('lv-01', [0, 15.1]), vorhanden).abschnitte).toEqual([
      { level: 'lv-01', von: 0, bis: 0 },
      { level: 'lv-01', von: 15.1, bis: 15.1 },
    ]);
  });
  it('floating point noise does not split a 15 m gap', () => {
    expect(imSpielAbschnitte(punkte('lv-01', [10.2, 25.2]), vorhanden).abschnitte).toHaveLength(1);
    expect(imSpielAbschnitte(punkte('lv-01', [0.1, 15.1]), vorhanden).abschnitte).toHaveLength(1);
  });
  it('sorts the metres of a level and bundles per level, levels in order', () => {
    const r = imSpielAbschnitte(
      [...punkte('lv-02', [100, 95, 0]), ...punkte('lv-01', [300, 5, 0, 10, 295])],
      vorhanden
    );
    expect(r.abschnitte).toEqual([
      { level: 'lv-01', von: 0, bis: 10 },
      { level: 'lv-01', von: 295, bis: 300 },
      { level: 'lv-02', von: 0, bis: 0 },
      { level: 'lv-02', von: 95, bis: 100 },
    ]);
  });
  it('a level without a milestone falls away and is counted (points, not sections)', () => {
    const r = imSpielAbschnitte(
      [...punkte('lv-01', [0, 5]), ...punkte('lv-11', [0, 5, 10]), ...punkte('lv-12', [1])],
      vorhanden
    );
    expect(r.abschnitte).toEqual([{ level: 'lv-01', von: 0, bis: 5 }]);
    expect(r.ohneLevel).toBe(4);
    expect(r.gekuerzt).toBe(false);
  });
  it('no points, no sections', () => {
    expect(imSpielAbschnitte([], vorhanden)).toEqual({ abschnitte: [], ohneLevel: 0, gekuerzt: false });
  });
  it(`at most ${MAX_ABSCHNITTE} sections; more is said (gekuerzt)`, () => {
    const viele = new Set<string>();
    const ps = [];
    for (let l = 1; l <= 99; l++) {
      const key = `lv-${String(l).padStart(2, '0')}`;
      viele.add(key);
      ps.push(...punkte(key, [0, 100, 200]));
    }
    const r = imSpielAbschnitte(ps, viele);
    expect(r.abschnitte).toHaveLength(MAX_ABSCHNITTE);
    expect(r.gekuerzt).toBe(true);
    const genau = imSpielAbschnitte(ps.slice(0, MAX_ABSCHNITTE), viele);
    expect(genau.abschnitte.length).toBeLessThanOrEqual(MAX_ABSCHNITTE);
  });
  it('the real export: avenue and autobahn bundle to a few sections of known levels', () => {
    const d = ok(echt());
    const level = new Set(Object.keys(echtLevels(d.wo_im_spiel['st-avenue'])));
    const a = strasseAntwort(d, 'st-avenue', level);
    expect(a.profil?.breite).toBe(d.profile.avenue.breite);
    expect(a.imSpiel.length).toBeGreaterThan(0);
    for (const s of a.imSpiel) expect(s.bis).toBeGreaterThanOrEqual(s.von);
    expect(a.stand).toEqual({ erzeugt: '2026-12-01T10:41:58Z', roads_md5: '70e80f0eebeb1f10182ea3eabb5c888a' });
  });
});
const echtLevels = (l: { level: string }[]) => Object.fromEntries(l.map((e) => [e.level, 1]));

describe('strasseAntwort', () => {
  it('a type without a profile (null) still answers "Wo im Spiel"; unknown type: nothing', () => {
    const d = ok(
      datei(
        { a: profil() },
        { typ_zu_profil: { 'st-x': null }, wo_im_spiel: { 'st-x': [{ level: 'lv-01', meter: 0 }] } }
      )
    );
    const a = strasseAntwort(d, 'st-x', new Set(['lv-01']));
    expect(a.profil).toBe(null);
    expect(a.imSpiel).toEqual([{ level: 'lv-01', von: 0, bis: 0 }]);
    const u = strasseAntwort(d, 'st-gibtsnicht', new Set(['lv-01']));
    expect(u).toMatchObject({ profil: null, imSpiel: [], ohneLevel: 0 });
    // prototype names are no types
    expect(strasseAntwort(d, 'constructor', new Set()).profil).toBe(null);
    expect(strasseAntwort(d, '__proto__', new Set()).profil).toBe(null);
  });
});

describe('reading the file', () => {
  let dir: string;
  let aussen: string;
  let logs: string[];
  const leser = () => new StrassenprofileLeser((t) => logs.push(t));
  const schreibe = (inhalt: unknown, name = 'strassenprofile.json') => {
    const p = join(dir, name);
    writeFileSync(p, typeof inhalt === 'string' ? inhalt : JSON.stringify(inhalt));
    return p;
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sp-'));
    aussen = mkdtempSync(join(tmpdir(), 'sp-aussen-'));
    logs = [];
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(aussen, { recursive: true, force: true });
  });

  it.each([[undefined], [null], [''], ['  '], ['relativ/pfad.json'], ['./x.json'], [5], [{}]])(
    'path %j switches it off',
    async (pfad) => {
      expect(await leser().lesen(pfad)).toEqual({ ok: false, grund: 'aus' });
    }
  );
  it('a valid file is read', async () => {
    const r = await leser().lesen(schreibe(datei()));
    expect(r.ok).toBe(true);
  });
  it('a missing file, a missing folder, a folder where the file should be: missing', async () => {
    expect(await leser().lesen(join(dir, 'gibts-nicht.json'))).toEqual({ ok: false, grund: 'fehlt' });
    expect(await leser().lesen(join(dir, 'weg', 'x.json'))).toEqual({ ok: false, grund: 'fehlt' });
    mkdirSync(join(dir, 'ordner.json'));
    expect(await leser().lesen(join(dir, 'ordner.json'))).toEqual({ ok: false, grund: 'fehlt' });
  });
  it('a link out of the folder is "draussen" (G2c-2), a link inside it is fine', async () => {
    writeFileSync(join(aussen, 'fremd.json'), JSON.stringify(datei()));
    symlinkSync(join(aussen, 'fremd.json'), join(dir, 'link.json'));
    expect(await leser().lesen(join(dir, 'link.json'))).toEqual({ ok: false, grund: 'draussen' });
    expect(logs.join(' ')).not.toContain(aussen);
    schreibe(datei(), 'echt.json');
    symlinkSync(join(dir, 'echt.json'), join(dir, 'innen.json'));
    expect((await leser().lesen(join(dir, 'innen.json'))).ok).toBe(true);
  });
  it('the file’s folder may itself be a link: the root is its real path (G2c-2)', async () => {
    schreibe(datei());
    symlinkSync(dir, join(aussen, 'ordnerlink'));
    expect((await leser().lesen(join(aussen, 'ordnerlink', 'strassenprofile.json'))).ok).toBe(true);
  });
  it('more than 1 MB is refused before it is read', async () => {
    const p = schreibe('x'.repeat(MAX_PROFIL_BYTES + 1));
    expect(await leser().lesen(p)).toEqual({ ok: false, grund: 'zu gross' });
    expect(logs.some((l) => /größer/.test(l))).toBe(true);
  });
  it('exactly 1 MB of valid JSON is read', async () => {
    const pad = ' '.repeat(MAX_PROFIL_BYTES - JSON.stringify(datei()).length);
    expect((await leser().lesen(schreibe(JSON.stringify(datei()) + pad))).ok).toBe(true);
  });
  it('a file that is no JSON, or a wrong v: ignored with a log line, never an error', async () => {
    expect(await leser().lesen(schreibe('{kaputt'))).toEqual({ ok: false, grund: 'kaputt' });
    expect(await leser().lesen(schreibe({ ...datei(), v: 2 }))).toEqual({ ok: false, grund: 'kaputt' });
    expect(logs.length).toBe(2);
  });
  it('the log holds no text of the file and no path', async () => {
    const geheim = 'GEHEIMER-INHALT-123';
    await leser().lesen(schreibe(`{"v":1,"profile":{"${geheim}":5}} x`));
    await leser().lesen(schreibe(datei({ a: profil({ breite: -1 }) })));
    for (const l of logs) {
      expect(l).not.toContain(dir);
      expect(l).not.toContain(geheim);
    }
  });
  it('a file that stays broken is logged once, not on every request', async () => {
    const l = leser();
    const p = schreibe('{kaputt');
    for (let i = 0; i < 5; i++) await l.lesen(p);
    expect(logs).toHaveLength(1);
  });

  describe('cache', () => {
    it('an unchanged file is not read again; a changed one (mtime, size) is', async () => {
      const l = leser();
      const p = schreibe(datei({ a: profil({ breite: 8 }) }));
      const a = await l.lesen(p);
      const b = await l.lesen(p);
      expect(b).toBe(a);
      // same size, new mtime
      schreibe(datei({ a: profil({ breite: 9 }) }));
      const spaeter = new Date(Date.now() + 5000);
      utimesSync(p, spaeter, spaeter);
      const c = await l.lesen(p);
      expect(c).not.toBe(a);
      expect(c.ok && c.datei.profile.a.breite).toBe(9);
      // new size
      schreibe(datei({ a: profil({ breite: 9 }), b: profil() }));
      const d = await l.lesen(p);
      expect(d.ok && Object.keys(d.datei.profile)).toEqual(['a', 'b']);
    });
    it('a broken file is cached too (not parsed again), and a repaired one is picked up', async () => {
      const l = leser();
      const p = schreibe('{kaputt');
      const a = await l.lesen(p);
      expect(await l.lesen(p)).toBe(a);
      schreibe(datei());
      const spaeter = new Date(Date.now() + 5000);
      utimesSync(p, spaeter, spaeter);
      expect((await l.lesen(p)).ok).toBe(true);
    });
  });
});

describe('the blocks `zeichnung` and `imspiel` (seiteOf)', () => {
  it('both are known blocks; `zeichnung` carries art querschnitt whether given or not', async () => {
    const { seiteOf, seiteHat } = await import('../src/board/board-seite.js');
    const r = seiteOf([{ baustein: 'kopf' }, { baustein: 'zeichnung' }, { baustein: 'imspiel' }], []);
    expect(r.warnungen).toEqual([]);
    expect(r.seite).toEqual([
      { id: 'kopf', baustein: 'kopf' },
      { id: 'zeichnung', baustein: 'zeichnung', art: 'querschnitt' },
      { id: 'imspiel', baustein: 'imspiel' },
    ]);
    expect(seiteHat(r.seite ?? [], 'zeichnung')).toBe(true);
    expect(seiteHat(r.seite ?? [], 'imspiel')).toBe(true);
    const g = seiteOf([{ baustein: 'kopf' }, { baustein: 'zeichnung', art: 'querschnitt' }], []);
    expect(g.seite?.[1]).toEqual({ id: 'zeichnung', baustein: 'zeichnung', art: 'querschnitt' });
  });
  it('another art: a warning and the block falls away; the rest of the page stays', async () => {
    const { seiteOf } = await import('../src/board/board-seite.js');
    for (const art of ['laengsschnitt', 'Querschnitt', 1, null, true]) {
      const r = seiteOf([{ baustein: 'kopf' }, { baustein: 'zeichnung', art }, { baustein: 'imspiel' }], []);
      expect(r.warnungen, String(art)).toHaveLength(1);
      expect(r.warnungen[0]).toMatch(/seite\[1\].*zeichnung/);
      expect(r.seite?.map((a) => a.baustein)).toEqual(['kopf', 'imspiel']);
    }
  });
  it('each stands once on a page (a second one is dropped with a warning)', async () => {
    const { seiteOf } = await import('../src/board/board-seite.js');
    const r = seiteOf(
      [
        { baustein: 'kopf' },
        { baustein: 'zeichnung' },
        { baustein: 'zeichnung' },
        { baustein: 'imspiel' },
        { baustein: 'imspiel' },
      ],
      []
    );
    expect(r.seite?.map((a) => a.baustein)).toEqual(['kopf', 'zeichnung', 'imspiel']);
    expect(r.warnungen).toHaveLength(2);
  });
  it('`art` at another block is ignored', async () => {
    const { seiteOf } = await import('../src/board/board-seite.js');
    const r = seiteOf(
      [
        { baustein: 'kopf', art: 'querschnitt' },
        { baustein: 'imspiel', art: 'querschnitt' },
      ],
      []
    );
    expect(r.seite).toEqual([
      { id: 'kopf', baustein: 'kopf' },
      { id: 'imspiel', baustein: 'imspiel' },
    ]);
  });
});
