/**
 * @fileoverview Browser points of Kleinpaket B: B7 (the level page shows ONE light/dark switch: the board head's is hidden
 * there at any width, checked in a real browser during the work; here the rule's shape), B8 (the family board reloads on a
 * `board-updated` that concerns the project) and B9 (`?m=` in the address of a level page).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

describe('B7: one light/dark switch on the level page', () => {
  const css = pub('board.css');
  it("the board head's switch is hidden whenever the page has the level head's own, outside any media query", () => {
    const regel =
      '.pb-root:has(.pb-ps-zeile > .pb-thema-schalter) .pb-top-btns > .pb-thema-schalter {\n  display: none;\n}';
    const i = css.indexOf(regel);
    expect(i).toBeGreaterThan(-1);
    // not nested in an @media block: the text between the last closing brace at depth 0 and the rule holds no open @media
    const davor = css.slice(0, i);
    const offen = (davor.match(/@media[^{]*\{/g) || []).length - (davor.match(/\n\}\n/g) || []).length;
    expect(davor.slice(davor.lastIndexOf('@media')).includes('\n}\n') || offen <= 0).toBe(true);
  });
  it("the phone rule and the level head's switch rule are still there", () => {
    expect(css).toContain('.pb-top-btns > .pb-thema-schalter {\n    display: none;\n  }');
    expect(css).toContain('.pb-ps-zeile > .pb-thema-schalter {\n  margin-inline-start: auto;\n}');
  });
  it('only the level head builds its own switch in the page head', () => {
    const verlauf = pub('board-punkt-verlauf-ui.js');
    expect(verlauf.match(/_boardThemaSchalterEl\(\)/g)).toHaveLength(1);
  });
});

describe('B8: the picture board reloads on a board:updated that concerns the project', () => {
  const boot = () => {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const win = dom.window as any;
    // the page's clock and timers are the ones vitest fakes
    win.Date = Date;
    win.setTimeout = (...a: Parameters<typeof setTimeout>) => setTimeout(...a);
    win.clearTimeout = (...a: Parameters<typeof clearTimeout>) => clearTimeout(...a);
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-familie-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp;`
    );
    const app = Object.create(win.__App.prototype);
    app._board = {
      open: true,
      tafel: { key: 'neon/strassen', geladenAm: Date.now(), data: { zahlen: {} } },
      baum: { sel: 'bereich:strassen' },
    };
    app._renderBoard = vi.fn();
    app.loadBoard = vi.fn();
    return { app };
  };
  afterEach(() => vi.useRealTimers());

  it.each([
    ['projekt', { projekt: 'neon', punkt: 'x' }],
    ['meilenstein of the project', { meilenstein: 'neon/lv-01' }],
  ])('%s: the cache is dropped at once and the board drawn again', (_n, d) => {
    vi.useFakeTimers();
    const { app } = boot();
    app._boardTafelNeu(d);
    expect(app._board.tafel.geladenAm).toBe(0);
    expect(app._renderBoard).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['only a task', { task: 'abc' }],
    ['a task that is null', { task: null }],
    ['another project', { projekt: 'andere' }],
    ['a milestone of another project', { meilenstein: 'andere/lv-01' }],
    ['a prefix that only looks alike', { meilenstein: 'neonx/lv-01' }],
    ['a milestone that is no text', { meilenstein: 5 }],
    ['an empty object', {}],
    ['null', null],
    ['a text', 'neon'],
  ])('%s does not touch it', (_n, d) => {
    vi.useFakeTimers();
    const { app } = boot();
    const vorher = app._board.tafel.geladenAm;
    app._boardTafelNeu(d);
    expect(app._board.tafel.geladenAm).toBe(vorher);
    expect(app._renderBoard).not.toHaveBeenCalled();
  });
  it('at most every 2 s: a burst makes one more reload at the end of the window', () => {
    vi.useFakeTimers();
    const { app } = boot();
    app._boardTafelNeu({ projekt: 'neon' });
    expect(app._renderBoard).toHaveBeenCalledTimes(1);
    app._board.tafel.geladenAm = 123; // loaded again meanwhile
    vi.advanceTimersByTime(300);
    for (let i = 0; i < 5; i++) app._boardTafelNeu({ projekt: 'neon' });
    expect(app._renderBoard).toHaveBeenCalledTimes(1);
    expect(app._board.tafel.geladenAm).toBe(123);
    vi.advanceTimersByTime(1699);
    expect(app._renderBoard).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(2);
    expect(app._renderBoard).toHaveBeenCalledTimes(2);
    expect(app._board.tafel.geladenAm).toBe(0);
  });
  it('a load that is running ends with the old data and asks again once', async () => {
    vi.useFakeTimers();
    const { app } = boot();
    let fertig!: (d: unknown) => void;
    app._apiJson = vi.fn(() => new Promise((r) => (fertig = r)));
    app._board.tafel = { key: 'neon/strassen' };
    app._boardTafelDaten('neon', 'strassen');
    expect(app._board.tafel.laedt).toBe(true);
    app._boardTafelNeu({ projekt: 'neon' });
    expect(app._board.tafel.neuNoetig).toBe(true);
    fertig({ zahlen: {}, familien: [], ohneOrdner: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(app._board.tafel.laedt).toBe(false);
    expect(app._board.tafel.geladenAm).toBe(0);
    expect(app._board.tafel.neuNoetig).toBe(false);
    expect(app._board.tafel.data).toBeTruthy();
  });
  it('the cache of the area stays 30 s without an event (unchanged)', () => {
    vi.useFakeTimers();
    const { app } = boot();
    app._apiJson = vi.fn(async () => ({ zahlen: {}, familien: [], ohneOrdner: [] }));
    app._boardTafelDaten('neon', 'strassen');
    expect(app._apiJson).not.toHaveBeenCalled();
    vi.advanceTimersByTime(31_000);
    app._boardTafelDaten('neon', 'strassen');
    expect(app._apiJson).toHaveBeenCalledTimes(1);
  });
  it('wired into the SSE handler: an open board passes the payload on, a closed one does nothing', () => {
    vi.useFakeTimers();
    const { app } = boot();
    app._onBoardUpdated({ projekt: 'neon' });
    expect(app._board.tafel.geladenAm).toBe(0);
    expect(app.loadBoard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(app.loadBoard).toHaveBeenCalledTimes(1);
    const zu = boot();
    zu.app._board.open = false;
    zu.app._onBoardUpdated({ projekt: 'neon' });
    expect(zu.app._board.tafel.geladenAm).not.toBe(0);
  });
  it('another area open: the cache goes, nothing is drawn needlessly', () => {
    vi.useFakeTimers();
    const { app } = boot();
    app._board.baum.sel = 'bereich:autos';
    app._boardTafelNeu({ projekt: 'neon' });
    expect(app._board.tafel.geladenAm).toBe(0);
    expect(app._renderBoard).not.toHaveBeenCalled();
  });
});
