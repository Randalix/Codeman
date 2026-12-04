/**
 * @fileoverview The commit line at an approval request (C2, board-stand-ui.js `boardCommitEl`, used by the card and "Für dich"):
 * the same words as the server's `commitZeile`, "in dev: ja" never without the time, "nein" marked, the short sha copies the full
 * one, no field = "Stand unklar", text only (no innerHTML).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitZeile, pruefZeit } from '../src/board/board-commit.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const SHA = '0123456789abcdef0123456789abcdef01234567';
const c = (o: Record<string, unknown> = {}) => ({
  sha: SHA,
  branch: 'feat/x',
  repo: 'neon-game',
  devRef: 'origin/dev',
  inDev: true,
  geprueftAm: '2026-12-03T10:41:00.000Z',
  ...o,
});

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-stand-ui.js'].map(pub).join('\n')}\nwindow.__el = boardCommitEl;`
  );
  return win;
}

describe('boardCommitEl', () => {
  it('the words of the server line, for yes, no and unknown', () => {
    const win = boot();
    for (const inDev of [true, false, null]) {
      const x = c({ inDev });
      expect(win.__el(x).textContent).toBe(commitZeile(x as never, pruefZeit(x.geprueftAm)));
    }
  });
  it('K6: the time of the check is always in the line', () => {
    const win = boot();
    for (const inDev of [true, false, null])
      expect(win.__el(c({ inDev })).textContent).toMatch(/\(vom Agenten geprüft, 2026-12-03 10:41\)$/);
  });
  it('"nein" is marked, "ja" and "unbekannt" are not', () => {
    const win = boot();
    expect(win.__el(c({ inDev: false })).querySelector('.pb-commit-dev.nein')).not.toBeNull();
    expect(win.__el(c({ inDev: true })).querySelector('.pb-commit-dev.nein')).toBeNull();
    expect(win.__el(c({ inDev: null })).querySelector('.pb-commit-dev.nein')).toBeNull();
  });
  it('a click on the short sha copies the full one', () => {
    const win = boot();
    const writeText = vi.fn();
    Object.defineProperty(win.navigator, 'clipboard', { value: { writeText }, configurable: true });
    const el = win.__el(c());
    const b = el.querySelector('.pb-commit-sha');
    expect(b.textContent).toBe('0123456');
    b.click();
    expect(writeText).toHaveBeenCalledWith(SHA);
  });
  it('without the field: "Stand unklar", grey', () => {
    const win = boot();
    for (const x of [undefined, null, {}]) {
      const el = win.__el(x);
      expect(el.textContent).toBe('Stand unklar');
      expect(el.classList.contains('ohne')).toBe(true);
    }
  });
  it('with ohneStand: "kein Code-Stand: <Grund>", the reason as text only', () => {
    const win = boot();
    const el = win.__el(undefined, { grund: 'Konzeptbilder <b>x</b>' });
    expect(el.textContent).toBe('kein Code-Stand: Konzeptbilder <b>x</b>');
    expect(el.querySelector('b')).toBeNull();
  });
  it('markup in branch or repo stays text', () => {
    const win = boot();
    const el = win.__el(c({ branch: '<img src=x onerror=alert(1)>' }));
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>');
  });
  it('rules: no innerHTML, colours only from the board variables', () => {
    expect(pub('board-stand-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML/);
    const css = pub('board.css');
    const teil = css.slice(css.indexOf('/* ── C2'));
    expect(teil.length).toBeGreaterThan(100);
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
});
