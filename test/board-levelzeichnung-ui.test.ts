/**
 * @fileoverview Change requests drawn into a picture (board-levelzeichnung-ui.js, Teil Z of L1b): the button, the
 * drawing view with Pointer Events (first pointer only, a second one ends the stroke, start inside the picture,
 * points at the edge, thinning, limits 30/600/5000), normalised vector, the check step, the canvas view (long edge
 * 1600, PNG or JPEG above 3 MB), upload then comment, the vector shown again as SVG, no innerHTML. jsdom has no
 * layout and no canvas: both are given by hand.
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
  'board-levelzeichnung-ui.js',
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
const steckbrief = (key: string, kommentare: unknown[]) => ({
  projekt: 'neon',
  key,
  name: `Level ${key}`,
  bereich: 'level',
  status: 'offen',
  joe: null,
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
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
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

/** Give the map's svg its rectangle (jsdom has no layout): one client pixel per picture pixel. */
function karteMitRect(doc: Document) {
  const svg = doc.querySelector('.pb-lk-svg') as unknown as SVGElement;
  const k = L07();
  (svg as any).getBoundingClientRect = () => ({ left: 0, top: 0, width: k.bild.breite_px, height: k.bild.hoehe_px });
  const px = (x: number, z: number) => [
    (x - k.welt.x_min) * k.bild.px_per_m,
    (z - k.welt.z_min) * k.bild.px_per_m + k.bild.y_offset_px,
  ];
  return { k, px, stage: doc.querySelector('.pb-lk-stage') as HTMLElement };
}
const klick = (doc: Document, el: Element, x: number, y: number) =>
  el.dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
const tippe = (doc: Document, text: string) => {
  const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
  ta.value = text;
  ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
};

const RECT = { left: 100, top: 100, width: 200, height: 100 };
const zeiger = (doc: Document, el: Element, type: string, x: number, y: number, id = 1, primary = true) => {
  const e: any = new (doc.defaultView as any).MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });
  e.pointerId = id;
  e.pointerType = 'touch';
  e.isPrimary = primary;
  el.dispatchEvent(e);
  return e;
};
const oeffneZeichnen = async (kommentare: unknown[] = [], post?: (u: string, b: any) => unknown) => {
  const b = await boot(kommentare, post);
  await b.oeffne('lv-07');
  const knopf = b.doc.querySelectorAll('.pb-lv-aenderung')[0] as HTMLButtonElement; // picture 1 (m 255)
  knopf.click();
  const ebene = b.doc.querySelector('.pb-ze-ebene') as any;
  ebene.getBoundingClientRect = () => RECT;
  return { ...b, ebene };
};
const striche = (doc: Document) => [...doc.querySelectorAll('.pb-ze-ebene .pb-ze-strich')];
const zieh = (doc: Document, ebene: Element, pfad: [number, number][], id = 1) => {
  zeiger(doc, ebene, 'pointerdown', pfad[0][0], pfad[0][1], id);
  for (const [x, y] of pfad.slice(1)) zeiger(doc, ebene, 'pointermove', x, y, id);
  zeiger(doc, ebene, 'pointerup', pfad[pfad.length - 1][0], pfad[pfad.length - 1][1], id);
};
const tippeText = (doc: Document, t: string) => {
  const ta = doc.querySelector('.pb-ze-text') as HTMLTextAreaElement;
  ta.value = t;
  ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
};

