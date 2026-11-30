/**
 * @fileoverview Bildansicht (Joe 30.11. "bilder navigierbar im board"): the lightbox pages over the whole
 * list (pictures and videos), shows "2 / 5" and the picture's "worauf achten" line, swipes on touch, zooms
 * by double click or pinch, pans while zoomed, and changes instantly. The parts strip hands the lightbox
 * every picture and video of the entry, each part's picture with its sentence.
 */
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(`../src/web/public/${f}`, import.meta.url), 'utf-8');
const T = '3f2a91c0-1111-4222-8333-444455556666';

function boot() {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.requestAnimationFrame = () => 0;
  win.eval(
    `class CodemanApp {}\n${read('board-ui.js')}\n${read('board-plan-ui.js')}\n${read('board-media-ui.js')}\nwindow.__App = CodemanApp; window.__teile = boardTeileEl;`
  );
  const app = Object.create(win.__App.prototype);
  return { win, app, doc: win.document as Document };
}

const LIST = [
  { kind: 'bild', src: '/a.png', name: 'a.png', achten: 'Kante links sauber?' },
  { kind: 'bild', src: '/b.png', name: 'b.png', hinweis: 'Rad noch ohne Profil' },
  { kind: 'video', src: '/c.mp4', name: 'c.mp4', achten: 'Ruckelt der Übergang?' },
];

function ptr(win: any, type: string, id: number, x: number, y: number) {
  const ev = new win.MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(ev, 'pointerId', { value: id });
  Object.defineProperty(ev, 'pointerType', { value: 'touch' });
  return ev;
}

