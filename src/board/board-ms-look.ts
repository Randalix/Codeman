/**
 * @fileoverview The look stage of a point (G2a; downstream, Randalix fork; seitenbaukasten-g2a-auftrag.md and its Nachtrag).
 *
 * Three more kinds of line in the milestone's append-only file `<key>.jsonl`. Every older reader (the profile, the
 * comments, the catch-up) ignores an `art` it does not know, so a build without this leaves them lying there without effect:
 *
 *   `look`           the stage of the look: `offen` | `kandidat` (the lead, with a picture) | `abgenommen` (Joe, with a picture).
 *   `look-zurueck`   Joe takes one of HIS approvals back (`ref`: the id of the `look` line).
 *   `look-gemeldet`  who was told about an approval (session ids, written AFTER sending, as `kommentar-gemeldet`).
 *
 * What counts: the newest `look` line that was not taken back is the stage. Joe's approval stays in the derivation until
 * Joe takes it back himself (Nachtrag W): the lead may put `offen` or a new candidate after it, but never removes it.
 * Nothing is rewritten. No inheritance: a point's stage is its own file's, whatever its parent or family says.
 *
 * Pure or reading/appending this one file; who may write what lives in routes/board-look-routes.ts.
 */

import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  BoardInputError,
  UUID_RE,
  normalizeBildStand,
  normalizeOhneStand,
  textProblem,
  type BildStand,
  type BoardAuthor,
} from './board-store.js';

export const LOOK_STUFEN = ['offen', 'kandidat', 'abgenommen'] as const;
export type LookStufe = (typeof LOOK_STUFEN)[number];

export const MAX_LOOK_TEXT = 300;
/**
 * At most this many pictures per candidate (Joe's choice d03a652f: up to 8, each with its own state). The ONE constant: the CLI and the server
 * both read it, and the line's `bilder` is a list from the start (Nachtrag 8), the single field `bild` staying the FIRST picture for older readers.
 */
export const MAX_KANDIDAT_BILDER = 8;
/** At most this many look lines per point (a stage changes rarely; a full file is an error, never a silent drop). */
export const MAX_LOOK_ZEILEN = 300;
/** Joe may take an approval back until somebody reacted, but at most this long (§14). */
export const LOOK_RUECKGAENGIG_MS = 24 * 3_600_000;

/** Where the state of a candidate's picture came from (K19): the picture itself (uploaded then) or handed in at the candidate (for an old picture). */
export interface LookHerkunft {
  art: 'bild' | 'nachgereicht';
  /** `bild`: when the picture was uploaded; `nachgereicht`: the day of the candidate. */
  at: string;
}

/** One picture of a candidate with ITS state (a field of its own, never in the sentence): the state, or why it has no code, or neither ("Stand fehlt"). */
export interface LookBild {
  bild: string;
  bildName?: string;
  stand?: BildStand;
  ohneStand?: { grund: string };
  herkunft?: LookHerkunft;
}

export interface MsLookZeile {
  v: 1;
  art: 'look';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  stufe: LookStufe;
  /** The copy id of the picture (of this point). */
  bild?: string;
  /** The picture's name at the time (the part's name), for the day the picture is no longer in the current set (K2). */
  bildName?: string;
  /** The pictures of the candidate or the approval, the first one is `bild` (always written from S2b on; an older line has none). */
  bilder?: LookBild[];
  text?: string;
  autor: BoardAuthor;
  /** Joe's own line (the browser's approval); a lead's line is not. */
  joe?: boolean;
}

export interface MsLookZurueckZeile {
  v: 1;
  art: 'look-zurueck';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  ref: string;
  autor: BoardAuthor;
  joe: true;
}

export interface MsLookGemeldetZeile {
  v: 1;
  art: 'look-gemeldet';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  ref: string;
  an: string[];
  grund?: string;
}

export type LookZeile = MsLookZeile | MsLookZurueckZeile | MsLookGemeldetZeile;

/** One look entry as the page reads it. */
export interface LookEintrag {
  id: string;
  stufe: LookStufe;
  bild?: string;
  bildName?: string;
  /** All pictures with their states; built from `bild` for an older line (then without a state: "Stand fehlt"). */
  bilder: LookBild[];
  text?: string;
  at: string;
  autor: string;
  joe: boolean;
}

