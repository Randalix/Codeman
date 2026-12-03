/**
 * @fileoverview The project tree (Baum 6a; downstream, Randalix fork): an outline of the whole
 * project, read only. Pure: derived from the project map, the points, the relations and the cards.
 *
 *   Bereich → Meilenstein → Punkt / Unterpunkt (`eltern`) → Karten
 *
 * - A card has ONE main place, its milestone (`haupt: true`). A card that a relation ties to a
 *   point also shows under that point, marked as a reference (`haupt: false`), never counted.
 * - Every relation (`beziehungen.jsonl`, taken-back ones are already gone) becomes a ↗ row at BOTH
 *   ends: kind name, origin, confirmed or not, the other end's id and name.
 * - Finished cards (also "erledigt, aus TW") and places with the state `behoben` are folded into
 *   a group node with a counter ("54 behoben"); a TW card carries no more than its title here and
 *   is read in full only when opened.
 * - Places on the map (`art stelle`, or area `stellen`) form the area "Stellen auf der Karte".
 */

import type { BoardProject } from './board-projects.js';
import type { ProjectMap } from './board-map.js';
import type { Beziehung, Punkt } from './board-punkte.js';
import { elternGrund, gilt } from './board-punkte.js';
import type { TextStand } from './board-thema.js';
import { MAX_ORDNER_TIEFE, ordnerKey, type Ordnung } from './board-ordnung.js';

export const STELLEN_BEREICH = 'stellen';
export const OHNE_BEREICH = 'ohne-bereich';
/** A place in this state is folded away ("n behoben"). */
export const ZUSTAND_BEHOBEN = 'behoben';

export interface BaumKarte {
  task: string;
  title: string;
  category: string;
  abt: string | null;
  erledigt: boolean;
  /** An imported finished Taskwarrior card: title only, read in full when opened. */
  erledigtTw: boolean;
  /** Its milestone key (the map's placement), the card's main place. */
  meilenstein: string | null;
  /** Something waits for Joe (the card's `wartet`: an open approval request or an open decision). */
  wartet?: boolean;
}

export interface BaumBezug {
  id: string;
  /** `aus`: this node is the relation's `von`; `ein`: its `nach`. */
  richtung: 'aus' | 'ein';
  art: string;
  artName: string;
  /** The other end as a reference (`punkt:<key>`, `karte:<uuid>`, `bereich:<key>`, `entscheid:<id>`, `wiki:<path>`). */
  ziel: string;
  zielName: string;
  /** The tree node the other end jumps to, or null (a decision, a wiki page, an unknown end). */
  zielKnoten: string | null;
  herkunft: Beziehung['herkunft'];
  bestaetigt: boolean;
  warum: string | null;
}

export type BaumArt =
  | 'bereich'
  | 'meilenstein'
  | 'punkt'
  | 'unterpunkt'
  | 'stelle'
  | 'karte'
  | 'gruppe'
  /** A folder of the order layer (board-ordnung.ts). */
  | 'ordner'
  /** A ↗ row: a stored link into a folder (`ablage:<id>`), or under a point for a node that lives in a folder (`heim:<id>`). */
  | 'verweis';

