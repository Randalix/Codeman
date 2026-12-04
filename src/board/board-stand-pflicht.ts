/**
 * @fileoverview The switch `stand_pflicht` of board.json (downstream, Randalix fork; Stand-Sperren S2a, Nachtrag 5, review K12). ONE function
 * gives its value, and every check (the route `GET /api/board/stand-pflicht`, the server's check of a decision and of an approval request)
 * uses exactly it. Absent or not a boolean: ON (a bad value is logged once). OFF: the server and the CLI no longer REQUIRE a state of a picture;
 * a state that is sent is still checked and stored, a sidecar error stays an error. Only Joe switches it off (through a checked script).
 *
 * How the server reads it: `loadBoardConfig()` reads board.json from disk at EVERY use (no cache), the way the other board.json settings
 * (`levelkarten`, `abendliste`, `benachrichtigung`) are read, so a change applies to the next request without a restart.
 *
 * @module board/board-stand-pflicht
 */
import type { BoardConfig } from './tw-source.js';

/** The values already warned about (one log line per distinct bad value, not one per request). */
const gewarnt = new Set<string>();

/** `stand_pflicht` of a loaded board.json: false only for the boolean `false`; absent or invalid is true. */
export function standPflichtAn(
  cfg: (BoardConfig & { stand_pflicht?: unknown }) | null,
  warn: (m: string) => void = (m) => console.warn(m)
): boolean {
  const v = cfg?.stand_pflicht;
  if (v === undefined) return true;
  if (typeof v === 'boolean') return v;
  const key = JSON.stringify(v) ?? String(v);
  if (!gewarnt.has(key)) {
    gewarnt.add(key);
    warn(`[board] board.json stand_pflicht must be true or false (got ${key.slice(0, 40)}): the state stays REQUIRED`);
  }
  return true;
}
