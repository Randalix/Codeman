/**
 * @fileoverview Comments and change requests on a milestone (level page, L1b; downstream, Randalix fork).
 *
 * Three more kinds of line in the milestone's append-only file `<key>.jsonl` (board-ms-info.ts keeps
 * the profile lines; its reader ignores every `art` it does not know, so an older build leaves these
 * lines lying there without effect):
 *
 *   `kommentar`          Joe's comment or change request on the map or a picture, or a lead's hint (blue "i" pin).
 *   `kommentar-status`   `gesehen` | `erledigt` | `zurueckgezogen` about one comment (`ref`). The newest valid one
 *                        counts, `zurueckgezogen` is final.
 *   `kommentar-gemeldet` who was told about a comment (session ids, never recomputed: the lead may change).
 *
 * Nothing is rewritten. Everything here is pure or reads/appends this one file; the rules of who may
 * write what live in the routes (board-punkt-kommentar-routes.ts).
 */

import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BoardInputError, UUID_RE, textProblem, type BoardAuthor, type BoardTeil } from './board-store.js';
import { MS_FELD_KEY_RE, type MsInfoEntry } from './board-ms-info.js';
import { HID_RE, type KonzeptGueltig } from './board-ms-konzept.js';

export const KOMMENTAR_TYPEN = ['kommentar', 'aenderung', 'hinweis'] as const;
export type KommentarTyp = (typeof KOMMENTAR_TYPEN)[number];
/** The kinds of anchor, in ONE place (L2-5); each kind has its own check function (`ANKER_PRUEFER`). */
export const ANKER_TEILE = ['karte', 'bild', 'konzept', 'merkmal', 'querschnitt', 'punkt'] as const;
export type AnkerTeil = (typeof ANKER_TEILE)[number];
/** The kinds a point may carry: a level page keeps its three (until G1), a page built from blocks the two its blocks bear. */
export type KommentarPunktArt = 'level' | 'baukasten';
/** Every status a line may carry. */
export const KOMMENTAR_STATUS = ['gesehen', 'erledigt', 'zurueckgezogen'] as const;
export type KommentarStatus = (typeof KOMMENTAR_STATUS)[number];
/** The only two a lead, the GF or a coordinator may set (the CLI never sets `zurueckgezogen`: that is Joe's undo). */
export const STATUS_DURCH_LEITUNG = ['gesehen', 'erledigt'] as const;

/** The only refs a concept comment may carry (C2): the hid is 8 hex characters. */
export const KONZEPT_REF_RE = /^(spieltyp|kapitel|interessant-[0-9a-f]{8})$/;
const REF_TEXT_MAX = 200;

export const MAX_KOMMENTAR_CHARS = 500;
export const MAX_KOMMENTAR_ZEILEN = 1000;
export const MAX_KOMMENTARE_GELESEN = 200;
/** Joe may take a comment back until somebody reacted, but at most this long. */
export const RUECKGAENGIG_MS = 24 * 3_600_000;

export interface KommentarAnker {
  teil: AnkerTeil;
  /** Metres on the route (whole metres), for `karte`; for `bild` the part's own. */
  m?: number;
  m_bis?: number;
  /** A spot beside the route (world x, z), for `karte`. */
  xz?: [number, number];
  /** The copy id of the picture (`bild`). */
  bild?: string;
  /** `querschnitt`: where across the road, 0 (left edge) to 1 (right edge); absent = the drawing as a whole. */
  x?: number;
  /**
   * `konzept`: the part of the level concept: `spieltyp`, `kapitel` or `interessant-<hid>` (the hid, never the letter).
   * `merkmal`: the field key of the area's profile (checked against the area's fields).
   */
  ref?: string;
  /**
   * The text as it was when the comment was made (the server's, cut to 200): a concept part's text, a field's label,
   * on a page built from blocks a picture's name. Shown when the part is gone.
   */
  refText?: string;
  /** With a drawing: the original picture's copy as the server found it (Z2), so the wish keeps its picture. */
  bildRef?: KommentarAnsicht;
}

export interface MsKommentarZeile {
  v: 1;
  art: 'kommentar';
  id: string;
  at: string;
  projekt: string;
  key: string;
  text: string;
  typ: KommentarTyp;
  anker: KommentarAnker;
  autor: BoardAuthor;
  joe: boolean;
  quelle: 'board-klick' | 'session';
  /** The rendered view of a drawing (a copy under `<key>.files/`); the vector is the truth (Teil Z). */
  ansicht?: KommentarAnsicht;
  zeichnung?: Zeichnung;
}

/** The copy of a rendered drawing: id, type and size as the upload stored them. */
export interface KommentarAnsicht {
  id: string;
  mime: string;
  size: number;
}

