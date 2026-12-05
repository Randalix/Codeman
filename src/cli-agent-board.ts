/**
 * @fileoverview `codeman agent board …` (downstream, Randalix fork): agents fill a problem's
 * stations on the problem board (src/board/, web/routes/board-routes.ts).
 *
 *   codeman agent board ls [--abt X] [--haengt] [--json]
 *   codeman agent board show <task>
 *   codeman agent board ursache|befund|fix|beleg|notiz <task> "<text>" [--datei pfad]… [--commit sha[@repo]]…
 *   codeman agent board annehmen <entwurf> [--task <uuid>] [--abt X] [--text "…"]
 *
 * `annehmen` takes a draft Joe assigned: it creates the Taskwarrior task with THIS agent's own
 * wrapper (argv from $CODEMAN_TW_WRAPPER as a JSON array, or ~/.codeman/board-agent.json
 * {"wrapper": [...]}) — the board server only reads Taskwarrior — and links its uuid to the
 * plan. The add carries annotations.ns = sha1(title|neon.<abt>)[:8] (the wrapper adds no double)
 * and plan = board-<id8>: only a task carrying this plan's mark is linked again. Without a wrapper,
 * `--task <uuid>` links a task created elsewhere.
 *
 * Answers are one line (`ok beleg #4 (3f2a91c0)`): the board never lands in an agent's
 * context whole. There is deliberately NO verb for approving or rework: those are Joe's clicks
 * in the browser, and the server refuses them from a session. `abnahme` only ASKS Joe (what
 * changes for him, one question, a picture); his click answers it.
 *
 * Exit codes: 0 ok · 1 error · 3 unknown problem · 4 refused (input, ambiguous prefix) ·
 * 5 rate limit.
 */

import { MAX_STAND_PER_CARD, SLOT_WAS_BEREICHE, UUID_RE } from './board/board-store.js';
import { ankerText, type KommentarAnker } from './board/board-ms-kommentar.js';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve as resolvePath, sep } from 'node:path';
import type { Command } from 'commander';
import { describeFailure, terminalSafeText, type AgentDeps, type RequestOptions } from './cli-agent.js';
import { GLYPH, palette } from './cli-style.js';
import {
  anfrageProblem,
  jargonIn,
  MAX_ENT_TITEL_CHARS,
  MAX_ENT_WORUM_CHARS,
  MAX_FRAGE_CHARS,
  MAX_JOE_SATZ_CHARS,
} from './board/joe-text.js';
import { bulkPruefen, normalizeEntscheid, type Entscheid } from './board/board-entscheide.js';
import { elternGrund, normRef, PUNKT_ARTEN, PUNKT_KEY_RE, type Beziehung, type Punkt } from './board/board-punkte.js';
import { MAX_MS_FELD_HARD, MS_MEHRZEILIG } from './board/board-ms-info.js';
import { bildStandText, commitZeile, pruefZeit } from './board/board-commit.js';
import { haengtKarte, laeuftGerade } from './board/board-stand.js';
import { ohnePunkt } from './board/board-ohnepunkt.js';
import {
  MAX_COMMIT_REPO,
  MAX_COMMIT_TEXT,
  normalizeOhneStand,
  type AnfrageCommit,
  type BildStand,
  type BoardRef,
} from './board/board-store.js';
import { loeseBildStaende, type BildAngabe, type SidecarIo } from './board/board-bild-stand.js';
import { MAX_KANDIDAT_BILDER } from './board/board-ms-look.js';
import { SPIELSTAND_STATUS, istBildStatus } from './board/board-stand-meldung.js';
import { ereignisStand } from './board/board-anfrage-stand.js';
import type { CommitStand, GitRunner } from './board-git.js';
import { parseKonzeptOptionen, type KonzeptEingabeCli } from './cli-board-konzept.js';

// Literal, not spread from EXIT: cli-agent.ts imports this module, so EXIT is not initialised yet at load time.
export const BOARD_EXIT = { ok: 0, error: 1, unknown: 3, refused: 4, rateLimited: 5 } as const;

const WRITE_VERBS = ['ursache', 'befund', 'fix', 'beleg', 'notiz'] as const;
type WriteVerb = (typeof WRITE_VERBS)[number];

type Run = (json: boolean, verb: (deps: AgentDeps) => Promise<number>) => Promise<void>;

/** S2: a slot as the server delivers it (the server resolved the flags with its own clock). */
export interface SlotRow {
  slot: string;
  von: string;
  bis: string;
  wer: string;
  was: string;
  ort: string;
  sha?: string;
  status: string;
  zeile: string;
  ueberzogen: boolean;
  ueberfaellig: boolean;
}

/** One line of a slot for `board show` and `board slot`: id, the line, the status, and what the server flagged. */
export function slotLine(sl: SlotRow): string {
  const marke = sl.ueberzogen ? ' – überzogen' : sl.ueberfaellig ? ' – überfällig' : '';
  return `  slot ${sl.slot.slice(0, 8)} ${sl.zeile} [${sl.status}]${sl.sha ? ` ${sl.sha.slice(0, 8)}` : ''}${marke}`;
}

interface CardRow {
  task: string;
  title: string;
  abt: string | null;
  projekt?: string;
  category: 'plan' | 'wait' | 'run' | 'stuck' | 'ok';
  dots: string[];
  owner: { name: string; session: { id: string; status: string } | null } | null;
  lastActivity: string | null;
  joeOk: boolean;
  titelJoe?: { text: string; autor: string } | null;
  entscheidungenOffen?: number;
  /** The card's own state when the board owns it: its status (what `aktiv` and the chip hang on). */
  karte?: { status: string } | null;
  standAnzeige?: StandAnzeigeRow;
  /** C-1: the working light (absent on an older server: the raw category is shown then). */
  ampel?: { wert: string; text: string };
  /** The card's newest `meilenstein` entry (the map's assignment may name another). */
  meilensteinEintrag?: { key: string } | null;
  /** S1: who wrote the newest entry (no Joe, no server) and when. */
  letzterEintragVon?: { session: string; ts: string } | null;
  /** A draft of a plan (no Taskwarrior head either, but not an old card). */
  plan?: unknown;
  /** S1: the names that may help write the card's progress line, and the running sessions they mean. */
  helfer?: string[];
  helferSessions?: string[];
  /** S2: the one slot a list shows for the card (absent on an older server). */
  slot?: SlotRow | null;
  ruhend?: boolean;
}

/** What the server's `standAnzeige` gives (board-stand.ts); the list carries `zeile` only. */
interface StandAnzeigeRow {
  /** S1: how many progress lines the card has. */
  anzahl?: number;
  stand: Partial<Record<'fertig' | 'laeuft' | 'naechstes' | 'wartet', string>> | null;
  notiz: string | null;
  quelle: 'stand' | 'notiz' | null;
  ts: string | null;
  von: string | null;
  alterStufe: 'neutral' | 'orange' | 'rot' | 'kein' | null;
  hinweis: 'angehalten' | 'wartet' | null;
  zeile: string | null;
}

const STAND_ETIKETT: Record<'fertig' | 'laeuft' | 'naechstes' | 'wartet', string> = {
  fertig: 'Fertig',
  laeuft: 'Läuft',
  naechstes: 'Als Nächstes',
  wartet: 'Wartet auf',
};

/** The progress of a card in a few plain lines (the first one says status, age and author). */
function standLines(c: CardRow, now: number): string[] {
  const a = c.standAnzeige;
  const status = c.karte?.status ? `Status ${c.karte.status}` : 'ohne Kartenkopf';
  // An answer without the field (an older server): nothing to say.
  if (!a) return [];
  const alter = a.ts ? `vor ${ageOf(a.ts, now)}${a.von ? `, von ${a.von}` : ''}` : '';
  const chip =
    a.alterStufe === 'kein' ? ' · kein Stand' : a.alterStufe === 'orange' || a.alterStufe === 'rot' ? ' · alt' : '';
  const hinweis = a.hinweis ? ` · ${a.hinweis}` : '';
  if (a.quelle === 'stand' && a.stand) {
    const felder = (['fertig', 'laeuft', 'naechstes', 'wartet'] as const).filter((k) => a.stand?.[k]);
    return [
      `  stand    ${status} · ${alter}${chip}${hinweis}`,
      ...felder.map((k) => `           ${STAND_ETIKETT[k]}: ${a.stand?.[k]}`),
    ];
  }
  if (a.quelle === 'notiz')
    return [`  stand    ${status} · aus Notiz (alt) · ${alter}${chip}${hinweis}`, `           ${a.notiz ?? ''}`];
  return [`  stand    ${status} · noch kein Stand geschrieben${hinweis}`];
}

interface FlowNodeRow {
  station: string;
  title: string;
  empty?: boolean;
  state?: string;
  warn?: string;
  ts?: string;
  /** A rework: whose words the reason is (absent on an older server = `joe`). */
  grundQuelle?: 'joe' | 'pruefpunkte';
  /** D5': written by a session that is not the card's owner ("QA", "Koordination", a department). */
  fremd?: string;
  autor?: { name: string } | null;
  via?: string;
  refs?: { art: string; pfad?: string; kopie?: unknown }[];
  id?: string;
  pruefpunkte?: {
    id: string;
    text: string;
    urteil?: { wert: string; text?: string; quelle?: string; weg?: string };
  }[];
  anfrage?: unknown;
  ersetzt?: boolean;
  zurueckgezogen?: { grund: string; von: string | null; ts: string };
  anfrageId?: string;
}

/**
 * Every version of the approval request, oldest first (notizen-w1 1, Welt): its full id (what
 * `board zurueckziehen` takes) and what became of it: offen, ersetzt, zurückgezogen, abgenommen, nachbessern.
 */
/** C2: the commit of a request in one line (`kein Code-Stand: <Grund>` or `Stand unklar` when it has none); the time is the date of the check. */
const commitText = (c: AnfrageCommit | undefined, ohneStand?: { grund: string }): string =>
  commitZeile(c, c ? pruefZeit(c.geprueftAm) : '', ohneStand);

function anfrageLines(nodes: FlowNodeRow[]): { stand: string; zeile: string }[] {
  const reqs = nodes.filter((n) => n.station === 'abnahme' && n.anfrage && n.id);
  return reqs.map((n, i) => {
    const antwort = nodes.find((x) => x.anfrageId === n.id);
    const stand = n.zurueckgezogen
      ? `zurückgezogen${n.zurueckgezogen.von ? ` von ${n.zurueckgezogen.von}` : ''}: ${n.zurueckgezogen.grund}`
      : n.ersetzt
        ? 'ersetzt'
        : antwort
          ? antwort.state === 'ok'
            ? 'abgenommen'
            : 'nachbessern'
          : n.state === 'wait'
            ? 'offen'
            : 'beantwortet';
    return {
      stand,
      zeile: `  F${i + 1} ${n.id} ${stand}${n.ts ? ` · ${n.ts.slice(0, 16).replace('T', ' ')}` : ''} · ${n.title} · ${commitText((n.anfrage as { commit?: AnfrageCommit } | undefined)?.commit, (n.anfrage as { ohneStand?: { grund: string } } | undefined)?.ohneStand)}`,
    };
  });
}

/** The check points of the newest request that has any: one line each, with Joe's last verdict and its origin. */
function pruefLines(nodes: FlowNodeRow[]): string[] {
  const n = [...nodes].reverse().find((x) => x.pruefpunkte?.length);
  if (!n?.pruefpunkte) return [];
  return n.pruefpunkte.map((p) => {
    const u = p.urteil;
    const wer = u ? (u.quelle === 'browser-ui' ? 'Joe' : 'nicht Joe (API)') + (u.weg ? ` · ${u.weg}` : '') : '';
    return `  ${p.id.toUpperCase().padEnd(8)} ${(u?.wert ?? 'offen').padEnd(11)} ${p.text}${u?.text ? ` – ${u.text}` : ''}${wer ? `  (${wer})` : ''}`;
  });
}

const CATEGORY_WORD: Record<CardRow['category'], string> = {
  plan: 'plan',
  wait: 'wartet-auf-joe',
  run: 'in-arbeit',
  stuck: 'haengt',
  ok: 'abgenommen',
};

/** The word of a card's state: the working light when the server has it (D4: a parked card is `geparkt`, not `in-arbeit`), else the raw category. */
const AMPEL_WORT: Record<string, string> = {
  wartet_joe: 'wartet-auf-joe',
  abgenommen: 'abgenommen',
  geparkt: 'geparkt',
  fertig: 'fertig',
  wartet: 'wartet',
  in_arbeit: 'in-arbeit',
  geplant: 'geplant',
  haengt: 'haengt',
};
export const zustandWort = (c: Pick<CardRow, 'ampel' | 'category'>): string =>
  (c.ampel && AMPEL_WORT[c.ampel.wert]) || CATEGORY_WORD[c.category];

/** `--haengt`: the one rule of "Läuft gerade" (haengtKarte); without a light (older server) the raw category. */
const istHaengt = (c: CardRow): boolean => (c.ampel ? haengtKarte(c.ampel, c.category) : c.category === 'stuck');

function out(deps: AgentDeps, line: string): void {
  deps.io.out(line);
}

function failWith(deps: AgentDeps, message: string, code: number): number {
  if (deps.json) deps.io.out(JSON.stringify({ success: false, error: message }));
  else deps.io.err(palette.err(`${GLYPH.fail} ${message}`));
  return code;
}

function codeFor(status: number): number {
  if (status === 404) return BOARD_EXIT.unknown;
  if (status === 400 || status === 409 || status === 403) return BOARD_EXIT.refused;
  if (status === 429) return BOARD_EXIT.rateLimited;
  return BOARD_EXIT.error;
}

/** One mark per station: its letter when done, `?` waiting for Joe, `!` rework, `·` empty. */
export function stationMarks(dots: string[]): string {
  const letters = ['P', 'U', 'B', 'F', 'E', 'A'];
  return dots.map((d, i) => (d === 'wait' ? '?' : d === 'bad' ? '!' : d ? letters[i] : '·')).join('');
}

/** The clock of this call (tests inject their own). */
const jetzt = (deps: AgentDeps): number => (deps.now ?? Date.now)();

function ageOf(iso: string | null, now: number): string {
  if (!iso) return '-';
  const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3600_000));
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** The running or stuck cards of `cards` that hang at no point: the project maps and relations come from the existing GETs. */
async function ohnePunktAus(deps: AgentDeps, cards: CardRow[]): Promise<CardRow[] | { error: string; code: number }> {
  const lauf = cards.filter((c) =>
    c.ampel ? laeuftGerade(c.ampel, c.category) : c.category === 'run' || c.category === 'stuck'
  );
  const lose: CardRow[] = [];
  for (const projekt of [...new Set(lauf.map((c) => c.projekt).filter((x): x is string => !!x))]) {
    const base = `/api/board/projekt/${encodeURIComponent(projekt)}`;
    const [karte, bez] = await Promise.all([
      deps.request(deps.ctx, { method: 'GET', path: `${base}/karte` }),
      deps.request(deps.ctx, { method: 'GET', path: `${base}/beziehungen` }),
    ]);
    if (!karte.json?.success) return { error: describeFailure(karte), code: codeFor(karte.status) };
    if (!bez.json?.success) return { error: describeFailure(bez), code: codeFor(bez.status) };
    const zuordnung = ((karte.json.data as { zuordnung?: Record<string, { meilenstein?: string | null }> }).zuordnung ??
      {}) as Record<string, { meilenstein?: string | null }>;
    const beziehungen = (bez.json.data as { beziehungen?: Beziehung[] }).beziehungen ?? [];
    const meine = lauf.filter((c) => c.projekt === projekt);
    const ohne = ohnePunkt(meine, zuordnung, beziehungen);
    lose.push(...meine.filter((c) => ohne.has(c.task)));
  }
  return lose;
}

/** `ls --ohne-meilenstein`: running or stuck cards that hang at no point, grouped by department, with the owner. Links nothing. */
async function lsOhnePunkt(deps: AgentDeps, cards: CardRow[], tw: unknown): Promise<number> {
  const lose = await ohnePunktAus(deps, cards);
  if (!Array.isArray(lose)) return failWith(deps, lose.error, lose.code);
  const gruppen = new Map<string, CardRow[]>();
  for (const c of lose)
    gruppen.set(c.abt ?? '(ohne Abteilung)', [...(gruppen.get(c.abt ?? '(ohne Abteilung)') ?? []), c]);
  const summary = Object.fromEntries(
    [...gruppen].sort(([a], [b]) => a.localeCompare(b)).map(([a, l]) => [a, l.length])
  );
  if (deps.json) {
    deps.io.out(JSON.stringify({ tw, ohnePunkt: lose, summary }, null, 2));
    return BOARD_EXIT.ok;
  }
  if (!lose.length) {
    out(deps, palette.muted('(keine laufende Karte ohne Punkt)'));
    return BOARD_EXIT.ok;
  }
  const now = jetzt(deps);
  out(deps, `ohne Punkt: ${lose.length} (verknüpfen: codeman agent board meilenstein <task> <punkt>)`);
  for (const [abt, l] of [...gruppen].sort(([a], [b]) => a.localeCompare(b))) {
    out(deps, `${abt} (${l.length})`);
    for (const c of l)
      out(
        deps,
        `  ${c.task.slice(0, 8)}  ${zustandWort(c).padEnd(12)} ${ageOf(c.lastActivity, now).padStart(4)}  ${(c.owner?.name ?? '-').padEnd(14)} ${c.titelJoe?.text ?? c.title}`
      );
  }
  return BOARD_EXIT.ok;
}

/** `show`: for a running or stuck card at no point, the way to link it (nothing is linked here). Null otherwise or when unknown. */
async function ohnePunktZeile(deps: AgentDeps, c: CardRow): Promise<string | null> {
  if (!(c.ampel ? laeuftGerade(c.ampel, c.category) : false) || c.meilensteinEintrag || !c.projekt) return null;
  try {
    const r = await ohnePunktAus(deps, [c]);
    if (Array.isArray(r) && r.length)
      return `  hängt an keinem Punkt – codeman agent board meilenstein ${c.task.slice(0, 8)} <punkt>`;
  } catch {
    /* a failed lookup shows nothing */
  }
  return null;
}

export async function agentBoardLs(
  deps: AgentDeps,
  options: { abt?: string; haengt?: boolean; projekt?: string; ohneMeilenstein?: boolean } = {}
): Promise<number> {
  const res = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const data = res.json.data as { tw: { state: string; error?: string }; cards: CardRow[] };
  let cards = data.cards;
  if (options.projekt) cards = cards.filter((c) => c.projekt === options.projekt);
  if (options.abt) cards = cards.filter((c) => c.abt === options.abt);
  if (options.haengt) cards = cards.filter(istHaengt);
  if (options.ohneMeilenstein) return lsOhnePunkt(deps, cards, data.tw);
  if (deps.json) {
    deps.io.out(JSON.stringify({ tw: data.tw, cards }, null, 2));
    return BOARD_EXIT.ok;
  }
  const now = (deps.now ?? Date.now)();
  if (data.tw.state !== 'ok')
    out(deps, palette.muted(`taskwarrior: ${data.tw.state}${data.tw.error ? ` (${data.tw.error})` : ''}`));
  if (cards.length === 0) {
    out(deps, palette.muted('(keine Tasks oder Pläne)'));
    return BOARD_EXIT.ok;
  }
  for (const c of cards) {
    out(
      deps,
      `${c.task.slice(0, 8)}  ${stationMarks(c.dots)}  ${zustandWort(c).padEnd(14)} ${ageOf(c.lastActivity, now).padStart(4)}  ${(c.owner?.name ?? '-').padEnd(14)} ${c.titelJoe?.text ?? c.title}`
    );
  }
  // S1: cards whose progress lines are used up (the board takes no more): BK and the guard see them here.
  const voll = cards.filter((c) => (c.standAnzeige?.anzahl ?? 0) >= MAX_STAND_PER_CARD);
  if (voll.length)
    out(
      deps,
      palette.warn(
        `Stand voll: ${voll.length} Karte(n) mit ${MAX_STAND_PER_CARD} Zeilen: ${voll.map((c) => c.task.slice(0, 8)).join(', ')}`
      )
    );
  return BOARD_EXIT.ok;
}

interface KommentarRow {
  id: string;
  text: string;
  status: 'offen' | 'gesehen' | 'erledigt';
  autor: { name: string } | null;
  antworten: unknown[];
  bilder?: string[];
  notiz?: true;
}

const kommentarLine = (k: KommentarRow) =>
  `  ${k.id.slice(0, 8)} ${k.status.padEnd(7)} ${k.autor ? k.autor.name : 'Joe'}: ${k.text.replace(/\s+/g, ' ').slice(0, 120)}${k.antworten.length ? ` (${k.antworten.length} Antw.)` : ''}${k.bilder?.length ? ` | Bilder: ${k.bilder.join(', ')}` : ''}`;

interface EntscheidungRow {
  id: string;
  frage: string;
  zurueckgezogen?: unknown;
  antwort: {
    id: string;
    text: string;
    option?: string;
    ts: string;
    frueher?: { text: string; option?: string; ts: string }[];
  } | null;
}

/** An answered decision: the valid answer, and the one before it when Joe changed his mind. */
function entscheidungLine(d: EntscheidungRow): string | null {
  if (!d.antwort || d.zurueckgezogen) return null;
  const flat = (t: string, n: number) => {
    const one = t.replace(/\s+/g, ' ').trim();
    return one.length > n ? `${one.slice(0, n - 1)}…` : one;
  };
  const wahl = (a: { text: string; option?: string }) =>
    a.option ? `${a.option}) ${flat(a.text, 80)}` : `Anderes: ${flat(a.text, 80)}`;
  const vor = d.antwort.frueher?.[d.antwort.frueher.length - 1];
  const geaendert = vor ? ` (geändert, vorher: ${wahl(vor)} · ${vor.ts.slice(0, 16).replace('T', ' ')})` : '';
  return `  entscheid ${d.id.slice(0, 8)} ${flat(d.frage, 50)}: Joe: ${wahl(d.antwort)}${geaendert}`;
}

export async function agentBoardShow(deps: AgentDeps, task: string, options: { kurz?: boolean } = {}): Promise<number> {
  const res = await deps.request(deps.ctx, { method: 'GET', path: `/api/board/${encodeURIComponent(task)}` });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const data = res.json.data as {
    card: CardRow;
    flow: { nodes: FlowNodeRow[]; notes: unknown[] };
    kommentare?: KommentarRow[];
    entscheidungen?: EntscheidungRow[];
    slots?: SlotRow[];
  };
  if (deps.json) {
    deps.io.out(JSON.stringify(data, null, 2));
    return BOARD_EXIT.ok;
  }
  const c = data.card;
  // Imported Taskwarrior notes are history, never open (as in the list, the mailer and the UI).
  const offen = (data.kommentare ?? []).filter((k) => k.status !== 'erledigt' && !k.notiz);
  out(
    deps,
    `${c.task.slice(0, 8)} ${c.titelJoe ? `${c.titelJoe.text} (TW: ${c.title})` : c.title} [${zustandWort(c)}]${c.owner ? ` owner ${c.owner.name}` : ''}`
  );
  const lose = await ohnePunktZeile(deps, c);
  if (lose) out(deps, lose);
  if (c.entscheidungenOffen) out(deps, `  ${c.entscheidungenOffen} Entscheidung(en) warten auf Joe`);
  if (c.helfer?.length) out(deps, `  helfer: ${c.helfer.join(', ')}`);
  for (const sl of data.slots ?? []) out(deps, slotLine(sl));
  // S1: an old Taskwarrior card has no board head: it can be neither edited nor parked until someone adopts it.
  if (c.karte === null && !c.plan)
    out(deps, `  ohne Board-Kopf – codeman agent board uebernehmen ${c.task.slice(0, 8)} --abt <abteilung>`);
  for (const l of standLines(c, jetzt(deps))) out(deps, l);
  if (options.kurz) {
    // Two lines plus the open annotations: what an agent needs after a [Board] post.
    out(deps, `  ${stationMarks(c.dots)}  ${offen.length} Anmerkung(en) offen`);
    for (const l of pruefLines(data.flow.nodes)) out(deps, l);
    for (const a of anfrageLines(data.flow.nodes)) if (a.stand === 'offen') out(deps, a.zeile);
    for (const k of offen.slice(0, 5)) out(deps, kommentarLine(k));
    return BOARD_EXIT.ok;
  }
  // Newest filled node per station, plus open placeholders: 3-6 lines, never the whole protocol.
  for (const st of ['ursache', 'befund', 'fix', 'beleg', 'abnahme']) {
    const nodes = data.flow.nodes.filter((n) => n.station === st);
    const last = [...nodes].reverse().find((n) => !n.empty) ?? nodes[nodes.length - 1];
    if (!last) continue;
    const extra = nodes.filter((n) => !n.empty).length > 1 ? ` (+${nodes.filter((n) => !n.empty).length - 1})` : '';
    const mark = last.empty
      ? 'fehlt'
      : last.state === 'wait'
        ? 'offen'
        : last.state === 'bad'
          ? 'nachbessern'
          : last.state === 'ok'
            ? 'ok'
            : 'da';
    const nurPruef = last.grundQuelle === 'pruefpunkte' ? ' (nur Prüfpunkte, kein eigener Text)' : '';
    out(
      deps,
      `  ${st.padEnd(8)} ${mark.padEnd(11)} ${last.fremd ? `${last.fremd}: ` : ''}${last.title}${nurPruef}${extra}${last.warn ? `  ! ${last.warn}` : ''}`
    );
  }
  // Joe's pictures (a rework click or an answer): the stored copies, readable on this host.
  for (const n of data.flow.nodes) {
    const pfade = (n.refs ?? []).flatMap((r) => (r.art === 'datei' && r.kopie && r.pfad ? [r.pfad] : []));
    if (!n.autor && pfade.length) out(deps, `  bilder   ${n.station}: ${pfade.join(', ')}`);
  }
  const pl = pruefLines(data.flow.nodes);
  if (pl.length) {
    out(deps, '  prüfpunkte (Joes Urteil je Punkt; abnehmen geht erst, wenn alle ok sind):');
    for (const l of pl) out(deps, l);
  }
  for (const d of data.entscheidungen ?? []) {
    const l = entscheidungLine(d);
    if (l) out(deps, l);
  }
  const al = anfrageLines(data.flow.nodes);
  if (al.length) {
    out(deps, '  anfragen (je Fassung, volle Id für codeman agent board zurueckziehen):');
    for (const a of al) out(deps, a.zeile);
  }
  if (data.flow.notes.length) out(deps, `  notizen  ${data.flow.notes.length}`);
  if (offen.length) out(deps, `  anmerk.  ${offen.length} offen (codeman agent board anmerkungen)`);
  return BOARD_EXIT.ok;
}

interface AnmerkungRow {
  kid: string;
  task: string;
  titel: string;
  knoten: string | null;
  text: string;
  wer: string;
  status: string;
  antworten: number;
  an: string | null;
  hinweis: string | null;
}

