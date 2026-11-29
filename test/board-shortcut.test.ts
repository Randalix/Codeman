/**
 * @fileoverview Plan Board chord (Alt+Shift+P): a registry entry, active only while the board is
 * switched on, kept out of the PTY by the xterm gates, and shown in the header button's title.
 *
 * Real code under test: constants.js + app.js + board-ui.js in one `vm` context (the makeApp()
 * harness of shortcut-rebinding.test.ts).
 */
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const read = (f: string) => readFileSync(resolve(import.meta.dirname, `../src/web/public/${f}`), 'utf8');

type Shortcut = { id: string; action?: string; bindings?: { modifiers?: string[]; key?: string; code?: string }[] };
type App = {
  getShortcutRegistry(): Shortcut[];
  matchesShortcutEvent(e: Record<string, unknown>, s: Shortcut): boolean;
  shouldTogglePlanBoardFromShortcut(e: Record<string, unknown>): boolean;
  togglePlanBoardFromShortcut(): void;
  _boardShortcutLabel(): string;
  toggleBoard: () => void;
  isBoardEnabled: () => boolean;
  loadAppSettingsFromStorage: () => Record<string, any>;
};

function makeApp(opts: { enabled?: boolean; settings?: Record<string, any> } = {}) {
  const settings = structuredClone(opts.settings ?? {});
  const context = vm.createContext({
    console,
    performance,
    setInterval: vi.fn(),
    clearInterval: vi.fn(),
    setTimeout,
    clearTimeout,
    requestAnimationFrame: vi.fn(),
    HTMLCanvasElement: class HTMLCanvasElement {},
    WebSocket: { OPEN: 1 },
    fetch: vi.fn(),
    document: { addEventListener: vi.fn(), getElementById: () => null, querySelector: () => null },
    localStorage: { length: 0, key: vi.fn(), getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() },
    window: { addEventListener: vi.fn(), removeEventListener: vi.fn() },
    MobileDetection: { getDeviceType: () => 'desktop', isMobile: () => false, isTouchDevice: () => false },
  });
  vm.runInContext(`${read('constants.js')}\n${read('app.js')}\nglobalThis.__CodemanApp = CodemanApp;`, context);
  vm.runInContext(read('board-ui.js'), context, { filename: 'board-ui.js' });
  const CodemanApp = (context as unknown as { __CodemanApp: { prototype: object } }).__CodemanApp;
  const app = Object.create(CodemanApp.prototype) as App;
  app.loadAppSettingsFromStorage = () => settings;
  app.isBoardEnabled = () => opts.enabled ?? true;
  app.toggleBoard = vi.fn();
  return app;
}

const key = (e: Record<string, unknown>) => ({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...e });
const altShiftP = key({ altKey: true, shiftKey: true, key: 'P', code: 'KeyP' });

describe('Plan Board shortcut', () => {
  it('is a registry entry on Alt+Shift+P that no other default uses', () => {
    const app = makeApp();
    const reg = app.getShortcutRegistry();
    const entry = reg.find((s) => s.id === 'toggle-plan-board');
    expect(entry?.action).toBe('togglePlanBoard');
    expect(entry?.bindings).toEqual([{ modifiers: ['alt', 'shift'], key: 'P', code: 'KeyP' }]);
    expect(reg.filter((s) => s.id !== 'toggle-plan-board' && app.matchesShortcutEvent(altShiftP, s))).toEqual([]);
  });

  it('claims the chord only while the board is on; Alt+P (Claude Code model switch) stays in the terminal', () => {
    expect(makeApp().shouldTogglePlanBoardFromShortcut(altShiftP)).toBe(true);
    expect(makeApp().shouldTogglePlanBoardFromShortcut(key({ altKey: true, key: 'p', code: 'KeyP' }))).toBe(false);
    expect(makeApp().shouldTogglePlanBoardFromShortcut(key({ key: 'P', code: 'KeyP', shiftKey: true }))).toBe(false);
    expect(makeApp({ enabled: false }).shouldTogglePlanBoardFromShortcut(altShiftP)).toBe(false);
  });

  it('follows a rebind and a disable from Settings → Shortcuts', () => {
    const rebound = makeApp({
      settings: {
        shortcutOverrides: { 'toggle-plan-board': { bindings: [{ modifiers: ['alt'], key: 'o', code: 'KeyO' }] } },
      },
    });
    expect(rebound.shouldTogglePlanBoardFromShortcut(key({ altKey: true, key: 'o', code: 'KeyO' }))).toBe(true);
    expect(rebound.shouldTogglePlanBoardFromShortcut(altShiftP)).toBe(false);
    expect(rebound._boardShortcutLabel()).toBe('Alt+O');
    const off = makeApp({ settings: { shortcutOverrides: { 'toggle-plan-board': { disabled: true } } } });
    expect(off.shouldTogglePlanBoardFromShortcut(altShiftP)).toBe(false);
    expect(off._boardShortcutLabel()).toBe('');
  });

  it('a rebound board chord is not swallowed as a user-bound chord (its own gate decides)', () => {
    const app = makeApp({
      enabled: false,
      settings: {
        shortcutOverrides: { 'toggle-plan-board': { bindings: [{ modifiers: ['alt'], key: 'g', code: 'KeyG' }] } },
      },
    }) as App & { isUserBoundShortcutEvent(e: Record<string, unknown>): boolean };
    const altG = key({ altKey: true, key: 'g', code: 'KeyG' });
    expect(app.isUserBoundShortcutEvent(altG)).toBe(false);
    expect(app.shouldTogglePlanBoardFromShortcut(altG)).toBe(false);
  });

  it('toggles the board only while it is switched on, and names the chord for the button title', () => {
    const on = makeApp();
    on.togglePlanBoardFromShortcut();
    expect(on.toggleBoard).toHaveBeenCalledTimes(1);
    expect(on._boardShortcutLabel()).toBe('Alt+Shift+P');
    const off = makeApp({ enabled: false });
    off.togglePlanBoardFromShortcut();
    expect(off.toggleBoard).not.toHaveBeenCalled();
  });

  it('both xterm key handlers ask the gate, the help lists the chord', () => {
    expect(read('terminal-ui.js')).toContain("ev.type === 'keydown' && this.shouldTogglePlanBoardFromShortcut?.(ev)");
    expect(read('terminal-tile.js')).toContain(
      "ev.type === 'keydown' && global.app?.shouldTogglePlanBoardFromShortcut?.(ev)"
    );
    expect(read('index.html')).toContain('<kbd>Shift</kbd>+<kbd>P</kbd></div><div>Toggle Plan Board</div>');
  });
});
