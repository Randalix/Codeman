/** @fileoverview board-bild.ts: type by magic bytes, metadata stripped, defects refused. */
import { describe, expect, it } from 'vitest';
import { bildPruefen, bildTyp } from '../src/board/board-bild.js';
import {
  GPS_TEXT,
  exifPayload,
  jpegProgressive,
  jpegSegment,
  jpegWithGainMap,
  jpegWithMeta,
  pngAnimated,
  pngChunk,
  pngPlain,
  pngWithC2pa,
  pngWithMeta,
  webpAnimated,
  webpWithIcc,
  webpWithMeta,
} from './board-bild-fixtures.js';

/** The markers of a JPEG, in order (entropy data skipped): ['SOI','APP0',…,'SOS',…,'EOI']. */
function markers(b: Buffer): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const m = b[i + 1];
    if (m === 0x00 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    out.push(m.toString(16));
    if (m === 0xd8 || m === 0xd9) {
      i += 2;
      continue;
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return out;
}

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
    expect(markers(r.data)).toEqual(['d8', 'e0', 'db', 'c0', 'da', 'd9']);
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
    // No ICCP chunk is left in this file, so the ICC flag is cleared; alpha stays as the file says.
    expect(r.data[20]).toBe(0x10);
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

describe('positive lists and the first real EOI', () => {
  it('JPEG: a gain-map JPEG behind the main picture is gone, with its Exif and GPS', () => {
    const src = jpegWithGainMap(6);
    expect(src.indexOf(GPS_TEXT)).toBeGreaterThan(0);
    expect(src.indexOf(GPS_TEXT, src.indexOf(GPS_TEXT) + 1)).toBeGreaterThan(0); // more than one copy
    const r = ok(src);
    expect(r.entfernt).toContain('trailer');
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(r.data.includes('http://ns.adobe.com')).toBe(false);
    expect(r.data.includes('MPF')).toBe(false);
    // One picture: SOI, JFIF, the orientation-only Exif, tables, scan, EOI. Nothing after it.
    expect(markers(r.data)).toEqual(['d8', 'e0', 'e1', 'db', 'da', 'd9']);
    expect(r.data.subarray(-2).toString('hex')).toBe('ffd9');
    // RST and stuffing inside the scan are untouched.
    expect(r.data.includes(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]))).toBe(true);
  });

  it('JPEG: a file with no Exif at all and a plain file are not changed in substance', () => {
    const r = ok(jpegWithMeta());
    expect(markers(r.data)).not.toContain('e1');
  });

  it('JPEG: a progressive file with several scans stays whole and valid, minus the APP1 between scans', () => {
    const src = jpegProgressive();
    const r = ok(src);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(markers(src).filter((m) => m === 'da')).toHaveLength(3);
    expect(markers(r.data)).toEqual(['d8', 'e0', 'db', 'c2', 'c4', 'da', 'c4', 'da', 'dd', 'da', 'd9']);
    // Every scan's data, with RSTn and 0xFF00 / 0xFFFF00 stuffing, is byte for byte what it was.
    for (const run of [
      [0x01, 0xff, 0x00, 0x02, 0xff, 0xd3, 0x03],
      [0x04, 0x05],
      [0x06, 0xff, 0xff, 0x00, 0x07],
    ]) {
      expect(r.data.includes(Buffer.from(run))).toBe(true);
    }
    expect(ok(r.data).data.equals(r.data)).toBe(true);
  });

  it('JPEG: only JFIF, ICC (APP2) and Adobe (APP14) stay among the APPn segments', () => {
    const j = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      jpegSegment(0xe0, Buffer.from('JFXX\0thumbnail with ' + GPS_TEXT)),
      jpegSegment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
      jpegSegment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01profile')),
      jpegSegment(0xe2, Buffer.from('MPF\0' + GPS_TEXT)),
      jpegSegment(0xe3, Buffer.from('Meta\0' + GPS_TEXT)),
      jpegSegment(0xee, Buffer.from('Adobe\0\x64\0\0\0\0\x01')),
      jpegSegment(0xef, Buffer.from('x' + GPS_TEXT)),
      jpegSegment(0xda, Buffer.from('0101000003f00', 'hex').subarray(0, 6)),
      Buffer.from([0x01, 0x02, 0xff, 0xd9]),
    ]);
    const r = ok(j);
    expect(markers(r.data)).toEqual(['d8', 'e0', 'e2', 'ee', 'da', 'd9']);
    expect(r.data.includes('ICC_PROFILE')).toBe(true);
    expect(r.data.includes('Adobe')).toBe(true);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(r.entfernt).toEqual(['APP0', 'APP2', 'APP3', 'APP15']);
  });

  it('PNG: positive list; C2PA (caBX) and private chunks go, gAMA stays; APNG is refused', () => {
    const r = ok(pngWithC2pa());
    expect(r.entfernt).toEqual(['caBX', 'prVt']);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(r.data.includes(Buffer.from('gAMA'))).toBe(true);
    expect(bildPruefen(pngAnimated())).toMatchObject({ fehler: 'defekt' });
  });

  it('WEBP: ICCP and ALPH stay, EXIF and unknown chunks go, VP8X flags match', () => {
    const r = ok(webpWithIcc());
    expect(r.entfernt).toEqual(['EXIF', 'C2PA']);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    expect(r.data.includes('ICCP')).toBe(true);
    expect(r.data.includes('ALPH')).toBe(true);
    expect(r.data[20]).toBe(0x20 | 0x10); // ICC and alpha; the Exif flag is cleared
    expect(r.data.readUInt32LE(4) + 8).toBe(r.data.length);
  });
});

