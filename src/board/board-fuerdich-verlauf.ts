/**
 * @fileoverview The "Verlauf" of "Für dich" (downstream, Randalix fork; fuerdich-verlauf-plan.md and its review): everything Joe decided,
 * accepted or sent back, read from the card protocols and nothing else (no new store, no new format). Pure: the service hands in the cards.
 *
 * A row is one of
 *   - a DECISION that has an answer (`entscheidung` + the valid line of `antwortKette`, as everywhere); earlier answers Joe replaced are
 *     not rows of their own but "früher: … abgelöst durch …" under the valid one; a question withdrawn WITHOUT an answer is no row (V1), one
 *     answered and withdrawn afterwards is a row with the note "zurückgezogen" (the later line is read here: `deriveDecisions` takes a
 *     withdrawal only before the answer); an open question is no row (it waits in "Wartet auf dich");
 *   - an APPROVAL REQUEST (`anfrage`) with a click `abnahme` / `nachbessern` (`anfrageId`), the newest click per request, with Joe's reason
 *     for a send-back; a request without a click is no row;
 *   - the VERDICTS on the check points of one request (`urteil`, ref = request): ONE row per request with all verdicts (the newest per point),
 *     kind "nachbessern" as soon as one verdict says so, else "abnahme".
 * Cards Joe deleted (`board loeschen`) are shown too, marked `geloescht` (F1, Joe: "alle"). A click that came from the API
 * (`klick.quelle === 'api'`) carries `ueberApi` and is never shown as Joe's own choice (K3). Sorted by the time of the answer or click,
 * newest first, ties by id, so a cursor `<ts>|<id>` pages without doubles or gaps (K2).
 */
import { antwortKette, deriveDecisions } from './board-decisions.js';
import { istGeloescht } from './board-karte.js';
import type { BoardEntry, BoardRef, BoardTeil, UrteilWert } from './board-store.js';

export const VERLAUF_ARTEN = ['entscheidung', 'abnahme', 'nachbessern'] as const;
export type VerlaufArt = (typeof VERLAUF_ARTEN)[number];
export const VERLAUF_N_STANDARD = 50;
export const VERLAUF_N_MAX = 100;
export const VERLAUF_Q_MAX = 100;

/** What a picture of a row needs: the parts and the entry's copies (the same references the card uses; no new picture route). */
export interface VerlaufBilder {
  teile?: BoardTeil[];
  refs: Extract<BoardRef, { art: 'datei' }>[];
}

export interface VerlaufZeile {
  /** The id of the answer line (decision), of the click (request), of the newest verdict (verdicts). */
  id: string;
  art: VerlaufArt;
  /** The time of the answer or click (for verdicts, of the newest verdict): the order of the list. */
  ts: string;
  task: string;
  projekt: string;
  kartenTitel: string;
  abt: string | null;
  /** The card was deleted: the row stays, with the note and no link. */
  geloescht: boolean;
  /** The question (decision) or the request's question. */
  frage: string;
  /** A row made of the verdicts on check points (the sub-line "Prüfpunkte"). */
  urteile?: boolean;
  /** decision */
  frageTs?: string;
  titel?: string;
  worum?: string;
  optionen?: { key: string; text: string }[];
  empfehlung?: string;
  wahl?: { option?: string; text: string; ueberApi: boolean };
  frueher?: {
    text: string;
    option?: string;
    ts: string;
    ueberApi: boolean;
    abgeloestDurch: { text: string; option?: string; ts: string };
  }[];
  zurueckgezogen?: { grund: string; ts: string };
  /** request: what changes for Joe, and for a send-back his reason. */
  aenderung?: string;
  grund?: string;
  /** The click or verdicts came over the API, not from the board page. */
  ueberApi?: boolean;
  pruefpunkte?: { id: string; text: string; wert: UrteilWert; urteilText?: string }[];
  bilder: VerlaufBilder;
}

export interface VerlaufKarte {
  task: string;
  projekt: string;
  titel: string;
  abt: string | null;
  entries: readonly BoardEntry[];
}

