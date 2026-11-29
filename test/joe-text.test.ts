/**
 * @fileoverview The plain-words check for text Joe reads (joe-text.ts): technical words are named,
 * everyday words (brands, fractions, word/word) are not; one question may end in a quote.
 */
import { describe, expect, it } from 'vitest';
import { anfrageProblem, jargonIn } from '../src/board/joe-text.js';

describe('jargonIn', () => {
  it('names hashes, paths, branches, files, identifiers', () => {
    expect(jargonIn('renderFlow BoardStore sky_shader.wgsl feat/board-projekte ~/x a1b2c3d4e')).toEqual([
      'a1b2c3d4e',
      'feat/board-projekte',
      '~/x',
      'sky_shader.wgsl',
      'renderFlow',
      'BoardStore',
    ]);
  });

  it('lets everyday words pass: brands, fractions, word/word, umlauts', () => {
    expect(jargonIn('iPhone iPad YouTube PowerPoint MacBook eBay iOS')).toEqual([]);
    expect(jargonIn('1/3 24/7 50/50 Urlaub/2025 Tag/Nacht/Dämmerung')).toEqual([]);
  });
});

describe('anfrageProblem', () => {
  it('one question, a closing quote or a full-width mark is fine', () => {
    expect(anfrageProblem('Himmel dunkel', 'Ist das „richtig?“', undefined)).toBeNull();
    expect(anfrageProblem('Himmel dunkel', 'Passt das？', undefined)).toBeNull();
    expect(anfrageProblem('Himmel dunkel', 'Ja? Nein?', undefined)).toMatch(/genau eine Frage/);
  });
});
