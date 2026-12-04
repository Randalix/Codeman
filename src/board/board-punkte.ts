/**
 * @fileoverview Points and relations of a project (downstream, Randalix fork; Stufe 1, Block 6b).
 *
 *   <data>/board/projekte/<projekt>/punkte.jsonl
 *     {v, ts, key, art, name, bereich, eltern, ort, zustand, autor, quelle}
 *     A point: a milestone, a sub-point (`eltern`), a place on the map (art stelle, `ort`), …
 *     The newest line of a key is the point (a changed `zustand` is a new line). board.json stays
 *     the start list: the project's points are the union, and on the same key board.json wins.
 *
 *   <data>/board/projekte/<projekt>/beziehungen.jsonl
 *     {v, id, ts, von, nach, art, herkunft, quelle, warum, autor}   a relation
 *     {v, id, ts, loesch: <id>, autor}                               it is taken back
 *     {v, id, ts, bestaetigt: <id>, autor}                           a lead confirms a proposal
 *     von/nach: punkt:<key> · karte:<uuid> · entscheid:<id> · bereich:<key>; nach also wiki:<pfad>.
 *     ms:<key> and stelle:<key> are points too and are stored as punkt:<key>. "Gehört zu" is not a
 *     relation: that is `eltern`, the tree.
 *
 * Who writes (Joe's word 29.11.): Joe (the board UI), the project's coordinator and an area's lead
 * (`leitung` in board.json) write directly. A lead only where every end lies in an area it leads
 * (Review W2); a card lies in its milestone's area, without a milestone its area is unknown
 * (Nachprüfung N3). Any other session's relation is a proposal (herkunft vorschlag) until a lead confirms it —
 * except one from a card of its own (`von karte:…`, the session owns the card or is of its
 * department, Review W1): a card's own references are its agents' business (herkunft agent). A
 * computed relation (`berechnet`, script or export) is always a proposal, from any card and any
 * writer. Points are set by Joe, the coordinator and the lead of the point's area only — the area
 * it has, the one it gets and its parent's (Review W3).
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/instance.js';
import { projektDir } from './board-paths.js';
import { BoardInputError } from './board-store.js';
import { appendJsonl } from './board-jsonl.js';
import type { BoardProject } from './board-projects.js';
import type { KlickWeg } from './board-leitplanke.js';

export const PUNKT_ARTEN = ['meilenstein', 'unterpunkt', 'stelle', 'punkt'] as const;
export type PunktArt = (typeof PUNKT_ARTEN)[number];
export const PUNKT_KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
export const ZUSTAND_MAX = 40;
const NAME_MAX = 120;
const QUELLE_MAX = 500;

export interface BoardAutor {
  session: string;
  name: string;
}

export interface Punkt {
  key: string;
  art: PunktArt;
  name: string;
  bereich: string | null;
  eltern: string | null;
  ort: { x: number; y: number; karte: string } | null;
  /** A short state, e.g. behoben / bleibt for a crash spot of the map audit. */
  zustand: string | null;
  autor: BoardAutor | null;
  quelle: string | null;
  ts: string | null;
  /** Where the point comes from: board.json (start list) or punkte.jsonl. */
  aus: 'board.json' | 'punkte';
  /** A topic (v4): a milestone or sub-point with its own text, aliases and Joe's words. */
  thema: boolean;
  /** The words a topic is known by (besides its name), in the project unique without regard to case. */
  alias: string[];
  /** Joe's words about a topic, as references only (`entscheid:<id>`, `kommentar:<id>`, `klick:<entry-id>`): never the wording. */
  joe: string[];
}

/** How a writer's request came, for Joe's browser clicks (the W3 pattern): origin and way, a hint and never proof. */
export interface PunktKlick {
  quelle: 'browser-ui';
  weg?: KlickWeg;
}

export type BeziehungHerkunft = 'board' | 'joe' | 'agent' | 'berechnet' | 'vorschlag' | 'text';

