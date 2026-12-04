/**
 * @fileoverview The matrix "Abgenommener Stand" in the browser (board-abnahme-ui.js, jsdom): shown only for an area whose `seite` has the
 * block `abnahme`; three numbers; a table with a row per top point and a column per check point (head = the key part, the name in the
 * tooltip); a cell with picture / "noch kein Bild", the pill, the day, "neuer Kandidat vom …", "gilt nicht" (tooltip with the key); a click
 * on the picture opens it big, on the row or the cell opens the page; "✓ abnehmen" (second tap confirms) and "Rückgängig" call the look
 * route of the child point; notes for what was left out; the phone rule; the block never builds a section on a point page; text only.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const BILD = (i: number) => `c0c0c0c0-1111-4222-8333-44445555000${i}`;
const ZEIT = new Date(Date.now() + 3600_000).toISOString();

function boot(opts: { block?: boolean } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-media-ui.js',
      'board-seite-ui.js',
      'board-look-ui.js',
      'board-abnahme-ui.js',
    ]
      .map(pub)
      .join('\n')}\nwindow.__App = CodemanApp; window.__Bau = BOARD_BAUSTEINE; window.__tag = boardAbnahmeTag;`
  );
  const app = Object.create(win.__App.prototype);
  app._board = {
    open: true,
    baum: { sel: 'bereich:autos' },
    karte: {
      projekt: 'neon',
      bereiche: [
        {
          key: 'autos',
          name: 'Autos',
          seite:
            opts.block === false
              ? [{ id: 'kopf', baustein: 'kopf' }]
              : [
                  { id: 'kopf', baustein: 'kopf' },
                  { id: 'abnahme', baustein: 'abnahme' },
                ],
        },
      ],
    },
  };
  app._boardProjekt = () => 'neon';
  app._renderBoard = vi.fn();
  app._boardToast = vi.fn();
  app._boardPunktOeffnen = vi.fn();
  app._boardOpenLightbox = vi.fn();
  return { win, app, doc: win.document as Document };
}

const gilt = (pruefpunkt: string, key: string, extra: Record<string, unknown>) => ({
  pruefpunkt,
  gilt: true,
  key,
  name: `Name ${pruefpunkt}`,
  ...extra,
});
const DATEN = () => ({
  bereich: 'autos',
  spalten: [{ pruefpunkt: 'look' }, { pruefpunkt: 'glow' }],
  zahlen: { abgenommen: 1, kandidat: 1, offen: 1 },
  lookStufe: true,
  hinweise: { fremdeKinder: [], ohnePruefpunkte: [], spaltenGekappt: 0 },
  zeilen: [
    {
      auto: { key: 'au-sedan', name: 'Sedan' },
      zellen: [
        gilt('look', 'au-sedan-look', {
          zeigt: 'abgenommen',
          stufe: 'abgenommen',
          bild: BILD(1),
          datum: '2026-12-03T09:00:00.000Z',
          abnahme: { id: 'a1' },
          neuerKandidat: { at: '2026-12-04T08:00:00.000Z', bild: BILD(2) },
          rueckgaengigBis: ZEIT,
        }),
        gilt('glow', 'au-sedan-glow', {
          zeigt: 'kandidat',
          stufe: 'kandidat',
          bild: BILD(3),
          datum: '2026-12-04T07:00:00.000Z',
          abnahme: null,
        }),
      ],
    },
    {
      auto: { key: 'au-muscle', name: 'Muscle' },
      zellen: [
        { pruefpunkt: 'look', gilt: false, erwartet: 'au-muscle-look' },
        gilt('glow', 'au-muscle-glow', { zeigt: 'offen', stufe: 'offen', bild: null, datum: null, abnahme: null }),
      ],
    },
  ],
});
function mitDaten(daten: Record<string, unknown> = DATEN(), block = true) {
  const b = boot({ block });
  b.app._boardAbnahmeDaten = () => ({ key: 'neon/autos', data: daten, geladenAm: Date.now() });
  const sec = b.app._boardAbnahmeEl({ id: 'bereich:autos', art: 'bereich' }) as HTMLElement | null;
  if (sec) b.doc.body.append(sec);
  return { ...b, sec: sec as HTMLElement };
}
const zelle = (sec: HTMLElement, auto: string, pp: string) =>
  sec.querySelector(`tr[data-auto="${auto}"] td[data-pruefpunkt="${pp}"]`) as HTMLElement;

describe('the section', () => {
  it('shows only for an area whose `seite` has the block; other areas and other nodes get nothing', () => {
    const { app } = boot({ block: false });
    expect(app._boardAbnahmeEl({ id: 'bereich:autos', art: 'bereich' })).toBeNull();
    const mit = boot();
    expect(mit.app._boardAbnahmeEl({ id: 'punkt:au-sedan', art: 'meilenstein' })).toBeNull();
    expect(mit.app._boardAbnahmeEl({ id: 'bereich:level', art: 'bereich' })).toBeNull();
  });
  it("the block builds no section on a point page (the matrix stands on the area's pane)", () => {
    const { win } = boot();
    expect(win.__Bau.abnahme.bau({}, { id: 'abnahme', baustein: 'abnahme' })).toBeNull();
  });
  it('while it loads: "Lädt …"; a failed read says so and offers "Neu laden"', () => {
    const { app, doc } = boot();
    app._boardAbnahmeDaten = () => ({ key: 'neon/autos' });
    expect((app._boardAbnahmeEl({ id: 'bereich:autos', art: 'bereich' }) as HTMLElement).textContent).toContain(
      'Lädt …'
    );
    const t: Record<string, unknown> = { key: 'neon/autos', fehler: true, geladenAm: 5 };
    app._boardAbnahmeDaten = () => t;
    const sec = app._boardAbnahmeEl({ id: 'bereich:autos', art: 'bereich' }) as HTMLElement;
    doc.body.append(sec);
    expect(sec.textContent).toContain('ließ sich nicht laden');
    (sec.querySelector('button') as HTMLButtonElement).click();
    expect(t.fehler).toBe(false);
    expect(t.geladenAm).toBe(0);
  });
});

describe('the table', () => {
  it('three numbers, one row per top point, one column per check point (head = key part, no name)', () => {
    const { sec } = mitDaten();
    expect([...sec.querySelectorAll('.pb-abn-zahl')].map((z) => z.textContent)).toEqual([
      '1abgenommen',
      '1Kandidat',
      '1offen',
    ]);
    expect([...sec.querySelectorAll('.pb-abn-spalte')].map((h) => h.textContent)).toEqual(['look', 'glow']);
    expect([...sec.querySelectorAll('.pb-abn-auto-link')].map((a) => a.textContent)).toEqual(['Sedan', 'Muscle']);
  });
  it('a click on the car opens its page', () => {
    const { sec, app } = mitDaten();
    (sec.querySelector('tr[data-auto="au-muscle"] .pb-abn-auto-link') as HTMLElement).click();
    expect(app._boardPunktOeffnen).toHaveBeenCalledWith('au-muscle');
  });
  it('"gilt nicht": grey, the tooltip names the key; no picture, no pill, no button; not clickable', () => {
    const { sec, app } = mitDaten();
    const c = zelle(sec, 'au-muscle', 'look');
    expect(c.classList.contains('gilt-nicht')).toBe(true);
    expect(c.textContent).toBe('gilt nicht');
    expect(c.querySelector('span')!.title).toBe('kein Kindpunkt au-muscle-look');
    expect(c.querySelector('img, button, .pb-pill')).toBeNull();
    c.click();
    expect(app._boardPunktOeffnen).not.toHaveBeenCalled();
  });
  it('a cell: picture on the copy route of the CHILD point, the pill, the day; "noch kein Bild" without a picture (no placeholder image)', () => {
    const { sec, win } = mitDaten();
    const c = zelle(sec, 'au-sedan', 'glow');
    expect(c.querySelector('img')!.getAttribute('src')).toBe(
      `/api/board/projekt/neon/meilenstein/au-sedan-glow/kopie/${BILD(3)}`
    );
    expect(c.querySelector('.pb-abn-pille')!.textContent).toBe('Kandidat');
    expect(c.querySelector('.pb-abn-pille')!.classList.contains('kandidat')).toBe(true);
    expect(c.querySelector('.pb-abn-datum')!.textContent).toBe(win.__tag('2026-12-04T07:00:00.000Z'));
    const leer = zelle(sec, 'au-muscle', 'glow');
    expect(leer.textContent).toContain('noch kein Bild');
    expect(leer.querySelector('img')).toBeNull();
    expect(leer.querySelector('.pb-abn-pille')!.textContent).toBe('offen');
    expect(leer.querySelector('.pb-abn-datum')).toBeNull();
  });
  it('an approval with a newer candidate: "abgenommen" with Joe\'s day and "neuer Kandidat vom …" below', () => {
    const { sec, win } = mitDaten();
    const c = zelle(sec, 'au-sedan', 'look');
    expect(c.querySelector('.pb-abn-pille')!.textContent).toBe('abgenommen');
    expect(c.querySelector('.pb-abn-datum')!.textContent).toBe(win.__tag('2026-12-03T09:00:00.000Z'));
    expect(c.querySelector('.pb-abn-neu')!.textContent).toBe(
      `neuer Kandidat vom ${win.__tag('2026-12-04T08:00:00.000Z')}`
    );
  });
  it("a click on the picture opens it big and not the page; a click on the cell opens the check point's page", () => {
    const { sec, app } = mitDaten();
    const c = zelle(sec, 'au-sedan', 'glow');
    (c.querySelector('.pb-abn-bild') as HTMLElement).click();
    expect(app._boardOpenLightbox).toHaveBeenCalledTimes(1);
    expect(app._boardOpenLightbox.mock.calls[0][0][0].src).toContain('/au-sedan-glow/kopie/');
    expect(app._boardPunktOeffnen).not.toHaveBeenCalled();
    c.click();
    expect(app._boardPunktOeffnen).toHaveBeenCalledWith('au-sedan-glow');
  });
});

describe('approving and taking back = the existing look route of the child point', () => {
  const mitPost = (antwort: { ok: boolean; status?: number; error?: string; data?: unknown }) => {
    const b = mitDaten();
    const post = vi.fn(async () => antwort);
    b.win.boardLookPost = post;
    return { ...b, post };
  };
  it('a candidate cell has "✓ abnehmen"; the first tap only asks, the second sends the candidate\'s picture', async () => {
    const { sec, post, app } = mitPost({ ok: true, data: {} });
    app._board.abnahme = { key: 'neon/autos', geladenAm: 99 };
    const knopf = zelle(sec, 'au-sedan', 'glow').querySelector('.pb-abn-abnehmen') as HTMLButtonElement;
    expect(knopf.textContent).toBe('✓ abnehmen');
    knopf.click();
    expect(knopf.textContent).toBe('Wirklich abnehmen?');
    expect(post).not.toHaveBeenCalled();
    knopf.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe('/api/board/projekt/neon/meilenstein/au-sedan-glow/look');
    expect(post.mock.calls[0][1]).toEqual({ stufe: 'abgenommen', bild: BILD(3) });
    expect(app._boardToast).toHaveBeenCalledWith('Abgenommen.');
    expect(app._board.abnahme.geladenAm).toBe(0); // the next draw reads the matrix again
  });
  it('a refusal is shown in the cell and the button comes back; a failure offers "Neu versuchen"', async () => {
    const a = mitPost({ ok: false, status: 403, error: 'nur Joe im Browser' });
    const k = zelle(a.sec, 'au-sedan', 'glow').querySelector('.pb-abn-abnehmen') as HTMLButtonElement;
    k.click();
    k.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(zelle(a.sec, 'au-sedan', 'glow').querySelector('.pb-abn-fehler')!.textContent).toBe(
      'Nicht gespeichert: nur Joe im Browser'
    );
    expect(k.disabled).toBe(false);
    expect(k.textContent).toBe('✓ abnehmen');
    const b = mitPost({ ok: false, status: 0, error: 'Server nicht erreichbar' });
    const k2 = zelle(b.sec, 'au-sedan', 'glow').querySelector('.pb-abn-abnehmen') as HTMLButtonElement;
    k2.click();
    k2.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(k2.textContent).toBe('Neu versuchen');
  });
  it('only a candidate cell has the button; not open, not approved, not "gilt nicht", and not on an area without a look stage', () => {
    const { sec } = mitDaten();
    expect(sec.querySelectorAll('.pb-abn-abnehmen')).toHaveLength(1);
    const d = DATEN();
    d.lookStufe = false;
    const ohne = mitDaten(d);
    expect(ohne.sec.querySelector('.pb-abn-abnehmen')).toBeNull();
    expect(ohne.sec.textContent).toContain('keine Look-Stufe');
  });
  it('"Rückgängig" while the server allows it, calling the zurueck route with the approval\'s id', async () => {
    const { sec, post, app } = mitPost({ ok: true, data: {} });
    const r = zelle(sec, 'au-sedan', 'look').querySelector('.pb-abn-rueck') as HTMLButtonElement;
    expect(r.textContent).toBe('Rückgängig');
    r.click();
    await new Promise((x) => setTimeout(x, 0));
    expect(post.mock.calls[0][0]).toBe('/api/board/projekt/neon/meilenstein/au-sedan-look/look/a1/zurueck');
    expect(app._boardToast).toHaveBeenCalledWith('Abnahme zurückgenommen.');
  });
  it('no "Rückgängig" once the server\'s time is over', () => {
    const d = DATEN();
    (d.zeilen[0].zellen[0] as { rueckgaengigBis: string }).rueckgaengigBis = new Date(Date.now() - 1000).toISOString();
    expect(mitDaten(d).sec.querySelector('.pb-abn-rueck')).toBeNull();
  });
});

describe('notes and the phone', () => {
  it('names what was left out: top points without check points, child points that are no column, cut columns', () => {
    const d = DATEN();
    d.hinweise = {
      fremdeKinder: [{ auto: 'au-jeep', key: 'lose-glow' }] as never,
      ohnePruefpunkte: [{ key: 'au-panzer', name: 'Panzer' }] as never,
      spaltenGekappt: 3,
    };
    const t = [...mitDaten(d).sec.querySelectorAll('.pb-abn-hinweis')].map((e) => e.textContent);
    expect(t).toEqual([
      'ohne Prüfpunkte: Panzer',
      'kein Prüfpunkt-Schlüssel (nicht als Spalte gezählt): lose-glow',
      '3 weitere Spalten werden nicht gezeigt.',
    ]);
  });
  it('no rows: "Noch keine Prüfpunkte angelegt."', () => {
    const d = DATEN();
    d.zeilen = [];
    expect(mitDaten(d).sec.querySelector('.pb-abn-leer')!.textContent).toBe('Noch keine Prüfpunkte angelegt.');
  });
  it('a phone gets one card per top point (the stylesheet), no horizontal scrolling', () => {
    const css = pub('board.css');
    expect(css).toMatch(
      /@media \(max-width: 600px\) \{\s*\/\* A phone: one card per top point[\s\S]*?\.pb-abn-tabelle thead \{\s*display: none/
    );
    expect(css).toMatch(/\.pb-abn-zelle::before \{\s*content: attr\(data-label\)/);
  });
  it('server text only as text: no innerHTML; hostile names stay text', () => {
    expect(pub('board-abnahme-ui.js')).not.toMatch(/innerHTML/);
    const d = DATEN();
    d.zeilen[0].auto.name = '<img src=x onerror=alert(1)>';
    const { sec } = mitDaten(d);
    expect(sec.querySelector('.pb-abn-auto-link')!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(sec.querySelectorAll('.pb-abn-auto img')).toHaveLength(0);
  });
  it('`board:updated` of the project reads the matrix again', () => {
    const { app } = mitDaten();
    app._board.abnahme = { key: 'neon/autos', geladenAm: 123 };
    app._boardAbnahmeNeuAm = 0;
    app._boardAbnahmeNeu({ projekt: 'neon' });
    expect(app._board.abnahme.geladenAm).toBe(0);
    app._board.abnahme.geladenAm = 123;
    app._boardAbnahmeNeu({ projekt: 'anderes' });
    expect(app._board.abnahme.geladenAm).toBe(123);
  });
});
