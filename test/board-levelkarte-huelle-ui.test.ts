/**
 * @fileoverview The level map through the API envelope (G0e): the server wraps every /api answer as `{ success, data }`
 * (hook `preSerialization`), so a reader of `res.json()` must unpack it. Wrapped ok, wrapped 404 ("levelkarten aus" /
 * "karte fehlt"), 503, 500, a bare body (old fakes), the collection point's list, the tree's mini map, and the answer of
 * the REAL route through the REAL hook of a WebServer into the browser's unpacking.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { steckbriefUeberApi } from './board-steckbrief-api.js';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dataPath } from '../src/config/instance.js';
import { WebServer } from '../src/web/server.js';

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
/** What the route answers per level: status and body, as the route itself sends them (before the hook wraps it). */
function karteRoh(lv: string): { status: number; body: unknown } {
  if (lv === 'L07')
    return {
      status: 200,
      body: { lv, ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as object) },
    };
  if (lv === 'L12') {
    const k = pruefeLevelkarte(fx('L01', 'L01.json'), { ...fx('L01', 'transform.json'), platzhalter: true }) as object;
    return { status: 200, body: { lv, ...k } };
  }
  if (lv === 'L13') return { status: 503, body: { error: 'levelkarten nicht lesbar' } };
  if (lv === 'L14') return { status: 500, body: { error: 'kaputt' } };
  if (lv === 'L99') return { status: 404, body: { error: 'levelkarten aus' } };
  return { status: 404, body: { error: 'karte fehlt', lv } };
}
type Modus = 'huelle' | 'nackt';
/** Wrapped as the server's hook does (a status stays), or bare as the old fakes were. */
const karteAntwort = (lv: string, modus: Modus) => {
  const r = karteRoh(lv);
  return antwort(r.status, modus === 'huelle' ? { success: true, data: r.body } : r.body);
};

