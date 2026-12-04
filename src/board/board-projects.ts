/**
 * @fileoverview Projects on the Plan Board (downstream, Randalix fork).
 *
 * Every card belongs to exactly one project. board.json:
 *
 *   { "projekte": {
 *       "neon":        { "name": "Neon Getaway", "koordinator": "<session id or name>",
 *                        "tw_projekt": "neon", "ordner": ["Neon Getaway", "neon_build"],
 *                        "abteilungen": ["welt", …] },
 *       "landingpage": { "name": "Landing Page", "koordinator": "…" } },
 *     "standard": "neon" }
 *
 * `koordinator` is one session id/name or a list of them (Joe 30.11.: BK beside the GF). Every one
 * of the list has the coordinator's rights; mail meant for "the coordinator" goes to the first.
 * The old single format (`koordinator`/`gf` at the top) still reads: it is project `neon`.
 * A Taskwarrior task belongs to the project whose `tw_projekt` prefixes its TW project
 * (`neon.welt` → neon); a task no project claims falls to the standard project, marked unclear.
 * A plan carries its project from creation. Coordinators never cross projects: a card's
 * assignment, copy and annotation fallback use its own project's coordinator, or nobody.
 */

import { isAbsolute } from 'node:path';
import type { BoardConfig } from './tw-source.js';
import { UUID_RE } from './board-store.js';
import { PUNKT_KEY_RE, ZUSTAND_MAX } from './board-punkte.js';
import { MAX_MS_FELDER, MS_FELDER_LEVEL, type MsFeldDef } from './board-ms-info.js';
import { ABNAHME_SPALTE_RE, MAX_ABNAHME_SPALTEN } from './board-abnahme.js';
import { seiteOf, type SeitenAbschnitt } from './board-seite.js';

export interface BoardProject {
  key: string;
  name: string;
  /** The first coordinator: gets the coordinator's mail. */
  koordinator: string | null;
  /** All coordinators (the first included): each has the rights. */
  koordinatoren: string[];
  gf: string | null;
  /** Taskwarrior project prefix (`neon` covers `neon.*`), or null while Taskwarrior has none. */
  twProjekt: string | null;
  /** Working-directory fragments of the project's agents (assign list pre-filter). */
  ordner: string[];
  abteilungen: string[];
  /** Session → department (`abteilungen_sessions`): name prefixes and exceptions by session id. */
  abteilungenSessions: AbteilungenSessions;
  /**
   * The lead of a department (`abteilungs_leitung`: department → session name or id prefix), for RIGHTS only: it says who
   * may move, delete and set the milestone of a card of that department. It never places a card in the tree or on the
   * map (that stays with `abteilungen` of an area).
   */
  abteilungsLeitung: Record<string, string>;
  /** The project map (Zielkarte): areas, their milestones, the release path. Empty when board.json names none. */
  bereiche: BoardBereich[];
  meilensteine: BoardMeilenstein[];
  releasePfad: string[];
  /**
   * `strassenprofile`: the absolute path of the world team's export FILE (road profiles for the cross-section and "Wo im
   * Spiel", G2c); relative, empty or absent switches it off (null). Read by board-strassenprofile.ts, never written.
   */
  strassenprofile: string | null;
  /** Kinds of relations (`bezugsarten`): the 7 standard ones, plus those board.json adds. */
  bezugsarten: Bezugsart[];
}

export interface Bezugsart {
  key: string;
  name: string;
  /** The name read from the other end ("erwähnt in"); absent: the same name at both ends. */
  rueck?: string;
}

