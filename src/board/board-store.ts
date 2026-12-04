/**
 * @fileoverview Problem board protocol store (downstream, Randalix fork).
 *
 * One append-only JSONL file per card, in its project's folder (board-paths.ts):
 * `<data-dir>/board/projekte/<projekt>/karten/<task-uuid>.jsonl`, copies beside it in
 * `dateien/<task-uuid>/`. The task uuid is the card's id (a Taskwarrior task or a board card).
 * A card's folder is fixed at its first write and changes only through `moveTo` (`board projekt`). A line is one station entry (cause, finding,
 * fix, evidence, note) written by an agent through `codeman agent board …`, or an approval /
 * rework click from the board in the browser. Nothing is ever rewritten or deleted: a later
 * entry supersedes an earlier one only in how the board DERIVES its state (board-flow.ts).
 *
 * Writes are synchronous `appendFileSync` (O_APPEND), one line per call. The server is one
 * process, so writes to one file never interleave. Reads are cached per file and re-read when
 * its size or mtime changed. A line that does not parse or fails validation is skipped, never
 * fatal: one bad line must not hide a problem's whole history.
 *
 * ⚠️ Codeman has no password. Every entry, the approval clicks included, may come from any
 * local process; `autor` is what the server resolved from the caller's session header, a hint
 * and never proof. An entry here is never Joe's word.
 */

import { fremdOk } from './board-fremd.js';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { OHNE, PROJEKT_DIR_RE, dateienDir, kartenDir, projektDir, projekteRoot, validProjekt } from './board-paths.js';
import {
  FESTE_TAGS,
  JOE_TAGS,
  KARTE_STATIONS,
  KARTE_STATION_SET,
  MAX_KARTE_LINES,
  brauchtZyklus,
  deriveKarte,
  fehlendeChips,
  normalizeBearbeitet,
  normalizeDelta,
  normalizeGeloescht,
  normalizeKopf,
  normalizeStatus,
  normalizeZustaendig,
  type KarteBearbeitet,
  type KarteDelta,
  type KarteGeloescht,
  type KarteKopf,
  type KarteStation,
  type KarteStatus,
  type KarteZustaendig,
} from './board-karte.js';
import { dataPath } from '../config/instance.js';
import { MAX_JOE_SATZ_CHARS, MAX_ENT_TITEL_CHARS, MAX_ENT_WORUM_CHARS } from './joe-text.js';

/** Stations an agent writes (CLI). */
export const AGENT_STATIONS = ['ursache', 'befund', 'fix', 'beleg', 'notiz'] as const;
/** Stations only the board's clicks write (browser): decisions, drafts and assignments. */
export const CLICK_STATIONS = ['abnahme', 'nachbessern', 'plan', 'zuweisung', 'urteil'] as const;
/** Stations with their own route or writer: an agent's acceptance, the server's reminder. */
export const SYSTEM_STATIONS = ['annahme', 'erinnerung', 'anfrage', 'zurueckgezogen'] as const;
/**
 * Annotations on a card (board-comments.ts): a comment (Joe's click or an agent's CLI call), an
 * answer and "done" for one, and the server's delivery and "seen" records. They never make a
 * flow node and never change a card's owner or state.
 */
export const COMMENT_STATIONS = [
  'kommentar',
  'antwort',
  'erledigt',
  'zugestellt',
  'gesehen',
  'joetitel',
  'entscheidung',
  'entschieden',
  'meilenstein',
  'projekt',
] as const;
export const COMMENT_STATION_SET: ReadonlySet<string> = new Set(COMMENT_STATIONS);
export type AgentStation = (typeof AGENT_STATIONS)[number];
export type ClickStation = (typeof CLICK_STATIONS)[number];
export type SystemStation = (typeof SYSTEM_STATIONS)[number];
export type CommentStation = (typeof COMMENT_STATIONS)[number];
/**
 * The progress line of a card (F1, "Stand"): what is done, what runs, what comes next, what is waited for. A station of its
 * own with its own pot; it never makes a flow node and never changes a card's owner or state (like a card's own state lines),
 * but it counts as activity (board-service.ts `card()`).
 */
export const STAND_STATION = 'stand';
/**
 * S1 (helpers): one more session may write the progress line of a card (the owner's lead names it, `board helfer <card> <name>`). A
 * station of its own, `{ art: 'add' | 'weg', name }`, with a small pot; never a flow node, never an owner, no activity, no notice.
 * The NAME is stored, not the session id (a new worker has a new id).
 */
export const HELFER_STATION = 'helfer';
export const MAX_HELFER_ZEILEN = 60;
export const MAX_HELFER_JE_KARTE = 5;
export type HelferEintrag = { art: 'add' | 'weg'; name: string };

/**
 * S2 (slot): a planned stretch of work on a machine ("Huff 14:47-15:04 build"), written by the QA lead or the coordination. A station of
 * its own with a pot of its own (500: moving is frequent); append-only, one line per change; the state of a slot is all lines of its id
 * folded, the newest wins per field (board-slot.ts). Never a flow node, never an owner, no activity, not in `AGENT_STATIONS`.
 */
export const SLOT_STATION = 'slot';
export const MAX_SLOT_ZEILEN = 500;
/** The machines a slot may name when it is WRITTEN. The reader does not check it (a shrunken list keeps the old slots). */
export const SLOT_ORTE = ['Huff', 'Pixel', 'FP4', 'Gringotts'] as const;
export const SLOT_STATUS = ['geplant', 'laeuft', 'fertig', 'entfallen'] as const;
export type SlotStatus = (typeof SLOT_STATUS)[number];
/** One slot line: a new slot carries every field (`sha` optional), a change `slot` plus the changed fields (`sha: null` removes it). */
export interface SlotZeile {
  slot: string;
  von?: string;
  bis?: string;
  wer?: string;
  was?: string;
  ort?: string;
  sha?: string | null;
  status?: SlotStatus;
}

export type BoardStation =
  | AgentStation
  | ClickStation
  | SystemStation
  | CommentStation
  | KarteStation
  | typeof HELFER_STATION
  | typeof SLOT_STATION
  | typeof STAND_STATION;
export const MAX_KIDS = 50;
/** Comments, answers and "done" have their own cap, so a discussion never blocks the flow. */
export const MAX_COMMENTS_PER_PROBLEM = 300;
/** `--joe`: one sentence for Joe on a board entry (defined in joe-text.ts, shared with the CLI). */
export { MAX_JOE_SATZ_CHARS };
/** Agent decisions and Joe titles per card, a pot of their own (Joe's comments keep theirs). */
export const MAX_ASKS_PER_CARD = 200;
/** Progress lines per card: a pot of their own, so a busy card never blocks its flow (`beleg`, `fix`) or its comments. */
export const MAX_STAND_PER_CARD = 1000;
/**
 * Where the reason of Joe's rework (`nachbessern`) comes from: his own words (`joe`), or only from the verdicts on the check
 * points (`pruefpunkte`, he wrote nothing). A line without it counts as `joe` (older lines). An older reader drops the field.
 */
export const GRUND_QUELLEN = ['joe', 'pruefpunkte'] as const;
export type GrundQuelle = (typeof GRUND_QUELLEN)[number];
/** One field of a progress line: one line, at most this long. */
export const MAX_STAND_FELD = 120;
export const STAND_FELDER = ['fertig', 'laeuft', 'naechstes', 'wartet'] as const;
export type StandFeld = (typeof STAND_FELDER)[number];
/** The fields of a progress line; each optional, at least one filled. */
export type StandFelder = Partial<Record<StandFeld, string>>;
/** How the fields read in a sentence (history, notes) and as labels. */
export const STAND_ETIKETT: Record<StandFeld, string> = {
  fertig: 'Fertig',
  laeuft: 'Läuft',
  naechstes: 'Als Nächstes',
  wartet: 'Wartet auf',
};

/** Uploaded file of a draft; the bytes live in <board>/files/<task>/<id>. */
export interface BoardAnhang {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** Who uploaded it: the board UI or a direct API call (an indication, not proof). */
  quelle?: 'browser-ui' | 'api';
}

/** A draft's fields (station `plan`); the newest plan entry wins. */
export interface BoardPlan {
  abt?: string;
  /** The project key (board.json `projekte`); absent = the standard project. */
  projekt?: string;
  anhaenge?: BoardAnhang[];
  /** Other board ids this draft belongs with (undirected). */
  verbunden?: string[];
}

export const MAX_TEXT_CHARS = 2000;
export const MAX_TITLE_CHARS = 120;
/** Joe's card title (`board titel`): everyday words, shown big above the Taskwarrior title. */
export const MAX_JOE_TITLE_CHARS = 80;
export const MAX_REFS = 10;
export const MAX_ENTRIES_PER_PROBLEM = 300;
export const MAX_PATH_CHARS = 1024;
export const MAX_ANHAENGE = 10;
export const MAX_ANHANG_BYTES = 10 * 1024 * 1024;

/** Copies of station files the agent uploaded with its entry (`--datei`, pictures and videos). */
export const KOPIE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm']);
/** Everything one card keeps in board/files/<task>/ (plan attachments and copies). */
export const MAX_KARTE_BYTES = 50 * 1024 * 1024;

/** A copy in the board's own store: the file as it was at entry time, independent of the session. */
export interface BoardKopie {
  id: string;
  mime: string;
  size: number;
}

export type BoardRef =
  | {
      art: 'datei';
      host: string;
      pfad: string;
      kopie?: BoardKopie;
      /** Stand-Sperren S2a: the state THIS picture was made at (`stand`) or why it has none (`ohneStand`): at most one of the two. */
      stand?: BildStand;
      ohneStand?: { grund: string };
    }
  | { art: 'commit'; sha: string; repo?: string };

/** Magic bytes per allowed type: a declared type must match what the file starts with. */
export function sniffOk(mime: string, head: Buffer): boolean {
  const at = (off: number, hex: string) => head.subarray(off, off + hex.length / 2).toString('hex') === hex;
  switch (mime) {
    case 'image/png':
      return at(0, '89504e470d0a1a0a');
    case 'image/jpeg':
      return at(0, 'ffd8ff');
    case 'image/gif':
      return at(0, '47494638');
    case 'image/webp':
      return at(0, '52494646') && at(8, '57454250');
    case 'application/pdf':
      return at(0, '25504446');
    case 'video/mp4':
      return at(4, '66747970');
    case 'video/webm':
      return at(0, '1a45dfa3');
    case 'text/plain':
      return !head.includes(0);
    default:
      return false;
  }
}

export interface BoardAuthor {
  session: string;
  name: string;
  host?: string;
}