export interface Beziehung {
  id: string;
  ts: string;
  von: string;
  nach: string;
  art: string;
  herkunft: BeziehungHerkunft;
  quelle: string | null;
  warum: string | null;
  autor: BoardAutor | null;
  /** A lead confirmed this proposal (it counts from then on). */
  bestaetigt: { autor: BoardAutor | null; ts: string; klick?: PunktKlick } | null;
  /** Joe's click that wrote this line (a proposal he confirmed), when it was one. */
  klick?: PunktKlick;
}

/** Whether a relation counts (a proposal or a computed one only after a lead confirmed it). */
export function gilt(b: Pick<Beziehung, 'herkunft' | 'bestaetigt'>): boolean {
  return !(b.herkunft === 'vorschlag' || b.herkunft === 'berechnet') || !!b.bestaetigt;
}

const oneLine = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : null;
};

const REF_KEY = '[a-z0-9][a-z0-9_.-]{0,63}';
const REF_RE = new RegExp(`^(punkt|ms|stelle|karte|entscheid|bereich):(${REF_KEY})$`);
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const WIKI_RE = /^wiki:([^\u0000-\u001f\u007f]{1,300})$/;

/**
 * A reference in its stored form (`ms:`/`stelle:` → `punkt:`, lower case), or an error. `wiki:<pfad>`
 * only as a target, never with `..`.
 */
export function normRef(raw: unknown, alsZiel: boolean): { ref: string } | { error: string } {
  const t = typeof raw === 'string' ? raw.trim() : '';
  const w = WIKI_RE.exec(t);
  if (w) {
    if (!alsZiel) return { error: `${t}: eine Wiki-Seite ist nur Ziel einer Beziehung` };
    if (w[1].split('/').some((s) => s === '..' || s === '.')) return { error: `${t}: kein .. im Pfad` };
    return { ref: `wiki:${w[1].trim()}` };
  }
  const m = REF_RE.exec(t.toLowerCase());
  if (!m) return { error: `${t || '(leer)'}: so angeben: punkt:lv-06, karte:<uuid>, bereich:level, wiki:<pfad>` };
  const art = m[1] === 'ms' || m[1] === 'stelle' ? 'punkt' : m[1];
  return { ref: `${art}:${m[2]}` };
}

/** One JSONL file, cached by size and mtime; a torn or foreign line is skipped. */
export class JsonlFile<T> {
  private slot: { size: number; mtimeMs: number; rows: T[] } | null = null;
  constructor(
    readonly file: string,
    private readonly ok: (x: unknown) => x is T
  ) {}

  rows(): T[] {
    let st;
    try {
      st = statSync(this.file);
    } catch {
      return [];
    }
    if (this.slot && this.slot.size === st.size && this.slot.mtimeMs === st.mtimeMs) return this.slot.rows;
    const rows: T[] = [];
    for (const line of readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const x = JSON.parse(line) as unknown;
        if (this.ok(x)) rows.push(x);
      } catch {
        /* a torn last line from a crash */
      }
    }
    this.slot = { size: st.size, mtimeMs: st.mtimeMs, rows };
    return rows;
  }

  append(row: T): void {
    appendJsonl(this.file, row);
    this.slot = null;
  }

  /** Bytes on disk, 0 without a file. */
  bytes(): number {
    try {
      return statSync(this.file).size;
    } catch {
      return 0;
    }
  }
}

export interface PunktZeile {
  v: 1;
  ts: string;
  key: string;
  art: PunktArt;
  name: string;
  bereich: string | null;
  eltern: string | null;
  ort: Punkt['ort'];
  zustand: string | null;
  autor: BoardAutor | null;
  quelle: string | null;
  /** Topic fields (v4); older lines have none. */
  thema?: boolean;
  alias?: string[];
  joe?: string[];
}

/** Joe's click "Stimmt so" on a topic's text (`stimmt.jsonl`, append-only). */
export interface StimmtZeile {
  v: 1;
  ts: string;
  knoten: string;
  nutzer: 'joe';
  /** The text version (ms-info entry id) the click is about. */
  fassung: string;
  /** Where the click came from; only a line with `browser-ui` counts (older lines have none and do not). */
  quelle?: 'browser-ui';
  /** The way it reached the server (board-leitplanke.ts); a hint, never proof. */
  weg?: KlickWeg;
}
const isStimmtZeile = (x: unknown): x is StimmtZeile =>
  isObj(x) &&
  typeof x.knoten === 'string' &&
  typeof x.fassung === 'string' &&
  typeof x.ts === 'string' &&
  x.nutzer === 'joe';

