/**
 * @fileoverview Joe's pictures on the board (downstream, Randalix fork): type by magic bytes only,
 * metadata stripped before anything is stored. Pure functions over a Buffer, no IO.
 *
 * Allowed: PNG, JPEG, WEBP. Never SVG or GIF, and neither the file name nor the declared content
 * type counts. A file that cannot be stripped cleanly is refused, never stored half-cleaned.
 *
 *  - JPEG: marker walk up to SOS; APP1 (Exif, XMP), APP13 (Photoshop/IPTC) and COM are cut,
 *    everything else (JFIF, ICC in APP2, tables, frames) stays. After SOS the scan data is copied
 *    as it is, which is where a JPEG's pixels live.
 *  - PNG: chunks eXIf, tEXt, zTXt, iTXt and tIME are left out; the CRC of every other chunk is
 *    kept as it was (and checked: a wrong CRC refuses the file).
 *  - WEBP: the RIFF chunks EXIF and XMP are removed, the RIFF size is rewritten, and in a VP8X
 *    header the Exif (0x08) and XMP (0x04) flags are cleared. An animated file (ANIM/ANMF) is
 *    refused: its frames may carry their own chunks and the board shows stills only.
 */

import * as zlib from 'node:zlib';

export type BildMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface BildOk {
  mime: BildMime;
  ext: 'png' | 'jpg' | 'webp';
  /** The picture without metadata: what the board stores. */
  data: Buffer;
  /** What was cut (for the answer and the tests): marker or chunk names. */
  entfernt: string[];
}

export interface BildFehler {
  fehler: 'typ' | 'defekt';
  text: string;
}

const PNG_SIG = Buffer.from('89504e470d0a1a0a', 'hex');

/** The type by the file's first bytes; null for anything else. */
export function bildTyp(buf: Buffer): BildMime | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

const defekt = (text: string): BildFehler => ({ fehler: 'defekt', text });

