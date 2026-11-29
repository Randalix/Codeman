/**
 * @fileoverview Joe's card title (`board titel`) in the board head: big, the Taskwarrior title
 * small below with its author; without one, the Taskwarrior title as before.
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

function boot(card: Record<string, unknown>) {
  const dom = new JSDOM(`<!doctype html><body><div id="pbHead"></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(`class CodemanApp {}\n${read('board-ui.js')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app._board = { list: { cards: [card], projekte: [] }, task: card.task };
  app._boardCurrent = () => ({ card, flow: { nodes: [] } });
  app._renderBoardHead();
  return win.document.getElementById('pbHead') as HTMLElement;
}

describe('board head title', () => {
  it("Joe's title big, Taskwarrior's small below with who set it", () => {
    const h = boot({
      task: 't',
      title: 'fix(L6): cone rings',
      titelJoe: { text: 'Kegel ohne Ringe', autor: 'welt-w2' },
    });
    expect(h.querySelector('h2')!.textContent).toBe('Kegel ohne Ringe');
    expect(h.querySelector('.pb-tsub')!.textContent).toBe('fix(L6): cone rings · Titel von welt-w2');
  });

  it('without a Joe title: the Taskwarrior title, nothing below', () => {
    const h = boot({ task: 't', title: 'Kegel-Ringe', titelJoe: null });
    expect(h.querySelector('h2')!.textContent).toBe('Kegel-Ringe');
    expect(h.querySelector('.pb-tsub')).toBeNull();
  });
});
