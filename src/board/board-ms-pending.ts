/**
 * @fileoverview The ONE place that knows which copies of a milestone are uploaded and not yet named by an entry
 * (level page, Teil Z, Z1; downstream, Randalix fork).
 *
 * Two kinds wait here: a session's copy for its next `meilenstein-info` (board-ms-routes.ts) and the rendered view of
 * a drawing Joe uploaded in the browser until his comment redeems it (board-punkt-kommentar-routes.ts). The
 * milestone's sweep asks `pendingFor()` and nothing else, so one upload can never remove the other's file. A wait
 * lasts an hour and is bound to project, milestone and origin (a session id, or the browser's way in); it is
 * redeemed once.
 */

import type { MsKommentarStore } from './board-ms-kommentar.js';

export const MS_PENDING_TTL_MS = 3_600_000;

export interface MsPendingEintrag {
  /** `<projekt>/<key>`. */
  ms: string;
  /** Who uploaded: `session:<id>` or `joe:<quelle>:<weg>`. */
  von: string;
  mime: string;
  size: number;
  at: number;
}

export class MsPending {
  private readonly eintraege = new Map<string, MsPendingEintrag>();

  constructor(
    private readonly kommentare: MsKommentarStore | null = null,
    private readonly now: () => number = Date.now
  ) {}

  add(id: string, e: Omit<MsPendingEintrag, 'at'>): void {
    this.verfallen();
    this.eintraege.set(id, { ...e, at: this.now() });
  }

  /** A live wait, or undefined (unknown or expired). */
  get(id: string): MsPendingEintrag | undefined {
    const e = this.eintraege.get(id);
    if (!e) return undefined;
    if (this.now() - e.at > MS_PENDING_TTL_MS) {
      this.eintraege.delete(id);
      return undefined;
    }
    return e;
  }

  delete(id: string): void {
    this.eintraege.delete(id);
  }

  private verfallen(): void {
    const t = this.now();
    for (const [id, e] of this.eintraege) if (t - e.at > MS_PENDING_TTL_MS) this.eintraege.delete(id);
  }

  /**
   * Copy ids of this milestone the sweep must keep: every wait (session copies and Joe's uploads) plus the views
   * the milestone's valid comments name (also taken-back ones).
   */
  pendingFor(projekt: string, key: string): Set<string> {
    this.verfallen();
    const ms = `${projekt}/${key}`;
    const out = new Set<string>();
    for (const [id, e] of this.eintraege) if (e.ms === ms) out.add(id);
    for (const id of this.kommentare?.ansichtIds(projekt, key) ?? []) out.add(id);
    return out;
  }

  /**
   * Redeem a Joe upload for a comment: same milestone, same origin, not expired. Nothing is consumed here
   * (`delete` does that once the comment is stored); the answer says why not.
   */
  einloesbar(id: string, projekt: string, key: string, von: string): MsPendingEintrag | { grund: string } {
    const e = this.get(id);
    if (!e) return { grund: 'die Ansicht ist unbekannt oder abgelaufen, bitte noch einmal abschicken' };
    if (e.ms !== `${projekt}/${key}`) return { grund: 'die Ansicht gehört zu einem anderen Punkt' };
    if (e.von !== von) return { grund: 'die Ansicht wurde von einer anderen Herkunft hochgeladen' };
    return e;
  }
}