/** The derived stage of a point. */
export interface LookStand {
  /** The stage of the newest valid line (`offen` when there is none). */
  stufe: LookStufe;
  /** The newest valid line, if any (bild, text, at, autor). */
  aktuell: LookEintrag | null;
  /** Joe's newest approval that he did not take back: carried along whatever came after it (W). */
  abnahme: LookEintrag | null;
  /** Until when Joe may still take `abnahme` back (null: not any more). */
  rueckgaengigBis: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function autorOf(raw: unknown): BoardAuthor | null {
  if (!isObj(raw) || typeof raw.session !== 'string' || typeof raw.name !== 'string') return null;
  if (raw.session.length > 80 || raw.name.length > 120) return null;
  return { session: raw.session, name: raw.name };
}

/** The `bilder` of a stored line, or undefined when it is missing, malformed or does not start with the line's own `bild` (then the old fields stand alone). */
function leseBilder(raw: unknown, erstes: string | undefined): LookBild[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_KANDIDAT_BILDER) return undefined;
  const out: LookBild[] = [];
  for (const x of raw) {
    if (!isObj(x) || typeof x.bild !== 'string' || !UUID_RE.test(x.bild)) return undefined;
    if (out.some((o) => o.bild === x.bild)) return undefined;
    const b: LookBild = { bild: x.bild };
    if (typeof x.bildName === 'string' && x.bildName.trim()) b.bildName = x.bildName.slice(0, 200);
    if (x.stand !== undefined) {
      const n = normalizeBildStand(x.stand, { nachgereicht: true });
      if (!('error' in n)) b.stand = n;
    }
    if (x.ohneStand !== undefined && !b.stand) {
      const o = normalizeOhneStand(x.ohneStand);
      if (!('error' in o)) b.ohneStand = o;
    }
    if (isObj(x.herkunft) && (x.herkunft.art === 'bild' || x.herkunft.art === 'nachgereicht')) {
      const at = x.herkunft.at;
      if (typeof at === 'string' && !Number.isNaN(Date.parse(at))) b.herkunft = { art: x.herkunft.art, at };
    }
    out.push(b);
  }
  return out[0].bild === erstes ? out : undefined;
}

/** One stored line of the three look kinds, or null (anything else belongs to the other readers). */
export function parseLookZeile(line: string, projekt: string, key: string): LookZeile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.v !== 1 || raw.projekt !== projekt || raw.key !== key) return null;
  if (raw.art !== 'look' && raw.art !== 'look-zurueck' && raw.art !== 'look-gemeldet') return null;
  if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id) || typeof raw.ts !== 'string') return null;
  if (raw.art === 'look') {
    const autor = autorOf(raw.autor);
    if (!autor || !(LOOK_STUFEN as readonly unknown[]).includes(raw.stufe)) return null;
    const z: MsLookZeile = {
      v: 1,
      art: 'look',
      id: raw.id,
      ts: raw.ts,
      projekt,
      key,
      stufe: raw.stufe as LookStufe,
      autor,
    };
    if (typeof raw.bild === 'string' && UUID_RE.test(raw.bild)) z.bild = raw.bild;
    if (typeof raw.bildName === 'string' && raw.bildName.trim()) z.bildName = raw.bildName.slice(0, 200);
    if (typeof raw.text === 'string' && raw.text.trim() && raw.text.length <= MAX_LOOK_TEXT) z.text = raw.text;
    if (raw.joe === true) z.joe = true;
    const bl = leseBilder(raw.bilder, z.bild);
    if (bl) z.bilder = bl;
    // A candidate or an approval without a picture is not one.
    if (z.stufe !== 'offen' && !z.bild) return null;
    return z;
  }
  if (raw.art === 'look-zurueck') {
    const autor = autorOf(raw.autor);
    if (!autor || typeof raw.ref !== 'string' || !UUID_RE.test(raw.ref) || raw.joe !== true) return null;
    return { v: 1, art: 'look-zurueck', id: raw.id, ts: raw.ts, projekt, key, ref: raw.ref, autor, joe: true };
  }
  if (typeof raw.ref !== 'string' || !UUID_RE.test(raw.ref)) return null;
  if (!Array.isArray(raw.an) || raw.an.length > 8 || !raw.an.every((x) => typeof x === 'string' && x.length <= 80))
    return null;
  const g: MsLookGemeldetZeile = {
    v: 1,
    art: 'look-gemeldet',
    id: raw.id,
    ts: raw.ts,
    projekt,
    key,
    ref: raw.ref,
    an: raw.an as string[],
  };
  if (typeof raw.grund === 'string') g.grund = raw.grund.slice(0, 200);
  return g;
}

