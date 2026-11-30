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
import type { KonzeptGueltig } from './board-ms-konzept.js';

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
  /** For the catch-up at start (`nachlegen`): every project, its level points, a point's area, a warning to a project's GF. */
  projekte?: () => string[];
  punkte?: (projekt: string) => string[];
  bereichVon?: (projekt: string, key: string) => Promise<string | null | undefined>;
  /**
   * The one check of which points carry comments (kommentarPunkt): its area, or why not. A file with open comments is
   * asked once; a point that may no longer carry comments (it lost its area, say) is skipped and logged, with no stale
   * reason sent to the GF. Takes the place of `bereichVon` when given.
   */
  punktPruefen?: (projekt: string, key: string) => Promise<{ bereich: string } | { abgelehnt: string }>;
  warnen?: (projekt: string, text: string) => void;
  /** The level concept in force, for the letter of a highlight in the line. */
  konzept?: (projekt: string, key: string) => KonzeptGueltig | null;
}

/** How many comments one start catches up at most; more are only counted. */
export const NACHLEGEN_MAX = 200;
const NACHLEGEN_ALTER_MS = 24 * 3_600_000;

interface Wartend {
  projekt: string;
  key: string;
  bereich: string | null;
  kid: string;
  seit: number;
  /** Put in the bundle by the catch-up at start: the line says so. */
  nachgesendet?: true;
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
  melden(projekt: string, key: string, bereich: string | null, kid: string, nachgesendet = false): void {
    // Once per comment (A1): a comment Joe writes while the start's pass runs must not come in twice.
    if (this.wartend.has(kid)) return;
    this.wartend.set(kid, {
      projekt,
      key,
      bereich,
      kid,
      seit: this.now(),
      ...(nachgesendet ? { nachgesendet: true as const } : {}),
    });
  }

  /**
   * Catch-up at start (Review L1b K1): comments that were still in the two-minute bundle when the server died were
   * never reported. Read only, over every project: Joe's open comments and change requests younger than 24 h with no
   * status and NO `kommentar-gemeldet` line (also not one with `an: []`, that counts as reported) go into the normal
   * bundle; the recipients are worked out at sending, as always. At most NACHLEGEN_MAX per start; the rest is counted
   * and the project's GF told the number. An unreadable file is skipped, logged, and the pass goes on.
   */
  async nachlegen(): Promise<{ gelegt: number; zuViele: number }> {
    const d = this.deps;
    let gelegt = 0;
    let zuViele = 0;
    const jetzt = this.now();
    for (const projekt of d.projekte?.() ?? []) {
      let projektZuViele = 0;
      for (const key of d.punkte?.(projekt) ?? []) {
        let liste: MsKommentar[];
        try {
          liste = d.kommentare.alle(projekt, key);
        } catch (err) {
          console.error(`[board] catch-up: ${projekt}/${key} unreadable, skipped:`, err);
          continue;
        }
        const offen = liste.filter(
          (k) =>
            k.joe &&
            (k.typ === 'kommentar' || k.typ === 'aenderung') &&
            k.status === 'offen' &&
            !k.gemeldetAn &&
            jetzt - Date.parse(k.at) < NACHLEGEN_ALTER_MS &&
            !this.wartend.has(k.id)
        );
        if (!offen.length) continue;
        let bereich: string | null = null;
        try {
          if (d.punktPruefen) {
            const r = await d.punktPruefen(projekt, key);
            if ('abgelehnt' in r) {
              // No comment text in the log: only where and why.
              console.error(`[board] catch-up: ${projekt}/${key} may not carry comments (${r.abgelehnt}), skipped`);
              continue;
            }
            bereich = r.bereich;
          } else bereich = (await d.bereichVon?.(projekt, key)) ?? null;
        } catch (err) {
          console.error(`[board] catch-up: area of ${projekt}/${key} unknown:`, err);
        }
        for (const k of offen) {
          if (gelegt >= NACHLEGEN_MAX) {
            zuViele++;
            projektZuViele++;
            continue;
          }
          this.melden(projekt, key, bereich, k.id, true);
          gelegt++;
        }
      }
      if (projektZuViele)
        d.warnen?.(
          projekt,
          `[Board] Nachsenden nach Neustart: ${projektZuViele} weitere ungemeldete Kommentare von Joe wurden nicht nachgelegt (Grenze ${NACHLEGEN_MAX} je Start) | ansehen: codeman agent board punkt-kommentar ls <level-key>`
        );
    }
    return { gelegt, zuViele };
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
    return ankerText(k.anker, nr, k.anker.teil === 'konzept' ? (this.deps.konzept?.(k.projekt, k.key) ?? null) : null);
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
      const text = this.zeile(g.items) + (g.wartend.some((w) => w.nachgesendet) ? ' (nachgesendet nach Neustart)' : '');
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
