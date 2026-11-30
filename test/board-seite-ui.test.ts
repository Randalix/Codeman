/**
 * @fileoverview Page builder G0a, browser (board-seite-ui.js): the page of a milestone with an area is built from the
 * blocks of the area's `seite` (order, unique section ids, null = no section and no jump-bar entry) or from the standard
 * page; the level pages and collection points keep their own methods; sub points, themes and milestones without an
 * area keep today's page; the profile is loaded once on a direct call; an address to a vanished section opens the
 * page at the top; no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STANDARD_SEITE } from '../src/board/board-seite.js';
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
];
/** The level page lives in the builder since G1: with the level files, in the order of index.html. */
const FILES_LEVEL = [
  ...FILES,
  'board-levelkarte-ui.js',
  'board-levelkommentar-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
];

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
    node('bereich:strassen', 'bereich', 'Straßen', {
      kinder: [
        node('punkt:str-1', 'meilenstein', 'Autobahn', {
          kinder: [
            node('punkt:str-1a', 'meilenstein', 'Autobahn mit Tunnel', { status: 'offen' }),
            node('punkt:str-1b', 'meilenstein', 'Autobahn mit Brücke', { status: 'fertig' }),
            node('punkt:str-1u', 'unterpunkt', 'Leitplanken'),
          ],
        }),
        node('punkt:str-2', 'meilenstein', 'Landstraße'),
        node('punkt:str-3', 'meilenstein', 'Thema-Straße', { thema: true }),
      ],
    }),
    node('bereich:level', 'bereich', 'Level', {
      kinder: [node('punkt:lv-07', 'meilenstein', 'Level 7'), node('punkt:lv-6-10', 'meilenstein', 'Level 6–10')],
    }),
    node('punkt:frei', 'meilenstein', 'Ohne Bereich'),
  ],
});
const PNG = 'aaaaaaaa-1111-4111-8111-111111111111';
const PNG2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const VID = 'cccccccc-3333-4333-8333-333333333333';
const felder = (gefuellt: string[]) =>
  [
    ['fahrbahn', 'Fahrbahn'],
    ['material', 'Material'],
    ['licht', 'Licht'],
  ].map(([key, label]) => ({
    key,
    label,
    aktuell: gefuellt.includes(key)
      ? { wert: `Text zu ${key}`, autor: 'welt-w2', ts: new Date(Date.now() - 3 * 86_400_000).toISOString() }
      : null,
    verlauf: gefuellt.includes(key)
      ? [
          { wert: `Text zu ${key}`, autor: 'welt-w2', ts: new Date().toISOString() },
          { wert: `alt ${key}`, autor: 'welt-w2', ts: new Date().toISOString() },
        ]
      : [],
  }));
const profil = (key: string, over: Record<string, unknown> = {}) => ({
  projekt: 'neon',
  key,
  name: key,
  bereich: 'strassen',
  status: 'offen',
  joe: { wert: 'Sieh dir den Tunnel an.', autor: 'welt-w2', ts: new Date().toISOString() },
  konzept: 'Plans/Strassen',
  bilder: {
    autor: 'welt-w2',
    ts: new Date().toISOString(),
    refs: [
      { art: 'datei', pfad: '/x/a.png', kopie: { id: PNG, mime: 'image/png', size: 3 } },
      { art: 'datei', pfad: '/x/v.mp4', kopie: { id: VID, mime: 'video/mp4', size: 3 } },
    ],
    teile: [
      { name: 'Tunnel <b>x</b>', zustand: 'ok', bild: PNG, text: 'Licht prüfen', bildart: 'spiel' },
      { name: 'Ohne Bild', zustand: 'offen' },
      { name: 'Fahrt', zustand: 'ok', bild: VID, bildart: 'schema' },
    ],
  },
  felder: felder(['fahrbahn']),
  karten: [],
  kartenTeile: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  eintraege: 2,
  ...over,
});