/** A drawing as a vector, normalised to the picture's natural size: strokes of flat [x0, y0, x1, y1, …]. */
export interface Zeichnung {
  v: 1;
  striche: number[][];
}

export const ZEICHNUNG_MAX_STRICHE = 30;
export const ZEICHNUNG_MAX_PUNKTE_STRICH = 600;
export const ZEICHNUNG_MAX_PUNKTE = 5000;
export const ANSICHT_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const;

export interface MsKommentarStatusZeile {
  v: 1;
  art: 'kommentar-status';
  id: string;
  at: string;
  projekt: string;
  key: string;
  ref: string;
  status: KommentarStatus;
  text?: string;
  autor: BoardAuthor;
  joe: boolean;
}

export interface MsKommentarGemeldetZeile {
  v: 1;
  art: 'kommentar-gemeldet';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  ref: string;
  an: string[];
  /** Why the GF got it instead of the lead (or nothing). */
  grund?: string;
}

/** A comment with its current state, as the page and the CLI read it. */
export interface MsKommentar extends MsKommentarZeile {
  status: 'offen' | KommentarStatus;
  statusAt?: string;
  /** The answer sentence of the newest status that had one. */
  antwort?: string;
  antwortVon?: string;
  gemeldetAn?: string[];
  /** For a drawing: strokes and area in percent, computed from the vector (P1). */
  zeichnungInfo?: { striche: number; x: [number, number]; y: [number, number] };
  /** Until when Joe may still take it back (null: not any more). */
  rueckgaengigBis: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function ansichtOf(raw: unknown): KommentarAnsicht | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !UUID_RE.test(raw.id)) return null;
  if (typeof raw.mime !== 'string' || !raw.mime.length || raw.mime.length > 40) return null;
  if (typeof raw.size !== 'number' || !Number.isInteger(raw.size) || raw.size < 0) return null;
  return { id: raw.id, mime: raw.mime, size: raw.size };
}

/**
 * A drawing as the server accepts it: strokes of flat [x0, y0, x1, y1, …] in 0…1 of the picture's natural size.
 * At most 30 strokes, 600 points a stroke, 5000 points in all, each stroke at least 2 points; a value outside
 * 0…1, a non-finite number or an odd count is refused, nothing is clipped. Values are rounded to 3 decimals.
 */
export function pruefeZeichnung(raw: unknown): { zeichnung: Zeichnung } | { fehler: string } {
  if (!isObj(raw) || raw.v !== 1 || !Array.isArray(raw.striche))
    return { fehler: 'zeichnung: {v:1, striche:[[x0,y0,x1,y1,…], …]}' };
  if (!raw.striche.length) return { fehler: 'zeichnung: ohne Strich gibt es keine Zeichnung' };
  if (raw.striche.length > ZEICHNUNG_MAX_STRICHE)
    return { fehler: `zeichnung: höchstens ${ZEICHNUNG_MAX_STRICHE} Striche` };
  let punkte = 0;
  const striche: number[][] = [];
  for (const [i, s] of raw.striche.entries()) {
    if (!Array.isArray(s) || s.length % 2 !== 0)
      return { fehler: `zeichnung: Strich ${i + 1} hat keine gerade Zahl von Werten` };
    if (s.length < 4) return { fehler: `zeichnung: Strich ${i + 1} braucht mindestens 2 Punkte` };
    if (s.length / 2 > ZEICHNUNG_MAX_PUNKTE_STRICH)
      return { fehler: `zeichnung: Strich ${i + 1} hat mehr als ${ZEICHNUNG_MAX_PUNKTE_STRICH} Punkte` };
    punkte += s.length / 2;
    if (punkte > ZEICHNUNG_MAX_PUNKTE) return { fehler: `zeichnung: höchstens ${ZEICHNUNG_MAX_PUNKTE} Punkte` };
    const out: number[] = [];
    for (const v of s) {
      if (!fin(v) || v < 0 || v > 1) return { fehler: `zeichnung: Strich ${i + 1}: Werte sind Zahlen von 0 bis 1` };
      out.push(Math.round(v * 1000) / 1000);
    }
    striche.push(out);
  }
  return { zeichnung: { v: 1, striche } };
}

/** What a reader needs to place a drawing without seeing it: the number of strokes and the area in percent. */
export function zeichnungInfo(z: Zeichnung): { striche: number; x: [number, number]; y: [number, number] } {
  let x0 = 1;
  let x1 = 0;
  let y0 = 1;
  let y1 = 0;
  for (const s of z.striche)
    for (let i = 0; i < s.length; i += 2) {
      x0 = Math.min(x0, s[i]);
      x1 = Math.max(x1, s[i]);
      y0 = Math.min(y0, s[i + 1]);
      y1 = Math.max(y1, s[i + 1]);
    }
  const p = (v: number) => Math.round(v * 100);
  return { striche: z.striche.length, x: [p(x0), p(x1)], y: [p(y0), p(y1)] };
}

