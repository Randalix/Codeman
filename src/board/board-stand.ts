/**
 * @fileoverview The progress line of a card and what the board shows of it (F1 "Stand"; downstream, Randalix fork;
 * fortschritt-f1-auftrag.md, review-fortschritt-plan.md W1, W2, K4).
 *
 * The station `stand` (board-store.ts: fields `fertig`, `laeuft`, `naechstes`, `wartet`, one line each, its own pot) is written
 * by the card's owner, the lead of its department or the project's coordinator, only from a Codeman session; Joe writes
 * comments. Only the newest valid line counts, older ones stay in the history. An OLD note that starts with "Stand:" is only a
 * substitute display while the card has no real line (marked "aus Notiz", the sentence as a whole, never split into fields);
 * Joe's notes and the server's quiet ones never count. A note starting with "befund:", "fix:" or "ursache:" stays a note, never a
 * station (a rule, not a reading of free text).
 *
 * `standAnzeige()` is the ONE place that decides what a card shows: the lines, their age and the age chip (W2). The chip hangs
 * on the card's own status `aktiv` (a card without a head, Taskwarrior only: the flow category `run` or `stuck`), NOT on the
 * category, and it stays when the card is `stuck`. Thresholds: under 12 h neutral, from 12 h orange, from 24 h red; "aktiv"
 * without any line: "kein Stand" (orange). A card Joe stopped (tag `wartet_joe`, read from the card's own tags AND Taskwarrior's)
 * shows a neutral "angehalten" instead of a chip, status `wartet` a neutral "wartet"; never "wartet auf Joe": that stays with its
 * one source (an open request or decision, the category `wait`). Nothing here changes a category, a queue or a notice.
 */

import { STAND_ETIKETT, STAND_FELDER, type BoardEntry, type StandFeld, type StandFelder } from './board-store.js';
import type { StatusWert } from './board-karte.js';
import { BOARD_TZ, datumPlus, datumVon, wandzeitZuMs } from './board-zeit.js';

/** From this age the chip turns orange, and red (constants in code, no board.json key). */
export const STAND_ORANGE_MS = 12 * 3600_000;
export const STAND_ROT_MS = 24 * 3600_000;
/** The list shows one line of about this length. */
export const STAND_ZEILE_MAX = 80;

export type StandStufe = 'neutral' | 'orange' | 'rot' | 'kein';

export interface StandAnzeige {
  /** The newest valid progress line's fields; null while there is none. */
  stand: StandFelder | null;
  /** The whole sentence of an old "Stand:" note when the card has no real line (shown marked "aus Notiz"). */
  notiz: string | null;
  quelle: 'stand' | 'notiz' | null;
  /** When the line (or the note) was written, and the session that wrote it. */
  ts: string | null;
  von: string | null;
  /** The age chip: null = no chip; `kein` = "kein Stand" (orange). */
  alterStufe: StandStufe | null;
  /** A neutral note instead of a chip: Joe stopped the card, or it waits (for whom is in the line `wartet`). */
  hinweis: 'angehalten' | 'wartet' | null;
  /** S1 (K1): when each field of the shown line last CHANGED (derived from the chain of lines; a carried-over field keeps its time). */
  feldTs: Partial<Record<'fertig' | 'laeuft' | 'naechstes' | 'wartet', string>> | null;
  /** S1: how many progress lines the card has (the cap is MAX_STAND_PER_CARD). */
  anzahl: number;
  /** The one line of the list: "Läuft: …", else "Als Nächstes: …", else "Fertig: …", else the note; at most ~80 characters. */
  zeile: string | null;
}

export interface StandEingabe {
  entries: readonly BoardEntry[];
  /** The card's own status; null for a card without a head (Taskwarrior only). */
  status: StatusWert | null;
  /** The card's own tags and Taskwarrior's, together. */
  tags: readonly string[];
  /** The flow category after the board's own rules (used only for a card without a head). */
  category: string;
  now: number;
}

/** The newest valid progress line, or null. */
export function neuesterStand(
  entries: readonly BoardEntry[]
): { felder: StandFelder; ts: string; von: string | null } | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.station !== 'stand' || !e.stand) continue;
    if (!STAND_FELDER.some((k) => e.stand?.[k])) continue;
    return { felder: e.stand, ts: e.ts, von: e.autor?.name ?? null };
  }
  return null;
}

/**
 * S1 (K1): when each field of the newest progress line last changed, from the chain of lines (no new stored field): walking the
 * lines oldest first, a field gets the time of the line in which its value became what it is now (set, changed or cleared and set
 * again); a value that is carried over unchanged keeps its earlier time. Pure.
 */
export function standFeldTs(entries: readonly BoardEntry[]): Partial<Record<StandFeld, string>> {
  const ts: Partial<Record<StandFeld, string>> = {};
  const wert: Partial<Record<StandFeld, string>> = {};
  for (const e of entries) {
    if (e.station !== 'stand' || !e.stand || !STAND_FELDER.some((k) => e.stand?.[k])) continue;
    for (const k of STAND_FELDER) {
      const v = e.stand[k];
      if (v === undefined) {
        delete wert[k];
        delete ts[k];
      } else if (wert[k] !== v) {
        wert[k] = v;
        ts[k] = e.ts;
      }
    }
  }
  return ts;
}

