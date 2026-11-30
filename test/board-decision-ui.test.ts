/**
 * @fileoverview Decisions in the board UI (board-decision-ui.js): one button per option (the
 * recommended one marked), "Anderes …" with own words; answered ones show the answer, no buttons.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const T = '3f2a91c0-1111-4222-8333-444455556666';

function boot(entscheidungen: Record<string, unknown>[], card: Record<string, unknown> = { task: T }) {
  const dom = new JSDOM(`<!doctype html><body><div id="pbEnts" hidden></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${read('board-ui.js')}\n${read('board-media-ui.js')}\n${read('board-decision-ui.js')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app._boardCurrent = () => ({ card, flow: { nodes: [] }, entscheidungen });
  const calls: { url: string; body: unknown }[] = [];
  win.fetch = vi.fn(async (url: string, o: { body: string }) => {
    calls.push({ url, body: JSON.parse(o.body) });
    return { ok: true, json: async () => ({ success: true, data: { posted: { ok: true } } }) };
  });
  app._boardToast = () => {};
  app.loadBoard = async () => {};
  app._boardRenderDecisions();
  return { app, doc: win.document as Document, calls, box: win.document.getElementById('pbEnts') as HTMLElement };
}

const open = {
  id: 'e1e1e1e1-1111-4222-8333-444455556666',
  ts: '2026-11-29T10:00:00Z',
  frage: 'Welche Farbe soll der Himmel nachts haben?',
  optionen: [
    { key: 'a', text: 'Dunkelblau' },
    { key: 'b', text: 'Schwarz mit Sternen' },
  ],
  empfehlung: 'b',
  refs: [],
  autor: { name: 'welt-w2', session: 's' },
  antwort: null,
};

describe('decisions in the board UI', () => {
  it('one button per option, the recommendation marked, an option click answers', async () => {
    const { box, calls } = boot([open]);
    expect(box.hidden).toBe(false);
    expect(box.querySelector('.pb-frage')!.textContent).toBe(open.frage);
    const btns = [...box.querySelectorAll('button')];
    expect(btns.map((b) => b.textContent)).toEqual(['Dunkelblau', 'Schwarz mit Sternen', 'Anderes …']);
    expect(btns[1].classList.contains('primary')).toBe(true);
    btns[1].click();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual([{ url: `/api/board/entscheidung/${open.id}/antwort`, body: { option: 'b' } }]);
  });

  it('"Anderes …" opens a text field (≤ 500) and sends own words', async () => {
    const { box, calls } = boot([open]);
    (box.querySelectorAll('button')[2] as HTMLButtonElement).click();
    const ta = box.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(500);
    ta.value = 'Nur bei Vollmond';
    ([...box.querySelectorAll('button')].find((b) => b.textContent === 'Antwort senden') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[0].body).toEqual({ text: 'Nur bei Vollmond' });
  });

  it('"Anderes …" text survives a re-render', () => {
    const { app, box } = boot([open]);
    (box.querySelectorAll('button')[2] as HTMLButtonElement).click();
    (box.querySelector('textarea') as HTMLTextAreaElement).value = 'Halb';
    app._boardRenderDecisions();
    expect((box.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Halb');
  });

  it('answered: no buttons, the answer shows; none: the box is hidden', () => {
    const { box } = boot([{ ...open, antwort: { option: 'a', text: 'Dunkelblau', ts: '2026-11-29T10:05:00Z' } }]);
    expect(box.querySelectorAll('button')).toHaveLength(0);
    expect(box.querySelector('.pb-ent-a')!.textContent).toMatch(/^Deine Antwort: Dunkelblau · /);
    expect(boot([]).box.hidden).toBe(true);
  });
});

describe('decision context (titel, worum, the answer before)', () => {
  const vorher = {
    ...open,
    id: 'e0e0e0e0-1111-4222-8333-444455556666',
    ts: '2026-11-28T10:00:00Z',
    frage: 'Soll der Himmel nachts dunkler werden?',
    antwort: { option: 'a', text: 'Dunkelblau', ts: '2026-11-28T11:00:00Z', quelle: 'browser-ui' },
  };
  it("heads with the agent's titel, names the card, shows the background and the earlier answer", () => {
    const { box } = boot([vorher, { ...open, titel: 'Nachthimmel', worum: 'Der Himmel ist zu hell.' }], {
      task: T,
      title: 'Himmel nachts',
    });
    const k = box.querySelector('.pb-ent.wait .pb-ent-kontext')!;
    expect(k.querySelector('.pb-ent-titel')!.textContent).toBe('Nachthimmel');
    expect(k.querySelector('.pb-ent-karte')!.textContent).toBe('Karte: Himmel nachts');
    expect(k.querySelector('.pb-ent-worum')!.textContent).toBe('Der Himmel ist zu hell.');
    expect(k.querySelector('.pb-ent-vorher')!.textContent).toBe(
      'Vorher gefragt: Soll der Himmel nachts dunkler werden?Deine Antwort: Dunkelblau'
    );
  });
  it("without titel the card's title (Joe's own first) heads it; no card line, no earlier answer", () => {
    const { box } = boot([open], { task: T, title: 'Himmel nachts', titelJoe: { text: 'Nachthimmel zu hell' } });
    const k = box.querySelector('.pb-ent-kontext')!;
    expect(k.querySelector('.pb-ent-titel')!.textContent).toBe('Nachthimmel zu hell');
    expect(k.querySelector('.pb-ent-karte')).toBeNull();
    expect(k.querySelector('.pb-ent-worum')).toBeNull();
    expect(k.querySelector('.pb-ent-vorher')).toBeNull();
  });
  it("an answer that did not come from Joe's click in the browser is not called his", () => {
    for (const quelle of ['api', undefined]) {
      const { box } = boot([{ ...vorher, antwort: { option: 'a', text: 'Dunkelblau', ts: 't', quelle } }, open]);
      expect(box.querySelector('.pb-ent.wait .pb-ent-vorher')!.textContent).toBe(
        'Vorher gefragt: Soll der Himmel nachts dunkler werden?Antwort (direkter API-Aufruf): Dunkelblau'
      );
    }
  });
  it('an answer in own words shows as written; text is never HTML', () => {
    const { box } = boot([
      { ...vorher, antwort: { text: '<b>lieber grau</b>', ts: '2026-11-28T11:00:00Z', quelle: 'browser-ui' } },
      { ...open, worum: '<img src=x onerror=alert(1)>' },
    ]);
    const k = box.querySelector('.pb-ent.wait .pb-ent-kontext')!;
    expect(k.querySelector('img')).toBeNull();
    expect(k.querySelector('.pb-ent-worum')!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(k.querySelector('.pb-ent-vorher')!.textContent).toContain('Deine Antwort: <b>lieber grau</b>');
  });
});

describe('parts (teile) in the board UI', () => {
  const K = (n: number) => `c${n}c0c0c0-1111-4222-8333-444455556666`;
  const withParts = {
    ...open,
    refs: [1, 2].map((n) => ({
      art: 'datei',
      host: 'albus',
      pfad: `/x/${n}.png`,
      kopie: { id: K(n), mime: 'image/png', size: 8 },
    })),
    teile: [
      { name: 'L6', zustand: 'knapp', bild: K(2), text: 'Die Kurve am Hafen ist eng.' },
      { name: 'L7', zustand: 'geht-nicht' },
    ],
  };
  it('tiles below the overview picture; a tap swaps the picture and shows the sentence, again goes back', () => {
    const { box } = boot([withParts]);
    const big = () => box.querySelector('.pb-teil-big')!;
    const tiles = [...box.querySelectorAll<HTMLButtonElement>('.pb-teil')];
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual(['L6: knapp', 'L7: geht nicht']);
    expect(big().querySelector('img')!.getAttribute('src')).toContain(K(1));
    expect(box.querySelectorAll('.pb-abig')).toHaveLength(0);
    tiles[0].click();
    expect(big().querySelector('img')!.getAttribute('src')).toContain(K(2));
    expect(box.querySelector('.pb-teil-line')!.textContent).toContain('Die Kurve am Hafen ist eng.');
    expect(tiles[0].classList.contains('akt')).toBe(true);
    tiles[1].click();
    expect(big().textContent).toBe('L7: kein Bild');
    tiles[1].click();
    expect(big().querySelector('img')!.getAttribute('src')).toContain(K(1));
    expect((box.querySelector('.pb-teil-line') as HTMLElement).hidden).toBe(true);
  });

  it('other pictures and a video stay reachable after the parts; the picked tile survives a re-render', () => {
    const more = {
      ...withParts,
      refs: [
        ...withParts.refs,
        { art: 'datei', host: 'albus', pfad: '/x/fahrt.mp4', kopie: { id: K(3), mime: 'video/mp4', size: 8 } },
        { art: 'datei', host: 'albus', pfad: '/x/nachher.png', kopie: { id: K(4), mime: 'image/png', size: 8 } },
      ],
      teile: [...withParts.teile, { name: 'L8', zustand: 'ok', bild: K(3) }],
    };
    const { app, box } = boot([more]);
    const tiles = () => [...box.querySelectorAll<HTMLButtonElement>('.pb-teil')];
    expect(tiles().map((t) => t.getAttribute('aria-label'))).toEqual([
      'L6: knapp',
      'L7: geht nicht',
      'L8: ok',
      'Weiteres Bild: nachher.png',
    ]);
    // A part whose file is a video: a play mark on the tile, a video in the big view.
    expect(tiles()[2].querySelector('img')).toBeNull();
    expect(tiles()[2].textContent).toContain('▶ Video');
    tiles()[2].click();
    expect(box.querySelector('.pb-teil-big video')).not.toBeNull();
    tiles()[3].click();
    expect(box.querySelector('.pb-teil-big img')!.getAttribute('src')).toContain(K(4));
    app._boardRenderDecisions();
    expect(box.querySelector('.pb-teil-big img')!.getAttribute('src')).toContain(K(4));
    expect(tiles()[3].classList.contains('akt')).toBe(true);
  });
});
