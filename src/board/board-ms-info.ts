/**
 * @fileoverview Milestone profiles ("Steckbrief") on the project map (downstream, Randalix fork).
 *
 * One append-only JSONL file per milestone: `<data-dir>/board/projekte/<projekt>/meilensteine/<key>.jsonl`,
 * copies beside it in `<key>.files/<uuid>`. A line is one entry written by an agent through
 * `codeman agent board meilenstein-info`: some of the fixed fields (route, length, goal, traffic,
 * police, state), a sentence for Joe, pictures and parts. Nothing is rewritten: per field the
 * newest value counts, an empty value clears it, and the pictures shown are the newest entry's
 * that brought any ("only the current state"). Older values stay in each field's history.
 *
 * Like the card protocol (board-store.ts): `autor` is what the server resolved from the caller's
 * session header, a hint and never proof; an entry here is never Joe's word.
 */

import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/instance.js';
import {
  type BoardAuthor,
  type BoardKopie,
  type BoardRef,
  type BoardTeil,
  BoardInputError,
  MAX_JOE_SATZ_CHARS,
  MAX_REFS,
  UUID_RE,
  normalizeRef,
  normalizeTeile,
  textProblem,
} from './board-store.js';
import { KEY_RE } from './board-projects.js';
import { PUNKT_KEY_RE } from './board-punkte.js';
import { meilensteineDir } from './board-paths.js';
import {
  type Hoehepunkt,
  type MsKonzeptEntry,
  baueKonzeptZeile,
  geltendesKonzept,
  normalizeKonzept,
  parseKonzeptLine,
} from './board-ms-konzept.js';

/** A profile field: its key and the label the profile shows. Areas name theirs in board.json. */
export interface MsFeldDef {
  key: string;
  label: string;
  /** This field's own limit in characters (board.json `max`): 1-2000, absent = 300. */
  max?: number;
  /** Running text with line breaks (C-2, K4): the chapter's `konzept` and `story`. Absent = one line. */
  mehrzeilig?: boolean;
}

/** The level set: used for an area that names no `steckbrief_felder`, and for milestones without area. */
export const MS_FELDER_LEVEL: readonly MsFeldDef[] = [
  { key: 'strecke', label: 'Strecke' },
  { key: 'laenge', label: 'Länge und Zeit' },
  { key: 'ziel', label: 'Ziel' },
  { key: 'verkehr', label: 'Verkehr' },
  { key: 'polizei', label: 'Polizei und Heli' },
  { key: 'stand', label: 'Stand' },
];
/** A chapter point: `kap-3` (a number of one or two digits). Its fields are not the area's (C-2, `felderFuer`). */
export const KAPITEL_PUNKT_RE = /^kap-\d{1,2}$/;
/** The chapter set (C-2): running text, several lines, at most 2000 characters each. The word "Notiz" is no field name. */
export const MS_FELDER_KAPITEL: readonly MsFeldDef[] = [
  { key: 'konzept', label: 'Konzept', max: 2000, mehrzeilig: true },
  { key: 'story', label: 'Story', max: 2000, mehrzeilig: true },
];
/** The keys whose value may hold line breaks (read by `normalizeFelder`, which also reads stored lines). */
export const MS_MEHRZEILIG: ReadonlySet<string> = new Set(
  MS_FELDER_KAPITEL.filter((f) => f.mehrzeilig).map((f) => f.key)
);

/**
 * THE one place that says which profile fields a point has (C-2, C3b): a chapter `kap-N` has `konzept` and `story`; every other
 * point the fields of its area (`bereichFelder`, board.json `steckbrief_felder`), else the level set. Writing (`meilenstein-info
 * --feld`), display (`merkmale`), the comment anchors (`seiteDes`) and `--zeige` all ask this function.
 */
export function felderFuer(key: string, bereichFelder: readonly MsFeldDef[] | null | undefined): readonly MsFeldDef[] {
  if (KAPITEL_PUNKT_RE.test(key)) return MS_FELDER_KAPITEL;
  return bereichFelder ?? MS_FELDER_LEVEL;
}

export const MS_FELD_KEY_RE = /^[a-z_]{1,20}$/;
/** The most fields an area names (`steckbrief_felder`, read by `feldDefs`) AND the most one write sets: ONE number for both. */
export const MAX_MS_FELDER = 12;
export const MAX_MS_FELD_LABEL = 40;
export const MAX_MS_FELD_CHARS = 300;
/** The longest any field may be, whatever board.json says (and what a stored line may hold). */
export const MAX_MS_FELD_HARD = 2000;
export const MAX_MS_ENTRIES = 200;
export const MAX_MS_BYTES = 50 * 1024 * 1024;