/** The standard relation kinds (Mockup v3, BK ok 29.11.; 8 and 9 from v4); board.json may add more or rename. */
export const BEZUGSARTEN: readonly Bezugsart[] = [
  { key: 'bezieht_sich_auf', name: 'bezieht sich auf' },
  { key: 'kommt_vorbei_an', name: 'kommt vorbei an' },
  { key: 'fuehrt_durch', name: 'führt durch' },
  { key: 'faehrt_ueber', name: 'fährt über' },
  { key: 'liegt_in', name: 'liegt in' },
  { key: 'haengt_ab_von', name: 'hängt ab von' },
  { key: 'entscheidung_zu', name: 'Entscheidung zu' },
  // v4 (Projektbaum „Themen“): a link in a topic's text, and what a level's traffic is built from.
  { key: 'verweist', name: 'verweist auf', rueck: 'erwähnt in' },
  { key: 'verkehr', name: 'Verkehr gebaut aus', rueck: 'liefert Verkehr für' },
  // Punkt-Seite P1 (vertrag-punktseite §12 W4): a newer decision replaces an older one (both `entscheid:`).
  { key: 'ersetzt', name: 'ersetzt', rueck: 'abgelöst durch' },
];
/** The kinds the code brings along (board.json adds or renames, never needs to list these). */
export const STANDARD_BEZUGSARTEN = BEZUGSARTEN;

const ART_KEY_RE = /^[a-z][a-z0-9_]{0,31}$/;

/** The standard kinds plus board.json's `bezugsarten` ([{key, name}]; a known key renames it). */
export function loadBezugsarten(raw: unknown): Bezugsart[] {
  const out = BEZUGSARTEN.map((a) => ({ ...a }));
  for (const r of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    const o = (r ?? {}) as Record<string, unknown>;
    const key = str(o.key);
    if (!key || !ART_KEY_RE.test(key)) continue;
    const name = oneLine(o.name, 40) ?? key.replace(/_/g, ' ');
    const have = out.find((a) => a.key === key);
    if (have) have.name = name;
    else out.push({ key, name });
  }
  return out;
}

/** Where a fact on the project map comes from: read somewhere (abgelesen) or inferred (abgeleitet). */
export interface BoardQuelle {
  quelle: string | null;
  abgeleitet: boolean;
}

export interface BoardBereich extends BoardQuelle {
  key: string;
  name: string;
  kurz: string;
  farbe: string | null;
  /** A board copy shown as the area's picture: `<task uuid>/<kopie id>`. */
  bild: string | null;
  /** TW departments whose cards fall here when they name no milestone. */
  abteilungen: string[];
  /** "baut auf": this area feeds those (arrows towards the release). */
  bautAuf: ({ nach: string } & BoardQuelle)[];
  /** The fields its milestones' profiles take (`steckbrief_felder`); null = the level set. */
  steckbriefFelder: MsFeldDef[] | null;
  /** The page of its milestones (`seite`, page builder G0a, checked by `seiteOf`); null = the standard page. */
  seite: SeitenAbschnitt[] | null;
  /** The area's own page: `tafel` = the picture board of its families on top (G2b); null = as before. */
  uebersicht: 'tafel' | 'abnahme' | null;
  /** `uebersicht: "abnahme"` (the matrix "Abgenommener Stand"): the order of its columns (names of check points; K7), absent = the tree's order. */
  abnahmeSpalten: string[] | null;
  /** What `seiteOf` dropped or changed, for the log and the page (no text from board.json over 80 characters). */
  seiteWarnungen: string[];
  /** The area's lead (`leitung`: session name or id prefix): sets points and relations here directly. */
  leitung: string | null;
}

export interface BoardMeilenstein extends BoardQuelle {
  key: string;
  bereich: string;
  name: string;
  status: 'fertig' | 'offen';
  /** An open milestone that waits for something outside the board (e.g. Joe's word at the console). */
  wartetAuf: string | null;
  /** The Taskwarrior milestone task (tag `meilenstein`) this entry places in its area. */
  tw: string | null;
  /** Part names (e.g. "L6") whose tiles on this project's cards show in the profile. */
  teile: string[];
  /** Where the concept lives (a wiki page name), shown as text. */
  konzept: string | null;
  /**
   * The point it belongs to by meaning (Punkt-Seite P1b: lv-06..lv-10 under lv-6-10), a point key;
   * absent or null: none. A parent the project does not know, or a loop, puts it under its area as before.
   */
  eltern?: string | null;
  /** The state in a word (C-2, board.json `zustand`, one line of at most `ZUSTAND_MAX`): "abgelöst durch kap-3" dims it in the tree. */
  zustand?: string | null;
}

const COLOR_RE = /^#[0-9a-f]{3,8}$/i;
const BILD_RE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/;

const FELD_KEY_RE = /^[a-z_]{1,20}$/;

