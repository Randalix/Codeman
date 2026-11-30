/**
 * @fileoverview Folders and order in the project tree (downstream, Randalix fork; vertrag-ordner.md).
 *
 * A display layer over the tree, never a change of meaning: areas, milestones, a sub-point's parent,
 * relations and rights stay as they are. One append-only file per project,
 * `<data-dir>/board/projekte/<projekt>/ordnung.jsonl`; without it the tree is the tree of before.
 *
 * - A folder (`ordner:<key>`) is a shelf: a name, a parent (an area, another folder, or the top), no
 *   owner, no profile. Its area (`bereich`) is fixed when it is made: the area it was made in, or
 *   null for a folder above the areas, which holds areas and other top folders only.
 * - Every node has ONE home (`heimat`): null (where the tree puts it today) or a folder of the same
 *   area. Besides, a node may be linked into any number of folders (`ablage`); links never count.
 * - The order of a parent's children is the newest complete list (`folge`) written for it; children
 *   missing from it keep their order behind it; the "Sonstiges" folder is always last.
 *
 * `deriveOrdnung` folds the lines; whether a home is valid for a node (same area, no cycle, depth)
 * needs the tree and is decided in deriveBaum (board-baum.ts), which lists violations as conflicts.
 */

import { join } from 'node:path';
import { dataPath } from '../config/instance.js';
import { projektDir } from './board-paths.js';
import { JsonlFile, PUNKT_KEY_RE, type BoardAutor, type PunktKlick } from './board-punkte.js';

export const ORDNUNG_DATEI = 'ordnung.jsonl';
export const MAX_ORDNUNG_BYTES = 20 * 1024 * 1024;
export const MAX_ORDNER = 500;
export const MAX_ORDNER_TIEFE = 6;
export const MAX_FOLGE = 1000;
export const MAX_PLATZ_KNOTEN = 50;
export const ORDNER_NAME_MAX = 60;
export const GRUPPE_MAX = 40;
/** A node of the tree that can have a home: a point, a card, an area or a folder. */
export const ORDNUNG_KNOTEN_RE =
  /^(punkt:[a-z0-9][a-z0-9_.-]{0,63}|karte:[0-9a-f-]{36}|bereich:[a-z0-9][a-z0-9_-]{0,63}|ordner:[a-z0-9][a-z0-9_.-]{0,63})$/;
/** A parent a `folge` can be written for: any of those, or the top list (`wurzel`). */
export const FOLGE_ELTERN_RE =
  /^(wurzel|punkt:[a-z0-9][a-z0-9_.-]{0,63}|bereich:[a-z0-9][a-z0-9_-]{0,63}|ordner:[a-z0-9][a-z0-9_.-]{0,63})$/;
/** An entry of a `folge`: a node, or a stored link row (`ablage:<id>`). */
const FOLGE_EINTRAG_RE = /^(punkt:|karte:|bereich:|ordner:|ablage:)[0-9a-z_.-]{1,64}$/;

interface Basis {
  v: 1;
  id: string;
  ts: string;
  /** The session that wrote it (a hint, never proof); null for Joe's click and the import. */
  autor: BoardAutor | null;
  klick?: PunktKlick;
  /** The line this one takes back (Strg+Z): shown struck out in the trail. */
  rueck?: string;
  /** Steps that belong together (one Strg+Z takes them all back). */
  gruppe?: string;
  /** The one-time takeover of a proposal (vertrag-ordner.md §7). */
  herkunft?: 'import';
  uebernahme?: string;
}

export type OrdnungZeile = Basis &
  (
    | { t: 'ordner'; key: string; name: string; eltern: string | null; vorschlag: boolean; sonstiges?: boolean }
    | { t: 'name'; key: string; name: string }
    | {
        t: 'platz';
        knoten: string[];
        heimat: string | null;
        /** The parent the order below is for (the home, or the default parent for heimat null). */
        folgeVon: string | null;
        folge: string[];
        unsicher?: boolean;
      }
    | {
        t: 'folge';
        eltern: string;
        folge: string[];
        /** The node that moved (only it loses "? prüfen" and the import mark; review O1 W1). */
        knoten?: string;
      }
    | { t: 'ablage'; ablage: string; knoten: string; ordner: string; entfernt?: boolean; unsicher?: boolean }
    | { t: 'bestaetigt'; key: string; tief?: boolean }
    | { t: 'abgelehnt'; key: string }
    | { t: 'aufgeloest'; key: string }
    | { t: 'wieder'; key: string }
  );

export type OrdnungArt = OrdnungZeile['t'];
const ARTEN: readonly OrdnungArt[] = [
  'ordner',
  'name',
  'platz',
  'folge',
  'ablage',
  'bestaetigt',
  'abgelehnt',
  'aufgeloest',
  'wieder',
];

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const strs = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string');

