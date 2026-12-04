/**
 * @fileoverview The state under each picture (Stand-Sperren S2a; board-stand-ui.js `boardBildStandEl` / `boardBilderStandEl` / `boardBildStandText`,
 * the gallery `boardTeileEl` of board-ui.js, `boardCommitEl` with `stand`) in jsdom: the line of a clean, a dirty and an unchecked state (W3), a
 * snapshot ("Snapshot von", never for "dirty"), "in dev: ungeprüft" for a sidecar (K8), the reason of a picture without code, "Stand unklar"
 * for an old picture of a DECISION only, the extras small with a long or multi-line text foldable (K12: pre-wrap, textContent), markup as text,
 * a line under the picture that is shown in a gallery with parts, and the twin of the server's text (`bildStandText`, board-commit.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { bildStandText } from '../src/board/board-commit.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const css = pub('board.css');
function boot() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-stand-ui.js'].map(pub).join('\n')}\nwindow.__f = { text: boardBildStandText, el: boardBildStandEl, liste: boardBilderStandEl, commit: boardCommitEl, teile: boardTeileEl };`
  );
  return win;
}
const H40 = (c: string) => c.repeat(40);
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
const kopie = (n: number) => ({
  id: `c0c0c0c0-1111-4222-8333-${String(n).padStart(12, '0')}`,
  mime: 'image/png',
  size: 8,
});
const ref = (n: number, o: Record<string, unknown> = {}) => ({
  art: 'datei',
  host: 'albus',
  pfad: `/x/bild${n}.png`,
  kopie: kopie(n),
  ...o,
});

describe('the line under a picture (clean, dirty, unchecked, snapshot, in dev)', () => {
  it('clean sidecar state: "Stand abc1234 (branch, repo) · in dev: ungeprüft", no warning', () => {
    const win = boot();
    const b = win.__f.el(ref(1, { stand: stand() }));
    const z = b.querySelector('.pb-bild-stand-zeile');
    expect(z.textContent).toBe('Stand aaaaaaa (feat/x, neon) · in dev: ungeprüft');
    expect(z.classList.contains('warn')).toBe(false);
  });
  it('W3: dirty true = "nicht committet, Patch <8>" in the warning colour; dirty null = "Arbeitsbaum nicht geprüft" in the warning colour too, never like clean', () => {
    const win = boot();
    const d = win.__f
      .el(ref(1, { stand: stand({ dirty: true, patch_sha256: 'e'.repeat(64) }) }))
      .querySelector('.pb-bild-stand-zeile');
    expect(d.textContent).toContain('nicht committet, Patch eeeeeeee');
    expect(d.classList.contains('warn')).toBe(true);
    const n = win.__f
      .el(
        ref(1, {
          stand: stand({
            dirty: null,
            quelle: 'git',
            head_sha: undefined,
            bild_sha256: undefined,
            inDev: true,
            devRef: 'origin/dev',
          }),
        })
      )
      .querySelector('.pb-bild-stand-zeile');
    expect(n.textContent).toBe('Stand aaaaaaa (feat/x, neon) · Arbeitsbaum nicht geprüft · in dev: ja');
    expect(n.classList.contains('warn')).toBe(true);
  });
  it('a snapshot always says "Snapshot von <head_sha 7>" and that never stands for "dirty"', () => {
    const win = boot();
    const t = win.__f.el(ref(1, { stand: stand({ head_sha: H40('b') }) })).querySelector('.pb-bild-stand-zeile');
    expect(t.textContent).toContain('Snapshot von bbbbbbb');
    expect(t.textContent).not.toContain('nicht committet');
    expect(t.classList.contains('warn')).toBe(false);
    expect(win.__f.text(stand({ head_sha: H40('a') }))).not.toContain('Snapshot');
  });
  it('a state from the agent\'s git says in dev ja / nein / unbekannt, with no "ungeprüft"', () => {
    const win = boot();
    for (const [inDev, w] of [
      [true, 'ja'],
      [false, 'nein'],
      [null, 'unbekannt'],
    ] as const)
      expect(
        win.__f.text(stand({ quelle: 'git', dirty: null, inDev, devRef: inDev === null ? null : 'origin/dev' }))
      ).toContain(`in dev: ${w}`);
  });
  it('the twin of the server text: the same words for clean, dirty, unchecked, snapshot and git states', () => {
    const win = boot();
    for (const s of [
      stand(),
      stand({ dirty: true, patch_sha256: 'e'.repeat(64) }),
      stand({ head_sha: H40('b') }),
      stand({ dirty: null, quelle: 'git', inDev: false, devRef: 'dev' }),
      stand({ quelle: 'git', dirty: null, inDev: null }),
    ])
      expect(win.__f.text(s)).toBe(bildStandText(s as never));
  });
});

describe('without code, and "Stand unklar"', () => {
  it('a picture without code shows its reason (text only)', () => {
    const win = boot();
    const t = win.__f.el(ref(1, { ohneStand: { grund: '<b>Plan</b>' } })).querySelector('.pb-bild-stand-zeile');
    expect(t.textContent).toBe('kein Code-Stand: <b>Plan</b>');
    expect(t.querySelector('b')).toBeNull();
  });
  it('N5: an old picture says "Stand fehlt" in the warning colour (instead of the neutral "Stand unklar") where nothing else covers it; nothing where a commit of the request holds it', () => {
    const win = boot();
    const f = win.__f.el(ref(1), { fehlt: true });
    expect(f.textContent).toBe('Stand fehlt');
    expect(f.querySelector('.pb-bild-stand-zeile').classList.contains('fehlt')).toBe(true);
    expect(win.__f.el(ref(1))).toBeNull();
    expect(win.__f.liste([ref(1)])).toBeNull();
    expect(win.__f.liste([ref(1)], { fehlt: true }).textContent).toBe('Stand fehlt');
    expect(css).toMatch(/\.pb-bild-stand-zeile\.fehlt \{[^}]*color: var\(--pb-warn\);/);
  });
  it('a list over several pictures names each by its file; a ref without a copy is not a picture here', () => {
    const win = boot();
    const l = win.__f.liste([
      ref(1, { stand: stand() }),
      ref(2, { ohneStand: { grund: 'Foto' } }),
      { art: 'datei', host: 'albus', pfad: '/x/ohne.png', stand: stand() },
    ]);
    expect([...l.querySelectorAll('.pb-bild-stand-name')].map((e: Element) => e.textContent)).toEqual([
      'bild1.png',
      'bild2.png',
    ]);
    expect(l.querySelectorAll('.pb-bild-stand')).toHaveLength(2);
  });
});

describe('the extras (K12)', () => {
  it('a short scalar is "Schlüssel: Wert"; a long or multi-line text is foldable and whole; numbers, booleans and null as text', () => {
    const win = boot();
    const lang = 'x'.repeat(200);
    const b = win.__f.el(
      ref(1, {
        stand: stand({
          extra: { geraet: 'Huff', dev_boot: 'zeile 1\nzeile 2', lang, zahl: 3, an: true, nichts: null },
        }),
      })
    );
    expect([...b.querySelectorAll('.pb-bild-stand-feld')].map((e: Element) => e.textContent)).toEqual([
      'geraet: Huff',
      'zahl: 3',
      'an: true',
      'nichts: null',
    ]);
    const d = [...b.querySelectorAll('details')];
    expect(d.map((x: Element) => x.querySelector('summary')!.textContent)).toEqual(['dev_boot', 'lang']);
    expect(d[0].querySelector('pre')!.textContent).toBe('zeile 1\nzeile 2');
    expect(d[1].querySelector('pre')!.textContent).toBe(lang); // nothing is cut
  });
  it('markup in a value stays text; the stylesheet keeps line breaks (pre-wrap) and the colours come from the board variables', () => {
    const win = boot();
    const evil = '<img src=x onerror=alert(1)>';
    const b = win.__f.el(ref(1, { stand: stand({ branch: evil, extra: { k: evil, dev_boot: `${evil}\n${evil}` } }) }));
    expect(b.querySelector('img')).toBeNull();
    expect(b.textContent).toContain(evil);
    expect(css).toMatch(/\.pb-bild-stand-pre \{[^}]*white-space: pre-wrap;/);
    const teil = css.slice(css.indexOf('/* Stand-Sperren S2a'));
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
});

describe('a gallery with parts: the line of the picture that is shown', () => {
  it('shows the state under the big picture and follows a tap on a part', () => {
    const win = boot();
    const refs = [
      ref(1, { stand: stand() }),
      ref(2, { stand: stand({ sha: H40('b'), head_sha: H40('b') }) }),
      ref(3, { ohneStand: { grund: 'Foto' } }),
    ];
    const teile = [
      { name: 'L1', zustand: 'ok', bild: kopie(1).id },
      { name: 'L2', zustand: 'ok', bild: kopie(2).id },
    ];
    const w = win.__f.teile('3f2a', teile, refs, undefined, undefined, { fehlt: true });
    win.document.body.append(w);
    const zeile = () => w.querySelector('.pb-teil-stand .pb-bild-stand-zeile')?.textContent;
    const kachel = (k: number) => w.querySelectorAll('.pb-teil')[k] as HTMLButtonElement;
    expect(zeile()).toBe('kein Code-Stand: Foto'); // the overview picture is the one no part names
    kachel(0).click();
    expect(zeile()).toContain('Stand aaaaaaa');
    kachel(1).click();
    expect(zeile()).toContain('Stand bbbbbbb');
    kachel(1).click(); // a second tap goes back to the overview
    expect(zeile()).toBe('kein Code-Stand: Foto');
  });
  it('an old picture in a decision gallery says "Stand fehlt"; in a request gallery nothing', () => {
    const win = boot();
    const w = win.__f.teile(
      '3f2a',
      [{ name: 'L1', zustand: 'ok', bild: kopie(1).id }],
      [ref(1)],
      undefined,
      undefined,
      { fehlt: true }
    );
    expect(w.querySelector('.pb-teil-stand').textContent).toBe('Stand fehlt');
    const v = win.__f.teile('3f2a', [{ name: 'L1', zustand: 'ok', bild: kopie(1).id }], [ref(1)]);
    expect(v.querySelector('.pb-teil-stand').textContent).toBe('');
  });
});

describe('the line of the request as a whole (`boardCommitEl` with `stand`)', () => {
  it('several states: one grey line that says where the states are; no commit, no "Stand unklar"', () => {
    const win = boot();
    expect(win.__f.commit(undefined, undefined, { mehrere: true }).textContent).toBe(
      'mehrere Stände: der Stand steht unter jedem Bild'
    );
    expect(win.__f.commit(undefined, undefined, { ohneStand: { mehrere: true } }).textContent).toBe(
      'kein Code-Stand (je Bild): die Gründe stehen unter jedem Bild'
    );
  });
  it('one state for all pictures reads like a commit; one reason like "kein Code-Stand"; nothing at all stays "Stand unklar"', () => {
    const win = boot();
    expect(win.__f.commit(undefined, undefined, stand({ dirty: false })).textContent).toContain('Stand: ');
    expect(win.__f.commit(undefined, undefined, { ohneStand: { grund: 'Plan' } }).textContent).toBe(
      'kein Code-Stand: Plan'
    );
    expect(win.__f.commit(undefined, undefined, undefined).textContent).toBe('Stand unklar');
  });
});

describe('K28: the line of the request shows "in dev: ungeprüft" for a state from a sidecar', () => {
  it('a commit that equals the state of a sidecar picture, or a sidecar state itself: "ungeprüft"; from the agent\'s git or without pictures: "unbekannt"', () => {
    const win = boot();
    const commit = {
      sha: H40('a'),
      branch: 'feat/x',
      repo: 'neon',
      devRef: null,
      inDev: null,
      geprueftAm: '2026-12-04T21:00:00.000Z',
    };
    const aus = (refs: unknown[], stand?: unknown) => win.__f.commit(commit, undefined, stand, refs).textContent;
    expect(aus([ref(1, { stand: stand() })])).toContain('in dev: ungeprüft');
    expect(aus([], stand())).toContain('in dev: ungeprüft'); // `anfrage.stand` (several branches too long for a commit: no commit)
    expect(win.__f.commit(undefined, undefined, stand()).textContent).toContain('in dev: ungeprüft');
    expect(aus([ref(1, { stand: stand({ quelle: 'git', dirty: null }) })])).toContain('in dev: unbekannt');
    expect(aus([ref(1, { stand: stand({ sha: H40('b') }) })])).toContain('in dev: unbekannt'); // another picture's state
    expect(aus([])).toContain('in dev: unbekannt');
    expect(
      win.__f.commit({ ...commit, inDev: true, devRef: 'origin/dev' }, undefined, undefined, [
        ref(1, { stand: stand() }),
      ]).textContent
    ).toContain('in dev: ja');
  });
  it('the full state of a long-branch approval (no commit) reads like a commit', () => {
    const win = boot();
    const t = win.__f.commit(undefined, undefined, stand({ branch: 'b'.repeat(500) })).textContent;
    expect(t.startsWith('Stand: aaaaaaa (')).toBe(true);
  });
});