export interface MsInfoEntry {
  v: 1;
  /** The line's kind; a milestone file may later hold others (decisions). */
  art: 'info';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  /** Fields this entry sets; '' clears one. */
  felder: Record<string, string>;
  /** Where a field's text came from (C-2): `aus Wiki <seite>#<abschnitt>`; only for fields set from a stored wiki extract. */
  quellen?: Record<string, string>;
  /**
   * The WHOLE text of a field whose value has line breaks (Q1 (8)); `felder[k]` then holds its first line and " …", so an older reader that
   * knows no `felderLang` still keeps the entry and shows the first line. Read ONLY through `feldWert`.
   */
  felderLang?: Record<string, string>;
  joe?: string;
  refs: BoardRef[];
  teile?: BoardTeil[];
  /** Technical words the check found and the agent sent anyway (--trotzdem). */
  uebersteuert?: string[];
  autor: BoardAuthor;
}

export interface MsInfoInput {
  projekt: string;
  key: string;
  felder?: unknown;
  /** Field sources (C-2); the READER keeps only well-formed ones and keeps the entry whatever they say. */
  quellen?: unknown;
  joe?: unknown;
  refs?: unknown;
  teile?: unknown;
  uebersteuert?: string[];
  autor: BoardAuthor;
}

/**
 * THE one reader of a field's value in a stored entry (Q1 (8), K3): the whole text of a multi-line field (`felderLang`) before the first line
 * `felder` holds for older readers. Every place that reads a field's text out of an entry goes through here, none reads `e.felder[k]` itself.
 * `undefined` when the entry sets no such field; '' when it clears it.
 */
export function feldWert(e: Pick<MsInfoEntry, 'felder' | 'felderLang'>, k: string): string | undefined {
  if (!Object.hasOwn(e.felder, k)) return undefined;
  const lang = e.felderLang && Object.hasOwn(e.felderLang, k) ? e.felderLang[k] : undefined;
  return lang ?? e.felder[k];
}

/** The first line of a multi-line value with " …" (one line, at most the hard ceiling): what `felder[k]` holds beside `felderLang[k]`. */
function ersteZeileKurz(t: string): string {
  const erste = (t.split('\n').find((z) => z.trim()) ?? '').trim();
  const kurz = `${erste} …`;
  return kurz.length > MAX_MS_FELD_HARD ? `${kurz.slice(0, MAX_MS_FELD_HARD - 2)} …`.slice(0, MAX_MS_FELD_HARD) : kurz;
}

/**
 * `felderLang` as a stored line carries it, kept only where it is well-formed: the field is set (not cleared) in `felder`, it may have line
 * breaks BY NAME (the reader's rule, as everywhere on read), the text has line breaks and no tab and fits the hard ceiling. Anything else is
 * dropped and `felder[k]` stands.
 */
function pruefeFelderLang(raw: unknown, felder: Record<string, string>): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, MAX_MS_FELDER)) {
    if (!MS_FELD_KEY_RE.test(k) || !felder[k] || !MS_MEHRZEILIG.has(k) || typeof v !== 'string') continue;
    const t = v.trim();
    if (!t || !t.includes('\n') || /\t/.test(t) || textProblem(t, MAX_MS_FELD_HARD, k)) continue;
    out[k] = t;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The fields an input sets, validated for their form; '' (after trimming) clears a field. Which
 * keys a milestone takes is its area's list (checked by the route, `allowed`), not the store's.
 */
export function normalizeFelder(
  raw: unknown,
  allowed?: readonly MsFeldDef[]
): { felder: Record<string, string> } | { error: string } {
  if (raw === undefined) return { felder: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'felder must be an object' };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_MS_FELDER) return { error: `at most ${MAX_MS_FELDER} fields` };
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (!MS_FELD_KEY_RE.test(k)) return { error: `field key ${k}: lowercase letters and _, at most 20` };
    if (allowed && !allowed.some((f) => f.key === k))
      return { error: `unknown field ${k}: ${allowed.map((f) => f.key).join(', ')}` };
    if (typeof v !== 'string') return { error: `${k} must be a string` };
    const t = v.trim();
    if (t) {
      // The area's own limit per field; stored lines are read back with the hard ceiling only.
      const max = allowed ? (allowed.find((f) => f.key === k)?.max ?? MAX_MS_FELD_CHARS) : MAX_MS_FELD_HARD;
      const why = textProblem(t, Math.min(max, MAX_MS_FELD_HARD), k);
      if (why) return { error: why };
      // Writing (`allowed` set): the field's DEFINITION says whether it takes line breaks (K15). Reading stored lines: by name, so nothing
      // stored is read differently than before.
      const mehrzeilig = allowed ? !!allowed.find((f) => f.key === k)?.mehrzeilig : MS_MEHRZEILIG.has(k);
      if (mehrzeilig ? /\t/.test(t) : /[\n\t]/.test(t)) return { error: `${k} must be one line` };
    }
    out[k] = t;
  }
  return { felder: out };
}