export interface BaumKnoten {
  /** Unique in the tree: the node id, plus `~<parent id>` for a card shown as a reference. */
  key: string;
  /** The jump target: `bereich:<key>`, `punkt:<key>`, `karte:<uuid>`. A reference copy has its card's id. */
  id: string;
  art: BaumArt;
  name: string;
  /** Milestone or card state in a word, a place's `zustand`. */
  status: string | null;
  /** A card: true at its milestone, false under a point it is only related to. */
  haupt: boolean;
  /** A point node: the point's own kind as stored (`thema`, `meilenstein`, …), never mapped; null for areas, cards, groups. */
  punktArt: string | null;
  /** The kind in words for the view: the project's name for it, else the kind with spaces for `_`. */
  artName: string | null;
  /** A topic (v4): a point with its own text, aliases and Joe's words. */
  thema: boolean;
  /** A topic's text state (`entwurf`, `luecke`, `joe_ok`); null for everything that is no topic. */
  textStand: TextStand | null;
  /** A group: what it folds (`erledigt`, `behoben`). */
  gruppe: 'erledigt' | 'behoben' | null;
  /** Folded groups carry their count. */
  anzahl: number;
  /** An imported finished card (details load when opened). */
  erledigtTw: boolean;
  /** Main cards below this node, not counting folded ones: [open, finished]. */
  zaehler: { offen: number; erledigt: number };
  bezuege: BaumBezug[];
  kinder: BaumKnoten[];
  // Order layer (only set when there is an order; the tree without one stays as it was).
  /** A folder that is still a proposal. */
  vorschlag?: true;
  /** The "Sonstiges" folder: always last. */
  sonstiges?: true;
  /** Placed by the takeover and not checked yet ("? prüfen"). */
  unsicher?: true;
  /** A ↗ row: the node it stands for. */
  ziel?: string;
  /** A `heim:` row: the folder its node lives in. */
  heimat?: string;
  /** The folders a node is linked into besides its home. */
  liegtAuch?: string[];
  /** A folder: open cards below it that wait for Joe (category joe). */
  wartet?: number;
  /** A point: how many of its children live in folders. */
  inOrdnern?: number;
  /** A point whose `eltern` does not count (a loop, or the parent lies in another area): why (P1b K3). */
  elternKonflikt?: string;
  /** A point whose `zustand` begins with "abgelöst" (C-2, C3e): the state as text; the browser dims the node (it stays clickable). */
  abgeloest?: string;
}

export interface Baum {
  projekt: string;
  name: string;
  /** Area nodes in map order, then "Stellen auf der Karte" and "ohne Bereich" when they have content. */
  wurzeln: BaumKnoten[];
  /** Counts for the head line. */
  summe: { punkte: number; karten: number; bezuege: number; stellen: number };
  /** Homes, folders and links of the order layer that do not fit the tree (they are left out). */
  ordnungKonflikte?: { knoten: string; grund: string }[];
  /** Points whose parent does not count; they stand under their own area (P1b K3). */
  elternKonflikte?: { knoten: string; grund: string }[];
}

export interface BaumInput {
  projekt: Pick<BoardProject, 'key' | 'name' | 'bereiche' | 'bezugsarten'> & {
    /** Names for point kinds a project defines (`{ key, name }`); a kind without one shows its key. */
    punktArten?: readonly { key: string; name: string }[];
  };
  map: Pick<ProjectMap, 'bereiche' | 'ohneBereich'>;
  punkte: readonly Punkt[];
  beziehungen: readonly Beziehung[];
  karten: readonly BaumKarte[];
  /** The text state per topic (point key); a topic without an entry reads as `luecke`. */
  textStand?: ReadonlyMap<string, TextStand>;
  /** The order layer (board-ordnung.ts); without it the tree is exactly the tree of before. */
  ordnung?: Ordnung;
}

const neu = (key: string, id: string, art: BaumArt, name: string, extra: Partial<BaumKnoten> = {}): BaumKnoten => ({
  key,
  id,
  art,
  name,
  status: null,
  punktArt: null,
  artName: null,
  thema: false,
  textStand: null,
  haupt: true,
  gruppe: null,
  anzahl: 0,
  erledigtTw: false,
  zaehler: { offen: 0, erledigt: 0 },
  bezuege: [],
  kinder: [],
  ...extra,
});

/** The words for a point's kind: the project's name, the two plain levels, else the key with spaces. */
function punktArtName(p: Punkt, projekt: BaumInput['projekt']): string {
  const own = projekt.punktArten?.find((x) => x.key === p.art)?.name;
  if (own) return own;
  if (p.art === 'punkt') return p.eltern ? 'Unterpunkt' : 'Punkt';
  if (p.art === 'unterpunkt') return 'Unterpunkt';
  if (p.art === 'meilenstein') return 'Meilenstein';
  if (p.art === 'stelle') return 'Stelle';
  return String(p.art).replace(/_/g, ' ');
}

