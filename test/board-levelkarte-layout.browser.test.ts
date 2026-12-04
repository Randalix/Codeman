/**
 * @fileoverview The level map's three tabs in a REAL browser (W4): at a desktop width (1200 px) and a phone width (360 px) the page never
 * grows wider than the window (`scrollWidth <= innerWidth`, no tolerance) and no element sticks out, in every tab, with a worst-case
 * choreography (long names, long lists, many groups, a long hint). The stylesheet and the scripts are the ones a started test server serves
 * (own server on port 0, never the live one); the page around them is built here. Run: `LD_LIBRARY_PATH= npm run test:browser -- test/board-levelkarte-layout.browser.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { pruefeChoreo } from '../src/board/board-levelkarte-choreo.js';
import { WebServer } from '../src/web/server.js';

const fx = (f: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', 'L07', f), 'utf8'));
const KARTE = { lv: 'L07', ...(pruefeLevelkarte(fx('L07.json'), fx('transform.json')) as object) };
const KENNZAHLEN = {
  laenge_m: 5200.4,
  szene_m: 5000,
  abschnitte: 12,
  autos: 1234,
  luecken: 2,
  luecken_summe_m: 300,
  luecke_max_m: 260,
  luecken_ueber_250: Array.from({ length: 60 }, (_, i) => [i * 10, i * 10 + 300]),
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
  ein_sehr_langes_unbekanntes_feld_ohne_leerzeichen_das_nicht_umbricht:
    'ein_ebenso_langer_wert_ohne_leerzeichen_der_auch_nicht_umbricht_0123456789',
};
const CHOREO = pruefeChoreo({
  level: 7,
  karte: 'Stadtrand mit einem sehr langen Namen der umbrechen muss weil er breit ist',
  erzeugt: '2026-12-04 09:30:00',
  dauer_s: 12.5,
  dev_sha: 'a'.repeat(40),
  veraltet: true,
  input_sha_gespeichert: '0123456789abcdef',
  input_sha_berechnet: 'fedcba9876543210',
  hinweise: ['Ein roter Hinweis, der ebenfalls recht lang ist und umbrechen soll'],
  linie_quelle: { datei: 'strecke_mit_langem_namen.json', input_sha: 'abcdef0123456789abcd' },
  kennzahlen: KENNZAHLEN,
  autos: [],
});

describe('level map tabs: no horizontal overflow in a real browser', () => {
  let server: WebServer;
  let browser: Browser;
  let base = '';

  beforeAll(async () => {
    server = new WebServer(0, false, true);
    await server.start();
    base = `http://localhost:${server.boundPort}`;
    browser = await chromium.launch({ headless: true });
  }, 120000);
  afterAll(async () => {
    await browser?.close();
    await server?.stop();
  });

  for (const breite of [1200, 360]) {
    it(`${breite} px: every tab fits the window (scrollWidth <= innerWidth, no element beyond it)`, async () => {
      const page = await browser.newPage({ viewport: { width: breite, height: 900 }, deviceScaleFactor: 1 });
      try {
        await page.setContent(
          `<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="${base}/board.css"></head>` +
            '<body style="margin:0;padding:0 8px"><div id="root"></div></body></html>'
        );
        await page.addScriptTag({ content: 'class CodemanApp {}' });
        for (const f of ['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js', 'board-levelseite-ui.js'])
          await page.addScriptTag({ url: `${base}/${f}` });
        await page.waitForFunction(() => typeof (window as any).boardLevelkarteEl === 'function', null, {
          timeout: 15000,
        });
        const res = await page.evaluate(
          async ({ karte, choreoDaten }) => {
            const GUT = {
              datum: '2026-12-04T09:30:00+01:00',
              geraet: 'Pixel 8',
              strecke_m: 1234.5,
              fahrzeit_s: 310,
              crashes: 2,
              sha: 'abcdef1234567',
              tempo_skala: { min: 0, max: 200, einheit: 'km/h' },
            };
            const lauf = {
              z: 'ok',
              bildUrl: '/x.png',
              info: { stand: 1, standKennzahlen: 1, kennzahlen: GUT, ungueltig: [], alpha: false, abgleich: '1-1|1-1' },
            };
            const choreo = {
              z: 'ok',
              bildUrl: '/y.png',
              bandUrl: '/b.png',
              info: {
                stand: 1,
                standKennzahlen: 1,
                kennzahlen: null,
                ungueltig: [],
                alpha: true,
                abgleich: '2-2|2-2',
                band: true,
                choreo: choreoDaten,
              },
            };
            const wrap = (window as any).boardLevelkarteEl({ karte, bildUrl: '/k.png', lauf, choreo });
            document.getElementById('root')!.append(wrap);
            const out: Record<string, unknown> = {};
            for (const id of ['karte', 'lauf', 'choreo']) {
              wrap.querySelector(`.pb-lk-reiter[data-ebene="${id}"]`).click();
              await new Promise((r) => setTimeout(r, 100));
              const de = document.documentElement;
              const heraus = [...wrap.querySelectorAll('*')]
                .filter((e: Element) => e.getBoundingClientRect().right > de.clientWidth)
                .map((e: Element) => `${e.tagName}.${(e as HTMLElement).className}`);
              out[id] = {
                scrollWidth: de.scrollWidth,
                bodyScrollWidth: document.body.scrollWidth,
                innerWidth: window.innerWidth,
                heraus,
              };
            }
            return out;
          },
          { karte: KARTE, choreoDaten: CHOREO }
        );
        for (const id of ['karte', 'lauf', 'choreo']) {
          const r = res[id] as { scrollWidth: number; bodyScrollWidth: number; innerWidth: number; heraus: string[] };
          expect(r.innerWidth).toBe(breite);
          expect(r.scrollWidth, `${id} @${breite}: documentElement.scrollWidth`).toBeLessThanOrEqual(r.innerWidth);
          expect(r.bodyScrollWidth, `${id} @${breite}: body.scrollWidth`).toBeLessThanOrEqual(r.innerWidth);
          expect(r.heraus, `${id} @${breite}: elements beyond the window`).toEqual([]);
        }
      } finally {
        await page.close();
      }
    }, 60000);
  }
});
