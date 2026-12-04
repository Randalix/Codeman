/**
 * @fileoverview Level maps ("Levelkarten") for the level page (downstream, Randalix fork; levelseite-plan.md
 * §4.2, §9 W1; see routes/board-levelkarte-routes.ts). The world team writes `Lxx/Lxx.json`,
 * `Lxx/transform.json` and `Lxx/Lxx.png` into a folder outside the board's data dir (board.json
 * `levelkarten`, an absolute path); the board only READS them.
 *
 * Everything in those files is foreign input: `pruefeLevelkarte()` is the one place that turns the raw JSON
 * into what the browser gets. It keeps a WHITELIST of fields, only finite numbers, short ids from a small
 * alphabet and bounded lists, and thins the route to about 10 m. A bad ELEMENT is dropped, never the whole
 * map; a route too long to be true is an error, never silently cut (a cut route would look right and be
 * wrong). The SVG next to the PNG is never read or served (an SVG opened as a page runs its own script).
 *
 * File access (`oeffneKartendatei`): the folder comes from the config, so it is probed BOUNDED first
 * (CLAUDE.md, user-chosen paths, #516) and only async calls follow; `unknown` is never "map missing". The real
 * path of the folder and of the file must both lie under the real path of `levelkarten`, only regular files.
 */

