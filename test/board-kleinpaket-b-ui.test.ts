/**
 * @fileoverview Browser points of Kleinpaket B: B7 (the level page shows ONE light/dark switch: the board head's is hidden
 * there at any width, checked in a real browser during the work; here the rule's shape), B8 (the family board reloads on a
 * `board-updated` that concerns the project) and B9 (`?m=` in the address of a level page).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';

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

describe('B9: `?m=<metres>` in the address of a level page', () => {
  const fx = (f: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', 'L07', f), 'utf8'));
  const karte: any = { lv: 'L07', ...(pruefeLevelkarte(fx('L07.json'), fx('transform.json')) as any) };
  const ende = karte.route[karte.route.length - 1][0] as number;
  const anfang = karte.route[0][0] as number;

  const boot = (adresse: string) => {
    const dom = new JSDOM('<!doctype html><body></body>', {
      url: `http://localhost${adresse}`,
      runScripts: 'outside-only',
    });
    const win = dom.window as any;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js'].map(pub).join('\n')}\nwindow.__karte = boardLevelkarteEl; window.__mini = boardLevelMiniEl;`
    );
    const bau = () => {
      const wrap: HTMLElement = win.__karte({ karte, bildUrl: '/x/bild.png' });
      win.document.body.append(wrap);
      const zoomEl = wrap.querySelector('.pb-lk-zoom') as HTMLElement;
      const img = wrap.querySelector('img.pb-lk-bild') as HTMLImageElement;
      return { wrap, zoomEl, img };
    };
    return { win, bau, url: () => win.location.pathname + win.location.search + win.location.hash };
  };
  const geladen = (win: any, img: HTMLImageElement) => img.dispatchEvent(new win.Event('load'));

  it('the jump happens when the picture is in: 3x, and the address keeps path, other parameters and hash', () => {
    const { win, bau, url } = boot('/app/?x=1&m=600#/p/lv-07');
    const { zoomEl, img } = bau();
    expect(zoomEl.style.transform).toBe('');
    geladen(win, img);
    expect(zoomEl.style.transform).toContain('scale(3)');
    expect(url()).toBe('/app/?x=1&m=600#/p/lv-07');
  });
  it('the replace keeps the history as it is (no new entry)', () => {
    const { win, bau } = boot('/?m=600#/p/lv-07');
    const n = win.history.length;
    geladen(win, bau().img);
    expect(win.history.length).toBe(n);
  });
  it.each([
    ['empty', ''],
    ['text', 'abc'],
    ['negative', '-5'],
    ['an exponent', '1e3'],
    ['a decimal comma', '12,5'],
    ['a list', '1;2'],
    ['more than 7 digits', '12345678'],
    ['NaN', 'NaN'],
    ['Infinity', 'Infinity'],
    ['four decimals', '1.2345'],
    ['a sign', '+5'],
    ['spaces', ' 5'],
  ])('an invalid value (%s) is ignored without a word: no jump, the address stays', (_n, wert) => {
    const adr = `/?m=${encodeURIComponent(wert)}#/p/lv-07`;
    const { win, bau, url } = boot(adr);
    const { zoomEl, img } = bau();
    geladen(win, img);
    expect(zoomEl.style.transform).toBe('');
    expect(url()).toBe(adr);
  });
  it('without `m` nothing happens', () => {
    const { win, bau, url } = boot('/?x=1#/p/lv-07');
    const { zoomEl, img } = bau();
    geladen(win, img);
    expect(zoomEl.style.transform).toBe('');
    expect(url()).toBe('/?x=1#/p/lv-07');
  });
  it('a value beyond the route lands on its end, and the address says so', () => {
    const { win, bau, url } = boot('/?m=9999999#/p/lv-07');
    const { zoomEl, img } = bau();
    geladen(win, img);
    expect(zoomEl.style.transform).toContain('scale(3)');
    expect(url()).toBe(`/?m=${Math.round(ende)}#/p/lv-07`);
  });
  it('a value before the route lands on its start', () => {
    const { win, bau, url } = boot('/?m=0#/p/lv-07');
    const { img } = bau();
    geladen(win, img);
    expect(url()).toBe(`/?m=${Math.round(anfang)}#/p/lv-07`);
  });
  it('a jump on the page writes `m` back with replaceState (path, other parameters and hash stay)', () => {
    const { win, bau, url } = boot('/app/?x=1#/p/lv-07');
    const { wrap } = bau();
    const n = win.history.length;
    (wrap as any).boardLk.zoomZuM(600);
    expect(url()).toBe('/app/?x=1&m=600#/p/lv-07');
    (wrap as any).boardLk.zoomZuM(700.4);
    expect(url()).toBe('/app/?x=1&m=700#/p/lv-07');
    expect(win.history.length).toBe(n);
  });
  it('the address is used once per page load: a second map built later does not jump again', () => {
    const { win, bau } = boot('/?m=600#/p/lv-07');
    geladen(win, bau().img);
    const zweite = bau();
    geladen(win, zweite.img);
    expect(zweite.zoomEl.style.transform).toBe('');
  });
  it('the small map of the tree (no zoom) does not read the address at all', () => {
    const { win } = boot('/?m=600#/p/lv-07');
    const mini: HTMLElement = win.__mini({ karte, bildUrl: '/x/bild.png' });
    expect(mini.boardLk).toBeUndefined();
    expect(win.location.search).toBe('?m=600');
  });
  it('a page without a level map never reads it: the code lives only in the map builder', () => {
    const punkt = pub('board-punkt-ui.js') + pub('board-seite-ui.js') + pub('board-familie-ui.js');
    expect(punkt).not.toContain('boardLkMLesen');
    expect(punkt).not.toContain("get('m')");
  });
});

describe('B9: another page does not carry the `m` along', () => {
  const boot = (adresse: string) => {
    const dom = new JSDOM('<!doctype html><body></body>', {
      url: `http://localhost${adresse}`,
      runScripts: 'outside-only',
    });
    const win = dom.window as any;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-punkt-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp;`
    );
    return { win, app: Object.create(win.__App.prototype) };
  };
  it('opening another point drops `m` and keeps the other parameters', () => {
    const { win, app } = boot('/app/?x=1&m=600#/p/lv-07');
    app._boardPunktAdresse('st-1', 'replace');
    expect(win.location.pathname + win.location.search + win.location.hash).toBe('/app/?x=1#/p/st-1');
  });
  it('`m` alone leaves no "?" behind; a query without `m` is left exactly as it was', () => {
    const a = boot('/?m=600#/p/lv-07');
    a.app._boardPunktAdresse('st-1', 'replace');
    expect(a.win.location.pathname + a.win.location.search + a.win.location.hash).toBe('/#/p/st-1');
    const b = boot('/?a=b%20c&x=1#/p/lv-07');
    b.app._boardPunktAdresse('st-1', 'replace');
    expect(b.win.location.search).toBe('?a=b%20c&x=1');
  });
  it('closing the page clears the address as before', () => {
    const { win, app } = boot('/?m=600#/p/lv-07');
    app._boardPunktAdresse(null, 'replace');
    expect(win.location.pathname + win.location.search + win.location.hash).toBe('/');
  });
});
