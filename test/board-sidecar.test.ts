/**
 * @fileoverview The sidecar check (board-sidecar.ts `pruefeSidecar`, THE one function; Stand-Sperren S2a, Nachtrag 3 §1/§3/§8, K12): a
 * valid sidecar from the field directory table (all fields, extra complete, unknown keys unchanged), each required field missing or of the
 * wrong type refused with its NAME, `ref` instead of `branch`, `gesichert` missing / false, a time without a zone, `abgeleitet_von`,
 * a list or object in extra, the limits (key count, text length) and K12 (newline and tab in texts allowed, ESC / CR / NUL refused,
 * the hex and time fields stay strict). Plus the stored shape (`normalizeBildStand`) the server also runs.
 */
import { describe, expect, it } from 'vitest';
import { pruefeSidecar, sidecarPfad, SIDECAR_MAX_BYTES } from '../src/board/board-sidecar.js';
import { MAX_BILD_EXTRA_KEYS, MAX_BILD_TEXT, normalizeBildStand } from '../src/board/board-store.js';

const H40 = (c: string) => c.repeat(40);
const H64 = (c: string) => c.repeat(64);
const NOW = new Date('2026-12-04T21:00:00.000Z');
/** A sidecar as the platform writes it (the table of FELDVERZEICHNIS Sidecar v1, one value per field). */
const GUT = (): Record<string, unknown> => ({
  sha: H40('a'),
  head_sha: H40('b'),
  branch: 'backup/bild/l6',
  repo: 'neon_getaway',
  dirty: false,
  gesichert: true,
  bild_sha256: H64('c'),
  profil: '-',
  schalterwerte_sha256: H64('d'),
  werkzeug: 'capture.sh --joe',
  repro_cmd: './capture.sh --level L6',
  zeit: '2026-12-04T21:40:00+01:00',
  geraet: 'Huff/llvmpipe',
});
const ok = (raw: unknown) => {
  const r = pruefeSidecar(raw, NOW);
  if ('error' in r) throw new Error(r.error);
  return r.stand;
};
const fehler = (raw: unknown) => {
  const r = pruefeSidecar(raw, NOW);
  return 'error' in r ? r.error : null;
};

describe('the name', () => {
  it('<full file name>.stand.json, also for videos', () => {
    expect(sidecarPfad('/w/x.png')).toBe('/w/x.png.stand.json');
    expect(sidecarPfad('/w/x.mp4')).toBe('/w/x.mp4.stand.json');
    expect(SIDECAR_MAX_BYTES).toBe(16 * 1024);
  });
});

describe('a valid sidecar', () => {
  it('the field directory: own fields, quelle sidecar, devRef/inDev null, the time of the run; every other key unchanged in extra', () => {
    const s = ok({
      ...GUT(),
      dev_boot: 'zeile 1\nzeile 2',
      abgeleitet_von: `${H64('1')},${H64('2')}`,
      godot_sha256: H64('9'),
      unbekannt: 7,
      auch: true,
      leer: null,
    });
    expect(s).toMatchObject({
      sha: H40('a'),
      head_sha: H40('b'),
      branch: 'backup/bild/l6',
      repo: 'neon_getaway',
      dirty: false,
      bild_sha256: H64('c'),
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
      geprueftAm: NOW.toISOString(),
    });
    expect(s.patch_sha256).toBeUndefined();
    expect(s.extra).toEqual({
      gesichert: true,
      profil: '-',
      schalterwerte_sha256: H64('d'),
      werkzeug: 'capture.sh --joe',
      repro_cmd: './capture.sh --level L6',
      zeit: '2026-12-04T21:40:00+01:00',
      geraet: 'Huff/llvmpipe',
      dev_boot: 'zeile 1\nzeile 2',
      abgeleitet_von: `${H64('1')},${H64('2')}`,
      godot_sha256: H64('9'),
      unbekannt: 7,
      auch: true,
      leer: null,
    });
  });
  it('dirty with its patch hash; a head_sha that differs from sha is kept (a snapshot)', () => {
    const s = ok({ ...GUT(), dirty: true, patch_sha256: H64('e') });
    expect(s).toMatchObject({ dirty: true, patch_sha256: H64('e'), head_sha: H40('b') });
  });
  it("the result has passed the server's own check (normalizeBildStand): the same form", () => {
    const s = ok(GUT());
    expect(normalizeBildStand(s)).toEqual(s);
  });
  it('a sidecar needs no time zone name but a zone: Z, +01:00 and +0100 are zones', () => {
    for (const z of ['2026-12-04T21:40:00Z', '2026-12-04T21:40:00.123+01:00', '2026-12-04T21:40+0100'])
      expect(fehler({ ...GUT(), zeit: z })).toBeNull();
  });
});

