/**
 * @fileoverview Part 3 "Level-Konzept" of the level page, the tree profile's play type and chapter, the layer "Konzept" on
 * the map (lettered marks, hover/click coupling, metre chip zoom) and the overview of a collection point (Auftrag L3).
 * jsdom has no layout: no scrollWidth checks; the phone rules are read off the stylesheet.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { steckbriefUeberApi } from './board-steckbrief-api.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', lv, f), 'utf8'));
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-media-ui.js',
  'board-ziel-ui.js',
  'board-steckbrief-ui.js',
  'board-baum-ui.js',
  'board-baum-neu-ui.js',
  'board-baum-ordner-ui.js',
  'board-begriffe-ui.js',
  'board-thema-ui.js',
  'board-punkt-ui.js',
  'board-punkt-verlauf-ui.js',
  'board-seite-ui.js',
  'board-levelkarte-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
];
const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const node = (key: string, art: string, name: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key,
  art,
  name,
  status: null,
  haupt: true,
  gruppe: null,
  anzahl: 0,
  erledigtTw: false,
  zaehler: { offen: 0, erledigt: 0 },
  bezuege: [],
  kinder: [],
  ...over,
});
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 8, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:level', 'bereich', 'Level', {
      kinder: [
        node('punkt:lv-07', 'meilenstein', 'Level 7'),
        node('punkt:lv-08', 'meilenstein', 'Level 8'),
        node('punkt:lv-11', 'meilenstein', 'Level 11'),
        node('punkt:lv-12', 'meilenstein', 'Level 12'),
        node('punkt:lv-1-5', 'meilenstein', 'L1–L5 Grundstrecken', {
          kinder: [
            node('punkt:lv-07', 'meilenstein', 'Level 7', { key: 'sammel:lv-07', status: 'fertig' }),
            node('punkt:lv-08', 'verweis', 'Level 8 ↗', { key: 'sammel:lv-08', ziel: 'punkt:lv-08' }),
            node('punkt:thema1', 'thema', 'Kein Level'),
          ],
        }),
        node('punkt:lv-leer', 'meilenstein', 'Sammlung ohne Level'),
      ],
    }),
  ],
});

const LANG = 'Lange Details '.repeat(20).trim();
const konzept07 = {
  spieltyp: 'Flucht',
  kapitel: { nr: 2, name: 'Stadtrand', details: LANG },
  interessant: [
    { hid: 'aaaaaaa1', text: 'Trichter und Vollsperre', m: 600, bild: U(1) },
    { hid: 'aaaaaaa2', text: '<img src=x onerror="window.__xss=1">', m: 100.5 },
    { hid: 'aaaaaaa3', text: 'Ohne Stelle' },
    { hid: 'aaaaaaa4', text: 'Hinter dem Ziel', m: 99999 },
  ],
  at: '2026-11-30T08:00:00Z',
  autor: 'gp-w1',
};
const steckbrief = (key: string) => ({
  projekt: 'neon',
  key,
  name: `Level ${key}`,
  bereich: 'level',
  status: key === 'lv-07' ? 'fertig' : 'offen',
  joe: null,
  bilder: null,
  levelkonzept: key === 'lv-07' ? konzept07 : null,
  levelkonzeptFassungen: [],
  felder: [
    {
      key: 'laenge',
      label: 'Länge',
      aktuell: key === 'lv-08' ? { wert: '1,2 km', ts: 't', autor: 'a' } : null,
      verlauf: [],
    },
    {
      key: 'ziel',
      label: 'Ziel',
      aktuell: key === 'lv-08' ? { wert: 'Zur Brücke fahren', ts: '2026-11-30T08:00:00Z', autor: 'gp-w1' } : null,
      verlauf: [],
    },
    { key: 'stand', label: 'Stand', aktuell: null, verlauf: [] },
  ],
  karten: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  kartenTeile: [],
  eintraege: 1,
});

const antwort = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
function karteAntwort(lv: string) {
  if (lv === 'L07')
    return antwort(200, { lv, ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as object) });
  if (lv === 'L12') {
    const k = pruefeLevelkarte(fx('L01', 'L01.json'), { ...fx('L01', 'transform.json'), platzhalter: true }) as object;
    return antwort(200, { lv, ...k });
  }
  return antwort(404, { error: 'karte fehlt', lv });
}

async function boot() {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  win.HTMLElement.prototype.scrollIntoView = vi.fn();
  const app = Object.create(win.__App.prototype);
  win.app = app;
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: {
      projekt: 'neon',
      bereiche: [{ key: 'level', name: 'Level', leitung: 'gameplay-leitung', meilensteine: [] }],
      ohneBereich: { meilensteine: [], karten: [] },
    },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._api = vi.fn(async (u: string) => {
    const m = /levelkarte\/(L\d\d)$/.exec(u);
    return m ? karteAntwort(m[1]) : null;
  });
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return steckbrief(decodeURIComponent(ms[1]));
    if (u.includes('/fragen')) return [];
    if (u.includes('/verlauf')) return { eintraege: [] };
    return null;
  });
  steckbriefUeberApi(app);
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app.openBoard = vi.fn(() => {});
  await app._boardBaumLoad();
  return { app, win, doc: win.document as Document };
}
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const oeffne = async (app: any, key: string) => {
  app._boardPunktOeffnen(key);
  await sleep(40);
};
const fire = (doc: Document, el: Element, type: string) =>
  el.dispatchEvent(new (doc.defaultView as any).MouseEvent(type, { bubbles: true }));
const teil3 = (doc: Document) => doc.querySelector('#pbPs-lv-konzept')!;

describe('Part 3 with a concept', () => {
  it('sits between pictures and Eckdaten; play type big with the map hint small, chapter as one line', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    expect([...doc.querySelectorAll('.pb-lv > .pb-ps-sec > h2')].map((h) => h.textContent)).toEqual([
      'Karte',
      'Level-Konzept',
      'Eckdaten',
    ]);
    const t = teil3(doc);
    expect(t.querySelector('.pb-kz-typ b')!.textContent).toBe('Flucht');
    expect(t.querySelector('.pb-kz-hinweis')!.textContent).toContain('Abschütteln');
    expect(t.querySelector('.pb-kz-kname')!.textContent).toBe('Kapitel 2 · Stadtrand');
    // C-2: the chapter's `details` text is no longer shown (it stays stored).
    expect(t.querySelector('.pb-kz-details')).toBeNull();
    expect(t.querySelector('.pb-kz-frage')!.textContent).toBe('Was macht das Level interessant?');
  });

  // C-2: `details` of the chapter is not shown any more; the old folding button and its style are gone.
  it('the chapter shows no details text and no "mehr" button', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    expect(teil3(doc).querySelector('.pb-kz-details')).toBeNull();
    expect(teil3(doc).querySelector('.pb-kz-mehr')).toBeNull();
  });

  // C-2: the chapter line links to the chapter's page when that point is in the tree.
  it('the chapter has a link to its page only when that point exists', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    expect(teil3(doc).querySelector('.pb-kz-kapitelseite')).toBeNull(); // kap-2 is not in this tree
    const echt = app._boardPunktZeile.bind(app);
    app._boardPunktZeile = (k: string) => (k === 'kap-2' ? { node: {} } : echt(k));
    app._renderBoard();
    await sleep(40);
    const b = teil3(doc).querySelector('.pb-kz-kapitelseite') as HTMLButtonElement;
    expect(b.textContent).toBe('Kapitelseite 2');
    const auf = vi.fn();
    app._boardPunktOeffnen = auf;
    b.click();
    expect(auf).toHaveBeenCalledWith('kap-2');
  });

  it('lists A to D with sentence, metre chip, small picture; hostile text stays text', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const z = [...teil3(doc).querySelectorAll('.pb-kz-zeile')];
    expect(z.map((li) => li.querySelector('.pb-kz-buchstabe')!.textContent)).toEqual(['A', 'B', 'C', 'D']);
    expect(z[0].querySelector('.pb-kz-satz')!.textContent).toBe('Trichter und Vollsperre');
    expect(z[0].querySelector('.pb-kz-m')!.textContent).toBe('m 600');
    expect(z[1].querySelector('.pb-kz-m')!.textContent).toBe('m 100,5');
    expect(z[2].querySelector('.pb-kz-m')).toBe(null);
    expect(z[0].querySelector('img.pb-kz-bild')!.getAttribute('src')).toBe(
      `/api/board/projekt/neon/meilenstein/lv-07/kopie/${U(1)}`
    );
    expect(z[1].querySelector('.pb-kz-satz')!.textContent).toBe('<img src=x onerror="window.__xss=1">');
    expect(teil3(doc).querySelector('img[onerror]')).toBe(null);
    expect((doc.defaultView as any).__xss).toBeUndefined();
    // beyond the route: shown, but no mark and no zoom
    expect(z[3].querySelector('.pb-kz-m')!.tagName).toBe('SPAN');
    expect(z[3].textContent).toContain('außerhalb der Strecke');
  });

  it('a click on the picture opens the large view with all concept pictures', async () => {
    const { app, doc } = await boot();
    app._boardOpenLightbox = vi.fn();
    await oeffne(app, 'lv-07');
    (teil3(doc).querySelector('img.pb-kz-bild') as HTMLElement).click();
    expect(app._boardOpenLightbox).toHaveBeenCalledTimes(1);
    const [liste, start] = app._boardOpenLightbox.mock.calls[0];
    expect(start).toBe(0);
    expect(liste[0]).toMatchObject({ kind: 'bild', title: 'm 600' });
    expect(liste[0].src).toContain(`/kopie/${U(1)}`);
  });
});

describe('Layer "Konzept" on the map', () => {
  it('is its own switch, lettered marks only for highlights with a place on the route, own data attribute', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const lk = doc.querySelector('.pb-lk')!;
    expect([...lk.querySelectorAll('.pb-lk-schalter')].map((x) => x.textContent)).toContain('Konzept');
    const marken = [...lk.querySelectorAll('g.pb-lk-konz')];
    expect(marken.map((g) => g.getAttribute('data-kz'))).toEqual(['0', '1']);
    expect(marken.map((g) => g.querySelector('text')!.textContent)).toEqual(['A', 'B']);
    expect(lk.querySelector('[data-nr]')).toBe(null); // the picture numbers are not touched
    const cb = lk.querySelector('input[data-ebene="konzept"]') as HTMLInputElement;
    cb.checked = false;
    cb.dispatchEvent(new (doc.defaultView as any).Event('change'));
    expect((lk.querySelector('g[data-ebene="konzept"]') as unknown as SVGElement).style.display).toBe('none');
  });

  it('hover couples row and mark both ways; a click on a mark scrolls to its row', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const zeile = teil3(doc).querySelector('.pb-kz-zeile[data-kz="0"]')!;
    const marke = doc.querySelector('g.pb-lk-konz[data-kz="0"]')!;
    fire(doc, zeile, 'mouseenter');
    expect(marke.classList.contains('hervor')).toBe(true);
    expect(zeile.classList.contains('hervor')).toBe(true);
    fire(doc, zeile, 'mouseleave');
    expect(marke.classList.contains('hervor')).toBe(false);
    fire(doc, marke, 'mouseenter');
    expect(zeile.classList.contains('hervor')).toBe(true);
    fire(doc, marke, 'mouseleave');
    expect(zeile.classList.contains('hervor')).toBe(false);
    (doc.defaultView as any).HTMLElement.prototype.scrollIntoView.mockClear();
    fire(doc, marke, 'click');
    expect(zeile.classList.contains('hervor')).toBe(true);
    expect((doc.defaultView as any).HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('the metre chip zooms the map to that place and lights the mark', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const karte = doc.querySelector('.pb-lk') as any;
    karte.boardLk.zoomZuM = vi.fn();
    (teil3(doc).querySelector('.pb-kz-zeile[data-kz="0"] button.pb-kz-m') as HTMLButtonElement).click();
    expect(karte.boardLk.zoomZuM).toHaveBeenCalledWith(600);
    expect(doc.querySelector('g.pb-lk-konz[data-kz="0"]')!.classList.contains('hervor')).toBe(true);
  });

  it('zoomZuM on the real map sets a zoom (scale 3) without a layout', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const karte = doc.querySelector('.pb-lk') as any;
    karte.boardLk.zoomZuM(600);
    expect((karte.querySelector('.pb-lk-zoom') as HTMLElement).style.transform).toContain('scale(3)');
    karte.boardLk.zoomZuM(-5); // before the start: that end, never an error
  });
});

describe('Part 3 without a concept', () => {
  it('a level with a "Ziel": its text and "Level-Konzept fehlt (Gameplay-Leitung)", no empty frame', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-08');
    const t = teil3(doc);
    expect(t.querySelector('.pb-kz-ziel')!.textContent).toBe('Zur Brücke fahren');
    expect(t.querySelector('.pb-kz-fehlt')!.textContent).toBe('Level-Konzept fehlt (Gameplay-Leitung)');
    expect([...t.children].map((c) => c.tagName)).toEqual(['H2', 'P', 'P']);
    expect(t.querySelector('.pb-kz-kopf, .pb-kz-liste')).toBe(null);
  });
  it('L11 to L14 and a placeholder map: "noch nicht ausgearbeitet", nothing else', async () => {
    const { app, doc } = await boot();
    for (const key of ['lv-11', 'lv-12']) {
      await oeffne(app, key);
      const t = teil3(doc);
      expect(t.querySelector('.pb-kz-fehlt')!.textContent, key).toBe('noch nicht ausgearbeitet');
      expect(t.textContent).not.toContain('Gameplay-Leitung');
      expect([...t.children].map((c) => c.tagName)).toEqual(['H2', 'P']);
    }
  });
});

describe('Tree profile of a level', () => {
  const waehle = async (app: any, key: string) => {
    app._board.baum.offen.add('bereich:level');
    app._boardBaumSelect(key, true);
    await sleep(40);
  };
  it('play type from the concept (else the map objective), the chapter as one line', async () => {
    const { app, doc } = await boot();
    await waehle(app, 'punkt:lv-07');
    const dl = [...doc.querySelectorAll('.pb-lv-kurzdaten dt, .pb-lv-kurzdaten dd')].map((x) => x.textContent);
    expect(dl.slice(dl.indexOf('Spieltyp'), dl.indexOf('Spieltyp') + 4)).toEqual([
      'Spieltyp',
      'Flucht',
      'Kapitel',
      'Kapitel 2 · Stadtrand',
    ]);
  });
});

describe('Collection point', () => {
  it('a plain list of its levels: name, play type, length, state, ● n; a click opens the level page', async () => {
    const { app, doc } = await boot();
    app._boardBaumWartet = (key: string) => new Set(key === 'punkt:lv-08' ? ['a', 'b'] : []);
    await oeffne(app, 'lv-1-5');
    await sleep(40);
    expect(doc.querySelector('.pb-lv-karte, .pb-lk')).toBe(null); // no level page, no map
    const z = [...doc.querySelectorAll('.pb-sammel-knopf')];
    expect(z.map((b) => b.querySelector('.pb-sammel-name')!.textContent)).toEqual(
      ['Level 7', 'Level 8 ↗'].map((n) => (n === 'Level 8 ↗' ? 'Level 8' : n))
    );
    expect(z[0].querySelector('.pb-sammel-typ')!.textContent).toBe('Flucht');
    expect(z[0].querySelector('.pb-sammel-laenge')!.textContent).toBe('2,3 km');
    expect(z[0].querySelector('.pb-sammel-stand')!.textContent).toBe('fertig');
    expect(z[1].querySelector('.pb-sammel-laenge')!.textContent).toBe('1,2 km');
    expect(z[1].querySelector('.pb-sammel-wartet')!.textContent).toBe('● 2');
    expect(z[0].querySelector('.pb-sammel-wartet')).toBe(null);
    const offen = vi.fn();
    app._boardPunktOeffnen = offen;
    (z[1] as HTMLButtonElement).click();
    expect(offen).toHaveBeenCalledWith('lv-08');
    expect(doc.querySelector('.pb-lv-mehr')).not.toBe(null);
  });
  it('without levels under it the page stays as before (jump bar)', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-leer');
    expect(doc.querySelector('.pb-sammel-liste')).toBe(null);
    expect(doc.querySelector('.pb-ps-nav')).not.toBe(null);
  });
});

describe('Phone and safety', () => {
  const css = read('board.css');
  it('chips are at least 44 px, rows and text wrap, the head goes to one column below 600 px', () => {
    expect(css).toMatch(/button\.pb-kz-mchip|\.pb-kz-mchip \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.pb-kz-mchip \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.pb-sammel-knopf \{[^}]*min-height: 44px/);
    expect(css).toMatch(/\.pb-kz-mitte \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/@media \(max-width: 600px\) \{\s*\.pb-kz-kopf \{\s*grid-template-columns: minmax\(0, 1fr\)/);
  });
  it('the new module never uses innerHTML (or any HTML-parsing sink)', () => {
    expect(read('board-levelkonzept-ui.js')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
  it('the script is loaded after board-levelseite-ui.js', () => {
    const html = read('index.html');
    expect(html.indexOf('board-levelkonzept-ui.js')).toBeGreaterThan(html.indexOf('board-levelseite-ui.js'));
  });
});