/** "2 Striche, Bereich x 40–62 %, y 10–35 %". */
export function zeichnungText(z: Zeichnung): string {
  const i = zeichnungInfo(z);
  return `${i.striche} ${i.striche === 1 ? 'Strich' : 'Striche'}, Bereich x ${i.x[0]}–${i.x[1]} %, y ${i.y[0]}–${i.y[1]} %`;
}

function autorOf(raw: unknown): BoardAuthor | null {
  if (!isObj(raw) || typeof raw.session !== 'string' || typeof raw.name !== 'string') return null;
  return { session: raw.session.slice(0, 80), name: raw.name.slice(0, 120) };
}

function ankerOf(raw: unknown): KommentarAnker | null {
  if (!isObj(raw) || !(ANKER_TEILE as readonly unknown[]).includes(raw.teil)) return null;
  const a: KommentarAnker = { teil: raw.teil as KommentarAnker['teil'] };
  if (raw.m !== undefined) {
    if (!fin(raw.m)) return null;
    a.m = raw.m;
  }
  if (raw.m_bis !== undefined) {
    if (!fin(raw.m_bis)) return null;
    a.m_bis = raw.m_bis;
  }
  if (raw.xz !== undefined) {
    if (!Array.isArray(raw.xz) || raw.xz.length !== 2 || !fin(raw.xz[0]) || !fin(raw.xz[1])) return null;
    a.xz = [raw.xz[0], raw.xz[1]];
  }
  if (raw.bild !== undefined) {
    if (typeof raw.bild !== 'string' || !UUID_RE.test(raw.bild)) return null;
    a.bild = raw.bild;
  }
  if (raw.x !== undefined) {
    if (!fin(raw.x) || raw.x < 0 || raw.x > 1) return null;
    a.x = raw.x;
  }
  if (raw.ref !== undefined) {
    if (typeof raw.ref !== 'string' || !(raw.teil === 'merkmal' ? MS_FELD_KEY_RE : KONZEPT_REF_RE).test(raw.ref))
      return null;
    a.ref = raw.ref;
  }
  if (raw.refText !== undefined) {
    if (typeof raw.refText !== 'string' || raw.refText.length > 200) return null;
    a.refText = raw.refText;
  }
  if (raw.bildRef !== undefined) {
    const r = ansichtOf(raw.bildRef);
    if (!r) return null;
    a.bildRef = r;
  }
  return a;
}

/** One stored line of any of the three kinds, or null (anything else belongs to the other readers). */
export function parseKommentarZeile(
  line: string,
  projekt: string,
  key: string
): MsKommentarZeile | MsKommentarStatusZeile | MsKommentarGemeldetZeile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.v !== 1 || raw.projekt !== projekt || raw.key !== key) return null;
  if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id)) return null;
  if (raw.art === 'kommentar') {
    const autor = autorOf(raw.autor);
    const anker = ankerOf(raw.anker);
    if (!autor || !anker || typeof raw.at !== 'string' || typeof raw.joe !== 'boolean') return null;
    if (!(KOMMENTAR_TYPEN as readonly unknown[]).includes(raw.typ)) return null;
    if (textProblem(raw.text, MAX_KOMMENTAR_CHARS, 'text')) return null;
    const z: MsKommentarZeile = {
      v: 1,
      art: 'kommentar',
      id: raw.id,
      at: raw.at,
      projekt,
      key,
      text: raw.text as string,
      typ: raw.typ as KommentarTyp,
      anker,
      autor,
      joe: raw.joe,
      quelle: raw.quelle === 'session' ? 'session' : 'board-klick',
    };
    if (raw.ansicht !== undefined) {
      const a = ansichtOf(raw.ansicht);
      if (a) z.ansicht = a;
    }
    if (raw.zeichnung !== undefined) {
      const zz = pruefeZeichnung(raw.zeichnung);
      if ('zeichnung' in zz) z.zeichnung = zz.zeichnung;
    }
    return z;
  }
  if (raw.art === 'kommentar-status') {
    const autor = autorOf(raw.autor);
    if (!autor || typeof raw.at !== 'string' || typeof raw.ref !== 'string' || !UUID_RE.test(raw.ref)) return null;
    if (!(KOMMENTAR_STATUS as readonly unknown[]).includes(raw.status)) return null;
    const z: MsKommentarStatusZeile = {
      v: 1,
      art: 'kommentar-status',
      id: raw.id,
      at: raw.at,
      projekt,
      key,
      ref: raw.ref,
      status: raw.status as KommentarStatus,
      autor,
      joe: raw.joe === true,
    };
    if (typeof raw.text === 'string' && raw.text.trim()) z.text = raw.text.slice(0, MAX_KOMMENTAR_CHARS);
    return z;
  }
  if (raw.art === 'kommentar-gemeldet') {
    if (typeof raw.ts !== 'string' || typeof raw.ref !== 'string' || !UUID_RE.test(raw.ref)) return null;
    if (!Array.isArray(raw.an) || raw.an.length > 8 || !raw.an.every((x) => typeof x === 'string' && x.length <= 80))
      return null;
    const z: MsKommentarGemeldetZeile = {
      v: 1,
      art: 'kommentar-gemeldet',
      id: raw.id,
      ts: raw.ts,
      projekt,
      key,
      ref: raw.ref,
      an: raw.an as string[],
    };
    if (typeof raw.grund === 'string') z.grund = raw.grund.slice(0, 200);
    return z;
  }
  return null;
}