/**
 * S1 (b): the fields of a new line when the caller names only some (`uebernehmen`): a field the caller gives replaces the old
 * one, a field given as `-` is cleared, a field not given is taken from the newest line. `geaendert` is false when the result
 * equals the newest line (nothing to write). `leer`: nothing is left. Pure.
 */
export function standMischen(
  alt: StandFelder | null,
  eingabe: Readonly<Record<string, string | undefined>>
): { felder: StandFelder; geaendert: boolean; leer: boolean } {
  const felder: StandFelder = {};
  for (const k of STAND_FELDER) {
    const v = eingabe[k];
    if (v === undefined) {
      if (alt?.[k]) felder[k] = alt[k];
    } else if (v.trim() !== '-' && v.trim() !== '') felder[k] = v.trim();
  }
  const gleich = STAND_FELDER.every((k) => (felder[k] ?? '') === (alt?.[k] ?? ''));
  return { felder, geaendert: !gleich, leer: !STAND_FELDER.some((k) => felder[k]) };
}

const STAND_NOTIZ_RE = /^\s*stand\s*:/i;

/** The newest old "Stand:" note of an agent (not Joe's, not the server's quiet ones), or null. */
export function neuesteStandNotiz(
  entries: readonly BoardEntry[]
): { text: string; ts: string; von: string | null } | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.station !== 'notiz' || e.leise || e.klick || !e.autor) continue;
    if (!STAND_NOTIZ_RE.test(e.text)) continue;
    return { text: e.text.trim(), ts: e.ts, von: e.autor.name };
  }
  return null;
}

const kuerze = (t: string, max: number): string => (t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t);

/** The one line of the list for these fields. */
export function standZeile(f: StandFelder): string | null {
  const k = f.laeuft ? 'laeuft' : f.naechstes ? 'naechstes' : f.fertig ? 'fertig' : f.wartet ? 'wartet' : null;
  return k ? kuerze(`${STAND_ETIKETT[k]}: ${f[k]}`, STAND_ZEILE_MAX) : null;
}

export function stufeFuerAlter(alterMs: number): Exclude<StandStufe, 'kein'> {
  return alterMs >= STAND_ROT_MS ? 'rot' : alterMs >= STAND_ORANGE_MS ? 'orange' : 'neutral';
}

export function standAnzeige(inp: StandEingabe): StandAnzeige {
  const zeile = neuesterStand(inp.entries);
  const notiz = zeile ? null : neuesteStandNotiz(inp.entries);
  const ts = zeile?.ts ?? notiz?.ts ?? null;
  const hatKopf = inp.status !== null;
  const beendet = inp.status === 'fertig' || inp.status === 'geparkt';
  // Joe stopped the card (a free tag today): a neutral note, no age colour, never a question to Joe.
  const angehalten = !beendet && inp.tags.includes('wartet_joe');
  const hinweis: StandAnzeige['hinweis'] = angehalten ? 'angehalten' : inp.status === 'wartet' ? 'wartet' : null;
  const aktiv = hatKopf ? inp.status === 'aktiv' : inp.category === 'run' || inp.category === 'stuck';
  let alterStufe: StandAnzeige['alterStufe'] = null;
  if (aktiv && !hinweis) alterStufe = ts ? stufeFuerAlter(Math.max(0, inp.now - Date.parse(ts))) : 'kein';
  return {
    stand: zeile?.felder ?? null,
    notiz: notiz?.text ?? null,
    quelle: zeile ? 'stand' : notiz ? 'notiz' : null,
    ts,
    von: zeile?.von ?? notiz?.von ?? null,
    alterStufe,
    hinweis,
    feldTs: zeile ? standFeldTs(inp.entries) : null,
    anzahl: inp.entries.filter((e) => e.station === 'stand').length,
    zeile: zeile ? standZeile(zeile.felder) : notiz ? kuerze(notiz.text, STAND_ZEILE_MAX) : null,
  };
}

/**
 * The working light of a card (F2, C1a): ONE value per card, from the same inputs as the age chip above (`standAnzeige`), the
 * precedence from the top: waits for Joe (`card.wartet`, the one source of "Für dich" and the notices: an open request or
 * decision, also on an approved or planned card), approved (Joe's click, category `ok`), parked, finished, waiting (status
 * `wartet`, or a card Joe stopped with the tag `wartet_joe`: the text then says "angehalten", as the chip does), in work
 * (`aktiv`), planned (`neu`). A card without a head (Taskwarrior only) goes by its category: plan → planned, run → in work,
 * stuck → "hängt", wait → waits for Joe, ok → approved. "im Test", "im Zug" and "in dev" come with F3 (events), not here.
 */
export type AmpelWert =
  | 'wartet_joe'
  | 'abgenommen'
  | 'geparkt'
  | 'fertig'
  | 'wartet'
  | 'in_arbeit'
  | 'geplant'
  | 'haengt';