type BeziehungZeile =
  | ({ v: 1; abgelehnt?: true } & Omit<Beziehung, 'bestaetigt'>)
  | { v: 1; id: string; ts: string; loesch: string; autor: BoardAutor | null }
  | { v: 1; id: string; ts: string; bestaetigt: string; autor: BoardAutor | null; klick?: PunktKlick };

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isPunktZeile = (x: unknown): x is PunktZeile =>
  isObj(x) && typeof x.key === 'string' && typeof x.name === 'string' && typeof x.art === 'string';
const isBeziehungZeile = (x: unknown): x is BeziehungZeile =>
  isObj(x) &&
  typeof x.id === 'string' &&
  (typeof x.loesch === 'string' ||
    typeof x.bestaetigt === 'string' ||
    (typeof x.von === 'string' && typeof x.nach === 'string' && typeof x.art === 'string'));

export interface PunktInput {
  key?: unknown;
  art?: unknown;
  name?: unknown;
  bereich?: unknown;
  eltern?: unknown;
  ort?: unknown;
  zustand?: unknown;
  quelle?: unknown;
  /** Topic fields; absent = leave as it is, `[]` clears alias / joe, `false` takes the topic back. */
  thema?: unknown;
  alias?: unknown;
  joe?: unknown;
}

export type PunktNorm = Omit<PunktZeile, 'v' | 'ts' | 'autor' | 'thema' | 'alias' | 'joe'> & {
  thema: boolean;
  alias: string[];
  joe: string[];
};

export const THEMA_ARTEN: readonly PunktArt[] = ['meilenstein', 'unterpunkt'];
export const ALIAS_MAX = 12;
export const ALIAS_MIN_CHARS = 2;
export const ALIAS_MAX_CHARS = 40;
export const JOE_REFS_MAX = 20;
const JOE_REF_RE = /^(entscheid|kommentar|klick):([0-9a-f][0-9a-f-]{7,35})$/;

/** A reference to something Joe said, in its stored form, or an error in German. Existence is the caller's check. */
export function normJoeRef(raw: unknown): { ref: string } | { error: string } {
  const t = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const m = JOE_REF_RE.exec(t);
  if (!m)
    return {
      error: `${t || '(leer)'}: so angeben: entscheid:<id>, kommentar:<id> oder klick:<eintrag-id> (mindestens 8 Zeichen)`,
    };
  return { ref: `${m[1]}:${m[2]}` };
}