/** A line as stored; a torn or foreign one is skipped (like every board JSONL file). */
export function isOrdnungZeile(x: unknown): x is OrdnungZeile {
  if (!isObj(x) || typeof x.id !== 'string' || typeof x.ts !== 'string' || !ARTEN.includes(x.t as OrdnungArt))
    return false;
  switch (x.t) {
    case 'ordner':
      return (
        typeof x.key === 'string' && typeof x.name === 'string' && (x.eltern === null || typeof x.eltern === 'string')
      );
    case 'name':
      return typeof x.key === 'string' && typeof x.name === 'string';
    case 'platz':
      return strs(x.knoten) && (x.heimat === null || typeof x.heimat === 'string') && strs(x.folge);
    case 'folge':
      return typeof x.eltern === 'string' && strs(x.folge);
    case 'ablage':
      return typeof x.ablage === 'string' && typeof x.knoten === 'string' && typeof x.ordner === 'string';
    default:
      return typeof x.key === 'string';
  }
}

export interface OrdnerStand {
  key: string;
  id: string;
  name: string;
  /** The parent as it stands (the newest home of the folder, else the parent it was made in). */
  eltern: string | null;
  /** Fixed when made: the root key of the area (`welt`, `ohne-bereich`, `stellen`), null above the areas. */
  bereich: string | null;
  vorschlag: boolean;
  sonstiges: boolean;
  /** Dissolved or rejected: gone from the tree. */
  weg: boolean;
  /** Gone by `aufgeloest` (only then `wieder` brings it back). */
  aufgeloest: boolean;
  /** Who made it: the session, or `joe` for Joe's click, or `import`. */
  von: string;
}

export interface HeimatStand {
  heimat: string | null;
  unsicher: boolean;
  zeile: string;
  /** Written by the takeover and not touched since. */
  import: boolean;
}

export interface AblageStand {
  id: string;
  knoten: string;
  ordner: string;
  unsicher: boolean;
  import: boolean;
}

export interface Ordnung {
  ordner: Map<string, OrdnerStand>;
  heimat: Map<string, HeimatStand>;
  folge: Map<string, string[]>;
  ablagen: Map<string, AblageStand>;
  zeilen: number;
}

const vonOf = (z: OrdnungZeile): string => (z.herkunft === 'import' ? 'import' : z.autor ? z.autor.session : 'joe');

/** The folder key of `ordner:<key>`, else null. */
export const ordnerKey = (ref: string | null | undefined): string | null =>
  ref && ref.startsWith('ordner:') ? ref.slice(7) : null;

/**
 * Fold the lines, oldest first, into the state: newest line per folder, home, list and link.
 * Rejecting a proposal folder sends what lies in it (and in its proposal sub-folders) back to its
 * default place; a confirmed folder inside moves up to the nearest folder still standing.
 */