export interface BoardEntry {
  v: 1;
  id: string;
  ts: string;
  task: string;
  station: BoardStation;
  text: string;
  refs: BoardRef[];
  /** Resolved from the calling session; null for a click in the browser. */
  autor: BoardAuthor | null;
  /** Where a click came from ("Board (Kopfzeile)", "Board (am Beleg)", …); absent for CLI entries. */
  ort?: string;
  /** Optional problem title, used only while Taskwarrior does not know the task. */
  titel?: string;
  /** D5': the entry of a session that is not the card's owner ("QA", "Koordination", a department); never from a request body. */
  fremd?: string;
  /** One sentence for Joe in everyday words (`--joe`): what this step means for him. */
  joe?: string;
  /** Technical words the plain-words check found in `joe`, sent anyway (`--trotzdem`). */
  joeUebersteuert?: string[];
  /** For a click: where the request came from (the board UI marks its own requests) plus UA/IP. */
  klick?: BoardClickOrigin;
  /**
   * Stand-Sperren S2a (Nachtrag 5): Joe's click (`entschieden`, `abnahme`, `nachbessern`) on a question or request whose picture has NO state
   * (made before the state was required) always succeeds and carries this note, appended with the click, never added later. The list of checks
   * reads it. An older reader drops it.
   */
  nachpruefung?: { grund: 'stand-fehlt' };
  /** abnahme: the beleg entry this approval is for (a newer beleg reopens the decision). */
  beleg?: string;
  /** anfrage: an agent's approval request (its pictures are the entry's refs with copies). */
  anfrage?: BoardAnfrage;
  /** abnahme/nachbessern: the request this decision answers. */
  anfrageId?: string;
  /** entscheidung: the options an agent offers Joe (the question is the text). */
  entscheidung?: BoardEntscheidungFelder;
  /** entschieden: Joe's choice (ref = the decision's id). */
  wahl?: { option?: string; text: string };
  /** entschieden: the earlier answer (an entschieden line of the same decision) this one replaces. */
  aendert?: string;
  /** urteil: Joe's verdict on one check point (ref = the request's id). */
  urteil?: BoardUrteil;
  /** meilenstein: the card's milestone key (null clears it) and "folgt aus" cards (full uuids). */
  meilenstein?: { key?: string | null; folgt?: string[] };
  /** plan: the draft's fields. */
  plan?: BoardPlan;
  /** zuweisung: the session the draft was assigned to. */
  an?: { session: string; name: string };
  /** annahme: the Taskwarrior task the recipient created for this draft. */
  tw?: string;
  /** kommentar: the flow node (entry id) it is about; antwort/erledigt: the comment's id. */
  ref?: string;
  /** zugestellt/gesehen: the comments (ids on this card) the record is about. */
  kids?: string[];
  /** zugestellt: the mailbox message id of the post. */
  post?: string;
  /** zugestellt: a re-send after the earlier post expired unread. */
  erneut?: boolean;
  /** notiz written by the server (a refused milestone): shown with the notes, no activity (Review K5). */
  leise?: boolean;
  /** projekt: the card moved from one project folder to another. */
  wechsel?: { von: string; nach: string };
  /** stand: the progress line's fields (F1); `text` carries them as one line. */
  stand?: StandFelder;
  /** helfer: a session (by name) that may write this card's progress line, or the end of it (S1). */
  helfer?: HelferEintrag;
  /** slot: one line of a planned stretch of work (S2). */
  slot?: SlotZeile;
  /** nachbessern: whose words the reason is (Kleinpaket A); absent = `joe`. */
  grundQuelle?: GrundQuelle;
  /** karte: the head of a card the board owns (board-karte.ts). */
  karte?: KarteKopf;
  status?: KarteStatus;
  zustaendig?: KarteZustaendig;
  braucht?: KarteDelta;
  tags?: KarteDelta;
  bearbeitet?: KarteBearbeitet;
  geloescht?: KarteGeloescht;
}

export interface BoardAnfrage {
  /** What changes for Joe, everyday words, ≤ 80. */
  aenderung: string;
  /** What Joe should do: exactly one question. */
  frage: string;
  /** Technical detail, shown small. */
  technik?: string;
  /** The jargon check was overridden (`--trotzdem`): the words it found. */
  uebersteuert?: string[];
  /** Parts of the change (e.g. levels L6..L10), each with its own picture and state. */
  teile?: BoardTeil[];
  /** What Joe checks in the play test (`--pruef`), ids p1… given by the server (vertrag-pruefpunkte §2). */
  pruefpunkte?: BoardPruefpunkt[];
  /** C2: the state the request hangs on, as the agent's own git said it. */
  commit?: AnfrageCommit;
  /**
   * Pflicht-Stand: a request for something without code (concept pictures, plans) says so instead of a commit: `{ grund }`, one line.
   * A NEW request has exactly one of `commit` and `ohneStand` (the route refuses anything else); a stored old one may have neither
   * ("Stand unklar"). An older reader drops this field and shows the request without a state.
   */
  ohneStand?: { grund: string };
  /**
   * Stand-Sperren S2a: the state of the request's pictures as a whole, made by the SERVER from the pictures' own states (`refs[].stand` /
   * `refs[].ohneStand`) and only when they do NOT all agree with one `commit` or `ohneStand` of the request: `{ mehrere: true }` (or
   * `{ ohneStand: { mehrere: true } }` for pictures without code and different reasons). The states stand on the pictures. An older reader
   * drops it and shows the request without a state.
   */
  stand?: EreignisStand;
}

/**
 * The state an approval request hangs on (C2, `board abnahme --commit`): what the agent's own `git` said where it ran. The board
 * never starts git: every field is the agent's statement, with the time it checked (`geprueftAm`); `inDev` null = unknown (no
 * dev branch found). Optional on an OLD request ("Stand unklar"); a new one has this or `ohneStand`.
 */
export interface AnfrageCommit {
  /** The full commit id (40 lowercase hex). */
  sha: string;
  /** The branch the agent was on, or `detached`. */
  branch: string;
  /** The repository's folder name. */
  repo: string;
  /** The ref `inDev` was judged against (`origin/dev`, `dev`, or the one named); null when none was found. */
  devRef: string | null;
  inDev: boolean | null;
  /** When the agent checked (ISO time). */
  geprueftAm: string;
}
export const MAX_COMMIT_TEXT = 120;
/** The limit of `repo` in a request's own `commit` (`normalizeCommit`); `MAX_COMMIT_TEXT` is that of `branch` and `devRef`. */
export const MAX_COMMIT_REPO = 80;

// ─── The state of ONE picture (Stand-Sperren S2a; stand-sperren-s2-plan-nachtrag-3.md) ──────────────────────────────────────────────────

/** A value of `extra`: a scalar. (A list or an object is the platform's contract broken: refused loudly, never flattened.) */
export type Skalar = string | number | boolean | null;

/**
 * The state a picture was made at. Two sources: the picture's sidecar (`quelle: 'sidecar'`, every field as the platform wrote it, the rest
 * of the sidecar unchanged in `extra`) or the agent's own git for `--sha` / `--stand` without a sidecar (`quelle: 'git'`: `dirty: null`,
 * "working tree not checked", no `head_sha`, no `bild_sha256`). `devRef` / `inDev` are null for a sidecar ("in dev: ungeprüft").
 */
export interface BildStand extends AnfrageCommit {
  /** HEAD of the worktree that made the picture (a dirty snapshot differs from `sha`); sidecar only. */
  head_sha?: string;
  /** Was the worktree dirty when the picture was made? null = not checked (a state from `--sha` without a sidecar). */
  dirty: boolean | null;
  /** sha256 of the patch next to the picture; REQUIRED when `dirty` is true. */
  patch_sha256?: string;
  /** sha256 of the picture or video file as the sidecar says; the server checks it against the stored copy. */
  bild_sha256?: string;
  /**
   * `nachgereicht` only on a look line (S2b, N9): the state was given at the candidate for an old picture that had none, from the agent's git, NOT bound to
   * the picture's bytes (no `bild_sha256`); weaker than a sidecar, and shown so.
   */
  quelle: 'sidecar' | 'git' | 'nachgereicht';
  /** Every other key of the sidecar, unchanged. */
  extra?: Record<string, Skalar>;
}

/** What a decision or request says about its pictures together (made by the server, never taken from a client). */
export type EreignisStand = BildStand | { ohneStand: { grund: string } | { mehrere: true } } | { mehrere: true };

/** Limits of a sidecar and its `extra`: refused loudly (CLI rc 2, server 400, the field named), never cut. */
export const MAX_BILD_EXTRA_KEYS = 40;
export const MAX_BILD_TEXT = 1000;
const HEX64_RE = /^[0-9a-f]{64}$/;
const HEX40_RE = /^[0-9a-f]{40}$/;
const EXTRA_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * One text value of a sidecar or of `extra`: at most MAX_BILD_TEXT characters; a newline and a tab are allowed (dev_boot is the content of a
 * file, K12), every other control character (CR, ESC, NUL …) is not. Null when fine, else why not.
 */
export function bildTextProblem(v: unknown, field: string): string | null {
  if (typeof v !== 'string') return `${field} must be text`;
  if (v.length > MAX_BILD_TEXT) return `${field} is longer than ${MAX_BILD_TEXT} characters`;
  if (CONTROL_RE.test(v)) return `${field} contains a control character other than newline and tab`;
  return null;
}

/** The extra keys of a sidecar: scalars only, at most MAX_BILD_EXTRA_KEYS, text within the limits. */
export function normalizeBildExtra(
  raw: unknown,
  field = 'extra'
): { extra: Record<string, Skalar> } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `${field} must be an object of scalars` };
  const out: Record<string, Skalar> = {};
  const keys = Object.keys(raw as object);
  if (keys.length > MAX_BILD_EXTRA_KEYS) return { error: `${field}: more than ${MAX_BILD_EXTRA_KEYS} keys` };
  for (const k of keys) {
    if (!EXTRA_KEY_RE.test(k) || k === '__proto__')
      return { error: `${field}: key "${k.slice(0, 40)}" is not allowed` };
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'string') {
      const why = bildTextProblem(v, `${field}.${k}`);
      if (why) return { error: why };
    } else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return { error: `${field}.${k} must be a finite number` };
    } else if (typeof v !== 'boolean' && v !== null) {
      return { error: `${field}.${k} must be a scalar (text, number, true, false or null), not a list or an object` };
    }
    out[k] = v as Skalar;
  }
  return { extra: out };
}

/** The state of one picture, strictly (a refusal names the field). Unknown keys are refused too: a misspelling is never lost. */
export function normalizeBildStand(raw: unknown, opts?: { nachgereicht?: boolean }): BildStand | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'stand must be an object' };
  const r = raw as Record<string, unknown>;
  const KEYS = [
    'sha',
    'head_sha',
    'branch',
    'repo',
    'dirty',
    'patch_sha256',
    'bild_sha256',
    'quelle',
    'devRef',
    'inDev',
    'geprueftAm',
    'extra',
  ];
  for (const k of Object.keys(r)) if (!KEYS.includes(k)) return { error: `stand: unknown field "${k.slice(0, 40)}"` };
  if (r.quelle !== 'sidecar' && r.quelle !== 'git' && !(opts?.nachgereicht && r.quelle === 'nachgereicht'))
    return { error: "stand.quelle: 'sidecar' or 'git'" };
  if (r.quelle === 'nachgereicht' && (r.bild_sha256 !== undefined || r.head_sha !== undefined || r.dirty !== null))
    return { error: 'stand.quelle nachgereicht: no bild_sha256, no head_sha, dirty null' };
  if (r.dirty !== null && typeof r.dirty !== 'boolean') return { error: 'stand.dirty: true, false or null' };
  // The state of a PICTURE has its own, wider limits for branch and repo (the platform's text limit, MAX_BILD_TEXT); `normalizeCommit` (120 / 80)
  // stays the rule of the request's own `commit` and of the `--sha` way. A value is never trimmed: a space at the edge is refused (K30).
  if (typeof r.sha !== 'string' || !HEX40_RE.test(r.sha)) return { error: 'stand.sha: 40 lowercase hex characters' };
  for (const f of ['branch', 'repo'] as const) {
    const v = r[f];
    if (typeof v !== 'string' || !v) return { error: `stand.${f} must be text` };
    if (v.length > MAX_BILD_TEXT) return { error: `stand.${f} is longer than ${MAX_BILD_TEXT} characters` };
    if (v !== v.trim()) return { error: `stand.${f} must not start or end with a space` };
    if (/[\n\r\t]/.test(v) || CONTROL_RE.test(v))
      return { error: `stand.${f} must be one line without control characters` };
  }
  let devRef: string | null = null;
  if (r.devRef !== null && r.devRef !== undefined) {
    const why = textProblem(r.devRef, MAX_COMMIT_TEXT, 'stand.devRef');
    if (why) return { error: why };
    if (/[\n\r\t]/.test(r.devRef as string)) return { error: 'stand.devRef must be one line' };
    devRef = r.devRef as string;
  }
  if (r.inDev !== null && r.inDev !== undefined && typeof r.inDev !== 'boolean')
    return { error: 'stand.inDev: true, false or null' };
  if (typeof r.geprueftAm !== 'string' || Number.isNaN(Date.parse(r.geprueftAm)) || r.geprueftAm.length > 40)
    return { error: 'stand.geprueftAm must be a time' };
  const out: BildStand = {
    sha: r.sha,
    branch: r.branch as string,
    repo: r.repo as string,
    devRef,
    inDev: (r.inDev ?? null) as boolean | null,
    geprueftAm: new Date(r.geprueftAm).toISOString(),
    dirty: r.dirty,
    quelle: r.quelle,
  };
  if (r.head_sha !== undefined) {
    if (typeof r.head_sha !== 'string' || !HEX40_RE.test(r.head_sha))
      return { error: 'stand.head_sha: 40 lowercase hex characters' };
    out.head_sha = r.head_sha;
  }
  if (r.patch_sha256 !== undefined) {
    if (typeof r.patch_sha256 !== 'string' || !HEX64_RE.test(r.patch_sha256))
      return { error: 'stand.patch_sha256: 64 lowercase hex characters' };
    out.patch_sha256 = r.patch_sha256;
  }
  if (r.dirty === true && !out.patch_sha256) return { error: 'stand.patch_sha256 is required when dirty is true' };
  if (r.bild_sha256 !== undefined) {
    if (typeof r.bild_sha256 !== 'string' || !HEX64_RE.test(r.bild_sha256))
      return { error: 'stand.bild_sha256: 64 lowercase hex characters' };
    out.bild_sha256 = r.bild_sha256;
  }
  if (r.extra !== undefined) {
    const x = normalizeBildExtra(r.extra, 'stand.extra');
    if ('error' in x) return x;
    out.extra = x.extra;
  }
  return out;
}