/** A milestone's parent from board.json: a point key, `punkt:`/`ms:` allowed, never itself; else null. */
function elternOf(raw: unknown, key: string): string | null {
  if (typeof raw !== 'string') return null;
  const e = raw
    .trim()
    .toLowerCase()
    .replace(/^(punkt|ms):/, '');
  return PUNKT_KEY_RE.test(e) && e !== key ? e : null;
}

const geloggt = new Set<string>();

/** A milestone's `zustand` from board.json (K10): one line, at most `ZUSTAND_MAX` characters; anything else is left out with a warning, never cut. */
function zustandOf(raw: unknown, key: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (t && !/[\n\r\t]/.test(t) && [...t].length <= ZUSTAND_MAX) return t;
  const w = `zustand ist keine Zeile mit höchstens ${ZUSTAND_MAX} Zeichen, fällt weg`;
  const k = `meilenstein ${key}|${w}`;
  if (!geloggt.has(k)) {
    if (geloggt.size > 500) geloggt.clear();
    geloggt.add(k);
    console.warn(`[board] meilenstein ${key}: ${w}`);
  }
  return null;
}

const oneLine = (v: unknown, max: number): string | null => {
  const t = str(v);
  return t && !/[\n\t]/.test(t) ? t.slice(0, max) : null;
};

/**
 * An area's profile fields: up to `MAX_MS_FELDER` `{key, label}`, keys unique; anything else left out. More than that
 * is not cut silently: the first ones count and the log says how many there were (area and number, no values).
 * Null = none named.
 */
function feldDefs(raw: unknown, bereich: string): MsFeldDef[] | null {
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_MS_FELDER)
    warnSeite(bereich, [`steckbrief_felder: ${raw.length} Felder, nur die ersten ${MAX_MS_FELDER} zählen`]);
  const out: MsFeldDef[] = [];
  for (const f of raw.slice(0, MAX_MS_FELDER)) {
    const o = (f ?? {}) as Record<string, unknown>;
    const key = str(o.key);
    if (!key || !FELD_KEY_RE.test(key) || out.some((x) => x.key === key)) continue;
    const max = Number(o.max);
    out.push({
      key,
      label: oneLine(o.label, 40) ?? key,
      ...(Number.isInteger(max) && max >= 1 && max <= 2000 ? { max } : {}),
    });
  }
  return out.length ? out : null;
}

/** Each warning of an area once per process (the config is read again and again), into the server log. */
function warnSeite(bereich: string, warnungen: readonly string[]): void {
  for (const w of warnungen) {
    const k = `${bereich}|${w}`;
    if (geloggt.has(k)) continue;
    if (geloggt.size > 500) geloggt.clear();
    geloggt.add(k);
    console.warn(`[board] bereich ${bereich}: ${w}`);
  }
}

function quelleOf(v: Record<string, unknown>): BoardQuelle {
  return { quelle: str(v.quelle)?.slice(0, 300) ?? null, abgeleitet: v.abgeleitet === true };
}

