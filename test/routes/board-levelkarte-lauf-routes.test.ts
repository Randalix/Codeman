/**
 * @fileoverview The layer "Letzter Lauf" of the level map (levelkarte-lauf-auftrag.md): the fixed names `Lxx_lauf.png` / `Lxx_lauf.json`
 * through the same path guard, the layer list (`choreo` and anything else is 400), the PNG head check (signature + IHDR, same pixel size as
 * `Lxx.png`), the figures checked field by field (`ungueltig`, never values), the file times and the answers for missing, unreadable,
 * too large and outside files. Fixtures only, in a temp folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const probe = vi.hoisted(() => ({ unknown: null as string | null }));
vi.mock('../../src/utils/bounded-path-probe.js', async (orig) => {
  const m = await orig<typeof import('../../src/utils/bounded-path-probe.js')>();
  return {
    ...m,
    probePathKind: async (p: string, o?: unknown) =>
      probe.unknown && p.includes(probe.unknown) ? 'unknown' : m.probePathKind(p, o as never),
  };
});

// K12: the figures file that grows between stat and read: the read says 'zu gross' once, when asked to.
const wachst = vi.hoisted(() => ({ an: false }));
vi.mock('../../src/board/board-levelkarte.js', async (orig) => {
  const m = await orig<typeof import('../../src/board/board-levelkarte.js')>();
  return {
    ...m,
    leseBegrenzt: async (...a: Parameters<typeof m.leseBegrenzt>) =>
      wachst.an && a[2] === m.MAX_KENNZAHLEN_BYTES ? 'zu gross' : m.leseBegrenzt(...a),
  };
});

import { registerBoardLevelkarteRoutes } from '../../src/web/routes/board-levelkarte-routes.js';
import { EBENEN, pngKopf, pruefeKennzahlen } from '../../src/board/board-levelkarte.js';

const FX = new URL('../fixtures/levelkarten/', import.meta.url).pathname;
const GUELTIG = {
  datum: '2026-12-04T09:30:00+01:00',
  geraet: 'Pixel 8',
  strecke_m: 1234.5,
  fahrzeit_s: 310,
  crashes: 2,
  sha: 'abc1234',
  tempo_skala: { min: 0, max: 120, einheit: 'km/h' },
};

/** A PNG head (signature + IHDR) of the given size; the rest is not needed by the head check. */
function pngMit(b: number, h: number): Buffer {
  const k = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(k, 0);
  k.writeUInt32BE(13, 8);
  k.write('IHDR', 12, 'latin1');
  k.writeUInt32BE(b, 16);
  k.writeUInt32BE(h, 20);
  return k;
}