const dateien = (refs: readonly BoardRef[] | undefined): VerlaufBilder['refs'] =>
  (refs ?? []).filter((r): r is Extract<BoardRef, { art: 'datei' }> => r.art === 'datei' && !!r.kopie);

const bilder = (teile: BoardTeil[] | undefined, refs: readonly BoardRef[] | undefined): VerlaufBilder => ({
  ...(teile?.length ? { teile } : {}),
  refs: dateien(refs),
});

const api = (e: BoardEntry | undefined | null): boolean => e?.klick?.quelle === 'api';

/** The rows of one card, in no particular order. */
export function verlaufZeilen(k: VerlaufKarte): VerlaufZeile[] {
  const entries = k.entries;
  const geloescht = istGeloescht(entries);
  const basis = { task: k.task, projekt: k.projekt, kartenTitel: k.titel, abt: k.abt, geloescht };
  const out: VerlaufZeile[] = [];

  // Decisions: only those with a valid answer.
  const kette = antwortKette(entries);
  for (const d of deriveDecisions(entries)) {
    const a = d.antwort;
    if (!a) continue;
    // The first answer line of this question (the chain's first): a withdrawal AFTER it is the note "zurückgezogen".
    const erste = entries.findIndex((e) => e.station === 'entschieden' && e.ref === d.id && kette.has(e.id));
    const zurueck = entries.find((e, i) => e.station === 'zurueckgezogen' && e.ref === d.id && i > erste);
    const alle = [...a.frueher, { text: a.text, ts: a.ts, ...(a.option ? { option: a.option } : {}) }];
    out.push({
      ...basis,
      id: a.id,
      art: 'entscheidung',
      ts: a.ts,
      frage: d.frage,
      frageTs: d.ts,
      ...(d.titel ? { titel: d.titel } : {}),
      ...(d.worum ? { worum: d.worum } : {}),
      optionen: d.optionen,
      ...(d.empfehlung ? { empfehlung: d.empfehlung } : {}),
      wahl: { ...(a.option ? { option: a.option } : {}), text: a.text, ueberApi: a.quelle === 'api' },
      ...(a.frueher.length
        ? {
            frueher: a.frueher.map((f, i) => ({
              text: f.text,
              ...(f.option ? { option: f.option } : {}),
              ts: f.ts,
              ueberApi: f.quelle === 'api',
              abgeloestDurch: {
                text: alle[i + 1].text,
                ...(alle[i + 1].option ? { option: alle[i + 1].option } : {}),
                ts: alle[i + 1].ts,
              },
            })),
          }
        : {}),
      ...(zurueck ? { zurueckgezogen: { grund: zurueck.text, ts: zurueck.ts } } : {}),
      ...(a.quelle === 'api' ? { ueberApi: true } : {}),
      bilder: bilder(d.teile, d.refs),
    });
  }

  // Requests with a click, and the verdicts on their check points.
  const anfragen = entries.filter((e) => e.station === 'anfrage' && e.anfrage);
  for (const an of anfragen) {
    const f = an.anfrage!;
    let klick: BoardEntry | null = null;
    for (const e of entries)
      if ((e.station === 'abnahme' || e.station === 'nachbessern') && e.anfrageId === an.id) {
        if (!klick || Date.parse(e.ts) >= Date.parse(klick.ts)) klick = e;
      }
    if (klick) {
      out.push({
        ...basis,
        id: klick.id,
        art: klick.station === 'abnahme' ? 'abnahme' : 'nachbessern',
        ts: klick.ts,
        frage: f.frage,
        frageTs: an.ts,
        aenderung: f.aenderung,
        ...(klick.station === 'nachbessern' && klick.text.trim() ? { grund: klick.text.trim() } : {}),
        ...(api(klick) ? { ueberApi: true } : {}),
        bilder: bilder(f.teile, an.refs),
      });
    }
    const urteile = new Map<string, BoardEntry>();
    for (const e of entries)
      if (e.station === 'urteil' && e.ref === an.id && e.urteil) {
        const alt = urteile.get(e.urteil.punkt);
        if (!alt || Date.parse(e.ts) >= Date.parse(alt.ts)) urteile.set(e.urteil.punkt, e);
      }
    if (urteile.size) {
      const liste = [...urteile.values()];
      const neu = liste.reduce((a, b) => (Date.parse(b.ts) >= Date.parse(a.ts) ? b : a));
      const texte = new Map((f.pruefpunkte ?? []).map((p) => [p.id, p.text]));
      out.push({
        ...basis,
        id: neu.id,
        art: liste.some((e) => e.urteil!.wert === 'nachbessern') ? 'nachbessern' : 'abnahme',
        ts: neu.ts,
        frage: f.frage,
        frageTs: an.ts,
        urteile: true,
        aenderung: f.aenderung,
        ...(liste.some(api) ? { ueberApi: true } : {}),
        pruefpunkte: liste
          .sort((a, b) => a.urteil!.punkt.localeCompare(b.urteil!.punkt, 'en', { numeric: true }))
          .map((e) => ({
            id: e.urteil!.punkt,
            text: texte.get(e.urteil!.punkt) ?? '',
            wert: e.urteil!.wert,
            ...(e.urteil!.text ? { urteilText: e.urteil!.text } : {}),
          })),
        bilder: bilder(f.teile, an.refs),
      });
    }
  }
  return out;
}

