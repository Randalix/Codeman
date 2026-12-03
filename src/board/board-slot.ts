/**
 * @fileoverview Paket S2 (slots; downstream, Randalix fork): the pure part. A slot is a planned stretch of work on a machine ("Huff
 * 14:47-15:04 build (qa-w3)"). Its lines live in the station `slot` (board-store.ts); here they are folded into the slots of a card,
 * the one slot a list shows is chosen, and the written time (`HH:MM-HH:MM`, optionally a day) is turned into two instants in Berlin.
 * The SERVER decides all of it with its own `now`; the browser shows `zeile`/`ueberfaellig`/`ueberzogen` and computes nothing.
 */
import { SLOT_STATION, type BoardEntry, type SlotStatus, type SlotZeile } from './board-store.js';
import { BOARD_TZ, datumOk, datumPlus, datumVon, uhrzeit, wandzeitZuMs } from './board-zeit.js';

/** One slot, all its lines folded. */
export interface Slot {
  slot: string;
  von: string;
  bis: string;
  wer: string;
  was: string;
  ort: string;
  sha?: string;
  status: SlotStatus;
  /** When the newest line of this slot was written. */
  ts: string;
}

/** A slot as the board shows it (the server's `now` decided the flags). */
export interface SlotAnsicht extends Slot {
  /** The one line: "Huff 14:47–15:04 build (qa-w3)", "bis morgen HH:MM" when it ends on a later day. */
  zeile: string;
  /** `laeuft` with its end passed: shown as "überzogen". */
  ueberzogen: boolean;
  /** `geplant` with its end passed: shown as "überfällig" (only a display, the server changes no status). */
  ueberfaellig: boolean;
}

const KOMPLETT = ['von', 'bis', 'wer', 'was', 'ort'] as const;

/**
 * The slots of a card: the lines of one id folded, the newest wins per field (`sha: null` removes the sha). A line for an id that has
 * no complete first line ("neu") is ignored (K8). Order: by start. Pure.
 */
export function foldSlots(entries: readonly BoardEntry[]): Slot[] {
  const by = new Map<string, Slot>();
  for (const e of entries) {
    if (e.station !== SLOT_STATION || !e.slot) continue;
    const z: SlotZeile = e.slot;
    let s = by.get(z.slot);
    if (!s) {
      if (!KOMPLETT.every((k) => z[k] !== undefined)) continue;
      s = {
        slot: z.slot,
        von: z.von!,
        bis: z.bis!,
        wer: z.wer!,
        was: z.was!,
        ort: z.ort!,
        status: z.status ?? 'geplant',
        ts: e.ts,
      };
      if (typeof z.sha === 'string') s.sha = z.sha;
      by.set(z.slot, s);
      continue;
    }
    if (z.von !== undefined) s.von = z.von;
    if (z.bis !== undefined) s.bis = z.bis;
    if (z.wer !== undefined) s.wer = z.wer;
    if (z.was !== undefined) s.was = z.was;
    if (z.ort !== undefined) s.ort = z.ort;
    if (z.status !== undefined) s.status = z.status;
    if (z.sha === null) delete s.sha;
    else if (z.sha !== undefined) s.sha = z.sha;
    s.ts = e.ts;
  }
  return [...by.values()].sort((a, b) => a.von.localeCompare(b.von) || a.slot.localeCompare(b.slot));
}

/** "Huff 14:47–15:04 build (qa-w3)"; an end on a later day than the start reads "bis morgen HH:MM" (or the date). */
export function slotZeile(s: Slot, tz: string = BOARD_TZ): string {
  const von = Date.parse(s.von);
  const bis = Date.parse(s.bis);
  const tagVon = datumVon(von, tz);
  const tagBis = datumVon(bis, tz);
  const ende =
    tagBis === tagVon
      ? uhrzeit(bis, tz)
      : tagBis === datumPlus(tagVon, 1)
        ? `bis morgen ${uhrzeit(bis, tz)}`
        : `bis ${tagBis} ${uhrzeit(bis, tz)}`;
  const anfang = uhrzeit(von, tz);
  const zeit = tagBis === tagVon ? `${anfang}–${ende}` : `${anfang} ${ende}`;
  return `${s.ort} ${zeit} ${s.was} (${s.wer})`;
}

