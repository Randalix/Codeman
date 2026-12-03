/**
 * @fileoverview The cross-section of a road type in the browser (G2c, board-querschnitt-ui.js and its hooks): the drawing from the
 * profile (deck on a pillar, tunnel arch, hillside, no lamp, the dashed barrier "ab 2 m Abfall"), ONE scale for a page (the
 * widths are proportional, the widest profile still fits a phone), the small version without text, the blocks `zeichnung`
 * (comment and change request at anchor `querschnitt`, a click takes the place `x`) and `imspiel` (one line per level), the
 * chip in the head, the tiles of a family (small drawing, "11,5 m statt 18"), the comparison on the parent's page, colours from
 * the board's variables with enough contrast in both themes, no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { steckbriefUeberApi } from './board-steckbrief-api.js';
import { seiteOf } from '../src/board/board-seite.js';
import { pruefeStrassenprofile } from '../src/board/board-strassenprofile.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const DATEI = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'strassenprofile', 'strassenprofile.json'), 'utf8'));
const geprueft = (pruefeStrassenprofile(DATEI) as { datei: { profile: Record<string, any> } }).datei.profile;
const P = (name: string) => JSON.parse(JSON.stringify(geprueft[name]));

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
  'board-look-ui.js',
  'board-querschnitt-ui.js',
  'board-familie-ui.js',
];
const B1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const B2 = 'bbbbbbbb-2222-4222-8222-222222222222';
// as the server sends it: checked by seiteOf, with the section ids
const SEITE = seiteOf(
  [
    { baustein: 'kopf' },
    { baustein: 'zeichnung' },
    { baustein: 'imspiel' },
    { baustein: 'familie' },
    { baustein: 'mehr' },
  ],
  []
).seite;

const node = (key: string, art: string, name: string, kinder: unknown[] = []) => ({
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
  kinder,
});
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 3, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:strassen', 'bereich', 'Straßen', [
      node('ordner:autobahnen', 'ordner', 'Autobahnen', [
        node('punkt:st-1', 'meilenstein', 'Autobahn'),
        node('punkt:st-2', 'meilenstein', 'Tunnel'),
        node('punkt:st-3', 'meilenstein', 'Brücke'),
      ]),
    ]),
    node('bereich:autos', 'bereich', 'Autos'),
  ],
});
const M = (key: string, titel: string, over: Record<string, unknown> = {}) => ({ key, titel, ...over });
const FAMILIE = (over: Record<string, unknown> = {}) => ({
  ordner: { key: 'autobahnen', name: 'Autobahnen' },
  eltern: 'st-1',
  gemeinsam: 'Zwei Spuren je Richtung; Mittige Leitplanke',
  mitglieder: [
    M('st-1', 'Autobahn'),
    M('st-2', 'Tunnel', {
      bild: { id: B1, name: 'Fahrt' },
      unterschied: 'Mit Tunnel',
      look: {
        stufe: 'kandidat',
        aktuell: { id: 'x1', stufe: 'kandidat', bild: B1 },
        abnahme: null,
        rueckgaengigBis: null,
      },
    }),
    M('st-3', 'Brücke', { unterschied: 'Über den Fluss' }),
  ],
  ...over,
});
const profil = (key: string, familie: unknown, extra: Record<string, unknown> = {}) => ({
  projekt: 'neon',
  key,
  name: key,
  bereich: 'strassen',
  status: 'offen',
  joe: null,
  bilder: null,
  felder: [],
  karten: [],
  kartenTeile: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  eintraege: 1,
  kommentare: [],
  ...(familie ? { familie } : {}),
  ...extra,
});
const TAFEL = (over: Record<string, unknown> = {}) => ({
  zahlen: { typen: 5, mitBild: 2, lookAbgenommen: 1 },
  familien: [
    {
      ordner: { key: 'autobahnen', name: 'Autobahnen' },
      eltern: 'st-1',
      leitsatz: 'Zwei Spuren je Richtung.',
      mitglieder: [M('st-1', 'Autobahn'), M('st-2', 'Tunnel', { bild: { id: B1, name: 'Fahrt' } })],
    },
    { ordner: { key: 'land', name: 'Landstraßen' }, eltern: null, mitglieder: [M('st-4', 'Landstraße')] },
  ],
  ohneOrdner: [M('st-5', 'Feldweg')],
  ...over,
});
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot(
  opt: {
    familie?: unknown;
    extra?: Record<string, unknown>;
    breite?: number;
    seite?: unknown;
    uebersicht?: 'tafel' | null;
    tafel?: unknown;
    tafelFehler?: boolean;
    post?: (url: string, body: any) => { status?: number; fehler?: string };
  } = {}
) {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  const posts: { url: string; body: any }[] = [];
  win.fetch = vi.fn(async (url: string, init: any) => {
    const body = JSON.parse(init?.body ?? '{}');
    posts.push({ url, body });
    const r = opt.post?.(url, body) ?? {};
    if (r.fehler)
      return { ok: false, status: r.status ?? 409, json: async () => ({ success: false, error: r.fehler }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: { id: '99999999-9999-4999-8999-999999999999' } }),
    };
  });
  win.innerWidth = opt.breite ?? 1280;
  win.eval(
    `class CodemanApp {}\n${FILES.map(pub).join('\n')}\nwindow.__App = CodemanApp; window.__Bau = BOARD_BAUSTEINE; window.__Qs = { svg: boardQuerschnittSvg, massstab: boardQuerschnittMassstab, worte: boardQuerschnittWorte };`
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
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt',
          meilensteine: [],
          seite: opt.seite ?? SEITE,
          ...(opt.uebersicht === null ? {} : { uebersicht: opt.uebersicht ?? 'tafel' }),
        },
        { key: 'autos', name: 'Autos', leitung: 'welt', meilensteine: [] },
      ],
      ohneBereich: { meilensteine: [], karten: [] },
    },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._api = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
  const tafelAnfragen = vi.fn();
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    if (u.endsWith('/tafel')) {
      tafelAnfragen(u);
      if (opt.tafelFehler) return null;
      return opt.tafel ?? TAFEL();
    }
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return profil(decodeURIComponent(ms[1]), opt.familie === undefined ? FAMILIE() : opt.familie, opt.extra);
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
  const oeffne = async (key = 'st-1') => {
    app._boardPunktOeffnen(key, { weg: 'none' });
    await sleep(20);
  };
  return { app, win, doc, posts, oeffne, tafelAnfragen };
}

const texte = (els: ArrayLike<Element>) => [...els].map((e) => e.textContent);
const knopf = (el: Element | null | undefined, text: string) =>
  [...(el?.querySelectorAll('button') ?? [])].find((b) => b.textContent === text) as HTMLButtonElement | undefined;
const STRASSE = (name = 'autobahn', over: Record<string, unknown> = {}) => ({
  profil: P(name),
  imSpiel: [
    { level: 'lv-03', von: 120, bis: 480 },
    { level: 'lv-03', von: 900, bis: 1010 },
    { level: 'lv-05', von: 0, bis: 0 },
  ],
  ohneLevel: 0,
  stand: { erzeugt: '2026-12-01T10:41:58Z', roads_md5: null },
  ...over,
});
const WO = {
  key: 'wo',
  label: 'Wo im Spiel',
  aktuell: { wert: 'Zieht sich durch die Stadt.', autor: 'welt', ts: '2026-12-01T10:00:00Z' },
  verlauf: [],
};

describe('the SVG', () => {
  const svgVon = async (name: string, opt: { massstab?: number; mini?: boolean } = {}) => {
    const { win } = await boot();
    const svg = win.__Qs.svg(P(name), opt) as SVGElement;
    return { svg, win };
  };
  const rects = (svg: Element, art: string) => [...svg.querySelectorAll(`rect.pb-qs-band.${art}`)] as SVGRectElement[];

  it('autobahn: four lanes (two each way), the central reservation between them, deck on a pillar, dashed barrier, lamp', async () => {
    const { svg } = await svgVon('autobahn', { massstab: 10 });
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.getAttribute('role')).toBe('img');
    const baender = [...svg.querySelectorAll('rect.pb-qs-band')].map((r) => (r as SVGElement).dataset.art);
    expect(baender).toEqual(['spur', 'spur', 'mittelstreifen', 'spur', 'spur']);
    const pfeile = [...svg.querySelectorAll('.pb-qs-pfeil')].map((g) => g.getAttribute('class'));
    expect(pfeile).toEqual(['pb-qs-pfeil vor', 'pb-qs-pfeil vor', 'pb-qs-pfeil gegen', 'pb-qs-pfeil gegen']);
    expect(svg.querySelector('.pb-qs-stuetze')).not.toBeNull();
    expect(svg.querySelector('.pb-qs-platte.deck')).not.toBeNull();
    expect(svg.querySelector('.pb-qs-bogen')).toBeNull();
    expect(svg.querySelectorAll('.pb-qs-planke.ab_abfall')).toHaveLength(2);
    expect(svg.querySelector('.pb-qs-laterne')).not.toBeNull();
    expect(texte(svg.querySelectorAll('text'))).toEqual(
      expect.arrayContaining(['Planke ab 2 m Abfall', 'Laterne alle 32 m', '18 m'])
    );
  });
  it('avenue_tunnel: an arch over the road, no pillar, no lamp, the barrier does not exist', async () => {
    const { svg } = await svgVon('avenue_tunnel', { massstab: 10 });
    expect(svg.querySelector('.pb-qs-bogen')).not.toBeNull();
    expect(svg.querySelector('.pb-qs-stuetze')).toBeNull();
    expect(svg.querySelector('.pb-qs-laterne')).toBeNull();
    expect(svg.querySelector('.pb-qs-planke')).toBeNull();
    expect(svg.getAttribute('aria-label')).toContain('im Tunnel');
  });
  it('hangstrasse: the ground runs down to the right from the middle on; the others have a level ground line', async () => {
    const punkte = (svg: Element) => {
      const d = svg.querySelector('path.pb-qs-boden')!.getAttribute('d')!;
      return [...d.matchAll(/[ML]([\d.]+),([\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
    };
    const hang = await svgVon('hangstrasse', { massstab: 10 });
    const h = punkte(hang.svg);
    const breite = Number(hang.svg.getAttribute('width'));
    // the level part ends before the right edge, and then the ground falls
    expect(h[1].x).toBeLessThan(breite);
    expect(h[1].y).toBe(h[0].y);
    expect(h[2].x).toBe(breite);
    expect(h[2].y).toBeGreaterThan(h[1].y);
    const eben = await svgVon('seitenstrasse', { massstab: 10 });
    const e = punkte(eben.svg);
    expect(e[1].x).toBe(Number(eben.svg.getAttribute('width')));
    expect(e[1].y).toBe(e[0].y);
  });
  it('a profile without a lamp has none; the barrier "immer" is a full line', async () => {
    const ohne = await svgVon('auffahrt_abfahrt', { massstab: 10 });
    expect(ohne.svg.querySelector('.pb-qs-laterne')).toBeNull();
    expect(ohne.svg.querySelectorAll('.pb-qs-planke.immer')).toHaveLength(2);
    expect(texte(ohne.svg.querySelectorAll('text'))).not.toContain('Laterne');
    // the hard shoulder lies on the right only
    expect([...ohne.svg.querySelectorAll('rect.pb-qs-band')].map((r) => (r as SVGElement).dataset.art)).toEqual([
      'spur',
      'spur',
      'standstreifen',
    ]);
  });
  it('the SAME scale: a metre is as wide in every drawing, and the widths are proportional to the metres', async () => {
    const a = await svgVon('autobahn', { massstab: 10 });
    const b = await svgVon('avenue', { massstab: 10 });
    const lane = (svg: Element) => Number(rects(svg, 'spur')[0].getAttribute('width'));
    expect(lane(a.svg)).toBe(40); // 4 m
    expect(lane(b.svg)).toBe(45); // 4,5 m
    const dbl = await svgVon('autobahn', { massstab: 20 });
    expect(lane(dbl.svg)).toBe(80);
    // the whole drawing: gesamt × scale plus the margins on both sides
    expect(Number(a.svg.getAttribute('width'))).toBe(18 * 10 + 2 * 14);
    expect(Number(b.svg.getAttribute('width'))).toBe(22 * 10 + 2 * 14);
    expect(a.svg.dataset.massstab).toBe('10');
  });
  it('the small version has no text and no symbols in the lanes, but the same shapes', async () => {
    const { svg } = await svgVon('autobahn', { massstab: 6, mini: true });
    expect(svg.querySelectorAll('text')).toHaveLength(0);
    expect(svg.querySelectorAll('.pb-qs-pfeil')).toHaveLength(0);
    expect(svg.classList.contains('mini')).toBe(true);
    expect(svg.querySelectorAll('rect.pb-qs-band')).toHaveLength(5);
    expect(svg.getAttribute('aria-label')).toContain('Querschnitt 18 m');
  });
  it('the sizes in words, with a comma', async () => {
    const { win } = await boot();
    expect(win.__Qs.worte(P('avenue'))).toBe(
      'Querschnitt 22 m: Gehweg 2 m je Seite, 4 Spuren zu je 4,5 m, Leitplanke ab 2 m Abfall'
    );
    expect(win.__Qs.worte(P('auffahrt_abfahrt'))).toContain('Standstreifen 4,5 m (rechts)');
    expect(win.__Qs.worte(P('auffahrt_abfahrt'))).toContain('Querschnitt 11,5 m');
  });
  it('nothing in the drawing comes from a string of markup: the module never uses innerHTML or a markup call', () => {
    const q = pub('board-querschnitt-ui.js');
    for (const verboten of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'DOMParser'])
      expect(q, verboten).not.toContain(verboten);
    // the family module with its new parts too
    expect(pub('board-familie-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML/);
  });
  it('a name from the server is text, never markup', async () => {
    const { win } = await boot();
    const p = P('autobahn');
    p.typ = '<img src=x onerror=alert(1)>';
    const svg = win.__Qs.svg(p, { massstab: 10 }) as SVGElement;
    expect(svg.querySelector('img')).toBeNull();
    expect(svg.outerHTML).not.toContain('onerror');
  });
});

describe('the scale of a page (G2c-4)', () => {
  it('20 m about fills a column; wider profiles get a smaller scale; always inside its column', async () => {
    const { win } = await boot();
    const m = win.__Qs.massstab;
    expect(m(280, 20)).toBe(14);
    expect(m(280, 10)).toBe(14); // a narrow road keeps the 20 m scale
    expect(m(280, 26)).toBe(10);
    expect(m(1000, 18)).toBe(36); // a cap on a wide screen
    expect(m(30, 26)).toBe(4); // and a floor
    for (const breite of [8, 18, 22, 26, 30])
      for (const spalte of [200, 280, 316, 678, 1200]) {
        const s = m(spalte, breite);
        if (s > 4) expect(breite * s).toBeLessThanOrEqual(spalte);
      }
  });
  it('the scales per width: a phone (390) and a desktop (1280), for the widest profile (26 m)', async () => {
    const mass = async (breite: number) => {
      const { win, app, oeffne, doc } = await boot({
        breite,
        extra: { strasse: STRASSE('autobahn_zusatz') },
      });
      void win;
      void app;
      await oeffne('st-1');
      return Number((doc.querySelector('#pbPs-zeichnung svg') as SVGElement).dataset.massstab);
    };
    const phone = await mass(390);
    const desktop = await mass(1280);
    expect(phone).toBe(Math.floor((390 - 32 - 14 - 28) / 26)); // 12
    expect(desktop).toBe(Math.floor((720 - 14 - 28) / 26)); // 26
    expect(phone).toBeLessThan(desktop);
  });
});

describe('the block `zeichnung`', () => {
  const seiteMit = (baustein: Record<string, unknown>[]) => seiteOf(baustein, []).seite;
  it('the section "Querschnitt" with the drawing and the two buttons', async () => {
    const { oeffne, doc } = await boot({ extra: { strasse: STRASSE() } });
    await oeffne('st-1');
    const s = doc.querySelector('#pbPs-zeichnung') as HTMLElement;
    expect(s.querySelector('h2')!.textContent).toBe('Querschnitt');
    expect(s.querySelector('svg.pb-qs')).not.toBeNull();
    expect(texte(s.querySelectorAll('.pb-seite-akt button'))).toEqual(['Kommentar', '✎ Änderung wünschen']);
    expect(s.querySelector('.pb-qs-stand')!.textContent).toContain('2026-12-01');
  });
  it('no profile (the field is missing, or null): no section at all and no chip in the jump bar', async () => {
    for (const extra of [{}, { strasse: STRASSE('autobahn', { profil: null }) }]) {
      const { oeffne, doc } = await boot({ extra });
      await oeffne('st-1');
      expect(doc.querySelector('#pbPs-zeichnung')).toBeNull();
      expect([...doc.querySelectorAll('.pb-ps-sprung')].map((b) => b.textContent)).not.toContain('Querschnitt');
    }
  });
  it('"Kommentar" posts the anchor querschnitt without x to this point', async () => {
    const { oeffne, doc, posts } = await boot({ extra: { strasse: STRASSE() } });
    await oeffne('st-1');
    knopf(doc.querySelector('#pbPs-zeichnung'), 'Kommentar')!.click();
    expect(doc.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Kommentar zum Querschnitt');
    const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
    ta.value = 'Die Planke fehlt';
    ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
    (doc.querySelector('.pb-km-neu .pb-km-senden') as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 10));
    expect(posts[0].url).toContain('/api/board/projekt/neon/meilenstein/st-1/kommentar');
    expect(posts[0].body).toMatchObject({ typ: 'kommentar', text: 'Die Planke fehlt', anker: { teil: 'querschnitt' } });
    expect(posts[0].body.anker.x).toBeUndefined();
  });
  it('"✎ Änderung wünschen" opens the same dialog with the change request chosen', async () => {
    const { oeffne, doc } = await boot({ extra: { strasse: STRASSE() } });
    await oeffne('st-1');
    knopf(doc.querySelector('#pbPs-zeichnung'), '✎ Änderung wünschen')!.click();
    expect(doc.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Änderungswunsch zum Querschnitt');
    expect((doc.querySelector('.pb-km-neu input[type=radio]:checked') as HTMLInputElement).value).toBe('aenderung');
  });
  it('a click on the drawing takes the place across the road as x (0 to 1, three decimals, clamped)', async () => {
    const { oeffne, doc, win, posts } = await boot({ extra: { strasse: STRASSE() } });
    await oeffne('st-1');
    const svg = doc.querySelector('#pbPs-zeichnung svg') as SVGElement;
    svg.getBoundingClientRect = () =>
      ({ left: 100, width: 400, top: 0, height: 100, right: 500, bottom: 100, x: 100, y: 0 }) as DOMRect;
    for (const [clientX, x] of [
      [200, 0.25],
      [100, 0],
      [999, 1],
      [333, 0.583],
    ] as const) {
      svg.dispatchEvent(new win.MouseEvent('click', { bubbles: true, clientX }));
      expect(doc.querySelector('.pb-km-ort')!.textContent).toBe(
        `Neuer Kommentar zum Querschnitt (${Math.round(x * 100)} % von links)`
      );
      const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
      ta.value = 'hier';
      ta.dispatchEvent(new win.Event('input', { bubbles: true }));
      (doc.querySelector('.pb-km-neu .pb-km-senden') as HTMLElement).click();
      await new Promise((r) => setTimeout(r, 10));
      expect(posts.at(-1)!.body.anker).toEqual({ teil: 'querschnitt', x });
    }
  });
  it('comments at the drawing: a counter at the buttons, and none of them under "Weitere Kommentare"', async () => {
    const k = (id: string, x?: number) => ({
      id,
      typ: 'kommentar',
      status: 'offen',
      text: 'Hm',
      at: '2026-12-01T10:00:00Z',
      joe: true,
      anker: { teil: 'querschnitt', ...(x != null ? { x } : {}) },
    });
    const { oeffne, doc } = await boot({ extra: { strasse: STRASSE(), kommentare: [k('k1', 0.4), k('k2')] } });
    await oeffne('st-1');
    expect(doc.querySelector('#pbPs-zeichnung .pb-km-zahl')!.textContent).toBe('💬 2');
    expect(doc.querySelector('.pb-seite-weitere')).toBeNull();
  });
  it('a page without the block shows its querschnitt comments under "Weitere Kommentare" with the place in words', async () => {
    const seite = seiteMit([{ baustein: 'kopf' }, { baustein: 'mehr' }]);
    const k = {
      id: 'k1',
      typ: 'kommentar',
      status: 'offen',
      text: 'Hm',
      at: '2026-12-01T10:00:00Z',
      joe: true,
      anker: { teil: 'querschnitt', x: 0.5 },
    };
    const { oeffne, doc } = await boot({ seite, extra: { kommentare: [k] } });
    await oeffne('st-1');
    expect(doc.querySelector('.pb-seite-weitere .pb-km-wo')!.textContent).toBe('Querschnitt (50 % von links)');
  });
});

describe('the block `imspiel`', () => {
  it('"Wo im Spiel": the sentence, one line per level with its sections', async () => {
    const { oeffne, doc } = await boot({ extra: { strasse: STRASSE(), felder: [WO] } });
    await oeffne('st-1');
    const s = doc.querySelector('#pbPs-imspiel') as HTMLElement;
    expect(s.querySelector('h2')!.textContent).toBe('Wo im Spiel');
    expect(s.querySelector('.pb-is-satz')!.textContent).toBe('Zieht sich durch die Stadt.');
    expect(texte(s.querySelectorAll('.pb-is-zeile'))).toEqual(['Level 3 · 120–480 m, 900–1010 m', 'Level 5 · 0 m']);
  });
  it('the metres are whole metres (the file has decimals); a section that is one point after rounding shows one number', async () => {
    const imSpiel = [
      { level: 'lv-01', von: 0.2, bis: 15.3 },
      { level: 'lv-01', von: 1619.7, bis: 1627.9 },
      { level: 'lv-02', von: 5.1, bis: 5.4 },
    ];
    const { oeffne, doc } = await boot({ extra: { strasse: STRASSE('autobahn', { imSpiel }) } });
    await oeffne('st-1');
    expect(texte(doc.querySelectorAll('#pbPs-imspiel .pb-is-zeile'))).toEqual([
      'Level 1 · 0–15 m, 1620–1628 m',
      'Level 2 · 5 m',
    ]);
  });
  it('a click on a level opens its page', async () => {
    const { oeffne, doc, app } = await boot({ extra: { strasse: STRASSE() } });
    await oeffne('st-1');
    const auf = vi.fn();
    app._boardPunktOeffnen = auf;
    knopf(doc.querySelector('#pbPs-imspiel'), 'Level 3')!.click();
    // C-2 (C3f): the page opens at the metre of the first stretch (`?m=`), so the jump works from here too.
    expect(auf).toHaveBeenCalledWith('lv-03', { m: expect.any(Number) });
  });
  it('without sections: only the sentence; without both: no section; levels without a milestone are counted in a note', async () => {
    const nur = await boot({ extra: { strasse: STRASSE('autobahn', { imSpiel: [] }), felder: [WO] } });
    await nur.oeffne('st-1');
    const s = nur.doc.querySelector('#pbPs-imspiel') as HTMLElement;
    expect(s.querySelector('.pb-is-satz')).not.toBeNull();
    expect(s.querySelector('.pb-is-zeile')).toBeNull();
    const nichts = await boot({ extra: { strasse: STRASSE('autobahn', { imSpiel: [] }) } });
    await nichts.oeffne('st-1');
    expect(nichts.doc.querySelector('#pbPs-imspiel')).toBeNull();
    const rest = await boot({ extra: { strasse: STRASSE('autobahn', { ohneLevel: 7 }) } });
    await rest.oeffne('st-1');
    expect(rest.doc.querySelector('#pbPs-imspiel .pb-note')!.textContent).toContain('7 Stellen');
  });
  it('the sentence of the field is text, never markup', async () => {
    const { oeffne, doc } = await boot({
      extra: { strasse: STRASSE(), felder: [{ ...WO, aktuell: { ...WO.aktuell, wert: '<b onclick=x>fett</b>' } }] },
    });
    await oeffne('st-1');
    expect(doc.querySelector('#pbPs-imspiel .pb-is-satz b')).toBeNull();
    expect(doc.querySelector('#pbPs-imspiel .pb-is-satz')!.textContent).toBe('<b onclick=x>fett</b>');
  });
});

describe('the head', () => {
  it('"Breite 18 m · 4 Spuren" when there is a profile, "1 Spur" in the singular, comma in decimals', async () => {
    const a = await boot({ extra: { strasse: STRASSE() } });
    await a.oeffne('st-1');
    expect(a.doc.querySelector('.pb-qs-kopf')!.textContent).toBe('Breite 18 m · 4 Spuren');
    const p = P('seitenstrasse');
    p.spuren = [p.spuren[0]];
    const b = await boot({ extra: { strasse: STRASSE('seitenstrasse', { profil: p }) } });
    await b.oeffne('st-1');
    expect(b.doc.querySelector('.pb-qs-kopf')!.textContent).toBe('Breite 9,6 m · 1 Spur');
  });
  it('no profile, no chip', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('st-1');
    expect(doc.querySelector('.pb-qs-kopf')).toBeNull();
  });
});

describe('tiles of a family (G2b + G2c)', () => {
  const familie = (over: Record<string, unknown> = {}) => ({
    ordner: { key: 'autobahnen', name: 'Autobahnen' },
    eltern: 'st-1',
    gemeinsam: 'Zwei Spuren je Richtung',
    mitglieder: [
      { key: 'st-1', titel: 'Autobahn', profil: P('autobahn'), breite: 18 },
      { key: 'st-2', titel: 'Tunnel', profil: P('autobahn_tunnel'), breite: 18, bild: { id: B1, name: 'Fahrt' } },
      { key: 'st-3', titel: 'Ast', profil: P('autobahn_ast'), breite: 8 },
      { key: 'st-4', titel: 'Wegweiser' },
    ],
    ...over,
  });
  it('the small drawing sits under the picture; a tile without a picture gets it big in the picture area; no profile, nothing', async () => {
    const { oeffne, doc } = await boot({ familie: familie() });
    await oeffne('st-1');
    const k = (key: string) => doc.querySelector(`.pb-fam-kachel[data-key="${key}"]`) as HTMLElement;
    expect(k('st-2').querySelector('.pb-fam-bildflaeche img')).not.toBeNull();
    expect(k('st-2').querySelector('.pb-fam-qs svg.mini')).not.toBeNull();
    expect(k('st-3').querySelector('.pb-fam-qsflaeche svg.mini')).not.toBeNull();
    expect(k('st-3').querySelector('img')).toBeNull();
    expect(k('st-4').querySelector('svg')).toBeNull();
    expect(k('st-4').querySelector('.pb-qs-chip')).toBeNull();
  });
  it('the chip: "18 m", and "8 m statt 18" for a member with another width than the parent type', async () => {
    const { oeffne, doc } = await boot({ familie: familie() });
    await oeffne('st-1');
    const chip = (key: string) => doc.querySelector(`.pb-fam-kachel[data-key="${key}"] .pb-qs-chip`)?.textContent;
    expect(chip('st-2')).toBe('18 m');
    expect(chip('st-3')).toBe('8 m statt 18');
  });
  it("on a sibling's page the chip compares with the parent too, and the parent's own tile says only its width", async () => {
    const { oeffne, doc } = await boot({ familie: familie() });
    await oeffne('st-3');
    const chip = (key: string) => doc.querySelector(`.pb-fam-kachel[data-key="${key}"] .pb-qs-chip`)?.textContent;
    expect(chip('st-1')).toBe('18 m');
    expect(chip('st-2')).toBe('18 m');
  });
  it('11,5 m statt 18: a decimal width with a comma', async () => {
    const f = familie();
    f.mitglieder[2] = { key: 'st-3', titel: 'Auffahrt', profil: P('auffahrt_abfahrt'), breite: 11.5 };
    const { oeffne, doc } = await boot({ familie: f });
    await oeffne('st-1');
    expect(doc.querySelector('.pb-fam-kachel[data-key="st-3"] .pb-qs-chip')!.textContent).toBe('11,5 m statt 18');
  });
  it('all small drawings of a raster share ONE scale', async () => {
    const { oeffne, doc } = await boot({ familie: familie() });
    await oeffne('st-1');
    const m = [...doc.querySelectorAll('.pb-fam-kachel svg')].map((s) => (s as SVGElement).dataset.massstab);
    expect(new Set(m).size).toBe(1);
  });
  it("the parent's page shows all cross-sections one under the other in the page's scale, each with its name", async () => {
    const { oeffne, doc } = await boot({ familie: familie(), extra: { strasse: STRASSE() } });
    await oeffne('st-1');
    const zeilen = [...doc.querySelectorAll('.pb-fam-vgl-zeile')] as HTMLElement[];
    expect(zeilen.map((z) => z.dataset.key)).toEqual(['st-1', 'st-2', 'st-3']);
    expect(texte(zeilen.map((z) => z.querySelector('.pb-fam-vgl-name')!))).toEqual(['Autobahn', 'Tunnel', 'Ast']);
    const seite = (doc.querySelector('#pbPs-zeichnung svg') as SVGElement).dataset.massstab;
    for (const z of zeilen) expect((z.querySelector('svg') as SVGElement).dataset.massstab).toBe(seite);
    // proportional: the narrow one is 8/18 of the wide one
    const w = (z: HTMLElement) => Number((z.querySelector('svg') as SVGElement).dataset.breite);
    expect(w(zeilen[2]) / w(zeilen[0])).toBeCloseTo(8 / 18, 5);
  });
  it("a sibling's page has no comparison; a family without any profile has none either", async () => {
    const a = await boot({ familie: familie() });
    await a.oeffne('st-2');
    expect(a.doc.querySelector('.pb-fam-vergleich')).toBeNull();
    const b = await boot({
      familie: familie({
        mitglieder: [
          { key: 'st-1', titel: 'Autobahn' },
          { key: 'st-2', titel: 'Tunnel' },
        ],
      }),
    });
    await b.oeffne('st-1');
    expect(b.doc.querySelector('.pb-fam-vergleich')).toBeNull();
    expect(b.doc.querySelector('.pb-qs-chip')).toBeNull();
  });
  it('the picture board of an area: tiles with a drawing and a chip, per family one scale', async () => {
    const tafel = {
      zahlen: { typen: 2, mitBild: 0, lookAbgenommen: 0 },
      familien: [
        {
          ordner: { key: 'autobahnen', name: 'Autobahnen' },
          eltern: 'st-1',
          mitglieder: [
            { key: 'st-1', titel: 'Autobahn', profil: P('autobahn'), breite: 18 },
            { key: 'st-3', titel: 'Ast', profil: P('autobahn_ast'), breite: 8 },
          ],
        },
      ],
      ohneOrdner: [],
    };
    const { app, doc, win } = await boot({ tafel });
    void win;
    app._boardPunktOeffnen = vi.fn();
    const n = app._board.baum.idx.byId.get('bereich:strassen');
    expect(n).toBeDefined();
    app._board.baum.sel = 'bereich:strassen';
    app._renderBoard();
    await new Promise((r) => setTimeout(r, 20));
    app._renderBoard();
    const tafelEl = doc.querySelector('.pb-tafel') as HTMLElement;
    expect(tafelEl).not.toBeNull();
    expect(texte(tafelEl.querySelectorAll('.pb-qs-chip'))).toEqual(['18 m', '8 m statt 18']);
    expect(new Set([...tafelEl.querySelectorAll('svg')].map((s) => (s as SVGElement).dataset.massstab)).size).toBe(1);
  });
});

describe('colours and contrast (both themes)', () => {
  const css = pub('board.css');
  const vars = (anfang: string) => {
    const i = css.indexOf(anfang);
    const block = css.slice(i, css.indexOf('}', i));
    return Object.fromEntries([...block.matchAll(/--pb-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
  };
  const dunkel = vars('--pb-paper: #11171d');
  const hell = vars('--pb-paper: #eef1f3');
  const lum = (h: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const kontrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  // [foreground variable, background variable, minimum]: text 4.5, shapes and lines 3 (WCAG 1.4.3, 1.4.11)
  const PAARE: [string, string, number, string][] = [
    ['ink', 'sheet', 4.5, 'labels'],
    ['ink-2', 'sheet', 4.5, 'hint labels'],
    ['ink', 'rule', 4.5, 'symbols in the lane'],
    ['ink-2', 'sheet', 3, 'outline of every band'],
    ['accent', 'rule', 3, 'crash barrier on the road'],
    ['accent', 'sheet', 3, 'crash barrier beside the road'],
    ['warn', 'sheet', 3, 'lamp and hard shoulder'],
    ['ok', 'sheet', 3, 'central reservation'],
    ['sleep', 'sheet', 3, 'pavement'],
  ];
  it.each([
    ['dark', dunkel],
    ['light', hell],
  ] as const)('%s: every pair holds its minimum', (_n, t) => {
    expect(Object.keys(t).length).toBeGreaterThan(8);
    for (const [fg, bg, min, was] of PAARE)
      expect(kontrast(t[fg], t[bg]), `${was}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(min);
  });
  it("the drawing uses only the board's variables, no colour of its own", () => {
    const teil = css.slice(css.indexOf('/* ── G2c: cross-section'));
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    expect(teil).not.toMatch(/rgba?\(/);
    expect(pub('board-querschnitt-ui.js')).not.toMatch(/#[0-9a-f]{6}\b|rgba?\(|fill=|stroke=/i);
  });
});