/** A point as written, checked against the project's areas and points; or an error in German. */
export function normalizePunkt(
  b: PunktInput,
  ctx: {
    bereiche: readonly string[];
    punkte: readonly Punkt[];
    /** Looks a Joe reference up in the project: its full stored form, or an error in German. */
    joeRef?: (ref: string) => { ref: string } | { error: string };
  }
): PunktNorm | { error: string } {
  const key = typeof b.key === 'string' ? b.key.trim().toLowerCase() : '';
  if (!PUNKT_KEY_RE.test(key)) return { error: 'key: a-z, 0-9, . _ -, höchstens 64 Zeichen, z.B. lv-06-hafen' };
  const vorher = ctx.punkte.find((p) => p.key === key);
  // An update that names no kind keeps the kind of a topic; for everything else the default stays `punkt`.
  const art = b.art === undefined ? (vorher?.thema ? vorher.art : 'punkt') : b.art;
  if (!PUNKT_ARTEN.includes(art as PunktArt)) return { error: `art: ${PUNKT_ARTEN.join(', ')}` };
  const name = oneLine(b.name, NAME_MAX + 1);
  if (!name || name.length > NAME_MAX) return { error: `name: 1-${NAME_MAX} Zeichen, eine Zeile` };
  const alt = ctx.punkte.find((p) => p.key === key);
  if (alt?.aus === 'board.json') return { error: `${key} steht in board.json (die Startliste gewinnt)` };
  let bereich: string | null = null;
  if (b.bereich !== undefined && b.bereich !== null && b.bereich !== '') {
    bereich = typeof b.bereich === 'string' ? b.bereich.trim() : '';
    if (!ctx.bereiche.includes(bereich)) return { error: `bereich ${bereich} gibt es im Projekt nicht` };
  }
  let eltern: string | null = null;
  if (b.eltern !== undefined && b.eltern !== null && b.eltern !== '') {
    eltern =
      typeof b.eltern === 'string'
        ? b.eltern
            .trim()
            .toLowerCase()
            .replace(/^(punkt|ms|stelle):/, '')
        : '';
    const e = ctx.punkte.find((p) => p.key === eltern);
    if (!e) return { error: `eltern ${eltern}: diesen Punkt gibt es nicht` };
    // No loop: walking up from the parent never reaches this key.
    const seen = new Set<string>();
    for (let c: Punkt | undefined = e; c; c = c.eltern ? ctx.punkte.find((p) => p.key === c!.eltern) : undefined) {
      // Also a parent named by board.json that does not exist yet: it would be this point (P1b).
      if (c.key === key || c.eltern === key) return { error: `eltern ${eltern}: das wäre ein Kreis` };
      if (seen.has(c.key)) break;
      seen.add(c.key);
    }
    // A sub-point lives in its parent's area unless it names its own.
    bereich ??= e.bereich;
  }
  let ort: Punkt['ort'] = null;
  if (b.ort !== undefined && b.ort !== null) {
    const o = isObj(b.ort) ? b.ort : {};
    const x = Number(o.x);
    const y = Number(o.y);
    const karte = typeof o.karte === 'string' && /^[a-z0-9_.-]{1,64}$/.test(o.karte) ? o.karte : null;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !karte) return { error: 'ort: {x, y, karte}' };
    ort = { x, y, karte };
  }
  const zustand = b.zustand === undefined || b.zustand === null ? null : oneLine(b.zustand, ZUSTAND_MAX + 1);
  if (zustand && zustand.length > ZUSTAND_MAX) return { error: `zustand: höchstens ${ZUSTAND_MAX} Zeichen` };
  const quelle = oneLine(b.quelle, QUELLE_MAX);
  // Topic fields (v4). Unsent = as they are; a topic only on a milestone or sub-point.
  if (b.thema !== undefined && typeof b.thema !== 'boolean') return { error: 'thema: true oder false' };
  const thema = b.thema ?? alt?.thema ?? false;
  if (thema && !THEMA_ARTEN.includes(art as PunktArt))
    return { error: `thema: nur bei art ${THEMA_ARTEN.join(' oder ')}, nicht bei ${String(art)}` };
  let alias = alt?.alias ?? [];
  if (b.alias !== undefined) {
    const a = normAlias(b.alias, key, ctx.punkte);
    if ('error' in a) return a;
    alias = a.alias;
  }
  let joe = alt?.joe ?? [];
  if (b.joe !== undefined) {
    if (!Array.isArray(b.joe)) return { error: 'joe: eine Liste von Verweisen' };
    if (b.joe.length > JOE_REFS_MAX) return { error: `joe: höchstens ${JOE_REFS_MAX} Verweise` };
    const out: string[] = [];
    for (const r of b.joe) {
      const n = normJoeRef(r);
      if ('error' in n) return n;
      const g = ctx.joeRef ? ctx.joeRef(n.ref) : n;
      if ('error' in g) return g;
      if (!out.includes(g.ref)) out.push(g.ref);
    }
    joe = out;
  }
  if (!thema && (alias.length || joe.length) && (b.alias !== undefined || b.joe !== undefined))
    return { error: 'alias und joe gibt es nur bei einem Thema (thema: true)' };
  return {
    key,
    art: art as PunktArt,
    name,
    bereich,
    eltern,
    ort,
    zustand,
    quelle,
    thema,
    alias: thema ? alias : [],
    joe: thema ? joe : [],
  };
}

