/**
 * @fileoverview Decisions an agent asks Joe on a card (`board entscheidung`): a question, two or
 * more options (one may be recommended), optional pictures. Joe answers with one click (an option,
 * or "Anderes …" with his own words). Several may be open per card; they live beside the flow
 * like annotations and never change it. The owner or coordinator may withdraw an open one
 * (`board zurueckziehen`): it stays, marked, and no longer waits. Pure: derived from the card's entries.
 */

import type { BoardEntry, BoardRef, BoardTeil, EreignisStand } from './board-store.js';

export interface BoardEntscheidung {
  id: string;
  task: string;
  ts: string;
  frage: string;
  /** The agent's heading and background for Joe (optional; the card title heads it otherwise). */
  titel?: string;
  worum?: string;
  optionen: { key: string; text: string; bilder?: string[] }[];
  /** Copies that belong to no option (Nachtrag 6). */
  ohneOption?: string[];
  empfehlung?: string;
  uebersteuert?: string[];
  teile?: BoardTeil[];
  /** Stand-Sperren S2a: the state of the pictures as a whole (made by the server); absent for an old decision or one without a picture. */
  stand?: EreignisStand;
  refs: BoardRef[];
  autor: BoardEntry['autor'];
  /** Joe's answer: an option key, or his own words ("Anderes"). */
  antwort: {
    /** Id of the answer line that is valid now (the one an `aendert` must name). */
    id: string;
    option?: string;
    text: string;
    ts: string;
    quelle?: 'browser-ui' | 'api';
    /** Earlier answers Joe replaced, oldest first. */
    frueher: FruehereAntwort[];
  } | null;
  /** Set by the detail view for an answered question: an agent acted after the answer (Review K1). */
  gehandelt?: Gehandelt | null;
  /** Withdrawn before Joe answered (BK 30.11.): stays in the list, no longer open. */
  zurueckgezogen?: { grund: string; von: string | null; ts: string };
}

export interface FruehereAntwort {
  text: string;
  option?: string;
  ts: string;
  quelle?: 'browser-ui' | 'api';
}

/** One answer line in its chain: which question, which line is valid now, which one replaced it. */
export interface AntwortGlied {
  frage: string;
  gueltig: string;
  ersetztDurch?: string;
}

/**
 * The ONE chain rule for Joe's answers. The first `entschieden` line of a question is valid; a
 * later line with `aendert` = the valid line's id replaces it. A line without `aendert` on an
 * answered question, or with a stale `aendert`, is ignored (not in the chain). Withdrawn questions
 * take no answer. Keys: every line that is part of a chain (the first one and each valid change).
 */
export function antwortKette(entries: readonly BoardEntry[]): Map<string, AntwortGlied> {
  const asked = new Set<string>();
  const withdrawn = new Set<string>();
  const gueltig = new Map<string, string>(); // question → valid line id
  const glieder = new Map<string, AntwortGlied>();
  const chainOf = new Map<string, string[]>(); // question → ids in chain order
  for (const e of entries) {
    if (e.station === 'entscheidung' && e.entscheidung) asked.add(e.id);
    else if (e.station === 'zurueckgezogen' && e.ref) {
      if (asked.has(e.ref) && !gueltig.has(e.ref)) withdrawn.add(e.ref);
    } else if (e.station === 'entschieden' && e.ref && e.wahl && asked.has(e.ref) && !withdrawn.has(e.ref)) {
      const cur = gueltig.get(e.ref);
      // The first answer carries no `aendert`; a change names the line that is valid now.
      if (e.aendert !== cur) continue;
      if (cur !== undefined) {
        const alt = glieder.get(cur);
        if (alt) alt.ersetztDurch = e.id;
      }
      gueltig.set(e.ref, e.id);
      (chainOf.get(e.ref) ?? chainOf.set(e.ref, []).get(e.ref)!).push(e.id);
      glieder.set(e.id, { frage: e.ref, gueltig: e.id });
    }
  }
  for (const [frage, ids] of chainOf) {
    const g = gueltig.get(frage)!;
    for (const id of ids) glieder.get(id)!.gueltig = g;
  }
  return glieder;
}