export function deriveBaum(input: BaumInput): Baum {
  const { projekt, map } = input;
  const bez = input.beziehungen;

  // 1. The points: the project's own, plus milestones only the map knows (Taskwarrior ones).
  const punkte = new Map<string, Punkt>(input.punkte.map((p) => [p.key, p]));
  const msStatus = new Map<string, string>();
  for (const ms of [...map.bereiche.flatMap((b) => b.meilensteine), ...map.ohneBereich.meilensteine]) {
    msStatus.set(ms.key, ms.status);
    if (!punkte.has(ms.key))
      punkte.set(ms.key, {
        key: ms.key,
        art: 'meilenstein',
        name: ms.name,
        bereich: ms.bereich,
        eltern: null,
        ort: null,
        zustand: null,
        autor: null,
        quelle: ms.quelle,
        ts: null,
        aus: 'board.json',
        thema: false,
        alias: [],
        joe: [],
      });
  }

  // 2. Areas, in map order; "Stellen auf der Karte" and "ohne Bereich" are added when needed.
  const bereichKeys = new Set(projekt.bereiche.map((b) => b.key));
  const bereichNode = new Map<string, BaumKnoten>();
  for (const b of projekt.bereiche)
    bereichNode.set(b.key, neu(`bereich:${b.key}`, `bereich:${b.key}`, 'bereich', b.name));
  // A point without an area that holds places (the "Absturzstellen" point) belongs with them.
  const mitStellen = new Set<string>();
  for (const p of punkte.values()) {
    if (p.art !== 'stelle') continue;
    const seen = new Set<string>();
    for (
      let q = p.eltern ? punkte.get(p.eltern) : undefined;
      q && !seen.has(q.key);
      q = q.eltern ? punkte.get(q.eltern) : undefined
    ) {
      seen.add(q.key);
      mitStellen.add(q.key);
    }
  }
  const wurzelVon = (p: Punkt): string => {
    if (p.art === 'stelle' || p.bereich === STELLEN_BEREICH || (!p.bereich && mitStellen.has(p.key)))
      return STELLEN_BEREICH;
    return p.bereich && bereichKeys.has(p.bereich) ? p.bereich : OHNE_BEREICH;
  };

  // 3. Point nodes.
  const knoten = new Map<string, BaumKnoten>();
  for (const p of punkte.values()) {
    const art: BaumArt =
      p.art === 'meilenstein' ? 'meilenstein' : p.art === 'stelle' ? 'stelle' : p.eltern ? 'unterpunkt' : 'punkt';
    const status = p.art === 'meilenstein' ? (msStatus.get(p.key) ?? null) : p.zustand;
    knoten.set(
      p.key,
      neu(`punkt:${p.key}`, `punkt:${p.key}`, art, p.name, {
        status,
        punktArt: p.art,
        artName: punktArtName(p, projekt),
        ...(p.thema ? { thema: true, textStand: input.textStand?.get(p.key) ?? 'luecke' } : {}),
        ...(p.zustand && /^abgelöst/i.test(p.zustand) ? { abgeloest: p.zustand } : {}),
      })
    );
  }
  const wurzelKinder = new Map<string, BaumKnoten[]>();
  const anWurzel = (w: string, k: BaumKnoten) => wurzelKinder.set(w, [...(wurzelKinder.get(w) ?? []), k]);
  const elternKonflikte: { knoten: string; grund: string }[] = [];
  for (const p of [...punkte.values()].sort((a, b) => a.key.localeCompare(b.key, 'de', { numeric: true }))) {
    const k = knoten.get(p.key)!;
    // A parent chain that loops, a missing parent, or a parent in another area (P1b K3: rights area and
    // place in the tree would part ways) puts the point under its own area instead; a loop and another
    // area come with a hint, a missing parent silently as before.
    const nein = elternGrund(p, punkte, bereichKeys);
    const parent = p.eltern && !nein ? knoten.get(p.eltern) : undefined;
    const grund = nein?.grund ?? null;
    if (grund) {
      k.elternKonflikt = grund;
      elternKonflikte.push({ knoten: k.id, grund });
    }
    if (parent) parent.kinder.push(k);
    else anWurzel(wurzelVon(p), k);
  }

  // 4. Cards: main place, then the references.
  const karteName = new Map(input.karten.map((c) => [c.task, c.title]));
  const hauptOrt = (c: BaumKarte): { parent: BaumKnoten | null; wurzel: string } => {
    const ms = c.meilenstein ? punkte.get(c.meilenstein) : undefined;
    if (ms) return { parent: knoten.get(ms.key)!, wurzel: wurzelVon(ms) };
    const bereich = projekt.bereiche.find((b) => c.abt && b.abteilungen.includes(c.abt));
    return { parent: null, wurzel: bereich?.key ?? OHNE_BEREICH };
  };
  const karteKnoten = (c: BaumKarte, haupt: boolean, key: string): BaumKnoten =>
    neu(key, `karte:${c.task}`, 'karte', c.title, {
      status: c.erledigt ? 'fertig' : c.category,
      haupt,
      erledigtTw: c.erledigtTw,
    });
  const hauptKnoten = new Map<string, BaumKnoten>();
  for (const c of input.karten) {
    const k = karteKnoten(c, true, `karte:${c.task}`);
    hauptKnoten.set(c.task, k);
    const { parent, wurzel } = hauptOrt(c);
    if (parent) parent.kinder.push(k);
    else anWurzel(wurzel, k);
  }
  // A card tied to a point by a relation also stands under that point (once), as a reference.
  const eingehaengt = new Set<string>();
  for (const b of bez) {
    for (const [karteRef, andere] of [
      [b.von, b.nach],
      [b.nach, b.von],
    ] as const) {
      if (!karteRef.startsWith('karte:') || !andere.startsWith('punkt:')) continue;
      const c = input.karten.find((x) => `karte:${x.task}` === karteRef);
      const ziel = knoten.get(andere.slice('punkt:'.length));
      if (!c || !ziel) continue;
      const main = hauptKnoten.get(c.task)!;
      if (ziel.kinder.includes(main) || eingehaengt.has(`${ziel.id}|${c.task}`)) continue;
      eingehaengt.add(`${ziel.id}|${c.task}`);
      ziel.kinder.push(karteKnoten(c, false, `karte:${c.task}~${ziel.id}`));
    }
  }

  // 5. Relations as ↗ rows at both ends.
  const artName = (a: string, rueck = false) => {
    const art = projekt.bezugsarten.find((x) => x.key === a);
    return (rueck && art?.rueck) || art?.name || a.replace(/_/g, ' ');
  };
  const knotenId = (ref: string): string | null => {
    if (ref.startsWith('punkt:')) return knoten.has(ref.slice(6)) ? ref : null;
    if (ref.startsWith('karte:')) return hauptKnoten.has(ref.slice(6)) ? ref : null;
    if (ref.startsWith('bereich:')) return bereichNode.has(ref.slice(8)) ? ref : null;
    return null;
  };
  const nameOf = (ref: string): string => {
    if (ref.startsWith('punkt:')) return punkte.get(ref.slice(6))?.name ?? ref.slice(6);
    if (ref.startsWith('karte:')) return karteName.get(ref.slice(6)) ?? ref.slice(6, 14);
    if (ref.startsWith('bereich:')) return projekt.bereiche.find((x) => x.key === ref.slice(8))?.name ?? ref.slice(8);
    if (ref.startsWith('wiki:')) return ref.slice(5);
    return ref;
  };
  const traeger = (ref: string): BaumKnoten[] => {
    if (ref.startsWith('punkt:')) {
      const k = knoten.get(ref.slice(6));
      return k ? [k] : [];
    }
    if (ref.startsWith('karte:')) {
      const k = hauptKnoten.get(ref.slice(6));
      return k ? [k] : [];
    }
    if (ref.startsWith('bereich:')) {
      const k = bereichNode.get(ref.slice(8));
      return k ? [k] : [];
    }
    return [];
  };
  for (const b of bez) {
    const row = (richtung: 'aus' | 'ein', ziel: string): BaumBezug => ({
      id: b.id,
      richtung,
      art: b.art,
      artName: artName(b.art, richtung === 'ein'),
      ziel,
      zielName: nameOf(ziel),
      zielKnoten: knotenId(ziel),
      herkunft: b.herkunft,
      bestaetigt: gilt(b),
      warum: b.warum,
    });
    for (const k of traeger(b.von)) k.bezuege.push(row('aus', b.nach));
    for (const k of traeger(b.nach)) k.bezuege.push(row('ein', b.von));
  }
  // The reference copies of a card show the same rows as its main node.
  const kopien = (k: BaumKnoten): void => {
    for (const kind of k.kinder) {
      if (kind.art === 'karte' && !kind.haupt) kind.bezuege = hauptKnoten.get(kind.id.slice(6))?.bezuege ?? [];
      kopien(kind);
    }
  };

  // 6. Fold finished cards and `behoben` places; count the open and finished main cards.
  let anzahlPunkte = 0;
  let anzahlStellen = 0;
  const falten = (k: BaumKnoten): void => {
    for (const kind of k.kinder) falten(kind);
    const erledigt = k.kinder.filter((c) => c.art === 'karte' && c.haupt && c.status === 'fertig');
    const behoben = k.kinder.filter((c) => c.art === 'stelle' && c.status === ZUSTAND_BEHOBEN);
    const gruppen: BaumKnoten[] = [];
    if (erledigt.length)
      gruppen.push(
        neu(`gruppe:${k.id}:erledigt`, `gruppe:${k.id}:erledigt`, 'gruppe', `${erledigt.length} erledigt`, {
          gruppe: 'erledigt',
          anzahl: erledigt.length,
          kinder: erledigt,
        })
      );
    if (behoben.length)
      gruppen.push(
        neu(`gruppe:${k.id}:behoben`, `gruppe:${k.id}:behoben`, 'gruppe', `${behoben.length} behoben`, {
          gruppe: 'behoben',
          anzahl: behoben.length,
          kinder: behoben,
        })
      );
    if (gruppen.length) {
      const weg = new Set([...erledigt, ...behoben]);
      k.kinder = [...k.kinder.filter((c) => !weg.has(c)), ...gruppen];
    }
  };
  const zaehlen = (k: BaumKnoten): { offen: number; erledigt: number } => {
    const z = { offen: 0, erledigt: 0 };
    for (const kind of k.kinder) {
      if (kind.art === 'karte') {
        if (!kind.haupt) continue;
        if (kind.status === 'fertig') z.erledigt++;
        else z.offen++;
        continue;
      }
      const s = zaehlen(kind);
      z.offen += s.offen;
      z.erledigt += s.erledigt;
    }
    k.zaehler = z;
    return z;
  };

  const wurzeln: BaumKnoten[] = [];
  const bauWurzel = (key: string, w: BaumKnoten | undefined, name: string): void => {
    const kinder = wurzelKinder.get(key) ?? [];
    if (!w && !kinder.length) return;
    const node = w ?? neu(`bereich:${key}`, `bereich:${key}`, 'bereich', name);
    node.kinder.push(...kinder);
    wurzeln.push(node);
  };
  for (const b of projekt.bereiche) bauWurzel(b.key, bereichNode.get(b.key), b.name);
  bauWurzel(STELLEN_BEREICH, undefined, 'Stellen auf der Karte');
  bauWurzel(OHNE_BEREICH, undefined, 'ohne Bereich');
  const wurzelName = (key: string): string =>
    key === STELLEN_BEREICH
      ? 'Stellen auf der Karte'
      : key === OHNE_BEREICH
        ? 'ohne Bereich'
        : (projekt.bereiche.find((b) => b.key === key)?.name ?? key);
  const konflikte = input.ordnung ? ordnen(wurzeln, input.ordnung, wurzelName) : null;
  // Count BEFORE folding so a folded card is still a finished card; counters never include references.
  for (const w of wurzeln) zaehlen(w);
  for (const w of wurzeln) falten(w);
  for (const w of wurzeln) kopien(w);
  if (input.ordnung) {
    const wartend = new Set(input.karten.filter((c) => c.wartet).map((c) => `karte:${c.task}`));
    for (const w of wurzeln) wartetZaehlen(w, wartend);
  }
  // The folded cards keep their place in the counters; the group node carries its own count.
  const zaehlePunkte = (k: BaumKnoten): void => {
    if (k.art !== 'bereich' && k.art !== 'karte' && k.art !== 'gruppe' && k.art !== 'ordner' && k.art !== 'verweis')
      anzahlPunkte++;
    if (k.art === 'stelle') anzahlStellen++;
    for (const c of k.kinder) zaehlePunkte(c);
  };
  for (const w of wurzeln) zaehlePunkte(w);

  return {
    projekt: projekt.key,
    name: projekt.name,
    wurzeln,
    summe: { punkte: anzahlPunkte, karten: input.karten.length, bezuege: bez.length, stellen: anzahlStellen },
    ...(konflikte?.length ? { ordnungKonflikte: konflikte } : {}),
    ...(elternKonflikte.length ? { elternKonflikte } : {}),
  };
}

