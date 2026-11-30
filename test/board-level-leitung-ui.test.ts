/**
 * @fileoverview The lead in the head of a level page (G1, BK 4cf4c24f): the pill says "Leitung <name>", not the id that
 * board.json holds. One role rule for it and for "Zuständig" (board-ui.js `boardRolleAnzeige`, on `boardRolleTraeger`):
 * an id finds its session by prefix and shows the session's NAME, a name with a suffix or in other case is a hit, two
 * hits are "(mehrdeutig)", no hit with an id shows 8 characters, a name without a session stays as written.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { steckbriefUeberApi } from './board-steckbrief-api.js';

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
  'board-levelkarte-ui.js',
  'board-levelkommentar-ui.js',
  'board-levelzeichnung-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
];
const WELT = '0aa31b5f-1111-4111-8111-111111111111';
const node = (key: string, art: string, name: string, kinder: unknown[] = []) => ({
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
  kinder,
});
const tree = {
  projekt: 'neon',
  name: 'Neon',
  summe: {},
  wurzeln: [node('bereich:level', 'bereich', 'Level', [node('punkt:lv-07', 'meilenstein', 'Level 7')])],
};
const sess = (id: string, name: string, status = 'idle') => ({ id, name, status });

async function seite(leitung: string, sessions: ReturnType<typeof sess>[]) {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  win.HTMLElement.prototype.scrollIntoView = vi.fn();
  const app = Object.create(win.__App.prototype);
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: { projekt: 'neon', bereiche: [{ key: 'level', name: 'Level', leitung, meilensteine: [] }], ohneBereich: {} },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map(sessions.map((s) => [s.id, s]));
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._api = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
  app._apiJson = vi.fn(async (u: string) => (u.endsWith('/baum') ? tree : u.includes('/fragen') ? [] : null));
  steckbriefUeberApi(app);
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app.openBoard = vi.fn(() => {});
  await app._boardBaumLoad();
  app._boardPunktOeffnen('lv-07', { weg: 'none' });
  await new Promise((r) => setTimeout(r, 30));
  return win.document as Document;
}
const pille = (doc: Document) => doc.querySelector('.pb-lv-leitung')?.textContent ?? null;

describe('the lead pill of a level page', () => {
  it('an id in board.json and a running session: the session’s name, never the id', async () => {
    const doc = await seite(WELT, [sess(WELT, 'welt-leitung (Huff)')]);
    expect(pille(doc)).toBe('Leitung welt-leitung (Huff)');
    expect(doc.body.textContent).not.toContain(WELT);
  });
  it('an id prefix in capitals finds it too', async () => {
    expect(pille(await seite('0AA31B5F', [sess(WELT, 'welt-leitung')]))).toBe('Leitung welt-leitung');
  });
  it('a name with a suffix, in another case: a hit, the session’s name is shown', async () => {
    expect(pille(await seite('Welt-Leitung', [sess(WELT, 'welt-leitung (Huff)')]))).toBe('Leitung welt-leitung (Huff)');
  });
  it('two hits: "(mehrdeutig)"', async () => {
    const doc = await seite('0aa31b5f', [sess('0aa31b5f-1', 'a'), sess('0aa31b5f-2', 'b')]);
    expect(pille(doc)).toBe('Leitung 0aa31b5f (mehrdeutig)');
  });
  it('an id with no session: the first 8 characters', async () => {
    const doc = await seite('0aa31b5f-94ec-4d00-8a00-000000000000', []);
    expect(pille(doc)).toBe('Leitung 0aa31b5f');
    expect(doc.querySelector('.pb-lv-leitung')!.textContent).not.toContain('94ec');
  });
  it('a name with no session stays as written (as before)', async () => {
    expect(pille(await seite('gameplay-leitung', []))).toBe('Leitung gameplay-leitung');
  });
  it('a session named after the id does not take an id entry', async () => {
    expect(pille(await seite(WELT, [sess('cccccccc-2', '0aa31b5f')]))).toBe('Leitung 0aa31b5f');
  });
  it('no lead: no pill', async () => {
    expect(pille(await seite('', []))).toBe(null);
  });
  it('the pill is text, never markup', async () => {
    const doc = await seite('<b>x</b>', []);
    expect(doc.querySelector('.pb-lv-leitung b')).toBe(null);
    expect(pille(doc)).toBe('Leitung <b>x</b>');
  });
});

describe('one rule for the pill and for "Zuständig"', () => {
  it('both say the same name for the same entry', async () => {
    for (const [wer, sessions] of [
      [WELT, [sess(WELT, 'welt-leitung (Huff)')]],
      ['0aa31b5f-94ec', []],
      ['gp', []],
    ] as [string, ReturnType<typeof sess>[]][]) {
      const doc = await seite(wer, sessions);
      const pillName = pille(doc)!.replace(/^Leitung /, '');
      // the head of a level page has no "Zuständig" line: ask the same function the line uses
      const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
      const win = dom.window as any;
      win.eval(
        `class CodemanApp {}\n${['board-ui.js', 'board-punkt-verlauf-ui.js'].map(read).join('\n')}\nwindow.__a = boardRolleAnzeige;`
      );
      expect(win.__a(wer, sessions).name).toBe(pillName);
    }
  });
  it('the code has no second copy of the rule', () => {
    expect(read('board-levelseite-ui.js')).not.toMatch(/startsWith\(key\)|0-9a-f-\]\{8/);
    expect(read('board-punkt-verlauf-ui.js')).toContain('boardRolleAnzeige');
    expect(read('board-levelseite-ui.js')).toContain('boardRolleAnzeige');
  });
});