async function boot(modus: Modus = 'huelle', echt?: (u: string) => Promise<unknown>) {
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
    if (m && echt) return echt(u);
    return m ? karteAntwort(m[1], modus) : null;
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

const zustand = async (app: any, lv: string) => {
  const e = app._boardLevelkarte(lv);
  // the real route answers in its own time: wait for the end of the load, not for a fixed moment
  for (let i = 0; i < 400 && e.z === 'laedt'; i++) await sleep(5);
  return e;
};

describe('the answer of /api/board/levelkarte as the server wraps it', () => {
  it('ok: state ok, the map is built, the length shows', async () => {
    const { app, doc } = await boot();
    const e = await zustand(app, 'L07');
    expect(e.z).toBe('ok');
    expect(e.k.lv).toBe('L07');
    expect(e.k.route_length_m).toBeGreaterThan(2000);
    await oeffne(app, 'lv-07');
    expect(doc.querySelector('.pb-lk img.pb-lk-bild')).not.toBe(null);
    expect(doc.querySelector('.pb-lk-strecke')).not.toBe(null);
    expect([...doc.querySelectorAll('.pb-lv-pillen .pb-pill')].map((p) => p.textContent)).toContain('2,3 km');
    expect(doc.querySelector('.pb-lv-keine')).toBe(null);
  });

  it('404 "levelkarten aus" is `aus`, any other 404 is `fehlt`', async () => {
    const { app } = await boot();
    expect((await zustand(app, 'L99')).z).toBe('aus');
    expect((await zustand(app, 'L11')).z).toBe('fehlt');
  });

  it('503 is `unlesbar` (never "fehlt"), 500 is `fehler`', async () => {
    const { app } = await boot();
    expect((await zustand(app, 'L13')).z).toBe('unlesbar');
    expect((await zustand(app, 'L14')).z).toBe('fehler');
  });

  it('a bare body (an old fake, a legacy route) still works: ok, aus, fehlt', async () => {
    const { app } = await boot('nackt');
    expect((await zustand(app, 'L07')).z).toBe('ok');
    expect((await zustand(app, 'L99')).z).toBe('aus');
    expect((await zustand(app, 'L11')).z).toBe('fehlt');
    expect((await zustand(app, 'L13')).z).toBe('unlesbar');
  });

  it('a wrapped failure envelope ({ success: false, error }) is read as the reason, too', async () => {
    const { app } = await boot('huelle', async () => antwort(404, { success: false, error: 'levelkarten aus' }));
    expect((await zustand(app, 'L07')).z).toBe('aus');
  });

  it('an unusable body is `fehler`, never a half map', async () => {
    const { app } = await boot('huelle', async () => antwort(200, { success: true, data: { lv: 'L07' } }));
    expect((await zustand(app, 'L07')).z).toBe('fehler');
  });
});

describe('the other readers of the map cache', () => {
  it('the collection point lists the levels with length and state, as with a bare body', async () => {
    for (const modus of ['huelle', 'nackt'] as const) {
      const { app, doc } = await boot(modus);
      await oeffne(app, 'lv-1-5');
      await sleep(40);
      const z = [...doc.querySelectorAll('.pb-sammel-knopf')];
      expect(z[0].querySelector('.pb-sammel-laenge')!.textContent, modus).toBe('2,3 km');
      expect(z[0].querySelector('.pb-sammel-typ')!.textContent, modus).toBe('Flucht');
      expect(z[0].querySelector('.pb-sammel-stand')!.textContent, modus).toBe('fertig');
    }
  });

  it("the tree's short profile (mini map, length, play type, traffic) with a wrapped answer", async () => {
    const { app, doc } = await boot();
    app._board.baum.offen.add('bereich:level');
    app._boardBaumSelect('punkt:lv-07', true);
    await sleep(40);
    const k = doc.querySelector('.pb-lv-kurz')!;
    expect(k.querySelector('.pb-lk-mini img')!.getAttribute('src')).toBe('/api/board/levelkarte/L07/bild');
    expect(k.querySelector('.pb-lk-mini .pb-lk-strecke')).not.toBe(null);
    const dl = [...k.querySelectorAll('.pb-lv-kurzdaten dt, .pb-lv-kurzdaten dd')].map((x) => x.textContent);
    expect(dl).toContain('2,3 km');
  });

  it('the short profile of a level without a map says "Karte fehlt (L11)" with a wrapped 404', async () => {
    const { app, doc } = await boot();
    app._board.baum.offen.add('bereich:level');
    app._boardBaumSelect('punkt:lv-11', true);
    await sleep(40);
    expect(doc.querySelector('.pb-lv-kurz .pb-lv-keine')!.textContent).toBe('Karte fehlt (L11)');
    expect(doc.querySelector('.pb-lk-mini')).toBe(null);
  });
});

describe('the REAL route through the REAL hook of a WebServer, into the browser', () => {
  let server: WebServer;
  let app: any;
  let wurzel: string;
  const FX = join(__dirname, 'fixtures', 'levelkarten');
  const boardJson = (levelkarten?: string) =>
    writeFileSync(
      dataPath('board.json'),
      JSON.stringify({ taskwarrior: 'aus', ...(levelkarten ? { levelkarten } : {}) })
    );
  beforeAll(async () => {
    wurzel = mkdtempSync(join(tmpdir(), 'board-huelle-'));
    cpSync(FX, wurzel, { recursive: true });
    boardJson(wurzel);
    server = new WebServer(0, false, true, '127.0.0.1');
    await server.start();
    app = (server as any).app;
  });
  afterAll(async () => {
    await server.stop();
    rmSync(wurzel, { recursive: true, force: true });
  });
  /** The route's real answer as a `_api` response. */
  const echt = (url: string) => async (u: string) => {
    const r = await app.inject({ method: 'GET', url });
    return { ok: r.statusCode < 400, status: r.statusCode, json: async () => JSON.parse(r.body) };
    void u;
  };

  it('the real answer is wrapped: { success: true, data: { lv, route … } }; the browser unpacks it to ok', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07' });
    expect(r.statusCode).toBe(200);
    const body = JSON.parse(r.body);
    expect(body.success).toBe(true);
    expect(body.data.lv).toBe('L07');
    expect(body.lv).toBeUndefined(); // nothing bare
    const { app: ui, doc } = await boot('huelle', echt('/api/board/levelkarte/L07'));
    expect((await zustand(ui, 'L07')).z).toBe('ok');
    await oeffne(ui, 'lv-07');
    await sleep(40);
    expect(doc.querySelector('.pb-lk img.pb-lk-bild')).not.toBe(null);
  });

  it('the real 404 is wrapped, too ("karte fehlt"): the browser says `fehlt`, the status stays 404', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/levelkarte/L11' });
    expect(r.statusCode).toBe(404);
    expect(JSON.parse(r.body)).toMatchObject({ success: true, data: { error: 'karte fehlt' } });
    const { app: ui } = await boot('huelle', echt('/api/board/levelkarte/L11'));
    expect((await zustand(ui, 'L11')).z).toBe('fehlt');
  });

  it('the real 404 "levelkarten aus" (no folder in board.json): the browser says `aus`', async () => {
    boardJson(undefined);
    try {
      const r = await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07' });
      expect(r.statusCode).toBe(404);
      expect(JSON.parse(r.body)).toMatchObject({ success: true, data: { error: 'levelkarten aus' } });
      const { app: ui } = await boot('huelle', echt('/api/board/levelkarte/L07'));
      expect((await zustand(ui, 'L07')).z).toBe('aus');
    } finally {
      boardJson(wurzel);
    }
  });
});
