/**
 * @fileoverview Proposed relations from words (downstream, Randalix fork; Projektbaum v4b, §10). Pure.
 *
 * A card's title, or a card decision's question, that names a topic by its name or one of its
 * aliases (whole words, without regard to case) proposes `karte:<uuid> → punkt:<topic>` or
 * `entscheid:<id> → punkt:<topic>`, kind `bezieht_sich_auf`, origin `berechnet`. A proposal is never
 * stored while it is one: its id is stable (`ber:<sha1 of von|nach|art>`), it counts for the tree
 * and "Fragen dazu" only once a lead confirmed it (the server then writes a real line), and a
 * rejected one is written down so it does not come back.
 */

import { createHash } from 'node:crypto';

export const VORSCHLAG_ART = 'bezieht_sich_auf';
export const VORSCHLAEGE_MAX = 300;
export const VORSCHLAG_WORT_MIN = 2;

/** The stable id of a proposal. */
export function berId(von: string, nach: string, art: string = VORSCHLAG_ART): string {
  return `ber:${createHash('sha1').update(`${von}|${nach}|${art}`).digest('hex')}`;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The first of `woerter` that stands in `text` as a whole word (a letter or digit on neither
 * side), longest word first; null for none. Words under two characters never match.
 */
export function findeTreffer(text: string, woerter: readonly string[]): string | null {
  const sorted = [...woerter].filter((w) => w.trim().length >= VORSCHLAG_WORT_MIN).sort((a, b) => b.length - a.length);
  for (const w of sorted) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(w.trim())}(?![\\p{L}\\p{N}_])`, 'iu');
    if (re.test(text)) return w;
  }
  return null;
}