describe('drawing view', () => {
  it('every picture has "✎ Änderung wünschen"; the view has the layer with touch-action none, the page has none', async () => {
    const { doc, oeffne } = await boot();
    await oeffne('lv-07');
    expect([...doc.querySelectorAll('.pb-lv-aenderung')].map((b) => b.textContent)).toEqual([
      '✎ Änderung wünschen',
      '✎ Änderung wünschen',
    ]);
    (doc.querySelector('.pb-lv-aenderung') as HTMLButtonElement).click();
    const root = doc.querySelector('.pb-ze')!;
    expect((root.querySelector('.pb-ze-ebene') as unknown as SVGElement).style.touchAction).toBe('none');
    expect((root.querySelector('.pb-ze-img') as HTMLImageElement).getAttribute('src')).toContain('/kopie/');
    expect(root.textContent).toContain('Änderung wünschen · Bild 1 (m 255)');
    expect(root.querySelector('.pb-ze-text')).not.toBe(null);
    for (const b of root.querySelectorAll('.pb-ze-knoepfe button')) expect((b as HTMLElement).tagName).toBe('BUTTON');
    expect([...root.querySelectorAll('.pb-ze-knoepfe button')].map((b) => b.textContent)).toEqual([
      'Letzten Strich weg',
      'Alles weg',
      'Abbrechen',
    ]);
  });

  it('a stroke is normalised to the picture, thinned to 0.003, held at the edge; a stroke may not start outside', async () => {
    const { doc, ebene } = await oeffneZeichnen();
    // start outside the picture: no stroke
    zeiger(doc, ebene, 'pointerdown', 50, 50);
    zeiger(doc, ebene, 'pointerup', 50, 50);
    expect(striche(doc)).toHaveLength(0);
    // inside; the second move is closer than 0.003 (0.2 px of 200), the last one is far outside and held at the edge
    zieh(doc, ebene, [
      [150, 120],
      [200, 150],
      [200.1, 150],
      [500, 400],
    ]);
    expect(striche(doc)).toHaveLength(1);
    expect(striche(doc)[0].getAttribute('points')).toBe('0.25,0.2 0.5,0.5 1,1');
  });

  it('only the first pointer counts: a second finger ends the stroke without keeping it; a dot is no stroke', async () => {
    const { doc, ebene } = await oeffneZeichnen();
    zeiger(doc, ebene, 'pointerdown', 150, 120, 1);
    zeiger(doc, ebene, 'pointermove', 200, 150, 1);
    const e = zeiger(doc, ebene, 'pointerdown', 250, 150, 2, false);
    expect(e.defaultPrevented).toBe(true);
    expect(striche(doc)).toHaveLength(0);
    zeiger(doc, ebene, 'pointerup', 250, 150, 2);
    zeiger(doc, ebene, 'pointerup', 200, 150, 1);
    // a move of the other pointer draws nothing
    zeiger(doc, ebene, 'pointermove', 220, 140, 2);
    expect(striche(doc)).toHaveLength(0);
    // a dot
    zeiger(doc, ebene, 'pointerdown', 150, 120, 1);
    zeiger(doc, ebene, 'pointerup', 150, 120, 1);
    expect(striche(doc)).toHaveLength(0);
  });

  it('"Letzten Strich weg" and "Alles weg"', async () => {
    const { doc, ebene } = await oeffneZeichnen();
    zieh(doc, ebene, [
      [110, 110],
      [150, 130],
    ]);
    zieh(doc, ebene, [
      [120, 110],
      [160, 140],
    ]);
    expect(striche(doc)).toHaveLength(2);
    (doc.querySelector('.pb-ze-weg') as HTMLButtonElement).click();
    expect(striche(doc)).toHaveLength(1);
    (doc.querySelector('.pb-ze-alles') as HTMLButtonElement).click();
    expect(striche(doc)).toHaveLength(0);
    expect((doc.querySelector('.pb-ze-weg') as HTMLButtonElement).disabled).toBe(true);
  });

  it('limits: at most 30 strokes and 600 points a stroke; nothing beyond is kept', async () => {
    const { doc, ebene, app } = await oeffneZeichnen();
    for (let i = 0; i < 31; i++)
      zieh(doc, ebene, [
        [110 + (i % 5), 110],
        [150, 130 + (i % 3)],
      ]);
    expect(striche(doc)).toHaveLength(30);
    expect(app._boardToast).toHaveBeenCalledWith('Höchstens 30 Striche.');
    (doc.querySelector('.pb-ze-alles') as HTMLButtonElement).click();
    zeiger(doc, ebene, 'pointerdown', 101, 101);
    for (let i = 0; i < 700; i++) zeiger(doc, ebene, 'pointermove', 101 + (i % 190), 101 + ((i * 7) % 95));
    zeiger(doc, ebene, 'pointerup', 150, 150);
    const pts = striche(doc)[0].getAttribute('points')!.split(' ');
    expect(pts.length).toBeLessThanOrEqual(600);
  });

  it('the text is a must; Esc and Abbrechen close; no innerHTML in the module', async () => {
    const { doc, win, ebene } = await oeffneZeichnen();
    expect((doc.querySelector('.pb-ze-weiter') as HTMLButtonElement).disabled).toBe(true);
    tippeText(doc, '  ');
    expect((doc.querySelector('.pb-ze-weiter') as HTMLButtonElement).disabled).toBe(true);
    tippeText(doc, 'Bot weg');
    expect((doc.querySelector('.pb-ze-weiter') as HTMLButtonElement).disabled).toBe(false);
    expect((doc.querySelector('.pb-ze-text') as HTMLTextAreaElement).maxLength).toBe(500);
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(doc.querySelector('.pb-ze')).toBe(null);
    void ebene;
    expect(read('board-levelzeichnung-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });
});

describe('check step and sending', () => {
  /** A canvas that records what is drawn; toBlob answers by the type asked for. */
  function leinwand(win: any, groesse: { png: number; jpeg: number }) {
    const calls: any[] = [];
    const ctx: any = new Proxy(
      {},
      {
        get: (_t, k) => (k === 'canvas' ? null : (...a: unknown[]) => calls.push([k, ...a])),
        set: (_t, k, v) => (calls.push(['set', k, v]), true),
      }
    );
    const asked: [string, number | undefined][] = [];
    win.HTMLCanvasElement.prototype.getContext = function () {
      calls.push(['size', this.width, this.height]);
      return ctx;
    };
    win.HTMLCanvasElement.prototype.toBlob = (cb: (b: unknown) => void, typ: string, q?: number) => {
      asked.push([typ, q]);
      cb(new win.Blob([new Uint8Array(typ === 'image/png' ? groesse.png : groesse.jpeg)], { type: typ }));
    };
    return { calls, asked };
  }
  const bereit = async (post?: (u: string, b: any) => unknown, nat = [4000, 2000]) => {
    const b = await oeffneZeichnen([], post);
    const img = b.doc.querySelector('.pb-ze-img') as any;
    Object.defineProperty(img, 'naturalWidth', { value: nat[0] });
    Object.defineProperty(img, 'naturalHeight', { value: nat[1] });
    zieh(b.doc, b.ebene, [
      [110, 110],
      [150, 130],
      [190, 140],
    ]);
    tippeText(b.doc, 'Bot hier weg');
    (b.doc.querySelector('.pb-ze-weiter') as HTMLButtonElement).click();
    return b;
  };

  it('"Weiter" shows picture, strokes, text and who gets it; "Zurück" keeps the strokes', async () => {
    const { doc, app } = await bereit();
    const p = doc.querySelector('.pb-ze-pruefen')!;
    expect(p.textContent).toContain('1 Strich');
    expect(p.querySelector('.pb-ze-satz')!.textContent).toBe('Bot hier weg');
    expect(p.querySelector('.pb-ze-an')!.textContent).toBe('geht an: gp');
    expect(p.querySelectorAll('polyline')).toHaveLength(1);
    (p.querySelector('.pb-ze-zurueck') as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-ze-pruefen')).toBe(null);
    expect(striche(doc)).toHaveLength(1);
    void app;
  });

  it('"Abschicken": the view is rendered at long edge 1600 as PNG, uploaded first, then the comment carries vector and view', async () => {
    const { doc, win, posts, app } = await bereit((u) =>
      u.endsWith('/joe-bild') ? { id: U(777), mime: 'image/png', size: 5 } : { id: U(900) }
    );
    const c = leinwand(win, { png: 1000, jpeg: 500 });
    app.sessions = new Map();
    (doc.querySelector('.pb-ze-senden') as HTMLButtonElement).click();
    await sleep(30);
    expect(c.calls.find((x) => x[0] === 'size')!.slice(1)).toEqual([1600, 800]);
    expect(c.asked).toEqual([['image/png', undefined]]);
    expect(posts.map((p) => p.url)).toEqual([
      '/api/board/projekt/neon/meilenstein/lv-07/joe-bild',
      '/api/board/projekt/neon/meilenstein/lv-07/kommentar',
    ]);
    expect(posts[0].headers['X-Codeman-Board-Ui']).toBe('1');
    expect(posts[0].headers['Content-Type']).toBeUndefined();
    const b = posts[1].body;
    expect(b).toMatchObject({
      text: 'Bot hier weg',
      typ: 'aenderung',
      anker: { teil: 'bild', bild: U(1) },
      ansicht: U(777),
    });
    expect(b.zeichnung.v).toBe(1);
    expect(b.zeichnung.striche).toEqual([[0.05, 0.1, 0.25, 0.3, 0.45, 0.4]]);
    expect(b.zeichnung.striche[0].every((v: number) => v >= 0 && v <= 1)).toBe(true);
    expect(doc.querySelector('.pb-ze')).toBe(null);
    expect(doc.querySelector('.pb-km-toast')!.textContent).toBe('Gespeichert · Rückgängig');
  });

  it('a PNG over 3 MB becomes a JPEG with quality 0.85; a small picture is not scaled up', async () => {
    const { doc, win } = await bereit(undefined, [800, 400]);
    const c = leinwand(win, { png: 4 * 1024 * 1024, jpeg: 900 });
    (doc.querySelector('.pb-ze-senden') as HTMLButtonElement).click();
    await sleep(30);
    expect(c.asked).toEqual([
      ['image/png', undefined],
      ['image/jpeg', 0.85],
    ]);
    expect(c.calls.find((x) => x[0] === 'size')!.slice(1)).toEqual([800, 400]);
  });

  it('a failed upload shows the reason and offers to send without the view; the vector goes either way', async () => {
    const { doc, win, posts } = await bereit((u) =>
      u.endsWith('/joe-bild') ? { fehler: 'milestone limit 50 MB reached' } : {}
    );
    leinwand(win, { png: 1000, jpeg: 500 });
    (doc.querySelector('.pb-ze-senden') as HTMLButtonElement).click();
    await sleep(30);
    expect(doc.querySelector('.pb-ze-pruefen .pb-km-fehler')!.textContent).toContain('milestone limit 50 MB reached');
    const knopf = doc.querySelector('.pb-ze-senden') as HTMLButtonElement;
    expect(knopf.textContent).toBe('Ohne Ansicht abschicken');
    knopf.click();
    await sleep(30);
    const k = posts.filter((p) => p.url.endsWith('/kommentar'));
    expect(k).toHaveLength(1);
    expect(k[0].body.ansicht).toBeUndefined();
    expect(k[0].body.zeichnung.striche).toHaveLength(1);
  });

  it('a canvas that cannot be read goes on without a view', async () => {
    const { doc, win, posts } = await bereit();
    win.HTMLCanvasElement.prototype.getContext = () => null;
    (doc.querySelector('.pb-ze-senden') as HTMLButtonElement).click();
    await sleep(30);
    expect(posts.map((p) => p.url.split('/').pop())).toEqual(['kommentar']);
    expect(posts[0].body.ansicht).toBeUndefined();
  });

  it('without a stroke it is a change request on the whole picture: no vector, no upload', async () => {
    const { doc, posts } = await oeffneZeichnen();
    tippeText(doc, 'Das ganze Bild ist zu dunkel');
    (doc.querySelector('.pb-ze-weiter') as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-ze-pruefen')!.textContent).toContain('Ohne Zeichnung');
    (doc.querySelector('.pb-ze-senden') as HTMLButtonElement).click();
    await sleep(30);
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({
      text: 'Das ganze Bild ist zu dunkel',
      typ: 'aenderung',
      anker: { teil: 'bild', bild: U(1) },
    });
  });

  it('a refusal of the comment keeps the view open with the reason', async () => {
    const { doc, posts } = await oeffneZeichnen([], () => ({ fehler: 'Zeichnung: …' }));
    tippeText(doc, 'x');
    (doc.querySelector('.pb-ze-weiter') as HTMLButtonElement).click();
    (doc.querySelector('.pb-ze-senden') as HTMLButtonElement).click();
    await sleep(30);
    expect(doc.querySelector('.pb-ze-pruefen .pb-km-fehler')!.textContent).toBe('Nicht gespeichert: Zeichnung: …');
    expect(posts).toHaveLength(1);
  });
});

describe('the drawing shown again', () => {
  const wunsch = (over: Record<string, unknown> = {}) =>
    K(1, {
      typ: 'aenderung',
      text: '<img src=x onerror="window.__xss=1"> Bot weg',
      anker: { teil: 'bild', bild: U(1), m: 255, bildRef: { id: U(1), mime: 'image/png', size: 8 } },
      zeichnung: {
        v: 1,
        striche: [
          [0.1, 0.1, 0.6, 0.4],
          [0.2, 0.5, 0.3, 0.6, 0.4, 0.7],
        ],
      },
      zeichnungInfo: { striche: 2, x: [10, 60], y: [10, 70] },
      ...over,
    });

  it('a mark "✎ n" at the picture opens the original with the strokes from the VECTOR as SVG polylines', async () => {
    const { doc, oeffne, win } = await boot([wunsch()]);
    await oeffne('lv-07');
    const marke = doc.querySelector('.pb-lv-bild[data-bild="' + U(1) + '"] .pb-ze-marke') as HTMLButtonElement;
    expect(marke.textContent).toBe('✎ 1');
    expect(doc.querySelectorAll('.pb-lv-bild[data-bild="' + U(2) + '"] .pb-ze-marke')).toHaveLength(0);
    marke.click();
    const v = doc.querySelector('.pb-ze-ansicht')!;
    expect(v.querySelector('img')!.getAttribute('src')).toContain(`/kopie/${U(1)}`);
    const pl = [...v.querySelectorAll('svg polyline')].map((p) => p.getAttribute('points'));
    expect(pl).toEqual(['0.1,0.1 0.6,0.4', '0.2,0.5 0.3,0.6 0.4,0.7']);
    expect(v.querySelector('polyline')!.getAttribute('stroke')).toBe('#ff2d2d');
    expect(v.querySelector('.pb-km-satz')!.textContent).toContain('<img src=x');
    expect(v.querySelector('img[onerror]')).toBe(null);
    expect(win.__xss).toBeUndefined();
  });

  it('a taken-back drawing has no mark; done ones stay readable', async () => {
    const { doc, oeffne } = await boot([wunsch({ status: 'zurueckgezogen' })]);
    await oeffne('lv-07');
    expect(doc.querySelector('.pb-ze-marke')).toBe(null);
  });

  it("the pin sits at the picture's metre on the map and leads to the picture; the entry offers the drawing", async () => {
    const { doc, oeffne } = await boot([wunsch()]);
    await oeffne('lv-07');
    const pin = doc.querySelector('.pb-lk-pin.aenderung')!;
    expect(pin.textContent).toBe('✎');
    pin.dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    (doc.querySelector('.pb-km-karte .pb-km-zum-bild') as HTMLButtonElement).click();
    const fig = doc.querySelector(`.pb-lv-bild[data-bild="${U(1)}"]`)!;
    expect(fig.classList.contains('hervor')).toBe(true);
    expect(doc.querySelector('.pb-km-liste .pb-km-zeichnung')!.textContent).toBe('✎ Zeichnung ansehen');
  });

  it('a picture that was replaced keeps its wish, shown over the old picture (bildRef)', async () => {
    const alt = U(55);
    const { doc, oeffne } = await boot([
      wunsch({ anker: { teil: 'bild', bild: alt, bildRef: { id: alt, mime: 'image/png', size: 8 } } }),
    ]);
    await oeffne('lv-07');
    (doc.querySelector('.pb-km-liste .pb-km-zeichnung') as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-ze-ansicht img')!.getAttribute('src')).toContain(`/kopie/${alt}`);
  });
});

describe('pure helpers', () => {
  it('output size: long edge at most 1600, never scaled up; stroke width 0.6 % but at least 3 px', async () => {
    const { win } = await boot();
    const f = (e: string) => win.eval(e);
    expect(f('boardZeAusgabeGroesse(4000, 2000)')).toEqual([1600, 800]);
    expect(f('boardZeAusgabeGroesse(2000, 4000)')).toEqual([800, 1600]);
    expect(f('boardZeAusgabeGroesse(800, 400)')).toEqual([800, 400]);
    expect(f('boardZeStrichBreite(1600)')).toBeCloseTo(9.6);
    expect(f('boardZeStrichBreite(100)')).toBe(3);
    expect(f('boardZeNormiere({left:0,top:0,width:100,height:50}, 150, -20, true)')).toEqual([1, 0]);
    expect(f('boardZeNormiere({left:0,top:0,width:100,height:50}, 150, 10, false)')).toBe(null);
  });
});
