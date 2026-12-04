/**
 * @fileoverview The mailbox archive (downstream, Randalix fork; Joe 04.12., postfach-archiv-plan.md and its review): every message posted to
 * an agent mailbox, also the ones that were acknowledged long ago, kept in append-only files. Nothing here deletes anything; Joe's word is
 * needed to remove a file.
 *
 * WRITING. `AgentInbox.onPost` (agent-inbox.ts, no IO there) hands every post to `AgentInboxArchiv.schreibe`, which builds the line at once
 * (secrets masked, `agent-inbox-archiv-maske.ts`) and puts it into ONE write chain: no collecting by time, so the only window of a crash is
 * the `appendFile` in flight, and the order of the lines is the order of the posts. A write that fails is counted and logged; the post
 * itself has long succeeded (the mailbox never hangs on the archive). One file per month (UTC, by the message's own time):
 * `<data dir>/agent-inbox-archiv/YYYY-MM.jsonl`, the folder 0700, the files 0600, opened with O_APPEND (and O_NOFOLLOW): never renamed,
 * overwritten, truncated or rotated except by the change of the month. A folder or file that is a symlink is refused (nothing is written,
 * a warning says so). Ack, expiry, clear, restart change nothing here. A refused post (inbox full, too large) is archived too, marked.
 * Always on: there is no setting, it was Joe's wish.
 *
 * LINE: `{ v:1, id, von ('user' for no session), an, zeit (ISO UTC), text (masked), maskiert: n, quiet?, abgelehnt?, bytes?, anOwner?,
 * vonOwner? }`. The owners (multi-user mode only) are those of the receiving and the sending session AT THE TIME OF THE POST, so a line
 * keeps its owners after a session is deleted (W1).
 *
 * READING. `lesenArchiv` streams the month files from newest to oldest, skips a broken line (and counts it), applies the filters and stops
 * as soon as the newest `n` are in hand. The text it returns is the stored, masked text (masked once more: idempotent). It never writes.
 *
 * NACHGETRAGEN (postfach-nachtrag-protokolle-plan.md, Teil 5; review K3): next to the month files there may be ONE more file,
 * `nachgetragen.jsonl`, written once by a script from what Claude sessions read from their mailbox with the CLI (not by this service). It does
 * not match the month pattern, so it is read ON PURPOSE: always IN FULL (it holds lines of any time, so the "older months hold older lines"
 * stop does not apply to it), filtered by `seit` and the other filters like a month, with the same guards (a link is never followed, a line
 * over the limit is skipped and counted), and sorted together with the month lines. Every line of it counts as `herkunft: "nachgetragen"`,
 * `belegt: false`, `zeit_genau: false` whatever it says itself (the reader never claims proof). It has no owners, so in multi-user mode only
 * an admin sees it (`canAccessOwned(user, undefined)`). The answer carries `hinweis` (the gap notice) whenever at least one such line is in it.
 *
 * @module web/agent-inbox-archiv
 */