/**
 * The comments with their state from the lines of one file (oldest first). A status line counts when
 * its comment exists in this file; the newest counts, `zurueckgezogen` is final. A status line that
 * says `zurueckgezogen` counts only when Joe wrote it about his own comment.
 */
export function leiteKommentareAb(
  zeilen: readonly (MsKommentarZeile | MsKommentarStatusZeile | MsKommentarGemeldetZeile)[],
  jetzt: number
): MsKommentar[] {
  const kommentare = new Map<string, MsKommentarZeile>();
  for (const z of zeilen) if (z.art === 'kommentar' && !kommentare.has(z.id)) kommentare.set(z.id, z);
  const status = new Map<string, MsKommentarStatusZeile>();
  const antwort = new Map<string, MsKommentarStatusZeile>();
  const gemeldet = new Map<string, string[]>();
  for (const z of zeilen) {
    if (z.art === 'kommentar-gemeldet') {
      if (kommentare.has(z.ref) && !gemeldet.has(z.ref)) gemeldet.set(z.ref, z.an);
      continue;
    }
    if (z.art !== 'kommentar-status') continue;
    const k = kommentare.get(z.ref);
    if (!k) continue;
    if (status.get(z.ref)?.status === 'zurueckgezogen') continue;
    if (z.status === 'zurueckgezogen' && !(z.joe && k.joe)) continue;
    status.set(z.ref, z);
    if (z.text) antwort.set(z.ref, z);
  }
  const out: MsKommentar[] = [];
  for (const k of kommentare.values()) {
    const s = status.get(k.id);
    const a = antwort.get(k.id);
    const an = gemeldet.get(k.id);
    const hat = zeilen.some((z) => z.art === 'kommentar-status' && z.ref === k.id && z.status !== 'zurueckgezogen');
    const frist = Date.parse(k.at) + RUECKGAENGIG_MS;
    out.push({
      ...k,
      status: s ? s.status : 'offen',
      ...(s ? { statusAt: s.at } : {}),
      ...(a ? { antwort: a.text, antwortVon: a.autor.name } : {}),
      ...(an ? { gemeldetAn: an } : {}),
      ...(k.zeichnung ? { zeichnungInfo: zeichnungInfo(k.zeichnung) } : {}),
      rueckgaengigBis:
        k.joe && k.typ !== 'hinweis' && !s && !hat && Number.isFinite(frist) && jetzt <= frist
          ? new Date(frist).toISOString()
          : null,
    });
  }
  return out;
}

interface Slot {
  size: number;
  mtimeMs: number;
  zeilen: (MsKommentarZeile | MsKommentarStatusZeile | MsKommentarGemeldetZeile)[];
}

/** What the anchor check needs to know about the milestone (the route gathers it). */
export interface AnkerKontext {
  /** The route's length in metres from the level map; null: no readable map. */
  laenge: number | null;
  /** Whether some entry of the milestone names this copy id. */
  kopieBekannt: (id: string) => boolean;
  /** Parts of the milestone, newest entry first. */
  teile: readonly BoardTeil[];
  /** The level concept in force (a concept comment is checked against it); null: none written. */
  konzept?: KonzeptGueltig | null;
  /**
   * Whether a picture of this point may carry a place on a map (default true): only when its page has a `karte` block.
   * Without one (a page built from blocks) an `m`, `m_bis` or `xz` on a picture is refused and the part's name is kept.
   */
  bildMitStelle?: boolean;
  /** `merkmal`: the fields a comment may name (the area's, or the union of the page's `merkmale` subsets). */
  merkmale?: readonly { key: string; label: string }[];
}

export type AnkerErgebnis = { anker: KommentarAnker } | { fehler: string; status: 400 | 409 };

