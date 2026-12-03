/**
 * @fileoverview Entries of a session that is not the card's owner (Paket D5'; downstream, Randalix fork): who counts as foreign, how
 * the mark reads, and the bundling of the mailbox line. NO new lock: every session may still write `ursache`, `befund`, `fix`, `beleg`
 * and `notiz` on every card; the entry only carries who it came from (`fremd`, e.g. "QA"), and the owner (else the lead) is told.
 *
 * - Foreign = not the owner by the rule of `darfAufKarte` at the time of writing. The lead of the card's department is NOT foreign;
 *   a coordinator is ("Koordination"), any other session by its department ("QA" for `qa`), else "andere Sitzung".
 * - The department comes from the resolved session (`abteilungOf`), never from the body.
 * - The mailbox line only for `ursache`, `befund`, `fix`, `beleg` (not `notiz`); several entries of one session on one card within
 *   `FREMD_FENSTER_MS` come as ONE line (the first one goes out, the others are absorbed; no timer of its own).
 */

export const FREMD_STATIONEN = new Set(['ursache', 'befund', 'fix', 'beleg', 'notiz']);
/** The stations that also tell the owner (not `notiz`). */
export const FREMD_MELDUNG = new Set(['ursache', 'befund', 'fix', 'beleg']);
export const FREMD_FENSTER_MS = 2 * 60_000;
export const FREMD_MAX = 40;

/** The mark of a foreign entry. `rolle`: what the writer is to the card; `abt`: its department. Pure. */
export function fremdLabel(rolle: 'koordination' | 'andere', abt: string | null): string {
  if (rolle === 'koordination') return 'Koordination';
  if (!abt) return 'andere Sitzung';
  const t = abt.replace(/\s+/g, ' ').trim().slice(0, FREMD_MAX);
  return t.toLowerCase() === 'qa' ? 'QA' : t;
}

/** Whether a stored `fremd` is well-formed (one short line). */
export const fremdOk = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= FREMD_MAX && !/[\n\r\t]/.test(v);

/** Bundles the mailbox line per (writer, card): true = send now, false = absorbed by an earlier line inside the window. */
export class FremdMelder {
  private readonly zuletzt = new Map<string, number>();
  constructor(
    private readonly fensterMs = FREMD_FENSTER_MS,
    private readonly jetzt: () => number = Date.now
  ) {}

  nimm(von: string, task: string): boolean {
    const t = this.jetzt();
    for (const [k, at] of this.zuletzt) if (t - at >= this.fensterMs) this.zuletzt.delete(k);
    const key = `${von}|${task}`;
    if (this.zuletzt.has(key)) return false;
    this.zuletzt.set(key, t);
    return true;
  }
}
