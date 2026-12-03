/**
 * @fileoverview The Plan Board's own address (Joe 30.11.): /board, /board/<projekt>,
 * /board/<projekt>/<knoten> open the board at once; on such a page the address follows the shown
 * project and node. Other paths (/, /session/:id) never open it and are never rewritten.
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

function boot(url: string, base?: string) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url, runScripts: 'outside-only' });
  const win = dom.window as any;
  if (base !== undefined) win.__CODEMAN_BASE__ = base;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${read('board-ui.js')}\nwindow.__App = CodemanApp; window.__lesen = boardPfadLesen; window.__bauen = boardPfadBauen;`
  );
  const app = Object.create(win.__App.prototype);
  const calls: string[] = [];
  app.applyBoardVisibility = () => calls.push('visible');
  app.openBoard = () => {
    calls.push('open');
    app._board = { open: true, view: 'fuer', projekt: 'neon', list: null };
  };
  app._boardBaumGoto = (id: string) => {
    calls.push(`goto:${id}`);
    return Promise.resolve();
  };
  return { win, app, calls };
}

describe('board address', () => {
  it('reads /board, /board/<projekt>, /board/<projekt>/<knoten>; nothing else', () => {
    const { win } = boot('http://localhost/');
    expect(win.__lesen('/board')).toEqual({ projekt: null, knoten: null });
    expect(win.__lesen('/board/')).toEqual({ projekt: null, knoten: null });
    expect(win.__lesen('/board/neon')).toEqual({ projekt: 'neon', knoten: null });
    expect(win.__lesen('/board/neon/punkt:lv-07')).toEqual({ projekt: 'neon', knoten: 'punkt:lv-07' });
    expect(win.__lesen('/board/neon/karte%3A3f2a91c0')).toEqual({ projekt: 'neon', knoten: 'karte:3f2a91c0' });
    for (const p of ['/', '/session/abc', '/boards', '/board/a/b/c', '/api/board']) expect(win.__lesen(p)).toBeNull();
    expect(win.__bauen('neon', 'punkt:lv-07')).toBe('/board/neon/punkt:lv-07');
    expect(win.__bauen('neon', null)).toBe('/board/neon');
    expect(win.__bauen(null, null)).toBe('/board');
  });

  it('under a reverse-proxy base the prefix is stripped and kept', () => {
    const { win } = boot('http://localhost/codeman/board/neon', '/codeman');
    expect(win.__lesen('/codeman/board/neon/punkt:lv-07')).toEqual({ projekt: 'neon', knoten: 'punkt:lv-07' });
    expect(win.__lesen('/codeman/')).toBeNull();
    expect(win.__bauen('neon', null)).toBe('/codeman/board/neon');
  });

  it('/board/<projekt>/<knoten> opens the board (also when switched off here), then shows project and node once', () => {
    const { app, calls } = boot('http://localhost/board/landingpage/punkt:lv-07');
    const set: string[] = [];
    app._boardSetProjekt = (k: string) => set.push(k);
    app._boardAusAdresse();
    expect(calls).toEqual(['visible', 'open']);
    expect(app._boardEnabledOverride).toBe(true);
    app._board.list = { projekte: [{ key: 'neon' }, { key: 'landingpage' }] };
    app._boardAdresseAnwenden();
    expect(set).toEqual(['landingpage']);
    expect(calls.at(-1)).toBe('goto:punkt:lv-07');
    app._boardAdresseAnwenden();
    expect(set).toHaveLength(1);
  });

  it('the settings chip keeps the saved "off" while /board overrides it; switching it clears the hint (K2)', () => {
    const { win } = boot('http://localhost/board');
    const doc = win.document;
    doc.body.innerHTML = '<label><input type="checkbox" id="appSettingsShowProblemBoard"></label>';
    const app = Object.create(win.__App.prototype);
    app._boardRefreshBtnTitle = () => {};
    app.closeBoard = () => {};
    app.openBoard = () => {
      app._board = { open: true };
    };
    const chip = doc.getElementById('appSettingsShowProblemBoard') as HTMLInputElement;
    // Default ON: "off" is saved only by an explicit '0' (the test used to rely on "no entry = off").
    win.localStorage.setItem('codeman-board-enabled', '0');
    app._boardAusAdresse();
    expect(chip.checked).toBe(false);
    expect(chip.closest('label')!.title).toContain('über /board geöffnet');
    app.setBoardEnabled(true);
    expect(chip.checked).toBe(true);
    expect(chip.closest('label')!.title).toBe('');
    expect(win.localStorage.getItem('codeman-board-enabled')).toBe('1');
  });

  it('K3 (default ON): /board without a saved entry shows no hint and the chip is ticked', () => {
    const { win } = boot('http://localhost/board');
    const doc = win.document;
    doc.body.innerHTML = '<label><input type="checkbox" id="appSettingsShowProblemBoard"></label>';
    const app = Object.create(win.__App.prototype);
    app._boardRefreshBtnTitle = () => {};
    app.closeBoard = () => {};
    app.openBoard = () => {
      app._board = { open: true };
    };
    const chip = doc.getElementById('appSettingsShowProblemBoard') as HTMLInputElement;
    app._boardAusAdresse();
    expect(chip.checked).toBe(true);
    expect(chip.closest('label')!.title).toBe('');
  });

  it('an unknown project in the address is ignored; / never opens the board', () => {
    const a = boot('http://localhost/board/gibtsnicht');
    const set: string[] = [];
    a.app._boardSetProjekt = (k: string) => set.push(k);
    a.app._boardAusAdresse();
    a.app._board.list = { projekte: [{ key: 'neon' }] };
    a.app._boardAdresseAnwenden();
    expect(set).toEqual([]);
    const b = boot('http://localhost/');
    b.app._boardAusAdresse();
    expect(b.calls).toEqual([]);
  });

  it('on a /board page the address follows project and tree node; elsewhere it stays', () => {
    const { win, app } = boot('http://localhost/board?weg=x');
    app._board = { open: true, view: 'baum', baum: { sel: 'punkt:lv-08' }, list: { projekte: [{ key: 'neon' }] } };
    app._boardProjekt = () => 'neon';
    app._boardAdresseSchreiben();
    expect(win.location.pathname + win.location.search).toBe('/board/neon/punkt:lv-08?weg=x');
    app._board.view = 'fuer';
    app._boardAdresseSchreiben();
    expect(win.location.pathname).toBe('/board/neon');
    const other = boot('http://localhost/session/abc');
    other.app._board = { open: true, view: 'baum', baum: { sel: 'punkt:lv-08' } };
    other.app._boardProjekt = () => 'neon';
    other.app._boardAdresseSchreiben();
    expect(other.win.location.pathname).toBe('/session/abc');
  });

  it("Review P2 K2: writing the path keeps an open point page's #/p/<key>", () => {
    const { win, app } = boot('http://localhost/board#/p/lv-07');
    app._board = { open: true, view: 'baum', baum: { sel: 'punkt:lv-07' }, list: { projekte: [{ key: 'neon' }] } };
    app._boardProjekt = () => 'neon';
    app._boardAdresseSchreiben();
    expect(win.location.pathname).toBe('/board/neon/punkt:lv-07');
    expect(win.location.hash).toBe('#/p/lv-07');
  });
});
