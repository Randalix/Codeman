/**
 * @fileoverview The field limit of an area and of a write (G2b W): ONE constant, 12, for both `feldDefs` (the area's
 * `steckbrief_felder` in board.json) and `normalizeFelder` (one write). Beyond the limit the first ones count and the log
 * says how many there were (area, number, no values); nothing is cut silently.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_MS_FELDER, normalizeFelder } from '../src/board/board-ms-info.js';
import { loadProjectMap } from '../src/board/board-projects.js';

const felder = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ key: `f${String.fromCharCode(97 + i)}`, label: `Feld ${i}` }));
const bereichMit = (key: string, n: number) =>
  loadProjectMap({ bereiche: [{ key, name: 'B', steckbrief_felder: felder(n) }], meilensteine: [] } as never)
    .bereiche[0];

afterEach(() => vi.restoreAllMocks());

describe("the area's fields (feldDefs)", () => {
  it('the limit is 12', () => expect(MAX_MS_FELDER).toBe(12));
  it('11 and 12 fields: all of them, no warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(bereichMit('gz-elf', 11).steckbriefFelder).toHaveLength(11);
    expect(bereichMit('gz-zwoelf', 12).steckbriefFelder).toHaveLength(12);
    expect(warn).not.toHaveBeenCalled();
  });
  it('13 fields: the first 12 and a warning with the area and the number, never a value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const b = bereichMit('gz-dreizehn', 13);
    expect(b.steckbriefFelder).toHaveLength(12);
    expect(b.steckbriefFelder!.at(-1)!.key).toBe('fl');
    expect(warn).toHaveBeenCalledTimes(1);
    const text = String(warn.mock.calls[0][0]);
    expect(text).toContain('gz-dreizehn');
    expect(text).toContain('13 Felder');
    expect(text).not.toContain('Feld 0');
  });
  it('the 11th field is no longer lost (the G2a-era limit was 10)', () => {
    expect(bereichMit('gz-elfter', 11).steckbriefFelder!.map((f) => f.key)).toContain('fk');
  });
});

describe('one write (normalizeFelder)', () => {
  const eingabe = (n: number) => Object.fromEntries(felder(n).map((f) => [f.key, 'x']));
  it('11 and 12 fields are taken, 13 is refused with the limit named', () => {
    expect('felder' in normalizeFelder(eingabe(11))).toBe(true);
    expect('felder' in normalizeFelder(eingabe(12))).toBe(true);
    const r = normalizeFelder(eingabe(13));
    expect('error' in r && r.error).toBe('at most 12 fields');
  });
});
