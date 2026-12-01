/**
 * @fileoverview The look stage on the point page (G2a, board-look-ui.js and its hooks in board-seite-ui.js and
 * board-punkt-verlauf-ui.js): the pill per stage (and "abgenommen (älter) · neuer Kandidat" / "· jetzt offen"), the button
 * "✓ Look abnehmen …" (visible only while the newest line is a candidate), the field with a required single picture (the
 * candidate preselected, "Ohne Bild keine Abnahme"), errors (4xx a line, 5xx "Neu versuchen"), "Rückgängig", the marks at the
 * pictures (none for a picture that left the set; the pill names it), pages without a look unchanged, and no innerHTML.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { steckbriefUeberApi } from './board-steckbrief-api.js';
import { seiteHatLook, seiteOf } from '../src/board/board-seite.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-media-ui.js',
  'board-ziel-ui.js',
  'board-steckbrief-ui.js',
  'board-baum-ui.js',
  'board-baum-neu-ui.js',
  'board-baum-ordner-ui.js',
  'board-begriffe-ui.js',
  'board-thema-ui.js',
  'board-punkt-ui.js',
  'board-punkt-verlauf-ui.js',
  'board-seite-ui.js',
  'board-levelkarte-ui.js',
  'board-levelkommentar-ui.js',
  'board-levelzeichnung-ui.js',
  'board-levelseite-ui.js',
  'board-levelkonzept-ui.js',
  'board-seite-level-ui.js',
  'board-look-ui.js',
];
const BILD = 'aaaaaaaa-1111-4111-8111-111111111111';
const BILD2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const GONE = 'cccccccc-3333-4333-8333-333333333333';
const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';
const LOOK_SEITE = [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }];

const node = (key: string, art: string, name: string, over: Record<string, unknown> = {}) => ({
  key,
  id: key,
  art,
  name,
  status: null,
  haupt: true,
  gruppe: null,
  anzahl: 0,
  erledigtTw: false,
  zaehler: { offen: 0, erledigt: 0 },
  bezuege: [],
  kinder: [],
  ...over,
});
const tree = () => ({
  projekt: 'neon',
  name: 'Neon Getaway',
  summe: { punkte: 4, karten: 0, bezuege: 0, stellen: 0 },
  wurzeln: [
    node('bereich:strassen', 'bereich', 'Straßen', { kinder: [node('punkt:str-1', 'meilenstein', 'Autobahn')] }),
    node('bereich:plain', 'bereich', 'Plain', { kinder: [node('punkt:pl-1', 'meilenstein', 'Plain eins')] }),
  ],
});
const eintrag = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  stufe: 'kandidat',
  bild: BILD,
  bildName: 'Tunnel',
  at: new Date().toISOString(),
  autor: 'welt-w2',
  joe: false,
  ...over,
});
const STAND = {
  offen: { stufe: 'offen', aktuell: null, abnahme: null, rueckgaengigBis: null },
  kandidat: { stufe: 'kandidat', aktuell: eintrag(A1), abnahme: null, rueckgaengigBis: null },
  abgenommen: (bis: string | null = null) => ({
    stufe: 'abgenommen',
    aktuell: eintrag(A1, { stufe: 'abgenommen', joe: true, autor: 'Joe', text: 'passt' }),
    abnahme: eintrag(A1, { stufe: 'abgenommen', joe: true, autor: 'Joe', text: 'passt' }),
    rueckgaengigBis: bis,
  }),
};
const profil = (key: string, look: unknown, bilder = true) => ({
  projekt: 'neon',
  key,
  name: key,
  bereich: key === 'pl-1' ? 'plain' : 'strassen',
  status: 'offen',
  joe: null,
  bilder: bilder
    ? {
        autor: 'welt-w2',
        ts: new Date().toISOString(),
        refs: [
          { art: 'datei', pfad: '/x/a.png', kopie: { id: BILD, mime: 'image/png', size: 3 } },
          { art: 'datei', pfad: '/x/b.png', kopie: { id: BILD2, mime: 'image/png', size: 3 } },
        ],
        teile: [
          { name: 'Tunnel', zustand: 'ok', bild: BILD },
          { name: 'Brücke', zustand: 'ok', bild: BILD2 },
        ],
      }
    : null,
  felder: [],
  karten: [],
  kartenTeile: [],
  joeVerlauf: [],
  bilderVerlauf: [],
  eintraege: 1,
  kommentare: [],
  ...(look ? { look } : {}),
});
const sleep = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function boot(
  opt: {
    look?: unknown;
    seite?: unknown;
    bilder?: boolean;
    post?: (url: string, body: any) => { status?: number; fehler?: string; data?: unknown };
  } = {}
) {
  const dom = new JSDOM('<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  const posts: { url: string; body: any }[] = [];
  win.fetch = vi.fn(async (url: string, init: any) => {
    const body = JSON.parse(init?.body ?? '{}');
    posts.push({ url, body });
    const r = opt.post?.(url, body) ?? {};
    if (r.status === 0) throw new Error('offline');
    if (r.fehler || (r.status && r.status >= 400))
      return { ok: false, status: r.status ?? 409, json: async () => ({ success: false, error: r.fehler ?? 'nein' }) };
    return { ok: true, status: 200, json: async () => ({ success: true, data: { id: A2, ...(r.data as object) } }) };
  });
  win.eval(`class CodemanApp {}\n${FILES.map(pub).join('\n')}\nwindow.__App = CodemanApp;`);
  win.HTMLElement.prototype.scrollIntoView = vi.fn();
  const app = Object.create(win.__App.prototype);
  win.app = app;
  app._board = {
    open: true,
    view: 'baum',
    projekt: 'neon',
    karte: {
      projekt: 'neon',
      bereiche: [
        {
          key: 'strassen',
          name: 'Straßen',
          leitung: 'welt',
          meilensteine: [],
          ...(opt.seite === null ? {} : { seite: opt.seite ?? LOOK_SEITE }),
        },
        { key: 'plain', name: 'Plain', leitung: 'welt', meilensteine: [] },
      ],
      ohneBereich: { meilensteine: [], karten: [] },
    },
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon', abteilungen: [] }] },
  };
  app._boardProjekt = () => 'neon';
  app.sessions = new Map();
  app.isBoardEnabled = () => true;
  app._boardZielStufe = () => 2;
  app._api = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
  let look = opt.look;
  const geladen = vi.fn();
  app._apiJson = vi.fn(async (u: string) => {
    if (u.endsWith('/baum')) return tree();
    const ms = /\/meilenstein\/([^/?]+)$/.exec(u);
    if (ms) {
      geladen(ms[1]);
      return profil(decodeURIComponent(ms[1]), look, opt.bilder !== false);
    }
    if (u.includes('/fragen')) return [];
    if (u.includes('/verlauf')) return { eintraege: [] };
    return null;
  });
  steckbriefUeberApi(app);
  app._renderBoardTop = () => {};
  app._renderBoard = () => app._boardRenderBaum();
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app.openBoard = vi.fn(() => {});
  await app._boardBaumLoad();
  const doc = win.document as Document;
  const oeffne = async (key = 'str-1') => {
    app._boardPunktOeffnen(key, { weg: 'none' });
    await sleep(20);
  };
  return { app, win, doc, posts, oeffne, geladen, setze: (l: unknown) => (look = l) };
}
const kopfText = (doc: Document) => doc.querySelector('.pb-look')?.textContent ?? null;
const knopf = (el: Element | null, text: string) =>
  [...(el?.querySelectorAll('button') ?? [])].find((b) => b.textContent === text) as HTMLButtonElement | undefined;

describe('the pill', () => {
  it('offen, Kandidat, abgenommen: one pill each, in the head', async () => {
    for (const [stand, text] of [
      [STAND.offen, 'Look: offen'],
      [STAND.kandidat, 'Look: Kandidat'],
      [STAND.abgenommen(), 'Look: abgenommen'],
    ] as const) {
      const { oeffne, doc } = await boot({ look: stand });
      await oeffne();
      expect(doc.querySelectorAll('.pb-ps-kopf .pb-look'), text).toHaveLength(1);
      expect(doc.querySelector('.pb-look .pb-look-pille')!.textContent).toBe(text);
      expect((doc.querySelector('.pb-look') as HTMLElement).dataset.stufe).toBe(stand.stufe);
    }
  });
  it('an approval and a newer candidate: both, "abgenommen (älter) · neuer Kandidat"', async () => {
    const ab = STAND.abgenommen().abnahme;
    const { oeffne, doc } = await boot({
      look: {
        stufe: 'kandidat',
        aktuell: eintrag(A2, { bild: BILD2, bildName: 'Brücke' }),
        abnahme: ab,
        rueckgaengigBis: null,
      },
    });
    await oeffne();
    expect(doc.querySelectorAll('.pb-look .pb-look-pille')).toHaveLength(2);
    expect(kopfText(doc)).toContain('Look: abgenommen (älter) · neuer Kandidat');
  });
  it('an approval and then offen (lead): "abgenommen (älter) · jetzt offen"', async () => {
    const ab = STAND.abgenommen().abnahme;
    const { oeffne, doc } = await boot({
      look: {
        stufe: 'offen',
        aktuell: eintrag(A2, { stufe: 'offen', bild: undefined, bildName: undefined }),
        abnahme: ab,
        rueckgaengigBis: null,
      },
    });
    await oeffne();
    expect(kopfText(doc)).toContain('Look: abgenommen (älter) · jetzt offen');
  });
  it('the picture is gone from the set: no error, the pill names it from the stored line', async () => {
    const ab = eintrag(A1, { stufe: 'abgenommen', joe: true, bild: GONE, bildName: 'Alter Tunnel' });
    const { oeffne, doc } = await boot({
      look: { stufe: 'abgenommen', aktuell: ab, abnahme: ab, rueckgaengigBis: null },
    });
    await oeffne();
    expect(doc.querySelector('.pb-look .pb-look-pille')!.textContent).toBe('Look: abgenommen · Bild „Alter Tunnel“');
    expect(doc.querySelectorAll('.pb-look-marke')).toHaveLength(0);
  });
});

describe('the button "✓ Look abnehmen …"', () => {
  it('visible while the newest line is a candidate (also with an older approval before it)', async () => {
    const ab = STAND.abgenommen().abnahme;
    for (const look of [
      STAND.kandidat,
      { stufe: 'kandidat', aktuell: eintrag(A2), abnahme: ab, rueckgaengigBis: null },
    ]) {
      const { oeffne, doc } = await boot({ look });
      await oeffne();
      expect(knopf(doc.querySelector('.pb-look'), '✓ Look abnehmen …'), JSON.stringify(look.stufe)).toBeTruthy();
    }
  });
  it('invisible at "offen" (also with an older approval before it) and when the newest line is the approval', async () => {
    const ab = STAND.abgenommen().abnahme;
    for (const look of [
      STAND.offen,
      { stufe: 'offen', aktuell: eintrag(A2, { stufe: 'offen' }), abnahme: ab, rueckgaengigBis: null },
      STAND.abgenommen(),
    ]) {
      const { oeffne, doc } = await boot({ look });
      await oeffne();
      expect(knopf(doc.querySelector('.pb-look'), '✓ Look abnehmen …'), JSON.stringify(look.stufe)).toBeUndefined();
    }
  });
});

describe('the field of the approval', () => {
  const offen = async (look: unknown = STAND.kandidat, opt: Parameters<typeof boot>[0] = {}) => {
    const b = await boot({ look, ...opt });
    await b.oeffne();
    knopf(b.doc.querySelector('.pb-look'), '✓ Look abnehmen …')!.click();
    return b;
  };
  it("lists the point's pictures as a required single choice, the candidate preselected", async () => {
    const { doc } = await offen();
    const pop = doc.querySelector('.pb-look > .pb-look-pop') as HTMLElement;
    expect(pop.getAttribute('role')).toBe('dialog');
    const radios = [...pop.querySelectorAll('input[type=radio]')] as HTMLInputElement[];
    expect(radios.map((r) => r.value)).toEqual([BILD, BILD2]);
    expect(radios.map((r) => r.checked)).toEqual([true, false]);
    expect(pop.textContent).toContain('Tunnel (Kandidat)');
    expect(knopf(pop, 'Abnehmen')!.disabled).toBe(false);
  });
  it('a candidate whose picture left the set: nothing chosen, "Abnehmen" is off until one is picked', async () => {
    const { doc, win } = await offen({ ...STAND.kandidat, aktuell: eintrag(A1, { bild: GONE }) });
    const pop = doc.querySelector('.pb-look-pop') as HTMLElement;
    expect(knopf(pop, 'Abnehmen')!.disabled).toBe(true);
    const r = pop.querySelectorAll('input[type=radio]')[1] as HTMLInputElement;
    r.checked = true;
    r.dispatchEvent(new win.Event('change', { bubbles: true }));
    expect(knopf(pop, 'Abnehmen')!.disabled).toBe(false);
  });
  it('without pictures at the point: "Ohne Bild keine Abnahme", the button stays off', async () => {
    const { doc } = await offen(STAND.kandidat, { bilder: false });
    const pop = doc.querySelector('.pb-look-pop') as HTMLElement;
    expect(pop.querySelectorAll('input[type=radio]')).toHaveLength(0);
    const hinweis = pop.querySelector('.pb-look-leer') as HTMLElement;
    expect(hinweis.hidden).toBe(false);
    expect(hinweis.textContent).toBe('Ohne Bild keine Abnahme.');
    expect(knopf(pop, 'Abnehmen')!.disabled).toBe(true);
  });
  it('sends stufe abgenommen with the picture and the sentence, then reloads the profile and closes', async () => {
    const { doc, posts, app, geladen } = await offen();
    const vorher = geladen.mock.calls.length;
    (doc.querySelector('.pb-look-satz') as HTMLInputElement).value = '  so ist es gut ';
    knopf(doc.querySelector('.pb-look-pop'), 'Abnehmen')!.click();
    await sleep(20);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain('/api/board/projekt/neon/meilenstein/str-1/look');
    expect(posts[0].body).toEqual({ stufe: 'abgenommen', bild: BILD, text: 'so ist es gut' });
    expect(doc.querySelector('.pb-look-pop')).toBeNull();
    expect(app._boardToast).toHaveBeenCalledWith('Look abgenommen.');
    expect(geladen.mock.calls.length).toBeGreaterThan(vorher);
  });
  it('a refusal (4xx) is a line in the field, the field stays, the button stays "Abnehmen"', async () => {
    const { doc } = await offen(STAND.kandidat, {
      post: () => ({ status: 400, fehler: 'bild: kein Bild dieses Punkts' }),
    });
    const pop = doc.querySelector('.pb-look-pop') as HTMLElement;
    knopf(pop, 'Abnehmen')!.click();
    await sleep(20);
    const fehler = pop.querySelector('.pb-km-fehler') as HTMLElement;
    expect(fehler.hidden).toBe(false);
    expect(fehler.textContent).toBe('Nicht gespeichert: bild: kein Bild dieses Punkts');
    expect(knopf(pop, 'Abnehmen')).toBeTruthy();
    expect(knopf(pop, 'Neu versuchen')).toBeUndefined();
  });
  it('a failure (5xx or no network) offers "Neu versuchen", which sends again', async () => {
    for (const status of [503, 0]) {
      let n = 0;
      const { doc, posts } = await offen(STAND.kandidat, { post: () => (++n === 1 ? { status } : {}) });
      const pop = doc.querySelector('.pb-look-pop') as HTMLElement;
      knopf(pop, 'Abnehmen')!.click();
      await sleep(20);
      expect(pop.querySelector('.pb-km-fehler')!.textContent).toMatch(/^Nicht gespeichert: /);
      const nochmal = knopf(pop, 'Neu versuchen')!;
      expect(nochmal, String(status)).toBeTruthy();
      expect(nochmal.disabled).toBe(false);
      nochmal.click();
      await sleep(20);
      expect(posts).toHaveLength(2);
      expect(doc.querySelector('.pb-look-pop')).toBeNull();
    }
  });
  it('"Abbrechen" and Escape close it without a request', async () => {
    const { doc, posts, win } = await offen();
    knopf(doc.querySelector('.pb-look-pop'), 'Abbrechen')!.click();
    expect(doc.querySelector('.pb-look-pop')).toBeNull();
    knopf(doc.querySelector('.pb-look'), '✓ Look abnehmen …')!.click();
    doc
      .querySelector('.pb-look-pop')!
      .dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(doc.querySelector('.pb-look-pop')).toBeNull();
    expect(posts).toHaveLength(0);
  });
});

describe('"Rückgängig"', () => {
  it('while the server allows it: in the pill, takes the approval back, then the profile is read again', async () => {
    const bis = new Date(Date.now() + 3_600_000).toISOString();
    const { oeffne, doc, posts, geladen } = await boot({ look: STAND.abgenommen(bis) });
    await oeffne();
    const vorher = geladen.mock.calls.length;
    knopf(doc.querySelector('.pb-look'), 'Rückgängig')!.click();
    await sleep(20);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain(`/api/board/projekt/neon/meilenstein/str-1/look/${A1}/zurueck`);
    expect(geladen.mock.calls.length).toBeGreaterThan(vorher);
  });
  it('not offered without `rueckgaengigBis` or when it has passed', async () => {
    for (const bis of [null, new Date(Date.now() - 1000).toISOString()]) {
      const { oeffne, doc } = await boot({ look: STAND.abgenommen(bis) });
      await oeffne();
      expect(knopf(doc.querySelector('.pb-look'), 'Rückgängig')).toBeUndefined();
    }
  });
  it("the server's refusal is shown in the toast", async () => {
    const bis = new Date(Date.now() + 3_600_000).toISOString();
    const { oeffne, doc, app } = await boot({
      look: STAND.abgenommen(bis),
      post: () => ({ status: 409, fehler: 'schon bearbeitet' }),
    });
    await oeffne();
    knopf(doc.querySelector('.pb-look'), 'Rückgängig')!.click();
    await sleep(20);
    expect(app._boardToast).toHaveBeenCalledWith('Nicht zurückgenommen: schon bearbeitet');
  });
});

describe('marks at the pictures', () => {
  const marken = (doc: Document, id: string) =>
    [...doc.querySelectorAll(`.pb-seite-bild[data-bild="${id}"] .pb-look-marke`)].map((e) => e.textContent);
  it('the candidate\'s picture carries "Kandidat", the other none', async () => {
    const { oeffne, doc } = await boot({ look: STAND.kandidat });
    await oeffne();
    expect(marken(doc, BILD)).toEqual(['Kandidat']);
    expect(marken(doc, BILD2)).toEqual([]);
  });
  it('the approved picture "✓ abgenommen"', async () => {
    const { oeffne, doc } = await boot({ look: STAND.abgenommen() });
    await oeffne();
    expect(marken(doc, BILD)).toEqual(['✓ abgenommen']);
  });
  it('an older approval "abgenommen (älter)", the newer candidate on another picture "Kandidat"', async () => {
    const ab = STAND.abgenommen().abnahme;
    const { oeffne, doc } = await boot({
      look: {
        stufe: 'kandidat',
        aktuell: eintrag(A2, { bild: BILD2, bildName: 'Brücke' }),
        abnahme: ab,
        rueckgaengigBis: null,
      },
    });
    await oeffne();
    expect(marken(doc, BILD)).toEqual(['abgenommen (älter)']);
    expect(marken(doc, BILD2)).toEqual(['Kandidat']);
  });
  it('the buttons of the pictures stay as they are (comment, change request)', async () => {
    const { oeffne, doc } = await boot({ look: STAND.kandidat });
    await oeffne();
    const akt = doc.querySelector('.pb-seite-bild .pb-seite-akt')!;
    expect([...akt.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Kommentar', '✎ Änderung wünschen']);
  });
});

describe('pages without a look stay as they were', () => {
  it('no `stand` at the kopf: no pill, no mark, no button, even if the data carried a `look`', async () => {
    const { oeffne, doc } = await boot({ look: STAND.kandidat, seite: [{ baustein: 'kopf' }, { baustein: 'bilder' }] });
    await oeffne();
    expect(doc.querySelector('.pb-look')).toBeNull();
    expect(doc.querySelector('.pb-look-marke')).toBeNull();
    expect(doc.querySelector('.pb-look-abnehmen')).toBeNull();
  });
  it('the standard page (an area without `seite`): none', async () => {
    const { oeffne, doc } = await boot({ look: STAND.kandidat, seite: null });
    await oeffne();
    expect(doc.querySelector('.pb-look')).toBeNull();
  });
  it('the page has the option but the profile has no `look` (the server found none for the point): nothing', async () => {
    const { oeffne, doc } = await boot({});
    await oeffne();
    expect(doc.querySelector('.pb-look')).toBeNull();
    expect(doc.querySelectorAll('.pb-seite-bild').length).toBeGreaterThan(0);
  });
  it("another area's point (plain) shows none", async () => {
    const { oeffne, doc } = await boot({ look: STAND.kandidat });
    await oeffne('pl-1');
    expect(doc.querySelector('.pb-look')).toBeNull();
  });
});

describe('twin and rules', () => {
  it("the browser's boardSeiteHatLook agrees with the server's seiteHatLook on the same lists", async () => {
    const { win } = await boot();
    const hat = (win as any).eval('boardSeiteHatLook');
    const listen: unknown[] = [
      [{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }],
      [{ baustein: 'kopf' }, { baustein: 'bilder' }],
      [{ baustein: 'bilder', stand: 'look' }],
      [{ baustein: 'kopf', stand: 'abgenommen' }],
      'standard',
      'level',
    ];
    for (const raw of listen) {
      const seite = seiteOf(raw, []).seite ?? [];
      // what the server sends the browser is the checked list
      expect(hat(JSON.parse(JSON.stringify(seite))), JSON.stringify(raw)).toBe(seiteHatLook(seite));
    }
    expect(hat(null)).toBe(false);
    expect(hat(undefined)).toBe(false);
  });
  it('no innerHTML in the module, and none is set while the head, the field and the marks are built', async () => {
    expect(pub('board-look-ui.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/);
    const { oeffne, doc, win } = await boot({ look: STAND.kandidat });
    const spur = vi.fn();
    Object.defineProperty(win.Element.prototype, 'innerHTML', { configurable: true, get: () => '', set: spur });
    await oeffne();
    knopf(doc.querySelector('.pb-look'), '✓ Look abnehmen …')!.click();
    expect(doc.querySelector('.pb-look-pop')).toBeTruthy();
    expect(spur).not.toHaveBeenCalled();
  });
  it('a text from the server (a picture name, an author) is text, never markup', async () => {
    const boese = '<img src=x onerror=alert(1)>';
    const { oeffne, doc } = await boot({
      look: { ...STAND.kandidat, aktuell: eintrag(A1, { bild: GONE, bildName: boese }) },
    });
    await oeffne();
    expect(doc.querySelector('.pb-look img')).toBeNull();
    expect(kopfText(doc)).toContain(boese);
  });
  it('touch sizes: the buttons are `pb-btn` (44 px) and a choice row is 44 px', () => {
    const css = pub('board.css');
    expect(css).toMatch(/\.pb-btn \{[^}]*min-height: 44px;/);
    expect(css).toMatch(/\.pb-look-wahl \{[^}]*min-height: 44px;/);
    expect(css).toMatch(/\.pb-look-satz \{[^}]*min-height: 44px;/);
    const src = pub('board-look-ui.js');
    expect(src).toContain("'pb-btn pb-look-rueck'");
    expect(src).toContain("'pb-btn primary pb-look-abnehmen'");
    expect(src).toContain("'pb-btn primary pb-look-senden'");
    // on a phone the field is a sheet at the bottom
    expect(css).toMatch(/@media \(max-width: 699px\) \{\s*\.pb-look > \.pb-look-pop \{\s*position: fixed;/);
  });
  it('the script is loaded after the page blocks', () => {
    const html = pub('index.html');
    expect(html.indexOf('board-look-ui.js')).toBeGreaterThan(html.indexOf('board-seite-level-ui.js'));
    expect(html.indexOf('board-look-ui.js')).toBeGreaterThan(html.indexOf('board-seite-ui.js'));
  });
});