/** The state of a decision or request as a whole: a picture's state (without its own hash and extras), `{ ohneStand }` or `{ mehrere: true }`. */
export function normalizeEreignisStand(raw: unknown): EreignisStand | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'stand must be an object' };
  const r = raw as Record<string, unknown>;
  if ('mehrere' in r)
    return r.mehrere === true && Object.keys(r).length === 1
      ? { mehrere: true }
      : { error: 'stand: { mehrere: true }' };
  if ('ohneStand' in r) {
    const o = r.ohneStand as Record<string, unknown> | null;
    if (o && typeof o === 'object' && 'mehrere' in o)
      return o.mehrere === true && Object.keys(o).length === 1
        ? { ohneStand: { mehrere: true } }
        : { error: 'stand.ohneStand: { mehrere: true } or { grund }' };
    const g = normalizeOhneStand(o);
    return 'error' in g ? g : { ohneStand: g };
  }
  return normalizeBildStand(raw);
}

/** The commit of a request, strictly (a refusal says which field); null fields stay null. */
export function normalizeCommit(raw: unknown): AnfrageCommit | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'commit must be an object' };
  const c = raw as Record<string, unknown>;
  if (typeof c.sha !== 'string' || !/^[0-9a-f]{40}$/.test(c.sha))
    return { error: 'commit.sha: 40 lowercase hex characters' };
  const branch = textProblem(c.branch, MAX_COMMIT_TEXT, 'commit.branch');
  if (branch) return { error: branch };
  const repo = textProblem(c.repo, MAX_COMMIT_REPO, 'commit.repo');
  if (repo) return { error: repo };
  for (const f of ['branch', 'repo'] as const)
    if (/[\n\r\t]/.test(c[f] as string)) return { error: `commit.${f} must be one line` };
  let devRef: string | null = null;
  if (c.devRef !== null && c.devRef !== undefined) {
    const why = textProblem(c.devRef, MAX_COMMIT_TEXT, 'commit.devRef');
    if (why) return { error: why };
    if (/[\n\r\t]/.test(c.devRef as string)) return { error: 'commit.devRef must be one line' };
    devRef = c.devRef as string;
  }
  if (c.inDev !== null && typeof c.inDev !== 'boolean') return { error: 'commit.inDev: true, false or null' };
  if (typeof c.geprueftAm !== 'string' || Number.isNaN(Date.parse(c.geprueftAm)) || c.geprueftAm.length > 40)
    return { error: 'commit.geprueftAm must be a time' };
  return {
    sha: c.sha,
    branch: (c.branch as string).trim(),
    repo: (c.repo as string).trim(),
    devRef,
    inDev: c.inDev,
    geprueftAm: new Date(c.geprueftAm).toISOString(),
  };
}

export const MAX_PRUEFPUNKTE = 8;
export const MAX_PRUEF_TEXT = 200;
/** Joe's verdicts on one request: their own cap (the requests are bounded by the flow pot). */
export const MAX_URTEILE_PER_ANFRAGE = 64;
export const URTEIL_WERTE = ['ok', 'nachbessern', 'offen'] as const;
export type UrteilWert = (typeof URTEIL_WERTE)[number];
const PRUEF_ID_RE = /^p[1-8]$/;

/** One thing Joe checks; the id is the server's (p1…p8 in order). */
export interface BoardPruefpunkt {
  id: string;
  text: string;
  /** The request's copies (kopie ids) this point is about; every picture is named by one (BK 9131de57). */
  bilder?: string[];
}

/** Joe's verdict on one check point of the request `ref` (station `urteil`); the newest wins. */
export interface BoardUrteil {
  punkt: string;
  wert: UrteilWert;
  text?: string;
}

/** Check points as stored: ids p1… in order, texts one line, unique. */
export function normalizePruefpunkte(raw: unknown): BoardPruefpunkt[] | { error: string } {
  if (!Array.isArray(raw) || raw.length > MAX_PRUEFPUNKTE) return { error: `pruefpunkte: up to ${MAX_PRUEFPUNKTE}` };
  const out: BoardPruefpunkt[] = [];
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i] as { id?: unknown; text?: unknown };
    const text = typeof r?.text === 'string' ? r.text.trim() : r?.text;
    const why = textProblem(text, MAX_PRUEF_TEXT, 'pruefpunkt');
    if (why) return { error: why };
    if (/[\n\t]/.test(text as string)) return { error: 'pruefpunkt: one line' };
    const id = `p${i + 1}`;
    if (r.id !== id) return { error: `pruefpunkt ${i + 1}: id must be ${id}` };
    if (out.some((o) => o.text === text)) return { error: `pruefpunkt twice: ${String(text)}` };
    const b = (r as { bilder?: unknown }).bilder;
    if (
      b !== undefined &&
      (!Array.isArray(b) || b.length > MAX_REFS || !b.every((x) => typeof x === 'string' && UUID_RE.test(x)))
    )
      return { error: `pruefpunkt ${id}: bilder must be up to ${MAX_REFS} kopie ids` };
    out.push({
      id,
      text: text as string,
      ...(Array.isArray(b) && b.length ? { bilder: [...new Set(b as string[])] } : {}),
    });
  }
  return out;
}

export function normalizeUrteil(raw: unknown): BoardUrteil | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'urteil must be an object' };
  const r = raw as Record<string, unknown>;
  if (typeof r.punkt !== 'string' || !PRUEF_ID_RE.test(r.punkt)) return { error: 'urteil.punkt must be p1…p8' };
  if (!URTEIL_WERTE.includes(r.wert as UrteilWert)) return { error: `urteil.wert: ${URTEIL_WERTE.join(', ')}` };
  const text = typeof r.text === 'string' ? r.text.trim() : r.text;
  if (text !== undefined && text !== '') {
    const why = textProblem(text, MAX_PRUEF_TEXT, 'urteil.text');
    if (why) return { error: why };
  }
  return {
    punkt: r.punkt,
    wert: r.wert as UrteilWert,
    ...(typeof text === 'string' && text ? { text } : {}),
  };
}

export const TEIL_ZUSTAENDE = ['ok', 'knapp', 'geht-nicht', 'offen'] as const;
export type TeilZustand = (typeof TEIL_ZUSTAENDE)[number];
export const MAX_TEILE = 12;
/** Where a picture comes from: a drawn scheme or a real capture from the game (level page, Joe 30.11.). */
export const BILDARTEN = ['schema', 'spiel'] as const;
export type Bildart = (typeof BILDARTEN)[number];
/** Metres on the route of a level map: at most this, one decimal. */
export const MAX_TEIL_METER = 100_000;

/**
 * One part of a request or decision: name, state, an optional picture (a kopie id of the same entry), a sentence.
 * `m` (and `m_bis` for a stretch) place the picture on a level's route in metres, `bildart` says scheme or game
 * capture. An older build drops all three on read (its normalizeTeile knows only the first four), nothing breaks.
 */
export interface BoardTeil {
  name: string;
  zustand: TeilZustand;
  bild?: string;
  text?: string;
  m?: number;
  m_bis?: number;
  bildart?: Bildart;
  /** The state of this part's picture, copied by the SERVER from the picture's ref (S2b); never taken from a client. */
  stand?: BildStand;
  ohneStand?: { grund: string };
}

/** A metre as sent: finite, 0…MAX_TEIL_METER, rounded to 0.1; null when it is none. */
function meterWert(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_TEIL_METER) return null;
  return Math.round(v * 10) / 10;
}

/** The state a stored part carries (written by the server from its picture's ref); what does not parse is left out, never an error. */
function teilStand(x: Record<string, unknown>): Pick<BoardTeil, 'stand' | 'ohneStand'> {
  if (x.stand !== undefined) {
    const n = normalizeBildStand(x.stand);
    if (!('error' in n)) return { stand: n };
  }
  if (x.ohneStand !== undefined) {
    const o = normalizeOhneStand(x.ohneStand);
    if (!('error' in o)) return { ohneStand: o };
  }
  return {};
}

/** Parts as sent; `bild` must name one of the entry's copies (checked by the route). */
export function normalizeTeile(raw: unknown, opts?: { mitStand?: boolean }): BoardTeil[] | { error: string } {
  if (!Array.isArray(raw) || raw.length > MAX_TEILE) return { error: `teile: up to ${MAX_TEILE}` };
  const out: BoardTeil[] = [];
  for (const t of raw) {
    const x = { ...((t ?? {}) as Record<string, unknown>) };
    // Trimmed first: "L6" and "L6 " are the same part.
    if (typeof x.name === 'string') x.name = x.name.trim();
    if (typeof x.text === 'string') x.text = x.text.trim() || undefined;
    const why =
      textProblem(x.name, 24, 'teil.name') ?? (x.text !== undefined ? textProblem(x.text, 200, 'teil.text') : null);
    if (why) return { error: why };
    if (/[\n\t|]/.test(x.name as string)) return { error: 'teil.name: one line, no |' };
    if (!TEIL_ZUSTAENDE.includes(x.zustand as TeilZustand))
      return { error: `teil.zustand: ${TEIL_ZUSTAENDE.join(', ')}` };
    if (x.bild !== undefined && (typeof x.bild !== 'string' || !UUID_RE.test(x.bild)))
      return { error: 'teil.bild must be a kopie id' };
    if (out.some((o) => o.name === x.name)) return { error: `teil ${String(x.name)} twice` };
    let m: number | undefined;
    let mBis: number | undefined;
    if (x.m !== undefined) {
      const v = meterWert(x.m);
      if (v === null) return { error: `teil.m: a number from 0 to ${MAX_TEIL_METER}` };
      m = v;
    }
    if (x.m_bis !== undefined) {
      const v = meterWert(x.m_bis);
      if (v === null || m === undefined || v <= m) return { error: 'teil.m_bis: only with m, and greater than m' };
      mBis = v;
    }
    if (x.bildart !== undefined && !BILDARTEN.includes(x.bildart as Bildart))
      return { error: `teil.bildart: ${BILDARTEN.join(', ')}` };
    out.push({
      name: x.name as string,
      zustand: x.zustand as TeilZustand,
      ...(typeof x.bild === 'string' ? { bild: x.bild } : {}),
      ...(typeof x.text === 'string' ? { text: x.text } : {}),
      ...(m !== undefined ? { m } : {}),
      ...(mBis !== undefined ? { m_bis: mBis } : {}),
      ...(x.bildart !== undefined ? { bildart: x.bildart as Bildart } : {}),
      ...(opts?.mitStand ? teilStand(x) : {}),
    });
  }
  return out;
}

