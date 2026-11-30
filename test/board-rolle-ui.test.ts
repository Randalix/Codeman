/**
 * @fileoverview The role rule of the browser (G0c, board-ui.js `boardRolleTraeger`): one function, the same answers as the
 * server's `matchRolle`/`rolleMehrdeutig` (board-service.ts) for the same cases, used by `_boardZielSession` and by the
 * "Zuständig" line of the point page (`_boardPunktZustaendig`): an id in board.json finds its session by prefix and
 * shows the session's NAME, a name with a suffix or in other case is a hit, two hits are "mehrdeutig", no hit with an id
 * shows 8 characters and the hint.
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { matchRolle, rolleMehrdeutig } from '../src/board/board-service.js';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = ['board-ui.js', 'board-plan-ui.js', 'board-media-ui.js', 'board-ziel-ui.js', 'board-punkt-verlauf-ui.js'];
const WELT = 'e5aa471d-1111-4111-8111-111111111111';
const AUTO = '515274c1-2222-4222-8222-222222222222';
const sess = (id: string, name: string, status = 'idle') => ({ id, name, status });

function boot(sessions: ReturnType<typeof sess>[], leitung: string | null) {
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;\nwindow.__rolle = boardRolleTraeger;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = { karte: { bereiche: [{ key: 'strassen', name: 'Straßen', leitung }] } };
  app.sessions = new Map(sessions.map((s) => [s.id, s]));
  return { app, win, doc: win.document as Document };
}
const bereich = { id: 'bereich:strassen' };
const zeile = (app: any) => app._boardPunktZustaendig(bereich) as HTMLElement;

describe('boardRolleTraeger gives the server’s answers (same cases)', () => {
  const lauf = [
    sess(WELT, 'welt-leitung (Huff)'),
    sess(AUTO, 'fahrzeuge-leitung'),
    sess('99999999-3333-4333-8333-333333333333', 'gp-w1: Level'),
    sess('aaaaaaaa-4444-4444-8444-444444444444', 'Doppelt'),
    sess('bbbbbbbb-5555-4555-8555-555555555555', 'doppelt (Huff)'),
    // a session that names itself after a holder's id must not take the role
    sess('cccccccc-6666-4666-8666-666666666666', 'dddddddd'),
  ];
  const faelle: [string, string][] = [
    ['an id, as written in board.json', 'e5aa471d-1111-4111-8111-111111111111'],
    ['an id prefix', 'e5aa471d'],
    ['an id prefix in capitals', 'E5AA471D'],
    ['an id with no session', 'ffffffff'],
    ['an id that a session is named after', 'dddddddd'],
    ['an exact name', 'fahrzeuge-leitung'],
    ['a name in another case (A-2)', 'Welt-Leitung'],
    ['a name without the suffix', 'welt-leitung'],
    ['a name with the suffix as written', 'welt-leitung (Huff)'],
    ['a name before ": …"', 'gp-w1'],
    ['two candidates', 'doppelt'],
    ['no candidate', 'plattform'],
    ['empty', ''],
    ['blanks', '   '],
  ];
  it.each(faelle)('%s: %j', (_n, wer) => {
    const { win } = boot(lauf, null);
    const t = win.__rolle(wer, lauf) as { id: string }[];
    const server = matchRolle(wer, lauf as never);
    expect(t.length === 1 ? t[0].id : null).toBe(server?.id ?? null);
    expect(t.length > 1).toBe(rolleMehrdeutig(wer, lauf as never));
  });
});

describe('_boardZielSession keeps its behaviour (one function behind it)', () => {
  it('id, name, suffix; ambiguous or none is null; an id-shaped entry without a name shows the short id', () => {
    const { app } = boot(
      [sess(WELT, 'welt-leitung (Huff)'), sess(AUTO, ''), sess('11111111-0', 'x'), sess('11111111-1', 'x')],
      null
    );
    expect(app._boardZielSession('e5aa471d')).toEqual({ id: WELT, name: 'welt-leitung (Huff)' });
    expect(app._boardZielSession('welt-leitung')).toEqual({ id: WELT, name: 'welt-leitung (Huff)' });
    expect(app._boardZielSession('515274c1')).toEqual({ id: AUTO, name: '515274c1' });
    expect(app._boardZielSession('x')).toBe(null);
    expect(app._boardZielSession('11111111')).toBe(null);
    expect(app._boardZielSession('')).toBe(null);
  });
  it('the old code of the rule is gone from board-ziel-ui.js and the line does not carry its own copy', () => {
    expect(read('board-ziel-ui.js')).not.toMatch(/0-9a-f-\]\{8/);
    expect(read('board-punkt-verlauf-ui.js')).not.toMatch(/startsWith\(key\)|indexOf\(' \('\)/);
  });
});

describe('"Zuständig" on the point page', () => {
  it('an id in board.json and a running session: the session’s NAME and its state, jump enabled', () => {
    const { app } = boot([sess(WELT, 'welt-leitung (Huff)', 'busy')], WELT);
    const p = zeile(app);
    expect(p.querySelector('.pb-agent')!.textContent).toBe('welt-leitung (Huff)');
    expect(p.textContent).not.toContain(WELT);
    expect(p.querySelector('.pb-sd')!.className).toContain('busy');
    const go = p.querySelector('.pb-jump button') as HTMLButtonElement;
    expect(go.disabled).toBe(false);
    expect(p.querySelector('.pb-jump-why')).toBe(null);
  });
  it('a name with a suffix, and in another case, is a hit', () => {
    for (const leitung of ['welt-leitung', 'Welt-Leitung']) {
      const { app } = boot([sess(WELT, 'welt-leitung (Huff)')], leitung);
      const p = zeile(app);
      expect(p.querySelector('.pb-agent')!.textContent).toBe('welt-leitung (Huff)');
      expect((p.querySelector('.pb-jump button') as HTMLButtonElement).disabled).toBe(false);
    }
  });
  it('two hits: ambiguous, the jump is off and says why', () => {
    const { app } = boot([sess('e5aa471d-1', 'a'), sess('e5aa471d-2', 'b')], 'e5aa471d');
    const p = zeile(app);
    expect((p.querySelector('.pb-jump button') as HTMLButtonElement).disabled).toBe(true);
    expect(p.querySelector('.pb-jump-why')!.textContent).toMatch(/2 Sessions/);
  });
  it('an id with no session: 8 characters and the old hint', () => {
    const { app } = boot([sess(AUTO, 'fahrzeuge-leitung')], WELT);
    const p = zeile(app);
    expect(p.querySelector('.pb-agent')!.textContent).toBe('e5aa471d');
    expect(p.textContent).not.toContain(WELT);
    expect(p.querySelector('.pb-sd')!.getAttribute('title')).toBe('keine Codeman-Session');
    expect(p.querySelector('.pb-jump-why')!.textContent).toBe('Keine Codeman-Session „e5aa471d“');
    expect((p.querySelector('.pb-jump button') as HTMLButtonElement).disabled).toBe(true);
  });
  it('a name with no session stays as written, with the hint', () => {
    const { app } = boot([], 'welt-leitung');
    const p = zeile(app);
    expect(p.querySelector('.pb-agent')!.textContent).toBe('welt-leitung');
    expect(p.querySelector('.pb-jump-why')!.textContent).toBe('Keine Codeman-Session „welt-leitung“');
  });
  it('a session named after the id does not take an id entry', () => {
    const { app } = boot([sess('cccccccc-6666', 'e5aa471d')], WELT);
    expect(zeile(app).querySelector('.pb-jump-why')!.textContent).toContain('Keine Codeman-Session');
  });
  it('no lead: unchanged', () => {
    const { app } = boot([], null);
    expect(zeile(app).textContent).toBe('Zuständig: keine Leitung eingetragen');
  });
});