describe('level map layer "lauf" routes', () => {
  let app: FastifyInstance;
  let root: string;
  let wert: string | undefined;
  const dir = () => join(root, 'L07');
  const png = () => join(dir(), 'L07_lauf.png');
  const jsn = () => join(dir(), 'L07_lauf.json');
  const lege = (kennzahlen: unknown = GUELTIG) => {
    cpSync(join(dir(), 'L07.png'), png());
    writeFileSync(jsn(), typeof kennzahlen === 'string' ? kennzahlen : JSON.stringify(kennzahlen));
  };
  beforeEach(async () => {
    probe.unknown = null;
    wachst.an = false;
    root = mkdtempSync(join(tmpdir(), 'lk-lauf-'));
    cpSync(FX, root, { recursive: true });
    wert = root;
    app = Fastify();
    registerBoardLevelkarteRoutes(app, { levelkarten: () => wert });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });
  const INFO = '/api/board/levelkarte/L07/ebene/lauf';
  const BILD = `${INFO}/bild`;

  it('the layer list is exactly [lauf, choreo] (Nachtrag 4: choreo joined)', () => {
    expect([...EBENEN]).toEqual(['lauf', 'choreo']);
  });

  it('serves the picture (PNG, nosniff, no-cache, ETag) and 304 for the same ETag', async () => {
    lege();
    const r = await get(BILD);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('private, no-cache');
    const etag = String(r.headers.etag);
    expect(etag).toMatch(/^W\/"/);
    expect(r.rawPayload.equals(readFileSync(png()))).toBe(true);
    expect((await get(BILD, { 'if-none-match': etag })).statusCode).toBe(304);
  });

  it('serves the figures, the picture time and the time of the figures file as whole milliseconds', async () => {
    lege();
    const t = new Date('2026-12-04T10:00:00Z');
    utimesSync(png(), t, t);
    const t2 = new Date('2026-12-04T09:58:00Z');
    utimesSync(jsn(), t2, t2);
    const r = await get(INFO);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('private, no-cache');
    expect(r.json()).toEqual({
      lv: 'L07',
      ebene: 'lauf',
      stand: t.getTime(),
      standKennzahlen: t2.getTime(),
      alpha: false, // the fixture picture is a plain map without transparency (Nachtrag 4, point 5)
      abgleich: `${t.getTime()}-${statSync(png()).size}|${t2.getTime()}-${statSync(jsn()).size}`, // K19
      kennzahlen: GUELTIG,
      ungueltig: [],
    });
  });

  it.each(['lauf.png', '..%2Fx', 'LAUF', 'x'])('the layer %s is 400, for both routes', async (e) => {
    lege();
    expect((await get(`/api/board/levelkarte/L07/ebene/${e}`)).statusCode).toBe(400);
    expect((await get(`/api/board/levelkarte/L07/ebene/${e}/bild`)).statusCode).toBe(400);
  });

  it('a bad level is 400 and the switch off is 404 "levelkarten aus", as for the map', async () => {
    expect((await get('/api/board/levelkarte/L1/ebene/lauf')).statusCode).toBe(400);
    wert = undefined;
    const r = await get(INFO);
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'levelkarten aus' });
  });

  it('a missing layer picture is 404 "ebene fehlt" (info and picture); a figures file without a picture does not count', async () => {
    writeFileSync(jsn(), JSON.stringify(GUELTIG));
    for (const u of [INFO, BILD]) {
      const r = await get(u);
      expect(r.statusCode).toBe(404);
      expect(r.json().error).toBe('ebene fehlt');
    }
  });

  it('a picture without figures answers 200 with kennzahlen null and no figures time (the page says "evtl. älter")', async () => {
    cpSync(join(dir(), 'L07.png'), png());
    const r = await get(INFO);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ kennzahlen: null, standKennzahlen: null, ungueltig: [] });
    expect(typeof r.json().stand).toBe('number');
  });

  it('the map picture itself missing is 404 "karte fehlt"', async () => {
    lege();
    rmSync(join(dir(), 'L07.png'));
    const r = await get(INFO);
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('karte fehlt');
  });

  it('a file that is no PNG (no signature) is 422 "kein png", also with a .png name', async () => {
    lege();
    writeFileSync(png(), Buffer.from('GIF89a not a png at all, 33 bytes long....'));
    for (const u of [INFO, BILD]) {
      const r = await get(u);
      expect(r.statusCode).toBe(422);
      expect(r.json().error).toBe('kein png');
    }
    // right signature, but the first chunk is not IHDR
    const k = pngMit(4, 4);
    k.write('IDAT', 12, 'latin1');
    writeFileSync(png(), k);
    expect((await get(INFO)).statusCode).toBe(422);
    // shorter than 24 bytes
    writeFileSync(png(), pngMit(4, 4).subarray(0, 20));
    expect((await get(INFO)).statusCode).toBe(422);
  });

  it('a different pixel size than Lxx.png is 422 "groesse passt nicht" (width and height each)', async () => {
    lege();
    for (const [b, h] of [
      [5, 4],
      [4, 5],
      [8, 8],
    ]) {
      writeFileSync(png(), pngMit(b, h));
      for (const u of [INFO, BILD]) {
        const r = await get(u);
        expect(r.statusCode, `${b}x${h}`).toBe(422);
        expect(r.json().error).toBe('groesse passt nicht');
      }
    }
    writeFileSync(png(), pngMit(4, 4));
    expect((await get(INFO)).statusCode).toBe(200);
  });

  it('the map picture without a PNG head is 422 too (one helper for both)', async () => {
    lege();
    writeFileSync(join(dir(), 'L07.png'), 'nope');
    expect((await get(INFO)).statusCode).toBe(422);
  });

  it('a picture over the limit is 413', async () => {
    lege();
    const grosse = Buffer.alloc(15 * 1024 * 1024 + 1);
    pngMit(4, 4).copy(grosse, 0);
    writeFileSync(png(), grosse);
    for (const u of [INFO, BILD]) expect((await get(u)).statusCode).toBe(413);
  });

  it('K12: a figures file that grows between stat and read is 413 "kennzahlen zu gross" with the picture time (not 422)', async () => {
    lege();
    wachst.an = true;
    const r = await get(INFO);
    expect(r.statusCode).toBe(413);
    expect(r.json()).toMatchObject({ error: 'kennzahlen zu gross' });
    expect(typeof r.json().stand).toBe('number');
  });

  it('K13: no layer name contains an underscore (NAMEN splits `<ebene>_png` at it)', () => {
    for (const e of EBENEN) expect(e, e).not.toContain('_');
  });

  it('a figures file over 64 KiB is 413 (named, with the picture time), a non-object or no JSON is 422 (with the picture time)', async () => {
    lege('x'.repeat(64 * 1024 + 1));
    let r = await get(INFO);
    expect(r.statusCode).toBe(413);
    expect(r.json()).toMatchObject({ error: 'kennzahlen zu gross' });
    expect(typeof r.json().stand).toBe('number');
    for (const t of ['[1,2]', '"text"', '12', 'null', '{kaputt']) {
      lege(t);
      r = await get(INFO);
      expect(r.statusCode, t).toBe(422);
      expect(r.json().error).toBe('kennzahlen ungueltig');
      expect(typeof r.json().stand).toBe('number');
    }
  });

  it('a symlink that leaves the folder answers like a missing file (picture and figures)', async () => {
    const aussen = mkdtempSync(join(tmpdir(), 'lk-aussen-'));
    try {
      cpSync(join(dir(), 'L07.png'), join(aussen, 'x.png'));
      symlinkSync(join(aussen, 'x.png'), png());
      for (const u of [INFO, BILD]) {
        const r = await get(u);
        expect(r.statusCode).toBe(404);
        expect(r.json().error).toBe('ebene fehlt');
      }
      rmSync(png());
      lege();
      writeFileSync(join(aussen, 'k.json'), JSON.stringify(GUELTIG));
      rmSync(jsn());
      symlinkSync(join(aussen, 'k.json'), jsn());
      const r = await get(INFO);
      expect(r.statusCode).toBe(200);
      expect(r.json().kennzahlen).toBeNull();
    } finally {
      rmSync(aussen, { recursive: true, force: true });
    }
  });

  it('a symlink that stays under the root is followed', async () => {
    lege();
    mkdirSync(join(root, 'L02'));
    cpSync(png(), join(root, 'L02', 'echt.png'));
    rmSync(png());
    symlinkSync(join(root, 'L02', 'echt.png'), png());
    expect((await get(BILD)).statusCode).toBe(200);
  });

  it('a folder that does not answer is 503, never "missing" (picture and info)', async () => {
    lege();
    probe.unknown = 'L07_lauf.png';
    for (const u of [INFO, BILD]) expect((await get(u)).statusCode).toBe(503);
    probe.unknown = 'L07_lauf.json';
    expect((await get(INFO)).statusCode).toBe(503);
  });

  it('a directory with the file name is not a file: missing', async () => {
    lege();
    rmSync(png());
    mkdirSync(png());
    expect((await get(INFO)).statusCode).toBe(404);
  });

  it('there is no other way to such a file: the map routes do not serve the layer names', async () => {
    lege();
    expect((await get('/api/board/levelkarte/L07_lauf')).statusCode).toBe(400);
  });
});