interface Opt {
  level?: boolean;
  seite?: unknown;
  profile?: Record<string, unknown>;
  steckbrief?: boolean;
}
async function boot(opt: Opt = {}) {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  win.eval(
    `class CodemanApp {}\n${(opt.level ? FILES_LEVEL : FILES).map(read).join('\n')}\nwindow.__App = CodemanApp;\nwindow.__std = BOARD_SEITE_STANDARD;`
  );
  const app = Object.create(win.__App.prototype);
  win.app = app;
  // The level methods of the head (board-levelseite-ui.js is not loaded here).
  app._boardLevelPillen = () => win.document.createElement('div');
  const bereich = (key: string, seite?: unknown) => ({ key, name: key, meilensteine: [], ...(seite ? { seite } : {}) });
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: {
      projekt: 'neon',
      bereiche: [bereich('strassen', opt.seite), bereich('level')],
      ohneBereich: { meilensteine: [], karten: [] },
    },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  const gets: string[] = [];
  app._apiJson = vi.fn(async (u: string) => {
    gets.push(u);
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) {
      const k = decodeURIComponent(ms[1]);
      if (opt.profile && k in opt.profile) return opt.profile[k];
      return profil(k);
    }
    if (u.includes('/fragen')) return [];
    if (u.includes('/verlauf')) return { eintraege: [] };
    return null;
  });
  steckbriefUeberApi(app);
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app.openBoard = vi.fn(() => {
    app._board.open = true;
  });
  app._boardPunktStart();
  await app._boardBaumLoad();
  return { app, win, doc: win.document as Document, gets };
}
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const oeffne = async (app: any, key: string, abschnitt?: string) => {
  app._boardPunktOeffnen(key, { weg: 'none', ...(abschnitt ? { abschnitt } : {}) });
  await sleep(5);
  await sleep(5);
};
const ids = (doc: Document) =>
  [...doc.querySelectorAll('.pb-ps-main > [data-ps]')].map((e) => (e as HTMLElement).dataset.ps);
const chips = (doc: Document) =>
  [...doc.querySelectorAll('.pb-ps-nav .pb-ps-sprung')].map((e) => (e as HTMLElement).dataset.ps);

describe('page builder: order from `seite`', () => {
  it('sections follow the list, the head stays on top even when the list omits it', async () => {
    const { app, doc } = await boot({
      seite: [
        { id: 'merkmale', baustein: 'merkmale' },
        { id: 'bilder', baustein: 'bilder' },
        { id: 'fragen', baustein: 'fragen' },
      ],
    });
    await oeffne(app, 'str-1');
    expect(ids(doc)).toEqual(['merkmale', 'bilder', 'fragen']);
    expect(chips(doc)).toEqual(['merkmale', 'bilder', 'fragen']);
    expect(doc.querySelector('.pb-ps > .pb-ps-kopf')).toBeTruthy();
    expect(doc.querySelector('.pb-ps > .pb-ps-kopf')!.nextElementSibling!.classList.contains('pb-ps-leib')).toBe(true);
  });

  it('a block that answers null leaves no section and no jump-bar entry (no pictures, no sub points)', async () => {
    const { app, doc } = await boot({
      seite: [
        { id: 'bilder', baustein: 'bilder' },
        { id: 'kinder', baustein: 'kinder' },
        { id: 'jetzt', baustein: 'jetzt' },
      ],
      profile: { 'str-2': profil('str-2', { bilder: null }) },
    });
    await oeffne(app, 'str-2');
    expect(ids(doc)).toEqual(['jetzt']);
    expect(chips(doc)).toEqual(['jetzt']);
    expect(doc.querySelector('#pbPs-bilder')).toBe(null);
  });

  it('a title from the list is the heading and the chip, as text', async () => {
    const { app, doc } = await boot({ seite: [{ id: 'merkmale', baustein: 'merkmale', titel: '<i>Daten</i>' }] });
    await oeffne(app, 'str-1');
    expect(doc.querySelector('#pbPs-merkmale > h2')!.textContent).toBe('<i>Daten</i>');
    expect(doc.querySelector('#pbPs-merkmale i')).toBe(null);
    expect(doc.querySelector('.pb-ps-nav .pb-ps-sprung')!.textContent).toBe('<i>Daten</i>');
  });

  it('unique ids: the second `bilder` is `bilder-2`, in the DOM, the chips and the address', async () => {
    const { app, doc, win } = await boot({
      seite: [
        { id: 'bilder', baustein: 'bilder', anordnung: 'tafel' },
        { id: 'merkmale', baustein: 'merkmale' },
        { id: 'bilder-2', baustein: 'bilder' },
      ],
    });
    await oeffne(app, 'str-1');
    expect(ids(doc)).toEqual(['bilder', 'merkmale', 'bilder-2']);
    expect(new Set(chips(doc)).size).toBe(3);
    expect(doc.querySelectorAll('[id="pbPs-bilder-2"]')).toHaveLength(1);
    (doc.querySelector('.pb-ps-sprung[data-ps="bilder-2"]') as HTMLElement).click();
    expect(app._board.baum.seite.abschnitt).toBe('bilder-2');
    app._boardPunktOeffnen('str-1', { weg: 'replace', abschnitt: 'bilder-2' });
    expect(win.location.hash).toBe('#/p/str-1/bilder-2');
  });

  it('a section that is no longer in the list: the address opens the page at the top, no error', async () => {
    const { app, doc, win } = await boot({ seite: [{ id: 'merkmale', baustein: 'merkmale' }] });
    win.history.replaceState(null, '', '/#/p/str-1/gibtsnicht');
    expect(() => app._boardPunktOeffnen('str-1', { weg: 'none', abschnitt: 'gibtsnicht' })).not.toThrow();
    await sleep(5);
    expect(ids(doc)).toEqual(['merkmale']);
    expect(doc.querySelector('.pb-ps-sprung.aktiv')).toBe(null);
    expect(app._boardToast).not.toHaveBeenCalled();
    // and an address of the form the old page used still reads
    expect(win.eval('boardPunktAusHash("#/p/str-1/bilder-2")')).toMatchObject({ key: 'str-1', abschnitt: 'bilder-2' });
  });

  it('an old address to the Steckbrief lands on the fields', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'str-1');
    const el = doc.getElementById('pbPs-merkmale') as HTMLElement;
    const scroll = vi.fn();
    el.scrollIntoView = scroll;
    app._boardPunktSpringe('steckbrief');
    expect(scroll).toHaveBeenCalled();
    expect(app._board.baum.seite.abschnitt).toBe('merkmale');
  });
});

