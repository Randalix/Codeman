/**
 * @fileoverview Comments at the rows of the level concept (L1b2 C): buttons at the play type, the chapter and every
 * highlight, the field with the preset type, counters at the rows, pins on the map for a highlight with a metre, the
 * letter worked out from the version in force, "(ältere Fassung)" with the stored text, no drawing there.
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
  'board-levelkommentar-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
];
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
  summe: { punkte: 3, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    {
      ...node('bereich:level', 'bereich', 'Level'),
      kinder: [
        node('punkt:lv-11', 'meilenstein', 'Level 11'),
        node('punkt:lv-07', 'meilenstein', 'Level 7'),
        node('punkt:lv-12', 'meilenstein', 'Level 12'),
      ],
    },
  ],
});
const K = (id: number, over: Record<string, unknown>) => ({
  id: U(100 + id),
  at: new Date().toISOString(),
  text: `Text ${id}`,
  typ: 'kommentar',
  status: 'offen',
  joe: true,
  autor: { session: '', name: 'Joe' },
  anker: { teil: 'karte', m: 412 },
  rueckgaengigBis: new Date(Date.now() + 3_600_000).toISOString(),
  ...over,
});
const KONZEPT = {
  spieltyp: 'Flucht',
  kapitel: { nr: 2, name: 'Stadtrand', details: 'Details' },
  interessant: [
    { hid: 'aaaaaaaa', text: 'Sperre mit Ausweg', m: 600 },
    { hid: 'bbbbbbbb', text: 'Zweiter Punkt' },
  ],
  at: '2026-11-30T08:00:00Z',
  autor: 'gp',
};
const steckbrief = (key: string, kommentare: unknown[]) => ({
  projekt: 'neon',
  key,
  name: `Level ${key}`,
  bereich: 'level',
  status: 'offen',
  joe: null,
  levelkonzept: KONZEPT,
  bilder: {
    teile: [
      { name: 'Kreuzung', zustand: 'ok', bild: U(1), m: 255 },
      { name: 'Spät', zustand: 'ok', bild: U(2), m: 900 },
    ],
    refs: [1, 2].map((n) => ({ art: 'datei', pfad: `/x/b${n}.png`, kopie: { id: U(n), mime: 'image/png', size: 8 } })),
    ts: '2026-11-30T08:00:00Z',
    autor: 'gp-w1',
  },
  felder: [],
  karten: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  kartenTeile: [],
  eintraege: 1,
  kommentare,
});

const antwort = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const L07 = () => ({ lv: 'L07', ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as any) });

async function boot(kommentare: unknown[] = [], post: (url: string, body: any) => unknown = () => ({})) {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  const posts: { url: string; body: any; headers: any }[] = [];
  win.fetch = vi.fn(async (url: string, init: any) => {
    const body = JSON.parse(init.body ?? '{}');
    posts.push({ url, body, headers: init.headers });
    const r: any = post(url, body);
    if (r && r.fehler) return { ok: false, status: 409, json: async () => ({ success: false, error: r.fehler }) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: { id: U(900), ...r } }) };
  });
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  win.HTMLElement.prototype.scrollIntoView = vi.fn();
  const app = Object.create(win.__App.prototype);
  win.app = app;
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: { projekt: 'neon', bereiche: [{ key: 'level', name: 'Level', leitung: 'gp' }], ohneBereich: {} },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._api = vi.fn(async (u: string) => (/levelkarte\/L07$/.test(u) ? antwort(200, L07()) : antwort(404, {})));
  let daten = kommentare;
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return steckbrief(decodeURIComponent(ms[1]), daten);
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
    app._boardPunktOeffnen(key);
    await sleep(20);
  };
  return { app, win, doc, posts, oeffne, setze: (k: unknown[]) => (daten = k) };
}
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));

const sleep2 = sleep;
const tippe = (doc: Document, text: string) => {
  const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
  ta.value = text;
  ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
};
const zeile = (doc: Document, i: number) => doc.querySelectorAll('.pb-kz-zeile')[i] as HTMLElement;
const KW = (n: number, ref: string, over: Record<string, unknown> = {}) =>
  K(n, { anker: { teil: 'konzept', ref, refText: 'x' }, ...over });

describe('comment buttons at the concept rows', () => {
  it('play type, chapter and every highlight have "Kommentar" and "Änderung wünschen" (no drawing)', async () => {
    const { doc, oeffne } = await boot();
    await oeffne('lv-07');
    const akt = [...doc.querySelectorAll('.pb-kz-akt')];
    expect(akt).toHaveLength(4);
    for (const a of akt) {
      expect([...a.querySelectorAll('button')].map((b) => b.textContent).slice(0, 2)).toEqual([
        'Kommentar',
        'Änderung wünschen',
      ]);
    }
    expect(doc.querySelector('.pb-kz-teil, .pb-lv-teil .pb-kz-kopf')!.textContent).not.toContain('✎ Änderung wünschen');
    expect(doc.querySelectorAll('.pb-kz-akt .pb-lv-aenderung')).toHaveLength(0);
  });

  it('sends the ref for each kind; "Änderung wünschen" presets the type; the browser sends no text and no metre', async () => {
    const { doc, oeffne, posts } = await boot();
    await oeffne('lv-07');
    const wege: [Element, string, string][] = [
      [doc.querySelector('.pb-kz-typ .pb-kz-komm')!, 'spieltyp', 'kommentar'],
      [doc.querySelector('.pb-kz-kapitel .pb-kz-aend')!, 'kapitel', 'aenderung'],
      [zeile(doc, 0).querySelector('.pb-kz-aend')!, 'interessant-aaaaaaaa', 'aenderung'],
      [zeile(doc, 1).querySelector('.pb-kz-komm')!, 'interessant-bbbbbbbb', 'kommentar'],
    ];
    for (const [knopf, ref, typ] of wege) {
      (knopf as HTMLButtonElement).click();
      expect((doc.querySelector('.pb-km-neu input[type=radio]:checked') as HTMLInputElement).value).toBe(typ);
      tippe(doc, `Zu ${ref}`);
      (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
      await sleep(10);
      const p = posts.at(-1)!;
      expect(p.url).toBe('/api/board/projekt/neon/meilenstein/lv-07/kommentar');
      expect(p.body).toEqual({ text: `Zu ${ref}`, typ, anker: { teil: 'konzept', ref } });
    }
  });

  it('the field names the part: "Neuer Änderungswunsch zu Höhepunkt A"', async () => {
    const { doc, oeffne } = await boot();
    await oeffne('lv-07');
    (zeile(doc, 0).querySelector('.pb-kz-aend') as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Änderungswunsch zu Höhepunkt A');
    expect(zeile(doc, 0).querySelector('.pb-km-neu')).not.toBe(null);
  });
});

describe('counters, pins and the stored text', () => {
  const daten = () => [
    KW(1, 'interessant-aaaaaaaa', {
      typ: 'aenderung',
      anker: { teil: 'konzept', ref: 'interessant-aaaaaaaa', refText: 'Sperre mit Ausweg', m: 600 },
    }),
    KW(2, 'interessant-bbbbbbbb'),
    KW(3, 'spieltyp', { status: 'zurueckgezogen' }),
    KW(4, 'kapitel'),
    KW(5, 'interessant-cccccccc', {
      anker: {
        teil: 'konzept',
        ref: 'interessant-cccccccc',
        refText: '<img src=x onerror="window.__xss=1"> Alter Satz',
      },
    }),
  ];

  it('a counter at the row (✎ for a change request, 💬 else); a taken-back comment counts nowhere', async () => {
    const { doc, oeffne } = await boot(daten());
    await oeffne('lv-07');
    expect(zeile(doc, 0).querySelector('.pb-km-zahl')!.textContent).toBe('✎ 1');
    expect(zeile(doc, 1).querySelector('.pb-km-zahl')!.textContent).toBe('💬 1');
    expect(doc.querySelector('.pb-kz-kapitel .pb-km-zahl')!.textContent).toBe('💬 1');
    expect(doc.querySelector('.pb-kz-typ .pb-km-zahl')).toBe(null);
    (zeile(doc, 0).querySelector('.pb-km-zahl') as HTMLButtonElement).click();
    expect(zeile(doc, 0).querySelector('.pb-km-karte .pb-km-satz')!.textContent).toBe('Text 1');
  });

  it('a highlight with a metre has its pin on the map (layer Kommentare); one without has none', async () => {
    const { doc, oeffne } = await boot(daten());
    await oeffne('lv-07');
    expect(doc.querySelectorAll('.pb-lk-pin')).toHaveLength(1);
    expect(doc.querySelector(`.pb-lk-pin[data-kid="${U(101)}"]`)!.classList.contains('aenderung')).toBe(true);
    expect(doc.querySelector('g[data-ebene="kommentare"] .pb-lk-pin')).not.toBe(null);
    expect(doc.querySelector('g[data-ebene="konzept"]')).not.toBe(null);
  });

  it('the list shows the letter from the version in force and "(ältere Fassung)" with the stored text; no injected markup', async () => {
    const { doc, oeffne, win } = await boot(daten());
    await oeffne('lv-07');
    const wo = (n: number) => doc.querySelector(`.pb-km-liste [data-kid="${U(100 + n)}"] .pb-km-wo`)!.textContent;
    expect(wo(1)).toBe('Konzept, Höhepunkt A „Sperre mit Ausweg“');
    expect(wo(2)).toBe('Konzept, Höhepunkt B „x“');
    expect(wo(4)).toBe('Konzept, Kapitel');
    expect(wo(5)).toContain('(ältere Fassung)');
    expect(wo(5)).toContain('Alter Satz');
    expect(doc.querySelector('.pb-km-liste img[onerror]')).toBe(null);
    expect(win.__xss).toBeUndefined();
  });

  it('without a concept there are no concept buttons; the module has no innerHTML', async () => {
    const { doc, oeffne, app } = await boot();
    await oeffne('lv-07');
    app._board.steckbrief.data.levelkonzept = null;
    app._renderBoard();
    expect(doc.querySelector('.pb-kz-komm')).toBe(null);
    expect(read('board-levelkommentar-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    void sleep2;
  });
});