describe('pngKopf', () => {
  let d: string;
  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), 'png-'));
  });
  afterEach(() => rmSync(d, { recursive: true, force: true }));
  it('reads width and height from 24 bytes, big-endian', async () => {
    writeFileSync(join(d, 'a.png'), pngMit(1784, 4096));
    expect(await pngKopf(join(d, 'a.png'))).toEqual({ breite: 1784, hoehe: 4096 });
  });
  it('null for no signature, a wrong chunk, a short file, zero size or a missing file', async () => {
    writeFileSync(join(d, 'a.png'), Buffer.alloc(40));
    expect(await pngKopf(join(d, 'a.png'))).toBeNull();
    writeFileSync(join(d, 'b.png'), pngMit(0, 4));
    expect(await pngKopf(join(d, 'b.png'))).toBeNull();
    writeFileSync(join(d, 'c.png'), pngMit(4, 4).subarray(0, 23));
    expect(await pngKopf(join(d, 'c.png'))).toBeNull();
    expect(await pngKopf(join(d, 'gibt-es-nicht.png'))).toBeNull();
  });
});

describe('pruefeKennzahlen: field by field, nothing dropped quietly', () => {
  it('all fields valid: kept as they are, no ungueltig', () => {
    expect(pruefeKennzahlen(GUELTIG)).toEqual({ kennzahlen: GUELTIG, ungueltig: [] });
  });
  it('a missing field is just not there; unknown fields are discarded', () => {
    const r = pruefeKennzahlen({ crashes: 0, extra: '<b>x</b>', __proto__: { x: 1 } });
    expect(r).toEqual({ kennzahlen: { crashes: 0 }, ungueltig: [] });
  });
  it('a present but invalid field is named (no value) and leaves only itself out', () => {
    const r = pruefeKennzahlen({
      ...GUELTIG,
      crashes: 1.5,
      sha: 'xyz',
      geraet: 'a'.repeat(41),
      strecke_m: -1,
      fahrzeit_s: 'schnell',
      datum: 'gestern',
      tempo_skala: { min: 5, max: 1, einheit: 'km/h' },
    })!;
    expect(r.ungueltig).toEqual(['datum', 'geraet', 'strecke_m', 'fahrzeit_s', 'crashes', 'sha', 'tempo_skala']);
    expect(r.kennzahlen).toEqual({});
  });
  it.each([
    ['datum without a zone', { datum: '2026-12-04T09:30:00' }],
    ['datum that Date.parse refuses', { datum: '2026-13-45T25:61:00Z' }],
    ['geraet with a control character', { geraet: 'Pixel\n8' }],
    ['geraet empty', { geraet: '' }],
    ['strecke_m as a string', { strecke_m: '12' }],
    ['crashes negative', { crashes: -1 }],
    ['sha of 6 characters', { sha: 'abc123' }],
    ['sha of 41 characters', { sha: 'a'.repeat(41) }],
    ['tempo_skala not an object', { tempo_skala: [0, 1] }],
    ['tempo_skala with a text number', { tempo_skala: { min: '0', max: 1, einheit: 'x' } }],
    ['tempo_skala einheit too long', { tempo_skala: { min: 0, max: 1, einheit: 'a'.repeat(11) } }],
    ['tempo_skala einheit with a control character', { tempo_skala: { min: 0, max: 1, einheit: 'k\u0000' } }],
  ])('invalid: %s', (_n, feld) => {
    const r = pruefeKennzahlen(feld)!;
    expect(r.ungueltig).toEqual([Object.keys(feld)[0]]);
    expect(r.kennzahlen).toEqual({});
  });
  it('edge values that are valid: zero, min = max, 7 and 40 hex characters, an offset zone', () => {
    const r = pruefeKennzahlen({
      datum: '2026-12-04T09:30+0100',
      strecke_m: 0,
      crashes: 0,
      sha: 'a'.repeat(40),
      tempo_skala: { min: 3, max: 3, einheit: 'm/s' },
    })!;
    expect(r.ungueltig).toEqual([]);
  });
  it('not an object: null', () => {
    for (const x of [null, undefined, [], 'x', 3, true]) expect(pruefeKennzahlen(x)).toBeNull();
  });
});
