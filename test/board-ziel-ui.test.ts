/**
 * @fileoverview Project view "Zielkarte" (board-ziel-ui.js): Stufe 1 areas with counters and the
 * finished list, Stufe 2 milestones with tiles, Stufe 3 the card's picture sequence with where it
 * comes from; Escape zooms out; "im Projekt zeigen" opens at the card's area. No timeline.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { steckbriefUeberApi } from './board-steckbrief-api.js';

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

const LANG =
  'Verkehrs-Spawner: Fahrzeugpool pro Chunk deterministisch aus Seed ableiten und beim Entladen des Chunks wieder freigeben';
const cards = [
  card(1, {
    title: LANG,
    category: 'wait',
    vorschau: { kopie: K, mime: 'image/png' },
    wartet: { art: 'abnahme', text: 'Sind die Ringe weg?', ts: '2026-11-29T09:00:00Z', id: 'n2' },
  }),
  card(2, { title: 'Leitplanken' }),
  card(3, { title: 'Brücke', category: 'stuck' }),
  card(4, { title: 'Ampeln', abt: 'gameplay' }),
];

const node = (id: string, station: string, ts: string, extra: Record<string, unknown> = {}) => ({
  id,
  station,
  ts,
  title: `${station} ${id}`,
  refs: [],
  parents: [],
  lane: 0,
  ...extra,
});

const detail = (task: string) => ({
  card: cards.find((c) => c.task === task) ?? cards[0],
  flow: {
    waitNodeId: task === U(1) ? 'n2' : null,
    notes: [],
    nodes:
      task === U(1)
        ? [
            node('n0', 'ursache', '2026-11-29T07:00:00Z', { title: LANG }),
            node('n2', 'abnahme', '2026-11-29T09:00:00Z', {
              state: 'wait',
              anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?' },
            }),
            node('n1', 'befund', '2026-11-29T08:00:00Z', { joe: 'Die Autos verschwinden nicht mehr am Chunkrand.' }),
            node('e', 'fix', '', { empty: true }),
          ]
        : [node('m0', 'befund', '2026-11-29T08:00:00Z', { joe: 'Brücke hängt.' })],
  },
  kommentare: [],
  entscheidungen: [],
});

const ms = (key: string, bereich: string, karten: string[], extra: Record<string, unknown> = {}) => ({
  key,
  bereich,
  name: `MS ${key}`,
  status: 'offen',
  herkunft: 'board.json',
  vorlaeufig: true,
  wartetAuf: null,
  tw: null,
  karten,
  unbekannt: 0,
  quelle: 'Wiki Next Steps',
  abgeleitet: false,
  ...extra,
});

const area = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  name: key[0].toUpperCase() + key.slice(1),
  kurz: key,
  farbe: '#4ade80',
  bild: null,
  abteilungen: [],
  bautAuf: [],
  quelle: null,
  abgeleitet: false,
  meilensteine: [],
  ohneMeilenstein: [],
  zaehler: { offen: 0, wartet: 0, laeuft: 0, haengt: 0, meilensteineFertig: 0 },
  ...extra,
});

const karte = {
  projekt: 'neon',
  name: 'Neon Getaway',
  quelle: 'vorlaeufig',
  bereiche: [
    area('welt', {
      bautAuf: [{ nach: 'release', quelle: null, abgeleitet: false }],
      meilensteine: [
        ms('alt', 'welt', [], { status: 'fertig' }),
        ms('verkehr', 'welt', [U(2), U(1)]),
        ms('bruecke', 'welt', [U(3)]),
      ],
      ohneMeilenstein: [U(4)],
      zaehler: { offen: 4, wartet: 1, laeuft: 2, haengt: 1, meilensteineFertig: 1 },
    }),
    area('release', { meilensteine: [ms('store', 'release', [])] }),
    area('fundament'),
  ],
  ohneBereich: { meilensteine: [], karten: [] },
  releasePfad: ['store'],
  pfeile: [{ von: U(2), nach: U(1), art: 'folgt', herkunft: 'board' }],
  zuordnung: {
    [U(1)]: { meilenstein: 'verkehr', bereich: 'welt', herkunft: 'board.json' },
    [U(2)]: { meilenstein: 'verkehr', bereich: 'welt', herkunft: 'board.json' },
    [U(3)]: { meilenstein: 'bruecke', bereich: 'welt', herkunft: 'board.json' },
    [U(4)]: { meilenstein: null, bereich: 'welt', herkunft: null },
  },
  erledigt: {
    state: 'nur-board',
    tage: 14,
    karten: [{ task: U(9), title: 'Limo fährt', end: '2026-11-28T10:00:00Z' }],
  },
};

const sbCalls: string[] = [];
const wert = (w: string, autor = 'gameplay-w1', ts = '2026-11-29T09:00:00Z', uebersteuert = false) => ({
  wert: w,
  ts,
  autor,
  uebersteuert,
});
/** The profile the server would send for milestone `key`. */
const steckbrief = (key: string) => ({
  projekt: 'neon',
  key,
  name: `MS ${key}`,
  bereich: 'welt',
  status: key === 'alt' ? 'fertig' : 'offen',
  konzept: key === 'verkehr' ? 'Plans/Verkehr — Konzept' : null,
  felder: [
    {
      key: 'strecke',
      label: 'Strecke',
      aktuell: wert('Hafen bis Brücke'),
      verlauf: [wert('Hafen bis Brücke'), wert('Nur Hafen', 'welt-w2', '2026-11-28T09:00:00Z')],
    },
    { key: 'laenge', label: 'Länge und Zeit', aktuell: null, verlauf: [] },
    { key: 'verkehr', label: 'Verkehr', aktuell: null, verlauf: [wert(''), wert('Dicht', 'welt-w2')] },
    {
      key: 'polizei',
      label: 'Polizei und Heli',
      aktuell: wert('Zwei Wellen', 'gameplay-w1', '2026-11-29T09:00:00Z', true),
      verlauf: [wert('Zwei Wellen')],
    },
  ],
  joe: key === 'verkehr' ? wert('Fahr bitte einmal die neue Strecke.') : null,
  joeVerlauf: key === 'verkehr' ? [wert('Fahr bitte einmal die neue Strecke.')] : [],
  bilder:
    key === 'verkehr'
      ? {
          refs: [{ art: 'datei', host: 'albus', pfad: '/x/karte.png', kopie: { id: K, mime: 'image/png', size: 8 } }],
          teile: [],
          ts: '2026-11-29T09:00:00Z',
          autor: 'gameplay-w1',
        }
      : null,
  bilderVerlauf: [],
  kartenTeile:
    key === 'verkehr'
      ? [
          {
            name: 'L6',
            zustand: 'knapp',
            bild: K,
            text: 'Sperre offen',
            task: U(3),
            title: 'Brücke',
            ts: '2026-11-29T08:00:00Z',
            mime: 'image/png',
          },
        ]
      : [],
  karten:
    key === 'verkehr'
      ? [
          { task: U(1), title: LANG, category: 'wait', warum: 'zugeordnet' },
          { task: U(3), title: 'Brücke', category: 'stuck', warum: 'teil' },
        ]
      : [],
  eintraege: 3,
});

