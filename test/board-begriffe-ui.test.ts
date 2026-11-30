/**
 * @fileoverview Terms that unfold (board-begriffe-ui.js): the pure splitter (whole words, longest
 * hit first, first hit per term, nothing inside a link) and the card that opens below the text.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

const B = (alias: string, knoten: string, over: Record<string, unknown> = {}) => ({
  alias,
  knoten,
  name: alias,
  kurz: `Satz zu ${alias}`,
  textStand: 'entwurf',
  ...over,
});

function boot() {
  const dom = new JSDOM(`<!doctype html><body><div id="host"></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-begriffe-ui.js'].map(read).join('\n')}\nwindow.__App = CodemanApp; window.__split = boardBegriffeTeile;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = { open: true, begriffe: { liste: [] } };
  app._boardBaumGoto = vi.fn();
  return { app, win, doc: win.document as Document, split: win.__split as (t: unknown, b: unknown[]) => any[] };
}

describe('boardBegriffeTeile', () => {
  it('whole words only, case blind', () => {
    const { split } = boot();
    const b = [B('Slalom', 'punkt:slalom')];
    expect(
      split('Im Brems-Slalom, nicht im Slalomfahren', b)
        .filter((x: any) => x.begriff)
        .map((x: any) => x.wort)
    ).toEqual(['Slalom']);
    expect(split('slalom', b)).toEqual([expect.objectContaining({ wort: 'slalom' })]);
    expect(split('Slalomfahren', b)).toEqual(['Slalomfahren']);
  });

  it('the longest hit first: "Brems-Slalom" wins over "Slalom"', () => {
    const { split } = boot();
    const out = split('Der Brems-Slalom ist es', [B('Slalom', 'punkt:a'), B('Brems-Slalom', 'punkt:b')]);
    expect(out.filter((x: any) => x.begriff).map((x: any) => [x.wort, x.begriff.knoten])).toEqual([
      ['Brems-Slalom', 'punkt:b'],
    ]);
  });

  it('only the first hit of a term per text; a second term still links', () => {
    const { split } = boot();
    const out = split('Slalom, wieder Slalom, dann Kurve', [B('Slalom', 'punkt:a'), B('Kurve', 'punkt:k')]);
    expect(out.filter((x: any) => x.begriff).map((x: any) => x.wort)).toEqual(['Slalom', 'Kurve']);
    expect(out.join('')).toContain('wieder Slalom');
  });

  it('a link part is left alone and a term inside it does not link', () => {
    const { split } = boot();
    const teile = ['Siehe ', { ziel: 'punkt:x', wort: 'Slalom' }, ' und der Slalom'];
    const out = split(teile, [B('Slalom', 'punkt:a')]);
    expect(out[1]).toEqual({ ziel: 'punkt:x', wort: 'Slalom' });
    expect(out.filter((x: any) => x.begriff).length).toBe(1);
  });

  it('no begriffe: the text comes back whole; umlauts count as letters', () => {
    const { split } = boot();
    expect(split('nur Text', [])).toEqual(['nur Text']);
    expect(split('Überholzone', [B('holzone', 'punkt:a')])).toEqual(['Überholzone']);
  });
});

describe('the card below the text', () => {
  it('a click opens it right under the text, a second click or ✕ closes it; text stays text', () => {
    const { app, doc } = boot();
    app._board.begriffe.liste = [
      B('Gegenverkehr', 'punkt:g', {
        kurz: 'Autos <b>kommen</b> entgegen',
        beispiel: 'L7',
        bild: 'a0a0a0a0-1111-4222-8333-444455556666/c1c1c1c1-1111-4222-8333-444455556666',
      }),
    ];
    const host = doc.getElementById('host')!;
    const p = app._boardBText('p', 'frage', 'Wo soll Gegenverkehr stehen?');
    host.append(p, doc.createElement('hr'));
    const btn = p.querySelector('.pb-begriff') as HTMLButtonElement;
    expect(btn.tagName).toBe('BUTTON');
    expect(p.textContent).toBe('Wo soll Gegenverkehr stehen?');
    btn.click();
    const z = p.nextElementSibling as HTMLElement;
    expect(z.classList.contains('pb-zettel')).toBe(true);
    expect(z.querySelector('b')).not.toBeNull(); // the name
    expect(z.querySelector('.pb-zettel-text p')!.textContent).toBe('Autos <b>kommen</b> entgegen');
    expect(z.querySelector('img')!.getAttribute('src')).toBe(
      '/api/board/a0a0a0a0-1111-4222-8333-444455556666/kopie/c1c1c1c1-1111-4222-8333-444455556666'
    );
    expect(z.textContent).toContain('Text: Entwurf, unbestätigt');
    expect(z.textContent).not.toContain('Kenne ich');
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    (z.querySelector('.pb-zettel-akt .pb-btn') as HTMLButtonElement).click();
    expect(app._boardBaumGoto).toHaveBeenCalledWith('punkt:g');
    btn.click();
    expect(p.nextElementSibling!.tagName).toBe('HR');
    btn.click();
    (p.nextElementSibling as HTMLElement).querySelector<HTMLButtonElement>('.pb-zettel-zu')!.click();
    expect(p.nextElementSibling!.tagName).toBe('HR');
  });

  it('inside a button the term is a span: its tap opens the card and does not click the button; the card goes after the anker', () => {
    const { app, doc } = boot();
    app._board.begriffe.liste = [B('Slalom', 'punkt:s')];
    const host = doc.getElementById('host')!;
    const acts = doc.createElement('div');
    const btn = doc.createElement('button');
    const onBtn = vi.fn();
    btn.onclick = onBtn;
    btn.append(app._boardBText('span', null, 'A: nur im Slalom', { inButton: true, anker: () => acts }));
    acts.append(btn);
    host.append(acts);
    const term = btn.querySelector('.pb-begriff') as HTMLElement;
    expect(term.tagName).toBe('SPAN');
    term.click();
    expect(onBtn).not.toHaveBeenCalled();
    expect(acts.nextElementSibling!.classList.contains('pb-zettel')).toBe(true);
  });

  it('a bare copy id is a milestone copy of the theme; no theme, no picture; a text without a term has no buttons', () => {
    const { app } = boot();
    app._board.begriffe.liste = [B('Slalom', 'punkt:s', { bild: 'c1c1c1c1-1111-4222-8333-444455556666' })];
    expect(app._boardZettelBild('c1c1c1c1-1111-4222-8333-444455556666')).toBeNull();
    app._boardProjekt = () => 'neon';
    expect(app._boardZettelBild('c1c1c1c1-1111-4222-8333-444455556666', 'punkt:vg-gegenverkehr')).toBe(
      '/api/board/projekt/neon/meilenstein/vg-gegenverkehr/kopie/c1c1c1c1-1111-4222-8333-444455556666'
    );
    expect(app._boardBText('p', null, 'nichts hier').querySelector('.pb-begriff')).toBeNull();
  });
});
