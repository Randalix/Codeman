/**
 * @fileoverview Tells the lead of a level's area about Joe's comments and change requests (L1b, W2).
 *
 * Own namespace `punkt:<projekt>/<key>`, so nothing here touches the card mailer (board-comment-mailer.ts).
 * Who is told: the lead of the milestone's area; without a running lead the GF with the reason; else nobody.
 * Never Joe. A new comment waits `DEBOUNCE_MS` in memory so several in a row come as one line; a comment
 * Joe takes back meanwhile just drops out. When the line goes out, a `kommentar-gemeldet` line with the
 * session ids is appended to the milestone's file: a later withdrawal reads only that line and tells
 * exactly those sessions, whatever the lead is by then.
 */

import { oneLine } from './board-comments.js';
import { ankerText, bildNummer, zeichnungText, type MsKommentar, type MsKommentarStore } from './board-ms-kommentar.js';
import type { MsInfoEntry } from './board-ms-info.js';

export const PUNKT_DEBOUNCE_MS = 2 * 60_000;
export const PUNKT_TICK_MS = 30_000;
const MAX_HOLD_MS = 24 * 3_600_000;

export interface PunktEmpfaenger {
  id: string;
  name: string;
  /** Wake it: only when it is awake. */
  nudge: boolean;
  /** Why the GF got it instead of the lead. */
  grund?: string;
}

export interface PunktMailerDeps {
  kommentare: MsKommentarStore;
  /** The lead of the area, else the GF with the reason, else null (and why). */
  empfaenger: (projekt: string, bereich: string | null) => PunktEmpfaenger | { keiner: string };
  /** The profile entries of a milestone (for the picture's number). */
  eintraege: (projekt: string, key: string) => MsInfoEntry[];
  /** Post one line; the message id, or null when the mailbox refused it. */
  send: (session: string, text: string, opts: { nudge: boolean }) => string | null;
  now?: () => number;
  debounceMs?: number;
}

interface Wartend {
  projekt: string;
  key: string;
  bereich: string | null;
  kid: string;
  seit: number;
}

export interface PunktTickResult {
  sent: { to: string; text: string; kids: string[] }[];
}

export class PunktKommentarMailer {
  private readonly wartend = new Map<string, Wartend>();
  private readonly now: () => number;
  private readonly debounceMs: number;

  constructor(private readonly deps: PunktMailerDeps) {
    this.now = deps.now ?? Date.now;
    this.debounceMs = deps.debounceMs ?? PUNKT_DEBOUNCE_MS;
  }

  /** The key of a milestone in this mailer's namespace. */
  static schluessel(projekt: string, key: string): string {
    return `punkt:${projekt}/${key}`;
  }

  /** A new comment to report (not a lead's hint: those tell nobody). */
  melden(projekt: string, key: string, bereich: string | null, kid: string): void {
    this.wartend.set(kid, { projekt, key, bereich, kid, seit: this.now() });
  }

  /** Whether the comment still waits in the bundle. */
  wartet(kid: string): boolean {
    return this.wartend.has(kid);
  }

  /**
   * Joe took a comment back. Still waiting: it just drops out, nothing is sent. Already reported: a short line
   * goes to exactly the sessions the stored `kommentar-gemeldet` line names. Never reported: nothing.
   */
  zurueckgezogen(k: MsKommentar): { art: 'entfernt' | 'nachgemeldet' | 'nichts'; an: string[] } {
    if (this.wartend.delete(k.id)) return { art: 'entfernt', an: [] };
    const g = this.deps.kommentare.gemeldetAn(k.projekt, k.key, k.id);
    if (!g || !g.an.length) return { art: 'nichts', an: [] };
    const text =
      `[Board] ${k.key} ${this.ort(k)}: „${oneLine(k.text, 120)}“ zurückgezogen (Joe)` +
      ' | nichts mehr zu tun, der Wunsch gilt nicht mehr.';
    const an: string[] = [];
    for (const s of g.an) if (this.deps.send(s, text, { nudge: false })) an.push(s);
    return { art: 'nachgemeldet', an };
  }

