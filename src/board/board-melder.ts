/**
 * Downstream (Randalix fork): browser notification "Board: wartet auf dich" (Joe direkt über BK 39216ec0).
 *
 * Every few minutes the server wakes the melder. It looks at the board's own files only (no Taskwarrior:
 * review-benachrichtigung.md W1) and collects what waits for Joe: a card's open approval request
 * (`abnahme:<node>`) and every open decision (`entscheid:<id>`, whatever the card's category). Something NEW in that set sends one
 * gathered Web Push, at most every 15 minutes; the same state is never sent twice. What was withdrawn,
 * answered or deleted simply drops out of the set. The first run (no state file) only remembers the
 * current set, so going live does not announce the whole backlog. The text carries counts, never card
 * wording: a notification can sit on a lock screen.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardEntry, BoardStore } from './board-store.js';
import type { BoardConfig } from './tw-source.js';
import { NO_FLOW_STATION_SET } from './board-store.js';
import { deriveFlow } from './board-flow.js';
import { deriveDecisions, openDecisions } from './board-decisions.js';
import { deriveKarte } from './board-karte.js';

export const MELDER_EVENT = 'board:wartet';
export const MELDER_TICK_MS = 5 * 60_000;
export const MELDER_ABSTAND_MS = 15 * 60_000;

export interface Wartend {
  /** `abnahme:<node id>` or `entscheid:<id>`. */
  key: string;
  /** The card's folder (board-owned cards), or null. */
  projekt: string | null;
}

/** What waits for Joe on one card: its open approval request and its open decisions (rules as board-service). */
export function wartendAufKarte(entries: readonly BoardEntry[], now: number): string[] {
  const karte = deriveKarte(entries);
  if (karte?.geloescht || karte?.status === 'fertig') return [];
  const flow = deriveFlow(
    entries.filter((e) => !NO_FLOW_STATION_SET.has(e.station)),
    { now }
  );
  const out: string[] = [];
  if (flow.waitNodeId) out.push(`abnahme:${flow.waitNodeId}`);
  // Every open decision waits, on a plan or ok card too, as "Für dich" lists it (Review K1).
  for (const d of openDecisions(deriveDecisions(entries))) out.push(`entscheid:${d.id}`);
  return out;
}

const zahl = (n: number, eins: string, viele: string) => `${n} ${n === 1 ? eins : viele}`;

function teile(keys: readonly string[]): string {
  const abn = keys.filter((k) => k.startsWith('abnahme:')).length;
  const ent = keys.length - abn;
  return [abn ? zahl(abn, 'Abnahme', 'Abnahmen') : '', ent ? zahl(ent, 'Entscheidung', 'Entscheidungen') : '']
    .filter(Boolean)
    .join(', ');
}

/** "3 Abnahmen, 1 Entscheidung warten (neu: 1 Abnahme)" — counts only. */
export function melderText(alle: readonly string[], neu: readonly string[]): string {
  const verb = alle.length === 1 ? 'wartet' : 'warten';
  const zusatz = neu.length && neu.length < alle.length ? ` (neu: ${teile(neu)})` : '';
  return `${teile(alle)} ${verb}${zusatz}`;
}

export interface MelderDeps {
  store: BoardStore;
  /** board.json, read fresh at every tick; `benachrichtigung: false` switches the melder off. */
  config: () => BoardConfig | null;
  /** The project a notification click opens when the cards carry none (board.json `standard`). */
  standard: () => string | null;
  /** The server's push (`sendPushNotifications`). */
  push: (event: string, data: Record<string, unknown>) => void | Promise<void>;
  /** `<data>/board`. */
  root: string;
  now: () => Date;
  warn?: (msg: string) => void;
}

export interface MelderErgebnis {
  art: 'aus' | 'erster-start' | 'nichts-neu' | 'sperre' | 'gesendet' | 'fehler';
  text?: string;
  url?: string;
}

interface MelderZustand {
  gemeldet: string[];
  letzte: string | null;
}

export class Melder {
  /** Per task: the store's change stamp and what waited then (only changed cards are derived again). */
  private cache = new Map<string, { stamp: number; keys: string[]; projekt: string | null }>();

  constructor(private readonly d: MelderDeps) {}

  private stateFile(): string {
    return join(this.d.root, 'melder.json');
  }

