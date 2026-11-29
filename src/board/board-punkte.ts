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
 * (`leitung` in board.json) write directly. A lead only where every end lies in an area it leads;
 * a card's area counts as unknown, since its milestone is set by the card's own writers (Review
 * W2). Any other session's relation is a proposal (herkunft vorschlag) until a lead confirms it —
 * except one from a card of its own (`von karte:…`, the session owns the card or is of its
 * department, Review W1): a card's own references are its agents' business (herkunft agent). A
 * computed relation (`berechnet`, script or export) is always a proposal, from any card and any
 * writer. Points are set by Joe, the coordinator and the lead of the point's area only — the area
 * it has, the one it gets and its parent's (Review W3).
 */

import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/instance.js';
import { projektDir } from './board-paths.js';
import { BoardInputError } from './board-store.js';
import type { BoardProject } from './board-projects.js';

export const PUNKT_ARTEN = ['meilenstein', 'unterpunkt', 'stelle', 'punkt'] as const;
export type PunktArt = (typeof PUNKT_ARTEN)[number];
export const PUNKT_KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const ZUSTAND_MAX = 40;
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
}

export type BeziehungHerkunft = 'board' | 'joe' | 'agent' | 'berechnet' | 'vorschlag';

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
  bestaetigt: { autor: BoardAutor | null; ts: string } | null;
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
class JsonlFile<T> {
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
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(row)}\n`);
    this.slot = null;
  }
}

interface PunktZeile {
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
}

type BeziehungZeile =
  | ({ v: 1 } & Omit<Beziehung, 'bestaetigt'>)
  | { v: 1; id: string; ts: string; loesch: string; autor: BoardAutor | null }
  | { v: 1; id: string; ts: string; bestaetigt: string; autor: BoardAutor | null };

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
}

export type PunktNorm = Omit<PunktZeile, 'v' | 'ts' | 'autor'>;

/** A point as written, checked against the project's areas and points; or an error in German. */
export function normalizePunkt(
  b: PunktInput,
  ctx: { bereiche: readonly string[]; punkte: readonly Punkt[] }
): PunktNorm | { error: string } {
  const key = typeof b.key === 'string' ? b.key.trim().toLowerCase() : '';
  if (!PUNKT_KEY_RE.test(key)) return { error: 'key: a-z, 0-9, . _ -, höchstens 64 Zeichen, z.B. lv-06-hafen' };
  const art = b.art === undefined ? 'punkt' : b.art;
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
      if (c.key === key) return { error: `eltern ${eltern}: das wäre ein Kreis` };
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
  return { key, art: art as PunktArt, name, bereich, eltern, ort, zustand, quelle };
}

/** board.json's milestones as points (the start list). */
export function startPunkte(p: Pick<BoardProject, 'meilensteine'>): Punkt[] {
  return p.meilensteine.map((m) => ({
    key: m.key,
    art: 'meilenstein',
    name: m.name,
    bereich: m.bereich,
    eltern: null,
    ort: null,
    zustand: null,
    autor: null,
    quelle: m.quelle,
    ts: null,
    aus: 'board.json',
  }));
}

export class PunktStore {
  private readonly punkteFiles = new Map<string, JsonlFile<PunktZeile>>();
  private readonly bezFiles = new Map<string, JsonlFile<BeziehungZeile>>();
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
      alt.quelle === n.quelle;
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
        if (b) b.bestaetigt = { autor: z.autor, ts: z.ts };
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
        });
    }
    return [...out.values()];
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

  bestaetigen(projekt: string, id: string, autor: BoardAutor | null): Beziehung {
    const b = this.beziehungen(projekt).find((r) => r.id === id);
    if (!b) throw new BoardInputError(`Beziehung ${id} gibt es nicht (mehr)`);
    if (gilt(b)) return b;
    this.bezFile(projekt).append({ v: 1, id: randomUUID(), ts: this.now().toISOString(), bestaetigt: id, autor });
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