export function deriveDecisions(entries: readonly BoardEntry[]): BoardEntscheidung[] {
  const out: BoardEntscheidung[] = [];
  const byId = new Map<string, BoardEntscheidung>();
  const kette = antwortKette(entries);
  for (const e of entries) {
    if (e.station === 'entscheidung' && e.entscheidung) {
      const d: BoardEntscheidung = {
        id: e.id,
        task: e.task,
        ts: e.ts,
        frage: e.text,
        optionen: e.entscheidung.optionen,
        refs: e.refs,
        autor: e.autor,
        antwort: null,
      };
      if (e.entscheidung.titel) d.titel = e.entscheidung.titel;
      if (e.entscheidung.worum) d.worum = e.entscheidung.worum;
      if (e.entscheidung.empfehlung) d.empfehlung = e.entscheidung.empfehlung;
      if (e.entscheidung.uebersteuert) d.uebersteuert = e.entscheidung.uebersteuert;
      if (e.entscheidung.teile) d.teile = e.entscheidung.teile;
      if (e.entscheidung.ohneOption) d.ohneOption = e.entscheidung.ohneOption;
      if (e.entscheidung.stand) d.stand = e.entscheidung.stand;
      out.push(d);
      byId.set(e.id, d);
    } else if (e.station === 'entschieden' && e.ref && e.wahl) {
      const d = byId.get(e.ref);
      if (!d || d.zurueckgezogen || !kette.has(e.id)) continue;
      const alt = d.antwort;
      d.antwort = {
        id: e.id,
        text: e.wahl.text,
        ts: e.ts,
        frueher: alt
          ? [
              ...alt.frueher,
              {
                text: alt.text,
                ts: alt.ts,
                ...(alt.option ? { option: alt.option } : {}),
                ...(alt.quelle ? { quelle: alt.quelle } : {}),
              },
            ]
          : [],
        ...(e.wahl.option ? { option: e.wahl.option } : {}),
        ...(e.klick ? { quelle: e.klick.quelle } : {}),
      };
    } else if (e.station === 'zurueckgezogen' && e.ref) {
      const d = byId.get(e.ref);
      if (d && !d.antwort && !d.zurueckgezogen)
        d.zurueckgezogen = { grund: e.text, von: e.autor?.name ?? null, ts: e.ts };
    }
  }
  return out;
}

export const openDecisions = (list: readonly BoardEntscheidung[]) =>
  list.filter((d) => !d.antwort && !d.zurueckgezogen);

/** Stations that are no action on the card: talk, delivery records, Joe's own title. */
const KEIN_HANDELN = new Set(['kommentar', 'antwort', 'erledigt', 'zugestellt', 'gesehen', 'joetitel']);

export interface Gehandelt {
  station: string;
  autor: string | null;
  ts: string;
  text: string;
}

/**
 * Whether an agent acted on the card after `ts` (Review K1): the newest entry later than `ts` that
 * has a session author and is neither talk nor delivery nor a quiet server note. Joe's own clicks
 * (no author) never count. The answer line itself is never later than its own `ts`.
 */
export function gehandeltNach(entries: readonly BoardEntry[], ts: string): Gehandelt | null {
  const t = Date.parse(ts);
  let best: BoardEntry | null = null;
  for (const e of entries) {
    if (!(Date.parse(e.ts) > t)) continue;
    if (!e.autor) continue;
    if (KEIN_HANDELN.has(e.station)) continue;
    if (e.station === 'notiz' && e.leise) continue;
    if (!best || Date.parse(e.ts) >= Date.parse(best.ts)) best = e;
  }
  if (!best) return null;
  const text = best.text.replace(/\s+/g, ' ').trim();
  return {
    station: best.station,
    autor: best.autor?.name ?? null,
    ts: best.ts,
    text: text.length > 80 ? `${text.slice(0, 79)}…` : text,
  };
}