export const MAX_OHNE_STAND_GRUND = 200;

/** The reason a request has no code state: one line, 1-200 characters, no control characters (`textProblem` like the other fields). */
export function normalizeOhneStand(raw: unknown): { grund: string } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'ohneStand must be an object { grund }' };
  const g = (raw as Record<string, unknown>).grund;
  const why = textProblem(g, MAX_OHNE_STAND_GRUND, 'ohneStand.grund');
  if (why) return { error: why };
  if (/[\n\r\t]/.test(g as string)) return { error: 'ohneStand.grund must be one line' };
  return { grund: (g as string).trim() };
}

function normalizeAnfrage(raw: unknown, strikt = true): BoardAnfrage | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'anfrage must be an object' };
  const a = raw as Record<string, unknown>;
  const why =
    textProblem(a.aenderung, 80, 'anfrage.aenderung') ??
    textProblem(a.frage, 300, 'anfrage.frage') ??
    (a.technik !== undefined ? textProblem(a.technik, 500, 'anfrage.technik') : null);
  if (why) return { error: why };
  const out: BoardAnfrage = { aenderung: a.aenderung as string, frage: a.frage as string };
  if (typeof a.technik === 'string') out.technik = a.technik;
  if (a.teile !== undefined) {
    const t = normalizeTeile(a.teile);
    if ('error' in t) return t;
    if (t.length) out.teile = t;
  }
  if (a.pruefpunkte !== undefined) {
    const p = normalizePruefpunkte(a.pruefpunkte);
    if ('error' in p) return p;
    if (p.length) out.pruefpunkte = p;
  }
  if (Array.isArray(a.uebersteuert)) {
    const w = a.uebersteuert.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80));
    if (w.length) out.uebersteuert = w.slice(0, 8);
  }
  // C2: on writing a bad commit is refused with its reason; on reading only the commit falls away, the request stays.
  if (a.commit !== undefined) {
    const c = normalizeCommit(a.commit);
    if (!('error' in c)) out.commit = c;
    else if (strikt) return c;
  }
  // Pflicht-Stand: the reason a request has no code state. On writing a bad one is refused, and so are both at once; on reading what is
  // valid stays (an old line has neither, a line carrying both keeps the commit as the state).
  if (a.ohneStand !== undefined) {
    const o = normalizeOhneStand(a.ohneStand);
    if (!('error' in o)) {
      if (strikt && out.commit) return { error: 'commit and ohneStand exclude each other: give one of them' };
      out.ohneStand = o;
    } else if (strikt) return o;
  }
  if (a.stand !== undefined) {
    const x = normalizeEreignisStand(a.stand);
    if (!('error' in x)) out.stand = x;
    else if (strikt) return x;
  }
  return out;
}

export interface BoardEntscheidungFelder {
  /** Heading in everyday words (≤ 80); without it the card's title heads the decision. */
  titel?: string;
  /** Background: what it is about, two or three sentences (≤ 600, one paragraph). */
  worum?: string;
  /** `bilder`: the copies (ids) that belong to this option (Nachtrag 6, `--option-bild`); absent for an old decision or one without a mapping. */
  optionen: { key: string; text: string; bilder?: string[] }[];
  /** Copies that belong to NO option (`--option-bild -=<datei>`, e.g. a "before" picture): never chosen. */
  ohneOption?: string[];
  empfehlung?: string;
  uebersteuert?: string[];
  teile?: BoardTeil[];
  /**
   * Stand-Sperren S2a: the state of the decision's pictures as a whole, made by the SERVER from the pictures' own states (the same one for all
   * = that one, all without code = `ohneStand`, else `{ mehrere: true }`). Absent for a decision without a picture and for an old one
   * ("Stand unklar"); an older reader drops it.
   */
  stand?: EreignisStand;
}

/** A list of copy ids as stored: only well-formed ids, no doubles, at most MAX_REFS (the route refuses a bad one on writing; a stored one stays readable). */
function kopieIdListe(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))].slice(0, 16);
}

export const OPTION_KEY_RE = /^[a-z0-9]{1,8}$/;

function normalizeEntscheidung(raw: unknown): BoardEntscheidungFelder | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'entscheidung must be an object' };
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.optionen) || r.optionen.length < 2 || r.optionen.length > 6)
    return { error: 'entscheidung needs 2-6 options' };
  const optionen: { key: string; text: string; bilder?: string[] }[] = [];
  for (const o of r.optionen) {
    const x = (o ?? {}) as Record<string, unknown>;
    if (typeof x.key !== 'string' || !OPTION_KEY_RE.test(x.key)) return { error: 'option key: 1-8 of a-z, 0-9' };
    const why = textProblem(x.text, 120, `option ${x.key}`);
    if (why) return { error: why };
    if (optionen.some((y) => y.key === x.key)) return { error: `option ${x.key} twice` };
    const bilder = kopieIdListe(x.bilder);
    optionen.push({ key: x.key, text: x.text as string, ...(bilder.length ? { bilder } : {}) });
  }
  const out: BoardEntscheidungFelder = { optionen };
  const ohneOption = kopieIdListe(r.ohneOption);
  if (ohneOption.length) out.ohneOption = ohneOption;
  if (r.titel !== undefined) {
    const why =
      textProblem(r.titel, MAX_ENT_TITEL_CHARS, 'titel') ??
      (/[\n\t]/.test(r.titel as string) ? 'titel must be one line' : null);
    if (why) return { error: why };
    out.titel = (r.titel as string).trim();
  }
  if (r.worum !== undefined) {
    const why =
      textProblem(r.worum, MAX_ENT_WORUM_CHARS, 'worum') ??
      (/[\n\t]/.test(r.worum as string) ? 'worum must be one paragraph' : null);
    if (why) return { error: why };
    out.worum = (r.worum as string).trim();
  }
  if (r.empfehlung !== undefined) {
    if (typeof r.empfehlung !== 'string' || !optionen.some((o) => o.key === r.empfehlung))
      return { error: 'empfehlung must name an option' };
    out.empfehlung = r.empfehlung;
  }
  if (r.teile !== undefined) {
    const t = normalizeTeile(r.teile);
    if ('error' in t) return t;
    if (t.length) out.teile = t;
  }
  if (Array.isArray(r.uebersteuert)) {
    const w = r.uebersteuert.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80));
    if (w.length) out.uebersteuert = w.slice(0, 8);
  }
  if (r.stand !== undefined) {
    const x = normalizeEreignisStand(r.stand);
    if (!('error' in x)) out.stand = x;
  }
  return out;
}

function normalizeMeilenstein(raw: unknown): { key?: string | null; folgt?: string[] } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'meilenstein must be an object' };
  const r = raw as Record<string, unknown>;
  if (r.key !== undefined && r.key !== null && (typeof r.key !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(r.key)))
    return { error: 'meilenstein key: a-z, 0-9, _ or -, at most 32' };
  const out: { key?: string | null; folgt?: string[] } = r.key === undefined ? {} : { key: r.key as string | null };
  if (r.folgt !== undefined) {
    if (
      !Array.isArray(r.folgt) ||
      r.folgt.length > 10 ||
      !r.folgt.every((t) => typeof t === 'string' && UUID_RE.test(t))
    )
      return { error: 'folgt: up to 10 full task uuids' };
    out.folgt = [...new Set(r.folgt as string[])];
  }
  if (out.key === undefined && !out.folgt) return { error: 'meilenstein needs a milestone or folgt' };
  return out;
}

function normalizeWahl(raw: unknown): { option?: string; text: string } | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'wahl must be an object' };
  const r = raw as Record<string, unknown>;
  const why = textProblem(r.text, 500, 'wahl.text');
  if (why) return { error: why };
  if (r.option !== undefined && (typeof r.option !== 'string' || !OPTION_KEY_RE.test(r.option)))
    return { error: 'wahl.option is not an option key' };
  return { text: r.text as string, ...(typeof r.option === 'string' ? { option: r.option } : {}) };
}

export interface BoardClickOrigin {
  quelle: 'browser-ui' | 'api';
  /** Which way the request came in (board-leitplanke.ts): a weak hint, never proof. */
  weg?: 'domain' | 'lokal';
  ua?: string;
  ip?: string;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA_RE = /^[0-9a-f]{4,40}$/i;
const HOST_RE = /^[A-Za-z0-9._-]{1,64}$/;
const REPO_RE = /^[A-Za-z0-9._/-]{1,100}$/;
// Control characters except newline and tab.
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/;

const CONTROL_RE_G = new RegExp(CONTROL_RE.source + '|\\n|\\t', 'g');

const STATIONS = new Set<string>([
  ...AGENT_STATIONS,
  ...CLICK_STATIONS,
  ...SYSTEM_STATIONS,
  ...COMMENT_STATIONS,
  ...KARTE_STATIONS,
  STAND_STATION,
  HELFER_STATION,
  SLOT_STATION,
]);
/**
 * Lines that never make a flow node: annotations, a card's own state (board-karte.ts) and the progress line. A progress
 * line therefore never makes its author the card's owner (`lastAgent`) either; its time still counts as activity (`card()`).
 */
export const NO_FLOW_STATION_SET: ReadonlySet<string> = new Set([
  ...COMMENT_STATIONS,
  ...KARTE_STATIONS,
  STAND_STATION,
  HELFER_STATION,
  SLOT_STATION,
]);
const uuidList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.length <= MAX_KIDS && v.every((x) => typeof x === 'string' && UUID_RE.test(x));
export const ABT_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const ALLOWED_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'application/pdf',
  'text/plain',
]);

/** Why a text is refused, or null. */
export function textProblem(text: unknown, max: number, field: string): string | null {
  if (typeof text !== 'string') return `${field} must be a string`;
  if (!text.trim()) return `${field} is empty`;
  if (text.length > max) return `${field} is longer than ${max} characters`;
  if (CONTROL_RE.test(text)) return `${field} contains control characters`;
  return null;
}

/**
 * The fields of a progress line: only the four known ones (another key is an error, so a misspelling is never lost), each one
 * line of at most MAX_STAND_FELD characters without control characters; an empty field counts as not given; at least one
 * must be filled.
 */
export function normalizeStand(raw: unknown): StandFelder | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'stand needs its fields' };
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) {
    if (!(STAND_FELDER as readonly string[]).includes(k))
      return { error: `stand: unknown field "${k.slice(0, 40)}" (${STAND_FELDER.join(', ')})` };
  }
  const out: StandFelder = {};
  for (const k of STAND_FELDER) {
    const v = r[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') return { error: `stand.${k} must be a string` };
    const t = v.trim();
    if (!t) continue;
    const why = textProblem(t, MAX_STAND_FELD, `stand.${k}`);
    if (why) return { error: why };
    if (/[\n\r\t]/.test(t)) return { error: `stand.${k} must be one line` };
    out[k] = t;
  }
  if (!Object.keys(out).length) return { error: 'stand: fill at least one of fertig, laeuft, naechstes, wartet' };
  return out;
}