describe('required fields: each missing or wrong one is refused with its name', () => {
  it.each([
    'sha',
    'head_sha',
    'branch',
    'repo',
    'dirty',
    'gesichert',
    'bild_sha256',
    'profil',
    'schalterwerte_sha256',
    'werkzeug',
    'repro_cmd',
    'zeit',
    'geraet',
  ])('%s missing', (f) => {
    const g = GUT();
    delete g[f];
    expect(fehler(g)).toContain(f);
  });
  it.each([
    ['sha', 'abc'],
    ['sha', H40('A')],
    ['head_sha', 12],
    ['dirty', 'ja'],
    ['bild_sha256', H64('c').slice(1)],
    ['schalterwerte_sha256', 5],
    ['werkzeug', 3],
    ['repro_cmd', ''],
    ['geraet', null],
    ['zeit', 'gestern'],
  ])('%s with the wrong value %j', (f, v) => {
    expect(fehler({ ...GUT(), [f]: v })).toContain(f);
  });
  it('a time without a zone is refused', () => {
    expect(fehler({ ...GUT(), zeit: '2026-12-04T21:40:00' })).toContain('zeit');
    expect(fehler({ ...GUT(), zeit: '2026-12-04 21:40:00+01:00' })).toContain('zeit');
  });
  it('`ref` is no field: with `ref` and without `branch` it lacks branch (nothing is renamed); with both, `ref` goes to extra', () => {
    const g = GUT();
    delete g.branch;
    expect(fehler({ ...g, ref: 'main' })).toMatch(/branch.*ref/);
    expect(ok({ ...GUT(), ref: 'main' }).extra).toMatchObject({ ref: 'main' });
  });
  it('gesichert: missing and false are refused (false says the push failed); only true passes; a non-boolean is refused', () => {
    expect(fehler({ ...GUT(), gesichert: false })).toContain('nicht gesichert');
    expect(fehler({ ...GUT(), gesichert: 'true' })).toContain('gesichert');
    const g = GUT();
    delete g.gesichert;
    expect(fehler(g)).toContain('gesichert');
  });
  it('dirty: true without patch_sha256 is refused; a bad patch hash is refused', () => {
    expect(fehler({ ...GUT(), dirty: true })).toContain('patch_sha256');
    expect(fehler({ ...GUT(), dirty: true, patch_sha256: 'x' })).toContain('patch_sha256');
    expect(fehler({ ...GUT(), dirty: false, patch_sha256: 'x' })).toContain('patch_sha256');
  });
  it('not an object: refused', () => {
    for (const x of [null, [], 'x', 5]) expect(fehler(x)).toContain('JSON-Objekt');
  });
});

describe('optional fields', () => {
  it('abgeleitet_von: 1 to 7 hex values, comma separated; 8 values, a bad value, a list: refused', () => {
    const sieben = Array.from({ length: 7 }, (_, i) => H64(String(i))).join(',');
    expect(fehler({ ...GUT(), abgeleitet_von: sieben })).toBeNull();
    expect(fehler({ ...GUT(), abgeleitet_von: `${sieben},${H64('f')}` })).toContain('abgeleitet_von');
    expect(fehler({ ...GUT(), abgeleitet_von: `${H64('1')},xyz` })).toContain('abgeleitet_von');
    expect(fehler({ ...GUT(), abgeleitet_von: [H64('1')] })).toContain('abgeleitet_von');
    expect(fehler({ ...GUT(), abgeleitet_von: '' })).toContain('abgeleitet_von');
  });
  it('godot_sha256 must be 64 hex when given', () => {
    expect(fehler({ ...GUT(), godot_sha256: 'zz' })).toContain('godot_sha256');
  });
});

describe('extra: scalars only, unchanged', () => {
  it('an object or a list among the unknown keys is refused with the key', () => {
    expect(fehler({ ...GUT(), schalter: { a: 1 } })).toContain('schalter');
    expect(fehler({ ...GUT(), liste: [1, 2] })).toContain('liste');
  });
  it('a key that is not a plain name is refused', () => {
    expect(fehler({ ...GUT(), 'a b': 1 })).toContain('a b');
    expect(fehler(JSON.parse(`{"__proto__": 1, ${JSON.stringify(GUT()).slice(1)}`))).toContain('__proto__');
  });
});