describe('Bildansicht', () => {
  it('counter and "worauf achten" follow the shown entry; a video plays in the same frame', () => {
    const { app, doc } = boot();
    app._boardOpenLightbox(LIST, 0);
    const zahl = () => doc.querySelector('.pb-lightbox-zahl')!.textContent;
    const achten = () => doc.querySelector('.pb-lightbox-achten') as HTMLElement;
    expect(zahl()).toBe('1 / 3');
    expect(achten().hidden).toBe(false);
    expect(achten().textContent).toBe('Worauf achten: Kante links sauber?');
    expect(doc.querySelector('.pb-lightbox-cap')!.textContent).toBe('1 / 3 · a.png');
    (doc.querySelectorAll('.pb-lightbox-nav')[1] as HTMLButtonElement).click();
    expect(zahl()).toBe('2 / 3');
    expect(achten().hidden).toBe(true);
    expect(doc.querySelector('.pb-lightbox-hinweis')!.textContent).toBe('Hinweis des Agenten: Rad noch ohne Profil');
    (doc.querySelectorAll('.pb-lightbox-nav')[1] as HTMLButtonElement).click();
    expect(doc.querySelector('.pb-lightbox-stage video')).toBeTruthy();
    expect(achten().textContent).toBe('Worauf achten: Ruckelt der Übergang?');
  });

  it('a horizontal swipe pages, a short or vertical one does not', () => {
    const { win, app, doc } = boot();
    app._boardOpenLightbox(LIST, 0);
    const stage = doc.querySelector('.pb-lightbox-stage')!;
    const zahl = () => doc.querySelector('.pb-lightbox-zahl')!.textContent;
    const swipe = (dx: number, dy: number) => {
      stage.dispatchEvent(ptr(win, 'pointerdown', 1, 200, 200));
      stage.dispatchEvent(ptr(win, 'pointermove', 1, 200 + dx, 200 + dy));
      stage.dispatchEvent(ptr(win, 'pointerup', 1, 200 + dx, 200 + dy));
    };
    swipe(-120, 10);
    expect(zahl()).toBe('2 / 3');
    swipe(-30, 0);
    expect(zahl()).toBe('2 / 3');
    swipe(-80, 150);
    expect(zahl()).toBe('2 / 3');
    swipe(120, 0);
    expect(zahl()).toBe('1 / 3');
    swipe(120, 0);
    expect(zahl()).toBe('1 / 3');
  });

  it('double click zooms in and out; while zoomed a drag pans instead of paging; paging resets the zoom', () => {
    const { win, app, doc } = boot();
    app._boardOpenLightbox(LIST, 0);
    const stage = doc.querySelector('.pb-lightbox-stage')!;
    const img = () => stage.querySelector('img') as HTMLImageElement;
    stage.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, clientX: 0, clientY: 0 }));
    expect(img().style.transform).toContain('scale(2.5)');
    expect(stage.classList.contains('zoom')).toBe(true);
    stage.dispatchEvent(ptr(win, 'pointerdown', 1, 0, 0));
    stage.dispatchEvent(ptr(win, 'pointermove', 1, -120, 0));
    stage.dispatchEvent(ptr(win, 'pointerup', 1, -120, 0));
    expect(doc.querySelector('.pb-lightbox-zahl')!.textContent).toBe('1 / 3');
    expect(img().style.transform).toContain('translate(-120px, 0px)');
    stage.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    expect(img().style.transform).toBe('');
    stage.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    (doc.querySelectorAll('.pb-lightbox-nav')[1] as HTMLButtonElement).click();
    expect(img().style.transform).toBe('');
    expect(stage.classList.contains('zoom')).toBe(false);
  });

  it('a pointer left hanging on the last picture does not turn the next finger into a pinch (K1)', () => {
    const { win, app, doc } = boot();
    app._boardOpenLightbox(LIST, 0);
    const stage = doc.querySelector('.pb-lightbox-stage')!;
    stage.dispatchEvent(ptr(win, 'pointerdown', 7, 0, 0));
    (doc.querySelectorAll('.pb-lightbox-nav')[1] as HTMLButtonElement).click();
    stage.dispatchEvent(ptr(win, 'pointerdown', 1, 200, 0));
    stage.dispatchEvent(ptr(win, 'pointermove', 1, 400, 0));
    expect((stage.querySelector('img') as HTMLImageElement).style.transform).toBe('');
    stage.dispatchEvent(ptr(win, 'pointerup', 1, 400, 0));
    expect(doc.querySelector('.pb-lightbox-zahl')!.textContent).toBe('1 / 3');
  });

  it('two fingers pinch the zoom (clamped to 1..4)', () => {
    const { win, app, doc } = boot();
    app._boardOpenLightbox(LIST, 0);
    const stage = doc.querySelector('.pb-lightbox-stage')!;
    stage.dispatchEvent(ptr(win, 'pointerdown', 1, -50, 0));
    stage.dispatchEvent(ptr(win, 'pointerdown', 2, 50, 0));
    stage.dispatchEvent(ptr(win, 'pointermove', 2, 150, 0));
    const t = (stage.querySelector('img') as HTMLImageElement).style.transform;
    expect(t).toContain('scale(2)');
    stage.dispatchEvent(ptr(win, 'pointermove', 2, 1000, 0));
    expect((stage.querySelector('img') as HTMLImageElement).style.transform).toContain('scale(4)');
    stage.dispatchEvent(ptr(win, 'pointerup', 2, 1000, 0));
    stage.dispatchEvent(ptr(win, 'pointerup', 1, -50, 0));
    expect(doc.querySelector('.pb-lightbox-zahl')!.textContent).toBe('1 / 3');
  });

  it('the parts strip opens all pictures and videos of the entry, a part with its sentence', () => {
    const { win, doc } = boot();
    const opened: any[] = [];
    const refs = [
      { art: 'datei', pfad: 'out/rad.png', kopie: { id: 'k1', mime: 'image/png' } },
      { art: 'datei', pfad: 'out/fahrt.mp4', kopie: { id: 'k2', mime: 'video/mp4' } },
      { art: 'datei', pfad: 'out/gesamt.png', kopie: { id: 'k3', mime: 'image/png' } },
    ];
    const teile = [{ name: 'Rad', zustand: 'offen', bild: 'k1', text: 'Speichen gleichmäßig?' }];
    const el = win.__teile(T, teile, refs, (list: any[], k: number) => opened.push([list, k]));
    doc.body.append(el);
    (el.querySelector('.pb-teil-big img') as HTMLElement).click();
    const [list, k] = opened[0];
    expect(list.map((m: any) => m.kind)).toEqual(['bild', 'video', 'bild']);
    expect(list[0]).toMatchObject({ name: 'Rad', hinweis: 'Speichen gleichmäßig?' });
    expect(list[0].achten).toBeUndefined();
    expect(list[1].hinweis).toBeUndefined();
    expect(list[k].src).toContain('/kopie/k3');
  });
});
