/**
 * @fileoverview The evening list (Abendliste; downstream, Randalix fork; src/board/).
 *
 * Joe's guard rail for approvals ("Leitplanke reicht"): once a day ONE push names every
 * approval and rework click since the last list, across all projects, with the way the click
 * came in when that was not "Oberfläche über Domain". A copy goes to the project coordinators'
 * mailboxes. A day without clicks sends nothing (Joe: "Gar kein Push").
 *
 * The list is a PURE function of the card protocols plus one tiny state file
 * (`<data>/board/abendliste.json`, the due time of the last list). The window of a list is
 * (last due time, this due time], so a click lands in exactly one list, and a server that was
 * down at 21:00 catches the list up ONCE at its next tick. Nothing here owns a timer: the
 * server calls `tick()` on its own interval, and tests drive `tick()` with a fixed clock.
 *
 * The state is written BEFORE anything is sent: a crash between the two loses a list, it never
 * sends one twice.
 *
 * Joe's wiki rule (Plan-Doc, Nachtrag "Wiki und Board"): the list will later carry a line
 * "ins Wiki geschrieben: …". `zusatz` is the empty, extendable place for it; nothing is built
 * there yet.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardEntry, BoardStore } from './board-store.js';
import type { BoardConfig } from './tw-source.js';
import type { KlickWeg } from './board-leitplanke.js';
import { bilderPfade } from './board-comments.js';
import type { StimmtZeile } from './board-punkte.js';

/** The push event key (a key of the server's PUSH_EVENT_MAP). */
export const ABENDLISTE_EVENT = 'board:abendliste';
export const ABENDLISTE_STANDARD = '21:00';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TITEL = 60;

export interface AbendZeit {
  /** Minutes after local midnight; null = the list is switched off. */
  minuten: number | null;
  /** Set when the configured value was unusable and the default applies. */
  warnung?: string;
}

const ZEIT_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** board.json `abendliste`: absent = 21:00, null = off, "HH:MM" = that time, else 21:00 plus a warning. */
export function parseAbendzeit(v: unknown): AbendZeit {
  if (v === null) return { minuten: null };
  const std = 21 * 60;
  if (v === undefined) return { minuten: std };
  const m = typeof v === 'string' ? ZEIT_RE.exec(v.trim()) : null;
  if (!m) {
    return {
      minuten: std,
      warnung: `[board] abendliste ${JSON.stringify(v)} is not a time "HH:MM" (or null): using ${ABENDLISTE_STANDARD}`,
    };
  }
  return { minuten: Number(m[1]) * 60 + Number(m[2]) };
}

/** The newest due time at or before `now` (local time): today's, else yesterday's. */
export function letzteFaelligkeit(now: Date, minuten: number): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, minuten, 0, 0);
  if (d.getTime() > now.getTime()) d.setDate(d.getDate() - 1);
  return d;
}

export interface KlickEintrag {
  task: string;
  /** pruefpunkt: Joe sent one check point back (station urteil, wert nachbessern; Review Prüfpunkte W2). */
  art: 'abnahme' | 'nachbessern' | 'pruefpunkt';
  /** pruefpunkt: which one (p1…). */
  punkt?: string;
  ts: string;
  quelle: 'browser-ui' | 'api';
  /** Absent on clicks stored before the Leitplanke. */
  weg?: KlickWeg;
  /** Pictures Joe attached to the click. */
  bilder?: number;
  projekt: string | null;
}

/** Every approval/rework click with `von < ts <= bis`, across all projects, oldest first. */
export function sammleKlicks(store: BoardStore, von: Date, bis: Date): KlickEintrag[] {
  const out: KlickEintrag[] = [];
  for (const task of store.tasks()) {
    let entries: BoardEntry[];
    try {
      entries = store.read(task);
    } catch {
      continue;
    }
    for (const e of entries) {
      const pruef = e.station === 'urteil' && e.urteil?.wert === 'nachbessern';
      if (e.station !== 'abnahme' && e.station !== 'nachbessern' && !pruef) continue;
      if (!e.klick) continue;
      const t = Date.parse(e.ts);
      if (!(t > von.getTime() && t <= bis.getTime())) continue;
      out.push({
        task,
        art: pruef ? 'pruefpunkt' : (e.station as 'abnahme' | 'nachbessern'),
        ...(pruef && e.urteil ? { punkt: e.urteil.punkt } : {}),
        ts: e.ts,
        quelle: e.klick.quelle,
        ...(e.klick.weg ? { weg: e.klick.weg } : {}),
        ...(bilderPfade(e.refs).length ? { bilder: bilderPfade(e.refs).length } : {}),
        projekt: store.projektOf(task),
      });
    }
  }
  return out.sort((a, b) => a.ts.localeCompare(b.ts) || a.task.localeCompare(b.task));
}

