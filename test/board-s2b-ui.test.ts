/**
 * @fileoverview The state of EVERY picture of a look candidate and of Joe's approval (Stand-Sperren S2b; board-look-ui.js `boardLookStaendeEl`, the cell of the
 * approval matrix in board-abnahme-ui.js) in jsdom: all pictures of a candidate with their own state line, "Stand fehlt" for an older line without `bilder` (nothing
 * guessed), the reason of a picture without code, where the state came from (K19: "Stand vom Bild (hochgeladen <Datum>)" / "Stand nachgereicht beim Kandidaten
 * <Datum>, nicht an das Bild gebunden" in the warning colour, the date in local time WITH its zone), "Arbeitsbaum nicht geprüft" for a handed-in state and never
 * "dirty" read from "Snapshot von", up to 8 pictures in the matrix cell, and text only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-stand-ui.js', 'board-look-ui.js', 'board-abnahme-ui.js'].map(pub).join('\n')}\nwindow.__f = { staende: boardLookStaendeEl, datum: boardLookDatum, text: boardBildStandText };\nwindow.__App = CodemanApp;`
  );
  return win;
}
const H40 = (c: string) => c.repeat(40);
const B = (n: number) => `c0c0c0c0-1111-4222-8333-${String(n).padStart(12, '0')}`;
const stand = (o: Record<string, unknown> = {}) => ({
  sha: H40('a'),
  head_sha: H40('a'),
  branch: 'feat/x',
  repo: 'neon',
  dirty: false,
  bild_sha256: 'c'.repeat(64),
  quelle: 'sidecar',
  devRef: null,
  inDev: null,
  geprueftAm: '2026-12-04T21:00:00.000Z',
  ...o,
});
const nachg = (o: Record<string, unknown> = {}) => ({
  sha: H40('b'),
  branch: 'feat/x',
  repo: 'neon',
  devRef: 'origin/dev',
  inDev: true,
  geprueftAm: '2026-12-04T21:00:00.000Z',
  dirty: null,
  quelle: 'nachgereicht',
  ...o,
});
const zeilen = (el: Element) => [...el.querySelectorAll('.pb-bild-stand-zeile')].map((z) => z.textContent);

describe('S2b display: every picture of a candidate with its own state', () => {
  it('two pictures: each has its name and its line, the heading names the entry', () => {
    const win = boot();
    const el = win.__f.staende(
      {
        id: 'l1',
        stufe: 'kandidat',
        bild: B(1),
        bilder: [
          {
            bild: B(1),
            bildName: 'Heck links',
            stand: stand(),
            herkunft: { art: 'bild', at: '2026-12-03T08:00:00.000Z' },
          },
          {
            bild: B(2),
            bildName: 'Heck rechts',
            ohneStand: { grund: 'Konzeptbild' },
            herkunft: { art: 'bild', at: '2026-12-03T08:00:00.000Z' },
          },
        ],
      },
      'Kandidat'
    );
    expect(el.querySelector('.pb-look-staende-titel').textContent).toBe('Kandidat');
    const namen = [...el.querySelectorAll('.pb-bild-stand-name')].map((n) => n.textContent);
    expect(namen).toEqual(['Bild „Heck links“', 'Bild „Heck rechts“']);
    const alle = zeilen(el).join('\n');
    expect(alle).toContain('Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft');
    expect(alle).toContain('kein Code-Stand: Konzeptbild');
  });
  it('an older line without `bilder` is built from its one `bild`: "Stand fehlt", nothing guessed', () => {
    const win = boot();
    const el = win.__f.staende({ id: 'l0', stufe: 'kandidat', bild: B(1), bildName: 'Tunnel' }, 'Kandidat');
    expect(zeilen(el)).toEqual(['Stand fehlt']);
    expect(el.querySelector('.pb-bild-stand-zeile.fehlt')).toBeTruthy();
    expect(win.__f.staende({ id: 'x', stufe: 'offen' }, 'Kandidat')).toBeNull();
    expect(win.__f.staende(null, 'Kandidat')).toBeNull();
  });
  it('K19: the origin, with the date in local time WITH its zone; a handed-in state says so in the warning colour', () => {
    const win = boot();
    const el = win.__f.staende(
      {
        id: 'l2',
        stufe: 'kandidat',
        bild: B(1),
        bilder: [
          { bild: B(1), bildName: 'A', stand: stand(), herkunft: { art: 'bild', at: '2026-12-03T08:00:00.000Z' } },
          {
            bild: B(2),
            bildName: 'B',
            stand: nachg(),
            herkunft: { art: 'nachgereicht', at: '2026-12-04T10:00:00.000Z' },
          },
        ],
      },
      'Kandidat'
    );
    const h = [...el.querySelectorAll('.pb-look-herkunft')];
    expect(h[0].textContent).toMatch(/^Stand vom Bild \(hochgeladen \d\d\.\d\d\.\d{4} \d\d:\d\d \([+-]\d\d:\d\d\)\)$/);
    expect(h[1].textContent).toMatch(
      /^Stand nachgereicht beim Kandidaten \d\d\.\d\d\.\d{4} \d\d:\d\d \([+-]\d\d:\d\d\), nicht an das Bild gebunden$/
    );
    expect(h[0].classList.contains('warn')).toBe(false);
    expect(h[1].classList.contains('warn')).toBe(true);
  });
  it('a handed-in state: "Arbeitsbaum nicht geprüft" in the warning colour, "in dev" from its git; "Snapshot von" is never read as dirty', () => {
    const win = boot();
    expect(win.__f.text(nachg())).toBe('Stand bbbbbbb (feat/x, neon) · Arbeitsbaum nicht geprüft · in dev: ja');
    const t = win.__f.text(stand({ head_sha: H40('d'), dirty: false }));
    expect(t).toContain('Snapshot von ddddddd');
    expect(t).not.toContain('nicht committet');
    const el = win.__f.staende(
      {
        id: 'l3',
        stufe: 'kandidat',
        bild: B(2),
        bilder: [{ bild: B(2), stand: nachg(), herkunft: { art: 'nachgereicht', at: '2026-12-04T10:00:00.000Z' } }],
      },
      'Kandidat'
    );
    expect(el.querySelector('.pb-bild-stand-zeile.warn')).toBeTruthy();
  });
  it('the date helper: empty for anything that is no time', () => {
    const win = boot();
    expect(win.__f.datum('')).toBe('');
    expect(win.__f.datum('kein Datum')).toBe('');
  });
  it('markup in a name or a reason stays text', () => {
    const win = boot();
    const el = win.__f.staende(
      {
        id: 'l4',
        stufe: 'kandidat',
        bild: B(1),
        bilder: [{ bild: B(1), bildName: '<img src=x onerror=alert(1)>', ohneStand: { grund: '<b>x</b>' } }],
      },
      'Kandidat'
    );
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('b')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('S2b display: the matrix cell of the approval', () => {
  const cell = (entry: Record<string, unknown>, zeigt: 'kandidat' | 'abgenommen') => ({
    pruefpunkt: 'heck',
    gilt: true,
    key: 'au-sedan-heck',
    name: 'Heck',
    zeigt,
    stufe: 'kandidat',
    bild: entry.bild,
    datum: '2026-12-04T10:00:00.000Z',
    abnahme: zeigt === 'abgenommen' ? entry : null,
    aktuell: zeigt === 'kandidat' ? entry : null,
    neuerKandidat: null,
    rueckgaengigBis: null,
  });
  const td = (c: unknown) => {
    const win = boot();
    return win.__App.prototype._boardAbnahmeZelleEl.call(
      {},
      'neon',
      { auto: { name: 'Sedan' } },
      c,
      false
    ) as HTMLElement;
  };
  it('a candidate with 3 pictures: three thumbnails, the states of all three under them', () => {
    const bilder = [1, 2, 3].map((n) => ({
      bild: B(n),
      bildName: `Bild ${n}`,
      stand: stand(),
      herkunft: { art: 'bild', at: '2026-12-03T08:00:00.000Z' },
    }));
    const el = td(cell({ id: 'l5', stufe: 'kandidat', bild: B(1), bilder }, 'kandidat'));
    expect(el.querySelectorAll('.pb-abn-bild')).toHaveLength(3);
    expect(el.querySelectorAll('.pb-look-bild-stand')).toHaveLength(3);
  });
  it('one picture: the cell is as before (one thumbnail), with its state line', () => {
    const el = td(
      cell(
        { id: 'l6', stufe: 'abgenommen', bild: B(1), bilder: [{ bild: B(1), bildName: 'A', stand: stand() }] },
        'abgenommen'
      )
    );
    expect(el.querySelectorAll('.pb-abn-bild')).toHaveLength(1);
    expect(el.querySelectorAll('.pb-look-bild-stand')).toHaveLength(1);
  });
  it('an older approval without `bilder`: one thumbnail and "Stand fehlt"', () => {
    const el = td(cell({ id: 'l7', stufe: 'abgenommen', bild: B(1), bildName: 'A' }, 'abgenommen'));
    expect(el.querySelectorAll('.pb-abn-bild')).toHaveLength(1);
    expect(el.textContent).toContain('Stand fehlt');
  });
});

describe('S2b display: the marks at the pictures of the page (every picture of the candidate, not only the first)', () => {
  it('"Kandidat" and "✓ abgenommen" go to every picture of the entry; an older line marks its one `bild`', () => {
    const win = boot();
    win.boardSeiteLookFuer = () => true;
    const App = win.__App;
    const mark = (look: unknown, bildId: string) => {
      const self = {
        _board: { steckbrief: { key: 'st-1', data: { look } } },
        _boardLookDaten: App.prototype._boardLookDaten,
      };
      const el = App.prototype._boardLookBildMarke.call(self, bildId, [], 'meilenstein') as HTMLElement | null;
      return el ? [...el.querySelectorAll('.pb-look-marke')].map((m) => m.textContent) : null;
    };
    const kand = { id: 'k', stufe: 'kandidat', bild: B(1), bilder: [{ bild: B(1) }, { bild: B(2) }, { bild: B(3) }] };
    const look = { stufe: 'kandidat', aktuell: kand, abnahme: null, rueckgaengigBis: null };
    expect(mark(look, B(1))).toEqual(['Kandidat']);
    expect(mark(look, B(3))).toEqual(['Kandidat']);
    expect(mark(look, B(9))).toBeNull();
    const ab = { id: 'a', stufe: 'abgenommen', bild: B(1), bilder: [{ bild: B(1) }, { bild: B(2) }] };
    expect(mark({ stufe: 'abgenommen', aktuell: ab, abnahme: ab, rueckgaengigBis: null }, B(2))).toEqual([
      '✓ abgenommen',
    ]);
    const alt = { id: 'o', stufe: 'kandidat', bild: B(4) };
    expect(mark({ stufe: 'kandidat', aktuell: alt, abnahme: null, rueckgaengigBis: null }, B(4))).toEqual(['Kandidat']);
  });
});
