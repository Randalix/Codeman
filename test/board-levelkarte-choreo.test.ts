/**
 * @fileoverview The figures file of the layer "Choreografie" (board-levelkarte-choreo.ts; Nachtrag 6 point 1, Nachtrag 7, K21, K23): the schema
 * check field by field (a wrong field is left out and named, the rest stands, unknown fields of `kennzahlen` stay visible as `weitere`), `legende`
 * as Nachtrag 7 reads it (order, single bad entries with their number, at most 64 entries, missing / no list), `autos` / `abschnitte` never read,
 * and the info route: 256 KiB for this file (the run's file keeps 64 KiB), 422 for no object, the answer's shape. Fixtures only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHOREO_LISTE_ANZEIGE,
  MAX_CHOREO_JSON_BYTES,
  MAX_LEGENDE_EINTRAEGE,
  pruefeChoreo,
} from '../src/board/board-levelkarte-choreo.js';
import { MAX_KENNZAHLEN_BYTES, pngKopf } from '../src/board/board-levelkarte.js';
import { registerBoardLevelkarteRoutes } from '../src/web/routes/board-levelkarte-routes.js';

const SHA40 = 'a'.repeat(40);
const SHA16 = '0123456789abcdef';
const GUT = () => ({
  level: 7,
  karte: 'Stadtrand',
  export: 'x.json',
  levelkarte_transform: 'transform.json',
  bild_px: [1784, 4096],
  dev_sha: SHA40,
  input_sha_gespeichert: SHA16,
  input_sha_berechnet: SHA16,
  hinweise: ['Eine Warnung'],
  veraltet: false,
  erzeugt: '2026-12-04 09:30:00',
  dauer_s: 12.5,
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
    muster: { U: 3, E: 2, B: 1, V: 1, R: 2, P: 0, '?': 1 },
  },
});
const eintrag = (over: Record<string, unknown> = {}) => ({
  art: 'bremsstelle',
  farbe: '#ff2828',
  text: 'Bremsstelle',
  symbol: 'kreis',
  typ: null,
  von: null,
  bis: null,
  einheit: null,
  ...over,
});

describe('pruefeChoreo: head and figures', () => {
  it('a full file: every field kept, nothing invalid, no "weitere", legend missing, autos not noted', () => {
    const c = pruefeChoreo(GUT())!;
    expect(c.ungueltig).toEqual([]);
    expect(c.kopf).toMatchObject({
      level: 7,
      karte: 'Stadtrand',
      dev_sha: SHA40,
      veraltet: false,
      bild_px: [1784, 4096],
      dauer_s: 12.5,
    });
    expect(c.werte.luecken_ueber_250).toEqual([[100, 360]]);
    expect(c.werte.bremsstellen_liste).toEqual([[1000, 1100, 35]]);
    expect(c.werte.muster).toEqual({ U: 3, E: 2, B: 1, V: 1, R: 2, P: 0, '?': 1 });
    expect(c.weitere).toEqual([]);
    expect(c.legende.z).toBe('fehlt');
    expect(c.autosAbschnittePresent).toBe(false);
  });
  it('not an object: null (the route answers 422)', () => {
    for (const x of [null, [], 'x', 12, undefined]) expect(pruefeChoreo(x)).toBeNull();
  });
  it('a missing field is just missing (no name in `ungueltig`)', () => {
    const c = pruefeChoreo({ level: 3 })!;
    expect(c.kopf).toEqual({ level: 3 });
    expect(c.ungueltig).toEqual([]);
    expect(c.werte).toEqual({});
  });
  it.each([
    ['level', 1.5],
    ['karte', ''],
    ['karte', 'a\nb'],
    ['erzeugt', '2026-12-04T09:30:00'],
    ['erzeugt', '2026-13-45 99:99:99'],
    ['dauer_s', -1],
    ['dev_sha', 'abc'],
    ['dev_sha', 'g'.repeat(40)],
    ['input_sha_gespeichert', 'a'.repeat(15)],
    ['input_sha_berechnet', 'A'.repeat(16)],
    ['hinweise', 'text'],
    ['hinweise', [1]],
    ['veraltet', 'ja'],
    ['bild_px', [1, 2, 3]],
    ['bild_px', [0, 5]],
    ['linie_quelle', { datei: 'x' }],
    ['linie_quelle', 'x'],
  ])('head field %s with a wrong value %j is left out and named (the rest stands)', (feld, wert) => {
    const c = pruefeChoreo({ ...GUT(), [feld]: wert })!;
    expect(c.ungueltig).toEqual([feld]);
    expect((c.kopf as Record<string, unknown>)[feld]).toBeUndefined();
    expect(c.kopf.level).toBe(feld === 'level' ? undefined : 7);
    expect(c.werte.laenge_m).toBe(5200.4);
  });
  it.each([
    ['laenge_m', -1],
    ['abschnitte', 1.5],
    ['autos', 'viele'],
    ['luecken_ueber_250', [[1]]],
    ['luecken_ueber_250', [[1, 'x']]],
    ['bremsstellen_liste', [[1, 2]]],
    ['ohne_gegenverkehr_strecken', 'x'],
    ['muster', { Z: 1 }],
    ['muster', { U: 1.5 }],
    ['muster', [1]],
  ])('figure %s with a wrong value %j is left out and named as kennzahlen.<name>', (feld, wert) => {
    const g = GUT();
    (g.kennzahlen as Record<string, unknown>)[feld] = wert;
    const c = pruefeChoreo(g)!;
    expect(c.ungueltig).toEqual([`kennzahlen.${feld}`]);
    expect((c.werte as Record<string, unknown>)[feld]).toBeUndefined();
    expect(c.werte.szene_m).toBe(5000);
  });
  it('W3: a known figure that is NOT in the file is named in `fehlend` (a delivery error); `null` is no value, kept, not missing', () => {
    expect(pruefeChoreo(GUT())!.fehlend).toEqual([]);
    const g = GUT();
    delete (g.kennzahlen as Record<string, unknown>).szene_m;
    delete (g.kennzahlen as Record<string, unknown>).muster;
    (g.kennzahlen as Record<string, unknown>).laenge_m = null;
    (g.kennzahlen as Record<string, unknown>).luecken_ueber_250 = null;
    (g.kennzahlen as Record<string, unknown>).muster = undefined;
    const c = pruefeChoreo(g)!;
    expect(c.fehlend).toEqual(['szene_m', 'muster']);
    expect(c.werte.laenge_m).toBeNull();
    expect(c.werte.luecken_ueber_250).toBeNull();
    expect(c.ungueltig).toEqual([]); // null is valid, never "ungueltig"
    const m = GUT();
    (m.kennzahlen as Record<string, unknown>).muster = null;
    expect(pruefeChoreo(m)!.werte.muster).toBeNull();
    expect(pruefeChoreo(m)!.fehlend).toEqual([]);
  });
  it('W3: no `kennzahlen` at all is ONE missing field "kennzahlen"; a `kennzahlen` that is no object is invalid, not missing', () => {
    expect(pruefeChoreo({ level: 1 })!.fehlend).toEqual(['kennzahlen']);
    expect(pruefeChoreo({ ...GUT(), kennzahlen: [1] })!.fehlend).toEqual([]);
  });
  it('`kennzahlen` that is no object: named, the head still stands', () => {
    const c = pruefeChoreo({ ...GUT(), kennzahlen: [1, 2] })!;
    expect(c.ungueltig).toEqual(['kennzahlen']);
    expect(c.kopf.karte).toBe('Stadtrand');
    expect(c.werte).toEqual({});
  });
  it('unknown fields of `kennzahlen` stay visible as text under `weitere` (long values shortened with an ellipsis); known ones do not', () => {
    const g = GUT();
    Object.assign(g.kennzahlen, { neu_feld: 12, liste: [1, 2], lang: 'x'.repeat(500) });
    const c = pruefeChoreo(g)!;
    expect(c.weitere.map(([k]) => k)).toEqual(['neu_feld', 'liste', 'lang']);
    expect(c.weitere[0]).toEqual(['neu_feld', '12']);
    expect(c.weitere[1]).toEqual(['liste', '[1,2]']);
    expect(c.weitere[2][1].endsWith('…')).toBe(true);
    expect(c.weitere[2][1].length).toBeLessThanOrEqual(201);
  });
  it('linie_quelle is read for the head (Nachtrag 7)', () => {
    const c = pruefeChoreo({ ...GUT(), linie_quelle: { datei: 'strecke.json', input_sha: 'abcdef0123456789abcd' } })!;
    expect(c.kopf.linie_quelle).toEqual({ datei: 'strecke.json', input_sha: 'abcdef0123456789abcd' });
  });
  it('the display cap constant is 50 and the legend cap 64', () => {
    expect(CHOREO_LISTE_ANZEIGE).toBe(50);
    expect(MAX_LEGENDE_EINTRAEGE).toBe(64);
    expect(MAX_CHOREO_JSON_BYTES).toBe(256 * 1024);
    expect(MAX_CHOREO_JSON_BYTES).not.toBe(MAX_KENNZAHLEN_BYTES); // K21: two constants
  });
});

describe('pruefeChoreo: legende (Nachtrag 7) and autos/abschnitte (K23)', () => {
  const mit = (legende: unknown) => pruefeChoreo({ ...GUT(), legende })!;
  it('a valid list is kept in the given order (every art, every symbol)', () => {
    const eintraege = [
      eintrag({
        art: 'linie_tempo',
        farbe: '#3c78ff',
        farbe_bis: '#ff9614',
        symbol: 'linie',
        von: 0,
        bis: 200,
        einheit: 'km/h',
        text: 'Tempo',
      }),
      eintrag({ art: 'typ', symbol: 'quadrat', typ: 'U', farbe: '#4696ff', text: 'Umfahren' }),
      eintrag({ art: 'auto', symbol: 'rechteck', farbe: '#ffffff', text: 'Auto' }),
      eintrag({ art: 'gegenverkehr', symbol: 'pfeil', text: 'Gegenverkehr' }),
      eintrag({ art: 'ohne_gegenverkehr', symbol: 'gestrichelt', text: 'ohne' }),
      eintrag({ art: 'linie_quelle', symbol: null, text: 'Linie: x.json' }),
    ];
    const l = mit(eintraege).legende;
    expect(l.z).toBe('ok');
    expect(l.eintraege.map((e) => e.art)).toEqual([
      'linie_tempo',
      'typ',
      'auto',
      'gegenverkehr',
      'ohne_gegenverkehr',
      'linie_quelle',
    ]);
    expect(l.eintraege[0]).toMatchObject({ farbe: '#3c78ff', farbe_bis: '#ff9614', von: 0, bis: 200, einheit: 'km/h' });
    expect(l.ungueltig).toEqual([]);
    expect(l.mehr).toBe(0);
  });
  it('a single bad entry is left out with its 1-based number, the others stand', () => {
    const l = mit([
      eintrag(),
      eintrag({ art: 'unbekannt' }),
      eintrag({ symbol: 'stern' }),
      eintrag({ farbe: 'rot' }),
      eintrag({ farbe: '#ff2828', text: 42 }),
      eintrag({ text: 'x'.repeat(201) }),
      eintrag({ typ: 'Z' }),
      eintrag({ von: 'a' }),
      eintrag({ farbe_bis: 'blau' }),
      'kein objekt',
      eintrag({ text: 'letzter' }),
    ]).legende;
    expect(l.ungueltig).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(l.eintraege.map((e) => e.text)).toEqual(['Bremsstelle', 'letzter']);
  });
  it('65 entries: the first 64 are read, "+1 weitere"; an invalid one among them keeps its position', () => {
    const l = mit(Array.from({ length: 65 }, (_, i) => eintrag({ text: `e${i + 1}` }))).legende;
    expect(l.eintraege).toHaveLength(64);
    expect(l.mehr).toBe(1);
    const m = mit(Array.from({ length: 70 }, (_, i) => (i === 63 ? { art: 'x' } : eintrag()))).legende;
    expect(m.ungueltig).toEqual([64]);
    expect(m.eintraege).toHaveLength(63);
    expect(m.mehr).toBe(6);
  });
  it('missing: z "fehlt" (no note, the page uses the fixed values); there but no list: z "unlesbar" (fixed values + note)', () => {
    expect(pruefeChoreo(GUT())!.legende.z).toBe('fehlt');
    for (const x of ['text', 12, { a: 1 }, null]) expect(mit(x).legende.z, JSON.stringify(x)).toBe('unlesbar');
  });
  it('K24: an EMPTY list is "leer" (fixed values and a note), not "ok"; a list whose entries are all bad stays "ok" with the numbers of the bad ones', () => {
    const l = mit([]).legende;
    expect(l).toEqual({ z: 'leer', eintraege: [], ungueltig: [], mehr: 0 });
    const alleSchlecht = mit([{ art: 'x' }]).legende;
    expect(alleSchlecht.z).toBe('ok');
    expect(alleSchlecht.ungueltig).toEqual([1]);
  });
  it('K23: `autos` / `abschnitte` are NOT read (nothing of them in the answer), only that they are there', () => {
    const c = pruefeChoreo({ ...GUT(), autos: [{ id: 1, v_kmh: 50 }], abschnitte: [{ typ: 'U' }] })!;
    expect(c.autosAbschnittePresent).toBe(true);
    expect(JSON.stringify(c)).not.toContain('v_kmh');
    expect(c.ungueltig).toEqual([]);
    expect(pruefeChoreo({ ...GUT(), autos: [] })!.autosAbschnittePresent).toBe(true);
    expect(pruefeChoreo({ ...GUT(), abschnitte: 'x' })!.autosAbschnittePresent).toBe(true);
    expect(pruefeChoreo(GUT())!.autosAbschnittePresent).toBe(false);
  });
});

describe('the info route for choreo: figures file', () => {
  let app: FastifyInstance;
  let root: string;
  const FX = new URL('./fixtures/levelkarten/', import.meta.url).pathname;
  const f = (n: string) => join(root, 'L07', n);
  const INFO = '/api/board/levelkarte/L07/ebene/choreo';
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lk-choreo-'));
    cpSync(FX, root, { recursive: true });
    const g = (await pngKopf(f('L07.png')))!;
    cpSync(f('L07.png'), f('L07_choreo.png'));
    expect(g.breite).toBeGreaterThan(0);
    app = Fastify();
    registerBoardLevelkarteRoutes(app, { levelkarten: () => root });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const get = (u: string) => app.inject({ method: 'GET', url: u });

  it('200: `choreo` carries the checked head, figures and legend; `kennzahlen` stays null; the file times and abgleich are there', async () => {
    writeFileSync(f('L07_choreo.json'), JSON.stringify({ ...GUT(), legende: [eintrag()], autos: [] }));
    const r = await get(INFO);
    expect(r.statusCode).toBe(200);
    const j = r.json();
    expect(j.kennzahlen).toBeNull();
    expect(j.choreo.kopf.karte).toBe('Stadtrand');
    expect(j.choreo.werte.laenge_m).toBe(5200.4);
    expect(j.choreo.legende.z).toBe('ok');
    expect(j.choreo.autosAbschnittePresent).toBe(true);
    expect(typeof j.standKennzahlen).toBe('number');
    expect(j.abgleich).toMatch(/^\d+-\d+\|\d+-\d+$/);
    expect(j.ungueltig).toEqual([]);
  });
  it('a wrong field is named in `ungueltig` and the rest is served', async () => {
    writeFileSync(f('L07_choreo.json'), JSON.stringify({ ...GUT(), dev_sha: 'x' }));
    const j = (await get(INFO)).json();
    expect(j.ungueltig).toEqual(['dev_sha']);
    expect(j.choreo.kopf.level).toBe(7);
  });
  it('K21: 256 KiB are allowed for the choreography (the run keeps 64 KiB); one byte more is 413 with the picture time', async () => {
    const gross = { ...GUT(), hinweise: ['x'.repeat(250)] };
    const kern = JSON.stringify({ ...gross, fuell: '' });
    // between 64 KiB and 256 KiB of valid JSON: accepted (unknown top-level field, so the check passes)
    writeFileSync(f('L07_choreo.json'), JSON.stringify({ ...gross, fuell: 'y'.repeat(100 * 1024 - kern.length) }));
    expect((await get(INFO)).statusCode).toBe(200);
    writeFileSync(f('L07_choreo.json'), 'x'.repeat(MAX_CHOREO_JSON_BYTES + 1));
    const r = await get(INFO);
    expect(r.statusCode).toBe(413);
    expect(r.json()).toMatchObject({ error: 'kennzahlen zu gross', alpha: expect.any(Boolean), band: false });
    expect(typeof r.json().stand).toBe('number');
  });
  it('the run keeps its own limit: a 100 KiB `lauf` file is still 413', async () => {
    cpSync(f('L07.png'), f('L07_lauf.png'));
    writeFileSync(f('L07_lauf.json'), 'x'.repeat(100 * 1024));
    expect((await get('/api/board/levelkarte/L07/ebene/lauf')).statusCode).toBe(413);
  });
  it('no JSON object: 422 "kennzahlen ungueltig" with the picture time; the picture stays', async () => {
    for (const t of ['[1]', '"x"', 'null', '{kaputt']) {
      writeFileSync(f('L07_choreo.json'), t);
      const r = await get(INFO);
      expect(r.statusCode, t).toBe(422);
      expect(r.json()).toMatchObject({ error: 'kennzahlen ungueltig' });
      expect(typeof r.json().stand).toBe('number');
    }
    expect((await get(`${INFO}/bild`)).statusCode).toBe(200);
  });
});
