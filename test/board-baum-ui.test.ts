/**
 * @fileoverview The Baum view (board-baum-ui.js): outline rows, fold/unfold, keys, a ↗ jump that
 * unfolds and marks the target, "← Zurück" with up to 40 steps, groups over 3 targets foldable,
 * folded finished cards, and server text only as text.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;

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
const bz = (id: string, ziel: string, zielName: string, over: Record<string, unknown> = {}) => ({
  id,
  richtung: 'aus',
  art: 'faehrt_ueber',
  artName: 'fährt über',
  ziel,
  zielName,
  zielKnoten: ziel,
  herkunft: 'joe',
  bestaetigt: true,
  warum: null,
  ...over,
});

const stellen = Array.from({ length: 5 }, (_, i) => node(`punkt:s${i}`, 'stelle', `Stelle ${i}`, { status: 'bleibt' }));
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 9, karten: 3, bezuege: 7, stellen: 5 },
  wurzeln: [
    node('bereich:level', 'bereich', 'Level', {
      kinder: [
        node('punkt:lv-06', 'meilenstein', 'Level 6: <b>Hafen</b>', {
          status: 'offen',
          zaehler: { offen: 1, erledigt: 2 },
          bezuege: [bz('r1', 'punkt:lv-07', 'Level 7')],
          kinder: [
            node(`karte:${U(1)}`, 'karte', 'Kegel ohne Ringe', {
              status: 'run',
              bezuege: stellen.map((s, i) =>
                bz(`k${i}`, s.id, s.name, { art: 'bezieht_sich_auf', artName: 'bezieht sich auf' })
              ),
            }),
            node('gruppe:punkt:lv-06:erledigt', 'gruppe', '2 erledigt', {
              gruppe: 'erledigt',
              anzahl: 2,
              kinder: [
                node(`karte:${U(2)}`, 'karte', 'Alt 1', { status: 'fertig' }),
                node(`karte:${U(3)}`, 'karte', 'Alt TW', { status: 'fertig', erledigtTw: true }),
              ],
            }),
          ],
        }),
        node('punkt:lv-07', 'meilenstein', 'Level 7', {
          bezuege: [bz('r1', 'punkt:lv-06', 'Level 6', { richtung: 'ein' })],
        }),
      ],
    }),
    node('bereich:stellen', 'bereich', 'Stellen auf der Karte', {
      kinder: [
        node('punkt:absturz', 'punkt', 'Absturzstellen', {
          kinder: [
            ...stellen,
            node('gruppe:punkt:absturz:behoben', 'gruppe', '54 behoben', { gruppe: 'behoben', anzahl: 54, kinder: [] }),
          ],
        }),
      ],
    }),
  ],
});

async function boot() {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-ziel-ui.js', 'board-baum-ui.js'].map(read).join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = { open: true, view: 'baum', list: { cards: [] }, projekt: 'neon' };
  app._boardProjekt = () => 'neon';
  app._apiJson = vi.fn(async () => tree());
  app._renderBoardTop = () => {};
  app._boardToast = vi.fn();
  app._renderBoard = () => app._boardRenderBaum();
  await app._boardBaumLoad();
  return { app, win, doc: win.document as Document };
}
const rows = (doc: Document) => [...doc.querySelectorAll('.pb-baum-row')] as HTMLElement[];
const row = (doc: Document, key: string) => doc.querySelector(`.pb-baum-row[data-key="${key}"]`) as HTMLElement | null;
const texts = (doc: Document) => rows(doc).map((r) => r.querySelector('.pb-baum-t')!.textContent);

describe('Baum view', () => {
  it('shows the areas open and the rest folded; server text stays text', async () => {
    const { doc } = await boot();
    expect(texts(doc)).toEqual([
      'Level',
      'Level 6: <b>Hafen</b>',
      'Level 7',
      'Stellen auf der Karte',
      'Absturzstellen',
    ]);
    expect(doc.querySelector('.pb-baum-row b')).toBeNull();
    expect(doc.querySelector('.pb-baum-kopf')!.textContent).toContain('9 Punkte · 3 Karten · 5 Stellen · 7 Bezüge');
    expect(row(doc, 'punkt:lv-06')!.textContent).toContain('1 offen · 2 erledigt');
    expect(row(doc, 'bereich:level')!.getAttribute('aria-expanded')).toBe('true');
    expect(row(doc, 'punkt:lv-06')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('C-2 (C3e): a point whose state begins "abgelöst" is dimmed and shows the state as text; it stays a normal, clickable row', async () => {
    const { app, doc } = await boot();
    const tree = (await app._apiJson()) as any;
    tree.wurzeln[0].kinder[1].abgeloest = 'abgelöst durch <b>kap-3</b>';
    app._apiJson = vi.fn(async () => tree);
    app._board.baum = null;
    await app._boardBaumLoad();
    const r = row(doc, 'punkt:lv-07')!;
    expect(r.classList.contains('abgeloest')).toBe(true);
    expect(r.querySelector('.pb-baum-abgeloest')!.textContent).toBe('abgelöst durch <b>kap-3</b>');
    expect(r.querySelector('b')).toBeNull();
    expect(row(doc, 'punkt:lv-06')!.classList.contains('abgeloest')).toBe(false);
    expect(readFileSync(join(__dirname, '..', 'src', 'web', 'public', 'board.css'), 'utf8')).toMatch(
      /\.pb-baum-row\.abgeloest \.pb-baum-t,[^{]*\{[^}]*opacity: 0\.55/
    );
  });

  it('P1b K3: a point whose parent does not count shows "Eltern?" with the reason as text', async () => {
    const { app, doc } = await boot();
    const tree = (await app._apiJson()) as any;
    tree.wurzeln[0].kinder[1].elternKonflikt = 'eltern lv-6-10 liegt im Bereich <b>autos</b>, dieser Punkt in level';
    app._apiJson = vi.fn(async () => tree);
    app._board.baum = null;
    await app._boardBaumLoad();
    const k = row(doc, 'punkt:lv-07')!.querySelector('.pb-baum-konflikt')!;
    expect(k.textContent).toBe('Eltern?');
    expect(k.getAttribute('title')).toBe('eltern lv-6-10 liegt im Bereich <b>autos</b>, dieser Punkt in level');
    expect(row(doc, 'punkt:lv-06')!.querySelector('.pb-baum-konflikt')).toBeNull();
    expect(doc.querySelector('.pb-baum-row b')).toBeNull();
  });

  it('every row carries data-knoten; an unknown kind shows its own name', async () => {
    const { app, doc } = await boot();
    const tree = (await app._apiJson()) as any;
    tree.wurzeln[0].kinder[1].punktArt = 'thema';
    tree.wurzeln[0].kinder[1].artName = 'thema';
    app._apiJson = vi.fn(async () => tree);
    app._board.baum = null;
    await app._boardBaumLoad();
    expect(rows(doc).every((r) => !!r.dataset.knoten)).toBe(true);
    expect(row(doc, 'punkt:lv-07')!.dataset.knoten).toBe('punkt:lv-07');
    expect(row(doc, 'punkt:lv-07')!.dataset.punktArt).toBe('thema');
    expect(row(doc, 'punkt:lv-07')!.querySelector('.pb-baum-art')!.textContent).toBe('thema');
    app._boardBaumToggle('punkt:lv-06');
    expect(doc.querySelector('.pb-baum-row.bezug-zeile')!.getAttribute('data-knoten')).toBe('punkt:lv-06');
    expect(doc.querySelector('[data-knoten="punkt:lv-06"]')).not.toBeNull();
  });

  it('unfolding a milestone shows its ↗ rows, its cards and the folded group with its counter', async () => {
    const { app, doc } = await boot();
    (row(doc, 'punkt:lv-06')!.querySelector('.pb-baum-tg') as HTMLButtonElement).click();
    expect(texts(doc).slice(1, 6)).toEqual([
      'Level 6: <b>Hafen</b>',
      'fährt über: Level 7',
      'Kegel ohne Ringe',
      '2 erledigt',
      'Level 7',
    ]);
    // the group is folded: its two cards are not rows yet
    expect(row(doc, `karte:${U(2)}`)).toBeNull();
    app._boardBaumToggle('gruppe:punkt:lv-06:erledigt');
    expect(row(doc, `karte:${U(3)}`)).not.toBeNull();
  });

  it('a group of more than 3 targets is foldable, shut at first', async () => {
    const { app, doc } = await boot();
    app._boardBaumToggle('punkt:lv-06');
    app._boardBaumToggle(`karte:${U(1)}`);
    const g = rows(doc).find((r) => r.classList.contains('bezug-gruppe'))!;
    expect(g.textContent).toContain('bezieht sich auf · 5');
    expect(
      rows(doc).filter((r) => r.classList.contains('bezug-zeile') && r.textContent!.includes('Stelle')).length
    ).toBe(0);
    g.click();
    expect(rows(doc).filter((r) => r.textContent!.includes('Stelle ')).length).toBe(5);
  });

  it('a click on ↗ jumps: ancestors unfold, the row lights up, the profile changes, Zurück returns', async () => {
    const { app, doc } = await boot();
    app._boardBaumToggle('punkt:lv-06');
    app._boardBaumToggle(`karte:${U(1)}`);
    app._boardBaumSelect(`karte:${U(1)}`, true);
    const g = rows(doc).find((r) => r.classList.contains('bezug-gruppe'))!;
    g.click();
    const zeile = rows(doc).find((r) => r.classList.contains('bezug-zeile') && r.textContent!.includes('Stelle 3'))!;
    expect(row(doc, 'punkt:s3')).toBeNull(); // Absturzstellen is folded: the target has no row yet
    zeile.click();
    expect(row(doc, 'punkt:s3')).not.toBeNull();
    expect(row(doc, 'punkt:s3')!.classList.contains('mark')).toBe(true);
    expect(row(doc, 'punkt:s3')!.classList.contains('sel')).toBe(true);
    expect(doc.querySelector('.pb-baum-pk h2')!.textContent).toBe('Stelle 3');
    const back = doc.querySelector('.pb-baum-zurueck') as HTMLButtonElement;
    expect(back.textContent).toBe('← Kegel ohne Ringe');
    back.click();
    expect(doc.querySelector('.pb-baum-pk h2')!.textContent).toBe('Kegel ohne Ringe');
    expect((doc.querySelector('.pb-baum-zurueck') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Zurück remembers at most 40 jumps', async () => {
    const { app } = await boot();
    for (let i = 0; i < 60; i++) app._boardBaumSpringe(i % 2 ? 'punkt:lv-07' : 'bereich:level');
    expect(app._board.baum.hist.length).toBe(40);
  });

  it('a target outside the tree says so and does not move', async () => {
    const { app } = await boot();
    const before = app._board.baum.sel;
    app._boardBaumSpringe('punkt:gibt-es-nicht');
    expect(app._boardToast).toHaveBeenCalledWith('Dieses Ziel steht nicht im Baum.');
    expect(app._board.baum.sel).toBe(before);
  });

  it('keys: j/k move, → unfolds then enters, ← folds then goes to the parent, Enter selects', async () => {
    const { app, doc } = await boot();
    const key = (k: string) => app._boardBaumKeys({ key: k });
    key('j');
    expect(app._board.baum.sel).toBe('punkt:lv-06');
    key('ArrowRight');
    expect(row(doc, 'punkt:lv-06')!.getAttribute('aria-expanded')).toBe('true');
    key('ArrowRight');
    expect(app._board.baum.focus).toBe('bz:punkt:lv-06:r1:aus');
    key('ArrowLeft');
    expect(app._board.baum.focus).toBe('punkt:lv-06');
    key('ArrowLeft');
    expect(row(doc, 'punkt:lv-06')!.getAttribute('aria-expanded')).toBe('false');
    key('k');
    expect(app._board.baum.sel).toBe('bereich:level');
    key('Enter');
    expect(app._board.baum.panelOffen).toBe(true);
    expect(doc.querySelector('.pb-baum')!.classList.contains('panel-offen')).toBe(true);
    expect(app._boardBaumKeys({ key: 'x' })).toBe(false);
  });

  it("rows are touch sized buttons and the pane lists the selected node's relations", async () => {
    const { app, doc } = await boot();
    app._boardBaumSelect('punkt:lv-06', true);
    const li = doc.querySelectorAll('.pb-baum-bzb');
    expect(li.length).toBe(1);
    expect(li[0].textContent).toContain('↗ fährt über: Level 7');
    expect(li[0].textContent).toContain('Joe · bestätigt');
    expect((doc.querySelector('.pb-baum-zu') as HTMLButtonElement).getAttribute('aria-label')).toBe(
      'Steckbrief schließen'
    );
  });
});