/** The aliases of a topic: 2-40 characters on one line, at most 12, unique in the project without regard to case. */
function normAlias(raw: unknown, key: string, punkte: readonly Punkt[]): { alias: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'alias: eine Liste von Wörtern' };
  if (raw.length > ALIAS_MAX) return { error: `alias: höchstens ${ALIAS_MAX} Wörter` };
  const out: string[] = [];
  for (const r of raw) {
    if (typeof r !== 'string' || /[\n\r\t]/.test(r)) return { error: 'alias: jedes Wort in einer Zeile' };
    const t = r.replace(/\s+/g, ' ').trim();
    if (t.length < ALIAS_MIN_CHARS || t.length > ALIAS_MAX_CHARS)
      return { error: `alias „${t}“: ${ALIAS_MIN_CHARS} bis ${ALIAS_MAX_CHARS} Zeichen` };
    if (out.some((x) => x.toLowerCase() === t.toLowerCase()))
      return { error: `alias „${t}“ steht doppelt in der Liste` };
    const fremd = punkte.find(
      (p) => p.key !== key && p.thema && p.alias.some((a) => a.toLowerCase() === t.toLowerCase())
    );
    if (fremd) return { error: `alias „${t}“ gehört schon zum Thema „${fremd.name}“` };
    out.push(t);
  }
  return { alias: out };
}

/** board.json's milestones as points (the start list). */
export function startPunkte(p: Pick<BoardProject, 'meilensteine'>): Punkt[] {
  return p.meilensteine.map((m) => ({
    key: m.key,
    art: 'meilenstein',
    name: m.name,
    bereich: m.bereich,
    eltern: m.eltern ?? null,
    ort: null,
    zustand: m.zustand ?? null,
    autor: null,
    quelle: m.quelle,
    ts: null,
    aus: 'board.json',
    thema: false,
    alias: [],
    joe: [],
  }));
}

export class PunktStore {
  private readonly punkteFiles = new Map<string, JsonlFile<PunktZeile>>();
  private readonly bezFiles = new Map<string, JsonlFile<BeziehungZeile>>();
  private readonly stimmtFiles = new Map<string, JsonlFile<StimmtZeile>>();
  private readonly now: () => Date;

