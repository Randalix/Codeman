/**
 * @fileoverview Pictures in the Plan Board flowchart (board-media-ui.js): which files become a
 * preview, the node preview (lazy image, video first frame and length, "+N"), the small toggle,
 * the lightbox with arrows, and the real _renderBoardFlow wiring. Built in a JSDOM window
 * in-test (the admin-ui.test.ts pattern); the board scripts run as one script so their
 * top-level consts are shared, as in the page.
 */
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(`../src/web/public/${f}`, import.meta.url), 'utf-8');
const T = '3f2a91c0-1111-4222-8333-444455556666';
const SID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function boot(opts: { small?: boolean } = {}) {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbFlow"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.requestAnimationFrame = () => 0;
  if (opts.small) win.localStorage.setItem('codeman-board-media-small', '1');
  win.eval(
    `class CodemanApp {}\n${read('board-ui.js')}\n${read('board-plan-ui.js')}\n${read('board-media-ui.js')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map([[SID, { workingDir: '/work/neon' }]]);
  return { win, app, doc: win.document as Document };
}

const plan = {
  id: 'p1',
  station: 'plan',
  lane: 0,
  parents: [],
  title: 'Plan',
  anhaenge: [
    { id: 'a1', name: 'skizze.png', mime: 'image/png', size: 10 },
    { id: 'a2', name: 'notiz.pdf', mime: 'application/pdf', size: 10 },
    { id: 'a3', name: 'clip.mp4', mime: 'video/mp4', size: 10 },
  ],
};
const befund = {
  id: 'b1',
  station: 'befund',
  lane: 0,
  parents: ['p1'],
  title: 'Befund',
  autor: { name: 'welt-w2', session: SID },
  refs: [
    { art: 'datei', host: 'albus', pfad: 'out/kontakt.webp' },
    { art: 'datei', host: 'albus', pfad: 'out/werte.csv' },
  ],
};

describe('Plan Board pictures', () => {
  it('takes images and videos from plan attachments and station files of a known session', () => {
    const { app } = boot();
    expect(app._boardNodeMedia(plan, T).map((m: any) => [m.kind, m.name, m.src])).toEqual([
      ['bild', 'skizze.png', `/api/board/${T}/anhang/a1`],
      ['video', 'clip.mp4', `/api/board/${T}/anhang/a3`],
    ]);
    expect(app._boardNodeMedia(befund, T)).toEqual([
      {
        kind: 'bild',
        name: 'kontakt.webp',
        src: `/api/sessions/${SID}/file-raw?path=${encodeURIComponent('out/kontakt.webp')}`,
      },
    ]);
    // The author session is gone: file-raw cannot serve it, the node keeps its file chip.
    expect(app._boardNodeMedia({ ...befund, autor: { name: 'x', session: 'gone' } }, T)).toEqual([]);
    // Outside the workspace (or ~/): file-raw refuses it, so no broken preview, it stays a chip.
    app._isExternalPreviewPath = (p: string) => p.startsWith('/tmp/') || p.startsWith('~/');
    const outside = { ...befund, refs: [{ art: 'datei', host: 'albus', pfad: '/tmp/shot.png' }] };
    expect(app._boardNodeMedia(outside, T)).toEqual([]);
  });

  it("the board's copy wins and needs no session (the worker may be gone)", () => {
    const { app } = boot();
    const kopie = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'video/mp4', size: 9 };
    const node = {
      ...befund,
      autor: { name: 'weg-w9', session: 'gone' },
      refs: [{ art: 'datei', host: 'huff', pfad: '/tmp/fahrt.mp4', kopie }],
    };
    expect(app._boardNodeMedia(node, T)).toEqual([
      { kind: 'video', name: 'fahrt.mp4', src: `/api/board/${T}/kopie/${kopie.id}` },
    ]);
  });

  it('shows the first picture big and lazy, "+N" for the rest; a node without one stays compact', () => {
    const { app, doc } = boot();
    const btn = doc.createElement('button');
    const all = app._boardCardMedia([plan, befund], T);
    expect(app._boardAppendNodeMedia(btn, plan, T, all)).toBe(true);
    const img = btn.querySelector('.pb-media img') as HTMLImageElement;
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('src')).toBe(`/api/board/${T}/anhang/a1`);
    expect(btn.querySelector('.pb-media-more')?.textContent).toBe('+1');
    expect(btn.classList.contains('has-media')).toBe(true);
    const bare = doc.createElement('button');
    expect(app._boardAppendNodeMedia(bare, { ...befund, refs: [] }, T, all)).toBe(false);
    expect(bare.childNodes).toHaveLength(0);
  });

  it('a video shows its first frame (metadata only) and its length', () => {
    const { app, doc } = boot();
    const btn = doc.createElement('button');
    const node = { ...plan, anhaenge: [plan.anhaenge[2]] };
    app._boardAppendNodeMedia(btn, node, T, []);
    const v = btn.querySelector('.pb-media video') as HTMLVideoElement;
    expect(v.getAttribute('src')).toBe(`/api/board/${T}/anhang/a3#t=0.1`);
    expect(v.preload).toBe('metadata');
    expect(v.muted).toBe(true);
    Object.defineProperty(v, 'duration', { value: 83.4 });
    v.onloadedmetadata?.(new (doc.defaultView as any).Event('loadedmetadata'));
    expect(btn.querySelector('.pb-media-len')?.textContent).toBe('1:23');
    expect(btn.querySelector('.pb-media-play')).toBeTruthy();
  });

  it('the small toggle is remembered and shrinks the preview', () => {
    const { app, doc } = boot({ small: true });
    const btn = doc.createElement('button');
    app._boardAppendNodeMedia(btn, plan, T, []);
    expect(btn.querySelector('.pb-media')?.classList.contains('small')).toBe(true);
    const t = app._boardMediaToggle();
    expect(t.textContent).toBe('Bilder: klein');
    t.click();
    expect(t.textContent).toBe('Bilder: groß');
    expect(app._boardMediaSmall()).toBe(false);
  });

  it('a click opens the lightbox at that picture; arrows and ←/→ step through the card', () => {
    const { app, doc, win } = boot();
    const all = app._boardCardMedia([plan, befund], T);
    expect(all).toHaveLength(3);
    const btn = doc.createElement('button');
    let selected = false;
    btn.onclick = () => (selected = true);
    app._boardAppendNodeMedia(btn, befund, T, all);
    doc.body.append(btn);
    (btn.querySelector('.pb-media') as HTMLElement).click();
    expect(selected).toBe(false);
    const stage = () => doc.querySelector('.pb-lightbox-stage')!.firstElementChild as HTMLElement;
    expect(stage().getAttribute('src')).toContain('file-raw');
    expect(doc.querySelector('.pb-lightbox-cap')?.textContent).toMatch(/^3 \/ 3 · Befund: Befund · kontakt\.webp$/);
    const [prev, next] = [...doc.querySelectorAll('.pb-lightbox-nav')] as HTMLButtonElement[];
    expect(next.disabled).toBe(true);
    prev.click();
    expect(stage().tagName).toBe('VIDEO');
    expect((stage() as HTMLVideoElement).controls).toBe(true);
    app._boardModalEl.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(stage().getAttribute('src')).toBe(`/api/board/${T}/anhang/a1`);
    expect(prev.disabled).toBe(true);
    expect(app._boardCloseModal()).toBe(true);
    expect(doc.querySelector('.pb-lightbox')).toBeNull();
  });

  it('the lightbox opens at the clicked node even when two nodes show the same file', () => {
    const { app, doc } = boot();
    const beleg = { ...befund, id: 'e1', station: 'beleg', title: 'Beleg' };
    const all = app._boardCardMedia([befund, beleg], T);
    expect(all.map((m: any) => m.nid)).toEqual(['b1', 'e1']);
    const btn = doc.createElement('button');
    app._boardAppendNodeMedia(btn, beleg, T, all);
    doc.body.append(btn);
    (btn.querySelector('.pb-media') as HTMLElement).click();
    expect(doc.querySelector('.pb-lightbox-cap')?.textContent).toMatch(/^2 \/ 2 · Beleg: Beleg/);
  });

  it('the preview opens by keyboard; arrows inside the video controls seek instead of paging', () => {
    const { app, doc, win } = boot();
    const all = app._boardCardMedia([plan], T);
    const btn = doc.createElement('button');
    app._boardAppendNodeMedia(btn, plan, T, all);
    doc.body.append(btn);
    const box = btn.querySelector('.pb-media') as HTMLElement;
    expect(box.tabIndex).toBe(0);
    expect(box.getAttribute('role')).toBe('button');
    box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(doc.querySelector('.pb-lightbox')).toBeTruthy();
    (doc.querySelector('.pb-lightbox-nav:last-child') as HTMLButtonElement).click();
    const video = doc.querySelector('.pb-lightbox-stage video') as HTMLVideoElement;
    expect(video).toBeTruthy();
    video.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(doc.querySelector('.pb-lightbox-stage video')).toBe(video);
  });

  it('closing the board closes an open lightbox (no video playing behind it)', () => {
    const { app, doc } = boot();
    app._board = { open: true };
    app._boardOpenLightbox(app._boardCardMedia([plan], T), 0);
    expect(doc.querySelector('.pb-lightbox')).toBeTruthy();
    app.closeBoard();
    expect(doc.querySelector('.pb-lightbox')).toBeNull();
  });

  it('_renderBoardFlow puts the preview into the node and drops the picture chip', () => {
    const { app, doc } = boot();
    app._board = {
      task: T,
      nid: null,
      open: true,
      detail: { card: { task: T }, flow: { nodes: [plan, befund] }, kommentare: [] },
    };
    app._renderBoardFlow();
    const nodes = [...doc.querySelectorAll('#pbFlow .pb-node')];
    expect(nodes).toHaveLength(2);
    expect(nodes.every((n) => n.querySelector('.pb-media'))).toBe(true);
    // The csv stays a chip; the webp is the preview, not a second chip.
    expect([...nodes[1].querySelectorAll('.pb-mini .pb-thumb')].map((e) => e.className)).toEqual(['pb-thumb daten']);
  });
});