describe('page builder: the standard page', () => {
  it('without `seite`: jetzt, bilder, merkmale, kinder, unterpunkte, mehr (no Steckbrief section)', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'str-1');
    expect(ids(doc)).toEqual(['jetzt', 'bilder', 'merkmale', 'kinder', 'unterpunkte', 'mehr']);
    expect(chips(doc)).toEqual(ids(doc));
    expect(doc.querySelector('.pb-ps-main > #pbPs-steckbrief')).toBe(null);
  });

  it('the list in the browser is the server’s STANDARD_SEITE (mehr also holds the old profile)', async () => {
    const { win } = await boot();
    const js = JSON.parse(JSON.stringify(win.__std));
    const strip = (l: any[]) => l.map(({ inhalt: _i, ...r }) => r);
    expect(strip(js)).toEqual(strip([...STANDARD_SEITE]));
    const mehrJs = js.find((a: any) => a.baustein === 'mehr').inhalt as string[];
    const mehrTs = STANDARD_SEITE.find((a) => a.baustein === 'mehr')!.inhalt!;
    expect(mehrJs).toEqual(['steckbrief', ...mehrTs]);
    // nothing of the standard list stands twice (the server’s rule for `mehr`)
    const oben = STANDARD_SEITE.filter((a) => a.baustein !== 'mehr').map((a) => a.baustein as string);
    expect(mehrJs.some((x) => oben.includes(x))).toBe(false);
  });

  it('`mehr` is closed and holds the old sections, each under its heading, plus "Steckbrief (alles)"', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'str-1');
    const mehr = doc.getElementById('pbPs-mehr') as HTMLDetailsElement;
    expect(mehr.tagName).toBe('DETAILS');
    expect(mehr.open).toBe(false);
    const subs = [...mehr.querySelectorAll(':scope > .pb-ps-sub')].map((e) => (e as HTMLElement).dataset.ps);
    expect(subs).toEqual(['steckbrief', 'karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte']);
    expect(mehr.querySelector('#pbPs-steckbrief h2')!.textContent).toBe('Steckbrief (alles)');
    // nothing the Steckbrief shows is lost: the sentence for Joe, the concept, the fields
    const sb = mehr.querySelector('#pbPs-steckbrief')!;
    expect(sb.textContent).toContain('Sieh dir den Tunnel an.');
    expect(sb.textContent).toContain('Plans/Strassen');
    expect(sb.querySelectorAll('dd[data-feld]').length).toBeGreaterThan(0);
  });

  it('a jump to a section inside the closed `mehr` opens it', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'str-1');
    app._boardPunktSpringe('verlauf');
    expect((doc.getElementById('pbPs-mehr') as HTMLDetailsElement).open).toBe(true);
  });

  it('`mehr` that is closed on the page stays as Joe left it over a redraw', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'str-1');
    (doc.getElementById('pbPs-mehr') as HTMLDetailsElement).open = true;
    app._renderBoard();
    expect((doc.getElementById('pbPs-mehr') as HTMLDetailsElement).open).toBe(true);
  });
});

