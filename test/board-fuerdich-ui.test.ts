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
            id: 'e1',
            ts: '2026-11-28T09:00:00Z',
            frage: 'Hell oder dunkel?',
            optionen: [
              { key: 'a', text: 'Hell' },
              { key: 'b', text: 'Dunkel' },
            ],
            refs: [],
            antwort: {
              id: 'a1',
              option: 'b',
              text: 'Dunkel',
              ts: '2026-11-28T10:00:00Z',
              quelle: 'browser-ui',
              frueher: [],
            },
            gehandelt: { station: 'fix', autor: 'welt-w2', ts: '2026-11-28T12:00:00Z', text: 'Himmel gefärbt' },
          },
          {
            id: 'e2',
            ts: '2026-11-29T09:30:00Z',
            titel: 'Farbe des Nachthimmels',
            worum: 'Der Himmel soll nachts dunkel sein.',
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

async function boot(opts: { list?: Record<string, unknown>; rows?: unknown } = {}) {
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
      return (
        opts.list ?? {
          tw: { state: 'ok', fetchedAt: 0 },
          cards,
          projekte: [{ key: 'neon', name: 'Neon' }],
          standard: 'neon',
        }
      );
    if (url.includes('/erledigt-tw')) return opts.rows ?? null;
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
    const k = doc.querySelector('.pb-fuer-frage .pb-ent-kontext')!;
    expect(k.querySelector('.pb-ent-titel')!.textContent).toBe('Farbe des Nachthimmels');
    expect(k.querySelector('.pb-ent-karte')).toBeNull(); // the card's title is the big heading already
    expect(k.querySelector('.pb-ent-worum')!.textContent).toBe('Der Himmel soll nachts dunkel sein.');
    expect(k.querySelector('.pb-ent-vorher')!.textContent).toBe(
      'Vorher gefragt: Hell oder dunkel?Deine Antwort: Dunkel'
    );
    await key('m');
    expect(doc.getElementById('pbFuer-anm')).not.toBeNull();
    // 2 only marks: nothing is sent before Enter / "Bestätigen".
    await key('2');
    expect(posts).toHaveLength(0);
    const second = doc.querySelectorAll('.pb-fuer-opt[data-key]')[1];
    expect(second.classList.contains('selected')).toBe(true);
    expect(second.getAttribute('aria-pressed')).toBe('true');
    expect(doc.querySelector('.pb-ent-bestaetigen')!.textContent).toBe('Bestätigen: Schwarz');
    await key('Enter');
    expect(posts).toEqual([{ url: '/api/board/entscheidung/e2/antwort', body: { option: 'b' } }]);
  });

  it('decision keys: 2 twice lifts the mark, Esc lifts it, Enter without a mark sends nothing', async () => {
    const { doc, posts, key } = await boot();
    await key('j');
    const ok = () => doc.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement;
    expect(ok().disabled).toBe(true);
    await key('Enter');
    expect(posts).toHaveLength(0);
    await key('2');
    await key('2');
    expect(ok().disabled).toBe(true);
    await key('1');
    expect(ok().textContent).toBe('Bestätigen: Blau');
    await key('Escape');
    expect(ok().disabled).toBe(true);
    expect(doc.querySelector('.pb-fuer-opt.selected')).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it('Enter on a focused button does its own thing, never also "Bestätigen" (preventDefault when it confirms)', async () => {
    const { doc, posts, key, win, tick } = await boot();
    await key('j');
    await key('2');
    const anm = [...doc.querySelectorAll('.pb-fuer-acts button')].find((x) => x.textContent === '💬 Anmerkung')!;
    (anm as HTMLElement).focus();
    anm.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    for (let i = 0; i < 5; i++) await tick();
    expect(posts).toHaveLength(0);
    (anm as HTMLElement).blur();
    const ev = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    doc.dispatchEvent(ev);
    for (let i = 0; i < 5; i++) await tick();
    expect(ev.defaultPrevented).toBe(true);
    expect(posts).toHaveLength(1);
  });

  it('Enter on a focused option button (after a mouse click) confirms the mark instead of toggling it', async () => {
    const { doc, posts, key, win, tick } = await boot();
    await key('j');
    const opt = doc.querySelectorAll('.pb-fuer-opt[data-key]')[1] as HTMLElement;
    opt.click();
    const neu = doc.querySelectorAll('.pb-fuer-opt[data-key]')[1] as HTMLElement;
    neu.focus();
    const ev = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    neu.dispatchEvent(ev);
    for (let i = 0; i < 5; i++) await tick();
    expect(ev.defaultPrevented).toBe(true);
    expect(posts).toEqual([{ url: '/api/board/entscheidung/e2/antwort', body: { option: 'b' } }]);
  });

  it('Enter on an option button without a mark does nothing special (no send, not prevented)', async () => {
    const { doc, posts, key, win, tick } = await boot();
    await key('j');
    const opt = doc.querySelectorAll('.pb-fuer-opt[data-key]')[0] as HTMLElement;
    opt.focus();
    const ev = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    opt.dispatchEvent(ev);
    for (let i = 0; i < 5; i++) await tick();
    expect(ev.defaultPrevented).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it('"Anderes": the text is the choice, no "Antwort senden"; "Bestätigen" sends it', async () => {
    const { doc, posts, key, win, tick } = await boot();
    await key('j');
    (doc.querySelector('.pb-fuer-opt:not([data-key])') as HTMLButtonElement).click();
    const ta = doc.getElementById('pbFuer-anderes') as HTMLTextAreaElement;
    expect([...doc.querySelectorAll('button')].some((b) => b.textContent === 'Antwort senden')).toBe(false);
    ta.value = 'Violett';
    ta.dispatchEvent(new win.Event('input'));
    expect((doc.querySelector('.pb-ent-bestaetigen') as HTMLElement).textContent).toBe('Bestätigen: Anderes');
    expect(posts).toHaveLength(0);
    (doc.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement).click();
    for (let i = 0; i < 5; i++) await tick();
    expect(posts).toEqual([{ url: '/api/board/entscheidung/e2/antwort', body: { text: 'Violett' } }]);
  });

  it('the mark survives a re-render of the card', async () => {
    const { app, doc, key } = await boot();
    await key('j');
    await key('1');
    app._boardRenderFuer();
    expect(doc.querySelector('.pb-fuer-opt.selected')!.getAttribute('data-key')).toBe('a');
    expect((doc.querySelector('.pb-ent-bestaetigen') as HTMLElement).textContent).toBe('Bestätigen: Blau');
  });

  it('"← Vorige Frage": shows the answered question with "Ändern"; the change carries aendert and the warning', async () => {
    const { app, doc, posts, tick } = await boot();
    expect([...doc.querySelectorAll('button')].some((b) => b.textContent === '← Vorige Frage')).toBe(false);
    app._board.fuerZurueck = [{ task: U(2), id: 'e1' }];
    app._boardRenderFuer();
    const zur = [...doc.querySelectorAll('button')].find((b) => b.textContent === '← Vorige Frage') as HTMLElement;
    zur.click();
    for (let i = 0; i < 5; i++) await tick();
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 2');
    expect(doc.querySelector('.pb-ent-a')!.textContent).toMatch(/^Deine Antwort: Dunkel · /);
    expect(doc.querySelector('.pb-fuer-opt')).toBeNull();
    (doc.querySelector('.pb-ent-aendern') as HTMLButtonElement).click();
    const opts = doc.querySelectorAll('.pb-fuer-opt[data-key]');
    expect(opts[1].textContent).toContain('bisher');
    expect(doc.querySelector('.pb-ent-ok .pb-note.warn')!.textContent).toMatch(
      /welt-w2 hat schon danach gehandelt: fix/
    );
    (opts[1] as HTMLButtonElement).click();
    expect((doc.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement).disabled).toBe(true);
    (opts[0] as HTMLButtonElement).click();
    (doc.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement).click();
    for (let i = 0; i < 5; i++) await tick();
    expect(posts).toEqual([{ url: '/api/board/entscheidung/e1/antwort', body: { option: 'a', aendert: 'a1' } }]);
    // "Weiter →" leads back to the queue.
    (doc.querySelector('.pb-fuer-weiter') as HTMLButtonElement).click();
    for (let i = 0; i < 5; i++) await tick();
    expect(app._board.fuerRueckPos).toBe(-1);
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 1');
  });

  it('every confirmed answer lands on the stack (at most 20)', async () => {
    const { app, doc, key, tick } = await boot();
    await key('j');
    await key('1');
    (doc.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement | null)?.click();
    for (let i = 0; i < 5; i++) await tick();
    expect(app._board.fuerZurueck).toEqual([{ task: U(2), id: 'e2' }]);
    for (let i = 0; i < 25; i++) await app._boardAnswerDecision(`x${i}`, { option: 'a' }, U(2));
    expect(app._board.fuerZurueck).toHaveLength(20);
    expect(app._board.fuerZurueck[19].id).toBe('x24');
  });

  it('"im Baum zeigen" asks the tree for the card\'s node (the project view is gone; test/board-konsolidierung-k1.test.ts walks the real tree)', async () => {
    const { app, doc } = await boot();
    app._boardBaumZeigenKarte = vi.fn(async () => {});
    expect((doc.querySelector('.pb-fuer-link') as HTMLAnchorElement).textContent).toBe('im Baum zeigen →');
    (doc.querySelector('.pb-fuer-link') as HTMLAnchorElement).click();
    expect(app._boardBaumZeigenKarte).toHaveBeenCalledWith(U(1));
    expect(app._board.view).not.toBe('projekt');
    expect(app._board.zielFokus).toBeUndefined();
  });
});

describe('"Für dich" over every project, the board without Taskwarrior', () => {
  const lp = card(9, {
    projekt: 'lp',
    category: 'wait',
    wartet: { art: 'abnahme', text: 'Hero passt?', ts: '2026-11-29T08:00:00Z', id: 'n9' },
  });
  const list = {
    tw: { state: 'aus', fetchedAt: null },
    cards: [...cards, lp],
    projekte: [
      { key: 'neon', name: 'Neon' },
      { key: 'lp', name: 'Landing Page' },
    ],
    standard: 'neon',
    erledigtTw: { neon: 2 },
  };
  const rows = {
    gesamt: 2,
    zeilen: [
      { task: U(20), title: 'Alte Brücke', abt: 'welt', fertig: '2026-11-20T10:00:00Z' },
      { task: U(21), title: 'Alter Tunnel', abt: 'welt', fertig: '2026-11-19T10:00:00Z' },
    ],
  };

  it('shows all projects together by default; the choice narrows it to one, "Alle Projekte" widens again', async () => {
    const { app, doc, tick } = await boot({ list, rows });
    const sel = doc.getElementById('pbProjekt') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).toEqual(['*', 'neon', 'lp']);
    expect(sel.value).toBe('*');
    // The oldest waiting card of all projects comes first (Landing Page's).
    expect([...doc.querySelectorAll('.pb-fuer-mini b')].map((b) => b.textContent)).toEqual([
      'Karte 9',
      'Karte 1',
      'Karte 2',
    ]);
    expect(app._board.task).toBe(U(9));
    sel.value = 'neon';
    sel.dispatchEvent(new (doc.defaultView as unknown as typeof globalThis).Event('change'));
    for (let i = 0; i < 5; i++) await tick();
    expect([...doc.querySelectorAll('.pb-fuer-mini b')].map((b) => b.textContent)).toEqual(['Karte 1', 'Karte 2']);
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 1');
    const sel2 = doc.getElementById('pbProjekt') as HTMLSelectElement;
    sel2.value = '*';
    sel2.dispatchEvent(new (doc.defaultView as unknown as typeof globalThis).Event('change'));
    for (let i = 0; i < 5; i++) await tick();
    expect(doc.querySelectorAll('.pb-fuer-mini b')).toHaveLength(3);
    // Taskwarrior switched off is no warning.
    const badge = doc.getElementById('pbTwState')!;
    expect(badge.textContent).toBe('Board-Speicher');
    expect(badge.classList.contains('pb-badge--warn')).toBe(false);
  });

  it('finished imported Taskwarrior cards: one collapsed group, rows load only when it is opened', async () => {
    const { app, doc, tick } = await boot({ list, rows });
    app._boardSetView('projekt');
    for (let i = 0; i < 5; i++) await tick();
    // The project view renders the Zielkarte; the plain card list is what the group sits in.
    app._renderBoardList.call(Object.assign(Object.create(app), { _boardRenderZielSeiten: () => false }));
    const det = doc.querySelector('.pb-erl-tw') as HTMLDetailsElement;
    expect(det).not.toBeNull();
    expect(det.querySelector('summary')!.textContent).toBe('Erledigt aus Taskwarrior (2)');
    expect(det.open).toBe(false);
    const calls = () => app._apiJson.mock.calls.filter((c: string[]) => c[0].includes('erledigt-tw')).length;
    expect(calls()).toBe(0);
    det.open = true;
    det.dispatchEvent(new (doc.defaultView as unknown as typeof globalThis).Event('toggle'));
    for (let i = 0; i < 5; i++) await tick();
    expect(calls()).toBe(1);
    expect([...det.querySelectorAll('.pb-erl-tw-row .pb-t')].map((x) => x.textContent)).toEqual([
      'Alte Brücke',
      'Alter Tunnel',
    ]);
  });
});
