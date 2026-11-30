/**
 * @fileoverview Search and filters in the Baum view (board-baum-suche-ui.js): the pure filter (name,
 * alias, card title, all words; the three filters; ancestors stay), and the toolbar (typing keeps its
 * focus, the way unfolds, the count, reset, `/`, Escape, ArrowDown, nothing stored).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = ['board-ui.js', 'board-plan-ui.js', 'board-ziel-ui.js', 'board-baum-ui.js', 'board-baum-suche-ui.js'];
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
  summe: { punkte: 4, karten: 3, bezuege: 1, stellen: 0 },
  wurzeln: [
    node('bereich:verkehr', 'bereich', 'Verkehrsgestaltung', {
      kinder: [
        node('punkt:t1', 'meilenstein', 'Gegenverkehr', {
          thema: true,
          textStand: 'entwurf',
          zaehler: { offen: 1, erledigt: 1 },
          bezuege: [
            {
              id: 'r',
              richtung: 'aus',
              art: 'verweist',
              artName: 'verweist auf',
              ziel: 'punkt:t2',
              zielName: 'Slalom',
              zielKnoten: 'punkt:t2',
              herkunft: 'text',
              bestaetigt: true,
              warum: null,
            },
          ],
          kinder: [
            node(`karte:${U(1)}`, 'karte', 'Neue Strecken L6 bis L10', { status: 'run' }),
            node('gruppe:punkt:t1:erledigt', 'gruppe', '1 erledigt', {
              gruppe: 'erledigt',
              anzahl: 1,
              kinder: [node(`karte:${U(2)}`, 'karte', 'Alte Ampel', { status: 'fertig' })],
            }),
          ],
        }),
        node('punkt:t2', 'meilenstein', 'Brems-Slalom', { thema: true, textStand: 'joe_ok' }),
      ],
    }),
    node('bereich:level', 'bereich', 'Level', {
      kinder: [node('punkt:lv-06', 'meilenstein', 'Level 6', { zaehler: { offen: 2, erledigt: 0 } })],
    }),
  ],
});

async function boot() {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp; window.__filter = boardBaumFilter;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    list: { cards: [{ task: U(1), wartet: { art: 'abnahme' }, category: 'wait' }] },
    begriffe: { liste: [{ alias: 'Gegenfahrbahn', knoten: 'punkt:t1' }] },
  };
  app._boardProjekt = () => 'neon';
  app._apiJson = vi.fn(async () => tree());
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  await app._boardBaumLoad();
  return { app, win, doc: win.document as Document, filter: win.__filter as any };
}
const keys = (doc: Document) => [...doc.querySelectorAll('.pb-baum-row')].map((r) => (r as HTMLElement).dataset.key);
const type = (win: any, doc: Document, v: string) => {
  const i = doc.getElementById('pbBaumSuche') as HTMLInputElement;
  i.value = v;
  i.dispatchEvent(new win.Event('input'));
};

describe('boardBaumFilter', () => {
  it('finds by name, alias and card title; every word must appear; ancestors are visible', async () => {
    const { filter } = await boot();
    const w = tree().wurzeln;
    const aliasse = new Map([['punkt:t1', ['Gegenfahrbahn']]]);
    const run = (q: string, f: any = {}) => filter(w, { q, f, aliasse, wartet: new Set([U(1)]) });
    expect([...run('slalom').treffer]).toEqual(['punkt:t2']);
    expect([...run('gegenfahrbahn').treffer]).toEqual(['punkt:t1']);
    expect([...run('strecken l6').treffer]).toEqual([`karte:${U(1)}`]);
    expect([...run('strecken ampel').treffer]).toEqual([]);
    expect([...run('ampel').sichtbar].sort()).toEqual(
      ['bereich:verkehr', `karte:${U(2)}`, 'gruppe:punkt:t1:erledigt', 'punkt:t1'].sort()
    );
    expect(run('').aktiv).toBe(false);
  });
  it('the filters: waiting for me, draft/gap, with open cards; they narrow each other and the text', async () => {
    const { filter } = await boot();
    const w = tree().wurzeln;
    const run = (q: string, f: any) => filter(w, { q, f, aliasse: new Map(), wartet: new Set([U(1)]) });
    expect([...run('', { wartet: true }).treffer]).toEqual([`karte:${U(1)}`]);
    expect([...run('', { entwurf: true }).treffer]).toEqual(['punkt:t1']);
    expect([...run('', { offen: true }).treffer].sort()).toEqual(['punkt:lv-06', 'punkt:t1', `karte:${U(1)}`].sort());
    expect([...run('level', { offen: true }).treffer]).toEqual(['punkt:lv-06']);
    expect([...run('slalom', { entwurf: true }).treffer]).toEqual([]);
  });
});

describe('the search line', () => {
  it('typing filters the rows, unfolds the way, counts, and keeps the focus', async () => {
    const { win, doc } = await boot();
    const input = doc.getElementById('pbBaumSuche') as HTMLInputElement;
    input.focus();
    type(win, doc, 'ampel');
    expect(keys(doc)).toEqual(['bereich:verkehr', 'punkt:t1', 'gruppe:punkt:t1:erledigt', `karte:${U(2)}`]);
    expect(doc.querySelector('.pb-baum-n')!.textContent).toBe('1 Treffer');
    expect(doc.activeElement).toBe(doc.getElementById('pbBaumSuche'));
    expect(doc.getElementById('pbBaumSuche')).toBe(input); // the same field, not rebuilt
    expect(doc.querySelector('.bezug-zeile')).toBeNull(); // no relation rows while searching
  });

  it('a filter chip toggles with aria-pressed; "Zurücksetzen" clears both', async () => {
    const { win, doc, app } = await boot();
    const chip = (k: string) => doc.querySelector(`.pb-chip[data-filter="${k}"]`) as HTMLButtonElement;
    chip('wartet').click();
    expect(chip('wartet').getAttribute('aria-pressed')).toBe('true');
    expect(keys(doc)).toContain(`karte:${U(1)}`);
    expect(keys(doc)).not.toContain('punkt:t2');
    type(win, doc, 'xyz');
    expect(doc.querySelector('.pb-baum-n')!.textContent).toBe('0 Treffer');
    (doc.querySelector('.pb-baum-tb-zu') as HTMLButtonElement).click();
    expect((doc.getElementById('pbBaumSuche') as HTMLInputElement).value).toBe('');
    expect(chip('wartet').getAttribute('aria-pressed')).toBe('false');
    expect(keys(doc)).toContain('punkt:lv-06');
    expect(app._boardBaumSicht()).toBeNull();
  });

  it('the alias of a theme finds it', async () => {
    const { win, doc } = await boot();
    type(win, doc, 'gegenfahrbahn');
    expect(keys(doc)).toEqual(['bereich:verkehr', 'punkt:t1']);
  });

  it('`/` goes to the search (also when nothing matches), but not from a text field', async () => {
    const { app, doc, win } = await boot();
    type(win, doc, 'xyz'); // no rows left
    (doc.activeElement as HTMLElement)?.blur?.();
    const ev = { key: '/', preventDefault: vi.fn(), target: doc.body };
    expect(app._boardKeys(ev)).toBe(true);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(doc.activeElement).toBe(doc.getElementById('pbBaumSuche'));
    // from the field itself the board's key handler stands aside: the slash is typed
    expect(app._boardKeys({ key: '/', preventDefault: vi.fn(), target: doc.getElementById('pbBaumSuche') })).toBe(
      false
    );
  });

  it('Escape clears, then leaves the field; ArrowDown goes to the list', async () => {
    const { win, doc } = await boot();
    const input = doc.getElementById('pbBaumSuche') as HTMLInputElement;
    input.focus();
    type(win, doc, 'slalom');
    const esc = () =>
      doc
        .getElementById('pbBaumSuche')!
        .dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    esc();
    expect((doc.getElementById('pbBaumSuche') as HTMLInputElement).value).toBe('');
    expect(doc.activeElement).toBe(input);
    esc();
    expect(doc.activeElement).not.toBe(input);
    input.focus();
    input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect((doc.activeElement as HTMLElement).classList.contains('pb-baum-row')).toBe(true);
  });

  it('nothing is stored: no storage write, the state lives in the open board only', async () => {
    const { win, doc, app } = await boot();
    const set = vi.spyOn(win.Storage.prototype, 'setItem');
    type(win, doc, 'level');
    (doc.querySelector('.pb-chip') as HTMLButtonElement).click();
    expect(set).not.toHaveBeenCalled();
    expect(app._board.baumSuche.q).toBe('level');
  });
});
