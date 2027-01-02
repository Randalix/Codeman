/**
 * @fileoverview A picture opened on a phone must be closable.
 *
 * In the iOS home-screen app the page runs under the status bar (`viewport-fit=cover` +
 * `black-translucent`), and iOS keeps taps there for itself. The full-screen file preview
 * put its header at y=0, so its only way out (no Escape key, no backdrop) was unreachable.
 * The agent-image popup centred itself as if it were always 600x500, so on a landscape
 * phone its header, close button included, sat above the screen.
 *
 * Port: N/A (postcss + vm, no browser).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import postcss from 'postcss';
import { describe, expect, it, vi } from 'vitest';

const PUBLIC = resolve(import.meta.dirname, '../src/web/public');
const read = (name: string) => readFileSync(resolve(PUBLIC, name), 'utf8');
const ROOT = postcss.parse(read('mobile.css'));
const indexHtml = read('index.html');

function declarations(media: string, selector: string): Record<string, string> {
  const found: Record<string, string> = {};
  ROOT.walkAtRules('media', (atRule) => {
    if (atRule.params !== media) return;
    atRule.walkRules((rule) => {
      if (!rule.selectors.includes(selector)) return;
      rule.walkDecls((decl) => {
        found[decl.prop] = decl.value;
      });
    });
  });
  return found;
}

function popupPosition(innerWidth: number, innerHeight: number, alreadyOpen = 0) {
  const CodemanApp = function CodemanApp() {} as unknown as new () => Record<string, unknown>;
  const win = {
    style: {} as Record<string, string>,
    querySelector: () => null,
    addEventListener: vi.fn(),
  };
  const context = vm.createContext({
    CodemanApp,
    console,
    localStorage: { getItem: () => null, setItem: () => {} },
    escapeHtml: (s: string) => String(s),
    CodemanBase: { url: (p: string) => p },
    document: { createElement: () => win, body: { appendChild: vi.fn() }, addEventListener: vi.fn() },
    window: { innerWidth, innerHeight, addEventListener: vi.fn() },
  });
  vm.runInContext(read('panels-ui.js'), context, { filename: 'panels-ui.js' });
  const app = new CodemanApp() as Record<string, any>;
  app.sessions = new Map();
  app.imagePopups = new Map(Array.from({ length: alreadyOpen }, (_, i) => [`x${i}`, {}]));
  app.imagePopupZIndex = 1;
  app.makeWindowDraggable = vi.fn();
  app.openImagePopup({ sessionId: 's1', filePath: '/a.png', fileName: 'a.png', timestamp: 1, size: 1 });
  return { left: parseFloat(win.style.left), top: parseFloat(win.style.top) };
}

describe('closing a picture on a phone', () => {
  it('keeps the full-screen preview header below the status bar', () => {
    const header = declarations('(max-width: 599px)', '.file-preview-overlay .file-preview-header');
    expect(header['padding-top']).toContain('var(--safe-area-top)');
  });

  it('gives the close buttons a 44px touch target', () => {
    const touch = '(hover: none) and (pointer: coarse)';
    for (const selector of ['.file-preview-actions .file-preview-close', '.image-popup-actions button']) {
      const decls = declarations(touch, selector);
      expect(decls['min-width'], selector).toBe('44px');
      expect(decls['min-height'], selector).toBe('44px');
    }
    for (const handler of ['app.closeFilePreview()', 'app.closeFolderGrid()']) {
      const tag = indexHtml.split('<button').find((t) => t.includes(`onclick="${handler}"`));
      expect(tag, handler).toContain('file-preview-close');
      expect(tag, handler).toContain('aria-label="Close"');
    }
  });

  it.each([
    [852, 393],
    [393, 852],
    [320, 568],
  ])('opens the image popup with its header on a %ix%i screen', (w, h) => {
    for (const open of [0, 4]) {
      const { left, top } = popupPosition(w, h, open);
      expect(left).toBeGreaterThanOrEqual(0);
      expect(top).toBeGreaterThanOrEqual(0);
      expect(left + Math.max(300, Math.min(600, w * 0.9))).toBeLessThanOrEqual(w);
    }
  });

  it('still centres and cascades the popup on a desktop', () => {
    expect(popupPosition(1400, 900)).toEqual({ left: 400, top: 200 });
    expect(popupPosition(1400, 900, 2)).toEqual({ left: 460, top: 260 });
  });
});

describe('opening a picture while the on-screen keyboard is up', () => {
  function open(method: string, { touch = true, tagName = 'TEXTAREA' } = {}) {
    const CodemanApp = function CodemanApp() {} as unknown as new () => Record<string, any>;
    const active = { tagName, blur: vi.fn() };
    const context = vm.createContext({
      CodemanApp,
      console,
      localStorage: { getItem: () => null, setItem: () => {} },
      document: { activeElement: active, getElementById: () => null, addEventListener: vi.fn() },
      window: { matchMedia: () => ({ matches: touch }), addEventListener: vi.fn() },
    });
    vm.runInContext(read('panels-ui.js'), context, { filename: 'panels-ui.js' });
    const app = new CodemanApp();
    // No overlay in this page: each method stops right after its entry steps.
    app.$ = () => null;
    app._updateFolderPreviewNav = () => {};
    app._previewFolderPath = () => null;
    void app[method]('/tmp/a.png', 's1');
    return active.blur;
  }

  // The terminal keeps focus on a hidden textarea, so the keyboard stayed up over the picture.
  it.each(['openFilePreview', 'openFolderGrid', 'openPathSet'])('%s puts the keyboard away', (method) => {
    expect(open(method)).toHaveBeenCalledOnce();
  });

  it('leaves focus alone with a mouse, and when no text field has it', () => {
    expect(open('openFilePreview', { touch: false })).not.toHaveBeenCalled();
    expect(open('openFilePreview', { tagName: 'BUTTON' })).not.toHaveBeenCalled();
  });
});