/** One stretch of a level (v4b, §8): metres from the start, a kind letter, optionally a name and the topic it is about. */
const QUELLE_MAX = 200;

/** The sources of an entry's fields: only keys the entry sets, values one line of at most 200 characters; anything else is left out. */
function normalizeQuellen(raw: unknown, felder: Record<string, string>): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Object.hasOwn(felder, k) || !felder[k] || typeof v !== 'string') continue;
    const t = v.trim();
    if (t && t.length <= QUELLE_MAX && !/[\n\r\t]/.test(t)) out[k] = t;
  }
  return Object.keys(out).length ? out : undefined;
}

/** A wiki extract as the stored entry names it, newest version of each (page, section) only. */
function neuesteAuszuege(wiki: readonly MsWikiEntry[]): MsWikiEntry[] {
  const by = new Map<string, MsWikiEntry>();
  for (const w of wiki) by.set(`${w.pfad}\u0000${w.abschnitt}`, w);
  return [...by.values()];
}

const auszugName = (w: Pick<MsWikiEntry, 'pfad' | 'abschnitt'>): string =>
  `${w.pfad}${w.abschnitt ? `#${w.abschnitt}` : ''}`;

/**
 * Which stored extract a reference names (C-2, K9): an extract id, or `<seite>#<abschnitt>`, or a page alone when it has exactly ONE
 * section. The newest version counts. No hit is an error; several hits are an error with the list, never the first one quietly.
 */
export function waehleAuszug(wiki: readonly MsWikiEntry[], ref: string): { auszug: MsWikiEntry } | { error: string } {
  const neu = neuesteAuszuege(wiki);
  const r = ref.trim();
  if (UUID_RE.test(r.toLowerCase())) {
    const id = r.toLowerCase();
    const alt = wiki.find((w) => w.id === id);
    const hit = alt && neu.find((w) => w.pfad === alt.pfad && w.abschnitt === alt.abschnitt);
    return hit ? { auszug: hit } : { error: `kein Wiki-Auszug mit der Id ${r} an diesem Punkt` };
  }
  const i = r.indexOf('#');
  const pfad = i < 0 ? r : r.slice(0, i);
  const abschnitt = i < 0 ? null : r.slice(i + 1);
  const treffer = neu.filter((w) => w.pfad === pfad && (abschnitt === null || w.abschnitt === abschnitt));
  if (!treffer.length)
    return {
      error: `kein Wiki-Auszug "${r}" an diesem Punkt${neu.length ? ` (vorhanden: ${neu.map(auszugName).join(', ')})` : ' (der Punkt hat keinen)'}`,
    };
  if (treffer.length > 1)
    return {
      error: `"${r}" trifft ${treffer.length} Auszüge: ${treffer.map((w) => `${auszugName(w)} (${w.id.slice(0, 8)})`).join(', ')}; nimm <seite>#<abschnitt> oder die Auszug-Id`,
    };
  return { auszug: treffer[0] };
}

/**
 * Fields filled from stored wiki extracts (C-2): `{ feld: <Verweis> }` → the extract's text, nothing cut: a text longer than the field's
 * limit is an error that names both lengths. Line breaks stay for a multi-line field; the field's own checks run after this.
 */
export function felderAusWiki(
  wiki: readonly MsWikiEntry[],
  raw: unknown,
  erlaubt: readonly MsFeldDef[]
): { felder: Record<string, string>; quellen: Record<string, string> } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { error: 'felderAusWiki: { feld: seite#abschnitt }' };
  const felder: Record<string, string> = {};
  const quellen: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const def = erlaubt.find((f) => f.key === k);
    if (!def) return { error: `unknown field ${k}: ${erlaubt.map((f) => f.key).join(', ')}` };
    if (typeof v !== 'string' || !v.trim())
      return { error: `${k}: der Wiki-Verweis fehlt (<seite>#<abschnitt> oder die Auszug-Id)` };
    const a = waehleAuszug(wiki, v);
    if ('error' in a) return { error: `${k}: ${a.error}` };
    const text = a.auszug.text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').trim();
    const max = Math.min(def.max ?? MAX_MS_FELD_CHARS, MAX_MS_FELD_HARD);
    if (text.length > max)
      return {
        error: `${k}: der Auszug ${auszugName(a.auszug)} hat ${text.length} Zeichen, erlaubt sind ${max}; es wird nichts gekürzt`,
      };
    felder[k] = text;
    const q = `aus Wiki ${auszugName(a.auszug)}`;
    quellen[k] = q.length > QUELLE_MAX ? `${q.slice(0, QUELLE_MAX - 1)}…` : q;
  }
  return { felder, quellen };
}