/** Areas and milestones from one project's board.json entry; whatever does not fit is left out. */
export function loadProjectMap(
  p: Record<string, unknown>
): Pick<BoardProject, 'bereiche' | 'meilensteine' | 'releasePfad' | 'bezugsarten'> {
  const bereiche: BoardBereich[] = [];
  for (const raw of Array.isArray(p.bereiche) ? p.bereiche.slice(0, 30) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const b = raw as Record<string, unknown>;
    const key = str(b.key);
    if (!key || !KEY_RE.test(key) || bereiche.some((x) => x.key === key)) continue;
    const name = str(b.name)?.slice(0, 80) ?? key;
    const farbe = str(b.farbe);
    const bild = str(b.bild);
    const felder = feldDefs(b.steckbrief_felder, key);
    const seite = seiteOf(b.seite, felder ?? MS_FELDER_LEVEL);
    warnSeite(key, seite.warnungen);
    // G2b: `uebersicht` is 'tafel' or 'abnahme'; another value is a warning and falls away.
    const uebersicht =
      b.uebersicht === 'tafel' ? ('tafel' as const) : b.uebersicht === 'abnahme' ? ('abnahme' as const) : null;
    if (b.uebersicht !== undefined && uebersicht === null) {
      const w = `uebersicht ${JSON.stringify(b.uebersicht)?.slice(0, 40)} unbekannt, ohne Übersicht`;
      seite.warnungen.push(w);
      warnSeite(key, [w]);
    }
    // `abnahme: { spalten: [...] }` (only with `uebersicht: "abnahme"`): valid names ^[a-z0-9_-]{1,32}$, at most 12, no doubles; a bad one
    // falls away with a warning, the area stays (K7).
    let abnahmeSpalten: string[] | null = null;
    if (uebersicht === 'abnahme' && b.abnahme !== undefined) {
      const roh =
        b.abnahme && typeof b.abnahme === 'object' ? (b.abnahme as Record<string, unknown>).spalten : undefined;
      const w: string[] = [];
      if (roh !== undefined && !Array.isArray(roh)) w.push('abnahme.spalten ist keine Liste, Reihenfolge des Baums');
      else if (Array.isArray(roh)) {
        const ok: string[] = [];
        for (const sp of roh) {
          const zeig = typeof sp === 'string' ? sp.slice(0, 40) : String(JSON.stringify(sp)).slice(0, 40);
          if (typeof sp !== 'string' || !ABNAHME_SPALTE_RE.test(sp))
            w.push(`abnahme.spalten: ${zeig} ist kein Name (a-z, 0-9, _ -, höchstens 32), fällt weg`);
          else if (ok.includes(sp)) w.push(`abnahme.spalten: ${zeig} doppelt, fällt weg`);
          else if (ok.length >= MAX_ABNAHME_SPALTEN)
            w.push(`abnahme.spalten: mehr als ${MAX_ABNAHME_SPALTEN} Spalten, ${zeig} fällt weg`);
          else ok.push(sp);
        }
        if (ok.length) abnahmeSpalten = ok;
      }
      seite.warnungen.push(...w);
      warnSeite(key, w);
    }
    bereiche.push({
      key,
      name,
      kurz: str(b.kurz)?.slice(0, 24) ?? name.slice(0, 24),
      farbe: farbe && COLOR_RE.test(farbe) ? farbe : null,
      bild: bild && BILD_RE.test(bild.toLowerCase()) ? bild.toLowerCase() : null,
      abteilungen: strList(b.abteilungen),
      bautAuf: [],
      steckbriefFelder: felder,
      seite: seite.seite,
      uebersicht,
      abnahmeSpalten,
      seiteWarnungen: seite.warnungen,
      leitung: oneLine(b.leitung, 64),
      ...quelleOf(b),
    });
  }
  // Arrows only between known areas (a second pass: an arrow may point to an area listed later).
  for (const raw of Array.isArray(p.bereiche) ? p.bereiche.slice(0, 30) : []) {
    const b = (raw ?? {}) as Record<string, unknown>;
    const from = bereiche.find((x) => x.key === str(b.key));
    if (!from || !Array.isArray(b.baut_auf)) continue;
    for (const a of b.baut_auf.slice(0, 20)) {
      const o = typeof a === 'string' ? { nach: a } : ((a ?? {}) as Record<string, unknown>);
      const nach = str(o.nach);
      if (
        !nach ||
        nach === from.key ||
        !bereiche.some((x) => x.key === nach) ||
        from.bautAuf.some((x) => x.nach === nach)
      )
        continue;
      from.bautAuf.push({ nach, ...quelleOf(o) });
    }
  }
  const meilensteine: BoardMeilenstein[] = [];
  for (const raw of Array.isArray(p.meilensteine) ? p.meilensteine.slice(0, 200) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as Record<string, unknown>;
    const key = str(m.key);
    const bereich = str(m.bereich);
    if (!key || !KEY_RE.test(key) || meilensteine.some((x) => x.key === key)) continue;
    if (!bereich || !bereiche.some((x) => x.key === bereich)) continue;
    meilensteine.push({
      key,
      bereich,
      name: str(m.name)?.slice(0, 120) ?? key,
      status: m.status === 'fertig' ? 'fertig' : 'offen',
      wartetAuf: str(m.wartet_auf)?.slice(0, 120) ?? null,
      tw: typeof m.tw === 'string' && UUID_RE.test(m.tw.toLowerCase()) ? m.tw.toLowerCase() : null,
      teile: [...new Set(strList(m.teile).filter((t) => t.length <= 24 && !/[\n\t|]/.test(t)))].slice(0, 12),
      konzept: oneLine(m.konzept, 200),
      eltern: elternOf(m.eltern, key),
      zustand: zustandOf(m.zustand, key),
      ...quelleOf(m),
    });
  }
  const releasePfad = strList(p.release_pfad).filter((k) => meilensteine.some((m) => m.key === k));
  return {
    bereiche,
    meilensteine,
    releasePfad: [...new Set(releasePfad)],
    bezugsarten: loadBezugsarten(p.bezugsarten),
  };
}