function pruefeAnkerKarte(raw: Record<string, unknown>, ctx: AnkerKontext): AnkerErgebnis {
  const hatM = raw.m !== undefined && raw.m !== null;
  const hatXz = raw.xz !== undefined && raw.xz !== null;
  if (!hatM && !hatXz) return { fehler: 'anker: m oder xz fehlt', status: 400 };
  const a: KommentarAnker = { teil: 'karte' };
  if (hatM) {
    if (!fin(raw.m)) return { fehler: 'anker.m: eine endliche Zahl', status: 400 };
    if (ctx.laenge === null) return { fehler: 'keine Levelkarte', status: 409 };
    if (raw.m < 0 || raw.m > ctx.laenge)
      return { fehler: `anker.m: zwischen 0 und ${Math.round(ctx.laenge)} m`, status: 400 };
    a.m = Math.round(raw.m);
  }
  if (hatXz) {
    const xz = raw.xz;
    if (
      !Array.isArray(xz) ||
      xz.length !== 2 ||
      !fin(xz[0]) ||
      !fin(xz[1]) ||
      Math.abs(xz[0]) > 1e6 ||
      Math.abs(xz[1]) > 1e6
    )
      return { fehler: 'anker.xz: zwei endliche Zahlen [x, z]', status: 400 };
    if (ctx.laenge === null) return { fehler: 'keine Levelkarte', status: 409 };
    a.xz = [Math.round(xz[0] * 100) / 100, Math.round(xz[1] * 100) / 100];
  }
  return { anker: a };
}

/**
 * `bild`: a named copy of this point. On a level page its `m`/`m_bis` come from its part; on a block page a picture
 * has no place on a map, so an `m` (or `xz`) is refused (K2) and the part's name is kept for later readers.
 */
function pruefeAnkerBild(raw: Record<string, unknown>, ctx: AnkerKontext): AnkerErgebnis {
  if (typeof raw.bild !== 'string' || !UUID_RE.test(raw.bild))
    return { fehler: 'anker.bild: die Bild-Id', status: 400 };
  const baukasten = ctx.bildMitStelle === false;
  if (baukasten && [raw.m, raw.m_bis, raw.xz].some((v) => v !== undefined && v !== null))
    return { fehler: 'anker: ein Bild auf dieser Seite hat keine Stelle (kein m, kein xz)', status: 400 };
  if (!ctx.kopieBekannt(raw.bild)) return { fehler: 'anker.bild: kein Bild dieses Punkts', status: 400 };
  const a: KommentarAnker = { teil: 'bild', bild: raw.bild };
  const teil = ctx.teile.find((t) => t.bild === raw.bild);
  if (baukasten) {
    if (teil?.name) a.refText = kuerzen(teil.name);
  } else if (teil && teil.m !== undefined) {
    a.m = teil.m;
    if (teil.m_bis !== undefined) a.m_bis = teil.m_bis;
  }
  return { anker: a };
}

/**
 * `merkmal` (G0b, B3): `ref` is a field key of the area that the page's `merkmale` blocks may name. Nothing else
 * belongs to it: no `m`, no `xz`, no picture. The field's label is kept as text for later readers.
 */
function pruefeAnkerMerkmal(raw: Record<string, unknown>, ctx: AnkerKontext): AnkerErgebnis {
  if (typeof raw.ref !== 'string' || !MS_FELD_KEY_RE.test(raw.ref))
    return { fehler: 'anker.ref: der Schlüssel eines Merkmals dieses Bereichs', status: 400 };
  if ([raw.m, raw.m_bis, raw.xz, raw.bild].some((v) => v !== undefined && v !== null))
    return { fehler: 'anker: ein Merkmal hat keine Stelle und kein Bild', status: 400 };
  const f = (ctx.merkmale ?? []).find((x) => x.key === raw.ref);
  if (!f) return { fehler: `anker.ref: ${raw.ref} ist kein Merkmal, das diese Seite zeigt`, status: 400 };
  return { anker: { teil: 'merkmal', ref: f.key, refText: kuerzen(f.label) } };
}

/**
 * `querschnitt` (G2c): a comment on the cross-section drawing of a road type; the page must have a `zeichnung` block (the
 * route asks `seiteDes` before this). Nothing but an optional `x` (0 = left edge … 1 = right edge, rounded to 3 decimals)
 * belongs to it: no `ref`, no `m`, no `xz`, no picture.
 */
function pruefeAnkerQuerschnitt(raw: Record<string, unknown>): AnkerErgebnis {
  if ([raw.ref, raw.m, raw.m_bis, raw.xz, raw.bild].some((v) => v !== undefined && v !== null))
    return { fehler: 'anker: ein Querschnitt hat nur x (0 bis 1)', status: 400 };
  const a: KommentarAnker = { teil: 'querschnitt' };
  if (raw.x !== undefined && raw.x !== null) {
    if (!fin(raw.x) || raw.x < 0 || raw.x > 1) return { fehler: 'anker.x: eine Zahl von 0 bis 1', status: 400 };
    a.x = Math.round(raw.x * 1000) / 1000;
  }
  return { anker: a };
}

