/**
 * @fileoverview "Arbeit jetzt" of a point (F2, Paket C-1; downstream, Randalix fork; kapitel-f2-auftrag.md C1b and its Nachtrag
 * K2): `arbeit { karten, weitere }` in the profile answer of a point whose PAGE has the block `arbeit` (`seiteFuer`; nothing is tied
 * to a key). The cards at the point are exactly those of `kartenAmPunkt` (board-verlauf.ts, no second rule), each with its working
 * light (`arbeitsAmpel`), the progress line of the list and its age. Sorted by the light (waits for Joe, in work, stuck, waiting,
 * planned, the rest), within it the oldest line first; ONLY THEN cut at VERLAUF_KARTEN_MAX, so a card that waits for Joe can never
 * be the one left out; the rest is counted (`weitere`). Never a reason to fail the profile answer.
 *
 * D (Paket D, Joe: "ich will die Tests der Agents und Infos da sehen"): on EVERY point page; the cards of the SUB-POINTS count too
 * (by `eltern`, `nachfahren()`, bounded while collecting: `unterAbgeschnitten`), marked with where they come from; and each shown
 * card brings, only for the shown ones (K1, never in the list's BoardCard): who, the full Stand box, its newest `befund`/`fix`/`beleg`
 * station in plain text, the commit of its newest request, and its newest picture (`bildNeu`, an existing board copy).
 */

import { seiteFuer, seiteHat } from '../../board/board-seite.js';
import { startPunkte } from '../../board/board-punkte.js';
import {
  kartenAmPunkt,
  nachfahren,
  punkteDerKarten,
  punkteMitKartenMeilensteinen,
  vorfahren,
  VERLAUF_KARTEN_MAX,
} from '../../board/board-verlauf.js';
import { AMPEL_REIHE, type Ampel, type StandAnzeige, type StandStufe } from '../../board/board-stand.js';
import type { AnfrageCommit, BoardEntry } from '../../board/board-store.js';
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
  /** Through which milestone the card is here: `karte` (its own), `sammel:<key>` (a collection point above) or `unter:<key>` (a sub-point). */
  ueber: string;
  /** D: a card of a sub-point: where it hangs ("an lv-04 › Verkehr"). */
  unter?: { key: string; pfad: string[] };
  /** D (shown cards only): who works on it. */
  owner: BoardCard['owner'];
  /** D: the card's full Stand box (F1), or null. */
  standAnzeige: StandAnzeige | null;
  /** D: its newest `befund`/`fix`/`beleg` station in plain text (cut at BEFUND_MAX), or null. */
  befund: { station: string; text: string; ts: string; gekuerzt: boolean; fremd?: string } | null;
  /** D: the commit of its newest approval request that has one (C2), or null. */
  commit: AnfrageCommit | null;
  /** D: its newest picture or video (an existing board copy), or null. */
  bild: { kopie: string; mime: string; station: string; ts: string } | null;
}

/** The longest finding text sent along (the page cuts it again with "mehr"). */
export const BEFUND_MAX = 4000;
export const BEFUND_STATIONEN = new Set(['befund', 'fix', 'beleg']);

