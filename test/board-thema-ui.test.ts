/**
 * @fileoverview A theme in the Steckbrief (board-thema-ui.js): text state pill, "Stimmt so" (asked
 * twice, sends the `fassung`, 409 reloads), field links that jump in the tree, terms in field texts
 * (not the theme's own), Joe's words and the timeline, "Fragen dazu" as a history with one entry
 * type per art; in the tree the badge and the "Text" pill. Fixtures follow plan-projektbaum-v4-vertrag §0-§4.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const FILES = [
  'board-ui.js',
  'board-plan-ui.js',
  'board-media-ui.js',
  'board-ziel-ui.js',
  'board-steckbrief-ui.js',
  'board-baum-ui.js',
  'board-begriffe-ui.js',
  'board-thema-ui.js',
];

const feld = (key: string, label: string, wert: string | null, teile?: unknown[]) => ({
  key,
  label,
  aktuell:
    wert === null ? null : { wert, autor: 'gameplay-leitung', ts: '2026-11-30T07:00:00Z', ...(teile ? { teile } : {}) },
  verlauf: [],
});

const steckbrief = (over: Record<string, unknown> = {}) => ({
  projekt: 'neon',
  key: 'vg-gegenverkehr',
  name: 'Gegenverkehr',
  bereich: 'verkehr',
  status: 'offen',
  joe: null,
  bilder: null,
  bilderVerlauf: [],
  joeVerlauf: [],
  kartenTeile: [],
  felder: [
    feld('kurz', 'Kurz gesagt', 'Autos kommen entgegen.'),
    feld('genauer', 'Genauer', 'Nur im Brems-Slalom, nicht in Überholzonen, siehe Gegenverkehr.', [
      'Nur im ',
      { ziel: 'punkt:vg-slalom', wort: 'Brems-Slalom', name: 'Der Brems-Slalom', art: 'unterpunkt' },
      ', nicht in ',
      { ziel: null, wort: 'Überholzonen', hinweis: 'Link ins Leere: vg-ueberholzone' },
      ', siehe Gegenverkehr.',
    ]),
    feld('beispiel', 'Am Beispiel Level 7', null),
  ],
  konzept: null,
  entscheide: [],
  karten: [],
  eintraege: 3,
  thema: true,
  alias: ['Gegenfahrbahn'],
  textStand: 'entwurf',
  fassung: 'f-123',
  zustaendig: { rolle: 'leitung', session: null, name: 'gameplay-leitung' },
  joeWorte: [
    {
      ref: 'entscheid:480f3feb',
      ts: '2026-11-29T21:05:00Z',
      text: 'zeig das mit einem Beispiel',
      quelle: 'Entscheidung 480f3feb',
    },
    { ref: 'kommentar:xx', ts: '2026-11-30T07:00:00Z', text: null, quelle: 'Kommentar' },
    { ref: 'kommentar:weg', ts: null, text: null, quelle: null },
    { ref: 'entscheid:offen1', ts: '2026-11-30T07:05:00Z', text: null, quelle: 'Entscheidung offen1', offen: true },
    {
      ref: 'entscheid:agent1',
      ts: '2026-11-30T07:10:00Z',
      text: null,
      quelle: 'Entscheidung agent1',
      erfasst: { text: 'Gegenverkehr nur im Slalom', von: 'welt-w2', herkunft: 'session' },
    },
    {
      ref: 'entscheid:imp',
      ts: '2026-11-30T07:20:00Z',
      text: null,
      quelle: null,
      erfasst: { text: 'aus dem Import', von: null, herkunft: 'import' },
    },
  ],
  beispielLevel: { key: 'lv-07', name: 'Level 7' },
  links: [
    {
      id: 'text:abc',
      richtung: 'aus',
      art: 'verweist',
      artName: 'verweist auf',
      ziel: 'punkt:vg-slalom',
      zielName: 'Brems-Slalom',
      zielArt: 'unterpunkt',
      herkunft: 'text',
      quelle: 'genauer',
      bestaetigt: null,
    },
    {
      id: 'text:def',
      richtung: 'ein',
      art: 'verweist',
      artName: 'erwähnt in',
      ziel: null,
      zielName: null,
      herkunft: 'text',
      quelle: 'kurz',
      bestaetigt: null,
      hinweis: 'Link ins Leere: x',
    },
  ],
  ...over,
});

const fragen = [
  {
    art: 'entscheidung',
    id: '45c3756b-1111-4222-8333-444455556666',
    task: 'b'.repeat(8) + '-1111-4222-8333-444455556666',
    ts: '2026-11-30T07:30:00Z',
    frage: 'Nur im <b>Brems-Slalom</b>?',
    optionen: [
      { key: 'a', text: 'Nur im Slalom' },
      { key: 'b', text: 'Auch in Überholzonen' },
    ],
    antwort: { text: 'Nur im Slalom', option: 'a', ts: '2026-11-30T07:31:00Z', quelle: 'browser-ui' },
  },
  {
    art: 'abnahme',
    id: 'ab123456-1111-4222-8333-444455556666',
    task: 'c'.repeat(8),
    ts: '2026-11-30T08:00:00Z',
    frage: 'Passt das Bild?',
  },
  { art: 'chat', id: 'ch1', ts: '2026-11-30T09:00:00Z', frage: 'später' },
];

function boot(
  sb: Record<string, unknown>,
  post: (url: string, init: any) => any = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) })
) {
  const dom = new JSDOM(`<!doctype html><body><div id="host"></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(post);
  win.eval(`class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp;`);
  const app = Object.create(win.__App.prototype);
  app._board = {
    open: true,
    view: 'baum',
    list: { cards: [], projekte: [{ key: 'neon', name: 'Neon' }] },
    steckbrief: { key: 'vg-gegenverkehr', data: sb, error: null },
    begriffe: {
      liste: [
        {
          alias: 'Überholzonen',
          knoten: 'punkt:vg-ueberholzone',
          name: 'Überholzone',
          kurz: 'Zone zum Überholen',
          textStand: 'luecke',
        },
        { alias: 'Gegenverkehr', knoten: 'punkt:vg-gegenverkehr', name: 'Gegenverkehr', kurz: 'eigener' },
      ],
    },
    fragen: { 'punkt:vg-gegenverkehr': { liste: fragen } },
  };
  app._boardProjekt = () => 'neon';
  app._apiJson = vi.fn(async () => null);
  app._boardToast = vi.fn();
  app._renderBoard = vi.fn();
  app._boardSteckbriefLoad = vi.fn();
  app._boardBaumGoto = vi.fn();
  const wrap = app._boardSteckbriefEl() as HTMLElement;
  win.document.getElementById('host').append(wrap);
  return { app, win, doc: win.document as Document, wrap };
}

describe('theme profile', () => {
  it('shows the badge, the text state pill, who is responsible and the aliases', () => {
    const { wrap } = boot(steckbrief());
    const kopf = wrap.querySelector('.pb-thema-kopf')!;
    expect(kopf.textContent).toContain('Thema');
    expect(kopf.querySelector('.stand-entwurf')!.textContent).toBe('Text: Entwurf, unbestätigt');
    expect(wrap.querySelector('.pb-thema-zustaendig')!.textContent).toBe('Zuständig: gameplay-leitung (Leitung)');
    expect(wrap.querySelector('.pb-thema-alias')!.textContent).toContain('Gegenfahrbahn');
  });

  it('joe_ok: pill says so and there is no "Stimmt so"; a milestone without thema shows none of it', () => {
    const ok = boot(steckbrief({ textStand: 'joe_ok' }));
    expect(ok.wrap.querySelector('.stand-joe_ok')!.textContent).toBe('Joe: stimmt so');
    expect(ok.wrap.querySelector('.pb-stimmt')).toBeNull();
    const plain = boot(steckbrief({ thema: false }));
    expect(plain.wrap.querySelector('.pb-thema-kopf')).toBeNull();
    expect(plain.wrap.querySelector('.pb-thema-fragen')).toBeNull();
  });

  it('"Stimmt so" asks twice, then posts the fassung the browser read', async () => {
    const { wrap, win, app } = boot(steckbrief());
    const btn = wrap.querySelector('.pb-stimmt') as HTMLButtonElement;
    btn.click();
    expect(win.fetch).not.toHaveBeenCalled();
    expect(btn.textContent).toBe('Wirklich? Tippen = ja');
    btn.click();
    await vi.waitFor(() => expect(win.fetch).toHaveBeenCalled());
    const [url, init] = win.fetch.mock.calls[0];
    expect(url).toBe('/api/board/projekt/neon/punkt/vg-gegenverkehr/stimmt');
    expect(init.headers['X-Codeman-Board-Ui']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({ fassung: 'f-123' });
    await vi.waitFor(() => expect(app._boardSteckbriefLoad).toHaveBeenCalled());
    expect(app._boardToast.mock.calls[0][0]).toContain('Keine Freigabe für Merge');
  });

  it('a 409 (text changed) says so, reloads the profile and keeps the button', async () => {
    const { wrap, app } = boot(steckbrief(), async () => ({
      ok: false,
      status: 409,
      json: async () => ({ success: false, error: 'Der Text hat sich inzwischen geändert' }),
    }));
    const btn = wrap.querySelector('.pb-stimmt') as HTMLButtonElement;
    btn.click();
    btn.click();
    await vi.waitFor(() => expect(app._boardToast).toHaveBeenCalled());
    expect(app._boardToast.mock.calls[0][0]).toContain('Der Text hat sich inzwischen geändert');
    expect(app._boardSteckbriefLoad).toHaveBeenCalled();
    expect(btn.disabled).toBe(false);
  });

  it("field links jump in the tree; a dead link is marked; terms unfold except the theme's own", () => {
    const { wrap, app } = boot(steckbrief());
    const link = wrap.querySelector('.pb-textlink') as HTMLButtonElement;
    expect(link.textContent).toBe('Brems-Slalom');
    link.click();
    expect(app._boardBaumGoto).toHaveBeenCalledWith('punkt:vg-slalom');
    const leer = wrap.querySelector('.pb-link-leer') as HTMLElement;
    expect(leer.textContent).toBe('Überholzonen');
    expect(leer.title).toBe('Link ins Leere: vg-ueberholzone');
    expect(link.title).toBe('Der Brems-Slalom');
    expect(wrap.querySelector('.pb-sb-felder dt:nth-of-type(3)')!.textContent).toBe('Am Beispiel Level 7');
    const ver = [...wrap.querySelectorAll('.pb-thema-link button')] as HTMLButtonElement[];
    expect(ver.map((v) => v.textContent)).toEqual([
      '↗ verweist auf: Brems-SlalomText · genauer · unterpunkt',
      '↗ erwähnt in: Link ins Leere: xText · kurz',
    ]);
    expect(ver[1].disabled).toBe(true);
    ver[0].click();
    expect(app._boardBaumGoto).toHaveBeenLastCalledWith('punkt:vg-slalom');
    // "Gegenverkehr" in the text is the theme's own term: no card; the dead-link word is no term hit either
    expect(wrap.querySelectorAll('.pb-sb-felder .pb-begriff').length).toBe(0);
  });

  it('a term of ANOTHER theme in a plain field text unfolds', () => {
    const sb = steckbrief({ thema: false, felder: [feld('kurz', 'Kurz', 'In Überholzonen gibt es das nicht.')] });
    const { wrap } = boot(sb);
    const t = wrap.querySelector('.pb-sb-felder .pb-begriff') as HTMLButtonElement;
    expect(t.textContent).toBe('Überholzonen');
  });

  it("Joe's words come only from his clicks; without wording the text says why", () => {
    const { wrap } = boot(steckbrief());
    const worte = [...wrap.querySelectorAll('.pb-thema-wort')];
    expect(worte.length).toBe(4);
    expect(worte[0].textContent).toContain('„zeig das mit einem Beispiel“');
    expect(worte[1].textContent).toContain('Nicht von Joe bestätigt.');
    expect(worte[2].textContent).toContain('Die Quelle gibt es nicht mehr.');
    // an open question is neither "not confirmed" nor a missing source
    expect(worte[3].textContent).toContain('Noch nicht beantwortet.');
    expect(worte[3].textContent).not.toContain('Nicht von Joe bestätigt.');
    expect(wrap.querySelector('.pb-thema-joe')!.textContent).not.toContain('Gegenverkehr nur im Slalom');
    expect(wrap.querySelector('.pb-thema-joe')!.textContent).not.toContain('aus dem Import');
  });

  it("what others recorded has its own section: who and how, no quotation marks, never under Joe's words", () => {
    const { wrap } = boot(steckbrief());
    const sec = wrap.querySelector('.pb-thema-erfasst')!;
    expect(sec.querySelector('h3')!.textContent).toBe('Erfasst von anderen');
    const e = [...sec.querySelectorAll('.pb-thema-erfasst-e')];
    expect(e.map((x) => x.querySelector('small')!.textContent)).toEqual([
      'Erfasst von welt-w2 (Agent)',
      'Erfasst von unbekannt (Import)',
    ]);
    expect(e[0].querySelector('p')!.textContent).toBe('Gegenverkehr nur im Slalom');
    expect(sec.textContent).not.toMatch(/[„“"]/);
    // the section follows Joe's words
    const h = [...wrap.querySelectorAll('h3')].map((x) => x.textContent);
    expect(h.indexOf('Erfasst von anderen')).toBe(h.indexOf('Joes Wort') + 1);
  });

  it('only recorded-by-others entries: no "Joes Wort" section at all; text stays text', () => {
    const sb = steckbrief({
      joeWorte: [
        {
          ref: 'entscheid:a',
          ts: '2026-11-30T07:10:00Z',
          text: null,
          quelle: 'E',
          erfasst: { text: '<b>x</b>', von: 'a', herkunft: 'extraktor' },
        },
      ],
    });
    const { wrap } = boot(sb);
    expect(wrap.querySelector('.pb-thema-joe')).toBeNull();
    const p = wrap.querySelector('.pb-thema-erfasst-e p')!;
    expect(p.textContent).toBe('<b>x</b>');
    expect(p.querySelector('b')).toBeNull();
    expect(wrap.querySelector('.pb-thema-erfasst-e small')!.textContent).toBe('Erfasst von a (Extraktor)');
  });

  it('the timeline marks recorded-by-others apart and uses the same words without wording', () => {
    const { wrap } = boot(steckbrief());
    const zeit = [...wrap.querySelectorAll('.pb-thema-zeitleiste li')];
    const klassen = zeit.map((li) => li.className);
    expect(klassen.filter((k) => k === 'pb-zeit-erfasst').length).toBe(2);
    const erf = zeit.filter((li) => li.className === 'pb-zeit-erfasst').map((li) => li.textContent);
    expect(erf[0]).toContain('Erfasst von welt-w2 (Agent)');
    expect(erf[0]).toContain('Gegenverkehr nur im Slalom');
    expect(erf.join('')).not.toMatch(/[„“]/);
    const joe = zeit.filter((li) => li.className === 'pb-zeit-joe').map((li) => li.textContent);
    expect(joe.some((t) => t?.includes('Nicht von Joe bestätigt.'))).toBe(true);
    expect(joe.some((t) => t?.includes('Die Quelle gibt es nicht mehr.'))).toBe(true);
    const offen = joe.filter((t) => t?.includes('Noch nicht beantwortet.'));
    expect(offen.length).toBe(1);
    expect(offen[0]).not.toContain('Nicht von Joe bestätigt.');
    expect(joe.some((t) => t?.includes('„zeig das mit einem Beispiel“'))).toBe(true);
  });

  it('"Fragen dazu": one entry type per art, unknown art as a line, answers marked Joe only from the browser, no HTML', () => {
    const { wrap } = boot(steckbrief());
    const e = [...wrap.querySelectorAll('.pb-verlauf-e')];
    expect(e.map((x) => x.className.replace('pb-verlauf-e ', ''))).toEqual([
      'art-entscheidung',
      'art-abnahme',
      'pb-verlauf-e',
    ]);
    expect(e[0].querySelector('.pb-verlauf-frage')!.textContent).toBe('Nur im <b>Brems-Slalom</b>?');
    expect(e[0].querySelector('b')!.textContent).toContain('Entscheidung 45c3756b');
    expect(e[0].querySelector('li.gewaehlt')!.textContent).toBe('a: Nur im Slalom');
    expect(e[0].querySelector('.pb-verlauf-antwort.joe small')!.textContent).toContain('Joe');
    expect(e[1].textContent).toContain('Noch keine Antwort.');
    expect(e[2].textContent).toBe('chat ch1');
    expect(wrap.querySelector('.pb-thema-fragen h3')!.textContent).toBe('Fragen dazu (3)');
  });

  it("an answer that did not come from the browser is not Joe's", () => {
    const f = [{ ...fragen[0], antwort: { text: 'x', option: 'a', ts: '2026-11-30T07:31:00Z', quelle: 'api' } }];
    const sb = steckbrief();
    const { wrap, app } = boot(sb);
    app._board.fragen['punkt:vg-gegenverkehr'] = { liste: f };
    const again = app._boardSteckbriefEl() as HTMLElement;
    expect(again.querySelector('.pb-verlauf-antwort.joe')).toBeNull();
    expect(again.querySelector('.pb-verlauf-antwort small')!.textContent).toContain('direkter API-Aufruf');
    expect(wrap).not.toBeNull();
  });
});

describe('theme in the tree', () => {
  it('a themed row carries the badge and the state; a Text relation shows "Text"', () => {
    const dom = new JSDOM(`<!doctype html><body><div id="problemBoard"><div id="pbToast"></div></div></body>`, {
      url: 'http://localhost/',
      runScripts: 'outside-only',
    });
    const win = dom.window as any;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-ziel-ui.js', 'board-baum-ui.js'].map(read).join('\n')}\nwindow.__App = CodemanApp;`
    );
    const app = Object.create(win.__App.prototype);
    const n = (key: string, art: string, name: string, over: Record<string, unknown> = {}) => ({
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
    const tree = {
      projekt: 'neon',
      name: 'N',
      summe: { punkte: 1, karten: 0, bezuege: 1, stellen: 0 },
      wurzeln: [
        n('bereich:verkehr', 'bereich', 'Verkehr', {
          kinder: [
            n('punkt:vg', 'meilenstein', 'Gegenverkehr', {
              thema: true,
              textStand: 'joe_ok',
              bezuege: [
                {
                  id: 'r',
                  richtung: 'aus',
                  art: 'verweist',
                  artName: 'verweist auf',
                  ziel: 'punkt:x',
                  zielName: 'X',
                  zielKnoten: 'punkt:x',
                  herkunft: 'text',
                  bestaetigt: true,
                  warum: null,
                },
              ],
            }),
          ],
        }),
      ],
    };
    app._board = { open: true, view: 'baum', list: { cards: [] } };
    app._boardProjekt = () => 'neon';
    app._apiJson = vi.fn(async () => tree);
    app._renderBoardTop = () => {};
    app._renderBoard = () => app._boardRenderBaum();
    return app._boardBaumLoad().then(() => {
      app._boardBaumToggle('punkt:vg');
      const doc = win.document as Document;
      const row = doc.querySelector('.pb-baum-row[data-key="punkt:vg"]')!;
      expect(row.querySelector('.pb-thema-badge')!.textContent).toBe('Thema');
      expect(row.querySelector('.stand-joe_ok')!.textContent).toBe('Joe: stimmt so');
      expect([...doc.querySelectorAll('.bezug-zeile .pb-pill')].map((p) => p.textContent)).toContain('Text');
    });
  });
});