describe('page builder: blocks', () => {
  it('merkmale: empty fields in ONE line, filled ones with text and age, the history unfolds', async () => {
    const { app, doc } = await boot({ seite: [{ id: 'merkmale', baustein: 'merkmale' }] });
    await oeffne(app, 'str-1');
    const sec = doc.getElementById('pbPs-merkmale')!;
    expect(sec.querySelectorAll('dd[data-feld]')).toHaveLength(1);
    expect(sec.querySelector('dt')!.textContent).toBe('Fahrbahn');
    expect(sec.querySelector('dd')!.textContent).toContain('Text zu fahrbahn');
    expect(sec.querySelector('dd small')!.textContent).toMatch(/welt-w2, vor /);
    expect(sec.querySelector('dd details')).toBeTruthy();
    const leer = sec.querySelectorAll('.pb-seite-leer');
    expect(leer).toHaveLength(1);
    expect(leer[0].textContent).toBe('Noch nicht beschrieben: Material, Licht');
  });

  it('merkmale: all empty is only the one line', async () => {
    const { app, doc } = await boot({
      seite: [{ id: 'merkmale', baustein: 'merkmale' }],
      profile: { 'str-1': profil('str-1', { felder: felder([]) }) },
    });
    await oeffne(app, 'str-1');
    const sec = doc.getElementById('pbPs-merkmale')!;
    expect(sec.querySelector('dl')).toBe(null);
    expect(sec.querySelector('.pb-seite-leer')!.textContent).toBe('Noch nicht beschrieben: Fahrbahn, Material, Licht');
  });

  it('merkmale: `felder` of the block narrow it, in the block’s order', async () => {
    const { app, doc } = await boot({
      seite: [{ id: 'merkmale', baustein: 'merkmale', felder: ['licht', 'fahrbahn'] }],
      profile: { 'str-1': profil('str-1', { felder: felder(['fahrbahn', 'licht', 'material']) }) },
    });
    await oeffne(app, 'str-1');
    expect([...doc.querySelectorAll('#pbPs-merkmale dt')].map((e) => e.textContent)).toEqual(['Licht', 'Fahrbahn']);
  });

  it('merkmale keep the "veraltet?" marks', async () => {
    const { app, doc } = await boot({ seite: [{ id: 'merkmale', baustein: 'merkmale' }] });
    app._boardPunktVeraltetFelder = vi.fn((sb: Element) =>
      sb.querySelector('dd[data-feld]')?.classList.add('pb-ps-veraltet')
    );
    await oeffne(app, 'str-1');
    expect(app._boardPunktVeraltetFelder).toHaveBeenCalled();
    expect(doc.querySelector('#pbPs-merkmale dd.pb-ps-veraltet')).toBeTruthy();
  });

  it('bilder: only parts with a picture, 2-column raster by default, tafel on request, marks, big view', async () => {
    const { app, doc } = await boot({
      seite: [
        { id: 'bilder', baustein: 'bilder' },
        { id: 'bilder-2', baustein: 'bilder', anordnung: 'tafel' },
      ],
    });
    await oeffne(app, 'str-1');
    const [a, b] = [...doc.querySelectorAll('.pb-seite-bilder')];
    expect(a.classList.contains('raster')).toBe(true);
    expect(b.classList.contains('tafel')).toBe(true);
    expect(a.querySelectorAll('figure')).toHaveLength(2);
    expect(a.querySelector('figure b')!.textContent).toBe('Tunnel <b>x</b>');
    expect(a.querySelector('figure b b')).toBe(null);
    expect([...a.querySelectorAll('.pb-lv-art')].map((e) => e.textContent)).toEqual(['Spiel', 'Schema']);
    expect(a.querySelector('video')).toBeTruthy();
    const lb = vi.fn();
    app._boardOpenLightbox = lb;
    (a.querySelector('img') as HTMLElement).click();
    expect(lb).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ name: 'Tunnel <b>x</b>', hinweis: 'Licht prüfen' })]),
      0
    );
    expect((a.querySelector('img') as HTMLImageElement).getAttribute('src')).toContain(`/kopie/${PNG}`);
    // no comment or drawing button in this stage
    expect(doc.querySelector('.pb-lv-komm, .pb-km-pop, .pb-ze-knopf')).toBe(null);
  });

  it('bilder: keyboard opens the big view; a part without picture is not shown', async () => {
    const { app, doc } = await boot({ seite: [{ id: 'bilder', baustein: 'bilder' }] });
    await oeffne(app, 'str-1');
    const lb = vi.fn();
    app._boardOpenLightbox = lb;
    const img = doc.querySelector('.pb-seite-bild img') as HTMLElement;
    expect(img.tabIndex).toBe(0);
    img.dispatchEvent(new (doc.defaultView as any).KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(lb).toHaveBeenCalled();
    expect(doc.body.textContent).not.toContain('Ohne Bild');
  });

  it('bilder without pictures: no section at all', async () => {
    const { app, doc } = await boot({
      seite: [
        { id: 'bilder', baustein: 'bilder' },
        { id: 'jetzt', baustein: 'jetzt' },
      ],
      profile: {
        'str-1': profil('str-1', {
          bilder: { autor: 'x', ts: new Date().toISOString(), refs: [], teile: [{ name: 'a', zustand: 'ok' }] },
        }),
      },
    });
    await oeffne(app, 'str-1');
    expect(doc.getElementById('pbPs-bilder')).toBe(null);
    expect(chips(doc)).toEqual(['jetzt']);
  });

  it('kinder: only milestones, with the state pill; none: no section; unterpunkte then shows the others only', async () => {
    const { app, doc } = await boot();
    await oeffne(app, 'str-1');
    const kinder = [...doc.querySelectorAll('#pbPs-kinder .pb-ps-zeile-k')].map((e) => e.textContent);
    expect(kinder).toHaveLength(2);
    expect(kinder[0]).toContain('Autobahn mit Tunnel');
    expect(kinder[0]).toContain('offen');
    expect(kinder[1]).toContain('fertig');
    expect(doc.querySelector('#pbPs-kinder .pb-pill.ok')!.textContent).toBe('fertig');
    const unter = [...doc.querySelectorAll('#pbPs-unterpunkte .pb-ps-zeile-k')].map((e) => e.textContent);
    expect(unter).toHaveLength(1);
    expect(unter[0]).toContain('Leitplanken');
    // a milestone without children: neither section
    await oeffne(app, 'str-2');
    expect(doc.getElementById('pbPs-kinder')).toBe(null);
    expect(doc.getElementById('pbPs-unterpunkte')).toBe(null);
  });

  it('unterpunkte without a `kinder` section on the page lists all children, as today', async () => {
    const { app, doc } = await boot({ seite: [{ id: 'unterpunkte', baustein: 'unterpunkte' }] });
    await oeffne(app, 'str-1');
    expect(doc.querySelectorAll('#pbPs-unterpunkte .pb-ps-zeile-k')).toHaveLength(3);
  });

  it('the old `_boardPunkt_unterpunkte(sec, n)` without options is unchanged (all children, a note when none)', async () => {
    const { app, doc } = await boot();
    const sec = doc.createElement('section');
    const n = tree().wurzeln[0].kinder[0];
    expect(app._boardPunkt_unterpunkte(sec, n)).toBe(3);
    const leer = doc.createElement('section');
    app._boardPunkt_unterpunkte(leer, tree().wurzeln[0].kinder[1]);
    expect(leer.textContent).toBe('Keine Unterpunkte.');
  });

  it('`mehr` with `inhalt` holds exactly those, in that order, closed', async () => {
    const { app, doc } = await boot({
      seite: [{ id: 'mehr', baustein: 'mehr', inhalt: ['verlauf', 'karten'], titel: 'Weiteres' }],
    });
    await oeffne(app, 'str-1');
    const mehr = doc.getElementById('pbPs-mehr') as HTMLDetailsElement;
    expect(mehr.open).toBe(false);
    expect(mehr.querySelector('summary')!.textContent).toBe('Weiteres');
    expect([...mehr.querySelectorAll(':scope > .pb-ps-sub')].map((e) => (e as HTMLElement).dataset.ps)).toEqual([
      'verlauf',
      'karten',
    ]);
  });

  it('an old section as a block calls the unchanged `_boardPunkt_<id>` and takes its number', async () => {
    const { app, doc } = await boot({
      seite: [
        { id: 'karten', baustein: 'karten' },
        { id: 'chat', baustein: 'chat' },
      ],
    });
    const karten = vi.spyOn(app, '_boardPunkt_karten').mockImplementation((sec: any) => {
      sec.append('x');
      return 7;
    });
    const chat = vi.spyOn(app, '_boardPunkt_chat');
    await oeffne(app, 'str-1');
    expect(karten).toHaveBeenCalled();
    expect(chat).toHaveBeenCalled();
    // one block, one call per drawing: the same section is never built twice in one page
    karten.mockClear();
    app._renderBoard();
    expect(karten).toHaveBeenCalledTimes(1);
    expect(doc.querySelector('.pb-ps-sprung[data-ps="karten"] .pb-ps-n')!.textContent).toBe('7');
    expect(doc.querySelector('#pbPs-karten h2 .pb-ps-n')!.textContent.trim()).toBe('7');
  });

  it('one block that throws does not take the page down', async () => {
    const { app, doc } = await boot({
      seite: [
        { id: 'karten', baustein: 'karten' },
        { id: 'jetzt', baustein: 'jetzt' },
      ],
    });
    vi.spyOn(app, '_boardPunkt_karten').mockImplementation(() => {
      throw new Error('kaputt');
    });
    await oeffne(app, 'str-1');
    expect(ids(doc)).toEqual(['jetzt']);
  });
});

