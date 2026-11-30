/**
 * @fileoverview Paths and "Kenne ich" (board-wege-ui.js, contract §7): the pure plan of a step, the
 * start buttons, the path bar (x von n, Weiter, Kenne ich ›, side trips, ✕), numbers in the tree,
 * ?weg=&i= in the address, and the dimmed rows of what Joe knows.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-media-ui.js',
  'board-ziel-ui.js',
  'board-baum-ui.js',
  'board-begriffe-ui.js',
  'board-thema-ui.js',
  'board-wege-ui.js',
];
const E = '45c3756b-1111-4222-8333-444455556666';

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
  name: 'Neon',
  summe: { punkte: 3, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:verkehr', 'bereich', 'Verkehrsgestaltung', {
      kinder: [
        node('punkt:t1', 'meilenstein', 'Gegenverkehr', { thema: true }),
        node('punkt:t2', 'meilenstein', 'Brems-Slalom', { thema: true }),
        node('punkt:t3', 'meilenstein', 'Überholzone', { thema: true }),
      ],
    }),
  ],
});
const wege = () => [
  {
    key: 'hintergrund',
    name: 'Hintergrund Gegenverkehr',
    ziel: `entscheid:${E.slice(0, 8)}`,
    schritte: [
      { knoten: 'punkt:t1', abstecher: false, name: 'Gegenverkehr', art: 'meilenstein' },
      { knoten: 'punkt:t2', abstecher: true, name: 'Brems-Slalom', art: 'meilenstein' },
      { knoten: 'punkt:t3', abstecher: false, name: 'Überholzone', art: 'meilenstein' },
      { knoten: `entscheid:${E.slice(0, 8)}`, abstecher: false, name: 'Nur im Slalom?', art: 'entscheid' },
    ],
  },
  {
    key: 'grund',
    name: 'Verkehrsgestaltung',
    ziel: 'bereich:verkehr',
    schritte: [
      { knoten: 'punkt:t1', abstecher: false, name: 'Gegenverkehr' },
      { knoten: 'punkt:t3', abstecher: false, name: 'Überholzone' },
    ],
  },
];

async function boot(
  post: (url: string, init: any) => any = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }),
  url = 'http://localhost/'
) {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url,
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(post);
  win.eval(
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp; window.__plan = boardWegPlan; window.__passt = boardWegZielPasst;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = { open: true, view: 'baum', list: { cards: [] }, wege: wege(), kenne: {} };
  app._boardProjekt = () => 'neon';
  app._apiJson = vi.fn(async (u: string) =>
    u.endsWith('/baum') ? tree() : u.endsWith('/wege') ? wege() : u.endsWith('/kenne') ? {} : null
  );
  app._renderBoardTop = () => {};
  app._boardToast = vi.fn();
  app._renderBoard = () => app._boardRenderBaum();
  await app._boardBaumLoad();
  return { app, win, doc: win.document as Document, plan: win.__plan as any, passt: win.__passt as any };
}
const sleep = () => new Promise((r) => setTimeout(r, 0));
const leiste = (doc: Document) => doc.querySelector('.pb-weg') as HTMLElement | null;

describe('wegPlan and the match of a goal', () => {
  it('position, the way back from a side trip, the next step', async () => {
    const { plan } = await boot();
    const w = wege()[0];
    expect(plan(w, 0)).toMatchObject({ x: 1, n: 4, abstecher: false, zurueck: -1, weiter: 1 });
    expect(plan(w, 1)).toMatchObject({ abstecher: true, zurueck: 0, zurueckName: 'Gegenverkehr', weiter: 2 });
    expect(plan(w, 3)).toMatchObject({ weiter: -1, weiterName: null });
  });
  it('a goal names a decision by its id or a prefix of 8 or more', async () => {
    const { passt } = await boot();
    expect(passt(`entscheid:${E.slice(0, 8)}`, E)).toBe(true);
    expect(passt(`entscheid:${E}`, E.slice(0, 8))).toBe(true);
    expect(passt('entscheid:45c3', E)).toBe(false);
    expect(passt('bereich:verkehr', E)).toBe(false);
  });
});

describe('walking a path', () => {
  it('the start buttons: at the decision when a path leads there, at the area for the Grundkurs', async () => {
    const { app } = await boot();
    expect(app._boardWegKnopfFrage(E)!.textContent).toBe('▶ Hintergrund-Weg zu dieser Frage');
    expect(app._boardWegKnopfFrage('99999999-1111-4222-8333-444455556666')).toBeNull();
    expect(app._boardWegKnopfBereich('bereich:verkehr')!.textContent).toBe('▶ Grundkurs Verkehrsgestaltung');
    expect(app._boardWegKnopfBereich('bereich:level')).toBeNull();
  });

  it('start: the bar says "1 von 4", the first step is selected, the address carries the path', async () => {
    const { app, doc, win } = await boot();
    app._board.view = 'projekt';
    app._boardWegKnopfFrage(E).click();
    await sleep();
    expect(app._board.view).toBe('baum');
    expect(leiste(doc)!.textContent).toContain('1 von 4');
    expect(app._board.baum.sel).toBe('punkt:t1');
    const q = new win.URLSearchParams(win.location.search);
    expect([q.get('weg'), q.get('i')]).toEqual(['hintergrund', '0']);
    expect(app._board.baum.hist).toEqual([]); // a step does not fill "Zurück"
  });

  it('Weiter goes on, a side trip shows the blue bar and "zurück zu", the last step ends with Fertig', async () => {
    const { app, doc } = await boot();
    app._boardWegStart('hintergrund');
    await sleep();
    (doc.querySelector('.pb-weg-weiter') as HTMLButtonElement).click();
    await sleep();
    expect(leiste(doc)!.classList.contains('abstecher')).toBe(true);
    expect(doc.querySelector('.pb-weg-ab')!.textContent).toContain('↩ zurück zu Gegenverkehr');
    expect(app._board.baum.sel).toBe('punkt:t2');
    (doc.querySelector('.pb-weg-zurueck') as HTMLButtonElement).click();
    await sleep();
    expect(app._board.weg.i).toBe(0);
    expect(leiste(doc)!.classList.contains('abstecher')).toBe(false);
    for (let k = 0; k < 3; k++) {
      (doc.querySelector('.pb-weg-weiter') as HTMLButtonElement).click();
      await sleep();
    }
    // step 4 is a decision: the profile shows the question, the button says Fertig
    expect(doc.querySelector('.pb-weg-frage h2')!.textContent).toBe('Nur im Slalom?');
    expect((doc.querySelector('.pb-weg-weiter') as HTMLButtonElement).textContent).toBe('Fertig');
  });

  it('the card "Weiter" at the foot names the next step and goes there', async () => {
    const { app, doc } = await boot();
    app._boardWegStart('grund');
    await sleep();
    const karte = doc.querySelector('.pb-weg-karte') as HTMLButtonElement;
    expect(karte.textContent).toContain('Weiter · 2 von 2');
    expect(karte.textContent).toContain('Überholzone');
    karte.click();
    await sleep();
    expect(app._board.weg.i).toBe(1);
    expect(doc.querySelector('.pb-weg-karte')).toBeNull(); // the last step has no next
  });

  it('numbers stand in the tree on the steps, the current one marked', async () => {
    const { app, doc } = await boot();
    app._boardWegStart('hintergrund');
    await sleep();
    const row = (k: string) => doc.querySelector(`.pb-baum-row[data-knoten="${k}"]`)!;
    expect(row('punkt:t1').querySelector('.pb-weg-nr')!.textContent).toBe('1');
    expect(row('punkt:t3').querySelector('.pb-weg-nr')!.textContent).toBe('3');
    expect(row('punkt:t1').classList.contains('pb-weg-jetzt')).toBe(true);
    expect(row('bereich:verkehr').querySelector('.pb-weg-nr')).toBeNull();
  });

  it('dots jump, ‹ goes back, ✕ ends the path and clears the address', async () => {
    const { app, doc, win } = await boot();
    app._boardWegStart('hintergrund');
    await sleep();
    (doc.querySelectorAll('.pb-weg-punkt')[2] as HTMLButtonElement).click();
    await sleep();
    expect(app._board.weg.i).toBe(2);
    expect(doc.querySelectorAll('.pb-weg-punkt')[2].getAttribute('aria-current')).toBe('step');
    (doc.querySelector('.pb-weg-nav .pb-btn') as HTMLButtonElement).click();
    await sleep();
    expect(app._board.weg.i).toBe(1);
    (doc.querySelector('.pb-weg-zu') as HTMLButtonElement).click();
    expect(app._board.weg).toBeNull();
    expect(leiste(doc)).toBeNull();
    expect(win.location.search).toBe('');
  });

  it('an address with ?weg=&i= starts that path once the paths are loaded', async () => {
    const { app, doc } = await boot(undefined, 'http://localhost/?weg=hintergrund&i=2');
    await app._boardWegeLaden();
    await sleep();
    expect(app._board.weg).toEqual({ key: 'hintergrund', i: 2 });
    expect(leiste(doc)!.textContent).toContain('3 von 4');
  });
});

describe('Kenne ich', () => {
  it('"Kenne ich ›" in the bar saves Joe\'s click and goes on; the row is dimmed', async () => {
    const { app, doc, win } = await boot();
    app._boardWegStart('hintergrund');
    await sleep();
    (doc.querySelector('.pb-weg-kenne') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(win.fetch).toHaveBeenCalled());
    const [url, init] = win.fetch.mock.calls[0];
    expect(url).toBe('/api/board/projekt/neon/kenne');
    expect(init.headers['X-Codeman-Board-Ui']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({ knoten: 'punkt:t1', an: true });
    await sleep();
    expect(app._board.weg.i).toBe(1);
    expect(doc.querySelector('.pb-baum-row[data-knoten="punkt:t1"]')!.classList.contains('pb-kenne')).toBe(true);
  });

  it("the card's button toggles without closing the card; a refusal puts it back", async () => {
    const { app, doc, win } = await boot(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ success: false, error: 'nur Joe' }),
    }));
    const b = app._boardKenneKnopf('punkt:t2') as HTMLButtonElement;
    doc.body.append(b);
    expect(b.textContent).toBe('Kenne ich');
    b.click();
    expect(app._boardKenne('punkt:t2')).toBe(true); // at once on screen
    await vi.waitFor(() => expect(app._boardToast).toHaveBeenCalled());
    expect(app._boardToast.mock.calls[0][0]).toContain('nur Joe');
    await sleep();
    expect(app._boardKenne('punkt:t2')).toBe(false);
    expect(b.textContent).toBe('Kenne ich');
    expect(win.fetch).toHaveBeenCalledTimes(1);
  });

  it('only the bare forms are taken: a wrapped list or a wrapped object is ignored', async () => {
    const { app } = await boot();
    app._board.wege = null;
    app._board.kenne = {};
    app._apiJson = vi.fn(async (u: string) =>
      u.endsWith('/wege') ? { wege: wege() } : { knoten: { 'punkt:t1': true } }
    );
    await app._boardWegeLaden();
    expect(app._board.wege).toBeNull();
    expect(app._boardKenne('punkt:t1')).toBe(false);
  });

  it('the paths and what Joe knows load from the server', async () => {
    const { app } = await boot();
    app._board.wege = null;
    app._apiJson = vi.fn(async (u: string) => (u.endsWith('/wege') ? wege() : { 'punkt:t1': true }));
    await app._boardWegeLaden();
    expect(app._board.wege.length).toBe(2);
    expect(app._boardKenne('punkt:t1')).toBe(true);
  });
});
