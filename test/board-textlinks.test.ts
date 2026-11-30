/** @fileoverview Links in topic texts (board-textlinks.ts) and the text state (board-thema.ts). */
import { describe, expect, it } from 'vitest';
import { leiteTextBezuege, parseTextLinks } from '../src/board/board-textlinks.js';
import { aktuelleFelder, deriveTextStand, fassungOf } from '../src/board/board-thema.js';
import type { MsInfoEntry } from '../src/board/board-ms-info.js';

describe('parseTextLinks', () => {
  it('splits text and links; m: points, k: cards (hex, 8+), e: decisions (hex, 8+)', () => {
    const r = parseTextLinks(
      'Siehe [[m:brems-slalom|Brems-Slalom]], dann [[k:1a874519|die Karte]] und [[e:45c3756b|Frage]].'
    );
    expect(r.teile).toEqual([
      'Siehe ',
      { ziel: 'punkt:brems-slalom', wort: 'Brems-Slalom' },
      ', dann ',
      { ziel: 'karte:1a874519', wort: 'die Karte' },
      ' und ',
      { ziel: 'entscheid:45c3756b', wort: 'Frage' },
      '.',
    ]);
    expect(r.links.map((l) => l.ziel)).toEqual(['punkt:brems-slalom', 'karte:1a874519', 'entscheid:45c3756b']);
  });

  it('unknown prefixes, bad keys and ids, empty or long words, brackets inside stay plain text', () => {
    for (const t of [
      '[[x:foo|Wort]]',
      '[[m:Gross Key|Wort]]',
      '[[m:foo|]]',
      `[[m:foo|${'w'.repeat(61)}]]`,
      '[[k:1234567|kurz]]', // 7 hex characters
      '[[k:zzzzzzzz|nicht hex]]',
      '[[m:foo bar|Wort]]',
      '[[m:foo|a]b]]',
      '[[m:foo]]',
    ]) {
      const r = parseTextLinks(t);
      expect(r.links, t).toEqual([]);
      expect(r.teile, t).toEqual([t]);
    }
  });

  it('a link needs no neighbours; text around it is kept in one piece', () => {
    expect(parseTextLinks('[[m:a1|Eins]]').teile).toEqual([{ ziel: 'punkt:a1', wort: 'Eins' }]);
    expect(parseTextLinks('').teile).toEqual([]);
    expect(parseTextLinks('ohne Link').teile).toEqual(['ohne Link']);
  });
});

describe('leiteTextBezuege', () => {
  const aufl = (z: string) =>
    z === 'punkt:slalom'
      ? { ref: 'punkt:slalom', name: 'Slalom', art: 'thema' }
      : z === 'punkt:alt'
        ? { ref: 'punkt:alt', name: 'Alt', art: 'unterpunkt' }
        : { hinweis: `Link ins Leere: ${z.slice(z.indexOf(':') + 1)}` };

  it('one verweist relation per link and field, origin text, nothing stored; dead links keep nach null', () => {
    const r = leiteTextBezuege(
      [
        {
          key: 'gegen',
          felder: { kurz: 'Siehe [[m:slalom|S]] und [[m:nirgends|N]].', genauer: 'Wieder [[m:slalom|S2]].' },
        },
        { key: 'slalom', felder: { kurz: 'Selbst [[m:slalom|ich]] und [[m:alt|Alt]].' } },
      ],
      aufl
    );
    expect(r.map((b) => [b.von, b.nach, b.quelle])).toEqual([
      ['punkt:gegen', 'punkt:slalom', 'kurz'],
      ['punkt:gegen', null, 'kurz'],
      ['punkt:gegen', 'punkt:slalom', 'genauer'],
      ['punkt:slalom', 'punkt:alt', 'kurz'], // a link to itself is no relation
    ]);
    expect(r.every((b) => b.art === 'verweist' && b.herkunft === 'text' && b.bestaetigt === null)).toBe(true);
    expect(r[1].hinweis).toBe('Link ins Leere: nirgends');
    expect(r[0].id).toMatch(/^text:[0-9a-f]{12}$/);
    expect(new Set(r.map((b) => b.id)).size).toBe(r.length);
    // The same text again gives the same ids (stable).
    expect(
      leiteTextBezuege([{ key: 'gegen', felder: { kurz: 'Siehe [[m:slalom|S]] und [[m:nirgends|N]].' } }], aufl)[0].id
    ).toBe(r[0].id);
  });

  it('the same target twice in one field is one relation', () => {
    const r = leiteTextBezuege([{ key: 'a1', felder: { kurz: '[[m:slalom|x]] [[m:slalom|y]]' } }], aufl);
    expect(r).toHaveLength(1);
  });
});

describe('text state', () => {
  const e = (id: string, felder: Record<string, string>): MsInfoEntry =>
    ({
      v: 1,
      art: 'info',
      id,
      ts: '2026-11-30T10:00:00.000Z',
      projekt: 'neon',
      key: 'k',
      felder,
      refs: [],
      autor: { session: 's', name: 'n' },
    }) as MsInfoEntry;

  it('fassung is the newest entry that sets a field; pictures-only entries do not count', () => {
    expect(fassungOf([])).toBeNull();
    expect(fassungOf([e('a', { kurz: 'x' }), e('b', {})])).toBe('a');
    expect(fassungOf([e('a', { kurz: 'x' }), e('b', { kurz: '' })])).toBe('b'); // clearing is a new version
  });

  it('current fields: newest value, empty clears', () => {
    expect(aktuelleFelder([e('a', { kurz: 'x', genauer: 'y' }), e('b', { kurz: 'z', genauer: '' })])).toEqual({
      kurz: 'z',
    });
  });

  it('joe_ok only for the newest version; luecke without kurz or with a dead link; else entwurf', () => {
    const base = { kurz: 'text', linkInsLeere: false, fassung: 'b', stimmtFassung: null };
    expect(deriveTextStand(base)).toBe('entwurf');
    expect(deriveTextStand({ ...base, kurz: '' })).toBe('luecke');
    expect(deriveTextStand({ ...base, kurz: undefined })).toBe('luecke');
    expect(deriveTextStand({ ...base, linkInsLeere: true })).toBe('luecke');
    expect(deriveTextStand({ ...base, stimmtFassung: 'b' })).toBe('joe_ok');
    // A click on an older version no longer holds.
    expect(deriveTextStand({ ...base, stimmtFassung: 'a' })).toBe('entwurf');
    // Nothing to approve without a text.
    expect(deriveTextStand({ ...base, fassung: null, stimmtFassung: 'x', kurz: '' })).toBe('luecke');
  });
});