export interface BoardProjects {
  list: BoardProject[];
  standard: string;
  /** board.json names no usable `projekte` (old single format or none): everything behaves as before projects. */
  legacy: boolean;
  /**
   * `rollen` of board.json (top level, S3/S4): who the board writes to for a ROLE, a session name or an id prefix of one line, at most 64
   * characters, read like `abteilungs_leitung` and resolved at EVERY use. `gf`: the 48-hour and `bild-weicht` reports; `bk`: the report
   * after 24 hours without a mark. A role that is missing or invalid is absent here (one log warning, never a crash).
   */
  rollen?: { gf?: string; bk?: string };
}

export const ROLLEN = ['gf', 'bk'] as const;
export type Rolle = (typeof ROLLEN)[number];

export const KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;

/**
 * Which department a session works in (board.json `projekte.<p>.abteilungen_sessions`):
 *   { "praefixe": { "welt-": "welt", "gp-": "gameplay", … }, "ausnahmen": { "<session id>": "ui" } }
 * An exception (full id or a prefix of 8+ characters) beats a name prefix; the longest prefix wins.
 */
export interface AbteilungenSessions {
  praefixe: [string, string][];
  ausnahmen: [string, string][];
}

/** Neon's prefix rules when board.json names none (Planer 95692430, 29.11.; werkmeister → plattform). */
export const NEON_SESSION_PRAEFIXE: [string, string][] = [
  ['welt-', 'welt'],
  ['gp-', 'gameplay'],
  ['gameplay-', 'gameplay'],
  ['fahrzeuge-', 'fahrzeuge'],
  ['ui-', 'ui'],
  ['qa-', 'qa'],
  ['plattform-', 'plattform'],
  ['werkmeister', 'plattform'],
];

const PRAEFIX_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const AUSNAHME_RE = /^[0-9a-f-]{8,36}$/;

function loadAbteilungenSessions(raw: unknown, abteilungen: string[], neon: boolean): AbteilungenSessions {
  const known = (abt: unknown): abt is string => typeof abt === 'string' && abteilungen.includes(abt);
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const pairs = (v: unknown, re: RegExp): [string, string][] =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.entries(v as Record<string, unknown>)
          .map(([k, abt]) => [k.trim().toLowerCase(), abt] as const)
          .filter((e): e is [string, string] => re.test(e[0]) && known(e[1]))
          .slice(0, 50)
      : [];
  const praefixe =
    o && 'praefixe' in o
      ? pairs(o.praefixe, PRAEFIX_RE)
      : neon
        ? NEON_SESSION_PRAEFIXE.filter(([, a]) => known(a))
        : [];
  return { praefixe, ausnahmen: o ? pairs(o.ausnahmen, AUSNAHME_RE) : [] };
}

/** A department's name that must never become a key of a plain object. */
const UNSICHERE_SCHLUESSEL = new Set(['__proto__', 'constructor', 'prototype']);
/** Each warning once per process (the config is read again and again), into the server log, without values. */
const abtLeitungGeloggt = new Set<string>();
function warnAbtLeitung(projekt: string, w: string): void {
  const k = `${projekt}|${w}`;
  if (abtLeitungGeloggt.has(k)) return;
  if (abtLeitungGeloggt.size > 200) abtLeitungGeloggt.clear();
  abtLeitungGeloggt.add(k);
  console.warn(`[board] projekt ${projekt}: abteilungs_leitung: ${w}`);
}

