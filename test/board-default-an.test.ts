/**
 * @fileoverview Board default ON (Joe's rule "feature switches default on"): `isBoardEnabled()` is true unless `codeman-board-enabled`
 * is '0'; no entry, '1' and blocked storage are on. The header button and the settings chip follow; the hint at the chip ("opened via
 * /board; off on this device") shows only for an explicit '0'. `setBoardEnabled` still writes '1' / '0'. Phones (Q1 (9), variant c): the
 * header button follows the same switch, no phone rule hides it.
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const KEY = 'codeman-board-enabled';

function boot(opts: { eintrag?: string; gesperrt?: boolean; vonAdresse?: boolean } = {}) {
  const dom = new JSDOM(
    '<!doctype html><body><button id="problemBoardBtn" class="btn-problem-board btn-problem-board--hidden"></button>' +
      '<label><input type="checkbox" id="appSettingsShowProblemBoard"></label><div id="problemBoard" hidden></div></body>',
    { url: 'http://localhost/', runScripts: 'outside-only' }
  );
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  if (opts.eintrag !== undefined) win.localStorage.setItem(KEY, opts.eintrag);
  if (opts.gesperrt)
    Object.defineProperty(win, 'localStorage', {
      get() {
        throw new Error('blocked');
      },
    });
  win.eval(`class CodemanApp {}\n${pub('board-ui.js')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app.getShortcutRegistry = () => [];
  if (opts.vonAdresse) app._boardVonAdresse = true;
  const doc = win.document as Document;
  const knopf = () => doc.getElementById('problemBoardBtn')!;
  const chip = () => doc.getElementById('appSettingsShowProblemBoard') as HTMLInputElement;
  return { win, app, doc, knopf, chip };
}
const sichtbar = (k: HTMLElement) => !k.classList.contains('btn-problem-board--hidden');

describe('the board is on unless it was switched off', () => {
  it('no entry: the header button is shown, the chip is ticked', () => {
    const { app, knopf, chip } = boot();
    expect(app.isBoardEnabled()).toBe(true);
    app.applyBoardVisibility();
    expect(sichtbar(knopf())).toBe(true);
    expect(chip().checked).toBe(true);
  });
  it("an explicit '0': hidden, chip off", () => {
    const { app, knopf, chip } = boot({ eintrag: '0' });
    expect(app.isBoardEnabled()).toBe(false);
    app.applyBoardVisibility();
    expect(sichtbar(knopf())).toBe(false);
    expect(chip().checked).toBe(false);
  });
  it("'1': shown, chip ticked", () => {
    const { app, knopf, chip } = boot({ eintrag: '1' });
    expect(app.isBoardEnabled()).toBe(true);
    app.applyBoardVisibility();
    expect(sichtbar(knopf())).toBe(true);
    expect(chip().checked).toBe(true);
  });
  it('blocked storage: on (nothing is stored, nothing throws)', () => {
    const { app, knopf } = boot({ gesperrt: true });
    expect(app.isBoardEnabled()).toBe(true);
    app.applyBoardVisibility();
    expect(sichtbar(knopf())).toBe(true);
    app.setBoardEnabled(false); // applies to this page only
    expect(sichtbar(knopf())).toBe(false);
  });
  it("any other stored value counts as on; only '0' is off", () => {
    for (const v of ['', 'true', 'nein', '2'])
      expect(boot({ eintrag: v }).app.isBoardEnabled(), JSON.stringify(v)).toBe(true);
  });
});

describe('the chip and its saved value', () => {
  it('whoever switches the chip off keeps "off"; switching on writes 1', () => {
    const { app, win, knopf } = boot();
    app.setBoardEnabled(false);
    expect(win.localStorage.getItem(KEY)).toBe('0');
    expect(app.isBoardEnabled()).toBe(false);
    expect(sichtbar(knopf())).toBe(false);
    app.setBoardEnabled(true);
    expect(win.localStorage.getItem(KEY)).toBe('1');
    expect(sichtbar(knopf())).toBe(true);
  });
  it('opened via /board WITHOUT an entry: no hint at the chip, the chip is ticked', () => {
    const { app, chip } = boot({ vonAdresse: true });
    app.applyBoardVisibility();
    expect(chip().checked).toBe(true);
    expect((chip().closest('label') as HTMLElement).title).toBe('');
  });
  it("opened via /board with an explicit '0': the hint stands and the chip stays off (what is saved on this device)", () => {
    const { app, chip } = boot({ eintrag: '0', vonAdresse: true });
    // the address opened the board for this page: the override is on, the saved value is off
    app._boardEnabledOverride = true;
    app.applyBoardVisibility();
    expect(chip().checked).toBe(false);
    expect((chip().closest('label') as HTMLElement).title).toBe(
      'Auf dieser Seite über /board geöffnet; auf diesem Gerät ist es aus.'
    );
  });
});

describe('phones', () => {
  it('mobile.css has NO rule for the header button (Q1 (9), variant c: it is shown on phones while the board is on)', () => {
    expect(pub('mobile.css')).not.toMatch(/btn-problem-board/);
  });
  it('on a phone width the button follows the switch like anywhere: no entry and "1" shown, "0" hidden, a change in the settings applies at once', () => {
    for (const [eintrag, an] of [
      [undefined, true],
      ['1', true],
      ['0', false],
    ] as const) {
      const { win, app, knopf } = boot({ eintrag });
      Object.defineProperty(win, 'innerWidth', { value: 360, configurable: true });
      win.matchMedia = (q: string) => ({
        matches: /max-width:\s*(\d+)px/.test(q) ? 360 <= Number(/max-width:\s*(\d+)px/.exec(q)![1]) : false,
      });
      app.applyBoardVisibility();
      expect(sichtbar(knopf()), String(eintrag)).toBe(an);
    }
    const { app, knopf } = boot({ eintrag: '0' });
    app.applyBoardVisibility();
    expect(sichtbar(knopf())).toBe(false);
    app.setBoardEnabled(true);
    expect(sichtbar(knopf())).toBe(true);
    app.setBoardEnabled(false);
    expect(sichtbar(knopf())).toBe(false);
  });
  it('the board file names the default ON (no stale "default OFF")', () => {
    const k = pub('board-ui.js').slice(0, 1400);
    expect(k).toMatch(/default ON/);
    expect(k).not.toMatch(/default OFF/);
  });
});