/** Open annotations addressed to this session (or every one with --alle), one line each. */
export async function agentBoardAnmerkungen(deps: AgentDeps, options: { alle?: boolean } = {}): Promise<number> {
  const res = await deps.request(deps.ctx, {
    method: 'GET',
    path: `/api/board/anmerkungen${options.alle ? '?alle=1' : ''}`,
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const rows = (res.json.data as { anmerkungen: AnmerkungRow[] }).anmerkungen;
  if (deps.json) {
    deps.io.out(JSON.stringify(rows, null, 2));
    return BOARD_EXIT.ok;
  }
  if (!rows.length) {
    out(deps, palette.muted('(keine offenen Anmerkungen)'));
    return BOARD_EXIT.ok;
  }
  for (const r of rows) {
    out(
      deps,
      `${r.kid.slice(0, 8)}  ${r.task.slice(0, 8)}${r.knoten ? ` ${r.knoten}` : ''}  ${r.status.padEnd(7)} ${r.wer}: ${r.text}${r.antworten ? ` (${r.antworten} Antw.)` : ''}${options.alle ? `  → ${r.an ?? r.hinweis ?? '-'}` : ''}`
    );
  }
  out(
    deps,
    palette.muted('antworten: codeman agent board antwort <kid> "…" · erledigt: codeman agent board erledigt <kid>')
  );
  return BOARD_EXIT.ok;
}

/** One `--teil 'L6|knapp|<datei>|<Satz>'` as parsed here; the file becomes a board copy, its id the tile's picture. */
interface TeilEingabe {
  name: string;
  zustand: 'ok' | 'knapp' | 'geht-nicht' | 'offen';
  datei?: string;
  text?: string;
  /** Metres on the level's route (`m=640`), and the end of a stretch (`m=70-200`). */
  m?: number;
  m_bis?: number;
  bildart?: 'schema' | 'spiel';
}

/** `m=640`, `m=70.5`, `m=70-200`: the metres of a picture on the route (one decimal at most, end after start). */
const TEIL_METER_RE = /^m=(\d+(?:\.\d)?)(?:-(\d+(?:\.\d)?))?$/;
const TEIL_BILDART_RE = /^bildart=(schema|spiel)$/;
/** The largest metre the board takes (src/board/board-store.ts MAX_TEIL_METER). */
const TEIL_METER_MAX = 100_000;

/**
 * The optional key fields at the END of a `--teil` value: `bildart=schema|spiel` then `m=…`, in that order,
 * each at most once. Only a LAST field that starts with `m=` or `bildart=` is read as one, so a sentence with
 * a `|` in it stays a sentence; a field that starts that way but is malformed is an error, nothing is written.
 */
function teilSchluessel(
  felder: string[],
  v: string
): { rest: string[]; m?: number; m_bis?: number; bildart?: 'schema' | 'spiel' } | { error: string } {
  const rest = [...felder];
  const out: { m?: number; m_bis?: number; bildart?: 'schema' | 'spiel' } = {};
  const hint = `--teil ${v}: Schlüsselfelder nur am Ende, erst bildart=schema|spiel, dann m=640 oder m=70-200`;
  const istSchluessel = (f: string | undefined) => !!f && /^(m|bildart)=/.test(f);
  if (rest.length > 2 && istSchluessel(rest[rest.length - 1]) && rest[rest.length - 1].startsWith('m=')) {
    const f = rest.pop() as string;
    const mm = TEIL_METER_RE.exec(f);
    if (!mm) return { error: `${hint} (m= so: 640, 70.5 oder 70-200)` };
    const a = Number(mm[1]);
    const b = mm[2] === undefined ? undefined : Number(mm[2]);
    if (a > TEIL_METER_MAX || (b !== undefined && (b > TEIL_METER_MAX || b <= a)))
      return {
        error: `--teil ${v}: m= von 0 bis ${TEIL_METER_MAX}, bei einem Bereich muss das Ende hinter dem Anfang liegen`,
      };
    out.m = a;
    if (b !== undefined) out.m_bis = b;
  }
  if (rest.length > 2 && istSchluessel(rest[rest.length - 1]) && rest[rest.length - 1].startsWith('bildart=')) {
    const f = rest.pop() as string;
    const mb = TEIL_BILDART_RE.exec(f);
    if (!mb) return { error: `${hint} (bildart= schema oder spiel)` };
    out.bildart = mb[1] as 'schema' | 'spiel';
  }
  // A key field left in front of the end (wrong order, twice) is a mistake, not part of the sentence.
  if (rest.length > 2 && istSchluessel(rest[rest.length - 1])) return { error: hint };
  return { rest, ...out };
}

const TEIL_ZUSTAND: Record<string, TeilEingabe['zustand']> = {
  ok: 'ok',
  knapp: 'knapp',
  'geht nicht': 'geht-nicht',
  'geht-nicht': 'geht-nicht',
  gehtnicht: 'geht-nicht',
  offen: 'offen',
};

/** `--teil` values: name|zustand|datei|satz (datei and satz may be empty); up to 12, names unique. */
export function parseTeile(
  raw: string[] | undefined,
  o: { cwd?: string; fileExists?: (p: string) => boolean; host?: string }
): TeilEingabe[] | { error: string } {
  const list = raw ?? [];
  if (list.length > 12) return { error: '--teil: höchstens 12' };
  const exists = o.fileExists ?? existsSync;
  const out: TeilEingabe[] = [];
  for (const v of list) {
    const alle = v.split('|').map((x) => x.trim());
    const sk = teilSchluessel(alle, v);
    if ('error' in sk) return sk;
    const [name = '', zustandRaw = '', datei = '', ...rest] = sk.rest;
    const text = rest.join('|').trim();
    const zustand = TEIL_ZUSTAND[zustandRaw.toLowerCase()];
    if (!name || name.length > 24 || !zustand)
      return { error: `--teil ${v}: so angeben: 'L6|knapp|bild.png|Ein Satz' (Zustand ok, knapp, geht nicht, offen)` };
    if (text.length > 200) return { error: `--teil ${name}: Satz höchstens 200 Zeichen` };
    if (out.some((t) => t.name === name)) return { error: `--teil ${name} doppelt` };
    let abs: string | undefined;
    if (datei) {
      abs = resolvePath(o.cwd ?? process.cwd(), datei);
      if (!exists(abs)) return { error: `--teil ${name}: Datei nicht gefunden (${o.host ?? hostname()}): ${abs}` };
      if (!KOPIE_TYPES[(abs.split('.').pop() ?? '').toLowerCase()])
        return { error: `--teil ${name}: nur Bild oder Video (png, jpg, webp, gif, mp4, webm)` };
    }
    out.push({
      name,
      zustand,
      ...(abs ? { datei: abs } : {}),
      ...(text ? { text } : {}),
      ...(sk.m !== undefined ? { m: sk.m } : {}),
      ...(sk.m_bis !== undefined ? { m_bis: sk.m_bis } : {}),
      ...(sk.bildart ? { bildart: sk.bildart } : {}),
    });
  }
  return out;
}

export interface PruefEingabe {
  text: string;
  /** Absolute paths of the pictures this point is about. */
  dateien: string[];
}

/**
 * `--pruef "worauf Joe achten soll|a.png,b.png"`: 1 to 8 check points, each one line of at most
 * 200 characters; the pictures after `|` (comma-separated) are the ones it is about.
 */
export function parsePruef(
  raw: string[] | undefined,
  o: { cwd?: string; fileExists?: (p: string) => boolean; host?: string }
): PruefEingabe[] | { error: string } {
  const list = raw ?? [];
  if (!list.length)
    return {
      error:
        'abnahme braucht mindestens ein --pruef "worauf Joe achten soll|bild.png" (jedes Bild in mindestens einem Prüfpunkt)',
    };
  if (list.length > 8) return { error: '--pruef: höchstens 8' };
  const exists = o.fileExists ?? existsSync;
  const out: PruefEingabe[] = [];
  for (const v of list) {
    const i = v.indexOf('|');
    const text = (i < 0 ? v : v.slice(0, i)).trim();
    if (!text || text.length > 200 || /[\n\t]/.test(text))
      return { error: `--pruef ${v}: ein Satz, eine Zeile, höchstens 200 Zeichen, z.B. "Sind die Ringe weg?|l6.png"` };
    if (out.some((x) => x.text === text)) return { error: `--pruef doppelt: ${text}` };
    const dateien: string[] = [];
    for (const d of i < 0 ? [] : v.slice(i + 1).split(',')) {
      if (!d.trim()) continue;
      const abs = resolvePath(o.cwd ?? process.cwd(), d.trim());
      if (!exists(abs)) return { error: `--pruef ${text}: Datei nicht gefunden (${o.host ?? hostname()}): ${abs}` };
      if (!KOPIE_TYPES[(abs.split('.').pop() ?? '').toLowerCase()])
        return { error: `--pruef ${text}: nur Bild oder Video (png, jpg, webp, gif, mp4, webm)` };
      if (!dateien.includes(abs)) dateien.push(abs);
    }
    out.push({ text, dateien });
  }
  return out;
}

/** The tiles as sent: each picture is the copy made of its file (a file the board would not keep: no picture). */
function teileBody(teile: TeilEingabe[], refs: Record<string, unknown>[]) {
  return teile.map((t) => {
    const k = t.datei ? (refs.find((r) => r.pfad === t.datei)?.kopie as { id: string } | undefined) : undefined;
    return {
      name: t.name,
      zustand: t.zustand,
      ...(k ? { bild: k.id } : {}),
      ...(t.text ? { text: t.text } : {}),
      ...(t.m !== undefined ? { m: t.m } : {}),
      ...(t.m_bis !== undefined ? { m_bis: t.m_bis } : {}),
      ...(t.bildart ? { bildart: t.bildart } : {}),
    };
  });
}

/** Exit code of a usage error of the Pflicht-Stand verbs (a missing or doubled option, a bad value): 2, as the plan says; an unknown sha stays 4. */
const RC_AUFRUF = 2;

/** What `board abnahme` says when it is given no state: BOTH ways, spelled as the options are. */
export const STAND_PFLICHT_HINWEIS =
  'board abnahme braucht --sha <stand> (git rev-parse --short HEAD in deinem Arbeitsbaum) oder, für etwas ohne Code (Konzeptbilder, Pläne), --ohne-stand "<Grund>"';

/**
 * What `board entscheidung` / `board abnahme` say about a picture that has no state at all: the file named and every way to give one (a
 * sidecar, `--sha`, `--stand`, and for something without code `--ohne-stand` / `--ohne-stand-fuer`). The Abnahme keeps the old sentence in
 * it (STAND_PFLICHT_HINWEIS), so what it always said still stands.
 */
export function standPflichtHinweis(verb: 'entscheidung' | 'abnahme' | 'meilenstein-info', datei: string): string {
  const name = datei.split('/').pop() || datei;
  const wege = `${name}: kein Stand. Ein Sidecar ${name}.stand.json, --stand ${name}=<sha>, --ohne-stand-fuer ${name}="<Grund>" gehen je Bild`;
  if (verb === 'abnahme') return `${STAND_PFLICHT_HINWEIS} (${wege})`;
  if (verb === 'meilenstein-info')
    return `board meilenstein-info braucht für jedes Bild einen Stand: --sha <stand> (git rev-parse --short HEAD in deinem Arbeitsbaum) oder, für Konzeptbilder ohne Code, --ohne-stand "<Grund>" (${wege})`;
  return `board entscheidung braucht für jedes Bild einen Stand: --sha <stand> (git rev-parse --short HEAD in deinem Arbeitsbaum) oder, für etwas ohne Code (Konzeptbilder, Pläne), --ohne-stand "<Grund>" (${wege})`;
}

/**
 * Is the state of a picture still required? The server alone knows (`stand_pflicht` of board.json): `GET /api/board/stand-pflicht`, asked once and
 * only when a picture has no state. Anything but a clear `an: false` (an old server, an error, a strange answer) is "required".
 */
function standPflichtFrage(deps: AgentDeps): () => Promise<boolean> {
  return async () => {
    try {
      const res = await deps.request(deps.ctx, { method: 'GET', path: '/api/board/stand-pflicht' });
      const an = (res.json?.success ? (res.json.data as { an?: unknown } | undefined)?.an : undefined) as unknown;
      return an !== false;
    } catch {
      return true;
    }
  };
}

/** The line on stderr when a picture goes on without a state because the switch is off. */
const STAND_PFLICHT_AUS_ZEILE = 'Stand-Pflicht ist aus (board.json)';

/** K29: a picture whose copy the board could not store has no stored state either; the CLI says so with the file and the reason. */
function nichtGespeichertZeile(abs: string, c: unknown): string {
  const name = abs.split('/').pop() || abs;
  const note = c && typeof c === 'object' && 'note' in c ? String((c as { note: string }).note) : 'unbekannter Grund';
  const grund = note.replace(/^[^:]*: /, '').replace(/, nur Verweis gespeichert$/, '');
  return `${name}: nicht im Board gespeichert (${grund}), sein Stand ist damit nicht gespeichert`;
}

/** The picture refs of a call as the board stores them: the copy, and the picture's own state (or why it has none). */
function bildRef(host: string, abs: string, kopie: unknown, angabe: BildAngabe | undefined): Record<string, unknown> {
  return { art: 'datei', host, pfad: abs, ...(kopie ? { kopie } : {}), ...(angabe ?? {}) };
}

/** The state of the pictures as the board will see it as a whole: for the request's `commit` when all pictures stand at one state. */
function gemeinsamerStand(host: string, angaben: Map<string, BildAngabe>) {
  const refs: BoardRef[] = [...angaben].map(([pfad, a]) => ({ art: 'datei', host, pfad, ...a }) as BoardRef);
  return ereignisStand(refs);
}

export interface BoardAbnahmeOptions {
  task: string;
  aenderung: string;
  frage: string;
  dateien: string[];
  technik?: string;
  trotzdem?: boolean;
  /** `L6|knapp|<datei>|<Satz>`: parts with their own picture and state (up to 12). */
  teile?: string[];
  /** `Text|a.png,b.png`: what Joe checks, 1 to 8; every picture named by one (BK 9131de57). */
  pruef?: string[];
  /** Run every check, write and upload nothing; print the request as Joe would see it (§12). */
  vorschau?: boolean;
  /** Injectable for tests. */
  host?: string;
  fileExists?: (p: string) => boolean;
  fileSize?: (p: string) => number;
  readFile?: (p: string) => Buffer;
  cwd?: string;
  /** The state the request hangs on, Pflicht: `--sha <hex 7-40>` (or its equal `--commit <sha[@repo]>`, C2) OR `--ohne-stand "<Grund>"`. */
  sha?: string;
  ohneStand?: string;
  /** C2: the commit the request hangs on (`sha`, as `fix --commit` takes it, with an optional `@repo`) and the ref for "in dev". */
  commit?: string;
  dev?: string;
  /** Injectable for tests (the agent's own git). */
  git?: GitRunner;
  now?: () => Date;
  /** Stand-Sperren S2a: `--stand <datei>=<sha>` and `--ohne-stand-fuer <datei>="<Grund>"` for ONE picture (repeatable). */
  stand?: string[];
  ohneStandFuer?: string[];
  /** Injectable for tests: where a picture's sidecar is read from. */
  sidecar?: SidecarIo;
}

/**
 * Ask Joe to approve: checked here first (fields, one question, no jargon unless --trotzdem),
 * then the pictures go into the board, then the request. A request without a stored picture is
 * refused; a refused request takes its copies back.
 */
export async function agentBoardAbnahme(deps: AgentDeps, o: BoardAbnahmeOptions): Promise<number> {
  // Pflicht-Stand first: nothing is read, uploaded or sent for a request that names no state (or two).
  if (o.sha !== undefined && o.commit !== undefined)
    return failWith(deps, '--sha and --commit are the same option under two names: give one', RC_AUFRUF);
  const shaOpt = o.sha ?? o.commit;
  if (o.ohneStand !== undefined) {
    if (shaOpt !== undefined)
      return failWith(
        deps,
        '--ohne-stand excludes --sha/--commit: a request has a state or says why it has none',
        RC_AUFRUF
      );
    if (o.dev !== undefined) return failWith(deps, '--dev needs --sha (or --commit)', RC_AUFRUF);
    const g = normalizeOhneStand({ grund: o.ohneStand });
    if ('error' in g) return failWith(deps, `--ohne-stand: ${g.error.replace(/^ohneStand\.grund /, '')}`, RC_AUFRUF);
  }
  // A picture without any state (no sidecar, no --sha / --stand, no --ohne-stand) is refused below, once the pictures are known (Nachtrag 1, 3).
  if (o.sha !== undefined && !/^[0-9a-f]{7,40}$/i.test(o.sha))
    return failWith(deps, `--sha ${o.sha}: 7 to 40 hex characters (git rev-parse --short HEAD)`, RC_AUFRUF);
  const aenderung = o.aenderung.trim();
  const frage = o.frage.trim();
  const technik = o.technik?.trim() || undefined;
  const shape = anfrageProblem(aenderung, frage, technik);
  if (shape) return failWith(deps, shape, BOARD_EXIT.refused);
  const teile = parseTeile(o.teile, o);
  if ('error' in teile) return failWith(deps, teile.error, BOARD_EXIT.refused);
  const pruef = parsePruef(o.pruef, o);
  if ('error' in pruef) return failWith(deps, pruef.error, BOARD_EXIT.refused);
  const words = jargonIn([aenderung, frage, ...teile.map((t) => t.text ?? ''), ...pruef.map((x) => x.text)].join(' '));
  if (words.length && !o.trotzdem) {
    return failWith(
      deps,
      `Fachbegriffe im Text für Joe: ${words.join(', ')}. Sag in Alltagssprache, was sich für ihn ändert; Technik gehört in --technik (bei Fehlalarm: --trotzdem, das Board markiert es)`,
      BOARD_EXIT.refused
    );
  }
  let commit: CommitStand | undefined;
  if (o.dev !== undefined && shaOpt === undefined && !(o.stand ?? []).length)
    return failWith(deps, '--dev needs --sha', RC_AUFRUF);
  const host = o.host ?? hostname();
  const exists = o.fileExists ?? existsSync;
  const files: string[] = [];
  for (const d of o.dateien) {
    const abs = resolvePath(o.cwd ?? process.cwd(), d);
    if (!exists(abs)) return failWith(deps, `--datei not found here (${host}): ${abs}`, BOARD_EXIT.refused);
    if (!KOPIE_TYPES[(abs.split('.').pop() ?? '').toLowerCase()]) {
      return failWith(deps, `--datei ${abs}: nur Bild oder Video (png, jpg, webp, gif, mp4, webm)`, BOARD_EXIT.refused);
    }
    files.push(abs);
  }
  for (const t of teile) if (t.datei && !files.includes(t.datei)) files.push(t.datei);
  for (const x of pruef) for (const d of x.dateien) if (!files.includes(d)) files.push(d);
  if (!files.length) return failWith(deps, 'abnahme braucht --datei <bild|video>', BOARD_EXIT.refused);
  // The state of EACH picture (sidecar, --stand, --sha, --ohne-stand ...), before anything is uploaded or sent (Stand-Sperren S2a).
  const st = await loeseBildStaende({
    dateien: files,
    sha: shaOpt,
    ohneStand: o.ohneStand,
    stand: o.stand,
    ohneStandFuer: o.ohneStandFuer,
    dev: o.dev,
    cwd: o.cwd ?? process.cwd(),
    git: o.git,
    now: o.now,
    sidecar: o.sidecar,
    readFile: o.readFile,
    hinweis: (d) => standPflichtHinweis('abnahme', d),
    pflicht: standPflichtFrage(deps),
  });
  if ('error' in st) return failWith(deps, st.error, st.rc);
  if (st.ohnePflicht) deps.io.err(palette.warn(`${GLYPH.warn} ${STAND_PFLICHT_AUS_ZEILE}`));
  // The request's own `commit`: the one the agent's git gave for --sha (as ever), else the one state all pictures share (from the sidecars).
  if (o.ohneStand === undefined) {
    if (st.globalCommit) commit = st.globalCommit;
    // Stand fehlt je Bild (a): a request makes NO `commit` from the OTHER pictures while a picture has no state of its own (switch stand_pflicht off):
    // the server then sees that picture as "Stand fehlt" instead of covered by a commit that says nothing about it.
    else if (files.every((f) => st.angaben.has(f))) {
      const es = gemeinsamerStand(o.host ?? hostname(), st.angaben);
      // A request's own `commit` has the narrower limits of the `--sha` way (branch 120, repo 80); a longer sidecar name makes NO commit, the server
      // then forms `anfrage.stand` from the pictures and the display is the same (Fix S2a-1, W2).
      if (es && 'sha' in es && es.branch.length <= MAX_COMMIT_TEXT && es.repo.length <= MAX_COMMIT_REPO)
        commit = {
          sha: es.sha,
          branch: es.branch,
          repo: es.repo,
          devRef: es.devRef,
          inDev: es.inDev,
          geprueftAm: es.geprueftAm,
        };
    }
  }
  // Every picture named by a check point: refused here, before anything is uploaded.
  const ohne = files.filter((f) => !pruef.some((x) => x.dateien.includes(f)));
  if (ohne.length)
    return failWith(
      deps,
      `${ohne.map((f) => f.split('/').pop()).join(', ')}: kein Prüfpunkt nennt ${ohne.length === 1 ? 'dieses Bild' : 'diese Bilder'} (worauf soll Joe achten?): --pruef "Text|${ohne[0].split('/').pop()}"`,
      BOARD_EXIT.refused
    );
  if (o.vorschau)
    return vorschau(deps, o, {
      aenderung,
      frage,
      technik,
      teile,
      pruef,
      files,
      host,
      commit,
      ohneStand: o.ohneStand?.trim(),
      angaben: st.angaben,
    });
  const notes: string[] = [];
  const refs: Record<string, unknown>[] = [];
  const results: Awaited<ReturnType<typeof copyToBoard>>[] = [];
  const k29: string[] = [];
  for (const abs of files) {
    const c = await copyToBoard(deps, o.task, abs, o);
    results.push(c);
    if (c && 'note' in c && !notes.includes(c.note)) notes.push(c.note);
    // EVERY picture carries its own state (Fix S2a-1, W1), also one covered only by the global --sha / --ohne-stand (the agent's git data,
    // quelle git, dirty null / the reason); the request keeps its own `commit` / `ohneStand`. A picture whose copy could not be stored has
    // no state stored (K29: said out loud below).
    const gespeichert = !!(c && 'kopie' in c);
    refs.push(
      bildRef(
        host,
        abs,
        gespeichert ? (c as { kopie: unknown }).kopie : undefined,
        gespeichert ? st.angaben.get(abs) : undefined
      )
    );
    if (!gespeichert) k29.push(nichtGespeichertZeile(abs, c));
  }
  const sageNichtGespeichert = () => {
    for (const z of k29) deps.io.err(palette.warn(`${GLYPH.warn} ${z}`));
  };
  const copies = refs.filter((r) => r.kopie);
  if (!copies.length) {
    const refused = copyRefusal(deps, o.task, results);
    const rc =
      refused ??
      failWith(
        deps,
        `Kein Bild und kein Video ließ sich im Board speichern (${notes.join('; ')}). Video kürzen (unter 10 MB) oder ein Standbild schicken.`,
        BOARD_EXIT.refused
      );
    sageNichtGespeichert();
    return rc;
  }
  sageNichtGespeichert();
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task)}/anfrage`,
    body: {
      aenderung,
      frage,
      ...(technik ? { technik } : {}),
      ...(o.trotzdem ? { trotzdem: true } : {}),
      ...(teile.length ? { teile: teileBody(teile, refs) } : {}),
      ...(commit ? { commit } : {}),
      ...(o.ohneStand !== undefined ? { ohneStand: { grund: o.ohneStand.trim() } } : {}),
      pruefpunkte: pruef.map((x) => {
        const ids = x.dateien.flatMap((d) => {
          const k = refs.find((r) => r.pfad === d)?.kopie as { id: string } | undefined;
          return k ? [k.id] : [];
        });
        return { text: x.text, ...(ids.length ? { bilder: ids } : {}) };
      }),
      refs,
    },
  });
  if (!res.json?.success) {
    for (const r of copies) {
      await deps
        .request(deps.ctx, {
          method: 'DELETE',
          path: `/api/board/${encodeURIComponent(o.task)}/kopie/${encodeURIComponent((r.kopie as { id: string }).id)}`,
        })
        .catch(() => null);
    }
    return failWith(deps, describeFailure(res), codeFor(res.status));
  }
  const d = res.json.data as { id: string; task: string; uebersteuert?: string[] };
  if (deps.json) {
    deps.io.out(
      JSON.stringify({
        ...d,
        kopien: copies.length,
        ...(notes.length ? { hinweise: notes } : {}),
        ...(commit ? { commit } : o.ohneStand !== undefined ? { ohneStand: { grund: o.ohneStand.trim() } } : {}),
      })
    );
    return BOARD_EXIT.ok;
  }
  out(
    deps,
    `ok Abnahme-Anfrage (${d.task.slice(0, 8)}) – ${copies.length} Bild(er) – ${pruef.length} Prüfpunkt${pruef.length === 1 ? '' : 'e'} – Joe sieht sie unter „Wartet auf dich“${d.uebersteuert?.length ? ` – Prüfer übersteuert: ${d.uebersteuert.join(', ')}` : ''}${notes.length ? ` – ${notes.join('; ')}` : ''}`
  );
  return BOARD_EXIT.ok;
}

/** `--vorschau`: sizes and types checked here, the server runs every other check; nothing is written. */
async function vorschau(
  deps: AgentDeps,
  o: BoardAbnahmeOptions,
  a: {
    aenderung: string;
    frage: string;
    technik?: string;
    teile: TeilEingabe[];
    pruef: PruefEingabe[];
    files: string[];
    host: string;
    commit?: CommitStand;
    ohneStand?: string;
    angaben: Map<string, BildAngabe>;
  }
): Promise<number> {
  const lokal: string[] = [];
  const size = o.fileSize ?? ((p: string) => statSync(p).size);
  for (const f of a.files) {
    let n = 0;
    try {
      n = size(f);
    } catch {
      lokal.push(`${f}: nicht lesbar`);
    }
    if (n > KOPIE_MAX_BYTES) lokal.push(`${f.split('/').pop()}: größer als 10 MB, das Board würde es nicht speichern`);
  }
  const typ = (f: string) => KOPIE_TYPES[(f.split('.').pop() ?? '').toLowerCase()];
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task)}/anfrage`,
    body: {
      vorschau: true,
      ...(a.commit ? { commit: a.commit } : {}),
      ...(a.ohneStand !== undefined ? { ohneStand: { grund: a.ohneStand } } : {}),
      aenderung: a.aenderung,
      frage: a.frage,
      ...(a.technik ? { technik: a.technik } : {}),
      ...(o.trotzdem ? { trotzdem: true } : {}),
      ...(a.teile.length
        ? { teile: a.teile.map((t) => ({ name: t.name, zustand: t.zustand, ...(t.text ? { text: t.text } : {}) })) }
        : {}),
      pruefpunkte: a.pruef.map((x) => ({ text: x.text, dateien: x.dateien })),
      refs: a.files.map((f) => ({
        ...bildRef(a.host, f, undefined, a.angaben.get(f)),
        typ: typ(f),
      })),
    },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { ok: boolean; fehler: string[]; anzeige: string };
  const fehler = [...lokal, ...d.fehler];
  if (deps.json) {
    deps.io.out(JSON.stringify({ ok: !fehler.length, fehler, anzeige: d.anzeige }));
  } else {
    out(deps, d.anzeige);
    out(
      deps,
      fehler.length
        ? `Vorschau: ${fehler.length} Problem(e):\n${fehler.map((f) => `  - ${f}`).join('\n')}`
        : 'Vorschau ok: so würde Joe die Anfrage sehen (nichts gesendet).'
    );
  }
  return fehler.length ? 1 : BOARD_EXIT.ok;
}

/** The milestone profile as `--zeige` prints it (the answer of the GET route the browser's view uses). */
interface SteckbriefAntwort {
  projekt: string;
  key: string;
  name: string;
  bereich: string | null;
  felder: {
    key: string;
    label: string;
    aktuell: { wert: string; ts: string; autor: string; quelle?: string } | null;
  }[];
  joe: { wert: string; ts: string; autor: string } | null;
  bilder: {
    ts: string;
    autor: string;
    refs: { art: string; kopie?: { id: string; mime: string } }[];
    teile: { name: string; zustand: string; text?: string; bild?: string; m?: number; m_bis?: number }[];
  } | null;
}

/**
 * `board meilenstein-info <key> --zeige`: reads the profile (Steckbrief) as it stands and writes nothing. The newest value of
 * each field with the area's label (empty ones left out), Joe's sentence, the current pictures (copy ids with time and
 * author) and the parts. The same data as the browser's view (GET …/meilenstein/<key>), no new route.
 */
