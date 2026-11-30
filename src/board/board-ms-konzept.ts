/**
 * @fileoverview The level concept ("Level-Konzept") of a level point (downstream, Randalix fork; levelseite-plan.md §4.5,
 * Auftrag L3). A line `art:'konzept'` in `meilensteine/<key>.jsonl`, append-only, beside the profile lines that
 * board-ms-info.ts reads (that reader still drops every `art` but its own, so older code leaves these lines lying).
 *
 * A line carries up to three parts: `spieltyp` (play type), `kapitel` (chapter) and `interessant` (up to six highlights,
 * each with a stable short id `hid`, an optional metre `m` and an optional copy id `bild`). Per part the newest line that
 * NAMES the part counts (N1); what a line does not name comes from the version in force. A part is emptied by naming it
 * empty: `spieltyp: ''`, `kapitel: null`, `interessant: []`. Older lines stay readable for the history.
 *
 * Highlights keep their `hid` while their text stays (N4: same text = same hid within the point), so comments can point at
 * it; a new text gets a new hid. The same text twice in one list is refused (it would give the same hid).
 */

import { randomBytes } from 'node:crypto';
import { type BoardAuthor, UUID_RE, textProblem } from './board-store.js';
import {
  LEVEL_KEY_RE,
  MAX_JSON_BYTES,
  MAX_TRANSFORM_BYTES,
  leseBegrenzt,
  levelkartenRoot,
  oeffneKartendatei,
  pruefeLevelkarte,
} from './board-levelkarte.js';

export const KONZEPT_SPIELTYP_MAX = 40;
export const KONZEPT_KAPITEL_NAME_MAX = 80;
export const KONZEPT_KAPITEL_DETAILS_MAX = 1000;
export const KONZEPT_KAPITEL_NR_MAX = 99;
export const KONZEPT_INTERESSANT_MAX = 6;
export const KONZEPT_TEXT_MAX = 200;
/** The metre limit when the level's route length is unknown (no map, map unreadable). */
export const KONZEPT_M_ERSATZ = 100_000;
export const HID_RE = /^[0-9a-f]{8}$/;

export interface Hoehepunkt {
  hid: string;
  text: string;
  m?: number;
  /** A copy id of this point (K4). */
  bild?: string;
}

export interface Kapitel {
  nr?: number;
  name: string;
  details: string;
}

export interface MsKonzeptEntry {
  v: 1;
  art: 'konzept';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  /** Present = this line names the part; '' clears it. */
  spieltyp?: string;
  /** Present = named; null clears it. */
  kapitel?: Kapitel | null;
  /** Present = named (replaces the whole list); [] clears it. */
  interessant?: Hoehepunkt[];
  /** Technical words the check found and the agent sent anyway (--trotzdem). */
  uebersteuert?: string[];
  autor: BoardAuthor;
}

/** The version in force: per part the newest naming line's value. */
export interface KonzeptGueltig {
  spieltyp: string | null;
  kapitel: Kapitel | null;
  interessant: Hoehepunkt[];
  /** The newest line's time and author (when the version was last touched). */
  at: string;
  autor: string;
}

/** Which parts a line names, in the order the history shows them. */
export function konzeptTeile(e: MsKonzeptEntry): ('spieltyp' | 'kapitel' | 'interessant')[] {
  const out: ('spieltyp' | 'kapitel' | 'interessant')[] = [];
  if (e.spieltyp !== undefined) out.push('spieltyp');
  if (e.kapitel !== undefined) out.push('kapitel');
  if (e.interessant !== undefined) out.push('interessant');
  return out;
}

/** The version in force from the lines, oldest first (N1); null when there is no line. */
export function geltendesKonzept(entries: readonly MsKonzeptEntry[]): KonzeptGueltig | null {
  if (!entries.length) return null;
  let spieltyp: string | null = null;
  let kapitel: Kapitel | null = null;
  let interessant: Hoehepunkt[] = [];
  for (const e of entries) {
    if (e.spieltyp !== undefined) spieltyp = e.spieltyp || null;
    if (e.kapitel !== undefined) kapitel = e.kapitel;
    if (e.interessant !== undefined) interessant = e.interessant;
  }
  const last = entries[entries.length - 1];
  return { spieltyp, kapitel, interessant, at: last.ts, autor: last.autor.name };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function einzeilig(v: unknown, max: number, was: string): { text: string } | { error: string } {
  if (typeof v !== 'string') return { error: `${was} must be a string` };
  const t = v.trim();
  // Empty is allowed here (it empties a part); a caller that needs a text checks for it.
  if (!t) return { text: '' };
  const why = textProblem(t, max, was);
  if (why) return { error: why };
  if (/[\n\t]/.test(t)) return { error: `${was} must be one line` };
  return { text: t };
}

/** A metre as the board keeps it: finite, 0…max, one decimal. */
function meter(v: unknown, max: number, was: string): { m: number } | { error: string } {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max)
    return { error: `${was}: m is a number from 0 to ${max}` };
  return { m: Math.round(v * 10) / 10 };
}

