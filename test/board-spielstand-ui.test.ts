/**
 * @fileoverview S4 display (board-spielstand-ui.js and its hooks in board-stand-ui.js, board-look-ui.js, board-fuerdich-ui.js) in jsdom: the line of every state the server derived
 * (text and colour), the dev state a picture was compared on and "dev ist seitdem weiter", "Markierung ausstehend seit <Datum mit Zone>" as long as `markiert` is missing,
 * nothing for a picture Joe did not choose or did not pick, the newest pick of a picture (or the named event), the line under the picture of a card and of the look approval, the hints for
 * "Wartet auf dich" (text, no button), and text only.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
function boot(daten: unknown) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-stand-ui.js', 'board-look-ui.js', 'board-spielstand-ui.js'].map(pub).join('\n')}\nboardSpielstandDaten = ${JSON.stringify(daten)};\nwindow.__f = { text: boardSpielstandText, zeile: boardSpielstandZeileEl, bild: boardBildStandEl, look: boardLookStaendeEl };\nwindow.__App = CodemanApp;`
  );
  return win;
}
const K = 'c0c0c0c0-1111-4222-8333-444455556666';
const EV = 'a0a0a0a0-1111-4222-8333-444455556666';
const vor = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const wahl = (anzeige: Record<string, unknown> | null, o: Record<string, unknown> = {}) => ({
  scope: 'task:3f2a91c0-1111-4111-8111-000000000001',
  karte: '3f2a91c0-1111-4111-8111-000000000001',
  ereignis: EV,
  kopie: K,
  typ: 'entschieden',
  gewaehlt: true,
  klickTs: vor(72),
  anzeige,
  ...o,
});

describe('S4 display: one line per state', () => {
  it.each([
    ['noch-nicht-im-spiel', 'Noch nicht im Spiel · seit 3 Tagen', 'warn'],
    ['in-dev-bild-ungeprueft', 'In dev, Bild ungeprüft · seit 3 Tagen', 'warn'],
    ['in-dev-bild-nicht-pruefbar', 'In dev, Bild nicht prüfbar · seit 3 Tagen', 'warn'],
    ['bild-passt-nicht-in-dev', 'Bild passt, noch nicht in dev · seit 3 Tagen', 'warn'],
    ['im-spiel', 'Im Spiel', 'ok'],
    ['bild-weicht', 'Bild weicht ab', 'bad'],
    ['abgeloest', 'Abgelöst: Joe hat seine Wahl geändert', 'ohne'],
    ['unzugeordnet', 'Bild keiner Option zugeordnet', 'ohne'],
  ])('%s: "%s" (%s)', (zustand, text, klasse) => {
    const win = boot({ wahlen: [wahl({ zustand, seit: vor(72) })] });
    const z = win.__f.zeile(K);
    expect(z.textContent).toBe(text);
    expect(z.classList.contains(klasse)).toBe(true);
    expect(z.dataset.zustand).toBe(zustand);
  });
  it('K10: "im Spiel" names the dev state the picture was compared on, and that dev has moved on since; "bild weicht ab" shows the proof', () => {
    const win = boot({
      wahlen: [wahl({ zustand: 'im-spiel', seit: vor(1), geprueftAuf: 'abc1234', devSeitdem: 'def5678' })],
    });
    expect(win.__f.zeile(K).textContent).toBe(
      'Im Spiel · Bild passt, geprüft auf abc1234 · dev ist seitdem weiter (def5678)'
    );
    const w2 = boot({
      wahlen: [wahl({ zustand: 'bild-weicht', seit: vor(1), geprueftAuf: 'abc1234', beleg: 'Ringe fehlen' })],
    });
    expect(w2.__f.zeile(K).textContent).toBe('Bild weicht ab · verglichen auf abc1234 · Ringe fehlen');
    const w3 = boot({
      wahlen: [wahl({ zustand: 'in-dev-bild-nicht-pruefbar', seit: vor(1), geprueftAuf: 'abc1234' })],
    });
    expect(w3.__f.zeile(K).textContent).toContain('geprüft auf abc1234');
  });
  it('BK: "Markierung ausstehend seit <Datum mit Zone>" while `markiert` is missing; "markiert" once it is there', () => {
    const win = boot({
      wahlen: [
        wahl({ zustand: 'noch-nicht-im-spiel', seit: vor(25), markierung: 'ausstehend', markierungSeit: vor(25) }),
      ],
    });
    expect(win.__f.zeile(K).textContent).toMatch(
      /^Noch nicht im Spiel · seit 25 h · Markierung ausstehend seit \d\d\.\d\d\.\d{4} \d\d:\d\d \([+-]\d\d:\d\d\)$/
    );
    const ok = boot({ wahlen: [wahl({ zustand: 'im-spiel', seit: vor(1), markierung: 'ok', tag: 'joe/x' })] });
    expect(ok.__f.zeile(K).textContent).toBe('Im Spiel · markiert');
    expect(ok.__f.zeile(K).textContent).not.toContain('ausstehend');
  });
  it('a picture Joe did not choose (no state), a picture without a pick, and a page that has not read anything show nothing', () => {
    expect(boot({ wahlen: [wahl(null, { gewaehlt: false })] }).__f.zeile(K)).toBeNull();
    expect(
      boot({ wahlen: [wahl({ zustand: 'im-spiel', seit: vor(1) })] }).__f.zeile('d0d0d0d0-1111-4222-8333-444455556666')
    ).toBeNull();
    expect(boot(null).__f.zeile(K)).toBeNull();
  });
  it('of two picks of one picture (a changed answer) the newest counts; with an event named, that event', () => {
    const win = boot({
      wahlen: [
        wahl({ zustand: 'abgeloest', seit: vor(100) }, { ereignis: 'e1', klickTs: vor(100) }),
        wahl({ zustand: 'in-dev-bild-ungeprueft', seit: vor(10) }, { ereignis: 'e2', klickTs: vor(10) }),
      ],
    });
    expect(win.__f.zeile(K).dataset.zustand).toBe('in-dev-bild-ungeprueft');
    expect(win.__f.zeile(K, 'e1').dataset.zustand).toBe('abgeloest');
  });
  it('under the picture of a card: the line of its state, then the line of the game; a picture with no state of its own gets none of either', () => {
    const win = boot({ wahlen: [wahl({ zustand: 'im-spiel', seit: vor(1) })] });
    const stand = {
      sha: 'a'.repeat(40),
      branch: 'b',
      repo: 'r',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
    };
    const el = win.__f.bild({ art: 'datei', kopie: { id: K }, stand }, { fehlt: true });
    const zeilen = [...el.querySelectorAll('.pb-bild-stand-zeile')].map((z: Element) => z.textContent);
    expect(zeilen).toHaveLength(2);
    expect(zeilen[0]).toContain('Stand aaaaaaa');
    expect(zeilen[1]).toBe('Im Spiel');
    expect(win.__f.bild({ art: 'datei', kopie: { id: K } }, {})).toBeNull();
  });
  it('under the picture of the look approval: the line of the pick of that event (a candidate has none)', () => {
    const win = boot({
      wahlen: [wahl({ zustand: 'noch-nicht-im-spiel', seit: vor(5) }, { ereignis: 'look1', typ: 'abnahme' })],
    });
    const stand = {
      sha: 'a'.repeat(40),
      branch: 'b',
      repo: 'r',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
    };
    const eintrag = (id: string) => ({
      id,
      stufe: 'abgenommen',
      bild: K,
      bilder: [{ bild: K, bildName: 'Heck', stand }],
    });
    expect(win.__f.look(eintrag('look1'), 'Abgenommen').querySelector('.pb-spielstand').textContent).toBe(
      'Noch nicht im Spiel · seit 5 h'
    );
    expect(win.__f.look(eintrag('look2'), 'Kandidat').querySelector('.pb-spielstand')).toBeNull();
  });
  it('markup in a proof or a title stays text', () => {
    const win = boot({
      wahlen: [wahl({ zustand: 'bild-weicht', seit: vor(1), beleg: '<img src=x onerror=alert(1)>' })],
    });
    const z = win.__f.zeile(K);
    expect(z.querySelector('img')).toBeNull();
    expect(z.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('S4 display: the hints in "Wartet auf dich" (K4: only a hint type is added, no button)', () => {
  const hinweis = (art: string, o: Record<string, unknown> = {}) => ({
    karte: '3f2a91c0-1111-4111-8111-000000000001',
    ereignis: EV,
    kopie: K,
    art,
    anzeige: { zustand: art === 'weicht' ? 'bild-weicht' : 'noch-nicht-im-spiel', seit: vor(72) },
    ...o,
  });
  const els = (daten: unknown, cards: unknown[] = []) => {
    const win = boot(daten);
    const self = { _board: { list: { cards } } };
    return win.__App.prototype._boardSpielstandHinweisEls.call(self) as HTMLElement[];
  };
  it('"Deine Wahl … ist seit 3 Tagen nicht im Spiel" and "… weicht ab", with the card title when the page knows it; plain paragraphs, no button, no link', () => {
    const cards = [{ task: '3f2a91c0-1111-4111-8111-000000000001', title: 'Kegel', titelJoe: { text: 'Die Kegel' } }];
    const a = els({ wahlen: [], hinweise: [hinweis('offen'), hinweis('weicht', { kopie: 'x' })] }, cards);
    expect(a.map((e) => e.textContent)).toEqual([
      'Deine Wahl „Die Kegel“ ist seit 3 Tagen nicht im Spiel.',
      'Deine Wahl „Die Kegel“ weicht ab.',
    ]);
    for (const e of a) {
      expect(e.tagName).toBe('P');
      expect(e.querySelector('button, a')).toBeNull();
    }
    expect(a[1].classList.contains('bad')).toBe(true);
    expect(a[0].classList.contains('warn')).toBe(true);
  });
  it('without a known card the hint has no title; without hints (or before the first read) there is nothing', () => {
    expect(els({ wahlen: [], hinweise: [hinweis('offen')] })[0].textContent).toBe(
      'Deine Wahl ist seit 3 Tagen nicht im Spiel.'
    );
    expect(els({ wahlen: [], hinweise: [] })).toEqual([]);
    expect(els(null)).toEqual([]);
  });
  it('the side list appends the hints AFTER the waiting cards and adds nothing else (the source of `_boardFuerSide` keeps its order)', () => {
    const src = pub('board-fuerdich-ui.js');
    const i = src.indexOf("if (!q.length) stack.append(boardEl('p', 'pb-note', 'Nichts.'));");
    const j = src.indexOf('_boardSpielstandHinweisEls');
    const k = src.indexOf('const laeuft = this._boardFuerLaeuft(cards);');
    expect(i).toBeGreaterThan(0);
    expect(j).toBeGreaterThan(i);
    expect(k).toBeGreaterThan(j);
  });
});
