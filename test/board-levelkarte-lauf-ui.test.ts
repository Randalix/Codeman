/**
 * @fileoverview The switch "Karte / Letzter Lauf" on the level map (levelkarte-lauf-auftrag.md; board-levelkarte-ui.js, the loader in
 * board-levelseite-ui.js, board.css), in jsdom: the buttons only for the layers of the list, the start side by the state of the layer,
 * the second picture in the zoom element under the SVG layers with `?v=<stand>`, the sentences for a missing / unreadable / mismatching
 * layer, the radio group and its arrow keys, the band (text only, file times for the "older run" note, "ungültig: …"), the phone wrap in
 * the stylesheet, and the loader's reading of every answer of the info route.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pruefeLevelkarte } from '../src/board/board-levelkarte.js';
import { dataPath } from '../src/config/instance.js';
import { WebServer } from '../src/web/server.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const css = read('board.css');
const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', 'levelkarten', lv, f), 'utf8'));
const karte = () => ({
  lv: 'L07',
  ...(pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as any),
});

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-levelkarte-ui.js', 'board-levelseite-ui.js'].map(read).join('\n')}\n` +
      'window.__karte = boardLevelkarteEl; window.__app = new CodemanApp();'
  );
  return { win, doc: win.document as Document };
}
const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const GUT = {
  datum: '2026-12-04T09:30:00+01:00',
  geraet: 'Pixel 8',
  strecke_m: 1234.5,
  fahrzeit_s: 310,
  crashes: 2,
  sha: 'abcdef1234567',
  tempo_skala: { min: 0, max: 120.5, einheit: 'km/h' },
};
const info = (over: Record<string, unknown> = {}) => ({
  stand: T0,
  standKennzahlen: T0 - 1000,
  kennzahlen: GUT,
  ungueltig: [],
  ...over,
});
const lauf = (z = 'ok', i: unknown = info()) => ({
  z,
  info: z === 'ok' ? i : undefined,
  bildUrl: '/api/board/levelkarte/L07/ebene/lauf/bild',
});
// The layer "Choreografie" has its own tab (Nachtrag 5); here it is a layer with no file (the tests of the lauf tab do not need more).
const choreoFehlt = {
  z: 'fehlt',
  bildUrl: '/api/board/levelkarte/L07/ebene/choreo/bild',
  bandUrl: '/api/board/levelkarte/L07/ebene/choreo/band',
};
const bau = (l: unknown = lauf(), c: unknown = choreoFehlt) => {
  const { win, doc } = boot();
  const wrap: HTMLElement = win.__karte({ karte: karte(), bildUrl: '/x/bild.png', lauf: l, choreo: c });
  doc.body.append(wrap);
  const q = <T extends Element = HTMLElement>(s: string) => wrap.querySelector(s) as T;
  const radios = () => [...wrap.querySelectorAll<HTMLButtonElement>('.pb-lk-reiter')];
  return { win, doc, wrap, q, radios };
};
const an = (r: HTMLButtonElement[]) => r.find((b) => b.getAttribute('aria-selected') === 'true')?.dataset.ebene;

describe('the tabs', () => {
  it('a tablist over the map with exactly "Karte", "Letzter Lauf" and "Choreografie" (Nachtrag 5: real tabs, one view each)', () => {
    const { q, radios, wrap } = bau();
    const g = q('.pb-lk-umschalter');
    expect(g.getAttribute('role')).toBe('tablist');
    expect(g.getAttribute('aria-label')).toBe('Kartenansicht');
    expect(radios().map((b) => [b.dataset.ebene, b.textContent])).toEqual([
      ['karte', 'Karte'],
      ['lauf', 'Letzter Lauf'],
      ['choreo', 'Choreografie'],
    ]);
    expect(radios().every((b) => b.getAttribute('role') === 'tab')).toBe(true);
    // it sits above the map (before the bar and the stage)
    const kinder = [...wrap.children];
    expect(kinder.indexOf(g)).toBeLessThan(kinder.indexOf(q('.pb-lk-stage')));
  });

  it('without `lauf` and `choreo` (an old caller, the mini map) there is no switch and no second picture', () => {
    const { win, doc } = boot();
    const wrap: HTMLElement = win.__karte({ karte: karte(), bildUrl: '/x/bild.png' });
    doc.body.append(wrap);
    expect(wrap.querySelector('.pb-lk-umschalter')).toBeNull();
    expect(wrap.querySelector('.pb-lk-lauf')).toBeNull();
    expect(wrap.querySelectorAll('.pb-lk-zoom > img')).toHaveLength(1);
  });

  it('K18: the plain map without tabs only when EVERY layer could not be asked (`fehler`)', () => {
    const b = bau(lauf('fehler'), lauf('fehler'));
    expect(b.wrap.querySelector('.pb-lk-umschalter')).toBeNull();
    expect(b.wrap.querySelector('.pb-lk-lauf')).toBeNull();
    expect(b.wrap.querySelectorAll('.pb-lk-zoom > img')).toHaveLength(1);
  });
  it('K18: the tabs show as soon as AT LEAST ONE layer answered (the other one says so on its tab)', () => {
    const a = bau(lauf('fehler'), choreoFehlt);
    expect(a.radios()).toHaveLength(3);
    expect(an(a.radios())).toBe('karte');
    a.radios()[1].click();
    expect(a.q('.pb-lk-ebene-fehlt').textContent).toBe('Lauf-Bild konnte nicht geladen werden.');
    const b = bau(lauf('ok'), lauf('fehler'));
    expect(b.radios()).toHaveLength(3);
    expect(an(b.radios())).toBe('lauf');
    b.radios()[2].click();
    expect(b.q('.pb-lk-ebene-fehlt').textContent).toBe('Choreo-Karte konnte nicht geladen werden.');
  });

  it('start: "Letzter Lauf" when its layer answered ok (also when Choreografie did not), else "Karte" (missing, unreadable, size, no png, too big)', () => {
    expect(an(bau(lauf('ok')).radios())).toBe('lauf');
    for (const z of ['fehlt', 'unlesbar', 'groesse', 'kein-png', 'zu-gross'])
      expect(an(bau(lauf(z)).radios()), z).toBe('karte');
  });

  it('roving tabindex: only the chosen tab is in the tab order; aria-selected on exactly one', () => {
    const { radios } = bau();
    expect(radios().map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
    expect(radios().filter((b) => b.getAttribute('aria-selected') === 'true')).toHaveLength(1);
  });
});

describe('the layer pictures', () => {
  it('lie in the SAME zoom element as the map picture, after it (map, choreography, run) and before the SVG layers (zoom and panning count for them)', () => {
    const { q } = bau();
    const zoom = q('.pb-lk-zoom');
    expect(
      [...zoom.children].map((c) => c.tagName.toLowerCase() + '.' + (c.getAttribute('class') ?? '').split(' ').pop())
    ).toEqual(['img.pb-lk-bild', 'img.pb-lk-choreo', 'img.pb-lk-lauf', 'svg.pb-lk-svg']);
  });

  it('its address is the layer route with ?v=<stand of the file> (a new file is a new address)', () => {
    const { q } = bau();
    expect(q<HTMLImageElement>('.pb-lk-lauf').getAttribute('src')).toBe(
      `/api/board/levelkarte/L07/ebene/lauf/bild?v=${T0}`
    );
    const b = bau(lauf('ok', info({ stand: T0 + 5 })));
    expect(b.q<HTMLImageElement>('.pb-lk-lauf').getAttribute('src')).toMatch(/\?v=\d+$/);
    expect(b.q<HTMLImageElement>('.pb-lk-lauf').getAttribute('src')).not.toContain(String(T0) + '&');
  });

  it('visible on "Letzter Lauf", hidden on "Karte"; the click switches both ways (the band is in the area of the run tab only)', () => {
    const { q, radios } = bau();
    const img = q<HTMLImageElement>('.pb-lk-lauf');
    expect(img.hidden).toBe(false);
    expect(q('.pb-lk-band')).toBeTruthy();
    radios()[0].click();
    expect(img.hidden).toBe(true);
    expect(an(radios())).toBe('karte');
    expect(q('.pb-lk-band')).toBeNull();
    expect(q('.pb-lk-flaechen').hidden).toBe(true);
    radios()[1].click();
    expect(img.hidden).toBe(false);
    expect(an(radios())).toBe('lauf');
    expect(q('.pb-lk-band')).toBeTruthy();
    expect(q('.pb-lk-flaechen').hidden).toBe(false);
  });

  it('the map picture stays (a transparent overlay needs it; an opaque one covers it)', () => {
    const { q } = bau();
    expect(q<HTMLImageElement>('.pb-lk-bild:not(.pb-lk-lauf)').getAttribute('src')).toBe('/x/bild.png');
  });

  it('the SVG layers (route, switches) and the zoom buttons are still there', () => {
    const { q, wrap } = bau();
    expect(q('.pb-lk-svg .pb-lk-e-strecke, .pb-lk-svg [data-ebene]')).toBeTruthy();
    expect(wrap.querySelectorAll('.pb-lk-zk')).toHaveLength(3);
  });

  it('the picture failing to load: it hides and a sentence appears, the map stays', () => {
    const { q, win } = bau();
    q<HTMLImageElement>('.pb-lk-lauf').dispatchEvent(new win.Event('error'));
    expect(q<HTMLImageElement>('.pb-lk-lauf').hidden).toBe(true);
    expect(q('.pb-lk-ebene-fehlt').textContent).toBe('Lauf-Bild konnte nicht geladen werden.');
    expect(q('.pb-lk-stage')).toBeTruthy();
  });

  it('the stylesheet: absolute over the map picture, and [hidden] really hides it', () => {
    expect(css).toMatch(/\.pb-lk-bild\.pb-lk-ebene-bild \{[^}]*position: absolute;[^}]*inset: 0;/);
    expect(css).toMatch(/\.pb-lk-ebene-bild\[hidden\][^{]*\{\s*display: none;/);
  });
});

describe('a layer that is not there: one sentence, the map stays', () => {
  it.each([
    ['fehlt', 'Noch kein Lauf-Bild für L07.'],
    ['unlesbar', 'Lauf-Bild gerade nicht lesbar.'],
    ['groesse', 'Lauf-Bild passt nicht zur Karte (Größe).'],
    ['kein-png', 'Lauf-Bild ist keine gültige PNG-Datei.'],
    ['zu-gross', 'Lauf-Bild ist zu groß.'],
  ])('%s', (z, satz) => {
    const { q, radios } = bau(lauf(z));
    expect(q('.pb-lk-ebene-fehlt')).toBeNull(); // on "Karte" at the start
    radios()[1].click();
    expect(q('.pb-lk-ebene-fehlt').textContent).toBe(satz);
    expect(q<HTMLImageElement>('.pb-lk-lauf').hidden).toBe(true);
    expect(q('.pb-lk-lauf').getAttribute('src')).toBeNull(); // nothing is requested for a layer that is not there
    expect(q('.pb-lk-stage')).toBeTruthy();
    radios()[0].click();
    expect(q('.pb-lk-ebene-fehlt')).toBeNull();
  });
});

describe('keyboard', () => {
  it('arrows move and choose (right/down next, left/up before, with wrap over the three tabs), Home and End jump, the focus follows', () => {
    const { radios, win } = bau();
    const key = (b: HTMLElement, k: string) =>
      b.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    key(radios()[1], 'ArrowRight');
    expect(an(radios())).toBe('choreo');
    expect(win.document.activeElement).toBe(radios()[2]);
    key(radios()[2], 'ArrowRight');
    expect(an(radios())).toBe('karte'); // wraps
    key(radios()[0], 'ArrowLeft');
    expect(an(radios())).toBe('choreo'); // wraps back
    key(radios()[2], 'Home');
    expect(an(radios())).toBe('karte');
    key(radios()[0], 'End');
    expect(an(radios())).toBe('choreo');
    key(radios()[2], 'ArrowUp');
    expect(an(radios())).toBe('lauf');
    key(radios()[1], 'ArrowDown');
    expect(an(radios())).toBe('choreo');
    const ev = new win.KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    radios()[2].dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(an(radios())).toBe('choreo');
  });
});

describe('the band under the map', () => {
  const text = (i: unknown) => bau(lauf('ok', i)).q('.pb-lk-band').textContent ?? '';
  it('drive, device, length, time, crashes, build as one line; the speed scale as text; the picture time', () => {
    const b = bau();
    expect(b.q('.pb-lk-band-zeile').textContent).toBe(
      'Lauf vom 04.12.2026 09:30 (+01:00) · Pixel 8 · 1,2 km · 5 min 10 s · 2 Crashes · Stand abcdef1'
    );
    expect(b.q('.pb-lk-band-tempo').textContent).toBe('Tempo 0–120,5 km/h');
    expect(b.q('.pb-lk-band-bild').textContent).toMatch(/^Bild vom \d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
    expect(b.q('.pb-lk-band').hidden).toBe(false);
  });
  it('units: metres under 1000, seconds under a minute, one crash, none', () => {
    expect(text(info({ kennzahlen: { strecke_m: 850, fahrzeit_s: 45, crashes: 1 } }))).toContain(
      '850 m · 45 s · 1 Crash'
    );
    expect(text(info({ kennzahlen: { crashes: 0 } }))).toContain('0 Crashes');
  });
  it('a missing field is only missing from the line (no placeholder, no "undefined")', () => {
    const t = text(info({ kennzahlen: { geraet: 'Pixel 8', sha: 'abcdef1' } }));
    expect(t).toContain('Pixel 8 · Stand abcdef1');
    expect(t).not.toMatch(/undefined|null|NaN/);
    expect(bau(lauf('ok', info({ kennzahlen: { geraet: 'x' } }))).q('.pb-lk-band-tempo')).toBeNull();
  });
  it('names a field that was invalid, small, without any value', () => {
    const b = bau(lauf('ok', info({ ungueltig: ['crashes', 'sha'], kennzahlen: { geraet: 'x' } })));
    expect(b.q('.pb-lk-ungueltig').textContent).toBe('ungültig: crashes, sha');
  });
  it('figures that cannot be read: "Kennzahlen nicht lesbar", the picture is shown, no "older run" note', () => {
    const b = bau(lauf('ok', info({ kennzahlen: null, kennzahlenFehler: true, standKennzahlen: null })));
    expect(b.q('.pb-lk-band').textContent).toContain('Kennzahlen nicht lesbar');
    expect(b.q('.pb-lk-aelter')).toBeNull();
    expect(an(b.radios())).toBe('lauf');
  });
  it('markup in a value stays text (no element, no attribute from the JSON)', () => {
    const evil = '<img src=x onerror=alert(1)><b>x</b>';
    const b = bau(lauf('ok', info({ kennzahlen: { geraet: evil }, ungueltig: [evil] })));
    expect(b.q('.pb-lk-band').querySelector('img, b, script')).toBeNull();
    expect(b.q('.pb-lk-band').textContent).toContain(evil);
    expect(b.q('.pb-lk-band').innerHTML).not.toContain('<b>');
  });
  it('a tempo unit and a device with markup are text too', () => {
    const b = bau(lauf('ok', info({ kennzahlen: { tempo_skala: { min: 0, max: 1, einheit: '<i>' } } })));
    expect(b.q('.pb-lk-band-tempo').textContent).toBe('Tempo 0–1 <i>');
    expect(b.q('.pb-lk-band').querySelector('i')).toBeNull();
  });
});

describe('"Kennzahlen evtl. von einem älteren Lauf" (N3: only the FILE times)', () => {
  const alt = (i: Record<string, unknown>) => bau(lauf('ok', info(i))).q('.pb-lk-aelter');
  it('the picture 11 minutes after the figures file: the note', () => {
    expect(alt({ stand: T0 + 11 * MIN, standKennzahlen: T0 })?.textContent).toBe(
      'Kennzahlen evtl. von einem älteren Lauf'
    );
  });
  it('the figures file missing: the note', () => {
    expect(alt({ standKennzahlen: null, kennzahlen: null })?.textContent).toBe(
      'Kennzahlen evtl. von einem älteren Lauf'
    );
  });
  it('the `datum` an hour before the picture, both files written at the same time: no note', () => {
    expect(
      alt({ stand: T0, standKennzahlen: T0, kennzahlen: { ...GUT, datum: '2026-12-04T10:00:00+01:00' } })
    ).toBeNull();
  });
  it('exactly 10 minutes, and the figures file NEWER than the picture: no note', () => {
    expect(alt({ stand: T0 + 10 * MIN, standKennzahlen: T0 })).toBeNull();
    expect(alt({ stand: T0, standKennzahlen: T0 + 3 * MIN })).toBeNull();
  });
  it('a `datum` and a `fahrzeit_s` that would give a different answer never change it', () => {
    expect(
      alt({ stand: T0 + 11 * MIN, standKennzahlen: T0, kennzahlen: { datum: '2026-12-04T10:10:00Z', fahrzeit_s: 600 } })
    ).toBeTruthy();
    expect(
      alt({ stand: T0, standKennzahlen: T0, kennzahlen: { datum: '2020-01-01T00:00:00Z', fahrzeit_s: 1 } })
    ).toBeNull();
  });
});

describe('the phone: the tabs wrap', () => {
  it('flex with wrap and a gap (the tabs never run out of the picture); the touch size of the tabs', () => {
    expect(css).toMatch(/\.pb-lk-umschalter \{[^}]*display: flex;[^}]*flex-wrap: wrap;/);
    expect(css).toMatch(/\.pb-lk-umschalt \{[^}]*min-height: 36px;/);
    expect(css).toMatch(/\.pb-lk-band p \{[^}]*overflow-wrap: anywhere;/);
  });
});

describe('the loader reads every answer of the info route (_boardLevelLauf)', () => {
  const lade = async (status: number, body: unknown, ok = status >= 200 && status < 300) => {
    const { win } = boot();
    const app = win.__app;
    const urls: string[] = [];
    app._api = async (u: string) => {
      urls.push(u);
      return {
        status,
        ok, // the server's hook wraps even an error body that has no `success` field as { success: true, data }
        json: async () => ({ success: true, data: body }),
      };
    };
    return { r: await app._boardLevelLauf('L07'), urls };
  };
  const BILD = '/api/board/levelkarte/L07/ebene/lauf/bild';
  it('200: ok with the info; asks exactly the layer route', async () => {
    const { r, urls } = await lade(200, info());
    expect(r).toMatchObject({ z: 'ok', bildUrl: BILD, info: { stand: T0 } });
    expect(urls).toEqual(['/api/board/levelkarte/L07/ebene/lauf']);
  });
  it.each([
    [404, { error: 'ebene fehlt' }, 'fehlt'],
    [503, { error: 'levelkarten nicht lesbar' }, 'unlesbar'],
    [422, { error: 'groesse passt nicht' }, 'groesse'],
    [422, { error: 'kein png' }, 'kein-png'],
    [413, { error: 'zu gross' }, 'zu-gross'],
    [500, { error: 'x' }, 'fehler'],
    [200, { stand: 'kein Zeitwert' }, 'fehler'],
  ])('%s %j is %s', async (status, body, z) => {
    expect((await lade(status, body)).r.z).toBe(z);
  });
  it('a problem with the figures file only: the picture shows (ok), the band says "nicht lesbar"', async () => {
    for (const [s, e] of [
      [422, 'kennzahlen ungueltig'],
      [413, 'kennzahlen zu gross'],
    ] as const) {
      const { r } = await lade(s, { error: e, stand: T0 });
      expect(r).toMatchObject({ z: 'ok', info: { stand: T0, kennzahlen: null, kennzahlenFehler: true } });
    }
  });
  it('K11/K17: an info call that never answers is "fehler" after 4 s (AbortController + setTimeout, fake timers drive it); the timer is cleared on an answer', async () => {
    vi.useFakeTimers();
    try {
      const { win } = boot();
      let signal: AbortSignal | undefined;
      win.__app._api = (_u: string, o: { signal?: AbortSignal }) =>
        new Promise((res) => {
          signal = o.signal;
          o.signal?.addEventListener('abort', () => res(null));
        });
      const p = win.__app._boardLevelLauf('L07');
      await vi.advanceTimersByTimeAsync(3999);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(signal?.aborted).toBe(true);
      expect((await p).z).toBe('fehler');
      // an answer in time clears the timer: nothing is left to fire
      win.__app._api = async () => ({ status: 200, ok: true, json: async () => ({ success: true, data: info() }) });
      expect((await win.__app._boardLevelLauf('L07')).z).toBe('ok');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('K11: the map card stands when the info call never answers (state "ok" without a switch, no "laedt" left)', async () => {
    vi.useFakeTimers();
    try {
      const { win } = boot();
      win.__app._api = (_u: string, o: { signal?: AbortSignal }) =>
        new Promise((res) => o?.signal?.addEventListener('abort', () => res(null)));
      const p = win.__app._boardLevelLauf('L07');
      await vi.advanceTimersByTimeAsync(4001);
      const r = await p;
      expect(r).toMatchObject({ z: 'fehler' });
      const wrap: HTMLElement = win.__karte({ karte: karte(), bildUrl: '/x/bild.png', lauf: r });
      expect(wrap.querySelectorAll('.pb-lk-umschalt')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a failed request or a throwing one is "fehler", never an exception', async () => {
    const { win } = boot();
    win.__app._api = async () => null;
    expect((await win.__app._boardLevelLauf('L07')).z).toBe('fehler');
    win.__app._api = async () => {
      throw new Error('boom');
    };
    expect((await win.__app._boardLevelLauf('L07')).z).toBe('fehler');
  });
});

describe('the REAL layer routes through the REAL hook of a WebServer, into the loader', () => {
  let server: WebServer;
  let app: any;
  let wurzel: string;
  const FX = join(__dirname, 'fixtures', 'levelkarten');
  beforeAll(async () => {
    wurzel = mkdtempSync(join(tmpdir(), 'board-lauf-'));
    cpSync(FX, wurzel, { recursive: true });
    writeFileSync(dataPath('board.json'), JSON.stringify({ taskwarrior: 'aus', levelkarten: wurzel }));
    server = new WebServer(0, false, true, '127.0.0.1');
    await server.start();
    app = (server as any).app;
  });
  afterAll(async () => {
    await server.stop();
    rmSync(wurzel, { recursive: true, force: true });
  });
  const lade = async (lv: string) => {
    const { win } = boot();
    win.__app._api = async (u: string) => {
      const r = await app.inject({ method: 'GET', url: u });
      return { ok: r.statusCode < 400, status: r.statusCode, json: async () => JSON.parse(r.body) };
    };
    return win.__app._boardLevelLauf(lv);
  };
  const lege = (lv: string, kennzahlen: string | null, png?: Buffer) => {
    cpSync(join(wurzel, lv, `${lv}.png`), join(wurzel, lv, `${lv}_lauf.png`));
    if (png) writeFileSync(join(wurzel, lv, `${lv}_lauf.png`), png);
    if (kennzahlen !== null) writeFileSync(join(wurzel, lv, `${lv}_lauf.json`), kennzahlen);
  };

  it('no layer file: the real 404 "ebene fehlt" is `fehlt`', async () => {
    expect((await lade('L07')).z).toBe('fehlt');
  });
  it('picture and figures: `ok` with the whole info, as the wrapped real answer', async () => {
    lege('L07', JSON.stringify(GUT));
    const raw = JSON.parse((await app.inject({ method: 'GET', url: '/api/board/levelkarte/L07/ebene/lauf' })).body);
    expect(raw).toMatchObject({ success: true, data: { lv: 'L07', ebene: 'lauf', kennzahlen: GUT, ungueltig: [] } });
    const r = await lade('L07');
    expect(r).toMatchObject({ z: 'ok', info: { kennzahlen: GUT, ungueltig: [] } });
    expect(Number.isFinite(r.info.stand) && Number.isFinite(r.info.standKennzahlen)).toBe(true);
  });
  it('a figures file with an invalid field: `ok`, the field is named', async () => {
    writeFileSync(join(wurzel, 'L07', 'L07_lauf.json'), JSON.stringify({ ...GUT, crashes: 'viele' }));
    const r = await lade('L07');
    expect(r.z).toBe('ok');
    expect(r.info.ungueltig).toEqual(['crashes']);
    expect(r.info.kennzahlen.crashes).toBeUndefined();
  });
  it('a figures file that is no object: the picture still shows, the band says "nicht lesbar"', async () => {
    writeFileSync(join(wurzel, 'L07', 'L07_lauf.json'), '[1]');
    expect(await lade('L07')).toMatchObject({ z: 'ok', info: { kennzahlen: null, kennzahlenFehler: true } });
  });
  it('a picture of another size is `groesse`, a file without PNG head is `kein-png`', async () => {
    const kopf = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(kopf, 0);
    kopf.writeUInt32BE(13, 8); // K14: the IHDR length must be 13
    kopf.write('IHDR', 12, 'latin1');
    kopf.writeUInt32BE(9, 16);
    kopf.writeUInt32BE(9, 20);
    lege('L01', JSON.stringify(GUT), kopf);
    expect((await lade('L01')).z).toBe('groesse');
    writeFileSync(join(wurzel, 'L01', 'L01_lauf.png'), 'kein bild');
    expect((await lade('L01')).z).toBe('kein-png');
  });
});