/** A "Stimmt so" click on a topic's text, for the evening list. */
export interface StimmtEintrag {
  projekt: string;
  knoten: string;
  /** The topic's name. */
  name: string;
  ts: string;
  quelle: 'browser-ui';
  weg?: KlickWeg;
}

/**
 * Every "Stimmt so" with `von < ts <= bis` over the given projects, oldest first. `zeilen` are
 * the lines that count (written by Joe's browser click); a line without that origin is skipped here too.
 */
export function sammleStimmt(
  projekte: readonly { projekt: string; zeilen: readonly StimmtZeile[]; name: (knoten: string) => string }[],
  von: Date,
  bis: Date
): StimmtEintrag[] {
  const out: StimmtEintrag[] = [];
  for (const p of projekte) {
    for (const z of p.zeilen) {
      if (z.quelle !== 'browser-ui') continue;
      const t = Date.parse(z.ts);
      if (!(t > von.getTime() && t <= bis.getTime())) continue;
      out.push({
        projekt: p.projekt,
        knoten: z.knoten,
        name: p.name(z.knoten),
        ts: z.ts,
        quelle: 'browser-ui',
        ...(z.weg ? { weg: z.weg } : {}),
      });
    }
  }
  return out.sort((a, b) => a.ts.localeCompare(b.ts) || a.knoten.localeCompare(b.knoten));
}

/** The origin words for the list; null for the one unremarkable way (UI through the domain). */
export function herkunftKurz(k: Pick<KlickEintrag, 'quelle' | 'weg'>): string | null {
  if (k.quelle === 'api') return k.weg === 'domain' ? 'direkter API-Aufruf über Domain' : 'direkter API-Aufruf, lokal';
  if (k.weg === 'domain') return null;
  return k.weg === 'lokal' ? 'Oberfläche, lokal' : 'Oberfläche, Weg unbekannt';
}

