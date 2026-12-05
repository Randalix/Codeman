/**
 * @fileoverview Choreo head v2 rollback proof AT THE READER OF f06bae255 (GEPRUEFT_AB of this Gang: the S3/S4 tip; code and page read from git at run time, skipped with the reason
 * when the commit is not in the checkout). A v2 file (no `dev_sha`, the new fields, a legend entry of type G and one without colour) is shown by that older reader WITHOUT an error: the
 * new fields fall away, the older reader shows its own notes ("Feld dev_sha fehlt", the entries it does not know as unreadable) and nothing says "undefined". That is a fact, not an error.
 * The new reader reads the old reader's files (a v1 file) as it always did.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { pruefeChoreo as pruefeNeu } from '../src/board/board-levelkarte-choreo.js';

const LIVE = 'f06bae255';
const hat = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${LIVE}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const git = (pfad: string) => execFileSync('git', ['show', `${LIVE}:${pfad}`], { encoding: 'utf8' });
const SHA40 = 'a'.repeat(40);
const SHA16 = '0123456789abcdef';
const V2 = (): Record<string, unknown> => ({
  level: 7,
  karte: 'Stadtrand',
  werkzeug_sha: SHA40,
  werkzeug_branch: 'feat/choreo',
  daten_dev_sha: 'b'.repeat(40),
  daten_gleich_dev: false,
  schmutzig: true,
  daten_ausserhalb_repo: false,
  input_sha_gespeichert: SHA16,
  input_sha_berechnet: SHA16,
  export: 'L07_strecke.json',
  dateien: { ebene: 'L07_choreo.png', bild: 'L07_choreo_bild.png', band: 'L07_choreo_band.png' },
  levelkarte_transform: 'transform.json',
  bild_px: [1784, 4096],
  hinweise: [],
  veraltet: false,
  kennzahlen: { laenge_m: 5200.4, abschnitte: 12, autos: 40, muster: { U: 3, G: 1 } },
  legende: [
    {
      art: 'typ',
      farbe: '#ff50c8',
      farbe_bis: null,
      text: 'Welle',
      symbol: 'quadrat',
      typ: 'G',
      von: null,
      bis: null,
      einheit: null,
    },
    { art: 'typ', farbe: null, text: 'ohne Farbe', symbol: null, typ: 'U', von: null, bis: null, einheit: null },
  ],
  linie_quelle: { datei: 'L07_linie.json', input_sha: SHA16 },
  autos: [],
  abschnitte: [],
  erzeugt: '2026-12-05 09:30:00',
  dauer_s: 12.5,
});

let TMP = '';
describe.skipIf(!hat)(`rollback at the reader of ${LIVE}`, () => {
  let alt: (raw: unknown) => any;
  let win: any;
  beforeAll(async () => {
    TMP = mkdtempSync(join(tmpdir(), 'kopf-v2-rueck-'));
    const ziel = join(TMP, 'alt-choreo.ts');
    writeFileSync(ziel, git('src/board/board-levelkarte-choreo.ts'));
    alt = (await import(/* @vite-ignore */ ziel)).pruefeChoreo;
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
    win = dom.window;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js'].map((f) => git(`src/web/public/${f}`)).join('\n')}\nwindow.__kopf = boardLkChoreoKopf; window.__leg = boardLkChoreoLegende; window.__kenn = boardLkChoreoKennzahlen;`
    );
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it('a v2 file is read by the older reader without an error: the new fields fall away, nothing is made up', () => {
    const d = alt(V2());
    expect(d).toBeTruthy();
    expect(d.kopf.level).toBe(7);
    expect(d.kopf.karte).toBe('Stadtrand');
    expect(d.kopf.werkzeug_sha).toBeUndefined();
    expect(d.kopf.daten_ausserhalb_repo).toBeUndefined();
    expect(d.kopf.dev_sha).toBeUndefined();
    expect(d.werte.laenge_m).toBe(5200.4);
  });
  it('what the older page shows: the head line without "Stand", the grey note "Feld dev_sha fehlt" (a fact: the file has none), the entries it does not know named as unreadable, never "undefined"', () => {
    const d = alt(V2());
    const kopf = win.__kopf(d, 'L07') as HTMLElement;
    expect(kopf.querySelector('.pb-lk-choreo-zeile')!.textContent).toBe(
      'Choreografie L07 – Stadtrand, erzeugt 2026-12-05 09:30:00 (12,5 s)'
    );
    expect([...kopf.querySelectorAll('.pb-lk-feld-fehlt')].map((e) => e.textContent)).toEqual(['Feld dev_sha fehlt']);
    expect(kopf.textContent).not.toContain('undefined');
    expect(kopf.textContent).not.toContain('Werkzeug');
    const leg = win.__leg(d) as HTMLElement;
    expect(leg.textContent).not.toContain('undefined');
    expect(leg.querySelectorAll('.pb-lk-leg-hinweis').length).toBeGreaterThan(0); // the G entry and the entry without a colour are unreadable for it
    const kenn = win.__kenn(d) as HTMLElement;
    expect(kenn.textContent).toContain('ungültig: kennzahlen.muster'); // muster.G is a letter it does not know
    expect(kenn.textContent).not.toContain('undefined');
  });
  it('the other way: a v1 file (what the older writer made) is read by the new reader as it always was', () => {
    const v1 = { ...V2(), dev_sha: SHA40 };
    for (const f of [
      'werkzeug_sha',
      'werkzeug_branch',
      'daten_dev_sha',
      'daten_gleich_dev',
      'schmutzig',
      'daten_ausserhalb_repo',
      'legende',
    ])
      delete v1[f];
    v1.kennzahlen = { laenge_m: 5200.4, muster: { U: 3 } };
    const a = alt(v1);
    const n = pruefeNeu(v1)!;
    expect(n.v).toBe(1);
    expect(n.kopf).toEqual(a.kopf);
    expect(n.werte).toEqual(a.werte);
    expect(n.ungueltig).toEqual(a.ungueltig);
    expect(n.legende).toEqual(a.legende);
    expect(n.fehlend).toEqual(a.fehlend);
    expect(n.fehlendKopf).toEqual([]);
  });
});
