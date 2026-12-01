/**
 * @fileoverview Families and the picture board in the browser (G2b, board-familie-ui.js and its hooks): the block `familie` on
 * the parent type's page and on a sibling's page, a tile (picture or none, title, sentence, look pill, a click opens the type),
 * the buttons at a tile's picture write to the MEMBER's point, the warning and "+ n weitere im Baum", the area's picture
 * board on top of its pane (the old pane stays below), no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { steckbriefUeberApi } from './board-steckbrief-api.js';
import { SEITE_BAUSTEINE, seiteOf } from '../src/board/board-seite.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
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
  'board-familie-ui.js',
];
const B1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const B2 = 'bbbbbbbb-2222-4222-8222-222222222222';
// as the server sends it: checked by seiteOf, with the section ids
const SEITE = seiteOf([{ baustein: 'kopf' }, { baustein: 'bilder' }, { baustein: 'familie' }], []).seite;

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
const profil = (key: string, familie: unknown) => ({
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
  win.eval(
    `class CodemanApp {}\n${FILES.map(pub).join('\n')}\nwindow.__App = CodemanApp; window.__Bau = BOARD_BAUSTEINE;`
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
    if (ms) return profil(decodeURIComponent(ms[1]), opt.familie === undefined ? FAMILIE() : opt.familie);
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
const sec = (doc: Document) => doc.querySelector('#pbPs-familie') as HTMLElement | null;

describe("the block `familie` on the parent type's page", () => {
  it('"Familie <Ordner>", the common rules one entry per line, the other members as tiles', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('st-1');
    const s = sec(doc)!;
    expect(s.querySelector('h2')!.textContent).toContain('Familie Autobahnen');
    expect(s.querySelector('.pb-fam-h')!.textContent).toBe('Was alle gemeinsam haben');
    expect(texte(s.querySelectorAll('.pb-fam-regeltext'))).toEqual(['Zwei Spuren je Richtung', 'Mittige Leitplanke']);
    expect(texte(s.querySelectorAll('.pb-fam-kachel .pb-fam-titel'))).toEqual(['Tunnel', 'Brücke']);
  });
  it("each rule line has the comment buttons of a feature; a comment goes to this page's point as merkmal gemeinsam", async () => {
    const { oeffne, doc, posts } = await boot();
    await oeffne('st-1');
    const zeile = doc.querySelector('.pb-fam-regel') as HTMLElement;
    expect(texte(zeile.querySelectorAll('button'))).toEqual(['Kommentar', 'Änderung wünschen']);
    knopf(zeile, 'Kommentar')!.click();
    const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
    ta.value = 'Stimmt das so?';
    ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
    (doc.querySelector('.pb-km-neu .pb-km-senden') as HTMLElement).click();
    await sleep(10);
    expect(posts[0].url).toContain('/api/board/projekt/neon/meilenstein/st-1/kommentar');
    expect(posts[0].body.anker).toEqual({ teil: 'merkmal', ref: 'gemeinsam' });
  });
  it('a family without a parent type: tiles only, no rules heading, no link', async () => {
    const { oeffne, doc } = await boot({ familie: FAMILIE({ eltern: null, gemeinsam: null }) });
    await oeffne('st-1');
    const s = sec(doc)!;
    expect(s.querySelector('.pb-fam-gemeinsam')).toBeNull();
    expect(s.querySelector('.pb-fam-eltern')).toBeNull();
    expect(s.querySelectorAll('.pb-fam-kachel')).toHaveLength(2);
  });
  it('a page without `familie` in the profile answer: no block', async () => {
    const { oeffne, doc } = await boot({ familie: null });
    await oeffne('st-1');
    expect(sec(doc)).toBeNull();
  });
});

describe("the block on a sibling's page", () => {
  it('the link to the parent type, the siblings as tiles without itself', async () => {
    const { oeffne, doc, app } = await boot();
    await oeffne('st-2');
    const s = sec(doc)!;
    expect(s.querySelector('.pb-fam-gemeinsam')).toBeNull();
    expect(s.querySelector('.pb-fam-eltern')!.textContent).toBe('Die gemeinsamen Regeln stehen bei Autobahn');
    expect(texte(s.querySelectorAll('.pb-fam-kachel .pb-fam-titel'))).toEqual(['Autobahn', 'Brücke']);
    const spy = vi.spyOn(app, '_boardPunktOeffnen').mockImplementation(() => {});
    (s.querySelector('.pb-fam-eltern-link') as HTMLElement).click();
    expect(spy).toHaveBeenCalledWith('st-1');
  });
  it('alone in its family: a plain line, no tiles, no placeholder pictures', async () => {
    const { oeffne, doc } = await boot({
      familie: FAMILIE({ mitglieder: [M('st-2', 'Tunnel')], eltern: null, gemeinsam: null }),
    });
    await oeffne('st-2');
    const s = sec(doc)!;
    expect(s.querySelectorAll('.pb-fam-kachel')).toHaveLength(0);
    expect(s.textContent).toContain('Keine weiteren Typen in dieser Familie.');
  });
});

describe('a tile', () => {
  it('without a picture: title, sentence, look pill, no picture area, no placeholder', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('st-1');
    const kachel = doc.querySelector('.pb-fam-kachel[data-key="st-3"]') as HTMLElement;
    expect(kachel.querySelector('.pb-fam-bildflaeche')).toBeNull();
    expect(kachel.querySelector('img')).toBeNull();
    expect(kachel.dataset.bild).toBeUndefined();
    expect(kachel.querySelector('.pb-fam-satz')!.textContent).toBe('Über den Fluss');
    expect(kachel.querySelector('.pb-seite-akt')).toBeNull();
    expect(kachel.querySelector('.pb-look-pille')).toBeNull();
  });
  it("with a picture: a fixed-shape area, a lazy <img> of the MEMBER's own copy, the two buttons, the look pill", async () => {
    const { oeffne, doc } = await boot();
    await oeffne('st-1');
    const kachel = doc.querySelector('.pb-fam-kachel[data-key="st-2"]') as HTMLElement;
    const img = kachel.querySelector('.pb-fam-bildflaeche img') as HTMLImageElement;
    expect(img.loading).toBe('lazy');
    expect(img.getAttribute('src')).toBe(`/api/board/projekt/neon/meilenstein/st-2/kopie/${B1}`);
    expect(kachel.dataset.bild).toBe(B1);
    expect(texte(kachel.querySelectorAll('.pb-seite-akt button'))).toEqual(['Kommentar', '✎ Änderung wünschen']);
    expect(kachel.querySelector('.pb-look-pille')!.textContent).toBe('Look: Kandidat');
  });
  it('a click on the tile opens the type; a click on a button of its own does not', async () => {
    const { oeffne, doc, app } = await boot();
    await oeffne('st-1');
    const spy = vi.spyOn(app, '_boardPunktOeffnen').mockImplementation(() => {});
    const kachel = doc.querySelector('.pb-fam-kachel[data-key="st-2"]') as HTMLElement;
    kachel
      .querySelector('.pb-fam-bildflaeche')!
      .dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true }));
    expect(spy).toHaveBeenCalledWith('st-2');
    spy.mockClear();
    knopf(kachel, 'Kommentar')!.click();
    expect(spy).not.toHaveBeenCalled();
    expect(doc.querySelector('.pb-km-neu')).toBeTruthy();
    (kachel.querySelector('.pb-fam-titel') as HTMLElement).click();
    expect(spy).toHaveBeenCalledWith('st-2');
  });
  it("a comment at the tile's picture is written to the MEMBER, the undo toast takes it back there", async () => {
    const { oeffne, doc, posts } = await boot();
    await oeffne('st-1');
    const kachel = doc.querySelector('.pb-fam-kachel[data-key="st-2"]') as HTMLElement;
    knopf(kachel, 'Kommentar')!.click();
    expect(kachel.querySelector('.pb-km-pop .pb-km-ort')!.textContent).toBe('Neuer Kommentar zu Bild „Tunnel“');
    const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
    ta.value = 'Zu dunkel';
    ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
    (doc.querySelector('.pb-km-neu .pb-km-senden') as HTMLElement).click();
    await sleep(10);
    expect(posts[0].url).toBe('/api/board/projekt/neon/meilenstein/st-2/kommentar');
    expect(posts[0].body).toEqual({ text: 'Zu dunkel', typ: 'kommentar', anker: { teil: 'bild', bild: B1 } });
    (doc.querySelector('.pb-km-toast .pb-km-rueck') as HTMLElement).click();
    await sleep(10);
    expect(posts[1].url).toBe(
      '/api/board/projekt/neon/meilenstein/st-2/kommentar/99999999-9999-4999-8999-999999999999/zurueck'
    );
  });
  it('"✎ Änderung wünschen" at the tile\'s picture writes to the MEMBER too (a change request on the whole picture)', async () => {
    const { oeffne, doc, posts } = await boot();
    await oeffne('st-1');
    const kachel = doc.querySelector('.pb-fam-kachel[data-key="st-2"]') as HTMLElement;
    knopf(kachel, '✎ Änderung wünschen')!.click();
    const ta = doc.querySelector('.pb-ze textarea') as HTMLTextAreaElement;
    ta.value = 'Mehr Licht';
    ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
    (doc.querySelector('.pb-ze .pb-ze-weiter') as HTMLElement).click();
    const senden = doc.querySelector('.pb-ze .pb-km-senden, .pb-ze .pb-ze-senden') as HTMLElement | null;
    expect(senden).toBeTruthy();
    senden!.click();
    await sleep(20);
    const p = posts.find((x) => x.url.endsWith('/kommentar'))!;
    expect(p.url).toBe('/api/board/projekt/neon/meilenstein/st-2/kommentar');
    expect(p.body).toMatchObject({ typ: 'aenderung', text: 'Mehr Licht', anker: { teil: 'bild', bild: B1 } });
  });
});

describe('notes under a family', () => {
  it('the warning (several parent types) as a small grey line, never an error', async () => {
    const { oeffne, doc } = await boot({
      familie: FAMILIE({ warnung: 'Mehrere Typen tragen ‚gemeinsam‘, es gilt Autobahn' }),
    });
    await oeffne('st-1');
    const w = sec(doc)!.querySelector('.pb-fam-warnung') as HTMLElement;
    expect(w.textContent).toBe('Mehrere Typen tragen ‚gemeinsam‘, es gilt Autobahn');
    expect(w.classList.contains('pb-note')).toBe(true);
  });
  it('"+ n weitere im Baum" when members were left out', async () => {
    const { oeffne, doc } = await boot({ familie: FAMILIE({ weitere: 7 }) });
    await oeffne('st-1');
    expect(sec(doc)!.querySelector('.pb-fam-weitere')!.textContent).toBe('+ 7 weitere im Baum');
  });
  it('no notes without a warning and without left-out members', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('st-1');
    expect(sec(doc)!.querySelector('.pb-fam-warnung, .pb-fam-weitere')).toBeNull();
  });
});

describe('the picture board of an area', () => {
  const bereichPane = async (opt: Parameters<typeof boot>[0] = {}) => {
    const b = await boot(opt);
    b.app._boardBaumSpringe('bereich:strassen', null);
    await sleep(30);
    return b;
  };
  it('on top of the area\'s pane: the three numbers, a block per family (name, lead sentence, tiles), "Weitere"', async () => {
    const { doc } = await bereichPane();
    const t = doc.querySelector('.pb-tafel') as HTMLElement;
    expect(t).toBeTruthy();
    expect(texte(t.querySelectorAll('.pb-tafel-zahl'))).toEqual(['5Typen', '2mit Bild', '1Look abgenommen']);
    const familien = [...t.querySelectorAll('.pb-tafel-familie')] as HTMLElement[];
    expect(familien.map((f) => f.querySelector('h3')!.textContent)).toEqual(['Autobahnen', 'Landstraßen', 'Weitere']);
    expect(familien[0].querySelector('.pb-tafel-leitsatz')!.textContent).toBe('Zwei Spuren je Richtung.');
    expect(familien[1].querySelector('.pb-tafel-leitsatz')).toBeNull();
    expect(texte(familien[0].querySelectorAll('.pb-fam-titel'))).toEqual(['Autobahn', 'Tunnel']);
    expect(texte(familien[2].querySelectorAll('.pb-fam-titel'))).toEqual(['Feldweg']);
  });
  it('what the pane showed before stays below the board (head first, board, then the rest)', async () => {
    const { doc } = await bereichPane();
    const pane = doc.querySelector('.pb-tafel')!.parentElement as HTMLElement;
    const kinder = [...pane.children];
    const kopf = kinder.findIndex((e) => e.classList.contains('pb-baum-pk'));
    const tafel = kinder.findIndex((e) => e.classList.contains('pb-tafel'));
    expect(kopf).toBeGreaterThanOrEqual(0);
    expect(tafel).toBeGreaterThan(kopf);
    expect(kinder.length).toBeGreaterThan(tafel + 1);
    expect(pane.textContent).toContain('Keine Bezüge');
  });
  it('the family name opens the parent type (else the first member)', async () => {
    const { doc, app } = await bereichPane();
    const spy = vi.spyOn(app, '_boardPunktOeffnen').mockImplementation(() => {});
    const links = [...doc.querySelectorAll('.pb-tafel-ordner')] as HTMLElement[];
    links[0].click();
    links[1].click();
    expect(spy.mock.calls.map((c) => c[0])).toEqual(['st-1', 'st-4']);
  });
  it('an area without `uebersicht`: no board, no request', async () => {
    const { doc, tafelAnfragen } = await bereichPane({ uebersicht: null });
    expect(doc.querySelector('.pb-tafel')).toBeNull();
    expect(tafelAnfragen).not.toHaveBeenCalled();
  });
  it('another area (autos) has no board', async () => {
    const b = await boot();
    b.app._boardBaumSpringe('bereich:autos', null);
    await sleep(30);
    expect(b.doc.querySelector('.pb-tafel')).toBeNull();
  });
  it('loading shows "Lädt …"; a failed load a line with "Neu laden", not an endless loop of requests', async () => {
    const { doc, tafelAnfragen, app } = await bereichPane({ tafelFehler: true });
    expect(doc.querySelector('.pb-tafel-fehler')!.textContent).toBe('Die Bildtafel ließ sich nicht laden.');
    await sleep(50);
    expect(tafelAnfragen).toHaveBeenCalledTimes(1);
    knopf(doc.querySelector('.pb-tafel'), 'Neu laden')!.click();
    await sleep(30);
    expect(tafelAnfragen).toHaveBeenCalledTimes(2);
    void app;
  });
  it('"+ n weitere im Baum" and the warning of a family', async () => {
    const t = TAFEL({ weitere: 15 });
    (t.familien as any)[0].warnung = 'Mehrere Typen tragen ‚gemeinsam‘, es gilt Autobahn';
    const { doc } = await bereichPane({ tafel: t });
    expect(doc.querySelector('.pb-tafel > .pb-fam-weitere')!.textContent).toBe('+ 15 weitere im Baum');
    expect(doc.querySelector('.pb-tafel-familie .pb-fam-warnung')!.textContent).toContain('es gilt Autobahn');
  });
  it('tiles on the board write to their member as well', async () => {
    const { doc, posts } = await bereichPane();
    const kachel = doc.querySelector('.pb-tafel .pb-fam-kachel[data-key="st-2"]') as HTMLElement;
    knopf(kachel, 'Kommentar')!.click();
    const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
    ta.value = 'x';
    ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
    (doc.querySelector('.pb-km-neu .pb-km-senden') as HTMLElement).click();
    await sleep(10);
    expect(posts[0].url).toBe('/api/board/projekt/neon/meilenstein/st-2/kommentar');
  });
});

describe('rules', () => {
  it('twin: the server and the browser both know the block `familie`, and the server keeps it once', async () => {
    expect(SEITE_BAUSTEINE).toContain('familie');
    const { win } = await boot();
    expect(typeof (win as any).__Bau.familie.bau).toBe('function');
    expect(seiteOf([{ baustein: 'familie' }, { baustein: 'familie' }], []).seite).toHaveLength(1);
  });
  it('no innerHTML in the module, and none is set while a family and a board are built', async () => {
    expect(pub('board-familie-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    const { oeffne, win, app } = await boot();
    const spur = vi.fn();
    Object.defineProperty(win.Element.prototype, 'innerHTML', { configurable: true, get: () => '', set: spur });
    await oeffne('st-1');
    app._boardBaumSpringe('bereich:strassen', null);
    await sleep(30);
    expect(spur).not.toHaveBeenCalled();
  });
  it('a text from the server (title, sentence) is text, never markup', async () => {
    const boese = '<img src=x onerror=alert(1)>';
    const { oeffne, doc } = await boot({
      familie: FAMILIE({ mitglieder: [M('st-1', 'A'), M('st-3', boese, { unterschied: boese })] }),
    });
    await oeffne('st-1');
    expect(doc.querySelector('#pbPs-familie img')).toBeNull();
    expect(doc.querySelector('.pb-fam-kachel .pb-fam-titel')!.textContent).toBe(boese);
  });
  it('layout: a desktop grid of minmax(220px, 1fr), one column on a phone, a fixed 16:9 picture area, 44 px touch targets', () => {
    const css = pub('board.css');
    expect(css).toMatch(/\.pb-fam-raster \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(220px, 1fr\)\);/);
    expect(css).toMatch(/\.pb-fam-bildflaeche \{[^}]*aspect-ratio: 16 \/ 9;/);
    expect(css).toMatch(/@media \(max-width: 699px\) \{\s*\.pb-fam-raster \{\s*grid-template-columns: 1fr;/);
    expect(css).toMatch(/\.pb-fam-titel,[^{]*\{\s*min-height: 44px;/);
    expect(pub('board-familie-ui.js')).toContain("img.loading = 'lazy'");
  });
  it('the script is loaded after the look module', () => {
    const html = pub('index.html');
    expect(html.indexOf('board-familie-ui.js')).toBeGreaterThan(html.indexOf('board-look-ui.js'));
  });
});
