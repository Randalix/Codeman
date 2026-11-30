/**
 * @fileoverview Browser side of "Board: wartet auf dich": the quiet "Benachrichtigungen an" chip
 * (board-melder-ui.js), the click target in sw.js and the open tab's switch into "Für dich"
 * (board-ui.js `_boardAusMeldung`, settings-ui.js notification-click branch).
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const PUB = join(__dirname, '..', 'src', 'web', 'public');
const read = (f: string) => readFileSync(join(PUB, f), 'utf8');

async function boot(opts: { push?: boolean; permission?: string; secure?: boolean } = {}) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  Object.defineProperty(win, 'isSecureContext', { value: opts.secure ?? true, configurable: true });
  if (opts.push !== false) {
    win.PushManager = function PushManager() {};
    Object.defineProperty(win.navigator, 'serviceWorker', { value: {}, configurable: true });
  }
  win.Notification = { permission: opts.permission ?? 'default' };
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
      'board-melder-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  app.applyBoardVisibility = () => undefined;
  app.showToast = vi.fn();
  app._swRegistration = {};
  app.subscribeToPush = vi.fn(async () => {
    app._pushSubscription = {};
    win.Notification.permission = 'granted';
  });
  app._apiJson = vi.fn(async (url: string) =>
    url === '/api/board'
      ? {
          tw: { state: 'ok', fetchedAt: 0 },
          cards: [],
          projekte: [
            { key: 'neon', name: 'Neon' },
            { key: 'welt', name: 'Welt' },
          ],
          standard: 'neon',
        }
      : null
  );
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  const tick = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { app, win, doc: win.document as Document, tick };
}

describe('"Benachrichtigungen an" chip', () => {
  it('shows in the top bar without a subscription; a click subscribes once and hides it', async () => {
    const { app, doc, tick } = await boot();
    app.openBoard();
    await tick();
    const k = doc.getElementById('pbMelder') as HTMLButtonElement;
    expect(k).toBeTruthy();
    expect(k.hidden).toBe(false);
    expect(k.textContent).toBe('Benachrichtigungen an');
    // nothing is asked on load
    expect(app.subscribeToPush).not.toHaveBeenCalled();
    k.click();
    await tick();
    expect(app.subscribeToPush).toHaveBeenCalledTimes(1);
    expect(k.hidden).toBe(true);
  });

  it('is hidden when this browser already has a subscription with permission', async () => {
    const { app, doc, tick } = await boot({ permission: 'granted' });
    app._pushSubscription = {};
    app.openBoard();
    await tick();
    expect((doc.getElementById('pbMelder') as HTMLElement).hidden).toBe(true);
  });

  it('where push cannot work a click explains why and subscribes nothing', async () => {
    for (const o of [{ push: false }, { secure: false }, { permission: 'denied' }]) {
      const { app, doc, tick } = await boot(o);
      app.openBoard();
      await tick();
      (doc.getElementById('pbMelder') as HTMLButtonElement).click();
      await tick();
      expect(app.subscribeToPush).not.toHaveBeenCalled();
      expect(app.showToast).toHaveBeenCalledWith(expect.any(String), 'warning');
    }
  });
});

describe('notification click into the board', () => {
  it('an open board switches to "Für dich" and the project of the url', async () => {
    const { app, tick } = await boot();
    app.openBoard();
    await tick();
    app._board.view = 'baum';
    expect(app._boardAusMeldung('/board/welt')).toBe(true);
    await tick();
    expect(app._board.view).toBe('fuer');
    expect(app._board.projekt).toBe('welt');
  });

  it('a closed board opens at "Für dich" with the project applied after the first list', async () => {
    const { app, tick } = await boot();
    expect(app._boardAusMeldung('/board/welt')).toBe(true);
    await tick();
    expect(app._board.open).toBe(true);
    expect(app._board.view).toBe('fuer');
    expect(app._board.projekt).toBe('welt');
  });

  it('a notification click sets the address flag, so the header chip does not pin the board "on" (Review K2)', async () => {
    const { app } = await boot();
    app._boardVonAdresse = false;
    expect(app._boardAusMeldung('/board/welt')).toBe(true);
    expect(app._boardVonAdresse).toBe(true);
    app._boardVonAdresse = false;
    expect(app._boardAusMeldung('/?session=abc')).toBe(false);
    expect(app._boardVonAdresse).toBe(false);
  });

  it('a url that is not a board address is left to the session branch', async () => {
    const { app } = await boot();
    expect(app._boardAusMeldung('/?session=abc')).toBe(false);
    expect(app._boardAusMeldung('')).toBe(false);
  });

  it('settings-ui hands a url from the service worker to the board first', () => {
    const s = read('settings-ui.js');
    expect(s).toMatch(/const \{ sessionId, action, approvalId, url \} = event\.data;/);
    expect(s).toMatch(/else if \(url && this\._boardAusMeldung\?\.\(url\)\)/);
  });
});

describe('sw.js click target', () => {
  function loadSw() {
    const listeners: Record<string, (ev: any) => void> = {};
    const shown: any[] = [];
    const posted: any[] = [];
    const opened: string[] = [];
    let clients: any[] = [];
    const self: any = {
      location: { pathname: '/sw.js', origin: 'https://codeman.test' },
      addEventListener: (t: string, f: (ev: any) => void) => (listeners[t] = f),
      registration: { showNotification: (title: string, o: any) => shown.push({ title, o }) },
      clients: {
        matchAll: async () => clients,
        openWindow: async (u: string) => opened.push(u),
      },
      skipWaiting: () => undefined,
    };
    vm.runInNewContext(read('sw.js'), { self, caches: {}, fetch: () => Promise.reject(new Error('x')), URL, console });
    const push = (payload: unknown) => {
      let p: Promise<unknown> = Promise.resolve();
      listeners.push({ data: { json: () => payload }, waitUntil: (x: Promise<unknown>) => (p = x) });
      return p;
    };
    const click = async (data: unknown) => {
      let p: Promise<unknown> = Promise.resolve();
      listeners.notificationclick({
        notification: { close: () => undefined, data },
        action: '',
        waitUntil: (x: Promise<unknown>) => (p = x),
      });
      await p;
    };
    const tab = () => {
      clients = [{ url: 'https://codeman.test/', postMessage: (m: unknown) => posted.push(m), focus: () => undefined }];
    };
    return { push, click, tab, shown, posted, opened };
  }

  it('takes a same-origin path from the payload; the click opens it, an open tab gets it by message', async () => {
    const sw = loadSw();
    await sw.push({ title: 'Board: wartet auf dich', body: '1 Abnahme wartet', tag: 't', url: '/board/neon' });
    const data = sw.shown[0].o.data;
    expect(data.url).toBe('/board/neon');
    await sw.click(data);
    expect(sw.opened).toEqual(['/board/neon']);
    sw.tab();
    await sw.click(data);
    expect(sw.posted[0]).toMatchObject({ type: 'notification-click', url: '/board/neon' });
  });

  it('ignores a foreign url and keeps the old session / root behaviour', async () => {
    const sw = loadSw();
    await sw.push({ title: 'x', url: '//evil.test/x', sessionId: 'abc' });
    await sw.push({ title: 'y', url: 'https://evil.test/' });
    expect(sw.shown[0].o.data.url).toBe('/?session=abc');
    expect(sw.shown[1].o.data.url).toBe('/');
    sw.tab();
    await sw.click(sw.shown[0].o.data);
    expect(sw.posted[0].url).toBeUndefined();
  });
});
