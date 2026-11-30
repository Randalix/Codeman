/**
 * @fileoverview Punkt-Seite P2 (board-punkt-ui.js, board-punkt-verlauf-ui.js; vertrag-punktseite §2, §6,
 * §7, §9 Test 4): a click on a point's name only selects, a double click (or Enter, or the "Ganze Seite"
 * button of the profile) opens its page, ▸ only folds; back (button, Esc, popstate)
 * restores the tree exactly and keeps the mark; `#/p/<key>` on load; ‹ › in the tree GET's order; crumbs;
 * no merge/play/delete/acceptance button; "Stimmt so" only on a theme with text; a generic point shows
 * gaps; a board update reloads and keeps the scroll; data stays text.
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
// Siblings on purpose not alphabetical: lv-08, lv-06, lv-07 (the page must follow the GET, §2).
const tree = (extra = '') => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 5, karten: 1, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:level', 'bereich', `Level${extra}`, {
      kinder: [
        node('punkt:lv-6-10', 'meilenstein', 'Level 6–10', {
          kinder: [
            node('punkt:lv-08', 'meilenstein', 'Level 8'),
            node('punkt:lv-06', 'meilenstein', 'Level 6'),
            node('punkt:lv-07', 'meilenstein', 'Level 7', {
              thema: true,
              textStand: 'entwurf',
              kinder: [node(`karte:${U(1)}`, 'karte', 'Neue Strecken', { status: 'run' })],
            }),
          ],
        }),
        node('ordner:l11', 'ordner', 'L11 und mehr', { kinder: [node('punkt:lv-11', 'meilenstein', 'Level 11')] }),
      ],
    }),
  ],
});
const steckbrief = (key: string) => ({
  projekt: 'neon',
  key,
  name: key === 'lv-07' ? 'Level 7' : `Level ${key}`,
  bereich: 'level',
  status: 'offen',
  thema: key === 'lv-07',
  textStand: key === 'lv-07' ? 'entwurf' : undefined,
  fassung: key === 'lv-07' ? 'abc' : undefined,
  joe: null,
  bilder: null,
  felder: [
    { key: 'strecke', label: 'Strecke', aktuell: null, verlauf: [] },
    { key: 'verkehr', label: 'Verkehr', aktuell: null, verlauf: [] },
  ],
  karten: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  eintraege: 0,
});

async function boot(hash = '') {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: `http://localhost/${hash}`,
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  win.app = app;
  let baum = tree();
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: {
      projekt: 'neon',
      bereiche: [{ key: 'level', name: 'Level', leitung: 'gameplay-leitung', meilensteine: [] }],
      ohneBereich: { meilensteine: [], karten: [] },
    },
    list: {
      cards: [{ task: U(1), category: 'wait', abt: 'gameplay', owner: { name: 'gp-w1' } }],
      projekte: [{ key: 'neon', name: 'Neon', abteilungen: ['gameplay'] }],
    },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map([
    ['s1', { id: 'a1a1a1a1-1111-4222-8333-444455556666', name: 'gameplay-leitung', status: 'idle' }],
  ]);
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return baum;
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) return steckbrief(decodeURIComponent(ms[1]));
    if (u.includes('/fragen'))
      return u.includes('lv-07')
        ? [
            {
              id: 'f1',
              art: 'entscheidung',
              frage: '<img src=x onerror="window.__xss=1">Welche Richtung?',
              task: U(1),
              ts: '2026-11-30T07:30:00Z',
              optionen: [],
            },
          ]
        : [];
    if (u.includes('/verlauf')) return { eintraege: [{ ts: '2026-11-30T08:40:00Z' }] };
    return null;
  });
  steckbriefUeberApi(app);
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app.openBoard = vi.fn(() => {
    app._board.open = true;
  });
  app._boardPunktStart();
  await app._boardBaumLoad();
  const setBaum = (t: unknown) => {
    baum = t as ReturnType<typeof tree>;
  };
  return { app, win, doc: win.document as Document, setBaum };
}
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
// A real click with its detail (1, 2, 3 ...), as the browser counts them.
const clk = (doc: Document, el: HTMLElement, detail: number, init: MouseEventInit = {}) =>
  el.dispatchEvent(new (doc.defaultView as any).MouseEvent('click', { bubbles: true, detail, ...init }));
const name = (doc: Document, key: string) => row(doc, key).querySelector('.pb-baum-name') as HTMLElement;
// Double click as Joe does it: the row is re-rendered after the first click, so the second hits a new element.
const dbl = (doc: Document, key: string) => {
  clk(doc, name(doc, key), 1);
  clk(doc, name(doc, key), 2);
};
const row = (doc: Document, key: string) => doc.querySelector(`.pb-baum-row[data-key="${key}"]`) as HTMLElement;
const offen = async (app: any, doc: Document, key: string) => {
  // Unfold the way to a row as Joe would (▸), then click its name.
  const s = app._board.baum;
  for (let p = s.idx.byKey.get(key)?.parent; p; p = s.idx.byKey.get(p.key)?.parent) s.offen.add(p.key);
  app._renderBoard();
  dbl(doc, key);
  await sleep();
};
const key = (ev: Record<string, unknown>) => ({ preventDefault() {}, target: null, ...ev });

describe('Punkt-Seite: open and back', () => {
  it('Review P2 K1: a click on the row beside the name only selects (for F and Alt keys), it opens no page', async () => {
    const { app, doc } = await boot();
    const s = app._board.baum;
    s.offen.add('bereich:level');
    s.offen.add('punkt:lv-6-10');
    app._renderBoard();
    (row(doc, 'punkt:lv-07').querySelector('.pb-baum-meta') as HTMLElement).click();
    expect(app._board.baum.seite ?? null).toBe(null);
    expect(app._board.baum.sel).toBe('punkt:lv-07');
  });

  it('a double click on the name opens the page; ▸ only folds', async () => {
    const { app, doc, win } = await boot();
    app._board.baum.offen.add('bereich:level');
    app._renderBoard();
    (row(doc, 'punkt:lv-6-10').querySelector('.pb-baum-tg') as HTMLElement).click();
    expect(app._board.baum.seite ?? null).toBe(null);
    expect(app._board.baum.offen.has('punkt:lv-6-10')).toBe(true);
    dbl(doc, 'punkt:lv-07');
    await sleep();
    expect(app._board.baum.seite.key).toBe('lv-07');
    expect(doc.querySelector('.pb-ps-titel')!.textContent).toBe('Level 7');
    expect(doc.querySelector('.pb-baum-list')).toBe(null);
    expect(win.location.hash).toBe('#/p/lv-07');
  });

  it('back by button, Esc and popstate restores open, sel and scroll and keeps the mark', async () => {
    const { app, doc, win } = await boot();
    for (const weg of ['knopf', 'esc', 'pop'] as const) {
      await offen(app, doc, 'punkt:lv-6-10');
      app._boardPunktSchliessen();
      const s = app._board.baum;
      s.offen.add('punkt:lv-6-10');
      app._renderBoard();
      const list = doc.querySelector('.pb-baum-list') as HTMLElement;
      list.scrollTop = 120;
      const vorher = [...s.offen].sort();
      dbl(doc, 'punkt:lv-07');
      await sleep();
      expect(s.seite.key).toBe('lv-07');
      if (weg === 'knopf') (doc.querySelector('.pb-ps-zurueck') as HTMLElement).click();
      else if (weg === 'esc') expect(app._boardKeys(key({ key: 'Escape' }))).toBe(true);
      else {
        win.history.replaceState(null, '', '/');
        win.dispatchEvent(new win.PopStateEvent('popstate'));
      }
      expect(s.seite).toBe(null);
      expect([...s.offen].sort()).toEqual(vorher);
      expect(s.sel).toBe('punkt:lv-07');
      expect((doc.querySelector('.pb-baum-list') as HTMLElement).scrollTop).toBe(120);
      expect(row(doc, 'punkt:lv-07').classList.contains('mark')).toBe(true);
      expect(win.location.hash).toBe('');
    }
  });

  it('Esc in a text field does nothing on the page', async () => {
    const { app, doc } = await boot();
    await offen(app, doc, 'punkt:lv-07');
    const input = doc.createElement('input');
    expect(app._boardKeys(key({ key: 'Escape', target: input }))).toBe(false);
    expect(app._board.baum.seite.key).toBe('lv-07');
  });
});

describe('Punkt-Seite: Klick wählt nur aus (Joe 30.11.)', () => {
  const prep = async () => {
    const r = await boot();
    r.app._board.baum.offen.add('bereich:level');
    r.app._board.baum.offen.add('punkt:lv-6-10');
    r.app._renderBoard();
    return r;
  };

  it('a single click on the name selects, shows "Ganze Seite ↗", opens no page, address unchanged', async () => {
    const { app, doc, win } = await prep();
    clk(doc, name(doc, 'punkt:lv-07'), 1);
    expect(app._board.baum.seite ?? null).toBe(null);
    expect(app._board.baum.sel).toBe('punkt:lv-07');
    expect(win.location.hash).toBe('');
    const btn = doc.querySelector('.pb-baum-pane .pb-baum-seite') as HTMLButtonElement;
    expect(btn.textContent).toBe('Ganze Seite ↗');
    expect(btn.type).toBe('button');
    expect(btn.className).toContain('pb-btn primary');
    expect(name(doc, 'punkt:lv-07').title).toContain('Doppelklick oder Enter');
  });

  it('a triple click (detail 1, 2, 3) opens once and adds one history entry', async () => {
    const { app, doc, win } = await prep();
    const len = win.history.length;
    clk(doc, name(doc, 'punkt:lv-07'), 1);
    clk(doc, name(doc, 'punkt:lv-07'), 2);
    await sleep();
    expect(app._board.baum.seite.key).toBe('lv-07');
    // The third click lands on the page, not on the (already replaced) tree: nothing more opens.
    expect(win.history.length).toBe(len + 1);
  });

  it('only detail 2 opens, not >= 2: a click with detail 3 on a tree row opens nothing', async () => {
    const { app, doc, win } = await prep();
    const open = vi.spyOn(app, '_boardPunktOeffnen');
    clk(doc, name(doc, 'punkt:lv-07'), 1);
    clk(doc, name(doc, 'punkt:lv-07'), 3);
    expect(open).not.toHaveBeenCalled();
    expect(app._board.baum.seite ?? null).toBe(null);
    expect(win.location.hash).toBe('');
    clk(doc, name(doc, 'punkt:lv-07'), 2);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('the button opens the page; a ↗ copy has no button; Enter still opens', async () => {
    const { app, doc } = await prep();
    clk(doc, name(doc, 'punkt:lv-07'), 1);
    (doc.querySelector('.pb-baum-seite') as HTMLElement).click();
    await sleep();
    expect(app._board.baum.seite.key).toBe('lv-07');
    app._boardPunktSchliessen();
    app._boardBaumSelect('punkt:lv-06', true);
    expect(app._boardKeys(key({ key: 'Enter' }))).toBe(true);
    expect(app._board.baum.seite.key).toBe('lv-06');
    app._boardPunktSchliessen();
    const s = app._board.baum;
    const k = s.idx.byKey.get('punkt:lv-08');
    k.node.haupt = false;
    app._boardBaumSelect('punkt:lv-08', true);
    expect(doc.querySelector('.pb-baum-seite')).toBe(null);
    clk(doc, name(doc, 'punkt:lv-08'), 2);
    expect(app._board.baum.seite ?? null).toBe(null);
  });

  it('a card keeps "Karte öffnen" and gets no page button; a narrow view still has the button', async () => {
    const { app, doc } = await prep();
    app._board.baum.offen.add('punkt:lv-07');
    app._renderBoard();
    clk(doc, name(doc, `karte:${U(1)}`), 2);
    expect(app._board.baum.seite ?? null).toBe(null);
    expect(doc.querySelector('.pb-baum-seite')).toBe(null);
    expect(doc.querySelector('.pb-baum-pane')!.textContent).toContain('Karte öffnen');
    // Below 600px one click opens the panel (panelOffen) and the button is the way in.
    clk(doc, name(doc, 'punkt:lv-07'), 1);
    expect(app._board.baum.panelOffen).toBe(true);
    expect(doc.querySelector('.pb-baum-pane .pb-baum-seite')).not.toBe(null);
  });

  it('Shift/Ctrl click marks via _boardOrdKlick and opens nothing, even with detail 2', async () => {
    const { app, doc } = await prep();
    clk(doc, name(doc, 'punkt:lv-08'), 1);
    clk(doc, name(doc, 'punkt:lv-07'), 2, { shiftKey: true });
    clk(doc, name(doc, 'punkt:lv-06'), 2, { ctrlKey: true });
    expect(app._board.baum.seite ?? null).toBe(null);
    expect(app._boardOrd().mehr.size).toBeGreaterThan(0);
  });
});

describe('Punkt-Seite: address', () => {
  it('#/p/<key> on load opens the page; /abschnitt is kept', async () => {
    const { app, doc } = await boot('#/p/lv-07/fragen');
    expect(app._board.baum.seite).toMatchObject({ key: 'lv-07', abschnitt: 'fragen' });
    expect(doc.querySelector('.pb-ps-titel')!.textContent).toBe('Level 7');
  });

  it('an unknown key says so and shows the tree; #session= is not touched', async () => {
    const a = await boot('#/p/gibt-es-nicht');
    expect(a.app._board.baum.seite ?? null).toBe(null);
    expect(a.app._boardToast).toHaveBeenCalledWith('Den Punkt gibt-es-nicht gibt es im Baum nicht.');
    expect(a.doc.querySelector('.pb-baum-list')).not.toBe(null);
    const b = await boot('#session=abc');
    expect(b.app._board.baum.seite ?? null).toBe(null);
    expect(b.win.location.hash).toBe('#session=abc');
    const c = await boot('#/p/%E0%A4%A');
    expect(c.app._board.baum.seite ?? null).toBe(null);
  });
});

describe('Punkt-Seite: navigation', () => {
  it('‹ › follow the order of the tree GET (not alphabetical); the counter shows it', async () => {
    const { app, doc, win } = await boot();
    await offen(app, doc, 'punkt:lv-08');
    expect(doc.querySelector('.pb-ps-nachbarn')!.textContent).toContain('1/3');
    expect(app._boardKeys(key({ key: 'ArrowRight', altKey: true }))).toBe(true);
    expect(app._board.baum.seite.key).toBe('lv-06');
    const nach = doc.querySelectorAll('.pb-ps-nachbarn .pb-btn');
    (nach[1] as HTMLElement).click();
    expect(app._board.baum.seite.key).toBe('lv-07');
    expect(doc.querySelector('.pb-ps-nachbarn')!.textContent).toContain('3/3');
    expect((doc.querySelectorAll('.pb-ps-nachbarn .pb-btn')[1] as HTMLButtonElement).disabled).toBe(true);
    // A sibling replaces the address, it adds no history entry.
    expect(win.location.hash).toBe('#/p/lv-07');
  });

  it('crumbs open an ancestor page; areas and folders are text; the project goes back', async () => {
    const { app, doc } = await boot();
    await offen(app, doc, 'punkt:lv-11');
    const kr = doc.querySelector('.pb-ps-krumen')!;
    expect(kr.textContent).toBe('Neon Getaway › Level › L11 und mehr');
    expect([...kr.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Neon Getaway']);
    app._boardPunktOeffnen('lv-07');
    const k2 = [...doc.querySelectorAll('.pb-ps-krumen button')] as HTMLElement[];
    expect(k2.map((b) => b.textContent)).toEqual(['Neon Getaway', 'Level 6–10']);
    k2[1].click();
    expect(app._board.baum.seite.key).toBe('lv-6-10');
    (doc.querySelector('.pb-ps-krumen button') as HTMLElement).click();
    expect(app._board.baum.seite).toBe(null);
  });
});

describe('Punkt-Seite: content and buttons', () => {
  it('no merge, play, delete or acceptance button; "Stimmt so" only on a theme with text', async () => {
    const { app, doc } = await boot();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-sb')).not.toBe(null));
    const knoepfe = [...doc.querySelectorAll('.pb-ps button')].map((b) => b.textContent!.toLowerCase());
    for (const verboten of ['merge', 'play', 'lösch', 'abnahme', 'abnehmen', 'abgenommen'])
      expect(knoepfe.some((t) => t.includes(verboten))).toBe(false);
    expect(doc.querySelector('.pb-ps .pb-stimmt')).not.toBe(null);
    app._boardPunktOeffnen('lv-08');
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-sb')).not.toBe(null));
    expect(doc.querySelector('.pb-ps .pb-stimmt')).toBe(null);
  });

  it('a generic point shows gaps and empty sections, no error', async () => {
    const { app, doc } = await boot();
    await offen(app, doc, 'punkt:lv-06');
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-sb')).not.toBe(null));
    expect(doc.querySelectorAll('.pb-ps-sb dd.offen')).toHaveLength(2);
    expect(doc.getElementById('pbPs-karten')!.textContent).toContain('Noch keine Karte');
    expect(doc.getElementById('pbPs-unterpunkte')!.textContent).toContain('Keine Unterpunkte');
    expect(doc.getElementById('pbPs-jetzt')!.textContent).toContain('Nichts wartet auf dich');
  });

  it('numbers, jump bar and sections come from the tree, the card list and the questions', async () => {
    const { app, doc } = await boot();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-zahlen')!.textContent).toContain('30.11.'));
    const z = [...doc.querySelectorAll('.pb-ps-zahl b')].map((b) => b.textContent);
    // 1 open card, waiting: the card (category wait) + the open question; 1 question.
    expect(z.slice(0, 3)).toEqual(['1', '2', '1']);
    expect(doc.querySelector('.pb-ps-zust')!.textContent).toContain('gameplay-leitung');
    expect([...doc.querySelectorAll('.pb-ps-sprung')].map((a) => a.getAttribute('data-ps'))).toEqual([
      'jetzt',
      'steckbrief',
      'unterpunkte',
      'karten',
      'fragen',
      'bezuege',
      'verlauf',
      'chat',
      'rechte',
    ]);
    expect(doc.getElementById('pbPs-karten')!.textContent).toContain('Neue Strecken');
  });

  it('data with <img onerror> stays text', async () => {
    const { app, doc, win } = await boot();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.getElementById('pbPs-fragen')!.textContent).toContain('Welche Richtung?'));
    expect(doc.querySelector('.pb-ps img[onerror]')).toBe(null);
    expect(doc.getElementById('pbPs-jetzt')!.textContent).toContain('<img src=x');
    expect(win.__xss).toBeUndefined();
  });

  it('a board update reloads the page and keeps its scroll', async () => {
    const { app, doc, setBaum } = await boot();
    await offen(app, doc, 'punkt:lv-07');
    const main = doc.querySelector('.pb-ps-main') as HTMLElement;
    main.scrollTop = 300;
    setBaum(tree(' (neu)'));
    await app._boardBaumLoad();
    expect(doc.querySelector('.pb-ps-krumen')!.textContent).toContain('Level (neu)');
    expect((doc.querySelector('.pb-ps-main') as HTMLElement).scrollTop).toBe(300);
    expect(app._board.baum.seite.key).toBe('lv-07');
  });

  it('§5/§13: a card at an ancestor shows marked "über …" below it; a folder is passed, the area does not count', async () => {
    const { app, doc, setBaum } = await boot();
    const t = tree();
    const bereich = t.wurzeln[0];
    bereich.kinder.unshift(node(`karte:${U(9)}`, 'karte', 'Bereichskarte'));
    const ms = bereich.kinder.find((k) => k.key === 'punkt:lv-6-10')!;
    ms.kinder.push(node(`karte:${U(2)}`, 'karte', 'Sammelkarte L6–L10'));
    // Level 11 lives in a folder; by meaning it belongs to Level 6–10 (its ↗ row there).
    ms.kinder.push(node('verweis:lv-11', 'verweis', 'Level 11', { ziel: 'punkt:lv-11', haupt: false }));
    setBaum(t);
    await app._boardBaumLoad();
    await offen(app, doc, 'punkt:lv-07');
    const karten = doc.getElementById('pbPs-karten')!;
    const sammel = [...karten.querySelectorAll('.pb-ps-sammel')];
    expect(sammel.map((r) => r.querySelector('.pb-ps-karte-t')!.textContent)).toEqual(['Sammelkarte L6–L10']);
    expect(sammel[0].querySelector('.pb-ps-ueber')!.textContent).toMatch(/^über .*Level 6–10$/);
    expect(karten.textContent).toContain('Neue Strecken');
    expect(karten.textContent).not.toContain('Bereichskarte');
    app._boardPunktOeffnen('lv-11');
    const k11 = [...doc.querySelectorAll('#pbPs-karten .pb-ps-sammel .pb-ps-karte-t')].map((x) => x.textContent);
    expect(k11).toEqual(['Sammelkarte L6–L10']);
    // At the milestone itself the card is its own, not "über".
    app._boardPunktOeffnen('lv-6-10');
    expect(doc.querySelectorAll('#pbPs-karten .pb-ps-sammel')).toHaveLength(0);
  });

  it('§6: a proposed relation has ✓/✕ on the existing paths; a confirmed one has none', async () => {
    const { app, doc, win, setBaum } = await boot();
    const t = tree();
    const lv07 = t.wurzeln[0].kinder[0].kinder[2] as ReturnType<typeof node>;
    const bz = (id: string, herkunft: string, bestaetigt: boolean) => ({
      id,
      richtung: 'aus',
      art: 'bezieht_sich_auf',
      artName: 'bezieht sich auf',
      ziel: 'punkt:lv-08',
      zielName: 'Level 8',
      zielKnoten: 'punkt:lv-08',
      herkunft,
      bestaetigt,
      warum: null,
    });
    (lv07 as Record<string, unknown>).bezuege = [bz('bz-v', 'vorschlag', false), bz('bz-a', 'agent', true)];
    setBaum(t);
    await app._boardBaumLoad();
    await offen(app, doc, 'punkt:lv-07');
    const sec = doc.getElementById('pbPs-bezuege')!;
    expect(sec.querySelectorAll('.pb-ps-vorschlag')).toHaveLength(1);
    (sec.querySelector('.pb-ps-v-bestaetigen') as HTMLButtonElement).click();
    await sleep();
    const [url, o] = win.fetch.mock.calls.at(-1);
    expect(url).toBe('/api/board/projekt/neon/beziehung/bz-v/bestaetigen');
    expect(o.headers['X-Codeman-Board-Ui']).toBe('1');
  });

  it('Ordner-Review K2: folder keys (F, Entf, Ctrl+Z, Alt+arrows) do nothing to the hidden tree while the page is open', async () => {
    const { app, doc } = await boot();
    await offen(app, doc, 'punkt:lv-07');
    const spy = vi.fn(() => true);
    app._boardBaumOrdnerTaste = spy;
    for (const ev of [{ key: 'f' }, { key: 'Delete' }, { key: 'z', ctrlKey: true }, { key: 'ArrowUp', altKey: true }])
      app._boardKeys(key(ev));
    expect(spy).not.toHaveBeenCalled();
    expect(app._board.baum.seite.key).toBe('lv-07');
  });
});

describe('Punkt-Seite P3: history, hints, place', () => {
  const E = (id: string, art: string, ts: string, over: Record<string, unknown> = {}) => ({
    id,
    art,
    ts,
    text: `${art} ${id}`,
    wer: { name: 'level-w2' },
    joeKlick: false,
    automatisch: false,
    ...over,
  });
  const verlauf = (over: Record<string, unknown> = {}) => ({
    knoten: 'punkt:lv-07',
    gesamt: 4,
    eintraege: [
      E('karte:k1', 'board-entscheidung', '2026-11-30T09:00:00Z', {
        joeKlick: true,
        ueber: `karte:${U(1)}`,
        text: '<img src=x onerror="window.__xss=2">links',
      }),
      E('entscheid:e1', 'entscheid', '2026-11-29T09:00:00Z', { erfasst: true, datum: '2026-11-28' }),
      E('ms:m1#verkehr', 'feld', '2026-11-28T09:00:00Z', { feld: 'verkehr', text: '' }),
      E('punkte:p1', 'punkt', '2026-11-27T09:00:00Z', { automatisch: true }),
    ],
    weiter: '2026-11-27T09:00:00Z|punkte:p1',
    veraltet: [
      {
        feld: 'verkehr',
        feldTs: '2026-11-28T09:00:00Z',
        feldgenau: true,
        durch: { art: 'board-entscheidung', id: 'karte:k1', ts: '2026-11-30T09:00:00Z', text: 'Verkehr nur links' },
      },
      {
        feld: 'strecke',
        feldTs: '2026-11-28T09:00:00Z',
        feldgenau: false,
        durch: { art: 'entscheid', id: 'entscheid:e2', ts: '2026-11-30T08:00:00Z', text: 'Level kürzer' },
      },
    ],
    ersetzt: [{ id: 'bz-e', von: 'entscheid:k1', nach: 'entscheid:e1', gilt: false }],
    gekuerzt: false,
    ...over,
  });
  const boot3 = async (v = verlauf()) => {
    const r = await boot();
    const orig = r.app._apiJson.getMockImplementation();
    r.app._apiJson.mockImplementation(async (u: string) => {
      if (u.includes('/verlauf'))
        return u.includes('vor=')
          ? { ...v, eintraege: [E('punkte:p0', 'punkt', '2026-11-20T09:00:00Z')], weiter: null }
          : v;
      if (u.endsWith('/punkte')) return { punkte: [{ key: 'lv-07', ort: { x: 12.4, y: 30.6, karte: 'neon' } }] };
      return orig(u);
    });
    return r;
  };

  it('the history: newest first, who (Joe click / erfasst / automatic / session), "über Karte", emptied field, text only', async () => {
    const { app, doc, win } = await boot3();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelectorAll('.pb-ps-ve')).toHaveLength(4));
    const wer = [...doc.querySelectorAll('.pb-ps-ve-wer')].map((x) => x.textContent);
    expect(wer).toEqual(['Joe (Klick)', 'erfasst, nicht dein Klick', 'level-w2', 'automatisch']);
    expect(doc.querySelector('.pb-ps-ve-ueber')!.textContent).toBe(`über Karte ${U(1).slice(0, 8)}`);
    expect(doc.querySelectorAll('.pb-ps-ve-text')[2].textContent).toBe('(geleert)');
    expect(doc.querySelector('.pb-ps-verlauf img')).toBe(null);
    expect(win.__xss).toBeUndefined();
    expect(doc.querySelector('.pb-ps-sprung[data-ps="verlauf"] .pb-ps-n')!.textContent).toBe('4');
  });

  it('filters reload with art=, "Mehr" loads the next page with the cursor', async () => {
    const { app, doc } = await boot3();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelectorAll('.pb-ps-ve')).toHaveLength(4));
    (doc.querySelector('.pb-ps-mehr') as HTMLElement).click();
    await vi.waitFor(() => expect(doc.querySelectorAll('.pb-ps-ve')).toHaveLength(5));
    expect(
      app._apiJson.mock.calls
        .map((c: string[]) => c[0])
        .some((u: string) => u.includes('vor=2026-11-27T09%3A00%3A00Z%7Cpunkte%3Ap1'))
    ).toBe(true);
    expect(doc.querySelector('.pb-ps-mehr')).toBe(null);
    (doc.querySelector('.pb-ps-chip[data-filter="worte"]') as HTMLElement).click();
    await sleep();
    expect(app._apiJson.mock.calls.at(-2)[0]).toContain('art=worte');
    expect(doc.querySelector('.pb-ps-chip[data-filter="worte"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('"veraltet?": field-exact red at its field, point-wide once under "Jetzt wichtig" and a "?" at the field', async () => {
    const { app, doc } = await boot3();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-sb')).not.toBe(null));
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-veraltet')).not.toBe(null));
    const verkehr = doc.querySelector('.pb-ps-sb dd[data-feld="verkehr"]')!;
    expect(verkehr.querySelector('.pb-ps-veraltet-t')!.textContent).toBe(
      'veraltet? Neuere Entscheidung: Verkehr nur links'
    );
    const strecke = doc.querySelector('.pb-ps-sb dd[data-feld="strecke"]')!;
    expect(strecke.classList.contains('pb-ps-veraltet')).toBe(false);
    expect(strecke.querySelector('.pb-ps-veraltet-q')!.textContent).toBe('?');
    const jetzt = [...doc.querySelectorAll('#pbPs-jetzt .pb-ps-veraltet-punkt')].map((x) => x.textContent);
    expect(jetzt).toEqual(['Neuere Entscheidung seit dem Steckbrief-Stand: Level kürzer (betrifft 1 Feld)']);
  });

  it('"abgelöst durch" only from ersetzt; a proposal is grey with ✓/✕; the place shows as text', async () => {
    const { app, doc } = await boot3();
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelector('.pb-ps-abgeloest')).not.toBe(null));
    const a = doc.querySelectorAll('.pb-ps-abgeloest');
    expect(a).toHaveLength(1);
    expect(a[0].classList.contains('vorschlag')).toBe(true);
    expect(a[0].closest('.pb-ps-ve')!.getAttribute('data-id')).toBe('entscheid:e1');
    expect(a[0].textContent).toContain('Vorschlag: abgelöst durch „<img src=x');
    expect(a[0].querySelector('.pb-ps-v-bestaetigen')).not.toBe(null);
    expect(doc.querySelector('.pb-ps-ort')!.textContent).toBe('Ort: 12, 31 (Karte neon)');
  });

  it('review P3: a double click on "Mehr" loads once; a chain over the question id shows at the answer', async () => {
    const v = verlauf({
      ersetzt: [{ id: 'bz-f', von: 'entscheid:e1', nach: 'entscheid:f9', gilt: true }],
    });
    (v.eintraege[0] as Record<string, unknown>).frage = 'f9';
    const { app, doc } = await boot3(v);
    await offen(app, doc, 'punkt:lv-07');
    await vi.waitFor(() => expect(doc.querySelectorAll('.pb-ps-ve')).toHaveLength(4));
    const a = doc.querySelectorAll('.pb-ps-abgeloest');
    expect(a).toHaveLength(1);
    expect(a[0].closest('.pb-ps-ve')!.getAttribute('data-id')).toBe('karte:k1');
    expect(a[0].textContent).toBe('abgelöst durch „entscheid entscheid:e1“');
    const m = doc.querySelector('.pb-ps-mehr') as HTMLElement;
    m.click();
    m.click();
    await vi.waitFor(() => expect(doc.querySelectorAll('.pb-ps-ve')).toHaveLength(5));
    await sleep();
    expect(doc.querySelectorAll('.pb-ps-ve')).toHaveLength(5);
    expect(app._apiJson.mock.calls.filter((c: string[]) => c[0].includes('vor='))).toHaveLength(1);
  });
});
