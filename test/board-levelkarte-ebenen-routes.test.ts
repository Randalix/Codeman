/**
 * @fileoverview Nachtrag 4 + 5 + K14-K16 + K19 of the level map layers, server side: the layer `choreo` (same way and guards as `lauf`),
 * its strip `Lxx_choreo_band.png` (404 "band fehlt", `band` in the info, `lauf/band` is 400 and never falls into `/bild`), the alpha check of the
 * PNG head helpers (colour type at byte 25, IHDR length 13, an unknown colour type is "no PNG"; chunk HEADS only, at most 64 of them and
 * 1 MiB, a bad length or type is "no alpha", never a crash) and the info's `abgleich` next to the unchanged file times (K19). Fixtures only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardLevelkarteRoutes } from '../src/web/routes/board-levelkarte-routes.js';
import { pngHatAlpha, pngKopf } from '../src/board/board-levelkarte.js';

const FX = new URL('./fixtures/levelkarten/', import.meta.url).pathname;
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG head: signature, IHDR (colour type `typ`), then the given chunks (type, data length), then IDAT. Only heads matter to the helpers. */
function png(
  b: number,
  h: number,
  typ: number,
  chunks: [string, number, number?][] = [],
  opt: { ihdrLen?: number; ende?: boolean } = {}
): Buffer {
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(opt.ihdrLen ?? 13, 0);
  ihdr.write('IHDR', 4, 'latin1');
  ihdr.writeUInt32BE(b, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8; // bit depth
  ihdr[17] = typ; // colour type: byte 25 of the file
  const teile: Buffer[] = [SIG, ihdr];
  for (const [t, n, echt] of [...chunks, ['IDAT', 4] as [string, number, number?]]) {
    // `echt`: the bytes really written (a declared length can be a lie)
    const k = Buffer.alloc(12 + (echt ?? n));
    k.writeUInt32BE(n, 0);
    k.write(t, 4, 'latin1');
    teile.push(k);
  }
  return Buffer.concat(teile);
}

describe('PNG head helpers: colour type, IHDR length, alpha (K14, K15)', () => {
  let d: string;
  beforeEach(() => {
    d = mkdtempSync(join(tmpdir(), 'png-ebene-'));
  });
  afterEach(() => rmSync(d, { recursive: true, force: true }));
  const schreibe = (b: Buffer) => {
    const p = join(d, `${Math.random().toString(16).slice(2)}.png`);
    writeFileSync(p, b);
    return p;
  };

  it('alpha: RGBA (6) and grey + alpha (4) yes; RGB (2), grey (0) and palette (3) without tRNS no', async () => {
    expect(await pngHatAlpha(schreibe(png(4, 4, 6)))).toBe(true);
    expect(await pngHatAlpha(schreibe(png(4, 4, 4)))).toBe(true);
    expect(await pngHatAlpha(schreibe(png(4, 4, 2)))).toBe(false);
    expect(await pngHatAlpha(schreibe(png(4, 4, 0)))).toBe(false);
    expect(await pngHatAlpha(schreibe(png(4, 4, 3, [['PLTE', 6]])))).toBe(false);
  });
  it('alpha: RGB with a tRNS chunk before the first IDAT yes (also behind other chunks); a tRNS behind IDAT does not count', async () => {
    expect(await pngHatAlpha(schreibe(png(4, 4, 2, [['tRNS', 6]])))).toBe(true);
    expect(
      await pngHatAlpha(
        schreibe(
          png(4, 4, 2, [
            ['gAMA', 4],
            ['pHYs', 9],
            ['tRNS', 6],
          ])
        )
      )
    ).toBe(true);
    const nach = Buffer.concat([png(4, 4, 2), Buffer.from([0, 0, 0, 6]), Buffer.from('tRNS', 'latin1')]);
    expect(await pngHatAlpha(schreibe(nach))).toBe(false);
  });
  it('K15: broken chunk lengths, types and over-long heads are "no alpha", never a crash', async () => {
    // a first chunk whose length does not fit into the rest up to 1 MiB
    expect(
      await pngHatAlpha(
        schreibe(
          png(4, 4, 2, [
            ['gAMA', 0xffffffff, 0],
            ['tRNS', 6],
          ])
        )
      )
    ).toBe(false);
    expect(
      await pngHatAlpha(
        schreibe(
          png(4, 4, 2, [
            ['gAMA', 2 * 1024 * 1024, 0],
            ['tRNS', 6],
          ])
        )
      )
    ).toBe(false);
    // a type that is not four ASCII letters
    expect(
      await pngHatAlpha(
        schreibe(
          png(4, 4, 2, [
            ['gA1A', 4],
            ['tRNS', 6],
          ])
        )
      )
    ).toBe(false);
    // 64 harmless heads, then the tRNS is the 65th: not searched any further
    const viele = Array.from({ length: 64 }, () => ['gAMA', 0] as [string, number]);
    expect(await pngHatAlpha(schreibe(png(4, 4, 2, [...viele, ['tRNS', 6]])))).toBe(false);
    expect(await pngHatAlpha(schreibe(png(4, 4, 2, [...viele.slice(1), ['tRNS', 6]])))).toBe(true);
    // the file ends inside the head, and no file at all
    expect(await pngHatAlpha(schreibe(png(4, 4, 2).subarray(0, 36)))).toBe(false);
    expect(await pngHatAlpha(join(d, 'gibt-es-nicht.png'))).toBe(false);
  });
  it('K14: the colour type is read at byte 25 (at least 26 bytes), the IHDR length must be 13, an unknown colour type is "no PNG"', async () => {
    expect(await pngKopf(schreibe(png(7, 9, 6)))).toEqual({ breite: 7, hoehe: 9 });
    for (const typ of [1, 5, 7, 255]) expect(await pngKopf(schreibe(png(4, 4, typ))), String(typ)).toBeNull();
    expect(await pngKopf(schreibe(png(4, 4, 2, [], { ihdrLen: 14 })))).toBeNull();
    expect(await pngKopf(schreibe(png(4, 4, 2).subarray(0, 25)))).toBeNull(); // the colour type byte is missing
    expect(await pngKopf(schreibe(png(4, 4, 2).subarray(0, 26)))).toEqual({ breite: 4, hoehe: 4 });
    expect(await pngHatAlpha(schreibe(png(4, 4, 9)))).toBe(false); // an unknown type has no alpha either
  });
});

describe('level map layer "choreo" and its strip', () => {
  let app: FastifyInstance;
  let root: string;
  let wert: string | undefined;
  const dir = () => join(root, 'L07');
  const f = (n: string) => join(dir(), n);
  const INFO = '/api/board/levelkarte/L07/ebene/choreo';
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });
  /** The map picture's own pixel size, from the fixture. */
  const kartenGroesse = async () => (await pngKopf(f('L07.png')))!;
  const legeChoreo = async (typ = 6) => {
    const g = await kartenGroesse();
    writeFileSync(f('L07_choreo.png'), png(g.breite, g.hoehe, typ));
  };
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'lk-ebenen-'));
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

  it('serves the choreography picture and its info on the same way as `lauf` (alpha, band false, no figures read)', async () => {
    await legeChoreo(6);
    const r = await get(`${INFO}/bild`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    const i = await get(INFO);
    expect(i.statusCode).toBe(200);
    expect(i.json()).toMatchObject({ lv: 'L07', ebene: 'choreo', alpha: true, band: false, standKennzahlen: null });
  });
  it('the size is judged against Lxx.png (not transform.json): another size is 422 "groesse passt nicht"', async () => {
    const g = await kartenGroesse();
    writeFileSync(f('L07_choreo.png'), png(g.breite + 1, g.hoehe, 6));
    expect((await get(`${INFO}/bild`)).statusCode).toBe(422);
    expect((await get(INFO)).json().error).toBe('groesse passt nicht');
  });
  it('a missing picture is 404 "ebene fehlt" for choreo, while `lauf` is not touched', async () => {
    const r = await get(INFO);
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('ebene fehlt');
  });
  it('`Lxx_choreo_bild.png` (the finished picture for receipts) is never read by the board', async () => {
    const g = await kartenGroesse();
    writeFileSync(f('L07_choreo_bild.png'), png(g.breite, g.hoehe, 6));
    expect((await get(`${INFO}/bild`)).statusCode).toBe(404);
  });

  it('the strip: there (200 with PNG headers, ETag/304), `band` true in the info', async () => {
    await legeChoreo();
    writeFileSync(f('L07_choreo_band.png'), png(1200, 80, 2)); // a strip: no size check against the map
    const r = await get(`${INFO}/band`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('private, no-cache');
    expect((await get(`${INFO}/band`, { 'if-none-match': String(r.headers.etag) })).statusCode).toBe(304);
    expect((await get(INFO)).json().band).toBe(true);
  });
  it('K16: no strip is 404 "band fehlt" (info `band: false`, the layer stays); no PNG is 422; a symlink out of the folder is "band fehlt"', async () => {
    await legeChoreo();
    let r = await get(`${INFO}/band`);
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('band fehlt');
    expect((await get(INFO)).json()).toMatchObject({ band: false, ebene: 'choreo' });
    writeFileSync(f('L07_choreo_band.png'), Buffer.alloc(64));
    r = await get(`${INFO}/band`);
    expect(r.statusCode).toBe(422);
    rmSync(f('L07_choreo_band.png'));
    const draussen = mkdtempSync(join(tmpdir(), 'lk-draussen-'));
    try {
      writeFileSync(join(draussen, 'x.png'), png(100, 10, 2));
      symlinkSync(join(draussen, 'x.png'), f('L07_choreo_band.png'));
      r = await get(`${INFO}/band`);
      expect(r.statusCode).toBe(404);
      expect(r.json().error).toBe('band fehlt');
      expect((await get(INFO)).json().band).toBe(false);
    } finally {
      rmSync(draussen, { recursive: true, force: true });
    }
  });
  it('K16: `lauf/band` and any other layer are 400 and never fall into `/bild`', async () => {
    await legeChoreo();
    writeFileSync(f('L07_choreo_band.png'), png(1200, 80, 2));
    for (const e of ['lauf', 'x', 'choreo.png']) {
      const r = await get(`/api/board/levelkarte/L07/ebene/${e}/band`);
      expect(r.statusCode, e).toBe(400);
      expect(r.headers['content-type']).not.toBe('image/png');
    }
    expect((await get('/api/board/levelkarte/L07/ebene/lauf')).json().band).toBeUndefined();
  });
  it('the strip over MAX_PNG_BYTES is 413', async () => {
    await legeChoreo();
    writeFileSync(f('L07_choreo_band.png'), Buffer.alloc(15 * 1024 * 1024 + 1));
    expect((await get(`${INFO}/band`)).statusCode).toBe(413);
  });

  it('alpha in the info: RGB without tRNS is false, with tRNS true, for both layers', async () => {
    const g = await kartenGroesse();
    writeFileSync(f('L07_choreo.png'), png(g.breite, g.hoehe, 2));
    expect((await get(INFO)).json().alpha).toBe(false);
    writeFileSync(f('L07_choreo.png'), png(g.breite, g.hoehe, 2, [['tRNS', 6]]));
    expect((await get(INFO)).json().alpha).toBe(true);
    writeFileSync(f('L07_lauf.png'), png(g.breite, g.hoehe, 4));
    expect((await get('/api/board/levelkarte/L07/ebene/lauf')).json().alpha).toBe(true);
  });

  it('K19: `abgleich` is png mtime-size | json mtime-size ("-" without figures); `stand` and `standKennzahlen` stay the file times; only the json new changes only its part', async () => {
    const g = await kartenGroesse();
    writeFileSync(f('L07_lauf.png'), png(g.breite, g.hoehe, 6));
    const t = new Date('2026-12-04T10:00:00Z');
    utimesSync(f('L07_lauf.png'), t, t);
    const LAUF = '/api/board/levelkarte/L07/ebene/lauf';
    let i = (await get(LAUF)).json();
    const pngTeil = `${t.getTime()}-${statSync(f('L07_lauf.png')).size}`;
    expect(i.abgleich).toBe(`${pngTeil}|-`);
    expect(i.standKennzahlen).toBeNull();
    writeFileSync(f('L07_lauf.json'), JSON.stringify({ geraet: 'Pixel 8' }));
    const t2 = new Date('2026-12-04T10:00:30Z');
    utimesSync(f('L07_lauf.json'), t2, t2);
    i = (await get(LAUF)).json();
    expect(i.abgleich.split('|')[0]).toBe(pngTeil); // the picture part did not move
    expect(i.abgleich.split('|')[1]).toBe(`${t2.getTime()}-${statSync(f('L07_lauf.json')).size}`);
    expect(i.stand).toBe(t.getTime());
    expect(i.standKennzahlen).toBe(t2.getTime());
    // a refusal about the figures carries the same fields (the page keeps checking)
    writeFileSync(f('L07_lauf.json'), '{kaputt');
    const r = await get(LAUF);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: 'kennzahlen ungueltig', stand: t.getTime(), alpha: true });
    expect(r.json().abgleich).toContain('|');
  });
  it('a bad layer name is 400 with the list in the message', async () => {
    const r = await get('/api/board/levelkarte/L07/ebene/gross');
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('ebene: lauf oder choreo');
    mkdirSync(join(root, 'ungenutzt'), { recursive: true });
  });
});