/** The pictures of a line: its `bilder`, or the one `bild` of an older line without a state. */
export const bilderVon = (z: MsLookZeile): LookBild[] =>
  z.bilder ?? (z.bild ? [{ bild: z.bild, ...(z.bildName ? { bildName: z.bildName } : {}) }] : []);

const eintrag = (z: MsLookZeile): LookEintrag => ({
  id: z.id,
  stufe: z.stufe,
  ...(z.bild ? { bild: z.bild } : {}),
  ...(z.bildName ? { bildName: z.bildName } : {}),
  bilder: bilderVon(z),
  ...(z.text ? { text: z.text } : {}),
  at: z.ts,
  autor: z.autor.name,
  joe: z.joe === true,
});

/** The ids of the approvals Joe took back: only a `look-zurueck` by Joe about an approval that Joe wrote counts. */
function zurueckgezogen(zeilen: readonly LookZeile[]): Set<string> {
  const looks = new Map<string, MsLookZeile>();
  for (const z of zeilen) if (z.art === 'look' && !looks.has(z.id)) looks.set(z.id, z);
  const weg = new Set<string>();
  for (const z of zeilen) {
    if (z.art !== 'look-zurueck') continue;
    const l = looks.get(z.ref);
    if (l && l.stufe === 'abgenommen' && l.joe === true) weg.add(z.ref);
  }
  return weg;
}

/** The stage of a point from the lines of its file (oldest first). */
export function leiteLookAb(zeilen: readonly LookZeile[], jetzt: number): LookStand {
  const weg = zurueckgezogen(zeilen);
  const gueltig = zeilen.filter((z): z is MsLookZeile => z.art === 'look' && !weg.has(z.id));
  const letzte = gueltig.length ? gueltig[gueltig.length - 1] : null;
  const ab = [...gueltig].reverse().find((z) => z.stufe === 'abgenommen' && z.joe === true) ?? null;
  let bis: string | null = null;
  if (ab) {
    const spaeter = gueltig.slice(gueltig.indexOf(ab) + 1);
    const reagiert = spaeter.some((z) => z.joe !== true);
    const frist = Date.parse(ab.ts) + LOOK_RUECKGAENGIG_MS;
    if (!reagiert && Number.isFinite(frist) && jetzt <= frist) bis = new Date(frist).toISOString();
  }
  return {
    stufe: letzte ? letzte.stufe : 'offen',
    aktuell: letzte ? eintrag(letzte) : null,
    abnahme: ab ? eintrag(ab) : null,
    rueckgaengigBis: bis,
  };
}

/**
 * Whether Joe may take the approval `ref` back now, and why not. Pure on the stored lines, so a route can check and write
 * with no await between the two (a second, simultaneous request then finds the first one's line and gets 409).
 */
export function lookRueckgaengigErlaubt(
  zeilen: readonly LookZeile[],
  ref: string,
  jetzt: number
): { ok: true } | { ok: false; code: 403 | 404 | 409; grund: string } {
  const l = zeilen.find((z): z is MsLookZeile => z.art === 'look' && z.id === ref);
  if (!l || l.stufe !== 'abgenommen') return { ok: false, code: 404, grund: 'keine solche Abnahme' };
  if (l.joe !== true) return { ok: false, code: 403, grund: 'nur Joes eigene Abnahme' };
  if (zeilen.some((z) => z.art === 'look-zurueck' && z.ref === ref))
    return { ok: false, code: 409, grund: 'schon zurückgezogen' };
  const stand = leiteLookAb(zeilen, jetzt);
  if (stand.abnahme?.id !== ref)
    return { ok: false, code: 409, grund: 'nur die jüngste Abnahme lässt sich zurückziehen' };
  const gueltig = zeilen.filter((z): z is MsLookZeile => z.art === 'look' && !zurueckgezogen(zeilen).has(z.id));
  const spaeter = gueltig.slice(gueltig.indexOf(l) + 1);
  if (spaeter.some((z) => z.joe !== true))
    return { ok: false, code: 409, grund: 'schon bearbeitet, bitte neu entscheiden' };
  if (!stand.rueckgaengigBis) return { ok: false, code: 409, grund: 'älter als 24 Stunden, bitte neu entscheiden' };
  return { ok: true };
}

