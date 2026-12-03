/**
 * @fileoverview Paket C-2, the browser (jsdom): the twin of the chapter page, the block "Anweisung an das Kapitel" (a counter with the
 * server's limit and no silent `maxLength`, the draft in memory and `localStorage`, the comment with the anchor `punkt`, the instructions
 * so far with their answers, a failed send keeps the text, the comments of a page without the block stay visible as "Weitere"), running
 * text and its wiki source in the features, the line "Kapitel N – Name" in the head (and "laut Konzept Kapitel X"), a dimmed
 * "abgelöst" point in the tree, and `?m=` going to the map of the page's own level. Text only: no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { seiteOf } from '../src/board/board-seite.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

function boot(url = 'http://localhost/') {
  const dom = new JSDOM('<!doctype html><body></body>', { url, runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-media-ui.js',
      'board-punkt-ui.js',
      'board-levelkommentar-ui.js',
      'board-levelkarte-ui.js',
      'board-seite-ui.js',
      'board-levelkonzept-ui.js',
      'board-punkt-verlauf-ui.js',
      'board-fuerdich-ui.js',
    ]
      .map(pub)
      .join(
        '\n'
      )}\nwindow.__App = CodemanApp; window.__Bau = BOARD_BAUSTEINE; window.__fuer = boardSeiteFuer; window.__KAP = BOARD_SEITE_KAPITEL; window.__STD = BOARD_SEITE_STANDARD; window.__LV = BOARD_SEITE_LEVEL; window.__adrM = boardLkAdresseM; window.__adrFrei = boardLkAdresseFrei;`
  );
  const app = Object.create(win.__App.prototype);
  app.__doc = win.document;
  return { win, app, doc: win.document as Document };
}
const KID = 'c0c0c0c0-1111-4222-8333-444455556666';
const punktK = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  typ: 'kommentar',
  status: 'offen',
  text: `Anweisung ${id}`,
  anker: { teil: 'punkt' },
  at: '2026-12-03T10:00:00Z',
  joe: true,
  autor: { name: 'Joe' },
  ...o,
});
function ctxFor(app: any, d: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  return {
    app,
    d,
    fehler: false,
    gezeigt: { bilder: new Set(), felder: new Set(), querschnitt: false, punkt: false },
    sec: (_cfg: unknown, titel: string) => {
      const s = app.__doc.createElement('section');
      s.append(app.__doc.createElement('h2'));
      s.querySelector('h2').textContent = titel;
      return s;
    },
    ...extra,
  };
}
const daten = (kommentare: unknown[] = []) => ({ projekt: 'neon', key: 'kap-2', kommentare, felder: [] });

describe('a chapter with levels under it gets its own page, not the plain collection overview', () => {
  it('`_boardLevelSammelBau` stands aside for `kap-N`', () => {
    const { app } = boot();
    app._boardLevelSammelKinder = () => [{ id: 'punkt:lv-07', name: 'Level 7' }];
    expect(app._boardLevelSammelBau({ id: 'punkt:kap-2' }, {}, new Set())).toBeNull();
  });
});

describe('the chapter page twin', () => {
  it("BOARD_SEITE_KAPITEL is the server's template `kapitel`, resolved (ids and options)", () => {
    const { win } = boot();
    const server = seiteOf('kapitel', []).seite!;
    const browser = JSON.parse(JSON.stringify(win.__KAP));
    // The server resolves `mehr.inhalt`; the browser names it in the template.
    expect(browser.map((a: { id: string; baustein: string }) => [a.id, a.baustein])).toEqual(
      server.map((a) => [a.id, a.baustein])
    );
    expect(browser.find((a: { baustein: string }) => a.baustein === 'mehr').inhalt).toEqual(
      server.find((a) => a.baustein === 'mehr')!.inhalt
    );
  });
  it("boardSeiteFuer: `kap-N` gets the chapter page before the area's own page; the other rules are as before", () => {
    const { win } = boot();
    const eigene = [
      { id: 'kopf', baustein: 'kopf' },
      { id: 'bilder', baustein: 'bilder' },
    ];
    expect(win.__fuer('kap-3', eigene).map((a: { baustein: string }) => a.baustein)).toEqual(
      win.__KAP.map((a: { baustein: string }) => a.baustein)
    );
    expect(win.__fuer('kap-123', eigene).map((a: { baustein: string }) => a.baustein)).toEqual([
      'kopf',
      'arbeit',
      'bilder',
    ]);
    expect(win.__fuer('lv-11-14', null).map((a: { baustein: string }) => a.baustein)).toContain('jetzt'); // standard
    expect(win.__fuer('lv-07', null).map((a: { baustein: string }) => a.baustein)).toContain('karte'); // level
  });
});

describe('the block "Anweisung an das Kapitel"', () => {
  const bau = (app: any, d: Record<string, unknown> | null, ctx = ctxFor(app, d)) => {
    const sec = app.__Bau?.anweisung?.bau(ctx, { id: 'anweisung', baustein: 'anweisung' }) ?? null;
    return { sec: sec as HTMLElement | null, ctx };
  };
  function mitBlock() {
    const b = boot();
    const bausteine = b.win.__Bau;
    b.app.__Bau = bausteine;
    b.app._board = { steckbrief: { data: daten() } };
    return b;
  }

  it('without data it says "Lädt …" (or that it could not load); with data: a field, the counter, the button', () => {
    const { app } = mitBlock();
    expect(bau(app, null).sec!.textContent).toContain('Lädt …');
    const f = bau(app, null, ctxFor(app, null, { fehler: true }));
    expect(f.sec!.textContent).toContain('nicht geladen');
    const { sec } = bau(app, daten());
    expect(sec!.querySelector('h2')!.textContent).toBe('Anweisung an das Kapitel');
    const ta = sec!.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.maxLength).toBeLessThanOrEqual(0); // no silent maxLength
    expect(sec!.querySelector('.pb-zaehler')!.textContent).toBe('0/500');
    expect((sec!.querySelector('.pb-anw-senden') as HTMLButtonElement).disabled).toBe(true);
    expect(sec!.querySelector('.pb-anw-leer')!.textContent).toBe('Noch keine Anweisung.');
  });
  it('typing enables sending; over 500 the counter says so, the text stays whole and sending is blocked', () => {
    const { app, win } = mitBlock();
    const { sec } = bau(app, daten());
    const ta = sec!.querySelector('textarea') as HTMLTextAreaElement;
    const senden = sec!.querySelector('.pb-anw-senden') as HTMLButtonElement;
    ta.value = 'Mehr Hafen';
    ta.dispatchEvent(new win.Event('input'));
    expect(senden.disabled).toBe(false);
    ta.value = 'x'.repeat(501);
    ta.dispatchEvent(new win.Event('input'));
    expect(senden.disabled).toBe(true);
    expect(sec!.querySelector('.pb-zaehler')!.textContent).toMatch(
      /501\/500 – zu lang: bitte kürzen, es wird nichts abgeschnitten/
    );
    expect(ta.value).toHaveLength(501);
    ta.value = 'x'.repeat(500);
    ta.dispatchEvent(new win.Event('input'));
    expect(senden.disabled).toBe(false);
  });
  it('the draft is kept in `localStorage` and comes back when the block is built again; a send removes it', async () => {
    const { app, win } = mitBlock();
    win.boardPost = vi.fn(async () => ({ ok: true, data: { id: KID } }));
    app._boardKmUndoToast = vi.fn();
    app._boardSteckbriefLoad = vi.fn();
    const { sec } = bau(app, daten());
    const ta = sec!.querySelector('textarea') as HTMLTextAreaElement;
    ta.value = 'Noch nicht fertig geschrieben';
    ta.dispatchEvent(new win.Event('input'));
    win.eval('boardEntwurfFlush()');
    expect(win.localStorage.getItem('codeman.board.entwurf.punkt-kap-2.anweisung')).toContain('Noch nicht fertig');
    // built again (a reload of the page): the text is back
    const again = bau(mitBlock().app, daten());
    void again;
    const neu = bau(app, daten());
    expect((neu.sec!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Noch nicht fertig geschrieben');
    (neu.sec!.querySelector('.pb-anw-senden') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    win.eval('boardEntwurfFlush()');
    expect(win.localStorage.getItem('codeman.board.entwurf.punkt-kap-2.anweisung')).toBeNull();
    expect((neu.sec!.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  });
  it("a send is a comment on the whole point: typ kommentar, anchor `punkt`, to the point's comment route; the profile reloads and the undo toast stands", async () => {
    const { app, win } = mitBlock();
    const post = vi.fn(async () => ({ ok: true, data: { id: KID } }));
    win.boardPost = post;
    app._boardKmUndoToast = vi.fn();
    app._boardSteckbriefLoad = vi.fn();
    const { sec } = bau(app, daten());
    const ta = sec!.querySelector('textarea') as HTMLTextAreaElement;
    ta.value = '  Mehr Hafen bitte  ';
    ta.dispatchEvent(new win.Event('input'));
    (sec!.querySelector('.pb-anw-senden') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe('/api/board/projekt/neon/meilenstein/kap-2/kommentar');
    expect(post.mock.calls[0][1]).toEqual({ text: 'Mehr Hafen bitte', typ: 'kommentar', anker: { teil: 'punkt' } });
    expect(app._boardKmUndoToast).toHaveBeenCalledWith(KID);
    expect(app._boardSteckbriefLoad).toHaveBeenCalled();
  });
  it('a refused send keeps the text and the draft, and says why', async () => {
    const { app, win } = mitBlock();
    win.boardPost = vi.fn(async () => ({ ok: false, error: 'zu viel auf einmal' }));
    app._boardSteckbriefLoad = vi.fn();
    const { sec } = bau(app, daten());
    const ta = sec!.querySelector('textarea') as HTMLTextAreaElement;
    ta.value = 'Behalten';
    ta.dispatchEvent(new win.Event('input'));
    (sec!.querySelector('.pb-anw-senden') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    const fehler = sec!.querySelector('.pb-anw-fehler') as HTMLElement;
    expect(fehler.hidden).toBe(false);
    expect(fehler.textContent).toBe('Nicht gespeichert: zu viel auf einmal');
    expect(ta.value).toBe('Behalten');
    expect((sec!.querySelector('.pb-anw-senden') as HTMLButtonElement).disabled).toBe(false);
    expect(app._boardSteckbriefLoad).not.toHaveBeenCalled();
  });
  it('the instructions so far stand below with their answers; taken-back ones and other anchors are not there', () => {
    const { app } = mitBlock();
    app._boardKmEintrag = (k: { id: string; text: string; antwort?: string }) => {
      const e = app.__doc.createElement('div');
      e.className = 'pb-km-eintrag';
      e.dataset.kid = k.id;
      e.textContent = `${k.text}${k.antwort ? ` | ${k.antwort}` : ''}`;
      return e;
    };
    app._board.steckbrief.data = daten([
      punktK('k1', { antwort: 'Erledigt, Hafen kommt' }),
      punktK('k2', { status: 'zurueckgezogen' }),
      punktK('k3', { anker: { teil: 'merkmal', ref: 'konzept' } }),
      punktK('k4'),
    ]);
    const { sec, ctx } = bau(app, app._board.steckbrief.data);
    expect([...sec!.querySelectorAll('.pb-km-eintrag')].map((e) => (e as HTMLElement).dataset.kid)).toEqual([
      'k1',
      'k4',
    ]);
    expect(sec!.querySelector('.pb-km-eintrag')!.textContent).toContain('Erledigt, Hafen kommt');
    expect(sec!.dataset.zahl).toBe('2');
    expect(ctx.gezeigt.punkt).toBe(true);
  });
  it('a page without the block shows such a comment under "Weitere Kommentare" (it is an orphan there), a page with it does not', () => {
    const { app } = mitBlock();
    app._board.steckbrief.data = daten([punktK('k1')]);
    const d = app._board.steckbrief.data;
    expect(
      app._boardSeiteWaisen({ d, gezeigt: { bilder: new Set(), felder: new Set(), querschnitt: false, punkt: false } })
    ).toHaveLength(1);
    expect(
      app._boardSeiteWaisen({ d, gezeigt: { bilder: new Set(), felder: new Set(), querschnitt: false, punkt: true } })
    ).toHaveLength(0);
  });
  it('server text only as text: no innerHTML in the new code', () => {
    expect(pub('board-seite-ui.js')).not.toMatch(/innerHTML/);
    const { app } = mitBlock();
    app._boardKmEintrag = () => app.__doc.createElement('div');
    const { sec } = bau(app, daten([punktK('k1', { text: '<img src=x onerror=alert(1)>' })]));
    expect(sec!.querySelector('img')).toBeNull();
  });
});

describe('features: running text and the wiki source', () => {
  const mk = (felder: unknown[]) => {
    const b = boot();
    b.app.__Bau = b.win.__Bau;
    b.app._boardKmListe = () => [];
    b.app._boardPunktVeraltetFelder = () => undefined; // the "veraltet?" marks need the tree: not the subject here
    return b;
  };
  const feld = (key: string, wert: string, extra: Record<string, unknown> = {}) => ({
    key,
    label: key === 'konzept' ? 'Konzept' : 'Story',
    aktuell: { wert, ts: '2026-12-03T10:00:00Z', autor: 'gp-w1' },
    verlauf: [{ wert, ts: '2026-12-03T10:00:00Z', autor: 'gp-w1' }],
    ...extra,
  });
  it('a multi-line field keeps its line breaks (pre-wrap, text node), a one-line field has no such class; the source stands small under the field', () => {
    const { app, doc } = mk([]);
    const d = {
      projekt: 'neon',
      key: 'kap-2',
      felder: [
        feld('konzept', 'Zeile eins\nZeile zwei', { mehrzeilig: true, max: 2000 }),
        feld('story', 'Eine Zeile', {
          aktuell: {
            wert: 'Eine Zeile',
            ts: '2026-12-03T10:00:00Z',
            autor: 'gp-w1',
            quelle: 'aus Wiki Kapitel 2#Story',
          },
        }),
      ],
      arbeit: null,
    };
    const ctx = ctxFor(app, d);
    const sec = app.__Bau.merkmale.bau(ctx, { id: 'merkmale', baustein: 'merkmale' }) as HTMLElement;
    doc.body.append(sec);
    const konzept = sec.querySelector('dd[data-feld="konzept"]') as HTMLElement;
    expect(konzept.classList.contains('pb-mehrzeilig')).toBe(true);
    expect(konzept.querySelector('.pb-sb-wert')!.textContent).toBe('Zeile eins\nZeile zwei');
    expect(konzept.querySelector('.pb-sb-quelle')).toBeNull();
    const story = sec.querySelector('dd[data-feld="story"]') as HTMLElement;
    expect(story.classList.contains('pb-mehrzeilig')).toBe(false);
    expect(story.querySelector('.pb-sb-quelle')!.textContent).toBe('aus Wiki Kapitel 2#Story');
    expect(readFileSync(join(__dirname, '..', 'src', 'web', 'public', 'board.css'), 'utf8')).toMatch(
      /\.pb-mehrzeilig \.pb-sb-wert \{[^}]*white-space: pre-wrap/
    );
  });
  it('an empty konzept or story reads "noch nicht beschrieben" (the same line as every field)', () => {
    const { app } = mk([]);
    const d = {
      projekt: 'neon',
      key: 'kap-2',
      felder: [
        { key: 'konzept', label: 'Konzept', mehrzeilig: true, aktuell: null, verlauf: [] },
        { key: 'story', label: 'Story', mehrzeilig: true, aktuell: null, verlauf: [] },
      ],
    };
    const sec = app.__Bau.merkmale.bau(ctxFor(app, d), { id: 'merkmale', baustein: 'merkmale' }) as HTMLElement;
    expect(sec.textContent).toContain('Noch nicht beschrieben: Konzept, Story');
  });
});

describe('the head: "Kapitel N – Name"', () => {
  const zeile = (app: any, n: unknown, hit: unknown) => app._boardKapitelZeileEl(n, hit) as HTMLElement | null;
  const node = { id: 'punkt:lv-07', key: 'punkt:lv-07', name: 'Level 7' };

  it("a point under a chapter shows the line as a link to the chapter's page", () => {
    const { app } = boot();
    app._boardPunktOeffnen = vi.fn();
    const z = zeile(app, node, { parent: { id: 'punkt:kap-2', name: 'Stadtrand' } })!;
    expect(z.querySelector('button')!.textContent).toBe('Kapitel 2 – Stadtrand');
    z.querySelector('button')!.click();
    expect(app._boardPunktOeffnen).toHaveBeenCalledWith('kap-2', { weg: 'push' });
    expect(z.querySelector('.pb-ps-kapitel-konzept')).toBeNull();
  });
  it('another chapter number in the level\'s concept adds the small note "laut Konzept Kapitel X"; the same number adds none', () => {
    const { app } = boot();
    app._board = { steckbrief: { data: {} } };
    app._boardLevelKonzept = () => ({ kapitel: { nr: 3, name: 'Hafen' } });
    const z = zeile(app, node, { parent: { id: 'punkt:kap-2', name: 'Stadtrand' } })!;
    expect(z.querySelector('.pb-ps-kapitel-konzept')!.textContent).toBe(' laut Konzept Kapitel 3');
    app._boardLevelKonzept = () => ({ kapitel: { nr: 2, name: 'Stadtrand' } });
    expect(
      zeile(app, node, { parent: { id: 'punkt:kap-2', name: 'Stadtrand' } })!.querySelector('.pb-ps-kapitel-konzept')
    ).toBeNull();
    app._boardLevelKonzept = () => ({ kapitel: { name: 'ohne Nummer' } });
    expect(
      zeile(app, node, { parent: { id: 'punkt:kap-2', name: 'Stadtrand' } })!.querySelector('.pb-ps-kapitel-konzept')
    ).toBeNull();
  });
  it('another parent (an area, a point that is no chapter) shows nothing; server text as text only', () => {
    const { app } = boot();
    expect(zeile(app, node, { parent: { id: 'bereich:level', name: 'Level' } })).toBeNull();
    expect(zeile(app, node, { parent: { id: 'punkt:lv-6-10', name: 'Level 6–10' } })).toBeNull();
    expect(zeile(app, node, { parent: null })).toBeNull();
    const z = zeile(app, node, { parent: { id: 'punkt:kap-2', name: '<b>x</b>' } })!;
    expect(z.querySelector('b')).toBeNull();
    expect(z.textContent).toContain('<b>x</b>');
  });
});

describe("`?m=` goes to the map of the page's own level", () => {
  it('on the page of lv-07 the map L08 built first does not take it; the map L07 does, once', () => {
    const { win } = boot('http://localhost/?m=300#/p/lv-07');
    expect(win.__adrM('L08')).toBeNull();
    expect(win.__adrM('L07')).toBe(300);
    expect(win.__adrM('L07')).toBeNull(); // once per page opening
  });
  it('a jump into a level page frees it again; a page that is no level (a chapter) with several maps gives it to none of them but the first it is asked by only when no level is known', () => {
    const { win } = boot('http://localhost/?m=120#/p/lv-07');
    expect(win.__adrM('L07')).toBe(120);
    win.__adrFrei();
    expect(win.__adrM('L07')).toBe(120);
    const kap = boot('http://localhost/?m=50#/p/kap-2');
    // no level in the address: the old behaviour (the first map built takes it)
    expect(kap.win.__adrM('L07')).toBe(50);
  });
  it('anything but a plain number is ignored, as before', () => {
    expect(boot('http://localhost/?m=abc#/p/lv-07').win.__adrM('L07')).toBeNull();
    expect(boot('http://localhost/?m=-5#/p/lv-07').win.__adrM('L07')).toBeNull();
  });
  it('opening a page with a metre writes `?m=` for that opening only', () => {
    const { app, win } = boot('http://localhost/#/p/st-1');
    app._boardPunktAdresse('lv-03', 'replace', undefined, 250);
    expect(win.location.search).toBe('?m=250');
    expect(win.location.hash).toBe('#/p/lv-03');
    app._boardPunktAdresse('lv-04', 'replace');
    expect(win.location.search).toBe('');
  });
});
