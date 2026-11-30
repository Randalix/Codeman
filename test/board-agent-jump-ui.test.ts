/**
 * @fileoverview "Zum Agenten" (Nach-Live 1): a jump to the owner's session, never a write. Off,
 * with the reason as visible text, when there is no owner, no session, or several carry the name (W5).
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

function boot() {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(`class CodemanApp {}\n${read('board-ui.js')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  const calls: string[] = [];
  app.closeBoard = () => calls.push('close');
  app.selectSession = (id: string) => calls.push(`select:${id}`);
  return { app, calls };
}

describe('Zum Agenten', () => {
  it('a unique session: enabled, closes the board and selects the session', () => {
    const { app, calls } = boot();
    const el = app._boardAgentJump({
      name: 'welt-w2',
      session: { id: 'aaaaaaaa-1111', name: 'welt-w2', status: 'idle' },
    }) as HTMLElement;
    const btn = el.querySelector('button')!;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Zum Agenten ↗');
    expect(el.querySelector('.pb-jump-why')).toBeNull();
    btn.click();
    expect(calls).toEqual(['close', 'select:aaaaaaaa-1111']);
  });

  it.each([
    [null, 'Kein Zuständiger eingetragen'],
    [{ name: 'weg-w9', session: null }, 'Keine Codeman-Session „weg-w9“'],
    [
      { name: 'welt-w2', session: { id: 'aaaaaaaa', name: 'welt-w2', status: 'idle' }, mehrdeutig: 2 },
      'Name „welt-w2“ tragen 2 Sessions, unklar welche',
    ],
  ])('off with the reason shown: %o', (owner, why) => {
    const { app, calls } = boot();
    const el = app._boardAgentJump(owner) as HTMLElement;
    const btn = el.querySelector('button')!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe(why);
    expect(el.querySelector('.pb-jump-why')!.textContent).toBe(why);
    btn.click();
    expect(calls).toEqual([]);
  });
});
