/**
 * @fileoverview The one-line text of the state an approval request hangs on (C2, `board abnahme --commit`; downstream, Randalix
 * fork): "Stand: abc1234 (<branch>, <repo>) · in dev: ja | nein | unbekannt (vom Agenten geprüft, <Zeit>)". Never "in dev: ja"
 * without the time of the check (Nachtrag K6); a request without the field reads "Stand unklar" (or "kein Code-Stand: <Grund>"). The browser keeps its own twin
 * of this text (board-stand-ui.js `boardCommitZeile`), the CLI and the server's preview use this one.
 */

import type { AnfrageCommit, BildStand } from './board-store.js';

export const kurzSha = (sha: string): string => sha.slice(0, 7);

/** The line of a request that has neither a commit nor a reason: its state is unknown, never guessed. */
export const STAND_UNKLAR = 'Stand unklar';
/** The line of a request for something without code: `kein Code-Stand: <Grund>`. */
export const keinCodeStand = (grund: string): string => `kein Code-Stand: ${grund}`;

/**
 * `zeit`: the time of the check in words or as a date, written by the caller ("vor 2 h", "2026-12-03 10:41"). Without a commit:
 * "kein Code-Stand: <Grund>" when the request says why (`ohneStand`), else "Stand unklar" (an old request).
 */
export function commitZeile(
  c: AnfrageCommit | undefined | null,
  zeit: string,
  ohneStand?: { grund: string } | null
): string {
  if (!c) return ohneStand?.grund ? keinCodeStand(ohneStand.grund) : STAND_UNKLAR;
  const dev = c.inDev === true ? 'ja' : c.inDev === false ? 'nein' : 'unbekannt';
  return `Stand: ${kurzSha(c.sha)} (${c.branch}, ${c.repo}) · in dev: ${dev} (vom Agenten geprüft, ${zeit})`;
}

/** The time of the check as a date for a place without a clock of its own: "2026-12-03 10:41". */
export const pruefZeit = (iso: string): string => iso.slice(0, 16).replace('T', ' ');

/**
 * The line under ONE picture (Stand-Sperren S2a): `Stand abc1234 (branch, repo)`, then what is known about the working tree and "in dev".
 * The working tree is told ONLY by `dirty`: true = "nicht committet, Patch <sha256 8>", null = "Arbeitsbaum nicht geprüft" (a state from
 * `--sha` / `--stand` without a sidecar: the agent's git does not know which tree made the picture), false = nothing. A snapshot
 * (`head_sha` is not `sha`) always says "Snapshot von <head_sha 7>", and that never stands for "dirty". A state from a sidecar never
 * checked "in dev" (devRef and inDev are null): "in dev: ungeprüft". The browser keeps its twin (board-stand-ui.js `boardBildStandText`).
 */
export function bildStandText(s: BildStand): string {
  const teile = [`Stand ${kurzSha(s.sha)} (${s.branch}, ${s.repo})`];
  if (s.head_sha && s.head_sha !== s.sha) teile.push(`Snapshot von ${kurzSha(s.head_sha)}`);
  if (s.dirty === true) teile.push(`nicht committet, Patch ${(s.patch_sha256 ?? '').slice(0, 8)}`);
  else if (s.dirty === null) teile.push('Arbeitsbaum nicht geprüft');
  if (s.quelle === 'sidecar' && s.devRef === null && s.inDev === null) teile.push('in dev: ungeprüft');
  else if (s.quelle === 'git')
    teile.push(`in dev: ${s.inDev === true ? 'ja' : s.inDev === false ? 'nein' : 'unbekannt'}`);
  return teile.join(' · ');
}

/** The line of a picture that has a reason instead of a state. */
export const bildOhneStandText = (grund: string): string => keinCodeStand(grund);
