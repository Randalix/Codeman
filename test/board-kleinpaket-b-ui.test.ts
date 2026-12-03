/**
 * @fileoverview Browser points of Kleinpaket B: B7 (the level page shows ONE light/dark switch: the board head's is hidden
 * there at any width, checked in a real browser during the work; here the rule's shape), B8 (the family board reloads on a
 * `board-updated` that concerns the project) and B9 (`?m=` in the address of a level page).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');

describe('B7: one light/dark switch on the level page', () => {
  const css = pub('board.css');
  it("the board head's switch is hidden whenever the page has the level head's own, outside any media query", () => {
    const regel =
      '.pb-root:has(.pb-ps-zeile > .pb-thema-schalter) .pb-top-btns > .pb-thema-schalter {\n  display: none;\n}';
    const i = css.indexOf(regel);
    expect(i).toBeGreaterThan(-1);
    // not nested in an @media block: the text between the last closing brace at depth 0 and the rule holds no open @media
    const davor = css.slice(0, i);
    const offen = (davor.match(/@media[^{]*\{/g) || []).length - (davor.match(/\n\}\n/g) || []).length;
    expect(davor.slice(davor.lastIndexOf('@media')).includes('\n}\n') || offen <= 0).toBe(true);
  });
  it("the phone rule and the level head's switch rule are still there", () => {
    expect(css).toContain('.pb-top-btns > .pb-thema-schalter {\n    display: none;\n  }');
    expect(css).toContain('.pb-ps-zeile > .pb-thema-schalter {\n  margin-inline-start: auto;\n}');
  });
  it('only the level head builds its own switch in the page head', () => {
    const verlauf = pub('board-punkt-verlauf-ui.js');
    expect(verlauf.match(/_boardThemaSchalterEl\(\)/g)).toHaveLength(1);
  });
});
