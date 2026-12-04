/**
 * @fileoverview The state ("Stand") an approval is about (downstream, Randalix fork; Pflicht-Stand, abnahme-sha-pflicht-plan.md), derived
 * when it is READ and never stored: a Joe click (`abnahme` / `nachbessern`) carries its request's id (`anfrageId`), a check-point verdict
 * (`urteil`) names the request (`ref`), and the request carries `commit` or `ohneStand`. Pure.
 *
 *   { sha, branch, repo, devRef, inDev, geprueftAm }   the commit the agent's own git named
 *   { ohneStand: "<Grund>" }                            a request for something without code
 *   null                                                "Stand unklar": an old request, or a click that names no request
 *
 * Nothing is guessed: a click without `anfrageId` (from before the id was recorded) is `null`, never "the request before it".
 * A request is never changed (the protocol is append-only; a new version is a new entry with a new id, and the click names the id Joe
 * saw), so the state a click inherits through its id stays the one he saw.
 *
 * @module board/board-anfrage-stand
 */
import type { AnfrageCommit, BoardAnfrage, BoardEntry } from './board-store.js';

export type AnfrageStand = AnfrageCommit | { ohneStand: string } | null;

/** The state of one request (`anfrage` of its entry). */
export function standVonAnfrage(a: Pick<BoardAnfrage, 'commit' | 'ohneStand'> | null | undefined): AnfrageStand {
  if (a?.commit) {
    const c = a.commit;
    return { sha: c.sha, branch: c.branch, repo: c.repo, devRef: c.devRef, inDev: c.inDev, geprueftAm: c.geprueftAm };
  }
  if (a?.ohneStand?.grund) return { ohneStand: a.ohneStand.grund };
  return null;
}

/** The state of the request an id names, among the entries of a card; `null` for no id or an id that names no request of the card. */
export function standZuAnfrageId(
  entries: readonly Pick<BoardEntry, 'id' | 'station' | 'anfrage'>[],
  anfrageId: string | undefined | null
): AnfrageStand {
  if (!anfrageId) return null;
  const an = entries.find((e) => e.station === 'anfrage' && e.id === anfrageId);
  return standVonAnfrage(an?.anfrage);
}

/** The short text of a state for one line: `abc1234`, `kein Code-Stand: <Grund>` or `Stand unklar`. */
export function standKurz(s: AnfrageStand): string {
  if (!s) return 'Stand unklar';
  if ('ohneStand' in s) return `kein Code-Stand: ${s.ohneStand}`;
  return s.sha.slice(0, 7);
}