/**
 * `punkt` (C-2, W4): a comment on the WHOLE point, without a place, a picture or a field: no `ref`, no `m`, no `xz`, no picture, no
 * `x`. Every page bears it (it is the anchor of a hint without an option and of "Anweisung an das Kapitel"). An older reader does
 * not know the kind and drops the line; the line stays in the file.
 */
function pruefeAnkerPunkt(raw: Record<string, unknown>): AnkerErgebnis {
  if ([raw.ref, raw.m, raw.m_bis, raw.xz, raw.bild, raw.x].some((v) => v !== undefined && v !== null))
    return { fehler: 'anker: ein Kommentar zum ganzen Punkt hat nur teil punkt', status: 400 };
  return { anker: { teil: 'punkt' } };
}

/** One check function per kind of anchor; the list of kinds is `ANKER_TEILE` (a new kind: one line there, one here). */
const ANKER_PRUEFER: Record<AnkerTeil, (raw: Record<string, unknown>, ctx: AnkerKontext) => AnkerErgebnis> = {
  karte: pruefeAnkerKarte,
  bild: pruefeAnkerBild,
  konzept: (raw, ctx) => pruefeKonzeptAnker(raw, ctx.konzept ?? null),
  merkmal: pruefeAnkerMerkmal,
  querschnitt: pruefeAnkerQuerschnitt,
  punkt: pruefeAnkerPunkt,
};

/**
 * The anchor as the server accepts it (W3). The browser only proposes: `m` is checked against the map and
 * rounded to whole metres, a picture's `m`/`m_bis` come from its part, unknown fields are dropped.
 */
export function pruefeAnker(raw: unknown, ctx: AnkerKontext): AnkerErgebnis {
  if (!isObj(raw)) return { fehler: 'anker: ein Objekt {teil, …}', status: 400 };
  if (!(ANKER_TEILE as readonly unknown[]).includes(raw.teil))
    return { fehler: `anker.teil: ${ANKER_TEILE.join(' oder ')}`, status: 400 };
  return ANKER_PRUEFER[raw.teil as AnkerTeil](raw, ctx);
}

const kuerzen = (t: string): string => (t.length > REF_TEXT_MAX ? `${t.slice(0, REF_TEXT_MAX - 1)}…` : t);

/** "Kapitel 2 · Stadtrand" (without a number "Kapitel · Stadtrand"). */
export function kapitelText(k: { nr?: number; name: string }): string {
  return `Kapitel${Number.isFinite(k.nr) ? ` ${k.nr}` : ''} · ${k.name}`;
}

/**
 * A concept comment (C1, C2): `ref` strictly `spieltyp`, `kapitel` or `interessant-<hid>`; the part must exist in the
 * version in force (an emptied part or an unknown hid is 400). The server takes the part's text (`refText`) and, for a
 * highlight with a metre, `m` from the concept, never from the browser. The letter A to F is only a display.
 */
function pruefeKonzeptAnker(raw: Record<string, unknown>, k: KonzeptGueltig | null): AnkerErgebnis {
  if (typeof raw.ref !== 'string' || !KONZEPT_REF_RE.test(raw.ref))
    return { fehler: 'anker.ref: spieltyp, kapitel oder interessant-<hid>', status: 400 };
  if (!k) return { fehler: 'anker.ref: für diesen Punkt ist kein Level-Konzept geschrieben', status: 400 };
  if (raw.ref === 'spieltyp') {
    if (!k.spieltyp) return { fehler: 'anker.ref: der Spieltyp ist leer', status: 400 };
    return { anker: { teil: 'konzept', ref: 'spieltyp', refText: kuerzen(k.spieltyp) } };
  }
  if (raw.ref === 'kapitel') {
    if (!k.kapitel?.name) return { fehler: 'anker.ref: das Kapitel ist leer', status: 400 };
    return { anker: { teil: 'konzept', ref: 'kapitel', refText: kuerzen(kapitelText(k.kapitel)) } };
  }
  const hid = raw.ref.slice('interessant-'.length);
  if (!HID_RE.test(hid)) return { fehler: 'anker.ref: interessant-<8 hex>', status: 400 };
  const h = k.interessant.find((x) => x.hid === hid);
  if (!h) return { fehler: `anker.ref: den Höhepunkt ${hid} gibt es in der gültigen Fassung nicht`, status: 400 };
  return {
    anker: {
      teil: 'konzept',
      ref: raw.ref,
      refText: kuerzen(h.text),
      ...(Number.isFinite(h.m) ? { m: Math.round(h.m as number) } : {}),
    },
  };
}

export class MsKommentarStore {
  private readonly cache = new Map<string, Slot>();