async function boot(map: typeof karte = karte) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-comment-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
      'board-ziel-ui.js',
      'board-steckbrief-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return { tw: { state: 'ok', fetchedAt: 0 }, cards, projekte: [{ key: 'neon', name: 'Neon' }], standard: 'neon' };
    if (url.startsWith('/api/board/projekt/neon/karte')) return map;
    if (url.startsWith('/api/board/projekt/neon/meilenstein/')) {
      sbCalls.push(url);
      return steckbrief(decodeURIComponent(url.split('/').pop()!));
    }
    return detail(decodeURIComponent(url.split('/').pop()!));
  });
  steckbriefUeberApi(app);
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  app.openBoard();
  // The overview levels (Stufe 1/2) have no tab and no way in any more (K1); `zielAlt` keeps their code
  // reachable here until K4b removes it. test/board-konsolidierung-k1.test.ts covers the new way in.
  app._board.zielAlt = true;
  const tick = async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  };
  await tick();
  const doc = win.document as Document;
  const key = async (k: string) => {
    doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
    await tick();
  };
  const click = async (sel: string | Element) => {
    (typeof sel === 'string' ? (doc.querySelector(sel) as HTMLElement) : (sel as HTMLElement)).click();
    await tick();
  };
  const toProjekt = async () => {
    app._boardSetView('projekt');
    await tick();
  };
  const hidden = (id: string) => (doc.getElementById(id) as HTMLElement).hidden;
  return { app, doc, key, click, toProjekt, hidden, tick };
}