/** The fields as one line: "Fertig: … · Läuft: … · Als Nächstes: … · Wartet auf: …" (empty fields left out). */
export function standSatz(f: StandFelder): string {
  return STAND_FELDER.filter((k) => f[k])
    .map((k) => `${STAND_ETIKETT[k]}: ${f[k]}`)
    .join(' · ');
}

/** A helper's name: one line, 1 to 64 characters, no control characters. */
export const helferNameOk = (v: string): boolean => {
  const t = v.trim();
  return t.length >= 1 && t.length <= 64 && !CONTROL_RE.test(t) && !/[\n\r\t]/.test(t);
};

/** The shape of a slot's short word: 1-24 characters, no blank. */
export const SLOT_WAS_BEREICHE = ['A-Z', 'a-z', '0-9', 'ä', 'ö', 'ü', 'Ä', 'Ö', 'Ü', 'ß', '_', '.', '-'] as const;
/** ONE list of the characters (`--help` names the same ones); the dash stays last so it is a letter of the class. */
export const SLOT_WAS_RE = new RegExp(`^[${SLOT_WAS_BEREICHE.join('')}]{1,24}$`);
const SLOT_SHA_RE = /^[0-9a-fA-F]{7,40}$/;
const SLOT_KEYS = ['slot', 'von', 'bis', 'wer', 'was', 'ort', 'sha', 'status'];

/**
 * Checks one slot line for its SHAPE only (what the reader and the writer both need): known keys, a uuid, two valid times, a name by
 * the helper rule, a short word, an `ort` of one line (NOT checked against `SLOT_ORTE`: that is the writer's rule, K7), a hex `sha`
 * (or null), a known status, and at least one field besides `slot`. Returns the normalized line or an error text.
 */
export function normalizeSlotZeile(raw: unknown, leser = false): SlotZeile | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'slot must be an object' };
  const r = raw as Record<string, unknown>;
  // The writer is strict; the reader leaves an unknown key out and keeps the line (a later field rolled back must not lose slots).
  if (!leser) for (const k of Object.keys(r)) if (!SLOT_KEYS.includes(k)) return { error: `slot: unknown field ${k}` };
  if (typeof r.slot !== 'string' || !UUID_RE.test(r.slot)) return { error: 'slot: id must be a uuid' };
  const out: SlotZeile = { slot: r.slot };
  for (const k of ['von', 'bis'] as const) {
    if (r[k] === undefined) continue;
    const t = typeof r[k] === 'string' ? Date.parse(r[k] as string) : NaN;
    if (!Number.isFinite(t)) return { error: `slot: ${k} must be a time` };
    out[k] = new Date(t).toISOString();
  }
  if (r.wer !== undefined) {
    if (typeof r.wer !== 'string' || !helferNameOk(r.wer)) return { error: 'slot: wer must be a session name' };
    out.wer = r.wer.trim();
  }
  if (r.was !== undefined) {
    if (typeof r.was !== 'string' || !SLOT_WAS_RE.test(r.was))
      return { error: 'slot: was is one short word (1-24 characters: letters, digits, _ . -; no blank)' };
    out.was = r.was;
  }
  if (r.ort !== undefined) {
    if (
      typeof r.ort !== 'string' ||
      r.ort.trim().length < 1 ||
      r.ort.length > 40 ||
      CONTROL_RE.test(r.ort) ||
      /[\n\r\t]/.test(r.ort)
    )
      return { error: 'slot: ort must be one short line' };
    out.ort = r.ort.trim();
  }
  if (r.sha !== undefined) {
    if (r.sha !== null && (typeof r.sha !== 'string' || !SLOT_SHA_RE.test(r.sha)))
      return { error: 'slot: sha is 7 to 40 hex characters' };
    out.sha = r.sha === null ? null : r.sha.toLowerCase();
  }
  if (r.status !== undefined) {
    if (!(SLOT_STATUS as readonly unknown[]).includes(r.status))
      return { error: `slot: status is ${SLOT_STATUS.join(', ')}` };
    out.status = r.status as SlotStatus;
  }
  if (Object.keys(out).length < 2) return { error: 'slot: nothing to write' };
  return out;
}

/** The names that may help on a card: the `add` lines minus the `weg` lines (case-insensitive), oldest first. Pure. */
export function helferVon(entries: readonly BoardEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) {
    if (e.station !== HELFER_STATION || !e.helfer) continue;
    const k = e.helfer.name.toLowerCase();
    const i = out.findIndex((x) => x.toLowerCase() === k);
    if (e.helfer.art === 'add') {
      if (i < 0) out.push(e.helfer.name);
    } else if (i >= 0) out.splice(i, 1);
  }
  return out;
}

/**
 * The picture's own state on a `datei` ref (`mitStand`): 'strikt' (writing: a bad one is refused, and so is both at once) or 'lesen' (a stored
 * line: what is valid stays, a bad one falls away and the ref and its entry stay). Without it (`false`, the default) the fields are not read.
 */
function bildStandAnRef(
  ref: Extract<BoardRef, { art: 'datei' }>,
  r: Record<string, unknown>,
  mitStand: 'strikt' | 'lesen'
): Extract<BoardRef, { art: 'datei' }> | { error: string } {
  if (r.stand !== undefined) {
    const n = normalizeBildStand(r.stand);
    if (!('error' in n)) ref.stand = n;
    else if (mitStand === 'strikt') return n;
  }
  if (r.ohneStand !== undefined) {
    const o = normalizeOhneStand(r.ohneStand);
    if (!('error' in o)) {
      if (mitStand === 'strikt' && ref.stand) return { error: 'a picture has stand or ohneStand, not both' };
      if (!ref.stand) ref.ohneStand = o;
    } else if (mitStand === 'strikt') return o;
  }
  return ref;
}

/** Validate one ref; returns the normalized ref or an error. */
export function normalizeRef(raw: unknown, mitStand: false | 'strikt' | 'lesen' = false): BoardRef | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'ref must be an object' };
  const r = raw as Record<string, unknown>;
  if (r.art === 'datei') {
    if (typeof r.host !== 'string' || !HOST_RE.test(r.host)) return { error: 'ref host is invalid' };
    if (typeof r.pfad !== 'string' || !r.pfad.startsWith('/') || r.pfad.length > MAX_PATH_CHARS) {
      return { error: 'ref pfad must be an absolute path' };
    }
    if (CONTROL_RE.test(r.pfad) || r.pfad.includes('\n')) return { error: 'ref pfad contains control characters' };
    if (r.kopie === undefined) {
      const ref: Extract<BoardRef, { art: 'datei' }> = { art: 'datei', host: r.host, pfad: r.pfad };
      return mitStand ? bildStandAnRef(ref, r, mitStand) : ref;
    }
    const k = r.kopie as Record<string, unknown> | null;
    if (
      !k ||
      typeof k !== 'object' ||
      typeof k.id !== 'string' ||
      !UUID_RE.test(k.id) ||
      typeof k.mime !== 'string' ||
      !KOPIE_MIME.has(k.mime) ||
      !Number.isInteger(k.size) ||
      (k.size as number) <= 0 ||
      (k.size as number) > MAX_ANHANG_BYTES
    ) {
      return { error: 'ref kopie is invalid' };
    }
    const ref: Extract<BoardRef, { art: 'datei' }> = {
      art: 'datei',
      host: r.host,
      pfad: r.pfad,
      kopie: { id: k.id, mime: k.mime, size: k.size as number },
    };
    return mitStand ? bildStandAnRef(ref, r, mitStand) : ref;
  }
  if (r.art === 'commit') {
    if (typeof r.sha !== 'string' || !SHA_RE.test(r.sha)) return { error: 'ref sha must be 4-40 hex characters' };
    if (r.repo !== undefined && (typeof r.repo !== 'string' || !REPO_RE.test(r.repo))) {
      return { error: 'ref repo is invalid' };
    }
    return r.repo
      ? { art: 'commit', sha: r.sha.toLowerCase(), repo: r.repo }
      : { art: 'commit', sha: r.sha.toLowerCase() };
  }
  return { error: 'ref art must be datei or commit' };
}

/** Parse one stored line; null when it is not a valid entry. */
/** A draft's fields from untrusted input, or why not. */
export function normalizePlan(raw: unknown): BoardPlan | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'plan must be an object' };
  const r = raw as Record<string, unknown>;
  const plan: BoardPlan = {};
  if (r.abt !== undefined && r.abt !== '') {
    if (typeof r.abt !== 'string' || !ABT_RE.test(r.abt)) return { error: 'abt must be a short lowercase word' };
    plan.abt = r.abt;
  }
  if (r.projekt !== undefined && r.projekt !== '') {
    if (typeof r.projekt !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(r.projekt))
      return { error: 'projekt must be a project key' };
    plan.projekt = r.projekt;
  }
  if (r.anhaenge !== undefined) {
    if (!Array.isArray(r.anhaenge) || r.anhaenge.length > MAX_ANHAENGE)
      return { error: `at most ${MAX_ANHAENGE} attachments` };
    const list: BoardAnhang[] = [];
    for (const a of r.anhaenge as Record<string, unknown>[]) {
      if (!a || typeof a !== 'object') return { error: 'bad attachment' };
      if (typeof a.id !== 'string' || !UUID_RE.test(a.id)) return { error: 'attachment id must be a uuid' };
      if (typeof a.mime !== 'string' || !ALLOWED_MIME.has(a.mime)) return { error: 'attachment type not allowed' };
      if (typeof a.size !== 'number' || !(a.size >= 0) || a.size > MAX_ANHANG_BYTES)
        return { error: 'bad attachment size' };
      const name = typeof a.name === 'string' ? a.name.replace(CONTROL_RE_G, '').trim().slice(0, MAX_TITLE_CHARS) : '';
      const item: BoardAnhang = { id: a.id, name: name || 'Anhang', mime: a.mime, size: a.size };
      if (a.quelle === 'browser-ui' || a.quelle === 'api') item.quelle = a.quelle;
      list.push(item);
    }
    plan.anhaenge = list;
  }
  if (r.verbunden !== undefined) {
    if (!Array.isArray(r.verbunden) || r.verbunden.length > MAX_REFS) return { error: `at most ${MAX_REFS} links` };
    if (!r.verbunden.every((v) => typeof v === 'string' && UUID_RE.test(v)))
      return { error: 'links must be board uuids' };
    plan.verbunden = [...new Set(r.verbunden as string[])];
  }
  return plan;
}

