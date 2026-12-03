/**
 * @fileoverview B5 (G1-K1): the standard page is described ONCE on the server. `STANDARD_SEITE` and the template
 * `SEITE_VORLAGEN.standard` are the same list (the first test held them equal while there were two copies; now the
 * constant is derived from the template), `seiteFuer` hands out that list for an area without a page and for a collection
 * point, and the browser's twin (test/board-seite-ui.test.ts) still compares with `STANDARD_SEITE`.
 */
import { describe, expect, it } from 'vitest';
import { SEITE_VORLAGEN, STANDARD_SEITE, seiteFuer, seiteOf } from '../src/board/board-seite.js';

describe('the standard page', () => {
  it('STANDARD_SEITE is exactly what the template `standard` resolves to', () => {
    expect(STANDARD_SEITE).toEqual(seiteOf(SEITE_VORLAGEN.standard, []).seite);
    expect(STANDARD_SEITE).toEqual(seiteOf('standard', []).seite);
  });
  it('nothing is listed twice: the template has no block the constant lacks, and the other way round', () => {
    const vorlage = SEITE_VORLAGEN.standard.map((a) => a.baustein);
    expect(STANDARD_SEITE.map((a) => a.baustein)).toEqual(vorlage);
  });
  it('an area without a page and a collection point get that list', () => {
    expect(seiteFuer('st-1', null)).toEqual(STANDARD_SEITE);
    expect(seiteFuer('lv-11-14', 'level' as never)).toEqual(STANDARD_SEITE);
  });
});
