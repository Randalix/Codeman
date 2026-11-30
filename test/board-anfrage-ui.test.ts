/**
 * @fileoverview The approval request in the board UI: detail pane (what changes, the question,
 * pictures big, technique small, override flag), node marks, and the head hint for old cards.
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const T = '3f2a91c0-1111-4222-8333-444455556666';
const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 9 };

function boot(nodes: Record<string, unknown>[], waitNodeId: string | null, nid: string) {
  const dom = new JSDOM(`<!doctype html><body><div id="pbHead"></div><div id="pbDetail"></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(`class CodemanApp {}\n${read('board-ui.js')}\n${read('board-media-ui.js')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  const card = { task: T, title: 'Kegel-Ringe', titelJoe: null, owner: null };
  app.sessions = new Map();
  app._board = { list: { cards: [card], projekte: [] }, task: T, nid };
  app._boardCurrent = () => ({ card, flow: { nodes, notes: [], waitNodeId } });
  return { app, doc: win.document as Document };
}

const anfrage = {
  id: 'a1',
  station: 'abnahme',
  lane: 0,
  parents: [],
  title: 'Kegel ohne Ringe',
  text: 'Sind die Ringe weg?',
  autor: { name: 'welt-w2', session: 'gone' },
  refs: [{ art: 'datei', host: 'huff', pfad: '/w/l6.png', kopie: KOPIE }],
  state: 'wait',
  anfrage: {
    aenderung: 'Kegel ohne Ringe',
    frage: 'Sind die Ringe weg?',
    technik: 'commit a1b2c3d',
    uebersteuert: ['board-flow.ts'],
  },
};

describe('approval request in the board UI', () => {
  it('detail: labels in plain words, the picture big, technique small, the override flag; no file paths', () => {
    const { app, doc } = boot([anfrage], 'a1', 'a1');
    app._renderBoardDetail();
    const box = doc.getElementById('pbDetail')!;
    expect([...box.querySelectorAll('.pb-alabel')].map((e) => e.textContent)).toEqual([
      'Was ändert sich für dich',
      'Was du tun sollst',
    ]);
    expect(box.querySelector('h3')!.textContent).toBe('Kegel ohne Ringe');
    expect(box.querySelector('.pb-frage')!.textContent).toBe('Sind die Ringe weg?');
    expect((box.querySelector('img.pb-abig-m') as HTMLImageElement).getAttribute('src')).toBe(
      `/api/board/${T}/kopie/${KOPIE.id}`
    );
    expect(box.querySelector('.pb-technik')!.textContent).toBe('Technik: commit a1b2c3d');
    expect(box.textContent).toContain('⚑ Prüfer übersteuert, beanstandet: board-flow.ts');
    expect(box.querySelector('.pb-file')).toBeNull();
    // The card does not answer (K1): no decision buttons, no reason field; "Für dich" does.
    expect(box.textContent).not.toContain('Deine Entscheidung');
    expect(box.querySelector('#pbReason')).toBeNull();
    expect(box.querySelector('.pb-btn.danger')).toBeNull();
  });

  it('old card with evidence but no request: no buttons, a hint in the head', () => {
    const beleg = { id: 'b1', station: 'beleg', lane: 0, parents: [], title: 'E', refs: [] };
    const wait = {
      id: 'offen-0',
      station: 'abnahme',
      lane: 0,
      parents: ['b1'],
      title: 'wartet auf Abnahme-Anfrage des Agenten',
      empty: true,
      wartetAufAnfrage: true,
    };
    const { app, doc } = boot([beleg, wait], null, 'b1');
    app._renderBoardHead();
    const head = doc.getElementById('pbHead')!;
    expect(head.querySelector('#pbHeadApprove')).toBeNull();
    expect(head.textContent).toContain('wartet auf Abnahme-Anfrage des Agenten');
    app._renderBoardDetail();
    expect(doc.getElementById('pbDetail')!.textContent).not.toContain('Deine Entscheidung');
  });
});
