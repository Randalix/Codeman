/**
 * @fileoverview DOM comparison of the level page (G1, B7/G1-3): the page of L01, L07 and L12 rendered by the REAL files of
 * c5d1d63e3 (test/fixtures/board-g0c/, frozen copies of the browser files of the G0c live state) and by the current
 * files, with the same data, must be the same: structure, classes, data-*, ids, attributes and texts. The clock is fixed
 * (ages and times are then equal), nothing random is on a page without an open field. The only allowed difference is the
 * new Hell/Dunkel switch (`.pb-thema-schalter`), which is cut out of the new DOM before comparing.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { steckbriefUeberApi } from './board-steckbrief-api.js';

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
];
const NEU_ZUSATZ = ['board-seite-level-ui.js'];
const neu = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const alt = (f: string) => readFileSync(join(__dirname, 'fixtures', 'board-g0c', f), 'utf8');
const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', lv, f), 'utf8'));

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const node = (key: string, art: string, name: string) => ({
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
});
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 4, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    {
      ...node('bereich:level', 'bereich', 'Level'),
      kinder: ['01', '07', '12'].map((n) => node(`punkt:lv-${n}`, 'meilenstein', `Level ${Number(n)}`)),
    },
  ],
});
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

/** The page of level `key`, rendered by the given files, as a normalised text tree. */
async function seite(
  lesen: (f: string) => string,
  key: string,
  opt: { karte?: boolean; zusatz?: string[]; ueberApi?: boolean; leitung?: string } = {}
): Promise<string> {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  win.eval(
    `class CodemanApp {}\n${[...FILES, ...(opt.zusatz ?? [])].map(lesen).join('\n')}\nwindow.__App = CodemanApp;`
  );
  win.HTMLElement.prototype.scrollIntoView = () => {};
  const app = Object.create(win.__App.prototype);
  win.app = app;
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: {
      projekt: 'neon',
      bereiche: [{ key: 'level', name: 'Level', leitung: opt.leitung ?? 'gameplay-leitung', meilensteine: [] }],
      ohneBereich: { meilensteine: [], karten: [] },
    },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._api = async (u: string) => {
    const m = /levelkarte\/(L\d\d)$/.exec(u);
    return m ? (opt.karte === false ? antwort(404, { error: 'karte fehlt' }) : karteAntwort(m[1])) : null;
  };
  app._apiJson = async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return steckbrief(decodeURIComponent(ms[1]));
    if (u.includes('/fragen')) return [];
    if (u.includes('/verlauf')) return { eintraege: [] };
    return null;
  };
  // The current profile code reads through `_api` (G0d); the frozen c5d1d63e3 files read through `_apiJson`, as they did.
  if (opt.ueberApi) steckbriefUeberApi(app);
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = () => {};
  app.loadBoard = async () => {};
  app.openBoard = () => {};
  await app._boardBaumLoad();
  app._boardPunktOeffnen(key);
  await sleep(40);
  const doc = win.document as Document;
  // The new switch is the only allowed difference.
  for (const e of [...doc.querySelectorAll('.pb-thema-schalter')]) e.remove();
  // levelkarte-fit: Variable für die Fit-Breite. The only new thing on the map stage; it must be there and equal B/H of aspect-ratio.
  if (opt.zusatz) {
    for (const st of [...doc.querySelectorAll('.pb-lk-stage')] as HTMLElement[]) {
      if (st.classList.contains('fehlt')) continue;
      const r = Number(st.style.getPropertyValue('--pb-lk-ratio'));
      const m = /(\d+)\s*\/\s*(\d+)/.exec(st.style.aspectRatio);
      if (!m || !(Math.abs(r - Number(m[1]) / Number(m[2])) <= 0.001))
        throw new Error('--pb-lk-ratio fehlt oder passt nicht zum aspect-ratio');
      st.style.removeProperty('--pb-lk-ratio');
    }
  }
  const root = doc.querySelector('.pb-ps');
  if (!root) return '(keine Seite)';
  const zeilen: string[] = [];
  const geh = (el: Node, tiefe: number) => {
    if (el.nodeType === 3) {
      const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (t) zeilen.push(`${'  '.repeat(tiefe)}"${t}"`);
      return;
    }
    if (el.nodeType !== 1) return;
    const e = el as Element;
    const attr = [...e.attributes]
      .map((a) => `${a.name}=${a.value}`)
      .sort()
      .join(' ');
    zeilen.push(`${'  '.repeat(tiefe)}<${e.tagName.toLowerCase()} ${attr}>`);
    for (const k of e.childNodes) geh(k, tiefe + 1);
  };
  geh(root, 0);
  return zeilen.join('\n');
}

const erstes = (a: string, b: string) => {
  const x = a.split('\n');
  const y = b.split('\n');
  const i = x.findIndex((z, n) => z !== y[n]);
  return i < 0 ? 'gleich' : `Zeile ${i + 1}:\n  alt:  ${x[i]}\n  neu:  ${y[i]}\n  davor: ${x[i - 1]}`;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('the level page is the same, built from blocks or by the old method', () => {
  it.each([['lv-01'], ['lv-07'], ['lv-12']])('%s', async (key) => {
    const vorher = await seite(alt, key);
    const nachher = await seite(neu, key, { zusatz: NEU_ZUSATZ, ueberApi: true });
    expect(vorher.split('\n').length).toBeGreaterThan(150);
    expect(vorher.includes('pb-lk-svg')).toBe(true);
    if (vorher !== nachher) throw new Error(`DOM weicht ab, ${erstes(vorher, nachher)}`);
    expect(nachher).toBe(vorher);
  });
  it('also without a map (map missing)', async () => {
    const vorher = await seite(alt, 'lv-07', { karte: false });
    const nachher = await seite(neu, 'lv-07', { karte: false, zusatz: NEU_ZUSATZ, ueberApi: true });
    expect(vorher).toContain('Karte fehlt');
    if (vorher !== nachher) throw new Error(`DOM weicht ab, ${erstes(vorher, nachher)}`);
  });
  // The ONE allowed difference besides the switch (BK 4cf4c24f): board.json holds an id, the head says the id, now 8 characters.
  it('with an id as lead the pill is the only difference, and it is not masked', async () => {
    const id = '0aa31b5f-94ec-4d00-8a00-000000000000';
    const vorher = (await seite(alt, 'lv-07', { leitung: id })).split('\n');
    const nachher = (await seite(neu, 'lv-07', { zusatz: NEU_ZUSATZ, ueberApi: true, leitung: id })).split('\n');
    expect(nachher).toHaveLength(vorher.length);
    const abweichung = vorher.map((z, i) => [z, nachher[i]]).filter(([a, b]) => a !== b);
    expect(abweichung).toEqual(
      [[`"Leitung ${id}"`.padStart(0), '"Leitung 0aa31b5f"']].map(([a, b]) => [`        ${a}`, `        ${b}`])
    );
  });
  it('the comparison can fail: another page differs', async () => {
    expect(await seite(neu, 'lv-07', { zusatz: NEU_ZUSATZ, ueberApi: true })).not.toBe(
      await seite(neu, 'lv-12', { zusatz: NEU_ZUSATZ, ueberApi: true })
    );
  });
});
