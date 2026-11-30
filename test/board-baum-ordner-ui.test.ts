/**
 * @fileoverview Folders in the Baum view (board-baum-ordner-ui.js, board-baum-ziehen-ui.js;
 * vertrag-ordner.md §6, §8 test 5): making a folder (F, Ctrl+G), Alt+arrows with the right index
 * and home, dragging (into, between, Alt = link, a ↗ link row moves only the link, an invalid target
 * sends nothing), Ctrl+Z with `rueck`, keys not in a text field, the phone menu, marks as text.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-ziel-ui.js',
  'board-baum-ui.js',
  'board-baum-neu-ui.js',
  'board-baum-ordner-ui.js',
  'board-baum-ordner-leiste-ui.js',
  'board-baum-ziehen-ui.js',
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
const tree = () => ({
  projekt: 'neon',
  name: 'Neon',
  summe: { punkte: 3, karten: 5, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:level', 'bereich', 'Level', {
      kinder: [
        node('ordner:ziele', 'ordner', 'Ziele <b>x</b>', {
          vorschlag: true,
          wartet: 1,
          zaehler: { offen: 3, erledigt: 0 },
          kinder: [
            node(`karte:${U(1)}`, 'karte', 'Karte 1', { unsicher: true, status: 'run' }),
            node(`karte:${U(2)}`, 'karte', 'Karte 2', { status: 'joe' }),
            node(`karte:${U(3)}`, 'karte', 'Karte 3', { status: 'run' }),
          ],
        }),
        node('punkt:lv-06', 'meilenstein', 'Hafen', {
          inOrdnern: 1,
          kinder: [
            node(`heim:karte:${U(3)}`, 'verweis', 'Karte 3', {
              haupt: false,
              ziel: `karte:${U(3)}`,
              heimat: 'ordner:ziele',
            }),
            node(`karte:${U(4)}`, 'karte', 'Karte 4', { status: 'run' }),
            node(`karte:${U(5)}`, 'karte', 'Karte 5', { status: 'run' }),
          ],
        }),
        node('ordner:leer', 'ordner', 'Leer'),
        node('punkt:lv-07', 'meilenstein', 'Boulevard'),
      ],
    }),
    node('bereich:autos', 'bereich', 'Autos', {
      kinder: [
        node('punkt:auto-1', 'meilenstein', 'Auto'),
        node('ordner:autos-a', 'ordner', 'Autos A', {
          kinder: [node('ablage:a1', 'verweis', 'Boulevard', { haupt: false, ziel: 'punkt:lv-07' })],
        }),
      ],
    }),
  ],
});

async function boot(opt: { handy?: boolean } = {}) {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = (q: string) => ({ matches: !!opt.handy && q.includes('599px') });
  let n = 0;
  win.fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ success: true, data: { zeilen: [`z-${++n}`], key: 'neu', ablage: 'abl-1' } }),
  }));
  win.confirm = () => true;
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app._board = { open: true, view: 'baum', projekt: 'neon', list: { cards: [] } };
  app._boardProjekt = () => 'neon';
  app._apiJson = vi.fn(async (u: string) =>
    u.endsWith('/baum')
      ? tree()
      : u.includes('/ordnung/verlauf')
        ? {
            zeilen: [
              {
                id: 'b',
                t: 'platz',
                knoten: ['punkt:lv-07'],
                heimat: null,
                rueck: 'a',
                autor: null,
                klick: { quelle: 'browser-ui' },
                ts: '2026-11-30T12:01:00Z',
              },
              {
                id: 'a',
                t: 'platz',
                knoten: ['punkt:lv-07'],
                heimat: 'ordner:leer',
                autor: null,
                klick: { quelle: 'browser-ui' },
                ts: '2026-11-30T12:00:00Z',
              },
            ],
            mehr: false,
          }
        : null
  );
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  await app._boardBaumLoad();
  const s = app._board.baum;
  for (const k of ['ordner:ziele', 'punkt:lv-06', 'ordner:autos-a']) s.offen.add(k);
  app._renderBoard();
  return { app, win, doc: win.document as Document, s };
}
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const posts = (win: any) =>
  win.fetch.mock.calls.map((c: any[]) => [c[0].replace('/api/board/projekt/neon/ordnung', ''), JSON.parse(c[1].body)]);
const key = (app: any, k: string, over: Record<string, unknown> = {}) =>
  app._boardKeys({ key: k, target: app._doc ?? null, preventDefault() {}, ...over });
const row = (doc: Document, k: string) => doc.querySelector(`.pb-baum-row[data-key="${k}"]`) as HTMLElement;

describe('folders in the tree: what shows', () => {
  it('Joe 30.11.: the folder bar spans the grid in its own row; list and profile keep their columns', async () => {
    const { doc } = await boot();
    const box = doc.querySelector('.pb-baum')!;
    const kinder = [...box.children].map((c) => c.className.split(' ')[0]);
    // (The search line, board-baum-suche-ui.js, is not loaded here; it comes first when it is.)
    expect(kinder.filter((k) => k !== 'pb-baum-tb').slice(0, 3)).toEqual([
      'pb-ord-leiste',
      'pb-baum-list',
      'pb-baum-pane',
    ]);
    const css = read('board.css').replace(/\s+/g, ' ');
    expect(css).toContain('.pb-baum > .pb-ord-leiste { grid-column: 1 / -1; }');
    expect(css).toContain('.pb-baum:has(> .pb-ord-leiste) { grid-template-rows: auto auto minmax(0, 1fr); }');
  });

  it('folder row: proposal mark, counts, waits for you; "? prüfen"; ↗ row under the point; text only', async () => {
    const { app, doc } = await boot();
    // The number is the mark `● n` every row carries, counted in the browser from the cards that wait
    // (board-baum-ui.js _boardBaumWartet), no longer the server's `wartet` of the folder.
    app._boardWartendeTasks = () => new Set([U(2)]);
    app._renderBoard();
    const z = row(doc, 'ordner:ziele');
    expect(z.querySelector('.pb-ord-vorschlag')!.textContent).toBe('Vorschlag');
    expect(z.textContent).toContain('3 drin · 3 offen');
    const marke = z.querySelector('.pb-baum-wartet') as HTMLElement;
    expect(marke.textContent).toBe('● 1');
    expect(marke.title).toBe('1 Karte wartet auf dich');
    expect(z.textContent).not.toContain('wartet auf dich ');
    expect(z.querySelector('.pb-baum-t')!.textContent).toBe('Ziele <b>x</b>');
    expect(z.querySelector('b')).toBeNull();
    expect(row(doc, `karte:${U(1)}`).querySelector('.pb-ord-pruefen')!.textContent).toBe('? prüfen');
    expect(row(doc, `heim:karte:${U(3)}`).textContent).toContain('Karte 3 · liegt in Ordner Ziele <b>x</b>');
    expect(row(doc, 'punkt:lv-06').textContent).toContain('1 in Ordnern');
    expect(row(doc, 'ordner:ziele').querySelector('.pb-ord-plus')).toBeTruthy();
    expect(doc.querySelector('.pb-ord-leiste')!.textContent).toContain('Rückgängig');
  });

  it('a click on a ↗ row jumps to its node (home or link target)', async () => {
    const { app, doc, s } = await boot();
    row(doc, `heim:karte:${U(3)}`).click();
    expect(s.sel).toBe(`karte:${U(3)}`);
    app._renderBoard();
    row(doc, 'ablage:a1').click();
    expect(s.sel).toBe('punkt:lv-07');
  });
});

describe('making folders', () => {
  it('F opens the name line beside the row; Enter makes it with eltern and index', async () => {
    const { app, doc, win, s } = await boot();
    s.focus = 'punkt:lv-07';
    expect(key(app, 'f')).toBe(true);
    const inp = doc.querySelector('.pb-ord-neu input') as HTMLInputElement;
    expect(inp).toBeTruthy();
    inp.value = 'Neue Strecken';
    inp.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0]).toEqual(['/ordner', { name: 'Neue Strecken', eltern: 'bereich:level', index: 4 }]);
  });

  it('Esc in the name line sends nothing', async () => {
    const { app, doc, win, s } = await boot();
    s.focus = 'ordner:leer';
    key(app, 'F');
    const inp = doc.querySelector('.pb-ord-neu input') as HTMLInputElement;
    inp.value = 'x';
    inp.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(doc.querySelector('.pb-ord-neu')).toBeNull();
    expect(win.fetch).not.toHaveBeenCalled();
  });

  it('Ctrl+G lays the marked rows into a new folder (two steps); Ctrl+Z takes both back with rueck', async () => {
    const { app, doc, win, s } = await boot();
    s.focus = 'punkt:lv-06';
    key(app, 'ArrowDown', { shiftKey: true });
    // lv-06 is open: the next row is its ↗ row, which is not marked (it cannot move).
    expect([...s.mehr]).toEqual(['punkt:lv-06']);
    key(app, 'ArrowDown', { shiftKey: true });
    expect([...s.mehr]).toEqual(['punkt:lv-06', `karte:${U(4)}`]);
    s.mehr.clear();
    s.mehr.add('punkt:lv-06');
    s.mehr.add('punkt:lv-07');
    app._renderBoard();
    expect(doc.querySelector('.pb-ord-leiste')!.textContent).toContain('2 markiert:');
    key(app, 'g', { ctrlKey: true });
    const inp = doc.querySelector('.pb-ord-neu input') as HTMLInputElement;
    inp.value = 'Level 6 und 7';
    inp.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(posts(win).length).toBe(2));
    expect(posts(win)[1]).toEqual([
      '/platz',
      { knoten: ['punkt:lv-06', 'punkt:lv-07'], heimat: 'ordner:neu', index: 0 },
    ]);
    await sleep(5);
    key(app, 'z', { ctrlKey: true });
    await vi.waitFor(() => expect(posts(win).length).toBe(4));
    const [p3, p4] = posts(win).slice(2);
    expect(p3[0]).toBe('/platz');
    expect(p3[1]).toMatchObject({ knoten: ['punkt:lv-06', 'punkt:lv-07'], heimat: null, index: 1, rueck: 'z-2' });
    expect(p4[0]).toBe('/ordner/neu/aufloesen');
    expect(p4[1]).toMatchObject({ rueck: 'z-1' });
    expect(p3[1].gruppe).toBe(p4[1].gruppe);
  });
});

describe('review O2', () => {
  it('W1: a marked range over an open folder takes the folder, not its children one by one', async () => {
    const { app, doc, win, s } = await boot();
    s.focus = 'bereich:level';
    for (const k of ['ordner:ziele', `karte:${U(1)}`, `karte:${U(2)}`, `karte:${U(3)}`, 'punkt:lv-06', `karte:${U(4)}`])
      s.mehr.add(k);
    expect(app._boardOrdAuswahl()).toEqual(['ordner:ziele', 'punkt:lv-06']);
    key(app, 'g', { ctrlKey: true });
    const inp = doc.querySelector('.pb-ord-neu input') as HTMLInputElement;
    inp.value = 'Alles';
    inp.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter' }));
    await vi.waitFor(() => expect(posts(win).length).toBe(2));
    expect(posts(win)[1][1].knoten).toEqual(['ordner:ziele', 'punkt:lv-06']);
  });

  it('K2: on the point page the folder keys are off', async () => {
    const { app, win, s } = await boot();
    s.focus = 'punkt:lv-07';
    s.seite = { key: 'punkt:lv-07' };
    expect(app._boardBaumOrdnerTaste({ key: 'f', target: null, preventDefault() {} })).toBe(false);
    expect(app._boardBaumOrdnerTaste({ key: 'ArrowLeft', altKey: true, target: null, preventDefault() {} })).toBe(
      false
    );
    expect(win.fetch).not.toHaveBeenCalled();
  });
});

describe('moving with keys', () => {
  it('Alt+↓ in a folder: folge with the next index; at the top Alt+↑ sends nothing', async () => {
    const { app, win, s } = await boot();
    s.focus = `karte:${U(1)}`;
    key(app, 'ArrowUp', { altKey: true });
    key(app, 'ArrowDown', { altKey: true });
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0]).toEqual(['/folge', { eltern: 'ordner:ziele', knoten: `karte:${U(1)}`, index: 1 }]);
  });

  it('K4: under a point the index counts without its ↗ rows', async () => {
    const { app, win, s } = await boot();
    s.focus = `karte:${U(4)}`;
    key(app, 'ArrowDown', { altKey: true });
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0]).toEqual(['/folge', { eltern: 'punkt:lv-06', knoten: `karte:${U(4)}`, index: 1 }]);
  });

  it('Alt+→ into the folder above; Alt+← out to the default place; Ctrl+Z puts it back', async () => {
    const { app, win, s } = await boot();
    s.focus = 'punkt:lv-06';
    key(app, 'ArrowRight', { altKey: true });
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0]).toEqual(['/platz', { knoten: ['punkt:lv-06'], heimat: 'ordner:ziele' }]);
    await sleep(5);
    s.focus = `karte:${U(2)}`;
    key(app, 'ArrowLeft', { altKey: true });
    await vi.waitFor(() => expect(posts(win).length).toBe(2));
    expect(posts(win)[1]).toEqual(['/platz', { knoten: [`karte:${U(2)}`], heimat: null }]);
    await sleep(5);
    key(app, 'z', { metaKey: true });
    await vi.waitFor(() => expect(posts(win).length).toBe(3));
    expect(posts(win)[2]).toEqual([
      '/platz',
      { knoten: [`karte:${U(2)}`], heimat: 'ordner:ziele', index: 1, rueck: 'z-2' },
    ]);
  });

  it('Entf removes a link row only; on a ↗ row of a point it does nothing', async () => {
    const { app, win, s } = await boot();
    s.focus = `heim:karte:${U(3)}`;
    expect(key(app, 'Delete')).toBe(false);
    s.focus = 'ablage:a1';
    expect(key(app, 'Delete')).toBe(true);
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0][0]).toBe('/ablage/a1/entfernen');
  });

  it('keys in a text field do nothing', async () => {
    const { app, doc, win, s } = await boot();
    s.focus = 'punkt:lv-07';
    const inp = doc.createElement('input');
    expect(app._boardBaumOrdnerTaste({ key: 'f', target: inp, preventDefault() {} })).toBe(false);
    expect(app._boardBaumOrdnerTaste({ key: 'z', ctrlKey: true, target: inp, preventDefault() {} })).toBe(false);
    expect(win.fetch).not.toHaveBeenCalled();
  });
});

describe('dragging', () => {
  const drop = (win: any, el: HTMLElement, alt = false) => {
    const ev = new win.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'altKey', { value: alt });
    Object.defineProperty(ev, 'clientY', { value: 0 });
    el.dispatchEvent(ev);
  };

  it('onto a folder: into it; with Alt: a link; a ↗ link row moves only the link', async () => {
    const { app, doc, win, s } = await boot();
    s.zieh = { keys: ['punkt:lv-07'], ablage: false };
    drop(win, row(doc, 'ordner:leer'));
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0]).toEqual(['/platz', { knoten: ['punkt:lv-07'], heimat: 'ordner:leer' }]);
    app._renderBoard();
    app._board.baum.zieh = { keys: ['punkt:lv-07'], ablage: false };
    drop(win, row(doc, 'ordner:leer'), true);
    await vi.waitFor(() => expect(posts(win).length).toBe(2));
    expect(posts(win)[1]).toEqual(['/ablage', { knoten: 'punkt:lv-07', ordner: 'ordner:leer' }]);
    app._renderBoard();
    app._board.baum.zieh = { keys: ['ablage:a1'], ablage: true };
    drop(win, row(doc, 'ordner:leer'));
    await vi.waitFor(() => expect(posts(win).length).toBe(3));
    expect(posts(win)[2]).toEqual(['/ablage/a1', { ordner: 'ordner:leer' }]);
  });

  it('between two rows of a folder: platz with the index among the rest', async () => {
    const { app } = await boot();
    const plan = app._boardOrdDropPlan(
      { keys: [`karte:${U(3)}`], ablage: false },
      { art: 'vor', key: `karte:${U(2)}` },
      false
    );
    expect(plan).toEqual({ tat: 'legen', args: [[`karte:${U(3)}`], 'ordner:ziele', 1] });
    const plan2 = app._boardOrdDropPlan(
      { keys: ['punkt:lv-07'], ablage: false },
      { art: 'nach', key: 'punkt:lv-06' },
      false
    );
    expect(plan2).toEqual({ tat: 'folge', args: ['punkt:lv-07', 2] });
  });

  it('an invalid target (other area, folder into itself) shows the reason and sends nothing', async () => {
    const { app, doc, win, s } = await boot();
    s.zieh = { keys: ['punkt:lv-07'], ablage: false };
    drop(win, row(doc, 'ordner:autos-a'));
    await sleep(5);
    expect(win.fetch).not.toHaveBeenCalled();
    expect(app._boardToast).toHaveBeenCalledWith('Der Ordner liegt in einem anderen Bereich');
    expect(app._boardOrdVerbot(['ordner:ziele'], 'ordner:ziele')).toBe('Ein Ordner kann nicht in sich selbst liegen');
    expect(app._boardOrdVerbot(['bereich:level'], 'ordner:leer')).toBe(
      'Ein Bereich liegt nur in einem Ordner ganz oben'
    );
  });
});

describe('phone and menu', () => {
  it('on a phone nothing drags; a long press opens the menu with "Verschieben nach …"', async () => {
    const { app, doc, win } = await boot({ handy: true });
    const r = row(doc, 'punkt:lv-07');
    expect(r.draggable).toBe(false);
    r.dispatchEvent(new win.Event('touchstart'));
    await sleep(650);
    const menue = doc.querySelector('.pb-ord-menue')!;
    expect(menue).toBeTruthy();
    const knopf = [...menue.querySelectorAll('button')].find((b) => b.textContent === 'Verschieben nach …')!;
    knopf.click();
    const wahl = doc.querySelector('.pb-ord-wahl')!;
    const ziel = [...wahl.querySelectorAll('button')].find(
      (b) => b.textContent === 'Level / Leer'
    ) as HTMLButtonElement;
    const fremd = [...wahl.querySelectorAll('button')].find(
      (b) => b.textContent === 'Autos / Autos A'
    ) as HTMLButtonElement;
    expect(fremd.disabled).toBe(true);
    ziel.click();
    await vi.waitFor(() => expect(posts(win).length).toBe(1));
    expect(posts(win)[0]).toEqual(['/platz', { knoten: ['punkt:lv-07'], heimat: 'ordner:leer' }]);
    void app;
  });

  it('the trail opens on the right; a step taken back is struck out', async () => {
    const { app, doc } = await boot();
    await app._boardOrdSpurUmschalten();
    const li = [...doc.querySelectorAll('.pb-ord-spur-liste li')];
    expect(li).toHaveLength(2);
    expect(li[1].classList.contains('zurueck')).toBe(true);
    expect(li[0].textContent).toContain('Du (Joe)');
    expect(li[1].textContent).toContain('Boulevard → Leer');
  });
});