describe('the limits are refused loudly, never cut', () => {
  it(`more than ${MAX_BILD_EXTRA_KEYS} keys`, () => {
    const g = GUT();
    for (let i = 0; keys(g) <= MAX_BILD_EXTRA_KEYS; i++) g[`k${i}`] = 1;
    expect(fehler(g)).toContain(String(MAX_BILD_EXTRA_KEYS));
    function keys(o: object) {
      return Object.keys(o).length;
    }
  });
  it(`exactly ${MAX_BILD_EXTRA_KEYS} keys is fine`, () => {
    const g = GUT();
    for (let i = 0; Object.keys(g).length < MAX_BILD_EXTRA_KEYS; i++) g[`k${i}`] = 1;
    expect(fehler(g)).toBeNull();
  });
  it(`a text over ${MAX_BILD_TEXT} characters (required and unknown fields alike); exactly ${MAX_BILD_TEXT} is fine`, () => {
    expect(fehler({ ...GUT(), repro_cmd: 'x'.repeat(MAX_BILD_TEXT + 1) })).toContain('repro_cmd');
    expect(fehler({ ...GUT(), notiz: 'x'.repeat(MAX_BILD_TEXT + 1) })).toContain('notiz');
    expect(fehler({ ...GUT(), repro_cmd: 'x'.repeat(MAX_BILD_TEXT), notiz: 'y'.repeat(MAX_BILD_TEXT) })).toBeNull();
  });
  it('W2: branch and repo up to 1000 characters (like every text of the sidecar): 500 and 1000 are fine, 1001 is refused; two lines are refused', () => {
    for (const n of [500, 1000]) {
      expect(fehler({ ...GUT(), branch: 'b'.repeat(n), repo: 'r'.repeat(n) })).toBeNull();
      expect(ok({ ...GUT(), branch: 'b'.repeat(n) }).branch).toHaveLength(n);
    }
    expect(fehler({ ...GUT(), branch: 'b'.repeat(1001) })).toContain('branch');
    expect(fehler({ ...GUT(), repo: 'r'.repeat(1001) })).toContain('repo');
    expect(fehler({ ...GUT(), branch: 'a\nb' })).toContain('branch');
  });
  it('K30: branch and repo are NOT trimmed: a space at the edge is refused with the field name', () => {
    for (const f of ['branch', 'repo'])
      for (const v of [' x', 'x ', ' x ']) {
        expect(fehler({ ...GUT(), [f]: v }), `${f}=${JSON.stringify(v)}`).toContain(f);
      }
    expect(ok({ ...GUT(), branch: 'feat/a b' }).branch).toBe('feat/a b');
  });
  it('the stored form (normalizeBildStand) has the same limits and the same refusal of a space at the edge', () => {
    const s = ok(GUT());
    expect(normalizeBildStand({ ...s, branch: 'b'.repeat(1000) })).toMatchObject({ branch: 'b'.repeat(1000) });
    expect(normalizeBildStand({ ...s, branch: 'b'.repeat(1001) })).toMatchObject({
      error: expect.stringContaining('branch'),
    });
    expect(normalizeBildStand({ ...s, repo: ' neon' })).toMatchObject({ error: expect.stringContaining('repo') });
  });
});

describe('K12: text values may hold a newline and a tab, no other control character', () => {
  it('dev_boot with two lines and a tab is stored and unchanged', () => {
    const s = ok({ ...GUT(), dev_boot: 'zeile eins\n\tzeile zwei' });
    expect(s.extra?.dev_boot).toBe('zeile eins\n\tzeile zwei');
  });
  it('the same for the other text fields (repro_cmd, werkzeug, geraet) and unknown ones', () => {
    expect(fehler({ ...GUT(), repro_cmd: 'a\nb', werkzeug: 'a\tb', geraet: 'x\ny', zusatz: 'p\nq' })).toBeNull();
  });
  it.each([
    ['ESC', '\u001b[31m'],
    ['CR', 'a\rb'],
    ['NUL', 'a\u0000b'],
    ['DEL', 'a\u007fb'],
    ['zero width', 'a​b'],
  ])('%s in dev_boot is refused', (_n, v) => {
    expect(fehler({ ...GUT(), dev_boot: `x${v}` })).toContain('dev_boot');
  });
  it('ESC in a required text and in an unknown text is refused too', () => {
    expect(fehler({ ...GUT(), repro_cmd: 'a\u001bb' })).toContain('repro_cmd');
    expect(fehler({ ...GUT(), zusatz: 'a\u001bb' })).toContain('zusatz');
  });
  it('the hex and time fields stay strict: a newline in them is refused', () => {
    expect(fehler({ ...GUT(), sha: `${H40('a')}\n` })).toContain('sha');
    expect(fehler({ ...GUT(), zeit: '2026-12-04T21:40:00+01:00\n' })).toContain('zeit');
    expect(fehler({ ...GUT(), bild_sha256: `${H64('c')}\n` })).toContain('bild_sha256');
  });
});