export function parseEntryLine(line: string, task: string): BoardEntry | null {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const e = o as Partial<BoardEntry>;
  if (e.v !== 1 || typeof e.id !== 'string' || typeof e.ts !== 'string' || e.task !== task) return null;
  if (typeof e.station !== 'string' || !STATIONS.has(e.station)) return null;
  if (typeof e.text !== 'string' || !Array.isArray(e.refs)) return null;
  if (Number.isNaN(Date.parse(e.ts))) return null;
  const refs: BoardRef[] = [];
  for (const r of e.refs) {
    const n = normalizeRef(r, 'lesen');
    if ('error' in n) return null;
    refs.push(n);
  }
  let autor: BoardAuthor | null = null;
  if (
    e.autor &&
    typeof e.autor === 'object' &&
    typeof e.autor.session === 'string' &&
    typeof e.autor.name === 'string'
  ) {
    autor = { session: e.autor.session, name: e.autor.name };
    if (typeof e.autor.host === 'string') autor.host = e.autor.host;
  }
  const entry: BoardEntry = { v: 1, id: e.id, ts: e.ts, task, station: e.station, text: e.text, refs, autor };
  if (typeof e.ort === 'string') entry.ort = e.ort;
  if (typeof e.titel === 'string') entry.titel = e.titel;
  if (fremdOk(e.fremd)) entry.fremd = e.fremd;
  if (typeof e.joe === 'string' && e.joe.length <= MAX_JOE_SATZ_CHARS) entry.joe = e.joe;
  // The override mark belongs to a sentence: without one (dropped or never there) it goes too.
  if (entry.joe && Array.isArray(e.joeUebersteuert)) {
    const w = e.joeUebersteuert
      .filter((x): x is string => typeof x === 'string')
      .slice(0, 8)
      .map((x) => x.slice(0, 80));
    if (w.length) entry.joeUebersteuert = w;
  }
  if (e.klick && typeof e.klick === 'object' && (e.klick.quelle === 'browser-ui' || e.klick.quelle === 'api')) {
    entry.klick = { quelle: e.klick.quelle };
    if (e.klick.weg === 'domain' || e.klick.weg === 'lokal') entry.klick.weg = e.klick.weg;
    if (typeof e.klick.ua === 'string') entry.klick.ua = e.klick.ua;
    if (typeof e.klick.ip === 'string') entry.klick.ip = e.klick.ip;
  }
  if (e.nachpruefung && typeof e.nachpruefung === 'object' && e.nachpruefung.grund === 'stand-fehlt')
    entry.nachpruefung = { grund: 'stand-fehlt' };
  if (typeof e.beleg === 'string') entry.beleg = e.beleg;
  if (e.anfrage !== undefined) {
    const a = normalizeAnfrage(e.anfrage, false);
    if (!('error' in a)) entry.anfrage = a;
  }
  if (typeof e.anfrageId === 'string' && UUID_RE.test(e.anfrageId)) entry.anfrageId = e.anfrageId;
  if (e.entscheidung !== undefined) {
    const x = normalizeEntscheidung(e.entscheidung);
    if (!('error' in x)) entry.entscheidung = x;
  }
  if (e.wahl !== undefined) {
    const x = normalizeWahl(e.wahl);
    if (!('error' in x)) entry.wahl = x;
  }
  if (typeof e.aendert === 'string' && UUID_RE.test(e.aendert) && entry.station === 'entschieden')
    entry.aendert = e.aendert;
  if (e.urteil !== undefined) {
    const x = normalizeUrteil(e.urteil);
    if (!('error' in x)) entry.urteil = x;
  }
  if (e.meilenstein !== undefined) {
    const x = normalizeMeilenstein(e.meilenstein);
    if (!('error' in x)) entry.meilenstein = x;
  }
  if (typeof e.tw === 'string' && UUID_RE.test(e.tw)) entry.tw = e.tw;
  if (e.an && typeof e.an === 'object' && typeof e.an.session === 'string' && typeof e.an.name === 'string') {
    entry.an = { session: e.an.session, name: e.an.name };
  }
  if (e.plan && typeof e.plan === 'object') {
    const p = normalizePlan(e.plan);
    if (!('error' in p)) entry.plan = p;
  }
  if (typeof e.ref === 'string' && UUID_RE.test(e.ref)) entry.ref = e.ref;
  if (uuidList(e.kids)) entry.kids = [...e.kids];
  if (typeof e.post === 'string' && UUID_RE.test(e.post)) entry.post = e.post;
  if (e.erneut === true) entry.erneut = true;
  if (e.leise === true && entry.station === 'notiz') entry.leise = true;
  if (
    e.wechsel &&
    typeof e.wechsel === 'object' &&
    typeof e.wechsel.von === 'string' &&
    typeof e.wechsel.nach === 'string' &&
    PROJEKT_DIR_RE.test(e.wechsel.von) &&
    PROJEKT_DIR_RE.test(e.wechsel.nach)
  ) {
    entry.wechsel = { von: e.wechsel.von, nach: e.wechsel.nach };
  }
  if (entry.station === 'projekt' && !entry.wechsel) return null;
  if (entry.station === 'nachbessern' && (GRUND_QUELLEN as readonly unknown[]).includes(e.grundQuelle))
    entry.grundQuelle = e.grundQuelle as GrundQuelle;
  // A progress line without one filled field (written by hand into the file) is ignored on reading.
  if (entry.station === STAND_STATION) {
    const n = normalizeStand((e as Record<string, unknown>).stand);
    if ('error' in n) return null;
    entry.stand = n;
  }
  if (entry.station === HELFER_STATION) {
    const h = (e as Record<string, unknown>).helfer as Record<string, unknown> | undefined;
    const ok = !!h && (h.art === 'add' || h.art === 'weg') && typeof h.name === 'string' && helferNameOk(h.name);
    if (!ok) return null;
    entry.helfer = { art: h.art as 'add' | 'weg', name: (h.name as string).trim() };
  }
  if (entry.station === SLOT_STATION) {
    const z = normalizeSlotZeile((e as Record<string, unknown>).slot, true);
    if ('error' in z) return null;
    entry.slot = z;
  }
  if (KARTE_STATION_SET.has(entry.station)) {
    const f = entry.station as KarteStation;
    const raw = (e as Record<string, unknown>)[f];
    const n =
      f === 'karte'
        ? normalizeKopf(raw)
        : f === 'status'
          ? normalizeStatus(raw)
          : f === 'zustaendig'
            ? normalizeZustaendig(raw)
            : f === 'bearbeitet'
              ? normalizeBearbeitet(raw)
              : f === 'geloescht'
                ? normalizeGeloescht(raw)
                : normalizeDelta(raw, f);
    if ('error' in n) return null;
    (entry as unknown as Record<string, unknown>)[f] = n;
  }
  return entry;
}

export interface AppendInput {
  /** D5': set by the route from the resolved session only. */
  fremd?: string;
  task: string;
  station: BoardStation;
  text: string;
  refs?: unknown[];
  autor: BoardAuthor | null;
  ort?: string;
  titel?: string;
  joe?: string;
  joeUebersteuert?: string[];
  klick?: BoardClickOrigin;
  nachpruefung?: { grund: 'stand-fehlt' };
  beleg?: string;
  anfrage?: unknown;
  anfrageId?: string;
  entscheidung?: unknown;
  wahl?: unknown;
  /** entschieden only: the answer line this one replaces (same decision, same card). */
  aendert?: string;
  urteil?: unknown;
  meilenstein?: unknown;
  plan?: unknown;
  an?: { session: string; name: string };
  tw?: string;
  ref?: string;
  kids?: string[];
  post?: string;
  erneut?: boolean;
  leise?: boolean;
  /** The project folder for a card's FIRST write (ignored once the card has a folder). */
  projekt?: string;
  /** stand only: the progress line's fields (F1). */
  stand?: unknown;
  /** helfer only: `{ art: 'add' | 'weg', name }` (S1). */
  helfer?: unknown;
  /** slot only: one slot line (S2). */
  slot?: unknown;
  /** nachbessern only: whose words the reason is. */
  grundQuelle?: GrundQuelle;
  /** The card's own state (board-karte.ts); each only with its station. */
  karte?: unknown;
  status?: unknown;
  zustaendig?: unknown;
  braucht?: unknown;
  tags?: unknown;
  bearbeitet?: unknown;
  geloescht?: unknown;
}

/** Stations only Joe writes (in the board): a card carrying one is never deleted. */
const JOE_STATIONS = new Set(['plan', 'joetitel', 'zuweisung', 'urteil', 'entschieden', 'abnahme', 'nachbessern']);

/**
 * Whether Joe left his word on a card: any board click (no author, a click), a station only he
 * writes (draft, title, assignment, verdict, answer, approval, rework) or a comment of his (no
 * author). Such a card is never deleted (Review W2): his word would vanish from every list.
 */
export function joeHatGeantwortet(entries: readonly BoardEntry[]): string | null {
  for (const e of entries) {
    if (JOE_STATIONS.has(e.station)) return `Joe's ${e.station}`;
    if (e.autor === null && e.klick) return `Joe's click (${e.station})`;
    if (e.autor === null && COMMENT_STATION_SET.has(e.station) && e.station !== 'notiz') return `Joe's ${e.station}`;
  }
  return null;
}

export class BoardInputError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'full' = 'invalid'
  ) {
    super(message);
  }
}

interface CacheSlot {
  size: number;
  mtimeMs: number;
  entries: BoardEntry[];
}

export class BoardStore {
  private readonly cache = new Map<string, CacheSlot>();
  private readonly now: () => Date;
  /** task → project folder; built on first use from the folders, kept current by every write. */
  private index: Map<string, string> | null = null;
  /**
   * Where a card goes on its first write when the caller names no project: the service sets it
   * from the card's Taskwarrior/plan project. Without it (or when it answers null): `_ohne`.
   */
  projektFor: ((task: string) => string | null) | null = null;

  constructor(
    private readonly root: string = dataPath('board'),
    options: { now?: () => Date } = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  /** The folder of the board's data (the other stores of the board keep their files beside it). */
  get rootDir(): string {
    return this.root;
  }

  private checkTask(task: string): void {
    if (!UUID_RE.test(task)) throw new BoardInputError('task must be a full lowercase task uuid');
  }

  /**
   * Scan every project folder once. A card found in a folder its own last `projekt` entry moved
   * it away from was caught by a crash mid-move: the move is finished here.
   */
  private idx(): Map<string, string> {
    if (this.index) return this.index;
    const map = new Map<string, string>();
    const protocolIn = new Map<string, string>();
    let projekte: string[] = [];
    try {
      projekte = readdirSync(projekteRoot(this.root)).filter((n) => PROJEKT_DIR_RE.test(n));
    } catch {
      /* no board data yet */
    }
    projekte.sort();
    for (const p of projekte) {
      for (const sub of ['karten', 'dateien'] as const) {
        let names: string[] = [];
        try {
          names = readdirSync(join(projektDir(this.root, p), sub));
        } catch {
          continue;
        }
        for (const n of names) {
          const task = sub === 'karten' ? (n.endsWith('.jsonl') ? n.slice(0, -'.jsonl'.length) : '') : n;
          if (!UUID_RE.test(task)) continue;
          // A protocol file decides over a stray copies folder.
          if (sub === 'karten') {
            const other = protocolIn.get(task);
            // One card in two project folders: never pick one silently (a second writer, the import, made it).
            if (other)
              throw new Error(
                `[board] card ${task} has a protocol in two project folders (${other} and ${p}): stop and fix by hand`
              );
            protocolIn.set(task, p);
          }
          if (sub === 'karten' || !map.has(task)) map.set(task, p);
        }
      }
    }
    this.index = map;
    this.warnOldLayout();
    for (const [task, p] of [...map]) {
      if (!existsSync(this.kartenFile(p, task))) continue;
      const last = [...this.read(task)].reverse().find((e) => e.station === 'projekt');
      if (last?.wechsel && last.wechsel.nach !== p && last.wechsel.von === p)
        this.finishMove(task, p, last.wechsel.nach);
    }
    return map;
  }

  /**
   * Protocols still in the old flat layout (board/<task>.jsonl) are not read: the move script
   * runs before the server starts with this code. Say so loudly instead of showing empty cards.
   */
  private warnOldLayout(): void {
    let old = 0;
    try {
      old = readdirSync(this.root).filter((n) => n.endsWith('.jsonl') && UUID_RE.test(n.slice(0, -6))).length;
    } catch {
      return;
    }
    if (old) {
      console.warn(
        `[board] ${old} card protocol(s) in the old layout under ${this.root} are NOT read; run the board move script (projekte/<projekt>/karten/)`
      );
    }
  }

  private kartenFile(projekt: string, task: string): string {
    return join(kartenDir(this.root, projekt), `${task}.jsonl`);
  }

  /** The project folder a card lives in, or null when it has none yet. */
  projektOf(task: string): string | null {
    this.checkTask(task);
    return this.idx().get(task) ?? null;
  }

  /** The folder a card has, or the one its first write will create. */
  private placeOf(task: string, wanted?: string): string {
    const have = this.idx().get(task);
    if (have) return have;
    if (wanted !== undefined) {
      validProjekt(wanted);
      return wanted;
    }
    const p = this.projektFor?.(task) ?? null;
    return p && PROJEKT_DIR_RE.test(p) ? p : OHNE;
  }

  private fileOf(task: string): string | null {
    this.checkTask(task);
    const p = this.idx().get(task);
    return p ? this.kartenFile(p, task) : null;
  }

  /**
   * Where a card's attachment or copy lives. Both parts must be full uuids, so the path can only
   * ever be <projekt>/dateien/<uuid>/<uuid> (no `..`, no separators from input). A card without a
   * folder yet gets the one its first write would create, and keeps it.
   */
  anhangPath(task: string, id: string): string {
    if (!UUID_RE.test(task) || !UUID_RE.test(id)) throw new BoardInputError('attachment path needs two uuids');
    const p = this.placeOf(task);
    if (!this.idx().has(task)) this.idx().set(task, p);
    return join(dateienDir(this.root, p), task, id);
  }

  /** Bytes the card keeps in its dateien/<task>/ (plan attachments and copies). */
  filesBytes(task: string): number {
    this.checkTask(task);
    const p = this.idx().get(task);
    if (!p) return 0;
    const dir = join(dateienDir(this.root, p), task);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return 0;
    }
    let sum = 0;
    for (const n of names) {
      try {
        sum += statSync(join(dir, n)).size;
      } catch {
        /* removed meanwhile */
      }
    }
    return sum;
  }

