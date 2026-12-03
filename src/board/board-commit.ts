/**
 * @fileoverview The one-line text of the state an approval request hangs on (C2, `board abnahme --commit`; downstream, Randalix
 * fork): "Stand: abc1234 (<branch>, <repo>) · in dev: ja | nein | unbekannt (vom Agenten geprüft, <Zeit>)". Never "in dev: ja"
 * without the time of the check (Nachtrag K6); a request without the field reads "ohne Commit". The browser keeps its own twin
 * of this text (board-stand-ui.js `boardCommitZeile`), the CLI and the server's preview use this one.
 */

import type { AnfrageCommit } from './board-store.js';

export const kurzSha = (sha: string): string => sha.slice(0, 7);

/** `zeit`: the time of the check in words or as a date, written by the caller ("vor 2 h", "2026-12-03 10:41"). */
export function commitZeile(c: AnfrageCommit | undefined | null, zeit: string): string {
  if (!c) return 'ohne Commit';
  const dev = c.inDev === true ? 'ja' : c.inDev === false ? 'nein' : 'unbekannt';
  return `Stand: ${kurzSha(c.sha)} (${c.branch}, ${c.repo}) · in dev: ${dev} (vom Agenten geprüft, ${zeit})`;
}

/** The time of the check as a date for a place without a clock of its own: "2026-12-03 10:41". */
export const pruefZeit = (iso: string): string => iso.slice(0, 16).replace('T', ' ');
