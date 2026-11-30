/**
 * @fileoverview Section bar, wiki excerpts and proposals in the Steckbrief (board-plus-ui.js,
 * contract §8-§10): the pure mini Markdown, the bar with jumps, "Aus dem Wiki · Stand …" read only
 * and without HTML, proposals apart with a confirm button.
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
  'board-wege-ui.js',
  'board-plus-ui.js',
];

const sb = (over: Record<string, unknown> = {}) => ({
  projekt: 'neon',
  key: 'lv-07',
  name: 'Level 7',
  bereich: 'level',
  status: 'offen',
  joe: null,
  bilder: null,
  bilderVerlauf: [],
  joeVerlauf: [],
  kartenTeile: [],
  felder: [],
  konzept: null,
  entscheide: [],
  karten: [],
  eintraege: 1,
  thema: false,
  ...over,
});

function boot(
  data: Record<string, unknown>,
  post: (u: string, i: any) => any = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) })
) {
  const dom = new JSDOM(`<!doctype html><body><div id="host"></div></body>`, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.fetch = vi.fn(post);
  win.eval(
    `class CodemanApp {}\n${FILES.map(read).join('\n')}\nwindow.__App = CodemanApp; window.__md = boardMiniMarkdown; window.__stand = boardWikiStand;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = { open: true, view: 'baum', list: { cards: [] }, steckbrief: { key: 'lv-07', data, error: null } };
  app._boardProjekt = () => 'neon';
  app._boardToast = vi.fn();
  app._renderBoard = vi.fn();
  app._boardSteckbriefLoad = vi.fn();
  app._boardBaumGoto = vi.fn();
  const wrap = app._boardSteckbriefEl() as HTMLElement;
  win.document.getElementById('host').append(wrap);
  return {
    app,
    win,
    doc: win.document as Document,
    wrap,
    md: win.__md as (t: string) => any[],
    stand: win.__stand as (m: unknown) => string | null,
  };
}

describe('boardMiniMarkdown', () => {
  it('paragraphs, lists, headings; nothing else becomes markup', async () => {
    const { md } = boot(sb());
    expect(md('# Titel\n\nErste Zeile\nzweite Zeile\n\n- a\n- b\n* c\n\n1. eins\n2) zwei\nNachsatz')).toEqual([
      { typ: 'kopf', text: 'Titel' },
      { typ: 'p', text: 'Erste Zeile zweite Zeile' },
      { typ: 'ul', items: ['a', 'b', 'c'] },
      { typ: 'ol', items: ['eins', 'zwei'] },
      { typ: 'p', text: 'Nachsatz' },
    ]);
    expect(md('<img src=x onerror=alert(1)> [x](javascript:1)')).toEqual([
      { typ: 'p', text: '<img src=x onerror=alert(1)> [x](javascript:1)' },
    ]);
    expect(md('')).toEqual([]);
  });
  it('the page time: ISO, epoch seconds or milliseconds', () => {
    const { stand } = boot(sb());
    expect(stand('2026-11-30T09:00:00Z')).toBe('2026-11-30T09:00:00Z');
    expect(stand(1795000000)).toBe(new Date(1795000000 * 1000).toISOString());
    expect(stand(1795000000000)).toBe(new Date(1795000000000).toISOString());
    expect(stand(null)).toBeNull();
  });
});

describe('section bar', () => {
  const abschnitte = {
    liste: [
      { von: 0, bis: 300, art: 'U', name: 'Überholzone', thema: 'vg-ueberholzone' },
      { von: 300, bis: 650, art: 'B', thema: 'vg-slalom' },
      { von: 650, bis: 700, art: 'K' },
    ],
    ts: 't',
    autor: 'a',
  };

  it('one tap target per section, as wide as the stretch is long; a tap jumps to the theme', () => {
    const { wrap, app } = boot(sb({ abschnitte }));
    expect(wrap.querySelector('.pb-abschn h3')!.textContent).toBe('Verkehr in Level 7');
    const s = [...wrap.querySelectorAll('.pb-abschn-s')] as HTMLButtonElement[];
    expect(s.map((x) => x.textContent)).toEqual(['U', 'B', 'K']);
    expect(s.map((x) => x.style.flexGrow)).toEqual(['300', '350', '50']);
    s[1].click();
    expect(app._boardBaumGoto).toHaveBeenCalledWith('punkt:vg-slalom');
    expect(s[2].disabled).toBe(true); // no theme
    expect(s[0].title).toContain('Überholzone');
  });
  it('no sections: no bar; a broken entry is left out', () => {
    expect(boot(sb()).wrap.querySelector('.pb-abschn')).toBeNull();
    const { wrap } = boot(
      sb({
        abschnitte: {
          liste: [
            { von: 5, bis: 5, art: 'U' },
            { von: 0, bis: 10, art: 'E' },
          ],
        },
      })
    );
    expect([...wrap.querySelectorAll('.pb-abschn-s')].map((x) => x.textContent)).toEqual(['E']);
  });
});

describe('wiki excerpt', () => {
  it('shows page, section, date; paragraphs and lists as text; no HTML; "veraltet" when told', () => {
    const wiki = [
      {
        pfad: 'Neon/Plan.md',
        abschnitt: 'Gegenverkehr',
        text: '## Regel\nAutos <b>kommen</b> entgegen.\n\n- nur im Slalom\n- nicht in Überholzonen',
        sha256: 'x',
        mtime: '2026-11-29T10:00:00Z',
        ts: 't',
        autor: 'a',
        veraltet: true,
      },
    ];
    const { wrap } = boot(sb({ wiki }));
    const sec = wrap.querySelector('.pb-wiki')!;
    expect(sec.querySelector('h3')!.textContent).toMatch(/^Aus dem Wiki · Stand /);
    expect(sec.querySelector('.pb-wiki-quelle')!.textContent).toContain('Neon/Plan.md · Gegenverkehr');
    expect(sec.querySelector('.pb-wiki-veraltet')!.textContent).toBe('veraltet');
    expect(sec.querySelector('.pb-wiki-hinweis')!.textContent).toBe('Seite seitdem geändert');
    expect(sec.querySelector('.pb-wiki-kopf')!.textContent).toBe('Regel');
    expect(sec.querySelector('.pb-wiki-text p:not(.pb-wiki-kopf)')!.textContent).toBe('Autos <b>kommen</b> entgegen.');
    expect(sec.querySelector('b')).toBeNull();
    expect([...sec.querySelectorAll('li')].map((l) => l.textContent)).toEqual([
      'nur im Slalom',
      'nicht in Überholzonen',
    ]);
    expect(sec.textContent).toContain('Nur gelesen');
    expect(sec.querySelector('a, img, input, button')).toBeNull();
  });
  it('names who filed the excerpt, as text; no author, no line', () => {
    const base = { pfad: 'a.md', abschnitt: 'x', text: 't', mtime: '2026-11-29T10:00:00Z' };
    const { wrap } = boot(
      sb({
        wiki: [
          { ...base, autor: 'gameplay-leitung' },
          { ...base, abschnitt: 'y', autor: '<b>x</b>' },
          { ...base, abschnitt: 'z' },
        ],
      })
    );
    const a = [...wrap.querySelectorAll('.pb-wiki')].map((s) => s.querySelector('.pb-wiki-autor')?.textContent ?? null);
    expect(a).toEqual(['abgelegt von gameplay-leitung', 'abgelegt von <b>x</b>', null]);
    expect(wrap.querySelector('.pb-wiki-autor b')).toBeNull();
  });

  it('current excerpt without the flag has no "veraltet"; none: no section', () => {
    const { wrap } = boot(sb({ wiki: [{ pfad: 'a.md', abschnitt: 'x', text: 't', mtime: 1795000000 }] }));
    expect(wrap.querySelector('.pb-wiki-veraltet')).toBeNull();
    expect(boot(sb()).wrap.querySelector('.pb-wiki')).toBeNull();
  });
});

describe('proposals', () => {
  const v = [
    {
      id: 'ber:abc123',
      von: 'karte:1a874519-1111-4222-8333-444455556666',
      nach: 'punkt:vg-slalom',
      art: 'bezieht_sich_auf',
      artName: 'bezieht sich auf',
      herkunft: 'berechnet',
      bestaetigt: false,
      vonName: 'Neue Strecken L6 bis L10',
      vonArt: 'karte',
      treffer: 'Slalom',
      warum: 'Titel nennt „Slalom“',
    },
    {
      id: 'ber:def456',
      von: 'entscheid:45c3756b',
      nach: 'punkt:vg-slalom',
      art: 'bezieht_sich_auf',
      artName: 'bezieht sich auf',
      herkunft: 'berechnet',
      bestaetigt: false,
      vonName: 'Nur im Slalom?',
      vonArt: 'entscheidung',
      treffer: 'Slalom',
      warum: 'Titel nennt „Slalom“',
    },
  ];

  it('listed apart with "Vorschlag", the other end named; a card jumps, a decision does not', () => {
    const { wrap, app } = boot(sb({ vorschlaege: v }));
    expect(wrap.querySelector('.pb-vorschlaege h3')!.textContent).toBe('Vorschläge (2)');
    const rows = [...wrap.querySelectorAll('.pb-vorschlag')];
    expect(rows[0].querySelector('.pb-pill')!.textContent).toBe('Vorschlag');
    expect(rows.map((r) => r.querySelector('.pb-link')!.textContent)).toEqual([
      'Karte: Neue Strecken L6 bis L10',
      'Entscheidung: Nur im Slalom?',
    ]);
    expect(rows[0].querySelector('.pb-vorschlag-warum')!.textContent).toBe('Titel nennt „Slalom“');
    (rows[0].querySelector('.pb-link') as HTMLButtonElement).click();
    expect(app._boardBaumGoto).toHaveBeenCalledWith('karte:1a874519-1111-4222-8333-444455556666');
    expect((rows[1].querySelector('.pb-link') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Bestätigen and Ablehnen post to their routes, then the profile reloads', async () => {
    for (const [cls, was, text] of [
      ['.pb-vorschlag-ok', 'bestaetigen', 'Bestätigt'],
      ['.pb-vorschlag-ab', 'ablehnen', 'Abgelehnt'],
    ]) {
      const { wrap, win, app } = boot(sb({ vorschlaege: v }));
      (wrap.querySelector(cls) as HTMLButtonElement).click();
      await vi.waitFor(() => expect(win.fetch).toHaveBeenCalled());
      const [url, init] = win.fetch.mock.calls[0];
      expect(url).toBe(`/api/board/projekt/neon/beziehung/ber%3Aabc123/${was}`);
      expect(init.method).toBe('POST');
      expect(init.headers['X-Codeman-Board-Ui']).toBe('1');
      await vi.waitFor(() => expect(app._boardSteckbriefLoad).toHaveBeenCalled());
      expect(app._boardToast.mock.calls[0][0]).toContain(text);
    }
  });

  it('a refusal (not your area) says so and keeps both buttons', async () => {
    const { wrap, app } = boot(sb({ vorschlaege: v }), async () => ({
      ok: false,
      status: 403,
      json: async () => ({ success: false, error: 'Das darf nur die Leitung' }),
    }));
    const ok = wrap.querySelector('.pb-vorschlag-ok') as HTMLButtonElement;
    const ab = wrap.querySelector('.pb-vorschlag-ab') as HTMLButtonElement;
    ab.click();
    await vi.waitFor(() => expect(app._boardToast).toHaveBeenCalled());
    expect(app._boardToast.mock.calls[0][0]).toContain('Das darf nur die Leitung');
    expect([ok.disabled, ab.disabled]).toEqual([false, false]);
    expect(app._boardSteckbriefLoad).not.toHaveBeenCalled();
  });

  it('no proposals: no section', () => {
    expect(boot(sb()).wrap.querySelector('.pb-vorschlaege')).toBeNull();
  });
});
