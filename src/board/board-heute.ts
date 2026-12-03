/**
 * @fileoverview Paket S2c (downstream, Randalix fork): the timeline "Heute" in "Für dich". Three kinds of entry, all read from the
 * stations that exist (no new store, no guessing from other texts):
 *   - `dev`:    a `beleg` or `befund` whose text BEGINS with "in dev:" (the merge train);
 *   - `geraet`: a `notiz` (not a quiet one) or `beleg` whose text begins with "auf Gerät " and has a colon in its first 40 characters (a deploy);
 *   - `joe`:    a request (`anfrage`) or decision (`entscheidung`) to Joe put today, answered or not, with its result.
 * "Today" is since 0:00 Berlin. Newest on top, at most `HEUTE_MAX`. Pure: the service hands in the entries of the cards.
 */
import { deriveDecisions } from './board-decisions.js';
import type { BoardEntry } from './board-store.js';
import { BOARD_TZ, tagesanfang } from './board-zeit.js';

export const HEUTE_MAX = 200;
export type HeuteArt = 'dev' | 'geraet' | 'joe';

export interface HeuteEintrag {
  ts: string;
  art: HeuteArt;
  task: string;
  titel: string;
  text: string;
  wer: string;
  /** D5': the entry came from a session that is not the card's owner ("QA", "Koordination", …). */
  fremd?: string;
  /** `joe` only: what became of it ("offen", "abgenommen", "nachbessern", "zurückgezogen", "ersetzt", or the answer). */
  ergebnis?: string;
}

export interface HeuteKarte {
  task: string;
  titel: string;
  entries: readonly BoardEntry[];
}

/** The text of a `dev` entry: it begins exactly with "in dev:". */
export const istDevText = (t: string): boolean => t.startsWith('in dev:');
/** The text of a `geraet` entry: begins with "auf Gerät " and has a colon in its first 40 characters. */
export const istGeraetText = (t: string): boolean => t.startsWith('auf Gerät ') && t.slice(0, 40).includes(':');

function ergebnisAnfrage(e: BoardEntry, spaeter: readonly BoardEntry[]): string {
  for (const x of spaeter) {
    if ((x.station === 'abnahme' || x.station === 'nachbessern') && x.anfrageId === e.id)
      return x.station === 'abnahme' ? 'abgenommen' : 'nachbessern';
    if (x.station === 'zurueckgezogen' && x.ref === e.id) return 'zurückgezogen';
  }
  // A newer request of the card took its place before anyone decided.
  return spaeter.some((x) => x.station === 'anfrage') ? 'ersetzt' : 'offen';
}

/** The entries of "Heute" over the given cards (the same set `GET /api/board` lists). */
export function heuteEintraege(karten: readonly HeuteKarte[], jetzt: number, tz: string = BOARD_TZ): HeuteEintrag[] {
  const ab = tagesanfang(jetzt, tz);
  const out: HeuteEintrag[] = [];
  for (const k of karten) {
    const heute = k.entries.filter((e) => Date.parse(e.ts) >= ab);
    if (!heute.length) continue;
    const entscheidungen = heute.some((e) => e.station === 'entscheidung') ? deriveDecisions(k.entries) : [];
    const basis = (e: BoardEntry) => ({
      ts: e.ts,
      task: k.task,
      titel: k.titel,
      wer: e.autor?.name ?? '',
      ...(e.fremd ? { fremd: e.fremd } : {}),
    });
    for (const e of k.entries) {
      if (Date.parse(e.ts) < ab) continue;
      if ((e.station === 'beleg' || e.station === 'befund') && istDevText(e.text)) {
        out.push({ ...basis(e), art: 'dev', text: e.text });
      } else if (((e.station === 'notiz' && !e.leise) || e.station === 'beleg') && istGeraetText(e.text)) {
        out.push({ ...basis(e), art: 'geraet', text: e.text });
      } else if (e.station === 'anfrage') {
        const spaeter = k.entries.slice(k.entries.indexOf(e) + 1);
        out.push({
          ...basis(e),
          art: 'joe',
          text: e.anfrage?.frage ?? e.text,
          ergebnis: ergebnisAnfrage(e, spaeter),
        });
      } else if (e.station === 'entscheidung') {
        const d = entscheidungen.find((x) => x.id === e.id);
        const ergebnis = d?.zurueckgezogen
          ? 'zurückgezogen'
          : d?.antwort
            ? `beantwortet: ${d.antwort.option ? (d.optionen.find((o) => o.key === d.antwort!.option)?.text ?? d.antwort.option) : d.antwort.text}`
            : 'offen';
        out.push({ ...basis(e), art: 'joe', text: d?.frage ?? e.text, ergebnis });
      }
    }
  }
  out.sort((a, b) => b.ts.localeCompare(a.ts));
  return out.slice(0, HEUTE_MAX);
}
