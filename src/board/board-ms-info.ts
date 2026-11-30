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

/** A profile field: its key and the label the profile shows. Areas name theirs in board.json. */
export interface MsFeldDef {
  key: string;
  label: string;
  /** This field's own limit in characters (board.json `max`): 1-2000, absent = 300. */
  max?: number;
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
export const MS_FELD_KEY_RE = /^[a-z_]{1,20}$/;
export const MAX_MS_FELDER = 10;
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
  joe?: unknown;
  refs?: unknown;
  teile?: unknown;
  uebersteuert?: string[];
  autor: BoardAuthor;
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
      if (/[\n\t]/.test(t)) return { error: `${k} must be one line` };
    }
    out[k] = t;
  }
  return { felder: out };
}

function validKey(projekt: string, key: string): void {
  // A profile belongs to a point: its key is a point key (letters, digits, . _ -, up to 64), not an area key.
  if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key)) throw new BoardInputError('projekt and milestone must be keys');
}

interface Slot {
  size: number;
  mtimeMs: number;
  entries: MsInfoEntry[];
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
    const file = this.fileOf(projekt, key);
    const ck = `${projekt}/${key}`;
    let st: { size: number; mtimeMs: number };
    try {
      st = statSync(file);
    } catch {
      this.cache.delete(ck);
      return [];
    }
    const slot = this.cache.get(ck);
    if (slot && slot.size === st.size && slot.mtimeMs === st.mtimeMs) return slot.entries;
    const entries: MsInfoEntry[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const e = parseMsLine(line, projekt, key);
      if (e) entries.push(e);
    }
    this.cache.set(ck, { size: st.size, mtimeMs: st.mtimeMs, entries });
    return entries;
  }

  append(input: MsInfoInput): MsInfoEntry {
    const file = this.fileOf(input.projekt, input.key);
    const e = buildEntry(input, randomUUID(), this.now().toISOString());
    if ('error' in e) throw new BoardInputError(e.error);
    const existing = this.read(input.projekt, input.key);
    if (existing.length >= MAX_MS_ENTRIES)
      throw new BoardInputError(`milestone has ${MAX_MS_ENTRIES} entries already`, 'full');
    mkdirSync(this.dir(input.projekt), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(e)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.cache.delete(`${input.projekt}/${input.key}`);
    return e;
  }
}

function buildEntry(input: MsInfoInput, id: string, ts: string): MsInfoEntry | { error: string } {
  const nf = normalizeFelder(input.felder);
  if ('error' in nf) return nf;
  const felder = nf.felder;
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
    const n = normalizeRef(r);
    if ('error' in n) return n;
    if (n.art !== 'datei' || !n.kopie) return { error: 'a milestone ref must be a copied picture or video' };
    refs.push(n);
  }
  let teile: BoardTeil[] | undefined;
  if (input.teile !== undefined) {
    const t = normalizeTeile(input.teile);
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
  if (teile) e.teile = teile;
  if (input.uebersteuert?.length) e.uebersteuert = input.uebersteuert.slice(0, 8).map((x) => x.slice(0, 80));
  return e;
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
      joe: raw.joe,
      refs: raw.refs,
      teile: raw.teile,
      uebersteuert: Array.isArray(raw.uebersteuert) ? raw.uebersteuert.filter((x) => typeof x === 'string') : [],
      autor: { session: a.session, name: a.name },
    },
    raw.id,
    raw.ts
  );
  return 'error' in e ? null : e;
}

/** One value of a field with where it came from. */
export interface MsWert {
  wert: string;
  ts: string;
  autor: string;
  uebersteuert: boolean;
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
  felder: { key: string; label: string; aktuell: MsWert | null; verlauf: MsWert[] }[];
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
  const wert = (e: MsInfoEntry, w: string): MsWert => ({
    wert: w,
    ts: e.ts,
    autor: e.autor.name,
    uebersteuert: !!e.uebersteuert?.length,
  });
  // A value under a key the area no longer lists stays stored but is not shown.
  const felder = defs.map(({ key, label }) => {
    const verlauf = newest
      .filter((e) => Object.prototype.hasOwnProperty.call(e.felder, key))
      .map((e) => wert(e, e.felder[key]));
    const top = verlauf[0];
    return { key, label, aktuell: top && top.wert ? top : null, verlauf };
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
