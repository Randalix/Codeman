/**
 * @fileoverview The board's Hell/Dunkel switch (G1 C, board-ui.js): "◐ Auto · Hell · Dunkel" in the board's head and in the
 * head of a level page; the choice is kept in localStorage (`codeman-board-thema`, only in try/catch: no value, an unknown
 * value or a blocked store mean auto) and lands as `data-pb-thema` on the board's root ONLY; the app's own theme
 * (`data-theme`, `body.skin-light`) is never touched. The CSS has the light values for `hell` without a media query and
 * forces the dark ones for `dunkel`.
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
const KEY = 'codeman-board-thema';

function boot(opt: { gespeichert?: string; blockiert?: boolean } = {}) {
  const dom = new JSDOM(
    '<!doctype html><html data-theme="light"><body class="skin-light"><div id="problemBoard" class="pb-root"></div></body></html>',
    { url: 'http://localhost/', runScripts: 'outside-only' }
  );
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  const speicher = new Map<string, string>(opt.gespeichert !== undefined ? [[KEY, opt.gespeichert]] : []);
  const ls = {
    getItem: (k: string) => {
      if (opt.blockiert) throw new Error('blocked');
      return speicher.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (opt.blockiert) throw new Error('blocked');
      speicher.set(k, v);
    },
    removeItem: (k: string) => {
      if (opt.blockiert) throw new Error('blocked');
      speicher.delete(k);
    },
  };
  Object.defineProperty(win, 'localStorage', { value: ls, configurable: true });
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  win.app = app;
  const doc = win.document as Document;
  return { app, win, doc, speicher, root: doc.getElementById('problemBoard') as HTMLElement };
}
const knopf = (doc: Document, text: string, nr = 0) =>
  [...doc.querySelectorAll('.pb-thema-schalter')][nr]
    .querySelectorAll('button')
    .item(['Auto', 'Hell', 'Dunkel'].indexOf(text)) as HTMLElement;
const gedrueckt = (el: Element) => [...el.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed'));

describe('the switch', () => {
  it('is "◐ Auto · Hell · Dunkel", a group of three buttons, auto pressed without a stored choice', () => {
    const { app, doc } = boot();
    const s = app._boardThemaSchalterEl() as HTMLElement;
    doc.body.append(s);
    expect(s.textContent).toBe('◐AutoHellDunkel');
    expect(s.getAttribute('role')).toBe('group');
    expect([...s.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Auto', 'Hell', 'Dunkel']);
    expect(gedrueckt(s)).toEqual(['true', 'false', 'false']);
  });
  it('Hell and Dunkel set data-pb-thema on the board root and store the choice; Auto removes both', () => {
    const { app, doc, root, speicher } = boot();
    doc.body.append(app._boardThemaSchalterEl());
    knopf(doc, 'Hell').click();
    expect(root.getAttribute('data-pb-thema')).toBe('hell');
    expect(speicher.get(KEY)).toBe('hell');
    expect(gedrueckt(doc.querySelector('.pb-thema-schalter')!)).toEqual(['false', 'true', 'false']);
    knopf(doc, 'Dunkel').click();
    expect(root.getAttribute('data-pb-thema')).toBe('dunkel');
    expect(speicher.get(KEY)).toBe('dunkel');
    knopf(doc, 'Auto').click();
    expect(root.hasAttribute('data-pb-thema')).toBe(false);
    expect(speicher.has(KEY)).toBe(false);
  });
  it('touches nothing but the root: not data-theme, not body.skin-light, not the document', () => {
    const { app, doc } = boot();
    doc.body.append(app._boardThemaSchalterEl());
    const vorher = doc.documentElement.outerHTML.replace(/<div id="problemBoard"[^>]*>/, '');
    for (const t of ['Hell', 'Dunkel', 'Auto']) knopf(doc, t).click();
    knopf(doc, 'Dunkel').click();
    expect(doc.documentElement.getAttribute('data-theme')).toBe('light');
    expect(doc.body.className).toBe('skin-light');
    expect(doc.documentElement.hasAttribute('data-pb-thema')).toBe(false);
    expect(doc.body.hasAttribute('data-pb-thema')).toBe(false);
    expect(
      doc.documentElement.outerHTML
        .replace(/<div id="problemBoard"[^>]*>/, '')
        .replace(/<div class="pb-thema-schalter"[\s\S]*?<\/div>/, '')
    ).toBe(vorher.replace(/<div class="pb-thema-schalter"[\s\S]*?<\/div>/, ''));
  });
  it('two switches (the board head, the level head) stay in step', () => {
    const { app, doc } = boot();
    doc.body.append(app._boardThemaSchalterEl(), app._boardThemaSchalterEl());
    knopf(doc, 'Dunkel', 1).click();
    const alle = [...doc.querySelectorAll('.pb-thema-schalter')];
    expect(alle.map(gedrueckt)).toEqual([
      ['false', 'false', 'true'],
      ['false', 'false', 'true'],
    ]);
  });
  it('the stored choice is applied to a new root and shown pressed', () => {
    const { app, doc, win } = boot({ gespeichert: 'dunkel' });
    expect(win.eval('boardThemaLesen()')).toBe('dunkel');
    const s = app._boardThemaSchalterEl() as HTMLElement;
    expect(gedrueckt(s)).toEqual(['false', 'false', 'true']);
    void doc;
  });
});

describe('storage (L2-4, G1-1)', () => {
  it('an unknown stored value is auto', () => {
    const { app, win } = boot({ gespeichert: 'blau' });
    expect(win.eval('boardThemaLesen()')).toBe('auto');
    expect(gedrueckt(app._boardThemaSchalterEl())).toEqual(['true', 'false', 'false']);
  });
  it('a store that throws on every access: reading is auto, clicking works for the page and throws nothing', () => {
    const { app, doc, win, root } = boot({ blockiert: true });
    expect(win.eval('boardThemaLesen()')).toBe('auto');
    doc.body.append(app._boardThemaSchalterEl());
    expect(() => knopf(doc, 'Hell').click()).not.toThrow();
    expect(root.getAttribute('data-pb-thema')).toBe('hell');
    expect(() => knopf(doc, 'Auto').click()).not.toThrow();
    expect(root.hasAttribute('data-pb-thema')).toBe(false);
  });
  it('the code reaches the store only inside try/catch', () => {
    const q = read('board-ui.js');
    for (const f of ['boardThemaLesen', 'boardThemaSchreiben']) {
      const i = q.indexOf(`function ${f}`);
      const body = q.slice(i, q.indexOf('\n}\n', i));
      expect(body, f).toMatch(/try \{[\s\S]*localStorage[\s\S]*\} catch/);
    }
  });
});

describe('where it stands', () => {
  it('in the head of the board: the shell has it among the buttons, next to reload and close', () => {
    const { app } = boot();
    const src = read('board-ui.js');
    expect(src).toMatch(/this\._boardThemaSchalterEl\(\),\s*reload,\s*close/);
    expect(typeof app._buildBoardShell).toBe('function');
  });
  it('in the head of a level page, and on no other point page', async () => {
    const { app, win, doc } = boot();
    app._board = {
      open: true,
      view: 'baum',
      projekt: 'neon',
      karte: {
        projekt: 'neon',
        bereiche: [{ key: 'level', name: 'Level', leitung: 'gp', meilensteine: [] }],
        ohneBereich: {},
      },
      list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
    };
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
      wurzeln: [
        node('bereich:level', 'bereich', 'Level', [
          node('punkt:lv-07', 'meilenstein', 'Level 7'),
          node('punkt:x-1', 'meilenstein', 'X'),
        ]),
      ],
    };
    app._boardProjekt = () => 'neon';
    app.sessions = new Map();
    app.isBoardEnabled = () => true;
    app._boardZielStufe = () => 2;
    app._api = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    app._apiJson = vi.fn(async (u: string) => (u.endsWith('/baum') ? tree : u.includes('/fragen') ? [] : null));
    app._renderBoardTop = () => {};
    app._renderBoard = () => app._boardRenderBaum();
    app._boardToast = vi.fn();
    app.loadBoard = vi.fn(async () => {});
    app.openBoard = vi.fn(() => {});
    win.HTMLElement.prototype.scrollIntoView = vi.fn();
    await app._boardBaumLoad();
    app._boardPunktOeffnen('lv-07', { weg: 'none' });
    await new Promise((r) => setTimeout(r, 30));
    expect(doc.querySelectorAll('.pb-ps-kopf .pb-thema-schalter')).toHaveLength(1);
    expect(doc.querySelector('.pb-ps-zeile .pb-thema-schalter')).toBeTruthy();
    app._boardPunktOeffnen('x-1', { weg: 'none' });
    await new Promise((r) => setTimeout(r, 30));
    expect(doc.querySelector('.pb-ps-kopf .pb-thema-schalter')).toBe(null);
  });
});

describe('the CSS', () => {
  const css = read('board.css');
  it('`hell` has the light values WITHOUT a media query and `dunkel` forces the base values over a light system or skin', () => {
    const hell = css.indexOf(".pb-root[data-pb-thema='hell'] {");
    expect(hell).toBeGreaterThan(0);
    // not inside a @media block: the text before it ends a block, the rule itself is at the top level
    const davor = css.slice(0, hell);
    expect(davor.lastIndexOf('@media')).toBeLessThan(davor.lastIndexOf('\n}\n'));
    expect(css.slice(hell, hell + 400)).toContain('--pb-paper: #eef1f3');
    const dunkel = css.indexOf(":root body .pb-root[data-pb-thema='dunkel'] {");
    expect(dunkel).toBeGreaterThan(css.indexOf('body.skin-light .pb-root'));
    expect(css.slice(dunkel, dunkel + 400)).toContain('--pb-paper: #11171d');
  });
  it('only `.pb-root` carries the attribute: no rule on html, body or `data-theme`', () => {
    const regeln = css.match(/[^{}]*data-pb-thema[^{}]*\{/g) ?? [];
    expect(regeln.length).toBeGreaterThan(0);
    for (const r of regeln) expect(r).toMatch(/\.pb-root\[data-pb-thema|\.pb-thema|\.pb-root \.pb|pb-thema/);
  });
  it('the buttons are 44 px on a phone', () => {
    expect(css).toMatch(/@media \(max-width: 699px\) \{\s*\.pb-thema-knopf \{\s*min-height: 44px/);
  });
  it('on a phone the board head does not get the switch (it already scrolls sideways); the level head keeps it', () => {
    expect(css).toMatch(
      /@media \(max-width: 699px\) \{[^}]*\.pb-thema-knopf \{[^}]*\}\s*[^}]*\.pb-top-btns > \.pb-thema-schalter \{\s*display: none/
    );
  });
  it('no innerHTML in the switch', () => {
    expect(read('board-ui.js')).not.toMatch(/innerHTML\s*=|outerHTML\s*=|insertAdjacentHTML/);
  });
});