export interface MsAbschnitt {
  von: number;
  bis: number;
  /** 'U' | 'B' | 'E' | 'K' or up to 12 characters of the report's own. */
  art: string;
  name?: string;
  thema?: string;
}

export const MAX_ABSCHNITTE = 60;
export const ABSCHNITT_ART_MAX = 12;
export const ABSCHNITT_NAME_MAX = 60;

/** The stretches of a level as sent, checked; `themen` (when given) are the topics a `thema` may name. */
export function normalizeAbschnitte(
  raw: unknown,
  themen?: ReadonlySet<string>
): { liste: MsAbschnitt[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'abschnitte: eine Liste von {von, bis, art, name?, thema?}' };
  if (raw.length > MAX_ABSCHNITTE) return { error: `abschnitte: höchstens ${MAX_ABSCHNITTE}` };
  const liste: MsAbschnitt[] = [];
  for (const [i, r] of raw.entries()) {
    const o = r && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
    const n = `abschnitt ${i + 1}`;
    const von = typeof o.von === 'number' ? o.von : NaN;
    const bis = typeof o.bis === 'number' ? o.bis : NaN;
    if (!Number.isFinite(von) || !Number.isFinite(bis) || von < 0 || bis < von)
      return { error: `${n}: von und bis sind Zahlen, 0 <= von <= bis` };
    const art = typeof o.art === 'string' ? o.art.trim() : '';
    if (!art || art.length > ABSCHNITT_ART_MAX || /[\n\r\t]/.test(art))
      return { error: `${n}: art ist U, B, E, K oder höchstens ${ABSCHNITT_ART_MAX} Zeichen in einer Zeile` };
    const a: MsAbschnitt = { von, bis, art };
    if (o.name !== undefined && o.name !== null && o.name !== '') {
      const name = typeof o.name === 'string' ? o.name.replace(/\s+/g, ' ').trim() : '';
      if (!name || name.length > ABSCHNITT_NAME_MAX)
        return { error: `${n}: name höchstens ${ABSCHNITT_NAME_MAX} Zeichen` };
      a.name = name;
    }
    if (o.thema !== undefined && o.thema !== null && o.thema !== '') {
      const t = typeof o.thema === 'string' ? o.thema.trim().toLowerCase() : '';
      if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(t)) return { error: `${n}: thema ist der key eines Punkts` };
      if (themen && !themen.has(t)) return { error: `${n}: ${t} ist kein Thema im Projekt` };
      a.thema = t;
    }
    liste.push(a);
  }
  return { liste };
}

/** A section of a wiki page the lead put on a topic (v4b, §9). The service never reads the wiki: this is what the CLI sent. */
export interface MsWikiInput {
  pfad: string;
  abschnitt: string;
  text: string;
  sha256: string;
  /** When the page was last changed (ISO). */
  mtime: string;
  seitenStatus?: string;
}

export const WIKI_TEXT_MAX = 4000;
export const WIKI_PFAD_MAX = 300;
export const WIKI_ABSCHNITT_MAX = 120;

// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const STEUER_RE = /[\u0000-\u001f\u007f]/;

export function normalizeWiki(raw: unknown): MsWikiInput | { error: string } {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const pfad = typeof o.pfad === 'string' ? o.pfad.trim() : '';
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (!pfad || pfad.length > WIKI_PFAD_MAX || /[\u0000-\u001f\u007f]/.test(pfad))
    return { error: `pfad: relativ zum Wiki, höchstens ${WIKI_PFAD_MAX} Zeichen` };
  if (pfad.startsWith('/') || pfad.includes('\\') || pfad.split('/').some((x) => x === '..' || x === '.' || x === ''))
    return { error: 'pfad: relativ, ohne .. und ohne leere Teile' };
  const abschnitt = o.abschnitt === undefined || o.abschnitt === null ? '' : o.abschnitt;
  // eslint-disable-next-line no-control-regex
  if (typeof abschnitt !== 'string' || abschnitt.length > WIKI_ABSCHNITT_MAX || /[\u0000-\u001f\u007f]/.test(abschnitt))
    return { error: `abschnitt: eine Überschrift, höchstens ${WIKI_ABSCHNITT_MAX} Zeichen` };
  if (typeof o.text !== 'string' || !o.text.trim()) return { error: 'text: der Auszug fehlt' };
  if (o.text.length > WIKI_TEXT_MAX) return { error: `text: höchstens ${WIKI_TEXT_MAX} Zeichen` };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(o.text))
    return { error: 'text: Steuerzeichen sind nicht erlaubt' };
  if (typeof o.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(o.sha256)) return { error: 'sha256: 64 Hex-Zeichen' };
  const t = typeof o.mtime === 'number' ? o.mtime : typeof o.mtime === 'string' ? Date.parse(o.mtime) : NaN;
  if (!Number.isFinite(t) || t < 0) return { error: 'mtime: ISO-Zeit oder Millisekunden' };
  const out: MsWikiInput = {
    pfad,
    abschnitt: abschnitt.trim(),
    text: o.text,
    sha256: o.sha256.toLowerCase(),
    mtime: new Date(t).toISOString(),
  };
  if (o.seitenStatus !== undefined && o.seitenStatus !== null && o.seitenStatus !== '') {
    if (typeof o.seitenStatus !== 'string' || o.seitenStatus.length > 60 || STEUER_RE.test(o.seitenStatus))
      return { error: 'seitenStatus: höchstens 60 Zeichen in einer Zeile' };
    out.seitenStatus = o.seitenStatus.trim();
  }
  return out;
}