async function meilensteinZeigen(deps: AgentDeps, o: BoardMeilensteinInfoOptions): Promise<number> {
  const schreibend = [
    o.felder?.length ? '--feld' : '',
    o.felderAusWiki?.length ? '--feld-aus-wiki' : '',
    o.joe !== undefined ? '--joe' : '',
    o.dateien?.length ? '--datei' : '',
    o.teile?.length ? '--teil' : '',
    o.spieltyp !== undefined ? '--spieltyp' : '',
    o.kapitel !== undefined ? '--kapitel' : '',
    o.interessant?.length ? '--interessant' : '',
    o.sha !== undefined ? '--sha' : '',
    o.ohneStand !== undefined ? '--ohne-stand' : '',
    o.stand?.length ? '--stand' : '',
    o.ohneStandFuer?.length ? '--ohne-stand-fuer' : '',
    o.trotzdem ? '--trotzdem' : '',
  ].filter(Boolean);
  if (schreibend.length)
    return failWith(deps, `--zeige liest nur: nicht zusammen mit ${schreibend.join(', ')}`, BOARD_EXIT.refused);
  const key = o.meilenstein.trim();
  let projekt = o.projekt?.trim();
  if (!projekt) {
    const l = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
    projekt = (l.json?.data as { standard?: string } | undefined)?.standard;
    if (!l.json?.success || !projekt) return failWith(deps, describeFailure(l), codeFor(l.status));
  }
  if (!MS_KEY_RE.test(projekt))
    return failWith(deps, `--projekt ${projekt}: ein Projektschlüssel wie neon`, BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'GET',
    path: `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(key)}`,
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as SteckbriefAntwort;
  const nu = jetzt(deps);
  const bilder = (d.bilder?.refs ?? []).flatMap((r) => (r.art === 'datei' && r.kopie ? [r.kopie] : []));
  if (deps.json) {
    deps.io.out(
      JSON.stringify({
        projekt: d.projekt,
        key: d.key,
        name: d.name,
        bereich: d.bereich,
        felder: d.felder.filter((f) => f.aktuell).map((f) => ({ key: f.key, label: f.label, ...f.aktuell })),
        joe: d.joe,
        bilder: d.bilder
          ? { ts: d.bilder.ts, autor: d.bilder.autor, kopien: bilder.map((b) => ({ id: b.id, mime: b.mime })) }
          : null,
        teile: d.bilder?.teile ?? [],
      })
    );
    return BOARD_EXIT.ok;
  }
  const alter = (ts: string) => `vor ${ageOf(ts, nu)}`;
  out(deps, `${d.key} ${d.name}${d.bereich ? ` (Bereich ${d.bereich})` : ''}`);
  const gefuellt = d.felder.filter((f) => f.aktuell);
  for (const f of gefuellt)
    out(
      deps,
      `  ${f.label}: ${f.aktuell!.wert}  (${f.aktuell!.autor}, ${alter(f.aktuell!.ts)}${f.aktuell!.quelle ? `, ${f.aktuell!.quelle}` : ''})`
    );
  if (d.joe) out(deps, `  Joes Satz: ${d.joe.wert}  (${d.joe.autor}, ${alter(d.joe.ts)})`);
  if (d.bilder && bilder.length)
    out(deps, `  Bilder (${d.bilder.autor}, ${alter(d.bilder.ts)}): ${bilder.map((b) => b.id).join(', ')}`);
  for (const t of d.bilder?.teile ?? []) {
    const stelle = t.m != null ? ` · m ${t.m}${t.m_bis != null ? `–${t.m_bis}` : ''}` : '';
    out(
      deps,
      `  Teil ${t.name}: ${t.zustand}${t.text ? ` – ${t.text}` : ''}${stelle}${t.bild ? ` · Bild ${t.bild}` : ''}`
    );
  }
  if (!gefuellt.length && !d.joe && !bilder.length && !d.bilder?.teile.length) out(deps, '  noch nichts eingetragen');
  return BOARD_EXIT.ok;
}

export interface BoardMeilensteinInfoOptions {
  meilenstein: string;
  /** `--zeige`: read the profile as it stands, write nothing (not together with the write options). */
  zeige?: boolean;
  /** Project key; default: the board's standard project. */
  projekt?: string;
  /** `key=wert`; an empty value clears the field. */
  felder?: string[];
  /** `feld=<seite>#<abschnitt>` or `feld=<Auszug-Id>` (C-2): the field is filled from a wiki extract the point holds (the server takes its stored text). */
  felderAusWiki?: string[];
  joe?: string;
  dateien?: string[];
  teile?: string[];
  /** Level concept (L3): `--spieltyp`, `--kapitel 'nr|name|details'`, `--interessant 'Satz|bild=<uuid>|m=600'` (repeat). */
  spieltyp?: string;
  kapitel?: string;
  interessant?: string[];
  trotzdem?: boolean;
  host?: string;
  fileExists?: (p: string) => boolean;
  fileSize?: (p: string) => number;
  readFile?: (p: string) => Buffer;
  cwd?: string;
  /** The state of the pictures (S2b, the same options and rules as `board abnahme`): global `--sha` / `--ohne-stand`, per picture `--stand` / `--ohne-stand-fuer`. */
  sha?: string;
  ohneStand?: string;
  stand?: string[];
  ohneStandFuer?: string[];
  dev?: string;
  git?: GitRunner;
  now?: () => Date;
  sidecar?: SidecarIo;
}

const MS_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const MS_FELD_RE = /^[a-z_]{1,20}$/;

/**
 * A milestone profile entry (Steckbrief): fields of the milestone's area, a sentence for Joe,
 * pictures and parts. Checked here first (form, length, jargon unless --trotzdem); the server
 * checks the area's field list. Pictures go into the board first; a refused entry takes them back.
 */
export async function agentBoardMeilensteinInfo(deps: AgentDeps, o: BoardMeilensteinInfoOptions): Promise<number> {
  const key = o.meilenstein.trim();
  if (!MS_KEY_RE.test(key))
    return failWith(deps, `Meilenstein ${key}: so wie auf der Karte, z.B. lv-06`, BOARD_EXIT.refused);
  if (o.zeige) return meilensteinZeigen(deps, o);
  const felder: Record<string, string> = {};
  for (const f of o.felder ?? []) {
    const i = f.indexOf('=');
    const k = i > 0 ? f.slice(0, i).trim() : '';
    const v = i > 0 ? f.slice(i + 1).trim() : '';
    if (!MS_FELD_RE.test(k))
      return failWith(deps, `--feld ${f}: so angeben: strecke="Hafen bis Brücke"`, BOARD_EXIT.refused);
    if (k in felder) return failWith(deps, `--feld ${k} doppelt`, BOARD_EXIT.refused);
    // Only the hard cap here: the field's own limit (board.json `max`, default 300) is the server's (its 400 is shown).
    if (v.length > MAX_MS_FELD_HARD)
      return failWith(deps, `--feld ${k}: höchstens ${MAX_MS_FELD_HARD} Zeichen`, BOARD_EXIT.refused);
    // A chapter's `konzept` and `story` are running text; every other field is one line.
    if (MS_MEHRZEILIG.has(k) ? /\t/.test(v) : /[\n\t]/.test(v))
      return failWith(deps, `--feld ${k}: eine Zeile`, BOARD_EXIT.refused);
    felder[k] = v;
  }
  const ausWiki: Record<string, string> = {};
  for (const f of o.felderAusWiki ?? []) {
    const i = f.indexOf('=');
    const k = i > 0 ? f.slice(0, i).trim() : '';
    const v = i > 0 ? f.slice(i + 1).trim() : '';
    if (!MS_FELD_RE.test(k) || !v)
      return failWith(
        deps,
        `--feld-aus-wiki ${f}: so angeben: konzept=<seite>#<abschnitt> (oder die Auszug-Id)`,
        BOARD_EXIT.refused
      );
    if (k in ausWiki || k in felder)
      return failWith(deps, `--feld-aus-wiki ${k}: das Feld ist schon angegeben`, BOARD_EXIT.refused);
    ausWiki[k] = v;
  }
  const joe = o.joe?.trim() || undefined;
  if (joe && joe.length > 160) return failWith(deps, '--joe: ein Satz, höchstens 160 Zeichen', BOARD_EXIT.refused);
  const teile = parseTeile(o.teile, o);
  if ('error' in teile) return failWith(deps, teile.error, BOARD_EXIT.refused);
  const konzept = parseKonzeptOptionen(o);
  if (konzept && 'error' in konzept) return failWith(deps, konzept.error, BOARD_EXIT.refused);
  const words = jargonIn(
    [
      ...Object.values(felder),
      joe ?? '',
      ...teile.map((t) => `${t.name} ${t.text ?? ''}`),
      ...(konzept ? konzeptTexte(konzept) : []),
    ].join(' \n ')
  );
  if (words.length && !o.trotzdem) {
    return failWith(
      deps,
      `Fachbegriffe im Steckbrief: ${words.join(', ')}. Joe liest ihn: Alltagssprache, Technik weglassen (bei Fehlalarm: --trotzdem, das Board markiert es)`,
      BOARD_EXIT.refused
    );
  }
  const host = o.host ?? hostname();
  const exists = o.fileExists ?? existsSync;
  const files: string[] = [];
  for (const d of o.dateien ?? []) {
    const abs = resolvePath(o.cwd ?? process.cwd(), d);
    if (!exists(abs)) return failWith(deps, `--datei not found here (${host}): ${abs}`, BOARD_EXIT.refused);
    if (!KOPIE_TYPES[(abs.split('.').pop() ?? '').toLowerCase()])
      return failWith(deps, `--datei ${abs}: nur Bild oder Video (png, jpg, webp, gif, mp4, webm)`, BOARD_EXIT.refused);
    if (!files.includes(abs)) files.push(abs);
  }
  for (const t of teile) if (t.datei && !files.includes(t.datei)) files.push(t.datei);
  // The board takes at most 10 pictures per entry: refuse before anything is uploaded.
  if (files.length > 10)
    return failWith(deps, `höchstens 10 Bilder oder Videos je Eintrag (jetzt ${files.length})`, BOARD_EXIT.refused);
  // The state of EACH picture (sidecar, --stand, --sha, --ohne-stand ...) before anything is uploaded or sent (S2b, N9 W1): required for every
  // picture like in an approval (a sidecar error is always rc 2); the switch `stand_pflicht` off lifts only the requirement.
  if (o.dev !== undefined && o.sha === undefined && !(o.stand ?? []).length)
    return failWith(deps, '--dev needs --sha', RC_AUFRUF);
  const st = await loeseBildStaende({
    dateien: files,
    sha: o.sha,
    ohneStand: o.ohneStand,
    stand: o.stand,
    ohneStandFuer: o.ohneStandFuer,
    dev: o.dev,
    cwd: o.cwd ?? process.cwd(),
    git: o.git,
    now: o.now,
    sidecar: o.sidecar,
    readFile: o.readFile,
    hinweis: (d) => standPflichtHinweis('meilenstein-info', d),
    pflicht: standPflichtFrage(deps),
  });
  if ('error' in st) return failWith(deps, st.error, st.rc);
  if (st.ohnePflicht) deps.io.err(palette.warn(`${GLYPH.warn} ${STAND_PFLICHT_AUS_ZEILE}`));
  const hatInfo = !!(Object.keys(felder).length || Object.keys(ausWiki).length || joe || files.length || teile.length);
  if (!hatInfo && !konzept)
    return failWith(
      deps,
      'nichts zu speichern: --feld, --joe, --datei, --teil, --spieltyp, --kapitel oder --interessant angeben',
      BOARD_EXIT.refused
    );
  let projekt = o.projekt?.trim();
  if (!projekt) {
    const l = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
    projekt = (l.json?.data as { standard?: string } | undefined)?.standard;
    if (!l.json?.success || !projekt) return failWith(deps, describeFailure(l), codeFor(l.status));
  }
  if (!MS_KEY_RE.test(projekt))
    return failWith(deps, `--projekt ${projekt}: ein Projektschlüssel wie neon`, BOARD_EXIT.refused);
  const base = `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(key)}`;
  // Only the level concept: no profile entry, no copies (a `bild=` names a copy an earlier entry holds).
  if (!hatInfo && konzept) return konzeptSenden(deps, base, projekt, key, konzept, o.trotzdem === true);
  const refs: Record<string, unknown>[] = [];
  const takeBack = async () => {
    for (const r of refs) {
      await deps
        .request(deps.ctx, {
          method: 'DELETE',
          path: `${base}/kopie/${encodeURIComponent((r.kopie as { id: string }).id)}`,
        })
        .catch(() => null);
    }
  };
  for (const abs of files) {
    const c = await copyToBoard(deps, key, abs, o, base);
    if (!c || !('kopie' in c)) {
      await takeBack();
      const st = c && 'status' in c ? c.status : undefined;
      if (st === 404)
        return failWith(
          deps,
          `Meilenstein ${key} gibt es im Projekt ${projekt} nicht (Zielkarte prüfen)`,
          BOARD_EXIT.unknown
        );
      return failWith(
        deps,
        c && 'note' in c ? c.note : `${abs}: keine Kopie möglich`,
        st ? codeFor(st) : BOARD_EXIT.refused
      );
    }
    refs.push(bildRef(host, abs, c.kopie, st.angaben.get(abs)));
  }
  let res: Awaited<ReturnType<typeof deps.request>>;
  try {
    res = await deps.request(deps.ctx, {
      method: 'POST',
      path: `${base}/info`,
      body: {
        felder,
        ...(Object.keys(ausWiki).length ? { felderAusWiki: ausWiki } : {}),
        ...(joe ? { joe } : {}),
        refs,
        ...(teile.length ? { teile: teileBody(teile, refs) } : {}),
        ...(o.trotzdem ? { trotzdem: true } : {}),
      },
    });
  } catch (err) {
    // Server gone or timed out: take the uploaded copies back where possible, then report.
    await takeBack();
    throw err;
  }
  if (!res.json?.success) {
    await takeBack();
    // The concept follows the profile entry: when the entry fails, it is not sent at all (and the output says so).
    const nicht = konzept ? ' Das Konzept wurde nicht gesendet.' : '';
    if (res.status === 404)
      return failWith(
        deps,
        `Meilenstein ${key} gibt es im Projekt ${projekt} nicht (Zielkarte prüfen).${nicht}`,
        BOARD_EXIT.unknown
      );
    return failWith(deps, describeFailure(res) + nicht, codeFor(res.status));
  }
  const d = res.json.data as { id: string; projekt: string; key: string };
  // With a profile entry AND a concept: the concept follows; the entry stays when it is refused, and the output says
  // which half was saved (exit code of an input error, both results in separate JSON fields).
  if (konzept) {
    const kz = await konzeptSenden(deps, base, projekt, key, konzept, o.trotzdem === true, {
      id: d.id,
      wiederholen: konzeptWiederholen(key, o),
    });
    if (kz !== BOARD_EXIT.ok) return kz;
  }
  if (deps.json && konzept) return BOARD_EXIT.ok; // the concept's own JSON line was printed
  if (deps.json) {
    deps.io.out(
      JSON.stringify({
        ...d,
        felder: [...Object.keys(felder), ...Object.keys(ausWiki)],
        kopien: refs.length,
        ...(words.length ? { uebersteuert: words } : {}),
      })
    );
    return BOARD_EXIT.ok;
  }
  const was = [
    Object.keys(felder).length + Object.keys(ausWiki).length
      ? `Felder: ${[...Object.keys(felder), ...Object.keys(ausWiki)].join(', ')}`
      : '',
    joe ? 'Satz für Joe' : '',
    refs.length ? `${refs.length} Bild(er)` : '',
    teile.length ? `${teile.length} Teil(e)` : '',
  ].filter(Boolean);
  out(
    deps,
    `ok Steckbrief ${d.projekt}/${d.key} – ${was.join(' – ')}${words.length ? ` – Prüfer übersteuert: ${words.join(', ')}` : ''}`
  );
  return BOARD_EXIT.ok;
}

/** The command that repeats only the concept of a call, as typed (single quotes, `'` escaped). */
function konzeptWiederholen(
  key: string,
  o: { spieltyp?: string; kapitel?: string; interessant?: string[]; trotzdem?: boolean }
): string {
  const q = (t: string) => `'${t.replace(/'/g, `'\\''`)}'`;
  const teile = [`codeman agent board meilenstein-info ${key}`];
  if (o.spieltyp !== undefined) teile.push(`--spieltyp ${q(o.spieltyp)}`);
  if (o.kapitel !== undefined) teile.push(`--kapitel ${q(o.kapitel)}`);
  for (const i of o.interessant ?? []) teile.push(`--interessant ${q(i)}`);
  if (o.trotzdem) teile.push('--trotzdem');
  return teile.join(' ');
}

/** The texts of a level concept as Joe reads them (for the jargon check). */
function konzeptTexte(k: KonzeptEingabeCli): string[] {
  return [
    k.spieltyp ?? '',
    k.kapitel?.name ?? '',
    k.kapitel?.details ?? '',
    ...(k.interessant ?? []).map((x) => x.text),
  ];
}

/** `POST …/konzept` and its report: the version in force, and the hint when the metre was only checked loosely. */
async function konzeptSenden(
  deps: AgentDeps,
  base: string,
  projekt: string,
  key: string,
  k: KonzeptEingabeCli,
  trotzdem: boolean,
  /** Set when the profile entry was saved first: a refusal of the concept is then a partial success. */
  teil?: { id: string; wiederholen: string }
): Promise<number> {
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `${base}/konzept`,
    body: { ...k, ...(trotzdem ? { trotzdem: true } : {}) },
  });
  if (!res.json?.success) {
    const grund =
      res.status === 404
        ? `Meilenstein ${key} gibt es im Projekt ${projekt} nicht (Zielkarte prüfen)`
        : describeFailure(res);
    if (teil) {
      if (deps.json)
        deps.io.out(
          JSON.stringify({
            steckbrief: { gespeichert: true, id: teil.id, projekt, key },
            konzept: { gespeichert: false, fehler: grund, status: res.status },
          })
        );
      return failWith(
        deps,
        `Steckbrief gespeichert (${teil.id.slice(0, 8)}). Konzept NICHT gespeichert: ${grund}. Nur das Konzept wiederholen: ${teil.wiederholen}`,
        BOARD_EXIT.refused
      );
    }
    if (res.status === 404) return failWith(deps, `${grund}`, BOARD_EXIT.unknown);
    return failWith(deps, grund, codeFor(res.status));
  }
  const d = res.json.data as {
    id: string;
    genannt?: string[];
    hinweis?: string;
    levelkonzept?: {
      spieltyp: string | null;
      kapitel: { nr?: number; name: string } | null;
      interessant: unknown[];
    } | null;
  };
  if (deps.json) {
    deps.io.out(JSON.stringify({ projekt, key, ...d }));
    return BOARD_EXIT.ok;
  }
  const g = d.levelkonzept;
  const gilt = [
    `Spieltyp ${g?.spieltyp ?? 'leer'}`,
    g?.kapitel ? `Kapitel ${g.kapitel.nr !== undefined ? `${g.kapitel.nr} ` : ''}${g.kapitel.name}` : 'Kapitel leer',
    `${g?.interessant.length ?? 0} Höhepunkt(e)`,
  ];
  out(
    deps,
    `ok Level-Konzept ${projekt}/${key} – gespeichert: ${(d.genannt ?? []).join(', ')} – gilt jetzt: ${gilt.join(' · ')}`
  );
  if (d.hinweis) out(deps, palette.muted(`Hinweis: ${d.hinweis}`));
  return BOARD_EXIT.ok;
}

export interface BoardEntscheidungOptions {
  task: string;
  frage: string;
  /** `key=text`, at least two. */
  optionen: string[];
  empfehlung?: string;
  /** Heading for Joe (≤ 80); without it the card's title heads the decision. */
  titel?: string;
  /** Background, two or three sentences (≤ 600). */
  worum?: string;
  dateien?: string[];
  trotzdem?: boolean;
  teile?: string[];
  host?: string;
  fileExists?: (p: string) => boolean;
  fileSize?: (p: string) => number;
  readFile?: (p: string) => Buffer;
  cwd?: string;
  /** Stand-Sperren S2a: the state of the pictures. Each picture: its sidecar, or `--stand <datei>=<sha>` / `--ohne-stand-fuer <datei>=<Grund>`, else the global `--sha` / `--ohne-stand`. */
  sha?: string;
  ohneStand?: string;
  stand?: string[];
  ohneStandFuer?: string[];
  dev?: string;
  /** Injectable for tests. */
  git?: GitRunner;
  now?: () => Date;
  sidecar?: SidecarIo;
  /** Nachtrag 6: `--option-bild <key>=<datei>` (repeatable): which picture belongs to which option; `-=<datei>` belongs to none. Required from the first picture on. */
  optionBild?: string[];
}

/**
 * `--option-bild <key>=<datei>`: the KEY comes first (the part before the FIRST `=`: an option of this call, or `-` for "belongs to no option"),
 * the rest is the file, which must be exactly one file of this call. A picture may belong to several options and an option may have several
 * pictures; the same picture under an option AND under `-` is a contradiction (K16). With one or more pictures EVERY picture must be named
 * (an unnamed one is refused with its file name). Nothing is guessed.
 */
export function parseOptionBild(
  raw: string[] | undefined,
  optionKeys: readonly string[],
  files: readonly string[],
  cwd: string
): { zu: Map<string, string[]>; ohne: string[] } | { error: string } {
  const zu = new Map<string, string[]>();
  const ohne: string[] = [];
  for (const arg of raw ?? []) {
    const eq = arg.indexOf('=');
    const key = (eq > 0 ? arg.slice(0, eq) : '').trim().toLowerCase();
    const datei = eq > 0 ? arg.slice(eq + 1).trim() : '';
    if (!key || !datei)
      return {
        error: `--option-bild ${arg}: so angeben: <Optionsschlüssel>=<datei> (oder -=<datei>: gehört zu keiner Option)`,
      };
    if (key !== '-' && !optionKeys.includes(key))
      return { error: `--option-bild ${arg}: "${key}" ist keine Option dieses Aufrufs (${optionKeys.join(', ')})` };
    const abs = resolvePath(cwd, datei);
    if (!files.includes(abs)) return { error: `--option-bild ${arg}: keine Datei dieses Aufrufs` };
    if (key === '-') {
      if (!ohne.includes(abs)) ohne.push(abs);
    } else {
      const l = zu.get(key) ?? [];
      if (!l.includes(abs)) l.push(abs);
      zu.set(key, l);
    }
  }
  for (const abs of ohne)
    if ([...zu.values()].some((l) => l.includes(abs)))
      return {
        error: `${abs.split('/').pop()}: dasselbe Bild steht unter einer Option UND unter "-" (gehört zu keiner Option): eines von beiden`,
      };
  // BK 7fcac22d (F1): from the FIRST picture on, also with one picture and also when `stand_pflicht` is off.
  if (files.length >= 1) {
    const genannt = new Set([...zu.values()].flat().concat(ohne));
    const frei = files.filter((f) => !genannt.has(f));
    if (frei.length)
      return {
        error: `${frei.map((f) => f.split('/').pop()).join(', ')}: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei> (gehört zu keiner Option)`,
      };
  }
  return { zu, ohne };
}

/** Ask Joe a decision: question, 2-6 options (`a=…`), optional recommendation and pictures. */
export async function agentBoardEntscheidung(deps: AgentDeps, o: BoardEntscheidungOptions): Promise<number> {
  const frage = o.frage.trim();
  if (!frage) return failWith(deps, 'Frage fehlt', BOARD_EXIT.refused);
  // `--option a=x b=y`: commander puts "b=y" into the question; say so instead of asking it.
  const stray = frage.split(/\s+/).find((w) => /^[a-z0-9]{1,8}=/i.test(w));
  if (stray)
    return failWith(
      deps,
      `"${stray}" steht in der Frage: jede Option mit eigenem --option angeben`,
      BOARD_EXIT.refused
    );
  if (frage.length > MAX_FRAGE_CHARS || /[\n\t]/.test(frage))
    return failWith(deps, `Frage: eine Zeile, höchstens ${MAX_FRAGE_CHARS} Zeichen`, BOARD_EXIT.refused);
  const optionen: { key: string; text: string }[] = [];
  for (const raw of o.optionen) {
    const eq = raw.indexOf('=');
    const key = eq > 0 ? raw.slice(0, eq).trim().toLowerCase() : '';
    const text = eq > 0 ? raw.slice(eq + 1).trim() : '';
    if (!/^[a-z0-9]{1,8}$/.test(key) || !text || text.length > 120)
      return failWith(
        deps,
        `--option ${raw}: so angeben: a="Text" (Schlüssel a-z/0-9, Text höchstens 120 Zeichen)`,
        BOARD_EXIT.refused
      );
    if (optionen.some((x) => x.key === key)) return failWith(deps, `--option ${key} doppelt`, BOARD_EXIT.refused);
    optionen.push({ key, text });
  }
  if (optionen.length < 2 || optionen.length > 6)
    return failWith(deps, 'zwei bis sechs --option a="…" --option b="…"', BOARD_EXIT.refused);
  const empfehlung = o.empfehlung?.trim().toLowerCase();
  if (empfehlung && !optionen.some((x) => x.key === empfehlung))
    return failWith(deps, `--empfehlung ${empfehlung}: keine solche Option`, BOARD_EXIT.refused);
  const titel = o.titel?.replace(/\s+/g, ' ').trim() || undefined;
  if (titel && titel.length > MAX_ENT_TITEL_CHARS)
    return failWith(deps, `--titel: höchstens ${MAX_ENT_TITEL_CHARS} Zeichen`, BOARD_EXIT.refused);
  const worum = o.worum?.replace(/\s+/g, ' ').trim() || undefined;
  if (worum && worum.length > MAX_ENT_WORUM_CHARS)
    return failWith(deps, `--worum: höchstens ${MAX_ENT_WORUM_CHARS} Zeichen (zwei, drei Sätze)`, BOARD_EXIT.refused);
  const teile = parseTeile(o.teile, o);
  if ('error' in teile) return failWith(deps, teile.error, BOARD_EXIT.refused);
  const words = jargonIn(
    [frage, titel ?? '', worum ?? '', ...optionen.map((x) => x.text), ...teile.map((t) => t.text ?? '')].join(' ')
  );
  if (words.length && !o.trotzdem) {
    return failWith(
      deps,
      `Fachbegriffe im Text für Joe: ${words.join(', ')}. Frag in Alltagssprache (bei Fehlalarm: --trotzdem, das Board markiert es)`,
      BOARD_EXIT.refused
    );
  }
  const host = o.host ?? hostname();
  const exists = o.fileExists ?? existsSync;
  const files: string[] = [];
  for (const d of o.dateien ?? []) {
    const abs = resolvePath(o.cwd ?? process.cwd(), d);
    if (!exists(abs)) return failWith(deps, `--datei not found here (${host}): ${abs}`, BOARD_EXIT.refused);
    if (!KOPIE_TYPES[(abs.split('.').pop() ?? '').toLowerCase()])
      return failWith(deps, `--datei ${abs}: nur Bild oder Video (png, jpg, webp, gif, mp4, webm)`, BOARD_EXIT.refused);
    files.push(abs);
  }
  for (const t of teile) if (t.datei && !files.includes(t.datei)) files.push(t.datei);
  // The state of EACH picture, before anything is uploaded (a decision without a picture needs none, as ever).
  const st = await loeseBildStaende({
    dateien: files,
    sha: o.sha,
    ohneStand: o.ohneStand,
    stand: o.stand,
    ohneStandFuer: o.ohneStandFuer,
    dev: o.dev,
    cwd: o.cwd ?? process.cwd(),
    git: o.git,
    now: o.now,
    sidecar: o.sidecar,
    readFile: o.readFile,
    hinweis: (d) => standPflichtHinweis('entscheidung', d),
    pflicht: standPflichtFrage(deps),
  });
  if ('error' in st) return failWith(deps, st.error, st.rc);
  if (st.ohnePflicht) deps.io.err(palette.warn(`${GLYPH.warn} ${STAND_PFLICHT_AUS_ZEILE}`));
  // Which picture belongs to which option (Nachtrag 6): checked before anything is uploaded; the rule holds with the switch off too.
  const ob = parseOptionBild(
    o.optionBild,
    optionen.map((x) => x.key),
    files,
    o.cwd ?? process.cwd()
  );
  if ('error' in ob) return failWith(deps, ob.error, RC_AUFRUF);
  const notes: string[] = [];
  const refs: Record<string, unknown>[] = [];
  const results: Awaited<ReturnType<typeof copyToBoard>>[] = [];
  const k29: string[] = [];
  for (const abs of files) {
    const c = await copyToBoard(deps, o.task, abs, o);
    results.push(c);
    if (c && 'note' in c && !notes.includes(c.note)) notes.push(c.note);
    if (c && 'kopie' in c) refs.push(bildRef(host, abs, c.kopie, st.angaben.get(abs)));
    else k29.push(nichtGespeichertZeile(abs, c));
  }
  const sageNichtGespeichert = () => {
    for (const z of k29) deps.io.err(palette.warn(`${GLYPH.warn} ${z}`));
  };
  if (!refs.length) {
    const refused = copyRefusal(deps, o.task, results);
    if (refused !== null) {
      sageNichtGespeichert();
      return refused;
    }
  }
  sageNichtGespeichert();
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task)}/entscheidung`,
    body: {
      frage,
      ...(titel ? { titel } : {}),
      ...(worum ? { worum } : {}),
      optionen: optionen.map((x) => {
        const ids = (ob.zu.get(x.key) ?? []).flatMap((f) => {
          const k = refs.find((r) => r.pfad === f)?.kopie as { id: string } | undefined;
          return k ? [k.id] : [];
        });
        return ids.length ? { ...x, bilder: ids } : x;
      }),
      ...(ob.ohne.length
        ? {
            ohneOption: ob.ohne.flatMap((f) => {
              const k = refs.find((r) => r.pfad === f)?.kopie as { id: string } | undefined;
              return k ? [k.id] : [];
            }),
          }
        : {}),
      ...(empfehlung ? { empfehlung } : {}),
      ...(o.trotzdem ? { trotzdem: true } : {}),
      ...(teile.length ? { teile: teileBody(teile, refs) } : {}),
      refs,
    },
  });
  if (!res.json?.success) {
    for (const r of refs) {
      await deps
        .request(deps.ctx, {
          method: 'DELETE',
          path: `/api/board/${encodeURIComponent(o.task)}/kopie/${encodeURIComponent((r.kopie as { id: string }).id)}`,
        })
        .catch(() => null);
    }
    return failWith(deps, describeFailure(res), codeFor(res.status));
  }
  const d = res.json.data as { id: string; task: string; uebersteuert?: string[] };
  if (deps.json) {
    deps.io.out(JSON.stringify({ ...d, ...(notes.length ? { hinweise: notes } : {}) }));
    return BOARD_EXIT.ok;
  }
  out(
    deps,
    `ok Entscheidung ${d.id.slice(0, 8)} (${d.task.slice(0, 8)}) – Joes Antwort kommt als [Board-Entscheidung] in die Mailbox${d.uebersteuert?.length ? ` – Prüfer übersteuert: ${d.uebersteuert.join(', ')}` : ''}${notes.length ? ` – ${notes.join('; ')}` : ''}`
  );
  return BOARD_EXIT.ok;
}

/** Joe's title for a card: a board entry only (Taskwarrior stays), newest wins. */
export async function agentBoardTitel(deps: AgentDeps, task: string, text: string): Promise<number> {
  const t = text.trim();
  if (!t) return failWith(deps, 'titel is empty', BOARD_EXIT.refused);
  if (t.length > 80) return failWith(deps, `titel has ${t.length} characters, at most 80`, BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(task)}/titel`,
    body: { text: t },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; titel: string };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else out(deps, `ok Titel (${d.task.slice(0, 8)}): ${d.titel}`);
  return BOARD_EXIT.ok;
}

/** ntask's error kinds (board-exit-codes.md): the shim maps them to its exit codes. */
export type BoardFehlerArt = 'eingabe' | 'verweigert' | 'unbekannt' | 'rate' | 'intern';

export function artFor(status: number): BoardFehlerArt {
  if (status === 400) return 'eingabe';
  if (status === 403 || status === 409) return 'verweigert';
  if (status === 404) return 'unbekannt';
  if (status === 429) return 'rate';
  return 'intern';
}

const ART_CODE: Record<BoardFehlerArt, number> = {
  eingabe: BOARD_EXIT.refused,
  verweigert: BOARD_EXIT.refused,
  unbekannt: BOARD_EXIT.unknown,
  rate: BOARD_EXIT.rateLimited,
  intern: BOARD_EXIT.error,
};

/** A failure in ntask's envelope ({fehler, art}) with --json, else one red line; returns the exit code. */
function ntaskFail(deps: AgentDeps, message: string, art: BoardFehlerArt): number {
  if (deps.json) deps.io.out(JSON.stringify({ fehler: message, art }));
  else deps.io.err(palette.err(`${GLYPH.fail} ${message}`));
  return ART_CODE[art];
}

/** One request whose failure goes out in ntask's envelope; the data, or the exit code. */
async function ntaskCall<T>(deps: AgentDeps, opts: RequestOptions): Promise<{ data: T } | { code: number }> {
  let res: Awaited<ReturnType<AgentDeps['request']>>;
  try {
    res = await deps.request(deps.ctx, opts);
  } catch (err) {
    return { code: ntaskFail(deps, `Codeman nicht erreichbar: ${String((err as Error)?.message ?? err)}`, 'intern') };
  }
  if (!res.json?.success) return { code: ntaskFail(deps, describeFailure(res), artFor(res.status)) };
  return { data: res.json.data as T };
}

interface NtaskView {
  board_stand?: { text: string; ts: string; von: string | null; quelle: 'stand' | 'notiz' };
  uuid: string;
  description: string;
  project: string;
  status: string;
  board_status: string;
  board_grund?: string;
  zustaendig?: string;
  tags?: string[];
  depends: string[];
}

function ntaskLine(t: NtaskView): string {
  return `${t.uuid.slice(0, 8)}  ${t.board_status.padEnd(7)} ${t.project.padEnd(16)} ${(t.zustaendig ?? '-').padEnd(14)} ${t.description}${t.board_grund ? ` (${t.board_grund})` : ''}`;
}

/** The card again after a write, as ntask's `show` answers. */
async function ntaskShow(deps: AgentDeps, task: string, said: string): Promise<number> {
  const r = await ntaskCall<NtaskView>(deps, {
    method: 'GET',
    path: `/api/board/aufgaben/${encodeURIComponent(task)}`,
  });
  if ('code' in r) return r.code;
  if (deps.json) deps.io.out(JSON.stringify({ ok: true, ergebnis: r.data }));
  else out(deps, `ok ${said}: ${ntaskLine(r.data)}`);
  return BOARD_EXIT.ok;
}

const KEY_LIKE = /^[a-z][a-z0-9_-]{0,31}$/;

/** `board neu`: a new card in the caller's department; the same title there again returns that card. */
export async function agentBoardNeu(
  deps: AgentDeps,
  o: {
    titel: string;
    abt: string;
    projekt?: string;
    meilenstein?: string;
    tags?: string[];
    braucht?: string[];
    plan?: string;
    next?: string;
    /** `[art=]ref`, e.g. punkt:lv-06 or kommt_vorbei_an=stelle:zone-z3 (default art bezieht_sich_auf). */
    bezug?: string[];
    /** Create it although similar open cards exist: the reason (goes into the protocol). */
    trotzdem?: string;
  }
): Promise<number> {
  const titel = o.titel.replace(/\s+/g, ' ').trim();
  if (o.trotzdem !== undefined && !o.trotzdem.trim())
    return ntaskFail(deps, '--trotzdem <grund>: warum es trotz ähnlicher Karten eine neue braucht', 'eingabe');
  const bezuege: { art: string; nach: string }[] = [];
  for (const raw of o.bezug ?? []) {
    const m = /^([a-z][a-z0-9_]{0,31})=(.+)$/.exec(raw.trim());
    const nach = normRef(m ? m[2] : raw, true);
    if ('error' in nach) return ntaskFail(deps, `--bezug ${nach.error}`, 'eingabe');
    bezuege.push({ art: m ? m[1] : 'bezieht_sich_auf', nach: nach.ref });
  }
  if (!titel || titel.length > 200) return ntaskFail(deps, 'titel: 1-200 Zeichen', 'eingabe');
  if (!KEY_LIKE.test(o.abt)) return ntaskFail(deps, `--abt ${o.abt}: eine Abteilung, z.B. welt`, 'eingabe');
  if (o.projekt !== undefined && !KEY_LIKE.test(o.projekt)) return ntaskFail(deps, `--projekt ${o.projekt}`, 'eingabe');
  const body: Record<string, unknown> = { titel, abt: o.abt, art: 'task' };
  if (o.projekt) body.projekt = o.projekt;
  if (o.meilenstein) body.meilenstein = o.meilenstein;
  if (o.tags?.length) body.tags = o.tags;
  if (o.braucht?.length) body.braucht = o.braucht;
  if (o.plan !== undefined) body.plan = o.plan.trim();
  if (o.next !== undefined) body.next = o.next.replace(/\s+/g, ' ').trim();
  if (o.trotzdem !== undefined) body.trotzdem = o.trotzdem.replace(/\s+/g, ' ').trim();
  // A likely duplicate comes back as 409 with the candidates: shown, so the agent edits one of them.
  let res: Awaited<ReturnType<AgentDeps['request']>>;
  try {
    res = await deps.request(deps.ctx, { method: 'POST', path: '/api/board/karte', body });
  } catch (err) {
    return ntaskFail(deps, `Codeman nicht erreichbar: ${String((err as Error)?.message ?? err)}`, 'intern');
  }
  const aehnlich = (res.json as { data?: { aehnlich?: AehnlicheKarteView[] } } | undefined)?.data?.aehnlich;
  if (res.status === 409 && Array.isArray(aehnlich)) return dublette(deps, aehnlich);
  if (!res.json?.success) return ntaskFail(deps, describeFailure(res), artFor(res.status));
  const r = { data: res.json.data as { task: string; neu: boolean; projekt?: string } };
  if (bezuege.length) {
    // The card's project: the one given, else what the board put it in.
    const projekt = o.projekt ?? r.data.projekt;
    const pr = await projektOrStandard(deps, projekt);
    if ('code' in pr) return pr.code;
    for (const b of bezuege) {
      const x = await ntaskCall<unknown>(deps, {
        method: 'POST',
        path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/beziehung`,
        body: { von: `karte:${r.data.task}`, art: b.art, nach: b.nach },
      });
      if ('code' in x) return x.code;
    }
  }
  return ntaskShow(deps, r.data.task, r.data.neu ? 'neue Karte' : 'gibt es schon');
}

interface AehnlicheKarteView {
  task: string;
  titel: string;
  abt: string | null;
  status: string;
  wert: number;
}

/** `board neu` found similar open cards: list them and say what to do instead (exit 4). */
function dublette(deps: AgentDeps, aehnlich: AehnlicheKarteView[]): number {
  const msg =
    'Es gibt schon ähnliche offene Karten. Bearbeite eine davon (codeman agent board bearbeiten <task> --titel/--text) oder lösche die alte (codeman agent board loeschen <task> --grund). Nur wenn es wirklich etwas anderes ist: codeman agent board neu … --trotzdem "<grund>"';
  if (deps.json) {
    deps.io.out(JSON.stringify({ fehler: msg, art: 'verweigert', aehnlich }));
    return BOARD_EXIT.refused;
  }
  deps.io.err(palette.err(`${GLYPH.fail} ${msg}`));
  for (const a of aehnlich)
    deps.io.err(
      `  ${a.task.slice(0, 8)}  ${a.status.padEnd(7)} ${(a.abt ?? '-').padEnd(12)} ${Math.round(a.wert * 100)}%  ${a.titel}`
    );
  return BOARD_EXIT.refused;
}

/** `board bearbeiten`: change an old card instead of making a new one (title, text, department, owner). */
export async function agentBoardBearbeiten(
  deps: AgentDeps,
  task: string,
  o: { titel?: string; text?: string; abteilung?: string; owner?: string }
): Promise<number> {
  const body: Record<string, unknown> = {};
  if (o.titel !== undefined) {
    const t = o.titel.replace(/\s+/g, ' ').trim();
    if (!t || t.length > 200) return ntaskFail(deps, '--titel: 1-200 Zeichen', 'eingabe');
    body.titel = t;
  }
  if (o.text !== undefined) {
    const t = o.text.trim();
    if (!t || t.length > 2000) return ntaskFail(deps, '--text: 1-2000 Zeichen', 'eingabe');
    body.text = t;
  }
  if (o.abteilung !== undefined) {
    if (!KEY_LIKE.test(o.abteilung))
      return ntaskFail(deps, `--abteilung ${o.abteilung}: eine Abteilung, z.B. welt`, 'eingabe');
    body.abt = o.abteilung;
  }
  if (o.owner !== undefined && !/^[0-9a-f-]{8,36}$/.test(o.owner))
    return ntaskFail(deps, `--owner ${o.owner}: eine Session-Id (8 Zeichen oder voll)`, 'eingabe');
  if (!Object.keys(body).length && o.owner === undefined)
    return ntaskFail(deps, 'nichts zu ändern: --titel, --text, --abteilung oder --owner', 'eingabe');
  const id = encodeURIComponent(task);
  if (Object.keys(body).length) {
    const r = await ntaskCall<unknown>(deps, { method: 'POST', path: `/api/board/${id}/bearbeiten`, body });
    if ('code' in r) return r.code;
  }
  if (o.owner !== undefined) {
    const r = await ntaskCall<unknown>(deps, {
      method: 'POST',
      path: `/api/board/${id}/zustaendig`,
      body: { session: o.owner },
    });
    if ('code' in r) return r.code;
  }
  return ntaskShow(deps, task, 'geändert (alte Fassung im Protokoll)');
}

