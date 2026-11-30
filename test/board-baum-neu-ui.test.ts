/**
 * @fileoverview "+ Aufgabe hier" and "+ Punkt darunter" in the Baum view (board-baum-neu-ui.js): the
 * existing dialogs filled from the node (bezug[], milestone, lead; eltern, area), the "+" on rows,
 * the profile buttons, keys N and P, and what the dialogs write.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = ['board-ui.js', 'board-plan-ui.js', 'board-ziel-ui.js', 'board-baum-ui.js', 'board-baum-neu-ui.js'];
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
const tree = () => ({
  projekt: 'neon',
  name: 'Neon',
  summe: { punkte: 3, karten: 1, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:verkehr', 'bereich', 'Verkehrsgestaltung', {
      kinder: [
        node('punkt:t1', 'meilenstein', 'Gegenverkehr', {
          kinder: [
            node('punkt:u1', 'unterpunkt', 'Überholzone'),
            node(`karte:${U(1)}`, 'karte', 'Neue Strecken', { status: 'run' }),
            node('gruppe:punkt:t1:erledigt', 'gruppe', '1 erledigt', { gruppe: 'erledigt', anzahl: 1, kinder: [] }),
          ],
        }),
      ],
    }),
  ],
});
const karte = () => ({
  projekt: 'neon',
  bereiche: [
    {
      key: 'verkehr',
      name: 'Verkehrsgestaltung',
      leitung: 'gameplay-leitung',
      abteilungen: ['gameplay'],
      meilensteine: [{ key: 't1', name: 'Gegenverkehr', status: 'offen' }],
    },
    { key: 'level', name: 'Level', abteilungen: ['welt'], meilensteine: [] },
  ],
  ohneBereich: { meilensteine: [], karten: [] },
});

const ok = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });

async function boot() {
  const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(async (url: string) => {
    if (url === '/api/board/entwurf') return ok({ task: U(9) });
    if (url.endsWith('/punkt')) return ok({ punkt: { key: 'neu-punkt', name: 'Neu' } });
    return ok({});
  });
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: karte(),
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: ['gameplay', 'welt'] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map([['s1', { id: 'a1a1a1a1-1111-4222-8333-444455556666', name: 'gameplay-leitung' }]]);
  app._boardZielStufe = () => 2;
  app._apiJson = vi.fn(async (u: string) =>
    u.endsWith('/baum')
      ? tree()
      : u.endsWith('/punkte')
        ? {
            punkte: [
              { key: 't1', name: 'Gegenverkehr', bereich: 'verkehr' },
              { key: 'u1', name: 'Überholzone', bereich: 'verkehr' },
            ],
          }
        : null
  );
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app._boardSetProjekt = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  await app._boardBaumLoad();
  return { app, win, doc: win.document as Document };
}
const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const posts = (win: any) =>
  win.fetch.mock.calls.map((c: any[]) => [
    c[0],
    c[1]?.body && typeof c[1].body === 'string' ? JSON.parse(c[1].body) : null,
  ]);
const byId = (app: any, id: string) => app._board.baum.idx.byKey.get(id).node;

describe('+ Aufgabe hier', () => {
  it('on a milestone: the node is the relation, the milestone is pre-selected, the lead gets it', async () => {
    const { app, doc, win } = await boot();
    expect(app._boardBaumNeuAufgabe(byId(app, 'punkt:t1'))).toBe(true);
    const modal = doc.querySelector('.pb-modal')!;
    expect(modal.querySelector('h2')!.textContent).toBe('+ Aufgabe');
    expect(modal.textContent).toContain('Geht an die Leitung des Bereichs: gameplay-leitung.');
    const bezug = [...modal.querySelectorAll('.pb-bezug input')] as HTMLInputElement[];
    expect(bezug.map((c) => [c.value, c.checked])).toEqual([['punkt:t1', true]]);
    const ms = modal.querySelector('select option:checked') as HTMLOptionElement;
    expect([...modal.querySelectorAll('select')].some((s) => (s as HTMLSelectElement).value === 't1')).toBe(true);
    (modal.querySelector('input.pb-input') as HTMLInputElement).value = 'Slalom prüfen';
    (modal.querySelector('form') as HTMLFormElement).dispatchEvent(new win.Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(posts(win).some(([u]: any) => u.endsWith('/zuweisen'))).toBe(true));
    const p = posts(win);
    expect(p[0][0]).toBe('/api/board/entwurf');
    expect(p.map((x: any) => x[0])).toEqual([
      '/api/board/entwurf',
      `/api/board/${U(9)}/meilenstein`,
      '/api/board/projekt/neon/beziehung',
      `/api/board/${U(9)}/zuweisen`,
    ]);
    // the milestone already made the relation: the box for the same node adds no second one
    expect(p[2][1]).toEqual({ von: `karte:${U(9)}`, art: 'bezieht_sich_auf', nach: 'punkt:t1' });
    expect(ms).toBeTruthy();
  });

  it('the lead is found by its session name with a suffix " (…)" / ": …"; two candidates = nobody', async () => {
    const { app } = await boot();
    const gp = { id: 'a1a1a1a1-1111-4222-8333-444455556666', name: 'gameplay-leitung (Huff)' };
    app.sessions = new Map([
      ['s1', gp],
      ['s2', { id: 'b2b2b2b2-1111-4222-8333-444455556666', name: 'qa-leitung: QA' }],
    ]);
    expect(app._boardZielSession('gameplay-leitung')).toEqual({ id: gp.id, name: gp.name });
    expect(app._boardZielSession('qa-leitung')?.name).toBe('qa-leitung: QA');
    expect(app._boardZielSession('a1a1a1a1')?.id).toBe(gp.id);
    expect(app._boardZielSession('gameplay')).toBeNull();
    app.sessions.set('s9', { id: 'f9f9f9f9-1111-4222-8333-444455556666', name: 'a1a1a1a1 (Huff)' });
    expect(app._boardZielSession('a1a1a1a1')?.id).toBe(gp.id);
    app.sessions.delete('s1');
    expect(app._boardZielSession('a1a1a1a1')).toBeNull();
    app.sessions.set('s1', gp);
    app.sessions.delete('s9');
    app.sessions.set('s3', { id: 'c3c3c3c3-1111-4222-8333-444455556666', name: 'gameplay-leitung: neu' });
    expect(app._boardZielSession('gameplay-leitung')).toBeNull();
  });

  it('on a plain point: a relation to it, no milestone; clearing the box drops the relation', async () => {
    const { app, doc, win } = await boot();
    app._boardBaumNeuAufgabe(byId(app, 'punkt:u1'));
    const modal = doc.querySelector('.pb-modal')!;
    expect([...modal.querySelectorAll('select')].every((s) => (s as HTMLSelectElement).value !== 'u1')).toBe(true);
    (modal.querySelector('input.pb-input') as HTMLInputElement).value = 'Zone prüfen';
    (modal.querySelector('form') as HTMLFormElement).dispatchEvent(new win.Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(posts(win).some(([u]: any) => u.endsWith('/zuweisen'))).toBe(true));
    const rel = posts(win).filter(([u]: any) => u.endsWith('/beziehung'));
    expect(rel.map((x: any) => x[1])).toEqual([{ von: `karte:${U(9)}`, art: 'bezieht_sich_auf', nach: 'punkt:u1' }]);

    const second = await boot();
    second.app._boardBaumNeuAufgabe(byId(second.app, 'punkt:u1'));
    const m2 = second.doc.querySelector('.pb-modal')!;
    (m2.querySelector('.pb-bezug input') as HTMLInputElement).checked = false;
    (m2.querySelector('input.pb-input') as HTMLInputElement).value = 'ohne Bezug';
    (m2.querySelector('form') as HTMLFormElement).dispatchEvent(new second.win.Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(posts(second.win).some(([u]: any) => u.endsWith('/zuweisen'))).toBe(true));
    expect(posts(second.win).some(([u]: any) => u.endsWith('/beziehung'))).toBe(false);
  });

  it('on a card the relation is to the card; a group and a reference copy have none', async () => {
    const { app, doc } = await boot();
    expect(app._boardBaumNeuAufgabe(byId(app, `karte:${U(1)}`))).toBe(true);
    expect((doc.querySelector('.pb-bezug input') as HTMLInputElement).value).toBe(`karte:${U(1)}`);
    expect(app._boardBaumNeuAufgabe(byId(app, 'gruppe:punkt:t1:erledigt'))).toBe(false);
    expect(app._boardBaumNeuAufgabe({ ...byId(app, `karte:${U(1)}`), haupt: false })).toBe(false);
  });

  it('a row has a "+", it opens the dialog and does not select the row; a group row has none', async () => {
    const { app, doc } = await boot();
    app._boardBaumToggle('punkt:t1');
    const row = doc.querySelector('.pb-baum-row[data-key="punkt:u1"]')!;
    const plus = row.querySelector('.pb-baum-plus') as HTMLButtonElement;
    expect(plus.title).toBe('+ Aufgabe hier');
    const sel = app._board.baum.sel;
    plus.click();
    expect(doc.querySelector('.pb-modal h2')!.textContent).toBe('+ Aufgabe');
    expect(app._board.baum.sel).toBe(sel);
    expect(doc.querySelector('.pb-baum-row[data-key="gruppe:punkt:t1:erledigt"] .pb-baum-plus')).toBeNull();
  });

  it('the profile has the buttons: a point both, a card only the task', async () => {
    const { app, doc } = await boot();
    app._boardBaumSelect('punkt:t1', true);
    expect([...doc.querySelectorAll('.pb-baum-neu .pb-btn')].map((b) => b.textContent)).toEqual([
      '+ Aufgabe hier',
      '+ Punkt darunter',
    ]);
    app._boardBaumToggle('punkt:t1');
    app._boardBaumSelect(`karte:${U(1)}`, true);
    expect([...doc.querySelectorAll('.pb-baum-neu .pb-btn')].map((b) => b.textContent)).toEqual(['+ Aufgabe hier']);
  });
});

describe('+ Punkt darunter', () => {
  it('the node is the parent and its area the area; the point is written with eltern, then the tree shows it', async () => {
    const { app, doc, win } = await boot();
    expect(app._boardBaumNeuPunkt(byId(app, 'punkt:t1'))).toBe(true);
    await vi.waitFor(() => expect(app._apiJson).toHaveBeenCalledWith('/api/board/projekt/neon/punkte'));
    await sleep();
    const modal = doc.querySelector('.pb-modal')!;
    expect(modal.querySelector('h2')!.textContent).toBe('+ Punkt');
    expect(modal.textContent).toContain('Gehört zu (Gegenverkehr)');
    const sels = [...modal.querySelectorAll('select')] as HTMLSelectElement[];
    expect(sels.map((s) => s.value)).toEqual(['punkt', 'verkehr', 't1']);
    (modal.querySelector('input.pb-input') as HTMLInputElement).value = 'Neuer Punkt';
    app._apiJson = vi.fn(async (u: string) =>
      u.endsWith('/baum')
        ? {
            ...tree(),
            wurzeln: [
              {
                ...tree().wurzeln[0],
                kinder: [{ ...tree().wurzeln[0].kinder[0], kinder: [node('punkt:neu-punkt', 'unterpunkt', 'Neu')] }],
              },
            ],
          }
        : null
    );
    (modal.querySelector('form') as HTMLFormElement).dispatchEvent(new win.Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(app._board.baum.sel).toBe('punkt:neu-punkt'));
    const p = posts(win).find(([u]: any) => u.endsWith('/punkt'))!;
    expect(p[1]).toMatchObject({ name: 'Neuer Punkt', art: 'unterpunkt', bereich: 'verkehr', eltern: 't1' });
    expect(app._board.baum.offen.has('punkt:t1')).toBe(true);
  });

  it('on an area row the point starts at the top of that area; a card has no "darunter"', async () => {
    const { app, doc, win } = await boot();
    expect(app._boardBaumNeuPunkt(byId(app, `karte:${U(1)}`))).toBe(false);
    app._boardBaumNeuPunkt(byId(app, 'bereich:verkehr'));
    await sleep();
    const sels = [...doc.querySelectorAll('.pb-modal select')] as HTMLSelectElement[];
    expect([sels[1].value, sels[2].value]).toEqual(['verkehr', '']);
    expect(win.fetch).not.toHaveBeenCalled();
  });
});

describe('keys N and P', () => {
  it('act on the selected node; a key with nothing selected does nothing', async () => {
    const { app, doc } = await boot();
    app._boardBaumSelect('punkt:t1', true);
    const ev = { key: 'n', preventDefault: vi.fn() };
    expect(app._boardBaumKeys(ev)).toBe(true);
    expect(ev.preventDefault).toHaveBeenCalled();
    expect(doc.querySelector('.pb-modal h2')!.textContent).toBe('+ Aufgabe');
    app._boardCloseModal();
    expect(app._boardBaumKeys({ key: 'P', preventDefault: vi.fn() })).toBe(true);
    expect(doc.querySelector('.pb-modal h2')!.textContent).toBe('+ Punkt');
    app._boardCloseModal();
    app._board.baum.sel = null;
    expect(app._boardBaumKeys({ key: 'n', preventDefault: vi.fn() })).toBe(false);
  });
});
