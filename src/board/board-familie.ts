/**
 * @fileoverview Families and the picture board of an area (G2b; downstream, Randalix fork; seitenbaukasten-g2b-auftrag.md
 * and its Nachtrag). Pure: the tree and the milestones' own entries go in, plain data comes out.
 *
 * - A **family** is the folder (`art: 'ordner'`, the order layer) in whose list a milestone stands in the tree. Its members
 *   are the milestones directly in it (not in sub folders), in tree order. No folder: no family.
 * - The **parent type** is the member whose field `gemeinsam` is filled: the first in tree order when several are (the
 *   others get no precedence, the answer carries a `warnung`), none: a family without rules.
 * - The **tile picture** of a member: the picture of Joe's valid look approval, else the LAST part with `bildart: 'spiel'`
 *   and a picture of the NEWEST entry that has parts (older entries do not count), else none (no placeholder).
 *
 * Nothing here reads a file or a path; the caller hands over each member's entries.
 */

import type { MiniProfil } from './board-strassenprofile.js';
import type { Baum, BaumKnoten } from './board-baum.js';
import type { MsInfoEntry } from './board-ms-info.js';
import { feldWert, namedKopie } from './board-ms-info.js';
import type { LookStand } from './board-ms-look.js';

/** The most members one family answer carries. */
export const MAX_FAMILIE_MITGLIEDER = 40;
/** The most folders and milestones the area's picture board carries. */
export const MAX_TAFEL_ORDNER = 12;
export const MAX_TAFEL_MEILENSTEINE = 60;
/** The longest lead sentence of a family. */
export const LEITSATZ_MAX = 160;

export interface FamilieMitglied {
  key: string;
  titel: string;
  /** Only for a member whose page has a look stage: its OWN stage (never inherited). */
  look?: LookStand;
  /** The tile picture: a named copy of THIS member. */
  bild?: { id: string; name: string };
  /** The field `unterschied`: what this type does differently. */
  unterschied?: string;
  /** G2c: the road profile for the small cross-section of the tile (only when the type has one). */
  profil?: MiniProfil;
  /** G2c: the width of the road in metres (the chip "18 m"). */
  breite?: number;
}

export interface OrdnerRef {
  key: string;
  name: string;
}

/** The folder a milestone stands in and the milestones directly in it, in tree order. */
export interface GefundeneFamilie {
  bereich: string;
  ordner: OrdnerRef;
  mitglieder: { key: string; name: string }[];
}

// `haupt !== false`: a copy of a node in a folder (a reference row) is no member.
const istMeilenstein = (k: BaumKnoten): boolean =>
  k.art === 'meilenstein' && k.id.startsWith('punkt:') && k.haupt !== false;
const keyVon = (k: BaumKnoten): string => k.id.slice('punkt:'.length);
const mitglied = (k: BaumKnoten) => ({ key: keyVon(k), name: k.name });

/** Every folder with the area it stands in (the nearest area above it), in tree order (depth first). */
function ordnerListe(baum: Baum): { bereich: string; knoten: BaumKnoten }[] {
  const out: { bereich: string; knoten: BaumKnoten }[] = [];
  const geh = (k: BaumKnoten, bereich: string | null) => {
    const b = k.art === 'bereich' && k.id.startsWith('bereich:') ? k.id.slice('bereich:'.length) : bereich;
    if (k.art === 'ordner' && b) out.push({ bereich: b, knoten: k });
    for (const kind of k.kinder) geh(kind, b);
  };
  for (const w of baum.wurzeln) geh(w, null);
  return out;
}

/** The family of milestone `key`, or null (no folder, or it is no milestone of the tree). */
export function findeFamilie(baum: Baum, key: string): GefundeneFamilie | null {
  for (const { bereich, knoten } of ordnerListe(baum)) {
    const direkt = knoten.kinder.filter(istMeilenstein);
    if (!direkt.some((k) => keyVon(k) === key)) continue;
    return {
      bereich,
      ordner: { key: knoten.id.replace(/^ordner:/, ''), name: knoten.name },
      mitglieder: direkt.map(mitglied),
    };
  }
  return null;
}