  constructor(
    private readonly root: string = dataPath('board'),
    options: { now?: () => Date } = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  private punkteFile(projekt: string): JsonlFile<PunktZeile> {
    let f = this.punkteFiles.get(projekt);
    if (!f)
      this.punkteFiles.set(
        projekt,
        (f = new JsonlFile(join(projektDir(this.root, projekt), 'punkte.jsonl'), isPunktZeile))
      );
    return f;
  }

  private bezFile(projekt: string): JsonlFile<BeziehungZeile> {
    let f = this.bezFiles.get(projekt);
    if (!f)
      this.bezFiles.set(
        projekt,
        (f = new JsonlFile(join(projektDir(this.root, projekt), 'beziehungen.jsonl'), isBeziehungZeile))
      );
    return f;
  }

  private stimmtFile(projekt: string): JsonlFile<StimmtZeile> {
    let f = this.stimmtFiles.get(projekt);
    if (!f)
      this.stimmtFiles.set(
        projekt,
        (f = new JsonlFile(join(projektDir(this.root, projekt), 'stimmt.jsonl'), isStimmtZeile))
      );
    return f;
  }

  /** Every "Stimmt so" line of a project that counts: written by Joe's browser click (`quelle` browser-ui). */
  stimmtZeilen(projekt: string): StimmtZeile[] {
    return this.stimmtFile(projekt)
      .rows()
      .filter((z) => z.quelle === 'browser-ui');
  }

  /** Every "Stimmt so" line, also old ones without origin (the history shows them as such, never as Joe's click). */
  stimmtAlle(projekt: string): StimmtZeile[] {
    return this.stimmtFile(projekt).rows();
  }

  /** The stored lines of one point, oldest first (its history: created, renamed, moved). */
  zeilenVon(projekt: string, key: string): PunktZeile[] {
    return this.punkteFile(projekt)
      .rows()
      .filter((z) => z.key === key);
  }

  /** The `fassung` of the newest "Stimmt so" of a node, or null. A line without `browser-ui` is no click of Joe's. */
  stimmtFassung(projekt: string, knoten: string): string | null {
    const rows = this.stimmtZeilen(projekt);
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].knoten === knoten) return rows[i].fassung;
    return null;
  }

  /** Joe's click. Only the route that checked the browser marker calls this; it records how the request came. */
  setStimmt(projekt: string, knoten: string, fassung: string, weg?: KlickWeg): StimmtZeile {
    const z: StimmtZeile = {
      v: 1,
      ts: this.now().toISOString(),
      knoten,
      nutzer: 'joe',
      fassung,
      quelle: 'browser-ui',
      ...(weg ? { weg } : {}),
    };
    this.stimmtFile(projekt).append(z);
    return z;
  }

  /** The project's points: board.json's start list, then punkte.jsonl (newest line per key; board.json wins). */
  punkte(projekt: string, start: readonly Punkt[]): Punkt[] {
    const out = new Map<string, Punkt>(start.map((p) => [p.key, p]));
    for (const z of this.punkteFile(projekt).rows()) {
      if (out.get(z.key)?.aus === 'board.json') continue;
      out.set(z.key, {
        key: z.key,
        art: z.art,
        name: z.name,
        bereich: z.bereich ?? null,
        eltern: z.eltern ?? null,
        ort: z.ort ?? null,
        zustand: z.zustand ?? null,
        autor: z.autor ?? null,
        quelle: z.quelle ?? null,
        ts: z.ts,
        aus: 'punkte',
        thema: z.thema === true,
        alias: Array.isArray(z.alias) ? z.alias.filter((a): a is string => typeof a === 'string') : [],
        joe: Array.isArray(z.joe) ? z.joe.filter((a): a is string => typeof a === 'string') : [],
      });
    }
    return [...out.values()];
  }

  /** Set a point (a new key, or a newer line for a key of punkte.jsonl). Unchanged → not written. */
  setPunkt(
    projekt: string,
    n: PunktNorm,
    autor: BoardAutor | null,
    start: readonly Punkt[]
  ): { punkt: Punkt; neu: boolean } {
    const alt = this.punkte(projekt, start).find((p) => p.key === n.key);
    if (alt?.aus === 'board.json') throw new BoardInputError(`${n.key} steht in board.json`);
    const same =
      alt &&
      alt.art === n.art &&
      alt.name === n.name &&
      alt.bereich === n.bereich &&
      alt.eltern === n.eltern &&
      JSON.stringify(alt.ort) === JSON.stringify(n.ort) &&
      alt.zustand === n.zustand &&
      alt.quelle === n.quelle &&
      alt.thema === n.thema &&
      JSON.stringify(alt.alias) === JSON.stringify(n.alias) &&
      JSON.stringify(alt.joe) === JSON.stringify(n.joe);
    if (same) return { punkt: alt, neu: false };
    const z: PunktZeile = { v: 1, ts: this.now().toISOString(), ...n, autor };
    this.punkteFile(projekt).append(z);
    return { punkt: this.punkte(projekt, start).find((p) => p.key === n.key)!, neu: !alt };
  }

  /** Relations still in force (taken-back ones left out), confirmations applied, in file order. */
  beziehungen(projekt: string): Beziehung[] {
    const out = new Map<string, Beziehung>();
    for (const z of this.bezFile(projekt).rows()) {
      if ('loesch' in z) out.delete(z.loesch);
      else if ('bestaetigt' in z) {
        const b = out.get(z.bestaetigt);
        if (b) b.bestaetigt = { autor: z.autor, ts: z.ts, ...(z.klick ? { klick: z.klick } : {}) };
      } else if (z.abgelehnt === true) {
        continue; // a rejected proposal (v4b): not a relation, see abgelehnt()
      } else if (z.herkunft === 'text') {
        continue; // text relations are derived when reading, never stored: a stored one is foreign
      } else
        out.set(z.id, {
          id: z.id,
          ts: z.ts,
          von: z.von,
          nach: z.nach,
          art: z.art,
          herkunft: z.herkunft,
          quelle: z.quelle ?? null,
          warum: z.warum ?? null,
          autor: z.autor ?? null,
          bestaetigt: null,
          ...(z.klick ? { klick: z.klick } : {}),
        });
    }
    return [...out.values()];
  }

  /** The ids of the proposals a lead rejected (they are not proposed again). */
  abgelehnt(projekt: string): Set<string> {
    const out = new Set<string>();
    for (const z of this.bezFile(projekt).rows()) if ('abgelehnt' in z && z.abgelehnt === true) out.add(z.id);
    return out;
  }

  /** Write down that a proposal was rejected; it is no relation and never shows in the tree. */
  ablehnen(
    projekt: string,
    v: { id: string; von: string; nach: string; art: string; quelle: string | null },
    autor: BoardAutor | null,
    klick?: PunktKlick
  ): void {
    this.bezFile(projekt).append({
      v: 1,
      id: v.id,
      ts: this.now().toISOString(),
      von: v.von,
      nach: v.nach,
      art: v.art,
      herkunft: 'berechnet',
      quelle: v.quelle,
      warum: null,
      autor,
      ...(klick ? { klick } : {}),
      abgelehnt: true,
    });
  }

  /** Relations touching a reference (as von or nach). */
  beziehungenZu(projekt: string, ref: string): Beziehung[] {
    return this.beziehungen(projekt).filter((b) => b.von === ref || b.nach === ref);
  }

  /**
   * Add a relation. The same von+art+nach in force is the existing one; when that is an unconfirmed
   * proposal and this writer writes directly, it is confirmed instead (no second line).
   */
  addBeziehung(
    projekt: string,
    x: {
      von: string;
      nach: string;
      art: string;
      herkunft: BeziehungHerkunft;
      quelle: string | null;
      warum: string | null;
      klick?: PunktKlick;
    },
    autor: BoardAutor | null
  ): { beziehung: Beziehung; neu: boolean; bestaetigt?: boolean } {
    if (x.von === x.nach) throw new BoardInputError('von und nach sind gleich');
    const same = this.beziehungen(projekt).find((b) => b.von === x.von && b.nach === x.nach && b.art === x.art);
    if (same) {
      // Only Joe, the coordinator or a lead confirm (never an agent's own card, never a computed one).
      const direkt = x.herkunft === 'joe' || x.herkunft === 'board';
      if (!gilt(same) && direkt) {
        this.bestaetigen(projekt, same.id, autor);
        return { beziehung: this.beziehungen(projekt).find((b) => b.id === same.id)!, neu: false, bestaetigt: true };
      }
      return { beziehung: same, neu: false };
    }
    const z = { v: 1 as const, id: randomUUID(), ts: this.now().toISOString(), ...x, autor };
    this.bezFile(projekt).append(z);
    return { beziehung: { ...z, bestaetigt: null }, neu: true };
  }

  bestaetigen(projekt: string, id: string, autor: BoardAutor | null, klick?: PunktKlick): Beziehung {
    const b = this.beziehungen(projekt).find((r) => r.id === id);
    if (!b) throw new BoardInputError(`Beziehung ${id} gibt es nicht (mehr)`);
    if (gilt(b)) return b;
    this.bezFile(projekt).append({
      v: 1,
      id: randomUUID(),
      ts: this.now().toISOString(),
      bestaetigt: id,
      autor,
      ...(klick ? { klick } : {}),
    });
    return this.beziehungen(projekt).find((r) => r.id === id)!;
  }

  loeschen(projekt: string, id: string, autor: BoardAutor | null): boolean {
    if (!this.beziehungen(projekt).some((r) => r.id === id)) return false;
    this.bezFile(projekt).append({ v: 1, id: randomUUID(), ts: this.now().toISOString(), loesch: id, autor });
    return true;
  }
}

