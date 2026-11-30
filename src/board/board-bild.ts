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

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

function stripJpeg(buf: Buffer): { data: Buffer; entfernt: string[] } | BildFehler {
  const out: Buffer[] = [buf.subarray(0, 2)]; // SOI
  const entfernt: string[] = [];
  let i = 2;
  for (;;) {
    // Fill bytes (extra 0xFF) are allowed before a marker.
    if (i >= buf.length || buf[i] !== 0xff) return defekt('JPEG: marker expected');
    let m = i + 1;
    while (m < buf.length && buf[m] === 0xff) m++;
    if (m >= buf.length) return defekt('JPEG: truncated');
    const marker = buf[m];
    const start = i;
    i = m + 1;
    if (marker === 0xd9) return defekt('JPEG: EOI before the picture data');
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
    if (marker === 0xe1 || marker === 0xed || marker === 0xfe) {
      entfernt.push(marker === 0xe1 ? 'APP1' : marker === 0xed ? 'APP13' : 'COM');
    } else {
      out.push(buf.subarray(start, end));
    }
    if (marker === 0xda) {
      // SOS: the entropy-coded data and the rest of the file stay as they are.
      out.push(buf.subarray(end));
      // The picture must end in EOI, or the file is cut off or carries a tail we did not look at.
      let last = buf.length;
      while (last > 0 && buf[last - 1] === 0) last--;
      if (!(last >= 2 && buf[last - 2] === 0xff && buf[last - 1] === 0xd9)) return defekt('JPEG: no EOI at the end');
      return { data: Buffer.concat(out), entfernt };
    }
    i = end;
  }
}

const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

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
    if (!sawIhdr && type !== 'IHDR') return defekt('PNG: IHDR must come first');
    if (type === 'IHDR') sawIhdr = true;
    if (type === 'IEND') sawIend = true;
    if (PNG_DROP.has(type)) entfernt.push(type);
    else out.push(buf.subarray(i, end));
    i = end;
  }
  if (!sawIend) return defekt('PNG: no IEND');
  return { data: Buffer.concat(out), entfernt };
}

function stripWebp(buf: Buffer): { data: Buffer; entfernt: string[] } | BildFehler {
  const riffLen = buf.readUInt32LE(4);
  if (riffLen % 2 !== 0 || riffLen + 8 !== buf.length) return defekt('WEBP: RIFF size does not match the file');
  const parts: Buffer[] = [];
  const entfernt: string[] = [];
  let i = 12;
  let first = true;
  let hasImage = false;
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
      const chunk = Buffer.from(buf.subarray(i, end));
      if (chunk[8] & 0x02) return defekt('WEBP: animated files are not accepted');
      chunk[8] &= ~(0x08 | 0x04); // Exif and XMP flags
      parts.push(chunk);
    } else if (tag === 'EXIF' || tag === 'XMP ') {
      entfernt.push(tag.trim());
    } else {
      parts.push(buf.subarray(i, end));
    }
    first = false;
    i = end;
  }
  if (!hasImage) return defekt('WEBP: no picture chunk');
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