/** `board loeschen`: an obsolete or doubled card leaves lists, tree and counts; its lines stay. */
export async function agentBoardLoeschen(deps: AgentDeps, task: string, grund: string): Promise<number> {
  const g = grund.replace(/\s+/g, ' ').trim();
  if (!g || g.length > 300) return ntaskFail(deps, '--grund: 1-300 Zeichen, warum die Karte weg kann', 'eingabe');
  const r = await ntaskCall<{ task: string }>(deps, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(task)}/loeschen`,
    body: { grund: g },
  });
  if ('code' in r) return r.code;
  if (deps.json) deps.io.out(JSON.stringify({ ok: true, ergebnis: { uuid: r.data.task, status: 'deleted' } }));
  else out(deps, `ok gelöscht: ${r.data.task.slice(0, 8)} (Protokoll bleibt)`);
  return BOARD_EXIT.ok;
}

export interface BoardEntscheidOptions {
  projekt?: string;
  zitat?: string;
  quelle?: string;
  datum?: string;
  art?: string;
  bezug?: string[];
  bulk?: string;
  trocken?: boolean;
  cwd?: string;
  readFile?: (p: string) => string;
}

/** The project of a call: `--projekt`, else the board's standard one; or the exit code. */
async function projektOrStandard(deps: AgentDeps, projekt?: string): Promise<{ projekt: string } | { code: number }> {
  let p = projekt?.trim();
  if (!p) {
    const l = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
    p = (l.json?.data as { standard?: string } | undefined)?.standard;
    if (!l.json?.success || !p) return { code: failWith(deps, describeFailure(l), codeFor(l.status)) };
  }
  if (!KEY_LIKE.test(p))
    return { code: failWith(deps, `--projekt ${p}: ein Projektschlüssel wie neon`, BOARD_EXIT.refused) };
  return { projekt: p };
}

/**
 * `board entscheid`: record one of Joe's decisions word for word with where he said it; or with
 * `--bulk <datei> --trocken` check a candidate file against the project's decisions (writes
 * nothing; the real run is a Joe script with a backup).
 */
export async function agentBoardEntscheid(deps: AgentDeps, o: BoardEntscheidOptions): Promise<number> {
  if (o.bulk !== undefined) {
    if (o.zitat !== undefined || o.quelle !== undefined)
      return failWith(
        deps,
        '--bulk liest eine Datei; --zitat/--quelle gehören zum einzelnen Eintrag',
        BOARD_EXIT.refused
      );
    if (!o.trocken)
      return failWith(
        deps,
        '--bulk nur mit --trocken: den echten Lauf macht Joe per Skript (mit Sicherung vorher)',
        BOARD_EXIT.refused
      );
    const abs = resolvePath(o.cwd ?? process.cwd(), o.bulk);
    let text: string;
    try {
      text = (o.readFile ?? ((x: string) => readFileSync(x, 'utf8')))(abs);
    } catch (err) {
      return failWith(
        deps,
        `--bulk ${abs}: nicht lesbar (${String((err as Error)?.message ?? err)})`,
        BOARD_EXIT.refused
      );
    }
    const pr = await projektOrStandard(deps, o.projekt);
    if ('code' in pr) return pr.code;
    const r = await deps.request(deps.ctx, {
      method: 'GET',
      path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/entscheide?limit=10000`,
    });
    if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
    const vorhanden = (r.json.data as { entscheide: Entscheid[] }).entscheide;
    const { bericht } = bulkPruefen(text.split('\n'), vorhanden);
    if (deps.json) {
      deps.io.out(JSON.stringify({ projekt: pr.projekt, datei: abs, ...bericht }, null, 2));
      return BOARD_EXIT.ok;
    }
    const unbelegt = bericht.neu.filter((x) => !x.belegt).length;
    deps.io.out(
      `${GLYPH.ok} Trockenlauf ${abs} → Projekt ${pr.projekt}: ${bericht.neu.length} neu (davon ${unbelegt} als Vorschlag, unbelegt), ${bericht.schonDa.length} schon da, ${bericht.abgelehnt.length} abgelehnt. Nichts geschrieben.`
    );
    const gruende = new Map<string, number>();
    for (const a of bericht.abgelehnt) gruende.set(a.grund, (gruende.get(a.grund) ?? 0) + 1);
    for (const [g, n] of [...gruende].sort((a, b) => b[1] - a[1])) deps.io.out(`  abgelehnt ×${n}: ${g}`);
    for (const a of bericht.abgelehnt.slice(0, 10))
      deps.io.out(`  Zeile ${a.zeile}${a.id ? ` (${a.id})` : ''}: ${a.grund}`);
    if (bericht.mitFeld.length) {
      deps.io.out(
        `  Hinweis: ${bericht.mitFeld.length} neue nennen ein Feld (punkt:<key>#<feld>). Der Feldsatz des Bereichs wird hier nicht geprüft; ein Feld, das der Bereich nicht hat, markiert nie etwas als veraltet:`
      );
      for (const m of bericht.mitFeld.slice(0, 10))
        deps.io.out(`  Zeile ${m.zeile}${m.id ? ` (${m.id})` : ''}: ${m.bezug.join(', ')}`);
    }
    return BOARD_EXIT.ok;
  }
  const n = normalizeEntscheid({
    wortlaut: o.zitat,
    quelle: o.quelle,
    datum: o.datum,
    art: o.art,
    bezug: o.bezug ?? [],
  });
  if ('error' in n) return failWith(deps, n.error, BOARD_EXIT.refused);
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/entscheid`,
    body: n,
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { entscheid: Entscheid; neu: boolean };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else {
    // The id first, so a chain (`ersetzt`) or a --joe-ref can name it without a lookup (Welt via BK d680d0d3).
    deps.io.out(
      `${GLYPH.ok} entscheid:${d.entscheid.id} ${d.neu ? 'erfasst' : 'gab es schon'} (${pr.projekt}, ${d.entscheid.art}, ${d.entscheid.quelle}): „${d.entscheid.wortlaut.slice(0, 80)}“`
    );
    deps.io.out(
      `  Ersetzt sie eine ältere: codeman agent board beziehung entscheid:${d.entscheid.id} ersetzt entscheid:<alt>`
    );
  }
  return BOARD_EXIT.ok;
}

/** `board punkt`: set a point of the project (Joe, the coordinator, the area's lead). */
export async function agentBoardPunkt(
  deps: AgentDeps,
  o: {
    key: string;
    name: string;
    projekt?: string;
    art?: string;
    bereich?: string;
    eltern?: string;
    zustand?: string;
    ort?: string;
    quelle?: string;
    /** A topic (milestone or sub-point with its own text). */
    thema?: boolean;
    /** `--kein-thema`: sends `thema: false` (a point that was a topic stops being one; profile and topic lines stay in the files). */
    keinThema?: boolean;
    /** Words the topic is known by; `-` alone clears them, unsent leaves them. */
    alias?: string[];
    /** Joe's words as references (entscheid:<id>, kommentar:<id>, klick:<id>); `-` alone clears them. */
    joeRef?: string[];
  }
): Promise<number> {
  const key = o.key.trim().toLowerCase();
  if (!PUNKT_KEY_RE.test(key)) return failWith(deps, `${o.key}: a-z, 0-9, . _ -, z.B. lv-06-hafen`, BOARD_EXIT.refused);
  if (o.art !== undefined && !PUNKT_ARTEN.includes(o.art as never))
    return failWith(deps, `--art: ${PUNKT_ARTEN.join(', ')}`, BOARD_EXIT.refused);
  const body: Record<string, unknown> = { key, name: o.name.replace(/\s+/g, ' ').trim() };
  for (const k of ['art', 'bereich', 'eltern', 'zustand', 'quelle'] as const) if (o[k] !== undefined) body[k] = o[k];
  if (o.ort !== undefined) {
    const [x, y, karte] = o.ort.split(',').map((v) => v.trim());
    if (!karte || !Number.isFinite(Number(x)) || !Number.isFinite(Number(y)))
      return failWith(deps, '--ort x,y,karte, z.B. -509,454.5,nk_konzept', BOARD_EXIT.refused);
    body.ort = { x: Number(x), y: Number(y), karte };
  }
  if (o.thema && o.keinThema) return failWith(deps, '--thema und --kein-thema zugleich geht nicht', 2);
  if (o.thema) body.thema = true;
  else if (o.keinThema) body.thema = false;
  // A lone `-` empties the list; unsent leaves what is there.
  for (const [opt, feld] of [
    [o.alias, 'alias'],
    [o.joeRef, 'joe'],
  ] as const) {
    if (opt === undefined) continue;
    if (opt.includes('-') && opt.length > 1)
      return failWith(
        deps,
        `--${feld === 'joe' ? 'joe-ref' : 'alias'} -: allein angeben, um die Liste zu leeren`,
        BOARD_EXIT.refused
      );
    body[feld] = opt.length === 1 && opt[0] === '-' ? [] : opt;
  }
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const r = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/punkt`,
    body,
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  const d = r.json.data as { punkt: Punkt; neu: boolean; warnungen?: string[] };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else {
    deps.io.out(
      `${GLYPH.ok} ${d.neu ? 'Punkt angelegt' : 'Punkt aktualisiert'}: ${d.punkt.key} „${d.punkt.name}“ (${pr.projekt}${d.punkt.bereich ? `, ${d.punkt.bereich}` : ''}${d.punkt.zustand ? `, ${d.punkt.zustand}` : ''}${d.punkt.thema ? ', Thema' : ''})`
    );
    for (const w of d.warnungen ?? []) deps.io.out(`${GLYPH.warn} ${w}`);
  }
  return BOARD_EXIT.ok;
}

/** `board weg`: write a path through the project tree, or take it back (`board weg <key> -`). */
export async function agentBoardWeg(
  deps: AgentDeps,
  o: {
    key: string;
    name: string;
    projekt?: string;
    /** In the order given; a side trip names the step it returns from by standing after it. */
    schritte: { knoten: string; abstecher?: boolean }[];
    ziel?: string;
  }
): Promise<number> {
  const key = o.key.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(key))
    return failWith(deps, `${o.key}: a-z, 0-9, _ -, höchstens 40 Zeichen, z.B. grundkurs-verkehr`, BOARD_EXIT.refused);
  const loeschen = o.name.trim() === '-';
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const base = `/api/board/projekt/${encodeURIComponent(pr.projekt)}/weg`;
  if (loeschen) {
    if (o.schritte.length || o.ziel)
      return failWith(deps, '`codeman agent board weg <key> -` nimmt keine Schritte', BOARD_EXIT.refused);
    const r = await deps.request(deps.ctx, { method: 'POST', path: base, body: { key, loesch: true } });
    if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
    if (deps.json) deps.io.out(JSON.stringify(r.json.data));
    else deps.io.out(`${GLYPH.ok} Weg ${key} weggenommen (${pr.projekt})`);
    return BOARD_EXIT.ok;
  }
  if (o.schritte.length < 2)
    return failWith(deps, 'mindestens zwei --schritt (ein --abstecher zählt mit)', BOARD_EXIT.refused);
  const body: Record<string, unknown> = {
    key,
    name: o.name.replace(/\s+/g, ' ').trim(),
    schritte: o.schritte.map((s) => ({ knoten: s.knoten, ...(s.abstecher ? { abstecher: true } : {}) })),
  };
  if (o.ziel) body.ziel = o.ziel;
  const r = await deps.request(deps.ctx, { method: 'POST', path: base, body });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  const d = r.json.data as { key: string; name: string; schritte: number; ziel: string | null; neu: boolean };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else
    deps.io.out(
      `${GLYPH.ok} ${d.neu ? 'Weg angelegt' : 'Weg aktualisiert'}: ${d.key} „${d.name}“, ${d.schritte} Schritte${d.ziel ? `, Ziel ${d.ziel}` : ''} (${pr.projekt})`
    );
  return BOARD_EXIT.ok;
}

/**
 * The stretches of a level out of the generator's `L<n>.level.json` (field `sections`): per section
 * `von` = at.m, `bis` = at.m + len_m (metres along the track), `art` = gen.pattern (U, B, E; an
 * unknown pattern stays as it is, at most 12 characters), `name` = id, `thema` from `themen`
 * (pattern → point key; without it none). The board's own form ({von, bis, art, name?, thema?}, as a
 * list or under `abschnitte`) is read as it is. Stretches that overlap are refused: nothing is sent.
 */
export function abschnitteAusBericht(
  json: unknown,
  themen: Readonly<Record<string, string>> = {}
): { abschnitte: Record<string, unknown>[] } | { error: string } {
  const obj = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  const generator = obj && Array.isArray(obj.sections);
  const liste = Array.isArray(json) ? json : generator ? obj!.sections : obj?.abschnitte;
  if (!Array.isArray(liste))
    return { error: 'Die Datei hat weder sections (Generator) noch abschnitte und ist auch keine Liste.' };
  const out: Record<string, unknown>[] = [];
  for (const [i, r] of liste.entries()) {
    const o = r && typeof r === 'object' && !Array.isArray(r) ? (r as Record<string, unknown>) : {};
    let von: unknown;
    let bis: unknown;
    let art: unknown;
    let name: unknown;
    if (generator) {
      const m = (o.at as { m?: unknown } | undefined)?.m;
      von = m;
      bis = typeof m === 'number' && typeof o.len_m === 'number' ? m + o.len_m : undefined;
      art = (o.gen as { pattern?: unknown } | undefined)?.pattern;
      name = o.id;
    } else {
      von = o.von;
      bis = o.bis;
      art = o.art;
      name = o.name;
    }
    if (typeof von !== 'number' || typeof bis !== 'number' || typeof art !== 'string' || !art)
      return {
        error: generator
          ? `Abschnitt ${i + 1}: at.m, len_m (Zahlen) und gen.pattern (Text) fehlen oder haben ein anderes Format.`
          : `Abschnitt ${i + 1}: von, bis (Zahlen) und art (Text) fehlen oder haben ein anderes Format.`,
      };
    const thema = generator ? themen[art] : typeof o.thema === 'string' ? o.thema : undefined;
    out.push({
      von,
      bis: Math.round(bis * 1000) / 1000,
      art,
      ...(typeof name === 'string' && name ? { name } : {}),
      ...(thema ? { thema } : {}),
    });
  }
  // No two stretches share ground (touching at a point is fine).
  const sorted = [...out].sort((a, b) => (a.von as number) - (b.von as number));
  for (let i = 1; i < sorted.length; i++) {
    if ((sorted[i].von as number) < (sorted[i - 1].bis as number))
      return {
        error: `Die Abschnitte ${String(sorted[i - 1].name ?? sorted[i - 1].art)} (bis ${String(sorted[i - 1].bis)} m) und ${String(sorted[i].name ?? sorted[i].art)} (ab ${String(sorted[i].von)} m) überlappen sich. Es wurde nichts gesendet.`,
      };
  }
  return { abschnitte: out };
}

/** `--thema U=brems-slalom,B=...`: pattern → point key. */
export function parseThemaZuordnung(raw: string | undefined): Record<string, string> | { error: string } {
  const out: Record<string, string> = {};
  for (const part of (raw ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)) {
    const i = part.indexOf('=');
    const art = part.slice(0, i).trim();
    const key = part
      .slice(i + 1)
      .trim()
      .toLowerCase();
    if (i <= 0 || !art || !PUNKT_KEY_RE.test(key))
      return { error: `--thema ${part}: so angeben: U=<punkt>,B=<punkt> (Muster=Punkt-Schlüssel)` };
    out[art] = key;
  }
  return out;
}

/** `board abschnitte <level-key> --datei <bericht.json>`: the stretches of a level for the level's profile. */
export async function agentBoardAbschnitte(
  deps: AgentDeps,
  o: { level: string; datei: string; projekt?: string; thema?: string; readFile?: (p: string) => string; cwd?: string }
): Promise<number> {
  const key = o.level.trim().toLowerCase();
  if (!PUNKT_KEY_RE.test(key)) return failWith(deps, `${o.level}: der key des Levels, z.B. lv-07`, BOARD_EXIT.refused);
  const abs = resolvePath(o.cwd ?? process.cwd(), o.datei);
  let json: unknown;
  try {
    json = JSON.parse((o.readFile ?? ((x: string) => readFileSync(x, 'utf8')))(abs));
  } catch (err) {
    return failWith(deps, `${abs}: ${err instanceof Error ? err.message : String(err)}`, BOARD_EXIT.refused);
  }
  const themen = parseThemaZuordnung(o.thema);
  if ('error' in themen) return failWith(deps, themen.error, BOARD_EXIT.refused);
  const a = abschnitteAusBericht(json, themen);
  if ('error' in a) return failWith(deps, `${abs}: ${a.error}`, BOARD_EXIT.refused);
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const r = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/meilenstein/${encodeURIComponent(key)}/abschnitte`,
    body: { abschnitte: a.abschnitte },
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  if (deps.json) deps.io.out(JSON.stringify(r.json.data));
  else deps.io.out(`${GLYPH.ok} ${a.abschnitte.length} Abschnitte für ${key} gespeichert (${pr.projekt})`);
  return BOARD_EXIT.ok;
}

/**
 * `board punkt-kommentar ls|gesehen|erledigt|hinweis <key> …`: Joe's comments and change requests on a point (a level, or
 * since G0b any milestone with an area)
 * (levelseite-plan §4.4) and the lead's blue "i" hints. The board changes nothing itself: whoever acts on a
 * change request does it and reports back with `erledigt`. `zurueckgezogen` is Joe's undo, never set here.
 */
export async function agentBoardPunktKommentar(
  deps: AgentDeps,
  o: {
    aktion: 'ls' | 'gesehen' | 'erledigt' | 'hinweis';
    /** ls and hinweis name the level; a status needs only the comment's id (the server finds the level). */
    key?: string;
    kid?: string;
    text?: string;
    m?: string;
    bild?: string;
    merkmal?: string;
    /** C-2: a part of the level concept: spieltyp, kapitel or interessant-<8 hex>. */
    konzept?: string;
    alle?: boolean;
    projekt?: string;
  }
): Promise<number> {
  const key = (o.key ?? '').trim().toLowerCase();
  if ((o.aktion === 'ls' || o.aktion === 'hinweis') && !PUNKT_KEY_RE.test(key))
    return failWith(deps, `${o.key ?? ''}: der key des Punkts, z.B. lv-07 oder st-autobahn`, BOARD_EXIT.refused);
  const kid = (o.kid ?? '').trim().toLowerCase();
  if ((o.aktion === 'gesehen' || o.aktion === 'erledigt') && !/^[0-9a-f]{8}(-[0-9a-f-]{0,27})?$/.test(kid))
    return failWith(
      deps,
      `${o.kid ?? ''}: die Kommentar-Id (mindestens 8 Zeichen); nichts wurde geändert`,
      BOARD_EXIT.refused
    );
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const base = `/api/board/projekt/${encodeURIComponent(pr.projekt)}/meilenstein/${encodeURIComponent(key)}`;
  if (o.aktion === 'ls') {
    const r = await deps.request(deps.ctx, { method: 'GET', path: `${base}/kommentare${o.alle ? '?alle=1' : ''}` });
    if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
    const liste = ((r.json.data as { kommentare?: Record<string, unknown>[] }).kommentare ?? []) as {
      id: string;
      typ: string;
      status: string;
      text: string;
      anker: KommentarAnker;
      ort?: string;
      autor: { name: string };
      antwort?: string;
      zeichnung?: unknown;
      zeichnungInfo?: { striche: number; x: [number, number]; y: [number, number] };
    }[];
    if (deps.json) deps.io.out(JSON.stringify(liste));
    else if (!liste.length) deps.io.out(`${GLYPH.ok} ${key}: keine ${o.alle ? '' : 'offenen '}Kommentare`);
    else
      for (const k of liste)
        deps.io.out(
          `${k.id.slice(0, 8)} ${k.typ} ${k.ort ?? ankerText(k.anker, null)} [${k.status}] ${k.autor.name}: ${k.text.replace(/\s+/g, ' ')}` +
            (k.zeichnungInfo
              ? ` (mit Zeichnung: ${k.zeichnungInfo.striche} ${k.zeichnungInfo.striche === 1 ? 'Strich' : 'Striche'}, Bereich x ${k.zeichnungInfo.x[0]}–${k.zeichnungInfo.x[1]} %, y ${k.zeichnungInfo.y[0]}–${k.zeichnungInfo.y[1]} %)`
              : '') +
            (k.antwort ? ` | Antwort: ${k.antwort}` : '')
        );
    return BOARD_EXIT.ok;
  }
  if (o.aktion === 'hinweis') {
    const text = (o.text ?? '').trim();
    if (!text) return failWith(deps, 'hinweis: der Satz fehlt', BOARD_EXIT.refused);
    // At most one place; none = a hint on the whole point (C-2, anchor `punkt`).
    if ([o.m, o.bild, o.merkmal, o.konzept].filter((v) => v !== undefined).length > 1)
      return failWith(
        deps,
        'hinweis: höchstens eines von --m <Meter>, --bild <Bild-Id>, --merkmal <Feld> oder --konzept <Feld>; ohne Option gilt der Hinweis dem ganzen Punkt',
        BOARD_EXIT.refused
      );
    let anker: Record<string, unknown>;
    if (o.konzept !== undefined) {
      if (!/^(spieltyp|kapitel|interessant-[0-9a-f]{8})$/.test(o.konzept))
        return failWith(
          deps,
          `--konzept ${o.konzept}: spieltyp, kapitel oder interessant-<8 Hex-Zeichen> (der Teil des Konzepts)`,
          BOARD_EXIT.refused
        );
      anker = { teil: 'konzept', ref: o.konzept };
    } else if (o.m === undefined && o.bild === undefined && o.merkmal === undefined) {
      anker = { teil: 'punkt' };
    } else if (o.m !== undefined) {
      if (!/^\d{1,6}(\.\d+)?$/.test(o.m)) return failWith(deps, `--m ${o.m}: eine Zahl in Metern`, BOARD_EXIT.refused);
      anker = { teil: 'karte', m: Number(o.m) };
    } else if (o.merkmal !== undefined) {
      if (!/^[a-z_]{1,20}$/.test(o.merkmal))
        return failWith(
          deps,
          `--merkmal ${o.merkmal}: der Schlüssel eines Feldes, z.B. leitplanken`,
          BOARD_EXIT.refused
        );
      anker = { teil: 'merkmal', ref: o.merkmal };
    } else anker = { teil: 'bild', bild: o.bild };
    const r = await deps.request(deps.ctx, { method: 'POST', path: `${base}/hinweis`, body: { text, anker } });
    if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
    if (deps.json) deps.io.out(JSON.stringify(r.json.data));
    else deps.io.out(`${GLYPH.ok} Hinweis an ${key} gespeichert (${pr.projekt})`);
    return BOARD_EXIT.ok;
  }
  const body: Record<string, unknown> = { status: o.aktion };
  if (o.text?.trim()) body.text = o.text.trim();
  const r = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/kommentar/${encodeURIComponent(kid)}/status`,
    body,
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  if (deps.json) deps.io.out(JSON.stringify(r.json.data));
  else
    deps.io.out(
      `${GLYPH.ok} Kommentar ${kid.slice(0, 8)}${(r.json.data as { key?: string } | undefined)?.key ? ` an ${(r.json.data as { key: string }).key}` : ''}: ${o.aktion}`
    );
  return BOARD_EXIT.ok;
}

/**
 * `board look <punkt-key> kandidat|offen [satz…] [--bild <id>]`: the look stage of a point whose page has one (G2a). A
 * candidate is a picture of the point the lead puts up for Joe (`--bild` is required, one of the point's own); `offen`
 * puts the stage back to open (no picture). The approval is Joe's alone, in the board: this verb never sets it.
 */
export async function agentBoardLook(
  deps: AgentDeps,
  o: {
    key: string;
    stufe: string;
    text?: string;
    /** One picture id, or several (`--bild` repeated, up to MAX_KANDIDAT_BILDER). */
    bild?: string | string[];
    projekt?: string;
    /** The state of the pictures (S2b, the options of `board abnahme`, here `<bild-id>` instead of `<datei>`): a picture that has its own stored state needs none. */
    sha?: string;
    ohneStand?: string;
    stand?: string[];
    ohneStandFuer?: string[];
    dev?: string;
    git?: GitRunner;
    now?: () => Date;
    cwd?: string;
  }
): Promise<number> {
  const key = (o.key ?? '').trim().toLowerCase();
  if (!PUNKT_KEY_RE.test(key))
    return failWith(deps, `${o.key ?? ''}: der key des Punkts, z.B. st-autobahn`, BOARD_EXIT.refused);
  if (o.stufe === 'abgenommen')
    return failWith(
      deps,
      'abgenommen: Das macht nur Joe im Board, mit einem Bild. Du schlägst ein Bild als „kandidat“ vor.',
      BOARD_EXIT.refused
    );
  if (o.stufe !== 'kandidat' && o.stufe !== 'offen')
    return failWith(deps, `${o.stufe}: kandidat (Bild vorschlagen) oder offen (zurück auf offen)`, BOARD_EXIT.refused);
  const bilder = (Array.isArray(o.bild) ? o.bild : o.bild === undefined ? [] : [o.bild])
    .map((b) => b.trim().toLowerCase())
    .filter(Boolean);
  if (o.stufe === 'kandidat' && !bilder.length)
    return failWith(
      deps,
      'kandidat: --bild <id> fehlt (die Id eines Bildes dieses Punkts, aus dem Steckbrief)',
      BOARD_EXIT.refused
    );
  const schlecht = bilder.find((b) => !UUID_RE.test(b));
  if (o.stufe === 'kandidat' && schlecht !== undefined)
    return failWith(deps, `--bild ${schlecht.slice(0, 40)}: die Id eines Bildes dieses Punkts`, BOARD_EXIT.refused);
  if (o.stufe === 'kandidat' && bilder.length > MAX_KANDIDAT_BILDER)
    return failWith(deps, `höchstens ${MAX_KANDIDAT_BILDER} Bilder je Kandidat (jetzt ${bilder.length})`, RC_AUFRUF);
  if (o.stufe === 'kandidat' && new Set(bilder).size !== bilder.length)
    return failWith(deps, '--bild: dasselbe Bild zweimal', RC_AUFRUF);
  if (o.stufe === 'offen' && bilder.length)
    return failWith(deps, 'offen: ohne --bild (es gibt dann kein Kandidatenbild)', BOARD_EXIT.refused);
  const standOpts =
    o.sha !== undefined ||
    o.ohneStand !== undefined ||
    o.stand?.length ||
    o.ohneStandFuer?.length ||
    o.dev !== undefined;
  if (o.stufe === 'offen' && standOpts)
    return failWith(deps, 'offen: ohne --sha, --stand und --ohne-stand (es gibt kein Bild)', RC_AUFRUF);
  if (o.dev !== undefined && o.sha === undefined && !(o.stand ?? []).length)
    return failWith(deps, '--dev needs --sha', RC_AUFRUF);
  // The state of each picture handed in at the candidate: a picture that has its own stored state (from its upload) needs none, and the
  // server has the last word on it (a picture without any, and a contradiction, are its 400). Nothing is read from a file here.
  let angaben = new Map<string, BildAngabe>();
  const cwd = o.cwd ?? process.cwd();
  const pfade = bilder.map((b) => resolvePath(cwd, b));
  if (o.stufe === 'kandidat') {
    const st = await loeseBildStaende({
      dateien: pfade,
      sha: o.sha,
      ohneStand: o.ohneStand,
      stand: o.stand,
      ohneStandFuer: o.ohneStandFuer,
      dev: o.dev,
      cwd,
      git: o.git,
      now: o.now,
      sidecar: { lies: () => ({ art: 'keins' }) },
      hinweis: (d) => d,
      pflicht: async () => false,
    });
    if ('error' in st) return failWith(deps, st.error, st.rc);
    angaben = st.angaben;
  }
  const text = (o.text ?? '').trim();
  if (text.length > 300 || /[\r\n]/.test(text))
    return failWith(deps, 'Der Satz: eine Zeile, höchstens 300 Zeichen', BOARD_EXIT.refused);
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const r = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/meilenstein/${encodeURIComponent(key)}/look`,
    body: {
      stufe: o.stufe,
      ...(o.stufe === 'kandidat'
        ? { bild: bilder[0], bilder: bilder.map((b, i) => ({ bild: b, ...(angaben.get(pfade[i]) ?? {}) })) }
        : {}),
      ...(text ? { text } : {}),
    },
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  if (deps.json) deps.io.out(JSON.stringify(r.json.data));
  else
    deps.io.out(
      `${GLYPH.ok} ${key}: Look ${o.stufe === 'kandidat' ? `Kandidat vorgeschlagen${bilder.length > 1 ? ` (${bilder.length} Bilder)` : ''}` : 'wieder offen'} (${pr.projekt})`
    );
  return BOARD_EXIT.ok;
}

/** The type a drawing view or original may have, with its file ending and the bytes its first bytes must show. */
const ZEICHNUNG_TYPEN: Record<string, { ext: string; kopf: (b: Buffer) => boolean }> = {
  'image/png': { ext: 'png', kopf: (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) },
  'image/jpeg': { ext: 'jpg', kopf: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': {
    ext: 'webp',
    kopf: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  },
};

/**
 * `board punkt-kommentar zeichnung <kid> [ziel] [--original] [--force]`: saves the rendered view of a drawing (or the
 * original picture) from the API into a local file, so it works on any host. The ending comes from the checked type,
 * never from the name asked for. Without `--force` an existing file is never touched (`wx`); with it the file is
 * written beside and renamed over, and never through a symbolic link.
 */
export async function agentBoardPunktKommentarZeichnung(
  deps: AgentDeps,
  o: { kid: string; ziel?: string; original?: boolean; force?: boolean; projekt?: string; cwd?: string }
): Promise<number> {
  const kid = o.kid.trim().toLowerCase();
  if (!/^[0-9a-f]{8}(-[0-9a-f-]{0,27})?$/.test(kid))
    return failWith(
      deps,
      `${o.kid}: die Kommentar-Id (mindestens 8 Zeichen); nichts wurde geschrieben`,
      BOARD_EXIT.refused
    );
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const r = await deps.request(deps.ctx, {
    method: 'GET',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/kommentar/${encodeURIComponent(kid)}/bild`,
    ...(o.original ? { query: { original: 1 } } : {}),
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  const d = r.json.data as { mime?: string; data?: string; id?: string } | undefined;
  const typ = d?.mime ? ZEICHNUNG_TYPEN[d.mime] : undefined;
  const bytes = typeof d?.data === 'string' ? Buffer.from(d.data, 'base64') : null;
  if (!typ || !bytes || !bytes.length || !typ.kopf(bytes))
    return failWith(
      deps,
      'Die Datei ist kein PNG, JPEG oder WEBP (der Typ stimmt nicht mit den Bytes). Nichts geschrieben.',
      BOARD_EXIT.refused
    );
  const stamm = o.original ? 'original' : 'zeichnung';
  const roh = o.ziel?.trim() ? o.ziel.trim() : `${stamm}-${kid.slice(0, 8)}`;
  const mitte = roh.replace(/\.(png|jpe?g|webp)$/i, '');
  const ziel = resolvePath(o.cwd ?? process.cwd(), `${mitte}.${typ.ext}`);
  try {
    if (!o.force) {
      writeFileSync(ziel, bytes, { flag: 'wx', mode: 0o600 });
    } else {
      let vorhanden = null;
      try {
        vorhanden = lstatSync(ziel);
      } catch {
        /* none yet */
      }
      if (vorhanden?.isSymbolicLink())
        return failWith(
          deps,
          `${ziel} ist ein symbolischer Link; --force schreibt nie durch einen Link. Nichts geschrieben.`,
          BOARD_EXIT.refused
        );
      const tmp = `${ziel}.${randomBytes(6).toString('hex')}.tmp`;
      writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 });
      try {
        renameSync(tmp, ziel);
      } catch (err) {
        rmSync(tmp, { force: true });
        throw err;
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST')
      return failWith(deps, `${ziel} gibt es schon (mit --force ersetzen). Nichts geschrieben.`, BOARD_EXIT.refused);
    return failWith(deps, `${ziel}: ${err instanceof Error ? err.message : String(err)}`, BOARD_EXIT.refused);
  }
  if (deps.json)
    deps.io.out(
      JSON.stringify({ datei: ziel, art: o.original ? 'original' : 'ansicht', typ: d?.mime, bytes: bytes.length })
    );
  else deps.io.out(`${GLYPH.ok} ${o.original ? 'Original' : 'Ansicht (vom Browser erzeugt)'}: ${ziel}`);
  return BOARD_EXIT.ok;
}

/**
 * `board kopie <karte> <kopie-id> --ziel <datei> [--sha256 <64hex>]`: fetches a stored picture of a card (the route the browser uses, the same rights) into a file
 * of the caller's, for the platform's picture check (Nachtrag 1 F3, K7). NEVER overwrites: the bytes go into a temporary file beside the target (`O_EXCL`, 0600), their
 * sha256 is formed from that file, a given `--sha256` must equal it, and only then `link(temp, ziel)` puts them in place (it fails with EEXIST when the target
 * appeared meanwhile) and the temporary file is removed. Exit codes: 0 ok, 1 hash or transport, 2 usage or the target exists, 4 unknown card or copy.
 */