/** Who writes: Joe (UI), the coordinator, an area's lead, or another session. */
export type Rolle = 'joe' | 'koordinator' | 'leitung' | 'agent';

/**
 * The herkunft of a relation this role writes (see the file header). A computed one (script,
 * export) is always `berechnet`, whoever sends it and from whatever card: it counts only once a
 * lead confirms it (Joe's word: "als Vorschlag").
 */
export function herkunftFuer(rolle: Rolle, vonEigenerKarte: boolean, berechnet = false): BeziehungHerkunft {
  if (berechnet) return 'berechnet';
  if (rolle === 'joe') return 'joe';
  if (rolle === 'koordinator' || rolle === 'leitung') return 'board';
  return vonEigenerKarte ? 'agent' : 'vorschlag';
}

/** The area of a point (its own, else up its parents). */
/**
 * Whether a point's `eltern` counts in the tree (P1b K3, Review Eltern-Bereich K1): null = it counts; else why
 * not (`grund` null: the parent does not exist). It does not count when the chain above loops, or when the point
 * names an area of its own and the parent's area (the first one named up its chain, as bereichVonPunkt reads it)
 * is another. `bereiche`: the project's areas; others are ignored on either side (absent: every area counts).
 * The tree and the history's ancestors use this one rule.
 */
