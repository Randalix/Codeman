/**
 * @fileoverview "Läuft gerade" in "Für dich" (C-1b, board-laeuft-ui.js): L1 the selection by the working light (an untouched card of
 * category `run` is not in it, an active card is, a stuck one is marked; the count line and the heading use the same selection, K1;
 * "hängt" = light "hängt" or active + category `stuck`, K2, also held to the server's `haengtKarte`), L2 the card view (who, the
 * leads from the card's GET, K4; the Stand box; light and last activity; the last 3 stations; "Im Baum zeigen" / "Karte öffnen"; no
 * button for approval; "Lädt …" and "Neu laden", K3), L3 the overview (count, grouping by agent and by department, stuck on top, a row
 * opens L2), Esc closes only an open view and not under a modal (K5). Text only: no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { haengtKarte, laeuftGerade } from '../src/board/board-stand.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `a8f9fe1a-b642-434a-bc4a-5906929ff${String(n).padStart(3, '0')}`;
const ts = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const amp = (wert: string, text = wert) => ({ wert, text });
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
  lastActivity: ts(5),
  ampel: amp('in_arbeit', 'in Arbeit'),
  standAnzeige: { quelle: 'stand', zeile: `Läuft: Sache ${n}`, stand: { laeuft: `Sache ${n}` }, chip: null },
  ...o,
});
const WARTET = k(9, {
  category: 'wait',
  ampel: amp('wartet_joe', 'wartet auf Joe'),
  wartet: { art: 'abnahme', text: 'Passt?', ts: ts(8), id: 'n9' },
});
const KARTEN = [
  WARTET,
  k(1), // aktiv
  k(2, { ampel: amp('geplant', 'geplant'), category: 'run' }), // unberührt, Kategorie run
  k(3, { category: 'stuck' }), // aktiv und still seit Tagen
  k(4, { ampel: amp('haengt', 'hängt'), category: 'stuck', owner: { name: 'w1', session: null }, abt: 'grafik' }),
  k(5, { owner: { name: 'w1', session: null }, abt: 'grafik' }),
];
const detail = (task: string) => ({
  card: KARTEN.find((c) => c.task === task),
  leitung: [
    { name: 'welt-leit', art: 'bereich' },
    { name: 'abt-leit', art: 'abteilung' },
  ],
  flow: {
    waitNodeId: null,
    notes: [],
    nodes: [
      { id: 'a', station: 'plan', title: 'Plan', ts: ts(40) },
      { id: 'b', station: 'fix', title: 'Fix eins', ts: ts(30) },
      { id: 'c', station: 'beleg', title: 'Beleg zwei', ts: ts(20) },
      { id: 'd', station: 'fix', title: 'Fix drei', ts: ts(10) },
      { id: 'e', station: 'abnahme', title: 'leer', empty: true },
    ],
  },
  kommentare: [],
  entscheidungen: [],
});

async function boot(opts: { cards?: unknown[]; detailFehler?: boolean } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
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
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp; window.__haengt = boardHaengt; window.__laeuft = boardLaeuft;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  const state = { fehler: !!opts.detailFehler, gets: [] as string[] };
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return {
        tw: { state: 'ok', fetchedAt: 0 },
        cards: opts.cards ?? KARTEN,
        projekte: [{ key: 'neon', name: 'Neon' }],
        standard: 'neon',
      };
    if (url.startsWith('/api/board/projekt/neon/karte'))
      return {
        projekt: 'neon',
        quelle: 'vorlaeufig',
        bereiche: [],
        ohneBereich: { meilensteine: [], karten: [] },
        zuordnung: {},
      };
    if (url.includes('/erledigt-tw')) return null;
    state.gets.push(url);
    if (state.fehler) return null;
    return detail(decodeURIComponent(url.split('/').pop()!));
  });
  app.openBoard();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 6; i++) await tick();
  // The board opens in the tree; this view is "Für dich".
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
  return { app, doc, win, key, settle, state };
}
const kopfZ = (doc: Document) => doc.querySelector('.pb-fuer-side h3 .pb-fuer-lk-kopf') as HTMLElement;
const links = (doc: Document) => [...doc.querySelectorAll('.pb-fuer-run .pb-fuer-lk')] as HTMLElement[];
const zn = (doc: Document) => [...doc.querySelectorAll('.pb-fuer-zn')].map((e) => e.textContent);

describe('L1: the selection by the working light', () => {
  it('an untouched card (category run, light geplant) is not in; active ones are; a stuck one is marked', async () => {
    const { doc } = await boot();
    const t = links(doc).map((l) => l.textContent);
    expect(t.some((x) => x?.includes('Karte 2'))).toBe(false);
    for (const n of [1, 3, 4, 5]) expect(t.some((x) => x?.includes(`Karte ${n}`))).toBe(true);
    expect(
      links(doc)
        .filter((l) => l.classList.contains('stuck'))
        .map((l) => l.textContent)
    ).toEqual([expect.stringContaining('Karte 3'), expect.stringContaining('Karte 4')]);
  });
  it('K1: the count line and the heading say the same numbers as the list', async () => {
    const { doc } = await boot();
    expect(kopfZ(doc).textContent).toBe('Läuft gerade (4)');
    expect(links(doc)).toHaveLength(4);
    expect(zn(doc)).toContain('4laufen');
    expect(zn(doc)).toContain('2hängt');
  });
  it('K2: "hängt" is the light or active + category stuck; the browser twin and the server rule agree on every row', async () => {
    const { win } = await boot();
    const rows: [string, string][] = [];
    for (const w of ['wartet_joe', 'abgenommen', 'geparkt', 'fertig', 'wartet', 'in_arbeit', 'geplant', 'haengt'])
      for (const cat of ['run', 'stuck', 'plan', 'wait', 'ok']) rows.push([w, cat]);
    for (const [w, cat] of rows) {
      expect(win.__haengt({ ampel: { wert: w }, category: cat }), `${w}/${cat}`).toBe(
        haengtKarte({ wert: w } as never, cat)
      );
      expect(win.__laeuft({ ampel: { wert: w }, category: cat }), `${w}/${cat}`).toBe(
        laeuftGerade({ wert: w } as never, cat)
      );
    }
    expect(haengtKarte({ wert: 'in_arbeit' }, 'stuck')).toBe(true);
    expect(haengtKarte({ wert: 'geplant' }, 'stuck')).toBe(false);
    expect(haengtKarte({ wert: 'wartet_joe' }, 'stuck')).toBe(false);
  });
  it('a card that waits for Joe is not in "Läuft gerade"', async () => {
    const { doc } = await boot();
    expect(links(doc).some((l) => l.textContent?.includes('Karte 9'))).toBe(false);
  });
});

describe('L2: the card view', () => {
  it('a click opens the view in the main area: who, leads, Stand box, light, activity, the last 3 stations', async () => {
    const { doc, settle, state } = await boot();
    links(doc)[0].click();
    await settle();
    const main = doc.querySelector('.pb-fuer-main')!;
    expect(main.querySelector('.pb-lf-karte')).not.toBeNull();
    expect(main.querySelector('h2')!.textContent).toMatch(/Karte \d/);
    expect(main.querySelector('.pb-lf-wer')!.textContent).toContain('Abteilung welt');
    expect(main.querySelector('.pb-lf-wer')!.textContent).toContain(
      'Leitung welt-leit (Bereich), abt-leit (Abteilung)'
    );
    expect(main.querySelector('.pb-stand')).not.toBeNull();
    expect(main.querySelector('.pb-ampel')!.textContent).toBe('in Arbeit');
    expect(main.querySelector('.pb-lf-meta')!.textContent).toContain('Letzte Aktivität');
    const st = [...main.querySelectorAll('.pb-lf-station')].map((e) => e.textContent);
    expect(st).toHaveLength(3);
    expect(st[0]).toContain('Fix drei');
    expect(st.join('|')).not.toContain('Plan');
    expect(state.gets.length).toBeGreaterThanOrEqual(1);
  });
  it('no button of Joe (approve, rework, decide) in the view; "Im Baum zeigen" calls today\'s behaviour', async () => {
    const { doc, app, settle } = await boot();
    links(doc)[0].click();
    await settle();
    const main = doc.querySelector('.pb-fuer-main')!;
    expect(main.querySelector('#pbFuerApprove, .pb-ent-bestaetigen, #pbReason')).toBeNull();
    const texte = [...main.querySelectorAll('button')].map((b) => b.textContent);
    expect(texte).toEqual(expect.arrayContaining(['Im Baum zeigen']));
    expect(texte.some((t) => /abnehmen|nachbessern|bestätigen/i.test(t ?? ''))).toBe(false);
    const spy = vi.spyOn(app, '_boardFuerShowInProject').mockImplementation(() => {});
    [...main.querySelectorAll('button')].find((b) => b.textContent === 'Im Baum zeigen')!.click();
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('a8f9fe1a'));
  });
  it('"Karte öffnen" only when the full view exists', async () => {
    const { doc, app, settle } = await boot();
    app._boardPunktZurKarte = vi.fn();
    links(doc)[0].click();
    await settle();
    const b = [...doc.querySelectorAll('.pb-lf-knoepfe button')].find(
      (x) => x.textContent === 'Karte öffnen'
    ) as HTMLElement;
    expect(b).toBeDefined();
    b.click();
    expect(app._boardPunktZurKarte).toHaveBeenCalled();
    delete app._boardPunktZurKarte;
    app._boardRenderFuer();
    expect([...doc.querySelectorAll('.pb-lf-knoepfe button')].some((x) => x.textContent === 'Karte öffnen')).toBe(
      false
    );
  });
  it('K4: a card without a known lead shows none (nothing is guessed)', async () => {
    const { doc, app, settle } = await boot();
    app._apiJson = vi.fn(async (url: string) => ({
      ...detail(decodeURIComponent(url.split('/').pop()!)),
      leitung: [],
    }));
    links(doc)[0].click();
    await settle();
    expect(doc.querySelector('.pb-lf-wer')!.textContent).not.toContain('Leitung');
  });
  it('K3: "Lädt …" while the GET is out; on an error "Neu laden", which loads again', async () => {
    const { doc, app, settle, state } = await boot({ detailFehler: true });
    links(doc)[0].click();
    await settle();
    expect(doc.querySelector('.pb-lf-fehler')!.textContent).toContain('Neu laden');
    expect(doc.querySelector('.pb-stand')).toBeNull();
    state.fehler = false;
    (doc.querySelector('.pb-lf-fehler button') as HTMLElement).click();
    await settle();
    expect(doc.querySelector('.pb-lf-fehler')).toBeNull();
    expect(doc.querySelector('.pb-stand')).not.toBeNull();
    let release!: (v: unknown) => void;
    app._apiJson = vi.fn(() => new Promise((r) => (release = r)));
    app._board.laeuftDetail = {};
    app._boardRenderFuer();
    app._boardLaeuftLade(app._board.fuerAnsicht.task);
    app._boardRenderFuer();
    expect(doc.querySelector('.pb-lf-laedt')!.textContent).toBe('Lädt …');
    release(null);
  });
  it('Esc goes back to the queue, which stays where it was', async () => {
    const { doc, app, key } = await boot();
    const vorher = app._board.task;
    links(doc)[0].click();
    await key('Escape');
    expect(doc.querySelector('.pb-lf-karte')).toBeNull();
    expect(app._board.fuerAnsicht).toBeNull();
    expect(app._board.task).toBe(vorher);
    expect(app._board.open).toBe(true);
  });
  it('K5: Esc under a modal (the lightbox) closes the modal, not the view; the view stays', async () => {
    const { doc, app, key } = await boot();
    links(doc)[0].click();
    await key('x');
    app._boardOpenLightbox?.([{ src: '/x.png', mime: 'image/png' }], 0);
    expect(app._boardModalEl).toBeTruthy();
    await key('Escape');
    expect(app._boardModalEl).toBeFalsy();
    expect(app._board.fuerAnsicht).not.toBeNull();
    expect(doc.querySelector('.pb-lf-karte')).not.toBeNull();
    await key('Escape');
    expect(app._board.fuerAnsicht).toBeNull();
  });
  it('Esc with no view open does not touch anything of this module (the board closes as before)', async () => {
    const { app, key } = await boot();
    await key('Escape');
    expect(app._board.open).toBe(false);
  });
  it('the queue keys do not act on the hidden card while a view is open', async () => {
    const { doc, app, key } = await boot();
    links(doc)[0].click();
    const task = app._board.task;
    await key('j');
    await key('a');
    expect(app._board.task).toBe(task);
    expect(doc.querySelector('.pb-lf-karte')).not.toBeNull();
  });
});

describe('L3: the overview', () => {
  const open = async (o: Awaited<ReturnType<typeof boot>>) => {
    kopfZ(o.doc).click();
    await o.settle();
  };
  it('the heading shows the number and opens the overview; default by agent, groups with head and count', async () => {
    const o = await boot();
    await open(o);
    const main = o.doc.querySelector('.pb-fuer-main')!;
    expect(main.querySelector('h2')!.textContent).toBe('Läuft gerade (4)');
    const heads = [...main.querySelectorAll('.pb-lf-gruppe h3')].map((h) => h.textContent);
    expect(heads).toEqual(['w1 (3)', 'w3 (1)']);
    expect(main.querySelector('.pb-chip.on')!.textContent).toBe('nach Agent');
  });
  it('by department; the switch changes the grouping', async () => {
    const o = await boot();
    await open(o);
    (
      [...o.doc.querySelectorAll('.pb-lf-schalter button')].find(
        (b) => b.textContent === 'nach Abteilung'
      ) as HTMLElement
    ).click();
    await o.settle();
    expect([...o.doc.querySelectorAll('.pb-lf-gruppe h3')].map((h) => h.textContent)).toEqual([
      'grafik (2)',
      'welt (2)',
    ]);
    expect(o.doc.querySelector('.pb-chip.on')!.textContent).toBe('nach Abteilung');
  });
  it('stuck cards are marked and on top of each group', async () => {
    const o = await boot();
    await open(o);
    const w1 = o.doc.querySelector('.pb-lf-gruppe[data-gruppe="w1"]')!;
    const zeilen = [...w1.querySelectorAll('.pb-lf-zeile')];
    expect(zeilen.map((z) => z.classList.contains('haengt'))).toEqual([true, false, false]);
    expect(zeilen[0].textContent).toContain('Karte 4');
    expect(zeilen[0].querySelector('.pb-lf-haengt')!.textContent).toBe('hängt');
    expect(zeilen[0].querySelector('.pb-ampel')).not.toBeNull();
    expect(zeilen[1].querySelector('.pb-stand-text')!.textContent).toMatch(/^Läuft: Sache [15]$/);
    expect(zeilen[1].textContent).toContain('Letzte Änderung');
  });
  it('a row opens the card view; Zurück leads back to the overview', async () => {
    const o = await boot();
    await open(o);
    (o.doc.querySelector('.pb-lf-gruppe[data-gruppe="w3"] .pb-lf-zeile') as HTMLElement).click();
    await o.settle();
    expect(o.doc.querySelector('.pb-lf-karte')).not.toBeNull();
    expect(o.doc.querySelector('.pb-lf-zurueck')!.textContent).toBe('← Übersicht');
    (o.doc.querySelector('.pb-lf-zurueck') as HTMLElement).click();
    await o.settle();
    expect(o.doc.querySelector('.pb-lf-gruppe')).not.toBeNull();
    expect(o.doc.querySelector('.pb-lf-karte')).toBeNull();
  });
  it('nothing running: the heading says 0 and the list says so', async () => {
    const o = await boot({ cards: [k(2, { ampel: amp('geplant', 'geplant') })] });
    expect(kopfZ(o.doc).textContent).toBe('Läuft gerade (0)');
    await open(o);
    expect(o.doc.querySelector('.pb-lf')!.textContent).toContain('Gerade läuft nichts.');
  });
  it('a click on a card of the queue leaves the view', async () => {
    const o = await boot();
    await open(o);
    (o.doc.querySelector('.pb-fuer-mini') as HTMLElement)?.click();
    await o.settle();
    expect(o.app._board.fuerAnsicht).toBeNull();
  });
});

describe('rules', () => {
  it('no innerHTML in the module; titles with markup stay text', async () => {
    expect(read('board-laeuft-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML/);
    const { doc, settle } = await boot({ cards: [k(1, { title: '<img src=x onerror=alert(1)>' })] });
    kopfZ(doc).click();
    await settle();
    expect(doc.querySelector('.pb-lf img')).toBeNull();
    expect(doc.querySelector('.pb-lf-titel')!.textContent).toBe('<img src=x onerror=alert(1)>');
  });
  it('the module is loaded by the page after board-stand-ui.js; colours only from the board variables', () => {
    const html = read('index.html');
    expect(html.indexOf('board-laeuft-ui.js')).toBeGreaterThan(html.indexOf('board-stand-ui.js'));
    const css = read('board.css');
    const teil = css.slice(css.indexOf('/* ── C-1b'));
    expect(teil.length).toBeGreaterThan(100);
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
});