export function deriveOrdnung(zeilen: readonly OrdnungZeile[]): Ordnung {
  const ordner = new Map<string, OrdnerStand>();
  const heimat = new Map<string, HeimatStand>();
  const folge = new Map<string, string[]>();
  const ablagen = new Map<string, AblageStand>();
  const bereichAus = (eltern: string | null): string | null => {
    if (!eltern) return null;
    if (eltern.startsWith('bereich:')) return eltern.slice(8);
    return ordner.get(eltern.slice(7))?.bereich ?? null;
  };
  /** The folder and every folder below it (as the tree stands now), the folder first. */
  const unter = (key: string): string[] => {
    const out = [key];
    for (let i = 0; i < out.length; i++)
      for (const o of ordner.values())
        if (!o.weg && o.eltern === `ordner:${out[i]}` && !out.includes(o.key)) out.push(o.key);
    return out;
  };
  const anfassen = (knoten: string) => {
    const h = heimat.get(knoten);
    if (h) heimat.set(knoten, { ...h, unsicher: false, import: false });
  };
  for (const z of zeilen) {
    const imp = z.herkunft === 'import';
    switch (z.t) {
      case 'ordner': {
        if (!PUNKT_KEY_RE.test(z.key) || ordner.has(z.key)) break;
        ordner.set(z.key, {
          key: z.key,
          id: `ordner:${z.key}`,
          name: z.name,
          eltern: z.eltern,
          bereich: bereichAus(z.eltern),
          vorschlag: !!z.vorschlag,
          sonstiges: !!z.sonstiges,
          weg: false,
          aufgeloest: false,
          von: vonOf(z),
        });
        break;
      }
      case 'name': {
        const o = ordner.get(z.key);
        if (o) o.name = z.name;
        break;
      }
      case 'platz': {
        for (const k of z.knoten) {
          const o = ordnerKey(k) ? ordner.get(ordnerKey(k)!) : undefined;
          if (o) {
            // A folder's parent: its newest home; heimat null is the root of its area (or the top).
            o.eltern = z.heimat ?? (o.bereich ? `bereich:${o.bereich}` : null);
            continue;
          }
          heimat.set(k, { heimat: z.heimat, unsicher: !!z.unsicher, zeile: z.id, import: imp });
        }
        if (z.folgeVon) folge.set(z.folgeVon, z.folge);
        break;
      }
      case 'folge':
        folge.set(z.eltern, z.folge);
        if (z.knoten && !imp) anfassen(z.knoten);
        break;
      case 'ablage': {
        if (z.entfernt) ablagen.delete(z.ablage);
        else
          ablagen.set(z.ablage, {
            id: z.ablage,
            knoten: z.knoten,
            ordner: z.ordner,
            unsicher: !!z.unsicher,
            import: imp,
          });
        break;
      }
      case 'bestaetigt': {
        const keys = z.tief ? unter(z.key) : [z.key];
        for (const k of keys) {
          const o = ordner.get(k);
          if (o) o.vorschlag = false;
        }
        if (z.tief) {
          const ids = new Set(keys.map((k) => `ordner:${k}`));
          for (const [k, h] of heimat) if (h.heimat && ids.has(h.heimat)) heimat.set(k, { ...h, unsicher: false });
          for (const a of ablagen.values()) if (ids.has(a.ordner)) a.unsicher = false;
        }
        break;
      }
      case 'abgelehnt': {
        const top = ordner.get(z.key);
        if (!top || !top.vorschlag) break;
        const weg = new Set<string>();
        for (const k of unter(z.key)) {
          const o = ordner.get(k)!;
          if (k === z.key || o.vorschlag) weg.add(k);
        }
        // A confirmed folder inside moves up to the nearest folder that stays (or the area).
        const bleibt = (ref: string | null): string | null => {
          let r = ref;
          while (r && ordnerKey(r) && weg.has(ordnerKey(r)!)) r = ordner.get(ordnerKey(r)!)!.eltern;
          return r;
        };
        for (const k of unter(z.key)) {
          const o = ordner.get(k)!;
          if (!weg.has(k)) o.eltern = bleibt(o.eltern);
        }
        for (const k of weg) ordner.get(k)!.weg = true;
        const ids = new Set([...weg].map((k) => `ordner:${k}`));
        for (const [k, h] of heimat) if (h.heimat && ids.has(h.heimat)) heimat.delete(k);
        for (const [id, a] of ablagen) if (ids.has(a.ordner)) ablagen.delete(id);
        break;
      }
      case 'aufgeloest': {
        const o = ordner.get(z.key);
        if (o && !o.weg) {
          o.weg = true;
          o.aufgeloest = true;
        }
        break;
      }
      case 'wieder': {
        const o = ordner.get(z.key);
        if (o && o.aufgeloest) {
          o.weg = false;
          o.aufgeloest = false;
        }
        break;
      }
    }
    // Any later step of a person on a node takes the import's "? prüfen" away.
    if (!imp && z.t === 'platz') for (const k of z.knoten) if (!z.unsicher) anfassen(k);
  }
  return { ordner, heimat, folge, ablagen, zeilen: zeilen.length };
}

/** A folder key from its name: a slug, made unique with -2, -3, … */
export function ordnerSlug(name: string, vergeben: (key: string) => boolean): string {
  const basis =
    name
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 56) || 'ordner';
  if (!vergeben(basis)) return basis;
  for (let i = 2; ; i++) if (!vergeben(`${basis}-${i}`)) return `${basis}-${i}`;
}

/** A folder name as typed: trimmed, 1–60 characters, no control characters; else an error. */
export function normOrdnerName(raw: unknown): string | { error: string } {
  if (typeof raw !== 'string') return { error: 'name: Text' };
  const n = raw.trim();
  if (!n || n.length > ORDNER_NAME_MAX) return { error: `name: 1 bis ${ORDNER_NAME_MAX} Zeichen` };
  for (let i = 0; i < n.length; i++)
    if (n.charCodeAt(i) < 0x20 || n.charCodeAt(i) === 0x7f) return { error: 'name: keine Steuerzeichen' };
  return n;
}

/** Whether an entry of a list is well formed (the server writes lists; a foreign one is dropped). */
export const folgeEintragOk = (x: string): boolean => FOLGE_EINTRAG_RE.test(x);

export class OrdnungStore {
  private readonly files = new Map<string, JsonlFile<OrdnungZeile>>();
  constructor(private readonly root: string = dataPath('board')) {}

  file(projekt: string): JsonlFile<OrdnungZeile> {
    let f = this.files.get(projekt);
    if (!f)
      this.files.set(projekt, (f = new JsonlFile(join(projektDir(this.root, projekt), ORDNUNG_DATEI), isOrdnungZeile)));
    return f;
  }

  zeilen(projekt: string): OrdnungZeile[] {
    return this.file(projekt).rows();
  }

  ordnung(projekt: string): Ordnung {
    return deriveOrdnung(this.zeilen(projekt));
  }

  /** Bytes on disk (0 without a file): the route refuses a write past MAX_ORDNUNG_BYTES. */
  bytes(projekt: string): number {
    return this.file(projekt).bytes();
  }

  append(projekt: string, zeile: OrdnungZeile): void {
    this.file(projekt).append(zeile);
  }
}
