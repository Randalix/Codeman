/**
 * @fileoverview Paket S2, the browser (jsdom): S2a the row of "Läuft gerade" shows the card's picture (the same function as the side
 * list: an image, "kein Bild", "▶ Video"; text only), S2b the split by the server's `ruhend` at ONE place (the count and the list
 * without them, "ruhend (M)" beside the heading, clickable, its own group in the overview, a filter), S2d the slot line in the rows
 * and the card view, S2c the timeline "Heute" (button with the count, view, a switch per kind, a click opens L2 and "Zurück" comes
 * back, Esc), and the 5-minute timer that reads the list again while "Für dich" is open (started, firing, cleared).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `a8f9fe1a-b642-434a-bc4a-5906929ff${String(n).padStart(3, '0')}`;
const ts = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const amp = (wert: string, text = wert) => ({ wert, text });
const KOPIE = 'c0c0c0c0-1111-4222-8333-444455556666';
const k = (n: number, o: Record<string, unknown> = {}) => ({
  task: U(n),
  title: `Karte ${n}`,
  titelJoe: null,
  abt: 'welt',
  projekt: 'neon',
  owner: { name: `w${n}`, session: null },
  category: 'run',
  dots: [],
  offeneAnmerkungen: 0,
  entscheidungenOffen: 0,
  vorschau: null,
  wartet: null,
  lastActivity: ts(1),
  ampel: amp('in_arbeit', 'in Arbeit'),
  ruhend: false,
  slot: null,
  standAnzeige: { quelle: 'stand', zeile: `Läuft: Sache ${n}`, stand: { laeuft: `Sache ${n}` }, chip: null },
  ...o,
});
const SLOT = {
  slot: '11111111-1111-4111-8111-111111111111',
  von: '2099-01-01T13:47:00.000Z',
  bis: '2099-01-01T14:04:00.000Z',
  wer: 'qa-w3',
  was: 'build',
  ort: 'Huff',
  status: 'geplant',
  zeile: 'Huff 14:47–15:04 build (qa-w3)',
  ueberzogen: false,
  ueberfaellig: false,
};
const KARTEN = [
  k(1, { vorschau: { kopie: KOPIE, mime: 'image/png' }, slot: { ...SLOT, status: 'laeuft' } }),
  k(2, { vorschau: { kopie: KOPIE, mime: 'video/mp4' } }),
  k(3),
  k(4, { ruhend: true, lastActivity: ts(30) }),
  k(5, { ruhend: true, lastActivity: ts(40), owner: { name: 'w1', session: null } }),
  k(6, { ampel: amp('haengt', 'hängt'), category: 'stuck' }),
  k(7, { ampel: amp('geparkt', 'geparkt') }),
];
const HEUTE = [
  { ts: ts(0.1), art: 'joe', task: U(1), titel: 'Karte 1', text: 'Passt die Rampe?', wer: 'w1', ergebnis: 'offen' },
  {
    ts: ts(0.5),
    art: 'geraet',
    task: U(2),
    titel: 'Karte 2',
    text: 'auf Gerät Pixel: Build 42',
    wer: 'qa-w3',
    fremd: 'QA',
  },
  { ts: ts(1), art: 'dev', task: U(3), titel: 'Karte 3', text: 'in dev: grün\nzweite Zeile', wer: 'w3' },
];
const detail = (task: string, extra: Record<string, unknown> = {}) => ({
  card: KARTEN.find((c) => c.task === task),
  leitung: [],
  flow: { waitNodeId: null, notes: [], nodes: [{ id: 'a', station: 'fix', title: 'Fix', ts: ts(3) }] },
  kommentare: [],
  entscheidungen: [],
  slots: [],
  ...extra,
});

async function boot(opts: { cards?: unknown[]; heute?: unknown; detailExtra?: Record<string, unknown> } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  // The timer is the test's: nothing waits five real minutes.
  const uhr = { fn: null as null | (() => void), ms: 0, gestartet: 0, geloescht: 0 };
  win.setInterval = (fn: () => void, ms: number) => {
    uhr.fn = fn;
    uhr.ms = ms;
    uhr.gestartet++;
    return 7;
  };
  win.clearInterval = () => {
    uhr.geloescht++;
  };
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-comment-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
      'board-stand-ui.js',
      'board-laeuft-ui.js',
      'board-heute-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  const state = { listen: 0 };
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board') {
      state.listen++;
      return {
        tw: { state: 'ok', fetchedAt: 0 },
        cards: opts.cards ?? KARTEN,
        projekte: [{ key: 'neon', name: 'Neon' }],
        standard: 'neon',
      };
    }
    if (url === '/api/board/heute') return opts.heute === undefined ? { von: ts(5), eintraege: HEUTE } : opts.heute;
    if (url.startsWith('/api/board/projekt/neon/karte'))
      return {
        projekt: 'neon',
        quelle: 'vorlaeufig',
        bereiche: [],
        ohneBereich: { meilensteine: [], karten: [] },
        zuordnung: {},
      };
    if (url.includes('/erledigt-tw')) return null;
    return detail(decodeURIComponent(url.split('/').pop()!), opts.detailExtra);
  });
  app.openBoard();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 6; i++) await tick();
  app._board.view = 'fuer';
  app._boardRenderView?.();
  app._renderBoard();
  for (let i = 0; i < 3; i++) await tick();
  const doc = win.document as Document;
  const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
  };
  const key = async (kk: string) => {
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: kk, bubbles: true }));
    await settle();
  };
  return { app, doc, win, key, settle, uhr, state };
}
const kopfZ = (doc: Document) => doc.querySelector('.pb-fuer-side h3 .pb-fuer-lk-kopf') as HTMLElement;
const links = (doc: Document) => [...doc.querySelectorAll('.pb-fuer-run .pb-fuer-lk')] as HTMLElement[];
const zn = (doc: Document) => [...doc.querySelectorAll('.pb-fuer-zn')].map((e) => e.textContent);

describe('S2a: the picture in the row', () => {
  async function uebersicht() {
    const x = await boot();
    x.app._boardLaeuftUebersicht('agent', null);
    await x.settle();
    return x;
  }
  const zeile = (doc: Document, n: number) => doc.querySelector(`.pb-lf-zeile[data-task="${U(n)}"]`) as HTMLElement;

  it('an image: <img> with src on the existing copy route; none: "kein Bild"; a video: "▶ Video"', async () => {
    const { doc } = await uebersicht();
    const img = zeile(doc, 1).querySelector('img.pb-lf-bild') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`/api/board/${U(1)}/kopie/${KOPIE}`);
    expect(zeile(doc, 3).querySelector('.pb-lf-bild')!.textContent).toBe('kein Bild');
    expect(zeile(doc, 3).querySelector('img')).toBeNull();
    expect(zeile(doc, 2).querySelector('.pb-lf-bild')!.textContent).toBe('▶ Video');
  });
  it("the same function as the side list (no second way): the side list's thumb is the same markup", async () => {
    const { doc } = await uebersicht();
    const a = zeile(doc, 1).querySelector('img')!.getAttribute('src');
    const b = doc.querySelector('.pb-fuer-lk-img')?.getAttribute('src');
    expect(b).toBe(a);
  });
  it('server text only as text: a title with markup stays text; no innerHTML in the two files', async () => {
    const { app, doc, settle } = await boot({ cards: [k(1, { title: '<img src=x onerror=alert(1)>' })] });
    app._boardLaeuftUebersicht('agent', null);
    await settle();
    expect(zeile(doc, 1).querySelector('.pb-lf-titel')!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(zeile(doc, 1).querySelectorAll('img')).toHaveLength(0); // the title made no element (the card has no picture)
    for (const f of ['board-laeuft-ui.js', 'board-heute-ui.js']) expect(read(f)).not.toMatch(/innerHTML/);
  });
});

describe('S2b: ruhend (the server decides; the browser splits at one place)', () => {
  it('the count, the heading and the list are without the resting cards; "ruhend (M)" stands beside the heading', async () => {
    const { doc } = await boot();
    expect(kopfZ(doc).textContent).toBe('Läuft gerade (4)');
    expect(zn(doc)).toContain('4laufen');
    expect(zn(doc)).toContain('1hängt');
    const rb = doc.querySelector('.pb-fuer-ruht-kopf') as HTMLElement;
    expect(rb.textContent).toBe('ruhend (2)');
    // the heading's own text is unchanged (the button reads "Läuft gerade (N)" alone)
    const t = links(doc).map((l) => l.textContent);
    expect(t.some((x) => x?.includes('Karte 4'))).toBe(true); // listed, as their own group below the others
    expect(
      links(doc)
        .filter((l) => l.classList.contains('ruhend'))
        .map((l) => l.textContent)
    ).toHaveLength(2);
    const reihe = links(doc).map((l) => l.classList.contains('ruhend'));
    expect(reihe.lastIndexOf(false)).toBeLessThan(reihe.indexOf(true));
  });
  it('a parked card is in neither group; a stuck one stays in "Läuft gerade" on top, never ruhend', async () => {
    const { doc } = await boot();
    const t = links(doc).map((l) => l.textContent);
    expect(t.some((x) => x?.includes('Karte 7'))).toBe(false);
    expect(
      links(doc)
        .find((l) => l.textContent?.includes('Karte 6'))!
        .classList.contains('ruhend')
    ).toBe(false);
  });
  it('the overview: "Läuft gerade (N)" without them, a group "ruhend (M)" below the others; hängt stays on top', async () => {
    const { app, doc, settle } = await boot();
    app._boardLaeuftUebersicht('agent', null);
    await settle();
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Läuft gerade (4)');
    const gruppen = [...doc.querySelectorAll('.pb-lf-gruppe')];
    expect(gruppen[gruppen.length - 1].classList.contains('pb-lf-ruhend')).toBe(true);
    expect(gruppen[gruppen.length - 1].querySelector('h3')!.textContent).toBe('ruhend (2)');
    expect(gruppen[gruppen.length - 1].querySelectorAll('.pb-lf-zeile')).toHaveLength(2);
    const oben = doc.querySelector('.pb-lf-gruppe[data-gruppe="w6"] .pb-lf-zeile')!;
    expect(oben.classList.contains('haengt')).toBe(true);
    expect(doc.querySelectorAll('.pb-lf-zeile.ruhend .pb-lf-ruht')).toHaveLength(2);
  });
  it('clicking "ruhend (M)" opens the overview with the resting cards only; the chip lifts the filter', async () => {
    const { doc, settle } = await boot();
    (doc.querySelector('.pb-fuer-ruht-kopf') as HTMLElement).click();
    await settle();
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Ruhend (2)');
    expect([...doc.querySelectorAll('.pb-lf-zeile')].map((z) => (z as HTMLElement).dataset.task).sort()).toEqual([
      U(4),
      U(5),
    ]);
    (doc.querySelector('.pb-lf-alle') as HTMLElement).click();
    await settle();
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Läuft gerade (4)');
  });
  it('without a resting card there is no "ruhend" button; with only resting cards the overview still shows them', async () => {
    const a = await boot({ cards: [k(1)] });
    expect(a.doc.querySelector('.pb-fuer-ruht-kopf')).toBeNull();
    const b = await boot({ cards: [k(4, { ruhend: true })] });
    b.app._boardLaeuftUebersicht('agent', null);
    await b.settle();
    expect(b.doc.querySelector('.pb-lf-ruhend h3')!.textContent).toBe('ruhend (1)');
  });
  it('the browser does not compute it: an old card with a long silence but `ruhend: false` is a running one', async () => {
    const { doc } = await boot({ cards: [k(1, { lastActivity: ts(500), ruhend: false })] });
    expect(kopfZ(doc).textContent).toBe('Läuft gerade (1)');
    expect(doc.querySelector('.pb-fuer-ruht-kopf')).toBeNull();
  });
});

describe('S2d: the slot in the rows and in the card view', () => {
  it('a row and the side list show the slot the server chose; a running one is highlighted', async () => {
    const { app, doc, settle } = await boot();
    expect(doc.querySelector(`.pb-fuer-run .pb-slot.laeuft`)!.textContent).toContain('Huff 14:47–15:04 build (qa-w3)');
    app._boardLaeuftUebersicht('agent', null);
    await settle();
    const s = doc.querySelector(`.pb-lf-zeile[data-task="${U(1)}"] .pb-slot`)!;
    expect(s.classList.contains('laeuft')).toBe(true);
    expect(s.textContent).toMatch(/^Läuft jetzt Huff 14:47–15:04 build \(qa-w3\)/);
    expect(s.textContent).toContain('läuft');
    expect(doc.querySelector(`.pb-lf-zeile[data-task="${U(3)}"] .pb-slot`)).toBeNull();
  });
  it('over time and overdue are shown as the server flagged them', async () => {
    const { app, doc, settle } = await boot({
      cards: [
        k(1, { slot: { ...SLOT, status: 'laeuft', ueberzogen: true } }),
        k(3, { slot: { ...SLOT, slot: '22222222-2222-4222-8222-222222222222', ueberfaellig: true } }),
      ],
    });
    app._boardLaeuftUebersicht('agent', null);
    await settle();
    expect(doc.querySelector(`.pb-lf-zeile[data-task="${U(1)}"] .pb-slot`)!.textContent).toContain('überzogen');
    expect(doc.querySelector(`.pb-lf-zeile[data-task="${U(3)}"] .pb-slot`)!.textContent).toContain('überfällig');
  });
  it('the card view shows the line and the slots of the day with status, overdue marked', async () => {
    const { doc, settle } = await boot({
      detailExtra: {
        slots: [
          { ...SLOT, status: 'laeuft' },
          {
            ...SLOT,
            slot: '22222222-2222-4222-8222-222222222222',
            ueberfaellig: true,
            zeile: 'Pixel 09:00–10:00 test (qa-w4)',
          },
        ],
      },
    });
    links(doc)[0].click();
    await settle();
    const main = doc.querySelector('.pb-fuer-main')!;
    expect(main.querySelector('.pb-lf-slot .pb-slot')!.textContent).toContain('Huff 14:47–15:04');
    const z = [...main.querySelectorAll('.pb-lf-slotzeile')];
    expect(z).toHaveLength(2);
    expect(z[0].classList.contains('laeuft')).toBe(true);
    expect(z[1].textContent).toContain('überfällig');
  });
});

describe('S2c: Heute', () => {
  const heuteKnopf = (doc: Document) => doc.querySelector('.pb-fuer-heute') as HTMLElement;

  it('the button in the side list says how many; the view lists rows with time, kind, title, text, who', async () => {
    const { doc, settle } = await boot();
    expect(heuteKnopf(doc).textContent).toBe('Heute (3)');
    heuteKnopf(doc).click();
    await settle();
    const zeilen = [...doc.querySelectorAll('.pb-heute-zeile')];
    expect(zeilen).toHaveLength(3);
    expect(doc.querySelector('.pb-heute h2')!.textContent).toBe('Heute (3)');
    expect(zeilen[0].querySelector('.pb-heute-art')!.textContent).toBe('wartet auf Joe');
    expect(zeilen[1].querySelector('.pb-heute-art')!.textContent).toBe('aufs Gerät');
    expect(zeilen[2].querySelector('.pb-heute-art')!.textContent).toBe('in dev');
    expect(zeilen[2].querySelector('.pb-heute-text')!.textContent).toBe('in dev: grün\nzweite Zeile');
    expect(zeilen[0].querySelector('.pb-heute-wer')!.textContent).toContain('offen');
    expect(zeilen[1].querySelector('.pb-fremd')!.textContent).toBe('QA');
    expect(zeilen[1].querySelector('.pb-heute-zeit')!.textContent).toMatch(/\d{1,2}:\d{2}/);
  });
  it("a switch per kind (all on) hides its rows; the count in the button stays the server's", async () => {
    const { doc, settle } = await boot();
    heuteKnopf(doc).click();
    await settle();
    const chips = [...doc.querySelectorAll('.pb-heute .pb-chip')] as HTMLElement[];
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true']);
    (doc.querySelector('.pb-heute .pb-chip[data-art="geraet"]') as HTMLElement).click();
    await settle();
    expect(doc.querySelectorAll('.pb-heute-zeile')).toHaveLength(2);
    expect(doc.querySelector('.pb-heute .pb-chip[data-art="geraet"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(heuteKnopf(doc).textContent).toBe('Heute (3)');
    (doc.querySelector('.pb-heute .pb-chip[data-art="geraet"]') as HTMLElement).click();
    await settle();
    expect(doc.querySelectorAll('.pb-heute-zeile')).toHaveLength(3);
  });
  it('a click on a row opens the card view (L2); "Zurück" comes back to Heute with the switches as they were', async () => {
    const { app, doc, settle } = await boot();
    heuteKnopf(doc).click();
    await settle();
    (doc.querySelector('.pb-heute .pb-chip[data-art="dev"]') as HTMLElement).click();
    await settle();
    (doc.querySelectorAll('.pb-heute-zeile')[0] as HTMLElement).click();
    await settle();
    expect(doc.querySelector('.pb-lf-karte')).not.toBeNull();
    expect(doc.querySelector('.pb-lf-zurueck')!.textContent).toBe('← Heute');
    (doc.querySelector('.pb-lf-zurueck') as HTMLElement).click();
    await settle();
    expect(doc.querySelector('.pb-heute')).not.toBeNull();
    expect(doc.querySelector('.pb-heute .pb-chip[data-art="dev"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(app._board.fuerAnsicht.art).toBe('heute');
  });
  it('Esc closes the view while it is open; the queue is back', async () => {
    const { app, doc, key, settle } = await boot();
    heuteKnopf(doc).click();
    await settle();
    expect(app._board.fuerAnsicht?.art).toBe('heute');
    await key('Escape');
    expect(app._board.fuerAnsicht).toBeNull();
    expect(doc.querySelector('.pb-heute')).toBeNull();
  });
  it('nothing today says so; a failed read keeps the last answer and says so', async () => {
    const a = await boot({ heute: { von: ts(5), eintraege: [] } });
    expect(heuteKnopf(a.doc).textContent).toBe('Heute (0)');
    heuteKnopf(a.doc).click();
    await a.settle();
    expect(a.doc.querySelector('.pb-heute .pb-note')!.textContent).toBe('Heute ist noch nichts gelaufen.');
    const b = await boot();
    b.app._apiJson = vi.fn(async () => null);
    await b.app._boardHeuteLaden();
    expect(b.app._board.heute.eintraege).toHaveLength(3);
    expect(b.app._board.heute.fehler).toBe(true);
  });
  it('server text only as text', async () => {
    const { doc, settle } = await boot({
      heute: {
        von: ts(5),
        eintraege: [{ ts: ts(1), art: 'dev', task: U(1), titel: '<b>x</b>', text: '<i>y</i>', wer: '<u>z</u>' }],
      },
    });
    heuteKnopf(doc).click();
    await settle();
    expect(doc.querySelector('.pb-heute-zeile b.pb-lf-titel')!.textContent).toBe('<b>x</b>');
    expect(doc.querySelector('.pb-heute-zeile i')).toBeNull();
    expect(doc.querySelector('.pb-heute-zeile u')).toBeNull();
  });
});

describe('W2: the list is read again every 5 minutes while "Für dich" is open', () => {
  it('started by the render (one timer, 5 min), reads the list again, cleared on close', async () => {
    const { app, uhr, state } = await boot();
    expect(uhr.ms).toBe(5 * 60 * 1000);
    expect(uhr.gestartet).toBe(1);
    const vorher = state.listen;
    uhr.fn!();
    await new Promise((r) => setTimeout(r, 0));
    expect(state.listen).toBe(vorher + 1);
    app._boardRenderFuer();
    expect(uhr.gestartet).toBe(1); // one timer, not one per render
    app.closeBoard();
    expect(uhr.geloescht).toBeGreaterThanOrEqual(1);
    expect(app._boardUhr).toBeNull();
  });
  it('cleared when another view takes over; a tick after the board is closed reads nothing', async () => {
    const { app, uhr, state } = await boot();
    app._boardSetView('baum');
    expect(app._boardUhr).toBeNull();
    const n = state.listen;
    uhr.fn!();
    await new Promise((r) => setTimeout(r, 0));
    expect(state.listen).toBe(n);
  });
  it('the timer also runs while a view of "Läuft gerade" or Heute is open (they belong to "Für dich")', async () => {
    const { app, settle, uhr } = await boot();
    app._boardHeuteOeffne();
    await settle();
    expect(app._boardUhr).not.toBeNull();
    expect(uhr.gestartet).toBe(1);
  });
});