export function normalizeKapitel(raw: unknown): { kapitel: Kapitel | null } | { error: string } {
  if (raw === null || raw === '') return { kapitel: null };
  if (!isObj(raw)) return { error: 'kapitel: {nr?, name, details}' };
  const k: Kapitel = { name: '', details: '' };
  if (raw.nr !== undefined && raw.nr !== null && raw.nr !== '') {
    if (typeof raw.nr !== 'number' || !Number.isInteger(raw.nr) || raw.nr < 0 || raw.nr > KONZEPT_KAPITEL_NR_MAX)
      return { error: `kapitel.nr: eine ganze Zahl von 0 bis ${KONZEPT_KAPITEL_NR_MAX}` };
    k.nr = raw.nr;
  }
  const name = einzeilig(raw.name, KONZEPT_KAPITEL_NAME_MAX, 'kapitel.name');
  if ('error' in name) return name;
  if (!name.text) return { error: 'kapitel.name fehlt' };
  k.name = name.text;
  if (raw.details !== undefined && raw.details !== null) {
    if (typeof raw.details !== 'string') return { error: 'kapitel.details must be a string' };
    const t = raw.details.trim();
    const why = t ? textProblem(t, KONZEPT_KAPITEL_DETAILS_MAX, 'kapitel.details') : null;
    if (why) return { error: why };
    k.details = t;
  }
  return { kapitel: k };
}

export interface KonzeptEingabe {
  spieltyp?: unknown;
  kapitel?: unknown;
  interessant?: unknown;
}

export interface KonzeptRahmen {
  /** The largest metre a highlight may name (the route length, else KONZEPT_M_ERSATZ). */
  maxM: number;
  /** Is this a copy of the point (K4)? */
  kopie: (id: string) => boolean;
  /** The version in force: highlights that keep their text keep their hid. */
  vorher: readonly Hoehepunkt[];
  neueHid?: () => string;
}

/** The parts of an input, checked; highlights get their hid (kept for the same text, else new). */
export function normalizeKonzept(
  raw: KonzeptEingabe,
  r: KonzeptRahmen
): { spieltyp?: string; kapitel?: Kapitel | null; interessant?: Hoehepunkt[] } | { error: string } {
  const out: { spieltyp?: string; kapitel?: Kapitel | null; interessant?: Hoehepunkt[] } = {};
  if (raw.spieltyp !== undefined) {
    const s = einzeilig(raw.spieltyp, KONZEPT_SPIELTYP_MAX, 'spieltyp');
    if ('error' in s) return s;
    out.spieltyp = s.text;
  }
  if (raw.kapitel !== undefined) {
    const k = normalizeKapitel(raw.kapitel);
    if ('error' in k) return k;
    out.kapitel = k.kapitel;
  }
  if (raw.interessant !== undefined) {
    if (!Array.isArray(raw.interessant)) return { error: 'interessant: eine Liste' };
    if (raw.interessant.length > KONZEPT_INTERESSANT_MAX)
      return { error: `interessant: höchstens ${KONZEPT_INTERESSANT_MAX}` };
    const neu = r.neueHid ?? (() => randomBytes(4).toString('hex'));
    const frei = new Map(r.vorher.map((h) => [h.text, h.hid]));
    const benutzt = new Set<string>();
    const liste: Hoehepunkt[] = [];
    for (const [i, x] of raw.interessant.entries()) {
      const n = `interessant ${i + 1}`;
      if (!isObj(x)) return { error: `${n}: {text, m?, bild?}` };
      const t = einzeilig(x.text, KONZEPT_TEXT_MAX, `${n} text`);
      if ('error' in t) return t;
      if (!t.text) return { error: `${n}: der Satz fehlt` };
      if (liste.some((h) => h.text === t.text))
        return {
          error: `${n}: derselbe Satz steht schon in der Liste ("${t.text.slice(0, 40)}"), jeder Höhepunkt nur einmal`,
        };
      let hid = frei.get(t.text);
      if (!hid || benutzt.has(hid)) {
        do hid = neu();
        while (benutzt.has(hid) || r.vorher.some((h) => h.hid === hid));
      }
      benutzt.add(hid);
      const h: Hoehepunkt = { hid, text: t.text };
      if (x.m !== undefined && x.m !== null) {
        const m = meter(x.m, r.maxM, n);
        if ('error' in m) return m;
        h.m = m.m;
      }
      if (x.bild !== undefined && x.bild !== null && x.bild !== '') {
        if (typeof x.bild !== 'string' || !UUID_RE.test(x.bild)) return { error: `${n}: bild ist eine Kopie-Id` };
        if (!r.kopie(x.bild)) return { error: `${n}: bild ${x.bild} ist keine Kopie dieses Punkts` };
        h.bild = x.bild;
      }
      liste.push(h);
    }
    out.interessant = liste;
  }
  if (out.spieltyp === undefined && out.kapitel === undefined && out.interessant === undefined)
    return { error: 'nichts zu speichern: --spieltyp, --kapitel oder --interessant angeben' };
  return out;
}

