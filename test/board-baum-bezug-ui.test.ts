/**
 * @fileoverview "+ Bezug" in the Baum profile (board-baum-bezug-ui.js): the target search (pure),
 * the form (kind from the project, target, reason), what it posts, refusals, the draft across a
 * redraw and its drop on another selection.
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
  'board-baum-bezug-ui.js',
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
  summe: { punkte: 3, karten: 1, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:verkehr', 'bereich', 'Verkehrsgestaltung', {
      kinder: [
        node('punkt:t1', 'meilenstein', 'Gegenverkehr', {
          kinder: [
            node('punkt:u1', 'unterpunkt', 'Brems-Slalom'),
            node(`karte:${U(1)}`, 'karte', 'Slalom-Strecke L6', { status: 'run' }),
            node('gruppe:g', 'gruppe', '2 Slalom erledigt', {
              gruppe: 'erledigt',
              anzahl: 2,
              kinder: [node(`karte:${U(2)}`, 'karte', 'Alter Slalom', { status: 'fertig' })],
            }),
          ],
        }),
      ],
    }),
  ],
});
const ok = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });

async function boot(post: (u: string, i: any) => any = async () => ok({ beziehung: { id: 'b1' } })) {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(post);
  win.eval(
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp; window.__ziele = boardBaumZiele;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    list: { cards: [] },
    begriffe: { liste: [{ alias: 'Gegenfahrbahn', knoten: 'punkt:t1' }] },
  };
  app._boardProjekt = () => 'neon';
  app._apiJson = vi.fn(async (u: string) =>
    u.endsWith('/baum')
      ? tree()
      : u.endsWith('/punkte')
        ? {
            punkte: [],
            bezugsarten: [
              { key: 'bezieht_sich_auf', name: 'bezieht sich auf' },
              { key: 'spiegelt', name: 'spiegelt' },
            ],
          }
        : null
  );
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  await app._boardBaumLoad();
  await app._boardBezugArtenLaden();
  app._boardBaumSelect('punkt:t1', true);
  return { app, win, doc: win.document as Document, ziele: win.__ziele as any };
}
const type = (win: any, doc: Document, v: string) => {
  const i = doc.getElementById('pbBezugSuche') as HTMLInputElement;
  i.value = v;
  i.dispatchEvent(new win.Event('input'));
};
const treffer = (doc: Document) =>
  [...doc.querySelectorAll('.pb-bezug-t')].map((b) => b.querySelector('span')!.textContent);

describe('boardBaumZiele', () => {
  it('all words in name or alias, never itself, a group or a reference copy, at most max', async () => {
    const { ziele } = await boot();
    const w = tree().wurzeln;
    const ali = new Map([['punkt:t1', ['Gegenfahrbahn']]]);
    expect(ziele(w, 'slalom', ali, 'punkt:u1').map((z: any) => z.id)).toEqual([`karte:${U(1)}`, `karte:${U(2)}`]);
    expect(ziele(w, 'gegenfahrbahn', ali, 'x')).toEqual([{ id: 'punkt:t1', name: 'Gegenverkehr', art: 'meilenstein' }]);
    expect(ziele(w, 'slalom l6', ali, 'x').map((z: any) => z.id)).toEqual([`karte:${U(1)}`]);
    expect(ziele(w, '', ali, 'x')).toEqual([]);
    expect(ziele(w, 'e', ali, 'x', 2).length).toBe(2);
    const kopie = [
      node('bereich:b', 'bereich', 'B', { kinder: [node('karte:x', 'karte', 'Slalom', { haupt: false })] }),
    ];
    expect(ziele(kopie, 'slalom', ali, 'x')).toEqual([]);
  });
});

describe('+ Bezug', () => {
  it("the profile has the button; it opens the form with the project's kinds and a focused search", async () => {
    const { app, doc } = await boot();
    const knopf = doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement;
    expect(knopf.textContent).toBe('+ Bezug');
    knopf.click();
    await new Promise((r) => setTimeout(r, 0));
    expect([...doc.querySelectorAll('#pbBezugArt option')].map((o) => o.textContent)).toEqual([
      'bezieht sich auf',
      'spiegelt',
    ]);
    expect(doc.activeElement).toBe(doc.getElementById('pbBezugSuche'));
    expect((doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).textContent).toBe('− Bezug');
    (doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-bezug-form')).toBeNull();
    expect(app._board.baum.bezugForm).toBeNull();
  });

  it('search, pick, reason: posts von = the node, the kind, nach = the target, warum trimmed', async () => {
    const { win, doc, app } = await boot();
    (doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).click();
    type(win, doc, 'slalom');
    expect(treffer(doc)).toEqual(['Brems-Slalom', 'Slalom-Strecke L6', 'Alter Slalom']);
    (doc.querySelector('#pbBezugArt') as HTMLSelectElement).value = 'spiegelt';
    (doc.querySelector('#pbBezugArt') as HTMLSelectElement).dispatchEvent(new win.Event('change'));
    (doc.querySelectorAll('.pb-bezug-t')[1] as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-bezug-ziel .pb-pill')!.textContent).toBe('Ziel: Slalom-Strecke L6');
    expect(doc.querySelector('.pb-bezug-t')).toBeNull(); // the list steps aside once chosen
    const w = doc.querySelector('.pb-bezug-form input:not(#pbBezugSuche)') as HTMLInputElement;
    w.value = '  weil der Slalom dort liegt ';
    w.dispatchEvent(new win.Event('input'));
    (doc.querySelector('.pb-bezug-form') as HTMLFormElement).dispatchEvent(
      new win.Event('submit', { cancelable: true })
    );
    await vi.waitFor(() => expect(win.fetch).toHaveBeenCalled());
    const [url, init] = win.fetch.mock.calls[0];
    expect(url).toBe('/api/board/projekt/neon/beziehung');
    expect(init.headers['X-Codeman-Board-Ui']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({
      von: 'punkt:t1',
      art: 'spiegelt',
      nach: `karte:${U(1)}`,
      warum: 'weil der Slalom dort liegt',
    });
    await vi.waitFor(() => expect(app._board.baum.bezugForm).toBeNull());
    expect(app._boardToast.mock.calls.at(-1)[0]).toBe('Bezug gespeichert: Gegenverkehr → Slalom-Strecke L6.');
    expect(doc.querySelector('.pb-bezug-form')).toBeNull();
  });

  it('without a reason none is sent; without a target nothing is sent and the toast says so', async () => {
    const { win, doc, app } = await boot();
    (doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).click();
    (doc.querySelector('.pb-bezug-form') as HTMLFormElement).dispatchEvent(
      new win.Event('submit', { cancelable: true })
    );
    expect(win.fetch).not.toHaveBeenCalled();
    expect(app._boardToast).toHaveBeenCalledWith('Bitte ein Ziel wählen.');
    type(win, doc, 'brems');
    (doc.querySelector('.pb-bezug-t') as HTMLButtonElement).click();
    (doc.querySelector('.pb-bezug-form') as HTMLFormElement).dispatchEvent(
      new win.Event('submit', { cancelable: true })
    );
    await vi.waitFor(() => expect(win.fetch).toHaveBeenCalled());
    expect(JSON.parse(win.fetch.mock.calls[0][1].body)).toEqual({
      von: 'punkt:t1',
      art: 'bezieht_sich_auf',
      nach: 'punkt:u1',
    });
  });

  it('a refusal stays on the form with the reason as a toast', async () => {
    const { win, doc, app } = await boot(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ success: false, error: 'Das darf nur die Leitung' }),
    }));
    (doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).click();
    type(win, doc, 'brems');
    (doc.querySelector('.pb-bezug-t') as HTMLButtonElement).click();
    (doc.querySelector('.pb-bezug-form') as HTMLFormElement).dispatchEvent(
      new win.Event('submit', { cancelable: true })
    );
    await vi.waitFor(() => expect(app._boardToast).toHaveBeenCalled());
    expect(app._boardToast.mock.calls[0][0]).toBe('Nicht gespeichert: Das darf nur die Leitung');
    expect(doc.querySelector('.pb-bezug-form')).not.toBeNull();
    expect((doc.querySelector('.pb-bezug-form button[type=submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('the draft survives a redraw; another selection drops it', async () => {
    const { win, doc, app } = await boot();
    (doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).click();
    type(win, doc, 'brems');
    (doc.querySelector('.pb-bezug-t') as HTMLButtonElement).click();
    app._renderBoard();
    expect(doc.querySelector('.pb-bezug-ziel .pb-pill')!.textContent).toBe('Ziel: Brems-Slalom');
    app._boardBaumToggle('punkt:t1');
    app._boardBaumSelect('punkt:u1', true);
    expect(doc.querySelector('.pb-bezug-form')).toBeNull();
    expect((doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).textContent).toBe('+ Bezug');
  });

  it('a group has no button; the alias finds a theme as target', async () => {
    const { app, doc, win } = await boot();
    app._boardBaumToggle('punkt:t1');
    app._boardBaumSelect('gruppe:g', true);
    expect(doc.querySelector('.pb-bezug-knopf')).toBeNull();
    app._boardBaumSelect('punkt:u1', true);
    (doc.querySelector('.pb-bezug-knopf') as HTMLButtonElement).click();
    type(win, doc, 'gegenfahrbahn');
    expect(treffer(doc)).toEqual(['Gegenverkehr']);
  });
});
