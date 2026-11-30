/**
 * @fileoverview The profile's early start and its error policy (G0d A1/A2, G0d-1/-2; board-steckbrief-ui.js): a direct
 * call `#/p/<key>` asks for the profile before the tree is there, once (the tree's selection finds it running), a
 * change of the point or an unknown key drops it without a word, a sub point or topic (404) is neither an error line
 * nor a retry, 5xx and network failures get ONE retry then "Konnte nicht laden · Neu laden", another 4xx the line at
 * once. The profile is read through `_api` (the status). Fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-media-ui.js',
  'board-ziel-ui.js',
  'board-steckbrief-ui.js',
  'board-baum-ui.js',
  'board-baum-neu-ui.js',
  'board-baum-ordner-ui.js',
  'board-begriffe-ui.js',
  'board-thema-ui.js',
  'board-punkt-ui.js',
  'board-punkt-verlauf-ui.js',
  'board-seite-ui.js',
];

const node = (key: string, art: string, name: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key,
  art,
  name,
  status: null,
  haupt: true,
  gruppe: null,
  anzahl: 0,
  erledigtTw: false,
  zaehler: { offen: 0, erledigt: 0 },
  bezuege: [],
  kinder: [],
  ...over,
});
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 5, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:strassen', 'bereich', 'Straßen', {
      kinder: [
        node('punkt:str-1', 'meilenstein', 'Autobahn', {
          kinder: [
            node('punkt:str-1a', 'meilenstein', 'Autobahn mit Tunnel', { status: 'offen' }),
            node('punkt:str-1b', 'meilenstein', 'Autobahn mit Brücke', { status: 'fertig' }),
            node('punkt:str-1u', 'unterpunkt', 'Leitplanken'),
          ],
        }),
        node('punkt:str-2', 'meilenstein', 'Landstraße'),
        node('punkt:str-3', 'meilenstein', 'Thema-Straße', { thema: true }),
      ],
    }),
    node('bereich:level', 'bereich', 'Level', {
      kinder: [node('punkt:lv-07', 'meilenstein', 'Level 7'), node('punkt:lv-6-10', 'meilenstein', 'Level 6–10')],
    }),
    node('punkt:frei', 'meilenstein', 'Ohne Bereich'),
  ],
});
const PNG = 'aaaaaaaa-1111-4111-8111-111111111111';
const PNG2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const VID = 'cccccccc-3333-4333-8333-333333333333';
const felder = (gefuellt: string[]) =>
  [
    ['fahrbahn', 'Fahrbahn'],
    ['material', 'Material'],
    ['licht', 'Licht'],
  ].map(([key, label]) => ({
    key,
    label,
    aktuell: gefuellt.includes(key)
      ? { wert: `Text zu ${key}`, autor: 'welt-w2', ts: new Date(Date.now() - 3 * 86_400_000).toISOString() }
      : null,
    verlauf: gefuellt.includes(key)
      ? [
          { wert: `Text zu ${key}`, autor: 'welt-w2', ts: new Date().toISOString() },
          { wert: `alt ${key}`, autor: 'welt-w2', ts: new Date().toISOString() },
        ]
      : [],
  }));
const profil = (key: string, over: Record<string, unknown> = {}) => ({
  projekt: 'neon',
  key,
  name: key,
  bereich: 'strassen',
  status: 'offen',
  joe: { wert: 'Sieh dir den Tunnel an.', autor: 'welt-w2', ts: new Date().toISOString() },
  konzept: 'Plans/Strassen',
  bilder: {
    autor: 'welt-w2',
    ts: new Date().toISOString(),
    refs: [
      { art: 'datei', pfad: '/x/a.png', kopie: { id: PNG, mime: 'image/png', size: 3 } },
      { art: 'datei', pfad: '/x/v.mp4', kopie: { id: VID, mime: 'video/mp4', size: 3 } },
    ],
    teile: [
      { name: 'Tunnel <b>x</b>', zustand: 'ok', bild: PNG, text: 'Licht prüfen', bildart: 'spiel' },
      { name: 'Ohne Bild', zustand: 'offen' },
      { name: 'Fahrt', zustand: 'ok', bild: VID, bildart: 'schema' },
    ],
  },
  felder: felder(['fahrbahn']),
  karten: [],
  kartenTeile: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  eintraege: 2,
  ...over,
});

interface Anfrage {
  url: string;
  signal?: AbortSignal;
  /** Answer with a status and a body (null body = none); `netz()` = the network failed. */
  antwort: (status: number, body?: unknown) => void;
  netz: () => void;
}