export function elternGrund(
  p: Punkt,
  byKey: ReadonlyMap<string, Punkt>,
  bereiche?: ReadonlySet<string>
): { grund: string | null } | null {
  if (!p.eltern) return null;
  if (!byKey.has(p.eltern)) return { grund: null };
  let elternBereich: string | null = null;
  const seen = new Set<string>([p.key]);
  for (let q = byKey.get(p.eltern); q; q = q.eltern ? byKey.get(q.eltern) : undefined) {
    if (seen.has(q.key))
      return {
        grund:
          q.key === p.key
            ? `eltern ${p.eltern}: das wäre ein Kreis`
            : `eltern ${p.eltern}: die Kette darüber läuft in einen Kreis`,
      };
    seen.add(q.key);
    elternBereich ??= q.bereich;
  }
  const echt = (b: string | null): b is string => !!b && (!bereiche || bereiche.has(b));
  if (echt(p.bereich) && echt(elternBereich) && elternBereich !== p.bereich)
    return { grund: `eltern ${p.eltern} liegt im Bereich ${elternBereich}, dieser Punkt in ${p.bereich}` };
  return null;
}

/**
 * F1 (fahrzeug-abnahme, Nachtrag 7, W5): a sub-point WITHOUT `thema` whose parent point is a milestone with an area. The check points of the
 * matrix "Abgenommener Stand" are such points. A topic gets no comments and no look this way (as before); its profile is `traegtProfil`'s
 * v4 branch. ONE function: `traegtProfil` and `kommentarPunktVon` both ask it.
 */
export function unterpunktUnterMeilenstein(
  p: Pick<Punkt, 'art' | 'thema' | 'eltern'>,
  punkte: readonly Pick<Punkt, 'key' | 'art' | 'bereich' | 'eltern'>[]
): boolean {
  if (p.art !== 'unterpunkt' || p.thema) return false;
  const eltern = p.eltern ? punkte.find((x) => x.key === p.eltern) : undefined;
  return !!eltern && eltern.art === 'meilenstein' && !!bereichVonPunkt(eltern.key, punkte as readonly Punkt[]);
}

/**
 * Which points carry a profile (`punktMeilenstein`): a milestone, a sub-point that is a topic (v4), or a sub-point under a milestone with an
 * area. Comments and the look use `unterpunktUnterMeilenstein` for the sub-points (a topic alone gets no comments).
 */
export function traegtProfil(
  p: Pick<Punkt, 'art' | 'thema' | 'eltern'>,
  punkte: readonly Pick<Punkt, 'key' | 'art' | 'bereich' | 'eltern'>[]
): boolean {
  return p.art === 'meilenstein' || (p.art === 'unterpunkt' && !!p.thema) || unterpunktUnterMeilenstein(p, punkte);
}

export function bereichVonPunkt(key: string, punkte: readonly Punkt[]): string | null {
  const seen = new Set<string>();
  for (let p = punkte.find((x) => x.key === key); p && !seen.has(p.key); ) {
    if (p.bereich) return p.bereich;
    seen.add(p.key);
    const e = p.eltern;
    p = e ? punkte.find((x) => x.key === e) : undefined;
  }
  return null;
}