describe('page builder: the weiche', () => {
  const spies = (app: any, win: any) => {
    const lvl = vi.fn(() => {
      const d = win.document.createElement('div');
      d.className = 'pb-ps-main pb-lv';
      return d;
    });
    app._boardLevelLv = (n: any) => (/^punkt:lv-\d\d$/.test(n.id) ? `L${n.id.slice(-2)}` : null);
    app._boardLevelseiteBau = lvl;
    const sammel = vi.fn(() => {
      const d = win.document.createElement('div');
      d.className = 'pb-ps-main pb-lv-sammel';
      return d;
    });
    app._boardLevelSammelBau = (n: any) => (n.id === 'punkt:lv-6-10' ? sammel(n) : null);
    return { lvl, sammel };
  };

  // G1: this test held the old switch (lv-NN by `_boardLevelseiteBau`); the collection point's half is as it was.
  it('a collection point keeps its own method, the block page is not built', async () => {
    const { app, win, doc } = await boot();
    const { sammel } = spies(app, win);
    const bau = vi.spyOn(app, '_boardSeiteBau');
    await oeffne(app, 'lv-6-10');
    expect(sammel).toHaveBeenCalled();
    expect(doc.querySelector('.pb-lv-sammel')).toBeTruthy();
    expect(bau).not.toHaveBeenCalled();
  });

  it('lv-NN is the level page built by the builder: class pb-lv, no jump bar, the blocks karte, bilder, konzept, eckdaten, mehr in this order; the old method builds nothing', async () => {
    const { app, doc } = await boot({ level: true });
    app._api = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    // (the map answers 404; the profile still goes through the helper)
    steckbriefUeberApi(app);
    const bau = vi.spyOn(app, '_boardSeiteBau');
    const fassade = vi.spyOn(app, '_boardLevelseiteBau');
    await oeffne(app, 'lv-07');
    // built by the builder, not by the facade of the old method
    expect(bau).toHaveBeenCalled();
    expect(fassade).not.toHaveBeenCalled();
    const main = doc.querySelector('.pb-ps-main') as HTMLElement;
    expect(main.classList.contains('pb-lv')).toBe(true);
    expect(main.dataset.lv).toBe('L07');
    expect(doc.querySelector('.pb-ps-nav')).toBe(null);
    expect(doc.querySelector('.pb-ps-leib')).toBe(null);
    // the blocks in the order of the template
    expect([...main.children].map((e) => (e as HTMLElement).dataset.ps)).toEqual([
      'lv-karte',
      'lv-bilder',
      'lv-konzept',
      'lv-eckdaten',
      'lv-mehr',
    ]);
    // and the facade itself builds nothing of its own: it asks the builder and gives its element back
    const n = app._boardPunktZeile('lv-07').node;
    bau.mockClear();
    const el = app._boardLevelseiteBau(n, app._boardPunktZeile('lv-07'));
    expect(bau).toHaveBeenCalledTimes(1);
    expect(el).toBeTruthy();
    expect(el.classList.contains('pb-lv')).toBe(true);
  });

  it('a milestone with an area: the block page, and the level methods are not asked for it', async () => {
    const { app, win, doc } = await boot();
    const { lvl } = spies(app, win);
    await oeffne(app, 'str-1');
    expect(doc.querySelector('.pb-seite')).toBeTruthy();
    expect(lvl).not.toHaveBeenCalled();
  });

  it('a sub point, a milestone without area keep today’s page (all nine sections)', async () => {
    const { app, doc } = await boot();
    for (const key of ['str-1u', 'frei']) {
      await oeffne(app, key);
      expect(doc.querySelector('.pb-seite')).toBe(null);
      expect(chips(doc)).toEqual([
        'jetzt',
        'steckbrief',
        'unterpunkte',
        'karten',
        'fragen',
        'bezuege',
        'verlauf',
        'chat',
        'rechte',
      ]);
    }
  });

  it('without board-seite-ui.js (an older bundle) every page is today’s page', async () => {
    const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
    const win = dom.window as any;
    win.eval(
      `class CodemanApp {}\n${FILES.filter((f) => f !== 'board-seite-ui.js')
        .map(read)
        .join('\n')}\nwindow.__App = CodemanApp;`
    );
    expect(win.__App.prototype._boardSeiteBau).toBeUndefined();
    expect(win.__App.prototype._boardPunktRender).toBeTypeOf('function');
  });
});