export function slotAnsicht(s: Slot, now: number, tz: string = BOARD_TZ): SlotAnsicht {
  const vorbei = Date.parse(s.bis) < now;
  return {
    ...s,
    zeile: slotZeile(s, tz),
    ueberzogen: s.status === 'laeuft' && vorbei,
    ueberfaellig: s.status === 'geplant' && vorbei,
  };
}

/**
 * The ONE slot a list shows per card: a running one first (K12: kept even when its end has passed, flagged "überzogen"), else the
 * next planned one whose end lies ahead (earliest start). Finished, cancelled and overdue ones are not shown there. Pure.
 */
export function slotAnzeige(slots: readonly Slot[], now: number, tz: string = BOARD_TZ): SlotAnsicht | null {
  const laeuft = slots.filter((s) => s.status === 'laeuft').sort((a, b) => a.von.localeCompare(b.von))[0];
  if (laeuft) return slotAnsicht(laeuft, now, tz);
  const geplant = slots
    .filter((s) => s.status === 'geplant' && Date.parse(s.bis) >= now)
    .sort((a, b) => a.von.localeCompare(b.von))[0];
  return geplant ? slotAnsicht(geplant, now, tz) : null;
}

/**
 * The slots of the card that `show` and the card view list: those that START today in Berlin (K12), plus every one still open
 * (`geplant` or `laeuft`) from another day, so an open slot of yesterday can be found and changed. Pure.
 */
export function slotsDesTages(slots: readonly Slot[], now: number, tz: string = BOARD_TZ): SlotAnsicht[] {
  const heute = datumVon(now, tz);
  return slots
    .filter((s) => datumVon(Date.parse(s.von), tz) === heute || s.status === 'geplant' || s.status === 'laeuft')
    .map((s) => slotAnsicht(s, now, tz));
}

export interface ZeitEingabe {
  zeit?: unknown;
  datum?: unknown;
  morgen?: unknown;
}

const ZEIT_RE = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/;

/**
 * K2/K6: the written time `HH:MM-HH:MM` (Berlin) with an optional day (`datum`, or `morgen`; both = error; none = `heute`, the day
 * a change keeps from the slot) becomes two instants; an end before the start ends on the next day. Resolved by the SERVER at the
 * moment of writing. Pure. Returns ISO strings or an error text.
 */
export function slotZeitAufloesen(
  inp: ZeitEingabe,
  jetzt: number,
  heute: string | null = null,
  tz: string = BOARD_TZ
): { von: string; bis: string } | { error: string } {
  if (typeof inp.zeit !== 'string') return { error: 'zeit: HH:MM-HH:MM' };
  const m = ZEIT_RE.exec(inp.zeit.trim());
  if (!m) return { error: 'zeit: HH:MM-HH:MM (two times of the day)' };
  const [h1, m1, h2, m2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (h1 > 23 || m1 > 59 || h2 > 23 || m2 > 59) return { error: 'zeit: two valid times of the day (00:00 to 23:59)' };
  if (inp.datum !== undefined && inp.morgen === true) return { error: 'datum and morgen together: use one of them' };
  let tag: string;
  if (inp.datum !== undefined) {
    if (typeof inp.datum !== 'string' || !datumOk(inp.datum)) return { error: 'datum: JJJJ-MM-TT (a real date)' };
    tag = inp.datum;
  } else if (inp.morgen === true) tag = datumPlus(datumVon(jetzt, tz), 1);
  else if (inp.morgen !== undefined && inp.morgen !== false) return { error: 'morgen: true or false' };
  else tag = heute ?? datumVon(jetzt, tz);
  const von = wandzeitZuMs(tag, h1, m1, tz);
  const bisTag = h2 * 60 + m2 < h1 * 60 + m1 ? datumPlus(tag, 1) : tag;
  const bis = wandzeitZuMs(bisTag, h2, m2, tz);
  if (bis === von) return { error: 'zeit: the end equals the start (a slot has a length)' };
  return { von: new Date(von).toISOString(), bis: new Date(bis).toISOString() };
}
