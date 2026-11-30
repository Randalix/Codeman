/**
 * @fileoverview Board consolidation K1: two tabs ("Für dich", "Baum"), the board opens in the tree,
 * the card (Stufe 3) has no answer buttons and only a line "wartet auf dich → Für dich", every old
 * entry into the project view lands in the tree, and the mark `● n` in the tree, the number at the
 * tab and the filter of "Für dich" come from ONE set (Review W2/W3).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const BOARD_FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-pruef-ui.js',
  'board-comment-ui.js',
  'board-media-ui.js',
  'board-decision-ui.js',
  'board-fuerdich-ui.js',
  'board-ziel-ui.js',
  'board-steckbrief-ui.js',
  'board-baum-ui.js',
  'board-baum-ordner-ui.js',
  'board-punkt-ui.js',
  'board-punkt-verlauf-ui.js',
];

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
const abn = (ts: string) => ({ art: 'abnahme', text: 'Sind die Ringe weg?', ts, id: 'n2' });
const makeCards = () => [
  card(1, { category: 'wait', wartet: abn('2026-11-29T09:00:00Z') }),
  card(2, {
    category: 'wait',
    wartet: { art: 'entscheidung', text: 'Welche Farbe?', ts: '2026-11-29T09:30:00Z', id: 'e1' },
  }),
  card(3),
  card(5, { abt: 'auto', category: 'wait', wartet: abn('2026-11-29T10:30:00Z') }),
];

const node = (key: string, art: string, name: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key.split('~')[0],
  art,
  name,
  status: null,
  haupt: true,
  punktArt: null,
  artName: null,
  thema: false,
  textStand: null,
  gruppe: null,
  anzahl: 0,
  erledigtTw: false,
  zaehler: { offen: 0, erledigt: 0 },
  bezuege: [],
  kinder: [],
  ...over,
});
const kk = (n: number, over: Record<string, unknown> = {}) =>
  node(`karte:${U(n)}`, 'karte', `Karte ${n}`, { status: 'run', ...over });
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 3, karten: 4, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:welt', 'bereich', 'Welt', {
      kinder: [
        node('punkt:verkehr', 'meilenstein', 'Verkehr', { kinder: [kk(1), kk(2)] }),
        node('punkt:bruecke', 'meilenstein', 'Brücke', {
          // A ↗ copy of card 1 (a relation ties it here): never counted.
          kinder: [kk(3), { ...kk(1), key: `karte:${U(1)}~punkt:bruecke`, haupt: false }],
        }),
        node('ordner:ziele', 'ordner', 'Ziele', {
          kinder: [
            // A link into the folder to card 1, which lives at "Verkehr": a ↗ row, never counted again.
            node('ablage:a1', 'verweis', 'Karte 1', { haupt: false, ziel: `karte:${U(1)}` }),
            kk(5),
          ],
        }),
      ],
    }),
    node('bereich:auto', 'bereich', 'Autos', {
      kinder: [node('punkt:autos', 'meilenstein', 'Autos')],
    }),
  ],
});

const karte = {
  projekt: 'neon',
  name: 'Neon Getaway',
  quelle: 'vorlaeufig',
  bereiche: [
    {
      key: 'welt',
      name: 'Welt',
      kurz: 'Welt',
      farbe: '#4ade80',
      bautAuf: [],
      meilensteine: [{ key: 'verkehr', name: 'Verkehr' }],
    },
    { key: 'auto', name: 'Autos', kurz: 'Autos', farbe: '#bc8cff', bautAuf: [], meilensteine: [] },
  ],
  ohneBereich: { meilensteine: [], karten: [] },
  pfeile: [],
  releasePfad: [],
  zuordnung: {
    [U(1)]: { meilenstein: 'verkehr', bereich: 'welt', herkunft: 'board' },
    [U(2)]: { meilenstein: 'verkehr', bereich: 'welt', herkunft: 'board' },
    [U(3)]: { meilenstein: 'bruecke', bereich: 'welt', herkunft: 'board' },
  },
  erledigt: { state: 'nur-board', tage: 14, karten: [] },
};

const detail = (task: string, cards: ReturnType<typeof makeCards>) => {
  const c = cards.find((x) => x.task === task) ?? cards[0];
  const wartetAbn = c.wartet?.art === 'abnahme';
  return {
    card: c,
    flow: {
      waitNodeId: wartetAbn ? 'n2' : null,
      notes: [],
      nodes: wartetAbn
        ? [
            {
              id: 'n2',
              station: 'abnahme',
              ts: '2026-11-29T09:00:00Z',
              title: 'Abnahme',
              refs: [],
              parents: [],
              lane: 0,
              state: 'wait',
              anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?' },
              pruefpunkte: [
                { id: 'p1', text: 'Ringe weg?', urteil: { wert: 'ok', quelle: 'browser-ui', weg: 'domain' } },
                {
                  id: 'p2',
                  text: 'Kurve fahrbar?',
                  urteil: { wert: 'nachbessern', text: 'zu eng', quelle: 'browser-ui' },
                },
              ],
            },
          ]
        : [
            {
              id: 'm0',
              station: 'befund',
              ts: '2026-11-29T08:00:00Z',
              title: 'Befund',
              joe: 'Läuft.',
              refs: [],
              parents: [],
              lane: 0,
            },
          ],
    },
    kommentare: [],
    entscheidungen:
      c.wartet?.art === 'entscheidung'
        ? [
            {
              id: 'e1',
              ts: '2026-11-29T09:30:00Z',
              frage: 'Welche Farbe?',
              optionen: [
                { key: 'a', text: 'Blau' },
                { key: 'b', text: 'Schwarz' },
              ],
              empfehlung: null,
              refs: [],
              antwort: null,
              autor: { name: 'w2', session: 's' },
            },
          ]
        : [],
  };
};

async function boot(opts: { baum?: boolean; cards?: ReturnType<typeof makeCards>; treeData?: () => unknown } = {}) {
  const dom = new JSDOM(`<!doctype html><body></body>`, { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.requestAnimationFrame = (f: () => void) => setTimeout(f, 0);
  const files = opts.baum === false ? BOARD_FILES.filter((f) => !/baum|punkt/.test(f)) : BOARD_FILES;
  win.eval(`class CodemanApp {}\n${files.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  const cards = opts.cards ?? makeCards();
  app.sessions = new Map();
  const baumData = opts.treeData ?? tree;
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return {
        tw: { state: 'ok', fetchedAt: 0 },
        cards,
        projekte: [{ key: 'neon', name: 'Neon' }],
        standard: 'neon',
      };
    if (url.startsWith('/api/board/projekt/neon/karte')) return karte;
    if (url.startsWith('/api/board/projekt/neon/baum')) return baumData();
    return detail(decodeURIComponent(url.split('/').pop()!), cards);
  });
  win.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: {} }) }));
  app.openBoard();
  const tick = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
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
  const tab = (t: string) => [...doc.querySelectorAll('#pbViews button')].find((b) => b.textContent!.startsWith(t))!;
  const row = (k: string) => doc.querySelector(`.pb-baum-row[data-key="${k}"]`) as HTMLElement | null;
  const marke = (k: string) => row(k)?.querySelector('.pb-baum-wartet') as HTMLElement | null;
  return { app, doc, win, key, click, tick, tab, row, marke, cards };
}
const hidden = (doc: Document, id: string) => (doc.getElementById(id) as HTMLElement).hidden;

describe('K1 – two tabs, start in the tree', () => {
  it('the switch has exactly "Für dich" (with the number) and "Baum"', async () => {
    const { doc } = await boot();
    const tabs = [...doc.querySelectorAll('#pbViews button')];
    expect(tabs.map((t) => t.firstChild!.textContent)).toEqual(['Für dich', 'Baum']);
    expect(tabs[0].querySelector('.pb-n')!.textContent).toBe('3');
    expect(tabs[1].getAttribute('aria-pressed')).toBe('true');
    expect(tabs[0].getAttribute('aria-pressed')).toBe('false');
  });

  it('the board opens in the tree', async () => {
    const { app, doc } = await boot();
    expect(app._board.view).toBe('baum');
    expect(hidden(doc, 'pbBaum')).toBe(false);
    expect(hidden(doc, 'pbFuer')).toBe(true);
  });

  it('without the tree module the board opens at "Für dich" (no empty view)', async () => {
    const { app, doc } = await boot({ baum: false });
    expect(app._board.view).toBe('fuer');
    expect([...doc.querySelectorAll('#pbViews button')].map((t) => t.firstChild!.textContent)).toEqual(['Für dich']);
    expect(hidden(doc, 'pbFuer')).toBe(false);
  });

  it('a notification opens "Für dich", also when the board was closed', async () => {
    const { app, doc, tick } = await boot();
    app.closeBoard();
    expect(app._boardAusMeldung('/board/neon')).toBe(true);
    await tick();
    expect(app._board.view).toBe('fuer');
    expect(hidden(doc, 'pbFuer')).toBe(false);
    // …and an open board in the tree switches too.
    await app._boardSetView('baum');
    expect(app._boardAusMeldung('/board/neon')).toBe(true);
    expect(app._board.view).toBe('fuer');
  });

  it('a state left on the old project view (Stufe 1 or 2) is shown as the tree', async () => {
    const { app, doc, tick } = await boot();
    app._board.view = 'projekt';
    app._board.zielStufe = 1;
    app._renderBoard();
    await tick();
    expect(app._board.view).toBe('baum');
    expect(hidden(doc, 'pbBaum')).toBe(false);
    app._board.view = 'projekt';
    app._board.zielStufe = 2;
    app._board.zielBereich = 'welt';
    app._renderBoard();
    await tick();
    expect(app._board.view).toBe('baum');
    expect(app._board.baum.sel).toBe('bereich:welt');
  });

  it('a request for the project view lands in the tree (no tab, no state)', async () => {
    const { app, tick } = await boot();
    app._boardSetView('fuer');
    await tick();
    app._boardSetView('projekt');
    await tick();
    expect(app._board.view).toBe('baum');
  });
});

describe('K1 – the card (Stufe 3)', () => {
  async function toCard(task = U(1)) {
    const b = await boot();
    await b.app._boardBaumZeigenKarte(task);
    await b.tick();
    await b.click([...b.doc.querySelectorAll('.pb-baum-pane button')].find((x) => x.textContent === 'Karte öffnen')!);
    return b;
  }

  it('opens from the profile: one way back "← Baum", no zoom, no level crumbs', async () => {
    const { app, doc } = await toCard();
    expect(app._board.view).toBe('projekt');
    expect(app._board.zielStufe).toBe(3);
    expect(hidden(doc, 'pbApp')).toBe(false);
    const nav = doc.getElementById('pbKrumen') as HTMLElement;
    expect(nav.hidden).toBe(false);
    expect([...nav.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['← Baum']);
    expect(nav.querySelector('.pb-zoom')).toBeNull();
    expect(nav.textContent).not.toMatch(/Bereiche|Meilensteine|Schritte/);
  });

  it('has no Abnehmen, Nachbessern, decision or verdict buttons; one line "wartet auf dich → Für dich"', async () => {
    const { doc } = await toCard();
    const texte = [...doc.querySelectorAll('#problemBoard button')].map((b) => b.textContent);
    expect(texte.some((t) => /^Abnehmen/.test(t!))).toBe(false);
    expect(texte.some((t) => /^Nachbessern/.test(t!) || /^Zurück an/.test(t!))).toBe(false);
    expect(doc.getElementById('pbHeadApprove')).toBeNull();
    expect(doc.getElementById('pbReason')).toBeNull();
    expect((doc.getElementById('pbEnts') as HTMLElement).hidden).toBe(true);
    expect(doc.querySelector('#pbEnts')!.children).toHaveLength(0);
    const zeile = doc.querySelector('#pbHead .pb-wartet-zeile')!;
    expect(zeile.textContent).toContain('⚑ wartet auf dich: Abnahme');
    expect(zeile.querySelector('button')!.textContent).toBe('→ Für dich');
  });

  it("shows the check points to read: text, verdict, Joe's sentence; every button is only a display", async () => {
    const { doc, app } = await toCard();
    app._board.nid = 'n2';
    app._renderBoard();
    const punkte = [...doc.querySelectorAll('#pbDetail .pb-pruef-punkt')];
    expect(punkte.map((p) => p.querySelector('.pb-pruef-text')!.textContent)).toEqual(['Ringe weg?', 'Kurve fahrbar?']);
    expect(punkte[0].querySelector('[aria-pressed="true"]')!.getAttribute('data-wert')).toBe('ok');
    expect(punkte[1].querySelector('[aria-pressed="true"]')!.getAttribute('data-wert')).toBe('nachbessern');
    expect(punkte[1].querySelector('.pb-pruef-satz')!.textContent).toBe('zu eng');
    const knoepfe = [...doc.querySelectorAll('#pbDetail .pb-pruef button')] as HTMLButtonElement[];
    expect(knoepfe.length).toBeGreaterThan(0);
    expect(knoepfe.every((b) => b.disabled)).toBe(true);
    expect(doc.querySelector('#pbDetail .pb-pruef textarea')).toBeNull();
  });

  it('"→ Für dich" opens "Für dich" at exactly this card, the whole queue (no filter)', async () => {
    const { app, doc, click } = await toCard(U(2));
    expect(doc.querySelector('#pbHead .pb-wartet-zeile')!.textContent).toContain('Frage „Welche Farbe?“');
    await click('#pbHead .pb-wartet-zeile button');
    expect(app._board.view).toBe('fuer');
    expect(app._board.task).toBe(U(2));
    expect(app._board.fuerFilter).toBeNull();
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 2');
    expect(doc.querySelector('.pb-fuer-filter')).toBeNull();
    expect(doc.querySelector('.pb-fuer-zn.joe')!.textContent).toBe('3warten auf dich');
  });

  it('"Für dich" has all the verdict buttons the card lost (active on the open request)', async () => {
    const { app, click, doc, tab } = await boot();
    await click(tab('Für dich'));
    expect(app._board.task).toBe(U(1));
    const knoepfe = [...doc.querySelectorAll('.pb-fuer-card .pb-pruef-btn')] as HTMLButtonElement[];
    expect(knoepfe).toHaveLength(6);
    expect(knoepfe.every((b) => !b.disabled)).toBe(true);
    expect(doc.getElementById('pbFuerApprove')).not.toBeNull();
  });

  it('a card nothing waits for has no line', async () => {
    const { doc } = await toCard(U(3));
    expect(doc.querySelector('#pbHead .pb-wartet-zeile')).toBeNull();
  });

  it('Escape and "-" lead back into the tree, to the card\'s node', async () => {
    for (const k of ['Escape', '-']) {
      const { app, doc, key } = await toCard();
      await key(k);
      expect(app._board.view).toBe('baum');
      expect(app._board.baum.sel).toBe(`karte:${U(1)}`);
      expect(hidden(doc, 'pbBaum')).toBe(false);
    }
  });

  it('"← Baum" does the same', async () => {
    const { app, click, doc } = await toCard();
    await click(doc.querySelector('#pbKrumen .pb-karte-zurueck')!);
    expect(app._board.view).toBe('baum');
    expect(app._board.baum.sel).toBe(`karte:${U(1)}`);
  });

  it('"Kommt von": the area and the milestone lead to their nodes in the tree', async () => {
    const { app, doc, click } = await toCard();
    const geist = [...doc.querySelectorAll('#pbList .pb-geist')] as HTMLElement[];
    expect(geist.map((g) => g.firstChild!.textContent)).toEqual(['Bereich: Welt', 'Meilenstein: Verkehr']);
    await click(geist[1]);
    expect(app._board.view).toBe('baum');
    expect(app._board.baum.sel).toBe('punkt:verkehr');
  });
});

describe('K1 – every old entry lands in the tree or on the card', () => {
  it('"Für dich" → "im Baum zeigen" selects the card\'s node', async () => {
    const { app, click, doc } = await boot();
    await click(doc.querySelectorAll('#pbViews button')[0]);
    const link = doc.querySelector('.pb-fuer-link') as HTMLElement;
    expect(link.textContent).toBe('im Baum zeigen →');
    await click(link);
    expect(app._board.view).toBe('baum');
    expect(app._board.baum.sel).toBe(`karte:${U(1)}`);
    expect(doc.querySelector('.pb-baum-row.sel')!.getAttribute('data-key')).toBe(`karte:${U(1)}`);
  });

  it('a card the tree has no row for lands on its milestone, else its area', async () => {
    const { app, tick } = await boot();
    await app._boardBaumZeigenKarte(U(9));
    await tick();
    expect(app._board.view).toBe('baum');
    app._board.karte.zuordnung[U(9)] = { meilenstein: 'verkehr', bereich: 'welt', herkunft: 'board' };
    await app._boardBaumZeigenKarte(U(9));
    expect(app._board.baum.sel).toBe('punkt:verkehr');
    app._board.karte.zuordnung[U(8)] = { meilenstein: null, bereich: 'welt', herkunft: null };
    await app._boardBaumZeigenKarte(U(8));
    expect(app._board.baum.sel).toBe('bereich:welt');
  });

  it('_boardZielGo(1) and (2, area[, mark]) select a node in the tree, (3) opens the card', async () => {
    const { app, tick } = await boot();
    app._boardZielGo(1);
    await tick();
    expect(app._board.view).toBe('baum');
    app._boardZielGo(2, 'auto');
    await tick();
    expect(app._board.baum.sel).toBe('bereich:auto');
    app._boardZielGo(2, 'welt', null, U(2));
    await tick();
    expect(app._board.baum.sel).toBe(`karte:${U(2)}`);
    app._boardZielGo(3, 'welt', U(3));
    await tick();
    expect(app._board.view).toBe('projekt');
    expect(app._board.zielStufe).toBe(3);
    expect(app._board.task).toBe(U(3));
  });

  it('the tree\'s "Karte öffnen" and the point page\'s card links open the card as before', async () => {
    const { app, doc, tick } = await boot();
    app._board.baum.seite = null;
    app._boardPunktZurKarte(U(3));
    await tick();
    expect(app._board.view).toBe('projekt');
    expect(app._board.task).toBe(U(3));
    expect(hidden(doc, 'pbApp')).toBe(false);
  });

  it('a saved plan in the card view opens as its card (board-plan-ui)', async () => {
    const src = read('board-plan-ui.js');
    // Both ways in (saving a plan, picking a search hit) keep the card: Stufe 3, never a level.
    expect(src.match(/if \(b\.view === 'projekt'\) b\.zielStufe = 3;/g)).toHaveLength(2);
  });

  it('a search hit while the card view shows opens that card', async () => {
    const { app, tick } = await boot();
    app._boardZielGo(3, 'welt', U(1));
    await tick();
    expect(app._board.view).toBe('projekt');
    expect(app._board.task).toBe(U(1));
  });
});

describe('K1 – one source for the number, the mark and the filter', () => {
  it('the number at the tab is the size of the set of waiting tasks, not narrowed by a filter', async () => {
    const { app, doc, tab, tick } = await boot();
    expect([...app._boardWartendeTasks()].sort()).toEqual([U(1), U(2), U(5)]);
    expect(tab('Für dich').querySelector('.pb-n')!.textContent).toBe('3');
    app._boardFuerOeffnen({ filter: { knoten: 'punkt:verkehr', name: 'Verkehr' } });
    await tick();
    expect(tab('Für dich').querySelector('.pb-n')!.textContent).toBe('3');
    expect(doc.querySelector('.pb-fuer-zn.joe')!.textContent).toBe('2warten auf dich');
  });

  it('a mark at every row with waiting cards: Karten of the subtree, ↗ copies and folder links not counted', async () => {
    const { app, marke, row } = await boot();
    for (const k of ['punkt:verkehr', 'punkt:bruecke', 'ordner:ziele']) app._board.baum.offen.add(k);
    app._renderBoard();
    expect(marke('bereich:welt')!.textContent).toBe('● 3');
    expect(marke('punkt:verkehr')!.textContent).toBe('● 2');
    expect(marke('punkt:verkehr')!.title).toBe('2 Karten warten auf dich');
    expect(marke('punkt:bruecke')).toBeNull();
    expect(marke('ordner:ziele')!.textContent).toBe('● 1');
    expect(marke('ordner:ziele')!.title).toBe('1 Karte wartet auf dich');
    // The link row and the card's own rows.
    expect(row('ablage:a1')!.querySelector('.pb-baum-wartet')).toBeNull();
    expect(marke(`karte:${U(1)}`)!.textContent).toBe('● 1');
    expect(marke(`karte:${U(1)}~punkt:bruecke`)).toBeNull();
    expect(marke('bereich:auto')).toBeNull();
    const mk = marke('punkt:verkehr')!;
    expect(mk.tagName).toBe('BUTTON');
    expect(mk.tabIndex).toBe(-1);
  });

  it("the folder number is the mark (the server's `wartet` of the folder is no longer shown)", async () => {
    const { row, app } = await boot({
      treeData: () => {
        const t = tree();
        (t.wurzeln[0].kinder[2] as any).wartet = 7;
        return t;
      },
    });
    expect(row('ordner:ziele')!.textContent).not.toContain('7');
    expect(row('ordner:ziele')!.querySelector('.pb-baum-wartet')!.textContent).toBe('● 1');
    expect(app._boardBaumWartet('ordner:ziele').size).toBe(1);
  });

  it('mark = length of the filtered queue for the same node (every node of the tree)', async () => {
    const { app, tick } = await boot();
    for (const key of [
      'bereich:welt',
      'punkt:verkehr',
      'punkt:bruecke',
      'ordner:ziele',
      'bereich:auto',
      `karte:${U(2)}`,
    ]) {
      app._boardFuerOeffnen({ filter: { knoten: key, name: key } });
      await tick();
      expect(app._boardFuerQueue().length).toBe(app._boardBaumWartet(key).size);
    }
  });

  it('a click on the mark keeps the selection and opens "Für dich" narrowed to the node', async () => {
    const { app, click, marke, doc } = await boot();
    await click(marke('punkt:verkehr')!);
    expect(app._board.view).toBe('fuer');
    expect(app._board.baum.sel).not.toBe('punkt:verkehr');
    expect(app._board.fuerFilter).toEqual({ knoten: 'punkt:verkehr', name: 'Verkehr' });
    expect(doc.querySelector('.pb-fuer-filter')!.textContent).toBe('nur: Verkehr ✕');
    expect([...doc.querySelectorAll('.pb-fuer-mini b')].map((b) => b.textContent)).toEqual(['Karte 1', 'Karte 2']);
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 1');
  });

  it('the filter holds only { knoten, name }; its set is worked out at every render', async () => {
    const cards = makeCards();
    const { app, tick, click, marke, doc } = await boot({ cards });
    await click(marke('punkt:verkehr')!);
    expect(Object.keys(app._board.fuerFilter).sort()).toEqual(['knoten', 'name']);
    // A card under the node starts to wait after the click: it appears without a new click.
    cards.find((c) => c.task === U(3))!.wartet = abn('2026-11-29T11:00:00Z') as never;
    app._board.baum.idx.byKey.get('punkt:verkehr').node.kinder.push(kk(3));
    app._renderBoard();
    await tick();
    expect(app._boardFuerQueue().map((c: any) => c.task)).toEqual([U(1), U(2), U(3)]);
    expect([...doc.querySelectorAll('.pb-fuer-mini b')].map((b) => b.textContent)).toEqual([
      'Karte 1',
      'Karte 2',
      'Karte 3',
    ]);
  });

  it('✕ lifts the filter and shows the whole queue', async () => {
    const { app, click, marke, doc } = await boot();
    await click(marke('punkt:verkehr')!);
    await click('.pb-fuer-filter');
    expect(app._board.fuerFilter).toBeNull();
    expect(doc.querySelector('.pb-fuer-filter')).toBeNull();
    expect(doc.querySelectorAll('.pb-fuer-mini')).toHaveLength(3);
  });

  it('a node that is gone lifts the filter with a toast', async () => {
    const { app, click, marke, doc, tick } = await boot();
    await click(marke('punkt:verkehr')!);
    app._boardToast = vi.fn();
    const t = tree();
    t.wurzeln[0].kinder.shift();
    app._apiJson = vi.fn(async (url: string) =>
      url.includes('/baum') ? t : url === '/api/board' ? app._board.list : detail(U(1), app._board.list.cards)
    );
    await app._boardBaumLoad();
    app._renderBoard();
    await tick();
    expect(app._board.fuerFilter).toBeNull();
    expect(app._boardToast).toHaveBeenCalledWith('Filter aufgehoben: Verkehr gibt es nicht mehr');
    expect(doc.querySelectorAll('.pb-fuer-mini')).toHaveLength(3);
  });

  it('an empty filtered queue says so and offers "alle zeigen"', async () => {
    const cards = makeCards();
    const { app, click, marke, doc, tick } = await boot({ cards });
    await click(marke('punkt:verkehr')!);
    cards[0].wartet = null as never;
    cards[1].wartet = null as never;
    app._board.list.cards = cards;
    app._boardFuerPick();
    app._renderBoard();
    await tick();
    expect(doc.querySelector('.pb-fuer-fertig h2')!.textContent).toBe('Hier wartet nichts mehr.');
    expect(doc.querySelector('.pb-fuer-filter')!.textContent).toBe('nur: Verkehr ✕');
    // The tab still counts the whole queue.
    expect(app._boardWartendeTasks().size).toBe(1);
    await click('.pb-fuer-alle');
    expect(app._board.fuerFilter).toBeNull();
    expect(doc.querySelector('.pb-fuer-card h2')!.textContent).toBe('Karte 5');
  });

  it('only the mark sets the filter: the tab lifts it, also when "Für dich" is already open', async () => {
    const { app, click, marke, doc, tab } = await boot();
    await click(marke('punkt:verkehr')!);
    expect(app._board.fuerFilter).not.toBeNull();
    await click(tab('Für dich'));
    expect(app._board.fuerFilter).toBeNull();
    expect(doc.querySelectorAll('.pb-fuer-mini')).toHaveLength(3);
    // From the tree through the tab: no filter either.
    await click(marke('punkt:verkehr') ?? tab('Baum'));
    await click(tab('Baum'));
    await click(tab('Für dich'));
    expect(app._board.fuerFilter).toBeNull();
  });

  it('j/k, "Weiter" and "← Vorige Frage" work on the filtered queue', async () => {
    const { app, click, marke, key } = await boot();
    await click(marke('punkt:verkehr')!);
    expect(app._board.task).toBe(U(1));
    await key('j');
    expect(app._board.task).toBe(U(2));
    await key('j');
    expect(app._board.task).toBe(U(1));
    await key('k');
    expect(app._board.task).toBe(U(2));
  });

  it('the profile and the point page carry the line "● n Karten warten auf dich → Für dich" with the same filter', async () => {
    const { app, click, doc, tick } = await boot();
    app._boardBaumSelect('punkt:verkehr', true);
    await tick();
    const zeile = doc.querySelector('.pb-baum-pane .pb-wartet-knoten')!;
    expect(zeile.textContent).toBe('● 2 Karten warten auf dich → Für dich');
    app._boardPunktOeffnen('verkehr');
    await tick();
    const kopf = doc.querySelector('.pb-ps-kopf .pb-wartet-knoten')!;
    expect(kopf.textContent).toBe('● 2 Karten warten auf dich → Für dich');
    await click(kopf.querySelector('button')!);
    expect(app._board.view).toBe('fuer');
    expect(app._board.fuerFilter).toEqual({ knoten: 'punkt:verkehr', name: 'Verkehr' });
    // A node nothing waits under has no line.
    app._boardSetView('baum');
    await tick();
    app._boardBaumSelect('punkt:bruecke', true);
    await tick();
    expect(doc.querySelector('.pb-baum-pane .pb-wartet-knoten')).toBeNull();
  });

  it('a project switch drops the filter (its node belongs to the old tree)', async () => {
    const { app, click, marke, tick } = await boot();
    await click(marke('punkt:verkehr')!);
    app._boardSetProjekt('andere', true);
    await tick();
    expect(app._board.fuerFilter).toBeNull();
  });
});
