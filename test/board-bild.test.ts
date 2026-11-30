/** @fileoverview board-bild.ts: type by magic bytes, metadata stripped, defects refused. */
import { describe, expect, it } from 'vitest';
import { bildPruefen, bildTyp } from '../src/board/board-bild.js';
import {
  GPS_TEXT,
  jpegWithMeta,
  pngChunk,
  pngPlain,
  pngWithMeta,
  webpAnimated,
  webpWithMeta,
} from './board-bild-fixtures.js';

const ok = (b: Buffer) => {
  const r = bildPruefen(b);
  if ('fehler' in r) throw new Error(r.text);
  return r;
};

describe('bildTyp', () => {
  it('knows PNG, JPEG, WEBP by their first bytes and nothing else', () => {
    expect(bildTyp(pngPlain())).toBe('image/png');
    expect(bildTyp(jpegWithMeta())).toBe('image/jpeg');
    expect(bildTyp(webpWithMeta())).toBe('image/webp');
    expect(bildTyp(Buffer.from('GIF89a......'))).toBeNull();
    expect(bildTyp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(bildTyp(Buffer.from('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(bildTyp(Buffer.alloc(0))).toBeNull();
  });
  it('refuses a type it does not know as typ, before looking inside', () => {
    expect(bildPruefen(Buffer.from('<svg/>'))).toMatchObject({ fehler: 'typ' });
  });
});

describe('metadata strip', () => {
  it('JPEG: APP1 (Exif, XMP), APP13 and COM are gone, JFIF/tables/scan stay', () => {
    const src = jpegWithMeta();
    expect(src.includes(GPS_TEXT)).toBe(true);
    const r = ok(src);
    expect(r.mime).toBe('image/jpeg');
    expect(r.ext).toBe('jpg');
    expect(r.entfernt).toEqual(['APP1', 'APP1', 'APP13', 'COM']);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(r.data.includes('Exif')).toBe(false);
    expect(r.data.includes('JFIF')).toBe(true);
    expect(r.data.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(r.data.subarray(-2).toString('hex')).toBe('ffd9');
    // The scan data (with its stuffed 0xFF) is byte for byte what it was.
    expect(r.data.includes(Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]))).toBe(true);
    // Stripping what is already stripped changes nothing.
    expect(ok(r.data).data.equals(r.data)).toBe(true);
  });

  it('PNG: eXIf, tEXt, zTXt, iTXt, tIME are gone, other chunks keep their CRC', () => {
    const src = pngWithMeta();
    expect(src.includes(GPS_TEXT)).toBe(true);
    const r = ok(src);
    expect(r.mime).toBe('image/png');
    expect(r.entfernt).toEqual(['tEXt', 'tIME', 'eXIf', 'iTXt', 'zTXt']);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    // What is left is exactly a PNG made of the kept chunks.
    expect(r.data.subarray(8).toString('latin1')).toContain('IHDR');
    expect(r.data.includes(Buffer.from('tEXt'))).toBe(false);
    expect(ok(r.data).entfernt).toEqual([]);
    expect(ok(r.data).data.equals(r.data)).toBe(true);
  });

  it('WEBP: EXIF and XMP chunks are gone, RIFF size and VP8X flags are corrected', () => {
    const src = webpWithMeta();
    expect(src.includes(GPS_TEXT)).toBe(true);
    const r = ok(src);
    expect(r.mime).toBe('image/webp');
    expect(r.entfernt).toEqual(['EXIF', 'XMP']);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(r.data.readUInt32LE(4) + 8).toBe(r.data.length);
    // VP8X is the first chunk: its flag byte sits at offset 20.
    expect(r.data.toString('latin1', 12, 16)).toBe('VP8X');
    expect(r.data[20] & (0x08 | 0x04)).toBe(0);
    expect(ok(r.data).data.equals(r.data)).toBe(true);
  });

  it('WEBP: other VP8X flags (alpha, ICC) are kept', () => {
    const r = ok(webpWithMeta(0x08 | 0x04 | 0x10 | 0x20));
    expect(r.data[20]).toBe(0x10 | 0x20);
  });
});

describe('what is refused instead of stored half-cleaned', () => {
  it('PNG with a wrong CRC, a cut-off PNG, data after IEND, no IHDR first', () => {
    const p = pngWithMeta();
    const bad = Buffer.from(p);
    bad[bad.indexOf(Buffer.from('tEXt')) + 6] ^= 0xff;
    expect(bildPruefen(bad)).toMatchObject({ fehler: 'defekt' });
    expect(bildPruefen(p.subarray(0, p.length - 5))).toMatchObject({ fehler: 'defekt' });
    expect(bildPruefen(Buffer.concat([pngPlain(), Buffer.from('trailer')]))).toMatchObject({ fehler: 'defekt' });
    expect(
      bildPruefen(Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IEND', Buffer.alloc(0))]))
    ).toMatchObject({ fehler: 'defekt' });
  });
  it('JPEG: cut off before SOS or EOI, bad segment length, a tail after EOI', () => {
    const j = jpegWithMeta();
    expect(bildPruefen(j.subarray(0, 40))).toMatchObject({ fehler: 'defekt' });
    expect(bildPruefen(j.subarray(0, j.length - 2))).toMatchObject({ fehler: 'defekt' });
    expect(bildPruefen(Buffer.concat([j, Buffer.from('tail')]))).toMatchObject({ fehler: 'defekt' });
    const badLen = Buffer.from(j);
    badLen.writeUInt16BE(0xffff, 4);
    expect(bildPruefen(badLen)).toMatchObject({ fehler: 'defekt' });
  });
  it('WEBP: wrong RIFF size, animated, no picture chunk', () => {
    const w = webpWithMeta();
    expect(bildPruefen(w.subarray(0, w.length - 2))).toMatchObject({ fehler: 'defekt' });
    expect(bildPruefen(webpAnimated())).toMatchObject({ fehler: 'defekt' });
    const wrongSize = Buffer.from(w);
    wrongSize.writeUInt32LE(4, 4);
    expect(bildPruefen(wrongSize)).toMatchObject({ fehler: 'defekt' });
  });
});
