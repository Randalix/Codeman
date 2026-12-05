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
import type { BildStand, BoardEntry, BoardRef, BoardTeil, UrteilWert } from './board-store.js';
import {
  bilderOhneStand,
  mitStandFehlt,
  standVonAnfrage,
  type AnfrageDeckung,
  type AnfrageStand,
} from './board-anfrage-stand.js';

export const VERLAUF_ARTEN = ['entscheidung', 'abnahme', 'nachbessern'] as const;
export type VerlaufArt = (typeof VERLAUF_ARTEN)[number];
export const VERLAUF_N_STANDARD = 50;
export const VERLAUF_N_MAX = 100;
export const VERLAUF_Q_MAX = 100;

/** What a picture of a row needs: the parts and the entry's copies (the same references the card uses; no new picture route). */
export interface VerlaufBilder {
  teile?: BoardTeil[];
  refs: (Extract<BoardRef, { art: 'datei' }> & { standFehlt?: boolean })[];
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
  optionen?: { key: string; text: string; bilder?: string[] }[];
  /** Nachtrag 6: copies that belong to no option. */
  ohneOption?: string[];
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
  /** Request rows (abnahme, nachbessern, verdicts): the state the request hangs on (board-anfrage-stand.ts); null = "Stand unklar". */
  stand?: AnfrageStand;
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

const bilder = (
  teile: BoardTeil[] | undefined,
  refs: readonly BoardRef[] | undefined,
  anfrage?: AnfrageDeckung
): VerlaufBilder => ({
  ...(teile?.length ? { teile } : {}),
  // Every copy carries `standFehlt` (true/false, worked out now, never stored): the page shows "Stand fehlt" per picture from it.
  refs: (mitStandFehlt(dateien(refs), anfrage) ?? []) as VerlaufBilder['refs'],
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
      ...(d.ohneOption ? { ohneOption: d.ohneOption } : {}),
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
        stand: standVonAnfrage(f, an.refs),
        ...(klick.station === 'nachbessern' && klick.text.trim() ? { grund: klick.text.trim() } : {}),
        ...(api(klick) ? { ueberApi: true } : {}),
        bilder: bilder(f.teile, an.refs, f),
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
        stand: standVonAnfrage(f, an.refs),
        ...(liste.some(api) ? { ueberApi: true } : {}),
        pruefpunkte: liste
          .sort((a, b) => a.urteil!.punkt.localeCompare(b.urteil!.punkt, 'en', { numeric: true }))
          .map((e) => ({
            id: e.urteil!.punkt,
            text: texte.get(e.urteil!.punkt) ?? '',
            wert: e.urteil!.wert,
            ...(e.urteil!.text ? { urteilText: e.urteil!.text } : {}),
          })),
        bilder: bilder(f.teile, an.refs, f),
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
  /** Epoch ms: only rows at or after this time (`>=`, K6: a row of the same millisecond is never skipped; the reader removes doubles by `id`). */
  seit?: number;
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
    (z) =>
      (!f.art?.length || f.art.includes(z.art)) &&
      (!f.abt || z.abt === f.abt) &&
      (f.seit === undefined || Date.parse(z.ts) >= f.seit) &&
      (!q || suchtext(z).includes(q))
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

// ─── The events (Pflicht-Stand, Nachtrag 2 / W1): EVERY Joe event, not the condensed rows of the page ─────────────────────────────────────

export const EREIGNIS_TYPEN = ['entscheidung', 'abnahme', 'nachbessern', 'urteil'] as const;
export type EreignisTyp = (typeof EREIGNIS_TYPEN)[number];

/**
 * One Joe event, with the field names of BK's export (abnahme_export.py): a click (`abnahme`, `nachbessern`), a verdict on a check point
 * (`urteil`) or one answer of a decision's chain (`entscheidung`). Nothing is condensed: two clicks on one request are two events, two
 * verdicts on one point are two, a replaced answer is two (each names the other in `ersetzt` / `ersetzt_durch`).
 */
export interface VerlaufEreignis {
  karte: string;
  karte_titel: string;
  projekt: string;
  abteilung: string | null;
  ereignis_id: string;
  datum_iso: string;
  typ: EreignisTyp;
  /** abnahme/nachbessern: Joe's text or reason (else null); urteil: `{ punkt, wert, text? }`; entscheidung: `{ option?, text }`. */
  joe_antwort: string | { punkt: string; wert: UrteilWert; text?: string } | { option?: string; text: string } | null;
  /** `browser-ui` (a click on the board page) or `api` (over the API). */
  herkunft: 'browser-ui' | 'api' | null;
  /** The way the click came in as stored (`domain` | `lokal`); null for an old line without the field. */
  klickweg: 'domain' | 'lokal' | null;
  anfrage_id: string | null;
  frage: string | null;
  technik: string | null;
  /** GUESSED from `technik` (the first hex run of 7-40 characters with at least one letter a-f): no proof, never `commit`, never `stand`. */
  technik_hex: string | null;
  /** The full sha of the stored state, else null: NEVER guessed from `technik`. */
  commit: string | null;
  stand: AnfrageStand;
  /** Nachtrag 5: a picture of this event has no state and nothing covers it (an event from before the state was required): "Stand fehlt". */
  stand_fehlt: boolean;
  /** `stand_fehlt: true` only on the picture that has no state and that nothing covers (Stand fehlt je Bild); the field is absent otherwise. */
  bilder: {
    host: string;
    pfad: string;
    board_kopie: string | null;
    stand: BildStand | { ohneStand: string } | null;
    stand_fehlt?: true;
  }[];
  geloescht: boolean;
  /** entscheidung: the id of the answer this one replaced / that replaced this one. */
  ersetzt: string | null;
  ersetzt_durch: string | null;
  /** entscheidung: withdrawn AFTER the answer (the note stays with the answer). */
  zurueckgezogen?: { grund: string; ts: string };
  // What `board ereignis <id>` adds (not part of the export form):
  optionen?: { key: string; text: string; bilder?: string[] }[];
  /** Nachtrag 6: copies (ids) that belong to NO option; decisions with a mapping only. */
  ohne_option?: string[];
  empfehlung?: string;
  aenderung?: string;
}

/** The full sha of a state that names one commit (a picture's or a request's); else null. NEVER taken from free text. */
const sidecarSha = (s: AnfrageStand): string | null => (s && 'sha' in s ? s.sha : null);

/**
 * Some stored picture of the event has no state of its own and its request does not cover it: "Stand fehlt" (Nachtrag 5, K13; per picture since
 * the eighth Gang). The ONE rule is `bilderOhneStand`; a decision has no request state, so `anfrage` is left out for it.
 */
const fehltStand = (refs: readonly BoardRef[] | undefined, anfrage?: AnfrageDeckung): boolean =>
  bilderOhneStand(refs, anfrage).length > 0;

/** The first run of 7-40 hex characters (word boundaries) of a free text that has at least one letter a-f; else null. A digits-only run (a date, a number) is not a hash. */
export function technikHex(technik: string | null | undefined): string | null {
  if (!technik) return null;
  for (const m of technik.matchAll(/(?<![0-9A-Za-z_])[0-9a-fA-F]{7,40}(?![0-9A-Za-z_])/g))
    if (/[a-fA-F]/.test(m[0])) return m[0];
  return null;
}

const bilderVon = (refs: readonly BoardRef[] | undefined, anfrage?: AnfrageDeckung): VerlaufEreignis['bilder'] => {
  const fehlt = new Set(bilderOhneStand(refs, anfrage));
  return (refs ?? [])
    .filter((r): r is Extract<BoardRef, { art: 'datei' }> => r.art === 'datei')
    .map((r) => ({
      host: r.host,
      pfad: r.pfad,
      board_kopie: r.kopie?.id ?? null,
      // The picture's own state, unchanged (`extra` included); an old picture has none ("Stand unklar": null, nothing is guessed).
      stand: r.stand ?? (r.ohneStand ? { ohneStand: r.ohneStand.grund } : null),
      ...(r.kopie && fehlt.has(r.kopie.id) ? { stand_fehlt: true as const } : {}),
    }));
};

/** Every Joe event of one card (unsorted). Pure; reads only the protocol. */
export function verlaufEreignisse(k: VerlaufKarte): VerlaufEreignis[] {
  const entries = k.entries;
  const geloescht = istGeloescht(entries);
  const basis = (e: BoardEntry) => ({
    karte: k.task,
    karte_titel: k.titel,
    projekt: k.projekt,
    abteilung: k.abt,
    ereignis_id: e.id,
    datum_iso: e.ts,
    // Never guessed: a line without the `klick` field (an old line) has no known source.
    herkunft: e.klick?.quelle ?? null,
    klickweg: e.klick?.weg ?? null,
    geloescht,
  });
  const anfrageVon = (id: string | undefined | null) =>
    id ? entries.find((x) => x.station === 'anfrage' && x.id === id && x.anfrage) : undefined;
  const out: VerlaufEreignis[] = [];
  const kette = antwortKette(entries);
  for (const e of entries) {
    if (e.station === 'entschieden' && e.wahl && kette.has(e.id)) {
      const q = entries.find((x) => x.station === 'entscheidung' && x.id === e.ref && x.entscheidung);
      const g = kette.get(e.id)!;
      const erste = entries.findIndex((x) => x.station === 'entschieden' && x.ref === e.ref && kette.has(x.id));
      const zurueck = entries.find((x, i) => x.station === 'zurueckgezogen' && x.ref === e.ref && i > erste);
      out.push({
        ...basis(e),
        typ: 'entscheidung',
        joe_antwort: { ...(e.wahl.option ? { option: e.wahl.option } : {}), text: e.wahl.text },
        anfrage_id: null,
        frage: q?.text ?? null,
        technik: null,
        technik_hex: null,
        // The state of the decision's pictures as a whole (made by the server); null for an old decision or one without a picture.
        commit: sidecarSha(standVonAnfrage({ stand: q?.entscheidung?.stand }, q?.refs)),
        stand: standVonAnfrage({ stand: q?.entscheidung?.stand }, q?.refs),
        stand_fehlt: fehltStand(q?.refs),
        bilder: bilderVon(q?.refs),
        ersetzt: e.aendert ?? null,
        ersetzt_durch: g.ersetztDurch ?? null,
        ...(zurueck ? { zurueckgezogen: { grund: zurueck.text, ts: zurueck.ts } } : {}),
        ...(q?.entscheidung
          ? {
              optionen: q.entscheidung.optionen,
              ...(q.entscheidung.ohneOption ? { ohne_option: q.entscheidung.ohneOption } : {}),
              ...(q.entscheidung.empfehlung ? { empfehlung: q.entscheidung.empfehlung } : {}),
            }
          : {}),
      });
    } else if (e.station === 'abnahme' || e.station === 'nachbessern') {
      const an = anfrageVon(e.anfrageId);
      const stand = standVonAnfrage(an?.anfrage, an?.refs);
      out.push({
        ...basis(e),
        typ: e.station,
        joe_antwort: e.text.trim() || null,
        // The click names ITS request: not the newest one. An old click without the id has no request, no state.
        anfrage_id: e.anfrageId ?? null,
        frage: an?.anfrage?.frage ?? null,
        technik: an?.anfrage?.technik ?? null,
        technik_hex: technikHex(an?.anfrage?.technik),
        commit: sidecarSha(stand),
        stand,
        stand_fehlt: fehltStand(an?.refs, an?.anfrage),
        bilder: bilderVon(an?.refs, an?.anfrage),
        ersetzt: null,
        ersetzt_durch: null,
        ...(an?.anfrage ? { aenderung: an.anfrage.aenderung } : {}),
      });
    } else if (e.station === 'urteil' && e.urteil) {
      const an = anfrageVon(e.ref);
      const stand = standVonAnfrage(an?.anfrage, an?.refs);
      out.push({
        ...basis(e),
        typ: 'urteil',
        joe_antwort: { punkt: e.urteil.punkt, wert: e.urteil.wert, ...(e.urteil.text ? { text: e.urteil.text } : {}) },
        anfrage_id: e.ref ?? null,
        frage: an?.anfrage?.frage ?? null,
        technik: an?.anfrage?.technik ?? null,
        technik_hex: technikHex(an?.anfrage?.technik),
        commit: sidecarSha(stand),
        stand,
        stand_fehlt: fehltStand(an?.refs, an?.anfrage),
        bilder: bilderVon(an?.refs, an?.anfrage),
        ersetzt: null,
        ersetzt_durch: null,
        ...(an?.anfrage ? { aenderung: an.anfrage.aenderung } : {}),
      });
    }
  }
  return out;
}

/** The export form of an event: the fields of BK's export (plus `projekt`, `ersetzt`, `ersetzt_durch`, `zurueckgezogen`); the detail extras are left out. */
export function ereignisExport(
  e: VerlaufEreignis
): Omit<VerlaufEreignis, 'optionen' | 'empfehlung' | 'aenderung'> & Pick<VerlaufEreignis, 'optionen'> {
  const { optionen, empfehlung: _e, aenderung: _a, ...rest } = e;
  // Nachtrag 6: the mapping of pictures to options (`optionen[].bilder`, `ohne_option`) is part of the export of a decision with one.
  const mitZuordnung = optionen?.some((o) => o.bilder?.length) || e.ohne_option?.length;
  return mitZuordnung ? { ...rest, optionen } : rest;
}

/** Oldest first; the same time by id: a total order (the export pages upwards). */
export const vergleicheEreignisse = (
  a: Pick<VerlaufEreignis, 'datum_iso' | 'ereignis_id'>,
  b: Pick<VerlaufEreignis, 'datum_iso' | 'ereignis_id'>
): number =>
  Date.parse(a.datum_iso) - Date.parse(b.datum_iso) ||
  (a.ereignis_id < b.ereignis_id ? -1 : a.ereignis_id > b.ereignis_id ? 1 : 0);

export interface EreignisFilter {
  art?: readonly EreignisTyp[];
  abt?: string;
  q?: string;
  /** Epoch ms: only events at or after this time (`>=`; the reader removes doubles by `ereignis_id`). */
  seit?: number;
}

const ereignisText = (e: VerlaufEreignis): string => {
  const a = e.joe_antwort;
  return [
    e.karte_titel,
    e.frage,
    e.technik,
    e.zurueckgezogen?.grund,
    typeof a === 'string' ? a : a?.text,
    ...(e.optionen ?? []).map((o) => o.text),
  ]
    .filter((x): x is string => typeof x === 'string')
    .join('\n')
    .toLowerCase();
};

export function filtereEreignisse(liste: readonly VerlaufEreignis[], f: EreignisFilter): VerlaufEreignis[] {
  const q = f.q?.trim().toLowerCase();
  return liste.filter(
    (e) =>
      (!f.art?.length || f.art.includes(e.typ)) &&
      (!f.abt || e.abteilung === f.abt) &&
      (f.seit === undefined || Date.parse(e.datum_iso) >= f.seit) &&
      (!q || ereignisText(e).includes(q))
  );
}

/** The page of an ascending list behind the cursor `nach` (STRICTLY after it in the order), at most `n`; `weiter` is the time of the page's last event, `weiterNach` its cursor. */
export function seiteEreignisse(
  aufsteigend: readonly VerlaufEreignis[],
  nach: { ts: string; id: string } | null,
  n: number
): { ereignisse: VerlaufEreignis[]; weiter: string | null; weiterNach: string | null } {
  const rest = nach
    ? aufsteigend.filter((e) => vergleicheEreignisse({ datum_iso: nach.ts, ereignis_id: nach.id }, e) < 0)
    : [...aufsteigend];
  const ereignisse = rest.slice(0, n);
  const mehr = rest.length > n;
  const last = ereignisse[ereignisse.length - 1];
  return {
    ereignisse,
    weiter: mehr && last ? last.datum_iso : null,
    weiterNach: mehr && last ? `${last.datum_iso}|${last.ereignis_id}` : null,
  };
}
