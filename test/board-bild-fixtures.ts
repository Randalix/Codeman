/** Test pictures with metadata, built byte by byte (no image library): board-bild tests. */
import { Buffer } from 'node:buffer';

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

export function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export const GPS_TEXT = 'GPS 52.5200N 13.4050E';

/** A 1x1 grey PNG with tEXt (the GPS text), tIME, eXIf, iTXt and zTXt chunks around the data. */
export function pngWithMeta(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // depth
  ihdr[9] = 0; // grey
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', Buffer.from(`Comment\0${GPS_TEXT}`)),
    pngChunk('tIME', Buffer.from('07ea0b1e0a0000', 'hex')),
    pngChunk('eXIf', Buffer.from(`MM\0*${GPS_TEXT}`)),
    pngChunk('iTXt', Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${GPS_TEXT}`)),
    pngChunk('zTXt', Buffer.from(`Comment\0\0${GPS_TEXT}`)),
    pngChunk('IDAT', Buffer.from('789c63600000000200010', 'hex').subarray(0, 10)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const seg = (marker: number, payload: Buffer): Buffer => {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, payload]);
};

/** A JPEG with JFIF, an Exif APP1 (GPS text), an XMP APP1, APP13, a comment and a scan. */
export function jpegWithMeta(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    seg(0xe1, Buffer.from(`Exif\0\0MM\0*${GPS_TEXT}`)),
    seg(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${GPS_TEXT}`)),
    seg(0xed, Buffer.from(`Photoshop 3.0\0${GPS_TEXT}`)),
    seg(0xfe, Buffer.from(`kommentar ${GPS_TEXT}`)),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, Buffer.from('08000100010111000', 'hex').subarray(0, 9)),
    seg(0xda, Buffer.from('0101000003f00', 'hex').subarray(0, 6)),
    Buffer.from([0x12, 0x34, 0xff, 0x00, 0x56]), // entropy data with a stuffed 0xFF
    Buffer.from([0xff, 0xd9]),
  ]);
}

const riff = (parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
};

export function webpChunk(tag: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(tag, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/** A still WEBP (VP8X with Exif and XMP flags, a lossless picture, EXIF and XMP chunks). */
export function webpWithMeta(flags = 0x08 | 0x04): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = flags;
  return riff([
    webpChunk('VP8X', vp8x),
    webpChunk('VP8L', Buffer.from('2f0000001000070010', 'hex')),
    webpChunk('EXIF', Buffer.from(`II*\0${GPS_TEXT}`)),
    webpChunk('XMP ', Buffer.from(`<x:xmpmeta>${GPS_TEXT}</x:xmpmeta>`)),
  ]);
}

export const webpAnimated = (): Buffer => {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x02;
  return riff([webpChunk('VP8X', vp8x), webpChunk('ANIM', Buffer.alloc(6)), webpChunk('VP8L', Buffer.alloc(8))]);
};

/** The smallest valid PNG, no metadata (for upload tests that only need a picture). */
export function pngPlain(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', Buffer.from('789c6360000000020001', 'hex')),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export { seg as jpegSegment };

/** Exif APP1 payload with GPS text in a second IFD area and an Orientation entry in IFD0. */
export function exifPayload(orientation: number, big = false): Buffer {
  const w16 = (v: number) => {
    const b = Buffer.alloc(2);
    if (big) b.writeUInt16BE(v);
    else b.writeUInt16LE(v);
    return b;
  };
  const w32 = (v: number) => {
    const b = Buffer.alloc(4);
    if (big) b.writeUInt32BE(v);
    else b.writeUInt32LE(v);
    return b;
  };
  const tiff = Buffer.concat([
    Buffer.from(big ? 'MM' : 'II', 'latin1'),
    w16(42),
    w32(8),
    w16(2), // two entries: Orientation and a (fake) GPS pointer
    w16(0x0112),
    w16(3),
    w32(1),
    w16(orientation),
    w16(0),
    w16(0x8825),
    w16(4),
    w32(1),
    w32(8 + 2 + 24 + 4),
    w32(0),
    Buffer.from(GPS_TEXT),
  ]);
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
}

const scan = (entropy: Buffer) =>
  Buffer.concat([seg(0xda, Buffer.from('0101000003f00', 'hex').subarray(0, 6)), entropy]);

/** A phone-style JPEG: main picture (Exif with the given Orientation and GPS), then a gain-map JPEG with its own GPS. */
export function jpegWithGainMap(orientation = 6): Buffer {
  const main = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    seg(0xe1, exifPayload(orientation)),
    seg(0xe2, Buffer.from('MPF\0' + GPS_TEXT)),
    seg(0xdb, Buffer.alloc(65, 1)),
    scan(Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56])),
    Buffer.from([0xff, 0xd9]),
  ]);
  const second = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe1, exifPayload(1)),
    seg(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0${GPS_TEXT}`)),
    scan(Buffer.from([0x99, 0x98])),
    Buffer.from([0xff, 0xd9]),
  ]);
  return Buffer.concat([main, second]);
}

/** A progressive JPEG: SOF2, two scans with a DHT between them, RST and stuffing in the data. */
export function jpegProgressive(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc2, Buffer.from('08000100010111000', 'hex').subarray(0, 9)),
    seg(0xc4, Buffer.alloc(20, 2)),
    scan(Buffer.from([0x01, 0xff, 0x00, 0x02, 0xff, 0xd3, 0x03])),
    seg(0xc4, Buffer.alloc(20, 3)),
    seg(0xe1, Buffer.from(`Exif\0\0MM${GPS_TEXT}`)), // an APP1 between scans
    scan(Buffer.from([0x04, 0x05])),
    seg(0xdd, Buffer.from([0, 1])),
    scan(Buffer.from([0x06, 0xff, 0xff, 0x00, 0x07])),
    Buffer.from([0xff, 0xd9]),
  ]);
}

/** A PNG with C2PA (caBX), a private chunk and animation chunks. */
export const pngAnimated = (): Buffer => {
  const p = pngPlain();
  const iend = p.length - 12;
  return Buffer.concat([p.subarray(0, iend), pngChunk('acTL', Buffer.alloc(8)), p.subarray(iend)]);
};
export const pngWithC2pa = (): Buffer => {
  const p = pngPlain();
  const iend = p.length - 12;
  return Buffer.concat([
    p.subarray(0, iend),
    pngChunk('caBX', Buffer.from(`c2pa ${GPS_TEXT}`)),
    pngChunk('prVt', Buffer.from(GPS_TEXT)),
    pngChunk('gAMA', Buffer.from('0000b18f', 'hex')),
    p.subarray(iend),
  ]);
};

/** A still WEBP with an ICC profile chunk and an alpha chunk beside the picture. */
export function webpWithIcc(): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = 0x20 | 0x10 | 0x08;
  return riff([
    webpChunk('VP8X', vp8x),
    webpChunk('ICCP', Buffer.from('icc-profile-bytes')),
    webpChunk('ALPH', Buffer.from('alpha')),
    webpChunk('VP8 ', Buffer.from('0000000000000000', 'hex')),
    webpChunk('EXIF', Buffer.from(`II*\0${GPS_TEXT}`)),
    webpChunk('C2PA', Buffer.from(GPS_TEXT)),
  ]);
}