export async function agentBoardKopie(
  deps: AgentDeps,
  o: {
    karte: string;
    kopie: string;
    ziel: string;
    sha256?: string;
    cwd?: string;
    /** Tests: runs between the check "the target is free" and the `link` (the target may appear there). */
    zwischen?: () => void;
  }
): Promise<number> {
  const karte = (o.karte ?? '').trim();
  const kopie = (o.kopie ?? '').trim().toLowerCase();
  if (!/^[0-9a-f-]{4,36}$/i.test(karte)) return failWith(deps, `${karte || '(leer)'}: die Id der Karte`, RC_AUFRUF);
  if (!UUID_RE.test(kopie)) return failWith(deps, `${o.kopie ?? ''}: die Id einer Kopie (UUID)`, RC_AUFRUF);
  if (!o.ziel?.trim()) return failWith(deps, '--ziel <datei> fehlt', RC_AUFRUF);
  if (o.sha256 !== undefined && !/^[0-9a-f]{64}$/i.test(o.sha256))
    return failWith(deps, `--sha256 ${o.sha256}: 64 Hex-Zeichen`, RC_AUFRUF);
  const ziel = resolvePath(o.cwd ?? process.cwd(), o.ziel.trim());
  const gibtEs = (p: string) => {
    try {
      lstatSync(p);
      return true;
    } catch {
      return false;
    }
  };
  if (gibtEs(ziel)) return failWith(deps, `${ziel} gibt es schon (nie überschrieben). Nichts geschrieben.`, RC_AUFRUF);
  const r = await deps.request(deps.ctx, {
    method: 'GET',
    path: `/api/board/${encodeURIComponent(karte)}/kopie/${encodeURIComponent(kopie)}`,
  });
  if (r.status !== 200 || !r.body) {
    // 404: an unknown card or a copy this card does not hold; the exit code of the "refused" family, as the order says.
    if (r.status === 404)
      return failWith(deps, `Karte ${karte}: keine solche Kopie ${kopie.slice(0, 8)}`, BOARD_EXIT.refused);
    return failWith(
      deps,
      r.json ? describeFailure(r) : `HTTP ${r.status}`,
      r.status === 403 ? BOARD_EXIT.refused : BOARD_EXIT.error
    );
  }
  const bytes = r.body;
  const tmp = join(dirname(ziel), `.${basename(ziel)}.${randomBytes(6).toString('hex')}.tmp`);
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    writeFileSync(fd, bytes);
    closeSync(fd);
    fd = null;
    const sha = createHash('sha256').update(readFileSync(tmp)).digest('hex');
    if (o.sha256 && sha !== o.sha256.toLowerCase()) {
      rmSync(tmp, { force: true });
      return failWith(
        deps,
        `Kopie passt nicht: sha256 ${sha}, erwartet ${o.sha256.toLowerCase()}. Nichts geschrieben.`,
        BOARD_EXIT.error
      );
    }
    o.zwischen?.();
    try {
      linkSync(tmp, ziel);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST')
        return failWith(deps, `${ziel} gibt es schon (nie überschrieben). Nichts geschrieben.`, RC_AUFRUF);
      throw err;
    } finally {
      rmSync(tmp, { force: true });
    }
    if (deps.json) deps.io.out(JSON.stringify({ datei: ziel, sha256: sha, bytes: bytes.length, kopie }));
    else deps.io.out(`${GLYPH.ok} Kopie ${kopie.slice(0, 8)} → ${ziel} (sha256 ${sha}, ${bytes.length} Byte)`);
    return BOARD_EXIT.ok;
  } catch (err) {
    if (fd !== null) closeSync(fd);
    try {
      unlinkSync(tmp);
    } catch {
      /* gone already */
    }
    return failWith(deps, `${ziel}: ${err instanceof Error ? err.message : String(err)}`, BOARD_EXIT.error);
  }
}

/**
 * `board spielstand <ereignis> --kopie <id> --status in-dev|bild-passt|bild-weicht|nicht-geprueft|markiert [--dev-sha <40hex>] [--beleg <text>] [--tag <name>]`: the platform
 * reports how far a pick of Joe is in the game (S4). The server decides who may (W3): the lead plattform for the picture reports and `markiert`, that lead or the lead of the
 * department of the card for `in-dev`. The three picture reports need `--dev-sha` (the dev state compared on, K10), `markiert` needs `--tag`. Usage errors are exit 2 before any request.
 */
export async function agentBoardSpielstand(
  deps: AgentDeps,
  o: { ereignis: string; kopie?: string; status?: string; devSha?: string; beleg?: string; tag?: string }
): Promise<number> {
  const ereignis = (o.ereignis ?? '').trim().toLowerCase();
  const kopie = (o.kopie ?? '').trim().toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(ereignis))
    return failWith(
      deps,
      `${o.ereignis ?? ''}: die Id des Ereignisses (ab 8 Zeichen, aus der [Board-Stand]-Zeile)`,
      RC_AUFRUF
    );
  if (!/^[0-9a-f-]{8,36}$/.test(kopie))
    return failWith(deps, '--kopie <id>: die Id des Bildes (ab 8 Zeichen)', RC_AUFRUF);
  const status = o.status ?? '';
  if (!(SPIELSTAND_STATUS as readonly string[]).includes(status))
    return failWith(deps, `--status ${status || '(fehlt)'}: ${SPIELSTAND_STATUS.join(' | ')}`, RC_AUFRUF);
  if (o.devSha !== undefined && !/^[0-9a-f]{40}$/.test(o.devSha))
    return failWith(
      deps,
      `--dev-sha ${o.devSha}: 40 Hex-Zeichen, klein geschrieben (git rev-parse origin/dev)`,
      RC_AUFRUF
    );
  if (istBildStatus(status) && !o.devSha)
    return failWith(
      deps,
      `--status ${status} braucht --dev-sha <40hex>: der Stand von dev, auf dem das Bild verglichen wurde`,
      RC_AUFRUF
    );
  if (status === 'markiert' && !o.tag)
    return failWith(deps, '--status markiert braucht --tag <name>: den Tag, der gesetzt wurde', RC_AUFRUF);
  if (o.tag !== undefined && status !== 'markiert')
    return failWith(deps, '--tag gibt es nur mit --status markiert', RC_AUFRUF);
  if (o.tag !== undefined && !/^[A-Za-z0-9._/@-]{1,120}$/.test(o.tag))
    return failWith(
      deps,
      `--tag ${o.tag.slice(0, 40)}: Buchstaben, Ziffern und . _ / @ - (höchstens 120 Zeichen)`,
      RC_AUFRUF
    );
  if (o.beleg !== undefined && (o.beleg.length > 300 || /[\r\n]/.test(o.beleg)))
    return failWith(deps, '--beleg: eine Zeile, höchstens 300 Zeichen', RC_AUFRUF);
  const r = await deps.request(deps.ctx, {
    method: 'POST',
    path: '/api/board/spielstand',
    body: {
      ereignis,
      kopie,
      status,
      ...(o.devSha ? { devSha: o.devSha } : {}),
      ...(o.beleg?.trim() ? { beleg: o.beleg.trim() } : {}),
      ...(o.tag ? { tag: o.tag } : {}),
    },
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  const d = r.json.data as { zustand?: string | null } | undefined;
  if (deps.json) deps.io.out(JSON.stringify(r.json.data));
  else
    deps.io.out(
      `${GLYPH.ok} Spielstand ${ereignis.slice(0, 8)}/${kopie.slice(0, 8)}: ${status}${d?.zustand ? ` (jetzt: ${d.zustand})` : ''}`
    );
  return BOARD_EXIT.ok;
}

/** Where the lead's wiki lives; the CLI reads it, the service never does. */
export const WIKI_ROOT = '/home/j/wiki';
const WIKI_AUSZUG_MAX = 4000;
const WIKI_DATEI_MAX = 2 * 1024 * 1024;

export interface WikiAuszugDaten {
  pfad: string;
  abschnitt: string;
  text: string;
  sha256: string;
  mtime: string;
  seitenStatus?: string;
  gekuerzt: boolean;
}

/**
 * One section of a wiki page: `<pfad>#<abschnitt>` below `root`. The page must be a real file
 * under the real root (symlinks are resolved, `..` is refused), nothing is written. The section
 * runs from its heading to the next heading of the same or a higher level, at most 4000 characters.
 */
export function leseWikiAuszug(root: string, ref: string): WikiAuszugDaten | { error: string } {
  const hash = ref.indexOf('#');
  const pfad = (hash < 0 ? ref : ref.slice(0, hash)).trim();
  const abschnitt = hash < 0 ? '' : ref.slice(hash + 1).trim();
  if (
    !pfad ||
    pfad.startsWith('/') ||
    pfad.includes('\\') ||
    pfad.split('/').some((x) => x === '..' || x === '.' || x === '')
  )
    return { error: `${pfad || '(leer)'}: der Pfad ist relativ zum Wiki, ohne .. und ohne leere Teile` };
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  if (/[\u0000-\u001f\u007f]/.test(pfad) || !/\.md$/i.test(pfad))
    return { error: `${pfad}: eine Markdown-Seite (.md)` };
  let echt: string;
  let wurzel: string;
  try {
    wurzel = realpathSync(root);
    echt = realpathSync(join(root, pfad));
  } catch {
    return { error: `${pfad}: die Seite gibt es nicht` };
  }
  if (echt !== wurzel && !echt.startsWith(wurzel + sep)) return { error: `${pfad}: liegt nicht unter ${root}` };
  const st = statSync(echt);
  if (!st.isFile() || st.size > WIKI_DATEI_MAX) return { error: `${pfad}: keine Datei oder größer als 2 MB` };
  const roh = readFileSync(echt);
  const sha256 = createHash('sha256').update(roh).digest('hex');
  let seite = roh.toString('utf8').replace(/\r\n/g, '\n');
  let seitenStatus: string | undefined;
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(seite);
  if (fm) {
    const m = /^status:\s*(.+)$/im.exec(fm[1]);
    if (m)
      seitenStatus = m[1]
        .trim()
        .replace(/^["']|["']$/g, '')
        .slice(0, 60);
    seite = seite.slice(fm[0].length);
  }
  const zeilen = seite.split('\n');
  let von = 0;
  let stufe = 0;
  if (abschnitt) {
    const gesucht = abschnitt.toLowerCase();
    let inCode = false;
    const idx = zeilen.findIndex((z) => {
      if (/^\s*```/.test(z)) inCode = !inCode;
      const m = !inCode && /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(z);
      return !!m && m[2].trim().toLowerCase() === gesucht;
    });
    if (idx < 0) {
      const uebersicht = zeilen
        .filter((z) => /^#{1,6}\s/.test(z))
        .slice(0, 10)
        .map((z) => z.replace(/^#+\s+/, ''));
      return { error: `${pfad}: keine Überschrift „${abschnitt}“ (vorhanden: ${uebersicht.join(' | ') || 'keine'})` };
    }
    von = idx + 1;
    stufe = /^(#+)/.exec(zeilen[idx])![1].length;
  }
  let bis = zeilen.length;
  let inCode = false;
  for (let i = von; i < zeilen.length; i++) {
    if (/^\s*```/.test(zeilen[i])) inCode = !inCode;
    const m = !inCode && /^(#{1,6})\s/.exec(zeilen[i]);
    if (m && stufe > 0 && m[1].length <= stufe) {
      bis = i;
      break;
    }
  }
  let text = zeilen.slice(von, bis).join('\n').trim();
  if (!text) return { error: `${pfad}${abschnitt ? `#${abschnitt}` : ''}: der Abschnitt ist leer` };
  let gekuerzt = false;
  if (text.length > WIKI_AUSZUG_MAX) {
    const cut = text.slice(0, WIKI_AUSZUG_MAX);
    const absatz = cut.lastIndexOf('\n\n');
    text = (absatz > WIKI_AUSZUG_MAX / 2 ? cut.slice(0, absatz) : cut).trimEnd();
    gekuerzt = true;
  }
  return {
    pfad,
    abschnitt,
    text,
    sha256,
    mtime: new Date(st.mtimeMs).toISOString(),
    ...(seitenStatus ? { seitenStatus } : {}),
    gekuerzt,
  };
}

/** `board wiki-auszug <punkt-key> <pfad>#<abschnitt>`: put a section of a wiki page on a point (the lead's CLI reads the page). */
export async function agentBoardWikiAuszug(
  deps: AgentDeps,
  o: { punkt: string; ref: string; projekt?: string; wikiRoot?: string }
): Promise<number> {
  const key = o.punkt.trim().toLowerCase();
  if (!PUNKT_KEY_RE.test(key))
    return failWith(deps, `${o.punkt}: der key des Punkts, z.B. brems-slalom`, BOARD_EXIT.refused);
  const a = leseWikiAuszug(o.wikiRoot ?? WIKI_ROOT, o.ref);
  if ('error' in a) return failWith(deps, a.error, BOARD_EXIT.refused);
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const { gekuerzt, ...body } = a;
  const r = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/projekt/${encodeURIComponent(pr.projekt)}/meilenstein/${encodeURIComponent(key)}/wiki`,
    body,
  });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  if (deps.json) deps.io.out(JSON.stringify({ ...(r.json.data as object), gekuerzt }));
  else
    deps.io.out(
      `${GLYPH.ok} Wiki-Auszug ${a.pfad}${a.abschnitt ? `#${a.abschnitt}` : ''} auf ${key} gelegt (${a.text.length} Zeichen, Stand ${a.mtime.slice(0, 10)}${gekuerzt ? ', auf 4000 Zeichen gekürzt' : ''})`
    );
  return BOARD_EXIT.ok;
}

/** `board beziehung <von> <art> <nach>`: set a relation, or take it back (`--weg`). */
export async function agentBoardBeziehung(
  deps: AgentDeps,
  o: {
    von: string;
    art: string;
    nach: string;
    projekt?: string;
    warum?: string;
    quelle?: string;
    weg?: boolean;
    berechnet?: boolean;
  }
): Promise<number> {
  const von = normRef(o.von, false);
  if ('error' in von) return failWith(deps, `von: ${von.error}`, BOARD_EXIT.refused);
  const nach = normRef(o.nach, true);
  if ('error' in nach) return failWith(deps, `nach: ${nach.error}`, BOARD_EXIT.refused);
  if (o.warum !== undefined && o.warum.trim().length > 300)
    return failWith(deps, '--warum: höchstens 300 Zeichen', BOARD_EXIT.refused);
  const pr = await projektOrStandard(deps, o.projekt);
  if ('code' in pr) return pr.code;
  const base = `/api/board/projekt/${encodeURIComponent(pr.projekt)}`;
  if (o.weg) {
    const l = await deps.request(deps.ctx, {
      method: 'GET',
      path: `${base}/beziehungen?ref=${encodeURIComponent(von.ref)}`,
    });
    if (!l.json?.success) return failWith(deps, describeFailure(l), codeFor(l.status));
    const hit = (l.json.data as { beziehungen: Beziehung[] }).beziehungen.find(
      (b) => b.von === von.ref && b.nach === nach.ref && b.art === o.art
    );
    if (!hit) return failWith(deps, `keine Beziehung ${von.ref} ${o.art} ${nach.ref}`, BOARD_EXIT.unknown);
    const d = await deps.request(deps.ctx, {
      method: 'DELETE',
      path: `${base}/beziehung/${encodeURIComponent(hit.id)}`,
    });
    if (!d.json?.success) return failWith(deps, describeFailure(d), codeFor(d.status));
    if (deps.json) deps.io.out(JSON.stringify(d.json.data));
    else deps.io.out(`${GLYPH.ok} weg: ${von.ref} ${o.art} ${nach.ref}`);
    return BOARD_EXIT.ok;
  }
  const body: Record<string, unknown> = { von: von.ref, art: o.art, nach: nach.ref };
  if (o.warum?.trim()) body.warum = o.warum.trim();
  if (o.quelle?.trim()) body.quelle = o.quelle.trim();
  if (o.berechnet) body.berechnet = true;
  const r = await deps.request(deps.ctx, { method: 'POST', path: `${base}/beziehung`, body });
  if (!r.json?.success) return failWith(deps, describeFailure(r), codeFor(r.status));
  const d = r.json.data as { beziehung: Beziehung; neu: boolean; bestaetigt?: boolean };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else {
    const wie = d.bestaetigt ? 'bestätigt' : d.neu ? 'gesetzt' : 'gab es schon';
    const vorschlag =
      (d.beziehung.herkunft === 'vorschlag' || d.beziehung.herkunft === 'berechnet') && !d.beziehung.bestaetigt;
    deps.io.out(
      `${GLYPH.ok} ${wie}: ${d.beziehung.von} ${d.beziehung.art} ${d.beziehung.nach}${vorschlag ? ' (Vorschlag: gilt, sobald die Leitung des Bereichs bestätigt)' : ''}`
    );
  }
  return BOARD_EXIT.ok;
}

/** `board start|warten|fertig|parken`: a status line (start also makes the caller the owner). */
export async function agentBoardStatus(
  deps: AgentDeps,
  task: string,
  wert: 'neu' | 'aktiv' | 'wartet' | 'fertig' | 'geparkt',
  o: { grund?: string; ohneChips?: string } = {}
): Promise<number> {
  // `warten` without a reason (ntask wait without a date): the standard reason, nothing lost (BK, 29.11.).
  const grund = wert === 'wartet' && !o.grund?.trim() ? WARTEN_STANDARDGRUND : o.grund?.trim();
  const body: Record<string, unknown> = { wert };
  if (grund !== undefined) body.grund = grund;
  if (o.ohneChips !== undefined) body.ohneChips = o.ohneChips.trim();
  if (wert === 'geparkt' && !grund) return ntaskFail(deps, 'parken braucht einen Grund', 'eingabe');
  const r = await ntaskCall<{ task: string }>(deps, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(task)}/status`,
    body,
  });
  if ('code' in r) return r.code;
  return ntaskShow(deps, r.data.task, wert);
}

export const WARTEN_STANDARDGRUND = 'wartet (ohne Grund, via ntask)';

/** `board tag <task> +x -y`: tags on and off, as `ntask tag`. */
export async function agentBoardTag(deps: AgentDeps, task: string, changes: string[]): Promise<number> {
  const add: string[] = [];
  const del: string[] = [];
  for (const c of changes) {
    const m = /^([+-])([a-z0-9_-]{1,32})$/.exec(c);
    if (!m) return ntaskFail(deps, `tag ${c}: +name oder -name (a-z, 0-9, _ -)`, 'eingabe');
    (m[1] === '+' ? add : del).push(m[2]);
  }
  if (!add.length && !del.length) return ntaskFail(deps, 'tag: mindestens ein +name oder -name', 'eingabe');
  const r = await ntaskCall<{ task: string }>(deps, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(task)}/tags`,
    body: { ...(add.length ? { add } : {}), ...(del.length ? { del } : {}) },
  });
  if ('code' in r) return r.code;
  return ntaskShow(deps, r.data.task, 'tag');
}

/** `board braucht <task> <andere>… [--weg <andere>…]` */
export async function agentBoardBraucht(deps: AgentDeps, task: string, add: string[], del: string[]): Promise<number> {
  if (!add.length && !del.length) return ntaskFail(deps, 'braucht: mindestens eine Karte', 'eingabe');
  const r = await ntaskCall<{ task: string }>(deps, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(task)}/braucht`,
    body: { ...(add.length ? { add } : {}), ...(del.length ? { del } : {}) },
  });
  if ('code' in r) return r.code;
  return ntaskShow(deps, r.data.task, 'braucht');
}

/** `board liste`: cards in ntask's shape, filtered like the wrapper's `list`. */
export async function agentBoardListe(
  deps: AgentDeps,
  o: {
    abt?: string;
    status?: string;
    tag?: string;
    projekt?: string;
    limit?: string;
    offset?: string;
    seitTage?: string;
    bezug?: string;
  }
): Promise<number> {
  const q = new URLSearchParams();
  for (const [k, v] of [
    ['abt', o.abt],
    ['status', o.status],
    ['tag', o.tag],
    ['projekt', o.projekt],
    ['limit', o.limit],
    ['offset', o.offset],
    ['seit_tage', o.seitTage],
    ['bezug', o.bezug],
  ] as const) {
    if (v !== undefined) q.set(k, v);
  }
  const lim = o.limit === undefined ? 50 : Number(o.limit);
  if (!Number.isInteger(lim) || lim < 1 || lim > 200) return ntaskFail(deps, '--limit: 1-200', 'eingabe');
  const r = await ntaskCall<NtaskView[]>(deps, { method: 'GET', path: `/api/board/aufgaben${q.size ? `?${q}` : ''}` });
  if ('code' in r) return r.code;
  if (deps.json) deps.io.out(JSON.stringify({ ok: true, ergebnis: r.data }));
  else if (!r.data.length) out(deps, 'keine Karten');
  else for (const t of r.data) deps.io.out(ntaskLine(t));
  return BOARD_EXIT.ok;
}

/** `board zeige <task>`: one card in ntask's shape. */
export async function agentBoardZeige(deps: AgentDeps, task: string): Promise<number> {
  const r = await ntaskCall<NtaskView & { annotations: { description: string }[] }>(deps, {
    method: 'GET',
    path: `/api/board/aufgaben/${encodeURIComponent(task)}`,
  });
  if ('code' in r) return r.code;
  if (deps.json) deps.io.out(JSON.stringify({ ok: true, ergebnis: r.data }));
  else {
    deps.io.out(ntaskLine(r.data));
    const bs = r.data.board_stand;
    if (bs)
      deps.io.out(
        `  stand: ${bs.quelle === 'notiz' ? 'aus Notiz (alt): ' : ''}${bs.text} (vor ${ageOf(bs.ts, jetzt(deps))}${bs.von ? `, von ${bs.von}` : ''})`
      );
    if (r.data.tags?.length) deps.io.out(`  tags: ${r.data.tags.join(' ')}`);
    if (r.data.depends.length) deps.io.out(`  braucht: ${r.data.depends.map((d) => d.slice(0, 8)).join(' ')}`);
    for (const a of r.data.annotations) deps.io.out(`  · ${a.description}`);
  }
  return BOARD_EXIT.ok;
}

/**
 * Hand a not yet accepted plan on to a lead of an area of its project (area key, or the lead's name or
 * id) or back to the coordinator. Only the project's coordinator or the session the plan is assigned to.
 */
export async function agentBoardWeitergeben(deps: AgentDeps, plan: string, an: string): Promise<number> {
  const wer = an.trim();
  if (!wer || wer.length > 100 || [...wer].some((c) => c.charCodeAt(0) < 0x20))
    return failWith(deps, 'an: ein Bereich (z.B. verkehr) oder Name/Id seiner Leitung', BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(plan.trim())}/weitergeben`,
    body: { an: wer },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as {
    task: string;
    an: { session: string; name: string };
    posted?: { ok?: boolean } | null;
    cc?: { ok?: boolean } | null;
  };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else
    out(
      deps,
      `ok Plan ${d.task.slice(0, 8)} weitergegeben an ${d.an.name}${d.posted?.ok === false ? ' (kein Mailbox-Post möglich)' : ': Auftrag in der Mailbox'}${d.cc?.ok ? ', cc GF' : ''}`
    );
  return BOARD_EXIT.ok;
}

/** Withdraw an approval request (owner of the card or the project's coordinator; BK 30.11.). */
export async function agentBoardZurueckziehen(
  deps: AgentDeps,
  ziel: string,
  grund: string | undefined
): Promise<number> {
  const id = ziel.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(id))
    return failWith(deps, 'ziel: Karten- oder Anfrage-Id, mindestens 8 Zeichen', BOARD_EXIT.refused);
  const g = (grund ?? '').trim();
  if (!g) return failWith(deps, '--grund: warum die Anfrage zurückgezogen wird (ein Satz)', BOARD_EXIT.refused);
  if (g.length > 500) return failWith(deps, '--grund: höchstens 500 Zeichen', BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: '/api/board/zurueckziehen',
    body: { ziel: id, grund: g },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as {
    id: string;
    task: string;
    anfrage: string;
    art?: 'abnahme' | 'entscheidung';
    posted: { to: string; ok: boolean }[];
  };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else {
    const n = d.posted.filter((p) => p.ok).length;
    out(
      deps,
      `ok ${d.art === 'entscheidung' ? 'Frage' : 'Anfrage'} ${d.anfrage.slice(0, 8)} auf Karte ${d.task.slice(0, 8)} zurückgezogen (Ereignis ${d.id.slice(0, 8)}); ${n ? `${n} Mailbox-Post${n === 1 ? '' : 's'}` : 'kein Mailbox-Post'}`
    );
  }
  return BOARD_EXIT.ok;
}

/** Move a card to another project folder (coordinator of the target, or Joe in the board). */
export async function agentBoardProjekt(deps: AgentDeps, task: string, nach: string): Promise<number> {
  const n = nach.trim();
  if (!/^(?:[a-z][a-z0-9_-]{0,31}|_ohne)$/.test(n))
    return failWith(deps, `projekt ${n}: ein Projekt aus board.json (z.B. neon) oder _ohne`, BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(task)}/projekt`,
    body: { nach: n },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; von: string; nach: string; geaendert: boolean };
  if (deps.json) deps.io.out(JSON.stringify(d));
  else
    out(
      deps,
      d.geaendert
        ? `ok Projekt (${d.task.slice(0, 8)}): ${d.von} → ${d.nach}`
        : `ok Projekt (${d.task.slice(0, 8)}): schon in ${d.nach}, nichts geändert`
    );
  return BOARD_EXIT.ok;
}

/**
 * A card's milestone (`-` clears it) and/or the cards it follows from. Provisional: once
 * Taskwarrior delivers milestones (tag meilenstein + depends) those win on the map.
 */
export async function agentBoardMeilenstein(
  deps: AgentDeps,
  o: { task: string; meilenstein?: string; folgt?: string[] }
): Promise<number> {
  const ms = o.meilenstein?.trim();
  if (!ms && !o.folgt?.length)
    return failWith(deps, 'Meilenstein angeben (oder - zum Entfernen) und/oder --folgt <task>', BOARD_EXIT.refused);
  if (ms && ms !== '-' && !/^[a-z][a-z0-9_-]{0,31}$/.test(ms))
    return failWith(deps, `Meilenstein "${ms}": Schlüssel aus board.json (a-z, 0-9, _ -)`, BOARD_EXIT.refused);
  const body: Record<string, unknown> = {};
  if (ms) body.meilenstein = ms === '-' ? null : ms;
  if (o.folgt?.length) body.folgt = o.folgt;
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task)}/meilenstein`,
    body,
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; meilenstein: { key?: string | null; folgt?: string[] } };
  if (deps.json) {
    deps.io.out(JSON.stringify(d));
    return BOARD_EXIT.ok;
  }
  const parts = [
    d.meilenstein.key === null ? 'ohne Meilenstein' : d.meilenstein.key ? `Meilenstein ${d.meilenstein.key}` : '',
    d.meilenstein.folgt?.length ? `folgt aus ${d.meilenstein.folgt.map((t) => t.slice(0, 8)).join(', ')}` : '',
  ].filter(Boolean);
  out(deps, `ok ${parts.join(' · ')} (${d.task.slice(0, 8)}) – vorläufig, bis Taskwarrior Meilensteine liefert`);
  return BOARD_EXIT.ok;
}

/**
 * `board stand <task>`: a card's progress line. Without a field it only reads the current one (exit 0); with one or more
 * of --fertig, --laeuft, --naechstes, --wartet it writes a new line. Who may: the card's owner, the lead of its department,
 * the coordinator (403 → refused). A technical word is a hint in the answer, never a refusal.
 */
/** `stand <x>`: a card id is hex and dashes, at least 8 characters (K1); anything else is the sentence of the short form. */
export const istKartenId = (x: string): boolean => /^[0-9a-f-]{8,}$/i.test(x.trim());

export interface BoardStandKurzOptions {
  satz: string;
  karte?: string;
  bild?: string;
  fertig?: string;
  naechstes?: string;
  wartet?: string;
  /** Injectable for tests. */
  host?: string;
  cwd?: string;
  fileExists?: (p: string) => boolean;
  fileSize?: (p: string) => number;
  readFile?: (p: string) => Buffer;
}

/**
 * `board stand "<ein Satz>" [--bild <pfad>] [--karte <id>]` (S1a/S1b/S1c): the sentence becomes `laeuft`; the other fields are taken
 * over from the newest line ON THE SERVER; the card is found from the session's own running cards (owner or named helper, light
 * "in Arbeit" or "hängt"): exactly one, or several where the session's newest entry lies on exactly one of them (the others are
 * printed), else an error with the list and `--karte <id>`. `--bild`: upload the copy first, then the line (rights and pot are
 * checked there), only then a `beleg` with the copy ("Stand: <Satz>"); a failed beleg says the line is saved and the picture not.
 */
export async function agentBoardStandKurz(deps: AgentDeps, o: BoardStandKurzOptions): Promise<number> {
  const satz = o.satz.trim();
  if (!satz) return failWith(deps, 'stand: der Satz ist leer', BOARD_EXIT.refused);
  const felder: Record<string, string> = { laeuft: satz };
  for (const k of ['fertig', 'naechstes', 'wartet'] as const) if (o[k] !== undefined) felder[k] = o[k]!;
  // The picture is checked here first: nothing is written for a picture that cannot be sent.
  let abs: string | null = null;
  const host = o.host ?? hostname().split('.')[0];
  if (o.bild !== undefined) {
    abs = resolvePath(o.cwd ?? process.cwd(), o.bild);
    if (!(o.fileExists ?? existsSync)(abs))
      return failWith(deps, `--bild not found here (${host}): ${abs}`, BOARD_EXIT.refused);
    if (!KOPIE_TYPES[(abs.split('.').pop() ?? '').toLowerCase()])
      return failWith(deps, `--bild ${abs}: nur Bild oder Video (png, jpg, webp, gif, mp4, webm)`, BOARD_EXIT.refused);
  }
  let task = o.karte?.trim() ?? '';
  let titel: string | null = null;
  const andere: CardRow[] = [];
  if (!task) {
    const res = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
    if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
    const cards = (res.json.data as { cards: CardRow[] }).cards;
    const ich = deps.ctx.selfId;
    const kand = cards.filter(
      (c) =>
        (c.owner?.session?.id === ich || (c.helferSessions ?? []).includes(ich)) &&
        (c.ampel ? laeuftGerade(c.ampel, c.category) : c.category === 'run' || c.category === 'stuck')
    );
    const zeile = (c: CardRow) =>
      `  ${c.task.slice(0, 8)}  ${zustandWort(c).padEnd(10)} ${c.titelJoe?.text ?? c.title}`;
    if (!kand.length)
      return failWith(
        deps,
        'keine laufende Karte von dir gefunden: lege eine an (codeman agent board neu …) oder nenne sie mit --karte <id>',
        BOARD_EXIT.refused
      );
    let gewaehlt = kand.length === 1 ? kand[0] : null;
    if (!gewaehlt) {
      const meine = kand.filter((c) => c.letzterEintragVon?.session === ich);
      if (meine.length === 1) gewaehlt = meine[0];
    }
    if (!gewaehlt)
      return failWith(
        deps,
        `mehrere laufende Karten von dir, keine eindeutig deine zuletzt bearbeitete: nenne sie mit --karte <id>\n${kand.map(zeile).join('\n')}`,
        BOARD_EXIT.refused
      );
    task = gewaehlt.task;
    titel = gewaehlt.titelJoe?.text ?? gewaehlt.title;
    andere.push(...kand.filter((c) => c !== gewaehlt));
    if (andere.length && !deps.json) {
      deps.io.err(`Hinweis: ${andere.length} weitere laufende Karte(n) von dir, nicht gemeldet:`);
      for (const c of andere) deps.io.err(zeile(c));
    }
  }
  const enc = encodeURIComponent(task);
  // 1. the copy (only the file; no entry yet)
  let kopie: Record<string, unknown> | null = null;
  if (abs) {
    const c = await copyToBoard(deps, task, abs, o);
    if (!c || !('kopie' in c)) {
      if (c) {
        const refused = copyRefusal(deps, task, [c]);
        if (refused !== null) return refused;
      }
      return failWith(
        deps,
        `Das Bild ließ sich nicht im Board speichern${c && 'note' in c ? ` (${c.note})` : ''}: kein Stand geschrieben. Bild verkleinern (unter 10 MB) oder ohne --bild melden.`,
        BOARD_EXIT.refused
      );
    }
    kopie = c.kopie;
  }
  // 2. the progress line (rights and pot are checked there)
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${enc}/stand`,
    body: { ...felder, uebernehmen: true },
  });
  if (!res.json?.success) {
    if (kopie)
      await deps
        .request(deps.ctx, {
          method: 'DELETE',
          path: `/api/board/${enc}/kopie/${encodeURIComponent((kopie as { id: string }).id)}`,
        })
        .catch(() => null);
    return failWith(deps, describeFailure(res), codeFor(res.status));
  }
  const d = res.json.data as { task: string; stand: Record<string, string>; unveraendert?: boolean; hinweis?: string };
  // 3. only then the beleg with the copy
  let belegFehler: string | null = null;
  if (kopie && abs) {
    const b = await deps.request(deps.ctx, {
      method: 'POST',
      path: `/api/board/${enc}/eintrag`,
      body: { station: 'beleg', text: `Stand: ${satz}`, refs: [{ art: 'datei', host, pfad: abs, kopie }] },
    });
    if (!b.json?.success) belegFehler = describeFailure(b);
  }
  if (deps.json) {
    deps.io.out(
      JSON.stringify({
        ...d,
        ...(titel ? { titel } : {}),
        ...(belegFehler ? { belegFehler, bildAngehaengt: false } : {}),
      })
    );
    return belegFehler ? BOARD_EXIT.error : BOARD_EXIT.ok;
  }
  out(deps, `→ Karte ${d.task.slice(0, 8)}${titel ? ` ${titel}` : ''}`);
  const zeile = (['fertig', 'laeuft', 'naechstes', 'wartet'] as const)
    .filter((k) => d.stand[k])
    .map((k) => `${STAND_ETIKETT[k]}: ${d.stand[k]}`)
    .join(' · ');
  out(deps, d.unveraendert ? `ok Stand unverändert, nichts geschrieben: ${zeile}` : `ok Stand gespeichert: ${zeile}`);
  if (d.hinweis) deps.io.err(`Hinweis: ${d.hinweis}`);
  if (belegFehler) return failWith(deps, `Stand gespeichert, Bild NICHT angehängt (${belegFehler})`, BOARD_EXIT.error);
  return BOARD_EXIT.ok;
}

