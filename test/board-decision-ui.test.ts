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

const tick = () => new Promise((r) => setTimeout(r, 0));
const bestaetigen = (box: HTMLElement) => box.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement;
const knopf = (box: HTMLElement, text: string) =>
  [...box.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

describe('decisions in the board UI', () => {
  it('one button per option, the recommendation marked; a click marks, only "Bestätigen" sends, once', async () => {
    const { box, calls } = boot([open]);
    expect(box.hidden).toBe(false);
    expect(box.querySelector('.pb-frage')!.textContent).toBe(open.frage);
    const opts = [...box.querySelectorAll<HTMLButtonElement>('[data-ent-opt]')];
    expect(opts.map((b) => b.textContent)).toEqual(['Dunkelblau', 'Schwarz mit Sternen', 'Anderes …']);
    expect(opts[1].classList.contains('primary')).toBe(true);
    expect(bestaetigen(box).disabled).toBe(true);
    expect(bestaetigen(box).textContent).toBe('Bestätigen');
    opts[1].click();
    await tick();
    expect(calls).toEqual([]);
    expect(opts[1].classList.contains('selected')).toBe(true);
    expect(opts[1].getAttribute('aria-pressed')).toBe('true');
    expect(bestaetigen(box).disabled).toBe(false);
    expect(bestaetigen(box).textContent).toBe('Bestätigen: Schwarz mit Sternen');
    bestaetigen(box).click();
    bestaetigen(box).click();
    await tick();
    expect(calls).toEqual([{ url: `/api/board/entscheidung/${open.id}/antwort`, body: { option: 'b' } }]);
  });

  it('Enter on a focused option button confirms a mark; without a mark it stays normal', async () => {
    const { box, calls, doc } = boot([open]);
    const Ev = (doc.defaultView as any).KeyboardEvent;
    const opt = () => box.querySelector('[data-ent-opt="b"]') as HTMLButtonElement;
    const leer = new Ev('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    opt().dispatchEvent(leer);
    expect(leer.defaultPrevented).toBe(false);
    opt().click();
    const ev = new Ev('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    opt().dispatchEvent(ev);
    await tick();
    expect(ev.defaultPrevented).toBe(true);
    expect(calls).toEqual([{ url: `/api/board/entscheidung/${open.id}/antwort`, body: { option: 'b' } }]);
  });

  it('the mark can be lifted (same option again), switched, and survives a re-render', () => {
    const { app, box } = boot([open]);
    const opt = (k: string) => box.querySelector(`[data-ent-opt="${k}"]`) as HTMLButtonElement;
    opt('a').click();
    opt('a').click();
    expect(opt('a').classList.contains('selected')).toBe(false);
    expect(bestaetigen(box).disabled).toBe(true);
    opt('a').click();
    opt('b').click();
    expect(opt('a').getAttribute('aria-pressed')).toBe('false');
    expect(opt('b').getAttribute('aria-pressed')).toBe('true');
    app._boardRenderDecisions();
    expect(opt('b').classList.contains('selected')).toBe(true);
    expect(bestaetigen(box).textContent).toBe('Bestätigen: Schwarz mit Sternen');
  });

  it('a failed send keeps the mark and frees the button', async () => {
    const { app, box, doc } = boot([open]);
    (doc.defaultView as any).fetch = vi.fn(async () => ({
      ok: false,
      json: async () => ({ success: false, error: 'x' }),
    }));
    (box.querySelector('[data-ent-opt="a"]') as HTMLButtonElement).click();
    bestaetigen(box).click();
    await tick();
    expect(app._boardEntWahl(open.id)).toEqual({ option: 'a' });
    expect(bestaetigen(box).disabled).toBe(false);
  });

  it('"Anderes …": text in the field is the choice; no "Antwort senden"; ≤ 500', async () => {
    const { box, calls } = boot([open]);
    knopf(box, 'Anderes …').click();
    const ta = box.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(500);
    expect(knopf(box, 'Antwort senden')).toBeUndefined();
    ta.value = 'Nur bei Vollmond';
    ta.dispatchEvent(new (ta.ownerDocument.defaultView as any).Event('input'));
    expect(bestaetigen(box).textContent).toBe('Bestätigen: Anderes');
    expect(knopf(box, 'Anderes …').classList.contains('selected')).toBe(true);
    expect(calls).toEqual([]);
    bestaetigen(box).click();
    await tick();
    expect(calls[0].body).toEqual({ text: 'Nur bei Vollmond' });
  });

  it('"Anderes …" text survives a re-render and is still the choice', () => {
    const { app, box } = boot([open]);
    knopf(box, 'Anderes …').click();
    const ta = box.querySelector('textarea') as HTMLTextAreaElement;
    ta.value = 'Halb';
    ta.dispatchEvent(new (ta.ownerDocument.defaultView as any).Event('input'));
    app._boardRenderDecisions();
    expect((box.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Halb');
    expect(bestaetigen(box).disabled).toBe(false);
  });

  it('answered: no option buttons, the answer shows with "Ändern"; none: the box is hidden', () => {
    const { box } = boot([
      { ...open, antwort: { id: 'x1', option: 'a', text: 'Dunkelblau', ts: '2026-11-29T10:05:00Z', frueher: [] } },
    ]);
    expect(box.querySelectorAll('[data-ent-opt]')).toHaveLength(0);
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Ändern']);
    expect(box.querySelector('.pb-ent-a')!.textContent).toMatch(/^Deine Antwort: Dunkelblau · /);
    expect(boot([]).box.hidden).toBe(true);
  });
});

describe('changing an answer ("Ändern")', () => {
  const ANT = 'a1a1a1a1-1111-4222-8333-444455556666';
  const beantwortet = (extra: Record<string, unknown> = {}, antwort: Record<string, unknown> = {}) => ({
    ...open,
    antwort: { id: ANT, option: 'a', text: 'Dunkelblau', ts: '2026-11-29T10:05:00Z', frueher: [], ...antwort },
    ...extra,
  });

  it('"Ändern" shows the options with "bisher"; the old choice can not be confirmed again; "Abbrechen" leaves all as it was', () => {
    const { box } = boot([beantwortet()]);
    knopf(box, 'Ändern').click();
    expect(box.querySelectorAll('[data-ent-opt]')).toHaveLength(3);
    expect(box.querySelector('[data-ent-opt="a"]')!.textContent).toContain('bisher');
    (box.querySelector('[data-ent-opt="a"]') as HTMLButtonElement).click();
    expect(bestaetigen(box).disabled).toBe(true);
    knopf(box, 'Abbrechen').click();
    expect(box.querySelectorAll('[data-ent-opt]')).toHaveLength(0);
    expect(knopf(box, 'Ändern')).toBeDefined();
  });

  it('confirming sends the new choice with aendert = the valid answer id, once; the toast says change', async () => {
    const { app, box, calls } = boot([beantwortet()]);
    const toasts: string[] = [];
    app._boardToast = (t: string) => toasts.push(t);
    knopf(box, 'Ändern').click();
    (box.querySelector('[data-ent-opt="b"]') as HTMLButtonElement).click();
    expect(calls).toEqual([]);
    bestaetigen(box).click();
    await tick();
    expect(calls).toEqual([{ url: `/api/board/entscheidung/${open.id}/antwort`, body: { option: 'b', aendert: ANT } }]);
    expect(toasts[0]).toMatch(/^Änderung gespeichert/);
  });

  it('shows "(geändert, vorher: …)" once changed', () => {
    const { box } = boot([
      beantwortet(
        {},
        {
          option: 'b',
          text: 'Schwarz mit Sternen',
          frueher: [{ option: 'a', text: 'Dunkelblau', ts: '2026-11-29T10:01:00Z' }],
        }
      ),
    ]);
    expect(box.textContent).toContain('(geändert, vorher: Dunkelblau');
  });

  it('warns above "Bestätigen" when somebody acted after the answer (text only)', () => {
    const g = { station: 'fix', autor: 'welt-w2', ts: '2026-11-29T11:00:00Z', text: '<b>Himmel</b> gefärbt' };
    const { box } = boot([beantwortet({ gehandelt: g })]);
    expect(box.querySelector('.pb-ent-ok .pb-note.warn')).toBeNull();
    knopf(box, 'Ändern').click();
    const w = box.querySelector('.pb-ent-ok .pb-note.warn') as HTMLElement;
    expect(w.textContent).toMatch(/^⚠ welt-w2 hat schon danach gehandelt: fix · /);
    expect(w.textContent).toContain('<b>Himmel</b> gefärbt');
    expect(w.textContent).toContain('Deine Änderung geht auch an die Leitung und die GF.');
    expect(w.querySelector('b')).toBeNull();
    // The warning stands above the button.
    const ok = box.querySelector('.pb-ent-ok')!;
    expect(ok.firstElementChild).toBe(w);
  });

  it('a withdrawn question has no "Ändern"', () => {
    const { box } = boot([{ ...beantwortet(), zurueckgezogen: { grund: 'x', von: 'a', ts: '2026-11-29T10:06:00Z' } }]);
    expect(knopf(box, 'Ändern')).toBeUndefined();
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
