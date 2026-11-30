/** @fileoverview Projektbaum v4b, pure parts: paths, "Kenne ich", stretches, wiki extracts, proposals, CLI adapters. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeWeg, WegStore, type KnotenAufloesung } from '../src/board/board-wege.js';
import { normalizeAbschnitte, normalizeWiki } from '../src/board/board-ms-info.js';
import { berId, findeTreffer } from '../src/board/board-vorschlaege.js';
import { abschnitteAusBericht, leseWikiAuszug, parseThemaZuordnung } from '../src/cli-agent-board.js';

const loese = (ref: string): KnotenAufloesung =>
  ref.startsWith('punkt:') && !ref.endsWith('nirgends')
    ? { ref, name: ref.slice(6), art: 'thema' }
    : { error: `${ref}: gibt es nicht` };

describe('normalizeWeg', () => {
  const ok = {
    key: 'grundkurs',
    name: ' Grundkurs  Verkehr ',
    schritte: [{ knoten: 'punkt:a' }, { knoten: 'punkt:b', abstecher: true }, { knoten: 'punkt:c' }],
  };
  it('a path: key, name, 2-20 existing steps, no node twice, the first step is no side trip', () => {
    expect(normalizeWeg(ok, loese)).toEqual({
      key: 'grundkurs',
      name: 'Grundkurs Verkehr',
      ziel: null,
      schritte: [{ knoten: 'punkt:a' }, { knoten: 'punkt:b', abstecher: true }, { knoten: 'punkt:c' }],
    });
    expect(normalizeWeg({ ...ok, ziel: 'punkt:c' }, loese)).toMatchObject({ ziel: 'punkt:c' });
    for (const bad of [
      { ...ok, key: 'mit leerzeichen' },
      { ...ok, key: 'x'.repeat(41) },
      { ...ok, name: '' },
      { ...ok, name: 'n'.repeat(81) },
      { ...ok, schritte: [{ knoten: 'punkt:a' }] },
      { ...ok, schritte: Array.from({ length: 21 }, (_, i) => ({ knoten: `punkt:p${i}` })) },
      { ...ok, schritte: [{ knoten: 'punkt:a' }, { knoten: 'punkt:a' }] },
      { ...ok, schritte: [{ knoten: 'punkt:a', abstecher: true }, { knoten: 'punkt:b' }] },
      { ...ok, schritte: [{ knoten: 'punkt:a' }, { knoten: 'punkt:nirgends' }] },
      { ...ok, schritte: [{ knoten: 'punkt:a' }, { knoten: 5 }] },
      { ...ok, schritte: [{ knoten: 'punkt:a' }, { knoten: 'punkt:b', abstecher: 'ja' }] },
      { ...ok, schritte: 'nein' },
      { ...ok, ziel: 'punkt:nirgends' },
    ]) {
      expect(normalizeWeg(bad, loese), JSON.stringify(bad)).toHaveProperty('error');
    }
    expect(
      normalizeWeg({ ...ok, schritte: Array.from({ length: 20 }, (_, i) => ({ knoten: `punkt:p${i}` })) }, loese)
    ).not.toHaveProperty('error');
  });
});

describe('WegStore', () => {
  let dir: string;
  let st: WegStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-wege-'));
    st = new WegStore(dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const n = (name = 'N') => ({ key: 'w1', name, ziel: null, schritte: [{ knoten: 'punkt:a' }, { knoten: 'punkt:b' }] });

  it('newest line per key; the same content is not written again; a taken-back path is gone', () => {
    expect(st.setWeg('neon', n(), null).neu).toBe(true);
    expect(st.setWeg('neon', n(), null).neu).toBe(false);
    expect(st.setWeg('neon', n('Neu'), null)).toMatchObject({ neu: false, weg: { name: 'Neu' } });
    expect(st.wege('neon').map((w) => w.name)).toEqual(['Neu']);
    expect(st.loescheWeg('neon', 'w1', null)).toBe(true);
    expect(st.loescheWeg('neon', 'w1', null)).toBe(false);
    expect(st.wege('neon')).toEqual([]);
  });

  it('"Kenne ich": newest line per node, off removes it, lines without quelle browser-ui do not count', () => {
    expect(st.setKenne('neon', 'punkt:a', true, 'domain')).toBe(true);
    expect(st.setKenne('neon', 'punkt:a', true, 'domain')).toBe(false);
    st.setKenne('neon', 'punkt:b', true);
    expect(st.kenne('neon')).toEqual({ 'punkt:a': true, 'punkt:b': true });
    st.setKenne('neon', 'punkt:b', false);
    expect(st.kenne('neon')).toEqual({ 'punkt:a': true });
    mkdirSync(join(dir, 'projekte', 'neon'), { recursive: true });
    appendFileSync(
      join(dir, 'projekte', 'neon', 'kenne.jsonl'),
      `${JSON.stringify({ v: 1, ts: '2026-11-30T10:00:00Z', knoten: 'punkt:z', an: true, nutzer: 'joe' })}\n`
    );
    appendFileSync(
      join(dir, 'projekte', 'neon', 'kenne.jsonl'),
      `${JSON.stringify({ v: 1, ts: '2026-11-30T10:00:00Z', knoten: 'punkt:y', an: true, nutzer: 'joe', quelle: 'api' })}\n`
    );
    expect(st.kenne('neon')).toEqual({ 'punkt:a': true });
  });
});

describe('normalizeAbschnitte', () => {
  it('von <= bis numbers, art U/B/E/K or up to 12 characters, name, thema in the given set; at most 60', () => {
    expect(
      normalizeAbschnitte(
        [{ von: 70, bis: 200, art: 'U', name: 'l7_gen_u1', thema: 'ueberholzone' }],
        new Set(['ueberholzone'])
      )
    ).toEqual({
      liste: [{ von: 70, bis: 200, art: 'U', name: 'l7_gen_u1', thema: 'ueberholzone' }],
    });
    for (const bad of [
      [{ von: 5, bis: 1, art: 'U' }],
      [{ von: -1, bis: 1, art: 'U' }],
      [{ von: '1', bis: 2, art: 'U' }],
      [{ von: 1, bis: 2, art: '' }],
      [{ von: 1, bis: 2, art: 'x'.repeat(13) }],
      [{ von: 1, bis: 2, art: 'U', name: 'n'.repeat(61) }],
      [{ von: 1, bis: 2, art: 'U', thema: 'unbekannt' }],
      Array.from({ length: 61 }, () => ({ von: 1, bis: 2, art: 'U' })),
      'nein',
    ])
      expect(normalizeAbschnitte(bad, new Set(['ueberholzone'])), JSON.stringify(bad).slice(0, 50)).toHaveProperty(
        'error'
      );
    expect(normalizeAbschnitte([])).toEqual({ liste: [] });
  });
});

describe('normalizeWiki', () => {
  const ok = {
    pfad: 'Neon Getaway/Verkehr.md',
    abschnitt: 'Brems-Slalom',
    text: 'Ein Absatz.\n\n- Eins\n- Zwei',
    sha256: 'A'.repeat(64),
    mtime: '2026-11-29T10:00:00Z',
    seitenStatus: 'Entwurf',
  };
  it('relative path without .., an extract of up to 4000 characters, sha256 and a time', () => {
    expect(normalizeWiki(ok)).toEqual({ ...ok, sha256: 'a'.repeat(64), mtime: '2026-11-29T10:00:00.000Z' });
    expect(normalizeWiki({ ...ok, mtime: 1764410400000, abschnitt: undefined })).toMatchObject({
      abschnitt: '',
      mtime: new Date(1764410400000).toISOString(),
    });
    for (const bad of [
      { ...ok, pfad: '../geheim.md' },
      { ...ok, pfad: 'a/../b.md' },
      { ...ok, pfad: '/etc/passwd' },
      { ...ok, pfad: 'a//b.md' },
      { ...ok, pfad: 'a\\b.md' },
      { ...ok, pfad: 'x'.repeat(301) },
      { ...ok, text: 'x'.repeat(4001) },
      { ...ok, text: '   ' },
      { ...ok, text: 'a\u0000b' },
      { ...ok, sha256: 'zz' },
      { ...ok, mtime: 'gestern' },
      { ...ok, abschnitt: 'a'.repeat(121) },
      { ...ok, seitenStatus: 's'.repeat(61) },
    ])
      expect(normalizeWiki(bad), JSON.stringify(bad).slice(0, 60)).toHaveProperty('error');
    expect(normalizeWiki({ ...ok, text: 'x'.repeat(4000) })).not.toHaveProperty('error');
  });
});

describe('proposals from words', () => {
  it('whole words without regard to case, the longest word first, nothing under two characters', () => {
    expect(findeTreffer('Der Gegenverkehr ist zu schnell', ['Gegenverkehr', 'Verkehr'])).toBe('Gegenverkehr');
    expect(findeTreffer('der GEGENVERKEHR', ['gegenverkehr'])).toBe('gegenverkehr');
    expect(findeTreffer('Gegenverkehrs-Regel', ['Gegenverkehr'])).toBeNull(); // a letter follows
    expect(findeTreffer('Die Brems-Slalom-Zone', ['Brems-Slalom'])).toBe('Brems-Slalom'); // a hyphen is no letter
    expect(findeTreffer('Super Slalom', ['Slalom', 'x'])).toBe('Slalom');
    expect(findeTreffer('a b', ['a'])).toBeNull();
    expect(findeTreffer('C++ (Test)', ['C++'])).toBe('C++'); // regex characters are no pattern
    expect(findeTreffer('CC', ['C+'])).toBeNull();
  });
  it('the id is stable and depends on the pair and the kind', () => {
    expect(berId('karte:a', 'punkt:b')).toMatch(/^ber:[0-9a-f]{40}$/);
    expect(berId('karte:a', 'punkt:b')).toBe(berId('karte:a', 'punkt:b', 'bezieht_sich_auf'));
    expect(berId('karte:a', 'punkt:b')).not.toBe(berId('punkt:b', 'karte:a'));
  });
});

describe('level stretches from the generator file (CLI adapter)', () => {
  /** A small fixture in the form of L7.level.json: sections[] with at.m, len_m, gen.pattern, id. */
  const l7 = {
    title_key: 'RUN_CHOREO_SEC_IDEAL_V2',
    sections: [
      { id: 'l7_gen_u1', at: { m: 70.0 }, len_m: 130.0, cars: [{ x: 1 }], gen: { pattern: 'U', seed: 4 } },
      { id: 'l7_gen_e2', at: { m: 242.3 }, len_m: 174.9, gen: { pattern: 'E' } },
      { id: 'l7_gen_b1', at: { m: 429.0 }, len_m: 136.0, gen: { pattern: 'B' } },
      { id: 'l7_gen_x1', at: { m: 600 }, len_m: 10, gen: { pattern: 'Sonderzone' } },
    ],
  };
  it('von = at.m, bis = at.m + len_m, art = gen.pattern, name = id; the pattern→topic map is applied; unknown patterns stay', () => {
    const r = abschnitteAusBericht(l7, { B: 'brems-slalom', U: 'ueberholzone' });
    expect(r).toEqual({
      abschnitte: [
        { von: 70, bis: 200, art: 'U', name: 'l7_gen_u1', thema: 'ueberholzone' },
        { von: 242.3, bis: 417.2, art: 'E', name: 'l7_gen_e2' },
        { von: 429, bis: 565, art: 'B', name: 'l7_gen_b1', thema: 'brems-slalom' },
        { von: 600, bis: 610, art: 'Sonderzone', name: 'l7_gen_x1' },
      ],
    });
    expect(
      (abschnitteAusBericht(l7) as { abschnitte: Record<string, unknown>[] }).abschnitte.every((a) => !('thema' in a))
    ).toBe(true);
  });
  it('overlapping stretches stop it with a message (touching is fine); a wrong format says what is missing', () => {
    const r = abschnitteAusBericht({
      sections: [
        { id: 'a', at: { m: 0 }, len_m: 100, gen: { pattern: 'U' } },
        { id: 'b', at: { m: 99 }, len_m: 10, gen: { pattern: 'B' } },
      ],
    });
    expect(r).toMatchObject({ error: expect.stringContaining('überlappen sich') });
    expect(r).toMatchObject({ error: expect.stringContaining('nichts gesendet') });
    expect(
      abschnitteAusBericht({
        sections: [
          { id: 'a', at: { m: 0 }, len_m: 100, gen: { pattern: 'U' } },
          { id: 'b', at: { m: 100 }, len_m: 10, gen: { pattern: 'B' } },
        ],
      })
    ).toHaveProperty('abschnitte');
    expect(abschnitteAusBericht({ sections: [{ id: 'a', len_m: 5, gen: { pattern: 'U' } }] })).toMatchObject({
      error: expect.stringContaining('at.m'),
    });
    expect(abschnitteAusBericht({ nichts: 1 })).toHaveProperty('error');
  });
  it("the board's own list and `abschnitte` are read as they are", () => {
    const own = [{ von: 1, bis: 2, art: 'K', name: 'Kurve', thema: 'starke-kurve' }];
    expect(abschnitteAusBericht(own)).toEqual({ abschnitte: own });
    expect(abschnitteAusBericht({ abschnitte: own })).toEqual({ abschnitte: own });
  });
  it('--thema: U=brems-slalom,B=x; a bad form says how', () => {
    expect(parseThemaZuordnung('U=ueberholzone, B=brems-slalom')).toEqual({ U: 'ueberholzone', B: 'brems-slalom' });
    expect(parseThemaZuordnung(undefined)).toEqual({});
    expect(parseThemaZuordnung('U')).toHaveProperty('error');
    expect(parseThemaZuordnung('U=Böse Taste')).toHaveProperty('error');
  });
});