/** `board uebernehmen <task> --abt <abteilung> [--titel …] [--parken "<Grund>"]` (S1): gives an old Taskwarrior card its board head. */
export async function agentBoardUebernehmen(
  deps: AgentDeps,
  o: { task: string; abt: string; titel?: string; parken?: string }
): Promise<number> {
  const abt = o.abt.trim();
  if (!abt) return failWith(deps, 'uebernehmen braucht --abt <abteilung>', BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task.trim())}/uebernehmen`,
    body: {
      abt,
      ...(o.titel !== undefined ? { titel: o.titel } : {}),
      ...(o.parken !== undefined ? { parken: o.parken } : {}),
    },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; abt: string; titel: string; geparkt: boolean; hinweis?: string };
  if (deps.json) {
    deps.io.out(JSON.stringify(d));
    return BOARD_EXIT.ok;
  }
  out(deps, `ok übernommen ${d.task.slice(0, 8)} (${d.abt}): ${d.titel}${d.geparkt ? ' – geparkt' : ''}`);
  if (d.hinweis) deps.io.err(`Hinweis: ${d.hinweis}`);
  return BOARD_EXIT.ok;
}

/** `board helfer <karte> <session-id|name> [--weg]` (S1, helpers). */
export async function agentBoardHelfer(
  deps: AgentDeps,
  o: { task: string; wer: string; weg?: boolean }
): Promise<number> {
  const wer = o.wer.trim();
  if (!wer) return failWith(deps, 'helfer: wer? (Session-Id oder Name)', BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task.trim())}/helfer`,
    body: { ...(istKartenId(wer) ? { session: wer } : { name: wer }), ...(o.weg ? { weg: true } : {}) },
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; helfer: string[]; unveraendert?: boolean };
  if (deps.json) {
    deps.io.out(JSON.stringify(d));
    return BOARD_EXIT.ok;
  }
  out(
    deps,
    `ok Helfer der Karte ${d.task.slice(0, 8)}: ${d.helfer.length ? d.helfer.join(', ') : '(keine)'}${d.unveraendert ? ' (unverändert)' : ''}`
  );
  return BOARD_EXIT.ok;
}

/**
 * `board slot <karte> [neu|<slot-id>] …` (S2): without an id it lists the card's slots of today and the open ones; `neu` makes one
 * (`--zeit`, `--wer`, `--was`, `--ort` required); an id (a unique prefix of 8+ characters) changes one (at least one change). The CLI
 * sends `zeit`, `datum`, `morgen` as typed: the SERVER resolves them (K2, K13). Rights: the coordination and the lead of qa.
 */
export interface SlotOpts {
  task: string;
  id?: string;
  zeit?: string;
  datum?: string;
  morgen?: boolean;
  wer?: string;
  was?: string;
  ort?: string;
  sha?: string;
  status?: string;
}

export async function agentBoardSlot(deps: AgentDeps, o: SlotOpts): Promise<number> {
  const task = encodeURIComponent(o.task.trim());
  const usage = (m: string) => failWith(deps, m, 2);
  if (o.datum !== undefined && o.morgen) return usage('slot: --datum und --morgen zugleich geht nicht');
  const felder: Record<string, unknown> = {};
  if (o.zeit !== undefined) felder.zeit = o.zeit;
  if (o.datum !== undefined) felder.datum = o.datum;
  if (o.morgen) felder.morgen = true;
  if (o.wer !== undefined) felder.wer = o.wer.trim();
  if (o.was !== undefined) felder.was = o.was;
  if (o.ort !== undefined) felder.ort = o.ort;
  if (o.sha !== undefined) felder.sha = o.sha === '-' ? null : o.sha;
  if (o.status !== undefined) felder.status = o.status;
  if (o.zeit !== undefined) {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(o.zeit.trim());
    if (m && Number(m[1]) * 60 + Number(m[2]) === Number(m[3]) * 60 + Number(m[4]))
      return usage('slot: Ende gleich Anfang (ein Slot hat eine Länge)');
  }
  const neu = o.id === 'neu';
  if (o.id === undefined) {
    if (Object.keys(felder).length)
      return usage('slot: ohne <slot-id> oder `neu` ändert der Befehl nichts; die Liste braucht keine Optionen');
    const res = await deps.request(deps.ctx, { method: 'GET', path: `/api/board/${task}` });
    if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
    const slots = (res.json.data as { slots?: SlotRow[] }).slots ?? [];
    if (deps.json) {
      deps.io.out(JSON.stringify(slots));
      return BOARD_EXIT.ok;
    }
    if (!slots.length) out(deps, '(keine Slots)');
    for (const sl of slots) out(deps, slotLine(sl));
    return BOARD_EXIT.ok;
  }
  let body: Record<string, unknown>;
  if (neu) {
    for (const k of ['zeit', 'wer', 'was', 'ort'] as const)
      if (felder[k] === undefined)
        return usage(`slot neu: --${k === 'zeit' ? 'zeit HH:MM-HH:MM' : `${k} <${k}>`} fehlt`);
    body = { neu: felder };
  } else {
    if (!Object.keys(felder).length)
      return usage('slot: mindestens eine Änderung (--zeit, --datum, --morgen, --status, --wer, --was, --ort, --sha)');
    // A unique prefix of 8+ characters names the slot (as for cards); the full id passes through.
    let id = o.id;
    if (!/^[0-9a-f-]{8,}$/i.test(id))
      return usage('slot: die Slot-Id ist ein eindeutiger Anfang (mindestens 8 Zeichen) oder `neu`');
    if (id.length < 36) {
      const res = await deps.request(deps.ctx, { method: 'GET', path: `/api/board/${task}` });
      if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
      const hits = ((res.json.data as { slots?: SlotRow[] }).slots ?? []).filter((x) =>
        x.slot.startsWith(id.toLowerCase())
      );
      if (hits.length !== 1)
        return failWith(
          deps,
          hits.length
            ? `slot: die Id "${id}" ist nicht eindeutig (${hits.map((x) => x.slot.slice(0, 12)).join(', ')})`
            : `slot: keinen Slot mit dieser Id gefunden (\`board slot ${o.task}\` listet sie)`,
          hits.length ? BOARD_EXIT.refused : BOARD_EXIT.unknown
        );
      id = hits[0].slot;
    }
    body = { slot: id, aenderung: felder };
  }
  const res = await deps.request(deps.ctx, { method: 'POST', path: `/api/board/${task}/slot`, body });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; slot: SlotRow; hinweis?: string };
  if (deps.json) {
    deps.io.out(
      JSON.stringify(neu ? { task: d.task, slot: d.slot.slot, ...(d.hinweis ? { hinweis: d.hinweis } : {}) } : d)
    );
    return BOARD_EXIT.ok;
  }
  if (neu) out(deps, d.slot.slot);
  else out(deps, `ok ${slotLine(d.slot).trim()}`);
  if (d.hinweis) deps.io.err(`Hinweis: ${d.hinweis}`);
  return BOARD_EXIT.ok;
}

export async function agentBoardStand(
  deps: AgentDeps,
  o: { task: string; fertig?: string; laeuft?: string; naechstes?: string; wartet?: string }
): Promise<number> {
  const felder: Record<string, string> = {};
  for (const k of ['fertig', 'laeuft', 'naechstes', 'wartet'] as const) if (o[k] !== undefined) felder[k] = o[k];
  const task = encodeURIComponent(o.task.trim());
  if (!Object.keys(felder).length) {
    const res = await deps.request(deps.ctx, { method: 'GET', path: `/api/board/${task}` });
    if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
    const c = (res.json.data as { card: CardRow }).card;
    if (deps.json) {
      deps.io.out(JSON.stringify({ task: c.task, status: c.karte?.status ?? null, stand: c.standAnzeige ?? null }));
      return BOARD_EXIT.ok;
    }
    out(deps, `${c.task.slice(0, 8)} ${c.titelJoe?.text ?? c.title}`);
    for (const l of standLines(c, jetzt(deps))) out(deps, l);
    return BOARD_EXIT.ok;
  }
  const res = await deps.request(deps.ctx, { method: 'POST', path: `/api/board/${task}/stand`, body: felder });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { task: string; stand: Record<string, string>; hinweis?: string; fachwoerter?: string[] };
  if (deps.json) {
    deps.io.out(JSON.stringify(d));
    return BOARD_EXIT.ok;
  }
  const zeile = (['fertig', 'laeuft', 'naechstes', 'wartet'] as const)
    .filter((k) => d.stand[k])
    .map((k) => `${STAND_ETIKETT[k]}: ${d.stand[k]}`)
    .join(' · ');
  out(deps, `ok Stand gespeichert (${d.task.slice(0, 8)}): ${zeile}`);
  if (d.hinweis) deps.io.err(`Hinweis: ${d.hinweis}`);
  return BOARD_EXIT.ok;
}

/** One row of the milestone list: the point, how deep it stands, and why it stands on top when its parent does not count. */
export interface MeilensteinZeile {
  p: Punkt;
  tiefe: number;
  hinweis?: string;
}

/**
 * The project's milestones as the tree shows them (B10): a milestone with a valid parent that is itself a milestone stands
 * under it, indented, in the server's order; the tree's own rule decides what is valid (`elternGrund`, the same as the server and
 * the browser: a parent in another area, a loop, or one that does not exist). Such a point, and one whose parent is no
 * milestone, stands on top, with the reason, not indented. At most 20 levels.
 */
export function meilensteinBaum(punkte: readonly Punkt[], bereiche?: readonly string[]): MeilensteinZeile[] {
  const byKey = new Map(punkte.map((p) => [p.key, p]));
  const ms = punkte.filter((p) => p.art === 'meilenstein');
  const msKeys = new Set(ms.map((p) => p.key));
  // C-2 (C3f): the project's areas, so `elternGrund` counts a "bereich" as the server does (a parent in a non-area is no conflict).
  const echteBereiche = bereiche ? new Set(bereiche) : undefined;
  const kinder = new Map<string, Punkt[]>();
  const wurzeln: MeilensteinZeile[] = [];
  for (const p of ms) {
    const nein = p.eltern ? elternGrund(p, byKey, echteBereiche) : null;
    if (!p.eltern) wurzeln.push({ p, tiefe: 0 });
    else if (nein) wurzeln.push({ p, tiefe: 0, hinweis: nein.grund ?? `eltern ${p.eltern} gibt es nicht` });
    else if (!msKeys.has(p.eltern)) wurzeln.push({ p, tiefe: 0, hinweis: `unter ${p.eltern} (kein Meilenstein)` });
    else kinder.set(p.eltern, [...(kinder.get(p.eltern) ?? []), p]);
  }
  const out: MeilensteinZeile[] = [];
  const setze = (z: MeilensteinZeile) => {
    out.push(z);
    if (z.tiefe >= 20) return;
    for (const k of kinder.get(z.p.key) ?? []) setze({ p: k, tiefe: z.tiefe + 1 });
  };
  for (const w of wurzeln) setze(w);
  return out;
}

/**
 * `board meilensteine [--projekt P] [--flach]`: the milestones of a project, the folder structure indented like the browser's
 * tree; `--flach` one line each in the server's order with the parent named. Reads only (GET …/punkte).
 */
export async function agentBoardMeilensteine(
  deps: AgentDeps,
  o: { projekt?: string; flach?: boolean } = {}
): Promise<number> {
  let projekt = o.projekt?.trim();
  if (!projekt) {
    const l = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
    projekt = (l.json?.data as { standard?: string } | undefined)?.standard;
    if (!l.json?.success || !projekt) return failWith(deps, describeFailure(l), codeFor(l.status));
  }
  if (!MS_KEY_RE.test(projekt))
    return failWith(deps, `--projekt ${projekt}: ein Projektschlüssel wie neon`, BOARD_EXIT.refused);
  const res = await deps.request(deps.ctx, {
    method: 'GET',
    path: `/api/board/projekt/${encodeURIComponent(projekt)}/punkte`,
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const antwort = res.json.data as { punkte: Punkt[]; bereiche?: string[] };
  const punkte = antwort.punkte;
  const zeilen = o.flach
    ? punkte.filter((p) => p.art === 'meilenstein').map((p): MeilensteinZeile => ({ p, tiefe: 0 }))
    : meilensteinBaum(punkte, antwort.bereiche);
  if (deps.json) {
    deps.io.out(
      JSON.stringify({
        projekt,
        meilensteine: zeilen.map((z) => ({
          key: z.p.key,
          name: z.p.name,
          bereich: z.p.bereich,
          eltern: z.p.eltern,
          ...(o.flach ? {} : { tiefe: z.tiefe }),
          ...(z.hinweis ? { hinweis: z.hinweis } : {}),
        })),
      })
    );
    return BOARD_EXIT.ok;
  }
  if (!zeilen.length) {
    out(deps, `keine Meilensteine in ${projekt}`);
    return BOARD_EXIT.ok;
  }
  for (const z of zeilen) {
    const bereich = z.p.bereich ? `  [${z.p.bereich}]` : '';
    const eltern = o.flach && z.p.eltern ? `  (eltern ${z.p.eltern})` : '';
    const hinweis = z.hinweis ? `  ! ${z.hinweis}` : '';
    deps.io.out(`${'  '.repeat(z.tiefe)}${z.p.key}  ${z.p.name}${bereich}${eltern}${hinweis}`);
  }
  return BOARD_EXIT.ok;
}

/** Write a comment, an answer or "done"; one line back. */
export async function agentBoardKommentar(
  deps: AgentDeps,
  o: { art: 'kommentar' | 'antwort' | 'erledigt'; id: string; text?: string; knoten?: string }
): Promise<number> {
  const id = encodeURIComponent(o.id);
  const path = o.art === 'kommentar' ? `/api/board/${id}/kommentar` : `/api/board/kommentar/${id}/${o.art}`;
  const body: Record<string, unknown> = {};
  if (o.text !== undefined) body.text = o.text;
  if (o.knoten) body.ref = o.knoten;
  const res = await deps.request(deps.ctx, { method: 'POST', path, body });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { kid: string; task: string; an?: string | null; hinweis?: string | null };
  if (deps.json) {
    deps.io.out(JSON.stringify(d));
    return BOARD_EXIT.ok;
  }
  const where = `${d.kid.slice(0, 8)} an ${d.task.slice(0, 8)}`;
  if (o.art === 'kommentar') {
    out(deps, `ok Anmerkung ${where}${d.an ? ` → ${d.an}` : ''}${d.hinweis ? ` (${d.hinweis})` : ''}`);
  } else out(deps, `ok ${o.art === 'antwort' ? 'Antwort' : 'erledigt'} ${where}`);
  return BOARD_EXIT.ok;
}

export interface BoardWriteOptions {
  verb: WriteVerb;
  task: string;
  text: string;
  dateien?: string[];
  commits?: string[];
  titel?: string;
  /** One sentence for Joe in everyday words (shown in the picture strip of the card). */
  joe?: string;
  trotzdem?: boolean;
  /** Injectable for tests. */
  host?: string;
  fileExists?: (p: string) => boolean;
  fileSize?: (p: string) => number;
  readFile?: (p: string) => Buffer;
  cwd?: string;
}

/** Pictures and videos the board keeps a copy of (the server's KOPIE_MIME). */
const KOPIE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
};
const KOPIE_MAX_BYTES = 10 * 1024 * 1024;

/** One file as multipart/form-data, field `datei` (the board's upload format). */
export function multipartFile(name: string, mime: string, data: Buffer): { body: Buffer; contentType: string } {
  const boundary = `----codeman-board-${randomBytes(12).toString('hex')}`;
  const safe = name.replace(/["\\\r\n]/g, '_');
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="datei"; filename="${safe}"\r\nContent-Type: ${mime}\r\n\r\n`
  );
  return {
    body: Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * Upload a picture or video as the board's own copy (the file as it is now, kept even when this
 * session is gone). Returns the copy, or why only the reference is stored (null: not a picture).
 */
async function copyToBoard(
  deps: AgentDeps,
  task: string,
  abs: string,
  o: Pick<BoardWriteOptions, 'fileSize' | 'readFile'>,
  /** Where the copy goes: a card (default) or a milestone (`/api/board/projekt/<p>/meilenstein/<k>`). */
  base = `/api/board/${encodeURIComponent(task)}`
): Promise<{ kopie: Record<string, unknown> } | { note: string; status?: number; notFound?: boolean } | null> {
  const ext = (abs.split('.').pop() ?? '').toLowerCase();
  const mime = KOPIE_TYPES[ext];
  if (!mime) return null;
  const name = abs.split('/').pop() ?? abs;
  let size: number;
  try {
    size = (o.fileSize ?? ((p: string) => statSync(p).size))(abs);
  } catch {
    return { note: `${name}: nicht lesbar, nur Verweis gespeichert` };
  }
  if (size > KOPIE_MAX_BYTES) return { note: `${name}: größer als 10 MB, nur Verweis gespeichert` };
  let data: Buffer;
  try {
    data = (o.readFile ?? ((p: string) => readFileSync(p)))(abs);
  } catch {
    return { note: `${name}: nicht lesbar, nur Verweis gespeichert` };
  }
  let res;
  try {
    res = await deps.request(deps.ctx, {
      method: 'POST',
      path: `${base}/kopie`,
      raw: multipartFile(name, mime, data),
      timeoutMs: 120_000,
    });
  } catch {
    return { note: `${name}: Kopie nicht möglich (Server nicht erreichbar), nur Verweis gespeichert` };
  }
  if (res.json?.success) return { kopie: (res.json.data as { kopie: Record<string, unknown> }).kopie };
  if (res.status === 409) return { note: 'Kartenlimit 50 MB erreicht, nur Verweis gespeichert', status: 409 };
  return {
    note: `${name}: Kopie nicht möglich (${describeFailure(res)}), nur Verweis gespeichert`,
    status: res.status,
    ...(res.status === 404 && res.json?.errorCode === 'NOT_FOUND' ? { notFound: true } : {}),
  };
}

/** A copy refused because the card is unknown or the session is throttled: the matching exit. */
function copyRefusal(
  deps: AgentDeps,
  task: string,
  results: ({ status?: number; notFound?: boolean } | object | null)[]
): number | null {
  const hit = results.find((c) => c && 'status' in c && (('notFound' in c && c.notFound) || c.status === 429)) as
    | { status: number; notFound?: boolean }
    | undefined;
  if (!hit) return null;
  if (hit.notFound) return failWith(deps, unknownTaskText(task), BOARD_EXIT.unknown);
  return failWith(deps, 'zu viele Board-Einträge aus dieser Session (30 pro 10 min), später nochmal', codeFor(429));
}

const unknownTaskText = (task: string) =>
  `Task nicht gefunden: ${task} – weder im Board noch in Taskwarrior (Tag problem). Erst über deinen Wrapper anlegen oder codeman agent board annehmen.`;

export async function agentBoardWrite(deps: AgentDeps, o: BoardWriteOptions): Promise<number> {
  const text = o.text.trim();
  if (!text) return failWith(deps, 'text is empty', BOARD_EXIT.refused);
  const exists = o.fileExists ?? ((p: string) => existsSync(p) && statSync(p).isFile());
  const host = o.host ?? hostname().split('.')[0];
  const refs: Record<string, unknown>[] = [];
  const dateien: string[] = [];
  for (const d of o.dateien ?? []) {
    const abs = resolvePath(o.cwd ?? process.cwd(), d);
    if (!exists(abs)) return failWith(deps, `--datei not found here (${host}): ${abs}`, BOARD_EXIT.refused);
    dateien.push(abs);
  }
  for (const c of o.commits ?? []) {
    const [sha, repo] = c.split('@');
    if (!/^[0-9a-f]{4,40}$/i.test(sha)) return failWith(deps, `--commit is not a sha: ${c}`, BOARD_EXIT.refused);
    refs.push(repo ? { art: 'commit', sha, repo } : { art: 'commit', sha });
  }
  if (o.verb === 'beleg' && !dateien.length) {
    return failWith(deps, 'beleg needs --datei <pfad> (image, video, log)', BOARD_EXIT.refused);
  }
  const joe = o.joe?.trim();
  if (joe !== undefined && o.verb === 'notiz')
    return failWith(deps, '--joe gibt es nicht bei notiz: Notizen sieht Joe nicht als Schritt', BOARD_EXIT.refused);
  if (joe !== undefined) {
    if (!joe || joe.length > MAX_JOE_SATZ_CHARS || /[\n\t]/.test(joe))
      return failWith(
        deps,
        `--joe: ein Satz auf einer Zeile, höchstens ${MAX_JOE_SATZ_CHARS} Zeichen`,
        BOARD_EXIT.refused
      );
    const words = jargonIn(joe);
    if (words.length && !o.trotzdem)
      return failWith(
        deps,
        `Fachbegriffe im Satz für Joe: ${words.join(', ')}. Sag es in Alltagssprache (bei Fehlalarm: --trotzdem, das Board markiert es)`,
        BOARD_EXIT.refused
      );
  }
  // Pictures and videos go to the board's own store first: the preview then outlives this session.
  const notes: string[] = [];
  const fileRefs: Record<string, unknown>[] = [];
  for (const abs of dateien) {
    const c = await copyToBoard(deps, o.task, abs, o);
    if (c && 'note' in c && !notes.includes(c.note)) notes.push(c.note);
    fileRefs.push({ art: 'datei', host, pfad: abs, ...(c && 'kopie' in c ? { kopie: c.kopie } : {}) });
  }
  refs.unshift(...fileRefs);
  const warn = o.verb === 'fix' && !refs.some((r) => r.art === 'commit');
  const body: Record<string, unknown> = { station: o.verb, text, refs };
  if (o.titel) body.titel = o.titel;
  if (joe) body.joe = joe;
  if (joe && o.trotzdem) body.trotzdem = true;
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task)}/eintrag`,
    body,
  });
  if (!res.json?.success) {
    // The entry failed: take back the copies made for it, so they never count against the card.
    for (const r of fileRefs) {
      const k = r.kopie as { id: string } | undefined;
      if (!k) continue;
      await deps
        .request(deps.ctx, {
          method: 'DELETE',
          path: `/api/board/${encodeURIComponent(o.task)}/kopie/${encodeURIComponent(k.id)}`,
        })
        .catch(() => null);
    }
  }
  if (res.status === 404 && res.json?.errorCode === 'NOT_FOUND') {
    return failWith(deps, unknownTaskText(o.task), BOARD_EXIT.unknown);
  }
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { nr: number; task: string; station: string; uebersteuert?: string[] };
  const kopien = refs.filter((r) => r.kopie).length;
  const trotzdemLeer = !!o.trotzdem && !joe;
  if (deps.json) {
    deps.io.out(
      JSON.stringify({
        ...d,
        ...(kopien ? { kopien } : {}),
        ...(notes.length ? { hinweise: notes } : {}),
        ...(warn ? { warning: 'fix without --commit' } : {}),
        ...(!joe && o.verb !== 'notiz' ? { hinweis: 'ohne --joe: Joe sieht nur den gekürzten Titel' } : {}),
        ...(trotzdemLeer ? { trotzdemOhneJoe: true } : {}),
      })
    );
    return BOARD_EXIT.ok;
  }
  out(
    deps,
    `ok ${d.station} #${d.nr} (${d.task.slice(0, 8)})${kopien ? ` – ${kopien} Bild(er) im Board gespeichert` : ''}${notes.length ? ` – ${notes.join('; ')}` : ''}${warn ? ' – Warnung: fix ohne --commit, Karte zeigt gelb' : ''}${d.uebersteuert?.length ? ` – Prüfer übersteuert: ${d.uebersteuert.join(', ')}` : ''}${trotzdemLeer ? ' – --trotzdem ohne --joe hat nichts bewirkt' : ''}${!joe && o.verb !== 'notiz' ? ' – Tipp: --joe "<ein Satz für Joe>", sonst sieht er nur den gekürzten Titel' : ''}`
  );
  return BOARD_EXIT.ok;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One wrapper call: JSON on stdin, JSON on stdout. */
export type WrapperCall = (
  argv: string[],
  req: Record<string, unknown>
) => Promise<{ code: number; json: Record<string, unknown> | null; raw: string }>;

const callWrapper: WrapperCall = (argv, req) =>
  new Promise((done) => {
    const child = execFile(argv[0], argv.slice(1), { timeout: 70_000, maxBuffer: 4 << 20 }, (err, stdout) => {
      const code = err
        ? typeof (err as { code?: unknown }).code === 'number'
          ? (err as { code: number }).code
          : 1
        : 0;
      let json: Record<string, unknown> | null = null;
      try {
        json = JSON.parse(String(stdout)) as Record<string, unknown>;
      } catch {
        /* not JSON */
      }
      done({ code, json, raw: String(stdout).slice(0, 300) });
    });
    // A wrapper that exits before reading stdin must not kill the CLI with EPIPE; its exit code reports.
    child.stdin?.on('error', () => {});
    child.stdin?.end(JSON.stringify(req));
  });

/** The agent's own wrapper argv: $CODEMAN_TW_WRAPPER (JSON array) or ~/.codeman/board-agent.json. */
export function wrapperArgv(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] | null {
  const ok = (v: unknown): v is string[] =>
    Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x.length > 0);
  if (env.CODEMAN_TW_WRAPPER) {
    try {
      const v: unknown = JSON.parse(env.CODEMAN_TW_WRAPPER);
      return ok(v) ? v : null;
    } catch {
      return null;
    }
  }
  try {
    const cfg = JSON.parse(readFileSync(join(home, '.codeman', 'board-agent.json'), 'utf8')) as { wrapper?: unknown };
    return ok(cfg.wrapper) ? cfg.wrapper : null;
  } catch {
    return null;
  }
}

/** The idempotency key the wrapper knows: 8 hex of sha1(title|project). */
export function nsOf(titel: string, abt: string): string {
  return createHash('sha1').update(`${titel}|neon.${abt}`).digest('hex').slice(0, 8);
}

// ─── board verlauf / board ereignis (Pflicht-Stand, Nachtrag 1, 2, 4): every Joe event, read only ────────────────────────────────────────

export const VERLAUF_ARTEN_CLI = ['entscheidung', 'abnahme', 'nachbessern', 'urteil'] as const;
/** Pages of `board verlauf` before it stops with a notice and exit 1 (never cut silently). */
export const VERLAUF_MAX_SEITEN = 50;

interface EreignisRow {
  karte: string;
  karte_titel: string;
  ereignis_id: string;
  datum_iso: string;
  typ: string;
  joe_antwort: unknown;
  herkunft: string | null;
  klickweg: string | null;
  anfrage_id: string | null;
  frage: string | null;
  stand: unknown;
  /** A picture of the event has no state and nothing covers it: "Stand fehlt" (Nachtrag 5). */
  stand_fehlt?: boolean;
  bilder?: { host: string; pfad: string; board_kopie: string | null; stand: unknown; stand_fehlt?: boolean }[];
  geloescht: boolean;
  ersetzt: string | null;
  ersetzt_durch: string | null;
  zurueckgezogen?: { grund: string; ts: string };
  optionen?: { key: string; text: string }[];
  empfehlung?: string;
  aenderung?: string;
  zeit?: string;
  quelle?: { herkunft: string | null; klickweg: string | null };
}

/** The state of an event as one short text: the short sha, `kein Code-Stand: <Grund>` or `Stand unklar`. */
function standText(s: unknown): string {
  if (s && typeof s === 'object' && 'mehrere' in s) return 'mehrere Stände (je Bild)';
  if (s && typeof s === 'object' && 'sha' in s) return String((s as { sha: string }).sha).slice(0, 7);
  if (s && typeof s === 'object' && 'ohneStand' in s) {
    const o = (s as { ohneStand: unknown }).ohneStand;
    return typeof o === 'string' ? `kein Code-Stand: ${o}` : 'kein Code-Stand (je Bild)';
  }
  return 'Stand unklar';
}

/** One picture's own state for the detail view: the line of board-commit.ts, `kein Code-Stand: <Grund>` or "Stand unklar". */
function bildStandZeile(s: unknown, fehlt = false): string {
  if (s && typeof s === 'object' && 'sha' in s) return bildStandText(s as BildStand);
  if (s && typeof s === 'object' && 'ohneStand' in s)
    return `kein Code-Stand: ${(s as { ohneStand: string }).ohneStand}`;
  return fehlt ? 'Stand fehlt' : 'Stand unklar';
}

function antwortText(e: EreignisRow): string {
  const a = e.joe_antwort;
  if (typeof a === 'string') return a;
  if (a && typeof a === 'object') {
    const o = a as { punkt?: string; wert?: string; text?: string; option?: string };
    if (o.punkt) return `${o.punkt} ${o.wert ?? ''}${o.text ? `: ${o.text}` : ''}`.trim();
    return `${o.option ? `${o.option}: ` : ''}${o.text ?? ''}`.trim();
  }
  return e.typ === 'abnahme' ? 'abgenommen' : '';
}

export interface BoardVerlaufOptions {
  seit?: string;
  art?: string;
  projekt?: string;
  abt?: string;
  suche?: string;
  n?: string;
}

/**
 * `board verlauf` — EVERY Joe event (decision answers, approvals, rework clicks, verdicts on check points), oldest first, with BK's export fields
 * (`--json`: `{ ereignisse: [...], weiter? }`; one line each otherwise). Read only. It pages on by itself (`nach` cursor, at most 50 pages) and
 * says so, with exit 1, when it had to stop: nothing is cut silently. `--seit` is `>=`: the event of that very time is included, remove
 * doubles by `ereignis_id`. Exit 2 for an unknown option or a bad value.
 */
export async function agentBoardVerlauf(deps: AgentDeps, o: BoardVerlaufOptions): Promise<number> {
  let n: number | undefined;
  if (o.n !== undefined) {
    if (!/^\d{1,3}$/.test(o.n) || Number(o.n) < 1 || Number(o.n) > 100)
      return failWith(deps, '--n: 1 bis 100', RC_AUFRUF);
    n = Number(o.n);
  }
  const arten = o.art === undefined ? [] : o.art.split(',');
  for (const a of arten)
    if (!(VERLAUF_ARTEN_CLI as readonly string[]).includes(a))
      return failWith(deps, `--art: ${VERLAUF_ARTEN_CLI.join(', ')} (several with commas)`, RC_AUFRUF);
  if (o.seit !== undefined && (!/^\d{4}-\d{2}-\d{2}/.test(o.seit) || !Number.isFinite(Date.parse(o.seit))))
    return failWith(deps, '--seit: an ISO date or time, e.g. 2026-12-04 or 2026-12-04T10:00:00Z', RC_AUFRUF);
  const alle: EreignisRow[] = [];
  const gesehen = new Set<string>();
  let nach: string | undefined;
  let weiter: string | null = null;
  let seiten = 0;
  for (;;) {
    const res = await deps.request(deps.ctx, {
      method: 'GET',
      path: '/api/board/verlauf',
      query: {
        form: 'ereignisse',
        seit: o.seit,
        art: arten.length ? arten.join(',') : undefined,
        projekt: o.projekt,
        abt: o.abt,
        q: o.suche,
        n: n ?? 100,
        nach,
      },
    });
    if (!res.json?.success)
      return failWith(deps, describeFailure(res), res.status === 400 ? RC_AUFRUF : codeFor(res.status));
    const d = res.json.data as { ereignisse?: EreignisRow[]; weiter?: string | null; weiterNach?: string | null };
    for (const e of d.ereignisse ?? []) {
      if (gesehen.has(e.ereignis_id)) continue;
      gesehen.add(e.ereignis_id);
      alle.push(e);
    }
    seiten++;
    nach = d.weiterNach ?? undefined;
    weiter = d.weiter ?? null;
    // `--n` is a limit on the whole answer: one page, then stop (and name the mark to go on from).
    if (!nach || n !== undefined) break;
    if (seiten >= VERLAUF_MAX_SEITEN) break;
  }
  const abgebrochen = !!nach && n === undefined;
  if (deps.json) {
    deps.io.out(JSON.stringify({ ereignisse: alle, ...(weiter ? { weiter } : {}) }, null, 2));
  } else {
    for (const e of alle)
      deps.io.out(
        `${e.datum_iso.slice(0, 16).replace('T', ' ')} ${e.karte_titel}${e.geloescht ? ' (Karte gelöscht)' : ''} · ${e.typ} · ${terminalSafeText(antwortText(e)).replace(/\s+/g, ' ').slice(0, 80)} · ${e.stand_fehlt ? 'Stand fehlt' : standText(e.stand)}`
      );
    if (alle.length === 0) deps.io.out(palette.muted('keine Ereignisse'));
  }
  if (abgebrochen) {
    deps.io.err(
      palette.warn(
        `${GLYPH.warn} nach ${VERLAUF_MAX_SEITEN} Seiten abgebrochen (${alle.length} Ereignisse): es gibt mehr. Weiter mit --seit ${weiter ?? '<Zeit des letzten>'} (>=, Doppelte über ereignis_id entfernen)`
      )
    );
    return BOARD_EXIT.error;
  }
  return BOARD_EXIT.ok;
}

/** `board ereignis <id>` — one Joe event with the question, the options, the answer, the source, the time and the state. Read only. */
export async function agentBoardEreignis(deps: AgentDeps, id: string): Promise<number> {
  const kennung = id.trim().toLowerCase();
  if (!/^[0-9a-f-]{8,36}$/.test(kennung))
    return failWith(deps, 'id: an event id (ereignis_id) or a prefix of at least 8 hex characters', RC_AUFRUF);
  const res = await deps.request(deps.ctx, {
    method: 'GET',
    path: `/api/board/ereignis/${encodeURIComponent(kennung)}`,
  });
  if (!res.json?.success) {
    if (res.status === 409) {
      const kand =
        (
          res.json as unknown as
            | { kandidaten?: { ereignis_id: string; karte_titel: string; typ: string; datum_iso: string }[] }
            | undefined
        )?.kandidaten ?? [];
      failWith(deps, describeFailure(res), BOARD_EXIT.error);
      for (const c of kand)
        deps.io.err(`  ${c.ereignis_id} ${c.datum_iso.slice(0, 16).replace('T', ' ')} ${c.typ} ${c.karte_titel}`);
      return BOARD_EXIT.error;
    }
    return failWith(deps, describeFailure(res), res.status === 400 ? RC_AUFRUF : codeFor(res.status));
  }
  const e = res.json.data as EreignisRow;
  if (deps.json) {
    deps.io.out(JSON.stringify(e, null, 2));
    return BOARD_EXIT.ok;
  }
  const t = (s: string) => terminalSafeText(s);
  out(deps, `Ereignis ${e.ereignis_id} (${e.typ})`);
  out(deps, `Karte:    ${t(e.karte_titel)} [${e.karte.slice(0, 8)}]${e.geloescht ? ' – Karte gelöscht' : ''}`);
  if (e.frage) out(deps, `Frage:    ${t(e.frage)}`);
  if (e.aenderung) out(deps, `Änderung: ${t(e.aenderung)}`);
  const gewaehlt =
    typeof e.joe_antwort === 'object' && e.joe_antwort ? (e.joe_antwort as { option?: string }).option : undefined;
  if (e.optionen?.length) {
    out(deps, 'Optionen:');
    for (const o of e.optionen)
      out(
        deps,
        `  ${o.key}) ${t(o.text)}${e.empfehlung === o.key ? '  [empfohlen]' : ''}${gewaehlt === o.key ? '  <- gewählt' : ''}`
      );
  }
  out(deps, `Antwort:  ${t(antwortText(e))}`);
  if (e.ersetzt) out(deps, `          ersetzt die Antwort ${e.ersetzt}`);
  if (e.ersetzt_durch) out(deps, `          ersetzt durch ${e.ersetzt_durch}`);
  if (e.zurueckgezogen)
    out(
      deps,
      `          zurückgezogen (${e.zurueckgezogen.ts.slice(0, 16).replace('T', ' ')}): ${t(e.zurueckgezogen.grund)}`
    );
  const q = e.quelle ?? { herkunft: e.herkunft, klickweg: e.klickweg };
  out(deps, `Quelle:   ${q.herkunft ?? 'unbekannt'}${q.klickweg ? ` (${q.klickweg})` : ''}`);
  out(deps, `Zeit:     ${e.zeit ?? e.datum_iso}`);
  // The state of the whole, and the state of each picture (Stand-Sperren S2a); an old event or one without a picture says "Stand unklar".
  if (e.typ !== 'entscheidung' || (e.bilder ?? []).length)
    out(deps, `Stand:    ${t(e.stand_fehlt ? 'Stand fehlt' : standText(e.stand))}`);
  // "Stand fehlt" per picture, from `bilder[i].stand_fehlt`. An older server has no such field: then the event's own flag decides for every picture as before.
  const jeBild = (e.bilder ?? []).some((x) => x.stand_fehlt === true);
  for (const b of e.bilder ?? [])
    out(
      deps,
      `Bild:     ${t(b.pfad.split('/').pop() || b.pfad)} – ${t(bildStandZeile(b.stand, b.stand_fehlt === true || (!jeBild && e.stand_fehlt === true)))}`
    );
  return BOARD_EXIT.ok;
}

/** A uuid in a wrapper answer: ergebnis.uuid, ergebnis as a string, or the first uuid in it. */
function uuidIn(v: unknown): string | null {
  if (typeof v === 'string')
    return v.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0] ?? null;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.uuid === 'string' && UUID.test(o.uuid)) return o.uuid;
    return uuidIn(JSON.stringify(v));
  }
  return null;
}

