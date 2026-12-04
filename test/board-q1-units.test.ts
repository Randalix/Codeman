/**
 * @fileoverview Q1 (Regel 18), the pure parts: (2) the writing rule for line breaks follows the field's DEFINITION (reading stays by name),
 * (3) the anchor text "zum ganzen Punkt" in the display, the CLI line and the mail, (4) cut matrix columns named, (5) the template
 * `standard-look` is derived from `standard` in one place and arrives in the browser as a page whose head carries the look for sub-points
 * only (K1; the browser's twin of the rule agrees with the server's), (8) `feldWert`.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MS_FELDER_KAPITEL,
  MS_FELDER_LEVEL,
  feldWert,
  normalizeFelder,
  type MsFeldDef,
} from '../src/board/board-ms-info.js';
import { ankerText } from '../src/board/board-ms-kommentar.js';
import { abnahmeMatrix, MAX_ABNAHME_SPALTEN } from '../src/board/board-abnahme.js';
import { SEITE_VORLAGEN, seiteFuer, seiteHatLook, seiteLookFuer, seiteOf } from '../src/board/board-seite.js';
import { loadProjects } from '../src/board/board-projects.js';
import { agentBoardPunktKommentar } from '../src/cli-agent-board.js';
import type { AgentDeps } from '../src/cli-agent.js';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

describe("(2) the writing rule for line breaks is the field's DEFINITION", () => {
  const eigen: MsFeldDef[] = [
    { key: 'story', label: 'Story', max: 300 }, // a field named like a chapter field, WITHOUT `mehrzeilig`
    { key: 'langtext', label: 'Langtext', max: 300, mehrzeilig: true },
    { key: 'strecke', label: 'Strecke', max: 300 },
  ];
  it('a field without `mehrzeilig` refuses a line break even when its NAME is a chapter field name', () => {
    const r = normalizeFelder({ story: 'a\nb' }, eigen);
    expect(r).toEqual({ error: 'story must be one line' });
  });
  it('a field with `mehrzeilig: true` takes line breaks (not a tab)', () => {
    expect(normalizeFelder({ langtext: 'a\nb' }, eigen)).toEqual({ felder: { langtext: 'a\nb' } });
    expect(normalizeFelder({ langtext: 'a\tb' }, eigen)).toEqual({ error: 'langtext must be one line' });
  });
  it('the chapter set (konzept, story: mehrzeilig) is unchanged', () => {
    expect(normalizeFelder({ konzept: 'a\nb', story: 'c\nd' }, MS_FELDER_KAPITEL)).toEqual({
      felder: { konzept: 'a\nb', story: 'c\nd' },
    });
  });
  it('the level set stays one line', () => {
    for (const f of MS_FELDER_LEVEL)
      expect(normalizeFelder({ [f.key]: 'a\nb' }, MS_FELDER_LEVEL), f.key).toEqual({
        error: `${f.key} must be one line`,
      });
  });
  it('READING stored lines (no `allowed`): by name, as before, so nothing stored is read differently', () => {
    expect(normalizeFelder({ konzept: 'a\nb' })).toEqual({ felder: { konzept: 'a\nb' } });
    expect(normalizeFelder({ story: 'a\nb' })).toEqual({ felder: { story: 'a\nb' } });
    expect(normalizeFelder({ strecke: 'a\nb' })).toEqual({ error: 'strecke must be one line' });
  });
  it('the limits and keys still apply (an unknown key, too long)', () => {
    expect((normalizeFelder({ nirgends: 'x' }, eigen) as { error: string }).error).toMatch(/unknown field nirgends/);
    expect((normalizeFelder({ langtext: 'x'.repeat(301) }, eigen) as { error: string }).error).toMatch(/langtext/);
  });
});

describe('(8) feldWert', () => {
  it('the whole text before the first line; the first line without `felderLang`; undefined for a field the entry does not set; "" for a cleared one', () => {
    const e = { felder: { konzept: 'a …', story: 's', leer: '' }, felderLang: { konzept: 'a\nb' } };
    expect(feldWert(e, 'konzept')).toBe('a\nb');
    expect(feldWert(e, 'story')).toBe('s');
    expect(feldWert(e, 'leer')).toBe('');
    expect(feldWert(e, 'nirgends')).toBeUndefined();
    expect(feldWert({ felder: { konzept: 'a' } }, 'konzept')).toBe('a');
  });
  it('a `felderLang` key that has no `felder` entry is not a value (own keys only)', () => {
    expect(feldWert({ felder: {}, felderLang: { konzept: 'a\nb' } }, 'konzept')).toBeUndefined();
    expect(feldWert({ felder: {} }, 'constructor')).toBeUndefined();
    expect(feldWert({ felder: { konzept: 'x' }, felderLang: {} }, 'toString')).toBeUndefined();
  });
});

describe('(3) "zum ganzen Punkt": the display, the CLI line and the mail', () => {
  it("the server's anchor text (the display `ort`, the CLI's fallback and the mail all use it)", () => {
    expect(ankerText({ teil: 'punkt' }, null)).toBe('zum ganzen Punkt');
    expect(ankerText({ teil: 'punkt' }, 3, null)).toBe('zum ganzen Punkt');
  });
  it("the browser's own text for the comment pins and the list", () => {
    const win = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' }).window as any;
    win.eval(`class CodemanApp {}\n${pub('board-levelkommentar-ui.js')}\nwindow.__ort = boardKmOrt;`);
    expect(win.__ort({ teil: 'punkt' }, null, null)).toBe('zum ganzen Punkt');
  });
  it('the CLI line of `punkt-kommentar ls` names it (no `ort` from the server: the fallback)', async () => {
    const out: string[] = [];
    const deps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      json: false,
      now: () => Date.now(),
      io: { out: (l: string) => out.push(l), err: () => undefined },
      request: vi.fn(async (_c: unknown, o: { path: string }) =>
        o.path === '/api/board'
          ? {
              status: 200,
              text: '',
              json: { success: true, data: { standard: 'neon', cards: [], tw: { state: 'ok' } } },
            }
          : {
              status: 200,
              text: '',
              json: {
                success: true,
                data: {
                  kommentare: [
                    {
                      id: 'abcdef12-0000-4000-8000-000000000001',
                      typ: 'kommentar',
                      status: 'offen',
                      text: 'Mehr Hafen',
                      anker: { teil: 'punkt' },
                      autor: { name: 'Joe' },
                    },
                  ],
                },
              },
            }
      ),
    } as unknown as AgentDeps;
    await agentBoardPunktKommentar(deps, { aktion: 'ls', key: 'kap-2', projekt: 'neon' } as never);
    expect(out.join('\n')).toContain('zum ganzen Punkt');
    expect(out.join('\n')).not.toContain('Ganzer Punkt');
  });
});

describe('(4) cut columns are named', () => {
  const p = (key: string, name: string, eltern?: string) =>
    ({
      key,
      name,
      art: eltern ? 'unterpunkt' : 'meilenstein',
      bereich: 'autos',
      ...(eltern ? { eltern } : {}),
    }) as never;
  const ohneLook = () => null;
  it('13 columns: exactly the 13th name is listed (and says so), the first 12 stand', () => {
    const punkte = [p('au-x', 'X')];
    for (let i = 1; i <= 13; i++) punkte.push(p(`au-x-s${String(i).padStart(2, '0')}`, `S${i}`, 'au-x'));
    const m = abnahmeMatrix({ bereich: 'autos', punkte, look: ohneLook });
    expect(MAX_ABNAHME_SPALTEN).toBe(12);
    expect(m.spalten).toHaveLength(12);
    expect(m.hinweise.spaltenGekappt).toEqual(['s13']);
    expect(m.spalten.map((s) => s.pruefpunkt)).not.toContain('s13');
  });
  it('12 columns: nothing is cut, the list is empty', () => {
    const punkte = [p('au-x', 'X')];
    for (let i = 1; i <= 12; i++) punkte.push(p(`au-x-s${i}`, `S${i}`, 'au-x'));
    expect(abnahmeMatrix({ bereich: 'autos', punkte, look: ohneLook }).hinweise.spaltenGekappt).toEqual([]);
  });
  it('the order is the option `abnahme.spalten` first, then the tree: the names left out are the END of that order', () => {
    const punkte = [p('au-x', 'X')];
    for (const n of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o'])
      punkte.push(p(`au-x-${n}`, n, 'au-x'));
    const m = abnahmeMatrix({ bereich: 'autos', punkte, spalten: ['o', 'n', 'm'], look: ohneLook });
    expect(m.spalten.slice(0, 3).map((s) => s.pruefpunkt)).toEqual(['o', 'n', 'm']);
    expect(m.hinweise.spaltenGekappt).toEqual(['j', 'k', 'l']);
  });
});

describe('(5) the template `standard-look`', () => {
  const baust = (liste: readonly Record<string, unknown>[]) => liste.map((a) => a.baustein);
  it('is derived from `standard`: the same blocks in the same order, only the head carries the look option', () => {
    expect(baust(SEITE_VORLAGEN['standard-look'])).toEqual(baust(SEITE_VORLAGEN.standard));
    SEITE_VORLAGEN.standard.forEach((a, i) => {
      const b = SEITE_VORLAGEN['standard-look'][i];
      if (a.baustein === 'kopf') expect(b).toEqual({ ...a, stand: 'look', look: 'nur-unterpunkte' });
      else expect(b).toEqual(a);
    });
  });
  it('resolved by `seiteOf`: block by block `standard` with the head `{ stand: look, look: nur-unterpunkte }`, no warning', () => {
    const std = seiteOf('standard', []);
    const lk = seiteOf('standard-look', []);
    expect(lk.warnungen).toEqual([]);
    expect(lk.seite!.map((a) => a.baustein)).toEqual(std.seite!.map((a) => a.baustein));
    for (const [i, a] of std.seite!.entries()) {
      const b = lk.seite![i];
      if (a.baustein === 'kopf') expect(b).toEqual({ ...a, stand: 'look', look: 'nur-unterpunkte' });
      else expect(b).toEqual(a);
    }
  });
  it('a later change to `standard` works in `standard-look` too (the one place): the lists follow each other', () => {
    expect(SEITE_VORLAGEN['standard-look'].filter((a) => a.baustein !== 'kopf')).toEqual(
      SEITE_VORLAGEN.standard.filter((a) => a.baustein !== 'kopf')
    );
  });
  it("the name is case-insensitive like the others; a near-miss is an unknown name: the standard page with a warning (the old reader's answer, too)", () => {
    expect(seiteOf('Standard-Look', []).seite).toEqual(seiteOf('standard-look', []).seite);
    for (const falsch of ['standard-looks', 'standard_look', 'look']) {
      const r = seiteOf(falsch, []);
      expect(r.seite).toBeNull();
      expect(r.warnungen[0]).toMatch(/unbekannte Vorlage/);
    }
  });
  it('the look rule: the page carries a look, and only a sub-point has a stage on it', () => {
    const s = seiteOf('standard-look', []).seite!;
    expect(seiteHatLook(s)).toBe(true);
    expect(seiteLookFuer(s, 'unterpunkt')).toBe(true);
    expect(seiteLookFuer(s, 'meilenstein')).toBe(false);
    expect(seiteLookFuer(seiteOf('standard', []).seite!, 'meilenstein')).toBe(false); // no look at all on the plain standard page
  });

  // K1: it must arrive in the browser.
  const projekte = () =>
    loadProjects({
      projekte: {
        neon: {
          name: 'Neon',
          bereiche: [{ key: 'autos', name: 'Autos', seite: 'standard-look' }],
          meilensteine: [{ key: 'au-sedan', bereich: 'autos', name: 'Sedan' }],
        },
      },
    } as never);
  it('K1 the area list the browser gets carries the RESOLVED list: the head with the look option', () => {
    const b = projekte().list[0].bereiche.find((x) => x.key === 'autos')!;
    expect(b.seite).not.toBeNull();
    const kopf = b.seite!.find((a) => a.baustein === 'kopf')!;
    expect(kopf).toMatchObject({ stand: 'look', look: 'nur-unterpunkte' });
    expect(seiteFuer('au-sedan', b.seite ?? null).find((a) => a.baustein === 'kopf')).toMatchObject({
      look: 'nur-unterpunkte',
    });
    expect(JSON.parse(JSON.stringify(b.seite))).toEqual(b.seite); // survives the wire
  });
  it("K1 the browser's twin `boardSeiteLookFuer` agrees with the server's `seiteLookFuer` for every page and kind", () => {
    const win = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only' }).window as any;
    win.eval(`class CodemanApp {}\n${pub('board-seite-ui.js')}\nwindow.__lf = boardSeiteLookFuer;`);
    const seiten = [
      seiteOf('standard-look', []).seite!,
      seiteOf('standard', []).seite!,
      seiteOf('level', []).seite!,
      seiteOf([{ baustein: 'kopf', stand: 'look' }], []).seite!,
      null,
      [],
    ];
    for (const s of seiten)
      for (const art of ['meilenstein', 'unterpunkt', 'punkt', 'stelle', undefined]) {
        // A kind the node does not carry (K6): the browser does not guess and leaves the decision to the server's answer (`look`); on a
        // page without `nur-unterpunkte` there is nothing to guess, so it agrees with the server then as well.
        const nurUnter = !!s?.some((x) => x.baustein === 'kopf' && x.look === 'nur-unterpunkte');
        if (art === undefined && nurUnter) expect(win.__lf(JSON.parse(JSON.stringify(s)), art)).toBe(true);
        else
          expect(win.__lf(JSON.parse(JSON.stringify(s)), art), `${JSON.stringify(s)?.slice(0, 40)} ${art}`).toBe(
            s ? seiteLookFuer(s, art as string) : false
          );
      }
  });
  it('K1 the RENDERED head: the milestone of the area has no look line, its sub-point has one', () => {
    const win = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' })
      .window as any;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-seite-ui.js', 'board-look-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp;`
    );
    const app = Object.create(win.__App.prototype);
    const b = projekte().list[0].bereiche.find((x) => x.key === 'autos')!;
    const seite = JSON.parse(JSON.stringify(b.seite));
    app._boardSeiteListe = () => seite;
    app._boardLookDaten = () => ({ stufe: 'offen', aktuell: null, abnahme: null, rueckgaengigBis: null });
    const kopf = (n: Record<string, unknown>) => app._boardLookKopfEl(n, null);
    expect(kopf({ id: 'punkt:au-sedan', punktArt: 'meilenstein' })).toBeNull();
    const unter = kopf({ id: 'punkt:au-sedan-look', punktArt: 'unterpunkt' });
    expect(unter).not.toBeNull();
    expect(unter.querySelector('.pb-look-pille')!.textContent).toMatch(/^Look: /);
    // the marks at a picture follow the same rule
    app._boardSteckbriefLoad = () => undefined;
    app._board = { steckbrief: { key: 'au-sedan-look' } };
    expect(app._boardLookBildMarke('b1', seite, 'meilenstein')).toBeNull();
    expect(app._boardLookBildMarke('b1', seite, 'unterpunkt')).toBeNull(); // no picture marked: null, but not because of the rule
  });
});
