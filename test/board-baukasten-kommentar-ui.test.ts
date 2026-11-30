/**
 * @fileoverview Comments and change requests at the blocks of a page built from blocks (G0b, board-seite-ui.js and the
 * dialog of board-levelkommentar-ui.js): buttons at pictures (comment, drawing, big view) and at feature rows (filled:
 * two buttons, empty: one button per field), counters, Joe's newest open wish in orange with "Rückgängig", "Weitere
 * Kommentare" for what no block shows, the level page and the other pages unchanged, no innerHTML.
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
  'board-levelkarte-ui.js',
  'board-levelkommentar-ui.js',
  'board-levelzeichnung-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
];
const BILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const BILD2 = 'bbbbbbbb-2222-4222-8222-222222222222';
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
  summe: { punkte: 4, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:strassen', 'bereich', 'Straßen', {
      kinder: [
        node('punkt:str-1', 'meilenstein', 'Autobahn', { kinder: [node('punkt:str-1u', 'unterpunkt', 'Leitplanken')] }),
      ],
    }),
    node('bereich:level', 'bereich', 'Level', { kinder: [node('punkt:lv-07', 'meilenstein', 'Level 7')] }),
    node('punkt:frei', 'meilenstein', 'Ohne Bereich'),
  ],
});
const K = (id: number, over: Record<string, unknown> = {}) => ({
  id: U(100 + id),
  at: new Date().toISOString(),
  text: `Text ${id}`,
  typ: 'kommentar',
  status: 'offen',
  joe: true,
  autor: { session: '', name: 'Joe' },
  anker: { teil: 'merkmal', ref: 'fahrbahn', refText: 'Fahrbahn' },
  rueckgaengigBis: new Date(Date.now() + 3_600_000).toISOString(),
  ...over,
});
const felder = [
  ['fahrbahn', 'Fahrbahn', true],
  ['leitplanken', 'Leitplanken', true],
  ['material', 'Material', false],
  ['licht', 'Licht', false],
].map(([key, label, voll]) => ({
  key,
  label,
  aktuell: voll ? { wert: `Text zu ${key}`, autor: 'welt-w2', ts: new Date().toISOString() } : null,
  verlauf: voll ? [{ wert: `Text zu ${key}`, autor: 'welt-w2', ts: new Date().toISOString() }] : [],
}));
const profil = (key: string, kommentare: unknown[]) => ({
  projekt: 'neon',
  key,
  name: key,
  bereich: key === 'lv-07' ? 'level' : 'strassen',
  status: 'offen',
  joe: null,
  bilder: {
    autor: 'welt-w2',
    ts: new Date().toISOString(),
    refs: [{ art: 'datei', pfad: '/x/a.png', kopie: { id: BILD, mime: 'image/png', size: 3 } }],
    teile: [
      { name: 'Tunnel', zustand: 'ok', bild: BILD, text: 'Licht prüfen', ...(key === 'lv-07' ? { m: 255 } : {}) },
    ],
  },
  felder,
  karten: [],
  kartenTeile: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  eintraege: 1,
  kommentare,
});
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot(opt: { seite?: unknown; kommentare?: unknown[]; post?: (url: string, body: any) => any } = {}) {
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
    if (r.fehler) return { ok: false, status: 409, json: async () => ({ success: false, error: r.fehler }) };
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
    karte: {
      projekt: 'neon',
      bereiche: [
        {
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt',
          meilensteine: [],
          ...(opt.seite ? { seite: opt.seite } : {}),
        },
        { key: 'level', name: 'Level', leitung: 'gp', meilensteine: [] },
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
  let daten = opt.kommentare ?? [];
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return profil(decodeURIComponent(ms[1]), daten);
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
    app._boardPunktOeffnen(key, { weg: 'none' });
    await sleep(20);
  };
  return { app, win, doc, posts, oeffne, setze: (k: unknown[]) => (daten = k) };
}
const knoepfe = (el: Element | null) => [...(el?.querySelectorAll('button') ?? [])].map((b) => b.textContent);
const tippe = (doc: Document, text: string) => {
  const ta = doc.querySelector('.pb-km-neu textarea') as HTMLTextAreaElement;
  ta.value = text;
  ta.dispatchEvent(new (doc.defaultView as any).Event('input', { bubbles: true }));
};
const senden = async (doc: Document) => {
  (doc.querySelector('.pb-km-neu .pb-km-senden') as HTMLElement).click();
  await sleep(10);
};
const knopf = (el: Element | null, text: string) =>
  [...(el?.querySelectorAll('button') ?? [])].find((b) => b.textContent === text) as HTMLElement;

describe('pictures', () => {
  it('each picture has "Kommentar" and "✎ Änderung wünschen"; the card keeps its data-bild', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('str-1');
    const fig = doc.querySelector('.pb-seite-bild') as HTMLElement;
    expect(fig.dataset.bild).toBe(BILD);
    expect(knoepfe(fig.querySelector('.pb-seite-akt'))).toEqual(['Kommentar', '✎ Änderung wünschen']);
  });

  it('a comment at the picture: the place is its name, the anchor is the picture only (no place), toast with undo', async () => {
    const { oeffne, doc, posts, app } = await boot();
    await oeffne('str-1');
    knopf(doc.querySelector('.pb-seite-akt'), 'Kommentar').click();
    const pop = doc.querySelector('.pb-seite-bild > .pb-km-pop') as HTMLElement;
    expect(pop.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Kommentar zu Bild „Tunnel“');
    tippe(doc, 'Zu dunkel');
    await senden(doc);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain('/api/board/projekt/neon/meilenstein/str-1/kommentar');
    expect(posts[0].body).toEqual({ text: 'Zu dunkel', typ: 'kommentar', anker: { teil: 'bild', bild: BILD } });
    expect(doc.querySelector('.pb-km-toast')!.textContent).toContain('Gespeichert');
    expect(app._boardKmZurueck).toBeTypeOf('function');
  });

  it('"✎ Änderung wünschen" opens the drawing view for this picture, named by its name', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('str-1');
    knopf(doc.querySelector('.pb-seite-akt'), '✎ Änderung wünschen').click();
    const ze = doc.querySelector('.pb-ze') as HTMLElement;
    expect(ze).toBeTruthy();
    expect(ze.querySelector('.pb-ze-kopf')!.textContent).toContain('Änderung wünschen · Bild „Tunnel“');
    expect((ze.querySelector('.pb-ze-img') as HTMLImageElement).src).toContain(`/meilenstein/str-1/kopie/${BILD}`);
  });

  it('the big view carries the same two actions', async () => {
    const { oeffne, doc, app } = await boot();
    await oeffne('str-1');
    (doc.querySelector('.pb-seite-bild img') as HTMLElement).click();
    const akt = doc.querySelector('.pb-lightbox-akt') as HTMLElement;
    expect(akt).toBeTruthy();
    expect(knoepfe(akt)).toEqual(['Kommentar', '✎ Änderung wünschen']);
    const dialog = vi.spyOn(app, '_boardKmBildDialog');
    (akt.querySelector('button') as HTMLElement).click();
    expect(dialog).toHaveBeenCalled();
    expect(dialog.mock.calls[0][1]).toMatchObject({ id: BILD, ortName: 'Tunnel' });
  });

  it('the counter at the picture shows its comments; hints of the lead count too', async () => {
    const { oeffne, doc } = await boot({
      kommentare: [
        K(1, { anker: { teil: 'bild', bild: BILD, refText: 'Tunnel' } }),
        K(2, {
          typ: 'hinweis',
          joe: false,
          autor: { session: 'x', name: 'welt-w2' },
          anker: { teil: 'bild', bild: BILD },
        }),
      ],
    });
    await oeffne('str-1');
    const z = doc.querySelector('.pb-seite-akt .pb-km-zahl') as HTMLElement;
    expect(z.textContent).toBe('💬 2');
    z.click();
    expect(doc.querySelectorAll('.pb-seite-bild .pb-km-karte .pb-km-eintrag')).toHaveLength(2);
    expect(doc.querySelector('.pb-km-karte .pb-km-wo')!.textContent).toBe('Bild „Tunnel“');
  });
});

describe('features', () => {
  it('a filled row has "Kommentar" and "Änderung wünschen"; the old text and age stay', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('str-1');
    const dd = doc.querySelector('dd[data-feld="fahrbahn"]') as HTMLElement;
    expect(knoepfe(dd.querySelector('.pb-seite-akt'))).toEqual(['Kommentar', 'Änderung wünschen']);
    expect(dd.textContent).toContain('Text zu fahrbahn');
  });

  it('a change request on a row: anchor merkmal with the field key only, no drawing, no proposal', async () => {
    const { oeffne, doc, posts } = await boot();
    await oeffne('str-1');
    knopf(doc.querySelector('dd[data-feld="leitplanken"]'), 'Änderung wünschen').click();
    const pop = doc.querySelector('dd[data-feld="leitplanken"] > .pb-km-pop') as HTMLElement;
    expect(pop.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Änderungswunsch zu Merkmal „Leitplanken“');
    expect((pop.querySelector('input[value="aenderung"]') as HTMLInputElement).checked).toBe(true);
    tippe(doc, 'Heller');
    await senden(doc);
    expect(posts[0].body).toEqual({ text: 'Heller', typ: 'aenderung', anker: { teil: 'merkmal', ref: 'leitplanken' } });
    expect(posts[0].body).not.toHaveProperty('zeichnung');
    expect(posts[0].body).not.toHaveProperty('vorschlag');
  });

  it('a refusal of the server is shown in the field, nothing is saved', async () => {
    const { oeffne, doc } = await boot({ post: () => ({ fehler: 'anker.ref: kein Merkmal' }) });
    await oeffne('str-1');
    knopf(doc.querySelector('dd[data-feld="fahrbahn"]'), 'Kommentar').click();
    tippe(doc, 'x');
    await senden(doc);
    expect(doc.querySelector('.pb-km-neu .pb-km-fehler')!.textContent).toContain('anker.ref: kein Merkmal');
  });

  it('empty fields: still ONE line with the same words, one button per field', async () => {
    const { oeffne, doc, posts } = await boot();
    await oeffne('str-1');
    const leer = doc.querySelector('.pb-seite-leer') as HTMLElement;
    expect(leer.textContent).toBe('Noch nicht beschrieben: Material, Licht');
    expect(doc.querySelectorAll('.pb-seite-leer')).toHaveLength(1);
    const b = [...leer.querySelectorAll('.pb-seite-leer-feld')];
    expect(b.map((x) => x.textContent)).toEqual(['Material', 'Licht']);
    (b[1] as HTMLElement).click();
    expect(doc.querySelector('.pb-seite-leer > .pb-km-pop .pb-km-ort')!.textContent).toBe(
      'Neuer Kommentar zu Merkmal „Licht“'
    );
    tippe(doc, 'Fehlt noch');
    await senden(doc);
    expect(posts[0].body.anker).toEqual({ teil: 'merkmal', ref: 'licht' });
  });

  it('an empty field with comments shows its counter', async () => {
    const { oeffne, doc } = await boot({
      kommentare: [K(1, { anker: { teil: 'merkmal', ref: 'material', refText: 'Material' } })],
    });
    await oeffne('str-1');
    const leer = doc.querySelector('.pb-seite-leer') as HTMLElement;
    expect(leer.querySelector('.pb-km-zahl')!.textContent).toContain('1');
    (leer.querySelector('.pb-km-zahl') as HTMLElement).click();
    expect(leer.querySelectorAll('.pb-km-karte .pb-km-eintrag')).toHaveLength(1);
  });

  it('the counter at a filled row: ✎ when a change request is among them', async () => {
    const { oeffne, doc } = await boot({
      kommentare: [K(1), K(2, { typ: 'aenderung' })],
    });
    await oeffne('str-1');
    expect(doc.querySelector('dd[data-feld="fahrbahn"] .pb-km-zahl')!.textContent).toBe('✎ 2');
    expect(doc.querySelector('dd[data-feld="leitplanken"] .pb-km-zahl')).toBe(null);
  });
});

describe('Joe’s newest open wish under the row', () => {
  const lang = 'x'.repeat(120);
  it('orange, cut, with its state and "Rückgängig" while allowed; the undo posts to the entry', async () => {
    const { oeffne, doc, posts } = await boot({
      kommentare: [
        K(1, { typ: 'aenderung', text: 'älterer Wunsch' }),
        K(2, { typ: 'aenderung', text: lang, status: 'gesehen' }),
      ],
    });
    await oeffne('str-1');
    const w = doc.querySelector('dd[data-feld="fahrbahn"] .pb-km-wunsch') as HTMLElement;
    expect(w.dataset.kid).toBe(U(102));
    expect(w.querySelector('.pb-km-wunsch-text')!.textContent!.length).toBeLessThan(100);
    expect(w.textContent).toContain('gesehen');
    expect(doc.querySelectorAll('dd[data-feld="fahrbahn"] .pb-km-wunsch')).toHaveLength(1);
    (w.querySelector('.pb-km-rueck') as HTMLElement).click();
    await sleep(10);
    expect(posts[0].url).toContain(`/kommentar/${U(102)}/zurueck`);
  });
  it('no undo button when the server no longer allows it; done and taken-back wishes are not shown', async () => {
    const { oeffne, doc } = await boot({
      kommentare: [
        K(1, { typ: 'aenderung', rueckgaengigBis: null }),
        K(2, { typ: 'aenderung', status: 'erledigt' }),
        K(3, { typ: 'aenderung', status: 'zurueckgezogen' }),
        K(4, { typ: 'kommentar' }),
      ],
    });
    await oeffne('str-1');
    const w = doc.querySelector('dd[data-feld="fahrbahn"] .pb-km-wunsch') as HTMLElement;
    expect(w.dataset.kid).toBe(U(101));
    expect(w.querySelector('.pb-km-rueck')).toBe(null);
  });
  it('a wish at a picture stands under that picture', async () => {
    const { oeffne, doc } = await boot({
      kommentare: [K(1, { typ: 'aenderung', anker: { teil: 'bild', bild: BILD, refText: 'Tunnel' } })],
    });
    await oeffne('str-1');
    expect(doc.querySelector('.pb-seite-bild .pb-km-wunsch')).toBeTruthy();
  });
});

describe('"Weitere Kommentare" (B2)', () => {
  const orphans = () => [
    K(1, { anker: { teil: 'bild', bild: BILD2, refText: 'Altes Bild' }, text: 'Bild weg' }),
    K(2, { anker: { teil: 'merkmal', ref: 'farbe', refText: 'Farbe' }, text: 'Feld weg' }),
    K(3, { anker: { teil: 'karte', m: 40 }, text: 'Karte' }),
    K(4, { anker: { teil: 'merkmal', ref: 'farbe', refText: 'Farbe' }, status: 'zurueckgezogen', text: 'zurück' }),
    K(5, { status: 'erledigt', anker: { teil: 'konzept', ref: 'spieltyp' }, text: 'Konzept' }),
  ];
  it('stand in "Mehr" with their place in words; taken-back ones are gone; done ones are grey', async () => {
    const { oeffne, doc } = await boot({ kommentare: [...orphans(), K(9)] });
    await oeffne('str-1');
    const w = doc.querySelector('#pbPs-mehr .pb-seite-weitere') as HTMLElement;
    expect(w.querySelector('h2')!.textContent).toBe('Weitere Kommentare (4)');
    expect([...w.querySelectorAll('.pb-km-wo')].map((e) => e.textContent)).toEqual([
      'Bild „Altes Bild“',
      'Merkmal „Farbe“',
      'an der Strecke bei m 40',
      'Konzept, Spieltyp',
    ]);
    expect(w.textContent).not.toContain('zurück');
    expect(w.querySelectorAll('.pb-km-eintrag.erledigt')).toHaveLength(1);
    // the comment on a shown row is not an orphan
    expect(w.textContent).not.toContain('Text 9');
    expect((doc.getElementById('pbPs-mehr') as HTMLDetailsElement).open).toBe(false);
  });
  it('a page without `mehr` still shows them, in a closed section of its own that is no chip', async () => {
    const { oeffne, doc } = await boot({
      seite: [{ id: 'merkmale', baustein: 'merkmale' }],
      kommentare: orphans(),
    });
    await oeffne('str-1');
    const det = doc.getElementById('pbPs-weitere') as HTMLDetailsElement;
    expect(det.open).toBe(false);
    expect(det.textContent).toContain('Weitere Kommentare (4)');
    expect([...doc.querySelectorAll('.pb-ps-nav .pb-ps-sprung')].map((e) => (e as HTMLElement).dataset.ps)).toEqual([
      'merkmale',
    ]);
  });
  it('a comment on a field the page’s block does not list is "weitere"; one on a listed field is not', async () => {
    const { oeffne, doc } = await boot({
      seite: [
        { id: 'merkmale', baustein: 'merkmale', felder: ['fahrbahn'] },
        { id: 'mehr', baustein: 'mehr', inhalt: ['chat'] },
      ],
      kommentare: [K(1), K(2, { anker: { teil: 'merkmal', ref: 'leitplanken', refText: 'Leitplanken' } })],
    });
    await oeffne('str-1');
    expect([...doc.querySelectorAll('.pb-seite-weitere .pb-km-wo')].map((e) => e.textContent)).toEqual([
      'Merkmal „Leitplanken“',
    ]);
  });
  it('a page without a `bilder` block: the comment on a picture is "weitere"', async () => {
    const { oeffne, doc } = await boot({
      seite: [
        { id: 'merkmale', baustein: 'merkmale' },
        { id: 'mehr', baustein: 'mehr', inhalt: ['chat'] },
      ],
      kommentare: [K(1, { anker: { teil: 'bild', bild: BILD, refText: 'Tunnel' } })],
    });
    await oeffne('str-1');
    expect(doc.querySelector('.pb-seite-weitere .pb-km-wo')!.textContent).toBe('Bild „Tunnel“');
  });
  it('without comments there is no such section at all', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('str-1');
    expect(doc.querySelector('.pb-seite-weitere')).toBe(null);
    expect(doc.getElementById('pbPs-weitere')).toBe(null);
  });
});

describe('other pages', () => {
  it('lv-NN keeps the level page: its own picture buttons, no block page', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('lv-07');
    expect(doc.querySelector('.pb-lv')).toBeTruthy();
    expect(doc.querySelector('.pb-seite')).toBe(null);
    expect(doc.querySelector('.pb-seite-akt')).toBe(null);
    expect(knoepfe(doc.querySelector('.pb-lv-bild-akt'))).toContain('Kommentar');
  });
  it('a sub point and a milestone without area: today’s page, no buttons of the blocks', async () => {
    const { oeffne, doc } = await boot({ kommentare: [K(1)] });
    for (const key of ['str-1u', 'frei']) {
      await oeffne(key);
      expect(doc.querySelector('.pb-seite')).toBe(null);
      expect(doc.querySelector('.pb-seite-akt, .pb-seite-leer-feld, .pb-km-wunsch')).toBe(null);
    }
  });
  it('the picture dialog on the level page names its place as before (no name instead of a metre)', async () => {
    const { oeffne, doc } = await boot();
    await oeffne('lv-07');
    (doc.querySelector('.pb-lv-bild-akt .pb-lv-komm') as HTMLElement).click();
    expect(doc.querySelector('.pb-km-ort')!.textContent).toBe('Neuer Kommentar zu Bild 1 (m 255)');
  });
});

describe('safety', () => {
  it('comment text and labels from the server stay text', async () => {
    const { oeffne, doc, win } = await boot({
      kommentare: [
        K(1, { typ: 'aenderung', text: '<img src=x onerror="window.__xss=1">Hallo' }),
        K(2, { anker: { teil: 'merkmal', ref: 'farbe', refText: '<b>Farbe</b>' } }),
      ],
    });
    await oeffne('str-1');
    expect(win.__xss).toBeUndefined();
    expect(doc.querySelector('.pb-km-wunsch img, .pb-seite-weitere b, .pb-seite-weitere img')).toBe(null);
    expect(doc.querySelector('.pb-seite-weitere .pb-km-wo')!.textContent).toBe('Merkmal „<b>Farbe</b>“');
  });
  it('the files that carry the buttons use no innerHTML', () => {
    for (const f of ['board-seite-ui.js', 'board-levelkommentar-ui.js', 'board-levelzeichnung-ui.js'])
      expect(read(f)).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
  });
});
