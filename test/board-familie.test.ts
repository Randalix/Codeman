/**
 * @fileoverview Families (G2b), pure parts: the block `familie` stands once on a page, `uebersicht` of an area is `tafel` or
 * nothing (another value is a warning), the lead sentence and the parent type rules.
 */
import { describe, expect, it, vi } from 'vitest';
import { seiteHatFamilie, seiteOf } from '../src/board/board-seite.js';
import { loadProjectMap } from '../src/board/board-projects.js';
import { elternTyp, leitsatz, LEITSATZ_MAX } from '../src/board/board-familie.js';

describe('block `familie`', () => {
  it('is a block of a page and stands once (a second one falls away with a warning)', () => {
    const r = seiteOf([{ baustein: 'kopf' }, { baustein: 'familie' }, { baustein: 'familie' }], []);
    expect(r.seite?.map((a) => a.id)).toEqual(['kopf', 'familie']);
    expect(r.warnungen.join(' ')).toMatch(/familie steht nur einmal/);
    expect(seiteHatFamilie(r.seite ?? [])).toBe(true);
  });
  it('the templates have none', () => {
    expect(seiteHatFamilie(seiteOf('standard', []).seite ?? [])).toBe(false);
    expect(seiteHatFamilie(seiteOf('level', []).seite ?? [])).toBe(false);
  });
});

describe('uebersicht of an area', () => {
  const lade = (key: string, uebersicht: unknown) =>
    loadProjectMap({
      bereiche: [{ key, name: 'B', ...(uebersicht !== undefined ? { uebersicht } : {}) }],
      meilensteine: [],
    } as never).bereiche[0];
  it('"tafel" is kept; absent is null', () => {
    expect(lade('ue-tafel', 'tafel').uebersicht).toBe('tafel');
    expect(lade('ue-keine', undefined).uebersicht).toBeNull();
  });
  it('another value: null with a warning (in the list and in the log), the area stays', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const v of ['liste', 5, true, null]) {
      const b = lade(`ue-bad-${String(v)}`, v);
      expect(b.uebersicht, String(v)).toBeNull();
      expect(b.seiteWarnungen.join(' '), String(v)).toMatch(/uebersicht .* unbekannt/);
    }
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('parent type and lead sentence', () => {
  const m = (key: string, gemeinsam: string | null) => ({ key, titel: `Typ ${key}`, gemeinsam });
  it('none, one, several (the first in order, with a warning)', () => {
    expect(elternTyp([m('a', null), m('b', null)])).toEqual({ eltern: null, gemeinsam: null });
    expect(elternTyp([m('a', null), m('b', 'Regeln')])).toEqual({ eltern: 'b', gemeinsam: 'Regeln' });
    expect(elternTyp([m('a', 'x'), m('b', 'y')])).toEqual({
      eltern: 'a',
      gemeinsam: 'x',
      warnung: 'Mehrere Typen tragen ‚gemeinsam‘, es gilt Typ a',
    });
  });
  it('the lead sentence: `unterschied`, else the first sentence of `gemeinsam`; at most 160; none for nothing', () => {
    expect(leitsatz('Mit Tunnel', 'Etwas')).toBe('Mit Tunnel');
    expect(leitsatz(null, 'Erster Satz. Zweiter Satz.')).toBe('Erster Satz.');
    expect(leitsatz(null, 'Eine Zeile\nZweite Zeile')).toBe('Eine Zeile');
    expect(leitsatz(null, null)).toBeNull();
    expect(leitsatz('x'.repeat(300), null)).toHaveLength(LEITSATZ_MAX);
  });
});
