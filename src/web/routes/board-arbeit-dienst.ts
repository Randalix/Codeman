/**
 * @fileoverview "Arbeit jetzt" of a point (F2, Paket C-1; downstream, Randalix fork; kapitel-f2-auftrag.md C1b and its Nachtrag
 * K2): `arbeit { karten, weitere }` in the profile answer of a point whose PAGE has the block `arbeit` (`seiteFuer`; nothing is tied
 * to a key). The cards at the point are exactly those of `kartenAmPunkt` (board-verlauf.ts, no second rule), each with its working
 * light (`arbeitsAmpel`), the progress line of the list and its age. Sorted by the light (waits for Joe, in work, stuck, waiting,
 * planned, the rest), within it the oldest line first; ONLY THEN cut at VERLAUF_KARTEN_MAX, so a card that waits for Joe can never
 * be the one left out; the rest is counted (`weitere`). Never a reason to fail the profile answer.
 */

import { seiteFuer, seiteHat } from '../../board/board-seite.js';
import { startPunkte } from '../../board/board-punkte.js';
import { kartenAmPunkt, punkteMitKartenMeilensteinen, VERLAUF_KARTEN_MAX } from '../../board/board-verlauf.js';
import { AMPEL_REIHE, type Ampel, type StandStufe } from '../../board/board-stand.js';
import type { BoardCard } from '../../board/board-service.js';
import type { BoardRouteDeps } from './board-routes.js';

export interface ArbeitsKarte {
  task: string;
  titel: string;
  ampel: Ampel;
  /** The one line of the progress ("Läuft: …"), or null. */
  zeile: string | null;
  /** When the progress line (or the old note) was written, else the card's last activity: the age shown. */
  ts: string | null;
  /** The age chip's colour of the line (the card's own, F1), null when none belongs. */
  stufe: StandStufe | null;
  quelle: 'stand' | 'notiz' | null;
  /** Through which milestone the card is here: `karte` (its own) or `sammel:<key>` (a collection point above). */
  ueber: string;
}

export interface ArbeitAntwort {
  karten: ArbeitsKarte[];
  /** How many more cards are at the point (beyond the first VERLAUF_KARTEN_MAX of the sorted list). */
  weitere: number;
}

export interface ArbeitDienst {
  fuer: (projekt: string, key: string, bereichKey: string | null | undefined) => Promise<ArbeitAntwort | null>;
}

/** The list sorted for the block: by light, then the oldest line first (a card without any time last). Pure. */
export function arbeitSortiert(zeilen: readonly ArbeitsKarte[]): ArbeitsKarte[] {
  const rang = (z: ArbeitsKarte) => AMPEL_REIHE.indexOf(z.ampel.wert);
  const zeit = (z: ArbeitsKarte) => (z.ts ? Date.parse(z.ts) : Number.POSITIVE_INFINITY);
  return [...zeilen].sort(
    (a, b) => rang(a) - rang(b) || zeit(a) - zeit(b) || (a.task < b.task ? -1 : a.task > b.task ? 1 : 0)
  );
}

const zeileVon = (c: BoardCard, ueber: string): ArbeitsKarte => ({
  task: c.task,
  titel: c.titelJoe?.text ?? c.title,
  ampel: c.ampel,
  zeile: c.standAnzeige.zeile,
  ts: c.standAnzeige.ts ?? c.lastActivity,
  stufe: c.standAnzeige.alterStufe,
  quelle: c.standAnzeige.quelle,
  ueber,
});

export function arbeitDienst(deps: Pick<BoardRouteDeps, 'service' | 'punkte'>): ArbeitDienst {
  return {
    fuer: async (projektKey, key, bereichKey) => {
      const p = deps.service.projects().list.find((x) => x.key === projektKey);
      if (!p) return null;
      const bereich = p.bereiche.find((b) => b.key === bereichKey);
      if (!seiteHat(seiteFuer(key, bereich?.seite ?? null), 'arbeit')) return null;
      const quelle = await deps.service.baumQuelle(p.key);
      if (!quelle || !deps.punkte) return null;
      const punkte = punkteMitKartenMeilensteinen(deps.punkte.punkte(p.key, startPunkte(p)), [
        ...quelle.map.bereiche.flatMap((b) => b.meilensteine),
        ...quelle.map.ohneBereich.meilensteine,
      ]);
      const amPunkt = kartenAmPunkt({
        key,
        punkte,
        bereiche: p.bereiche.map((b) => b.key),
        beziehungen: deps.punkte.beziehungen(p.key),
        karten: quelle.karten.map((k) => ({ task: k.task, meilenstein: k.meilenstein })),
      });
      const byTask = new Map(quelle.cards.map((c) => [c.task, c]));
      const alle = [...amPunkt]
        .map(([task, ueber]) => ({ c: byTask.get(task), ueber }))
        .flatMap((x) => (x.c ? [zeileVon(x.c, x.ueber)] : []));
      const sortiert = arbeitSortiert(alle);
      return {
        karten: sortiert.slice(0, VERLAUF_KARTEN_MAX),
        weitere: Math.max(0, sortiert.length - VERLAUF_KARTEN_MAX),
      };
    },
  };
}
