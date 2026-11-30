/**
 * @fileoverview Pictures of the page builder (G0c, board-seite-ui.js): a surface of a fixed shape with "lädt …" before
 * the picture is there, "Bild nicht ladbar: Name" once on `error` (no second text, no new `src`), the first two pictures
 * of a block without lazy loading and the rest lazy, `decoding="async"`, and the same <img> over a redraw with the same
 * data (the live board redraws the page several times a second after opening, which started every picture over).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;\nwindow.__std = BOARD_SEITE_STANDARD;`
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

const ID = (n: number) => `${String(n).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
const bilder4 = (extra: Record<string, unknown> = {}) => ({
  bilder: {
    autor: 'welt-w2',
    ts: new Date().toISOString(),
    refs: [1, 2, 3, 4].map((n) => ({
      art: 'datei',
      pfad: `/x/b${n}.png`,
      kopie: { id: ID(n), mime: 'image/png', size: 3 },
    })),
    teile: [1, 2, 3, 4].map((n) => ({ name: `Bild ${n}`, zustand: 'ok', bild: ID(n) })),
  },
  ...extra,
});
const imgs = (doc: Document) => [...doc.querySelectorAll('img.pb-seite-medium')] as HTMLImageElement[];
const laden = (el: Element) => el.dispatchEvent(new (el.ownerDocument.defaultView as any).Event('load'));
const fehler = (el: Element) => el.dispatchEvent(new (el.ownerDocument.defaultView as any).Event('error'));
const bootBilder = (seite?: unknown) => boot({ seite, profile: { 'str-1': profil('str-1', bilder4()) } });

describe('the surface', () => {
  it('has a fixed shape with "lädt …" before the picture is there, never an empty field', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    const flaechen = [...doc.querySelectorAll('.pb-seite-flaeche')];
    expect(flaechen).toHaveLength(4);
    for (const f of flaechen) {
      expect(f.classList.contains('geladen')).toBe(false);
      expect(f.querySelector('.pb-seite-lade')!.textContent).toBe('lädt …');
      expect(f.querySelector('img')).toBeTruthy();
    }
    // the CSS gives the surface its shape (16:9) and the picture the whole of it
    const css = read('board.css');
    expect(css).toMatch(/\.pb-seite-flaeche \{[^}]*aspect-ratio: 16 \/ 9/);
    expect(css).toMatch(/\.pb-seite-flaeche:not\(\.geladen\) > \.pb-seite-medium \{[^}]*opacity: 0/);
  });
  it('after `load` the surface is marked and keeps the mark over a redraw', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    laden(imgs(doc)[0]);
    expect(doc.querySelectorAll('.pb-seite-flaeche.geladen')).toHaveLength(1);
    Object.defineProperty(imgs(doc)[0], 'complete', { value: true });
    Object.defineProperty(imgs(doc)[0], 'naturalWidth', { value: 1920 });
    app._renderBoard();
    expect(doc.querySelectorAll('.pb-seite-flaeche.geladen')).toHaveLength(1);
    expect(doc.querySelectorAll('.pb-seite-flaeche:not(.geladen)')).toHaveLength(3);
  });
  it('a video keeps its own element and gets no picture surface', async () => {
    const { app, doc } = await boot({ seite: [{ id: 'bilder', baustein: 'bilder' }] });
    await oeffne(app, 'str-1');
    expect(doc.querySelector('video.pb-seite-medium')).toBeTruthy();
    expect(doc.querySelectorAll('.pb-seite-flaeche')).toHaveLength(1);
  });
});

describe('error (B-2)', () => {
  it('"Bild nicht ladbar: Name" once; a second error adds no second text; the src is never set again', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    const img = imgs(doc)[1];
    const src = img.getAttribute('src');
    const sets = vi.spyOn(img, 'src', 'set');
    fehler(img);
    fehler(img);
    const f = img.parentElement as HTMLElement;
    expect(f.classList.contains('fehler')).toBe(true);
    expect(f.querySelectorAll('.pb-seite-fehler')).toHaveLength(1);
    expect(f.querySelector('.pb-seite-fehler')!.textContent).toBe('Bild nicht ladbar: Bild 2');
    expect(f.querySelector('.pb-seite-lade')).toBe(null);
    expect(img.getAttribute('src')).toBe(src);
    expect(sets).not.toHaveBeenCalled();
  });
  it('a redraw keeps the text, with the same element and no new src', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    const img = imgs(doc)[0];
    fehler(img);
    app._renderBoard();
    app._renderBoard();
    expect(imgs(doc)[0]).toBe(img);
    const f = img.parentElement as HTMLElement;
    expect(f.querySelectorAll('.pb-seite-fehler')).toHaveLength(1);
    expect(f.querySelector('.pb-seite-fehler')!.textContent).toBe('Bild nicht ladbar: Bild 1');
  });
  it('the error text is text, never markup', async () => {
    const { app, doc } = await boot({
      seite: [{ id: 'bilder', baustein: 'bilder' }],
      profile: {
        'str-1': profil('str-1', {
          bilder: {
            autor: 'x',
            ts: new Date().toISOString(),
            refs: [{ art: 'datei', pfad: '/x/a.png', kopie: { id: PNG, mime: 'image/png', size: 3 } }],
            teile: [{ name: '<img src=x onerror=window.__x=1>', zustand: 'ok', bild: PNG }],
          },
        }),
      },
    });
    await oeffne(app, 'str-1');
    fehler(imgs(doc)[0]);
    expect(doc.querySelector('.pb-seite-fehler img')).toBe(null);
    expect(doc.querySelector('.pb-seite-fehler')!.textContent).toBe(
      'Bild nicht ladbar: <img src=x onerror=window.__x=1>'
    );
  });
});

describe('loading', () => {
  it('the first two pictures of a block load at once, the rest lazy; decoding is async', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    expect(imgs(doc).map((i) => i.getAttribute('loading'))).toEqual(['eager', 'eager', 'lazy', 'lazy']);
    expect(imgs(doc).every((i) => i.decoding === 'async')).toBe(true);
  });
  it('the count is per block: a second block starts with two eager again', async () => {
    const { app, doc } = await bootBilder([
      { id: 'bilder', baustein: 'bilder' },
      { id: 'bilder-2', baustein: 'bilder', anordnung: 'tafel' },
    ]);
    await oeffne(app, 'str-1');
    expect(imgs(doc).map((i) => i.getAttribute('loading'))).toEqual([
      'eager',
      'eager',
      'lazy',
      'lazy',
      'eager',
      'eager',
      'lazy',
      'lazy',
    ]);
    // the same picture in two blocks is two elements
    expect(new Set(imgs(doc)).size).toBe(8);
  });
  it('a redraw with the same data keeps the same <img> elements and sets no new src', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    const vorher = imgs(doc);
    const srcs = vorher.map((i) => i.getAttribute('src'));
    const sets = vorher.map((i) => vi.spyOn(i, 'src', 'set'));
    for (let n = 0; n < 5; n++) app._renderBoard();
    const nachher = imgs(doc);
    expect(nachher).toHaveLength(4);
    nachher.forEach((img, i) => {
      expect(img).toBe(vorher[i]);
      expect(img.getAttribute('src')).toBe(srcs[i]);
    });
    for (const s of sets) expect(s).not.toHaveBeenCalled();
    // and each is inside a surface of the page now on screen
    expect(nachher.every((i) => i.isConnected && i.parentElement!.classList.contains('pb-seite-flaeche'))).toBe(true);
  });
  it('the big view and the keyboard still work on the kept element (the newest list)', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    app._renderBoard();
    const lb = vi.fn();
    app._boardOpenLightbox = lb;
    imgs(doc)[2].click();
    expect(lb).toHaveBeenCalledTimes(1);
    expect(lb.mock.calls[0][1]).toBe(2);
    imgs(doc)[0].dispatchEvent(new (doc.defaultView as any).KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(lb).toHaveBeenCalledTimes(2);
  });
  it('another page, or the same page opened again, starts afresh (an earlier error is tried again)', async () => {
    const { app, doc } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    const alt = imgs(doc)[0];
    fehler(alt);
    app._boardPunktSchliessen();
    await oeffne(app, 'str-2');
    await oeffne(app, 'str-1');
    const neu = imgs(doc)[0];
    expect(neu).not.toBe(alt);
    expect(neu.parentElement!.classList.contains('fehler')).toBe(false);
  });
  it('the cache is bounded (40): a new picture pushes the oldest out', async () => {
    const { app } = await bootBilder([{ id: 'bilder', baustein: 'bilder' }]);
    await oeffne(app, 'str-1');
    const alle = app._boardSeiteBilder as Map<string, unknown>;
    expect(alle.size).toBe(4);
    for (let n = 0; n < 60; n++) alle.set(`x|${n}`, {});
    alle.delete([...alle.keys()][0]);
    app._renderBoard();
    expect(alle.size).toBe(40);
  });
});