async function boot(hash: string, opt: { gespeichert?: string | null } = {}) {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: `http://localhost/${hash}`,
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.setTimeout = (...a: any[]) => (setTimeout as any)(...a);
  win.clearTimeout = (id: any) => clearTimeout(id);
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  if (opt.gespeichert !== null) win.localStorage.setItem('codeman-board-projekt', opt.gespeichert ?? 'neon');
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  win.app = app;
  app._boardLevelPillen = () => win.document.createElement('div');
  // The board list is NOT loaded yet at a direct call: only the tree's way fills it.
  app._board = { open: true, view: 'baum', projekt: null, karte: null, list: null };
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  const anfragen: Anfrage[] = [];
  const spur: string[] = [];
  let baumFrei: () => void = () => {};
  const baumTor = new Promise<void>((r) => (baumFrei = r));
  app._api = vi.fn((u: string, o?: { signal?: AbortSignal }) => {
    if (!/\/meilenstein\/[^/?]+$/.test(u)) return Promise.resolve(null);
    spur.push(`profil ${u}`);
    return new Promise((resolve) => {
      const a: Anfrage = {
        url: u,
        signal: o?.signal,
        antwort: (status, body) => resolve({ ok: status < 400, status, json: async () => body ?? {} }),
        netz: () => resolve(null),
      };
      anfragen.push(a);
      // a real fetch ends with an error when aborted
      o?.signal?.addEventListener('abort', () => resolve(null));
    });
  });
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) {
      spur.push('baum');
      await baumTor;
      return tree();
    }
    if (u.includes('/fragen')) return [];
    if (u.includes('/verlauf')) return { eintraege: [] };
    return null;
  });
  app._boardProjekt = () => {
    const b = app._board;
    const keys = (b.list?.projekte ?? []).map((p: { key: string }) => p.key);
    return b.projekt && keys.includes(b.projekt) ? b.projekt : (b.list?.standard ?? keys[0] ?? null);
  };
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app.openBoard = vi.fn(() => {});
  /** What `loadBoard` does for the tree's way: the list is there, then the tree. */
  const listeDa = () => {
    app._board.list = { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] };
    app._board.projekt = 'neon';
    app._board.karte = {
      projekt: 'neon',
      bereiche: [{ key: 'strassen', name: 'Straßen', meilensteine: [] }],
      ohneBereich: { meilensteine: [], karten: [] },
    };
  };
  // jsdom fires DOMContentLoaded after the constructor, which runs the page's own start (the address) on this app with
  // the fakes above: let it fire, then begin each test from a clean slate (the tests call the start themselves).
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  app._boardSteckbriefStop?.(app._board.steckbrief);
  app._board.steckbrief = null;
  app._board.punktWartet = null;
  anfragen.length = 0;
  spur.length = 0;
  return { app, win, doc: win.document as Document, anfragen, spur, baumFrei, listeDa };
}
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const sb = (app: any) => app._board.steckbrief;
const fehlerEl = (doc: Document) => doc.querySelector('.pb-sb-fehler') as HTMLElement | null;
const PROFIL = (key: string) => ({ success: true, data: profil(key) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('A1: the early start', () => {
  it("a direct call asks for the profile BEFORE the tree, once; the tree's selection starts no second request", async () => {
    const { app, anfragen, spur, baumFrei, listeDa, doc } = await boot('#/p/str-1');
    app._boardPunktStart();
    await flush();
    // the request is out, the tree has not answered and nothing else was needed
    expect(anfragen).toHaveLength(1);
    expect(anfragen[0].url).toBe('/api/board/projekt/neon/meilenstein/str-1');
    // the profile is out; the tree is not even asked for yet (it waits for the board list)
    expect(spur).toEqual([expect.stringMatching(/^profil/)]);
    listeDa();
    void app._boardBaumLoad(); // what loadBoard does once the list is there
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(spur).toContain('baum');
    expect(anfragen).toHaveLength(1); // still the one request
    expect(sb(app).frueh).toBe(true);
    expect(app._board.baum.seite.key).toBe('str-1');
    // the answer lands in the ordinary run: the page shows the profile
    anfragen[0].antwort(200, PROFIL('str-1'));
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(sb(app).data.key).toBe('str-1');
    expect(doc.getElementById('pbPs-merkmale')?.textContent ?? '').not.toContain('Lädt');
    expect(anfragen).toHaveLength(1);
  });

  it('a passive refresh (the board list arrived) does not abort the early request for a second one', async () => {
    const { app, anfragen } = await boot('#/p/str-1');
    app._boardPunktStart();
    await flush();
    app._boardSteckbriefLoad(); // what loadBoard does once the list is there
    app._boardSteckbriefLoad();
    await flush();
    expect(anfragen).toHaveLength(1);
    expect(anfragen[0].signal!.aborted).toBe(false);
  });

  it("without a remembered project nothing starts early (the tree's way does it)", async () => {
    const { app, anfragen, baumFrei, listeDa } = await boot('#/p/str-1', { gespeichert: null });
    app._boardPunktStart();
    await flush();
    expect(anfragen).toHaveLength(0);
    listeDa();
    void app._boardBaumLoad(); // what loadBoard does once the list is there
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(anfragen).toHaveLength(1);
  });

  it('another point before the tree is there: the early request is aborted, its late answer dropped', async () => {
    const { app, anfragen } = await boot('#/p/str-1');
    app._boardPunktStart();
    await flush();
    app._boardSteckbriefFrueh('str-2');
    await flush();
    expect(anfragen).toHaveLength(2);
    expect(anfragen[0].signal!.aborted).toBe(true);
    anfragen[0].antwort(200, PROFIL('str-1')); // late
    anfragen[1].antwort(200, PROFIL('str-2'));
    await flush();
    expect(sb(app).key).toBe('str-2');
    expect(sb(app).data.key).toBe('str-2');
  });

  it('an unknown key (a wrong link): the early request is dropped without a word when the tree does not know it', async () => {
    const { app, anfragen, baumFrei, listeDa, doc } = await boot('#/p/gibtsnicht');
    app._boardPunktStart();
    await flush();
    expect(anfragen).toHaveLength(1);
    listeDa();
    void app._boardBaumLoad(); // what loadBoard does once the list is there
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(anfragen[0].signal!.aborted).toBe(true);
    expect(sb(app)).toBe(null);
    anfragen[0].antwort(200, PROFIL('gibtsnicht')); // late: nothing happens
    await flush();
    expect(sb(app)).toBe(null);
    expect(fehlerEl(doc)).toBe(null);
    expect(app._boardToast).toHaveBeenCalledWith('Den Punkt gibtsnicht gibt es im Baum nicht.');
  });

  it('G0d-2: a sub point (direct call): the early request is dropped when the page opens, a 404 is no line and no retry', async () => {
    const { app, anfragen, baumFrei, listeDa, doc } = await boot('#/p/str-1u');
    app._boardPunktStart();
    await flush();
    listeDa();
    void app._boardBaumLoad();
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    // the page of a sub point needs no profile: the early run is over, a late 404 changes nothing
    anfragen[0].antwort(404, { success: false, error: 'no milestone' });
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fehlerEl(doc)).toBe(null);
    expect(anfragen).toHaveLength(1);
    expect(app._board.baum.seite.key).toBe('str-1u');
  });

  it('G0d-2: a profile that answers 404 for a point asked for: no error line, no retry, no new request on a redraw', async () => {
    const { app, anfragen, baumFrei, listeDa, doc } = await boot('#/p/str-2');
    app._boardPunktStart();
    await flush();
    listeDa();
    void app._boardBaumLoad();
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    anfragen[0].antwort(404, { success: false, error: 'no milestone' });
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(fehlerEl(doc)).toBe(null);
    expect(sb(app).nichtDa).toBe(true);
    expect(sb(app).error).toBe(null);
    for (let i = 0; i < 3; i++) app._renderBoard();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(anfragen).toHaveLength(1);
    // "Neu laden" is the way to ask again: it clears the mark
    app._boardSteckbriefNeuLaden();
    await flush();
    expect(anfragen).toHaveLength(2);
  });

  it('the watchdog and "Neu laden" apply to the early request: retry after 10 s (first aborted), then the line, the button asks again', async () => {
    const { app, anfragen, baumFrei, listeDa, doc } = await boot('#/p/str-1');
    app._boardPunktStart();
    await flush();
    // the tree is slow: the page is pending, not open
    await vi.advanceTimersByTimeAsync(10_100);
    expect(anfragen).toHaveLength(2);
    expect(anfragen[0].signal!.aborted).toBe(true);
    listeDa();
    void app._boardBaumLoad(); // what loadBoard does once the list is there
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(anfragen).toHaveLength(2);
    const f = fehlerEl(doc)!;
    expect(f.textContent).toBe('Konnte nicht laden · Neu laden');
    (f.querySelector('button') as HTMLButtonElement).click();
    await flush();
    expect(anfragen).toHaveLength(3);
    anfragen[2].antwort(200, PROFIL('str-1'));
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(fehlerEl(doc)).toBe(null);
    expect(sb(app).data.key).toBe('str-1');
  });
});

describe('A2: the error line for a server error (G0d-1: the status is read)', () => {
  /** A direct call whose page is open (tree answered), the first profile request pending. */
  const offen = async (key = 'str-1') => {
    const b = await boot(`#/p/${key}`);
    b.app._boardPunktStart();
    await flush();
    b.listeDa();
    void b.app._boardBaumLoad();
    b.baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    return b;
  };

  it('500: ONE automatic retry, then the line with its button; the button asks again', async () => {
    const { app, anfragen, doc } = await offen();
    anfragen[0].antwort(500, { success: false, error: 'boom' });
    await flush();
    expect(anfragen).toHaveLength(1);
    expect(fehlerEl(doc)).toBe(null); // not yet: a retry first
    await vi.advanceTimersByTimeAsync(2_100);
    expect(anfragen).toHaveLength(2);
    anfragen[1].antwort(503, {});
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    const f = fehlerEl(doc)!;
    expect(f.textContent).toBe('Konnte nicht laden · Neu laden');
    expect(f.querySelector('button')!.textContent).toBe('Neu laden');
    expect(sb(app).laedt).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(anfragen).toHaveLength(2); // no third on its own
    (f.querySelector('button') as HTMLButtonElement).click();
    await flush();
    expect(anfragen).toHaveLength(3);
    anfragen[2].antwort(200, PROFIL('str-1'));
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(fehlerEl(doc)).toBe(null);
  });

  it('a network failure counts like a 5xx (one retry), and the retry may succeed', async () => {
    const { app, anfragen, doc } = await offen();
    anfragen[0].netz();
    await flush();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(anfragen).toHaveLength(2);
    anfragen[1].antwort(200, PROFIL('str-1'));
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(sb(app).data.key).toBe('str-1');
    expect(fehlerEl(doc)).toBe(null);
  });

  it('another 4xx (403): the line at once, no automatic retry; the button asks again', async () => {
    const { anfragen, doc } = await offen();
    anfragen[0].antwort(403, { success: false, error: 'no' });
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    const f = fehlerEl(doc)!;
    expect(f.textContent).toBe('Konnte nicht laden · Neu laden');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(anfragen).toHaveLength(1);
    (f.querySelector('button') as HTMLButtonElement).click();
    await flush();
    expect(anfragen).toHaveLength(2);
  });

  it('an abort is no error: leaving the page (another point) shows no line and no retry', async () => {
    const { app, anfragen, doc } = await offen();
    app._boardPunktOeffnen('str-2', { weg: 'none' });
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(anfragen[0].signal!.aborted).toBe(true);
    expect(fehlerEl(doc)).toBe(null);
    expect(anfragen).toHaveLength(2);
    expect(anfragen[1].url).toContain('/str-2');
  });

  it('a reload that fails keeps the profile on show (no line over data)', async () => {
    const { app, anfragen, doc } = await offen();
    anfragen[0].antwort(200, PROFIL('str-1'));
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    app._boardSteckbriefLoad();
    await flush();
    anfragen[1].antwort(500, {});
    await flush();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(fehlerEl(doc)).toBe(null);
    expect(sb(app).data.key).toBe('str-1');
  });
});

describe('an `_api` that throws or is missing is a network failure, never an unhandled rejection', () => {
  const ohneAblehnung = async (f: () => Promise<void>) => {
    const gesehen: unknown[] = [];
    const h = (e: unknown) => gesehen.push(e);
    process.on('unhandledRejection', h);
    try {
      await f();
      // let any stray rejection surface
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      process.off('unhandledRejection', h);
    }
    expect(gesehen).toEqual([]);
  };
  const erwarteZeile = async (app: any, doc: Document) => {
    await flush();
    await vi.advanceTimersByTimeAsync(2_100); // the one retry
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(fehlerEl(doc)!.textContent).toBe('Konnte nicht laden · Neu laden');
    expect(sb(app).laedt).toBe(false);
  };

  it('`_api` throws (early start): one retry, then the line with its button', async () => {
    const { app, doc, baumFrei, listeDa } = await boot('#/p/str-1');
    let aufrufe = 0;
    app._api = vi.fn(() => {
      aufrufe++;
      throw new Error('kaputt');
    });
    await ohneAblehnung(async () => {
      app._boardPunktStart();
      listeDa();
      void app._boardBaumLoad();
      baumFrei();
      await flush();
      await vi.advanceTimersByTimeAsync(5);
      await erwarteZeile(app, doc);
    });
    expect(aufrufe).toBe(2);
  });

  it('`_api` missing altogether: the same', async () => {
    const { app, doc, baumFrei, listeDa } = await boot('#/p/str-1');
    delete app._api;
    await ohneAblehnung(async () => {
      app._boardPunktStart();
      listeDa();
      void app._boardBaumLoad();
      baumFrei();
      await flush();
      await vi.advanceTimersByTimeAsync(5);
      await erwarteZeile(app, doc);
    });
  });

  it('the button asks again after such a failure', async () => {
    const { app, doc, baumFrei, listeDa, anfragen } = await boot('#/p/str-1');
    const echt = app._api;
    app._api = vi.fn(() => {
      throw new Error('kaputt');
    });
    app._boardPunktStart();
    listeDa();
    void app._boardBaumLoad();
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    await erwarteZeile(app, doc);
    app._api = echt;
    (fehlerEl(doc)!.querySelector('button') as HTMLButtonElement).click();
    await flush();
    expect(anfragen).toHaveLength(1);
    anfragen[0].antwort(200, PROFIL('str-1'));
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    expect(sb(app).data.key).toBe('str-1');
    expect(fehlerEl(doc)).toBe(null);
  });

  it('a failure while handling the answer is logged, not thrown', async () => {
    const { app, anfragen, baumFrei, listeDa } = await boot('#/p/str-1');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    app._boardPunktStart();
    listeDa();
    void app._boardBaumLoad();
    baumFrei();
    await flush();
    await vi.advanceTimersByTimeAsync(5);
    app._renderBoard = () => {
      throw new Error('Zeichnen kaputt');
    };
    await ohneAblehnung(async () => {
      anfragen[0].antwort(200, PROFIL('str-1'));
      await flush();
    });
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
