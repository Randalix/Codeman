/**
 * @fileoverview Decisions an agent asks Joe on a card (`board entscheidung`): a question, two or
 * more options (one may be recommended), optional pictures. Joe answers with one click (an option,
 * or "Anderes …" with his own words). Several may be open per card; they live beside the flow
 * like annotations and never change it. Pure: derived from the card's entries.
 */

import type { BoardEntry, BoardRef, BoardTeil } from './board-store.js';

export interface BoardEntscheidung {
  id: string;
  task: string;
  ts: string;
  frage: string;
  /** The agent's heading and background for Joe (optional; the card title heads it otherwise). */
  titel?: string;
  worum?: string;
  optionen: { key: string; text: string }[];
  empfehlung?: string;
  uebersteuert?: string[];
  teile?: BoardTeil[];
  refs: BoardRef[];
  autor: BoardEntry['autor'];
  /** Joe's answer: an option key, or his own words ("Anderes"). */
  antwort: { option?: string; text: string; ts: string; quelle?: 'browser-ui' | 'api' } | null;
}

export function deriveDecisions(entries: readonly BoardEntry[]): BoardEntscheidung[] {
  const out: BoardEntscheidung[] = [];
  const byId = new Map<string, BoardEntscheidung>();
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
      out.push(d);
      byId.set(e.id, d);
    } else if (e.station === 'entschieden' && e.ref && e.wahl) {
      const d = byId.get(e.ref);
      // The first answer counts: a decision is answered once.
      if (!d || d.antwort) continue;
      d.antwort = {
        text: e.wahl.text,
        ts: e.ts,
        ...(e.wahl.option ? { option: e.wahl.option } : {}),
        ...(e.klick ? { quelle: e.klick.quelle } : {}),
      };
    }
  }
  return out;
}

export const openDecisions = (list: readonly BoardEntscheidung[]) => list.filter((d) => !d.antwort);