  /** Every task uuid that has a protocol file, across all projects. */
  tasks(): string[] {
    return [...this.idx()]
      .filter(([task, p]) => existsSync(this.kartenFile(p, task)))
      .map(([task]) => task)
      .sort();
  }

  /** The tasks whose protocol lives in one project folder. */
  tasksIn(projekt: string): string[] {
    validProjekt(projekt);
    return this.tasks().filter((t) => this.idx().get(t) === projekt);
  }

  /**
   * Move a card to another project folder (`board projekt <task> <neu>`): first the protocol
   * records the move (so a crash after it is finished on the next start), then the copies, then
   * the protocol itself. Same folder: nothing happens, null.
   */
  moveTo(task: string, nach: string, autor: BoardAuthor | null): { entry: BoardEntry; nr: number } | null {
    this.checkTask(task);
    validProjekt(nach);
    const von = this.idx().get(task);
    if (!von || !existsSync(this.kartenFile(von, task))) throw new BoardInputError('card has no protocol yet');
    if (von === nach) return null;
    if (existsSync(this.kartenFile(nach, task))) throw new BoardInputError(`card exists in ${nach} already`);
    const r = this.append({
      task,
      station: 'projekt',
      text: `Projekt gewechselt: ${von} → ${nach}`,
      autor,
      wechsel: { von, nach },
    });
    this.finishMove(task, von, nach);
    return r;
  }

  private finishMove(task: string, von: string, nach: string): void {
    const fromFiles = join(dateienDir(this.root, von), task);
    const toFiles = join(dateienDir(this.root, nach), task);
    if (existsSync(fromFiles) && !existsSync(toFiles)) {
      mkdirSync(dateienDir(this.root, nach), { recursive: true, mode: 0o700 });
      renameSync(fromFiles, toFiles);
    } else if (existsSync(fromFiles)) {
      // The target has a copies folder already (a stray one, or a crash after a first move): move
      // over what it lacks. A name both have stays where it is, never overwritten or deleted.
      const have = new Set(readdirSync(toFiles));
      for (const n of readdirSync(fromFiles)) if (!have.has(n)) renameSync(join(fromFiles, n), join(toFiles, n));
      try {
        rmdirSync(fromFiles); // only succeeds when empty
      } catch {
        /* a name both folders had: left in the old folder */
      }
    }
    const fromFile = this.kartenFile(von, task);
    const toFile = this.kartenFile(nach, task);
    if (existsSync(fromFile) && !existsSync(toFile)) {
      mkdirSync(kartenDir(this.root, nach), { recursive: true, mode: 0o700 });
      renameSync(fromFile, toFile);
    }
    this.idx().set(task, nach);
    this.cache.delete(task);
  }

  /**
   * The rules for a card's own state (board-karte.ts), checked against its current lines:
   * one head; state lines only on a card with a head; an imported finished card takes only
   * annotations; fixed tags stay; joe_ok only by a click; fertig needs the chips (or a reason)
   * unless Joe clicks; braucht never closes a loop. Returns the normalized field, or null for a
   * line of another kind.
   */
  private karteLine(
    input: AppendInput,
    existing: BoardEntry[]
  ): KarteKopf | KarteStatus | KarteZustaendig | KarteDelta | KarteBearbeitet | KarteGeloescht | null {
    const z = deriveKarte(existing);
    if (z?.kopf.nurLesen && !COMMENT_STATION_SET.has(input.station)) {
      throw new BoardInputError('an imported finished card is read only (comments and decisions still go)', 'full');
    }
    // A deleted card takes no progress line (the other lines of a card's own state are refused below, once `z` is known).
    if (input.station === STAND_STATION && z?.geloescht) throw new BoardInputError('card is deleted', 'full');
    if (!KARTE_STATION_SET.has(input.station)) return null;
    const st = input.station as KarteStation;
    if (st === 'karte') {
      if (existing.some((e) => e.station === 'karte')) throw new BoardInputError('card has its head already', 'full');
      const k = normalizeKopf(input.karte);
      if ('error' in k) throw new BoardInputError(k.error);
      return k;
    }
    if (!z)
      throw new BoardInputError(
        'card is still a Taskwarrior card (no board head yet): codeman agent board uebernehmen <task> --abt <abteilung>',
        'full'
      );
    if (z.geloescht) throw new BoardInputError('card is deleted', 'full');
    if (st === 'bearbeitet') {
      const v = normalizeBearbeitet(input.bearbeitet);
      if ('error' in v) throw new BoardInputError(v.error);
      // The old version comes from the card itself, never from the caller.
      v.alt = {};
      if (v.titel !== undefined) v.alt.titel = z.kopf.titel;
      if (v.text !== undefined) v.alt.text = z.text;
      if (v.abt !== undefined) v.alt.abt = z.kopf.abt ?? null;
      return v;
    }
    if (st === 'geloescht') {
      const v = normalizeGeloescht(input.geloescht);
      if ('error' in v) throw new BoardInputError(v.error);
      const joe = joeHatGeantwortet(existing);
      if (joe) throw new BoardInputError(`card carries ${joe}: it stays`, 'full');
      return v;
    }
    if (st === 'status') {
      const v = normalizeStatus(input.status);
      if ('error' in v) throw new BoardInputError(v.error);
      if (v.wert === 'fertig' && input.autor !== null && z.kopf.art === 'task') {
        const missing = fehlendeChips(z.tags);
        if (missing.length && !v.ohneChips)
          throw new BoardInputError(`fertig needs the chips ${missing.join(', ')} (or a reason: ohne chips)`);
      }
      return v;
    }
    if (st === 'zustaendig') {
      const v = normalizeZustaendig(input.zustaendig);
      if ('error' in v) throw new BoardInputError(v.error);
      return v;
    }
    const d = normalizeDelta(st === 'braucht' ? input.braucht : input.tags, st);
    if ('error' in d) throw new BoardInputError(d.error);
    if (st === 'tags') {
      const fixed = d.del.filter((t) => FESTE_TAGS.has(t));
      if (fixed.length) throw new BoardInputError(`tags ${fixed.join(', ')} stay`);
      if (input.autor !== null && [...d.add, ...d.del].some((t) => JOE_TAGS.has(t)))
        throw new BoardInputError('joe_ok is set only by a click in the board');
    } else {
      const needsOf = (t: string) => (UUID_RE.test(t) ? (deriveKarte(this.read(t))?.braucht ?? []) : []);
      if (brauchtZyklus(input.task, d.add, needsOf)) throw new BoardInputError('braucht would close a loop');
    }
    return d;
  }

  /** When a card's protocol last changed (file time, ms), 0 when it has none: a cheap order without reading it. */
  geaendert(task: string): number {
    const file = this.fileOf(task);
    if (!file) return 0;
    try {
      return statSync(file).mtimeMs;
    } catch {
      return 0;
    }
  }

  /** Size and mtime of a card's protocol file as one short text ('' when it has none): a cheap fingerprint without reading the file. */
  dateiStand(task: string): string {
    const file = this.fileOf(task);
    if (!file) return '';
    try {
      const st = statSync(file);
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return '';
    }
  }

  /** The entries of one problem, oldest first (file order). */
  read(task: string): BoardEntry[] {
    const file = this.fileOf(task);
    if (!file) return [];
    let st: { size: number; mtimeMs: number };
    try {
      st = statSync(file);
    } catch {
      this.cache.delete(task);
      return [];
    }
    const slot = this.cache.get(task);
    if (slot && slot.size === st.size && slot.mtimeMs === st.mtimeMs) return slot.entries;
    const entries: BoardEntry[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const e = parseEntryLine(line, task);
      if (e) entries.push(e);
    }
    this.cache.set(task, { size: st.size, mtimeMs: st.mtimeMs, entries });
    return entries;
  }

  /** Validate and append one entry; returns it with its 1-based number in the protocol. */
  append(input: AppendInput & { wechsel?: { von: string; nach: string } }): { entry: BoardEntry; nr: number } {
    return this.write(input);
  }

  /** The Taskwarrior import's append: the same checks as `append`, with the entry's own time `ts` (ISO). */
  appendImport(input: AppendInput, ts: string): { entry: BoardEntry; nr: number } {
    if (Number.isNaN(Date.parse(ts)) || new Date(ts).toISOString() !== ts)
      throw new BoardInputError('ts must be an ISO time');
    return this.write(input, ts);
  }