  private ort(k: Pick<MsKommentar, 'anker' | 'projekt' | 'key'>): string {
    const nr = k.anker.bild ? bildNummer(this.deps.eintraege(k.projekt, k.key), k.anker.bild) : null;
    return ankerText(k.anker, nr);
  }

  /** One pass: send what is due. `flush` skips the wait (shutdown). */
  tick(options: { flush?: boolean } = {}): PunktTickResult {
    const result: PunktTickResult = { sent: [] };
    const now = this.now();
    // Due: waited long enough; a flush takes everything.
    const faellig = [...this.wartend.values()].filter((w) => options.flush || now - w.seit >= this.debounceMs);
    // Per recipient and milestone: one line.
    const gruppen = new Map<
      string,
      { r: PunktEmpfaenger; projekt: string; key: string; items: MsKommentar[]; wartend: Wartend[] }
    >();
    for (const w of faellig) {
      const k = this.deps.kommentare.finde(w.projekt, w.key, w.kid);
      if (!k || k.status !== 'offen') {
        // Gone, taken back or already answered: no word needed.
        this.wartend.delete(w.kid);
        continue;
      }
      if (now - w.seit > MAX_HOLD_MS) {
        this.wartend.delete(w.kid);
        continue;
      }
      const r = this.deps.empfaenger(w.projekt, w.bereich);
      if ('keiner' in r) {
        // Nobody to tell: recorded with the reason, no retry (the comment stays open on the page).
        this.wartend.delete(w.kid);
        try {
          this.deps.kommentare.gemeldet({ projekt: w.projekt, key: w.key, ref: w.kid, an: [], grund: r.keiner });
        } catch {
          /* a full file: the comment itself is stored */
        }
        continue;
      }
      const gk = `${PunktKommentarMailer.schluessel(w.projekt, w.key)}>${r.id}`;
      const g = gruppen.get(gk) ?? { r, projekt: w.projekt, key: w.key, items: [], wartend: [] };
      g.items.push(k);
      g.wartend.push(w);
      gruppen.set(gk, g);
    }
    for (const g of gruppen.values()) {
      const text = this.zeile(g.items);
      const post = this.deps.send(g.r.id, text, { nudge: g.r.nudge });
      if (!post) continue; // stays in the bundle, tried again at the next tick
      for (const w of g.wartend) {
        this.wartend.delete(w.kid);
        try {
          this.deps.kommentare.gemeldet({
            projekt: w.projekt,
            key: w.key,
            ref: w.kid,
            an: [g.r.id],
            ...(g.r.grund ? { grund: g.r.grund } : {}),
          });
        } catch {
          /* the line went out; a full file only loses the withdrawal's follow-up */
        }
      }
      result.sent.push({ to: g.r.id, text, kids: g.items.map((i) => i.id) });
    }
    return result;
  }

  /** The line a recipient gets: one comment in full, several as a count. */
  zeile(items: MsKommentar[]): string {
    if (items.length === 1) {
      const k = items[0];
      const art = k.typ === 'aenderung' ? 'Änderungswunsch' : 'Kommentar';
      const zeichnung = k.zeichnung ? ` mit Zeichnung: ${zeichnungText(k.zeichnung)}` : '';
      return (
        `[Board] ${k.key} ${this.ort(k)}: „${oneLine(k.text)}“ (Joe, ${art}${zeichnung}) | ` +
        (k.typ === 'aenderung' ? 'Das Board ändert nichts selbst, bitte umsetzen und zurückmelden. ' : '') +
        `erledigen: codeman agent board punkt-kommentar erledigt ${k.id.slice(0, 8)} "…"`
      );
    }
    const k0 = items[0];
    const aenderungen = items.filter((i) => i.typ === 'aenderung').length;
    return (
      `[Board] ${k0.key}: ${items.length} neue Kommentare von Joe${aenderungen ? ` (davon ${aenderungen} Änderungswunsch)` : ''}` +
      ` | ansehen: codeman agent board punkt-kommentar ls ${k0.key}`
    );
  }
}