/** Newest first; the same time: the larger id first. A total order, so a cursor pages without doubles or gaps. */
export function vergleicheVerlauf(a: Pick<VerlaufZeile, 'ts' | 'id'>, b: Pick<VerlaufZeile, 'ts' | 'id'>): number {
  const d = Date.parse(b.ts) - Date.parse(a.ts);
  return d || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

export interface VerlaufFilter {
  /** Kinds to show (none = all). */
  art?: readonly VerlaufArt[];
  abt?: string;
  /** Case-insensitive part of a word in question, title, background, options, choice, reason, card title. */
  q?: string;
}

const suchtext = (z: VerlaufZeile): string =>
  [
    z.kartenTitel,
    z.frage,
    z.titel,
    z.worum,
    z.aenderung,
    z.grund,
    z.wahl?.text,
    ...(z.optionen ?? []).map((o) => o.text),
    ...(z.frueher ?? []).map((f) => f.text),
    ...(z.pruefpunkte ?? []).flatMap((p) => [p.text, p.urteilText]),
  ]
    .filter((x): x is string => typeof x === 'string')
    .join('\n')
    .toLowerCase();

export function filtereVerlauf(zeilen: readonly VerlaufZeile[], f: VerlaufFilter): VerlaufZeile[] {
  const q = f.q?.trim().toLowerCase();
  return zeilen.filter(
    (z) => (!f.art?.length || f.art.includes(z.art)) && (!f.abt || z.abt === f.abt) && (!q || suchtext(z).includes(q))
  );
}

const CURSOR_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** `<ISO time>|<uuid>` strictly, else null. */
export function leseCursor(s: unknown): { ts: string; id: string } | null {
  if (typeof s !== 'string' || s.length > 80) return null;
  const m = CURSOR_RE.exec(s);
  return m && Number.isFinite(Date.parse(m[1])) ? { ts: m[1], id: m[2] } : null;
}

export const cursorVon = (z: Pick<VerlaufZeile, 'ts' | 'id'>): string => `${z.ts}|${z.id}`;

/** The page behind the cursor `vor` (rows strictly after it in the order), at most `n`; `weiter` is the cursor of the page's last row. */
export function seiteVerlauf(
  sortiert: readonly VerlaufZeile[],
  vor: { ts: string; id: string } | null,
  n: number
): { zeilen: VerlaufZeile[]; weiter: string | null } {
  const rest = vor ? sortiert.filter((z) => vergleicheVerlauf(z, vor) > 0) : [...sortiert];
  const zeilen = rest.slice(0, n);
  return { zeilen, weiter: rest.length > n ? cursorVon(zeilen[zeilen.length - 1]) : null };
}
