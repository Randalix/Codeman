/**
 * @fileoverview Wall-clock time in one time zone (Paket S2; downstream, Randalix fork): the pure helpers behind "ruhend" (day time
 * only), the slot's `HH:MM` and "Heute". The server stands in Berlin (`BOARD_TZ`, like `tagesendeBerlin`); the zone is a parameter so a
 * test can cross a clock change. No imports: both `board-stand.ts` and `board-slot.ts` use it.
 */

export const BOARD_TZ = 'Europe/Berlin';

const formatter = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = formatter.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatter.set(tz, f);
  }
  return f;
}

export interface Wandzeit {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

/** The wall clock of the instant `ms` in `tz`. */
export function wandzeit(ms: number, tz: string = BOARD_TZ): Wandzeit {
  const teile = fmt(tz).formatToParts(new Date(ms));
  const n = (t: string) => Number(teile.find((x) => x.type === t)?.value);
  return { y: n('year'), m: n('month'), d: n('day'), h: n('hour'), mi: n('minute'), s: n('second') };
}

const zwei = (n: number) => String(n).padStart(2, '0');

/** The date (`JJJJ-MM-TT`) of the instant `ms` in `tz`. */
export function datumVon(ms: number, tz: string = BOARD_TZ): string {
  const w = wandzeit(ms, tz);
  return `${w.y}-${zwei(w.m)}-${zwei(w.d)}`;
}

/** `datum` plus `n` days (calendar arithmetic, no zone). */
export function datumPlus(datum: string, n: number): string {
  const [y, m, d] = datum.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${zwei(t.getUTCMonth() + 1)}-${zwei(t.getUTCDate())}`;
}

/** Whether `datum` is a real calendar date `JJJJ-MM-TT`. */
export function datumOk(datum: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(datum);
  if (!m) return false;
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return t.getUTCFullYear() === Number(m[1]) && t.getUTCMonth() === Number(m[2]) - 1 && t.getUTCDate() === Number(m[3]);
}

/** The instant at which the wall clock of `tz` reads `datum` `h`:`mi` (a time that does not exist on a clock change moves on). */
export function wandzeitZuMs(datum: string, h: number, mi: number, tz: string = BOARD_TZ): number {
  const [y, m, d] = datum.split('-').map(Number);
  const wand = Date.UTC(y, m - 1, d, h, mi, 0);
  // The offset at the guess, then at the corrected guess (a clock change between the two settles on the second).
  const off = (t: number) => {
    const w = wandzeit(t, tz);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000;
  };
  const erst = wand - off(wand);
  return wand - off(erst);
}

/** 0:00 of the day of `ms` in `tz`, as an instant. */
export function tagesanfang(ms: number, tz: string = BOARD_TZ): number {
  return wandzeitZuMs(datumVon(ms, tz), 0, 0, tz);
}

/** `HH:MM` of the instant in `tz`. */
export function uhrzeit(ms: number, tz: string = BOARD_TZ): string {
  const w = wandzeit(ms, tz);
  return `${zwei(w.h)}:${zwei(w.mi)}`;
}
