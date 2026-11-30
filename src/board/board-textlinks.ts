/**
 * @fileoverview Links inside the text of a topic's fields (downstream, Randalix fork; Projektbaum
 * v4, §3). Pure.
 *
 *   [[m:<punkt-key>|Wort]]     a point
 *   [[k:<uuid, 8+ hex>|Wort]]  a card
 *   [[e:<id, 8+ hex>|Wort]]    a decision
 *
 * The word has 1-60 characters, no `]`, no `|`, one line. Anything else (an unknown prefix, a
 * malformed key, an empty word) stays plain text. The relations a link means are DERIVED when
 * reading, from the newest text of each field; they are never stored (`leiteTextBezuege`).
 */

import { createHash } from 'node:crypto';
import { PUNKT_KEY_RE } from './board-punkte.js';

/** A node id in the form relations use; a card or decision id may still be a prefix here. */
export type KnotenId = string;

export type TextTeil = string | { ziel: KnotenId; wort: string };

export interface TextLink {
  ziel: KnotenId;
  wort: string;
}

export const LINK_WORT_MAX = 60;
const LINK_RE = /\[\[([mke]):([^\]|\n\r]{1,80})\|([^\]|\n\r]{1,60})\]\]/g;
const HEX_ID_RE = /^[0-9a-f][0-9a-f-]{7,35}$/;

/** `m:`/`k:`/`e:` + id → a node id, or null when the id does not have the form of its kind. */
function zielOf(kind: string, id: string): KnotenId | null {
  if (kind === 'm') return PUNKT_KEY_RE.test(id) ? `punkt:${id}` : null;
  if (!HEX_ID_RE.test(id)) return null;
  return kind === 'k' ? `karte:${id}` : `entscheid:${id}`;
}

export function parseTextLinks(text: string): { teile: TextTeil[]; links: TextLink[] } {
  const teile: TextTeil[] = [];
  const links: TextLink[] = [];
  let pos = 0;
  const push = (s: string) => {
    if (!s) return;
    if (typeof teile[teile.length - 1] === 'string') teile[teile.length - 1] += s;
    else teile.push(s);
  };
  for (const m of text.matchAll(LINK_RE)) {
    const idx = m.index ?? 0;
    const wort = m[3].trim();
    const ziel = zielOf(m[1], m[2]);
    if (!ziel || !wort || wort.length > LINK_WORT_MAX) continue; // stays text
    push(text.slice(pos, idx));
    teile.push({ ziel, wort });
    links.push({ ziel, wort });
    pos = idx + m[0].length;
  }
  push(text.slice(pos));
  return { teile, links };
}

/** What a link points at once looked up: the node, its name and kind; or null + a note. */
export type LinkZiel = { ref: KnotenId; name: string; art: string } | { hinweis: string };

export interface TextBezug {
  /** Stable: `text:` + a hash of the four fields below. */
  id: string;
  von: KnotenId;
  /** The target in full form, or null when the link points nowhere (counts as a gap). */
  nach: KnotenId | null;
  art: 'verweist';
  herkunft: 'text';
  /** The field the link stands in. */
  quelle: string;
  bestaetigt: null;
  hinweis?: string;
  nachName?: string;
  nachArt?: string;
}

const bezugId = (von: string, nach: string, quelle: string): string =>
  `text:${createHash('sha1').update(`${von}|verweist|${nach}|${quelle}`).digest('hex').slice(0, 12)}`;

/**
 * The relations the newest text of each topic's fields means: one per link and field, kind
 * `verweist`, origin `text`. `aufloesen` turns a typed id into the node (or a note why not).
 */
export function leiteTextBezuege(
  themen: readonly { key: string; felder: Readonly<Record<string, string>> }[],
  aufloesen: (ziel: KnotenId) => LinkZiel
): TextBezug[] {
  const out: TextBezug[] = [];
  const seen = new Set<string>();
  for (const t of themen) {
    const von = `punkt:${t.key}`;
    for (const [feld, text] of Object.entries(t.felder)) {
      for (const l of parseTextLinks(text).links) {
        const z = aufloesen(l.ziel);
        const nach = 'ref' in z ? z.ref : null;
        if (nach === von) continue; // a link to itself is a link in the text, not a relation
        const id = bezugId(von, nach ?? l.ziel, feld);
        if (seen.has(id)) continue;
        seen.add(id);
        out.push({
          id,
          von,
          nach,
          art: 'verweist',
          herkunft: 'text',
          quelle: feld,
          bestaetigt: null,
          ...('ref' in z ? { nachName: z.name, nachArt: z.art } : { hinweis: z.hinweis }),
        });
      }
    }
  }
  return out;
}