/**
 * `abteilungs_leitung` of a project: only departments the project has, a value of one line of at most 64 characters
 * (like an area's `leitung`). Anything else is left out with one warning in the log (never a value), never a crash.
 * Missing = `{}`. Own keys only: `__proto__` and `constructor` are never taken.
 */
function loadAbteilungsLeitung(projekt: string, raw: unknown, abteilungen: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === undefined) return out;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnAbtLeitung(projekt, 'ist kein Objekt {abteilung: leitung}, ignoriert');
    return out;
  }
  for (const k of Object.keys(raw)) {
    if (UNSICHERE_SCHLUESSEL.has(k) || !abteilungen.includes(k)) {
      warnAbtLeitung(
        projekt,
        `unbekannte Abteilung ${UNSICHERE_SCHLUESSEL.has(k) ? '(gesperrter Name)' : `"${k.slice(0, 40)}"`}, ignoriert`
      );
      continue;
    }
    if (!Object.hasOwn(raw, k)) continue;
    const wert = oneLine((raw as Record<string, unknown>)[k], 64);
    if (!wert) {
      warnAbtLeitung(projekt, `Abteilung "${k}": kein Text in einer Zeile, ignoriert`);
      continue;
    }
    out[k] = wert;
  }
  return out;
}

const rollenGeloggt = new Set<string>();
function warnRollen(w: string): void {
  if (rollenGeloggt.has(w)) return;
  if (rollenGeloggt.size > 50) rollenGeloggt.clear();
  rollenGeloggt.add(w);
  console.warn(`[board] rollen: ${w}`);
}

/** For tests: forget which warnings were logged already. */
export function resetRollenWarnungen(): void {
  rollenGeloggt.clear();
}

/** `rollen` of board.json: `{ gf, bk }`, each one line of at most 64 characters; anything else is left out with one warning (never a value). */
export function loadRollen(raw: unknown): { gf?: string; bk?: string } {
  const out: { gf?: string; bk?: string } = {};
  if (raw === undefined) return out;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    warnRollen('ist kein Objekt {gf, bk}, ignoriert');
    return out;
  }
  for (const k of Object.keys(raw)) {
    if (!(ROLLEN as readonly string[]).includes(k)) {
      warnRollen(
        `unbekannte Rolle ${UNSICHERE_SCHLUESSEL.has(k) ? '(gesperrter Name)' : `"${k.slice(0, 40)}"`}, ignoriert`
      );
      continue;
    }
    if (!Object.hasOwn(raw, k)) continue;
    const wert = oneLine((raw as Record<string, unknown>)[k], 64);
    if (!wert) {
      warnRollen(`Rolle "${k}": kein Text in einer Zeile, ignoriert`);
      continue;
    }
    out[k as Rolle] = wert;
  }
  return out;
}

/** The department of a session in a project, or null (none recognized). */
export function abteilungOf(
  p: Pick<BoardProject, 'abteilungenSessions'>,
  s: { id: string; name: string }
): string | null {
  const id = s.id.toLowerCase();
  const ex = p.abteilungenSessions.ausnahmen.find(([k]) => id === k || (k.length >= 8 && id.startsWith(k)));
  if (ex) return ex[1];
  const name = s.name.trim().toLowerCase();
  let best: [string, string] | null = null;
  for (const r of p.abteilungenSessions.praefixe) {
    if (name.startsWith(r[0]) && (!best || r[0].length > best[0].length)) best = r;
  }
  return best ? best[1] : null;
}

/** Neon's departments and folders, used when board.json names none (and for the old format). */
export const NEON_DEFAULTS = {
  name: 'Neon Getaway',
  twProjekt: 'neon',
  ordner: ['Neon Getaway', 'neon_build'],
  abteilungen: ['welt', 'fahrzeuge', 'gameplay', 'ui', 'qa', 'plattform'],
};

/** An absolute file path from board.json, or null (relative, empty, not a string, a control character: the way is off). */
function dateiPfadOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t && isAbsolute(t) && ![...t].some((c) => c.charCodeAt(0) < 32) ? t : null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** `koordinator`: a string or a list of strings (empty and duplicate entries dropped, at most 8). */
export function koordinatorFeld(v: unknown): { koordinator: string | null; koordinatoren: string[] } {
  const raw = Array.isArray(v) ? v : [v];
  const list = [...new Set(raw.map(str).filter((x): x is string => !!x))].slice(0, 8);
  return { koordinator: list[0] ?? null, koordinatoren: list };
}
const strList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map(str)
        .filter((x): x is string => x !== null)
        .slice(0, 20)
    : [];

