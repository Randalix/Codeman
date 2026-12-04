/**
 * @fileoverview The "Verlauf" in "Für dich" (board-verlauf-ui.js), in jsdom: the button beside "Heute" opens the view, the rows (date, kind,
 * card with "Zur Karte", question, ALL options with Joe's choice marked and the recommendation named, his own words, pictures with the large
 * view, "früher … abgelöst durch …", "zurückgezogen", approvals with reason and verdicts), an answer over the API is named and not marked as his
 * choice, a deleted card says so and has no link, the filters (kind, department only for one project, search after 300 ms with the focus
 * kept), "Mehr laden" by the cursor, empty and error states, an answer for a changed filter dropped, no way to answer or change, text only.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const U = (n: number) => `a8f9fe1a-b642-434a-bc4a-5906929ff${String(n).padStart(3, '0')}`;
const KOPIE = 'c0c0c0c0-1111-4222-8333-444455556666';
const ts = (m: number) => new Date(Date.UTC(2026, 10, 30, 10, m)).toISOString();
const k = (n: number) => ({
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
  lastActivity: ts(1),
  ampel: { wert: 'in_arbeit', text: 'in Arbeit' },
  ruhend: false,
  slot: null,
  standAnzeige: { quelle: 'stand', zeile: 'x', stand: { laeuft: 'x' }, chip: null },
});
const OPT = [
  { key: 'a', text: 'Blau' },
  { key: 'b', text: 'Rot' },
];
const z = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  art: 'entscheidung',
  ts: ts(n),
  task: U(1),
  projekt: 'neon',
  kartenTitel: `Karte ${n}`,
  abt: 'welt',
  geloescht: false,
  frage: `Frage ${n}?`,
  optionen: OPT,
  empfehlung: 'a',
  wahl: { option: 'b', text: 'Rot', ueberApi: false },
  bilder: { refs: [] },
  ...over,
});

async function boot(
  antworten: (url: string) => unknown = () => ({ zeilen: [z(3), z(2), z(1)], weiter: null, gesamt: 3 }),
  opts: { fuerAlle?: boolean; projekte?: { key: string; name: string; abteilungen: string[] }[] } = {}
) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.setInterval = () => 7;
  win.clearInterval = () => undefined;
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-comment-ui.js',
      'board-media-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
      'board-stand-ui.js',
      'board-laeuft-ui.js',
      'board-heute-ui.js',
      'board-verlauf-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  app.sessions = new Map();
  const urls: string[] = [];
  app._apiJson = vi.fn(async (url: string) => {
    if (url === '/api/board')
      return {
        tw: { state: 'ok', fetchedAt: 0 },
        cards: [k(1), k(2)],
        projekte: opts.projekte ?? [{ key: 'neon', name: 'Neon', abteilungen: ['welt', 'gameplay'] }],
        standard: 'neon',
      };
    if (url === '/api/board/heute') return { von: ts(0), eintraege: [] };
    if (url.startsWith('/api/board/verlauf')) {
      urls.push(url);
      return antworten(url);
    }
    if (url.startsWith('/api/board/projekt/neon/karte'))
      return {
        projekt: 'neon',
        quelle: 'vorlaeufig',
        bereiche: [],
        ohneBereich: { meilensteine: [], karten: [] },
        zuordnung: {},
      };
    if (url.includes('/erledigt-tw')) return null;
    return {
      card: k(1),
      leitung: [],
      flow: { waitNodeId: null, notes: [], nodes: [] },
      kommentare: [],
      entscheidungen: [],
      slots: [],
    };
  });
  app.openBoard();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  for (let i = 0; i < 6; i++) await tick();
  app._board.view = 'fuer';
  if (opts.fuerAlle !== undefined) app._board.fuerAlle = opts.fuerAlle;
  app._boardRenderView?.();
  app._renderBoard();
  for (let i = 0; i < 3; i++) await tick();
  const doc = win.document as Document;
  const settle = async () => {
    for (let i = 0; i < 8; i++) await tick();
  };
  const oeffne = async () => {
    (doc.querySelector('.pb-fuer-verlauf') as HTMLElement).click();
    await settle();
  };
  return { app, doc, win, urls, settle, oeffne };
}
const zeilen = (doc: Document) => [...doc.querySelectorAll('.pb-vl-zeile')] as HTMLElement[];
const q1 = (e: ParentNode, s: string) => e.querySelector(s) as HTMLElement;
const chip = (doc: Document, art: string) => doc.querySelector(`.pb-vl-arten [data-art="${art}"]`) as HTMLButtonElement;

describe('opening', () => {
  it('the button "Verlauf" sits in the side list beside "Heute"; it opens the view with a heading, a back button and the count', async () => {
    const { doc, oeffne, app, urls } = await boot();
    const kn = doc.querySelector('.pb-fuer-side .pb-fuer-verlauf') as HTMLElement;
    expect(kn.textContent).toBe('Verlauf');
    expect(kn.compareDocumentPosition(doc.querySelector('.pb-fuer-heute')!) & 2).toBeTruthy(); // after "Heute"
    await oeffne();
    expect(app._board.fuerAnsicht).toEqual({ art: 'verlauf' });
    expect(q1(doc, '.pb-vl h2').textContent).toBe('Verlauf');
    expect(q1(doc, '.pb-vl-zaehler').textContent).toBe('3 Einträge');
    expect(q1(doc, '.pb-lf-zurueck')).toBeTruthy();
    expect(urls).toEqual(['/api/board/verlauf?n=50']);
    expect(zeilen(doc)).toHaveLength(3);
  });

  it('one entry is "1 Eintrag"; Esc and the back button close the view and the queue is back', async () => {
    const { doc, oeffne, app, settle } = await boot(() => ({ zeilen: [z(1)], weiter: null, gesamt: 1 }));
    await oeffne();
    expect(q1(doc, '.pb-vl-zaehler').textContent).toBe('1 Eintrag');
    expect(app._boardFuerKeys({ key: 'Escape', preventDefault() {} })).toBe(true);
    await settle();
    expect(app._board.fuerAnsicht).toBeNull();
    expect(doc.querySelector('.pb-vl')).toBeNull();
    await oeffne();
    (doc.querySelector('.pb-vl .pb-lf-zurueck') as HTMLElement).click();
    await settle();
    expect(app._board.fuerAnsicht).toBeNull();
  });
});

describe('a decision row', () => {
  it("date, kind, card, question, ALL options, Joe's choice marked, the recommendation named", async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [z(3, { titel: 'Farbe', worum: 'Der Himmel' })],
      weiter: null,
      gesamt: 1,
    }));
    await oeffne();
    const r = zeilen(doc)[0];
    expect(q1(r, '.pb-vl-datum').textContent).toBe('30.11.2026 ' + q1(r, '.pb-vl-datum').textContent!.slice(11));
    expect(q1(r, '.pb-vl-datum').textContent).toMatch(/^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/);
    expect(q1(r, '.pb-vl-art').textContent).toBe('Entscheidung');
    expect(q1(r, '.pb-vl-karte').textContent).toBe('Karte 3');
    expect(q1(r, '.pb-vl-titel').textContent).toBe('Farbe');
    expect(q1(r, '.pb-vl-worum').textContent).toBe('Der Himmel');
    expect(q1(r, '.pb-vl-frage').textContent).toBe('Frage 3?');
    const opts = [...r.querySelectorAll('.pb-vl-option')] as HTMLElement[];
    expect(opts.map((o) => q1(o, '.pb-vl-option-text').textContent)).toEqual(['Blau', 'Rot']);
    expect(opts.map((o) => o.classList.contains('gewaehlt'))).toEqual([false, true]);
    expect(q1(opts[1], '.pb-vl-wahl').textContent).toBe('Joes Wahl');
    expect(q1(opts[0], '.pb-vl-empfohlen').textContent).toBe('empfohlen');
    expect(opts[1].querySelector('.pb-vl-empfohlen')).toBeNull();
  });

  it('his own words ("Anderes"): shown and marked', async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [z(1, { wahl: { text: 'Grün, bitte', ueberApi: false } })],
      weiter: null,
      gesamt: 1,
    }));
    await oeffne();
    const a = q1(doc, '.pb-vl-anderes');
    expect(a.textContent).toBe('Joes Antwort: Grün, bitte');
    expect(a.classList.contains('gewaehlt')).toBe(true);
    expect(doc.querySelector('.pb-vl-option.gewaehlt')).toBeNull();
  });

  it('K3 an answer over the API: named, and NOT marked as Joe\'s choice (no highlight, no "Joes Wahl")', async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [
        z(1, { ueberApi: true, wahl: { option: 'b', text: 'Rot', ueberApi: true } }),
        z(2, { ueberApi: true, wahl: { text: 'Grün', ueberApi: true } }),
      ],
      weiter: null,
      gesamt: 2,
    }));
    await oeffne();
    const [r1, r2] = zeilen(doc);
    expect(q1(r1, '.pb-vl-api').textContent).toBe('über API');
    expect(r1.querySelector('.gewaehlt')).toBeNull();
    expect(r1.querySelector('[aria-current]')).toBeNull();
    expect(r1.textContent).not.toContain('Joes Wahl');
    expect(q1(r1, '.pb-vl-wahl').textContent).toBe('gewählt (über API)');
    expect(q1(r2, '.pb-vl-anderes').textContent).toBe('Anderes (über API): Grün');
    expect(r2.querySelector('.gewaehlt')).toBeNull();
  });

  it('a replaced answer: the valid one on top, "früher … abgelöst durch …" under it; a withdrawal after the answer is noted', async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [
        z(5, {
          frueher: [
            {
              text: 'Blau',
              option: 'a',
              ts: ts(1),
              ueberApi: false,
              abgeloestDurch: { text: 'Rot', option: 'b', ts: ts(5) },
            },
          ],
          zurueckgezogen: { grund: 'Frage war schief', ts: ts(9) },
        }),
      ],
      weiter: null,
      gesamt: 1,
    }));
    await oeffne();
    const f = q1(doc, '.pb-vl-frueher').textContent!;
    expect(f).toMatch(/^früher: Blau \(30\.11\.2026 \d{2}:\d{2}\), abgelöst durch Rot am 30\.11\.2026 \d{2}:\d{2}$/);
    expect(q1(doc, '.pb-vl-zurueck').textContent).toMatch(
      /^zurückgezogen am 30\.11\.2026 \d{2}:\d{2}: Frage war schief$/
    );
  });

  it('F1 a deleted card: the note "Karte gelöscht" and NO "Zur Karte"; a live card has the link and it opens the card in the project', async () => {
    const { doc, oeffne, app } = await boot(() => ({
      zeilen: [z(2, { geloescht: true }), z(1, { task: U(1) })],
      weiter: null,
      gesamt: 2,
    }));
    const geh = vi.fn();
    app._boardFuerShowInProject = geh;
    await oeffne();
    const [weg, da] = zeilen(doc);
    expect(q1(weg, '.pb-vl-geloescht').textContent).toBe('Karte gelöscht');
    expect(weg.querySelector('.pb-vl-zur')).toBeNull();
    expect(weg.querySelector('a, [data-task] button')).toBeNull();
    expect(da.querySelector('.pb-vl-geloescht')).toBeNull();
    (q1(da, '.pb-vl-zur') as HTMLElement).click();
    expect(geh).toHaveBeenCalledWith(U(1));
  });

  it('pictures: the parts through the existing tile view (large view included); else the copies as small pictures', async () => {
    const kopie = { id: KOPIE, mime: 'image/png', size: 3 };
    const refs = [{ art: 'datei', host: 'huff', pfad: '/x/a.png', kopie }];
    const { doc, oeffne } = await boot(() => ({
      zeilen: [
        z(2, { bilder: { teile: [{ name: 'Links', zustand: 'offen', bild: KOPIE }], refs } }),
        z(1, { bilder: { refs } }),
      ],
      weiter: null,
      gesamt: 2,
    }));
    await oeffne();
    const [mitTeilen, ohne] = zeilen(doc);
    expect(mitTeilen.querySelector('.pb-teile-w')).toBeTruthy();
    expect(mitTeilen.querySelector('img')!.getAttribute('src')).toContain(`/api/board/${U(1)}/kopie/${KOPIE}`);
    const img = ohne.querySelector('img.pb-vl-bild') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`/api/board/${U(1)}/kopie/${KOPIE}`);
  });
});

describe('approval rows', () => {
  it("abnahme: the result; nachbessern: the result and Joe's reason; what changes as a small line", async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [
        z(3, { art: 'nachbessern', optionen: undefined, wahl: undefined, aenderung: 'Neue Kurve', grund: 'Zu eng' }),
        z(2, { art: 'abnahme', optionen: undefined, wahl: undefined, aenderung: 'Neue Brücke' }),
      ],
      weiter: null,
      gesamt: 2,
    }));
    await oeffne();
    const [n, a] = zeilen(doc);
    expect(q1(n, '.pb-vl-art').textContent).toBe('Nachbessern');
    expect(q1(n, '.pb-vl-ergebnis').textContent).toBe('Ergebnis: nachbessern');
    expect(q1(n, '.pb-vl-grund').textContent).toBe('Zu eng');
    expect(q1(n, '.pb-vl-aenderung').textContent).toBe('Neue Kurve');
    expect(q1(a, '.pb-vl-art').textContent).toBe('Abnahme');
    expect(q1(a, '.pb-vl-ergebnis').textContent).toBe('Ergebnis: abgenommen');
    expect(a.querySelector('.pb-vl-grund')).toBeNull();
    expect(a.querySelector('.pb-vl-optionen')).toBeNull();
  });

  it('verdicts: the sub-line "Prüfpunkte" with every point, its value and Joe\'s words', async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [
        z(1, {
          art: 'nachbessern',
          urteile: true,
          optionen: undefined,
          wahl: undefined,
          pruefpunkte: [
            { id: 'p1', text: 'Sie hält', wert: 'ok' },
            { id: 'p2', text: 'Sieht gut aus', wert: 'nachbessern', urteilText: 'Kante flackert' },
            { id: 'p3', text: '', wert: 'offen' },
          ],
        }),
      ],
      weiter: null,
      gesamt: 1,
    }));
    await oeffne();
    const r = zeilen(doc)[0];
    expect(q1(r, '.pb-vl-unter').textContent).toBe('Prüfpunkte');
    const li = [...r.querySelectorAll('.pb-vl-urteil')] as HTMLElement[];
    expect(li.map((x) => x.textContent)).toEqual([
      'p1 · Sie hält — in Ordnung',
      'p2 · Sieht gut aus — nachbessern · Kante flackert',
      'p3 — offen',
    ]);
    expect(r.querySelector('.pb-vl-ergebnis')).toBeNull();
  });
});

describe('filters', () => {
  it('kinds: a chip each (pressed state), several at once, sent as `art`; switching one off sends the rest', async () => {
    const { doc, oeffne, urls, settle } = await boot();
    await oeffne();
    expect([...doc.querySelectorAll('.pb-vl-arten .pb-chip')].map((c) => c.textContent)).toEqual([
      'Entscheidung',
      'Abnahme',
      'Nachbessern',
    ]);
    expect(
      [...doc.querySelectorAll('.pb-vl-arten .pb-chip')].every((c) => c.getAttribute('aria-pressed') === 'false')
    ).toBe(true);
    chip(doc, 'abnahme').click();
    await settle();
    expect(urls.at(-1)).toBe('/api/board/verlauf?art=abnahme&n=50');
    expect(chip(doc, 'abnahme').getAttribute('aria-pressed')).toBe('true');
    chip(doc, 'nachbessern').click();
    await settle();
    expect(urls.at(-1)).toBe('/api/board/verlauf?art=abnahme%2Cnachbessern&n=50');
    chip(doc, 'abnahme').click();
    await settle();
    expect(urls.at(-1)).toBe('/api/board/verlauf?art=nachbessern&n=50');
  });

  it("K1 with all projects shown the department filter is there (the union) and sends no `projekt`; with ONE project: the project's departments, sent with `projekt`", async () => {
    const alle = await boot();
    await alle.oeffne();
    expect(alle.doc.querySelector('.pb-vl-abt')).not.toBeNull();
    expect(alle.urls[0]).not.toContain('projekt=');
    const eins = await boot(undefined, { fuerAlle: false });
    await eins.oeffne();
    const sel = eins.doc.querySelector('.pb-vl-abt') as HTMLSelectElement;
    expect([...sel.options].map((o) => [o.value, o.textContent])).toEqual([
      ['', 'alle Abteilungen'],
      ['welt', 'welt'],
      ['gameplay', 'gameplay'],
    ]);
    expect(eins.urls[0]).toBe('/api/board/verlauf?projekt=neon&n=50');
    sel.value = 'gameplay';
    sel.dispatchEvent(new eins.win.Event('change'));
    await eins.settle();
    expect(eins.urls.at(-1)).toBe('/api/board/verlauf?projekt=neon&abt=gameplay&n=50');
    expect((eins.doc.querySelector('.pb-vl-abt') as HTMLSelectElement).value).toBe('gameplay');
  });

  describe('the department filter over ALL projects', () => {
    const ZWEI = [
      { key: 'neon', name: 'Neon', abteilungen: ['welt', 'gameplay'] },
      { key: 'zweit', name: 'Zweit', abteilungen: ['x', 'welt', 'qa'] },
    ];
    const optionen = (doc: Document) =>
      [...(doc.querySelector('.pb-vl-abt') as HTMLSelectElement).options].map((o) => [o.value, o.textContent]);

    it('the choice is the UNION of the departments of every project, sorted, one entry for a name two projects share', async () => {
      const { doc, oeffne } = await boot(undefined, { projekte: ZWEI });
      await oeffne();
      expect(optionen(doc)).toEqual([
        ['', 'alle Abteilungen'],
        ['gameplay', 'gameplay'],
        ['qa', 'qa'],
        ['welt', 'welt'],
        ['x', 'x'],
      ]);
    });
    it('choosing one asks WITHOUT `projekt` (`abt` alone), the select keeps the choice, "alle Abteilungen" takes it off', async () => {
      const { doc, oeffne, urls, settle, win } = await boot(undefined, { projekte: ZWEI });
      await oeffne();
      const sel = () => doc.querySelector('.pb-vl-abt') as HTMLSelectElement;
      sel().value = 'welt';
      sel().dispatchEvent(new win.Event('change'));
      await settle();
      expect(urls.at(-1)).toBe('/api/board/verlauf?abt=welt&n=50');
      expect(sel().value).toBe('welt');
      sel().value = '';
      sel().dispatchEvent(new win.Event('change'));
      await settle();
      expect(urls.at(-1)).toBe('/api/board/verlauf?n=50');
    });
    it('it combines with the kinds and the search in one request', async () => {
      const { doc, oeffne, urls, settle, win } = await boot(undefined, { projekte: ZWEI });
      await oeffne();
      const sel = doc.querySelector('.pb-vl-abt') as HTMLSelectElement;
      sel.value = 'qa';
      sel.dispatchEvent(new win.Event('change'));
      await settle();
      chip(doc, 'abnahme').click();
      await settle();
      expect(urls.at(-1)).toBe('/api/board/verlauf?abt=qa&art=abnahme&n=50');
    });
    it('the empty answer for a department says "Nichts gefunden."', async () => {
      const { doc, oeffne, settle, win } = await boot(() => ({ zeilen: [], weiter: null, gesamt: 0 }), {
        projekte: ZWEI,
      });
      await oeffne();
      const sel = doc.querySelector('.pb-vl-abt') as HTMLSelectElement;
      sel.value = 'x';
      sel.dispatchEvent(new win.Event('change'));
      await settle();
      expect((doc.querySelector('.pb-vl-leer') as HTMLElement).textContent).toBe('Nichts gefunden.');
    });
    it('a change of the project RESETS the department: from one project (gameplay chosen) to all projects, and the other way round', async () => {
      const { app, doc, oeffne, urls, settle, win } = await boot(undefined, { projekte: ZWEI, fuerAlle: false });
      await oeffne();
      const sel = () => doc.querySelector('.pb-vl-abt') as HTMLSelectElement;
      sel().value = 'gameplay';
      sel().dispatchEvent(new win.Event('change'));
      await settle();
      expect(urls.at(-1)).toBe('/api/board/verlauf?projekt=neon&abt=gameplay&n=50');
      // the user leaves the project view for "alle Projekte": the view opens afresh, no department
      app._board.fuerAnsicht = null;
      app._board.fuerAlle = true;
      await oeffne();
      expect(urls.at(-1)).toBe('/api/board/verlauf?n=50');
      expect(sel().value).toBe('');
      // and back into ONE project: again afresh
      app._board.fuerAnsicht = null;
      sel().value = 'welt';
      sel().dispatchEvent(new win.Event('change'));
      await settle();
      app._board.fuerAlle = false;
      app._board.fuerAnsicht = null;
      await oeffne();
      expect(urls.at(-1)).toBe('/api/board/verlauf?projekt=neon&n=50');
      expect(sel().value).toBe('');
    });
    it('a chosen department the scope no longer has is dropped, not sent (the filter starts afresh instead of an error)', async () => {
      const { app, urls, settle, oeffne } = await boot(undefined, { projekte: ZWEI });
      await oeffne();
      app._board.verlauf.abt = 'qa';
      app._board.list.projekte = [{ key: 'neon', name: 'Neon', abteilungen: ['welt'] }]; // zweit is gone
      await app._boardVerlaufLade(false);
      await settle();
      expect(urls.at(-1)).toBe('/api/board/verlauf?n=50');
      expect(app._board.verlauf.abt).toBe('');
    });
  });

  it('the search waits 300 ms after the last key (one request), sends `q`, and the field keeps its focus and caret when the answer lands', async () => {
    const { doc, win, oeffne, urls, settle } = await boot();
    await oeffne();
    const timers: { fn: () => void; ms: number; id: number }[] = [];
    let nextId = 100;
    win.setTimeout = (fn: () => void, ms: number) => {
      timers.push({ fn, ms, id: nextId });
      return nextId++;
    };
    const cleared: number[] = [];
    win.clearTimeout = (id: number) => cleared.push(id);
    const such = doc.getElementById('pbVlSuche') as HTMLInputElement;
    such.focus();
    for (const t of ['t', 'tu', 'tun']) {
      such.value = t;
      such.dispatchEvent(new win.Event('input', { bubbles: true }));
    }
    expect(urls).toHaveLength(1); // nothing yet
    expect(timers.map((t) => t.ms)).toEqual([300, 300, 300]);
    expect(cleared.length).toBeGreaterThanOrEqual(2); // each key replaces the timer
    timers.at(-1)!.fn();
    await settle();
    expect(urls).toHaveLength(2);
    expect(urls.at(-1)).toBe('/api/board/verlauf?q=tun&n=50');
    const neu = doc.getElementById('pbVlSuche') as HTMLInputElement;
    expect(neu.value).toBe('tun');
    expect(doc.activeElement).toBe(neu);
    expect(neu.selectionStart).toBe(3);
  });

  it('an answer for a filter that has changed meanwhile is dropped', async () => {
    const frei: ((v: unknown) => void)[] = [];
    const { doc, oeffne, settle } = await boot(() => new Promise((r) => frei.push(r)) as never);
    const p = oeffne();
    await settle();
    // the first (unfiltered) request is still open: switch a kind on, which asks again
    chip(doc, 'abnahme').click();
    await settle();
    expect(frei).toHaveLength(2);
    frei[1]({ zeilen: [z(2, { frage: 'NEU' })], weiter: null, gesamt: 1 }); // the newer one answers first
    await settle();
    frei[0]({ zeilen: [z(1, { frage: 'ALT' })], weiter: null, gesamt: 1 });
    await settle();
    await p;
    expect(zeilen(doc).map((r) => q1(r, '.pb-vl-frage').textContent)).toEqual(['NEU']);
  });
});

describe('more, empty, error', () => {
  it('"Mehr laden" asks with the cursor, appends the next rows, and goes when there is no more', async () => {
    const CUR = `${ts(2)}|00000000-0000-4000-8000-000000000002`;
    const { doc, oeffne, urls, settle } = await boot((url) =>
      url.includes('vor=')
        ? { zeilen: [z(1)], weiter: null, gesamt: 3 }
        : { zeilen: [z(3), z(2)], weiter: CUR, gesamt: 3 }
    );
    await oeffne();
    expect(zeilen(doc)).toHaveLength(2);
    const mehr = q1(doc, '.pb-vl-mehr') as HTMLButtonElement;
    expect(mehr.textContent).toBe('Mehr laden');
    mehr.click();
    await settle();
    expect(urls.at(-1)).toBe(`/api/board/verlauf?vor=${encodeURIComponent(CUR)}&n=50`);
    expect(zeilen(doc).map((r) => q1(r, '.pb-vl-frage').textContent)).toEqual(['Frage 3?', 'Frage 2?', 'Frage 1?']);
    expect(doc.querySelector('.pb-vl-mehr')).toBeNull();
    expect(q1(doc, '.pb-vl-zaehler').textContent).toBe('3 Einträge');
  });

  it('a filter change starts at the first page again (no cursor)', async () => {
    const { doc, oeffne, urls, settle } = await boot(() => ({
      zeilen: [z(2)],
      weiter: `${ts(2)}|00000000-0000-4000-8000-000000000002`,
      gesamt: 5,
    }));
    await oeffne();
    chip(doc, 'abnahme').click();
    await settle();
    expect(urls.at(-1)).not.toContain('vor=');
  });

  it('nothing yet: "Noch nichts entschieden."; with a filter or a search: "Nichts gefunden."', async () => {
    const { doc, oeffne, settle } = await boot(() => ({ zeilen: [], weiter: null, gesamt: 0 }));
    await oeffne();
    expect(q1(doc, '.pb-vl-leer').textContent).toBe('Noch nichts entschieden.');
    expect(q1(doc, '.pb-vl-zaehler').textContent).toBe('0 Einträge');
    chip(doc, 'abnahme').click();
    await settle();
    expect(q1(doc, '.pb-vl-leer').textContent).toBe('Nichts gefunden.');
  });

  it('a failed read: a sentence and "Nochmal"; the rows read before stay; "Nochmal" asks again', async () => {
    let fehl = false;
    const { doc, oeffne, settle, urls } = await boot(() =>
      fehl ? null : { zeilen: [z(1)], weiter: `${ts(1)}|00000000-0000-4000-8000-000000000001`, gesamt: 2 }
    );
    await oeffne();
    fehl = true;
    (q1(doc, '.pb-vl-mehr') as HTMLElement).click();
    await settle();
    expect(q1(doc, '.pb-vl-fehler').textContent).toContain('Konnte nicht geladen werden.');
    expect(zeilen(doc)).toHaveLength(1);
    fehl = false;
    (q1(doc, '.pb-vl-fehler button') as HTMLElement).click();
    await settle();
    expect(urls.at(-1)).toContain('vor=');
    expect(doc.querySelector('.pb-vl-fehler')).toBeNull();
  });

  it('a first read that fails: the sentence, no rows, nothing breaks', async () => {
    const { doc, oeffne } = await boot(() => null);
    await oeffne();
    expect(q1(doc, '.pb-vl-fehler')).toBeTruthy();
    expect(zeilen(doc)).toHaveLength(0);
  });

  it('after a board change the first page is read again while the view is open', async () => {
    const { app, oeffne, urls, settle } = await boot();
    await oeffne();
    const n = urls.length;
    app._boardVerlaufNeu();
    await settle();
    expect(urls.length).toBe(n + 1);
    app._board.fuerAnsicht = null;
    app._boardVerlaufNeu();
    await settle();
    expect(urls.length).toBe(n + 1);
  });
});

describe('reading only, and text only', () => {
  it('no way to answer or change: no field but the search, no option button, no "Ändern", no send button', async () => {
    const { doc, oeffne } = await boot(() => ({
      zeilen: [z(3), z(2, { art: 'nachbessern', optionen: undefined, wahl: undefined, grund: 'x' })],
      weiter: null,
      gesamt: 2,
    }));
    await oeffne();
    const v = q1(doc, '.pb-vl');
    expect([...v.querySelectorAll('textarea, input')].map((e) => e.id)).toEqual(['pbVlSuche']);
    expect(v.querySelector('[data-ent-opt], .pb-ent-bestaetigen, #pbFuerApprove')).toBeNull();
    const knoepfe = [...v.querySelectorAll('button')].map((b) => b.textContent);
    expect(knoepfe.join('|')).not.toMatch(/Ändern|Antworten|Senden|Abnehmen|Bestätigen/);
    expect(v.querySelectorAll('.pb-vl-option button').length).toBe(0);
  });

  it('server text only as text: markup in every field stays text, no element is made from it', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { doc, oeffne } = await boot(() => ({
      zeilen: [
        z(3, {
          kartenTitel: evil,
          frage: evil,
          titel: evil,
          worum: evil,
          optionen: [{ key: 'a', text: evil }],
          wahl: { text: evil, ueberApi: false },
          frueher: [{ text: evil, ts: ts(1), ueberApi: false, abgeloestDurch: { text: evil, ts: ts(2) } }],
          zurueckgezogen: { grund: evil, ts: ts(3) },
        }),
        z(2, { art: 'nachbessern', optionen: undefined, wahl: undefined, grund: evil, aenderung: evil }),
        z(1, {
          art: 'abnahme',
          urteile: true,
          optionen: undefined,
          wahl: undefined,
          pruefpunkte: [{ id: 'p1', text: evil, wert: 'ok', urteilText: evil }],
        }),
      ],
      weiter: null,
      gesamt: 3,
    }));
    await oeffne();
    const v = q1(doc, '.pb-vl');
    expect(v.querySelector('img[onerror], img[src="x"]')).toBeNull();
    expect(v.textContent).toContain(evil);
    expect(v.innerHTML).not.toContain('<img');
  });

  it('no innerHTML, no eval-like call in the file', () => {
    const src = read('board-verlauf-ui.js');
    expect(src).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML|document\.write|\beval\(/);
  });

  it('the stylesheet: rows are one column, the filter wraps (phone), long words break', () => {
    const css = read('board.css');
    expect(css).toMatch(/\.pb-vl-filter \{[^}]*flex-wrap: wrap;/);
    expect(css).toMatch(/\.pb-vl-zeile \{[^}]*display: grid;[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.pb-vl-suche \{[^}]*min-width: 0;/);
  });
});
