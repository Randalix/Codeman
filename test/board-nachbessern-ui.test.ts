/**
 * @fileoverview Joe's own words never get lost on the way "back" (Kleinpaket A, board-fuerdich-ui.js, board-pruef-ui.js, the
 * drafts and counters at their end): the field starts empty although check points are open ("Geht mit: …" read only), the
 * counters show exactly the server's limits (2000 / 2000 / 500 / 200) and block sending over them without cutting, drafts
 * live in `localStorage` (throttled, on `pagehide`, read back after a rebuild, only while a request is open for the reason),
 * the hint about other drafts with "Mitschicken" and "Trotzdem nur das hier", deleted after a successful send and kept after
 * a refused one, a missing or full `localStorage` is no error, and the card view shows the verdicts beside a rework.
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
              pruefpunkte: [
                {
                  id: 'p1',
                  text: 'Sind die Ringe am Kegel weg?',
                  urteil: { wert: 'nachbessern', text: 'zu dunkel', quelle: 'browser-ui', weg: 'domain' },
                },
                { id: 'p2', text: 'Passt die Kurve?' },
              ],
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

async function boot(opts: { list?: Record<string, unknown>; rows?: unknown; storage?: 'kaputt' | 'voll' } = {}) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  if (opts.storage === 'kaputt')
    Object.defineProperty(win, 'localStorage', {
      get: () => {
        throw new Error('blocked');
      },
    });
  if (opts.storage === 'voll')
    win.Storage.prototype.setItem = () => {
      throw new Error('QuotaExceededError');
    };
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-comment-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-pruef-ui.js',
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

const PRE = 'codeman.board.entwurf.';
const ls = (win: any) => win.localStorage as Storage;
const gespeichert = (win: any, task: string, feld: string) => {
  const raw = ls(win).getItem(`${PRE}${task}.${feld}`);
  return raw ? JSON.parse(raw) : null;
};
const form = (doc: Document) => (doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).form as HTMLFormElement;
const tippe = (win: any, ta: HTMLTextAreaElement, text: string) => {
  ta.value = text;
  ta.dispatchEvent(new win.Event('input', { bubbles: true }));
};
const warte = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const sendeKnopf = (doc: Document) => form(doc).querySelector('button[type=submit]') as HTMLButtonElement;

describe('the reason field (A1)', () => {
  it('starts empty although check points are open; they stand under it, read only, as "Geht mit"', async () => {
    const { doc, key } = await boot();
    await key('n');
    const ta = doc.getElementById('pbFuer-grund') as HTMLTextAreaElement;
    expect(ta.value).toBe('');
    const geht = form(doc).querySelector('.pb-geht-mit')!;
    expect(geht.textContent).toBe('Geht mit: P1 nachbessern: zu dunkel; P2 offen (Passt die Kurve?)');
    expect(geht.querySelector('textarea, input')).toBeNull();
    expect(form(doc).querySelector('label span')!.textContent).toContain('deine eigenen Worte');
  });
  it('no `maxLength` any more, a counter instead', async () => {
    const { doc, key } = await boot();
    await key('n');
    const ta = doc.getElementById('pbFuer-grund') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(-1);
    expect(form(doc).querySelector('.pb-zaehler')!.textContent).toBe('0/2000');
  });
  it('the button says "Zurückgeben (nur Prüfpunkte)" while the field is empty, "Zurückgeben" with words', async () => {
    const { doc, key, win } = await boot();
    await key('n');
    expect(sendeKnopf(doc).textContent).toBe('Zurückgeben (nur Prüfpunkte)');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Die Ringe fehlen noch.');
    expect(sendeKnopf(doc).textContent).toBe('Zurückgeben');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, '');
    expect(sendeKnopf(doc).textContent).toBe('Zurückgeben (nur Prüfpunkte)');
  });
  it('an empty field may be sent: no `text`, `nurPruefpunkte: true`', async () => {
    const { doc, key, posts, tick } = await boot();
    await key('n');
    form(doc).requestSubmit();
    for (let i = 0; i < 6; i++) await tick();
    expect(posts[0].body).toEqual({ art: 'nachbessern', ort: 'Board (Für dich)', anfrage: 'n1', nurPruefpunkte: true });
  });
  it('with words: they go as `text`, whole, without `nurPruefpunkte`', async () => {
    const { doc, key, posts, tick, win } = await boot();
    await key('n');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Die Ringe sollen größer sein.');
    form(doc).requestSubmit();
    for (let i = 0; i < 6; i++) await tick();
    expect(posts[0].body).toEqual({
      art: 'nachbessern',
      ort: 'Board (Für dich)',
      anfrage: 'n1',
      text: 'Die Ringe sollen größer sein.',
    });
  });
});

describe('counters and limits (A1, K1): nothing is cut, over the limit nothing is sent', () => {
  it('reason: 2000 is fine, 2001 turns red with the words, blocks sending and keeps the whole text', async () => {
    const { doc, key, win, posts, tick } = await boot();
    await key('n');
    const ta = doc.getElementById('pbFuer-grund') as HTMLTextAreaElement;
    tippe(win, ta, 'a'.repeat(2000));
    expect(form(doc).querySelector('.pb-zaehler')!.textContent).toBe('2000/2000');
    expect(sendeKnopf(doc).disabled).toBe(false);
    const lang = 'b'.repeat(2001);
    tippe(win, ta, lang);
    const z = form(doc).querySelector('.pb-zaehler')!;
    expect(z.classList.contains('zu-lang')).toBe(true);
    expect(z.textContent).toBe('2001/2000 – zu lang: bitte kürzen, es wird nichts abgeschnitten');
    expect(z.getAttribute('role')).toBe('alert');
    expect(sendeKnopf(doc).disabled).toBe(true);
    expect(ta.value).toBe(lang);
    form(doc).requestSubmit();
    for (let i = 0; i < 6; i++) await tick();
    expect(posts).toHaveLength(0);
    expect(ta.value).toBe(lang);
  });
  it('annotation: 2000 / 2001', async () => {
    const { doc, key, win } = await boot();
    await key('m');
    const ta = doc.getElementById('pbFuer-anm') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(-1);
    tippe(win, ta, 'x'.repeat(2001));
    const f = ta.form as HTMLFormElement;
    expect(f.querySelector('.pb-zaehler')!.textContent).toContain('2001/2000 – zu lang');
    expect((f.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBe(true);
    tippe(win, ta, 'x'.repeat(2000));
    expect((f.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBe(false);
  });
  it('"Anderes" of a decision: the server\'s 500: 501 is no choice, the text stays, the counter warns', async () => {
    const { doc, key, win } = await boot();
    await key('j');
    (doc.querySelector('[data-ent-opt="*"]') as HTMLElement).click();
    const ta = doc.getElementById('pbFuer-anderes') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(-1);
    tippe(win, ta, 'c'.repeat(500));
    const ok = () => doc.querySelector('.pb-ent-bestaetigen') as HTMLButtonElement;
    expect(ok().disabled).toBe(false);
    expect(ta.parentElement!.querySelector('.pb-zaehler')!.textContent).toBe('500/500');
    const lang = 'c'.repeat(501);
    tippe(win, ta, lang);
    expect(ta.parentElement!.querySelector('.pb-zaehler')!.textContent).toBe(
      '501/500 – zu lang: bitte kürzen, es wird nichts abgeschnitten'
    );
    expect(ok().disabled).toBe(true);
    expect(ta.value).toBe(lang);
  });
  it('a check point sentence: 200 is fine, 201 blocks "Zurück mit diesem Satz"', async () => {
    const { doc, win } = await boot();
    const feld = doc.querySelector('.pb-pruef-punkt[data-punkt="p2"] .pb-pruef-feld') as HTMLElement;
    const ta = feld.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.maxLength).toBe(-1);
    const knopf = feld.querySelector('button') as HTMLButtonElement;
    tippe(win, ta, 'd'.repeat(200));
    expect(knopf.disabled).toBe(false);
    tippe(win, ta, 'd'.repeat(201));
    expect(feld.querySelector('.pb-zaehler')!.textContent).toBe(
      '201/200 – zu lang: bitte kürzen, es wird nichts abgeschnitten'
    );
    expect(knopf.disabled).toBe(true);
    expect(ta.value).toHaveLength(201);
  });
});

describe('drafts in localStorage (A3, K3)', () => {
  it('typing writes the draft as { text, ts } (throttled: not at once, within 500 ms)', async () => {
    const { doc, key, win } = await boot();
    await key('n');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Erster Satz.');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Erster Satz. Zweiter.');
    expect(gespeichert(win, U(1), 'grund')).toBeNull();
    await warte(600);
    const v = gespeichert(win, U(1), 'grund');
    expect(v.text).toBe('Erster Satz. Zweiter.');
    expect(Number.isFinite(Date.parse(v.ts))).toBe(true);
  });
  it('leaving the page (pagehide) writes at once', async () => {
    const { doc, key, win } = await boot();
    await key('n');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Noch nicht gespeichert.');
    expect(gespeichert(win, U(1), 'grund')).toBeNull();
    win.dispatchEvent(new win.Event('pagehide'));
    expect(gespeichert(win, U(1), 'grund')?.text).toBe('Noch nicht gespeichert.');
  });
  it('a rebuild (like a reload: the memory is gone) brings the draft back and opens the field once', async () => {
    const { doc, key, win, app } = await boot();
    await key('n');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Das hat Joe geschrieben.');
    win.dispatchEvent(new win.Event('pagehide'));
    app._board.fuerDrafts = {};
    app._board.fuerOpen = null;
    app._board.fuerAutoOffen = new Set();
    app._boardRenderFuer();
    expect((doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value).toBe('Das hat Joe geschrieben.');
    // closed by Joe: it does not open again by itself
    app._boardFuerOpen('grund');
    expect(doc.getElementById('pbFuer-grund')).toBeNull();
    app._boardRenderFuer();
    expect(doc.getElementById('pbFuer-grund')).toBeNull();
  });
  it('the reason draft is read from the store only while the card has an open request (K3)', async () => {
    const { win, app } = await boot();
    ls(win).setItem(`${PRE}${U(1)}.grund`, JSON.stringify({ text: 'alter Entwurf', ts: new Date().toISOString() }));
    const c = { task: U(1) };
    app._board.fuerDrafts = {};
    app._boardCurrent = () => ({ flow: { waitNodeId: null } });
    expect(app._boardFuerText(c, 'grund', 'x', 'y', async () => true).querySelector('textarea').value).toBe('');
    app._boardCurrent = () => ({ flow: { waitNodeId: 'n1' } });
    expect(app._boardFuerText(c, 'grund', 'x', 'y', async () => true).querySelector('textarea').value).toBe(
      'alter Entwurf'
    );
    // the other fields come back whatever the request says
    ls(win).setItem(`${PRE}${U(1)}.anm`, JSON.stringify({ text: 'Anmerkung', ts: new Date().toISOString() }));
    app._boardCurrent = () => ({ flow: { waitNodeId: null } });
    expect(app._boardFuerText(c, 'anm', 'x', 'y', async () => true).querySelector('textarea').value).toBe('Anmerkung');
  });
  it('the sentence of a check point is kept per request and point', async () => {
    const { doc, win } = await boot();
    const ta = doc.querySelector('.pb-pruef-punkt[data-punkt="p2"] textarea') as HTMLTextAreaElement;
    tippe(win, ta, 'Die Kurve ist zu eng.');
    win.dispatchEvent(new win.Event('pagehide'));
    expect(gespeichert(win, U(1), 'pruef.n1.p2')?.text).toBe('Die Kurve ist zu eng.');
    expect(gespeichert(win, U(1), 'pruef.p2')).toBeNull();
  });
  it('after a successful send the draft is gone from the memory and the store; after a refused one it stays', async () => {
    const { doc, key, win, posts, tick, fail, app } = await boot();
    fail.on = true;
    await key('n');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Bitte nachbessern.');
    win.dispatchEvent(new win.Event('pagehide'));
    form(doc).requestSubmit();
    for (let i = 0; i < 8; i++) await tick();
    expect(posts).toHaveLength(1);
    expect(gespeichert(win, U(1), 'grund')?.text).toBe('Bitte nachbessern.');
    expect(app._board.fuerDrafts[`${U(1)}:grund`]).toBe('Bitte nachbessern.');
    fail.on = false;
    form(doc).requestSubmit();
    for (let i = 0; i < 8; i++) await tick();
    expect(posts).toHaveLength(2);
    expect(gespeichert(win, U(1), 'grund')).toBeNull();
    expect(app._board.fuerDrafts[`${U(1)}:grund`]).toBeUndefined();
  });
  it('old drafts: gone only when the card waits for nobody AND the draft is older than 7 days', async () => {
    const { win, app } = await boot();
    const alt = new Date(Date.now() - 8 * 24 * 3600_000).toISOString();
    const frisch = new Date(Date.now() - 6 * 24 * 3600_000).toISOString();
    const setze = (task: string, feld: string, ts: string) =>
      ls(win).setItem(`${PRE}${task}.${feld}`, JSON.stringify({ text: 't', ts }));
    setze('aaaa', 'grund', alt); // old, card not waiting: goes
    setze('bbbb', 'grund', frisch); // 6 days: stays
    setze('cccc', 'anm', alt); // old but the card waits: stays
    ls(win).setItem('anderer.schluessel', 'x');
    const { boardEntwurfAufraeumen } = win.eval('({ boardEntwurfAufraeumen })');
    boardEntwurfAufraeumen(new Set(['cccc']));
    expect(gespeichert(win, 'aaaa', 'grund')).toBeNull();
    expect(gespeichert(win, 'bbbb', 'grund')).not.toBeNull();
    expect(gespeichert(win, 'cccc', 'anm')).not.toBeNull();
    expect(ls(win).getItem('anderer.schluessel')).toBe('x');
    void app;
  });
  it.each(['kaputt', 'voll'] as const)(
    'a localStorage that is %s is no error: the field works with the memory',
    async (storage) => {
      const { doc, key, win, posts, tick } = await boot({ storage });
      await key('n');
      tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Es geht trotzdem.');
      win.dispatchEvent(new win.Event('pagehide'));
      form(doc).requestSubmit();
      for (let i = 0; i < 8; i++) await tick();
      expect(posts[0].body).toMatchObject({ art: 'nachbessern', text: 'Es geht trotzdem.' });
    }
  );
});

describe('other drafts of the card do not go along silently (A2, K2)', () => {
  const mitAnmerkung = async () => {
    const b = await boot();
    await b.key('n');
    b.app._boardEntwurfSetzen(U(1), 'anm', 'Das Licht ist zu hart.');
    return b;
  };
  it('the hint names the field and the length, with both buttons, and nothing is sent yet', async () => {
    const { doc, win, posts, tick } = await mitAnmerkung();
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Die Ringe fehlen.');
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    expect(posts).toHaveLength(0);
    const h = doc.querySelector('.pb-entwurf-hinweis')!;
    expect(h.textContent).toContain('Du hast noch Text in ‚Anmerkung‘ (22 Zeichen), der hier nicht mitgeht.');
    expect([...h.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Mitschicken',
      'Trotzdem nur das hier',
    ]);
    expect(h.textContent).not.toContain('Die Entscheidung bleibt offen');
  });
  it('"Trotzdem nur das hier" sends Joe\'s text alone; the other draft stays', async () => {
    const { doc, win, posts, tick } = await mitAnmerkung();
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Die Ringe fehlen.');
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    (doc.querySelectorAll('.pb-entwurf-hinweis button')[1] as HTMLElement).click();
    for (let i = 0; i < 8; i++) await tick();
    expect(posts[0].body).toMatchObject({ art: 'nachbessern', text: 'Die Ringe fehlen.' });
    expect(gespeichert(win, U(1), 'anm')?.text ?? null).not.toBeNull();
  });
  it('"Mitschicken" appends after a blank line and the field\'s name; the second press sends; both drafts are gone after success', async () => {
    const { doc, win, posts, tick, app } = await mitAnmerkung();
    win.dispatchEvent(new win.Event('pagehide'));
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Die Ringe fehlen.');
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    (doc.querySelectorAll('.pb-entwurf-hinweis button')[0] as HTMLElement).click();
    const ta = doc.getElementById('pbFuer-grund') as HTMLTextAreaElement;
    expect(ta.value).toBe('Die Ringe fehlen.\n\nAnmerkung: Das Licht ist zu hart.');
    expect(doc.querySelector('.pb-entwurf-hinweis')?.children.length ?? 0).toBe(0);
    form(doc).requestSubmit();
    for (let i = 0; i < 8; i++) await tick();
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toMatchObject({ text: 'Die Ringe fehlen.\n\nAnmerkung: Das Licht ist zu hart.' });
    expect(gespeichert(win, U(1), 'grund')).toBeNull();
    expect(gespeichert(win, U(1), 'anm')).toBeNull();
    expect(app._board.fuerDrafts[`${U(1)}:anm`]).toBeUndefined();
  });
  it('the appended text is checked as a whole: over 2000 the counter blocks, nothing is cut', async () => {
    const { doc, win, posts, tick, app } = await boot();
    await (async () => {})();
    const { key } = {
      key: async (k: string) => {
        doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
        for (let i = 0; i < 5; i++) await tick();
      },
    };
    await key('n');
    app._boardEntwurfSetzen(U(1), 'anm', 'y'.repeat(300));
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'x'.repeat(1900));
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    (doc.querySelectorAll('.pb-entwurf-hinweis button')[0] as HTMLElement).click();
    const ta = doc.getElementById('pbFuer-grund') as HTMLTextAreaElement;
    expect(ta.value.length).toBe(1900 + 2 + 'Anmerkung: '.length + 300);
    expect(form(doc).querySelector('.pb-zaehler')!.classList.contains('zu-lang')).toBe(true);
    expect(sendeKnopf(doc).disabled).toBe(true);
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    expect(posts).toHaveLength(0);
  });
  it('a draft of "Anderes" adds: "Die Entscheidung bleibt offen."', async () => {
    const { doc, win, tick, app, key } = await boot();
    await key('n');
    app._boardEntwurfSetzen(U(1), 'anderes', 'Lieber Grün.');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'x');
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    expect(doc.querySelector('.pb-entwurf-zeile[data-feld="anderes"]')!.textContent).toContain(
      'Du hast noch Text in ‚Anderes‘ (12 Zeichen), der hier nicht mitgeht. Die Entscheidung bleibt offen.'
    );
  });
  it('a check point sentence not saved yet counts, only for the open request', async () => {
    const { doc, win, tick, app, key } = await boot();
    await key('n');
    app._boardEntwurfSetzen(U(1), 'pruef.n1.p2', 'Kurve eng.');
    app._boardEntwurfSetzen(U(1), 'pruef.ALT.p1', 'von einer alten Anfrage');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'x');
    form(doc).requestSubmit();
    for (let i = 0; i < 4; i++) await tick();
    const zeilen = [...doc.querySelectorAll('.pb-entwurf-zeile')].map((z) => z.getAttribute('data-feld'));
    expect(zeilen).toEqual(['pruef.n1.p2']);
    expect(doc.querySelector('.pb-entwurf-zeile')!.textContent).toContain('‚Prüfpunkt P2‘');
  });
  it('without other drafts there is no hint and it sends at once', async () => {
    const { doc, win, posts, tick, key } = await boot();
    await key('n');
    tippe(win, doc.getElementById('pbFuer-grund') as HTMLTextAreaElement, 'Nur das.');
    form(doc).requestSubmit();
    for (let i = 0; i < 8; i++) await tick();
    expect(doc.querySelector('.pb-entwurf-hinweis')).toBeNull();
    expect(posts).toHaveLength(1);
  });
});

describe("the card view shows the verdicts beside Joe's words (K4)", () => {
  const aufbau = async (grundQuelle: string, text: string) => {
    const b = await boot();
    const d = {
      card: cards[0],
      flow: {
        waitNodeId: null,
        notes: [],
        nodes: [
          {
            id: 'n1',
            station: 'anfrage',
            state: 'bad',
            title: 'Kegel',
            pruefpunkte: [
              {
                id: 'p1',
                text: 'Sind die Ringe am Kegel weg?',
                urteil: { wert: 'nachbessern', text: 'zu dunkel', quelle: 'browser-ui', weg: 'domain' },
              },
              { id: 'p2', text: 'Passt die Kurve?' },
            ],
            anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?' },
          },
          {
            id: 'x1',
            station: 'abnahme',
            state: 'bad',
            title: 'Nachbessern',
            text,
            grundQuelle,
            anfrageId: 'n1',
            via: 'Board',
          },
        ],
      },
      kommentare: [],
      entscheidungen: [],
    };
    b.app._board.detail = d;
    b.app._board.task = U(1);
    b.app._board.nid = 'x1';
    b.app._renderBoardDetail();
    return b;
  };
  it("Joe's text alone in the entry, the check points of that request beside it, read only", async () => {
    const { doc } = await aufbau('joe', 'Die Ringe sollen größer sein.');
    const box = doc.getElementById('pbDetail')!;
    expect(box.querySelector('.pb-text')!.textContent).toBe('Die Ringe sollen größer sein.');
    expect(box.querySelector('.pb-nur-pruef')).toBeNull();
    const liste = box.querySelector('.pb-pruef')!;
    expect([...liste.querySelectorAll('.pb-pruef-text')].map((e) => e.textContent)).toEqual([
      'Sind die Ringe am Kegel weg?',
      'Passt die Kurve?',
    ]);
    expect(liste.querySelector('.pb-pruef-satz')!.textContent).toBe('zu dunkel');
    expect(liste.querySelector('textarea')).toBeNull();
  });
  it('only the verdicts: "(nur Prüfpunkte, kein eigener Text)"', async () => {
    const { doc } = await aufbau('pruefpunkte', 'P1 nachbessern: zu dunkel; P2 offen (Passt die Kurve?)');
    expect(doc.getElementById('pbDetail')!.querySelector('.pb-nur-pruef')!.textContent).toBe(
      '(nur Prüfpunkte, kein eigener Text)'
    );
  });
});

describe('rules', () => {
  it('no `maxLength` is set at any field of this way, no confirm() and no innerHTML', () => {
    const f = read('board-fuerdich-ui.js');
    expect(f).not.toMatch(/\.maxLength\s*=/);
    expect(f.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')).not.toMatch(/(^|[^A-Za-z_])confirm\(/);
    expect(f).not.toMatch(/innerHTML|insertAdjacentHTML/);
    expect(read('board-pruef-ui.js')).not.toMatch(/\.maxLength\s*=/);
  });
  it("the counter and warning colours come from the board's variables", () => {
    const css = read('board.css');
    const teil = css.slice(css.indexOf('/* ── Kleinpaket A'));
    expect(teil.length).toBeGreaterThan(50);
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
});