describe('page builder: the profile on a direct call (G0a-4)', () => {
  it('without a loaded profile it is loaded once and the page draws again', async () => {
    const { app, doc, gets } = await boot({ seite: [{ id: 'merkmale', baustein: 'merkmale' }] });
    app._board.steckbrief = null;
    gets.length = 0;
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    expect(doc.querySelector('#pbPs-merkmale')!.textContent).toContain('Lädt');
    await sleep(5);
    await sleep(5);
    expect(doc.querySelector('#pbPs-merkmale')!.textContent).toContain('Text zu fahrbahn');
    expect(gets.filter((u) => /\/meilenstein\/str-1$/.test(u))).toHaveLength(1);
  });

  it('a failing load is not repeated by redraws', async () => {
    const { app, doc, gets } = await boot({
      seite: [
        { id: 'merkmale', baustein: 'merkmale' },
        { id: 'bilder', baustein: 'bilder' },
      ],
    });
    app._apiJson = vi.fn(async (u: string) => {
      gets.push(u);
      return /\/meilenstein\//.test(u) ? null : u.includes('/verlauf') ? { eintraege: [] } : [];
    });
    app._board.steckbrief = null;
    gets.length = 0;
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await sleep(5);
    await sleep(5);
    for (let i = 0; i < 4; i++) app._renderBoard();
    await sleep(5);
    expect(gets.filter((u) => /\/meilenstein\/str-1$/.test(u))).toHaveLength(1);
    expect(doc.querySelector('#pbPs-merkmale')!.textContent).toContain('konnten nicht geladen werden');
    expect(doc.getElementById('pbPs-bilder')).toBe(null);
  });
});

describe('page builder: safety', () => {
  it('server text never turns into markup, and the files use no innerHTML', async () => {
    const { app, doc, win } = await boot({
      profile: {
        'str-1': profil('str-1', {
          felder: [
            {
              key: 'fahrbahn',
              label: '<img src=x onerror="window.__xss=1">',
              aktuell: { wert: '<script>window.__xss=1</script>', autor: '<b>a</b>', ts: new Date().toISOString() },
              verlauf: [],
            },
          ],
        }),
      },
    });
    await oeffne(app, 'str-1');
    expect(win.__xss).toBeUndefined();
    expect(doc.querySelector('.pb-seite img[onerror], .pb-seite script')).toBe(null);
    expect(read('board-seite-ui.js')).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    expect(doc.querySelector('#pbPs-merkmale dt')!.textContent).toContain('<img');
  });
});