  constructor(
    /** Where a milestone's file lies (MsInfoStore.dateiPfad, which also checks the keys). */
    private readonly pfad: (projekt: string, key: string) => string,
    private readonly now: () => Date = () => new Date()
  ) {}

  private slot(projekt: string, key: string): Slot {
    const file = this.pfad(projekt, key);
    const ck = `${projekt}/${key}`;
    let st: { size: number; mtimeMs: number };
    try {
      st = statSync(file);
    } catch {
      this.cache.delete(ck);
      return { size: 0, mtimeMs: 0, zeilen: [] };
    }
    const hit = this.cache.get(ck);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;
    const slot: Slot = { size: st.size, mtimeMs: st.mtimeMs, zeilen: [] };
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const z = parseKommentarZeile(line, projekt, key);
      if (z) slot.zeilen.push(z);
    }
    this.cache.set(ck, slot);
    return slot;
  }

  /** All comments with their state, oldest first. */
  alle(projekt: string, key: string): MsKommentar[] {
    return leiteKommentareAb(this.slot(projekt, key).zeilen, this.now().getTime());
  }

  /** The last `MAX_KOMMENTARE_GELESEN` for the page. */
  fuerSeite(projekt: string, key: string): MsKommentar[] {
    return this.alle(projekt, key).slice(-MAX_KOMMENTARE_GELESEN);
  }

  /** One comment by its full id. */
  finde(projekt: string, key: string, id: string): MsKommentar | null {
    return this.alle(projekt, key).find((k) => k.id === id) ?? null;
  }

  /** The comments whose id starts with `praefix` (the caller checks the length). */
  findePraefix(projekt: string, key: string, praefix: string): MsKommentar[] {
    const p = praefix.toLowerCase();
    return this.alle(projekt, key).filter((k) => k.id.startsWith(p));
  }

  private anhaengen(projekt: string, key: string, zeile: object): void {
    if (this.slot(projekt, key).zeilen.length >= MAX_KOMMENTAR_ZEILEN)
      throw new BoardInputError(`milestone has ${MAX_KOMMENTAR_ZEILEN} comment lines already`, 'full');
    const file = this.pfad(projekt, key);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(zeile)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(`${projekt}/${key}`);
  }

  neu(input: {
    projekt: string;
    key: string;
    text: string;
    typ: KommentarTyp;
    anker: KommentarAnker;
    autor: BoardAuthor;
    joe: boolean;
    ansicht?: KommentarAnsicht;
    zeichnung?: Zeichnung;
  }): MsKommentarZeile {
    const why = textProblem(input.text, MAX_KOMMENTAR_CHARS, 'text');
    if (why) throw new BoardInputError(why);
    const z: MsKommentarZeile = {
      v: 1,
      art: 'kommentar',
      id: randomUUID(),
      at: this.now().toISOString(),
      projekt: input.projekt,
      key: input.key,
      text: input.text.trim(),
      typ: input.typ,
      anker: input.anker,
      autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
      joe: input.joe,
      quelle: input.joe ? 'board-klick' : 'session',
    };
    if (input.ansicht) z.ansicht = input.ansicht;
    if (input.zeichnung !== undefined) z.zeichnung = input.zeichnung;
    this.anhaengen(input.projekt, input.key, z);
    return z;
  }

  status(input: {
    projekt: string;
    key: string;
    ref: string;
    status: KommentarStatus;
    text?: string;
    autor: BoardAuthor;
    joe: boolean;
  }): MsKommentarStatusZeile {
    if (input.text !== undefined) {
      const why = textProblem(input.text, MAX_KOMMENTAR_CHARS, 'text');
      if (why) throw new BoardInputError(why);
    }
    const z: MsKommentarStatusZeile = {
      v: 1,
      art: 'kommentar-status',
      id: randomUUID(),
      at: this.now().toISOString(),
      projekt: input.projekt,
      key: input.key,
      ref: input.ref,
      status: input.status,
      ...(input.text !== undefined ? { text: input.text.trim() } : {}),
      autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
      joe: input.joe,
    };
    this.anhaengen(input.projekt, input.key, z);
    return z;
  }

  gemeldet(input: {
    projekt: string;
    key: string;
    ref: string;
    an: string[];
    grund?: string;
  }): MsKommentarGemeldetZeile {
    const z: MsKommentarGemeldetZeile = {
      v: 1,
      art: 'kommentar-gemeldet',
      id: randomUUID(),
      ts: this.now().toISOString(),
      projekt: input.projekt,
      key: input.key,
      ref: input.ref,
      an: input.an.slice(0, 8),
      ...(input.grund ? { grund: input.grund.slice(0, 200) } : {}),
    };
    this.anhaengen(input.projekt, input.key, z);
    return z;
  }

  /**
   * The copies the comments of this milestone name as their view (also those of taken-back ones): they count as
   * referenced, so the sweep never removes them (Z1).
   */
  ansichtIds(projekt: string, key: string): Set<string> {
    const out = new Set<string>();
    for (const z of this.slot(projekt, key).zeilen) if (z.art === 'kommentar' && z.ansicht) out.add(z.ansicht.id);
    return out;
  }

  /** The copy a comment names as its view, for serving; null when none does. */
  ansichtKopie(projekt: string, key: string, id: string): KommentarAnsicht | null {
    for (const z of this.slot(projekt, key).zeilen) if (z.art === 'kommentar' && z.ansicht?.id === id) return z.ansicht;
    return null;
  }

  /** Who was told about a comment (the stored line), or null when nobody was. */
  gemeldetAn(projekt: string, key: string, ref: string): { an: string[]; grund?: string } | null {
    for (const z of this.slot(projekt, key).zeilen)
      if (z.art === 'kommentar-gemeldet' && z.ref === ref) return { an: z.an, ...(z.grund ? { grund: z.grund } : {}) };
    return null;
  }

  /**
   * Whether Joe may take this comment back now, and why not. Pure on the stored state, so the route
   * can check and write in one go with no await between the two.
   */
  rueckgaengigErlaubt(k: MsKommentar | null): { ok: true } | { ok: false; code: 403 | 404 | 409; grund: string } {
    if (!k) return { ok: false, code: 404, grund: 'kein solcher Kommentar' };
    if (!k.joe || k.typ === 'hinweis') return { ok: false, code: 403, grund: 'nur Joes eigene Kommentare' };
    if (k.status === 'zurueckgezogen') return { ok: false, code: 409, grund: 'schon zurückgezogen' };
    if (k.status !== 'offen') return { ok: false, code: 409, grund: 'schon bearbeitet, bitte neu schreiben' };
    if (!k.rueckgaengigBis) return { ok: false, code: 409, grund: 'älter als 24 Stunden, bitte neu schreiben' };
    return { ok: true };
  }
}