function crcJs(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** zlib.crc32 where the runtime has it (Node 22.2+), the plain loop otherwise. */
const crc32: (buf: Buffer) => number = typeof zlib.crc32 === 'function' ? (b) => zlib.crc32(b) : crcJs;

/**
 * The Orientation tag (0x0112) of a JPEG's main Exif segment, 2..8 (1 = upright needs no tag);
 * null when absent, 1 or unreadable. `seg` is the APP1 payload after its length bytes.
 */
export function exifOrientation(seg: Buffer): number | null {
  if (seg.length < 14 || seg.toString('latin1', 0, 6) !== 'Exif\0\0') return null;
  const t = seg.subarray(6);
  const le = t.toString('latin1', 0, 2) === 'II';
  if (!le && t.toString('latin1', 0, 2) !== 'MM') return null;
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  if (t.length < 8 || u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > t.length) return null;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > t.length) return null;
    if (u16(e) === 0x0112) {
      if (u16(e + 2) !== 3 || u32(e + 4) !== 1) return null;
      const v = u16(e + 8);
      return v >= 2 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** A new APP1 that holds the Orientation tag and nothing else (little-endian TIFF "II*\0", one IFD0 entry). */
function orientationSegment(v: number): Buffer {
  const payload = Buffer.concat([
    Buffer.from('Exif\0\0', 'latin1'),
    Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]), // II, 42, IFD0 at 8
    Buffer.from([0x01, 0x00]), // one entry
    Buffer.from([0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, v, 0x00, 0x00, 0x00]), // 0x0112 SHORT x1
    Buffer.alloc(4), // no next IFD (no IFD1, no thumbnail), no ExifIFD or GPS pointer
  ]);
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = 0xe1;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** Is this APPn segment one we keep: JFIF (APP0), an ICC profile (APP2), Adobe (APP14)? */
function appKept(marker: number, payload: Buffer): boolean {
  if (marker === 0xe0) return payload.toString('latin1', 0, 5) === 'JFIF\0';
  if (marker === 0xe2) return payload.toString('latin1', 0, 12) === 'ICC_PROFILE\0';
  if (marker === 0xee) return payload.toString('latin1', 0, 5) === 'Adobe';
  return false;
}

const appName = (m: number) => (m === 0xfe ? 'COM' : `APP${m - 0xe0}`);

/**
 * JPEG: every segment is walked, the entropy-coded data after each SOS too (stuffed 0xFF00 and
 * RSTn skipped, further scans of a progressive file followed), and the file ends at the FIRST
 * real EOI: whatever follows (an MPF or Ultra-HDR gain map is a second JPEG with its own Exif and
 * GPS) is dropped. Of the APPn segments only JFIF, an ICC profile and Adobe stay; the Exif
 * Orientation of the main picture is written back as a minimal APP1 so a phone photo is not turned.
 */
function stripJpeg(buf: Buffer): { data: Buffer; entfernt: string[] } | BildFehler {
  const out: Buffer[] = [buf.subarray(0, 2)]; // SOI
  const entfernt: string[] = [];
  let i = 2;
  let sawSos = false;
  let sawExif = false;
  for (;;) {
    if (i >= buf.length || buf[i] !== 0xff) return defekt('JPEG: marker expected');
    // Fill bytes (extra 0xFF) are allowed before a marker.
    let m = i + 1;
    while (m < buf.length && buf[m] === 0xff) m++;
    if (m >= buf.length) return defekt('JPEG: truncated');
    const marker = buf[m];
    const start = i;
    i = m + 1;
    if (marker === 0xd9) {
      if (!sawSos) return defekt('JPEG: EOI before the picture data');
      out.push(Buffer.from([0xff, 0xd9]));
      if (i < buf.length) entfernt.push('trailer');
      return { data: Buffer.concat(out), entfernt };
    }
    // Markers without a length: TEM, RSTn, SOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      out.push(buf.subarray(start, i));
      continue;
    }
    if (marker === 0x00) return defekt('JPEG: invalid marker');
    if (i + 2 > buf.length) return defekt('JPEG: truncated');
    const len = buf.readUInt16BE(i);
    if (len < 2 || i + len > buf.length) return defekt('JPEG: bad segment length');
    const end = i + len;
    const payload = buf.subarray(i + 2, end);
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      if (appKept(marker, payload)) {
        out.push(buf.subarray(start, end));
      } else {
        entfernt.push(appName(marker));
        // The first Exif of the main picture: only its Orientation survives.
        if (marker === 0xe1 && !sawSos && !sawExif && payload.toString('latin1', 0, 6) === 'Exif\0\0') {
          sawExif = true;
          const o = exifOrientation(payload);
          if (o) out.push(orientationSegment(o));
        }
      }
    } else {
      out.push(buf.subarray(start, end));
    }
    i = end;
    if (marker === 0xda) {
      sawSos = true;
      // Entropy-coded data up to the next real marker (not 0xFF00 stuffing, not RSTn).
      const from = i;
      for (;;) {
        if (i >= buf.length) return defekt('JPEG: no EOI');
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        let n = i + 1;
        while (n < buf.length && buf[n] === 0xff) n++;
        if (n >= buf.length) return defekt('JPEG: no EOI');
        const nb = buf[n];
        if (nb === 0x00 || (nb >= 0xd0 && nb <= 0xd7)) {
          i = n + 1;
          continue;
        }
        i = n - 1; // the 0xFF just before the marker
        break;
      }
      out.push(buf.subarray(from, i));
    }
  }
}

/** PNG chunks that stay; everything else (text, Exif, time, C2PA caBX, private chunks) is left out. */
const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'pHYs',
]);
const PNG_ANIMATED = new Set(['acTL', 'fcTL', 'fdAT']);