export interface Ampel {
  wert: AmpelWert;
  /** Always shown with the colour. */
  text: string;
}
export interface AmpelEingabe {
  /** The card's own status; null for a card without a head. */
  status: StatusWert | null;
  tags: readonly string[];
  category: string;
  /** `card.wartet` is set: the same source as "Für dich". */
  wartetAufJoe: boolean;
}

const AMPEL_TEXT: Record<AmpelWert, string> = {
  wartet_joe: 'wartet auf Joe',
  abgenommen: 'abgenommen',
  geparkt: 'geparkt',
  fertig: 'fertig',
  wartet: 'wartet',
  in_arbeit: 'in Arbeit',
  geplant: 'geplant',
  haengt: 'hängt',
};

/** The order of the list "Arbeit jetzt": waits for Joe, in work, stuck, waiting, planned, the rest. */
export const AMPEL_REIHE: readonly AmpelWert[] = [
  'wartet_joe',
  'in_arbeit',
  'haengt',
  'wartet',
  'geplant',
  'abgenommen',
  'fertig',
  'geparkt',
];

export function arbeitsAmpel(inp: AmpelEingabe): Ampel {
  const a = (wert: AmpelWert, text = AMPEL_TEXT[wert]): Ampel => ({ wert, text });
  if (inp.wartetAufJoe) return a('wartet_joe');
  if (inp.status === null) {
    switch (inp.category) {
      case 'run':
        return a('in_arbeit');
      case 'stuck':
        return a('haengt');
      case 'wait':
        return a('wartet_joe');
      case 'ok':
        return a('abgenommen');
      default:
        return a('geplant');
    }
  }
  if (inp.category === 'ok') return a('abgenommen');
  if (inp.status === 'geparkt') return a('geparkt');
  if (inp.status === 'fertig') return a('fertig');
  // Joe stopped the card (a free tag): the same "angehalten" the chip shows, whatever the status still says.
  if (inp.tags.includes('wartet_joe')) return a('wartet', 'angehalten');
  if (inp.status === 'wartet') return a('wartet');
  if (inp.status === 'aktiv') return a('in_arbeit');
  return a('geplant');
}

/**
 * C-1b (K2): which cards "Läuft gerade" marks as stuck and puts on top of their group: the light "hängt" (only cards without a
 * card head have it) OR an active card ("in Arbeit") whose flow category is `stuck` (quiet for days). The browser keeps a twin
 * (board-laeuft-ui.js `boardHaengt`); test/board-laeuft.test.ts holds both to the same table.
 */
export function haengtKarte(ampel: { wert: string }, category: string): boolean {
  return ampel.wert === 'haengt' || (ampel.wert === 'in_arbeit' && category === 'stuck');
}

/** "Läuft gerade": the cards that are in work or stuck by the light, never by the raw category (C-1b, L1). */
export function laeuftGerade(ampel: { wert: string }, category: string): boolean {
  return ampel.wert === 'in_arbeit' || haengtKarte(ampel, category);
}

/** S2 (K3, K4): a card in work is "ruhend" after this much DAY time without activity. */
export const RUHEND_MS = 4 * 3_600_000;
/** The night in which the clock does not run: from `NACHT_ANFANG` (22 h) to `NACHT_ENDE` (8 h), wall clock of the zone. */
export const NACHT_ANFANG = 22;
export const NACHT_ENDE = 8;

/** The milliseconds between `von` and `bis` that lie in day time (`NACHT_ENDE`..`NACHT_ANFANG` of the zone's wall clock); stops counting at `grenze`. */
export function tageszeitMs(von: number, bis: number, tz: string = BOARD_TZ, grenze = Infinity): number {
  if (!(bis > von)) return 0;
  let summe = 0;
  let tag = datumVon(von, tz);
  const letzter = datumVon(bis, tz);
  // At most a year of days: far more than any `grenze` here needs (a day holds 14 h of day time).
  for (let i = 0; i < 400 && summe < grenze; i++) {
    const a = Math.max(von, wandzeitZuMs(tag, NACHT_ENDE, 0, tz));
    const b = Math.min(bis, wandzeitZuMs(tag, NACHT_ANFANG, 0, tz));
    if (b > a) summe += b - a;
    if (tag >= letzter) break;
    tag = datumPlus(tag, 1);
  }
  return summe;
}

/**
 * S2 (K3, K4): "ruhend" = the light is "in Arbeit", the card is not stuck (`haengtKarte`) and at least `RUHEND_MS` of DAY time passed
 * since its last activity. Never changes the light, the chip or the state; nothing is parked or reported by it. `lastActivity` null =
 * not ruhend. A pure function of its arguments (the server calls it with its own `now`; the browser does not compute it).
 */
export function ruhtKarte(
  ampel: { wert: string },
  category: string,
  lastActivity: string | null,
  now: number,
  tz: string = BOARD_TZ
): boolean {
  if (ampel.wert !== 'in_arbeit' || haengtKarte(ampel, category) || !lastActivity) return false;
  const t = Date.parse(lastActivity);
  if (!Number.isFinite(t)) return false;
  return tageszeitMs(t, now, tz, RUHEND_MS) >= RUHEND_MS;
}
