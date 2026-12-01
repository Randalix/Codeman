/**
 * @fileoverview What a road type's profile answer carries besides its fields (G2c; downstream, Randalix fork; see
 * board-strassenprofile.ts, seitenbaukasten-g2c-auftrag.md): `strasse { profil, imSpiel, ohneLevel, stand }`, only for a
 * point whose PAGE has a `zeichnung` or an `imspiel` block (`seiteFuer`; nothing is tied to a key such as `st-*`) and only
 * while the project's `strassenprofile` file can be read. No file, a bad file or a drive that does not answer means NO
 * field: the profile itself always comes (the cross-section is extra, G2c-3). The file's check is cached; the levels
 * the project has and the bundling run on every call against the CURRENT milestones (G2c-1).
 */

import { LEVEL_PUNKT_RE, seiteFuer, seiteHat } from '../../board/board-seite.js';
import { startPunkte } from '../../board/board-punkte.js';
import {
  StrassenprofileLeser,
  strasseAntwort,
  type StrasseAntwort,
  type StrassenprofileDatei,
} from '../../board/board-strassenprofile.js';
import type { BoardRouteDeps } from './board-routes.js';

export interface StrasseDienst {
  /** The answer for one point, or null (no such block on its page, no file, no level of the project, …). */
  fuer: (projekt: string, key: string, bereichKey: string | null | undefined) => Promise<StrasseAntwort | null>;
  /** The checked file of the project, or null; for the answers that carry a profile per member (G2c commit 2). */
  datei: (projekt: string) => Promise<StrassenprofileDatei | null>;
  /** The level keys the project has a milestone for, now. */
  level: (projekt: string) => Set<string>;
}

export function strasseDienst(
  deps: Pick<BoardRouteDeps, 'service' | 'punkte'>,
  leser: StrassenprofileLeser = new StrassenprofileLeser()
): StrasseDienst {
  const level = (projekt: string): Set<string> => {
    const p = deps.service.projects().list.find((x) => x.key === projekt);
    const out = new Set<string>();
    if (!p) return out;
    for (const m of p.meilensteine) if (LEVEL_PUNKT_RE.test(m.key)) out.add(m.key);
    for (const x of deps.punkte?.punkte(projekt, startPunkte(p)) ?? [])
      if (x.art === 'meilenstein' && LEVEL_PUNKT_RE.test(x.key)) out.add(x.key);
    return out;
  };
  const datei = async (projekt: string): Promise<StrassenprofileDatei | null> => {
    const p = deps.service.projects().list.find((x) => x.key === projekt);
    if (!p?.strassenprofile) return null;
    try {
      const r = await leser.lesen(p.strassenprofile);
      return r.ok ? r.datei : null;
    } catch {
      // Whatever goes wrong here is no reason to lose the profile itself.
      return null;
    }
  };
  return {
    level,
    datei,
    fuer: async (projekt, key, bereichKey) => {
      const p = deps.service.projects().list.find((x) => x.key === projekt);
      if (!p?.strassenprofile) return null;
      const bereich = p.bereiche.find((b) => b.key === bereichKey);
      const seite = seiteFuer(key, bereich?.seite ?? null);
      if (!seiteHat(seite, 'zeichnung') && !seiteHat(seite, 'imspiel')) return null;
      const d = await datei(projekt);
      return d ? strasseAntwort(d, key, level(projekt)) : null;
    },
  };
}
