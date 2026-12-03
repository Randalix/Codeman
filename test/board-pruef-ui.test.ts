/**
 * @fileoverview Check points in the board UI (board-pruef-ui.js, vertrag-pruefpunkte §6/§7): the
 * list in "Für dich" and in the approval dialog, ✓/✕/? per point, approval disabled until every
 * point is ok, the head's "Abnehmen" opening the request instead, text only, origin red at api.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const T = '00000001-1111-4222-8333-444455556666';
const K = 'c0c0c0c0-1111-4222-8333-444455556666';

type Punkt = { id: string; text: string; urteil?: Record<string, unknown> };

const card = {
  task: T,
  title: 'Kegel-Ringe',
  titelJoe: null,
  abt: 'welt',
  projekt: 'neon',
  owner: { name: 'welt-w2', session: null },
  category: 'wait',
  dots: [],
  offeneAnmerkungen: 0,
  entscheidungenOffen: 0,
  vorschau: { kopie: K, mime: 'image/png' },
  wartet: { art: 'abnahme', text: 'Sind die Ringe weg?', ts: '2026-11-29T09:00:00Z', id: 'n1' },
  lastActivity: '2026-11-29T10:00:00Z',
};

const detailMit = (punkte: Punkt[]) => ({
  card,
  flow: {
    waitNodeId: 'n1',
    notes: [],
    nodes: [
      {
        id: 'n1',
        station: 'abnahme',
        state: 'wait',
        title: 'Kegel',
        refs: [{ art: 'datei', host: 'h', pfad: '/x/l6.png', kopie: { id: K, mime: 'image/png', size: 8 } }],
        anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?' },
        pruefpunkte: punkte,
      },
    ],
  },
  kommentare: [],
  entscheidungen: [],
});

const zwei: Punkt[] = [
  { id: 'p1', text: 'Sind die Ringe am Kegel weg?' },
  { id: 'p2', text: '<img src=x onerror="window.__xss=1">' },
];

async function boot(punkte: Punkt[] = zwei) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-pruef-ui.js',
      'board-comment-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const state = { punkte };
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return {
        tw: { state: 'ok', fetchedAt: 0 },
        cards: [card],
        projekte: [{ key: 'neon', name: 'Neon' }],
        standard: 'neon',
      };
    if (url.startsWith('/api/board/projekt/')) return null;
    if (url.includes('/erledigt-tw')) return null;
    return detailMit(state.punkte);
  });
  const posts: { url: string; body: any; headers: Record<string, string> }[] = [];
  win.fetch = vi.fn(async (url: string, o: { body: string; headers: Record<string, string> }) => {
    posts.push({ url, body: JSON.parse(o.body), headers: o.headers });
    return { ok: true, json: async () => ({ success: true, data: { posted: { ok: true } } }) };
  });
  app.openBoard();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 5; i++) await tick();
  const doc = win.document as Document;
  return { app, doc, posts, tick, win, state };
}

describe('check points in the board UI', () => {
  it('"Für dich": the list, text only; approval disabled while a point is not ok', async () => {
    const { doc, win } = await boot();
    const liste = doc.querySelector('.pb-fuer-card .pb-pruef')!;
    expect(liste.querySelector('.pb-pruef-stand')!.textContent).toBe('0 von 2 ok');
    const rows = [...liste.querySelectorAll('.pb-pruef-punkt')];
    expect(rows.map((r) => r.querySelector('.pb-pruef-text')!.textContent)).toEqual([
      'Sind die Ringe am Kegel weg?',
      '<img src=x onerror="window.__xss=1">',
    ]);
    expect(liste.querySelector('img')).toBeNull();
    expect(win.__xss).toBeUndefined();
    const ok = doc.getElementById('pbFuerApprove') as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    expect(ok.textContent).toBe('Abnehmen (noch 2 Punkte nicht ok)');
    // No verdict yet: no button pressed.
    expect(liste.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  });

  it('✓ saves at once with the board marker; ✕ opens the field, its button sends the sentence', async () => {
    const { doc, posts, tick } = await boot();
    const row = (id: string) => doc.querySelector(`.pb-fuer-card .pb-pruef-punkt[data-punkt="${id}"]`)!;
    (row('p1').querySelector('[data-wert="ok"]') as HTMLButtonElement).click();
    for (let i = 0; i < 5; i++) await tick();
    expect(posts[0]).toMatchObject({
      url: `/api/board/${T}/urteil`,
      body: { anfrage: 'n1', punkt: 'p1', wert: 'ok' },
      headers: { 'X-Codeman-Board-Ui': '1' },
    });
    const feld = row('p2').querySelector('.pb-pruef-feld') as HTMLElement;
    expect(feld.hidden).toBe(true);
    (row('p2').querySelector('[data-wert="nachbessern"]') as HTMLButtonElement).click();
    expect(posts).toHaveLength(1);
    expect(feld.hidden).toBe(false);
    const ta = feld.querySelector('textarea') as HTMLTextAreaElement;
    // Kleinpaket A: no silent maxLength any more, a counter with the same limit (200) instead
    expect(ta.maxLength).toBe(-1);
    expect(feld.querySelector('.pb-zaehler')?.textContent).toBe('0/200');
    ta.value = 'links noch ein Ring';
    (feld.querySelector('button') as HTMLButtonElement).click();
    for (let i = 0; i < 5; i++) await tick();
    expect(posts[1].body).toEqual({ anfrage: 'n1', punkt: 'p2', wert: 'nachbessern', text: 'links noch ein Ring' });
  });

  it('the stored verdicts show (aria-pressed), the rework reason comes from them; red origin at api', async () => {
    const { doc } = await boot([
      { id: 'p1', text: 'Ringe weg?', urteil: { wert: 'ok', quelle: 'browser-ui', weg: 'domain' } },
      {
        id: 'p2',
        text: 'Kurve fahrbar?',
        urteil: { wert: 'nachbessern', text: 'zu eng', quelle: 'api', weg: 'lokal' },
      },
    ]);
    const p1 = doc.querySelector('.pb-fuer-card [data-punkt="p1"]')!;
    const p2 = doc.querySelector('.pb-fuer-card [data-punkt="p2"]')!;
    expect(p1.querySelector('[aria-pressed="true"]')!.getAttribute('data-wert')).toBe('ok');
    expect(p1.querySelector('.pb-pruef-wer')!.textContent).toBe('Joe');
    expect(p1.querySelector('.pb-pruef-wer')!.classList.contains('pb-herkunft-rot')).toBe(false);
    expect(p2.querySelector('[aria-pressed="true"]')!.getAttribute('data-wert')).toBe('nachbessern');
    expect(p2.querySelector('.pb-pruef-wer')!.textContent).toBe('über API, nicht Joe');
    expect(p2.querySelector('.pb-pruef-wer')!.classList.contains('pb-herkunft-rot')).toBe(true);
    expect((p2.querySelector('.pb-pruef-feld textarea') as HTMLTextAreaElement).value).toBe('zu eng');
    expect((doc.getElementById('pbFuerApprove') as HTMLButtonElement).textContent).toBe(
      'Abnehmen (noch 1 Punkt nicht ok)'
    );
  });

  it('every point ok: approval works as before', async () => {
    const { doc } = await boot([{ id: 'p1', text: 'Ringe weg?', urteil: { wert: 'ok', quelle: 'browser-ui' } }]);
    const ok = doc.getElementById('pbFuerApprove') as HTMLButtonElement;
    expect(ok.disabled).toBe(false);
    expect(ok.textContent).toBe('Abnehmen');
  });

  it('the head: no Abnehmen/Nachbessern button, one line "wartet auf dich → Für dich"; the dialog lists the points read-only', async () => {
    const { app, doc, posts, tick } = await boot();
    app._board.task = T;
    app._board.detail = (await app._apiJson(`/api/board/${T}`)) as never;
    let h = doc.getElementById('pbHead');
    if (!h) {
      h = doc.createElement('div');
      h.id = 'pbHead';
      doc.body.append(h);
    }
    app._renderBoardHead();
    expect(doc.getElementById('pbHeadApprove')).toBeNull();
    expect([...h.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Nachbessern …');
    const zeile = h.querySelector('.pb-wartet-zeile')!;
    expect(zeile.textContent).toContain('⚑ wartet auf dich: Abnahme');
    (zeile.querySelector('button') as HTMLButtonElement).click();
    for (let i = 0; i < 5; i++) await tick();
    expect(posts).toHaveLength(0);
    expect(app._board.view).toBe('fuer');
    expect(app._board.task).toBe(T);
    // The dialog (the node's detail) carries the same list, read-only even on the open request.
    const box = doc.createElement('div');
    app._boardRenderAnfrage(box, app._board.detail, app._board.detail.flow.nodes[0]);
    expect(box.querySelectorAll('.pb-pruef-punkt')).toHaveLength(2);
    expect([...box.querySelectorAll('button')].every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(box.querySelector('textarea')).toBeNull();
    // "Für dich" keeps the buttons (Joe judges only there).
    app._board.view = 'fuer';
    const fuer = app._boardPruefFuer(app._board.detail, app._board.detail.flow.nodes[0]) as HTMLElement;
    expect((fuer.querySelector('[data-wert="ok"]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a replaced or decided request shows its points read-only', async () => {
    const { app, win } = await boot([
      { id: 'p1', text: 'Ringe weg?', urteil: { wert: 'nachbessern', text: 'zu eng', quelle: 'browser-ui' } },
    ]);
    const d = (await app._apiJson(`/api/board/${T}`)) as any;
    const alt = { ...d.flow.nodes[0], state: 'bad' };
    const el = app._boardPruefFuer({ ...d, flow: { ...d.flow, waitNodeId: null } }, alt) as HTMLElement;
    expect([...el.querySelectorAll('button')].every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    expect(el.querySelector('textarea')).toBeNull();
    expect(el.querySelector('.pb-pruef-satz')!.textContent).toBe('zu eng');
    expect(win.boardPruefGrund(d.flow.nodes[0].pruefpunkte)).toBe('P1 nachbessern: zu eng');
  });

  it('CSS: under 700px the points stack and the buttons are at least 44px', () => {
    const css = read('board.css');
    const m = css.slice(css.indexOf('/* Check points of an approval request'));
    expect(m).toMatch(/@media \(max-width: 699px\) \{\s*\.pb-pruef-punkt \{\s*grid-template-columns: 1fr;/);
    expect(m).toMatch(/\.pb-pruef-btn \{\s*min-height: 44px;/);
  });

  it('BK db786f62: the card text (board bearbeiten --text) on top, as text, in "Für dich" and the head', async () => {
    const { app, doc } = await boot();
    const text = 'Zeile 1\n<b>fett</b>';
    card.karte = { text } as never;
    try {
      app._board.task = T;
      app._board.detail = (await app._apiJson(`/api/board/${T}`)) as never;
      const h =
        doc.getElementById('pbHead') ?? doc.body.appendChild(Object.assign(doc.createElement('div'), { id: 'pbHead' }));
      app._renderBoardHead();
      expect(h.querySelector('.pb-karte-text')!.textContent).toBe(text);
      expect(h.querySelector('b')).toBeNull();
      const el = app._boardFuerCard({ ...card, karte: { text } }) as HTMLElement;
      expect(el.querySelector('.pb-karte-text')!.textContent).toBe(text);
    } finally {
      delete (card as { karte?: unknown }).karte;
    }
  });
});
