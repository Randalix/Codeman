/**
 * @fileoverview The text state of a topic (downstream, Randalix fork; Projektbaum v4, §1). Pure.
 *
 * `textStand` is not stored, it is derived:
 *   - `joe_ok`  the newest `stimmt.jsonl` line of the topic names the newest TEXT version (`fassung`)
 *   - `luecke`  otherwise, when the short text (`kurz`) is empty or a link in a text points nowhere
 *   - `entwurf` otherwise
 * Agents and leads never reach `joe_ok`: only Joe's click in the browser writes `stimmt.jsonl`, and
 * every new version of a text (any entry that sets a field) makes the old click point at an older
 * version, so the state falls back by itself.
 */

import { feldWert, type MsInfoEntry } from './board-ms-info.js';

export type TextStand = 'entwurf' | 'luecke' | 'joe_ok';

/** The id of the newest entry that sets a field (a text version); null while there is none. */
export function fassungOf(entries: readonly MsInfoEntry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) if (Object.keys(entries[i].felder).length) return entries[i].id;
  return null;
}

/** The current text of each field: the newest value, an empty value clears the field. */
export function aktuelleFelder(entries: readonly MsInfoEntry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of entries) {
    for (const k of Object.keys(e.felder)) {
      const v = feldWert(e, k);
      if (v) out[k] = v;
      else delete out[k];
    }
  }
  return out;
}

export function deriveTextStand(x: {
  /** The current text of the short field ('' or undefined: none). */
  kurz: string | undefined;
  /** A link in a current text points at nothing. */
  linkInsLeere: boolean;
  fassung: string | null;
  /** The `fassung` of the newest `stimmt.jsonl` line of this topic, or null. */
  stimmtFassung: string | null;
}): TextStand {
  if (x.fassung && x.stimmtFassung === x.fassung) return 'joe_ok';
  if (!x.kurz || x.linkInsLeere) return 'luecke';
  return 'entwurf';
}