/** The parts of a milestone's entries, newest entry first (an anchor takes `m` from the newest part of its picture). */
export function teileNeuesteZuerst(entries: readonly MsInfoEntry[]): BoardTeil[] {
  return [...entries].reverse().flatMap((e) => e.teile ?? []);
}

/**
 * The number a picture carries on the page: among the current set's pictures that have a place (`m`), sorted by
 * metre, 1-based; null for a picture without one.
 */
export function bildNummer(entries: readonly MsInfoEntry[], bild: string): number | null {
  const satz = [...entries].reverse().find((e) => e.refs.length);
  const teile = (satz?.teile ?? []).filter((t) => t.bild && t.m !== undefined);
  const sortiert = [...teile].sort((a, b) => (a.m as number) - (b.m as number));
  const i = sortiert.findIndex((t) => t.bild === bild);
  return i < 0 ? null : i + 1;
}

/**
 * Where a comment points, in words ("Karte m 412", "Bild 3 (m 640)", "Konzept, Höhepunkt C „Sperre mit Ausweg“").
 * `konzept`: the version in force, for the letter of a highlight; a highlight no longer in it reads "(ältere Fassung)"
 * with the text stored at the time.
 */
export function ankerText(a: KommentarAnker, nr: number | null, konzept?: KonzeptGueltig | null): string {
  if (a.teil === 'karte') return a.m !== undefined ? `Karte m ${a.m}` : 'Karte neben der Strecke';
  if (a.teil === 'punkt') return 'zum ganzen Punkt';
  if (a.teil === 'merkmal') return `Merkmal „${a.refText ?? a.ref ?? ''}“`;
  if (a.teil === 'querschnitt')
    return a.x !== undefined ? `Querschnitt (${Math.round(a.x * 100)} % von links)` : 'Querschnitt';
  if (a.teil === 'konzept') {
    if (a.ref === 'spieltyp') return 'Konzept, Spieltyp';
    if (a.ref === 'kapitel') return 'Konzept, Kapitel';
    const hid = (a.ref ?? '').replace(/^interessant-/, '');
    const i = konzept ? konzept.interessant.findIndex((x) => x.hid === hid) : -1;
    const text = a.refText ? ` „${a.refText}“` : '';
    if (i >= 0) return `Konzept, Höhepunkt ${'ABCDEF'[i] ?? i + 1}${text}`;
    return `Konzept, Höhepunkt${text}${konzept ? ' (ältere Fassung)' : ''}`;
  }
  const stelle = a.m !== undefined ? `m ${a.m}${a.m_bis !== undefined ? `-${a.m_bis}` : ''}` : null;
  if (stelle) return nr ? `Bild ${nr} (${stelle})` : `Bild (${stelle})`;
  // On a block page a picture has no place: its name says which one.
  if (a.refText) return `Bild „${a.refText}“`;
  return 'Bild (ohne Stelle)';
}