export interface ArbeitAntwort {
  karten: ArbeitsKarte[];
  /** How many more cards are at the point (beyond the first VERLAUF_KARTEN_MAX of the sorted list). */
  weitere: number;
  /** D (K3): the walk over the sub-points hit its bound: the list may miss cards of deeper points. */
  unterAbgeschnitten: boolean;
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

const zeileVon = (c: BoardCard, ueber: string, unter?: { key: string; pfad: string[] }): ArbeitsKarte => ({
  task: c.task,
  titel: c.titelJoe?.text ?? c.title,
  ampel: c.ampel,
  zeile: c.standAnzeige.zeile,
  ts: c.standAnzeige.ts ?? c.lastActivity,
  stufe: c.standAnzeige.alterStufe,
  quelle: c.standAnzeige.quelle,
  ueber,
  ...(unter ? { unter } : {}),
  owner: c.owner,
  standAnzeige: null,
  befund: null,
  commit: null,
  bild: null,
});

/** The extras of a SHOWN card (K1): its newest finding station, the commit of its newest request, its newest picture. Pure over the entries. */
export function arbeitZusatz(
  c: BoardCard,
  entries: readonly BoardEntry[]
): Pick<ArbeitsKarte, 'standAnzeige' | 'befund' | 'commit' | 'bild'> {
  let befund: ArbeitsKarte['befund'] = null;
  let commit: AnfrageCommit | null = null;
  for (let i = entries.length - 1; i >= 0 && (!befund || !commit); i--) {
    const e = entries[i];
    if (!befund && BEFUND_STATIONEN.has(e.station) && e.text.trim())
      befund = {
        station: e.station,
        text: e.text.length > BEFUND_MAX ? e.text.slice(0, BEFUND_MAX) : e.text,
        ts: e.ts,
        gekuerzt: e.text.length > BEFUND_MAX,
        ...(e.fremd ? { fremd: e.fremd } : {}),
      };
    if (!commit && e.station === 'anfrage' && e.anfrage?.commit) commit = e.anfrage.commit;
  }
  return { standAnzeige: c.standAnzeige, befund, commit, bild: c.bildNeu ?? null };
}

export function arbeitDienst(deps: Pick<BoardRouteDeps, 'service' | 'punkte' | 'store'>): ArbeitDienst {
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
      const bereiche = p.bereiche.map((b) => b.key);
      const beziehungen = deps.punkte.beziehungen(p.key);
      const karten = quelle.karten.map((k) => ({ task: k.task, meilenstein: k.meilenstein }));
      const amPunkt = kartenAmPunkt({ key, punkte, bereiche, beziehungen, karten });
      // D: the cards of the sub-points (by `eltern`), each marked with the nearest sub-point it hangs at.
      const nach = nachfahren(key, punkte, bereiche);
      const ahnen = new Set(vorfahren(key, punkte, bereiche));
      const nachByKey = new Map(nach.liste.map((n) => [n.key, n]));
      const anPunkten = punkteDerKarten(beziehungen, karten);
      const unter = new Map<string, { key: string; pfad: string[] }>();
      if (nach.liste.length)
        for (const k of karten) {
          if (amPunkt.has(k.task)) continue;
          const hier = [...(anPunkten.get(k.task) ?? [])]
            .map((x) => nachByKey.get(x))
            .filter((x): x is NonNullable<typeof x> => !!x && !ahnen.has(x.key))
            .sort((a, b) => a.pfad.length - b.pfad.length || a.key.localeCompare(b.key))[0];
          if (hier) unter.set(k.task, { key: hier.key, pfad: hier.pfad });
        }
      const byTask = new Map(quelle.cards.map((c) => [c.task, c]));
      const alle: ArbeitsKarte[] = [];
      for (const [task, ueber] of amPunkt) {
        const c = byTask.get(task);
        if (c) alle.push(zeileVon(c, ueber));
      }
      for (const [task, u] of unter) {
        const c = byTask.get(task);
        if (c) alle.push(zeileVon(c, `unter:${u.key}`, u));
      }
      const sortiert = arbeitSortiert(alle);
      // The extras only for the cards that are shown (K1).
      const gezeigt = sortiert.slice(0, VERLAUF_KARTEN_MAX).map((z) => {
        const c = byTask.get(z.task);
        if (!c) return z;
        let entries: readonly BoardEntry[] = [];
        try {
          entries = deps.store.read(z.task);
        } catch {
          /* a card whose file cannot be read still shows its line */
        }
        return { ...z, ...arbeitZusatz(c, entries) };
      });
      return {
        karten: gezeigt,
        weitere: Math.max(0, sortiert.length - VERLAUF_KARTEN_MAX),
        unterAbgeschnitten: nach.abgeschnitten,
      };
    },
  };
}