export interface MsAbschnitteEntry {
  v: 1;
  art: 'abschnitte';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  liste: MsAbschnitt[];
  autor: BoardAuthor;
}

export interface MsWikiEntry extends MsWikiInput {
  v: 1;
  art: 'wiki';
  id: string;
  ts: string;
  projekt: string;
  key: string;
  autor: BoardAuthor;
}

function validKey(projekt: string, key: string): void {
  // A profile belongs to a point: its key is a point key (letters, digits, . _ -, up to 64), not an area key.
  if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key)) throw new BoardInputError('projekt and milestone must be keys');
}

interface Slot {
  size: number;
  mtimeMs: number;
  /** The profile entries (art info): what every older reader sees. */
  entries: MsInfoEntry[];
  abschnitte: MsAbschnitteEntry[];
  wiki: MsWikiEntry[];
  konzept: MsKonzeptEntry[];
  /** Every line of any kind (the file's entry limit counts them all). */
  alle: number;
}

export class MsInfoStore {
  private readonly cache = new Map<string, Slot>();
  private readonly now: () => Date;

  constructor(
    private readonly root: string = dataPath('board'),
    options: { now?: () => Date } = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  /** `<root>/projekte/<projekt>/meilensteine` (board-paths.ts). */
  private dir(projekt: string): string {
    return meilensteineDir(this.root, projekt);
  }

  private fileOf(projekt: string, key: string): string {
    validKey(projekt, key);
    return join(this.dir(projekt), `${key}.jsonl`);
  }

  /** The milestone's file (keys checked); the comment reader (board-ms-kommentar.ts) appends its own lines to it. */
  dateiPfad(projekt: string, key: string): string {
    return this.fileOf(projekt, key);
  }

  /** Where a copy lives: <projekt>/meilensteine/<key>.files/<uuid> (keys and uuid checked, no `..`). */
  kopiePath(projekt: string, key: string, id: string): string {
    validKey(projekt, key);
    if (!UUID_RE.test(id)) throw new BoardInputError('copy id must be a uuid');
    return join(this.dir(projekt), `${key}.files`, id);
  }

  filesBytes(projekt: string, key: string): number {
    validKey(projekt, key);
    const dir = join(this.dir(projekt), `${key}.files`);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return 0;
    }
    let sum = 0;
    for (const n of names) {
      try {
        sum += statSync(join(dir, n)).size;
      } catch {
        /* removed meanwhile */
      }
    }
    return sum;
  }