export function loadProjects(cfg: BoardConfig | null): BoardProjects {
  const raw = cfg?.projekte;
  const list: BoardProject[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!KEY_RE.test(key) || !v || typeof v !== 'object') continue;
      const p = v as Record<string, unknown>;
      const neon = key === 'neon';
      const ordner = strList(p.ordner);
      const abteilungen = strList(p.abteilungen);
      list.push({
        key,
        name: str(p.name) ?? (neon ? NEON_DEFAULTS.name : key),
        ...koordinatorFeld(p.koordinator),
        gf: str(p.gf),
        twProjekt: str(p.tw_projekt) ?? (neon && !('tw_projekt' in p) ? NEON_DEFAULTS.twProjekt : null),
        ordner: ordner.length ? ordner : neon ? NEON_DEFAULTS.ordner : [],
        abteilungen: abteilungen.length ? abteilungen : neon ? NEON_DEFAULTS.abteilungen : [],
        abteilungenSessions: loadAbteilungenSessions(
          p.abteilungen_sessions,
          abteilungen.length ? abteilungen : neon ? NEON_DEFAULTS.abteilungen : [],
          neon
        ),
        abteilungsLeitung: loadAbteilungsLeitung(
          key,
          p.abteilungs_leitung,
          abteilungen.length ? abteilungen : neon ? NEON_DEFAULTS.abteilungen : []
        ),
        ...loadProjectMap(p),
        strassenprofile: dateiPfadOf(p.strassenprofile),
      });
    }
  }
  const legacy = !list.length;
  if (legacy) {
    // The old single format, or no board.json at all: one project, Neon.
    list.push({
      key: 'neon',
      name: NEON_DEFAULTS.name,
      ...koordinatorFeld(cfg?.koordinator),
      gf: str(cfg?.gf),
      twProjekt: NEON_DEFAULTS.twProjekt,
      ordner: NEON_DEFAULTS.ordner,
      abteilungen: NEON_DEFAULTS.abteilungen,
      abteilungenSessions: { praefixe: NEON_SESSION_PRAEFIXE, ausnahmen: [] },
      abteilungsLeitung: {},
      bereiche: [],
      meilensteine: [],
      releasePfad: [],
      bezugsarten: loadBezugsarten(null),
      strassenprofile: null,
    });
  }
  const want = str(cfg?.standard);
  const standard = want && list.some((p) => p.key === want) ? want : list[0].key;
  return { list, standard, legacy, rollen: loadRollen((cfg as { rollen?: unknown } | null)?.rollen) };
}

/**
 * The project whose coordinator a card may reach: none while the project is unclear (a card no
 * configured project claims never goes to the standard project's coordinator).
 */
export function cardProjekt(card: { projekt: string; projektUnklar: boolean }): string | null {
  return card.projektUnklar ? null : card.projekt;
}

export function projectByKey(ps: BoardProjects, key: string | null | undefined): BoardProject {
  return ps.list.find((p) => p.key === key) ?? ps.list.find((p) => p.key === ps.standard)!;
}

/** The project of a Taskwarrior project name, and the department (the rest after the prefix). */
export function projectOfTw(
  ps: BoardProjects,
  twProject: string | undefined | null
): { key: string; unklar: boolean; abt: string | null } {
  const name = twProject?.trim() ?? '';
  // The longest matching prefix wins (`neon.art` over `neon`, should both be configured).
  let best: BoardProject | null = null;
  for (const p of ps.list) {
    const t = p.twProjekt;
    if (!t || !(name === t || name.startsWith(`${t}.`))) continue;
    if (!best || t.length > (best.twProjekt ?? '').length) best = p;
  }
  if (!best) return { key: ps.standard, unklar: true, abt: name || null };
  const rest = name.slice(best.twProjekt!.length + 1);
  return { key: best.key, unklar: false, abt: rest || null };
}
