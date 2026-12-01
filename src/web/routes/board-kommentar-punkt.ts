/**
 * @fileoverview THE check of which points carry comments (G0b, B1, W1), shared by the comment routes and the look stage
 * (G2a): a level milestone (`lv-NN` with an area) is `level`, every other milestone with an area is `baukasten`; anything
 * else is refused (400), an unknown point 404. No other place asks `LEVEL_KEY_RE`.
 */

import { KEY_RE } from '../../board/board-projects.js';
import { PUNKT_KEY_RE, startPunkte } from '../../board/board-punkte.js';
import { OHNE } from '../../board/board-paths.js';
import { LEVEL_KEY_RE } from '../../board/board-levelkarte.js';
import type { KommentarPunktArt } from '../../board/board-ms-kommentar.js';
import type { BoardRouteDeps } from './board-routes.js';

/** A milestone that may carry comments: its project, key, area and kind (the page type until G1). */
export interface KommentarPunkt {
  projekt: string;
  key: string;
  bereich: string;
  art: KommentarPunktArt;
}

export type KommentarPunktErgebnis = { punkt: KommentarPunkt } | { code: 400 | 404; text: string };

export function kommentarPunktVon(
  deps: Pick<BoardRouteDeps, 'service' | 'punkte'>
): (projekt: string, key: string) => Promise<KommentarPunktErgebnis> {
  return async (projekt, key) => {
    if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key))
      return { code: 400, text: 'projekt and milestone must be keys' };
    const found = await deps.service.meilensteinOf(projekt, key);
    if (!found) return { code: 404, text: `no milestone ${key} in project ${projekt}` };
    const bereich = found.ms.bereich;
    const level = LEVEL_KEY_RE.test(key);
    // A block page needs a real area (a milestone without one sits under `_ohne`); a level point keeps today's rule.
    if (!bereich || (!level && bereich === OHNE))
      return { code: 400, text: 'comments exist for milestones with an area only' };
    // Not a sub point or a topic under one: `meilensteinOf` also answers for those (they carry a profile).
    if (!level) {
      const proj = deps.service.projects().list.find((x) => x.key === projekt);
      const meilenstein =
        !!proj &&
        (proj.meilensteine.some((m) => m.key === key) ||
          !!deps.punkte?.punkte(projekt, startPunkte(proj)).some((x) => x.key === key && x.art === 'meilenstein'));
      if (!meilenstein) return { code: 400, text: 'comments exist for milestones with an area only' };
    }
    return { punkt: { projekt, key, bereich, art: level ? 'level' : 'baukasten' } };
  };
}