  private lese(): MelderZustand | null {
    let raw: string;
    try {
      raw = readFileSync(this.stateFile(), 'utf8');
    } catch {
      return null;
    }
    try {
      const v = JSON.parse(raw) as Partial<MelderZustand>;
      return {
        gemeldet: Array.isArray(v.gemeldet) ? v.gemeldet.filter((k): k is string => typeof k === 'string') : [],
        letzte: typeof v.letzte === 'string' ? v.letzte : null,
      };
    } catch {
      // A broken file counts as a first start: remember, do not announce the backlog.
      return null;
    }
  }

  private schreibe(z: MelderZustand): void {
    mkdirSync(this.d.root, { recursive: true, mode: 0o700 });
    const tmp = `${this.stateFile()}.tmp`;
    writeFileSync(tmp, JSON.stringify(z) + '\n', { mode: 0o600 });
    renameSync(tmp, this.stateFile());
  }

  /** Everything waiting for Joe now, from the board's files only. */
  wartend(): Wartend[] {
    const now = this.d.now().getTime();
    const tasks = this.d.store.tasks();
    const seen = new Set(tasks);
    for (const t of [...this.cache.keys()]) if (!seen.has(t)) this.cache.delete(t);
    const out: Wartend[] = [];
    for (const task of tasks) {
      const stamp = this.d.store.geaendert(task);
      let c = this.cache.get(task);
      if (!c || c.stamp !== stamp) {
        c = { stamp, keys: wartendAufKarte(this.d.store.read(task), now), projekt: this.d.store.projektOf(task) };
        this.cache.set(task, c);
      }
      for (const key of c.keys) out.push({ key, projekt: c.projekt });
    }
    return out;
  }

  /** One look: sends a gathered notification when something new waits and the pause is over. Never throws. */
  tick(): MelderErgebnis {
    try {
      return this.run();
    } catch (err) {
      (this.d.warn ?? console.warn)(`[board] melder failed: ${err instanceof Error ? err.message : String(err)}`);
      return { art: 'fehler' };
    }
  }

  private run(): MelderErgebnis {
    if (this.d.config()?.benachrichtigung === false) return { art: 'aus' };
    const jetzt = this.wartend();
    const keys = [...new Set(jetzt.map((w) => w.key))].sort();
    const z = this.lese();
    const now = this.d.now();
    if (!z) {
      this.schreibe({ gemeldet: keys, letzte: null });
      return { art: 'erster-start' };
    }
    const alt = new Set(z.gemeldet);
    const neu = keys.filter((k) => !alt.has(k));
    if (neu.length === 0) {
      // Withdrawn, answered or deleted drops out quietly (so it counts as new if it ever comes back).
      if (keys.length !== z.gemeldet.length || z.gemeldet.some((k) => !keys.includes(k))) {
        this.schreibe({ gemeldet: keys.filter((k) => alt.has(k)), letzte: z.letzte });
      }
      return { art: 'nichts-neu' };
    }
    const letzte = z.letzte ? Date.parse(z.letzte) : NaN;
    if (Number.isFinite(letzte) && now.getTime() - letzte < MELDER_ABSTAND_MS) return { art: 'sperre' };
    // Written first: a crash after this loses one notification, it can never send the same state twice.
    this.schreibe({ gemeldet: keys, letzte: now.toISOString() });
    const text = melderText(keys, neu);
    const url = `/board/${encodeURIComponent(this.projektFuer(jetzt, new Set(neu)) ?? '')}`.replace(/\/$/, '');
    try {
      void Promise.resolve(this.d.push(MELDER_EVENT, { text, url })).catch(() => undefined);
    } catch {
      /* a failed push is not the melder's failure */
    }
    return { art: 'gesendet', text, url };
  }

  /** The project with the most new entries; ties and unknown folders fall back to board.json `standard`. */
  private projektFuer(jetzt: readonly Wartend[], neu: ReadonlySet<string>): string | null {
    const n = new Map<string, number>();
    for (const w of jetzt) if (neu.has(w.key) && w.projekt) n.set(w.projekt, (n.get(w.projekt) ?? 0) + 1);
    let best: string | null = null;
    let max = 0;
    for (const [p, c] of n) {
      if (c > max) {
        best = p;
        max = c;
      }
    }
    return best ?? this.d.standard();
  }
}

/** For tests and wiring: the state file's entries (read-only view). */
export type { MelderZustand };
