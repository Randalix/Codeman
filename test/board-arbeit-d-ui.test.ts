/**
 * @fileoverview Paket D, the page side: the block "Arbeit jetzt" with details (collapsed by default; Stand box, the newest finding in
 * plain text with `pre-wrap` and "mehr", the commit line, the card's newest picture; where a sub-point's card hangs; "Unterpunkte nicht
 * vollständig"; no button of Joe's; text only), D2 (an empty field reads "noch nicht beschrieben", folded into one line when the
 * point has work), and the twin of `mitArbeit` (every page gets the block under `kopf`, K2).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mitArbeit, seiteFuer, seiteOf, SEITE_VORLAGEN } from '../src/board/board-seite.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const ts = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const SHA = '0123456789abcdef0123456789abcdef01234567';

function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-punkt-ui.js', 'board-seite-ui.js', 'board-stand-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp; window.__Bau = BOARD_BAUSTEINE; window.__fuer = boardSeiteFuer; window.__mit = boardMitArbeit; window.__STD = BOARD_SEITE_STANDARD; window.__LV = BOARD_SEITE_LEVEL;`
  );
  const app = Object.create(win.__App.prototype);
  app.__doc = win.document;
  return { win, app, doc: win.document as Document };
}
const zeile = (o: Record<string, unknown> = {}) => ({
  task: 'a8f9fe1a-b642-434a-bc4a-5906929ffbbb',
  titel: 'Interceptor',
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  zeile: 'Läuft: Phase 2',
  ts: ts(3),
  stufe: 'neutral',
  quelle: 'stand',
  ueber: 'karte:x',
  owner: { name: 'welt-w2', session: null },
  standAnzeige: {
    quelle: 'stand',
    zeile: 'Läuft: Phase 2',
    stand: { laeuft: 'Phase 2', fertig: 'Phase 1' },
    chip: null,
  },
  befund: { station: 'fix', text: 'Tests grün: 12/12\nReview ok', ts: ts(2), gekuerzt: false },
  commit: {
    sha: SHA,
    branch: 'feat/x',
    repo: 'neon',
    devRef: 'origin/dev',
    inDev: false,
    geprueftAm: '2026-12-03T10:41:00.000Z',
  },
  bild: { kopie: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', station: 'beleg', ts: ts(2) },
  ...o,
});
const bau = (app: any, arbeit: unknown) => {
  const ctx = {
    app,
    d: { key: 'au-interceptor', arbeit },
    sec: (cfg: { id: string }, titel: string) => {
      const s = app.__doc.createElement('section');
      s.append(titel);
      return s;
    },
  };
  return app._boardArbeitBau(ctx, { id: 'arbeit', baustein: 'arbeit' }) as HTMLElement;
};
const auf = (s: HTMLElement) => (s.querySelector('.pb-arbeit-auf') as HTMLElement).click();

describe('"Arbeit jetzt" with details', () => {
  it('collapsed by default: the line, who and the light are there, the details are not', () => {
    const { app } = boot();
    app._boardAgentEl = (o: { name: string }) =>
      Object.assign(app.__doc.createElement('span'), { className: 'pb-agent', textContent: o.name });
    const s = bau(app, { karten: [zeile()], weitere: 0, unterAbgeschnitten: false });
    expect(s.querySelector('.pb-agent')!.textContent).toBe('welt-w2');
    expect(s.querySelector('.pb-ampel')).not.toBeNull();
    const d = s.querySelector('.pb-arbeit-details') as HTMLElement;
    expect(d.hidden).toBe(true);
    expect(s.querySelector('.pb-arbeit-auf')!.getAttribute('aria-expanded')).toBe('false');
  });
  it('"Details" opens: Stand box, the finding in plain text, the commit line, the picture; reading only', () => {
    const { app } = boot();
    const s = bau(app, { karten: [zeile()], weitere: 0, unterAbgeschnitten: false });
    auf(s);
    const d = s.querySelector('.pb-arbeit-details') as HTMLElement;
    expect(d.hidden).toBe(false);
    expect(s.querySelector('.pb-arbeit-auf')!.getAttribute('aria-expanded')).toBe('true');
    expect(d.querySelector('.pb-stand')).not.toBeNull();
    const b = d.querySelector('.pb-arbeit-befund')!;
    expect(b.querySelector('h4')!.textContent).toMatch(/^Fix · /);
    expect(b.querySelector('.pb-arbeit-befund-text')!.textContent).toBe('Tests grün: 12/12\nReview ok');
    expect(d.querySelector('.pb-commit')!.textContent).toContain('0123456 (feat/x, neon) · in dev: nein');
    expect(d.querySelector('.pb-commit-dev.nein')).not.toBeNull();
    const img = d.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toContain('/kopie/c0c0c0c0-1111-4222-8333-444455556666');
    const knoepfe = [...s.querySelectorAll('button')].map((x) => x.textContent ?? '');
    expect(knoepfe.some((t) => /abnehmen|nachbessern|bestätigen/i.test(t))).toBe(false);
    expect(s.querySelector('#pbFuerApprove, .pb-ent-bestaetigen')).toBeNull();
    // opening again does not build twice
    auf(s);
    auf(s);
    expect(d.querySelectorAll('.pb-arbeit-befund')).toHaveLength(1);
  });
  it('a long finding is cut and "mehr" shows all of it; a server-cut text says so', () => {
    const { app } = boot();
    const lang = Array.from({ length: 30 }, (_, i) => `Zeile ${i + 1}`).join('\n');
    const s = bau(app, {
      karten: [zeile({ befund: { station: 'beleg', text: lang, ts: ts(1), gekuerzt: true } })],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    auf(s);
    const t = s.querySelector('.pb-arbeit-befund-text') as HTMLElement;
    expect(t.textContent!.split('\n').length).toBeLessThan(10);
    expect(t.textContent).toMatch(/…$/);
    ([...s.querySelectorAll('.pb-arbeit-befund button')].find((x) => x.textContent === 'mehr') as HTMLElement).click();
    expect(t.textContent).toBe(lang);
    expect(s.querySelector('.pb-arbeit-befund')!.textContent).toContain('gekürzt');
  });
  it('the finding keeps its line breaks (pre-wrap in the stylesheet) and markup stays text', () => {
    const { app } = boot();
    const s = bau(app, {
      karten: [
        zeile({
          titel: '<b>x</b>',
          bild: null,
          befund: {
            station: 'befund',
            text: '<img src=x onerror=alert(1)>\n<script>1</script>',
            ts: ts(1),
            gekuerzt: false,
          },
        }),
      ],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    auf(s);
    expect(s.querySelector('img')).toBeNull();
    expect(s.querySelector('script')).toBeNull();
    expect(s.querySelector('b')).toBeNull();
    expect(s.querySelector('.pb-arbeit-befund-text')!.textContent).toContain('<script>1</script>');
    expect(pub('board.css')).toMatch(/\.pb-arbeit-befund-text\s*{[^}]*white-space:\s*pre-wrap/);
  });
  it('without a finding, commit or Stand: "kein Stand" and "Noch kein Befund …"; a card with nothing extra has no Details button', () => {
    const { app } = boot();
    const s = bau(app, {
      karten: [zeile({ befund: null, commit: null, standAnzeige: null })],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    auf(s);
    expect(s.querySelector('.pb-arbeit-kein-stand')!.textContent).toBe('kein Stand');
    expect(s.querySelector('.pb-arbeit-kein-befund')).not.toBeNull();
    expect(s.querySelector('.pb-commit')).toBeNull();
    const nackt = bau(app, {
      karten: [zeile({ standAnzeige: null, befund: null, commit: null, bild: null })],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    expect(nackt.querySelectorAll('.pb-arbeit-zeile')).toHaveLength(1);
    expect(nackt.querySelector('.pb-arbeit-auf')).toBeNull();
  });
  it('a card of a sub-point says where it hangs; a collection card says through which point', () => {
    const { app } = boot();
    const s = bau(app, {
      karten: [
        zeile({ ueber: 'unter:lv-1x-1', unter: { key: 'lv-1x-1', pfad: ['Level 9', 'Verkehr'] } }),
        zeile({ task: 'b'.repeat(8) + '-2222-4222-8222-222222222222', ueber: 'sammel:lv-6-10' }),
      ],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    const h = [...s.querySelectorAll('.pb-arbeit-herkunft')].map((e) => e.textContent);
    expect(h).toEqual(['an Level 9 › Verkehr', 'über Sammelpunkt lv-6-10']);
  });
  it('K3: "Unterpunkte nicht vollständig" only when the walk was cut', () => {
    const { app } = boot();
    expect(
      bau(app, { karten: [zeile()], weitere: 0, unterAbgeschnitten: true }).querySelector('.pb-arbeit-unter-grenze')!
        .textContent
    ).toContain('Unterpunkte nicht vollständig');
    expect(
      bau(app, { karten: [zeile()], weitere: 0, unterAbgeschnitten: false }).querySelector('.pb-arbeit-unter-grenze')
    ).toBeNull();
  });
  it('the picture opens big through the existing lightbox', () => {
    const { app } = boot();
    app._boardOpenLightbox = vi.fn();
    const s = bau(app, { karten: [zeile()], weitere: 0, unterAbgeschnitten: false });
    auf(s);
    (s.querySelector('.pb-arbeit-details img') as HTMLElement).click();
    expect(app._boardOpenLightbox).toHaveBeenCalled();
  });
});

describe("D5': the mark of a foreign entry", () => {
  it('the finding says who wrote it: "QA: Befund · vor 2 h"; an owner\'s entry has no prefix', () => {
    const { app } = boot();
    const s = bau(app, {
      karten: [zeile({ befund: { station: 'befund', text: 'x', ts: ts(2), gekuerzt: false, fremd: 'QA' } })],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    auf(s);
    expect(s.querySelector('.pb-arbeit-befund h4')!.textContent).toMatch(/^QA: Befund · /);
    const o = bau(app, {
      karten: [zeile({ befund: { station: 'befund', text: 'x', ts: ts(2), gekuerzt: false } })],
      weitere: 0,
      unterAbgeschnitten: false,
    });
    auf(o);
    expect(o.querySelector('.pb-arbeit-befund h4')!.textContent).toMatch(/^Befund · /);
  });
  it("the card's flow node shows a pill with the mark", () => {
    expect(pub('board-ui.js')).toContain("if (n.fremd) stl.append(boardEl('span', 'pb-pill pb-fremd', n.fremd));");
  });
});

describe('D2: the fields', () => {
  const felder = (vals: Record<string, string | null>) =>
    Object.entries(vals).map(([key, wert]) => ({
      key,
      label: key.toUpperCase(),
      aktuell: wert === null ? null : { wert, autor: 'a', ts: ts(1) },
      verlauf: [],
    }));
  const merk = (arbeit: unknown, vals: Record<string, string | null>) => {
    const { win, app } = boot();
    const ctx = {
      app,
      d: { felder: felder(vals), arbeit },
      gezeigt: { felder: new Set() },
      sec: (_c: unknown, t: string) => {
        const s = win.document.createElement('section');
        s.append(t);
        return s;
      },
    };
    return win.__Bau.merkmale.bau(ctx, { id: 'merkmale', baustein: 'merkmale' }) as HTMLElement;
  };
  it('an empty field is "noch nicht beschrieben", also when its value is only blanks', () => {
    const s = merk(undefined, { a: null, b: '   ', c: 'Wert' });
    expect(s.querySelector('.pb-seite-leer')!.textContent).toBe('Noch nicht beschrieben: A, B');
    expect(s.querySelectorAll('dd')).toHaveLength(1);
  });
  it('a point with work folds the empty ones into one line that opens', () => {
    const s = merk({ karten: [zeile()], weitere: 0 }, { a: null, b: null, c: 'Wert' });
    const knopf = s.querySelector('.pb-merkmale-zu button') as HTMLElement;
    expect(knopf.textContent).toBe('2 Merkmale noch nicht beschrieben');
    const leer = s.querySelector('.pb-seite-leer') as HTMLElement;
    expect(leer.hidden).toBe(true);
    knopf.click();
    expect(leer.hidden).toBe(false);
    expect(knopf.getAttribute('aria-expanded')).toBe('true');
  });
  it('one empty field: "1 Merkmal …"; a point without work is not folded', () => {
    expect(
      merk({ karten: [zeile()], weitere: 0 }, { a: null }).querySelector('.pb-merkmale-zu button')!.textContent
    ).toBe('1 Merkmal noch nicht beschrieben');
    expect(merk({ karten: [], weitere: 0 }, { a: null, b: null }).querySelector('.pb-merkmale-zu')).toBeNull();
  });
});

describe('K2: "Arbeit jetzt" on every page, one rule with a twin', () => {
  const alle = (): Record<string, unknown>[][] => [
    [{ baustein: 'kopf' }, { baustein: 'merkmale' }],
    [{ baustein: 'merkmale' }],
    [{ baustein: 'kopf' }, { baustein: 'arbeit' }, { baustein: 'mehr' }],
    [{ baustein: 'bilder' }, { baustein: 'kopf' }, { baustein: 'mehr' }],
  ];
  it('the server rule and the browser twin give the same list for every shape', () => {
    const { win } = boot();
    for (const roh of alle()) {
      const s = seiteOf(roh, []).seite!;
      const server = mitArbeit(s).map((a) => [a.id, a.baustein]);
      const browser = (win.__mit(s.map((a) => ({ ...a }))) as { id: string; baustein: string }[]).map((a) => [
        a.id,
        a.baustein,
      ]);
      expect(browser).toEqual(server);
      expect(server.filter(([, b]) => b === 'arbeit')).toHaveLength(1);
    }
  });
  it('directly under `kopf`, at the top without one; a page that has it stays as it is', () => {
    expect(
      mitArbeit(seiteOf([{ baustein: 'kopf' }, { baustein: 'merkmale' }], []).seite!).map((a) => a.baustein)
    ).toEqual(['kopf', 'arbeit', 'merkmale']);
    expect(mitArbeit(seiteOf([{ baustein: 'merkmale' }], []).seite!).map((a) => a.baustein)).toEqual([
      'arbeit',
      'merkmale',
    ]);
    const mit = seiteOf([{ baustein: 'kopf' }, { baustein: 'arbeit' }], []).seite!;
    expect(mitArbeit(mit)).toBe(mit);
  });
  it('seiteFuer: every kind of page has it (standard, level, collection point, an area list without it)', () => {
    const eigene = seiteOf([{ baustein: 'kopf' }, { baustein: 'merkmale' }], []).seite;
    for (const [key, seite] of [
      ['st-1', null],
      ['lv-07', null],
      ['lv-6-10', eigene],
      ['st-1', eigene],
    ] as const)
      expect(
        seiteFuer(key, seite).map((a) => a.baustein),
        key
      ).toContain('arbeit');
    expect(seiteFuer('st-1', eigene).map((a) => a.baustein)).toEqual(['kopf', 'arbeit', 'merkmale']);
  });
  it('the browser: every page too, and the templates of both sides stay equal', () => {
    const { win } = boot();
    const eigene = [
      { id: 'kopf', baustein: 'kopf' },
      { id: 'merkmale', baustein: 'merkmale' },
    ];
    for (const [key, seite] of [
      ['st-1', null],
      ['lv-07', null],
      ['lv-6-10', eigene],
      ['st-1', eigene],
    ] as const)
      expect(
        win.__fuer(key, seite).some((a: { baustein: string }) => a.baustein === 'arbeit'),
        key
      ).toBe(true);
    expect(win.__fuer('st-1', eigene).map((a: { baustein: string }) => a.baustein)).toEqual([
      'kopf',
      'arbeit',
      'merkmale',
    ]);
    const server = (n: 'standard' | 'level') => seiteOf(SEITE_VORLAGEN[n], []).seite!.map((a) => a.baustein);
    expect(win.__STD.map((a: { baustein: string }) => a.baustein)).toEqual(server('standard'));
    expect(win.__LV.map((a: { baustein: string }) => a.baustein)).toEqual(server('level'));
  });
  it('the id of an inserted block never collides with one the page has', () => {
    const s = seiteOf([{ baustein: 'kopf' }, { baustein: 'merkmale', id: 'arbeit' } as never], []).seite!;
    const ids = mitArbeit(s).map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