const PUNKT_KNOTEN: readonly BaumArt[] = ['meilenstein', 'punkt', 'unterpunkt', 'stelle'];

/**
 * Main cards below a folder that wait for Joe: the card's `wartet` (approval request or decision), else
 * the category `wait` (an open approval request; board-flow.ts). Review b4: it once asked for 'joe'.
 */
function wartetZaehlen(k: BaumKnoten, wartend: ReadonlySet<string>): number {
  let n = 0;
  for (const c of k.kinder) {
    if (c.art === 'karte') {
      if (c.haupt && c.status !== 'fertig' && (wartend.has(c.id) || c.status === 'wait')) n++;
      continue;
    }
    n += wartetZaehlen(c, wartend);
  }
  if (k.art === 'ordner') k.wartet = n;
  return n;
}

/**
 * Lay the order layer over the built tree (before counting and folding): folders in, nodes into
 * their home folder, ↗ rows for links and for nodes that left a point, lists applied. What does not
 * fit (another area, a cycle, too deep, a gone folder) stays where the tree puts it, as a conflict.
 * Everything is resolved at a card's MAIN node, never at a reference copy (same id, other key).
 */
function ordnen(
  wurzeln: BaumKnoten[],
  o: Ordnung,
  wurzelName: (key: string) => string
): { knoten: string; grund: string }[] {
  const konflikte: { knoten: string; grund: string }[] = [];
  // 1. Where every main node stands today: its parent (null: a root) and the root key of its area.
  const lage = new Map<string, { node: BaumKnoten; parent: BaumKnoten | null; root: string }>();
  const wurzelNode = new Map<string, BaumKnoten>();
  const walk = (k: BaumKnoten, parent: BaumKnoten | null, root: string) => {
    if (k.art === 'karte' && !k.haupt) return;
    if (!lage.has(k.id)) lage.set(k.id, { node: k, parent, root });
    for (const c of k.kinder) walk(c, k, root);
  };
  for (const w of wurzeln) {
    const root = w.id.slice('bereich:'.length);
    wurzelNode.set(root, w);
    walk(w, null, root);
  }
  const wurzelVon = (key: string): BaumKnoten => {
    let w = wurzelNode.get(key);
    if (!w) {
      w = neu(`bereich:${key}`, `bereich:${key}`, 'bereich', wurzelName(key));
      wurzelNode.set(key, w);
      wurzeln.push(w);
    }
    return w;
  };

  // 2. Folders: a node each, then hung under their parent (checked: same area, no cycle, depth).
  const ordnerNode = new Map<string, BaumKnoten>();
  for (const f of o.ordner.values())
    if (!f.weg)
      ordnerNode.set(
        f.id,
        neu(f.id, f.id, 'ordner', f.name, {
          haupt: true,
          ...(f.vorschlag ? { vorschlag: true as const } : {}),
          ...(f.sonstiges ? { sonstiges: true as const } : {}),
        })
      );
  const elternOk = (key: string): string | null | false => {
    const f = o.ordner.get(key)!;
    const seen = new Set<string>([key]);
    let tiefe = 1;
    for (let e = f.eltern; e && ordnerKey(e); ) {
      const x = o.ordner.get(ordnerKey(e)!);
      if (!x || x.weg || x.bereich !== f.bereich || seen.has(x.key) || ++tiefe > MAX_ORDNER_TIEFE) return false;
      seen.add(x.key);
      e = x.eltern;
    }
    const e = f.eltern;
    if (e === null) return f.bereich === null ? null : false;
    if (e.startsWith('bereich:')) return e.slice(8) === f.bereich ? e : false;
    return e;
  };
  for (const f of o.ordner.values()) {
    if (f.weg) continue;
    const node = ordnerNode.get(f.id)!;
    let e = elternOk(f.key);
    if (e === false) {
      konflikte.push({ knoten: f.id, grund: 'Ordner passt so nicht in den Baum (Bereich, Kreis oder zu tief)' });
      e = f.bereich === null ? null : `bereich:${f.bereich}`;
    }
    if (e === null) wurzeln.push(node);
    else if (e.startsWith('bereich:')) wurzelVon(e.slice(8)).kinder.push(node);
    else ordnerNode.get(e)!.kinder.push(node);
  }

  // 3. Homes: a node moves (with everything below it) into its folder; a point keeps a ↗ row.
  for (const [knoten, h] of o.heimat) {
    if (!h.heimat || knoten.startsWith('ordner:')) continue;
    const l = lage.get(knoten);
    if (!l) continue;
    const f = o.ordner.get(ordnerKey(h.heimat) ?? '');
    const ziel = f && ordnerNode.get(f.id);
    const passt = knoten.startsWith('bereich:') ? f?.bereich === null : f?.bereich === l.root;
    if (!f || f.weg || !ziel || !passt) {
      konflikte.push({
        knoten,
        grund: !f || f.weg ? 'Ordner gibt es nicht (mehr)' : 'Ordner liegt in einem anderen Bereich',
      });
      continue;
    }
    // C-2 (C3e, Joe: "Elternpunkt gilt"): a point whose parent point counts (same area, no loop: the tree already put it under
    // that parent) stays there, whatever folder it was assigned to; the assignment is shown as a conflict, never dropped quietly.
    // A parent in another area never got here (the point stands under its own area): the folder rules as before.
    if (PUNKT_KNOTEN.includes(l.node.art) && l.parent && PUNKT_KNOTEN.includes(l.parent.art)) {
      konflikte.push({ knoten, grund: `steht im Ordner ${f.name}, gilt aber Elternpunkt ${l.parent.name}` });
      continue;
    }
    const liste = l.parent ? l.parent.kinder : wurzeln;
    const i = liste.indexOf(l.node);
    if (i >= 0) liste.splice(i, 1);
    ziel.kinder.push(l.node);
    if (h.unsicher) l.node.unsicher = true;
    if (l.parent && PUNKT_KNOTEN.includes(l.parent.art)) {
      l.parent.kinder.push(
        neu(`heim:${knoten}`, `heim:${knoten}`, 'verweis', l.node.name, { haupt: false, ziel: knoten, heimat: f.id })
      );
      l.parent.inOrdnern = (l.parent.inOrdnern ?? 0) + 1;
    }
  }

  // 4. Links: a ↗ row in the folder; the node learns where else it lies.
  for (const a of o.ablagen.values()) {
    const ziel = ordnerNode.get(a.ordner);
    const node = lage.get(a.knoten)?.node ?? ordnerNode.get(a.knoten);
    if (!ziel || !node) continue;
    if (o.heimat.get(a.knoten)?.heimat === a.ordner || ziel.kinder.includes(node)) continue;
    ziel.kinder.push(
      neu(`ablage:${a.id}`, `ablage:${a.id}`, 'verweis', node.name, {
        haupt: false,
        ziel: a.knoten,
        ...(a.unsicher ? { unsicher: true as const } : {}),
      })
    );
    node.liegtAuch = [...(node.liegtAuch ?? []), a.ordner];
  }

  // 5. Lists: the newest list first, the rest behind it as they were; "Sonstiges" last.
  const sortiere = (kinder: BaumKnoten[], liste: string[] | undefined): BaumKnoten[] => {
    let out = kinder;
    if (liste?.length) {
      const pos = new Map(liste.map((id, i) => [id, i]));
      const rang = (k: BaumKnoten) => (k.art === 'karte' && !k.haupt ? undefined : pos.get(k.id));
      const drin = kinder.filter((k) => rang(k) !== undefined).sort((a, b) => rang(a)! - rang(b)!);
      out = [...drin, ...kinder.filter((k) => rang(k) === undefined)];
    }
    if (out.some((k) => k.sonstiges)) out = [...out.filter((k) => !k.sonstiges), ...out.filter((k) => k.sonstiges)];
    return out;
  };
  const alle = (k: BaumKnoten) => {
    k.kinder = sortiere(k.kinder, o.folge.get(k.id));
    for (const c of k.kinder) alle(c);
  };
  for (const w of wurzeln) alle(w);
  const top = sortiere(wurzeln, o.folge.get('wurzel'));
  wurzeln.splice(0, wurzeln.length, ...top);
  return konflikte;
}
