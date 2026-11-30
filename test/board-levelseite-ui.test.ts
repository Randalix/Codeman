/**
 * @fileoverview Level page and the tree's short profile (board-levelseite-ui.js, board-levelkarte-ui.js; Auftrag L1a):
 * head with pills (what is missing is left out), ONE column of 1 Karte, 2 Bilder entlang der Strecke, 5 Eckdaten with
 * "Details" and "Mehr"; pictures sorted by metre with numbers, "ohne Stelle" without a placeholder, hover coupling in both
 * directions, "vorläufige Strecke", "Karte fehlt (L11)", 503, no parts 3/4, other points unchanged, URLs through
 * the base path, and the tree's profile with its cache. No scrollWidth checks (jsdom has no layout).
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
  summe: { punkte: 6, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:level', 'bereich', 'Level', {
      kinder: [
        node('punkt:lv-07', 'meilenstein', 'Level 7'),
        node('punkt:lv-11', 'meilenstein', 'Level 11'),
        node('punkt:lv-12', 'meilenstein', 'Level 12'),
        node('punkt:lv-13', 'meilenstein', 'Level 13'),
        node('punkt:lv-6-10', 'meilenstein', 'Level 6–10'),
        node('punkt:thema1', 'thema', 'Ein Thema'),
      ],
    }),
  ],
});

const teile = [
  { name: 'Spät', zustand: 'ok', bild: U(3), m: 900, text: 'Am Ende' },
  { name: 'Kreuzung', zustand: 'ok', bild: U(1), m: 255, bildart: 'spiel', text: 'Hier abgebogen' },
  { name: 'Stück', zustand: 'ok', bild: U(2), m: 70, m_bis: 200, bildart: 'schema' },
  { name: 'Ohne Ort', zustand: 'ok', bild: U(4) },
  { name: 'Zu weit', zustand: 'ok', bild: U(5), m: 99999 },
  { name: 'Nur Text', zustand: 'ok', text: 'kein Bild, kein Platz' },
  { name: '<img src=x onerror="window.__xss=1">', zustand: 'ok', bild: U(6), m: 500 },
];
const kopie = (n: number, mime = 'image/png') => ({
  art: 'datei',
  pfad: `/x/b${n}.png`,
  kopie: { id: U(n), mime, size: 8 },
});
const steckbrief = (key: string, mitBilder: boolean) => ({
  projekt: 'neon',
  key,
  name: `Level ${key}`,
  bereich: 'level',
  status: 'offen',
  joe: null,
  bilder: mitBilder
    ? {
        teile,
        refs: [1, 2, 3, 4, 5, 6, 7].map((n) => kopie(n, n === 3 ? 'video/mp4' : 'image/png')),
        ts: '2026-11-30T08:00:00Z',
        autor: 'gp-w1',
      }
    : null,
  felder: [
    { key: 'laenge', label: 'Länge', aktuell: null, verlauf: [] },
    {
      key: 'ziel',
      label: 'Ziel',
      aktuell: { wert: 'Brücke erreichen', ts: '2026-11-30T08:00:00Z', autor: 'gp-w1' },
      verlauf: [],
    },
    {
      key: 'stand',
      label: 'Stand',
      aktuell: { wert: 'Testfahrt lief', ts: '2026-11-30T08:00:00Z', autor: 'gp-w1' },
      verlauf: [],
    },
    { key: 'polizei', label: 'Polizei', aktuell: null, verlauf: [] },
  ],
  karten: [{ task: U(8), title: 'Strecke bauen', category: 'run', warum: 'zugeordnet' }],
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
  if (lv === 'L13') return antwort(503, { error: 'levelkarten nicht lesbar' });
  return antwort(404, { error: 'karte fehlt', lv });
}

async function boot(opts: { bilder?: boolean; base?: string } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  if (opts.base) win.CodemanBase = { url: (p: string) => `${opts.base}${p}` };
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
  const urls: string[] = [];
  app._api = vi.fn(async (u: string) => {
    urls.push(u);
    const m = /levelkarte\/(L\d\d)$/.exec(u);
    return m ? karteAntwort(m[1]) : null;
  });
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return steckbrief(decodeURIComponent(ms[1]), opts.bilder !== false);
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
  return { app, win, doc: win.document as Document, urls };
}
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const oeffne = async (app: any, key: string) => {
  app._boardPunktOeffnen(key);
  await sleep(20);
};
const titel = (doc: Document) =>
  [...doc.querySelectorAll('.pb-lv > .pb-ps-sec > h2, .pb-lv > details > summary')].map((h) => h.textContent);
const fire = (doc: Document, el: Element, type: string) =>
  el.dispatchEvent(new (doc.defaultView as any).MouseEvent(type, { bubbles: true }));

describe('Level page: head and order', () => {
  it("shows pills for state, length, play type, lead and cards; one column in Joe's order (part 3 is the concept, L3; no bots part 4)", async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const pillen = [...doc.querySelectorAll('.pb-lv-pillen .pb-pill')].map((p) => p.textContent);
    expect(pillen).toEqual(['offen', '2,3 km', 'Abschütteln', 'Leitung gameplay-leitung', '1 Karten']);
    expect(titel(doc)).toEqual(['Karte', 'Bilder entlang der Strecke', 'Level-Konzept', 'Eckdaten', 'Mehr']);
    expect(doc.querySelector('.pb-ps-nav')).toBe(null);
    expect(doc.querySelector('.pb-ps-zahlen')).toBe(null);
    expect(doc.querySelector('.pb-ps-verwalten')).toBe(null);
    const text = doc.querySelector('.pb-ps')!.textContent!;
    expect(text).not.toMatch(/Bots|Platzhalter|kein Bild, kein Platz/);
    expect(doc.querySelector('.pb-ps-titel')!.textContent).toBe('Level 7');
  });

  it('leaves out pills whose value is missing (no map: no length, no play type)', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-11');
    expect([...doc.querySelectorAll('.pb-lv-pillen .pb-pill')].map((p) => p.textContent)).toEqual([
      'offen',
      'Leitung gameplay-leitung',
      '1 Karten',
    ]);
  });

  it('Eckdaten: length from the map, Ziel and Stand from the fields; Details and Mehr are closed', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const dl = [...doc.querySelectorAll('.pb-lv-eck dt, .pb-lv-eck dd')].map((x) => x.textContent);
    expect(dl).toEqual(['Länge', '2,3 km', 'Ziel', 'Brücke erreichen', 'Stand', 'Testfahrt lief']);
    const det = doc.querySelector('.pb-lv-details') as HTMLDetailsElement;
    const mehr = doc.querySelector('.pb-lv-mehr') as HTMLDetailsElement;
    expect(det.open).toBe(false);
    expect(mehr.open).toBe(false);
    expect(det.textContent).toContain('roads_json_md5');
    expect(det.textContent).toContain('70e80f0eebeb1f10182ea3eabb5c888a');
    expect(det.textContent).toContain('noch offen'); // Polizei
    expect([...mehr.querySelectorAll(':scope > section > h2')].map((h) => h.firstChild!.textContent)).toEqual([
      'Karten',
      'Fragen und Entscheidungen',
      'Bezüge und Wege',
      'Verlauf',
      'Chat',
      'Wer darf was',
    ]);
  });
});

describe('Level page: map and pictures', () => {
  it('draws the map from checked numbers only: image, route, start and goal, tunnel, bridges', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const lk = doc.querySelector('.pb-lk')!;
    expect(lk.querySelector('img.pb-lk-bild')!.getAttribute('src')).toBe('/api/board/levelkarte/L07/bild');
    expect(lk.querySelector('polyline.pb-lk-strecke')).not.toBe(null);
    expect(lk.querySelector('.pb-lk-start')).not.toBe(null);
    expect(lk.querySelector('.pb-lk-ziel')).not.toBe(null);
    expect(lk.querySelectorAll('.pb-lk-tunnel').length).toBeGreaterThan(0);
    expect(lk.querySelector('svg')!.getAttribute('viewBox')).toBe('0 0 1784 2128');
    expect([...lk.querySelectorAll('.pb-lk-schalter')].map((x) => x.textContent)).toEqual([
      'Strecke',
      'Tunnel',
      'Brücken',
      'Bilder',
    ]);
    // a layer switch hides its group
    const cb = lk.querySelector('input[data-ebene="tunnel"]') as HTMLInputElement;
    cb.checked = false;
    cb.dispatchEvent(new (doc.defaultView as any).Event('change'));
    expect((lk.querySelector('g[data-ebene="tunnel"]') as unknown as SVGElement).style.display).toBe('none');
  });

  it('sorts the pictures by metre, numbers them on the map and the card alike, labels stretch and kind', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const karten = [
      ...doc.querySelectorAll('.pb-lv-teil:nth-of-type(2) .pb-lv-raster')[0].querySelectorAll('.pb-lv-bild'),
    ];
    const zeilen = karten.map((f) => [
      f.querySelector('.pb-lv-nr')?.textContent,
      f.querySelector('b')!.textContent,
      f.querySelector('.pb-lv-m')?.textContent,
    ]);
    expect(zeilen).toEqual([
      ['1', 'Stück', 'm 70–200'],
      ['2', 'Kreuzung', 'm 255'],
      ['3', '<img src=x onerror="window.__xss=1">', 'm 500'],
      ['4', 'Spät', 'm 900'],
    ]);
    expect(karten[0].querySelector('.pb-lv-art')!.textContent).toBe('Schema');
    expect(karten[1].querySelector('.pb-lv-art')!.textContent).toBe('Spiel');
    expect(karten[3].querySelector('.pb-lv-art')).toBe(null); // no bildart: no tag
    expect([...doc.querySelectorAll('.pb-lk-marke')].map((g) => g.getAttribute('data-nr'))).toEqual([
      '1',
      '2',
      '3',
      '4',
    ]);
    expect([...doc.querySelectorAll('.pb-lk-marke text')].map((t) => t.textContent)).toEqual(['1', '2', '3', '4']);
    // the stretch has its arc, the others none
    expect(doc.querySelectorAll('.pb-lk-bogen').length).toBe(1);
    expect((doc.querySelector('.pb-lk-bogen') as Element).getAttribute('data-nr')).toBe('1');
    // video part is a <video>, hostile name stays text
    expect(doc.querySelectorAll('.pb-lv-bild video').length).toBe(1);
    expect(doc.querySelector('.pb-lv-bild img[onerror]')).toBe(null);
    expect((doc.defaultView as any).__xss).toBeUndefined();
  });

  it('"ohne Stelle": no metre, or beyond the route, in the same grid, without placeholder and without numbers', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const h = doc.querySelector('.pb-lv-ohne')!;
    expect(h.textContent).toBe('ohne Stelle');
    const ohne = [...h.nextElementSibling!.querySelectorAll('.pb-lv-bild')];
    expect(ohne.map((f) => f.querySelector('b')!.textContent)).toEqual(['Ohne Ort', 'Zu weit', 'b7.png']); // b7.png: a copy no part names (an overview)
    expect(ohne.every((f) => !f.querySelector('.pb-lv-nr'))).toBe(true);
    expect(ohne[1].textContent).toContain('außerhalb der Strecke');
    expect(doc.querySelector('.pb-ps')!.textContent).not.toContain('kein Bild, kein Platz');
  });

  it('couples hover and focus both ways, and a click on a mark scrolls to the picture', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    const fig2 = doc.querySelector('.pb-lv-bild[data-nr="2"]')!;
    const marke2 = doc.querySelector('.pb-lk-marke[data-nr="2"]')!;
    fire(doc, fig2, 'mouseenter');
    expect(marke2.classList.contains('hervor')).toBe(true);
    expect(fig2.classList.contains('hervor')).toBe(true);
    fire(doc, fig2, 'mouseleave');
    expect(marke2.classList.contains('hervor')).toBe(false);
    expect(fig2.classList.contains('hervor')).toBe(false);
    // the other way
    fire(doc, marke2, 'mouseenter');
    expect(fig2.classList.contains('hervor')).toBe(true);
    expect(marke2.classList.contains('hervor')).toBe(true);
    fire(doc, marke2, 'mouseleave');
    expect(fig2.classList.contains('hervor')).toBe(false);
    // a stretch's arc is lit with its mark
    fire(doc, doc.querySelector('.pb-lv-bild[data-nr="1"]')!, 'mouseenter');
    expect(doc.querySelector('.pb-lk-bogen')!.classList.contains('hervor')).toBe(true);
    // click on a mark scrolls to its picture; "auf der Karte" scrolls to the map and marks
    const sp = (doc.defaultView as any).HTMLElement.prototype.scrollIntoView as ReturnType<typeof vi.fn>;
    sp.mockClear();
    fire(doc, doc.querySelector('.pb-lk-marke[data-nr="4"]')!, 'click');
    expect(sp).toHaveBeenCalled();
    expect(doc.querySelector('.pb-lv-bild[data-nr="4"]')!.classList.contains('hervor')).toBe(true);
    sp.mockClear();
    (doc.querySelector('.pb-lv-bild[data-nr="3"] .pb-lv-zur-karte') as HTMLElement).click();
    expect(sp).toHaveBeenCalled();
    expect(doc.querySelector('.pb-lk-marke[data-nr="3"]')!.classList.contains('hervor')).toBe(true);
  });

  it('keeps room in every card for later buttons (undo, comment)', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-07');
    expect(doc.querySelectorAll('.pb-lv-bild .pb-lv-bild-akt').length).toBe(doc.querySelectorAll('.pb-lv-bild').length);
  });

  it('a level without pictures has no pictures part at all', async () => {
    const { app, doc } = await boot({ bilder: false });
    await oeffne(app, 'lv-07');
    expect(titel(doc)).toEqual(['Karte', 'Level-Konzept', 'Eckdaten', 'Mehr']);
  });
});

describe('Level page: no or provisional map', () => {
  it('L11 (no map) says "Karte fehlt (L11)" and lists the pictures without a map, sorted, unnumbered', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-11');
    expect(doc.querySelector('.pb-lv-teil .pb-lv-keine')!.textContent).toBe('Karte fehlt (L11)');
    expect(doc.querySelector('.pb-lk')).toBe(null);
    const namen = [...doc.querySelectorAll('.pb-lv-raster .pb-lv-bild b')].map((b) => b.textContent);
    expect(namen.slice(0, 4)).toEqual(['Stück', 'Kreuzung', '<img src=x onerror="window.__xss=1">', 'Spät']);
    expect(doc.querySelector('.pb-lv-nr')).toBe(null);
    expect(doc.querySelector('.pb-lv-ohne')).toBe(null);
  });

  it('503 says the map is not readable right now, never "fehlt"', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-13');
    const t = doc.querySelector('.pb-lv-keine')!.textContent!;
    expect(t).toBe('Karte gerade nicht lesbar');
  });

  it('a provisional route shows "vorläufige Strecke" above the map', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-12');
    const lk = doc.querySelector('.pb-lk')!;
    expect(lk.firstElementChild!.textContent).toBe('vorläufige Strecke');
    await oeffne(app, 'lv-07');
    expect(doc.querySelector('.pb-lk-hinweis')).toBe(null);
  });

  it('other points keep their page (jump bar, numbers, buttons)', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'lv-6-10');
    expect(doc.querySelector('.pb-ps-nav')).not.toBe(null);
    expect(doc.querySelector('.pb-ps-zahlen')).not.toBe(null);
    expect(doc.querySelector('.pb-lv')).toBe(null);
    await oeffne(app, 'thema1');
    expect(doc.querySelector('.pb-lv')).toBe(null);
  });

  it('builds the URLs through the base path', async () => {
    const { app, doc, urls } = await boot({ base: '/codeman' });
    await oeffne(app, 'lv-07');
    expect(urls).toContain('/codeman/api/board/levelkarte/L07');
    expect(doc.querySelector('img.pb-lk-bild')!.getAttribute('src')).toBe('/codeman/api/board/levelkarte/L07/bild');
    expect(doc.querySelector('.pb-lv-bild img')!.getAttribute('src')).toMatch(
      /^\/codeman\/api\/board\/projekt\/neon\/meilenstein\/lv-07\/kopie\//
    );
  });
});

describe('Tree profile of a level', () => {
  const waehle = async (app: any, doc: Document, key: string) => {
    app._board.baum.offen.add('bereich:level');
    app._boardBaumSelect(key, true);
    await sleep(20);
  };
  it('shows title, mini map, numbers, Stand and "Ganze Seite"; missing values are left out', async () => {
    const { app, doc } = await boot();
    await waehle(app, doc, 'punkt:lv-07');
    const k = doc.querySelector('.pb-lv-kurz')!;
    expect(doc.querySelector('.pb-baum-pk h2')!.textContent).toBe('Level 7');
    expect(k.querySelector('.pb-lv-oberbereich')!.textContent).toBe('Level');
    expect(k.querySelector('.pb-lk-mini img')!.getAttribute('src')).toBe('/api/board/levelkarte/L07/bild');
    expect(k.querySelector('.pb-lk-mini .pb-lk-strecke')).not.toBe(null);
    expect(k.querySelector('.pb-lk-mini .pb-lk-marke')).toBe(null);
    expect(k.querySelector('.pb-lk-mini input')).toBe(null); // no switches
    const dl = [...k.querySelectorAll('.pb-lv-kurzdaten dt, .pb-lv-kurzdaten dd')].map((x) => x.textContent);
    expect(dl).toEqual([
      'Länge',
      '2,3 km',
      'Spieltyp',
      'Abschütteln',
      'Verkehr',
      '3 Abschnitte, 9 Autos',
      'Bilder',
      '7',
      'Karten',
      '1',
      'Stand',
      'Testfahrt lief',
    ]);
    expect(k.querySelector('.pb-baum-seite')!.textContent).toBe('Ganze Seite ↗');
    expect(doc.querySelector('.pb-baum-pane .pb-sb')).toBe(null); // not the whole profile
  });
  it('L11: no mini map, a line "Karte fehlt (L11)"; L12: a hint "vorläufige Strecke"', async () => {
    const { app, doc } = await boot();
    await waehle(app, doc, 'punkt:lv-11');
    expect(doc.querySelector('.pb-lk-mini')).toBe(null);
    expect(doc.querySelector('.pb-lv-kurz .pb-lv-keine')!.textContent).toBe('Karte fehlt (L11)');
    await waehle(app, doc, 'punkt:lv-12');
    expect(doc.querySelector('.pb-lv-kurz .pb-lv-vorlaeufig')!.textContent).toBe('vorläufige Strecke');
    expect(doc.querySelector('.pb-lk-mini')).not.toBe(null);
  });
  it('shows "Lädt …" while loading and loads each level once (project change empties the cache)', async () => {
    const { app, doc, urls } = await boot();
    app._boardLevelkarte('L07'); // start the load
    const e = app._boardLevelkarte('L07');
    expect(e.z).toBe('laedt');
    await sleep(20);
    await waehle(app, doc, 'punkt:lv-07');
    await waehle(app, doc, 'punkt:lv-12');
    await waehle(app, doc, 'punkt:lv-07');
    await waehle(app, doc, 'punkt:lv-07');
    expect(urls.filter((u) => u.endsWith('/levelkarte/L07')).length).toBe(1);
    app._boardProjekt = () => 'andere';
    app._boardLevelkarte('L07');
    await sleep(20);
    expect(urls.filter((u) => u.endsWith('/levelkarte/L07')).length).toBe(2);
  });
  it('an error hides only the mini map', async () => {
    const { app, doc } = await boot();
    await waehle(app, doc, 'punkt:lv-13');
    expect(doc.querySelector('.pb-lk-mini')).toBe(null);
    expect(doc.querySelector('.pb-lv-kurz .pb-baum-seite')).not.toBe(null);
  });
  it('other nodes keep their profile (a plain point, a theme)', async () => {
    const { app, doc } = await boot();
    await waehle(app, doc, 'punkt:lv-6-10');
    expect(doc.querySelector('.pb-lv-kurz')).toBe(null);
    expect(doc.querySelector('.pb-baum-pane .pb-sb')).not.toBe(null);
    await waehle(app, doc, 'punkt:thema1');
    expect(doc.querySelector('.pb-lv-kurz')).toBe(null);
  });
});