const texts = (doc: Document, sel: string) => [...doc.querySelectorAll(sel)].map((e) => e.textContent);

describe('Zielkarte', () => {
  it('Stufe 1: areas placed along "baut auf", counters and dots, the carrier strip, finished list', async () => {
    const { doc, toProjekt, hidden, click } = await boot();
    await toProjekt();
    expect(hidden('pbZiel')).toBe(false);
    expect(hidden('pbApp')).toBe(true);
    expect(hidden('pbKrumen')).toBe(false);
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('1 Bereiche');
    expect(doc.querySelector('#pbKrumen .pb-pill')!.textContent).toBe('vorläufig');
    const grid = [...doc.querySelectorAll('.pb-ziele > .pb-bereich')] as HTMLElement[];
    expect(grid.map((e) => [e.dataset.n, e.style.gridColumn])).toEqual([
      ['welt', '1'],
      ['release', '2'],
    ]);
    expect(texts(doc, '[data-n="welt"] .pb-zahlen span')).toEqual([
      '✋ 1 für dich',
      '⛔ 1 hängt',
      '● 2 laufen',
      '✓ 1/3 Meilensteine',
    ]);
    // A dot per card, the one waiting for Joe first.
    expect([...doc.querySelectorAll('[data-n="welt"] .pb-pk')].map((d) => d.className)).toEqual([
      'pb-pk st-joe',
      'pb-pk st-haengt',
      'pb-pk st-laeuft',
      'pb-pk st-laeuft',
    ]);
    expect(texts(doc, '.pb-ziel-fund .pb-bereich b')).toEqual(['Fundament']);
    expect(doc.querySelector('.pb-erl-h')!.textContent).toBe('✓ 1 Karten erledigt (14 Tage) ▸');
    await click('.pb-erl-h');
    expect(doc.querySelector('.pb-erl li')!.textContent).toContain('Limo fährt');
    expect(doc.querySelector('.pb-erl')!.textContent).toContain('Nur Board-Abnahmen');
  });

  it('Stufe 2: finished milestones folded, a column per open milestone with sorted tiles, neighbours', async () => {
    const { doc, toProjekt, click, key, hidden } = await boot();
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('2 Meilensteine');
    expect(texts(doc, '#pbKrumen .pb-krume')).toEqual(['Neon Getaway', 'Welt']);
    expect(doc.querySelector('.pb-erl-h')!.textContent).toBe('✓ 1 Meilensteine fertig · 0 Karten erledigt (14 Tage) ▸');
    expect(texts(doc, '.pb-msk > b')).toEqual(['MS verkehr', 'MS bruecke', 'Ohne Meilenstein']);
    expect(texts(doc, '.pb-msk-st')).toEqual(['wartet auf dich', 'hängt > 48 h']);
    expect(doc.querySelector('.pb-msk .pb-herkunft')!.textContent).toBe('vorläufig');
    // Joe's card first in its column; the long title cut for the tile.
    const tiles = [...doc.querySelectorAll('.pb-spalte:nth-child(2) .pb-tk')] as HTMLElement[];
    expect(tiles.map((t) => t.dataset.n)).toEqual([U(1), U(2)]);
    expect(tiles[0].querySelector('.pb-tk-t')!.firstChild!.textContent!.endsWith(' …')).toBe(true);
    expect(tiles[0].querySelector('img')!.getAttribute('src')).toContain(K);
    expect(texts(doc, '.pb-z2-seite:last-child .pb-geist b')).toEqual(['release →']);
    expect(texts(doc, '.pb-z2-seite:first-child .pb-geist')).toEqual(['Anfang']);
    await key('Escape');
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('1 Bereiche');
    expect(hidden('problemBoard')).toBe(false);
  });

  it('Stufe 3: steps as pictures in time order, sentence for Joe or the marked title, "Jetzt du"', async () => {
    const { doc, toProjekt, click, key, hidden } = await boot();
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    await click(`.pb-tk[data-n="${U(1)}"]`);
    expect(hidden('pbZiel')).toBe(true);
    expect(hidden('pbApp')).toBe(false);
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('3 Schritte');
    const steps = [...doc.querySelectorAll('#pbFlow .pb-sch.pb-node')];
    expect(steps.map((s) => s.querySelector('.pb-st span')!.textContent)).toEqual([
      'Ursache',
      'Befund',
      'Abnahme-Anfrage',
    ]);
    expect(steps[0].querySelector('.pb-pill')!.textContent).toBe('kein Satz für Joe');
    expect(steps[0].querySelector('.pb-nt')!.textContent!.length).toBeLessThan(LANG.length);
    expect(steps[0].querySelector('.pb-sch-ohne')!.textContent).toBe('kein Bild');
    expect(steps[1].querySelector('.pb-nt')!.textContent).toBe('Die Autos verschwinden nicht mehr am Chunkrand.');
    const jetzt = doc.querySelector('#pbFlow .pb-sch.du')!;
    expect(jetzt.classList.contains('joe')).toBe(true);
    expect(jetzt.querySelector('.pb-st')!.textContent).toBe('Jetzt du');
    expect(jetzt.querySelector('.pb-nt')!.textContent).toBe('Sind die Ringe weg?');
    expect(texts(doc, '#pbFlow .pb-pfeilchen')).toHaveLength(3);
    // Where it comes from (area, milestone, the card it follows) instead of the task list.
    expect(texts(doc, '#pbList h2')).toEqual(['Kommt von', 'Davon hängt ab']);
    expect(texts(doc, '#pbList .pb-geist b')).toEqual([
      'Bereich: welt',
      'Meilenstein: MS verkehr',
      'Leitplanken',
      'release →',
    ]);
    // No timeline any more.
    expect(doc.querySelector('.pb-tl, input[type="range"]')).toBeNull();
    await key('Escape');
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('2 Meilensteine');
    // "In „Für dich" öffnen" from the card view.
    await click(`.pb-tk[data-n="${U(1)}"]`);
    await click('#pbFlow .pb-sch.du button');
    expect(hidden('pbFuer')).toBe(false);
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe(LANG);
  });

  it('Escape: an open picture preview keeps it; at Stufe 1 it closes the board; the view reopens at Stufe 1', async () => {
    const { doc, toProjekt, click, key, hidden } = await boot();
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    const ov = doc.createElement('div');
    ov.id = 'filePreviewOverlay';
    ov.className = 'visible';
    doc.body.append(ov);
    await key('Escape');
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('2 Meilensteine');
    ov.remove();
    // Back to "Für dich" and again to the project: the overview, not the old area.
    await click([...doc.querySelectorAll('#pbViews button')].find((b) => b.textContent!.startsWith('Für dich'))!);
    await toProjekt();
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('1 Bereiche');
    await key('Escape');
    expect(hidden('problemBoard')).toBe(true);
  });

  it('a search hit in the project view opens the card (Stufe 3), not behind the map', async () => {
    const { app, doc, toProjekt, click, hidden } = await boot();
    await toProjekt();
    app._boardOpenSearch();
    const hit = [...doc.querySelectorAll('.pb-hit')].find((h) => h.textContent!.startsWith('Brücke'))!;
    await click(hit);
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('3 Schritte');
    expect(hidden('pbApp')).toBe(false);
    expect(app._board.task).toBe(U(3));
  });

  it('an area without its own picture shows the newest card picture of the area; a set picture wins', async () => {
    const { doc, toProjekt } = await boot();
    await toProjekt();
    const src = (k: string) => doc.querySelector(`.pb-ziele [data-n="${k}"] .pb-bereich-bild img`)?.getAttribute('src');
    expect(src('welt')).toContain(`/api/board/${U(1)}/kopie/${K}`);
    expect(src('release')).toBeUndefined();
    const own = {
      ...karte,
      bereiche: karte.bereiche.map((a) => (a.key === 'welt' ? { ...a, bild: `${U(7)}/${K}` } : a)),
    };
    const b2 = await boot(own as typeof karte);
    await b2.toProjekt();
    expect(b2.doc.querySelector('.pb-ziele [data-n="welt"] .pb-bereich-bild img')!.getAttribute('src')).toContain(
      `/api/board/${U(7)}/kopie/${K}`
    );
  });

  it('areas that build on each other in a circle still render, each once', async () => {
    const ring = {
      ...karte,
      bereiche: karte.bereiche.map((a) =>
        a.key === 'release' ? { ...a, bautAuf: [{ nach: 'welt', quelle: null, abgeleitet: false }] } : a
      ),
    };
    const { doc, toProjekt } = await boot(ring);
    await toProjekt();
    const keys = [...doc.querySelectorAll('.pb-ziel [data-n]')]
      .map((e) => (e as HTMLElement).dataset.n)
      .filter((n) => n === 'welt' || n === 'release');
    expect(keys.sort()).toEqual(['release', 'welt']);
  });

  it("the old focus (zielFokus) opens the map at the card's area with its tile marked (code kept until K4b)", async () => {
    const { app, doc, tick } = await boot();
    app._board.zielFokus = { task: U(1), bereich: 'welt', meilenstein: 'verkehr' };
    app._boardSetView('projekt');
    await tick();
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('2 Meilensteine');
    expect((doc.querySelector('.pb-tk.fokus') as HTMLElement).dataset.n).toBe(U(1));
  });

  it('Steckbrief: the head opens the profile; fields in order, "noch offen", history, sentence, pictures, cards', async () => {
    sbCalls.length = 0;
    const { doc, toProjekt, click, key } = await boot({
      ...karte,
      bereiche: karte.bereiche.map((x) =>
        x.key === 'welt'
          ? { ...x, meilensteine: x.meilensteine.map((m) => (m.key === 'verkehr' ? { ...m, steckbrief: true } : m)) }
          : x
      ),
    } as typeof karte);
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    expect(texts(doc, '.pb-msk-sb')).toEqual(['Steckbrief ›', 'Steckbrief leer ›']);
    await click('.pb-msk[data-n="ms-verkehr"]');
    expect(sbCalls).toEqual(['/api/board/projekt/neon/meilenstein/verkehr']);
    const p = doc.querySelector('.pb-sb')!;
    expect(p.getAttribute('role')).toBe('dialog');
    expect(p.querySelector('h2')!.textContent).toBe('MS verkehr');
    expect(texts(doc, '.pb-sb-felder dt')).toEqual(['Strecke', 'Länge und Zeit', 'Verkehr', 'Polizei und Heli']);
    expect(texts(doc, '.pb-sb-felder dd .pb-sb-wert')).toEqual([
      'Hafen bis Brücke',
      'noch offen',
      'noch offen',
      'Zwei Wellen',
    ]);
    expect(doc.querySelectorAll('.pb-sb-felder dd.offen')).toHaveLength(2);
    // History: the older values, an emptied one says so.
    expect(texts(doc, '.pb-sb-verlauf summary')).toEqual(['Verlauf (1)', 'Verlauf (2)']);
    expect(texts(doc, '.pb-sb-verlauf li.leer')[0]).toContain('geleert');
    expect(texts(doc, '.pb-sb-mark')).toEqual(['Fachbegriffe übersteuert']);
    expect(doc.querySelector('.pb-sb-joe')!.textContent).toContain('Fahr bitte einmal die neue Strecke.');
    expect(doc.querySelector('.pb-sb-konzept')!.textContent).toBe('Konzept: Plans/Verkehr — Konzept');
    // The milestone's own picture from its own copies; the card part from the card's.
    expect(doc.querySelector('.pb-sb-bilder img')!.getAttribute('src')).toBe(
      `/api/board/projekt/neon/meilenstein/verkehr/kopie/${K}`
    );
    expect(doc.querySelector('.pb-sb-kteil img')!.getAttribute('src')).toBe(`/api/board/${U(3)}/kopie/${K}`);
    expect(doc.querySelector('.pb-sb-kteil .pb-link')!.textContent).toBe('aus Karte „Brücke“');
    expect(texts(doc, '.pb-sb-karte small')).toEqual(['wartet auf dich', 'hängt > 48 h · über einen Teil']);
    // Escape closes the profile only; the map stays on Stufe 2.
    await key('Escape');
    expect(doc.querySelector('.pb-sb')).toBeNull();
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('2 Meilensteine');
  });

  it('Steckbrief: a card opens Stufe 3; an empty profile says so; a finished milestone opens from Erledigt', async () => {
    const { doc, toProjekt, click, hidden } = await boot();
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    await click('.pb-msk[data-n="ms-bruecke"]');
    expect(doc.querySelector('.pb-sb-leer')!.textContent).toBe('Noch kein Bild vom aktuellen Stand.');
    expect(doc.querySelector('.pb-sb-karten .pb-note')!.textContent).toBe('Noch keine Karte zugeordnet.');
    await click('.pb-sb-zu');
    expect(doc.querySelector('.pb-sb')).toBeNull();
    await click('.pb-erl-h');
    await click('.pb-erl-ms .pb-link');
    expect(doc.querySelector('.pb-sb h2')!.textContent).toBe('MS alt');
    expect(doc.querySelector('.pb-sb-status')!.textContent).toBe('fertig');
    await click('.pb-sb-zu');
    await click('.pb-msk[data-n="ms-verkehr"]');
    await click('.pb-sb-karte');
    expect(doc.querySelector('.pb-sb')).toBeNull();
    expect(hidden('pbApp')).toBe(false);
    expect(doc.querySelector('#pbKrumen [aria-pressed="true"]')!.textContent).toBe('3 Schritte');
  });

  it('N and P on the map: "+ Aufgabe" prefilled from the area (to its lead), "+ Punkt" in the area', async () => {
    const lead = { leitung: 'welt-lead', abteilungen: ['welt'] };
    const map = { ...karte, bereiche: karte.bereiche.map((a) => (a.key === 'welt' ? { ...a, ...lead } : a)) };
    const { app, doc, toProjekt, click, key, tick } = await boot(map as typeof karte);
    app.sessions.set('dddddddd-1111-4111-8111-111111111111', {
      id: 'dddddddd-1111-4111-8111-111111111111',
      name: 'welt-lead',
    });
    const win = doc.defaultView as unknown as { fetch: ReturnType<typeof vi.fn> };
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    win.fetch = vi.fn(async (url: string, o: { body?: string }) => {
      const body = o?.body && typeof o.body === 'string' ? JSON.parse(o.body) : {};
      calls.push({ url, body });
      const data =
        url === '/api/board/entwurf' ? { task: U(7) } : url.endsWith('/punkt') ? { punkt: { name: body.name } } : {};
      return { ok: true, json: async () => ({ success: true, data }) };
    });
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    expect(texts(doc, '#pbKrumen .pb-chip').slice(-2)).toEqual(['+ Aufgabe', '+ Punkt']);
    await key('N');
    const modal = doc.querySelector('.pb-modal') as HTMLElement;
    expect(modal.getAttribute('aria-label')).toBe('+ Aufgabe');
    expect(modal.textContent).toContain('Geht an die Leitung des Bereichs: welt-lead.');
    const selects = [...modal.querySelectorAll('select')] as HTMLSelectElement[];
    const ms = selects.find((s) => [...s.options].some((o) => o.value === 'verkehr'))!;
    expect([...ms.options].map((o) => o.value)).toEqual(['', 'verkehr', 'bruecke']);
    ms.value = 'bruecke';
    (modal.querySelector('input.pb-input') as HTMLInputElement).value = 'Brückengeländer';
    (modal.querySelector('form') as HTMLFormElement).requestSubmit();
    await tick();
    await tick();
    expect(calls.map((c) => c.url)).toEqual([
      '/api/board/entwurf',
      `/api/board/${U(7)}/meilenstein`,
      '/api/board/projekt/neon/beziehung',
      `/api/board/${U(7)}/zuweisen`,
    ]);
    expect(calls[0].body).toMatchObject({ titel: 'Brückengeländer', abt: 'welt', projekt: 'neon' });
    expect(calls[1].body).toEqual({ meilenstein: 'bruecke' });
    expect(calls[2].body).toEqual({ von: `karte:${U(7)}`, art: 'bezieht_sich_auf', nach: 'punkt:bruecke' });
    expect(calls[3].body).toEqual({ an: 'dddddddd-1111-4111-8111-111111111111' });

    calls.length = 0;
    await click('#pbViews button:not([aria-pressed="true"])');
    await toProjekt();
    await click('.pb-ziele [data-n="welt"]');
    await key('p');
    const m2 = doc.querySelector('.pb-modal') as HTMLElement;
    expect(m2.getAttribute('aria-label')).toBe('+ Punkt');
    (m2.querySelector('input.pb-input') as HTMLInputElement).value = 'Kran am Hafen';
    (m2.querySelector('form') as HTMLFormElement).requestSubmit();
    await tick();
    expect(calls).toEqual([
      {
        url: '/api/board/projekt/neon/punkt',
        body: { key: 'kran-am-hafen', name: 'Kran am Hafen', art: 'punkt', bereich: 'welt' },
      },
    ]);
  });
});