interface Slot {
  size: number;
  mtimeMs: number;
  zeilen: LookZeile[];
}

export class MsLookStore {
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
      const z = parseLookZeile(line, projekt, key);
      if (z) slot.zeilen.push(z);
    }
    this.cache.set(ck, slot);
    return slot;
  }

  /** The look lines of a point, oldest first. */
  zeilen(projekt: string, key: string): readonly LookZeile[] {
    return this.slot(projekt, key).zeilen;
  }

  /** The clock of this store (a route checks the 24 hours with the same one). */
  jetzt(): number {
    return this.now().getTime();
  }

  stand(projekt: string, key: string): LookStand {
    return leiteLookAb(this.slot(projekt, key).zeilen, this.now().getTime());
  }

  private anhaengen(projekt: string, key: string, zeile: object): void {
    if (this.slot(projekt, key).zeilen.length >= MAX_LOOK_ZEILEN)
      throw new BoardInputError(`milestone has ${MAX_LOOK_ZEILEN} look lines already`, 'full');
    const file = this.pfad(projekt, key);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(zeile)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(`${projekt}/${key}`);
  }

  /** A new stage. The caller has checked the rights, the picture and the stage of its way in. */
  neu(input: {
    projekt: string;
    key: string;
    stufe: LookStufe;
    bild?: string;
    bildName?: string;
    /** From S2b on every candidate and approval is written with its pictures (1 to MAX_KANDIDAT_BILDER); the first one is `bild`. */
    bilder?: LookBild[];
    text?: string;
    autor: BoardAuthor;
    joe: boolean;
  }): MsLookZeile {
    if (input.text !== undefined && input.text !== '') {
      const why = textProblem(input.text, MAX_LOOK_TEXT, 'text');
      if (why) throw new BoardInputError(why);
      if (/[\r\n]/.test(input.text)) throw new BoardInputError('text must be one line');
    }
    if (input.stufe !== 'offen' && !input.bild) throw new BoardInputError('a candidate or an approval needs a picture');
    if (input.bilder && (input.bilder.length < 1 || input.bilder.length > MAX_KANDIDAT_BILDER))
      throw new BoardInputError(`a candidate has 1 to ${MAX_KANDIDAT_BILDER} pictures`);
    const text = input.text?.trim();
    const ts = this.now().toISOString();
    const bilder = input.bilder?.map((b) =>
      b.herkunft?.art === 'nachgereicht' && !b.herkunft.at
        ? { ...b, herkunft: { art: 'nachgereicht' as const, at: ts } }
        : b
    );
    const z: MsLookZeile = {
      v: 1,
      art: 'look',
      id: randomUUID(),
      ts,
      projekt: input.projekt,
      key: input.key,
      stufe: input.stufe,
      ...(input.bild ? { bild: input.bild } : {}),
      ...(input.bild && input.bildName ? { bildName: input.bildName.slice(0, 200) } : {}),
      ...(bilder ? { bilder } : {}),
      ...(text ? { text } : {}),
      autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
      ...(input.joe ? { joe: true } : {}),
    };
    this.anhaengen(input.projekt, input.key, z);
    return z;
  }

  zurueck(input: { projekt: string; key: string; ref: string; autor: BoardAuthor }): MsLookZurueckZeile {
    const z: MsLookZurueckZeile = {
      v: 1,
      art: 'look-zurueck',
      id: randomUUID(),
      ts: this.now().toISOString(),
      projekt: input.projekt,
      key: input.key,
      ref: input.ref,
      autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
      joe: true,
    };
    this.anhaengen(input.projekt, input.key, z);
    return z;
  }

  gemeldet(input: { projekt: string; key: string; ref: string; an: string[]; grund?: string }): MsLookGemeldetZeile {
    const z: MsLookGemeldetZeile = {
      v: 1,
      art: 'look-gemeldet',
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

  /** Who was told about an approval (the stored line), or null when nobody was. */
  gemeldetAn(projekt: string, key: string, ref: string): { an: string[]; grund?: string } | null {
    for (const z of this.slot(projekt, key).zeilen)
      if (z.art === 'look-gemeldet' && z.ref === ref) return { an: z.an, ...(z.grund ? { grund: z.grund } : {}) };
    return null;
  }
}