export interface TafelStruktur {
  familien: { ordner: OrdnerRef; mitglieder: { key: string; name: string }[] }[];
  ohneOrdner: { key: string; name: string }[];
}

/** The folders of an area with their milestones, and the milestones that stand in no folder, all in tree order. */
export function tafelStruktur(baum: Baum, bereich: string): TafelStruktur {
  const familien: TafelStruktur['familien'] = [];
  for (const o of ordnerListe(baum)) {
    if (o.bereich !== bereich) continue;
    const direkt = o.knoten.kinder.filter(istMeilenstein).map(mitglied);
    if (direkt.length)
      familien.push({ ordner: { key: o.knoten.id.replace(/^ordner:/, ''), name: o.knoten.name }, mitglieder: direkt });
  }
  const knoten = baum.wurzeln.find((w) => w.art === 'bereich' && w.id === `bereich:${bereich}`);
  const ohneOrdner = (knoten?.kinder ?? []).filter(istMeilenstein).map(mitglied);
  return { familien, ohneOrdner };
}

/** The newest value of a field (non-empty), or null: the same rule as the profile's `aktuell`. */
export function feldAktuell(entries: readonly MsInfoEntry[], feld: string): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (Object.prototype.hasOwnProperty.call(e.felder, feld)) {
      const w = feldWert(e, feld);
      return typeof w === 'string' && w.trim() ? w : null;
    }
  }
  return null;
}

/**
 * The tile picture of a member (K4, K1): the approval's picture, else the last play picture of the newest entry with
 * parts. Only a named copy of THIS member counts (`namedKopie`); a schema picture never does.
 */
export function kachelBild(
  entries: readonly MsInfoEntry[],
  look: LookStand | null
): { id: string; name: string } | null {
  const kopie = (id: string) => namedKopie(entries as MsInfoEntry[], id);
  const ab = look?.abnahme;
  if (ab?.bild && kopie(ab.bild)) return { id: ab.bild, name: ab.bildName ?? '' };
  for (let i = entries.length - 1; i >= 0; i--) {
    const teile = entries[i].teile;
    if (!teile?.length) continue;
    // The newest entry that has parts decides; an older one never fills in for it.
    const spiel = [...teile].reverse().find((t) => t.bildart === 'spiel' && t.bild);
    return spiel?.bild && kopie(spiel.bild) ? { id: spiel.bild, name: spiel.name } : null;
  }
  return null;
}

/** The lead sentence of a family: the parent type's `unterschied`, else the first sentence of its `gemeinsam`; at most 160. */
export function leitsatz(unterschied: string | null, gemeinsam: string | null): string | null {
  const roh =
    unterschied?.trim() ||
    gemeinsam
      ?.trim()
      .split(/\n/)[0]
      ?.trim()
      .split(/(?<=[.!?])\s/)[0]
      ?.trim() ||
    '';
  if (!roh) return null;
  return roh.length > LEITSATZ_MAX ? `${roh.slice(0, LEITSATZ_MAX - 1)}…` : roh;
}

/** The parent type among members (key and the field's text) in tree order, and the warning when there are several. */
export function elternTyp(mitglieder: readonly { key: string; titel: string; gemeinsam: string | null }[]): {
  eltern: string | null;
  gemeinsam: string | null;
  warnung?: string;
} {
  const mit = mitglieder.filter((m) => m.gemeinsam);
  if (!mit.length) return { eltern: null, gemeinsam: null };
  const erster = mit[0];
  return {
    eltern: erster.key,
    gemeinsam: erster.gemeinsam,
    ...(mit.length > 1 ? { warnung: `Mehrere Typen tragen ‚gemeinsam‘, es gilt ${erster.titel}` } : {}),
  };
}