  /**
   * Remove abandoned uploads: copies no entry names, older than `ageMs`, not in `keep` (still
   * pending). A crashed CLI or a server restart otherwise leaves files that nothing serves or
   * deletes but that count against the milestone's 50 MB. Returns how many were removed.
   */
  sweep(projekt: string, key: string, keep: ReadonlySet<string>, ageMs = 3_600_000): number {
    validKey(projekt, key);
    const dir = join(this.dir(projekt), `${key}.files`);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return 0;
    }
    const entries = this.read(projekt, key);
    const cutoff = this.now().getTime() - ageMs;
    let n = 0;
    for (const id of names) {
      if (!UUID_RE.test(id) || keep.has(id) || namedKopie(entries, id)) continue;
      try {
        if (statSync(join(dir, id)).mtimeMs > cutoff) continue;
        rmSync(join(dir, id), { force: true });
        n++;
      } catch {
        /* removed meanwhile */
      }
    }
    return n;
  }

  /** Milestone keys of a project that have a profile. */
  keys(projekt: string): string[] {
    if (!KEY_RE.test(projekt)) return [];
    try {
      return readdirSync(this.dir(projekt))
        .filter((n) => n.endsWith('.jsonl'))
        .map((n) => n.slice(0, -'.jsonl'.length))
        .filter((k) => PUNKT_KEY_RE.test(k))
        .sort();
    } catch {
      return [];
    }
  }

  read(projekt: string, key: string): MsInfoEntry[] {
    return this.slot(projekt, key)?.entries ?? [];
  }

  /** The level stretches lists (v4b), oldest first; the newest counts. */
  readAbschnitte(projekt: string, key: string): MsAbschnitteEntry[] {
    return this.slot(projekt, key)?.abschnitte ?? [];
  }

  /** The wiki extracts (v4b), oldest first. */
  readWiki(projekt: string, key: string): MsWikiEntry[] {
    return this.slot(projekt, key)?.wiki ?? [];
  }

  /** The level concept lines (art konzept, L3), oldest first. */
  readKonzept(projekt: string, key: string): MsKonzeptEntry[] {
    return this.slot(projekt, key)?.konzept ?? [];
  }

  private slot(projekt: string, key: string): Slot | null {
    const file = this.fileOf(projekt, key);
    const ck = `${projekt}/${key}`;
    let st: { size: number; mtimeMs: number };
    try {
      st = statSync(file);
    } catch {
      this.cache.delete(ck);
      return null;
    }
    const hit = this.cache.get(ck);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit;
    const slot: Slot = {
      size: st.size,
      mtimeMs: st.mtimeMs,
      entries: [],
      abschnitte: [],
      wiki: [],
      konzept: [],
      alle: 0,
    };
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const kz = parseKonzeptLine(line, projekt, key);
      if (kz) {
        slot.konzept.push(kz);
        slot.alle++;
        continue;
      }
      const e = parseAnyLine(line, projekt, key);
      if (!e) continue;
      slot.alle++;
      if (e.art === 'info') slot.entries.push(e);
      else if (e.art === 'abschnitte') slot.abschnitte.push(e);
      else slot.wiki.push(e);
    }
    this.cache.set(ck, slot);
    return slot;
  }

  /** Append a line of another kind; the limits are the file's own. */
  private appendLine(projekt: string, key: string, line: MsAbschnitteEntry | MsWikiEntry | MsKonzeptEntry): void {
    const file = this.fileOf(projekt, key);
    if ((this.slot(projekt, key)?.alle ?? 0) >= MAX_MS_ENTRIES)
      throw new BoardInputError(`milestone has ${MAX_MS_ENTRIES} entries already`, 'full');
    mkdirSync(this.dir(projekt), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(line)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(`${projekt}/${key}`);
  }

  appendAbschnitte(input: {
    projekt: string;
    key: string;
    liste: MsAbschnitt[];
    autor: BoardAuthor;
  }): MsAbschnitteEntry {
    const e: MsAbschnitteEntry = {
      v: 1,
      art: 'abschnitte',
      id: randomUUID(),
      ts: this.now().toISOString(),
      projekt: input.projekt,
      key: input.key,
      liste: input.liste,
      autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
    };
    this.appendLine(input.projekt, input.key, e);
    return e;
  }

  appendWiki(input: { projekt: string; key: string; wiki: MsWikiInput; autor: BoardAuthor }): MsWikiEntry {
    const e: MsWikiEntry = {
      v: 1,
      art: 'wiki',
      id: randomUUID(),
      ts: this.now().toISOString(),
      projekt: input.projekt,
      key: input.key,
      ...input.wiki,
      autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
    };
    this.appendLine(input.projekt, input.key, e);
    return e;
  }

  /**
   * A level concept line (L3): the parts named are checked against the version in force (hid kept for the same
   * text) and the point's own copies (K4); `maxM` is the route length or the fallback.
   */
  appendKonzept(input: {
    projekt: string;
    key: string;
    teile: { spieltyp?: unknown; kapitel?: unknown; interessant?: unknown };
    maxM: number;
    uebersteuert?: string[];
    autor: BoardAuthor;
  }): MsKonzeptEntry {
    const alt = this.readKonzept(input.projekt, input.key);
    const vorher: Hoehepunkt[] = geltendesKonzept(alt)?.interessant ?? [];
    const infos = this.read(input.projekt, input.key);
    const n = normalizeKonzept(input.teile, {
      maxM: input.maxM,
      kopie: (id) => namedKopie(infos, id) !== null,
      vorher,
    });
    if ('error' in n) throw new BoardInputError(n.error);
    const e = baueKonzeptZeile({ ...input, teile: n }, randomUUID(), this.now().toISOString());
    this.appendLine(input.projekt, input.key, e);
    return e;
  }

  append(input: MsInfoInput): MsInfoEntry {
    const file = this.fileOf(input.projekt, input.key);
    const e = buildEntry(input, randomUUID(), this.now().toISOString());
    if ('error' in e) throw new BoardInputError(e.error);
    if ((this.slot(input.projekt, input.key)?.alle ?? 0) >= MAX_MS_ENTRIES)
      throw new BoardInputError(`milestone has ${MAX_MS_ENTRIES} entries already`, 'full');
    mkdirSync(this.dir(input.projekt), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(e)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(`${input.projekt}/${input.key}`);
    return e;
  }
}

function buildEntry(
  input: MsInfoInput,
  id: string,
  ts: string,
  gelesen?: { felderLang: unknown }
): MsInfoEntry | { error: string } {
  const nf = normalizeFelder(input.felder);
  if ('error' in nf) return nf;
  let felder = nf.felder;
  let felderLang: Record<string, string> | undefined;
  if (gelesen) felderLang = pruefeFelderLang(gelesen.felderLang, felder);
  else {
    // Writing: a value with line breaks is stored whole in `felderLang`, its first line in `felder` (an older reader keeps the entry).
    felder = {};
    for (const [k, v] of Object.entries(nf.felder)) {
      if (v.includes('\n')) {
        (felderLang ??= {})[k] = v;
        felder[k] = ersteZeileKurz(v);
      } else felder[k] = v;
    }
  }
  let joe: string | undefined;
  if (input.joe !== undefined) {
    const why = textProblem(input.joe, MAX_JOE_SATZ_CHARS, 'joe');
    if (why) return { error: why };
    if (/[\n\t]/.test(input.joe as string)) return { error: 'joe must be one sentence on one line' };
    joe = (input.joe as string).trim();
  }
  const rawRefs = input.refs ?? [];
  if (!Array.isArray(rawRefs) || rawRefs.length > MAX_REFS) return { error: `at most ${MAX_REFS} refs` };
  const refs: BoardRef[] = [];
  for (const r of rawRefs) {
    // Writing: the picture's own state is strict (a malformed one is refused); reading keeps what parses (an older line has none).
    const n = normalizeRef(r, gelesen ? 'lesen' : 'strikt');
    if ('error' in n) return n;
    if (n.art !== 'datei' || !n.kopie) return { error: 'a milestone ref must be a copied picture or video' };
    refs.push(n);
  }
  let teile: BoardTeil[] | undefined;
  if (input.teile !== undefined) {
    const t = normalizeTeile(input.teile, { mitStand: true });
    if ('error' in t) return t;
    const named = refs.map((r) => (r.art === 'datei' ? r.kopie?.id : undefined));
    if (t.some((x) => x.bild && !named.includes(x.bild))) return { error: 'teil.bild must be a copy this entry names' };
    teile = t.length ? t : undefined;
  }
  if (!Object.keys(felder).length && !joe && !refs.length && !teile)
    return { error: 'nothing to save: give a field, --joe, a picture or a part' };
  const e: MsInfoEntry = {
    v: 1,
    art: 'info',
    id,
    ts,
    projekt: input.projekt,
    key: input.key,
    felder,
    refs,
    autor: { session: input.autor.session, name: input.autor.name.slice(0, 120) },
  };
  if (joe) e.joe = joe;
  const q = normalizeQuellen(input.quellen, felder);
  if (q) e.quellen = q;
  if (felderLang) e.felderLang = felderLang;
  if (teile) e.teile = teile;
  if (input.uebersteuert?.length) e.uebersteuert = input.uebersteuert.slice(0, 8).map((x) => x.slice(0, 80));
  return e;
}

/** A line of any kind of this file: a profile entry, a level stretches list, a wiki extract; null for anything else. */
function parseAnyLine(
  line: string,
  projekt: string,
  key: string
): MsInfoEntry | MsAbschnitteEntry | MsWikiEntry | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || raw.v !== 1 || raw.projekt !== projekt || raw.key !== key) return null;
  if (raw.art === 'abschnitte' || raw.art === 'wiki') {
    if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id) || typeof raw.ts !== 'string') return null;
    const a = raw.autor as Record<string, unknown> | undefined;
    if (!a || typeof a.session !== 'string' || typeof a.name !== 'string') return null;
    const autor = { session: a.session, name: a.name };
    if (raw.art === 'abschnitte') {
      const n = normalizeAbschnitte(raw.liste);
      return 'error' in n
        ? null
        : { v: 1, art: 'abschnitte', id: raw.id, ts: raw.ts, projekt, key, liste: n.liste, autor };
    }
    const w = normalizeWiki(raw);
    return 'error' in w ? null : { v: 1, art: 'wiki', id: raw.id, ts: raw.ts, projekt, key, ...w, autor };
  }
  return parseMsLine(line, projekt, key);
}

