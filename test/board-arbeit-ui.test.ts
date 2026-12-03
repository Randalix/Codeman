/**
 * @fileoverview The block `arbeit` ("Arbeit jetzt", F2, board-stand-ui.js + the entry in board-seite-ui.js): one row per card (title
 * opens the card, the working light with its word, the one line of the progress and its age), "+ n weitere", "Keine Arbeit am
 * Punkt." for an empty list, no section while the data is missing, the template `level` carries it under `kopf` on both sides,
 * colours only from the board's variables, no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SEITE_VORLAGEN, seiteOf } from '../src/board/board-seite.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const H = 3600_000;
const ts = (h: number) => new Date(Date.now() - h * H).toISOString();

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-punkt-ui.js', 'board-seite-ui.js', 'board-stand-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp; window.__Bau = BOARD_BAUSTEINE; window.__Level = BOARD_SEITE_LEVEL;`
  );
  return { win, app: Object.create(win.__App.prototype), doc: win.document as Document };
}
const row = (over: Record<string, unknown> = {}) => ({
  task: 'a8f9fe1a-b642-434a-bc4a-5906929ffbbb',
  titel: 'Route A',
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  zeile: 'Läuft: Kurven glätten',
  ts: ts(3),
  stufe: 'neutral',
  quelle: 'stand',
  ueber: 'karte:x',
  ...over,
});
const ctxFor = (app: any, arbeit: unknown, extra: Record<string, unknown> = {}) => ({
  app,
  d: arbeit === undefined ? { key: 'lv-07' } : { key: 'lv-07', arbeit },
  sec: (cfg: { id: string; titel?: string }, titel: string) => {
    const s = document.createElement('section');
    s.id = `pbPs-${cfg.id}`;
    const h = document.createElement('h2');
    h.textContent = cfg.titel || titel;
    s.append(h);
    return s;
  },
  ...extra,
});
const bau = (app: any, arbeit: unknown, extra: Record<string, unknown> = {}) => {
  const ctx = ctxFor(app, arbeit, extra);
  // the section helper needs the page's document
  ctx.sec = (cfg: { id: string }, titel: string) => {
    const s = app.__doc.createElement('section');
    s.id = `pbPs-${cfg.id}`;
    const h = app.__doc.createElement('h2');
    h.textContent = titel;
    s.append(h);
    return s;
  };
  return app._boardArbeitBau(ctx, { id: 'arbeit', baustein: 'arbeit' }) as HTMLElement | null;
};
const mitDoc = () => {
  const b = boot();
  (b.app as any).__doc = b.doc;
  return b;
};

describe('the block "Arbeit jetzt"', () => {
  it('one row per card: the title, the light with its word, the one line and its age', () => {
    const { app } = mitDoc();
    const s = bau(app, {
      karten: [
        row(),
        row({
          task: 'b'.repeat(8) + '-2222-4222-8222-222222222222',
          titel: 'Ampeln',
          ampel: { wert: 'wartet_joe', text: 'wartet auf Joe' },
          zeile: null,
          ts: ts(30),
          quelle: null,
        }),
      ],
      weitere: 0,
    })!;
    expect(s.querySelector('h2')!.textContent).toBe('Arbeit jetzt');
    const zeilen = [...s.querySelectorAll('.pb-arbeit-zeile')];
    expect(zeilen).toHaveLength(2);
    expect(zeilen[0].querySelector('.pb-arbeit-titel')!.textContent).toBe('Route A');
    expect(zeilen[0].querySelector('.pb-ampel')!.textContent).toBe('in Arbeit');
    expect(zeilen[0].querySelector('.pb-arbeit-stand')!.textContent).toBe('Läuft: Kurven glätten · Stand vor 3 h');
    expect(zeilen[1].querySelector('.pb-ampel')!.textContent).toBe('wartet auf Joe');
    expect(zeilen[1].querySelector('.pb-ampel')!.classList.contains('wait')).toBe(true);
    expect(zeilen[1].querySelector('.pb-arbeit-stand')!.textContent).toBe('Letzte Änderung vor 30 h');
    expect(s.dataset.zahl).toBe('2');
  });
  it('every light has its word and a class; the word is always there', () => {
    const { app } = mitDoc();
    const werte = [
      ['wartet_joe', 'wartet auf Joe'],
      ['abgenommen', 'abgenommen'],
      ['geparkt', 'geparkt'],
      ['fertig', 'fertig'],
      ['wartet', 'wartet'],
      ['in_arbeit', 'in Arbeit'],
      ['geplant', 'geplant'],
      ['haengt', 'hängt'],
    ];
    const s = bau(app, {
      karten: werte.map(([wert, text], i) =>
        row({ task: `0000000${i}-1111-4111-8111-111111111111`, ampel: { wert, text } })
      ),
      weitere: 0,
    })!;
    const pillen = [...s.querySelectorAll('.pb-ampel')];
    expect(pillen.map((p) => p.textContent)).toEqual(werte.map(([, t]) => t));
    expect(pillen.map((p) => (p as HTMLElement).dataset.ampel)).toEqual(werte.map(([w]) => w));
    expect(pillen.every((p) => p.textContent!.length > 0)).toBe(true);
  });
  it('the title opens the card', () => {
    const { app } = mitDoc();
    app._boardPunktZurKarte = vi.fn();
    const s = bau(app, { karten: [row()], weitere: 0 })!;
    (s.querySelector('.pb-arbeit-titel') as HTMLElement).click();
    expect(app._boardPunktZurKarte).toHaveBeenCalledWith('a8f9fe1a-b642-434a-bc4a-5906929ffbbb');
  });
  it('"+ n weitere" says what was left out and leads to the point\'s card list', () => {
    const { app } = mitDoc();
    app._boardPunktSpringe = vi.fn();
    const s = bau(app, { karten: [row()], weitere: 3 })!;
    const l = s.querySelector('.pb-arbeit-weitere button') as HTMLElement;
    expect(l.textContent).toBe('+ 3 weitere');
    l.click();
    expect(app._boardPunktSpringe).toHaveBeenCalledWith('karten');
    expect(s.dataset.zahl).toBe('4');
    expect(bau(app, { karten: [row()], weitere: 0 })!.querySelector('.pb-arbeit-weitere')).toBeNull();
  });
  it('an empty list: "Keine Arbeit am Punkt."; no data at all: no section', () => {
    const { app } = mitDoc();
    expect(bau(app, { karten: [], weitere: 0 })!.querySelector('.pb-arbeit-leer')!.textContent).toBe(
      'Keine Arbeit am Punkt.'
    );
    expect(bau(app, undefined)).toBeNull();
  });
  it('an old note is marked; a card without a line shows its last change', () => {
    const { app } = mitDoc();
    const s = bau(app, { karten: [row({ zeile: 'Stand: Hafenmauer steht', quelle: 'notiz' })], weitere: 0 })!;
    expect(s.querySelector('.pb-stand-notiz')!.textContent).toBe('aus Notiz');
  });
  it('a title or line with markup stays text', () => {
    const { app } = mitDoc();
    const s = bau(app, { karten: [row({ titel: '<img src=x onerror=alert(1)>', zeile: '<b>x</b>' })], weitere: 0 })!;
    expect(s.querySelector('img')).toBeNull();
    expect(s.querySelector('b')).toBeNull();
    expect(s.querySelector('.pb-arbeit-titel')!.textContent).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('the block in the page builder and in the template `level`', () => {
  it('the registry has the block and hands over to the module (null without it)', () => {
    const { win, app } = mitDoc();
    const eintrag = win.__Bau.arbeit;
    expect(eintrag.titel).toBe('Arbeit jetzt');
    const ctx = ctxFor(app, { karten: [], weitere: 0 });
    ctx.sec = (cfg: { id: string }, titel: string) => {
      const s = win.document.createElement('section');
      s.append(titel);
      return s;
    };
    expect(eintrag.bau(ctx, { id: 'arbeit', baustein: 'arbeit' })).not.toBeNull();
    expect(eintrag.bau({ app: {}, d: null }, {})).toBeNull();
  });
  it('the template `level` stands under `kopf` on both sides', () => {
    const { win } = mitDoc();
    const browser = (win.__Level as { baustein: string }[]).map((a) => a.baustein);
    const server = seiteOf(SEITE_VORLAGEN.level, []).seite!.map((a) => a.baustein as string);
    expect(browser).toEqual(server);
    expect(server.slice(0, 2)).toEqual(['kopf', 'arbeit']);
  });
  it('D1: the standard page carries it too, right under `kopf` and before `jetzt`', () => {
    const b = seiteOf('standard', []).seite!.map((a) => a.baustein as string);
    expect(b.slice(0, 3)).toEqual(['kopf', 'arbeit', 'jetzt']);
  });
});

describe('rules', () => {
  it("no innerHTML; colours of the working light only from the board's variables", () => {
    expect(pub('board-stand-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML/);
    const css = pub('board.css');
    const teil = css.slice(css.indexOf('/* ── F2 (Paket C-1)'));
    expect(teil.length).toBeGreaterThan(100);
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
  it('the text of the light stays the ink colour (contrast on its soft background, both themes)', () => {
    const css = pub('board.css');
    const vars = (anfang: string) => {
      const i = css.indexOf(anfang);
      return Object.fromEntries(
        [...css.slice(i, css.indexOf('}', i)).matchAll(/--pb-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [
          m[1],
          m[2],
        ])
      );
    };
    const lum = (h: string) => {
      const [r, g, b] = [1, 3, 5]
        .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const kontrast = (a: string, b: string) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x + 0.05) / (y + 0.05);
    };
    for (const t of [vars('--pb-paper: #11171d'), vars('--pb-paper: #eef1f3')])
      for (const bg of ['grid', 'accent-soft', 'sheet', 'ok-soft', 'warn-soft'])
        expect(kontrast(t.ink, t[bg]), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });
});
