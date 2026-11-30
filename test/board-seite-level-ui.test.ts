/**
 * @fileoverview The level page as blocks of the page builder (G1, board-seite-level-ui.js, board-seite-ui.js): the order of
 * the list may change (`bilder` before `karte`: hover and jump still work), `karte` without a level number gives no section,
 * `kopf { leiste: false }` is one column on any page, `boardSeiteFuer` gives the server's answers (also for collection
 * points) and its templates are the server's, one place for the pictures' buttons, a level point without an area keeps its
 * page, and no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { seiteFuer, seiteOf } from '../src/board/board-seite.js';
import { steckbriefUeberApi } from './board-steckbrief-api.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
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
  'board-levelkommentar-ui.js',
  'board-levelzeichnung-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
];
const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', lv, f), 'utf8'));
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
  summe: { punkte: 5, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:level', 'bereich', 'Level', {
      kinder: [node('punkt:lv-07', 'meilenstein', 'Level 7'), node('punkt:lv-6-10', 'meilenstein', 'Level 6-10')],
    }),
    node('bereich:strassen', 'bereich', 'Straßen', { kinder: [node('punkt:str-1', 'meilenstein', 'Autobahn')] }),
    node('punkt:lv-99', 'meilenstein', 'Level 99 ohne Bereich'),
  ],
});
const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const TS = '2026-11-30T08:00:00Z';
const konzept = {
  spieltyp: 'Flucht',
  kapitel: { nr: 2, name: 'Stadtrand', details: 'Details '.repeat(40) },
  interessant: [
    { hid: 'aaaaaaa1', text: 'Trichter und Vollsperre', m: 600, bild: U(1) },
    { hid: 'aaaaaaa2', text: 'Mit Stelle', m: 100.5 },
    { hid: 'aaaaaaa3', text: 'Ohne Stelle' },
    { hid: 'aaaaaaa4', text: 'Hinter dem Ziel', m: 99999 },
  ],
  at: TS,
  autor: 'gp-w1',
};
const teile = [
  { name: 'Spät', zustand: 'ok', bild: U(3), m: 900, text: 'Am Ende' },
  { name: 'Kreuzung', zustand: 'ok', bild: U(1), m: 255, bildart: 'spiel', text: 'Hier abgebogen' },
  { name: 'Stück', zustand: 'ok', bild: U(2), m: 70, m_bis: 200, bildart: 'schema' },
  { name: 'Ohne Ort', zustand: 'ok', bild: U(4) },
  { name: 'Zu weit', zustand: 'ok', bild: U(5), m: 99999 },
  { name: 'Nur Text', zustand: 'ok', text: 'kein Bild, kein Platz' },
];
const K = (id: number, over: Record<string, unknown>) => ({
  id: U(100 + id),
  at: TS,
  text: `Text ${id}`,
  typ: 'kommentar',
  status: 'offen',
  joe: true,
  autor: { session: '', name: 'Joe' },
  anker: { teil: 'karte', m: 412 },
  rueckgaengigBis: null,
  ...over,
});
const kommentare = [
  K(1, {}),
  K(2, { typ: 'aenderung', anker: { teil: 'bild', bild: U(1), m: 255 } }),
  K(3, { typ: 'hinweis', joe: false, autor: { session: 'x', name: 'gp-w1' }, anker: { teil: 'karte', xz: [10, 20] } }),
  K(4, { status: 'erledigt', anker: { teil: 'konzept', ref: 'interessant-aaaaaaa1', refText: 'Trichter', m: 600 } }),
  K(5, { anker: { teil: 'konzept', ref: 'spieltyp', refText: 'Flucht' } }),
];
const steckbrief = (key: string) => ({
  projekt: 'neon',
  key,
  name: `Level ${key}`,
  bereich: 'level',
  status: key === 'lv-07' ? 'fertig' : 'offen',
  joe: null,
  bilder: {
    teile,
    refs: [1, 2, 3, 4, 5].map((n) => ({
      art: 'datei',
      pfad: `/x/b${n}.png`,
      kopie: { id: U(n), mime: n === 3 ? 'video/mp4' : 'image/png', size: 8 },
    })),
    ts: TS,
    autor: 'gp-w1',
  },
  levelkonzept: key === 'lv-12' ? null : konzept,
  levelkonzeptFassungen: [],
  felder: [
    { key: 'laenge', label: 'Länge', aktuell: null, verlauf: [] },
    { key: 'ziel', label: 'Ziel', aktuell: { wert: 'Brücke erreichen', ts: TS, autor: 'gp-w1' }, verlauf: [] },
    { key: 'stand', label: 'Stand', aktuell: { wert: 'Testfahrt lief', ts: TS, autor: 'gp-w1' }, verlauf: [] },
    { key: 'polizei', label: 'Polizei', aktuell: null, verlauf: [] },
  ],
  karten: [{ task: U(8), title: 'Strecke bauen', category: 'run', warum: 'zugeordnet' }],
  joeVerlauf: [],
  bilderVerlauf: [],
  kartenTeile: [],
  eintraege: 1,
  kommentare,
});
const antwort = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
function karteAntwort(lv: string) {
  if (lv === 'L01')
    return antwort(200, { lv, ...(pruefeLevelkarte(fx('L01', 'L01.json'), fx('L01', 'transform.json')) as object) });
  if (lv === 'L07')
    return antwort(200, { lv, ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as object) });
  if (lv === 'L12') {
    const k = pruefeLevelkarte(fx('L01', 'L01.json'), { ...fx('L01', 'transform.json'), platzhalter: true }) as object;
    return antwort(200, { lv, ...k });
  }
  return antwort(404, { error: 'karte fehlt', lv });
}
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot(opt: { seiteLevel?: unknown; seiteStrassen?: unknown } = {}) {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  win.eval(
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;\nwindow.__f = { boardSeiteFuer, BOARD_SEITE_LEVEL, BOARD_SEITE_STANDARD };`
  );
  win.HTMLElement.prototype.scrollIntoView = vi.fn();
  const app = Object.create(win.__App.prototype);
  win.app = app;
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: {
      projekt: 'neon',
      bereiche: [
        {
          key: 'level',
          name: 'Level',
          leitung: 'gp',
          meilensteine: [],
          ...(opt.seiteLevel ? { seite: opt.seiteLevel } : {}),
        },
        {
          key: 'strassen',
          name: 'Straßen',
          meilensteine: [],
          ...(opt.seiteStrassen ? { seite: opt.seiteStrassen } : {}),
        },
      ],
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
    if (m?.[1] === 'L07')
      return antwort(200, {
        lv: 'L07',
        ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as object),
      });
    return antwort(404, { error: 'karte fehlt' });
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
  const doc = win.document as Document;
  const oeffne = async (key: string) => {
    app._boardPunktOeffnen(key, { weg: 'none' });
    await sleep(30);
  };
  return { app, win, doc, oeffne };
}
const sektionen = (doc: Document) =>
  [...(doc.querySelector('.pb-ps-main')?.children ?? [])].map((e) => (e as HTMLElement).dataset.ps);

describe('the order of the list may change', () => {
  const eigene = [
    { id: 'kopf', baustein: 'kopf', leiste: false },
    { id: 'bilder', baustein: 'bilder', sortiert: 'm' },
    { id: 'karte', baustein: 'karte' },
    { id: 'eckdaten', baustein: 'eckdaten' },
    { id: 'konzept', baustein: 'konzept' },
  ];
  it('sections follow the list: pictures before the map, key data before the concept', async () => {
    const { oeffne, doc } = await boot({ seiteLevel: eigene });
    await oeffne('lv-07');
    expect(sektionen(doc)).toEqual(['lv-bilder', 'lv-karte', 'lv-eckdaten', 'lv-konzept']);
  });
  it('with `bilder` before `karte` hover and jump still work (the map is built first, the element is read when it is needed)', async () => {
    const { oeffne, doc } = await boot({ seiteLevel: eigene });
    await oeffne('lv-07');
    const fig = doc.querySelector('.pb-lv-bild[data-nr="1"]') as HTMLElement;
    expect(fig).toBeTruthy();
    const marke = doc.querySelector('.pb-lk-marke[data-nr="1"]') as Element;
    expect(marke).toBeTruthy();
    // picture -> mark
    fig.dispatchEvent(new (doc.defaultView as any).MouseEvent('mouseenter'));
    expect(marke.classList.contains('hervor')).toBe(true);
    fig.dispatchEvent(new (doc.defaultView as any).MouseEvent('mouseleave'));
    expect(marke.classList.contains('hervor')).toBe(false);
    // mark -> picture (the jump)
    const scroll = vi.fn();
    fig.scrollIntoView = scroll;
    marke.dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    expect(scroll).toHaveBeenCalled();
    expect(fig.classList.contains('hervor')).toBe(true);
    // the concept's marks on the map come from the one level context
    expect(doc.querySelector('.pb-lk-konz')).toBeTruthy();
  });
  it('without a `bilder` block there is no picture section and no number', async () => {
    const { oeffne, doc } = await boot({
      seiteLevel: [
        { id: 'kopf', baustein: 'kopf', leiste: false },
        { id: 'karte', baustein: 'karte' },
      ],
    });
    await oeffne('lv-07');
    expect(sektionen(doc)).toEqual(['lv-karte']);
  });
});

describe('`karte` without a level number', () => {
  it('gives no section and no error on a page of the builder', async () => {
    const { oeffne, doc } = await boot({
      seiteStrassen: [
        { id: 'kopf', baustein: 'kopf' },
        { id: 'karte', baustein: 'karte' },
        { id: 'merkmale', baustein: 'merkmale' },
      ],
    });
    await oeffne('str-1');
    expect(doc.querySelector('#pbPs-lv-karte, #pbPs-karte')).toBe(null);
    expect(doc.querySelector('#pbPs-merkmale')).toBeTruthy();
    expect([...doc.querySelectorAll('.pb-ps-nav .pb-ps-sprung')].map((e) => (e as HTMLElement).dataset.ps)).toEqual([
      'merkmale',
    ]);
    expect(doc.querySelector('.pb-sb-fehler')).toBe(null);
  });
  it('konzept and eckdaten the same', async () => {
    const { oeffne, doc } = await boot({
      seiteStrassen: [
        { id: 'konzept', baustein: 'konzept' },
        { id: 'eckdaten', baustein: 'eckdaten' },
        { id: 'merkmale', baustein: 'merkmale' },
      ],
    });
    await oeffne('str-1');
    expect(doc.querySelector('.pb-lv-teil')).toBe(null);
  });
});

describe('`kopf { leiste: false }`: one column on any page', () => {
  it('no jump bar, no chips, no two-column body; the sections stand in the main column', async () => {
    const { oeffne, doc } = await boot({
      seiteStrassen: [
        { id: 'kopf', baustein: 'kopf', leiste: false },
        { id: 'bilder', baustein: 'bilder' },
        { id: 'merkmale', baustein: 'merkmale' },
      ],
    });
    await oeffne('str-1');
    expect(doc.querySelector('.pb-ps-nav')).toBe(null);
    expect(doc.querySelector('.pb-ps-sprung')).toBe(null);
    expect(doc.querySelector('.pb-ps-leib')).toBe(null);
    // (the data holds comments of the map and the concept: no block of this page shows them, so "Weitere Kommentare")
    expect(sektionen(doc)).toEqual(['bilder', 'merkmale', 'weitere']);
    // the head is there
    expect(doc.querySelector('.pb-ps > .pb-ps-kopf')).toBeTruthy();
  });
  it('without the option the page has its jump bar as before', async () => {
    const { oeffne, doc } = await boot({
      seiteStrassen: [
        { id: 'kopf', baustein: 'kopf' },
        { id: 'merkmale', baustein: 'merkmale' },
      ],
    });
    await oeffne('str-1');
    expect(doc.querySelector('.pb-ps-nav .pb-ps-sprung')).toBeTruthy();
  });
});

describe('a level point without an area keeps its page', () => {
  it('lv-99 under no area: the level page', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('lv-99');
    const main = doc.querySelector('.pb-ps-main') as HTMLElement;
    expect(main.classList.contains('pb-lv')).toBe(true);
    expect(main.dataset.lv).toBe('L99');
    expect(sektionen(doc)).toContain('lv-karte');
    expect(doc.querySelector('#pbPs-lv-karte')!.textContent).toContain('Karte fehlt (L99)');
  });
});

describe('boardSeiteFuer is the server’s seiteFuer', () => {
  const eigene = seiteOf([{ baustein: 'kopf' }, { baustein: 'merkmale' }], [{ key: 'ziel' }]).seite!;
  const key = (l: readonly { id: string; baustein: string; inhalt?: string[] }[]) =>
    l
      .map((a) => `${a.id}:${a.baustein}${a.inhalt && a.baustein === 'mehr' ? `(${a.inhalt.join(',')})` : ''}`)
      .join(' ');
  it('the same answers for area list, level transition, collection points and the rest', async () => {
    const { win } = await boot();
    const f = win.__f.boardSeiteFuer as (k: string, s: unknown) => { id: string; baustein: string }[];
    for (const [k, s] of [
      ['lv-07', null],
      ['lv-07', eigene],
      ['lv-01', []],
      ['lv-6-10', null],
      ['lv-11-14', eigene],
      ['lv-1-5', seiteOf('level', []).seite],
      ['st-1', null],
      ['st-1', eigene],
      ['lv-7', null],
      ['xlv-07', null],
    ] as [string, never][]) {
      const server = seiteFuer(k, s);
      const browser = f(k, s);
      // the browser's standard page also holds the old profile in "Mehr" (the one deliberate difference)
      const gleich = (l: readonly { id: string; baustein: string; inhalt?: string[] }[]) =>
        l.map((a) => ({
          ...a,
          ...(a.baustein === 'mehr' && a.inhalt ? { inhalt: a.inhalt.filter((x) => x !== 'steckbrief') } : {}),
        }));
      expect(key(gleich(browser as never)), `${k}`).toBe(key(gleich(server as never)));
    }
  });
  it('the level template is the server’s, exactly', async () => {
    const { win } = await boot();
    expect(JSON.parse(JSON.stringify(win.__f.BOARD_SEITE_LEVEL))).toEqual(seiteOf('level', []).seite);
  });
  it('a collection point gets the standard page whatever the area says (G1-W1)', async () => {
    const { win } = await boot();
    const f = win.__f.boardSeiteFuer as (k: string, s: unknown) => { baustein: string }[];
    for (const k of ['lv-6-10', 'lv-11-14'])
      expect(f(k, win.__f.BOARD_SEITE_LEVEL).map((a) => a.baustein)).toEqual(
        win.__f.BOARD_SEITE_STANDARD.map((a: { baustein: string }) => a.baustein)
      );
  });
});

describe('one place for the pictures’ buttons', () => {
  it('the level page and the standard page of the builder both use `_boardSeiteBildKnoepfe`', async () => {
    const { app, oeffne, doc } = await boot({ seiteStrassen: [{ id: 'bilder', baustein: 'bilder' }] });
    const spy = vi.spyOn(app, '_boardSeiteBildKnoepfe');
    await oeffne('lv-07');
    const level = spy.mock.calls.length;
    expect(level).toBeGreaterThan(0);
    expect(doc.querySelector('.pb-lv-bild-akt .pb-lv-komm')).toBeTruthy();
    spy.mockClear();
    await oeffne('str-1');
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    expect(doc.querySelector('.pb-seite-akt .pb-lv-komm')).toBeTruthy();
  });
});

describe('wiring and safety', () => {
  it('index.html loads the level blocks after the level files', () => {
    const html = read('index.html');
    expect(html.indexOf('board-seite-level-ui.js')).toBeGreaterThan(html.indexOf('board-levelkonzept-ui.js'));
    expect(html.indexOf('board-seite-ui.js')).toBeGreaterThan(html.indexOf('board-punkt-verlauf-ui.js'));
    expect(html.indexOf('board-seite-ui.js')).toBeLessThan(html.indexOf('board-seite-level-ui.js'));
  });
  it('the point page no longer asks the old method for a level point (the old switch is gone)', () => {
    expect(read('board-punkt-ui.js')).not.toContain('_boardLevelseiteBau');
  });
  it('the new file builds nothing as markup', () => {
    expect(read('board-seite-level-ui.js')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});