describe('wiki extract (CLI): reads under the root only', () => {
  let root: string;
  let outside: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'board-wiki-'));
    outside = mkdtempSync(join(tmpdir(), 'board-wiki-aussen-'));
    mkdirSync(join(root, 'Neon'), { recursive: true });
    writeFileSync(
      join(root, 'Neon', 'Verkehr.md'),
      [
        '---',
        'status: "Entwurf"',
        '---',
        '# Verkehr',
        'Einleitung.',
        '',
        '## Brems-Slalom',
        'Vor der Kurve bremsen.',
        '',
        '```',
        '# kein Titel im Code',
        '```',
        '',
        '- Eins',
        '- Zwei',
        '',
        '### Unterpunkt',
        'Gehört dazu.',
        '',
        '## Überholzone',
        'Andere Sache.',
        '',
      ].join('\n')
    );
    writeFileSync(join(outside, 'geheim.md'), '# Geheim\nNicht für das Board.\n');
    symlinkSync(join(outside, 'geheim.md'), join(root, 'Neon', 'link.md'));
    symlinkSync(outside, join(root, 'aussen'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it('cuts the section up to the next heading of the same or a higher level (sub-headings stay), with sha256, mtime and the page status', () => {
    const r = leseWikiAuszug(root, 'Neon/Verkehr.md#Brems-Slalom') as Exclude<
      ReturnType<typeof leseWikiAuszug>,
      { error: string }
    >;
    expect(r.text).toBe(
      [
        'Vor der Kurve bremsen.',
        '',
        '```',
        '# kein Titel im Code',
        '```',
        '',
        '- Eins',
        '- Zwei',
        '',
        '### Unterpunkt',
        'Gehört dazu.',
      ].join('\n')
    );
    expect(r).toMatchObject({
      pfad: 'Neon/Verkehr.md',
      abschnitt: 'Brems-Slalom',
      seitenStatus: 'Entwurf',
      gekuerzt: false,
    });
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.mtime).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect((leseWikiAuszug(root, 'Neon/Verkehr.md#brems-slalom') as { text: string }).text).toContain('Vor der Kurve');
    expect((leseWikiAuszug(root, 'Neon/Verkehr.md#Überholzone') as { text: string }).text).toBe('Andere Sache.');
  });

  it('without a section the page after its front matter; a missing heading lists the headings', () => {
    expect((leseWikiAuszug(root, 'Neon/Verkehr.md') as { text: string }).text).toMatch(/^# Verkehr/);
    const e = leseWikiAuszug(root, 'Neon/Verkehr.md#Gibtsnicht') as { error: string };
    expect(e.error).toContain('Brems-Slalom');
  });

  it('refuses .., an absolute path, a symlink out of the root (file and folder), a missing page, a non-markdown file', () => {
    for (const ref of [
      '../x.md',
      'Neon/../../x.md',
      '/etc/passwd',
      'Neon/link.md',
      'aussen/geheim.md',
      'Neon/gibtsnicht.md',
      'Neon/Verkehr.txt',
      '',
      'a//b.md',
    ]) {
      expect(leseWikiAuszug(root, ref), ref).toHaveProperty('error');
    }
    expect(leseWikiAuszug(root, 'Neon/link.md')).toMatchObject({ error: expect.stringContaining('nicht unter') });
  });

  it('a long section is cut at a paragraph under 4000 characters and says so', () => {
    writeFileSync(
      join(root, 'Lang.md'),
      `# Lang\n${Array.from({ length: 80 }, (_, i) => `Absatz ${i} ${'x'.repeat(100)}`).join('\n\n')}\n`
    );
    const r = leseWikiAuszug(root, 'Lang.md#Lang') as { text: string; gekuerzt: boolean };
    expect(r.gekuerzt).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(4000);
    expect(r.text.endsWith('x')).toBe(true);
  });
});