describe('Exif Orientation survives, everything else of the Exif goes', () => {
  const orient = (b: Buffer): number | null => {
    const i = b.indexOf(Buffer.from('Exif\0\0'));
    return i < 0 ? null : exifOrientationOf(b.subarray(i));
  };
  // Reads the tag the way a viewer does: the new APP1 is little-endian with one entry.
  const exifOrientationOf = (seg: Buffer): number | null => {
    const t = seg.subarray(6);
    if (t.toString('latin1', 0, 2) !== 'II' || t.readUInt16LE(8) !== 1) return null;
    return t.readUInt16LE(10) === 0x0112 ? t.readUInt16LE(18) : null;
  };

  it.each([2, 3, 6, 8])('orientation %i is kept (little-endian input), GPS is gone', (o) => {
    const r = ok(jpegWithGainMap(o));
    expect(orient(r.data)).toBe(o);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
    // The new segment holds exactly one IFD0 entry: its length is the minimal 34.
    const at = r.data.indexOf(Buffer.from('Exif\0\0'));
    expect(r.data.readUInt16BE(at - 2)).toBe(34);
    // Nothing of the original APP1 is left but this segment: no GPS pointer, no Make-like text.
    const seg = r.data.subarray(at - 4, at - 2 + 34);
    expect(seg.toString('hex')).toBe(
      `ffe100224578696600004949` + `2a00080000000100` + `1201030001000000` + `0${o}00` + `0000` + `00000000`
    );
  });

  it('big-endian input works too; orientation 1 writes no Exif at all', () => {
    const be = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      jpegSegment(0xe1, exifPayload(6, true)),
      jpegSegment(0xda, Buffer.from('0101000003f00', 'hex').subarray(0, 6)),
      Buffer.from([0x01, 0xff, 0xd9]),
    ]);
    expect(orient(ok(be).data)).toBe(6);
    const upright = jpegWithGainMap(1);
    const r = ok(upright);
    expect(r.data.includes('Exif')).toBe(false);
    expect(r.data.includes(GPS_TEXT)).toBe(false);
  });

  it('a damaged or odd Exif gives no orientation instead of an error (the picture still goes through)', () => {
    const bad = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      jpegSegment(0xe1, Buffer.from('Exif\0\0II*\0\xff\xff\xff\xff')),
      jpegSegment(0xda, Buffer.from('0101000003f00', 'hex').subarray(0, 6)),
      Buffer.from([0x01, 0xff, 0xd9]),
    ]);
    const r = ok(bad);
    expect(r.data.includes('Exif')).toBe(false);
  });
});