export interface AnnehmenOptions {
  entwurf: string;
  task?: string;
  abt?: string;
  text?: string;
  wrapper?: string[] | null;
  call?: WrapperCall;
}

export async function agentBoardAnnehmen(deps: AgentDeps, o: AnnehmenOptions): Promise<number> {
  const path = `/api/board/${encodeURIComponent(o.entwurf)}/annahme`;
  if (o.task !== undefined && !UUID.test(o.task)) {
    return failWith(deps, '--task needs the full Taskwarrior uuid (36 characters)', BOARD_EXIT.refused);
  }
  // 1. Ask the board first: assigned to me, not yet accepted? (No task is created on a refusal.)
  const check = await deps.request(deps.ctx, { method: 'POST', path, body: { pruefen: true } });
  if (!check.json?.success) return failWith(deps, describeFailure(check), codeFor(check.status));
  const info = check.json.data as {
    task: string;
    titel: string;
    abt: string | null;
    name: string;
    projekt?: string | null;
    projektUnklar?: boolean;
    twProjekt?: string | null;
  };
  let tw = o.task ?? null;
  let linked = false;
  if (!tw) {
    const argv = o.wrapper === undefined ? wrapperArgv() : o.wrapper;
    if (!argv) {
      return failWith(
        deps,
        'no Taskwarrior wrapper set up here ($CODEMAN_TW_WRAPPER or ~/.codeman/board-agent.json {"wrapper":[…]}); create the task elsewhere and pass --task <uuid>',
        BOARD_EXIT.refused
      );
    }
    // An unclear plan (its project removed from board.json) is never filed under the standard project.
    if (info.projektUnklar) {
      return failWith(
        deps,
        "the plan's project is unclear (not in board.json): create the task elsewhere and pass --task <uuid>",
        BOARD_EXIT.refused
      );
    }
    // The wrapper writes neon.<abt> only: another project's task is created elsewhere (--task).
    if (info.twProjekt !== undefined && info.twProjekt !== 'neon') {
      return failWith(
        deps,
        `project ${info.projekt ?? '?'} has ${info.twProjekt ? `Taskwarrior project ${info.twProjekt}, which the wrapper does not write` : 'no Taskwarrior project yet'}: create the task elsewhere and pass --task <uuid>`,
        BOARD_EXIT.refused
      );
    }
    const abt = o.abt ?? info.abt;
    if (!abt) return failWith(deps, 'the draft has no department: pass --abt (welt, fahrzeuge, …)', BOARD_EXIT.refused);
    const text = (o.text ?? info.titel).replace(/\s+/g, ' ').trim();
    if (text.length > 100) {
      return failWith(
        deps,
        'title longer than 100 characters for Taskwarrior: pass a shorter --text',
        BOARD_EXIT.refused
      );
    }
    const ns = nsOf(text, abt);
    const call = o.call ?? callWrapper;
    const add = await call(argv, {
      cmd: 'add',
      abt,
      text,
      tags: ['problem'],
      owner: info.name,
      annotations: { ns, plan: `board-${info.task.slice(0, 8)}`, owner: info.name },
    });
    tw = add.code === 0 && add.json?.ok ? uuidIn(add.json.ergebnis) : null;
    if (!tw) {
      // The task may exist already from an earlier, interrupted annehmen of THIS plan: link it
      // instead of failing. Matched only by our own plan annotation, never by title or ns alone
      // (another plan with the same title must not be swallowed). One read, no loop.
      if (add.code === 5 || add.code === 3) {
        return failWith(
          deps,
          `wrapper exit ${add.code}: ${String(add.json?.fehler ?? add.raw)} (do not retry in a loop)`,
          BOARD_EXIT.refused
        );
      }
      const list = await call(argv, { cmd: 'list', abt, tag: 'problem', limit: 200 });
      const rows = Array.isArray(list.json?.ergebnis) ? (list.json.ergebnis as Record<string, unknown>[]) : [];
      const mark = `board-${info.task.slice(0, 8)}`;
      const hit = rows.find((r) => JSON.stringify(r.annotations ?? '').includes(mark));
      tw = hit && typeof hit.uuid === 'string' && UUID.test(hit.uuid) ? hit.uuid : null;
      linked = !!tw;
      if (!tw) {
        return failWith(
          deps,
          `wrapper add failed (exit ${add.code}: ${String(add.json?.fehler ?? add.raw)}); no task of this plan in neon.${abt}. Same title as another task? Pass a different --text, or --task <uuid>`,
          BOARD_EXIT.error
        );
      }
    }
  }
  // 2. Link the task to the draft.
  const res = await deps.request(deps.ctx, { method: 'POST', path, body: { tw } });
  if (!res.json?.success) {
    return failWith(
      deps,
      // 409: the plan is taken meanwhile, or the task belongs to another plan; --task would fail the same way.
      res.status === 409
        ? `linking task ${tw.slice(0, 8)} refused: ${describeFailure(res)} – if it belongs to another plan, pass a different --text`
        : `task ${tw} exists but linking failed: ${describeFailure(res)} – retry with --task ${tw}`,
      codeFor(res.status)
    );
  }
  if (deps.json) {
    deps.io.out(JSON.stringify({ entwurf: info.task, tw, vorhanden: linked || !!o.task }));
    return BOARD_EXIT.ok;
  }
  out(
    deps,
    `ok angenommen ${info.task.slice(0, 8)} → Aufgabe ${tw.slice(0, 8)}${linked ? ' (gab es schon, verknüpft)' : o.task ? ' (verknüpft)' : ' (angelegt)'}`
  );
  return BOARD_EXIT.ok;
}

const collect = (v: string, prev: string[] = []) => [...prev, v];