/**
 * A stored line as the store reads it: form only (the metre limit and copies were judged when it was written; a
 * map that changed since must not make an old line vanish). Anything else, and every other kind, is null.
 */
export function parseKonzeptLine(line: string, projekt: string, key: string): MsKonzeptEntry | null {
  if (!line.includes('"art":"konzept"')) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.v !== 1 || raw.art !== 'konzept' || raw.projekt !== projekt || raw.key !== key) return null;
  if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id) || typeof raw.ts !== 'string') return null;
  const a = raw.autor;
  if (!isObj(a) || typeof a.session !== 'string' || typeof a.name !== 'string') return null;
  const e: MsKonzeptEntry = {
    v: 1,
    art: 'konzept',
    id: raw.id,
    ts: raw.ts,
    projekt,
    key,
    autor: { session: a.session, name: a.name },
  };
  if (raw.spieltyp !== undefined) {
    const s = einzeilig(raw.spieltyp, KONZEPT_SPIELTYP_MAX, 'spieltyp');
    if ('error' in s) return null;
    e.spieltyp = s.text;
  }
  if (raw.kapitel !== undefined) {
    const k = normalizeKapitel(raw.kapitel);
    if ('error' in k) return null;
    e.kapitel = k.kapitel;
  }
  if (raw.interessant !== undefined) {
    if (!Array.isArray(raw.interessant) || raw.interessant.length > KONZEPT_INTERESSANT_MAX) return null;
    const liste: Hoehepunkt[] = [];
    for (const x of raw.interessant) {
      if (!isObj(x) || typeof x.hid !== 'string' || !HID_RE.test(x.hid)) return null;
      const t = einzeilig(x.text, KONZEPT_TEXT_MAX, 'text');
      if ('error' in t || !t.text) return null;
      const h: Hoehepunkt = { hid: x.hid, text: t.text };
      if (x.m !== undefined) {
        const m = meter(x.m, KONZEPT_M_ERSATZ, 'm');
        if ('error' in m) return null;
        h.m = m.m;
      }
      if (x.bild !== undefined) {
        if (typeof x.bild !== 'string' || !UUID_RE.test(x.bild)) return null;
        h.bild = x.bild;
      }
      liste.push(h);
    }
    e.interessant = liste;
  }
  if (e.spieltyp === undefined && e.kapitel === undefined && e.interessant === undefined) return null;
  if (Array.isArray(raw.uebersteuert))
    e.uebersteuert = raw.uebersteuert.filter((x): x is string => typeof x === 'string').slice(0, 8);
  return e;
}

export function baueKonzeptZeile(
  input: {
    projekt: string;
    key: string;
    teile: { spieltyp?: string; kapitel?: Kapitel | null; interessant?: Hoehepunkt[] };
    uebersteuert?: string[];
    autor: BoardAuthor;
  },
  id: string,
  ts: string
): MsKonzeptEntry {
  const e: MsKonzeptEntry = {
    v: 1,
    art: 'konzept',
    id,
    ts,
    projekt: input.projekt,
    key: input.key,
    ...input.teile,
    autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
  };
  if (input.uebersteuert?.length) e.uebersteuert = input.uebersteuert.slice(0, 8).map((x) => x.slice(0, 80));
  return e;
}

/** What the highlights' metre may be for the level point `key`: its route length, else the fallback with the reason. */
export async function meterGrenze(
  key: string,
  levelkarten: unknown
): Promise<{ max: number; ersatz: false } | { max: number; ersatz: true; grund: string }> {
  const ersatz = (grund: string) => ({ max: KONZEPT_M_ERSATZ, ersatz: true as const, grund });
  const mm = LEVEL_KEY_RE.exec(key);
  if (!mm) return ersatz('kein Level-Punkt');
  const root = levelkartenRoot(levelkarten);
  if (!root) return ersatz('Levelkarten sind aus');
  const lv = `L${mm[1]}`;
  try {
    const j = await oeffneKartendatei(root, lv, 'json');
    if (!j.ok) return ersatz(j.fehler === 'unlesbar' ? 'Karte gerade nicht lesbar' : `Karte ${lv} fehlt`);
    const t = await oeffneKartendatei(root, lv, 'transform');
    const text = await leseBegrenzt(j.pfad, j.size, MAX_JSON_BYTES);
    if (text === 'zu gross') return ersatz(`Karte ${lv} zu groß`);
    const tText = t.ok ? await leseBegrenzt(t.pfad, t.size, MAX_TRANSFORM_BYTES) : null;
    if (tText === 'zu gross') return ersatz(`Karte ${lv} zu groß`);
    const karte = pruefeLevelkarte(JSON.parse(text), tText === null ? undefined : JSON.parse(tText));
    if ('error' in karte) return ersatz(`Karte ${lv} ungültig`);
    const len = karte.route_length_m;
    if (typeof len !== 'number' || !Number.isFinite(len) || len <= 0) return ersatz(`Karte ${lv} ohne Länge`);
    return { max: len, ersatz: false };
  } catch {
    return ersatz(`Karte ${lv} nicht lesbar`);
  }
}