/** "dd.mm." of a local date, for a list that covers more than one day. */
export function kurzDatum(d: Date): string {
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.`;
}

/**
 * "Heute abgenommen: A, B · nachgebessert: C", an origin in brackets where it is not the plain one.
 * `seit` (a caught-up list over several days): "Seit 27.11. abgenommen: …" instead of "Heute".
 */
export function formatListe(
  klicks: KlickEintrag[],
  titel: (task: string) => string,
  zusatz: string[] = [],
  seit?: string,
  stimmt: StimmtEintrag[] = []
): string {
  const name = (k: KlickEintrag): string => {
    const t = (titel(k.task) || k.task.slice(0, 8)).replace(/\s+/g, ' ').trim();
    const kurz = t.length > MAX_TITEL ? `${t.slice(0, MAX_TITEL - 1)}…` : t;
    const h = herkunftKurz(k);
    const b = k.bilder ? `${k.bilder} ${k.bilder === 1 ? 'Bild' : 'Bilder'}` : null;
    const in_ = [h, b].filter(Boolean).join(', ');
    return in_ ? `${kurz} (${in_})` : kurz;
  };
  const wann = seit ? `Seit ${seit}` : 'Heute';
  const teile: string[] = [];
  const ab = klicks.filter((k) => k.art === 'abnahme').map(name);
  const nb = klicks.filter((k) => k.art === 'nachbessern').map(name);
  if (ab.length) teile.push(`${wann} abgenommen: ${ab.join(', ')}`);
  if (nb.length) teile.push(`${ab.length ? 'nachgebessert' : `${wann} nachgebessert`}: ${nb.join(', ')}`);
  const pp = klicks
    .filter((k) => k.art === 'pruefpunkt')
    .map((k) => name(k).replace(/^([^(]*?)( \(|$)/, `$1 ${(k.punkt ?? '').toUpperCase()}$2`));
  if (pp.length) teile.push(`${teile.length ? 'Prüfpunkt zurück' : `${wann} Prüfpunkt zurück`}: ${pp.join(', ')}`);
  if (stimmt.length) {
    const namen = stimmt.map((x) => {
      const t = (x.name || x.knoten.slice(x.knoten.indexOf(':') + 1)).replace(/\s+/g, ' ').trim();
      const kurz = t.length > MAX_TITEL ? `${t.slice(0, MAX_TITEL - 1)}…` : t;
      const h = herkunftKurz(x);
      return h ? `${kurz} (${h})` : kurz;
    });
    teile.push(`${teile.length ? 'Text bestätigt' : `${wann} Text bestätigt`}: ${namen.join(', ')}`);
  }
  return [...teile, ...zusatz].join(' · ');
}

export interface AbendlisteDeps {
  store: BoardStore;
  /** board.json, read fresh at every tick (a change applies without a restart). */
  config: () => BoardConfig | null;
  /** The card's title for the list (the board's own view of it). */
  titel: (task: string) => string;
  /** The project's coordinator session id, or null. */
  koordinatorId: (projekt: string | null) => string | null;
  /** Mailbox post (a copy of the list). */
  post: (to: string, text: string) => void;
  /** The server's push (`sendPushNotifications`). */
  push: (event: string, data: Record<string, unknown>) => void | Promise<void>;
  /** `<data>/board`. */
  root: string;
  now: () => Date;
  warn?: (msg: string) => void;
  /**
   * Extra lines for the list, asked only on a day that has clicks. Empty on purpose: the
   * wiki line "ins Wiki geschrieben: …" (Joe's wiki rule) plugs in here later.
   */
  zusatz?: Array<(von: Date, bis: Date) => string | null>;
  /** "Stimmt so" clicks in a window (the wiring reads stimmt.jsonl of every project); none without it. */
  stimmt?: (von: Date, bis: Date) => StimmtEintrag[];
}

export interface AbendlisteErgebnis {
  /** What this tick did. */
  art: 'aus' | 'nicht-faellig' | 'leer' | 'gesendet' | 'fehler';
  text?: string;
  klicks?: number;
  stimmt?: number;
}

export class Abendliste {
  private warned: string | null = null;

  constructor(private readonly d: AbendlisteDeps) {}

  private stateFile(): string {
    return join(this.d.root, 'abendliste.json');
  }

  /** The due time of the last list, or null (never, or a file that does not parse). */
  letzte(): Date | null {
    try {
      const o = JSON.parse(readFileSync(this.stateFile(), 'utf8')) as { letzte?: unknown };
      const t = typeof o.letzte === 'string' ? Date.parse(o.letzte) : NaN;
      return Number.isFinite(t) ? new Date(t) : null;
    } catch {
      return null;
    }
  }

  private schreibeLetzte(due: Date): void {
    mkdirSync(this.d.root, { recursive: true, mode: 0o700 });
    const tmp = `${this.stateFile()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ letzte: due.toISOString() }) + '\n', { mode: 0o600 });
    renameSync(tmp, this.stateFile());
  }

  /** One look at the clock: sends the list when one is due and not yet sent. Never throws. */
  tick(): AbendlisteErgebnis {
    try {
      return this.run();
    } catch (err) {
      (this.d.warn ?? console.warn)(`[board] abendliste failed: ${err instanceof Error ? err.message : String(err)}`);
      return { art: 'fehler' };
    }
  }

  private run(): AbendlisteErgebnis {
    const raw = this.d.config()?.abendliste;
    const zeit = parseAbendzeit(raw);
    if (zeit.warnung && this.warned !== zeit.warnung) {
      this.warned = zeit.warnung;
      (this.d.warn ?? console.warn)(zeit.warnung);
    }
    if (zeit.minuten === null) return { art: 'aus' };
    const now = this.d.now();
    const due = letzteFaelligkeit(now, zeit.minuten);
    const letzte = this.letzte();
    if (letzte && letzte.getTime() >= due.getTime()) return { art: 'nicht-faellig' };
    const von = letzte ?? new Date(due.getTime() - DAY_MS);
    // Written first: a crash after this loses the list, it can never send it twice.
    this.schreibeLetzte(due);
    const klicks = sammleKlicks(this.d.store, von, due);
    const stimmt = this.d.stimmt?.(von, due) ?? [];
    if (klicks.length === 0 && stimmt.length === 0) return { art: 'leer' };
    const zusatz: string[] = [];
    for (const f of this.d.zusatz ?? []) {
      const z = f(von, due);
      if (z) zusatz.push(z);
    }
    // More than a day since the last list (the server was down): say so instead of "Heute".
    const mehrereTage = due.getTime() - von.getTime() > DAY_MS + 60_000;
    const text = formatListe(
      klicks,
      this.d.titel,
      zusatz,
      mehrereTage ? kurzDatum(new Date(von.getTime() + 1)) : undefined,
      stimmt
    );
    try {
      void Promise.resolve(this.d.push(ABENDLISTE_EVENT, { text })).catch(() => undefined);
    } catch {
      /* a failed push must not cost the mailbox copies */
    }
    const seen = new Set<string>();
    for (const k of [...klicks, ...stimmt]) {
      const to = this.d.koordinatorId(k.projekt);
      if (!to || seen.has(to)) continue;
      seen.add(to);
      this.d.post(to, `[Board-Abendliste] ${text}`);
    }
    return { art: 'gesendet', text, klicks: klicks.length, stimmt: stimmt.length };
  }
}