export function registerBoardCommands(agent: Command, run: Run): void {
  const board = agent
    .command('board')
    .description(
      "Plan Board, tasks and plans: ls, show, write a station (ursache, befund, fix, beleg, notiz), titel (Joe's card title), abnahme (ask Joe to approve, with a picture), entscheidung (ask Joe to choose), meilenstein (card → project milestone), projekt (move a card to another project), neu/start/stop/warten/fertig/parken/braucht/tag/liste/zeige (board cards, ntask JSON), annehmen a plan, anmerkungen/antwort/erledigt/kommentar. Approving is Joe's click in the browser, never a CLI verb"
    );

  board
    .command('ls', { isDefault: true })
    .description(
      'Tasks and plans, one line each: id, stations (P U B F E A; ? waits for Joe, ! rework or an overdue plan), state, age, owner, title'
    )
    .option('--abt <abt>', 'Only this department (welt, fahrzeuge, …)')
    .option('--projekt <key>', 'Only this project (neon, landingpage, …)')
    .option('--haengt', 'Only stuck tasks (the light "haengt", or active with no new entry for 48 h)')
    .option(
      '--ohne-meilenstein',
      'Running or stuck tasks that hang at no point (no milestone, no relation to a point), grouped by department; links nothing'
    )
    .option('--json', 'Machine-readable output (cards carry `category` and `ampel`)')
    // `ls` is the default, so an unknown verb (`board abnahme …`) would land here: refuse it.
    .argument('[unknown...]')
    .action(
      (
        unknown: string[],
        opts: { abt?: string; haengt?: boolean; projekt?: string; ohneMeilenstein?: boolean; json?: boolean }
      ) => {
        if (unknown.length) {
          const approval = ['abnehmen', 'nachbessern', 'freigabe', 'approve'].includes(unknown[0]);
          console.error(
            palette.err(
              `${GLYPH.fail} unknown board verb "${unknown[0]}"${approval ? ": approval and rework are Joe's clicks in the browser, never a CLI verb" : ' (ls, show, ursache, befund, fix, beleg, notiz, titel, abnahme, entscheidung, meilenstein, neu, start, stop, warten, fertig, parken, braucht, tag, liste, zeige, projekt, annehmen, anmerkungen, antwort, erledigt, kommentar)'}`
            )
          );
          process.exitCode = BOARD_EXIT.refused;
          return;
        }
        return run(Boolean(opts.json), (deps) =>
          agentBoardLs(deps, {
            abt: opts.abt,
            haengt: opts.haengt,
            projekt: opts.projekt,
            ohneMeilenstein: opts.ohneMeilenstein,
          })
        );
      }
    );

  board
    .command('show <task>')
    .description('One task or plan as 3-6 lines (uuid or unique prefix)')
    .option('--kurz', 'Two lines plus the open annotations')
    .option('--json', 'Machine-readable output (full flow)')
    .action((task: string, opts: { json?: boolean; kurz?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardShow(deps, task, { kurz: opts.kurz }))
    );

  board
    .command('anmerkungen')
    .description('Open annotations addressed to you, one line each (kid, card, node, status, author, text)')
    .option('--alle', 'Every open annotation, with its recipient')
    .option('--json', 'Machine-readable output')
    .action((opts: { alle?: boolean; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardAnmerkungen(deps, { alle: opts.alle }))
    );

  board
    .command('antwort <kid> <text...>')
    .description("Answer an annotation (kid = its id or unique prefix); shows in the comment's thread")
    .option('--json', 'Machine-readable output')
    .action((kid: string, words: string[], opts: { json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardKommentar(deps, { art: 'antwort', id: kid, text: words.join(' ') }))
    );

  board
    .command('erledigt <kid>')
    .description('Mark an annotation done')
    .option('--json', 'Machine-readable output')
    .action((kid: string, opts: { json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardKommentar(deps, { art: 'erledigt', id: kid }))
    );

  board
    .command('kommentar <task> <text...>')
    .description("Annotate another agent's card; it reaches that card's owner (never Joe's word)")
    .option('--knoten <id>', 'About this flow node (entry id from show --json)')
    .option('--json', 'Machine-readable output')
    .action((task: string, words: string[], opts: { knoten?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) =>
        agentBoardKommentar(deps, { art: 'kommentar', id: task, text: words.join(' '), knoten: opts.knoten })
      )
    );

  board
    .command('verlauf [rest...]')
    .description(
      'EVERY Joe event (decision answers, approvals, rework clicks, verdicts on check points), oldest first, with the fields of the export (herkunft null = unbekannt (alte Zeile ohne Angabe); --json: { ereignisse: [ { karte, karte_titel, abteilung, ereignis_id, datum_iso, typ, joe_antwort, herkunft, klickweg, anfrage_id, frage, technik, technik_hex, commit, stand, bilder, geloescht, … } ], weiter? }). Read only; pages on by itself (at most 50 pages, then a notice and exit 1: nothing is cut silently). `commit` is the stored state only; `technik_hex` is GUESSED from the free text of `technik` (no proof, never a basis for anything)'
    )
    .option(
      '--seit <ISO>',
      'Only events at or after this date or time (>=: the event of that very time is included; remove doubles by ereignis_id)'
    )
    .option('--art <liste>', 'entscheidung, abnahme, nachbessern, urteil (several with commas)')
    .option('--projekt <key>', 'One project (default: all)')
    .option('--abt <abteilung>', "A department: the card's own; valid if a project has it (also without --projekt)")
    .option('--suche <text>', 'A part of a word in the question, title, answer, reason or card title')
    .option('--n <k>', 'At most k events (1-100); without it all (pages on)')
    .option('--json', 'Machine-readable output')
    // An unknown option is refused by us (exit 2), not by commander (exit 1): it stays among the words.
    .allowUnknownOption()
    .action(
      (
        rest: string[],
        opts: {
          seit?: string;
          art?: string;
          projekt?: string;
          abt?: string;
          suche?: string;
          n?: string;
          json?: boolean;
        }
      ) =>
        run(Boolean(opts.json), async (deps) => {
          if (rest.length)
            return failWith(
              deps,
              `unbekannte Option oder Angabe ${rest[0]} (erlaubt: --seit, --art, --projekt, --abt, --suche, --n, --json)`,
              RC_AUFRUF
            );
          return agentBoardVerlauf(deps, opts);
        })
    );

  board
    .command('ereignis [id...]')
    .description(
      'One Joe event by its id (ereignis_id, or a prefix of at least 8 characters): the question, the options (his choice marked), the answer, the source and the time, for a request its state. Read only. Several hits: exit 1 with the candidates; none: exit 3; an unknown option exit 2'
    )
    .option('--json', 'The whole event as JSON (the export fields plus options, empfehlung, aenderung, quelle, zeit)')
    .allowUnknownOption()
    .action((ids: string[], opts: { json?: boolean }) =>
      run(Boolean(opts.json), async (deps) => {
        const unbekannt = ids.find((x) => x.startsWith('-'));
        if (unbekannt) return failWith(deps, `unbekannte Option ${unbekannt} (erlaubt: --json)`, RC_AUFRUF);
        if (ids.length !== 1) return failWith(deps, 'board ereignis <id>: genau eine Id', RC_AUFRUF);
        return agentBoardEreignis(deps, ids[0]);
      })
    );

  board
    .command('abnahme <task>')
    .description(
      'Ask Joe to approve: what changes for him and one question, in everyday words (no hashes, file names, test names or options; 1-2 sentences), plus at least one picture or video that shows what he approves. Technique goes to --technik. A newer request replaces the open one'
    )
    .requiredOption('--aenderung <text>', 'What changes for Joe, everyday words, at most 80 characters')
    .requiredOption('--frage <text>', 'What Joe should do: exactly one question (ends with ?)')
    .option(
      '--datei <pfad>',
      'Picture or video (png, jpg, webp, gif, mp4, webm; up to 10 MB), repeatable; copied into the board. Needed unless a --teil brings one',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option('--technik <text>', 'Technical detail (commit, branch, test), shown small')
    .option(
      '--teil <teil>',
      "A part with its own picture and state: 'L6|knapp|<datei>|<ein Satz>' (state ok, knapp, geht nicht, offen; repeat, up to 12)",
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--pruef <punkt>',
      'What Joe checks, one sentence, and the pictures it is about: "Sind die Ringe weg?|l6.png,l7.png" (needed: 1 to 8; every picture named by one). Joe judges each point; approval needs all ok',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--sha <hex>',
      'REQUIRED for every picture without a sidecar (or --ohne-stand): the state this approval is about, 7-40 hex characters, e.g. from `git rev-parse --short HEAD` in your working tree. Looked up with the git of this repository (must exist; the full sha, branch, repo and "in dev" are read there, no fetch). A picture WITH a sidecar (<datei>.stand.json) needs none: its sidecar is its state, and --sha must agree with it'
    )
    .option(
      '--commit <sha[@repo]>',
      'The same as --sha under its older name (C-2), with an optional @repo; not together with --sha'
    )
    .option(
      '--ohne-stand <grund>',
      'For an approval without code (concept pictures, plans) INSTEAD of --sha: why there is no state, one line, 1-200 characters; Joe reads "kein Code-Stand: <Grund>". Excludes --sha/--commit'
    )
    .option(
      '--stand <datei=sha>',
      'The state of ONE picture without a sidecar: <datei>=<7-40 hex> (repeatable; <datei> as given to --datei, --teil or --pruef)',
      collect
    )
    .option(
      '--ohne-stand-fuer <datei=grund>',
      'ONE picture has no code (e.g. a reference photo): <datei>=<Grund> (repeatable; not for a picture with a sidecar)',
      collect
    )
    .option('--dev <ref>', 'The ref "in dev" is judged against (default: origin/dev, else dev); needs --sha')
    .option('--vorschau', 'Check everything and print the request as Joe would see it; nothing is sent or uploaded')
    .option('--trotzdem', 'Send even if the check finds technical words (the board marks it)')
    .option('--json', 'Machine-readable output')
    .action(
      (
        task: string,
        opts: {
          aenderung: string;
          frage: string;
          datei?: string[];
          technik?: string;
          teil?: string[];
          pruef?: string[];
          sha?: string;
          ohneStand?: string;
          stand?: string[];
          ohneStandFuer?: string[];
          commit?: string;
          dev?: string;
          vorschau?: boolean;
          trotzdem?: boolean;
          json?: boolean;
        }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardAbnahme(deps, {
            task,
            aenderung: opts.aenderung,
            frage: opts.frage,
            dateien: opts.datei ?? [],
            technik: opts.technik,
            teile: opts.teil,
            pruef: opts.pruef,
            sha: opts.sha,
            ohneStand: opts.ohneStand,
            stand: opts.stand,
            ohneStandFuer: opts.ohneStandFuer,
            commit: opts.commit,
            dev: opts.dev,
            vorschau: opts.vorschau,
            trotzdem: opts.trotzdem,
          })
        )
    );

  board
    .command('meilenstein-info <meilenstein>')
    .description(
      "Fill a milestone's profile (Steckbrief) that Joe reads on the project map: its fields in everyday words (each --feld key=value; the newest value counts, an empty value clears it), a sentence for Joe, pictures of the current state, parts. Fields are the area's (level: strecke, laenge, ziel, verkehr, polizei, stand); a chapter kap-N has konzept and story (running text, several lines, at most 2000 characters each)"
    )
    .option('--projekt <key>', "Project key (default: the board's standard project)")
    .option(
      '--feld <key=wert>',
      'A field, e.g. strecke="Hafen bis Brücke", one line (repeat); the area sets its limit (default 300, at most 2000)',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--feld-aus-wiki <key=verweis>',
      'A field from a wiki extract the point already holds (`board wiki-auszug`): konzept=<seite>#<abschnitt> or the extract id (repeat). The newest version counts; several hits is an error with the list; the stored text is taken, nothing cut. The source shows under the field. Chapters (kap-N): konzept and story',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option('--joe <satz>', 'One sentence for Joe, at most 160 characters')
    .option(
      '--datei <pfad>',
      'Picture or video of the current state (png, jpg, webp, gif, mp4, webm; up to 10 MB), repeatable; replaces the pictures shown',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--teil <teil>',
      "A part with its own picture and state: 'L6|knapp|<datei>|<ein Satz>' (state ok, knapp, geht nicht, offen; repeat, up to 12). Level pictures: end it with '|bildart=schema' or '|bildart=spiel' (a drawn scheme or a capture from the game) and/or '|m=640' (metres on the level's route) or '|m=70-200' (a stretch), always in that order and last",
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option('--spieltyp <text>', "Level concept: the play type, e.g. 'Flucht' (one line, at most 40; '' empties it)")
    .option(
      '--kapitel <nr|name|details>',
      "Level concept: the chapter, e.g. '2|Stadtrand|Details …' (number 0-99 or empty, name at most 80, details at most 1000; only the first two | split; '' empties it)"
    )
    .option(
      '--interessant <satz>',
      "Level concept: one highlight, e.g. 'Satz|bild=<Kopie-Id>|m=600' (repeat, up to 6; the keys only at the end, first bild= then m=; m is metres on the route; the whole list is replaced; '' alone empties it)",
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--sha <hex>',
      'The state of the pictures: 7-40 hex characters (git rev-parse --short HEAD in your working tree); REQUIRED for every picture without a sidecar (<datei>.stand.json) or --ohne-stand. A picture WITH a sidecar needs none: its sidecar is its state, and --sha must agree with it'
    )
    .option(
      '--ohne-stand <grund>',
      'For pictures without code (concept pictures, plans) INSTEAD of --sha: why there is no state, one line, 1-200 characters. Excludes --sha'
    )
    .option(
      '--stand <datei=sha>',
      'The state of ONE picture without a sidecar: <datei>=<7-40 hex> (repeatable; <datei> as given to --datei or --teil)',
      collect
    )
    .option(
      '--ohne-stand-fuer <datei=grund>',
      'ONE picture has no code: <datei>=<Grund> (repeatable; not for a picture with a sidecar)',
      collect
    )
    .option('--dev <ref>', 'The ref "in dev" is judged against (default: origin/dev, else dev); needs --sha')
    .option('--trotzdem', 'Send even if the check finds technical words (the board marks it)')
    .option(
      '--zeige',
      "Only read: print the profile as it stands (newest value of each field with its label, Joe's sentence, picture ids, parts); writes nothing, not together with the write options"
    )
    .option('--json', 'Machine-readable output')
    .action(
      (
        meilenstein: string,
        opts: {
          zeige?: boolean;
          projekt?: string;
          feld?: string[];
          feldAusWiki?: string[];
          joe?: string;
          datei?: string[];
          spieltyp?: string;
          kapitel?: string;
          interessant?: string[];
          teil?: string[];
          sha?: string;
          ohneStand?: string;
          stand?: string[];
          ohneStandFuer?: string[];
          dev?: string;
          trotzdem?: boolean;
          json?: boolean;
        }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardMeilensteinInfo(deps, {
            sha: opts.sha,
            ohneStand: opts.ohneStand,
            stand: opts.stand,
            ohneStandFuer: opts.ohneStandFuer,
            dev: opts.dev,
            meilenstein,
            projekt: opts.projekt,
            felder: opts.feld,
            felderAusWiki: opts.feldAusWiki,
            joe: opts.joe,
            dateien: opts.datei,
            teile: opts.teil,
            spieltyp: opts.spieltyp,
            kapitel: opts.kapitel,
            interessant: opts.interessant,
            trotzdem: opts.trotzdem,
            zeige: opts.zeige,
          })
        )
    );

  board
    .command('entscheidung <task> <frage...>')
    .description(
      'Ask Joe to decide: one question and 2-6 options in everyday words, optionally your recommendation and pictures. His click comes back as a [Board-Entscheidung] mailbox line (information, never his word for a gate)'
    )
    .requiredOption(
      '--option <key=text>',
      'An option, e.g. a="Dunkelblau" (repeat: at least two)',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option('--empfehlung <key>', 'The option you recommend')
    .option('--titel <text>', "Heading for Joe in everyday words (max 80); default: the card's title")
    .option('--worum <text>', 'Background: what this is about, two or three sentences (max 600)')
    .option(
      '--datei <pfad>',
      'Picture or video for the question (repeatable; copied into the board)',
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--teil <teil>',
      "A part with its own picture and state: 'L6|knapp|<datei>|<ein Satz>' (state ok, knapp, geht nicht, offen; repeat, up to 12)",
      (v: string, prev: string[] = []) => [...prev, v]
    )
    .option(
      '--sha <hex>',
      'The state the pictures were made at, 7-40 hex characters (git rev-parse --short HEAD): for every picture WITHOUT a sidecar and without its own --stand. Checked with the git of this repository (must exist)'
    )
    .option(
      '--ohne-stand <grund>',
      'For pictures without code (concept pictures, plans) INSTEAD of a state: why there is none, one line, 1-200 characters. Not for a picture that has a sidecar'
    )
    .option(
      '--stand <datei=sha>',
      'The state of ONE picture without a sidecar: <datei>=<7-40 hex> (repeatable; <datei> as given to --datei)',
      collect
    )
    .option(
      '--ohne-stand-fuer <datei=grund>',
      'ONE picture has no code (e.g. a reference photo): <datei>=<Grund> (repeatable; not for a picture with a sidecar)',
      collect
    )
    .option(
      '--option-bild <key=datei>',
      'Which picture belongs to which option: <Optionsschlüssel>=<datei> (repeatable; a picture may belong to several options, an option may have several pictures). `-=<datei>` = belongs to NO option (e.g. a "before" picture, never chosen). REQUIRED from the FIRST picture on, also for one picture (every picture named, else exit 2 with the file names). Not the state of a picture: that is --stand / the sidecar',
      collect
    )
    .option('--trotzdem', 'Send even if the check finds technical words (the board marks it)')
    .option('--json', 'Machine-readable output')
    .action(
      (
        task: string,
        words: string[],
        opts: {
          optionBild?: string[];
          option: string[];
          empfehlung?: string;
          titel?: string;
          worum?: string;
          datei?: string[];
          teil?: string[];
          sha?: string;
          ohneStand?: string;
          stand?: string[];
          ohneStandFuer?: string[];
          trotzdem?: boolean;
          json?: boolean;
        }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardEntscheidung(deps, {
            task,
            frage: words.join(' '),
            optionen: opts.option,
            empfehlung: opts.empfehlung,
            titel: opts.titel,
            worum: opts.worum,
            dateien: opts.datei,
            teile: opts.teil,
            sha: opts.sha,
            ohneStand: opts.ohneStand,
            stand: opts.stand,
            ohneStandFuer: opts.ohneStandFuer,
            optionBild: opts.optionBild,
            trotzdem: opts.trotzdem,
          })
        )
    );

  board
    .command('meilenstein <task> [meilenstein]')
    .description(
      "Put a card under a milestone of its project (key from board.json; '-' clears it), and/or name the card it follows from. Usually the coordinator sets it when accepting. Only the card's owner, the lead of its department (or the department lead named in board.json), the coordinator or the board may; anyone else gets 409 (not 403) and a note \"abgelehnt: …\" on the card. Provisional until Taskwarrior milestones (tag meilenstein, depends) arrive"
    )
    .option('--folgt <task>', 'This card follows from that one (repeatable)', (v: string, prev: string[] = []) => [
      ...prev,
      v,
    ])
    .option('--json', 'Machine-readable output')
    .action((task: string, meilenstein: string | undefined, opts: { folgt?: string[]; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardMeilenstein(deps, { task, meilenstein, folgt: opts.folgt }))
    );

  board
    .command('meilensteine')
    .description(
      "List a project's milestones as a tree (a milestone under its parent, indented like the board's tree; a point whose parent does not count there stands on top with the reason); --flach: one line each in the server's order. Reads only. (The verb that sets a card's milestone is `meilenstein <task> <key>`.)"
    )
    .option('--projekt <key>', "Project key (default: the board's standard project)")
    .option('--flach', 'One line per milestone, no indentation, the parent named')
    .option('--json', 'Machine-readable output')
    .action((opts: { projekt?: string; flach?: boolean; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardMeilensteine(deps, opts))
    );

  board
    .command('stand <task>')
    .description(
      'Der Stand einer Karte. KURZ: `board stand "<ein Satz>" [--bild <pfad>] [--karte <id>]` meldet den Satz als "Läuft gerade" auf deiner laufenden Karte (der Server übernimmt die anderen Felder vom letzten Stand; `-` leert ein Feld; derselbe Stand wird nicht noch einmal geschrieben); --bild hängt zusätzlich einen Beleg mit der Datei an. LANG: `board stand <karte-id> --fertig … --laeuft … --naechstes … --wartet …` schreibt eine ganze neue Zeile je Punkt. Ohne Option zeigt der Befehl den aktuellen Stand (`stand <karte-id>`). Joe liest ihn direkt, also Alltagssprache (ein Fachwort gibt nur einen Hinweis). Schreiben dürfen die Besitzerin der Karte, ein von der Leitung benannter Helfer (`board helfer`), die Leitung der Abteilung und die Koordination. Das erste Argument ist eine Karten-Id nur, wenn es aus Hex-Zeichen und Strichen besteht und mindestens 8 Zeichen hat; sonst ist es der Satz (ein Hex-Wort als Satz braucht --karte)'
    )
    .option('--fertig <text>', 'Was fertig ist (eine Zeile, höchstens 120 Zeichen; "-" leert das Feld)')
    .option('--laeuft <text>', 'Was gerade läuft (eine Zeile, höchstens 120 Zeichen)')
    .option('--naechstes <text>', 'Was als Nächstes kommt (eine Zeile, höchstens 120 Zeichen; "-" leert das Feld)')
    .option('--wartet <text>', 'Worauf gewartet wird (eine Zeile, höchstens 120 Zeichen; "-" leert das Feld)')
    .option('--karte <id>', 'Kurzform: diese Karte statt der automatisch gefundenen (Rechte wie immer)')
    .option(
      '--bild <pfad>',
      'Kurzform: Bild oder Video (png, jpg, webp, gif, mp4, webm; bis 10 MB) als Beleg mit anhängen'
    )
    .option('--json', 'Maschinenlesbare Ausgabe')
    .action(
      (
        task: string,
        opts: {
          fertig?: string;
          laeuft?: string;
          naechstes?: string;
          wartet?: string;
          karte?: string;
          bild?: string;
          json?: boolean;
        }
      ) => {
        const kurz = opts.karte !== undefined || !istKartenId(task);
        if (!kurz && opts.bild !== undefined) {
          console.error(
            palette.err(`${GLYPH.fail} --bild gibt es nur in der Kurzform: board stand "<Satz>" --bild <pfad>`)
          );
          process.exitCode = BOARD_EXIT.refused;
          return;
        }
        if (kurz && opts.laeuft !== undefined) {
          console.error(
            palette.err(
              `${GLYPH.fail} in der Kurzform ist der Satz das "Läuft gerade": --laeuft gibt es nur in der langen Form`
            )
          );
          process.exitCode = BOARD_EXIT.refused;
          return;
        }
        return run(Boolean(opts.json), (deps) =>
          kurz
            ? agentBoardStandKurz(deps, {
                satz: task,
                karte: opts.karte,
                bild: opts.bild,
                fertig: opts.fertig,
                naechstes: opts.naechstes,
                wartet: opts.wartet,
              })
            : agentBoardStand(deps, { task, ...opts })
        );
      }
    );

  board
    .command('uebernehmen <task>')
    .description(
      'Gives an old Taskwarrior card without a board head (it can be neither edited nor parked: "card is still a Taskwarrior card") its board head: --abt <abteilung> is required and checked against the project; the title comes from --titel, else from Taskwarrior. The head has the import\'s form and author (so you do not become the owner); a note says who adopted it. Only the project\'s coordination or the lead of the target department. Taskwarrior is not touched. --parken "<Grund>" adopts and parks in one call'
    )
    .requiredOption('--abt <abteilung>', "The department of the card (of the card's project)")
    .option('--titel <titel>', 'Title of the card (one line); default: the Taskwarrior description')
    .option('--parken <grund>', 'Park the card at once, with this reason')
    .option('--json', 'Machine-readable output')
    .action((task: string, opts: { abt: string; titel?: string; parken?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) =>
        agentBoardUebernehmen(deps, { task, abt: opts.abt, titel: opts.titel, parken: opts.parken })
      )
    );

  board
    .command('helfer <karte> <wer>')
    .description(
      'Ein Helfer darf zusätzlich den Stand dieser Karte schreiben (nur den Stand, nichts sonst; kein Owner-Wechsel). Setzen dürfen die Besitzerin der Karte, die Leitung der Abteilung und die Koordination; höchstens 5 Helfer je Karte. <wer> ist eine Session-Id oder ein Name; gespeichert wird der NAME (ein neuer Worker hat eine neue Id). Ein mehrdeutiger Name wird abgelehnt'
    )
    .option('--weg', 'Den Helfer wieder entfernen')
    .option('--json', 'Maschinenlesbare Ausgabe')
    .action((karte: string, wer: string, opts: { weg?: boolean; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardHelfer(deps, { task: karte, wer, weg: opts.weg }))
    );

  board
    .command('slot <karte> [slot]')
    .description(
      'Slots einer Karte: eine geplante Arbeit auf einer Maschine ("Huff 14:47–15:04 build"). `slot <karte>` listet die Slots von heute und die offenen. `slot <karte> neu --zeit HH:MM-HH:MM [--datum JJJJ-MM-TT | --morgen] --wer <session> --was <kurzwort> --ort <Huff|Pixel|FP4|Gringotts> [--sha <hex>]` legt einen an und gibt die Slot-Id aus. `slot <karte> <slot-id> [--zeit …] [--datum …|--morgen] [--status geplant|laeuft|fertig|entfallen] [--wer …] [--was …] [--ort …] [--sha <hex>|-]` ändert einen (Anfang der Id ab 8 Zeichen; mindestens eine Änderung). Uhrzeiten sind Berliner Zeit; ein Ende vor dem Anfang endet am Folgetag. Setzen dürfen NUR die Koordination und die Leitung der QA. Ein Slot ändert weder Stand noch Besitzer noch Aktivität der Karte'
    )
    .option('--zeit <HH:MM-HH:MM>', 'Anfang und Ende (Berliner Zeit)')
    .option('--datum <JJJJ-MM-TT>', 'Der Tag (Vorgabe: heute; beim Ändern der bisherige)')
    .option('--morgen', 'Der Tag ist morgen')
    .option('--wer <session>', 'Die Worker-Session, die es ausführt (Name oder Id)')
    .option(
      '--was <kurzwort>',
      `Ein Kurzwort ohne Leerzeichen, 1–24 Zeichen aus ${SLOT_WAS_BEREICHE.join(' ')} (z. B. build)`
    )
    .option('--ort <ort>', 'Huff, Pixel, FP4 oder Gringotts')
    .option('--sha <hex>', 'Commit (7–40 Hex-Zeichen); `-` entfernt ihn')
    .option('--status <status>', 'geplant, laeuft, fertig oder entfallen')
    .option('--json', 'Maschinenlesbare Ausgabe')
    .action((karte: string, slot: string | undefined, opts: Omit<SlotOpts, 'task' | 'id'> & { json?: boolean }) => {
      const { json, ...rest } = opts;
      return run(Boolean(json), (deps) => agentBoardSlot(deps, { task: karte, id: slot, ...rest }));
    });

  board
    .command('titel <task> <text...>')
    .description(
      "Joe's title for the card, everyday words, at most 80 characters (no hashes, file names or test names); shown big, the Taskwarrior title small below. Board only, Taskwarrior stays; the newest wins"
    )
    .option('--json', 'Machine-readable output')
    .action((task: string, words: string[], opts: { json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardTitel(deps, task, words.join(' ')))
    );

  board
    .command('neu <titel...>')
    .description(
      'A new card in your department (Stufe 1, instead of ntask add). The same title in the same project and department again returns that card (ntask ns)'
    )
    .requiredOption('--abt <abt>', 'Department, e.g. welt')
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--meilenstein <key>', 'Open milestone of the project, e.g. lv-06')
    .option('--tag <tag>', 'Tag (repeatable)', (v: string, p: string[] = []) => [...p, v])
    .option('--braucht <task>', 'Card this one waits for, full uuid (repeatable)', (v: string, p: string[] = []) => [
      ...p,
      v,
    ])
    .option('--plan <pfad>', 'Plan document (annotation "plan: …", as ntask add --plan)')
    .option('--next <text>', 'Next step (annotation "next: …", at most 300 characters)')
    .option(
      '--bezug <[art=]ref>',
      'What the card is about (repeatable): punkt:lv-06, kommt_vorbei_an=stelle:zone-z3, wiki:<pfad> (default art bezieht_sich_auf)',
      (v: string, p: string[] = []) => [...p, v]
    )
    .option(
      '--trotzdem <grund>',
      'Create it although similar open cards exist (else 409 with them): why it is a different job; goes into the protocol'
    )
    .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}')
    .action(
      (
        words: string[],
        opts: {
          trotzdem?: string;
          abt: string;
          projekt?: string;
          meilenstein?: string;
          tag?: string[];
          braucht?: string[];
          plan?: string;
          next?: string;
          bezug?: string[];
          json?: boolean;
        }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardNeu(deps, {
            trotzdem: opts.trotzdem,
            bezug: opts.bezug,
            titel: words.join(' '),
            abt: opts.abt,
            projekt: opts.projekt,
            meilenstein: opts.meilenstein,
            tags: opts.tag,
            braucht: opts.braucht,
            plan: opts.plan,
            next: opts.next,
          })
        )
    );

  board
    .command('bearbeiten <task>')
    .description(
      'Change an old card instead of making a new one: title and text (owner, department or coordinator), department and owner (coordinator or the lead of the card department). The old version stays in the protocol'
    )
    .option('--titel <titel>', "The card's new title (1-200 characters)")
    .option('--text <text>', "The card's description (1-2000 characters)")
    .option('--abteilung <abt>', 'Move the card to this department (coordinator or the lead of its current department)')
    .option('--owner <session>', 'New owner, a session id (coordinator or the lead of the card department)')
    .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}')
    .action(
      (task: string, opts: { titel?: string; text?: string; abteilung?: string; owner?: string; json?: boolean }) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardBearbeiten(deps, task, {
            titel: opts.titel,
            text: opts.text,
            abteilung: opts.abteilung,
            owner: opts.owner,
          })
        )
    );

  board
    .command('loeschen <task>')
    .description(
      'Delete an obsolete or doubled card: it leaves lists, tree and counts, its lines stay. By its owner, the department lead or the coordinator; not once Joe left his word on it, not while it waits for him (409)'
    )
    .requiredOption('--grund <grund>', 'Why it can go, e.g. "doppelt zu 1a2b3c4d"')
    .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}')
    .action((task: string, opts: { grund: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardLoeschen(deps, task, opts.grund))
    );

  board
    .command('entscheid')
    .description(
      'Record one of Joe\'s decisions word for word, with where he said it (mailbox:<id>, wiki:<datei:zeile>, commit:<sha>, tw:<uuid>). Never an approval or a send-back: those are clicks on the board. About one field of a point: --bezug punkt:<key>#<feld> (a field of the area\'s profile, e.g. punkt:lv-07#verkehr); the point page then marks exactly that field "veraltet?" while its value is older. Replaces an earlier decision: record it, then propose the chain with `codeman agent board beziehung entscheid:<neu> ersetzt entscheid:<alt>` (Joe or the coordinator confirms). --bulk <datei> --trocken checks an extractor candidate file and writes nothing'
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--zitat <text>', "Joe's sentence, word for word (at most 2000 characters)")
    .option('--quelle <quelle>', 'Where Joe said it: mailbox:<id> | wiki:<datei:zeile> | commit:<sha> | tw:<uuid>')
    .option('--datum <YYYY-MM-DD>', 'When Joe said it')
    .option('--art <art>', 'entscheidung (default) | vorgabe | streichung')
    .option(
      '--bezug <bezug>',
      'What it is about: ms:lv-06, punkt:lv-07#verkehr (one profile field), bereich:level, karte:<uuid> (repeatable)',
      (v: string, p: string[] = []) => [...p, v]
    )
    .option('--bulk <datei>', 'Candidate file (kandidaten.jsonl, one JSON object per line)')
    .option('--trocken', 'With --bulk: check and report only (the only bulk mode of the CLI)')
    .option('--json', 'Machine-readable output')
    .action(
      (opts: {
        projekt?: string;
        zitat?: string;
        quelle?: string;
        datum?: string;
        art?: string;
        bezug?: string[];
        bulk?: string;
        trocken?: boolean;
        json?: boolean;
      }) => run(Boolean(opts.json), (deps) => agentBoardEntscheid(deps, opts))
    );

  board
    .command('punkt <key> <name...>')
    .description(
      "Set a point of the project: a sub-point (--eltern), a place on the map (--art stelle --ort), … Joe, the coordinator and the area's lead (board.json leitung) set points; the same key again updates it (e.g. --zustand)"
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--art <art>', `${PUNKT_ARTEN.join(' | ')} (default punkt)`)
    .option('--bereich <key>', "Area of the project map, e.g. level (a sub-point takes its parent's)")
    .option('--eltern <key>', 'Parent point: this one is its sub-point')
    .option('--zustand <text>', 'Short state, at most 40 characters, e.g. behoben')
    .option('--ort <x,y,karte>', 'Place on the map, e.g. -509,454.5,nk_konzept')
    .option('--quelle <text>', 'Where it comes from (file, report)')
    .option('--thema', "A topic: a milestone or sub-point with its own text (profile), aliases and Joe's words")
    .option(
      '--kein-thema',
      'The point is no topic (sends thema=false; e.g. a check point of the matrix that was made a topic). Careful: an update WITHOUT --art keeps the kind only for a topic, so give --art and --eltern again (e.g. --art unterpunkt --eltern au-sedan)'
    )
    .option(
      '--alias <wort>',
      'A word the topic is known by (repeatable, at most 12; `--alias -` clears them)',
      collect,
      undefined
    )
    .option(
      '--joe-ref <ref>',
      "Joe's words as references: entscheid:<id>, kommentar:<id>, klick:<id> (repeatable; `-` clears them). Only references are stored, never the wording",
      collect,
      undefined
    )
    .option('--json', 'Machine-readable output')
    .action(
      (
        key: string,
        words: string[],
        opts: {
          projekt?: string;
          art?: string;
          bereich?: string;
          eltern?: string;
          zustand?: string;
          ort?: string;
          quelle?: string;
          thema?: boolean;
          keinThema?: boolean;
          alias?: string[];
          joeRef?: string[];
          json?: boolean;
        }
      ) => run(Boolean(opts.json), (deps) => agentBoardPunkt(deps, { key, name: words.join(' '), ...opts }))
    );

  // Steps keep the order they were typed in, whichever of the two options named them.
  let schrittZaehler = 0;
  const schrittSammler =
    (abstecher: boolean) =>
    (v: string, prev: { knoten: string; abstecher: boolean; n: number }[] = []) => [
      ...prev,
      { knoten: v, abstecher, n: schrittZaehler++ },
    ];

  board
    .command('weg <key> <name...>')
    .description(
      "A path through the project tree: steps in order (--schritt, a side trip with --abstecher), optionally the goal it leads to (--ziel). `codeman agent board weg <key> -` takes it back. Joe, the coordinator and the lead of every step's area write paths"
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option(
      '--schritt <ref>',
      'A step: punkt:<key>, bereich:<key>, karte:<uuid>, entscheid:<id> (repeatable, in order)',
      schrittSammler(false)
    )
    .option(
      '--abstecher <ref>',
      'A side trip after the step before it (repeatable, in order with --schritt)',
      schrittSammler(true)
    )
    .option('--ziel <ref>', 'What the path leads to, usually entscheid:<id> or bereich:<key>')
    .option('--json', 'Machine-readable output')
    .action(
      (
        key: string,
        words: string[],
        opts: {
          projekt?: string;
          schritt?: { knoten: string; abstecher: boolean; n: number }[];
          abstecher?: { knoten: string; abstecher: boolean; n: number }[];
          ziel?: string;
          json?: boolean;
        }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardWeg(deps, {
            key,
            name: words.join(' '),
            projekt: opts.projekt,
            ziel: opts.ziel,
            schritte: [...(opts.schritt ?? []), ...(opts.abstecher ?? [])].sort((a, b) => a.n - b.n),
          })
        )
    );

  board
    .command('abschnitte <level-key>')
    .description(
      'The stretches of a level (U, B, E, K, …) for its profile, from a report file: [{von, bis, art, name?, thema?}] in metres'
    )
    .requiredOption(
      '--datei <L7.level.json>',
      "The generator's level file (field sections: at.m, len_m, gen.pattern) or a list of {von, bis, art}; the board never reads a path, this CLI does"
    )
    .option(
      '--thema <U=punkt,B=punkt>',
      'Which topic a pattern is about, e.g. B=brems-slalom,U=ueberholzone (without it no stretch names a topic)'
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--json', 'Machine-readable output')
    .action((level: string, opts: { datei: string; thema?: string; projekt?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) =>
        agentBoardAbschnitte(deps, { level, datei: opts.datei, thema: opts.thema, projekt: opts.projekt })
      )
    );

  const pk = board
    .command('punkt-kommentar')
    .description("Joe's comments and change requests on a point, and the lead's hints (blue i pins)");
  pk.command('ls <punkt-key>')
    .description('Open comments of a point (a level or any milestone with an area): kid, type, place, status, text')
    .option('--alle', 'Also done and taken-back ones')
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--json', 'Machine-readable output')
    .action((key: string, opts: { alle?: boolean; projekt?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardPunktKommentar(deps, { aktion: 'ls', key, ...opts }))
    );
  for (const aktion of ['gesehen', 'erledigt'] as const)
    pk.command(`${aktion} <kid> [satz...]`)
      .description(
        `Mark a comment ${aktion} (kid: at least 8 characters, unambiguous; the point is found by it); the sentence is the answer Joe reads`
      )
      .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
      .option('--json', 'Machine-readable output')
      .action((kid: string, satz: string[], opts: { projekt?: string; json?: boolean }) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardPunktKommentar(deps, { aktion, kid, text: (satz ?? []).join(' '), projekt: opts.projekt })
        )
      );
  pk.command('zeichnung <kid> [ziel]')
    .description(
      'Save the drawing view of a change request (made by the browser) as a file; --original saves the original picture instead'
    )
    .option('--original', 'The original picture instead of the view')
    .option('--force', 'Replace an existing file (never through a symbolic link)')
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--json', 'Machine-readable output')
    .action(
      (
        kid: string,
        ziel: string | undefined,
        opts: { original?: boolean; force?: boolean; projekt?: string; json?: boolean }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardPunktKommentarZeichnung(deps, {
            kid,
            ziel,
            original: opts.original,
            force: opts.force,
            projekt: opts.projekt,
          })
        )
    );
  pk.command('hinweis <punkt-key> <satz...>')
    .description(
      'A hint on the point page (blue i pin), only for the lead of its area. Without a place option it is a hint on the whole point'
    )
    .option('--m <meter>', 'Place on the route in metres (level pages)')
    .option('--bild <id>', 'Or the id of one picture of the point')
    .option(
      '--merkmal <feld>',
      'Or the key of one feature (field) of the point (not on level pages: there use --konzept)'
    )
    .option(
      '--konzept <feld>',
      'Or a part of the level concept: spieltyp, kapitel or interessant-<8 hex> (level pages)'
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--json', 'Machine-readable output')
    .action(
      (
        key: string,
        satz: string[],
        opts: { m?: string; bild?: string; merkmal?: string; konzept?: string; projekt?: string; json?: boolean }
      ) =>
        run(Boolean(opts.json), (deps) =>
          agentBoardPunktKommentar(deps, { aktion: 'hinweis', key, text: satz.join(' '), ...opts })
        )
    );

  board
    .command('look <punkt-key> <stufe> [satz...]')
    .description(
      'Look stage of a point (only where its page shows one): "kandidat" puts a picture of the point up for Joe (--bild required), "offen" sets it back to open. Only Joe approves, in the board'
    )
    .option(
      '--bild <id>',
      `The id of a picture of the point (for kandidat; repeat for up to ${MAX_KANDIDAT_BILDER} pictures, each with its own state)`,
      collect
    )
    .option(
      '--sha <hex>',
      'The state of the pictures that have none stored: 7-40 hex characters (git rev-parse --short HEAD). A picture uploaded with a state keeps it; a different one is refused'
    )
    .option('--ohne-stand <grund>', 'For pictures without code: why there is no state. Excludes --sha')
    .option('--stand <bild-id=sha>', 'The state of ONE picture: <bild-id>=<7-40 hex> (repeatable)', collect)
    .option('--ohne-stand-fuer <bild-id=grund>', 'ONE picture has no code: <bild-id>=<Grund> (repeatable)', collect)
    .option('--dev <ref>', 'The ref "in dev" is judged against (default: origin/dev, else dev); needs --sha')
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--json', 'Machine-readable output')
    .action(
      (
        key: string,
        stufe: string,
        satz: string[],
        opts: {
          bild?: string[];
          projekt?: string;
          json?: boolean;
          sha?: string;
          ohneStand?: string;
          stand?: string[];
          ohneStandFuer?: string[];
          dev?: string;
        }
      ) => {
        // The approval is Joe's click in the browser, never a CLI verb: refused here, like `board abnehmen`, before any
        // handler runs and without a request (the server refuses `abgenommen` on this way in as well).
        if (stufe !== 'kandidat' && stufe !== 'offen') {
          console.error(
            palette.err(
              `${GLYPH.fail} look ${stufe}: ${stufe === 'abgenommen' ? "the approval is Joe's click in the browser, never a CLI verb (you set 'kandidat' with a picture, or 'offen')" : "only 'kandidat' or 'offen'"}`
            )
          );
          process.exitCode = BOARD_EXIT.refused;
          return;
        }
        return run(Boolean(opts.json), (deps) =>
          agentBoardLook(deps, {
            key,
            stufe,
            text: (satz ?? []).join(' '),
            bild: opts.bild,
            projekt: opts.projekt,
            sha: opts.sha,
            ohneStand: opts.ohneStand,
            stand: opts.stand,
            ohneStandFuer: opts.ohneStandFuer,
            dev: opts.dev,
          })
        );
      }
    );

  board
    .command('spielstand [rest...]')
    .description(
      'The platform reports how far a pick of Joe is in the game: `board spielstand <ereignis> --kopie <id> --status in-dev|bild-passt|bild-weicht|nicht-geprueft|markiert [--dev-sha <40hex>] [--beleg <text>] [--tag <name>]`. The lead of the department plattform reports all of them; the lead of the department of the card only in-dev; anyone else is refused (exit 4). bild-passt, bild-weicht and nicht-geprueft need --dev-sha (the dev state compared on); markiert needs --tag. An unknown option is exit 2'
    )
    .option('--kopie <id>', 'The picture (id of the copy, from the [Board-Stand] line)')
    .option('--status <status>', 'in-dev | bild-passt | bild-weicht | nicht-geprueft | markiert')
    .option(
      '--dev-sha <hex>',
      'The dev state (40 hex) the picture was compared on; needed for bild-passt, bild-weicht, nicht-geprueft'
    )
    .option('--beleg <text>', 'One line, at most 300 characters (why the picture differs, what could not be checked)')
    .option('--tag <name>', 'The tag that was set; needed for markiert')
    .option('--json', 'Machine-readable output')
    .allowUnknownOption()
    .action(
      (
        rest: string[],
        opts: { kopie?: string; status?: string; devSha?: string; beleg?: string; tag?: string; json?: boolean }
      ) =>
        run(Boolean(opts.json), async (deps) => {
          const unbekannt = rest.find((x) => x.startsWith('-'));
          if (unbekannt)
            return failWith(
              deps,
              `unbekannte Option ${unbekannt} (erlaubt: --kopie, --status, --dev-sha, --beleg, --tag, --json)`,
              RC_AUFRUF
            );
          if (rest.length !== 1)
            return failWith(deps, 'board spielstand <ereignis> --kopie <id> --status <status>', RC_AUFRUF);
          return agentBoardSpielstand(deps, { ereignis: rest[0], ...opts });
        })
    );

  board
    .command('kopie [rest...]')
    .description(
      'Fetch a stored picture of a card into a file: `board kopie <karte> <kopie-id> --ziel <datei> [--sha256 <64hex>]`. Never overwrites (a target that exists is exit 2); with --sha256 the bytes must have exactly that hash (else exit 1, nothing written); an unknown card or copy is exit 4; an unknown option exit 2'
    )
    .option('--ziel <datei>', 'The file to write (must not exist)')
    .option('--sha256 <hex>', 'The expected sha256 (64 hex characters)')
    .option('--json', 'Machine-readable output: { datei, sha256, bytes, kopie }')
    .allowUnknownOption()
    .action((rest: string[], opts: { ziel?: string; sha256?: string; json?: boolean }) =>
      run(Boolean(opts.json), async (deps) => {
        const unbekannt = rest.find((x) => x.startsWith('-'));
        if (unbekannt)
          return failWith(deps, `unbekannte Option ${unbekannt} (erlaubt: --ziel, --sha256, --json)`, RC_AUFRUF);
        if (rest.length !== 2) return failWith(deps, 'board kopie <karte> <kopie-id> --ziel <datei>', RC_AUFRUF);
        return agentBoardKopie(deps, { karte: rest[0], kopie: rest[1], ziel: opts.ziel ?? '', sha256: opts.sha256 });
      })
    );

  board
    .command('wiki-auszug <punkt-key> <seite>')
    .description(
      `A section of a wiki page for a point: <pfad>#<abschnitt> below ${WIKI_ROOT} (run by the lead where the wiki lives). The CLI reads the page; the board only stores the extract with its date`
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--json', 'Machine-readable output')
    .action((punkt: string, seite: string, opts: { projekt?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardWikiAuszug(deps, { punkt, ref: seite, projekt: opts.projekt }))
    );

  board
    .command('beziehung <von> <art> <nach>')
    .description(
      'Relate two things: punkt:<key>, karte:<uuid>, entscheid:<id>, bereich:<key>; the target may be wiki:<pfad>. Kinds: bezieht_sich_auf, kommt_vorbei_an, fuehrt_durch, faehrt_ueber, liegt_in, haengt_ab_von, entscheidung_zu, verweist, verkehr, ersetzt (board.json may add). From your card it counts at once; between other things it is a proposal until the area\'s lead confirms. ersetzt: entscheid:<neu> ersetzt entscheid:<alt>, only between two decisions (a recorded one, or Joe\'s answer at a card: name the QUESTION id, entscheid:<frage-id>, which stays when he changes the answer; an answer id is mapped to the valid answer of its question); an agent only proposes it, Joe or the coordinator confirms (shown as "abgelöst durch")'
    )
    .option('--projekt <projekt>', 'Project of board.json (default: the standard project)')
    .option('--warum <text>', 'Why, one sentence (at most 300 characters)')
    .option('--quelle <text>', 'Where it comes from')
    .option('--weg', 'Take this relation back')
    .option('--berechnet', 'Computed by a script or export: always a proposal until the lead confirms')
    .option('--json', 'Machine-readable output')
    .action(
      (
        von: string,
        art: string,
        nach: string,
        opts: { projekt?: string; warum?: string; quelle?: string; weg?: boolean; berechnet?: boolean; json?: boolean }
      ) => run(Boolean(opts.json), (deps) => agentBoardBeziehung(deps, { von, art, nach, ...opts }))
    );

  for (const [verb, wert, needsGrund, desc] of [
    ['start', 'aktiv', false, 'Start the card: status aktiv, you become its owner'],
    ['stop', 'neu', false, 'Stop work on the card: aktiv or wartet back to neu (the owner stays)'],
    ['warten', 'wartet', true, `The card waits: status wartet; without a reason "${WARTEN_STANDARDGRUND}"`],
    [
      'fertig',
      'fertig',
      false,
      'Done: status fertig; needs the chips plan impl tests commit review wiki, or --ohne-chips <grund>',
    ],
    ['parken', 'geparkt', true, 'Park the card: status geparkt with a reason'],
  ] as const) {
    const c = board
      .command(
        verb === 'warten' ? `${verb} <task> [grund...]` : needsGrund ? `${verb} <task> <grund...>` : `${verb} <task>`
      )
      .description(desc)
      .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}');
    if (verb === 'fertig') c.option('--ohne-chips <grund>', 'Done without all chips, with the reason');
    c.action((task: string, a2: unknown, a3: unknown) => {
      const opts = (needsGrund ? a3 : a2) as { json?: boolean; ohneChips?: string };
      const grund = needsGrund ? ((a2 as string[] | undefined) ?? []).join(' ') : undefined;
      return run(Boolean(opts.json), (deps) =>
        agentBoardStatus(deps, task, wert, {
          ...(grund ? { grund } : {}),
          ...(opts.ohneChips ? { ohneChips: opts.ohneChips } : {}),
        })
      );
    });
  }

  board
    .command('braucht <task> [andere...]')
    .description('Cards this one waits for (full uuids); --weg removes one')
    .option('--weg <task>', 'No longer needed (repeatable)', (v: string, p: string[] = []) => [...p, v])
    .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}')
    .action((task: string, andere: string[], opts: { weg?: string[]; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardBraucht(deps, task, andere ?? [], opts.weg ?? []))
    );

  board
    .command('tag <task> <changes...>')
    // `-impl` is a tag off, not an option.
    .allowUnknownOption()
    .description('Tags on (+name) and off (-name), as ntask tag; agent/joe/geparkt stay, joe_ok only by a board click')
    .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}')
    .action((task: string, changes: string[], opts: { json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardTag(deps, task, changes))
    );

  board
    .command('liste')
    .description("Board cards in ntask's task shape, filtered like ntask list")
    .option('--abt <abt>', 'Department')
    .option('--status <status>', 'pending, completed, neu, aktiv, wartet, fertig, geparkt')
    .option('--tag <tag>', 'Tag')
    .option('--projekt <projekt>', 'Project')
    .option('--limit <n>', '1-200 (default 50)')
    .option('--offset <n>', 'Skip n')
    .option('--seit-tage <n>', 'Finished within n days (1-30)')
    .option('--bezug <ref>', 'Cards related to it: punkt:lv-06, bereich:level, entscheid:<id>, wiki:<pfad>')
    .option('--json', 'ntask envelope: {ok, ergebnis: [...]} or {fehler, art}')
    .action(
      (opts: {
        abt?: string;
        status?: string;
        tag?: string;
        projekt?: string;
        limit?: string;
        offset?: string;
        seitTage?: string;
        bezug?: string;
        json?: boolean;
      }) => run(Boolean(opts.json), (deps) => agentBoardListe(deps, opts))
    );

  board
    .command('zeige <task>')
    .description("One board card in ntask's task shape (annotations, tags, braucht)")
    .option('--json', 'ntask envelope: {ok, ergebnis} or {fehler, art}')
    .action((task: string, opts: { json?: boolean }) => run(Boolean(opts.json), (deps) => agentBoardZeige(deps, task)));

  board
    .command('projekt <task> <projekt>')
    .description(
      'Move the card to another project folder (a project of board.json, or _ohne). Only the coordinator of the target project (for _ohne: of the current one) or Joe in the board'
    )
    .option('--json', 'Machine-readable output')
    .action((task: string, projekt: string, opts: { json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardProjekt(deps, task, projekt))
    );

  board
    .command('weitergeben <plan> <an>')
    .description(
      "Hand a plan (not yet accepted) on to a lead of an area of its project (area key like verkehr, or the lead's name or id) or back to the coordinator. Only the coordinator or the session it is assigned to; the recipient gets the order in its mailbox"
    )
    .option('--json', 'Machine-readable output')
    .action((plan: string, an: string, opts: { json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardWeitergeben(deps, plan, an))
    );

  board
    .command('zurueckziehen <ziel>')
    .description(
      "Withdraw an approval request or an open decision question: <ziel> is its id (best the full id from 'codeman agent board show'; a short prefix may match several, then nothing happens) or a card (its open request, else its only open question). Only the card's owner or the project's coordinator. It stays in the log, marked; Joe no longer sees it waiting. The owner and the asker get one mailbox line"
    )
    .requiredOption('--grund <text>', 'Why (one sentence, ≤ 500)')
    .option('--json', 'Machine-readable output')
    .action((ziel: string, opts: { grund?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) => agentBoardZurueckziehen(deps, ziel, opts.grund))
    );

  board
    .command('annehmen <plan>')
    .description(
      'Accept a plan assigned to you: creates the Taskwarrior task with your wrapper (or links --task) and links it'
    )
    .option('--task <uuid>', 'Link this existing Taskwarrior task instead of creating one')
    .option('--abt <abt>', 'Department, when the draft has none')
    .option('--text <text>', 'Task title for Taskwarrior (≤ 100), when the draft title does not fit')
    .option('--json', 'Machine-readable output')
    .action((entwurf: string, opts: { task?: string; abt?: string; text?: string; json?: boolean }) =>
      run(Boolean(opts.json), (deps) =>
        agentBoardAnnehmen(deps, { entwurf, task: opts.task, abt: opts.abt, text: opts.text })
      )
    );

  const help: Record<WriteVerb, string> = {
    ursache: 'Cause',
    befund: 'Finding (measurement, log)',
    fix: 'Fix (give --commit)',
    beleg: 'Evidence after the fix (needs --datei)',
    notiz: 'Note (not a station; start a planning note with "Plan:")',
  };
  for (const verb of WRITE_VERBS) {
    board
      .command(`${verb} <task> <text...>`)
      .description(`${help[verb]}; first line is the title. One line back`)
      .option(
        '--datei <pfad>',
        'File as reference (repeatable), checked here; a picture or video up to 10 MB is also copied into the board',
        collect
      )
      .option('--commit <sha[@repo]>', 'Commit as reference (repeatable)', collect)
      .option('--titel <titel>', 'Task title, shown only while Taskwarrior does not know the task')
      .option(
        '--joe <satz>',
        'One sentence for Joe in everyday words: what this step means for him (no file names, hashes, test names)'
      )
      .option('--trotzdem', 'Send --joe even if the check finds technical words (the board marks it)')
      .option('--json', 'Machine-readable output')
      .action(
        (
          task: string,
          words: string[],
          opts: {
            datei?: string[];
            commit?: string[];
            titel?: string;
            joe?: string;
            trotzdem?: boolean;
            json?: boolean;
          }
        ) =>
          run(Boolean(opts.json), (deps) =>
            agentBoardWrite(deps, {
              verb,
              task,
              text: words.join(' '),
              dateien: opts.datei,
              commits: opts.commit,
              titel: opts.titel,
              joe: opts.joe,
              trotzdem: opts.trotzdem,
            })
          )
      );
  }
}