  private write(
    input: AppendInput & { wechsel?: { von: string; nach: string } },
    tsOverride?: string
  ): { entry: BoardEntry; nr: number } {
    this.checkTask(input.task);
    // A plan names its project; otherwise the caller's, else the service's guess, else _ohne.
    const planProjekt =
      input.station === 'plan' && input.plan && typeof input.plan === 'object'
        ? (input.plan as { projekt?: unknown }).projekt
        : undefined;
    const projekt = this.placeOf(
      input.task,
      input.projekt ?? (typeof planProjekt === 'string' && PROJEKT_DIR_RE.test(planProjekt) ? planProjekt : undefined)
    );
    const file = this.kartenFile(projekt, input.task);
    if (!STATIONS.has(input.station)) throw new BoardInputError(`unknown station: ${String(input.station)}`);
    if (input.stand !== undefined && input.station !== STAND_STATION)
      throw new BoardInputError('stand only with the station stand');
    let stand: StandFelder | undefined;
    if (input.station === STAND_STATION) {
      const n = normalizeStand(input.stand);
      if ('error' in n) throw new BoardInputError(n.error);
      stand = n;
    }
    // The line of a progress entry is its fields in one sentence, whatever the caller sent.
    const text = stand ? standSatz(stand) : input.text;
    const why = textProblem(text, MAX_TEXT_CHARS, 'text');
    if (why) throw new BoardInputError(why);
    const rawRefs = input.refs ?? [];
    if (!Array.isArray(rawRefs) || rawRefs.length > MAX_REFS) throw new BoardInputError(`at most ${MAX_REFS} refs`);
    const refs: BoardRef[] = [];
    for (const r of rawRefs) {
      const n = normalizeRef(r, 'strikt');
      if ('error' in n) throw new BoardInputError(n.error);
      refs.push(n);
    }
    if (input.joe !== undefined) {
      const t = textProblem(input.joe, MAX_JOE_SATZ_CHARS, 'joe');
      if (t) throw new BoardInputError(t);
      if (/[\n\t]/.test(input.joe)) throw new BoardInputError('joe must be one sentence on one line');
    }
    if (input.titel !== undefined) {
      const t = textProblem(input.titel, MAX_TITLE_CHARS, 'titel');
      if (t) throw new BoardInputError(t);
      if (input.titel.includes('\n')) throw new BoardInputError('titel must be one line');
    }
    if (input.ort !== undefined) {
      const o = textProblem(input.ort, 60, 'ort');
      if (o) throw new BoardInputError(o);
    }
    const existing = this.read(input.task);
    // Three pots: flow entries; people's annotations; the server's delivery/seen records, which
    // are bounded by the annotations (one `gesehen`, at most two `zugestellt` each) and must never
    // fail, or a sent post would go unrecorded.
    // Joe's answer to a decision is bounded by the decisions and must never fail either.
    const pot = (st: string) =>
      st === 'zugestellt' || st === 'gesehen' || st === 'entschieden' || st === 'projekt'
        ? 'system'
        : st === STAND_STATION
          ? 'stand'
          : st === HELFER_STATION
            ? 'helfer'
            : st === SLOT_STATION
              ? 'slot'
              : st === 'urteil'
                ? 'urteil'
                : KARTE_STATION_SET.has(st)
                  ? 'karte'
                  : st === 'entscheidung' || st === 'joetitel' || st === 'meilenstein'
                    ? 'ask'
                    : COMMENT_STATION_SET.has(st)
                      ? 'comment'
                      : 'flow';
    const mine = pot(input.station);
    if (mine === 'ask' && existing.filter((e) => pot(e.station) === 'ask').length >= MAX_ASKS_PER_CARD) {
      throw new BoardInputError(`card has ${MAX_ASKS_PER_CARD} decisions and titles already`, 'full');
    }
    if (mine === 'flow' && existing.filter((e) => pot(e.station) === 'flow').length >= MAX_ENTRIES_PER_PROBLEM) {
      throw new BoardInputError(`problem has ${MAX_ENTRIES_PER_PROBLEM} entries already`, 'full');
    }
    if (mine === 'comment' && existing.filter((e) => pot(e.station) === 'comment').length >= MAX_COMMENTS_PER_PROBLEM) {
      throw new BoardInputError(`card has ${MAX_COMMENTS_PER_PROBLEM} annotations already`, 'full');
    }
    // Verdicts: a cap per request (Review W1), so back-and-forth never fills the flow pot.
    if (
      mine === 'urteil' &&
      existing.filter((e) => e.station === 'urteil' && e.ref === input.ref).length >= MAX_URTEILE_PER_ANFRAGE
    ) {
      throw new BoardInputError(`request has ${MAX_URTEILE_PER_ANFRAGE} verdicts already`, 'full');
    }
    if (mine === 'stand' && existing.filter((e) => pot(e.station) === 'stand').length >= MAX_STAND_PER_CARD) {
      throw new BoardInputError(
        `card has ${MAX_STAND_PER_CARD} progress lines already: continue on a new card (board neu) or ask the coordination`,
        'full'
      );
    }
    if (mine === 'helfer' && existing.filter((e) => pot(e.station) === 'helfer').length >= MAX_HELFER_ZEILEN) {
      throw new BoardInputError(`card has ${MAX_HELFER_ZEILEN} helper lines already`, 'full');
    }
    if (mine === 'slot' && existing.filter((e) => pot(e.station) === 'slot').length >= MAX_SLOT_ZEILEN) {
      throw new BoardInputError(
        `the slot history of this card is full (${MAX_SLOT_ZEILEN} lines): put new slots on a follow-up card or ask the coordination`,
        'full'
      );
    }
    if (mine === 'karte' && existing.filter((e) => pot(e.station) === 'karte').length >= MAX_KARTE_LINES) {
      throw new BoardInputError(`card has ${MAX_KARTE_LINES} state lines already`, 'full');
    }
    const karteState = this.karteLine(input, existing);
    const entry: BoardEntry = {
      v: 1,
      id: randomUUID(),
      ts: tsOverride ?? this.now().toISOString(),
      task: input.task,
      station: input.station,
      text,
      refs,
      autor: input.autor,
    };
    if (stand) entry.stand = stand;
    if (input.station === HELFER_STATION) {
      const h = input.helfer as Record<string, unknown> | undefined;
      if (!h || (h.art !== 'add' && h.art !== 'weg') || typeof h.name !== 'string' || !helferNameOk(h.name))
        throw new BoardInputError('helfer: { art: add|weg, name } (a session name, one line, at most 64 characters)');
      entry.helfer = { art: h.art, name: h.name.trim() };
    } else if (input.helfer !== undefined) throw new BoardInputError('helfer only with the station helfer');
    if (input.station === SLOT_STATION) {
      const z = normalizeSlotZeile(input.slot);
      if ('error' in z) throw new BoardInputError(z.error);
      entry.slot = z;
    } else if (input.slot !== undefined) throw new BoardInputError('slot only with the station slot');
    if (input.grundQuelle !== undefined) {
      if (input.station !== 'nachbessern') throw new BoardInputError('grundQuelle only with nachbessern');
      if (!(GRUND_QUELLEN as readonly unknown[]).includes(input.grundQuelle))
        throw new BoardInputError(`grundQuelle: ${GRUND_QUELLEN.join(' or ')}`);
      entry.grundQuelle = input.grundQuelle;
    }
    if (input.ort !== undefined) entry.ort = input.ort;
    if (input.titel !== undefined) entry.titel = input.titel;
    if (input.fremd !== undefined && fremdOk(input.fremd)) entry.fremd = input.fremd;
    if (input.joe !== undefined) entry.joe = input.joe;
    if (entry.joe && input.joeUebersteuert?.length)
      entry.joeUebersteuert = input.joeUebersteuert.slice(0, 8).map((x) => x.slice(0, 80));
    if (input.klick) {
      entry.klick = { quelle: input.klick.quelle };
      if (input.klick.weg === 'domain' || input.klick.weg === 'lokal') entry.klick.weg = input.klick.weg;
      // Header values are untrusted: strip control characters and cap them.
      if (input.klick.ua) entry.klick.ua = input.klick.ua.replace(CONTROL_RE_G, '').slice(0, 300);
      if (input.klick.ip) entry.klick.ip = input.klick.ip.replace(CONTROL_RE_G, '').slice(0, 64);
    }
    if (input.nachpruefung?.grund === 'stand-fehlt') entry.nachpruefung = { grund: 'stand-fehlt' };
    if (input.beleg !== undefined) entry.beleg = input.beleg;
    if (input.an) entry.an = { session: input.an.session, name: input.an.name.slice(0, MAX_TITLE_CHARS) };
    if (input.tw !== undefined) {
      if (!UUID_RE.test(input.tw)) throw new BoardInputError('tw must be a task uuid');
      entry.tw = input.tw;
    }
    if (input.anfrage !== undefined) {
      const a = normalizeAnfrage(input.anfrage);
      if ('error' in a) throw new BoardInputError(a.error);
      entry.anfrage = a;
    }
    if (input.anfrageId !== undefined) {
      if (!UUID_RE.test(input.anfrageId)) throw new BoardInputError('anfrageId must be an entry id');
      entry.anfrageId = input.anfrageId;
    }
    if (input.station === 'anfrage' && !entry.anfrage) throw new BoardInputError('anfrage needs its fields');
    if (input.entscheidung !== undefined) {
      const x = normalizeEntscheidung(input.entscheidung);
      if ('error' in x) throw new BoardInputError(x.error);
      entry.entscheidung = x;
    }
    if (input.wahl !== undefined) {
      const x = normalizeWahl(input.wahl);
      if ('error' in x) throw new BoardInputError(x.error);
      entry.wahl = x;
    }
    if (input.urteil !== undefined) {
      const x = normalizeUrteil(input.urteil);
      if ('error' in x) throw new BoardInputError(x.error);
      entry.urteil = x;
    }
    if (input.meilenstein !== undefined) {
      const x = normalizeMeilenstein(input.meilenstein);
      if ('error' in x) throw new BoardInputError(x.error);
      entry.meilenstein = x;
    }
    if (input.station === 'meilenstein' && !entry.meilenstein)
      throw new BoardInputError('meilenstein needs a milestone or a folgt card');
    if (input.station === 'entscheidung' && !entry.entscheidung)
      throw new BoardInputError('entscheidung needs its options');
    if (input.station === 'entschieden' && (!entry.wahl || !input.ref))
      throw new BoardInputError('entschieden needs the choice and the decision');
    if (input.aendert !== undefined) {
      if (input.station !== 'entschieden') throw new BoardInputError('aendert only with entschieden');
      if (!UUID_RE.test(input.aendert)) throw new BoardInputError('aendert must be an entry id');
      const alt = existing.find((x) => x.id === input.aendert);
      if (!alt || alt.station !== 'entschieden' || alt.ref !== input.ref)
        throw new BoardInputError('aendert must be an answer to the same decision on this card');
      entry.aendert = input.aendert;
    }
    if (input.station === 'zurueckgezogen' && (!input.ref || !input.autor))
      throw new BoardInputError('zurueckgezogen needs the request and a session');
    if (input.station === 'urteil' && (!entry.urteil || !input.ref))
      throw new BoardInputError('urteil needs the verdict and the request');
    if (input.plan !== undefined) {
      const p = normalizePlan(input.plan);
      if ('error' in p) throw new BoardInputError(p.error);
      entry.plan = p;
    }
    if (input.ref !== undefined) {
      if (!UUID_RE.test(input.ref)) throw new BoardInputError('ref must be an entry id');
      entry.ref = input.ref;
    }
    if (input.kids !== undefined) {
      if (!uuidList(input.kids)) throw new BoardInputError(`kids must list 1-${MAX_KIDS} comment ids`);
      entry.kids = [...input.kids];
    }
    if (input.post !== undefined) {
      if (!UUID_RE.test(input.post)) throw new BoardInputError('post must be a message id');
      entry.post = input.post;
    }
    if (input.erneut) entry.erneut = true;
    if (input.leise) {
      if (input.station !== 'notiz') throw new BoardInputError('leise only with notiz');
      entry.leise = true;
    }
    if (input.station === 'projekt') {
      if (!input.wechsel) throw new BoardInputError('projekt needs von and nach');
      entry.wechsel = { von: input.wechsel.von, nach: input.wechsel.nach };
    }
    if (karteState) (entry as unknown as Record<string, unknown>)[input.station] = karteState;
    mkdirSync(kartenDir(this.root, projekt), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'a' });
    this.idx().set(input.task, projekt);
    this.cache.delete(input.task);
    return { entry, nr: existing.length + 1 };
  }
}

/** Sliding-window write limit per key (a session id, or "browser"). */
export class BoardRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max = 30,
    private readonly windowMs = 10 * 60_000,
    private readonly now: () => number = Date.now
  ) {}

  /** Records a hit and returns true, or returns false when the key is over its limit. */
  take(key: string): boolean {
    const t = this.now();
    const list = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(t);
    this.hits.set(key, list);
    return true;
  }
}