function parseMsLine(line: string, projekt: string, key: string): MsInfoEntry | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || raw.v !== 1 || raw.projekt !== projekt || raw.key !== key) return null;
  // Other kinds of milestone lines (e.g. a decision, later) belong to their own readers.
  if (raw.art !== undefined && raw.art !== 'info') return null;
  if (typeof raw.id !== 'string' || !UUID_RE.test(raw.id) || typeof raw.ts !== 'string') return null;
  const a = raw.autor as Record<string, unknown> | undefined;
  if (!a || typeof a.session !== 'string' || typeof a.name !== 'string') return null;
  const e = buildEntry(
    {
      projekt,
      key,
      felder: raw.felder,
      quellen: raw.quellen,
      joe: raw.joe,
      refs: raw.refs,
      teile: raw.teile,
      uebersteuert: Array.isArray(raw.uebersteuert) ? raw.uebersteuert.filter((x) => typeof x === 'string') : [],
      autor: { session: a.session, name: a.name },
    },
    raw.id,
    raw.ts,
    { felderLang: raw.felderLang }
  );
  return 'error' in e ? null : e;
}

/** One value of a field with where it came from. */
export interface MsWert {
  wert: string;
  ts: string;
  autor: string;
  uebersteuert: boolean;
  /** Where the text came from, if it was taken from a wiki extract (C-2): "aus Wiki <seite>#<abschnitt>". */
  quelle?: string;
}

