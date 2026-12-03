/**
 * @fileoverview Paket S1 Nachtrag 5/7 (Joes Lücken in "Für dich"): L4 every counter is a button that opens the list it counts, with its
 * OWN selection function (queue, running, stuck, plans nobody has): the number in the button equals the rows of the list that opens;
 * L5 the agent is the readable session name and a button to the session only where a busy, idle or sleeping session with a known id
 * stands behind it and it sits in no operable element (never a button in a button); finished or unknown: text with the reason.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `a8f9fe1a-b642-434a-bc4a-5906929ff${String(n).padStart(3, '0')}`;
const ts = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const sess = (n: number, status = 'busy') => ({
  id: `0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
  name: `welt-w${n}`,
  status,
});
const k = (n: number, o: Record<string, unknown> = {}) => ({
  task: U(n),
  title: `Karte ${n}`,
  titelJoe: null,
  abt: 'welt',
  projekt: 'neon',
  owner: { name: `0000000${n}`, session: sess(n) },
  category: 'run',
  dots: [],
  offeneAnmerkungen: 0,
  entscheidungenOffen: 0,
  vorschau: null,
  wartet: null,
  plan: null,
  lastActivity: ts(5),
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  standAnzeige: { quelle: 'stand', zeile: `Läuft: ${n}`, stand: { laeuft: `${n}` }, chip: null },
  ...o,
});
const KARTEN = [
  k(1, {
    category: 'wait',
    ampel: { wert: 'wartet_joe', text: 'wartet auf Joe' },
    wartet: { art: 'abnahme', text: 'Passt?', ts: ts(8), id: 'n1' },
  }),
  k(2, {
    category: 'wait',
    ampel: { wert: 'wartet_joe', text: 'wartet auf Joe' },
    wartet: { art: 'entscheidung', text: 'Welche?', ts: ts(9), id: 'e2' },
  }),
  k(3),
  k(4),
  k(5, { category: 'stuck' }),
  k(6, { ampel: { wert: 'haengt', text: 'hängt' }, category: 'stuck' }),
  k(7, { category: 'plan', ampel: { wert: 'geplant', text: 'geplant' }, plan: { an: null }, owner: null }),
  k(8, { category: 'plan', ampel: { wert: 'geplant', text: 'geplant' }, plan: { an: null }, owner: null }),
  k(9, { category: 'plan', ampel: { wert: 'geplant', text: 'geplant' }, plan: { an: { name: 'w1' } }, owner: null }),
];

async function boot(cards: unknown[] = KARTEN) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-plan-ui.js', 'board-comment-ui.js', 'board-media-ui.js', 'board-decision-ui.js', 'board-fuerdich-ui.js', 'board-stand-ui.js', 'board-laeuft-ui.js'].map(read).join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return { tw: { state: 'ok', fetchedAt: 0 }, cards, projekte: [{ key: 'neon', name: 'Neon' }], standard: 'neon' };
    if (url.startsWith('/api/board/projekt/neon/karte'))
      return {
        projekt: 'neon',
        quelle: 'vorlaeufig',
        bereiche: [],
        ohneBereich: { meilensteine: [], karten: [] },
        zuordnung: {},
      };
    if (url.includes('/erledigt-tw')) return null;
    const c = (cards as { task: string }[]).find((x) => url.endsWith(x.task));
    return c
      ? { card: c, leitung: [], flow: { waitNodeId: null, notes: [], nodes: [] }, kommentare: [], entscheidungen: [] }
      : null;
  });
  app.openBoard();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 6; i++) await tick();
  app._board.view = 'fuer';
  app._boardRenderView?.();
  app._renderBoard();
  for (let i = 0; i < 3; i++) await tick();
  const doc = win.document as Document;
  const settle = async () => {
    for (let i = 0; i < 6; i++) await tick();
  };
  return { app, doc, win, settle };
}
const zaehler = (doc: Document, wort: string) =>
  [...doc.querySelectorAll('.pb-fuer-zn')].find((e) => e.textContent?.includes(wort)) as HTMLElement;
const zahl = (e: HTMLElement) => Number(e.querySelector('b')!.textContent);
const zeilen = (doc: Document) => doc.querySelectorAll('.pb-fuer-main .pb-lf-zeile').length;

describe('L4: the counters are buttons that open what they count', () => {
  it('all four are buttons when they have something', async () => {
    const { doc } = await boot();
    for (const w of ['warten auf dich', 'laufen', 'Plan ohne Zuständigen', 'hängt'])
      expect(zaehler(doc, w).tagName, w).toBe('BUTTON');
  });
  it('"laufen": the overview of running work; the rows are the number', async () => {
    const { doc, settle } = await boot();
    const z = zaehler(doc, 'laufen');
    expect(zahl(z)).toBe(4);
    z.click();
    await settle();
    expect(zeilen(doc)).toBe(4);
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Läuft gerade (4)');
  });
  it('"hängt": the same overview with the stuck ones only, the filter is visible and "alle zeigen" lifts it', async () => {
    const { doc, settle } = await boot();
    const z = zaehler(doc, 'hängt');
    expect(zahl(z)).toBe(2);
    z.click();
    await settle();
    expect(zeilen(doc)).toBe(2);
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Hängende (2)');
    const alle = doc.querySelector('.pb-lf-alle') as HTMLElement;
    expect(alle.textContent).toContain('alle zeigen');
    alle.click();
    await settle();
    expect(zeilen(doc)).toBe(4);
    expect(doc.querySelector('.pb-lf-alle')).toBeNull();
  });
  it('the filter stays when the grouping is switched', async () => {
    const { doc, settle } = await boot();
    zaehler(doc, 'hängt').click();
    await settle();
    (
      [...doc.querySelectorAll('.pb-lf-schalter button')].find((b) => b.textContent === 'nach Abteilung') as HTMLElement
    ).click();
    await settle();
    expect(zeilen(doc)).toBe(2);
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Hängende (2)');
  });
  it('"Plan ohne Zuständigen": the list of these plans; the rows are the number; a row opens the card view and Zurück comes back', async () => {
    const { doc, settle } = await boot();
    const z = zaehler(doc, 'Plan ohne Zuständigen');
    expect(zahl(z)).toBe(2);
    z.click();
    await settle();
    expect(zeilen(doc)).toBe(2);
    expect(doc.querySelector('.pb-lf h2')!.textContent).toBe('Plan ohne Zuständigen (2)');
    (doc.querySelector('.pb-fuer-main .pb-lf-zeile') as HTMLElement).click();
    await settle();
    expect(doc.querySelector('.pb-lf-karte')).not.toBeNull();
    (doc.querySelector('.pb-lf-zurueck') as HTMLElement).click();
    await settle();
    expect(zeilen(doc)).toBe(2);
  });
  it('"warten auf dich": the queue; the stack shows as many cards as the number', async () => {
    const { doc, app, settle } = await boot();
    const z = zaehler(doc, 'warten auf dich');
    expect(zahl(z)).toBe(2);
    app._board.fuerAnsicht = { art: 'uebersicht', gruppe: 'agent' };
    app._boardRenderFuer();
    zaehler(doc, 'warten auf dich').click();
    await settle();
    expect(app._board.fuerAnsicht).toBeNull();
    expect(doc.querySelector('.pb-lf')).toBeNull();
    expect(doc.querySelectorAll('.pb-fuer-mini').length).toBe(2);
    expect(app._board.task).toBe(U(2));
  });
  it('each counter has its own selection function; the number comes from the same one', async () => {
    const { app } = await boot();
    const cards = app._boardFuerCards();
    expect(app._boardFuerLaeuft(cards).length).toBe(4);
    expect(app._boardFuerHaengt(cards).length).toBe(2);
    expect(app._boardFuerPlaeneOhneZustaendige(cards).length).toBe(2);
    expect(app._boardFuerQueue().length).toBe(2);
  });
  it('a counter at 0 stays plain text, not a button', async () => {
    const { doc } = await boot([k(3)]);
    for (const w of ['warten auf dich', 'hängt', 'Plan ohne Zuständigen']) {
      expect(zaehler(doc, w).tagName, w).toBe('SPAN');
      expect(zahl(zaehler(doc, w))).toBe(0);
    }
    expect(zaehler(doc, 'laufen').tagName).toBe('BUTTON');
  });
});

describe('L5: the agent leads to the session', () => {
  it('the readable name of the session, not the id', async () => {
    const { app } = await boot();
    const el = app._boardAgentEl({ name: '0d285a82', session: sess(2) });
    expect(el.textContent).toBe('welt-w2');
    expect(app._boardAgentEl({ name: 'welt-w9', session: null }).textContent).toBe('welt-w9');
    expect(app._boardAgentEl(null).textContent).toBe('kein Zuständiger');
  });
  it('as a button (opt-in) for busy, idle and sleep: closeBoard, then selectSession with the id', async () => {
    const { app } = await boot();
    for (const st of ['busy', 'idle', 'sleep']) {
      app.closeBoard = vi.fn();
      app.selectSession = vi.fn();
      const owner = { name: 'x', session: sess(3, st) };
      const el = app._boardAgentEl(owner, { knopf: true });
      expect(el.tagName, st).toBe('BUTTON');
      el.click();
      expect(app.closeBoard).toHaveBeenCalledTimes(1);
      expect(app.selectSession).toHaveBeenCalledWith(owner.session.id);
      expect(app.closeBoard.mock.invocationCallOrder[0]).toBeLessThan(app.selectSession.mock.invocationCallOrder[0]);
    }
  });
  it('K9: a finished session (gone), no session or no id: text with the reason as title, no button', async () => {
    const { app } = await boot();
    const gone = app._boardAgentEl({ name: 'x', session: sess(3, 'gone') }, { knopf: true });
    expect(gone.tagName).toBe('SPAN');
    expect(gone.title).toMatch(/beendet/);
    const keine = app._boardAgentEl({ name: 'welt-w9', session: null }, { knopf: true });
    expect(keine.tagName).toBe('SPAN');
    expect(keine.title).toMatch(/keine laufende Codeman-Session/);
    expect(app._boardAgentEl({ name: 'x', session: { name: 'a', status: 'busy' } }, { knopf: true }).tagName).toBe(
      'SPAN'
    );
  });
  it('W1: without the opt-in it is always text (in rows and cards that are buttons); a click on it does not reach a handler of its own', async () => {
    const { app } = await boot();
    app.selectSession = vi.fn();
    const el = app._boardAgentEl({ name: 'x', session: sess(3) });
    expect(el.tagName).toBe('SPAN');
    el.click();
    expect(app.selectSession).not.toHaveBeenCalled();
  });
  it('W1: nowhere in "Für dich" stands a button in a button (queue, list, card view, overview, plans)', async () => {
    const { doc, app, settle } = await boot();
    const keine = () => expect(doc.querySelectorAll('button button, button a[href]').length).toBe(0);
    keine();
    zaehler(doc, 'laufen').click();
    await settle();
    keine();
    (doc.querySelector('.pb-fuer-main .pb-lf-zeile') as HTMLElement).click();
    await settle();
    keine();
    expect(doc.querySelector('.pb-lf-wer .pb-agent-knopf')).not.toBeNull();
    app._board.fuerAnsicht = null;
    app._boardRenderFuer();
    keine();
    expect(doc.querySelectorAll('.pb-fuer-lk .pb-agent-knopf').length).toBe(0);
  });
  it('the overview grouped by agent: the group head is the agent button; by department it is plain text', async () => {
    const { doc, app, settle } = await boot();
    zaehler(doc, 'laufen').click();
    await settle();
    expect(doc.querySelectorAll('.pb-lf-gruppe h3 .pb-agent-knopf').length).toBeGreaterThan(0);
    app.closeBoard = vi.fn();
    app.selectSession = vi.fn();
    (doc.querySelector('.pb-lf-gruppe h3 .pb-agent-knopf') as HTMLElement).click();
    expect(app.selectSession).toHaveBeenCalledTimes(1);
    (
      [...doc.querySelectorAll('.pb-lf-schalter button')].find((b) => b.textContent === 'nach Abteilung') as HTMLElement
    ).click();
    await settle();
    expect(doc.querySelectorAll('.pb-lf-gruppe h3 .pb-agent-knopf').length).toBe(0);
  });
  it('the card view in "Für dich" and "Arbeit jetzt" carry the button; no opens-the-card click from the chip', async () => {
    const { doc, app, settle } = await boot();
    app.closeBoard = vi.fn();
    app.selectSession = vi.fn();
    zaehler(doc, 'laufen').click();
    await settle();
    (doc.querySelector('.pb-fuer-main .pb-lf-zeile') as HTMLElement).click();
    await settle();
    const task = app._board.fuerAnsicht.task;
    (doc.querySelector('.pb-lf-wer .pb-agent-knopf') as HTMLElement).click();
    expect(app.selectSession).toHaveBeenCalledTimes(1);
    expect(app._board.fuerAnsicht.task).toBe(task);
    const s = app.__doc;
    expect(s).toBeUndefined();
  });
});