import { open, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { probePathKind } from '../utils/bounded-path-probe.js';

/** `lv-07` is the point, `L07` the map folder. */
export const LEVEL_RE = /^L\d{2}$/;
export const LEVEL_KEY_RE = /^lv-(\d{2})$/;

export const MAX_JSON_BYTES = 2 * 1024 * 1024;
export const MAX_TRANSFORM_BYTES = 64 * 1024;
export const MAX_PNG_BYTES = 15 * 1024 * 1024;
/** The raw route before thinning; more is an error. */
export const MAX_ROUTE_RAW = 40_000;
/** The route as sent (about every 10 m). */
export const MAX_ROUTE_OUT = 5000;
export const MAX_LIST = 64;
export const MAX_POLYLINE = 2000;
export const THIN_M = 10;
const MAX_ID = 60;
const ID_RE = /^[A-Za-z0-9_.:#-]{1,60}$/;
const MD5_RE = /^[0-9a-f]{32}$/;
const SHA_RE = /^[0-9a-f]{4,40}$/;
const OBJECTIVES = ['REACH', 'SHAKE', 'ARSENAL'] as const;

export type Xz = [number, number];

export interface LevelkarteDaten {
  level: number | null;
  objective?: (typeof OBJECTIVES)[number];
  platzhalter: boolean;
  route_length_m: number | null;
  bild: { breite_px: number; hoehe_px: number; px_per_m: number; y_offset_px: number };
  welt: { x_min: number; x_max: number; z_min: number; z_max: number };
  /** [s_m, x, z] about every 10 m. */
  route: [number, number, number][];
  start?: { xz: Xz; bild_px?: Xz };
  ziel?: { xz: Xz; bild_px?: Xz };
  tunnel: { id: string; road: string; polyline: Xz[] }[];
  bruecken: { id: string; road: string; level?: number; polyline: Xz[] }[];
  sperren: { id: string; form: string; m: number; xz: Xz }[];
  kurvenfenster: { m_from: number; m_to: number }[];
  choreo_abschnitte: { id: string; m_from: number; m_to: number; start_xz: Xz; cars: number }[];
  kartenversion: { dev_sha?: string; roads_json_md5?: string; stand_hinweis: string };
  roads_json_md5?: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const rund = (v: number, n = 2): number => Math.round(v * 10 ** n) / 10 ** n;
const idOk = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_ID && ID_RE.test(v);

function paar(v: unknown): Xz | null {
  return Array.isArray(v) && v.length >= 2 && fin(v[0]) && fin(v[1]) ? [rund(v[0]), rund(v[1])] : null;
}

/** A polyline of finite pairs; one bad point or too many points drops the whole line (no silent cut). */
function linie(v: unknown): Xz[] | null {
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_POLYLINE) return null;
  const out: Xz[] = [];
  for (const p of v) {
    const x = paar(p);
    if (!x) return null;
    out.push(x);
  }
  return out;
}

/** The elements of a raw list that `one` accepts, at most `MAX_LIST`. */
function liste<T>(raw: unknown, one: (x: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  for (const x of raw) {
    if (!isObj(x)) continue;
    const e = one(x);
    if (e) out.push(e);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

/** One line of text for the page: control characters out, at most `max` characters. */
function kurzText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  let out = '';
  for (const ch of v) {
    const c = ch.charCodeAt(0);
    out += c < 32 || (c >= 127 && c <= 159) ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** The route as [s, x, z], first and last point kept, the rest at least `THIN_M` apart. */
function duenne(punkte: unknown): [number, number, number][] | { error: string } {
  if (!Array.isArray(punkte)) return { error: 'route fehlt' };
  if (punkte.length > MAX_ROUTE_RAW) return { error: 'route zu lang' };
  const ok: [number, number, number][] = [];
  for (const p of punkte) {
    if (Array.isArray(p) && p.length >= 3 && fin(p[0]) && fin(p[1]) && fin(p[2])) ok.push([p[0], p[1], p[2]]);
  }
  if (ok.length < 2) return { error: 'route fehlt' };
  const out: [number, number, number][] = [];
  let letzte = -Infinity;
  for (let i = 0; i < ok.length; i++) {
    const [s, x, z] = ok[i];
    if (i === 0 || i === ok.length - 1 || s - letzte >= THIN_M) {
      out.push([rund(s, 1), rund(x), rund(z)]);
      letzte = s;
    }
  }
  if (out.length > MAX_ROUTE_OUT) return { error: 'route zu lang' };
  return out;
}

function ende(raw: unknown): { xz: Xz; bild_px?: Xz } | undefined {
  if (!isObj(raw)) return undefined;
  const xz = paar(raw.xz);
  if (!xz) return undefined;
  const px = paar(raw.bild_px);
  return { xz, ...(px ? { bild_px: px } : {}) };
}

/**
 * The raw `Lxx.json` (and the optional `transform.json`, which wins where the two differ: it is what the
 * run contract converts with) as the page may see it, or `{ error }` when no usable map is left.
 */
export function pruefeLevelkarte(raw: unknown, transform?: unknown): LevelkarteDaten | { error: string } {
  if (!isObj(raw)) return { error: 'karte ungueltig' };
  const t = isObj(transform) ? transform : {};
  const bildR = isObj(raw.bild) ? raw.bild : {};
  const weltR = isObj(raw.welt) ? raw.welt : {};
  const wahl = (a: unknown, b: unknown): number | null => (fin(a) ? a : fin(b) ? b : null);
  const pxPerM = wahl(t.px_per_m, bildR.px_per_m);
  const xMin = wahl(t.welt_x_min, weltR.x_min);
  const zMin = wahl(t.welt_z_min, weltR.z_min);
  const yOff = wahl(t.y_offset_px, bildR.y_offset_px);
  const breite = wahl(t.bild_breite_px, bildR.breite_px);
  const hoehe = wahl(t.bild_hoehe_px, bildR.hoehe_px);
  if (pxPerM === null || xMin === null || zMin === null || yOff === null || breite === null || hoehe === null)
    return { error: 'karte unvollstaendig' };
  if (pxPerM <= 0 || pxPerM > 100 || breite <= 0 || hoehe <= 0 || breite > 20000 || hoehe > 20000)
    return { error: 'karte unvollstaendig' };
  const xMax = fin(weltR.x_max) ? weltR.x_max : xMin + breite / pxPerM;
  const zMax = fin(weltR.z_max) ? weltR.z_max : zMin + (hoehe - yOff) / pxPerM;

  const route = duenne(isObj(raw.route_m_xzy) ? raw.route_m_xzy.punkte : undefined);
  if ('error' in route) return route;

  const roads =
    typeof raw.roads_json_md5 === 'string' && MD5_RE.test(raw.roads_json_md5) ? raw.roads_json_md5 : undefined;
  const roadsT = typeof t.roads_json_md5 === 'string' && MD5_RE.test(t.roads_json_md5) ? t.roads_json_md5 : undefined;
  const md5 = roadsT ?? roads;
  const kvR = isObj(raw.kartenversion) ? raw.kartenversion : {};
  const kvT = isObj(t.kartenversion) ? t.kartenversion : {};
  const devSha = typeof kvR.dev_sha === 'string' && SHA_RE.test(kvR.dev_sha) ? kvR.dev_sha : undefined;
  const hinweis = kurzText(typeof kvT.stand_hinweis === 'string' ? kvT.stand_hinweis : kvR.stand_hinweis, 200);
  const psz = isObj(raw.pruefung_start_ziel) ? raw.pruefung_start_ziel : {};
  const objective = OBJECTIVES.find((o) => o === raw.objective);
  const len =
    fin(raw.route_length_m) && raw.route_length_m > 0 && raw.route_length_m <= 100_000 ? raw.route_length_m : null;

  const out: LevelkarteDaten = {
    level: fin(raw.level) && raw.level >= 0 && raw.level <= 99 ? Math.round(raw.level) : null,
    ...(objective ? { objective } : {}),
    platzhalter: typeof t.platzhalter === 'boolean' ? t.platzhalter : raw.platzhalter === true,
    route_length_m: len === null ? null : rund(len, 1),
    bild: { breite_px: breite, hoehe_px: hoehe, px_per_m: pxPerM, y_offset_px: yOff },
    welt: { x_min: xMin, x_max: xMax, z_min: zMin, z_max: zMax },
    route,
    ...(ende(psz.start) ? { start: ende(psz.start) } : {}),
    ...(ende(psz.ziel) ? { ziel: ende(psz.ziel) } : {}),
    tunnel: liste(raw.tunnel, (x) => {
      const pl = linie(x.polyline);
      return idOk(x.id) && idOk(x.road) && pl ? { id: x.id, road: x.road, polyline: pl } : null;
    }),
    bruecken: liste(raw.bruecken, (x) => {
      const pl = linie(x.polyline);
      if (!idOk(x.id) || !idOk(x.road) || !pl) return null;
      const lv = fin(x.level) && x.level >= 0 && x.level <= 9 ? Math.round(x.level) : undefined;
      return { id: x.id, road: x.road, ...(lv !== undefined ? { level: lv } : {}), polyline: pl };
    }),
    sperren: liste(raw.sperren, (x) => {
      const xz = paar(x.xz);
      return idOk(x.id) && idOk(x.form) && fin(x.m) && xz ? { id: x.id, form: x.form, m: rund(x.m, 1), xz } : null;
    }),
    kurvenfenster: liste(raw.kurvenfenster, (x) =>
      fin(x.m_from) && fin(x.m_to) ? { m_from: rund(x.m_from, 1), m_to: rund(x.m_to, 1) } : null
    ),
    choreo_abschnitte: liste(raw.choreo_abschnitte, (x) => {
      const xz = paar(x.start_xz);
      if (!idOk(x.id) || !fin(x.m_from) || !fin(x.m_to) || !xz || !fin(x.cars)) return null;
      return {
        id: x.id,
        m_from: rund(x.m_from, 1),
        m_to: rund(x.m_to, 1),
        start_xz: xz,
        cars: Math.min(999, Math.max(0, Math.round(x.cars))),
      };
    }),
    kartenversion: {
      ...(devSha ? { dev_sha: devSha } : {}),
      ...(md5 ? { roads_json_md5: md5 } : {}),
      stand_hinweis: hinweis,
    },
    ...(md5 ? { roads_json_md5: md5 } : {}),
  };
  return out;
}

export type DateiFehler = 'aus' | 'unlesbar' | 'fehlt' | 'draussen';
export type KartenDatei =
  | { ok: true; pfad: string; size: number; mtimeMs: number }
  | { ok: false; fehler: DateiFehler };

/**
 * The extra layers of a map: fixed names `Lxx_<ebene>.png` / `Lxx_<ebene>.json` next to `Lxx.png`. A fixed list, so no file name ever
 * comes from a client (`choreo` joins it when Joe has chosen, one line here). K13: a layer name must contain NO `_`: `NAMEN` splits
 * `${ebene}_png` / `${ebene}_json` at the underscore (a test checks every layer).
 */
export const EBENEN = ['lauf', 'choreo'] as const;
export type Ebene = (typeof EBENEN)[number];
export const istEbene = (x: unknown): x is Ebene => typeof x === 'string' && (EBENEN as readonly string[]).includes(x);
/** What a layer's JSON may weigh. */
export const MAX_KENNZAHLEN_BYTES = 64 * 1024;

/** `choreo_band`: the strip `Lxx_choreo_band.png` under the choreography map (a fixed name too; it has no layer of its own). */
export type KartenArt = 'json' | 'transform' | 'png' | `${Ebene}_png` | `${Ebene}_json` | 'choreo_band';

const NAMEN = (lv: string, art: KartenArt): string => {
  if (art === 'json') return `${lv}.json`;
  if (art === 'png') return `${lv}.png`;
  if (art === 'transform') return 'transform.json';
  if (art === 'choreo_band') return `${lv}_choreo_band.png`;
  const [ebene, ende] = art.split('_') as [Ebene, 'png' | 'json'];
  return `${lv}_${ebene}.${ende}`;
};

/** `levelkarten` as configured: an absolute path or nothing (relative, empty or missing switch the way off). */
export function levelkartenRoot(wert: unknown): string | null {
  return typeof wert === 'string' && wert.trim() && isAbsolute(wert.trim()) ? wert.trim() : null;
}

const innerhalb = (kind: string, root: string): boolean =>
  kind === root || kind.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * One of the three fixed files of map `lv`, resolved safely: folder probed bounded, then real paths of
 * the folder and the file must lie under the real path of `root`, and the file must be a regular one.
 */
export async function oeffneKartendatei(root: string, lv: string, art: KartenArt): Promise<KartenDatei> {
  if (!LEVEL_RE.test(lv)) return { ok: false, fehler: 'fehlt' };
  const rk = await probePathKind(root, { pastCap: true });
  if (rk === 'unknown') return { ok: false, fehler: 'unlesbar' };
  if (rk !== 'directory') return { ok: false, fehler: 'fehlt' };
  const dir = join(root, lv);
  const dk = await probePathKind(dir, { pastCap: true });
  if (dk === 'unknown') return { ok: false, fehler: 'unlesbar' };
  if (dk !== 'directory') return { ok: false, fehler: 'fehlt' };
  const datei = join(dir, NAMEN(lv, art));
  const fk = await probePathKind(datei, { pastCap: true });
  if (fk === 'unknown') return { ok: false, fehler: 'unlesbar' };
  if (fk !== 'file') return { ok: false, fehler: 'fehlt' };
  try {
    const [rr, rd, rf] = await Promise.all([realpath(root), realpath(dir), realpath(datei)]);
    if (!innerhalb(rd, rr) || !innerhalb(rf, rr)) return { ok: false, fehler: 'draussen' };
    const st = await stat(rf);
    if (!st.isFile()) return { ok: false, fehler: 'fehlt' };
    return { ok: true, pfad: rf, size: st.size, mtimeMs: st.mtimeMs };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return { ok: false, fehler: code === 'ENOENT' || code === 'ENOTDIR' ? 'fehlt' : 'unlesbar' };
  }
}

/** A text file's content when it is at most `max` bytes; `'zu gross'` before anything is parsed. */
export async function leseBegrenzt(pfad: string, size: number, max: number): Promise<string | 'zu gross'> {
  if (size > max) return 'zu gross';
  const fh = await open(pfad, 'r');
  try {
    const buf = Buffer.alloc(max + 1);
    const { bytesRead } = await fh.read(buf, 0, max + 1, 0);
    if (bytesRead > max) return 'zu gross';
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

const PNG_SIGNATUR = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The colour types a PNG may have (K14): anything else is "no PNG". */
const PNG_FARBTYPEN = new Set([0, 2, 3, 4, 6]);
/** The chunk search for a `tRNS` chunk goes at most this far, over at most `PNG_MAX_CHUNKS` chunk heads (K15). */
const PNG_SUCHE_BYTES = 1024 * 1024;
const PNG_MAX_CHUNKS = 64;

/**
 * Width and height of a PNG from its first 26 bytes (signature, the IHDR chunk with the length 13, and the colour type at byte 25);
 * null when it is no PNG: no signature, no IHDR of length 13, size zero or a colour type other than 0, 2, 3, 4, 6 (K14). Never reads more.
 */
export async function pngKopf(pfad: string): Promise<{ breite: number; hoehe: number } | null> {
  const k = await pngKopfMitFarbtyp(pfad);
  return k ? { breite: k.breite, hoehe: k.hoehe } : null;
}

async function pngKopfMitFarbtyp(pfad: string): Promise<{ breite: number; hoehe: number; farbtyp: number } | null> {
  let fh;
  try {
    fh = await open(pfad, 'r');
    const buf = Buffer.alloc(26);
    const { bytesRead } = await fh.read(buf, 0, 26, 0);
    if (bytesRead < 26) return null;
    if (!buf.subarray(0, 8).equals(PNG_SIGNATUR) || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
    if (buf.readUInt32BE(8) !== 13) return null;
    const farbtyp = buf[25];
    if (!PNG_FARBTYPEN.has(farbtyp)) return null;
    const breite = buf.readUInt32BE(16);
    const hoehe = buf.readUInt32BE(20);
    return breite > 0 && hoehe > 0 ? { breite, hoehe, farbtyp } : null;
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

/**
 * Whether a PNG has transparency (BK ae93f09f): the colour type is 4 (grey + alpha) or 6 (RGBA), or a `tRNS` chunk stands before the first
 * `IDAT`. The search reads only chunk HEADS (8 bytes each, by position), at most 64 of them and not beyond byte 1 MiB; a length that
 * does not fit into that rest, a type that is not four ASCII letters or the end of the head chunks (`IDAT`, `IEND`) is "no alpha".
 * Never throws; a file that is no PNG has none.
 */
export async function pngHatAlpha(pfad: string): Promise<boolean> {
  const kopf = await pngKopfMitFarbtyp(pfad);
  if (!kopf) return false;
  if (kopf.farbtyp === 4 || kopf.farbtyp === 6) return true;
  let fh;
  try {
    fh = await open(pfad, 'r');
    let pos = 8 + 12 + 13; // signature, then the IHDR chunk (length, type, 13 bytes of data, CRC)
    const kopfBuf = Buffer.alloc(8);
    for (let i = 0; i < PNG_MAX_CHUNKS; i++) {
      if (pos + 8 > PNG_SUCHE_BYTES) return false;
      const { bytesRead } = await fh.read(kopfBuf, 0, 8, pos);
      if (bytesRead < 8) return false;
      const laenge = kopfBuf.readUInt32BE(0);
      const typ = kopfBuf.toString('latin1', 4, 8);
      if (!/^[A-Za-z]{4}$/.test(typ)) return false;
      if (typ === 'tRNS') return true;
      if (typ === 'IDAT' || typ === 'IEND') return false;
      // the length must fit into the rest up to 1 MiB (K15)
      if (laenge > PNG_SUCHE_BYTES - (pos + 8)) return false;
      pos += 12 + laenge;
    }
    return false;
  } catch {
    return false;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export interface Kennzahlen {
  datum?: string;
  geraet?: string;
  strecke_m?: number;
  fahrzeit_s?: number;
  crashes?: number;
  sha?: string;
  tempo_skala?: { min: number; max: number; einheit: string };
}
export const KENNZAHL_FELDER = ['datum', 'geraet', 'strecke_m', 'fahrzeit_s', 'crashes', 'sha', 'tempo_skala'] as const;

const DATUM_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;
// eslint-disable-next-line no-control-regex
const STEUER_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const kurzerText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !STEUER_RE.test(v);
const zahl0 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * The fixed fields of `Lxx_<ebene>.json` (the world team's schema): a missing field is simply not there; a present but invalid one is
 * never dropped quietly, its NAME (no value) goes into `ungueltig`. Unknown fields are discarded. Not an object: `null`.
 */
export function pruefeKennzahlen(raw: unknown): { kennzahlen: Kennzahlen; ungueltig: string[] } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const k: Kennzahlen = {};
  const ungueltig: string[] = [];
  for (const f of KENNZAHL_FELDER) {
    if (!Object.hasOwn(r, f) || r[f] === undefined) continue;
    const v = r[f];
    let ok = false;
    if (f === 'datum') ok = typeof v === 'string' && DATUM_RE.test(v) && Number.isFinite(Date.parse(v));
    else if (f === 'geraet') ok = kurzerText(v, 40);
    else if (f === 'strecke_m' || f === 'fahrzeit_s') ok = zahl0(v);
    else if (f === 'crashes') ok = zahl0(v) && Number.isInteger(v);
    else if (f === 'sha') ok = typeof v === 'string' && /^[0-9a-fA-F]{7,40}$/.test(v);
    else {
      const t = v as { min?: unknown; max?: unknown; einheit?: unknown } | null;
      ok =
        !!t &&
        typeof t === 'object' &&
        !Array.isArray(t) &&
        typeof t.min === 'number' &&
        typeof t.max === 'number' &&
        Number.isFinite(t.min) &&
        Number.isFinite(t.max) &&
        t.max >= t.min &&
        kurzerText(t.einheit, 10);
      if (ok) {
        k.tempo_skala = { min: t!.min as number, max: t!.max as number, einheit: t!.einheit as string };
        continue;
      }
    }
    if (ok) (k as Record<string, unknown>)[f] = v;
    else ungueltig.push(f);
  }
  return { kennzahlen: k, ungueltig };
}