/** A part a card shows under a name the milestone lists (board.json `teile`). */
export interface MsKartenTeil extends BoardTeil {
  task: string;
  title: string;
  ts: string;
  mime: string | null;
}

export interface Steckbrief {
  projekt: string;
  key: string;
  name: string;
  bereich: string | null;
  status: 'fertig' | 'offen';
  konzept: string | null;
  /** Per field of the area: the newest value (null = noch offen) and every value, newest first. */
  felder: {
    key: string;
    label: string;
    max?: number;
    mehrzeilig?: boolean;
    aktuell: MsWert | null;
    verlauf: MsWert[];
  }[];
  joe: MsWert | null;
  joeVerlauf: MsWert[];
  /** The current pictures: the newest entry that brought pictures or parts. */
  bilder: { refs: BoardRef[]; teile: BoardTeil[]; ts: string; autor: string } | null;
  /** Earlier picture sets, newest first. */
  bilderVerlauf: { refs: BoardRef[]; teile: BoardTeil[]; ts: string; autor: string }[];
  kartenTeile: MsKartenTeil[];
  /** Cards that belong here: assigned on the map, or showing one of the milestone's parts. */
  karten: { task: string; title: string; category: string; warum: 'zugeordnet' | 'teil' }[];
  eintraege: number;
}

export function deriveSteckbrief(
  base: Omit<Steckbrief, 'felder' | 'joe' | 'joeVerlauf' | 'bilder' | 'bilderVerlauf' | 'eintraege'>,
  entries: MsInfoEntry[],
  defs: readonly MsFeldDef[] = MS_FELDER_LEVEL
): Steckbrief {
  const newest = [...entries].reverse();
  const wert = (e: MsInfoEntry, w: string, quelle?: string): MsWert => ({
    wert: w,
    ts: e.ts,
    autor: e.autor.name,
    uebersteuert: !!e.uebersteuert?.length,
    ...(quelle ? { quelle } : {}),
  });
  // A value under a key the area no longer lists stays stored but is not shown.
  const felder = defs.map(({ key, label, max, mehrzeilig }) => {
    const verlauf = newest
      .filter((e) => Object.prototype.hasOwnProperty.call(e.felder, key))
      .map((e) => wert(e, feldWert(e, key) ?? '', e.quellen?.[key]));
    const top = verlauf[0];
    return {
      key,
      label,
      ...(max ? { max } : {}),
      ...(mehrzeilig ? { mehrzeilig: true } : {}),
      aktuell: top && top.wert ? top : null,
      verlauf,
    };
  });
  const joeVerlauf = newest.filter((e) => e.joe).map((e) => wert(e, e.joe as string));
  // The current pictures: the newest entry that has pictures (an entry with parts only keeps them).
  const sets = newest
    .filter((e) => e.refs.length)
    .map((e) => ({ refs: e.refs, teile: e.teile ?? [], ts: e.ts, autor: e.autor.name }));
  return {
    ...base,
    felder,
    joe: joeVerlauf[0] ?? null,
    joeVerlauf,
    bilder: sets[0] ?? null,
    bilderVerlauf: sets.slice(1),
    eintraege: entries.length,
  };
}

/** The copy an entry of this milestone names, or null (only those are served). */
export function namedKopie(entries: MsInfoEntry[], id: string): BoardKopie | null {
  for (const e of entries) for (const r of e.refs) if (r.art === 'datei' && r.kopie?.id === id) return r.kopie;
  return null;
}