function stripPng(buf: Buffer): { data: Buffer; entfernt: string[] } | BildFehler {
  const out: Buffer[] = [buf.subarray(0, 8)];
  const entfernt: string[] = [];
  let i = 8;
  let sawIhdr = false;
  let sawIend = false;
  while (i < buf.length) {
    if (sawIend) return defekt('PNG: data after IEND');
    if (i + 12 > buf.length) return defekt('PNG: truncated chunk');
    const len = buf.readUInt32BE(i);
    const end = i + 12 + len;
    if (len > 0x7fffffff || end > buf.length) return defekt('PNG: bad chunk length');
    const type = buf.toString('latin1', i + 4, i + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) return defekt('PNG: bad chunk type');
    if (crc32(buf.subarray(i + 4, i + 8 + len)) !== buf.readUInt32BE(i + 8 + len)) return defekt('PNG: bad CRC');
    if (PNG_ANIMATED.has(type)) return defekt('PNG: animated files are not accepted');
    if (!sawIhdr && type !== 'IHDR') return defekt('PNG: IHDR must come first');
    if (type === 'IHDR') sawIhdr = true;
    if (type === 'IEND') sawIend = true;
    if (PNG_KEEP.has(type)) out.push(buf.subarray(i, end));
    else entfernt.push(type);
    i = end;
  }
  if (!sawIend) return defekt('PNG: no IEND');
  return { data: Buffer.concat(out), entfernt };
}

/** WEBP chunks that stay; EXIF, XMP and anything unknown go. VP8X flags are set to match. */
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'ALPH', 'ICCP']);

function stripWebp(buf: Buffer): { data: Buffer; entfernt: string[] } | BildFehler {
  const riffLen = buf.readUInt32LE(4);
  if (riffLen % 2 !== 0 || riffLen + 8 !== buf.length) return defekt('WEBP: RIFF size does not match the file');
  const parts: Buffer[] = [];
  const entfernt: string[] = [];
  let i = 12;
  let first = true;
  let hasImage = false;
  let hasIccp = false;
  let vp8x: Buffer | null = null;
  while (i < buf.length) {
    if (i + 8 > buf.length) return defekt('WEBP: truncated chunk');
    const tag = buf.toString('latin1', i, i + 4);
    const len = buf.readUInt32LE(i + 4);
    const end = i + 8 + len + (len & 1);
    if (end > buf.length) return defekt('WEBP: bad chunk length');
    if (tag === 'ANIM' || tag === 'ANMF') return defekt('WEBP: animated files are not accepted');
    if (tag === 'VP8 ' || tag === 'VP8L') hasImage = true;
    if (first && tag === 'VP8X') {
      if (len < 10) return defekt('WEBP: bad VP8X');
      if (buf[i + 8] & 0x02) return defekt('WEBP: animated files are not accepted');
      vp8x = Buffer.from(buf.subarray(i, end));
    } else if (WEBP_KEEP.has(tag)) {
      if (tag === 'ICCP') hasIccp = true;
      parts.push(buf.subarray(i, end));
    } else {
      entfernt.push(tag.trim());
    }
    first = false;
    i = end;
  }
  if (!hasImage) return defekt('WEBP: no picture chunk');
  if (vp8x) {
    // Alpha stays as the file says; ICC follows the chunk; Exif, XMP, animation and reserved bits are cleared.
    vp8x[8] = (vp8x[8] & 0x10) | (hasIccp ? 0x20 : 0);
    parts.unshift(vp8x);
  }
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return { data: Buffer.concat([head, body]), entfernt };
}

/** Check the type and strip the metadata; the result is what gets stored. */
export function bildPruefen(buf: Buffer): BildOk | BildFehler {
  const mime = bildTyp(buf);
  if (!mime) return { fehler: 'typ', text: 'only PNG, JPEG and WEBP pictures are accepted' };
  const r = mime === 'image/png' ? stripPng(buf) : mime === 'image/jpeg' ? stripJpeg(buf) : stripWebp(buf);
  if ('fehler' in r) return r;
  if (r.data.length === 0) return defekt('empty picture');
  return { mime, ext: mime === 'image/png' ? 'png' : mime === 'image/jpeg' ? 'jpg' : 'webp', ...r };
}
