/**
 * @fileoverview "Stand fehlt" per picture on the PAGES (stand-fehlt-je-bild-auftrag-nachtrag-1.md W1, nachtrag-2.md K18), in jsdom with the real page
 * code: the card (`_boardRenderAnfrage`), "Für dich" (`_boardFuerCard`) and the Verlauf row (`_boardVerlaufBilderEl`), each with a request that
 * has a `commit` and two pictures with their own state and a third without. The data are what the server delivers (the server side of it is
 * pinned in test/routes/board-stand-fehlt-je-bild.test.ts): every copy carries `standFehlt` true or false. "Stand fehlt" shows at the third
 * picture ONLY. The old rule of each page (`opts.fehlt` from commit / ohneStand / stand) cannot overrule the field; a ref without the field
 * (an older server, a candidate of a look) falls back to `opts.fehlt`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const SEITEN = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-pruef-ui.js',
  'board-comment-ui.js',
  'board-media-ui.js',
  'board-stand-ui.js',
  'board-decision-ui.js',
  'board-fuerdich-ui.js',
  'board-verlauf-ui.js',
];
function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(`class CodemanApp {}\n${SEITEN.map(pub).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  return { win, app, doc: win.document as Document };
}

const H40 = (c: string) => c.repeat(40);
const kopie = (n: number) => ({
  id: `c0c0c0c0-1111-4222-8333-${String(n).padStart(12, '0')}`,
  mime: 'image/png',
  size: 8,
});
const stand = () => ({
  sha: H40('a'),
  head_sha: H40('a'),
  branch: 'feat/x',
  repo: 'neon',
  dirty: false,
  quelle: 'sidecar',
  devRef: null,
  inDev: null,
  geprueftAm: '2026-12-04T21:00:00.000Z',
});
/** Two pictures with their own state and a third without, as the server delivers them: `standFehlt` on every copy. */
const refsMitFeld = () => [
  { art: 'datei', host: 'h', pfad: '/x/a.png', kopie: kopie(1), stand: stand(), standFehlt: false },
  { art: 'datei', host: 'h', pfad: '/x/b.png', kopie: kopie(2), stand: stand(), standFehlt: false },
  { art: 'datei', host: 'h', pfad: '/x/c.png', kopie: kopie(3), standFehlt: true },
];
/** The same without the field (an older server). */
const refsOhneFeld = () => refsMitFeld().map(({ standFehlt: _f, ...r }) => r);
const COMMIT = { sha: H40('a'), branch: 'feat/x', repo: 'neon', devRef: null, inDev: null, geprueftAm: 'x' };
const fehlt = (el: Element) => [...el.querySelectorAll('.pb-bild-stand-zeile.fehlt')];

describe('boardBildStandEl: the field of the ref decides, `opts.fehlt` is only the fallback', () => {
  it('standFehlt true shows "Stand fehlt" even when opts.fehlt is false; no opts at all', () => {
    const { win } = boot();
    const r = refsMitFeld()[2];
    for (const opts of [{ fehlt: false }, { fehlt: true }, undefined])
      expect(win.boardBildStandEl(r, opts).querySelector('.pb-bild-stand-zeile.fehlt').textContent).toBe('Stand fehlt');
  });
  it('K18: standFehlt false shows nothing for a picture without a state, also when opts.fehlt is true', () => {
    const { win } = boot();
    const r = { ...refsMitFeld()[2], standFehlt: false };
    expect(win.boardBildStandEl(r, { fehlt: true })).toBeNull();
    expect(win.boardBildStandEl(r, { fehlt: false })).toBeNull();
  });
  it('a picture with its own state shows its state, standFehlt or not', () => {
    const { win } = boot();
    const r = refsMitFeld()[0];
    for (const opts of [{ fehlt: true }, { fehlt: false }]) {
      const el = win.boardBildStandEl(r, opts);
      expect(el.querySelector('.pb-bild-stand-zeile.fehlt')).toBeNull();
      expect(el.querySelector('.pb-bild-stand-zeile').textContent).toContain('Stand aaaaaaa');
    }
  });
  it('the fallback: a ref WITHOUT the field takes `opts.fehlt` as before (older server, a look candidate)', () => {
    const { win } = boot();
    const r = refsOhneFeld()[2];
    expect(win.boardBildStandEl(r, { fehlt: true }).querySelector('.pb-bild-stand-zeile.fehlt')).not.toBeNull();
    expect(win.boardBildStandEl(r, { fehlt: false })).toBeNull();
    expect(win.boardBildStandEl(r, undefined)).toBeNull();
  });
  it('a value that is no boolean is no field (the fallback applies)', () => {
    const { win } = boot();
    const r = { ...refsOhneFeld()[2], standFehlt: 'ja' };
    expect(win.boardBildStandEl(r, { fehlt: false })).toBeNull();
    expect(win.boardBildStandEl(r, { fehlt: true })).not.toBeNull();
  });
  it('the look candidates keep their own call: a state or nothing, "Stand fehlt" from `opts.fehlt` (no commit at a look point, K17)', () => {
    const { win } = boot();
    expect(win.boardBildStandEl({ stand: undefined, ohneStand: undefined }, { fehlt: true }).textContent).toBe(
      'Stand fehlt'
    );
  });
});

