/**
 * @fileoverview The page loader of the layers (`_boardLevelEbene`, board-levelseite-ui.js; Nachtrag 4/5/6, K11/K17): both layers are asked in
 * parallel with a 4 s limit each (AbortController + setTimeout: fake timers drive them), `choreo` also names its strip address, the fields
 * `alpha`, `abgleich` and `band` reach the page also with a refusal about the figures, and a card whose layers all fail stays the plain map.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js', 'board-levelseite-ui.js'].map(read).join('\n')}\nwindow.__app = new CodemanApp();`
  );
  return win;
}
const antwort = (status: number, body: unknown) => ({
  status,
  ok: status < 400,
  json: async () => ({ success: true, data: body }),
});

describe('_boardLevelEbene', () => {
  afterEach(() => vi.useRealTimers());
  it('asks the layer route of the given layer; `choreo` also names its strip address, `lauf` has none', async () => {
    const win = boot();
    const urls: string[] = [];
    win.__app._api = async (u: string) => (
      urls.push(u),
      antwort(200, { stand: 5, alpha: true, abgleich: '5-1|-', band: true })
    );
    const c = await win.__app._boardLevelEbene('L07', 'choreo');
    expect(c).toMatchObject({
      z: 'ok',
      bildUrl: '/api/board/levelkarte/L07/ebene/choreo/bild',
      bandUrl: '/api/board/levelkarte/L07/ebene/choreo/band',
      info: { alpha: true, abgleich: '5-1|-', band: true },
    });
    const l = await win.__app._boardLevelEbene('L07', 'lauf');
    expect(l.bandUrl).toBeUndefined();
    expect(urls).toEqual(['/api/board/levelkarte/L07/ebene/choreo', '/api/board/levelkarte/L07/ebene/lauf']);
    expect((await win.__app._boardLevelLauf('L07')).z).toBe('ok'); // the old name still asks `lauf`
  });
  it('a refusal about the figures keeps the picture and carries alpha, abgleich and band to the page', async () => {
    const win = boot();
    win.__app._api = async () =>
      antwort(413, { error: 'kennzahlen zu gross', stand: 9, alpha: false, abgleich: '9-1|8-300000', band: false });
    expect(await win.__app._boardLevelEbene('L07', 'choreo')).toMatchObject({
      z: 'ok',
      info: { stand: 9, kennzahlen: null, kennzahlenFehler: true, alpha: false, abgleich: '9-1|8-300000', band: false },
    });
  });
  it('the 404 of the choreography is `fehlt`, the other answers as for the run', async () => {
    const win = boot();
    for (const [status, body, z] of [
      [404, { error: 'ebene fehlt' }, 'fehlt'],
      [503, {}, 'unlesbar'],
      [422, { error: 'groesse passt nicht' }, 'groesse'],
      [422, { error: 'kein png' }, 'kein-png'],
      [413, { error: 'zu gross' }, 'zu-gross'],
      [500, {}, 'fehler'],
    ] as const) {
      win.__app._api = async () => antwort(status, body);
      expect((await win.__app._boardLevelEbene('L07', 'choreo')).z, String(status)).toBe(z);
    }
  });
  it('K11/K17: a layer that never answers is "fehler" after 4 s, for both layers independently', async () => {
    vi.useFakeTimers();
    const win = boot();
    win.__app._api = (_u: string, o: { signal?: AbortSignal }) =>
      new Promise((res) => o.signal?.addEventListener('abort', () => res(null)));
    const p = Promise.all([win.__app._boardLevelLauf('L07'), win.__app._boardLevelEbene('L07', 'choreo')]);
    await vi.advanceTimersByTimeAsync(4001);
    const [l, c] = await p;
    expect([l.z, c.z]).toEqual(['fehler', 'fehler']);
    expect(c.bandUrl).toBe('/api/board/levelkarte/L07/ebene/choreo/band');
  });
  it('the page loads both layers into the map entry (`lauf` and `choreo`), the choreography one at its own route', async () => {
    const win = boot();
    const app = win.__app;
    const urls: string[] = [];
    app._boardProjekt = () => 'neon';
    app._renderBoard = () => {};
    app._api = async (u: string) => {
      urls.push(u);
      if (u.endsWith('/levelkarte/L07'))
        return antwort(200, { lv: 'L07', bild: { breite_px: 10, hoehe_px: 10 }, welt: {}, route: [[0, 0, 0]] });
      if (u.includes('/ebene/lauf')) return antwort(404, { error: 'ebene fehlt' });
      return antwort(200, { stand: 7, alpha: true, abgleich: '7-1|-', band: false });
    };
    const e = app._boardLevelkarte('L07');
    for (let i = 0; i < 20 && e.z !== 'ok'; i++) await new Promise((r) => setTimeout(r, 5));
    expect(e.z).toBe('ok');
    expect(e.lauf.z).toBe('fehlt');
    expect(e.choreo.z).toBe('ok');
    expect(urls).toEqual(
      expect.arrayContaining(['/api/board/levelkarte/L07/ebene/lauf', '/api/board/levelkarte/L07/ebene/choreo'])
    );
  });
});
