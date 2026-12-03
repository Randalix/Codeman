/**
 * @fileoverview The progress of a card in the browser (F1 + F4, board-stand-ui.js and its hooks in board-ui.js): the block
 * "Stand" (empty fields left out), the chip classes by the server's `alterStufe` (the page calculates nothing but "vor 3 h"),
 * "angehalten" / "wartet" without a chip, "aus Notiz", the list's one line, the card's newest picture or video on top (none = nothing,
 * never in the list), the head of the card and the list row with the module loaded, no innerHTML, contrast of the chips.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = ['board-ui.js', 'board-media-ui.js', 'board-stand-ui.js'];
const T = '3f2a91c0-1111-4111-8111-000000000001';
const K1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const K2 = 'bbbbbbbb-2222-4222-8222-222222222222';

function boot(laden = FILES) {
  const dom = new JSDOM(
    '<!doctype html><body><div id="problemBoard"><div id="pbHead"></div><div id="pbList"></div></div></body>',
    {
      url: 'http://localhost/',
      runScripts: 'outside-only',
    }
  );
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(`class CodemanApp {}\n${laden.map(pub).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app._board = { open: true, task: T, nid: null, list: null, detail: null, karte: null };
  return { app, win, doc: win.document as Document };
}

const H = 3600_000;
const ts = (h: number) => new Date(Date.now() - h * H).toISOString();
const anzeige = (over: Record<string, unknown> = {}) => ({
  stand: { fertig: 'Karte', laeuft: 'Route A', naechstes: 'Test', wartet: 'auf den Ton' },
  notiz: null,
  quelle: 'stand',
  ts: ts(3),
  von: 'welt-w2',
  alterStufe: 'neutral',
  hinweis: null,
  zeile: 'Läuft: Route A',
  ...over,
});
const karte = (over: Record<string, unknown> = {}) => ({
  task: T,
  title: 'Kegel-Ringe',
  abt: 'welt',
  category: 'run',
  dots: ['', '', '', '', '', ''],
  owner: null,
  lastActivity: ts(3),
  joeOk: false,
  standAnzeige: anzeige(),
  bildNeu: null,
  ...over,
});
const texte = (els: ArrayLike<Element>) => [...els].map((e) => e.textContent);

describe('the block "Stand"', () => {
  it('four labelled lines, the chip beside the heading, "von <session>" below', () => {
    const { app } = boot();
    const b = app._boardStandBlockEl(karte()) as HTMLElement;
    expect(b.querySelector('.pb-stand-h')!.textContent).toBe('Stand');
    expect(texte(b.querySelectorAll('.pb-stand-zeilen dt'))).toEqual([
      'Fertig',
      'Läuft gerade',
      'Als Nächstes',
      'Wartet auf',
    ]);
    expect(texte(b.querySelectorAll('.pb-stand-zeilen dd'))).toEqual(['Karte', 'Route A', 'Test', 'auf den Ton']);
    expect(b.querySelector('.pb-stand-chip')!.textContent).toBe('Stand vor 3 h');
    expect(b.querySelector('.pb-stand-von')!.textContent).toBe('von welt-w2');
  });
  it('empty fields are left out', () => {
    const { app } = boot();
    const b = app._boardStandBlockEl(karte({ standAnzeige: anzeige({ stand: { laeuft: 'Route A' } }) })) as HTMLElement;
    expect(texte(b.querySelectorAll('.pb-stand-zeilen dt'))).toEqual(['Läuft gerade']);
    expect(b.querySelectorAll('.pb-stand-zeilen dd')).toHaveLength(1);
  });
  it.each([
    ['neutral', 'Stand vor 3 h', ts(3)],
    ['orange', 'Stand vor 13 h', ts(13)],
    ['rot', 'Stand vor 30 h', ts(30)],
  ])('the chip class follows the server: %s (the page does not calculate it)', (stufe, text, t) => {
    const { app } = boot();
    const chip = (
      app._boardStandBlockEl(karte({ standAnzeige: anzeige({ alterStufe: stufe, ts: t }) })) as HTMLElement
    ).querySelector('.pb-stand-chip')!;
    expect(chip.classList.contains(stufe)).toBe(true);
    expect(chip.textContent).toBe(text);
    // a chip whose age the server calls red stays red whatever the clock says
    const rot = (
      app._boardStandBlockEl(karte({ standAnzeige: anzeige({ alterStufe: 'rot', ts: ts(1) }) })) as HTMLElement
    ).querySelector('.pb-stand-chip')!;
    expect(rot.classList.contains('rot')).toBe(true);
  });
  it('under an hour: "von gerade eben"; days after 48 h', () => {
    const { app } = boot();
    const t = (h: number) =>
      (app._boardStandBlockEl(karte({ standAnzeige: anzeige({ ts: ts(h) }) })) as HTMLElement).querySelector(
        '.pb-stand-chip'
      )!.textContent;
    expect(t(0.2)).toBe('Stand von gerade eben');
    expect(t(72)).toBe('Stand vor 3 Tagen');
  });
  it('"kein Stand" for an active card without a line: an orange chip and a note, no empty lines', () => {
    const { app } = boot();
    const b = app._boardStandBlockEl(
      karte({
        standAnzeige: anzeige({ stand: null, quelle: null, ts: null, von: null, zeile: null, alterStufe: 'kein' }),
      })
    ) as HTMLElement;
    const chip = b.querySelector('.pb-stand-chip')!;
    expect(chip.textContent).toBe('kein Stand');
    expect(chip.classList.contains('orange')).toBe(true);
    expect(b.querySelector('.pb-stand-zeilen')).toBeNull();
    expect(b.textContent).toContain('Noch nichts über den Stand geschrieben');
  });
  it('"angehalten" and "wartet": a neutral note, no chip, never "wartet auf Joe"', () => {
    const { app } = boot();
    for (const h of ['angehalten', 'wartet']) {
      const b = app._boardStandBlockEl(
        karte({ standAnzeige: anzeige({ hinweis: h, alterStufe: null }) })
      ) as HTMLElement;
      expect(b.querySelector('.pb-stand-hinweis')!.textContent).toBe(h);
      expect(b.querySelector('.pb-stand-chip')).toBeNull();
      expect(b.textContent!.toLowerCase()).not.toContain('wartet auf joe');
    }
  });
  it('an old note: the whole sentence, marked "aus Notiz", with its age', () => {
    const { app } = boot();
    const b = app._boardStandBlockEl(
      karte({
        standAnzeige: anzeige({
          stand: null,
          quelle: 'notiz',
          notiz: 'Stand: Level 1 läuft, Route B fehlt',
          ts: ts(5),
        }),
      })
    ) as HTMLElement;
    expect(b.querySelector('.pb-stand-notiz')!.textContent).toBe('aus Notiz');
    expect(b.querySelector('.pb-stand-notiztext')!.textContent).toBe('Stand: Level 1 läuft, Route B fehlt');
    expect(b.querySelector('.pb-stand-chip')!.textContent).toBe('Stand vor 5 h');
    expect(b.querySelector('.pb-stand-zeilen')).toBeNull();
  });
  it('nothing to say (no line, no chip, no note): no block at all; no field at all (an older server): none', () => {
    const { app } = boot();
    const leer = anzeige({ stand: null, quelle: null, ts: null, von: null, zeile: null, alterStufe: null });
    expect(app._boardStandBlockEl(karte({ standAnzeige: leer }))).toBeNull();
    expect(app._boardStandBlockEl(karte({ standAnzeige: undefined }))).toBeNull();
  });
  it('a line of a finished or new card (no chip, no note) still shows its lines', () => {
    const { app } = boot();
    const b = app._boardStandBlockEl(karte({ standAnzeige: anzeige({ alterStufe: null }) })) as HTMLElement;
    expect(b.querySelector('.pb-stand-chip')).toBeNull();
    expect(b.querySelectorAll('.pb-stand-zeilen dd')).toHaveLength(4);
  });
  it('everything is text: markup in a field or a name stays text', () => {
    const { app } = boot();
    const b = app._boardStandBlockEl(
      karte({ standAnzeige: anzeige({ stand: { laeuft: '<img src=x onerror=alert(1)>' }, von: '<b>x</b>' }) })
    ) as HTMLElement;
    expect(b.querySelector('img')).toBeNull();
    expect(b.querySelector('b')).toBeNull();
    expect(b.querySelector('dd')!.textContent).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('the list row', () => {
  it('one line with the chip; the chip class follows the server; no picture', () => {
    const { app } = boot();
    const z = app._boardStandListeEl(
      karte({
        standAnzeige: anzeige({ stand: null, notiz: null, alterStufe: 'orange', ts: ts(14) }),
        bildNeu: { kopie: K1, mime: 'image/png', station: 'beleg', ts: ts(2) },
      })
    ) as HTMLElement;
    expect(z.querySelector('.pb-stand-text')!.textContent).toBe('Läuft: Route A');
    expect(z.querySelector('.pb-stand-chip')!.classList.contains('orange')).toBe(true);
    expect(z.querySelector('img, video')).toBeNull();
  });
  it('the one line is not longer than the server cut it; an old note is marked', () => {
    const { app } = boot();
    const z = app._boardStandListeEl(
      karte({ standAnzeige: anzeige({ stand: null, quelle: 'notiz', notiz: 'Stand: x', zeile: 'Stand: x' }) })
    ) as HTMLElement;
    expect(z.querySelector('.pb-stand-notiz')!.textContent).toBe('aus Notiz');
  });
  it('"kein Stand" alone is a row too; "angehalten" shows without a chip; nothing: null', () => {
    const { app } = boot();
    const kein = app._boardStandListeEl(
      karte({ standAnzeige: anzeige({ stand: null, quelle: null, zeile: null, ts: null, alterStufe: 'kein' }) })
    ) as HTMLElement;
    expect(kein.textContent).toBe('kein Stand');
    const ang = app._boardStandListeEl(
      karte({ standAnzeige: anzeige({ hinweis: 'angehalten', alterStufe: null }) })
    ) as HTMLElement;
    expect(ang.querySelector('.pb-stand-hinweis')!.textContent).toBe('angehalten');
    expect(ang.querySelector('.pb-stand-chip')).toBeNull();
    expect(
      app._boardStandListeEl(
        karte({ standAnzeige: anzeige({ stand: null, quelle: null, zeile: null, ts: null, alterStufe: null }) })
      )
    ).toBeNull();
  });
  it('the cards at a point (board-punkt-ui.js) carry the same line under their meta line', () => {
    const { app, doc } = boot([...FILES, 'board-punkt-ui.js']);
    app._board.list = {
      cards: [
        karte(),
        karte({ task: K1, standAnzeige: anzeige({ alterStufe: 'rot', ts: ts(30), zeile: 'Läuft: Ampeln' }) }),
      ],
    };
    app._boardPunktKarten = () => [
      { id: `karte:${T}`, name: 'Route A', haupt: true },
      { id: `karte:${K1}`, name: 'Ampeln', haupt: true },
    ];
    app._boardPunktSammel = () => [];
    app._boardPunktZeile = () => null;
    const sec = doc.createElement('section');
    expect(app._boardPunkt_karten(sec, { id: 'punkt:ms-1' })).toBe(2);
    const zeilen = [...sec.querySelectorAll('.pb-ps-karte')].map(
      (r) => r.querySelector('.pb-stand-liste')?.textContent
    );
    expect(zeilen).toEqual(['Läuft: Route AStand vor 3 h', 'Läuft: AmpelnStand vor 30 h']);
    expect(sec.querySelectorAll('.pb-stand-chip.rot')).toHaveLength(1);
  });
  it('the real list row (board-ui.js) carries it next to the unchanged category pill', () => {
    const { app, doc } = boot();
    app._board.list = { cards: [karte()], erledigtTw: {}, projekte: [] };
    app._boardVisibleCards = () => app._board.list.cards;
    app._boardRenderZielSeiten = () => false;
    app._boardAgentEl = () => doc.createElement('span');
    app._loadBoardDetail = vi.fn();
    app._renderBoardList();
    const row = doc.querySelector('#pbList .pb-pcard')!;
    expect(row.querySelector('.pb-pill.run')!.textContent).toBe('in Arbeit');
    expect(row.querySelector('.pb-stand-liste .pb-stand-text')!.textContent).toBe('Läuft: Route A');
  });
});

describe('the newest picture of the card (F4)', () => {
  const bild = (over: Record<string, unknown> = {}) => ({
    kopie: K1,
    mime: 'image/png',
    station: 'beleg',
    ts: ts(4),
    ...over,
  });
  it('an image, medium size, the copy of THIS card, the entry and its age below', () => {
    const { app } = boot();
    const f = app._boardKartenBildEl(karte({ bildNeu: bild() })) as HTMLElement;
    const img = f.querySelector('img')!;
    expect(img.getAttribute('src')).toContain(`/api/board/${T}/kopie/${K1}`);
    expect(f.querySelector('figcaption')!.textContent).toBe('aus Beleg, vor 4 h');
  });
  it('a video gets controls; no `bildNeu`: nothing at all (no place holder)', () => {
    const { app } = boot();
    const f = app._boardKartenBildEl(
      karte({ bildNeu: bild({ mime: 'video/mp4', station: 'abnahme' }) })
    ) as HTMLElement;
    const v = f.querySelector('video')! as HTMLVideoElement;
    expect(v.controls).toBe(true);
    expect(f.querySelector('figcaption')!.textContent).toContain('aus Abnahme');
    expect(app._boardKartenBildEl(karte({ bildNeu: null }))).toBeNull();
    expect(app._boardKartenBildEl(karte({ bildNeu: undefined }))).toBeNull();
  });
  it('a click opens the big view like every picture', () => {
    const { app } = boot();
    const open = vi.fn();
    app._boardOpenLightbox = open;
    const f = app._boardKartenBildEl(karte({ bildNeu: bild() })) as HTMLElement;
    (f.querySelector('img') as HTMLElement).click();
    expect(open).toHaveBeenCalledWith(
      [expect.objectContaining({ kind: 'bild', src: expect.stringContaining(`/kopie/${K1}`) })],
      0
    );
  });
  it("the picture of another card never shows: the URL is the card's own", () => {
    const { app } = boot();
    const f = app._boardKartenBildEl(karte({ task: K2, bildNeu: bild({ kopie: K1 }) })) as HTMLElement;
    expect(f.querySelector('img')!.getAttribute('src')).toContain(`/api/board/${K2}/kopie/`);
  });
  it('the head of the card: the picture on top, then "Stand", then the actions', () => {
    const { app, doc } = boot();
    const c = karte({ bildNeu: bild() });
    app._board.detail = { card: c, flow: { nodes: [], notes: [] } };
    app._boardCurrent = () => app._board.detail;
    app._boardWartetKarteEl = () => null;
    app._boardAgentJump = () => doc.createElement('span');
    app._boardAgentEl = () => doc.createElement('span');
    app._renderBoardHead();
    const kinder = [...doc.querySelector('#pbHead')!.children].map((e) => e.className);
    const iBild = kinder.findIndex((k) => k.includes('pb-kartenbild'));
    const iStand = kinder.findIndex((k) => k.includes('pb-stand'));
    const iAkt = kinder.findIndex((k) => k.includes('pb-actions'));
    expect(iBild).toBeGreaterThan(-1);
    expect(iStand).toBeGreaterThan(iBild);
    expect(iAkt).toBeGreaterThan(iStand);
  });
  it('without the module nothing changes (the hooks are optional)', () => {
    const { app, doc } = boot(['board-ui.js', 'board-media-ui.js']);
    const c = karte({ bildNeu: bild() });
    app._board.detail = { card: c, flow: { nodes: [], notes: [] } };
    app._boardCurrent = () => app._board.detail;
    app._boardWartetKarteEl = () => null;
    app._boardAgentJump = () => doc.createElement('span');
    app._boardAgentEl = () => doc.createElement('span');
    app._renderBoardHead();
    expect(doc.querySelector('.pb-stand, .pb-kartenbild')).toBeNull();
  });
});

describe('rules of the module', () => {
  it('no innerHTML or markup call anywhere in it', () => {
    const m = pub('board-stand-ui.js');
    for (const v of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) expect(m, v).not.toContain(v);
  });
  it("colours only from the board's variables", () => {
    const css = pub('board.css');
    const teil = css.slice(css.indexOf('/* ── F1/F4'));
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
    expect(pub('board-stand-ui.js')).not.toMatch(/#[0-9a-f]{6}\b|rgba?\(|style\./i);
  });
  it('the script is loaded after board-ui.js', () => {
    const html = pub('index.html');
    expect(html.indexOf('board-stand-ui.js')).toBeGreaterThan(html.indexOf('board-ui.js'));
  });

  describe('contrast of the chips in both themes (text on its background >= 4.5)', () => {
    const css = pub('board.css');
    const vars = (anfang: string) => {
      const i = css.indexOf(anfang);
      const block = css.slice(i, css.indexOf('}', i));
      return Object.fromEntries([...block.matchAll(/--pb-([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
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
    it.each([
      ['dark', vars('--pb-paper: #11171d')],
      ['light', vars('--pb-paper: #eef1f3')],
    ] as const)('%s', (_n, t) => {
      expect(Object.keys(t).length).toBeGreaterThan(8);
      for (const bg of ['grid', 'warn-soft', 'bad-soft', 'sheet'])
        expect(kontrast(t.ink, t[bg]), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
      // the borders that carry the colour are shapes: 3:1 against the sheet
      for (const rand of ['warn', 'bad'])
        expect(kontrast(t[rand], t.sheet), `${rand} border`).toBeGreaterThanOrEqual(3);
      expect(kontrast(t['ink-2'], t.sheet), 'small labels').toBeGreaterThanOrEqual(4.5);
    });
  });
});
