/**
 * @fileoverview "Für dich", the board's start view (board-fuerdich-ui.js): one big card with the
 * question, the stack of waiting cards, what runs, the project line; keys j/k, a+Enter, n, 1–9, m.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const K = 'c0c0c0c0-1111-4222-8333-444455556666';

const card = (n: number, extra: Record<string, unknown> = {}) => ({
  task: U(n),
  title: `Karte ${n}`,
  titelJoe: null,
  abt: 'welt',
  projekt: 'neon',
  owner: { name: `w${n}`, session: null },
  category: 'run',
  dots: [],
  offeneAnmerkungen: 0,
  entscheidungenOffen: 0,
  vorschau: null,
  wartet: null,
  lastActivity: '2026-11-29T10:00:00Z',
  ...extra,
});

const cards = [
  card(1, {
    category: 'wait',
    vorschau: { kopie: K, mime: 'image/png' },
    wartet: { art: 'abnahme', text: 'Sind die Ringe weg?', ts: '2026-11-29T09:00:00Z', id: 'n1' },
  }),
  card(2, {
    category: 'wait',
    wartet: { art: 'entscheidung', text: 'Welche Farbe?', ts: '2026-11-29T09:30:00Z', id: 'e2' },
    entscheidungenOffen: 1,
  }),
  card(3, { title: 'Leitplanken', vorschau: { kopie: K, mime: 'image/png' } }),
  card(4, { category: 'plan', plan: { an: null } }),
];

const detail = (task: string) =>
  task === U(1)
    ? {
        card: cards[0],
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
            },
          ],
        },
        kommentare: [],
        entscheidungen: [],
      }
    : {
        card: cards[1],
        flow: { waitNodeId: null, notes: [], nodes: [] },
        kommentare: [],
        entscheidungen: [
          {
            id: 'e2',
            frage: 'Welche Farbe?',
            optionen: [
              { key: 'a', text: 'Blau' },
              { key: 'b', text: 'Schwarz' },
            ],
            empfehlung: 'b',
            refs: [],
            antwort: null,
          },
        ],
      };

const karte = {
  projekt: 'neon',
  quelle: 'vorlaeufig',
  bereiche: [
    {
      key: 'welt',
      name: 'Welt',
      kurz: 'Welt',
      farbe: '#4ade80',
      bautAuf: [{ nach: 'release' }],
      meilensteine: [{ key: 'sicher', name: 'Karte sicher' }],
    },
    { key: 'release', name: 'Release', kurz: 'Release', farbe: '#bc8cff', bautAuf: [], meilensteine: [] },
  ],
  ohneBereich: { meilensteine: [], karten: [] },
  zuordnung: { [U(1)]: { meilenstein: 'sicher', bereich: 'welt', herkunft: 'board' } },
};

async function boot() {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-comment-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return { tw: { state: 'ok', fetchedAt: 0 }, cards, projekte: [{ key: 'neon', name: 'Neon' }], standard: 'neon' };
    if (url.startsWith('/api/board/projekt/neon/karte')) return karte;
    return detail(decodeURIComponent(url.split('/').pop()!));
  });
  const posts: { url: string; body: unknown }[] = [];
  const fail = { on: false };
  win.fetch = vi.fn(async (url: string, o: { body: string }) => {
    posts.push({ url, body: JSON.parse(o.body) });
    if (fail.on) return { ok: false, json: async () => ({ success: false, error: 'newer approval request arrived' }) };
    return { ok: true, json: async () => ({ success: true, data: { posted: { ok: true } } }) };
  });
  app.openBoard();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 5; i++) await tick();
  const doc = win.document as Document;
  const key = async (k: string) => {
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
    for (let i = 0; i < 5; i++) await tick();
  };
  return { app, doc, posts, key, tick, win, fail };
}

describe('"Für dich" start view', () => {
  it('opens on the oldest waiting card: picture, question, project line; stack and running cards beside', async () => {
    const { doc } = await boot();
    expect((doc.getElementById('pbFuer') as HTMLElement).hidden).toBe(false);
    expect((doc.getElementById('pbApp') as HTMLElement).hidden).toBe(true);
    const c = doc.querySelector('.pb-fuer-card')!;
    expect(c.querySelector('h2')!.textContent).toBe('Karte 1');
    expect(c.querySelector('.pb-fuer-frage')!.textContent).toContain('Sind die Ringe weg?');
    expect(c.querySelector('img.pb-fuer-big')!.getAttribute('src')).toContain(K);
    expect([...doc.querySelectorAll('.pb-fuer-zn')].map((z) => z.textContent)).toEqual([
      '2warten auf dich',
      '1laufen',
      '1Plan ohne Zuständigen',
      '0hängt',
    ]);
    expect([...doc.querySelectorAll('.pb-fuer-mini b')].map((b) => b.textContent)).toEqual(['Karte 1', 'Karte 2']);
    expect([...doc.querySelectorAll('.pb-fuer-lk-t')].map((b) => b.textContent)).toEqual(['Leitplanken']);
    const pfad = doc.getElementById('pbFuerPfad')!.textContent!;
    expect(pfad).toContain('Welt');
    expect(pfad).toContain('◆ Karte sicher');
    expect(pfad).toContain('→ Release');
    expect(pfad).toContain('vorläufig');
    expect(doc.querySelector('#pbViews [aria-pressed="true"]')!.textContent).toBe('Für dich2');
  });

  it('a arms, Enter approves; n opens the reason field; the answered card slides away', async () => {
    const { doc, posts, key } = await boot();
    await key('a');
    const btn = doc.getElementById('pbFuerApprove')!;
    expect(btn.classList.contains('confirm')).toBe(true);
    expect(posts).toHaveLength(0);
    await key('Enter');
    expect(posts[0]).toMatchObject({
      url: `/api/board/${U(1)}/klick`,
      body: { art: 'abnahme', ort: 'Board (Für dich)', anfrage: 'n1' },
    });
    await key('n');
    expect(doc.getElementById('pbFuer-grund')).not.toBeNull();
  });

  it('Enter on another focused button does not confirm the armed approval', async () => {
    const { doc, posts, key, win, tick } = await boot();
    await key('a');
    const back = [...doc.querySelectorAll('.pb-fuer-acts button')].find((x) => x.textContent === '↩ Nachbessern')!;
    (back as HTMLElement).focus();
    back.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    for (let i = 0; i < 5; i++) await tick();
    expect(posts).toHaveLength(0);
  });

  it('a refused send-back keeps the reason and the field open', async () => {
    const { doc, posts, key, fail, tick } = await boot();
    fail.on = true;
    await key('n');
    const ta = doc.getElementById('pbFuer-grund') as HTMLTextAreaElement;
    ta.value = 'Die Ringe sind noch da, links unten.';
    (ta.form as HTMLFormElement).requestSubmit();
    for (let i = 0; i < 6; i++) await tick();
    expect(posts[0]).toMatchObject({ body: { art: 'nachbessern', text: 'Die Ringe sind noch da, links unten.' } });
    expect((doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value).toBe(
      'Die Ringe sind noch da, links unten.'
    );
  });

  it('j moves to the decision; 2 answers with the second option; m opens an annotation', async () => {
    const { doc, posts, key } = await boot();
    await key('j');
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 2');
    expect([...doc.querySelectorAll('.pb-fuer-opt')].map((b) => b.textContent)).toEqual([
      '1Blau',
      '2SchwarzEmpfehlung des Agenten',
      '…Anderes …',
    ]);
    await key('m');
    expect(doc.getElementById('pbFuer-anm')).not.toBeNull();
    await key('2');
    expect(posts[0]).toEqual({ url: '/api/board/entscheidung/e2/antwort', body: { option: 'b' } });
  });

  it('"im Projekt zeigen" switches to the project view with the card selected', async () => {
    const { app, doc } = await boot();
    (doc.querySelector('.pb-fuer-link') as HTMLAnchorElement).click();
    expect(app._board.view).toBe('projekt');
    expect(app._board.zielFokus).toEqual({ task: U(1), bereich: 'welt', meilenstein: 'sicher' });
    expect((doc.getElementById('pbFuer') as HTMLElement).hidden).toBe(true);
    expect((doc.getElementById('pbApp') as HTMLElement).hidden).toBe(false);
  });
});
