/**
 * @fileoverview Loading the profile of a point page (G0c N1/N2, board-steckbrief-ui.js): every load is a run with a number
 * (a late answer of an overtaken run is dropped, the earlier request is aborted), a profile that does not answer gets ONE
 * automatic retry after 10 s and then "Konnte nicht laden · Neu laden" (the button fetches only this profile), the
 * "loading" mark is reset on every end, and a closed page or another point ends the watchdog (no retry for a page
 * nobody sees). Fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  // The scripts run in the window: its timers are the (fakeable) Node ones.
  win.setTimeout = (...a: any[]) => (setTimeout as any)(...a);
  win.clearTimeout = (id: any) => clearTimeout(id);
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

interface Anfrage {
  url: string;
  signal?: AbortSignal;
  antwort: (d: unknown) => void;
}
/** An app whose profile requests are held until the test answers them. */
async function bootHalten() {
  const b = await boot();
  const anfragen: Anfrage[] = [];
  const alt = b.app._apiJson;
  b.app._apiJson = vi.fn((u: string, o?: { signal?: AbortSignal }) => {
    if (!/\/meilenstein\/[^/?]+$/.test(u)) return alt(u, o);
    return new Promise((resolve) => {
      const a: Anfrage = { url: u, signal: o?.signal, antwort: resolve };
      anfragen.push(a);
      // a real fetch ends with an error when aborted: the helper answers null
      o?.signal?.addEventListener('abort', () => resolve(null));
    });
  });
  return { ...b, anfragen };
}
const sb = (app: any) => app._board.steckbrief;
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const stand = (doc: Document) => doc.getElementById('pbPs-merkmale')?.textContent ?? '';
const fehlerEl = (doc: Document) => doc.querySelector('.pb-sb-fehler') as HTMLElement | null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a profile that does not answer', () => {
  it('one automatic retry after 10 s (the first request is aborted, never two in parallel), then "Neu laden"', async () => {
    const { app, doc, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    expect(anfragen).toHaveLength(1);
    expect(stand(doc)).toContain('Lädt');
    await vi.advanceTimersByTimeAsync(9_900);
    expect(anfragen).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    // the retry: a second request, the first one aborted
    expect(anfragen).toHaveLength(2);
    expect(anfragen[0].signal!.aborted).toBe(true);
    expect(anfragen[1].signal!.aborted).toBe(false);
    expect(stand(doc)).toContain('Lädt');
    expect(fehlerEl(doc)).toBe(null);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(anfragen).toHaveLength(2);
    expect(anfragen[1].signal!.aborted).toBe(true);
    // the error with its button, no "Lädt …" for good
    const f = fehlerEl(doc)!;
    expect(f.textContent).toBe('Konnte nicht laden · Neu laden');
    expect(f.querySelector('button')!.textContent).toBe('Neu laden');
    expect(doc.querySelector('.pb-ps-main')!.firstElementChild).toBe(f);
    expect(stand(doc)).not.toContain('Lädt');
    // and nothing runs on: no timer, no third request
    await vi.advanceTimersByTimeAsync(120_000);
    expect(anfragen).toHaveLength(2);
    expect(sb(app).timer).toBe(null);
  });

  it('the "loading" mark is reset on the error, on the answer, and by the button', async () => {
    const { app, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    expect(sb(app).laedt).toBe(true);
    await vi.advanceTimersByTimeAsync(20_100);
    expect(sb(app)).toMatchObject({ laedt: false, error: 'Konnte nicht laden', zeit: true });
    app._boardSteckbriefNeuLaden();
    expect(sb(app)).toMatchObject({ laedt: true, error: null, zeit: false, wiederholt: false });
    anfragen.at(-1)!.antwort(profil('str-1'));
    await flush();
    expect(sb(app)).toMatchObject({ laedt: false, error: null, wiederholt: false });
    expect(sb(app).data.key).toBe('str-1');
  });

  it('"Neu laden" fetches only this profile again and the page shows it', async () => {
    const { app, doc, anfragen, gets } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    await vi.advanceTimersByTimeAsync(20_100);
    const vorher = anfragen.length;
    const andere = app._apiJson.mock.calls.filter((c: any[]) => !/\/meilenstein\//.test(c[0])).length;
    (fehlerEl(doc)!.querySelector('button') as HTMLElement).click();
    await flush();
    expect(anfragen).toHaveLength(vorher + 1);
    expect(app._apiJson.mock.calls.filter((c: any[]) => !/\/meilenstein\//.test(c[0])).length).toBe(andere);
    expect(stand(doc)).toContain('Lädt');
    expect(fehlerEl(doc)).toBe(null);
    anfragen.at(-1)!.antwort(profil('str-1'));
    await flush();
    expect(stand(doc)).toContain('Text zu fahrbahn');
    expect(fehlerEl(doc)).toBe(null);
    void gets;
  });

  it('the button is at least 44 px on a phone', () => {
    expect(read('board.css')).toMatch(/@media \(max-width: 699px\) \{\s*\.pb-sb-neu \{\s*min-height: 44px/);
  });
});

describe('late answers', () => {
  it('the answer of the overtaken first request, arriving late, does not overwrite the newer one', async () => {
    const { app, doc, anfragen } = await bootHalten();
    // this first request ignores the abort (a proxy that answers anyway)
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(anfragen).toHaveLength(2);
    anfragen[1].antwort(profil('str-1', { joe: { wert: 'NEU', autor: 'a', ts: new Date().toISOString() } }));
    await flush();
    expect(sb(app).data.joe.wert).toBe('NEU');
    anfragen[0].antwort(profil('str-1', { joe: { wert: 'ALT', autor: 'a', ts: new Date().toISOString() } }));
    await flush();
    expect(sb(app).data.joe.wert).toBe('NEU');
    expect(doc.getElementById('pbPs-merkmale')!.textContent).toContain('Text zu fahrbahn');
  });
  it('a late answer after the error is dropped too (the state stays the error until the button)', async () => {
    const { app, doc, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    await vi.advanceTimersByTimeAsync(20_100);
    expect(fehlerEl(doc)).toBeTruthy();
    anfragen[0].antwort(profil('str-1'));
    anfragen[1].antwort(profil('str-1'));
    await flush();
    expect(sb(app).data).toBe(null);
    expect(fehlerEl(doc)).toBeTruthy();
  });
  it('an answer in time: one request, the watchdog is gone', async () => {
    const { app, doc, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    await vi.advanceTimersByTimeAsync(2_000);
    anfragen[0].antwort(profil('str-1'));
    await flush();
    expect(stand(doc)).toContain('Text zu fahrbahn');
    expect(sb(app).timer).toBe(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(anfragen).toHaveLength(1);
  });
  it('an immediate failure shows the line with the button at once and retries nothing by itself', async () => {
    const { app, doc, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    anfragen[0].antwort(null);
    await flush();
    expect(fehlerEl(doc)).toBeTruthy();
    expect(sb(app).laedt).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(anfragen).toHaveLength(1);
    for (let n = 0; n < 3; n++) app._renderBoard();
    expect(anfragen).toHaveLength(1);
  });
});

describe('a page nobody sees gets no retry', () => {
  it('closing the page clears the watchdog and aborts the request: no second request, no timer', async () => {
    const { app, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    const s = sb(app);
    expect(s.timer).toBeTruthy();
    app._boardPunktSchliessen();
    expect(anfragen[0].signal!.aborted).toBe(true);
    expect(s.timer).toBe(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(anfragen).toHaveLength(1);
  });
  it('a late answer of the closed page is dropped', async () => {
    const { app, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    const s = sb(app);
    app._boardPunktSchliessen();
    anfragen[0].antwort(profil('str-1'));
    await flush();
    expect(s.data).toBe(null);
  });
  it('the same page opened again asks again, once', async () => {
    const { app, doc, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    app._boardPunktSchliessen();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    expect(anfragen).toHaveLength(2);
    for (let n = 0; n < 3; n++) app._renderBoard();
    expect(anfragen).toHaveLength(2);
    anfragen[1].antwort(profil('str-1'));
    await flush();
    expect(stand(doc)).toContain('Text zu fahrbahn');
  });
  it('another point: the old watchdog is cleared, its late answer is dropped, the new one loads', async () => {
    const { app, doc, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    const alt = sb(app);
    app._boardPunktOeffnen('str-2', { weg: 'none' });
    await flush();
    expect(anfragen).toHaveLength(2);
    expect(anfragen[0].signal!.aborted).toBe(true);
    expect(alt.timer).toBe(null);
    expect(sb(app).timer).toBeTruthy();
    anfragen[0].antwort(profil('str-1'));
    anfragen[1].antwort(profil('str-2'));
    await flush();
    expect(alt.data).toBe(null);
    expect(sb(app).key).toBe('str-2');
    expect(doc.querySelector('.pb-ps')!.getAttribute('data-key')).toBe('str-2');
    expect(sb(app).timer).toBe(null);
  });
  it('the watchdog fires for a profile that is no longer the shown one: nothing happens', async () => {
    const { app, anfragen } = await bootHalten();
    app._boardPunktOeffnen('str-1', { weg: 'none' });
    await flush();
    const s = sb(app);
    app._board.steckbrief = null; // e.g. left for the project view
    app._boardSteckbriefZeit(s, s.lauf);
    expect(anfragen).toHaveLength(1);
  });
});

describe('the profile panel of the project view', () => {
  it('shows the same line with the button when the profile did not come', async () => {
    const { app, doc } = await bootHalten();
    app._board.view = 'projekt';
    app._board.steckbrief = { key: 'str-1', data: null, error: 'Konnte nicht laden' };
    const wrap = app._boardSteckbriefEl() as HTMLElement;
    doc.body.append(wrap);
    expect(wrap.querySelector('.pb-sb-fehler')!.textContent).toBe('Konnte nicht laden · Neu laden');
  });
});
