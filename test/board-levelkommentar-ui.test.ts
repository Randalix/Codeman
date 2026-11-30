/**
 * @fileoverview Comments, change requests, hints, pins and undo on the level page (board-levelkommentar-ui.js, L1b):
 * snapping within 40 m and beside the route, click vs drag, pins open/done/taken back, the layer switch, the field
 * (Esc, send, refusal), the picture button and counter, "Rückgängig" (toast, entry, refusal), level before/after,
 * "← Baum", no innerHTML. jsdom has no layout: the map's rectangle is given by hand.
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
const zeiger = (doc: Document, el: Element, type: string, x: number, y: number) => {
  const e: any = new (doc.defaultView as any).MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
  e.pointerId = 1;
  e.pointerType = 'touch';
  el.dispatchEvent(e);
};
const tippe = (doc: Document, text: string) => {
  const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
  ta.value = text;
  ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
};

describe('click on the map: snapping and the field', () => {
  it('within 40 m the comment snaps to the route metre; the field names the place', async () => {
    const { doc, oeffne, posts, app } = await boot();
    await oeffne('lv-07');
    const { k, px, stage } = karteMitRect(doc);
    const r = k.route[20];
    const [x, y] = px(r[1], r[2]);
    klick(doc, stage, x, y);
    expect(doc.querySelector('.pb-km-neu .pb-km-ort')!.textContent).toBe(
      `Neuer Kommentar an der Strecke bei m ${Math.round(r[0])}`
    );
    expect((doc.querySelector('.pb-km-senden') as HTMLButtonElement).disabled).toBe(true);
    tippe(doc, 'Tunnel heller');
    (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
    await sleep(10);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('/api/board/projekt/neon/meilenstein/lv-07/kommentar');
    expect(posts[0].headers['X-Codeman-Board-Ui']).toBe('1');
    expect(posts[0].body).toEqual({
      text: 'Tunnel heller',
      typ: 'kommentar',
      anker: { teil: 'karte', m: Math.round(r[0]) },
    });
    expect(doc.querySelector('.pb-km-neu')).toBe(null);
    void app;
  });

  it('beside the route (over 40 m) it stays free: x/z, no m; the type choice "Änderung wünschen" is sent', async () => {
    const { doc, oeffne, posts } = await boot();
    await oeffne('lv-07');
    const { k, px, stage } = karteMitRect(doc);
    const r = k.route[20];
    const [x, y] = px(r[1] - 400, r[2]);
    klick(doc, stage, x, y);
    expect(doc.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Kommentar neben der Strecke');
    (doc.querySelectorAll('.pb-km-neu input[type=radio]')[1] as HTMLInputElement).checked = true;
    tippe(doc, 'Hier fehlt etwas');
    (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
    await sleep(10);
    expect(posts[0].body.typ).toBe('aenderung');
    expect(posts[0].body.anker.teil).toBe('karte');
    expect(posts[0].body.anker.m).toBeUndefined();
    expect(posts[0].body.anker.xz).toHaveLength(2);
  });

  it('a drag is no click; a click on a pin opens its card, not a new field', async () => {
    const { doc, oeffne } = await boot([K(1, {})]);
    await oeffne('lv-07');
    const { stage } = karteMitRect(doc);
    zeiger(doc, stage, 'pointerdown', 300, 300);
    zeiger(doc, stage, 'pointermove', 340, 330);
    zeiger(doc, stage, 'pointerup', 340, 330);
    klick(doc, stage, 340, 330);
    expect(doc.querySelector('.pb-km-pop')).toBe(null);
    // a tap without movement does open it
    zeiger(doc, stage, 'pointerdown', 300, 300);
    zeiger(doc, stage, 'pointerup', 300, 300);
    klick(doc, stage, 300, 300);
    expect(doc.querySelector('.pb-km-neu')).not.toBe(null);
    // a pin: its card replaces the field
    doc.querySelector('.pb-lk-pin')!.dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    expect(doc.querySelector('.pb-km-neu')).toBe(null);
    expect(doc.querySelector('.pb-km-karte .pb-km-satz')!.textContent).toBe('Text 1');
  });

  it('Esc and "Abbrechen" close the field; a server refusal keeps it open with the reason', async () => {
    const { doc, win, oeffne } = await boot([], () => ({ fehler: 'keine Levelkarte' }));
    await oeffne('lv-07');
    const { stage } = karteMitRect(doc);
    klick(doc, stage, 100, 100);
    doc.querySelector('.pb-km-pop')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(doc.querySelector('.pb-km-pop')).toBe(null);
    klick(doc, stage, 100, 100);
    (doc.querySelector('.pb-km-ab') as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-km-pop')).toBe(null);
    klick(doc, stage, 100, 100);
    tippe(doc, 'x');
    (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
    await sleep(10);
    expect(doc.querySelector('.pb-km-fehler')!.textContent).toBe('Nicht gespeichert: keine Levelkarte');
    expect(doc.querySelector('.pb-km-neu')).not.toBe(null);
  });

  it('the text field takes at most 500 characters', async () => {
    const { doc, oeffne } = await boot();
    await oeffne('lv-07');
    klick(doc, karteMitRect(doc).stage, 100, 100);
    expect((doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement).maxLength).toBe(500);
  });
});

describe('pins', () => {
  const alle = () => [
    K(1, {}),
    K(2, { typ: 'aenderung', anker: { teil: 'karte', m: 900 } }),
    K(3, {
      typ: 'hinweis',
      joe: false,
      autor: { session: 'x', name: 'gp-w1' },
      anker: { teil: 'karte', m: 300 },
      rueckgaengigBis: null,
    }),
    K(4, { status: 'erledigt', antwort: 'Tunnel ist heller', antwortVon: 'gp-w1', rueckgaengigBis: null }),
    K(5, { status: 'zurueckgezogen', rueckgaengigBis: null }),
    K(6, { anker: { teil: 'karte', xz: [100, 200] } }),
    K(7, { text: '<img src=x onerror="window.__xss=1">' }),
  ];

  it('open orange, change request ✎, hint blue i, done grey; a taken-back one has no pin', async () => {
    const { doc, oeffne, win } = await boot(alle());
    await oeffne('lv-07');
    const pins = [...doc.querySelectorAll('.pb-lk-pin')];
    expect(pins).toHaveLength(6);
    const by = (kid: string) => doc.querySelector(`.pb-lk-pin[data-kid="${U(100 + Number(kid))}"]`)!;
    expect(by('1').classList.contains('joe')).toBe(true);
    expect(by('1').textContent).toBe('📍');
    expect(by('2').classList.contains('aenderung')).toBe(true);
    expect(by('2').textContent).toBe('✎');
    expect(by('3').classList.contains('hinweis')).toBe(true);
    expect(by('3').textContent).toBe('i');
    expect(by('4').classList.contains('erledigt')).toBe(true);
    expect(doc.querySelector(`.pb-lk-pin[data-kid="${U(105)}"]`)).toBe(null);
    expect(doc.querySelector('.pb-lv img[onerror]')).toBe(null);
    expect(win.__xss).toBeUndefined();
  });

  it('the layer "Kommentare" is a switch and stays off across a redraw', async () => {
    const { doc, oeffne, win, app } = await boot(alle());
    await oeffne('lv-07');
    const cb = doc.querySelector('input[data-ebene="kommentare"]') as HTMLInputElement;
    expect(cb.checked).toBe(true);
    cb.checked = false;
    cb.dispatchEvent(new win.Event('change'));
    expect((doc.querySelector('g[data-ebene="kommentare"]') as any).style.display).toBe('none');
    app._renderBoard();
    expect((doc.querySelector('g[data-ebene="kommentare"]') as any).style.display).toBe('none');
    expect((doc.querySelector('input[data-ebene="kommentare"]') as HTMLInputElement).checked).toBe(false);
  });

  it('the layer switches of the map: comments beside the others, switching one off leaves the rest', async () => {
    const { doc, oeffne, win } = await boot(alle());
    await oeffne('lv-07');
    const namen = [...doc.querySelectorAll('.pb-lk-schalter')].map((x) => x.textContent);
    expect(namen[0]).toBe('Strecke');
    expect(namen).toContain('Kommentare');
    const cb = doc.querySelector('input[data-ebene="kommentare"]') as HTMLInputElement;
    cb.checked = false;
    cb.dispatchEvent(new win.Event('change'));
    for (const id of ['strecke', 'tunnel'])
      expect((doc.querySelector(`g[data-ebene="${id}"]`) as any).style.display).toBe('');
  });

  it('a card shows type, place, state, answer and time; the list under the map has the same entries', async () => {
    const { doc, oeffne } = await boot(alle());
    await oeffne('lv-07');
    doc
      .querySelector(`.pb-lk-pin[data-kid="${U(104)}"]`)!
      .dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    const card = doc.querySelector('.pb-km-karte')!;
    expect(card.textContent).toContain('Kommentar');
    expect(card.textContent).toContain('an der Strecke bei m 412');
    expect(card.textContent).toContain('erledigt');
    expect(card.textContent).toContain('Antwort von gp-w1: Tunnel ist heller');
    const liste = doc.querySelectorAll('.pb-km-liste .pb-km-eintrag');
    expect(liste).toHaveLength(6);
    expect(doc.querySelector('.pb-km-titel')!.textContent).toBe('Kommentare (5 offen)');
  });

  it('without comments there is no list and no placeholder', async () => {
    const { doc, oeffne } = await boot([]);
    await oeffne('lv-07');
    expect(doc.querySelector('.pb-km-liste')).toBe(null);
    expect(doc.querySelectorAll('.pb-lk-pin')).toHaveLength(0);
  });
});

describe('undo', () => {
  it('after saving: toast "Gespeichert · Rückgängig"; the button takes the entry back by its id', async () => {
    const { doc, oeffne, posts } = await boot();
    await oeffne('lv-07');
    klick(doc, karteMitRect(doc).stage, 100, 100);
    tippe(doc, 'x');
    (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
    await sleep(10);
    const t = doc.querySelector('.pb-km-toast')!;
    expect(t.textContent).toBe('Gespeichert · Rückgängig');
    (t.querySelector('button') as HTMLButtonElement).click();
    await sleep(10);
    expect(posts[1].url).toBe(`/api/board/projekt/neon/meilenstein/lv-07/kommentar/${U(900)}/zurueck`);
    expect(doc.querySelector('.pb-km-toast')).toBe(null);
  });

  it('a refusal shows the reason and keeps the toast', async () => {
    const { doc, oeffne, app } = await boot([], (u) =>
      u.endsWith('/zurueck') ? { fehler: 'schon bearbeitet, bitte neu schreiben' } : {}
    );
    await oeffne('lv-07');
    klick(doc, karteMitRect(doc).stage, 100, 100);
    tippe(doc, 'x');
    (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
    await sleep(10);
    (doc.querySelector('.pb-km-toast button') as HTMLButtonElement).click();
    await sleep(10);
    expect(app._boardToast).toHaveBeenCalledWith('Nicht zurückgenommen: schon bearbeitet, bitte neu schreiben');
    expect(doc.querySelector('.pb-km-toast')).not.toBe(null);
  });

  it('at the entry: live while allowed, grey "schon bearbeitet, bitte neu schreiben" otherwise; none for hints', async () => {
    const { doc, oeffne, posts } = await boot([
      K(1, {}),
      K(2, { status: 'gesehen', rueckgaengigBis: null }),
      K(3, { typ: 'hinweis', joe: false, autor: { session: 'x', name: 'gp' }, rueckgaengigBis: null }),
    ]);
    await oeffne('lv-07');
    const e = (n: number) => doc.querySelector(`.pb-km-liste [data-kid="${U(100 + n)}"]`)!;
    const b1 = e(1).querySelector('button') as HTMLButtonElement;
    expect(b1.disabled).toBe(false);
    expect(b1.textContent).toBe('Rückgängig');
    const b2 = e(2).querySelector('button') as HTMLButtonElement;
    expect(b2.disabled).toBe(true);
    expect(b2.textContent).toBe('schon bearbeitet, bitte neu schreiben');
    expect(e(3).querySelector('button')).toBe(null);
    b1.click();
    await sleep(10);
    expect(posts[0].url).toContain(`/kommentar/${U(101)}/zurueck`);
  });
});

describe('pictures', () => {
  it('each picture has a "Kommentar" button; the field sends the picture id; a counter shows its comments', async () => {
    const { doc, oeffne, posts } = await boot([K(1, { anker: { teil: 'bild', bild: U(2), m: 900 } })]);
    await oeffne('lv-07');
    const figs = [...doc.querySelectorAll('.pb-lv-bild')];
    expect(figs.map((f) => f.querySelector('.pb-lv-komm')?.textContent)).toEqual(['Kommentar', 'Kommentar']);
    expect(figs[0].querySelector('.pb-km-zahl')).toBe(null);
    expect(figs[1].querySelector('.pb-km-zahl')!.textContent).toBe('💬 1');
    (figs[0].querySelector('.pb-lv-komm') as HTMLButtonElement).click();
    expect(figs[0].querySelector('.pb-km-ort')!.textContent).toBe('Neuer Kommentar zu Bild 1 (m 255)');
    tippe(doc, 'Zu dunkel');
    (doc.querySelector('.pb-km-senden') as HTMLButtonElement).click();
    await sleep(10);
    expect(posts[0].body).toEqual({ text: 'Zu dunkel', typ: 'kommentar', anker: { teil: 'bild', bild: U(1) } });
    (figs[1].querySelector('.pb-km-zahl') as HTMLButtonElement).click();
    expect(figs[1].querySelector('.pb-km-karte .pb-km-wo')!.textContent).toBe('Bild 2 (m 900)');
  });

  it('the big view offers the same button', async () => {
    const { doc, oeffne, app } = await boot();
    await oeffne('lv-07');
    (doc.querySelector('.pb-lv-medium') as HTMLElement).click();
    const b = doc.querySelector('.pb-lightbox-akt button') as HTMLButtonElement;
    expect(b.textContent).toBe('Kommentar');
    b.click();
    expect(doc.querySelector('.pb-lightbox')).toBe(null);
    expect(doc.querySelector('.pb-lv-bild .pb-km-neu')).not.toBe(null);
    void app;
  });
});

describe('head and thin cases', () => {
  it('level before / after by number, greyed at the ends', async () => {
    const { doc, oeffne } = await boot();
    await oeffne('lv-07');
    const [zu, , vor] = [...doc.querySelectorAll('.pb-ps-nachbarn button, .pb-ps-nachbarn span')] as HTMLElement[];
    expect((zu as HTMLButtonElement).disabled).toBe(true);
    expect((vor as HTMLButtonElement).disabled).toBe(false);
    expect(vor.title).toBe('Level 11');
    vor.click();
    await sleep(20);
    expect(doc.querySelector('.pb-ps-titel')!.textContent).toBe('Level 11');
    const nav = [...doc.querySelectorAll('.pb-lv-nav')] as HTMLButtonElement[];
    expect(nav.map((b) => b.disabled)).toEqual([false, false]);
    expect(nav[0].title).toBe('Level 7');
    await sleep(1);
    (doc.querySelectorAll('.pb-lv-nav')[1] as HTMLButtonElement).click();
    await sleep(20);
    expect([...doc.querySelectorAll('.pb-lv-nav')].map((b) => (b as HTMLButtonElement).disabled)).toEqual([
      false,
      true,
    ]);
  });

  it('"← Baum" goes back to the tree with this point selected', async () => {
    const { doc, oeffne, app } = await boot();
    await oeffne('lv-07');
    (doc.querySelector('.pb-ps-zurueck') as HTMLButtonElement).click();
    expect(app._board.baum.seite).toBe(null);
    expect(app._board.baum.sel).toBe('punkt:lv-07');
  });

  it('a missing map says so and who delivers it; no comment pins without a map', async () => {
    const { doc, oeffne } = await boot();
    await oeffne('lv-11');
    expect(doc.querySelector('.pb-lv-keine')!.textContent).toBe('Karte fehlt (L11)');
    expect(doc.querySelector('.pb-lv-nachreichen')!.textContent).toBe('Die Welt-Leitung liefert sie nach.');
    expect(doc.querySelector('.pb-lk')).toBe(null);
  });

  it('the module never uses innerHTML', () => {
    expect(read('board-levelkommentar-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
  });
});