import { constants, createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { dataPath } from '../config/instance.js';
import { INBOX_POST_BODY_LIMIT, type PostEvent } from './agent-inbox.js';
import { archivMaske } from './agent-inbox-archiv-maske.js';

export const ARCHIV_ORDNER = 'agent-inbox-archiv';
const MONAT_DATEI_RE = /^(\d{4}-\d{2})\.jsonl$/;
/** A month file over this many bytes is reported once per process (a log warning); nothing is ever deleted or cut. */
export const ARCHIV_WARN_BYTES = 200 * 1024 * 1024;
/** What a line holds besides the text: ids, time, owners, marks. Generous (a line's frame is below 1 KiB). */
const ARCHIV_ZEILEN_RAHMEN = 4096;
/**
 * The longest line the archive can hold: the text of a post is at most the post body (a message that is too large and was REFUSED is archived
 * whole, masked, never cut), and JSON-encoding it again is no longer than the body's own encoding. A line longer than this is not ours and is
 * skipped (and counted) while reading; anything up to it is read.
 */
export const MAX_ARCHIV_ZEILE = INBOX_POST_BODY_LIMIT + ARCHIV_ZEILEN_RAHMEN;
export const ARCHIV_N_STANDARD = 50;
export const ARCHIV_N_MAX = 500;
export const ARCHIV_SEIT_STANDARD_TAGE = 30;

export interface ArchivZeile {
  v: 1;
  id: string;
  /** The sender's session id, or `user`. */
  von: string;
  an: string;
  zeit: string;
  text: string;
  maskiert: number;
  quiet?: true;
  abgelehnt?: string;
  bytes?: number;
  anOwner?: string;
  vonOwner?: string;
  /** Only on lines of `nachgetragen.jsonl` (the reader sets the first three itself; `an_quelle` and `quelle` are passed through as stored). */
  herkunft?: 'nachgetragen';
  belegt?: false;
  zeit_genau?: false;
  /** What `an` is: `claude-sitzung` = the Claude session id of the log, which can differ from the Codeman id after /clear or a resume (K4). */
  an_quelle?: string;
  /** The log file the line was read from (no path). */
  quelle?: string;
}

/** The lines the reader built itself from `nachgetragen.jsonl`: only these may carry the backfill marks (a month line that claims them has them stripped). */
const AUS_NACHGETRAGEN = new WeakSet<ArchivZeile>();

/** A month line never carries the backfill marks (only the reader sets them, on lines of `nachgetragen.jsonl`). */
function stripNachgetragen<T extends Partial<ArchivZeile>>(z: T): T {
  const { herkunft: _h, belegt: _b, zeit_genau: _z, an_quelle: _a, quelle: _q, ...rest } = z;
  return rest as unknown as T;
}

/** The file of the one-time backfill (see the header); it does not match `MONAT_DATEI_RE`. */
export const NACHGETRAGEN_DATEI = 'nachgetragen.jsonl';

/**
 * The gap notice of a search that shows at least one backfilled line (plan, part 5; K4 adds the last sentence). Word for word; the CLI prints
 * it as one line at the end and `--json` carries it as `hinweis`.
 */
export const NACHGETRAGEN_HINWEIS =
  'Nachgetragen aus Sitzungsprotokollen: nur von Claude-Sitzungen per CLI gelesene Nachrichten, Absender 8 Zeichen, Zeit geschätzt; abgelehnte und ungelesen abgelaufene fehlen. Empfänger ist die Claude-Sitzungs-Id des Protokolls; sie kann von der Codeman-Id abweichen.';

/** The month a time belongs to, UTC: `2026-12`. */
export const monatVon = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

export interface ArchivOptionen {
  /** Resolved per call (a test HOME changes between files). */
  dir?: () => string;
  /** The owner of a session at post time (multi-user mode); undefined otherwise. */
  ownerOf?: (sessionId: string) => string | undefined;
  warn?: (message: string) => void;
  /** A month file bigger than this gets one log warning per process (default `ARCHIV_WARN_BYTES`); nothing is deleted or cut. */
  warnBytes?: number;
}

export class AgentInboxArchiv {
  private kette: Promise<void> = Promise.resolve();
  private readonly dir: () => string;
  private readonly ownerOf: (id: string) => string | undefined;
  private readonly warn: (m: string) => void;
  private readonly warnBytes: number;
  /** Months already reported as large: one warning per month file and process. */
  private readonly gross = new Set<string>();
  /** Lines written, lines that could not be written (logged), lines still in the chain. */
  geschrieben = 0;
  fehler = 0;
  offen = 0;

  constructor(opts: ArchivOptionen = {}) {
    this.dir = opts.dir ?? (() => dataPath(ARCHIV_ORDNER));
    this.ownerOf = opts.ownerOf ?? (() => undefined);
    this.warn = opts.warn ?? ((m) => console.warn(`[AgentInboxArchiv] ${m}`));
    this.warnBytes = opts.warnBytes ?? ARCHIV_WARN_BYTES;
  }

  /** The line a post becomes (masked, owners stamped). Pure apart from the owner lookup. */
  zeile(e: PostEvent): ArchivZeile {
    // A refused post is archived whole like any other (masked): nothing is cut.
    const m = archivMaske(e.text);
    const anOwner = this.ownerOf(e.to);
    const vonOwner = e.from ? this.ownerOf(e.from) : undefined;
    return {
      v: 1,
      id: e.id,
      von: e.from ?? 'user',
      an: e.to,
      zeit: new Date(e.createdAt).toISOString(),
      text: m.text,
      maskiert: m.n,
      ...(e.quiet ? { quiet: true as const } : {}),
      ...(e.rejected ? { abgelehnt: e.rejected, bytes: e.bytes } : {}),
      ...(anOwner ? { anOwner } : {}),
      ...(vonOwner ? { vonOwner } : {}),
    };
  }

  /** Put one post into the write chain at once (the line is built now, in post order). Never throws. */
  schreibe(e: PostEvent): void {
    let text: string;
    try {
      text = `${JSON.stringify(this.zeile(e))}\n`;
    } catch (err) {
      this.fehler++;
      this.warn(`could not build the line of ${e.id}: ${(err as Error).message}`);
      return;
    }
    const monat = monatVon(e.createdAt);
    this.offen++;
    this.kette = this.kette.then(async () => {
      try {
        await this.anhaengen(text, monat);
        this.geschrieben++;
      } catch (err) {
        this.fehler++;
        this.warn(`could not write ${monat}.jsonl: ${(err as Error).message}`);
      } finally {
        this.offen--;
      }
    });
  }

  /** Waits for the chain, at most `timeoutMs` (a hanging disk must not block a shutdown). True when it is empty. */
  async flush(timeoutMs = 5000): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const frist = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([this.kette.then(() => true), frist]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async anhaengen(zeile: string, monat: string): Promise<void> {
    const ordner = this.dir();
    let st = await lstat(ordner).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (!st) {
      await mkdir(ordner, { recursive: true, mode: 0o700 });
      st = await lstat(ordner);
    }
    // Never write through a link: a folder that points elsewhere is not ours.
    if (st.isSymbolicLink() || !st.isDirectory())
      throw new Error(`${ordner} is a symlink or no folder: nothing written`);
    if ((st.mode & 0o077) !== 0) await chmod(ordner, 0o700);
    const datei = join(ordner, `${monat}.jsonl`);
    const dst = await lstat(datei).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (dst && (dst.isSymbolicLink() || !dst.isFile()))
      throw new Error(`${datei} is a symlink or no file: nothing written`);
    const fh = await open(
      datei,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
      0o600
    );
    try {
      const st2 = await fh.stat();
      if (!st2.isFile()) throw new Error(`${datei} is no regular file: nothing written`);
      await fh.appendFile(zeile, 'utf8');
      // Big, not wrong: one warning per month file and process. Nothing is deleted, cut or stopped; only Joe decides what to do about it.
      const neu = st2.size + Buffer.byteLength(zeile, 'utf8');
      if (neu > this.warnBytes && !this.gross.has(monat)) {
        this.gross.add(monat);
        this.warn(
          `${monat}.jsonl is ${(neu / 1048576).toFixed(1)} MiB (over ${(this.warnBytes / 1048576).toFixed(0)} MiB): nothing is deleted or cut, writing goes on; it is Joe's call`
        );
      }
    } finally {
      await fh.close();
    }
  }

  /**
   * Boot, once: the open messages of the opt-in snapshot (they may predate this archive, or this process) go in unless their id is already
   * there. Reads the month files the messages belong to for their ids; writes through the same chain.
   */
  async uebernehme(offene: readonly PostEvent[]): Promise<number> {
    if (offene.length === 0) return 0;
    const monate = new Set(offene.map((e) => monatVon(e.createdAt)));
    const vorhanden = new Set<string>();
    const ordner = this.dir();
    for (const monat of monate) {
      for await (const zeile of zeilenVon(join(ordner, `${monat}.jsonl`))) {
        if (zeile === null) continue;
        const z = parseZeile(zeile);
        if (z) vorhanden.add(z.id);
      }
    }
    let neu = 0;
    for (const e of [...offene].sort((a, b) => a.createdAt - b.createdAt)) {
      if (vorhanden.has(e.id)) continue;
      this.schreibe(e);
      vorhanden.add(e.id);
      neu++;
    }
    return neu;
  }
}

// ─── Reading ─────────────────────────────────────────────────────────────────

/** The lines of a file; `null` stands for a line that was too long to be ours (skipped unread). Nothing when the file is no file. */
async function* zeilenVon(datei: string): AsyncGenerator<string | null> {
  const st = await lstat(datei).catch(() => null);
  if (!st || !st.isFile() || st.isSymbolicLink()) return;
  let rest = '';
  let verwerfen = false;
  const stream = createReadStream(datei, { encoding: 'utf8', highWaterMark: 64 * 1024 });
  try {
    for await (const chunk of stream) {
      let start = 0;
      for (;;) {
        const i = (chunk as string).indexOf('\n', start);
        if (i < 0) break;
        if (verwerfen) {
          verwerfen = false;
          yield null;
        } else {
          const zeile = rest + (chunk as string).slice(start, i);
          rest = '';
          if (zeile.length > MAX_ARCHIV_ZEILE) yield null;
          else if (zeile) yield zeile;
        }
        start = i + 1;
      }
      if (!verwerfen) {
        rest += (chunk as string).slice(start);
        if (rest.length > MAX_ARCHIV_ZEILE) {
          rest = '';
          verwerfen = true;
        }
      }
    }
    if (verwerfen) yield null;
    else if (rest) yield rest;
  } finally {
    stream.destroy();
  }
}

function parseZeile(s: string): ArchivZeile | null {
  let o: Partial<ArchivZeile>;
  try {
    o = JSON.parse(s) as Partial<ArchivZeile>;
  } catch {
    return null;
  }
  if (
    !o ||
    typeof o !== 'object' ||
    o.v !== 1 ||
    typeof o.id !== 'string' ||
    typeof o.von !== 'string' ||
    typeof o.an !== 'string' ||
    typeof o.zeit !== 'string' ||
    !Number.isFinite(Date.parse(o.zeit)) ||
    typeof o.text !== 'string'
  )
    return null;
  return o as ArchivZeile;
}

export interface ArchivFrage {
  /** Case-insensitive part of the (masked) text. */
  suche?: string;
  /** `user` or the start (at least 8 characters) of a session id. */
  von?: string;
  an?: string;
  /** Epoch ms: nothing older than this. */
  seit: number;
  n: number;
  /** The rights filter (W1): true when the caller may see the line. Absent: every line. */
  sichtbar?: (z: ArchivZeile) => boolean;
  dir?: string;
}

/** What a line looks like on the way out: no owners, the text masked once more (idempotent). */
export type ArchivAusgabe = Omit<ArchivZeile, 'anOwner' | 'vonOwner'>;

export interface ArchivAntwort {
  zeilen: ArchivAusgabe[];
  /** Present only when at least one line of the answer is a backfilled one: the gap notice (NACHGETRAGEN_HINWEIS). */
  hinweis?: string;
  /** Lines that could not be read (broken JSON, wrong shape, too long). */
  kaputt: number;
  /** Month files looked at. */
  dateien: number;
}

const passt = (id: string, such: string | undefined): boolean =>
  !such || (such === 'user' ? id === 'user' : id.toLowerCase().startsWith(such));

export async function lesenArchiv(f: ArchivFrage): Promise<ArchivAntwort> {
  const ordner = f.dir ?? dataPath(ARCHIV_ORDNER);
  const dst = await lstat(ordner).catch(() => null);
  const leer: ArchivAntwort = { zeilen: [], kaputt: 0, dateien: 0 };
  if (!dst || !dst.isDirectory() || dst.isSymbolicLink()) return leer;
  const ab = monatVon(f.seit);
  const monate = (await readdir(ordner))
    .map((n) => MONAT_DATEI_RE.exec(n)?.[1])
    .filter((m): m is string => !!m && m >= ab)
    .sort()
    .reverse();
  const nadel = f.suche?.toLowerCase();
  const von = f.von?.toLowerCase();
  const an = f.an?.toLowerCase();
  let treffer: ArchivZeile[] = [];
  let kaputt = 0;
  let dateien = 0;
  const neuerZuerst = (a: ArchivZeile, b: ArchivZeile) =>
    Date.parse(b.zeit) - Date.parse(a.zeit) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  for (const monat of monate) {
    dateien++;
    let dieser: ArchivZeile[] = [];
    for await (const roh of zeilenVon(join(ordner, `${monat}.jsonl`))) {
      const z = roh === null ? null : parseZeile(roh);
      if (!z) {
        kaputt++;
        continue;
      }
      if (Date.parse(z.zeit) < f.seit) continue;
      if (!passt(z.von, von) || !passt(z.an, an)) continue;
      if (nadel && !z.text.toLowerCase().includes(nadel)) continue;
      if (f.sichtbar && !f.sichtbar(z)) continue;
      dieser.push(z);
      // Only the newest n of a month matter: trim now and then so a month of hits never sits in memory whole.
      if (dieser.length > f.n * 4 + 64) dieser = dieser.sort(neuerZuerst).slice(0, f.n);
    }
    treffer = treffer.concat(dieser.sort(neuerZuerst).slice(0, f.n));
    // Older months hold only older lines (a line is filed by its own time): enough in hand, stop.
    if (treffer.length >= f.n) break;
  }
  // The backfill file: ALWAYS read in full (it holds lines of every time, so the stop above never applies to it), then sorted in with the months.
  const nach = await lesenNachgetragen(ordner, f, nadel, von, an, neuerZuerst);
  kaputt += nach.kaputt;
  dateien += nach.gelesen ? 1 : 0;
  // A line that is in a month file as well is the proven one: the backfilled twin is dropped.
  const ids = new Set(treffer.map((z) => z.id));
  const alle = treffer.concat(nach.zeilen.filter((z) => !ids.has(z.id)));
  const zeilen = alle
    .sort(neuerZuerst)
    .slice(0, f.n)
    .map((z) => {
      const { anOwner: _a, vonOwner: _v, ...rest } = z;
      const eigen = AUS_NACHGETRAGEN.has(z) ? rest : stripNachgetragen(rest);
      return { ...eigen, text: archivMaske(rest.text).text };
    });
  return {
    zeilen,
    ...(zeilen.some((z) => z.herkunft === 'nachgetragen') ? { hinweis: NACHGETRAGEN_HINWEIS } : {}),
    kaputt,
    dateien,
  };
}

/**
 * `nachgetragen.jsonl` in full: the same guards as a month file (`zeilenVon` refuses a link and skips a line over the limit), the same filters,
 * the newest `n` kept as it goes. A line that is not a backfilled one (no `herkunft: "nachgetragen"`) is counted as broken, never trusted.
 * The reader sets `herkunft`, `belegt` and `zeit_genau` itself.
 */
async function lesenNachgetragen(
  ordner: string,
  f: ArchivFrage,
  nadel: string | undefined,
  von: string | undefined,
  an: string | undefined,
  neuerZuerst: (a: ArchivZeile, b: ArchivZeile) => number
): Promise<{ zeilen: ArchivZeile[]; kaputt: number; gelesen: boolean }> {
  const datei = join(ordner, NACHGETRAGEN_DATEI);
  const st = await lstat(datei).catch(() => null);
  if (!st || !st.isFile() || st.isSymbolicLink()) return { zeilen: [], kaputt: 0, gelesen: false };
  let kaputt = 0;
  let treffer: ArchivZeile[] = [];
  for await (const roh of zeilenVon(datei)) {
    const z = roh === null ? null : parseZeile(roh);
    if (!z || (z as { herkunft?: unknown }).herkunft !== 'nachgetragen') {
      kaputt++;
      continue;
    }
    if (Date.parse(z.zeit) < f.seit) continue;
    if (!passt(z.von, von) || !passt(z.an, an)) continue;
    if (nadel && !z.text.toLowerCase().includes(nadel)) continue;
    const eigen: ArchivZeile = {
      v: 1,
      id: z.id,
      von: z.von,
      an: z.an,
      zeit: z.zeit,
      text: z.text,
      maskiert: typeof z.maskiert === 'number' ? z.maskiert : 0,
      herkunft: 'nachgetragen',
      belegt: false,
      zeit_genau: false,
      ...(typeof z.an_quelle === 'string' && z.an_quelle.length <= 40 ? { an_quelle: z.an_quelle } : {}),
      ...(typeof z.quelle === 'string' && z.quelle.length <= 255 ? { quelle: z.quelle } : {}),
    };
    if (f.sichtbar && !f.sichtbar(eigen)) continue;
    AUS_NACHGETRAGEN.add(eigen);
    treffer.push(eigen);
    if (treffer.length > f.n * 4 + 64) treffer = treffer.sort(neuerZuerst).slice(0, f.n);
  }
  return { zeilen: treffer.sort(neuerZuerst).slice(0, f.n), kaputt, gelesen: true };
}
