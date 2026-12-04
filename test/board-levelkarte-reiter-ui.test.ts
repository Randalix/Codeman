/**
 * @fileoverview The three tabs of the level map and what they show (Nachtrag 5, 6, 7; K14-K16, K18-K23), in jsdom: the choreography tab (head,
 * figures in groups, strip, "Choreografie vom", the legend from the file or the fixed values), the run tab's legend, the alpha sentence per tab,
 * the check for a new run while the page is open (15 s, visible page and tab only, both files or 10 s, pins and the map untouched, failures),
 * the same click on the map in every tab, the phone rules in the stylesheet and K20 (the fixed colours = a COPY of legenden-quellen.md, which
 * carries the sha256 of its source; the test never reads the source).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { pruefeChoreo } from '../src/board/board-levelkarte-choreo.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const css = read('board.css');
const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', lv, f), 'utf8'));
const karte = () => ({ lv: 'L07', ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as any) });

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js', 'board-levelseite-ui.js'].map(read).join('\n')}\n` +
      'window.__karte = boardLevelkarteEl; window.__app = new CodemanApp(); window.__legende = { lauf: BOARD_LK_LAUF_LEGENDE, choreo: BOARD_LK_CHOREO_LEGENDE };'
  );
  return { win, doc: win.document as Document };
}

const T0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const SHA40 = 'a'.repeat(40);
const SHA16 = '0123456789abcdef';
const ROH = () => ({
  level: 7,
  karte: 'Stadtrand',
  bild_px: [1784, 4096],
  dev_sha: SHA40,
  input_sha_gespeichert: SHA16,
  input_sha_berechnet: SHA16,
  hinweise: [],
  veraltet: false,
  erzeugt: '2026-12-04 09:30:00',
  dauer_s: 12.5,
  kennzahlen: {
    laenge_m: 5200.4,
    szene_m: 5000,
    abschnitte: 12,
    autos: 1234,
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
const mitDaten = (over: Record<string, unknown> = {}, kennzahlen: Record<string, unknown> = {}) => {
  const r = ROH() as any;
  Object.assign(r, over);
  Object.assign(r.kennzahlen, kennzahlen);
  return pruefeChoreo(r);
};
const choreoInfo = (over: Record<string, unknown> = {}) => ({
  lv: 'L07',
  ebene: 'choreo',
  stand: T0,
  standKennzahlen: T0 - 1000,
  kennzahlen: null,
  ungueltig: [],
  alpha: true,
  abgleich: `${T0}-100|${T0 - 1000}-50`,
  band: true,
  choreo: mitDaten(),
  ...over,
});
const choreoSt = (over: Record<string, unknown> = {}, z = 'ok') => ({
  z,
  info: z === 'ok' ? choreoInfo(over) : undefined,
  bildUrl: '/api/board/levelkarte/L07/ebene/choreo/bild',
  bandUrl: '/api/board/levelkarte/L07/ebene/choreo/band',
});
const GUT = {
  datum: '2026-12-04T09:30:00+01:00',
  geraet: 'Pixel 8',
  strecke_m: 1234.5,
  fahrzeit_s: 310,
  crashes: 2,
  sha: 'abcdef1234567',
  tempo_skala: { min: 0, max: 200, einheit: 'km/h' },
};
const laufInfo = (over: Record<string, unknown> = {}) => ({
  stand: T0,
  standKennzahlen: T0 - 1000,
  kennzahlen: GUT,
  ungueltig: [],
  alpha: true,
  abgleich: `${T0}-100|${T0 - 1000}-50`,
  ...over,
});
const laufSt = (over: Record<string, unknown> = {}, z = 'ok') => ({
  z,
  info: z === 'ok' ? laufInfo(over) : undefined,
  bildUrl: '/api/board/levelkarte/L07/ebene/lauf/bild',
});

type Holen = (id: string) => Promise<unknown>;
function bau(
  lauf: unknown = laufSt(),
  choreo: unknown = choreoSt(),
  holen?: Holen,
  extra: Record<string, unknown> = {}
) {
  const { win, doc } = boot();
  const wrap: HTMLElement = win.__karte({ karte: karte(), bildUrl: '/x/bild.png', lauf, choreo, holen, ...extra });
  doc.body.append(wrap);
  const q = <T extends Element = HTMLElement>(s: string) => wrap.querySelector(s) as T;
  const qa = (s: string) => [...wrap.querySelectorAll<HTMLElement>(s)];
  const tab = (id: string) => wrap.querySelector<HTMLButtonElement>(`.pb-lk-reiter[data-ebene="${id}"]`)!;
  return { win, doc, wrap, q, qa, tab };
}
const sichtbareBilder = (b: ReturnType<typeof bau>) =>
  b
    .qa('.pb-lk-ebene-bild')
    .filter((i) => !i.hidden)
    .map((i) => i.className.split(' ').pop());
const text = (b: ReturnType<typeof bau>) => b.q('.pb-lk-flaechen').textContent ?? '';

describe('three tabs, one view each (Nachtrag 5)', () => {
  it('start: "Letzter Lauf" when its info answered ok, else "Karte" (the choreography never starts on its own)', () => {
    const a = bau();
    expect(a.tab('lauf').getAttribute('aria-selected')).toBe('true');
    const b = bau(laufSt({}, 'fehlt'), choreoSt());
    expect(b.tab('karte').getAttribute('aria-selected')).toBe('true');
    expect(sichtbareBilder(b)).toEqual([]);
  });
  it('exactly one tab is active and at most ONE layer picture shows: map none, run only lauf, choreography only choreo', () => {
    const b = bau();
    for (const [id, erwartet] of [
      ['karte', []],
      ['lauf', ['pb-lk-lauf']],
      ['choreo', ['pb-lk-choreo']],
      ['karte', []],
    ] as const) {
      b.tab(id).click();
      expect(b.qa('.pb-lk-reiter').filter((t) => t.getAttribute('aria-selected') === 'true')).toHaveLength(1);
      expect(sichtbareBilder(b), id).toEqual(erwartet);
    }
  });
  it('a tab without a file shows the map and one sentence instead of an error', () => {
    const b = bau(laufSt({}, 'fehlt'), choreoSt({}, 'fehlt'));
    b.tab('choreo').click();
    expect(b.q('.pb-lk-ebene-fehlt').textContent).toBe('Noch keine Choreo-Karte für L07.');
    expect(sichtbareBilder(b)).toEqual([]);
    expect(b.q('.pb-lk-stage')).toBeTruthy();
    b.tab('lauf').click();
    expect(b.q('.pb-lk-ebene-fehlt').textContent).toBe('Noch kein Lauf-Bild für L07.');
  });
  it('the areas belong to their tab: the strip, the head and the choreography legend only on "Choreografie"; the run band only on "Letzter Lauf"', () => {
    const b = bau();
    expect(b.q('.pb-lk-band')).toBeTruthy();
    expect(b.q('.pb-lk-streckenband')).toBeNull();
    expect(b.q('.pb-lk-choreo-kopf')).toBeNull();
    b.tab('choreo').click();
    expect(b.q('.pb-lk-band')).toBeNull();
    expect(b.q('.pb-lk-streckenband')).toBeTruthy();
    expect(b.q('.pb-lk-choreo-kopf')).toBeTruthy();
    expect(b.q('.pb-lk-legende-lauf')).toBeNull();
    b.tab('karte').click();
    expect(b.q('.pb-lk-flaeche')).toBeNull();
  });
  it('the same click on the map in every tab (the SVG layers lie over the picture; the click and the highlight do not change)', () => {
    const klicks: unknown[] = [];
    const b = bau(laufSt(), choreoSt(), undefined, { onKlick: (p: unknown) => klicks.push(p) });
    const svg = b.q('.pb-lk-svg');
    (svg as any).getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 200, right: 100, bottom: 200 });
    const fuer = (id: string) => {
      b.tab(id).click();
      b.q('.pb-lk-stage').dispatchEvent(new b.win.MouseEvent('click', { bubbles: true, clientX: 30, clientY: 80 }));
      return klicks[klicks.length - 1];
    };
    const k = fuer('karte');
    expect(k).toBeTruthy();
    expect(fuer('lauf')).toEqual(k);
    expect(fuer('choreo')).toEqual(k);
    expect(klicks).toHaveLength(3);
    expect(typeof (b.wrap as any).boardLk.hervor).toBe('function');
  });
});

describe('alpha: per tab (Nachtrag 4, point 5)', () => {
  it.each([
    ['lauf', 'Letzter Lauf'],
    ['choreo', 'Choreografie'],
  ])('%s without transparency: the picture half covering and the sentence', (id, name) => {
    const b = bau(laufSt({ alpha: false }), choreoSt({ alpha: false }));
    b.tab(id).click();
    expect(b.q<HTMLImageElement>(`.pb-lk-${id}`).classList.contains('pb-lk-halb')).toBe(true);
    expect(b.q('.pb-lk-alpha').textContent).toBe(`${name}: Bild ohne Durchsichtigkeit, halb deckend gezeigt.`);
  });
  it('with transparency: full, no sentence; the other tab is not touched', () => {
    const b = bau(laufSt({ alpha: false }), choreoSt({ alpha: true }));
    b.tab('choreo').click();
    expect(b.q<HTMLImageElement>('.pb-lk-choreo').classList.contains('pb-lk-halb')).toBe(false);
    expect(b.q('.pb-lk-alpha')).toBeNull();
    b.tab('lauf').click();
    expect(b.q('.pb-lk-alpha')).toBeTruthy();
  });
  it('the stylesheet: opacity 0.5 for the half covering picture', () => {
    expect(css).toMatch(/\.pb-lk-ebene-bild\.pb-lk-halb \{[^}]*opacity: 0\.5;/);
  });
});

describe('the choreography tab: strip, head, figures', () => {
  const zu = () => {
    const b = bau();
    b.tab('choreo').click();
    return b;
  };
  it('the strip: an <img> with the alt text and ?v=<stand>; none when `band` is false', () => {
    const b = zu();
    const band = b.q<HTMLImageElement>('.pb-lk-streckenband');
    expect(band.alt).toBe('Streckenband Choreografie L07');
    expect(band.getAttribute('src')).toBe(`/api/board/levelkarte/L07/ebene/choreo/band?v=${T0}`);
    const c = bau(laufSt(), choreoSt({ band: false }));
    c.tab('choreo').click();
    expect(c.q('.pb-lk-streckenband')).toBeNull();
  });
  it('the head line: "Choreografie L07 – Stadtrand, erzeugt …, Stand <9>"; "Choreografie vom <PNG time>"', () => {
    const b = zu();
    expect(b.q('.pb-lk-choreo-zeile').textContent).toBe(
      `Choreografie L07 – Stadtrand, erzeugt 2026-12-04 09:30:00 (12,5 s), Stand ${'a'.repeat(9)}`
    );
    expect(b.q('.pb-lk-band-bild').textContent).toMatch(/^Choreografie vom \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
  });
  it('"veraltet" is a red line with both input hashes; the hints of the file are red lines; no red line otherwise', () => {
    const a = zu();
    expect(a.q('.pb-lk-rot')).toBeNull();
    const b = bau(
      laufSt(),
      choreoSt({
        choreo: mitDaten({ veraltet: true, input_sha_berechnet: 'f'.repeat(16), hinweise: ['Erster', 'Zweiter'] }),
      })
    );
    b.tab('choreo').click();
    expect(b.q('.pb-lk-veraltet').textContent).toBe(
      `veraltet: Eingabe geändert (gespeichert ${SHA16}, berechnet ${'f'.repeat(16)})`
    );
    expect(b.q('.pb-lk-veraltet').classList.contains('pb-lk-rot')).toBe(true);
    expect(b.qa('.pb-lk-hinweis-rot').map((e) => e.textContent)).toEqual(['Erster', 'Zweiter']);
  });
  it('a missing head field is missing from the line and named in grey ("Feld dauer_s fehlt"); never "undefined"', () => {
    const roh = ROH() as any;
    delete roh.dauer_s;
    delete roh.dev_sha;
    delete roh.karte;
    const b = bau(laufSt(), choreoSt({ choreo: pruefeChoreo(roh) }));
    b.tab('choreo').click();
    expect(b.q('.pb-lk-choreo-zeile').textContent).toBe('Choreografie L07, erzeugt 2026-12-04 09:30:00');
    expect(b.qa('.pb-lk-feld-fehlt').map((e) => e.textContent)).toEqual([
      'Feld karte fehlt',
      'Feld dauer_s fehlt',
      'Feld dev_sha fehlt',
    ]);
    expect(text(b)).not.toContain('undefined');
    expect(b.q('.pb-lk-feld-fehlt').classList.contains('pb-note')).toBe(true);
  });
  it('hints over 50 show 50 and "+N weitere" (never cut quietly)', () => {
    const b = bau(
      laufSt(),
      choreoSt({ choreo: mitDaten({ hinweise: Array.from({ length: 52 }, (_, i) => `h${i}`) }) })
    );
    b.tab('choreo').click();
    expect(b.qa('.pb-lk-hinweis-rot')).toHaveLength(51);
    expect(b.qa('.pb-lk-hinweis-rot')[50].textContent).toBe('+2 weitere');
  });
  it('the figures in groups with fixed German formatting (metres and km/h whole, percent one decimal)', () => {
    const b = zu();
    const gruppen = b.qa('.pb-lk-gruppe').map((g) => [g.querySelector('h4')!.textContent, g.textContent]);
    expect(gruppen.map(([t]) => t)).toEqual(['Strecke', 'Lücken', 'Linie', 'Bremsen', 'Verkehr', 'Muster']);
    const t = Object.fromEntries(gruppen) as Record<string, string>;
    expect(t.Strecke).toContain('Länge5.200 m');
    expect(t.Strecke).toContain('Autos1.234');
    expect(t['Lücken']).toContain('Über 250 m100–360 m');
    expect(t.Linie).toContain('Tempo20–180 km/h');
    expect(t.Bremsen).toContain('Zeit im Bremsen7,3 %'.replace('7,3', '7,3'));
    expect(t.Bremsen).toContain('1.000–1.100 m: −35 km/h');
    expect(t.Verkehr).toContain('2.000–2.300 m');
    expect(t.Verkehr).toContain('Längste Strecke ohne Gegenverkehr300 m');
  });
  it('the pattern per type with its colour and name from the legend', () => {
    const b = zu();
    const muster = b.qa('.pb-lk-muster').map((m) => m.textContent);
    expect(muster[0]).toBe('U Umfahren: 3');
    expect(muster).toHaveLength(7);
    expect(b.qa('.pb-lk-muster .pb-lk-leg-farbe')[0].style.background).toMatch(/rgb\(70, 150, 255\)|#4696ff/);
  });
  it('long lists show 50 entries and "+N weitere"', () => {
    const viele = Array.from({ length: 53 }, (_, i) => [i * 10, i * 10 + 5]);
    const b = bau(laufSt(), choreoSt({ choreo: mitDaten({}, { luecken_ueber_250: viele }) }));
    b.tab('choreo').click();
    const li = b
      .qa('.pb-lk-gruppe li')
      .filter((l) => /\d–\d/.test(l.textContent ?? '') || l.classList.contains('pb-lk-mehr'));
    expect(b.qa('.pb-lk-mehr').map((e) => e.textContent)).toEqual(['+3 weitere']);
    expect(li.length).toBeGreaterThanOrEqual(51);
  });
  it('unknown fields of `kennzahlen` stand raw under "weitere"; invalid fields are named', () => {
    const b = bau(
      laufSt(),
      choreoSt({ choreo: mitDaten({}, { neu_feld: 12, wert: 'x', laenge_m: -5 }), ungueltig: ['kennzahlen.laenge_m'] })
    );
    b.tab('choreo').click();
    const weitere = b.qa('.pb-lk-gruppe').find((g) => g.querySelector('h4')!.textContent === 'weitere')!;
    expect(weitere.textContent).toContain('neu_feld12');
    expect(weitere.textContent).toContain('wert"x"');
    expect(b.q('.pb-lk-ungueltig').textContent).toBe('ungültig: kennzahlen.laenge_m');
  });
  it('W3: a figure that is not in the file gets a grey "Feld <name> fehlt"; `null` is a dash and no note; nothing says "undefined"', () => {
    const g = ROH() as any;
    delete g.kennzahlen.szene_m;
    delete g.kennzahlen.muster;
    g.kennzahlen.laenge_m = null;
    g.kennzahlen.luecken_ueber_250 = null;
    const b = bau(laufSt(), choreoSt({ choreo: pruefeChoreo(g) }));
    b.tab('choreo').click();
    expect(b.qa('.pb-lk-feld-fehlt').map((e) => e.textContent)).toEqual(['Feld szene_m fehlt', 'Feld muster fehlt']);
    expect(b.qa('.pb-lk-feld-fehlt').every((e) => e.classList.contains('pb-note'))).toBe(true);
    const strecke = b.qa('.pb-lk-gruppe').find((x) => x.querySelector('h4')!.textContent === 'Strecke')!;
    expect(strecke.textContent).toContain('Länge–');
    expect(strecke.textContent).not.toContain('Szene');
    const luecken = b.qa('.pb-lk-gruppe').find((x) => x.querySelector('h4')!.textContent === 'Lücken')!;
    expect(luecken.textContent).toContain('Über 250 m–');
    expect(b.qa('.pb-lk-feld-fehlt').some((e) => /laenge_m|luecken_ueber_250/.test(e.textContent ?? ''))).toBe(false);
    expect(text(b)).not.toContain('undefined');
    // a null pattern is a dash too
    const m = ROH() as any;
    m.kennzahlen.muster = null;
    const c = bau(laufSt(), choreoSt({ choreo: pruefeChoreo(m) }));
    c.tab('choreo').click();
    expect(c.qa('.pb-lk-gruppe').find((x) => x.querySelector('h4')!.textContent === 'Muster')!.textContent).toContain(
      'Typ–'
    );
    expect(c.qa('.pb-lk-feld-fehlt')).toHaveLength(0);
  });
  it('K23: autos/abschnitte in the file → a grey note and nothing of them shown; absent → no note', () => {
    const a = bau(
      laufSt(),
      choreoSt({ choreo: pruefeChoreo({ ...(ROH() as any), autos: [{ id: 1, v_kmh: 77 }], abschnitte: [] }) })
    );
    a.tab('choreo').click();
    expect(a.q('.pb-lk-autos-hinweis').textContent).toBe(
      'Auto- und Abschnittsliste aus der Datei werden noch nicht gelesen'
    );
    expect(a.q('.pb-lk-autos-hinweis').classList.contains('pb-note')).toBe(true);
    expect(text(a)).not.toContain('77');
    const b = zu();
    expect(b.q('.pb-lk-autos-hinweis')).toBeNull();
  });
  it('linie_quelle in the head: "Linie: <datei> (Eingabe <12>)"; absent → no line', () => {
    const a = bau(
      laufSt(),
      choreoSt({ choreo: mitDaten({ linie_quelle: { datei: 'strecke.json', input_sha: 'abcdef0123456789abcd' } }) })
    );
    a.tab('choreo').click();
    expect(a.q('.pb-lk-choreo-linie').textContent).toBe('Linie: strecke.json (Eingabe abcdef012345)');
    expect(zu().q('.pb-lk-choreo-linie')).toBeNull();
  });
  it('figures that cannot be read: one note, the picture and the legend stay; no figures at all: "Keine Kennzahlen"', () => {
    const a = bau(laufSt(), choreoSt({ choreo: undefined, kennzahlenFehler: true, standKennzahlen: null }));
    a.tab('choreo').click();
    expect(text(a)).toContain('Kennzahlen nicht lesbar');
    expect(a.q('.pb-lk-legende-choreo')).toBeTruthy();
    const b = bau(laufSt(), choreoSt({ choreo: undefined, standKennzahlen: null }));
    b.tab('choreo').click();
    expect(text(b)).toContain('Keine Kennzahlen zu diesem Bild');
  });
  it('markup in any value stays text (no element from the JSON)', () => {
    const evil = '<img src=x onerror=alert(1)><b>x</b>';
    const b = bau(laufSt(), choreoSt({ choreo: mitDaten({ karte: evil, hinweise: [evil] }, { evil_feld: evil }) }));
    b.tab('choreo').click();
    expect(b.q('.pb-lk-flaechen').querySelector('b')).toBeNull();
    expect(b.qa('.pb-lk-flaechen img').every((i) => i.classList.contains('pb-lk-streckenband'))).toBe(true);
    expect(text(b)).toContain(evil);
  });
});

describe('the legends (Nachtrag 6, 7)', () => {
  const legende = (choreo: unknown) => {
    const b = bau(laufSt(), choreoSt({ choreo }));
    b.tab('choreo').click();
    return b;
  };
  const e = (over: Record<string, unknown> = {}) => ({
    art: 'bremsstelle',
    farbe: '#ff2828',
    text: 'Bremse',
    symbol: 'kreis',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
    ...over,
  });
  it('missing in the file: the fixed values (18 rows), no note', () => {
    const b = legende(mitDaten());
    expect(b.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile')).toHaveLength(18);
    expect(b.qa('.pb-lk-leg-hinweis')).toHaveLength(0);
    expect(b.q('.pb-lk-leg-linie-tempo .pb-lk-leg-balken').style.background).toContain('linear-gradient');
  });
  it('from the file: its entries in its order go before the fixed values (which are then not shown); text only', () => {
    const b = legende(
      mitDaten({
        legende: [
          e({ text: 'Zweitens <b>x</b>', art: 'start', symbol: 'kreis' }),
          e({ text: 'Erstens' }),
          e({ art: 'typ', typ: 'U', symbol: 'quadrat', text: 'Umfahren', farbe: '#112233' }),
        ],
      })
    );
    const zeilen = b.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile');
    expect(zeilen.map((z) => z.querySelector('.pb-lk-leg-text')!.textContent)).toEqual([
      'Zweitens <b>x</b>',
      'Erstens',
      'Umfahren',
    ]);
    expect(zeilen[0].querySelector('b')).toBeNull();
    expect(zeilen[2].querySelector('svg text')!.textContent).toBe('U');
    expect(b.qa('.pb-lk-muster .pb-lk-leg-farbe')[0].style.background).toMatch(/rgb\(17, 34, 51\)|#112233/); // the pattern uses the file's colour
  });
  it.each(['linie', 'kreis', 'rechteck', 'pfeil', 'gestrichelt', 'quadrat'])(
    'symbol %s is an inline SVG in the colour given',
    (symbol) => {
      const b = legende(mitDaten({ legende: [e({ symbol, farbe: '#123456' })] }));
      const svg = b.q('.pb-lk-legende-choreo svg');
      expect(svg).toBeTruthy();
      expect(svg.outerHTML.toLowerCase()).toContain('#123456');
    }
  );
  it('symbol null: a colour dot; linie_tempo: the bar from farbe to farbe_bis with the ends from von/bis/einheit', () => {
    const b = legende(
      mitDaten({
        legende: [
          e({ symbol: null, art: 'linie_quelle', text: 'Linie: x.json' }),
          e({
            art: 'linie_tempo',
            symbol: 'linie',
            farbe: '#3c78ff',
            farbe_bis: '#ff9614',
            von: 0,
            bis: 200,
            einheit: 'km/h',
            text: 'Tempo',
          }),
        ],
      })
    );
    const z = b.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile');
    expect(z[0].querySelector('.pb-lk-leg-farbe')).toBeTruthy();
    expect(z[0].querySelector('svg')).toBeNull();
    expect(z[1].querySelector('.pb-lk-leg-balken')!.getAttribute('style')).toContain('#3c78ff');
    expect(z[1].querySelector('.pb-lk-leg-enden')!.textContent).toBe('0 km/h – 200 km/h');
  });
  it('a single bad entry: left out with "Legenden-Eintrag N unlesbar", the others stand', () => {
    const b = legende(mitDaten({ legende: [e({ text: 'ok' }), { art: 'x' }, e({ text: 'auch ok' })] }));
    expect(b.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile')).toHaveLength(2);
    expect(b.qa('.pb-lk-leg-hinweis').map((n) => n.textContent)).toEqual(['Legenden-Eintrag 2 unlesbar']);
  });
  it('not a list: the fixed values and "Legende im JSON unlesbar"; 65 entries: 64 and "+1 weitere"', () => {
    const a = legende(mitDaten({ legende: 'kaputt' }));
    expect(a.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile')).toHaveLength(18);
    expect(a.q('.pb-lk-leg-hinweis').textContent).toBe('Legende im JSON unlesbar');
    const b = legende(mitDaten({ legende: Array.from({ length: 65 }, () => e()) }));
    expect(b.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile')).toHaveLength(64);
    expect(b.q('.pb-lk-leg-hinweis').textContent).toBe('+1 weitere');
  });
  it('K24: an empty `legende` list: the fixed values WITH the grey note "Legende in der Datei leer"', () => {
    const b = legende(mitDaten({ legende: [] }));
    expect(b.qa('.pb-lk-legende-choreo .pb-lk-leg-zeile')).toHaveLength(18);
    expect(b.qa('.pb-lk-leg-hinweis').map((n) => n.textContent)).toEqual(['Legende in der Datei leer']);
    expect(b.q('.pb-lk-leg-hinweis').classList.contains('pb-note')).toBe(true);
  });
  it('the run legend: the speed bar 0-100-200 km/h with the fixed stops, the track symbol, the crash ring (red on black)', () => {
    const b = bau();
    expect(b.q('.pb-lk-leg-skala .pb-lk-leg-balken').getAttribute('style')).toMatch(
      /#3c78ff.*#ffeb3c.*#ff5a28|rgb\(60, 120, 255\).*rgb\(255, 235, 60\).*rgb\(255, 90, 40\)/
    );
    expect(b.q('.pb-lk-leg-skala .pb-lk-leg-enden').textContent).toBe('0 · 100 · 200 km/h');
    expect(b.q('.pb-lk-leg-skala .pb-lk-leg-text').textContent).toBe('Tempo, ab 200 km/h gleiche Farbe');
    expect(b.q('.pb-lk-legende-lauf').textContent).toContain('Lücken über 60 m sind nicht verbunden');
    const ring = b.q('.pb-lk-leg-crash svg').outerHTML.toLowerCase();
    expect(ring).toContain('#eb1e1e');
    expect(ring).toContain('#000000');
    expect(b.q('.pb-lk-leg-hinweis')).toBeNull();
  });
  it('a `tempo_skala` of the file that differs from 0-200 km/h: its values on the bar and a note', () => {
    const b = bau(laufSt({ kennzahlen: { ...GUT, tempo_skala: { min: 10, max: 120.5, einheit: 'mph' } } }));
    expect(b.q('.pb-lk-leg-skala .pb-lk-leg-enden').textContent).toBe('10 · 65,3 · 120,5 mph');
    expect(b.q('.pb-lk-leg-hinweis').textContent).toContain('weicht von 0–200 km/h ab');
  });
  it('the run head: device and the date with its zone (04.12.2026 09:30 (+01:00)), the build as 7 characters', () => {
    const b = bau();
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Lauf vom 04.12.2026 09:30 (+01:00) · Pixel 8');
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Stand abcdef1');
    const z = bau(laufSt({ kennzahlen: { ...GUT, datum: '2026-12-04T09:30:00Z' } }));
    expect(z.q('.pb-lk-band-zeile').textContent).toContain('09:30 (UTC)');
  });
});

describe('K20: the fixed colours are those of a COPY of legenden-quellen.md that carries the sha256 of its source', () => {
  const md = readFileSync(join(__dirname, 'fixtures', 'legenden-quellen.md'), 'utf8');
  const [kopf, ...rest] = md.split('\n');
  const koerper = rest.join('\n');
  const { win } = boot();
  const L = win.__legende as { lauf: any; choreo: any[] };
  it('the copy says which source it is (its sha256) and its body is exactly that source', () => {
    const m = /sha256 der Quelle: ([0-9a-f]{64})/.exec(kopf)!;
    expect(m[1].slice(0, 8)).toBe('d916d786');
    expect(createHash('sha256').update(koerper).digest('hex')).toBe(m[1]);
  });
  const abschnitt = (name: string) => koerper.split(/^## /m).find((s) => s.startsWith(name))!;
  it('the run: the three stops, the track (16 / 10 px, 60 m) and the crash ring', () => {
    const t = abschnitt('Letzter Lauf');
    for (const s of L.lauf.tempo.stuetzen) expect(t).toContain(`{${s.t} ${s.farbe}}`);
    expect(t).toContain(`schwarzer Rand ${L.lauf.spur.randPx} px`);
    expect(t).toContain(`Tempofarbe ${L.lauf.spur.tempoPx} px`);
    expect(t).toContain(`Sprünge > ${L.lauf.spur.luecke_m} m`);
    expect(t).toContain(`roter Ring ${L.lauf.crash.ring} r ${L.lauf.crash.r} px, Strich ${L.lauf.crash.strich} px`);
    expect(t).toContain(
      `schwarzer Außenring ${L.lauf.crash.aussen} r ${L.lauf.crash.aussenR} px, Strich ${L.lauf.crash.aussenStrich} px`
    );
  });
  it('the choreography: every fixed colour appears in its line of the source', () => {
    const t = abschnitt('Choreografie');
    const farbe = (art: string, typ?: string) =>
      L.choreo.find((x) => x.art === art && (typ === undefined || x.typ === typ));
    // an entry of the source may continue on the next lines (until the next "- ")
    const zeile = (kopfwort: string) => {
      const l = t.split('\n');
      const i = l.findIndex((x) => x.startsWith(`- ${kopfwort}`));
      let j = i + 1;
      while (j < l.length && !l[j].startsWith('- ')) j++;
      return l.slice(i, j).join(' ');
    };
    const linie = zeile('LINIE');
    expect(linie).toContain(`${farbe('linie_tempo').farbe} (0) → ${farbe('linie_tempo').farbe_bis}`);
    expect(linie).toContain(`${farbe('linie_gegenspur').farbe} = Gegenspur`);
    expect(zeile('BREMSSTELLE')).toContain(farbe('bremsstelle').farbe);
    const abschn = zeile('ABSCHNITTE');
    for (const typ of ['U', 'E', 'B', 'V', 'R', 'P', '?'])
      expect(abschn, typ).toContain(`${typ} ${farbe('typ', typ).farbe}`);
    expect(zeile('AUTO')).toContain(farbe('auto').farbe); // the colour of the text `<id> <km/h>` (the rectangle takes the type colour)
    const gegen = zeile('GEGENVERKEHR');
    expect(gegen).toContain(farbe('gegenverkehr').farbe);
    expect(gegen).toContain(farbe('gegenverkehr').akzent);
    expect(zeile('OHNE GEGENVERKEHR')).toContain(farbe('ohne_gegenverkehr').farbe);
    const luecke = zeile('LÜCKE');
    expect(luecke).toContain(farbe('luecke').farbe);
    expect(luecke).toContain(farbe('luecke_lang').farbe);
    const sz = zeile('START');
    expect(sz).toContain(farbe('start').farbe);
    expect(sz).toContain(farbe('ziel').farbe);
    expect(sz).toContain(farbe('polizei').farbe);
  });
  it('every fixed entry has an art of the server list and the order of the types is that of the source', () => {
    const arten = new Set([
      'linie_tempo',
      'linie_gegenspur',
      'bremsstelle',
      'typ',
      'auto',
      'gegenverkehr',
      'ohne_gegenverkehr',
      'luecke',
      'luecke_lang',
      'start',
      'ziel',
      'polizei',
      'linie_quelle',
    ]);
    expect(L.choreo.every((x) => arten.has(x.art))).toBe(true);
    expect(L.choreo.filter((x) => x.art === 'typ').map((x) => x.typ)).toEqual(['U', 'E', 'B', 'V', 'R', 'P', '?']);
  });
});

describe('a new run while the page is open (Nachtrag 6, point 3; K19)', () => {
  afterEach(() => vi.useRealTimers());
  const mitZeit = () => vi.useFakeTimers();
  const mit = (holen: Holen, lauf: unknown = laufSt(), choreo: unknown = choreoSt()) => bau(lauf, choreo, holen);
  const neuerLauf = (png: string, json: string, extra: Record<string, unknown> = {}) =>
    laufSt({ abgleich: `${png}|${json}`, stand: T0 + 60000, ...extra });
  const verstecke = (win: any, wert: string) =>
    Object.defineProperty(win.document, 'visibilityState', { value: wert, configurable: true });

  it('asks nothing while the tab is "Karte" or the page is hidden; asks the layer of the shown tab otherwise (every 15 s)', async () => {
    mitZeit();
    const holen = vi.fn(async () => laufSt());
    const b = mit(holen);
    b.tab('karte').click();
    await vi.advanceTimersByTimeAsync(15000);
    expect(holen).not.toHaveBeenCalled();
    b.tab('lauf').click();
    verstecke(b.win, 'hidden');
    await vi.advanceTimersByTimeAsync(15000);
    expect(holen).not.toHaveBeenCalled();
    verstecke(b.win, 'visible');
    await vi.advanceTimersByTimeAsync(15000);
    expect(holen).toHaveBeenCalledTimes(1);
    expect(holen).toHaveBeenCalledWith('lauf');
    b.tab('choreo').click();
    await vi.advanceTimersByTimeAsync(15000);
    expect(holen).toHaveBeenLastCalledWith('choreo');
  });
  it('nothing changed: nothing is rebuilt', async () => {
    mitZeit();
    const b = mit(async () => laufSt());
    const flaeche = b.q('.pb-lk-flaeche');
    await vi.advanceTimersByTimeAsync(45000);
    expect(b.q('.pb-lk-flaeche')).toBe(flaeche);
  });
  it('picture AND figures are new: the area, the picture address (?v=<stand>) and the band are rebuilt; the map, the pins and an open comment stay', async () => {
    mitZeit();
    const nach = neuerLauf('999-1', '888-2', { kennzahlen: { ...GUT, geraet: 'Neues Geraet' } });
    const b = mit(async () => nach);
    const svg = b.q('.pb-lk-svg');
    const pin = b.doc.createElementNS('http://www.w3.org/2000/svg', 'g');
    pin.setAttribute('class', 'pb-lk-pin');
    svg.append(pin);
    const feld = b.doc.createElement('textarea');
    feld.value = 'halber Kommentar';
    b.wrap.append(feld);
    const kartenBild = b.q('.pb-lk-bild:not(.pb-lk-ebene-bild)');
    await vi.advanceTimersByTimeAsync(15000);
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Neues Geraet');
    expect(b.q<HTMLImageElement>('.pb-lk-lauf').getAttribute('src')).toBe(
      `/api/board/levelkarte/L07/ebene/lauf/bild?v=${T0 + 60000}`
    );
    expect(b.q('.pb-lk-svg')).toBe(svg);
    expect(svg.contains(pin)).toBe(true);
    expect(b.q('.pb-lk-bild:not(.pb-lk-ebene-bild)')).toBe(kartenBild);
    expect(feld.isConnected).toBe(true);
    expect(feld.value).toBe('halber Kommentar');
    expect(b.q('.pb-lk-unvollstaendig')).toBeNull();
  });
  it('only the picture is new: not at the first look; 10 s later it is shown anyway, with "Lauf-Daten unvollständig"', async () => {
    mitZeit();
    const holen = vi.fn(async () =>
      neuerLauf('999-1', `${T0 - 1000}-50`, { kennzahlen: { ...GUT, geraet: 'Nur Bild neu' } })
    );
    const b = mit(holen);
    await vi.advanceTimersByTimeAsync(15000);
    expect(b.q('.pb-lk-band-zeile').textContent).not.toContain('Nur Bild neu');
    expect(b.q('.pb-lk-unvollstaendig')).toBeNull();
    await vi.advanceTimersByTimeAsync(9000);
    expect(holen).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1100);
    expect(holen).toHaveBeenCalledTimes(2);
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Nur Bild neu');
    expect(b.q('.pb-lk-unvollstaendig').textContent).toBe('Lauf-Daten unvollständig');
  });
  it('the second file follows within the 10 s: shown at once, without the note', async () => {
    mitZeit();
    let n = 0;
    const b = mit(async () =>
      ++n === 1
        ? neuerLauf('999-1', `${T0 - 1000}-50`)
        : neuerLauf('999-1', '888-2', { kennzahlen: { ...GUT, geraet: 'Beide neu' } })
    );
    await vi.advanceTimersByTimeAsync(15000);
    await vi.advanceTimersByTimeAsync(10000);
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Beide neu');
    expect(b.q('.pb-lk-unvollstaendig')).toBeNull();
  });
  it('K19: only the figures file is new: it is picked up (after the wait) and the "older run" note follows the FILE times, not `abgleich`', async () => {
    mitZeit();
    const holen = async () =>
      neuerLauf(`${T0}-100`, '777-9', {
        stand: T0,
        standKennzahlen: T0 - 30 * 60 * 1000,
        kennzahlen: { ...GUT, geraet: 'Nur JSON neu' },
      });
    const b = mit(holen);
    await vi.advanceTimersByTimeAsync(15000);
    await vi.advanceTimersByTimeAsync(10000);
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Nur JSON neu');
    expect(b.q('.pb-lk-aelter').textContent).toBe('Kennzahlen evtl. von einem älteren Lauf'); // 30 min between the files (K10, unchanged)
    expect(b.q<HTMLImageElement>('.pb-lk-lauf').getAttribute('src')).toBe(
      `/api/board/levelkarte/L07/ebene/lauf/bild?v=${T0}`
    ); // the picture address follows the picture
  });
  it('a server without `abgleich`: the file times take its place', async () => {
    mitZeit();
    const nach = { ...laufSt({ stand: T0 + 5, standKennzahlen: T0 + 6, kennzahlen: { ...GUT, geraet: 'Per Zeit' } }) };
    delete (nach.info as any).abgleich;
    const alt = laufSt();
    delete (alt.info as any).abgleich;
    const b = mit(async () => nach, alt);
    await vi.advanceTimersByTimeAsync(15000);
    expect(b.q('.pb-lk-band-zeile').textContent).toContain('Per Zeit');
  });
  it('the layer appears (was missing) or goes away: the tab shows it at once', async () => {
    mitZeit();
    let z = 'ok';
    const b = mit(async () => (z === 'ok' ? laufSt() : laufSt({}, 'fehlt')), laufSt({}, 'fehlt'));
    b.tab('lauf').click();
    z = 'fehlt';
    await vi.advanceTimersByTimeAsync(15000);
    expect(b.q('.pb-lk-ebene-fehlt').textContent).toBe('Noch kein Lauf-Bild für L07.');
    z = 'ok';
    await vi.advanceTimersByTimeAsync(15000);
    expect(b.q('.pb-lk-ebene-fehlt')).toBeNull();
    expect(b.q('.pb-lk-band')).toBeTruthy();
  });
  it('failures: no reload, no error bar; after 3 in a row "Abgleich unterbrochen" and 60 s between looks; the first answer clears it', async () => {
    mitZeit();
    let antwort: unknown = null;
    const holen = vi.fn(async () => antwort);
    const b = mit(holen);
    const flaeche = b.q('.pb-lk-flaeche');
    await vi.advanceTimersByTimeAsync(15000);
    await vi.advanceTimersByTimeAsync(15000);
    expect(b.q('.pb-lk-unterbrochen')).toBeNull();
    expect(b.q('.pb-lk-flaeche')).toBe(flaeche);
    await vi.advanceTimersByTimeAsync(15000);
    expect(holen).toHaveBeenCalledTimes(3);
    expect(b.q('.pb-lk-unterbrochen').textContent).toBe('Abgleich unterbrochen');
    await vi.advanceTimersByTimeAsync(59000);
    expect(holen).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1100);
    expect(holen).toHaveBeenCalledTimes(4);
    antwort = laufSt();
    await vi.advanceTimersByTimeAsync(60000);
    expect(b.q('.pb-lk-unterbrochen')).toBeNull();
    await vi.advanceTimersByTimeAsync(15000);
    expect(holen).toHaveBeenCalledTimes(6); // back to 15 s
  });
  it('a state with z "fehler" and a throwing loader both count as a failure', async () => {
    mitZeit();
    let wie = 0;
    const holen = vi.fn(async () => {
      if (++wie % 2) throw new Error('boom');
      return laufSt({}, 'fehler');
    });
    const b = mit(holen);
    await vi.advanceTimersByTimeAsync(45000);
    expect(b.q('.pb-lk-unterbrochen')).toBeTruthy();
  });
  it('a page that was drawn anew (the strip is gone) asks no more', async () => {
    mitZeit();
    const holen = vi.fn(async () => laufSt());
    const b = mit(holen);
    b.wrap.remove();
    await vi.advanceTimersByTimeAsync(60000);
    expect(holen).not.toHaveBeenCalled();
  });
  it('without a loader nothing is scheduled (the mini map, an old caller)', async () => {
    mitZeit();
    const b = bau();
    await vi.advanceTimersByTimeAsync(60000);
    expect(b.q('.pb-lk-flaeche')).toBeTruthy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the phone: tabs wrap, nothing runs out of the page (Nachtrag 5, point 7)', () => {
  it('the tabs wrap; the areas, the figures, the legend rows and the strip can shrink and break', () => {
    expect(css).toMatch(/\.pb-lk-umschalter \{[^}]*flex-wrap: wrap;/);
    expect(css).toMatch(/\.pb-lk-flaechen \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\.pb-lk-flaeche \{[^}]*min-width: 0;/);
    expect(css).toMatch(/\.pb-lk-streckenband \{[^}]*max-width: 100%;[^}]*height: auto;/);
    expect(css).toMatch(/\.pb-lk-gruppe \{[^}]*min-width: 0;[^}]*flex: 1 1 220px;/);
    expect(css).toMatch(/\.pb-lk-dl dd \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.pb-lk-leg-liste \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(260px, 1fr\)\);/);
    expect(css).toMatch(/\.pb-lk-leg-text \{[^}]*overflow-wrap: anywhere;/);
  });
});
