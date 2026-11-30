/**
 * @fileoverview Board consolidation K1b: what the removed project overview showed comes into the tree.
 * "Abhängigkeiten" (baut auf / ermöglicht, read from the map's `bautAuf` exactly as level 2 read it) in the
 * profile of an area, and the "Erledigt" list in the profile of the project (the head line of the list).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-pruef-ui.js',
  'board-comment-ui.js',
  'board-media-ui.js',
  'board-decision-ui.js',
  'board-fuerdich-ui.js',
  'board-ziel-ui.js',
  'board-steckbrief-ui.js',
  'board-baum-ui.js',
  'board-baum-ordner-ui.js',
  'board-punkt-ui.js',
  'board-punkt-verlauf-ui.js',
];

const node = (key: string, art: string, name: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key,
  art,
  name,
  status: null,
  haupt: true,
  punktArt: null,
  artName: null,
  thema: false,
  textStand: null,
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
  summe: { punkte: 2, karten: 3, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:fundament', 'bereich', 'Fundament'),
    node('bereich:welt', 'bereich', 'Welt', { kinder: [node('punkt:alt', 'meilenstein', 'Altes Viertel')] }),
    node('bereich:release', 'bereich', 'Release'),
    node('bereich:auto', 'bereich', 'Autos'),
  ],
});

const ms = (key: string, status = 'offen') => ({ key, name: `MS ${key}`, status, karten: [], quelle: null });
const area = (key: string, offen: number, bautAuf: string[], meilensteine: unknown[] = []) => ({
  key,
  name: key[0].toUpperCase() + key.slice(1),
  kurz: key === 'fundament' ? 'Grund' : key,
  farbe: '#4ade80',
  bautAuf: bautAuf.map((nach) => ({ nach })),
  meilensteine,
  ohneMeilenstein: [],
  zaehler: { offen, wartet: 0, laeuft: 0, haengt: 0, meilensteineFertig: 0 },
});
const karte = (state = 'nur-board') => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  quelle: 'vorlaeufig',
  // fundament builds on nothing; welt builds on fundament... as level 2 read it: an area's own `bautAuf`
  // are the areas it ENABLES, the areas that name it are what it BUILDS ON.
  bereiche: [
    area('fundament', 4, ['welt']),
    area('welt', 6, ['release'], [ms('alt', 'fertig')]),
    area('release', 15, []),
    area('auto', 0, []),
  ],
  ohneBereich: { meilensteine: [ms('lose', 'fertig')], karten: [] },
  releasePfad: [],
  pfeile: [],
  zuordnung: {},
  erledigt: { state, tage: 14, karten: [{ task: U(9), title: 'Limo fährt', end: '2026-11-28T10:00:00Z' }] },
});

async function boot(opts: { karte?: unknown } = {}) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  const k = 'karte' in opts ? opts.karte : karte();
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return {
        tw: { state: 'ok', fetchedAt: 0 },
        cards: [],
        projekte: [{ key: 'neon', name: 'Neon' }],
        standard: 'neon',
      };
    if (url.startsWith('/api/board/projekt/neon/karte')) return k;
    if (url.startsWith('/api/board/projekt/neon/baum')) return tree();
    return null;
  });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  app.openBoard();
  const tick = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };
  await tick();
  const doc = win.document as Document;
  const click = async (sel: string | Element) => {
    (typeof sel === 'string' ? (doc.querySelector(sel) as HTMLElement) : (sel as HTMLElement)).click();
    await tick();
  };
  const waehle = async (key: string) => click(`.pb-baum-row[data-key="${key}"]`);
  const abh = () => doc.querySelector('.pb-baum-pane .pb-baum-abh') as HTMLElement | null;
  return { app, doc, win, click, tick, waehle, abh };
}
const zeilen = (el: HTMLElement) =>
  [...el.querySelectorAll('.pb-baum-abh-zeile')].map((z) => [
    z.querySelector('b')!.textContent,
    [...z.children].slice(1).map((b) => b.textContent),
  ]);

describe('K1b – Abhängigkeiten in the profile of an area', () => {
  it('"baut auf" = the OTHER areas that name this one, "ermöglicht" = its own bautAuf targets', async () => {
    const { waehle, abh } = await boot();
    await waehle('bereich:welt');
    expect(abh()!.querySelector('.pb-panel-h')!.textContent).toBe('Abhängigkeiten');
    // welt's own bautAuf is [release] (what it enables); fundament names welt (what it builds on).
    expect(zeilen(abh()!)).toEqual([
      ['baut auf: ', ['Grund · 4 offen']],
      ['ermöglicht: ', ['release · 15 offen']],
    ]);
  });

  it('forward and backward: the same pairs seen from the other end', async () => {
    const { waehle, abh } = await boot();
    await waehle('bereich:release');
    expect(zeilen(abh()!)).toEqual([
      ['baut auf: ', ['welt · 6 offen']],
      ['ermöglicht: ', ['–']],
    ]);
    await waehle('bereich:fundament');
    expect(zeilen(abh()!)).toEqual([
      ['baut auf: ', ['–']],
      ['ermöglicht: ', ['welt · 6 offen']],
    ]);
  });

  it("a click jumps to that area's node (unfolded, selected, marked)", async () => {
    const { app, waehle, abh, click, doc } = await boot();
    await waehle('bereich:welt');
    await click(abh()!.querySelector('[data-bereich="release"]')!);
    expect(app._board.baum.sel).toBe('bereich:release');
    expect(doc.querySelector('.pb-baum-row.sel')!.getAttribute('data-key')).toBe('bereich:release');
    expect(doc.querySelector('.pb-baum-pk h2')!.textContent).toBe('Release');
    // …and back through "← Zurück".
    await click('.pb-baum-zurueck');
    expect(app._board.baum.sel).toBe('bereich:welt');
  });

  it('nothing known: "Nichts bekannt."', async () => {
    const { waehle, abh } = await boot();
    await waehle('bereich:auto');
    expect(abh()!.querySelector('.pb-note')!.textContent).toBe('Nichts bekannt.');
    expect(abh()!.querySelector('button')).toBeNull();
  });

  it('an area the map does not know says the same; before the map arrives it says it is loading', async () => {
    const a = await boot({ karte: { ...karte(), bereiche: [] } });
    await a.waehle('bereich:welt');
    expect(a.abh()!.querySelector('.pb-note')!.textContent).toBe('Nichts bekannt.');
    const b = await boot({ karte: null });
    await b.waehle('bereich:welt');
    expect(b.abh()!.querySelector('.pb-note')!.textContent).toBe('Lädt …');
  });

  it('only areas have the section (a point has none)', async () => {
    const { waehle, abh } = await boot();
    await waehle('bereich:welt');
    await waehle('punkt:alt');
    expect(abh()).toBeNull();
  });

  it('area names are text, never HTML', async () => {
    const k = karte();
    k.bereiche[0].kurz = '<img src=x onerror=alert(1)>';
    const { waehle, abh } = await boot({ karte: k });
    await waehle('bereich:welt');
    expect(abh()!.querySelector('img')).toBeNull();
    expect(abh()!.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('K1b – Erledigt in the profile of the project', () => {
  const kopf = (doc: Document) => doc.querySelector('.pb-baum-kopf') as HTMLElement;

  it('the head line of the list is the project row; a click shows its profile with the list of what finished', async () => {
    const { doc, click } = await boot();
    expect(kopf(doc).getAttribute('role')).toBe('button');
    await click(kopf(doc));
    expect(kopf(doc).classList.contains('sel')).toBe(true);
    expect(doc.querySelector('.pb-baum-pane .pb-baum-pk h2')!.textContent).toBe('Neon Getaway');
    // Two finished milestones (one in an area, one without) and one card.
    expect(doc.querySelector('.pb-baum-pane .pb-erl-h')!.textContent).toBe(
      '✓ 2 Meilensteine fertig · 1 Karten erledigt (14 Tage) ▸'
    );
  });

  it('opens: the milestones and cards, source Board approvals only (Taskwarrior cannot list yet)', async () => {
    const { doc, click } = await boot();
    await click(kopf(doc));
    await click('.pb-baum-pane .pb-erl-h');
    const li = [...doc.querySelectorAll('.pb-baum-pane .pb-erl li')].map((x) => x.textContent);
    expect(li).toEqual(['◆ MS alt', '◆ MS lose', 'Limo fährt · vor ' + li[2]!.split('vor ')[1]]);
    expect(doc.querySelector('.pb-baum-pane .pb-erl .pb-quelle')!.textContent).toBe(
      'Nur Board-Abnahmen: Taskwarrior liefert erledigte Tasks noch nicht.'
    );
  });

  it('opens: source Taskwarrior', async () => {
    const { doc, click } = await boot({ karte: karte('ok') });
    await click(kopf(doc));
    await click('.pb-baum-pane .pb-erl-h');
    expect(doc.querySelector('.pb-baum-pane .pb-erl .pb-quelle')!.textContent).toBe(
      'Aus Taskwarrior (erledigte Tasks).'
    );
  });

  it('a finished milestone selects its node in the tree; any row leaves the project profile', async () => {
    const { app, doc, click, waehle } = await boot();
    await click(kopf(doc));
    await click('.pb-baum-pane .pb-erl-h');
    await click('.pb-baum-pane .pb-erl .pb-link');
    expect(app._board.baum.wurzelSicht).toBeFalsy();
    expect(app._board.baum.sel).toBe('punkt:alt');
    await click(kopf(doc));
    expect(app._board.baum.wurzelSicht).toBe(true);
    await waehle('bereich:welt');
    expect(app._board.baum.wurzelSicht).toBe(false);
    expect(kopf(doc).classList.contains('sel')).toBe(false);
    expect(doc.querySelector('.pb-baum-pane .pb-erl-h')).toBeNull();
  });

  it('the project profile loads the map too: without it the list says it is loading', async () => {
    const { doc, click } = await boot({ karte: null });
    await click(kopf(doc));
    expect(doc.querySelector('.pb-baum-pane')!.textContent).toContain('Lädt …');
  });

  it('Enter on the focused head line opens the profile', async () => {
    const { doc, win, tick } = await boot();
    kopf(doc).dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    expect(doc.querySelector('.pb-baum-pane .pb-baum-pk small')!.textContent).toBe('Projekt');
  });
});