describe('the card (board-ui.js, the request dialog): commit + own states + a picture without', () => {
  const knoten = (refs: unknown[]) => ({
    id: 'n1',
    station: 'abnahme',
    state: 'wait',
    title: 'Kegel',
    refs,
    anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?', commit: COMMIT },
  });
  const rendere = (refs: unknown[]) => {
    const { app, doc } = boot();
    const box = doc.createElement('div');
    const n = knoten(refs);
    app._boardRenderAnfrage(box, { card: { task: '3f2a' }, flow: { nodes: [n] } }, n);
    return box;
  };
  it('"Stand fehlt" at the third picture ONLY; the first two show their state', () => {
    const box = rendere(refsMitFeld());
    const zeilen = [...box.querySelectorAll('.pb-bilder-stand .pb-bild-stand')];
    expect(zeilen).toHaveLength(3);
    expect(zeilen.map((z) => z.querySelector('.pb-bild-stand-zeile')!.textContent)).toEqual([
      'Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft',
      'Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft',
      'Stand fehlt',
    ]);
    expect(fehlt(box)).toHaveLength(1);
    expect(zeilen.map((z) => z.querySelector('.pb-bild-stand-name')!.textContent)).toEqual(['a.png', 'b.png', 'c.png']);
  });
  it('the fallback (no field): the old rule of the page, `opts.fehlt` false with a commit, so no "Stand fehlt" (the page of an older server)', () => {
    expect(fehlt(rendere(refsOhneFeld()))).toHaveLength(0);
  });
});

describe('"Für dich" (board-fuerdich-ui.js): commit + own states + a picture without', () => {
  const karte = {
    task: '3f2a91c0-1111-4222-8333-444455556666',
    title: 'Karte',
    titelJoe: null,
    abt: 'welt',
    projekt: 'neon',
    owner: { name: 'w1', session: null },
    category: 'wait',
    dots: [],
    wartet: { art: 'abnahme', text: 'Sind die Ringe weg?', ts: '2026-11-29T09:00:00Z', id: 'n1' },
  };
  const rendere = (refs: unknown[]) => {
    const { app, win } = boot();
    const n = {
      id: 'n1',
      station: 'abnahme',
      state: 'wait',
      title: 'Kegel',
      refs,
      anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?', commit: COMMIT },
    };
    app._board = {
      open: true,
      task: karte.task,
      detail: { card: karte, flow: { waitNodeId: 'n1', notes: [], nodes: [n] }, kommentare: [], entscheidungen: [] },
      fuerZurueck: [],
      fuerRueckPos: -1,
    };
    app._boardCurrent = () => app._board.detail;
    app._boardFuerThumb = () => win.document.createElement('div');
    app._boardNodeMedia = () => [];
    return app._boardFuerCard(karte) as HTMLElement;
  };
  it('"Stand fehlt" at the third picture ONLY', () => {
    const el = rendere(refsMitFeld());
    const zeilen = [...el.querySelectorAll('.pb-bilder-stand .pb-bild-stand .pb-bild-stand-zeile')];
    expect(zeilen.map((z) => z.textContent)).toEqual([
      'Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft',
      'Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft',
      'Stand fehlt',
    ]);
    expect(fehlt(el)).toHaveLength(1);
  });
  it('the fallback (no field): the old rule, nothing at the third picture because a commit is there (an older server)', () => {
    expect(fehlt(rendere(refsOhneFeld()))).toHaveLength(0);
  });
});

describe('the Verlauf row (board-verlauf-ui.js): commit + own states + a picture without', () => {
  const zeile = (refs: unknown[]) => ({
    task: '3f2a',
    art: 'abnahme',
    // The request has a state made from the pictures (`mehrere`), as the server shows it for these three.
    stand: COMMIT,
    bilder: { refs },
  });
  it('"Stand fehlt" at the third picture ONLY (the old rule `!z.stand` would say nothing: the row has a state)', () => {
    const { app } = boot();
    const box = app._boardVerlaufBilderEl(zeile(refsMitFeld())) as HTMLElement;
    const zeilen = [...box.querySelectorAll('.pb-bilder-stand .pb-bild-stand .pb-bild-stand-zeile')];
    expect(zeilen.map((z) => z.textContent)).toEqual([
      'Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft',
      'Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft',
      'Stand fehlt',
    ]);
    expect(fehlt(box)).toHaveLength(1);
  });
  it('the fallback (no field): the old rule of the page, a row with a state says nothing at a picture without one', () => {
    const { app } = boot();
    expect(fehlt(app._boardVerlaufBilderEl(zeile(refsOhneFeld())))).toHaveLength(0);
  });
  it('K18: a decision row (the old rule says "fehlt" for every picture) shows "Stand fehlt" only where the field says true', () => {
    const { app } = boot();
    const z = { task: '3f2a', art: 'entscheidung', bilder: { refs: refsMitFeld() } };
    expect(fehlt(app._boardVerlaufBilderEl(z))).toHaveLength(1);
  });
});
