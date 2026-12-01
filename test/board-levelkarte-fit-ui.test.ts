/**
 * @fileoverview The level map opens as a whole (levelkarte-fit; board-levelkarte-ui.js, board.css): the stage carries the
 * picture's ratio as a number (--pb-lk-ratio) for portrait and landscape maps and the stylesheet limits its height and
 * derives the width (no pixel size from the script, so a turned phone fits again), zoom 1 is the fit and "◻" returns to it,
 * "−" never goes below it, `zoomZuM` zooms to 3x again afterwards, pins and route stay in picture fractions, "Karte fehlt"
 * gets no fitted box, and the tree's mini map is untouched. jsdom has no layout: the real measurements (stage ratio, whole
 * map in the scroll area, pin against route, desktop and phone, rotated) are in the report.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const css = read('board.css');
const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', lv, f), 'utf8'));
const karte = (breite?: number, hoehe?: number) => {
  const k = {
    lv: 'L07',
    ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as any),
  };
  if (breite && hoehe) k.bild = { ...k.bild, breite_px: breite, hoehe_px: hoehe };
  return k;
};

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js'].map(read).join('\n')}\n` +
      'window.__karte = boardLevelkarteEl; window.__mini = boardLevelMiniEl;'
  );
  return { win, doc: win.document as Document };
}
const bau = (k: any, extra: Record<string, unknown> = {}) => {
  const { win, doc } = boot();
  const wrap: HTMLElement = win.__karte({ karte: k, bildUrl: '/x/bild.png', ...extra });
  doc.body.append(wrap);
  const stage = wrap.querySelector('.pb-lk-stage') as HTMLElement;
  const zoomEl = wrap.querySelector('.pb-lk-zoom') as HTMLElement;
  const knopf = (t: string) =>
    [...wrap.querySelectorAll('.pb-lk-zk')].find((b) => b.textContent === t) as HTMLButtonElement;
  return { win, doc, wrap, stage, zoomEl, knopf };
};
const block = (selector: string): string => {
  const i = css.indexOf(`${selector} {`);
  expect(i, `${selector} in board.css`).toBeGreaterThan(-1);
  return css.slice(i, css.indexOf('}', i) + 1);
};

describe('the stage carries the ratio, the stylesheet does the fit', () => {
  it('portrait: the ratio as a number and as aspect-ratio; no pixel size from the script', () => {
    const { stage } = bau(karte());
    expect(stage.style.getPropertyValue('--pb-lk-ratio')).toBe(String(Math.round((1784 / 2128) * 10000) / 10000));
    expect(stage.style.aspectRatio).toBe('1784 / 2128');
    for (const p of ['width', 'height', 'maxHeight', 'minHeight', 'maxWidth'] as const)
      expect(stage.style[p], p).toBe('');
  });

  it('landscape (2000 × 1200) and a tall map (1372 × 2325 like L02)', () => {
    expect(bau(karte(2000, 1200)).stage.style.getPropertyValue('--pb-lk-ratio')).toBe('1.6667');
    expect(bau(karte(1372, 2325)).stage.style.getPropertyValue('--pb-lk-ratio')).toBe('0.5901');
  });

  it('the stylesheet: height from the visible area (dvh with the vh fallback), width from the ratio, centred', () => {
    const b = block('.pb-lk-stage');
    expect(b).toMatch(
      /--pb-lk-hoehe: max\(220px, calc\(100vh - 320px\)\);\s*--pb-lk-hoehe: max\(220px, calc\(100dvh - 320px\)\);/
    );
    expect(b).toMatch(/width: min\(100%, calc\(var\(--pb-lk-hoehe\) \* var\(--pb-lk-ratio, 1\)\)\);/);
    expect(b).toMatch(/margin-inline: auto;/);
    // the fallback line comes first: a browser without dvh keeps the vh one
    expect(b.indexOf('100vh')).toBeLessThan(b.indexOf('100dvh'));
    // a phone: its own, smaller budget, also with the fallback; nothing in pixels is written by the script
    const phone = css.slice(css.indexOf('@media (max-width: 699px) {\n  .pb-lk-stage {'));
    expect(phone).toMatch(
      /\.pb-lk-stage \{\s*--pb-lk-hoehe: max\(220px, calc\(100vh - 450px\)\);\s*--pb-lk-hoehe: max\(220px, calc\(100dvh - 450px\)\);/
    );
  });

  it("the picture and the layers stay in picture fractions: the svg shares the picture's viewBox and scales with the stage", () => {
    const k = karte();
    const { wrap } = bau(k);
    const svg = wrap.querySelector('.pb-lk-svg')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 1784 2128');
    expect(svg.getAttribute('preserveAspectRatio')).toBe('none');
    expect(block('.pb-lk-svg')).toMatch(/position: absolute;\s*inset: 0;\s*width: 100%;\s*height: 100%;/);
    expect(block('.pb-lk-zoom')).toMatch(/width: 100%;\s*height: 100%;/);
  });
});

describe('zoom 1 is the fit', () => {
  it('"+" zooms in, "◻" returns to zoom 1 (the fit), "−" at the fit stays there', () => {
    const { zoomEl, knopf } = bau(karte());
    knopf('−').click();
    expect(zoomEl.style.transform).toBe('');
    knopf('+').click();
    knopf('+').click();
    expect(zoomEl.style.transform).toContain('scale(2.25)');
    knopf('◻').click();
    expect(zoomEl.style.transform).toBe('');
    knopf('+').click();
    knopf('−').click();
    expect(zoomEl.style.transform).toBe('');
    knopf('−').click();
    expect(zoomEl.style.transform).toBe('');
  });

  it('zoom out is possible down to the fit from any zoom, also from the wheel', () => {
    const { win, stage, zoomEl, knopf } = bau(karte());
    for (let i = 0; i < 4; i++) knopf('+').click();
    expect(zoomEl.style.transform).toContain('scale(5.0625)');
    for (let i = 0; i < 12; i++)
      stage.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 }));
    expect(zoomEl.style.transform).toBe('');
  });

  it('`zoomZuM` zooms to 3x on a metre, "◻" goes back, and `zoomZuM` works again afterwards', () => {
    const { wrap, zoomEl, knopf } = bau(karte());
    (wrap as any).boardLk.zoomZuM(600);
    expect(zoomEl.style.transform).toContain('scale(3)');
    knopf('◻').click();
    expect(zoomEl.style.transform).toBe('');
    (wrap as any).boardLk.zoomZuM(600);
    expect(zoomEl.style.transform).toContain('scale(3)');
  });
});

describe('"Karte fehlt" and the mini map', () => {
  it('no picture: no ratio, no aspect-ratio, the class `fehlt` (full width, the message keeps its own height)', () => {
    const { stage } = bau(karte());
    (stage.querySelector('img.pb-lk-bild') as any).onerror();
    expect(stage.classList.contains('fehlt')).toBe(true);
    expect(stage.style.getPropertyValue('--pb-lk-ratio')).toBe('');
    expect(stage.style.aspectRatio).toBe('');
    expect(stage.textContent).toBe('Karte fehlt (L07)');
    expect(block('.pb-lk-stage.fehlt')).toMatch(/width: 100%;/);
    // and the rule that would fit it is overridden, not removed: only .fehlt widens it again
    expect(block('.pb-lk-stage.fehlt')).not.toMatch(/height/);
  });

  it("the tree's mini map is unchanged: no ratio variable, no fit, its own class and rule", () => {
    const { win, doc } = boot();
    const mini: HTMLElement = win.__mini({ karte: karte(), bildUrl: '/x/bild.png' });
    doc.body.append(mini);
    expect(mini.className).toBe('pb-lk-mini');
    expect(mini.classList.contains('pb-lk-stage')).toBe(false);
    expect(mini.style.getPropertyValue('--pb-lk-ratio')).toBe('');
    expect(mini.style.aspectRatio).toBe('1784 / 2128');
    const b = block('.pb-lk-mini');
    expect(b).toMatch(/width: 100%;/);
    expect(b).not.toMatch(/min\(|--pb-lk-/);
    // the fit variables are used by the stage rule only
    const ohneKommentare = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const verwendet = ohneKommentare.split('\n').filter((l) => l.includes('--pb-lk-ratio'));
    expect(verwendet).toHaveLength(1);
    expect(block('.pb-lk-stage')).toContain('--pb-lk-ratio');
  });
});

describe('what the map still gets right', () => {
  it('a click on the map is counted in fractions of the svg (the stage size does not enter)', () => {
    const k = karte();
    const klicks: any[] = [];
    const { stage, wrap } = bau(k, { onKlick: (p: any) => klicks.push(p) });
    const svg = wrap.querySelector('.pb-lk-svg') as any;
    // an svg of 100 × 200 px at (10, 20): the same picture point as the same fraction, whatever the box
    svg.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 200 });
    const win = stage.ownerDocument.defaultView as any;
    stage.dispatchEvent(new win.MouseEvent('click', { bubbles: true, clientX: 60, clientY: 120 }));
    expect(klicks).toHaveLength(1);
    expect(klicks[0].fx).toBeCloseTo(0.5, 5);
    expect(klicks[0].fy).toBeCloseTo(0.5, 5);
    // the world position of the picture's middle (x_min + width/2 ...) is the same for a bigger box
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 800 });
    stage.dispatchEvent(new win.MouseEvent('click', { bubbles: true, clientX: 200, clientY: 400 }));
    expect(klicks[1].x).toBeCloseTo(klicks[0].x, 3);
    expect(klicks[1].z).toBeCloseTo(klicks[0].z, 3);
    void vi;
  });
});
