/**
 * @fileoverview Problem board API (downstream, Randalix fork; src/board/).
 *
 *   GET  /api/board                  cards (Taskwarrior problems + protocol files), compact
 *   GET  /api/board/:task            one card with its flow (task = full uuid or unique prefix)
 *   POST /api/board/:task/eintrag    an AGENT entry {station, text, refs?, titel?}
 *   POST /api/board/:task/klick      a board CLICK {art: abnahme|nachbessern, text?, ort}
 *   POST /api/board/:task/projekt    move a card to another project folder {nach}
 *
 * Who may write what:
 * - `eintrag` needs a resolved calling session (the `X-Codeman-Parent-Session` header
 *   `codeman agent` sends) and takes only ursache/befund/fix/beleg/notiz. The author is the
 *   resolved session, never a body field.
 * - `klick` REFUSES a caller that resolves to a session: an agent's CLI cannot approve.
 *   Each click records whether it came from the board UI (`X-Codeman-Board-Ui: 1` and, when
 *   the browser sends it, `Sec-Fetch-Site: same-origin`) or from a direct API call, plus
 *   user agent and IP. Codeman has no password, so this marks origin, it does not prove it:
 *   a click is an approval like the approval page, NEVER a release for merge, deploy or
 *   deletion (those stay at the console).
 * - A rework click posts its reason to the owner's mailbox, marked as a board click. When the
 *   owner sleeps, is gone or has no session, a copy goes to the board.json `koordinator`.
 *
 * - Stand-Sperren S2a: a decision with a picture and every picture of an approval request carry the state they were made at
 *   (`refs[].stand` = a `BildStand`, or `refs[].ohneStand` = why there is none); a picture with neither is 400 unless the request's own
 *   `commit` / `ohneStand` (a decision: `ohneStand`) covers it. The server forms the state of the whole itself (`entscheidung.stand`,
 * - `GET /api/board/stand-pflicht` answers `{ an }`: the switch `stand_pflicht` of board.json as the server reads it now (per request, no restart).
 *   Off: no state is REQUIRED (a state that is sent is still checked). `optionen[].bilder` / `ohneOption` (Nachtrag 6) say which picture belongs to
 *   which option; from the first picture on every picture must be named (400), and no picture may be under an option AND under none.
 *   Joe's click (`entschieden`, `abnahme`, `nachbessern`) on a picture without a state is never refused: it carries `nachpruefung: { grund: 'stand-fehlt' }`.
 *   The server forms the state of the whole itself (`entscheidung.stand`,
 *   `anfrage.stand`), refuses a contradiction (K7) and a `bild_sha256` that differs from the stored copy (the copy is stored byte for byte).
 * Nothing here writes to Taskwarrior; reads go through the cached, single-flight tw-source.
 * Every write broadcasts `board:updated {task}` so an open panel reloads that card.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse, type ApiResponse } from '../../types.js';
import { resolveParentSessionId } from '../route-helpers.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  AGENT_STATIONS,
  BoardInputError,
  BoardRateLimiter,
  KOPIE_MIME,
  MAX_ANHANG_BYTES,
  MAX_JOE_TITLE_CHARS,
  MAX_KARTE_BYTES,
  NO_FLOW_STATION_SET,
  MAX_PRUEFPUNKTE,
  normalizePruefpunkte,
  normalizeCommit,
  normalizeOhneStand,
  normalizeStand,
  helferNameOk,
  helferVon,
  HELFER_STATION,
  SLOT_STATION,
  SLOT_ORTE,
  UUID_RE,
  normalizeSlotZeile,
  type SlotZeile,
  MAX_HELFER_JE_KARTE,
  STAND_FELDER,
  type StandFeld,
  type StandFelder,
  standSatz,
  normalizeUrteil,
  normalizeTeile,
  sniffOk,
  textProblem,
  type AgentStation,
  type AnfrageCommit,
  type BoardEntry,
  type BoardTeil,
  type BoardStore,
} from '../../board/board-store.js';
import { sendFileBody } from './file-routes.js';
import { anfrageProblem, jargonIn, MAX_FRAGE_CHARS } from '../../board/joe-text.js';
import { deriveDecisions, gehandeltNach, openDecisions } from '../../board/board-decisions.js';
import type {
  BoardCard,
  BoardDetail,
  BoardList,
  BoardService,
  BoardSessionView,
  ResolveResult,
} from '../../board/board-service.js';
import { neuesterStand, standMischen } from '../../board/board-stand.js';
import { deriveFlow, pruefStand, type FlowPruefpunkt } from '../../board/board-flow.js';
import { cardProjekt } from '../../board/board-projects.js';
import { klickSchluessel, klickWeg } from '../../board/board-leitplanke.js';
import { startPunkte } from '../../board/board-punkte.js';
import type { WegStore } from '../../board/board-wege.js';
import type { OrdnungStore } from '../../board/board-ordnung.js';
import { deriveKarte, istGeloescht } from '../../board/board-karte.js';
import { bildStandText, commitZeile, keinCodeStand, pruefZeit } from '../../board/board-commit.js';
import { StandDienst, bilderEinerWahl } from './board-stand-dienst.js';
import { StandStore } from '../../board/board-stand-store.js';
import { registerBoardSpielstandRoutes } from './board-spielstand-routes.js';
import { pruefeBildStaende, pruefeOptionBilder } from '../../board/board-bild-stand-pruefung.js';
import { standPflichtAn } from '../../board/board-stand-pflicht.js';
import { loadBoardConfig } from '../../board/tw-source.js';

/**
 * Pflicht-Stand (BK 42641594): a NEW approval request has exactly one of `commit` (the state the agent's git named) and `ohneStand`
 * (`{ grund }`, for something without code). The words name BOTH ways, as the CLI spells them.
 */
export const STAND_PFLICHT_FEHLER =
  'a new approval request needs its state: give `--sha <stand>` (the commit, from `git rev-parse --short HEAD` in your working tree; `--commit` works too) or, for something without code (concept pictures, plans), `--ohne-stand "<Grund>"`';
/** Stand-Sperren S2a: a decision with a picture needs the state of EVERY picture (its sidecar, `--sha`, `--stand`, or the reason it has no code). */
export const ENTSCHEIDUNG_STAND_PFLICHT_FEHLER =
  'a decision with a picture needs the state of EVERY picture: its sidecar (<datei>.stand.json), `--sha <stand>` (from `git rev-parse --short HEAD`) or `--stand <datei>=<sha>`, or for pictures without code (concept pictures, plans) `--ohne-stand "<Grund>"` or `--ohne-stand-fuer <datei>="<Grund>"`';
export const BILD_PASST_NICHT_FEHLER =
  'Bild passt nicht zu seinem Stand (bild_sha256 weicht vom gespeicherten Bild ab)';
export const STAND_BEIDES_FEHLER =
  'commit and ohneStand exclude each other: give `--sha <stand>` or `--ohne-stand "<Grund>"`, not both';
import { OHNE } from '../../board/board-paths.js';
import { agentInbox } from '../agent-inbox.js';
import { sessionWaits } from '../session-wait-registry.js';
import type { InboxNudger } from '../inbox-nudger.js';
import { registerBoardPlanRoutes } from './board-plan-routes.js';
import { registerBoardCommentRoutes } from './board-comment-routes.js';
import { JoeBilder, bilderZeile, registerJoeBildRoute } from './board-joe-bild.js';
import { herkunft, KONSOLE_HINWEIS } from '../../board/board-comments.js';
import { registerBoardKarteRoutes } from './board-karte-routes.js';
import { registerBoardMsRoutes } from './board-ms-routes.js';
import { registerBoardPunktKommentarRoutes } from './board-punkt-kommentar-routes.js';
import { lookDienst } from './board-look-routes.js';
import { familieDienst, registerBoardFamilieRoutes, type BaumHolder } from './board-familie-routes.js';
import { abnahmeDienst, registerBoardAbnahmeRoutes } from './board-abnahme-routes.js';
import { strasseDienst } from './board-strasse-dienst.js';
import { arbeitDienst } from './board-arbeit-dienst.js';
import { IMPORT_SESSION } from '../../board/board-comments.js';
import { IMPORT_AUTOR } from '../../board/board-import.js';
import { ABT_RE, MAX_GRUND, MAX_KARTE_TITEL, MAX_TAGS, TAG_RE } from '../../board/board-karte.js';
import { FREMD_MELDUNG, FREMD_STATIONEN, FremdMelder, fremdLabel } from '../../board/board-fremd.js';
import { abteilungOf } from '../../board/board-projects.js';
import { foldSlots, slotAnsicht, slotZeitAufloesen } from '../../board/board-slot.js';
import { datumVon, uhrzeit } from '../../board/board-zeit.js';
import { MsLookStore } from '../../board/board-ms-look.js';
import { MsKommentarStore } from '../../board/board-ms-kommentar.js';
import { MsPending } from '../../board/board-ms-pending.js';
import { registerBoardLevelkarteRoutes } from './board-levelkarte-routes.js';
import { registerBoardVerlaufRoute } from './board-fuerdich-verlauf-routes.js';
import { registerBoardEntscheidRoutes } from './board-entscheid-routes.js';
import { registerBoardPunkteRoutes } from './board-punkte-routes.js';
import type { PunktStore } from '../../board/board-punkte.js';
import type { EntscheidStore } from '../../board/board-entscheide.js';
import type { BoardIndex } from '../../board/board-index.js';
import type { MsInfoStore } from '../../board/board-ms-info.js';

export const BOARD_UPDATED_EVENT = 'board:updated';
const AGENT_STATION_SET = new Set<string>(AGENT_STATIONS);

/**
 * Who may set a card's milestone and write its progress line (BK 2cff1807, F1): the card's owner (its session, or its creator
 * while it has none), the lead of its department, or a coordinator of its project. ONE rule for both routes: only the rule is
 * shared, each route answers in its own way (the milestone route with 409 and a log line, the progress route with 403).
 */
/** The id of the card's owner by the rule of `darfAufKarte`: its `zustaendig` session, else the author of its head line; null = nobody. */
function ownerIdDerKarte(deps: Pick<BoardRouteDeps, 'store'>, card: BoardCard): string | null {
  const entries = deps.store.read(card.task);
  const z = deriveKarte(entries);
  const id = z?.zustaendig
    ? z.zustaendig.session
    : (entries.find((e) => e.station === 'karte')?.autor?.session ?? null);
  // W2 (Code-Review D): the import's author is nobody (as in `lastAgent`): an imported card without `zustaendig` has no owner yet.
  return id === IMPORT_SESSION ? null : id;
}

export function istOwnerDerKarte(deps: Pick<BoardRouteDeps, 'store'>, card: BoardCard, from: string): boolean {
  if (card.owner?.session?.id === from) return true;
  return ownerIdDerKarte(deps, card) === from;
}

/** Whether the card has an owner at all (a card of Taskwarrior without owner, without `zustaendig` and without a head has none). */
export function hatOwner(deps: Pick<BoardRouteDeps, 'store'>, card: BoardCard): boolean {
  return !!card.owner || ownerIdDerKarte(deps, card) !== null;
}

export function darfAufKarte(deps: Pick<BoardRouteDeps, 'store' | 'service'>, card: BoardCard, from: string): boolean {
  if (istOwnerDerKarte(deps, card, from)) return true;
  if (deps.service.istKoordinator(card.projekt, from)) return true;
  // The same rule as moving and deleting a card: an area's lead, or the department's own lead.
  return deps.service.istLeitungDerAbteilung(card.projekt, card.abt ?? null, from);
}

/**
 * Does a decision or request name a picture that has no state? A picture counts when it is a stored copy (a `datei` ref with a copy) with
 * neither its own `stand` nor its own `ohneStand`, and the whole has no state that covers it (`stand`: a decision's or request's own state;
 * for a request also its `commit` / `ohneStand`). Joe's click on such a thing is never refused: it only gets the note `nachpruefung`.
 */
export function bildOhneStand(
  refs: readonly import('../../board/board-store.js').BoardRef[] | undefined,
  gesamt?: { stand?: unknown; commit?: unknown; ohneStand?: unknown } | unknown
): boolean {
  const g = (gesamt ?? {}) as {
    stand?: unknown;
    commit?: unknown;
    ohneStand?: unknown;
    sha?: unknown;
    mehrere?: unknown;
  };
  // A decision passes its own `stand` (the state itself, possibly `{ mehrere }`), a request its `anfrage` object.
  if (
    g.sha !== undefined ||
    g.mehrere !== undefined ||
    g.ohneStand !== undefined ||
    g.commit !== undefined ||
    g.stand !== undefined
  )
    return false;
  return (refs ?? []).some((r) => r.art === 'datei' && !!r.kopie && !r.stand && !r.ohneStand);
}

export interface BoardRouteDeps {
  store: BoardStore;
  service: BoardService;
  /** `stand_pflicht` of board.json, read per use (board-stand-pflicht.ts); tests pass their own. Default: board.json of the data dir. */
  standPflicht?: () => boolean;
  limiter?: BoardRateLimiter;
  /** `neu` budget (10 per hour per session); tests pass their own. */
  limiterNeu?: BoardRateLimiter;
  /** Verdict budget (120 per 10 min per origin and way, Review Prüfpunkte K2); tests pass their own. */
  limiterUrteil?: BoardRateLimiter;
  nudger?: Pick<InboxNudger, 'schedule'>;
  /** Copy target for a rework whose owner sleeps, is gone or has no session (board.json `koordinator`). */
  koordinator?: (projekt?: string | null) => BoardSessionView | null;
  /** All coordinators of a project (board.json `koordinator` as a list): each has the rights. Default: the first. */
  koordinatoren?: (projekt?: string | null) => BoardSessionView[];
  /** cc target for an assignment (board.json `gf`); falls back to the coordinator. */
  gf?: (projekt?: string | null) => BoardSessionView | null;
  /** Milestone profiles (Steckbrief); their routes exist only when given. */
  msInfo?: MsInfoStore;
  /** Joe's recorded decisions per project; their routes exist only when given. */
  entscheide?: EntscheidStore;
  /** Points and relations per project; their routes exist only when given. */
  punkte?: PunktStore;
  /** Paths through the project tree and "Kenne ich" (v4b); their routes exist only when given. */
  wege?: WegStore;
  /** Folders and order in the project tree; their routes exist only when given. */
  ordnung?: OrdnungStore;
  /** bezug → decisions, clicks, answers and relations per project (Block 7). */
  index?: BoardIndex;
  /** board.json `levelkarten` (an absolute folder), read per request; absent or relative switches the level maps off. */
  levelkarten?: () => string | undefined | null;
  /** Tests: the wait and clock of the level comment bundle (board-punkt-kommentar-mailer.ts). */
  punktMailer?: { debounceMs?: number; now?: () => number };
  /** Tests: the window (ms) in which several foreign entries of one session on one card give one mailbox line. */
  fremdFensterMs?: number;
  /** S3/S4: the timer (every 15 minutes) runs unless a test says `false`. */
  standTimer?: boolean;
  /** S3/S4 tests: the clock of the service (default `Date.now`). */
  standNow?: () => number;
  /** S3/S4 tests: filled with the service the routes made, so a test can run its timer and wait for it. */
  standOut?: { dienst?: StandDienst; stand?: StandStore };
  /** Set by `registerBoardRoutes` for the routes it registers (the look route marks Joe's approval of a candidate). */
  standDienst?: StandDienst;
}

/** Whether a session is one of a project's coordinators (the rights; mail still goes to `koordinator`). */
export function istKoordinator(
  deps: Pick<BoardRouteDeps, 'koordinator' | 'koordinatoren'>,
  projekt: string | null | undefined,
  from: string | null | undefined
): boolean {
  if (!from) return false;
  const list = deps.koordinatoren ? deps.koordinatoren(projekt) : [deps.koordinator?.(projekt) ?? null];
  return list.some((s) => s?.id === from);
}

export function resolveError(r: Exclude<ResolveResult, { task: string }>): { code: number; body: ApiResponse<never> } {
  if (r.error === 'invalid') {
    return {
      code: 400,
      body: createErrorResponse(ApiErrorCode.INVALID_INPUT, 'task must be a uuid or a prefix of 4+ hex'),
    };
  }
  if (r.error === 'ambiguous') {
    return {
      code: 409,
      body: createErrorResponse(ApiErrorCode.CONFLICT, `ambiguous task prefix: ${(r.matches ?? []).join(', ')}`),
    };
  }
  if (r.error === 'unavailable') {
    return {
      code: 503,
      body: createErrorResponse(
        ApiErrorCode.OPERATION_FAILED,
        'Taskwarrior not reachable: an unknown task id cannot be checked now, try again shortly'
      ),
    };
  }
  return { code: 404, body: createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such task or plan') };
}

export function parentHeader(req: FastifyRequest): string {
  const h = req.headers['x-codeman-parent-session'];
  const raw = Array.isArray(h) ? h[0] : h;
  return typeof raw === 'string' ? raw.trim() : '';
}

/** Whether the request carries the board UI's own marker (and is not cross-site). */
export function clickOrigin(req: FastifyRequest): 'browser-ui' | 'api' {
  const ui = req.headers['x-codeman-board-ui'];
  const site = req.headers['sec-fetch-site'];
  const sameOrigin = site === undefined || site === 'same-origin';
  return ui === '1' && sameOrigin ? 'browser-ui' : 'api';
}

export function registerBoardRoutes(app: FastifyInstance, ctx0: SessionPort & EventPort, deps: BoardRouteDeps): void {
  // D (W2): every `board:updated` drops the service's short cache of built cards, whichever route sends it. The wrapper keeps
  // everything else of the context (prototype chain), only `broadcast` is ours.
  const ctx: SessionPort & EventPort = Object.create(ctx0, {
    broadcast: {
      value: (event: string, data: unknown) => {
        if (event === BOARD_UPDATED_EVENT) deps.service.forget();
        return ctx0.broadcast(event as never, data as never);
      },
    },
  });
  const limiter = deps.limiter ?? new BoardRateLimiter();
  const limiterNeu = deps.limiterNeu ?? new BoardRateLimiter(10, 60 * 60_000);
  // Verdicts have their own pot: three play tests of 8 points would eat the 30 board clicks (Review K2).
  const limiterUrteil = deps.limiterUrteil ?? new BoardRateLimiter(120, 10 * 60_000);
  /**
   * Copies uploaded but not yet named by an entry (id → who, which card, type, size). The CLI
   * names them right after the upload, or deletes them when its entry fails; the map only bounds
   * its own size (an hour), it never deletes a file.
   */
  const joeBilder = new JoeBilder();
  const sweepTimer = setInterval(() => joeBilder.sweep(), 10 * 60_000);
  sweepTimer.unref?.();
  app.addHook('onClose', async () => clearInterval(sweepTimer));
  /** Refused milestone attempts on the card (BK 675aafab): at most one note per card and session in 10 min. */
  const msAbgelehnt = new Map<string, number>();
  const MS_ABGELEHNT_MS = 10 * 60_000;
  const vermerkeMeilensteinAbgelehnt = (
    card: { task: string; meilensteinEintrag?: { key: string | null } | null },
    from: string,
    body: { meilenstein?: unknown; folgt?: unknown }
  ): void => {
    const jetzt = Date.now();
    for (const [k, t] of msAbgelehnt) if (jetzt - t >= MS_ABGELEHNT_MS) msAbgelehnt.delete(k);
    const key = `${card.task}:${from}`;
    if (msAbgelehnt.has(key)) return;
    msAbgelehnt.set(key, jetzt);
    const name = ctx.sessions.get(from)?.name ?? from.slice(0, 8);
    const ziel = (v: unknown) => (typeof v === 'string' ? v.slice(0, 64) : v === null ? 'keiner' : '?');
    const teile: string[] = [];
    if (body.meilenstein !== undefined)
      teile.push(`Meilenstein ${card.meilensteinEintrag?.key ?? 'keiner'} → ${ziel(body.meilenstein)}`);
    if (Array.isArray(body.folgt))
      teile.push(`folgt (${body.folgt.length} Karte${body.folgt.length === 1 ? '' : 'n'})`);
    try {
      deps.store.append({
        task: card.task,
        station: 'notiz',
        text: `abgelehnt: ${teile.join(', ')} durch ${name}`,
        autor: { session: from, name },
        leise: true,
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
    } catch {
      // A full or read-only card: the server log below still has it.
    }
  };
  const pendingKopien = new Map<string, { task: string; from: string; mime: string; size: number; at: number }>();
  /**
   * The copies `refs` name: each one this session uploaded for this card (POST /kopie), named
   * once, with the type and size the upload stored, so no plan attachment or other file passes
   * as a copy. Null when one does not qualify.
   */
  const claimKopien = (refs: unknown[], task: string, from: string): string[] | null => {
    const named: string[] = [];
    for (const ref of refs) {
      const k = (ref as { kopie?: { id?: unknown; mime?: unknown; size?: unknown } } | null)?.kopie;
      if (k === undefined) continue;
      const p = typeof k?.id === 'string' ? pendingKopien.get(k.id) : undefined;
      if (!p || p.task !== task || p.from !== from || p.mime !== k.mime || p.size !== k.size) return null;
      if (named.includes(k.id as string)) return null;
      named.push(k.id as string);
    }
    return named;
  };
  /** THE one value of the switch `stand_pflicht`: the route and every check below read it here, fresh at every use (no restart). */
  const standPflicht = (): boolean => (deps.standPflicht ? deps.standPflicht() : standPflichtAn(loadBoardConfig()));
  /** sha256 of a stored copy (the bytes as they were uploaded: the board never re-encodes a copy); null when it cannot be read. */
  const kopieHash = (task: string, id: string): Promise<string | null> =>
    new Promise((resolve) => {
      const h = createHash('sha256');
      const st = createReadStream(deps.store.anhangPath(task, id));
      st.on('data', (c) => h.update(c));
      st.on('end', () => resolve(h.digest('hex')));
      st.on('error', () => resolve(null));
    });
  /** W4: every picture whose state names a `bild_sha256` is checked against the stored copy; the first one that differs is returned. */
  const bildHashFehler = async (
    task: string,
    refs: import('../../board/board-store.js').BoardRef[]
  ): Promise<string | null> => {
    for (const r of refs) {
      if (r.art !== 'datei' || !r.kopie || !r.stand?.bild_sha256) continue;
      if ((await kopieHash(task, r.kopie.id)) !== r.stand.bild_sha256)
        return `${BILD_PASST_NICHT_FEHLER}: ${r.pfad.split('/').pop() || r.pfad}`;
    }
    return null;
  };
  /** Bytes a card holds: its own files and its accepted draft's (plan attachments included). */
  const cardBytes = (task: string) => deps.service.fileTasks(task).reduce((n, t) => n + deps.store.filesBytes(t), 0);
  // The calling session: resolved like a spawn's parent, with the session's own owner so an
  // owned session (multi-user) resolves too; canAccessOwned still guards foreign ones.
  const caller = (req: FastifyRequest): string | undefined => {
    const raw = parentHeader(req);
    if (!raw) return undefined;
    const direct = resolveParentSessionId(ctx, req, undefined, undefined);
    if (direct) return direct;
    const hits = [...ctx.sessions.values()].filter((s) => s.id === raw || (raw.length >= 8 && s.id.startsWith(raw)));
    return hits.length === 1 ? resolveParentSessionId(ctx, req, undefined, hits[0].owner) : undefined;
  };

  // S3/S4 (Stand-Sperren): the line for Joe's picks, the platform's state of the game and one timer. A click only STARTS the work (never waits, never fails).
  const standStore = new StandStore(deps.store.rootDir);
  const standDienst = new StandDienst({
    store: deps.store,
    service: deps.service,
    stand: standStore,
    post: (to, text) => {
      const r = postTo(to, text, deps);
      return { ok: r.ok, ...(r.reason ? { reason: r.reason } : {}) };
    },
    ...(deps.standNow ? { now: deps.standNow } : {}),
    ...(deps.msInfo ? { kopiePfad: (p: string, k: string, i: string) => deps.msInfo!.kopiePath(p, k, i) } : {}),
  });
  if (deps.standOut) {
    deps.standOut.dienst = standDienst;
    deps.standOut.stand = standStore;
  }
  if (deps.standTimer !== false) standDienst.start();
  app.addHook('onClose', async () => standDienst.stop());

  app.get('/api/board', async (): Promise<ApiResponse<BoardList>> => {
    return { success: true, data: await deps.service.list() };
  });

  // S2c: the timeline "Heute" (dev, device, Joe): read only, from the cards `GET /api/board` lists, at most 200, newest on top.
  app.get('/api/board/heute', async () => ({ success: true, data: await deps.service.heute() }));

  // The "Verlauf" of "Für dich": every past decision, approval and verdict, read only (board-fuerdich-verlauf.ts).
  registerBoardVerlaufRoute(
    app,
    deps.service,
    Object.assign(() => standDienst.spielstandKarte(), { vermerke: () => standDienst.vermerke() })
  );

  app.get('/api/board/:task', async (req, reply): Promise<ApiResponse<BoardDetail>> => {
    const { task } = req.params as { task: string };
    const d = await deps.service.detail(task);
    if (!('card' in d)) {
      const e = resolveError(d as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    // C-1b (K4): the area's lead AND the department's lead (each only when it is one running session).
    const c = d.card;
    const bereich = deps.service
      .projects()
      .list.find((x) => x.key === c.projekt)
      ?.bereiche.find((b) => c.abt && (b.key === c.abt || b.abteilungen.includes(c.abt)));
    const bl = bereich ? deps.service.leitungOf(c.projekt, bereich.key) : null;
    const al = deps.service.abteilungsLeitungOf(c.projekt, c.abt ?? null);
    const leitung: NonNullable<BoardDetail['leitung']> = [];
    if (bl) leitung.push({ name: bl.name, art: 'bereich' });
    if (al && al.id !== bl?.id) leitung.push({ name: al.name, art: 'abteilung' });
    return { success: true, data: { ...d, leitung } };
  });

  // D5': the mailbox line to the owner (else the lead of the card's area or department) about a foreign entry; one line per writer
  // and card inside the window, `notiz` never tells anyone.
  const fremdMelder = new FremdMelder(deps.fremdFensterMs);
  const meldeFremd = (card: BoardCard, entry: BoardEntry, label: string, name: string): void => {
    const owner = card.owner?.session?.id ?? null;
    const bereich = deps.service
      .projects()
      .list.find((x) => x.key === card.projekt)
      ?.bereiche.find((b) => card.abt && (b.key === card.abt || b.abteilungen.includes(card.abt)));
    const lead =
      (bereich ? deps.service.leitungOf(card.projekt, bereich.key) : null) ??
      deps.service.abteilungsLeitungOf(card.projekt, card.abt ?? null);
    const text = `[Board] ${label}: ${name} hat auf deiner Karte „${(card.titelJoe?.text ?? card.title).slice(0, 80)}“ (${card.task.slice(0, 8)}) einen Eintrag ${entry.station} gemacht. Ansehen: codeman agent board show ${card.task.slice(0, 8)}. Weitere Einträge dieser Sitzung in den nächsten 2 Minuten können folgen, ohne neue Zeile.`;
    for (const to of [owner, lead?.id ?? null]) {
      if (to && postTo(to, text, deps).ok) return;
    }
  };

  app.post('/api/board/:task/eintrag', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as {
      station?: unknown;
      text?: unknown;
      refs?: unknown;
      titel?: unknown;
      joe?: unknown;
      trotzdem?: unknown;
    };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'board entries come from a Codeman session (codeman agent board)'
      );
    }
    if (typeof body.station !== 'string' || !AGENT_STATION_SET.has(body.station)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `station must be one of ${AGENT_STATIONS.join(', ')}`);
    }
    if (body.refs !== undefined && !Array.isArray(body.refs)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'refs must be an array');
    }
    if (body.titel !== undefined && typeof body.titel !== 'string') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'titel must be a string');
    }
    // `--joe`: one sentence in everyday words; technical words refused unless overridden (marked).
    const joe = typeof body.joe === 'string' ? body.joe.trim() : body.joe;
    if (joe !== undefined && typeof joe !== 'string') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'joe must be a string');
    }
    if (joe === '') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'joe is empty');
    }
    // A note never becomes a step on the board: a sentence there would reach nobody.
    if (joe !== undefined && body.station === 'notiz') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'joe: notes are not shown to Joe (no --joe on notiz)');
    }
    const joeWords = joe ? jargonIn(joe) : [];
    if (joeWords.length && body.trotzdem !== true) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `Fachbegriffe im Satz für Joe: ${joeWords.join(', ')} (oder --trotzdem, dann markiert)`
      );
    }
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const named = claimKopien(body.refs ?? [], r.task, from);
    if (!named) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'ref kopie is not a copy this session uploaded for this card'
      );
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    const remote = session?.remote;
    // D5': an entry of a session that is not the card's owner carries who it came from. NO lock: it is written all the same.
    let fremd: string | undefined;
    let fremdKarte: BoardCard | null = null;
    if (FREMD_STATIONEN.has(body.station)) {
      const det = await deps.service.detail(r.task);
      if ('card' in det) {
        const card = det.card;
        // W1 (Code-Review D): a card with no owner at all has nobody the writer could be foreign to: the first writer is no foreigner
        // (and becomes the owner of the display, as before D); only on a card WITH an owner is another session foreign.
        if (
          hatOwner(deps, card) &&
          !istOwnerDerKarte(deps, card, from) &&
          !deps.service.istLeitungDerAbteilung(card.projekt, card.abt ?? null, from)
        ) {
          const p = deps.service.projects().list.find((x) => x.key === card.projekt);
          const abt = p ? abteilungOf(p, { id: from, name: session?.name ?? '' }) : null;
          fremd = fremdLabel(deps.service.istKoordinator(card.projekt, from) ? 'koordination' : 'andere', abt);
          fremdKarte = card;
        }
      }
    }
    try {
      const { entry, nr } = deps.store.append({
        task: r.task,
        station: body.station as AgentStation,
        ...(fremd ? { fremd } : {}),
        text: body.text as string, // validated by the store
        refs: body.refs as unknown[] | undefined,
        titel: body.titel as string | undefined,
        ...(joe ? { joe } : {}),
        ...(joeWords.length ? { joeUebersteuert: joeWords } : {}),
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(remote?.hostId ? { host: remote.hostId } : {}),
        },
      });
      for (const id of named) pendingKopien.delete(id);
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      if (fremd && fremdKarte && FREMD_MELDUNG.has(entry.station) && fremdMelder.nimm(from, r.task))
        meldeFremd(fremdKarte, entry, fremd, session?.name ?? from.slice(0, 8));
      return {
        success: true,
        data: {
          id: entry.id,
          nr,
          task: r.task,
          station: entry.station,
          ...(joeWords.length ? { uebersteuert: joeWords } : {}),
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // An agent's approval request (`board abnahme`): what changes for Joe (≤ 80), what he should do
  // (one question), at least one picture or video the board keeps a copy of, technique small.
  // Parts (`--teil`) of a request or decision: shape from the store, sentences through the plain-words
  // check, each picture one of the copies this entry names.
  const teileCheck = (
    raw: unknown,
    trotzdem: boolean
  ): { teile?: BoardTeil[]; words: string[] } | { error: string } => {
    if (raw === undefined) return { words: [] };
    const t = normalizeTeile(raw);
    if ('error' in t) return t;
    const words = jargonIn(t.map((x) => `${x.name} ${x.text ?? ''}`).join(' '));
    if (words.length && !trotzdem)
      return { error: `Fachbegriffe in den Teilen: ${words.join(', ')} (oder --trotzdem, dann markiert)` };
    return { teile: t.length ? t : undefined, words };
  };
  const teilBilderOk = (teile: BoardTeil[] | undefined, named: string[]) =>
    (teile ?? []).every((t) => !t.bild || named.includes(t.bild));

  /**
   * `board abnahme --vorschau` (vertrag-pruefpunkte §12): every check of a request, nothing written,
   * nothing uploaded. The CLI sends file names and types only: refs `{pfad, typ}`, points
   * `{text, dateien: [pfad]}`, parts without pictures. Answer: `{ok, fehler[], anzeige}` (Joe's view as text).
   */
  const vorschauAnfrage = async (
    typed: string,
    from: string,
    body: Record<string, unknown>,
    reply: FastifyReply
  ): Promise<unknown> => {
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const fehler: string[] = [];
    const trotzdem = body.trotzdem === true;
    const aenderung = typeof body.aenderung === 'string' ? body.aenderung.trim() : body.aenderung;
    const frage = typeof body.frage === 'string' ? body.frage.trim() : body.frage;
    const technik = typeof body.technik === 'string' ? body.technik.trim() || undefined : body.technik;
    const shape = anfrageProblem(aenderung, frage, technik);
    if (shape) fehler.push(shape);
    else {
      const w = jargonIn(`${aenderung as string} ${frage as string}`);
      if (w.length && !trotzdem) fehler.push(`Fachbegriffe im Text für Joe: ${w.join(', ')} – in --technik schreiben`);
    }
    const tc = teileCheck(body.teile, trotzdem);
    if ('error' in tc) fehler.push(tc.error);
    const refs = (Array.isArray(body.refs) ? body.refs : []).filter(
      (r): r is { pfad: string; typ?: unknown } => !!r && typeof (r as { pfad?: unknown }).pfad === 'string'
    );
    const rawP = Array.isArray(body.pruefpunkte) ? (body.pruefpunkte as { text?: unknown; dateien?: unknown }[]) : [];
    let punkte: { id: string; text: string; dateien: string[] }[] = [];
    if (!rawP.length || rawP.length > MAX_PRUEFPUNKTE) {
      fehler.push(`pruefpunkte: 1 bis ${MAX_PRUEFPUNKTE} Prüfpunkte (--pruef "worauf Joe achten soll|bild.png")`);
    } else {
      const p = normalizePruefpunkte(rawP.map((x, i) => ({ id: `p${i + 1}`, text: x?.text })));
      if ('error' in p) fehler.push(p.error);
      else {
        punkte = p.map((x, i) => {
          const d = rawP[i]?.dateien;
          return { ...x, dateien: Array.isArray(d) ? d.filter((y): y is string => typeof y === 'string') : [] };
        });
        const pw = jargonIn(p.map((x) => x.text).join(' '));
        if (pw.length && !trotzdem) fehler.push(`Fachbegriffe in den Prüfpunkten: ${pw.join(', ')}`);
      }
    }
    // C2: the commit shows in the preview as Joe would see it, and a bad one is a problem here too.
    let commitZeileText: string | null = null;
    let vorCommit: AnfrageCommit | undefined;
    let vorOhne: { grund: string } | undefined;
    if (body.commit !== undefined) {
      const c = normalizeCommit(body.commit);
      if ('error' in c) fehler.push(c.error);
      else {
        vorCommit = c;
        commitZeileText = commitZeile(c, pruefZeit(c.geprueftAm));
      }
    }
    // Pflicht-Stand: the preview refuses what the real request would refuse.
    if (body.ohneStand !== undefined) {
      const o = normalizeOhneStand(body.ohneStand);
      if ('error' in o) fehler.push(o.error);
      else {
        vorOhne = o;
        commitZeileText = commitZeile(null, '', o);
        if (body.commit !== undefined) fehler.push(STAND_BEIDES_FEHLER);
      }
    } else if (
      standPflicht() &&
      body.commit === undefined &&
      !refs.some(
        (x) =>
          (x as { stand?: unknown; ohneStand?: unknown }).stand !== undefined ||
          (x as { ohneStand?: unknown }).ohneStand !== undefined
      )
    )
      fehler.push(STAND_PFLICHT_FEHLER);
    // Stand-Sperren S2a: each picture covered, no contradiction (the same check as the real request).
    const bpv = pruefeBildStaende({
      refs,
      verb: 'abnahme',
      commit: vorCommit,
      ohneStand: vorOhne,
      pflichtFehler: STAND_PFLICHT_FEHLER,
      pflicht: standPflicht(),
    });
    if ('error' in bpv) {
      if (!(fehler.includes(STAND_PFLICHT_FEHLER) && bpv.error.startsWith(STAND_PFLICHT_FEHLER)))
        fehler.push(bpv.error);
    }
    const pfade = refs.map((r) => r.pfad);
    const genannt = new Set(punkte.flatMap((x) => x.dateien));
    for (const d of genannt) if (!pfade.includes(d)) fehler.push(`Prüfpunkt nennt ${d}, das nicht in der Anfrage ist`);
    for (const d of pfade)
      if (!genannt.has(d)) fehler.push(`Bild ${d.split('/').pop()} hat keinen Prüfpunkt (worauf achten?)`);
    if (!refs.some((r) => typeof r.typ === 'string' && /^(image|video)\//.test(r.typ)))
      fehler.push('eine Abnahme-Anfrage braucht mindestens ein Bild oder Video');
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const det = await deps.service.detail(r.task);
    if ('card' in det && det.card.category === 'plan')
      fehler.push('dieser Plan ist noch nicht angenommen: erst board annehmen, dann um Abnahme bitten');
    const name = (pfad: string) => pfad.split('/').pop() ?? pfad;
    const anzeige = [
      `Änderung: ${typeof aenderung === 'string' ? aenderung : ''}`,
      `Frage: ${typeof frage === 'string' ? frage : ''}`,
      ...(commitZeileText ? [commitZeileText] : []),
      // A picture with a state of its own (sidecar, --stand ...) shows it; one covered by the request's state shows nothing more.
      ...('refs' in bpv
        ? bpv.refs.flatMap((x) =>
            x.art === 'datei' && (x.stand || x.ohneStand)
              ? [
                  `Bild ${x.pfad.split('/').pop()}: ${x.stand ? bildStandText(x.stand) : keinCodeStand(x.ohneStand!.grund)}`,
                ]
              : []
          )
        : []),
      ...(punkte.length ? ['Prüfpunkte:'] : []),
      ...punkte.map(
        (x) => `  ${x.id.toUpperCase()} ${x.text}${x.dateien.length ? ` (${x.dateien.map(name).join(', ')})` : ''}`
      ),
      ...(!('error' in tc) && tc.teile?.length
        ? ['Teile:', ...tc.teile.map((t) => `  ${t.name}: ${t.zustand}${t.text ? ` – ${t.text}` : ''}`)]
        : []),
      ...(typeof technik === 'string' ? [`Technik (klein): ${technik}`] : []),
    ].join('\n');
    return { success: true, data: { ok: !fehler.length, fehler, anzeige } };
  };

  // The switch `stand_pflicht` (board.json), as the server reads it NOW: the CLI asks before its own check, the pages show a red note when it is off.
  app.get('/api/board/stand-pflicht', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { success: true, data: { an: standPflicht() } };
  });

  // Only a request opens the decision; a newer one replaces the open one.
  app.post('/api/board/:task/anfrage', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'requests come from a Codeman session (codeman agent board abnahme)'
      );
    }
    const body = (req.body ?? {}) as {
      aenderung?: unknown;
      frage?: unknown;
      technik?: unknown;
      trotzdem?: unknown;
      refs?: unknown;
      teile?: unknown;
      pruefpunkte?: unknown;
      vorschau?: unknown;
      commit?: unknown;
      ohneStand?: unknown;
    };
    if (body.vorschau === true) return vorschauAnfrage(typed, from, body, reply);
    const aenderung = typeof body.aenderung === 'string' ? body.aenderung.trim() : body.aenderung;
    const frage = typeof body.frage === 'string' ? body.frage.trim() : body.frage;
    const technik = typeof body.technik === 'string' ? body.technik.trim() || undefined : body.technik;
    const shape = anfrageProblem(aenderung, frage, technik);
    if (shape) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, shape);
    }
    const words = jargonIn(`${aenderung as string} ${frage as string}`);
    if (words.length && body.trotzdem !== true) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `Fachbegriffe im Text für Joe: ${words.join(', ')} – in --technik schreiben (oder --trotzdem, dann markiert)`
      );
    }
    const tc = teileCheck(body.teile, body.trotzdem === true);
    if ('error' in tc) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, tc.error);
    }
    for (const w of tc.words) if (!words.includes(w)) words.push(w);
    // Check points (`--pruef`): at least one (BK 9131de57); text and the copies it is about; the ids
    // are the server's (Review: never from the agent).
    const rawP = Array.isArray(body.pruefpunkte) ? body.pruefpunkte : [];
    if (
      !Array.isArray(body.pruefpunkte) ||
      !rawP.length ||
      rawP.length > MAX_PRUEFPUNKTE ||
      !rawP.every((x) => !!x && typeof x === 'object')
    ) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `pruefpunkte: 1 bis ${MAX_PRUEFPUNKTE} Prüfpunkte (--pruef "worauf Joe achten soll|bild.png")`
      );
    }
    const p = normalizePruefpunkte(
      rawP.map((x: { text?: unknown; bilder?: unknown }, i: number) => ({
        id: `p${i + 1}`,
        text: x.text,
        bilder: x.bilder,
      }))
    );
    if ('error' in p) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, p.error);
    }
    const pw = jargonIn(p.map((x) => x.text).join(' '));
    if (pw.length && body.trotzdem !== true) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `Fachbegriffe in den Prüfpunkten: ${pw.join(', ')} (oder --trotzdem, dann markiert)`
      );
    }
    for (const w of pw) if (!words.includes(w)) words.push(w);
    // C2: the commit the request hangs on (the agent's own git said it); checked in form, never read from git here.
    let commit: AnfrageCommit | undefined;
    if (body.commit !== undefined) {
      const c = normalizeCommit(body.commit);
      if ('error' in c) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, c.error);
      }
      commit = c;
    }
    // Pflicht-Stand: exactly one of the commit and the reason (checked in form; the board never reads git).
    let ohneStand: { grund: string } | undefined;
    if (body.ohneStand !== undefined) {
      const o = normalizeOhneStand(body.ohneStand);
      if ('error' in o) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, o.error);
      }
      ohneStand = o;
    }
    if (commit && ohneStand) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, STAND_BEIDES_FEHLER);
    }
    // Without a global state each picture must carry its own (checked below, once the refs are normalized); with none at all it is the old refusal.
    const eigenAngabe =
      Array.isArray(body.refs) &&
      body.refs.some(
        (x) =>
          !!x &&
          ((x as { stand?: unknown }).stand !== undefined || (x as { ohneStand?: unknown }).ohneStand !== undefined)
      );
    const pflicht = standPflicht();
    if (pflicht && !commit && !ohneStand && !eigenAngabe) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, STAND_PFLICHT_FEHLER);
    }
    const pruefpunkte = p;
    if (!Array.isArray(body.refs)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'refs must be an array');
    }
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const det = await deps.service.detail(r.task);
    if ('card' in det && det.card.category === 'plan') {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        'this plan is not accepted yet: accept it (board annehmen), then ask for approval'
      );
    }
    const named = claimKopien(body.refs, r.task, from);
    if (!named) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'ref kopie is not a copy this session uploaded for this card'
      );
    }
    // Every picture of the request is named by a check point, and a point names only these copies.
    const genannt = new Set(pruefpunkte.flatMap((x) => x.bilder ?? []));
    if ([...genannt].some((id) => !named.includes(id))) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'pruefpunkt.bilder must be copies this entry names');
    }
    const ohne = named.filter((id) => !genannt.has(id));
    if (ohne.length) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `${ohne.length === 1 ? 'Ein Bild hat' : `${ohne.length} Bilder haben`} keinen Prüfpunkt (worauf achten?): jedes Bild in mindestens einem --pruef nennen`
      );
    }
    if (!teilBilderOk(tc.teile, named)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'teil.bild must be one of the copies this entry names');
    }
    if (!named.some((id) => /^(image|video)\//.test(pendingKopien.get(id)?.mime ?? ''))) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'eine Abnahme-Anfrage braucht mindestens ein Bild oder Video, das im Board gespeichert ist'
      );
    }
    // Stand-Sperren S2a: every picture covered (own state or the request's), no contradiction; the state of the whole is made here.
    const bp = pruefeBildStaende({
      refs: body.refs,
      verb: 'abnahme',
      commit,
      ohneStand,
      pflichtFehler: STAND_PFLICHT_FEHLER,
      pflicht,
    });
    if ('error' in bp) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, bp.error);
    }
    const hashFehler = await bildHashFehler(r.task, bp.refs);
    if (hashFehler) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, hashFehler);
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    try {
      const { entry, nr } = deps.store.append({
        task: r.task,
        station: 'anfrage',
        text: frage as string,
        refs: bp.refs,
        anfrage: {
          aenderung,
          frage,
          ...(technik ? { technik } : {}),
          ...(tc.teile ? { teile: tc.teile } : {}),
          pruefpunkte,
          ...(commit ? { commit } : {}),
          ...(ohneStand ? { ohneStand } : {}),
          ...(!commit && !ohneStand && bp.stand ? { stand: bp.stand } : {}),
          ...(words.length ? { uebersteuert: words } : {}),
        },
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
      });
      for (const id of named) pendingKopien.delete(id);
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      return {
        success: true,
        data: { id: entry.id, nr, task: r.task, ...(words.length ? { uebersteuert: words } : {}) },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // Withdraw an approval request or an open decision question (`board zurueckziehen <karte|id>
  // --grund`, BK 30.11.): by the card's owner or the project's coordinator, never by a board click.
  // It stays in the log, marked; an open one stops waiting for Joe. The target is a request or
  // decision id (any card), else a card (its open request, else its only open question). A decided,
  // answered or already withdrawn one is a conflict.
  app.post('/api/board/zurueckziehen', async (req, reply) => {
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'withdrawing comes from a Codeman session (codeman agent board zurueckziehen)'
      );
    }
    const body = (req.body ?? {}) as { ziel?: unknown; grund?: unknown };
    const key = typeof body.ziel === 'string' ? body.ziel.trim().toLowerCase() : '';
    if (!/^[0-9a-f-]{8,36}$/.test(key)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'ziel must be a card or request id (8-36 hex)');
    }
    const grund = typeof body.grund === 'string' ? body.grund.trim() : body.grund;
    const why = textProblem(grund, 500, 'grund');
    if (why) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, why);
    }
    await deps.service.snapshot();
    const all = deps.service.cardsNow();
    const perAnfrage = all.flatMap(({ card, entries }) =>
      entries
        .filter((e) => (e.station === 'anfrage' || e.station === 'entscheidung') && e.id.startsWith(key))
        .map((e) => ({ card, entries, id: e.id }))
    );
    const perKarte = all.filter(({ card }) => card.task.startsWith(key));
    if (perAnfrage.length + perKarte.length !== 1) {
      const many = perAnfrage.length + perKarte.length > 1;
      reply.code(many ? 409 : 404);
      return createErrorResponse(
        many ? ApiErrorCode.CONFLICT : ApiErrorCode.NOT_FOUND,
        many
          ? 'mehrdeutig: die Id passt auf mehrere Karten oder Anfragen'
          : 'keine Karte, keine Anfrage und keine Frage mit dieser Id'
      );
    }
    let hit: { card: BoardCard; entries: BoardEntry[]; id: string };
    if (perAnfrage.length) hit = perAnfrage[0];
    else {
      const { card, entries } = perKarte[0];
      const open = deriveFlow(entries.filter((e) => !NO_FLOW_STATION_SET.has(e.station))).waitNodeId;
      const fragen = open ? [] : openDecisions(deriveDecisions(entries));
      if (!open && fragen.length !== 1) {
        reply.code(409);
        return createErrorResponse(
          ApiErrorCode.CONFLICT,
          fragen.length
            ? `diese Karte hat ${fragen.length} offene Fragen: ${fragen.map((f) => f.id.slice(0, 8)).join(', ')} (die Id angeben)`
            : 'diese Karte hat keine offene Abnahme-Anfrage und keine offene Frage'
        );
      }
      hit = { card, entries, id: open ?? fragen[0].id };
    }
    const { card, id } = hit;
    // Only the owner or the project's coordinator withdraws.
    const owner = card.owner?.session ?? null;
    const koord = deps.koordinator?.(cardProjekt(card)) ?? null;
    if (from !== owner?.id && !istKoordinator(deps, cardProjekt(card), from)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'zurückziehen dürfen nur der Owner der Karte und der Koordinator des Projekts'
      );
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    // Re-check on the stored lines without an await before the append.
    const now = deps.store.read(card.task);
    const anfrage = now.find((e) => e.id === id);
    const istFrage = anfrage?.station === 'entscheidung';
    if (now.some((e) => (e.station === 'abnahme' || e.station === 'nachbessern') && e.anfrageId === id)) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'diese Anfrage ist schon entschieden');
    }
    if (istFrage && now.some((e) => e.station === 'entschieden' && e.ref === id)) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'diese Frage ist schon beantwortet');
    }
    if (now.some((e) => e.station === 'zurueckgezogen' && e.ref === id)) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        istFrage ? 'diese Frage ist schon zurückgezogen' : 'diese Anfrage ist schon zurückgezogen'
      );
    }
    const session = ctx.sessions.get(from);
    const autor = {
      session: from,
      name: session?.name ?? from.slice(0, 8),
      ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
    };
    try {
      const { entry } = deps.store.append({
        task: card.task,
        station: 'zurueckgezogen',
        text: grund as string,
        ref: id,
        autor,
      });
      // The owner and the asker hear it (not the caller itself); nobody else left → the coordinator.
      const titel = card.twMissing ? '' : ` „${card.title}“`;
      const line =
        `[Board-Zurückgezogen] ${istFrage ? 'Frage' : 'Anfrage'} ${id.slice(0, 8)} auf Task ${card.task.slice(0, 8)}${titel} ` +
        `(Ereignis ${entry.id.slice(0, 8)}): ${oneLineText(grund as string, 300)} | ${herkunft(entry)}`;
      const an = new Set<string>();
      if (owner && owner.status !== 'gone') an.add(owner.id);
      if (anfrage?.autor?.session) an.add(anfrage.autor.session);
      an.delete(from);
      if (!an.size && koord && koord.id !== from) an.add(koord.id);
      const posted = [...an].map((to) => postTo(to, line, deps));
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      return {
        success: true,
        data: { id: entry.id, task: card.task, anfrage: id, art: istFrage ? 'entscheidung' : 'abnahme', posted },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // A decision an agent asks Joe (`board entscheidung`): one question, 2-6 options (one may be
  // recommended), optional pictures. Several may be open per card; the card waits for Joe.
  app.post('/api/board/:task/entscheidung', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'decisions come from a Codeman session (codeman agent board entscheidung)'
      );
    }
    const body = (req.body ?? {}) as {
      frage?: unknown;
      optionen?: unknown;
      empfehlung?: unknown;
      refs?: unknown;
      trotzdem?: unknown;
      teile?: unknown;
      titel?: unknown;
      worum?: unknown;
      ohneStand?: unknown;
      ohneOption?: unknown;
    };
    const frage = typeof body.frage === 'string' ? body.frage.trim() : body.frage;
    const shape =
      textProblem(frage, MAX_FRAGE_CHARS, 'frage') ??
      (/[\n\t]/.test(frage as string) ? 'frage must be one line' : null);
    if (shape) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, shape);
    }
    const optionen = Array.isArray(body.optionen) ? body.optionen : [];
    const texts = optionen.map((o) => String((o as { text?: unknown } | null)?.text ?? ''));
    const kontext = [body.titel, body.worum].filter((x): x is string => typeof x === 'string');
    const words = jargonIn([frage as string, ...kontext, ...texts].join(' '));
    if (words.length && body.trotzdem !== true) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `Fachbegriffe im Text für Joe: ${words.join(', ')} (oder --trotzdem, dann markiert)`
      );
    }
    const tc = teileCheck(body.teile, body.trotzdem === true);
    if ('error' in tc) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, tc.error);
    }
    for (const w of tc.words) if (!words.includes(w)) words.push(w);
    const refs = body.refs ?? [];
    if (!Array.isArray(refs)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'refs must be an array');
    }
    // Stand-Sperren S2a: a decision that names a picture needs the state of EVERY picture (or the reason it has no code).
    let entOhne: { grund: string } | undefined;
    if (body.ohneStand !== undefined) {
      const o = normalizeOhneStand(body.ohneStand);
      if ('error' in o) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, o.error);
      }
      entOhne = o;
    }
    const bp = pruefeBildStaende({
      refs,
      verb: 'entscheidung',
      ohneStand: entOhne,
      pflichtFehler: ENTSCHEIDUNG_STAND_PFLICHT_FEHLER,
      pflicht: standPflicht(),
    });
    if ('error' in bp) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, bp.error);
    }
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const named = claimKopien(refs, r.task, from);
    if (!named) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'ref kopie is not a copy this session uploaded for this card'
      );
    }
    if (!teilBilderOk(tc.teile, named)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'teil.bild must be one of the copies this entry names');
    }
    const optFehler = pruefeOptionBilder({ optionen: body.optionen, ohneOption: body.ohneOption, refs: bp.refs });
    if (optFehler) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, optFehler);
    }
    const hashFehler = await bildHashFehler(r.task, bp.refs);
    if (hashFehler) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, hashFehler);
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    try {
      const { entry } = deps.store.append({
        task: r.task,
        station: 'entscheidung',
        text: frage as string,
        refs: bp.refs,
        entscheidung: {
          ...(body.titel !== undefined ? { titel: body.titel } : {}),
          ...(body.worum !== undefined ? { worum: body.worum } : {}),
          optionen: body.optionen,
          ...(Array.isArray(body.ohneOption) && body.ohneOption.length ? { ohneOption: body.ohneOption } : {}),
          ...(body.empfehlung !== undefined ? { empfehlung: body.empfehlung } : {}),
          ...(tc.teile ? { teile: tc.teile } : {}),
          ...(bp.stand ? { stand: bp.stand } : {}),
          ...(words.length ? { uebersteuert: words } : {}),
        },
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
      });
      for (const id of named) pendingKopien.delete(id);
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      return {
        success: true,
        data: { id: entry.id, task: r.task, ...(words.length ? { uebersteuert: words } : {}) },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // Joe answers a decision with one click: an option, or "Anderes …" with his own words (≤ 500).
  // The answer goes to the card's owner (else the asker) as one mailbox line; never Joe's word for gates.
  app.post('/api/board/entscheidung/:id/antwort', async (req, reply) => {
    const { id: typed } = req.params as { id: string };
    const body = (req.body ?? {}) as { option?: unknown; text?: unknown; aendert?: unknown };
    if (parentHeader(req)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'decisions are answered by Joe in the browser, not by a session'
      );
    }
    const key = typed.trim().toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(key)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'decision id must be 8-36 hex characters');
    }
    await deps.service.snapshot();
    const hits = deps.service
      .cardsNow()
      .flatMap(({ card, entries }) => deriveDecisions(entries).map((d) => ({ d, card })))
      .filter((x) => x.d.id.startsWith(key));
    if (hits.length !== 1) {
      reply.code(hits.length ? 409 : 404);
      return createErrorResponse(
        hits.length ? ApiErrorCode.CONFLICT : ApiErrorCode.NOT_FOUND,
        hits.length ? 'ambiguous decision id' : 'no such decision'
      );
    }
    const { d, card } = hits[0];
    const option = typeof body.option === 'string' ? d.optionen.find((o) => o.key === body.option) : undefined;
    const own = typeof body.text === 'string' ? body.text.trim() : '';
    if (body.option !== undefined && !option) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'no such option');
    }
    if (!option) {
      const why = textProblem(own, 500, 'text');
      if (why) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, `Anderes: ${why}`);
      }
    }
    // `aendert` = Joe changes the answer that is valid now (the id he saw). Without it the first answer stays final.
    const aendert = typeof body.aendert === 'string' ? body.aendert : undefined;
    if (body.aendert !== undefined && (!aendert || !/^[0-9a-f-]{36}$/.test(aendert))) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'aendert must be the id of the answer to change');
    }
    if (d.zurueckgezogen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'diese Frage ist zurückgezogen, hier ist nichts mehr zu tun');
    }
    if (aendert === undefined && d.antwort) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'already answered');
    }
    if (aendert !== undefined) {
      if (!d.antwort) {
        reply.code(409);
        return createErrorResponse(ApiErrorCode.CONFLICT, 'diese Frage ist noch nicht beantwortet, nichts zu ändern');
      }
      if (aendert !== d.antwort.id) {
        reply.code(409);
        return createErrorResponse(ApiErrorCode.CONFLICT, 'die Antwort hat sich inzwischen geändert');
      }
      const gleich = option ? d.antwort.option === option.key : !d.antwort.option && d.antwort.text === own;
      if (gleich) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'das ist schon die gültige Antwort');
      }
    }
    if (!limiter.take(klickSchluessel(clickOrigin(req), klickWeg(req.raw.socket.remoteAddress, req.headers.host)))) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
    }
    // Re-check without an await before the append: two answers racing must not both land.
    const jetzt = deriveDecisions(deps.store.read(d.task)).find((x) => x.id === d.id);
    if (aendert === undefined ? jetzt?.antwort : jetzt?.antwort?.id !== aendert) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        aendert === undefined ? 'already answered' : 'die Antwort hat sich inzwischen geändert'
      );
    }
    if (jetzt?.zurueckgezogen) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'diese Frage ist zurückgezogen');
    }
    const alt = aendert !== undefined ? d.antwort : null;
    const gehandelt = alt ? gehandeltNach(deps.store.read(d.task), alt.ts) : null;
    const ua = req.headers['user-agent'];
    try {
      const text = option ? option.text : own;
      const { entry } = deps.store.append({
        task: d.task,
        station: 'entschieden',
        text,
        autor: null,
        ref: d.id,
        wahl: { text, ...(option ? { option: option.key } : {}) },
        ...(aendert !== undefined ? { aendert } : {}),
        ort: 'Board (Entscheidung)',
        // N5: a question whose picture has no state (made before it was required) is answered all the same; the click carries a note.
        ...(bildOhneStand(d.refs, d.stand) ? { nachpruefung: { grund: 'stand-fehlt' as const } } : {}),
        klick: {
          quelle: clickOrigin(req),
          weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host),
          ...(typeof ua === 'string' ? { ua } : {}),
          ip: req.ip,
        },
      });
      const flat = (t: string, n: number) => {
        const one = t.replace(/\s+/g, ' ').trim();
        return one.length > n ? `${one.slice(0, n - 1)}…` : one;
      };
      const antwort = option ? `${option.key}) ${flat(option.text, 200)}` : `Anderes: ${flat(own, 500)}`;
      const fmtAlt = alt
        ? alt.option
          ? `${alt.option}) ${flat(alt.text, 200)}`
          : `Anderes: ${flat(alt.text, 500)}`
        : '';
      const line = alt
        ? `[Board-Entscheidung geändert] ${card.task.slice(0, 8)} entscheid:${d.id.slice(0, 8)} ${flat(d.frage, 80)}: Joe hat geändert: ${fmtAlt} → ${antwort} (Ereignis ${entry.id.slice(0, 8)}) | ${herkunft(entry)}`
        : `[Board-Entscheidung] ${card.task.slice(0, 8)} ${flat(d.frage, 80)}: ${antwort} (Ereignis ${entry.id.slice(0, 8)}) | ${herkunft(entry)}`;
      // The owner hears it; the asker too when it is someone else or the owner's session is gone.
      const owner = card.owner?.session;
      const to = owner && owner.status !== 'gone' ? owner.id : null;
      const posted = to ? postTo(to, line, deps) : null;
      const asker = d.autor?.session;
      const copy = asker && asker !== to ? postTo(asker, line, deps) : null;
      // Someone already acted on the old answer: the department lead and the GF hear it too (once each).
      const cc: { rolle: 'leitung' | 'gf'; an: string | null; grund?: string }[] = [];
      const auchAn: PostResult[] = [];
      if (gehandelt) {
        const zusatz = `${line} · ${gehandelt.autor ?? 'jemand'} hat schon danach gehandelt: ${gehandelt.station} ${gehandelt.ts.slice(11, 16)}`;
        const schon = new Set([to, asker].filter((x): x is string => !!x));
        const bereich = deps.service
          .projects()
          .list.find((x) => x.key === card.projekt)
          ?.bereiche.find((b) => card.abt && (b.key === card.abt || b.abteilungen.includes(card.abt)));
        // A card with an area: that area's lead, as always. Only a card WITHOUT an area falls back to its department's own
        // lead (`abteilungs_leitung`); an area whose lead is missing or ambiguous does not (the reason says so).
        const leitung = bereich
          ? deps.service.leitungOf(card.projekt, bereich.key)
          : deps.service.abteilungsLeitungOf(card.projekt, card.abt ?? null);
        const leitungFehlt =
          bereich || deps.service.abteilungsLeitungEingetragen(card.projekt, card.abt ?? null)
            ? 'Leitung nicht eindeutig oder läuft nicht'
            : 'Karte hat keinen Bereich und keine Abteilungs-Leitung';
        const gf = deps.service.gfOf(card.projekt);
        for (const [rolle, s, fehlt] of [
          ['leitung', leitung, leitungFehlt],
          ['gf', gf, 'GF nicht eingestellt, nicht eindeutig oder läuft nicht'],
        ] as const) {
          if (!s) cc.push({ rolle, an: null, grund: fehlt });
          else if (!schon.has(s.id)) {
            schon.add(s.id);
            const r = postTo(s.id, zusatz, deps);
            auchAn.push(r);
            cc.push({ rolle, an: s.id, ...(r.ok ? {} : { grund: r.reason }) });
          } else cc.push({ rolle, an: s.id, grund: 'hat sie schon' });
        }
      }
      // S3: Joe's pick marks for good: one line per picture with a state, started now and not waited for (the click is never refused or delayed).
      void standDienst.klick({
        quelle: clickOrigin(req),
        scope: 'task',
        karte: card.task,
        projekt: card.projekt,
        ereignis: entry.id,
        typ: 'entschieden',
        klickTs: entry.ts,
        wahl: option ? option.key : null,
        ...(aendert !== undefined ? { ersetzt: aendert } : {}),
        bilder: bilderEinerWahl({
          typ: 'entschieden',
          refs: d.refs,
          wahl: option ? option.key : null,
          optionen: d.optionen,
          ...(d.ohneOption ? { ohneOption: d.ohneOption } : {}),
        }),
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      return {
        success: true,
        data: {
          id: entry.id,
          task: card.task,
          quelle: entry.klick?.quelle,
          posted: posted ?? copy,
          // A change lists every further recipient (asker, lead, GF); an answer keeps the single copy.
          ...(alt
            ? { geaendert: true, auchAn: [...(posted && copy ? [copy] : []), ...auchAn], cc }
            : posted && copy
              ? { auchAn: copy }
              : {}),
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // A card's milestone and "folgt aus" cards (`board meilenstein`): the provisional source until
  // Taskwarrior delivers milestones (tag meilenstein + depends). Any session; the newest counts.
  // Joe from the board too (the map's "+ Aufgabe": the draft shows in its column at once), as Board.
  app.post('/api/board/:task/meilenstein', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    const ui = !from && clickOrigin(req) === 'browser-ui';
    if (!from && !ui) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'milestones come from a Codeman session (codeman agent board meilenstein)'
      );
    }
    const body = (req.body ?? {}) as { meilenstein?: unknown; folgt?: unknown };
    if (body.meilenstein === undefined && body.folgt === undefined) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'name a milestone (or null to clear) or folgt cards');
    }
    if (body.folgt !== undefined && (!Array.isArray(body.folgt) || body.folgt.length > 10)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'folgt: up to 10 task ids');
    }
    // resolveForWrite: a task the coordinator just created is not in the 60 s cache yet.
    const r = await deps.service.resolveForWrite(typed);
    const det = 'task' in r ? await deps.service.detail(r.task) : r;
    if (!('card' in det)) {
      const e = resolveError(det as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const card = det.card;
    const projekt = deps.service.projects().list.find((p) => p.key === card.projekt);
    // Who sets a card's milestone (Joe, BK 2cff1807): its owner, the lead of its department, the
    // coordinator, or the board. Anyone else gets 409 and the attempt goes to the server log.
    if (from && !darfAufKarte(deps, card, from)) {
      vermerkeMeilensteinAbgelehnt(card, from, body);
      console.warn(
        `[board] meilenstein verweigert: ${ctx.sessions.get(from)?.name ?? from.slice(0, 8)} (${from.slice(0, 8)}) auf Karte ${card.task.slice(0, 8)} (${card.projekt}, Abteilung ${card.abt ?? '–'}): ${JSON.stringify({ meilenstein: body.meilenstein, folgt: body.folgt })}`
      );
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        `milestone of this card: its owner (${card.owner?.name ?? 'none'}), the lead of ${card.abt ?? 'its department'} or the coordinator of ${card.projekt} (${deps.service.koordinatorOf(card.projekt)?.name ?? 'none in board.json'})`
      );
    }
    if (body.meilenstein !== undefined && body.meilenstein !== null) {
      // A milestone of board.json, or one only punkte.jsonl knows (`board punkt --art meilenstein`; a
      // sub-point is no milestone, not even a topic one).
      const eigene = projekt && deps.punkte ? deps.punkte.punkte(projekt.key, startPunkte(projekt)) : [];
      const punktMs = (k: unknown) => eigene.some((x) => x.key === k && x.art === 'meilenstein');
      const ok =
        typeof body.meilenstein === 'string' &&
        (projekt?.meilensteine.some((m) => m.key === body.meilenstein) || punktMs(body.meilenstein));
      if (!ok) {
        const known = [
          ...(projekt?.meilensteine ?? []).filter((m) => m.status === 'offen').map((m) => m.key),
          ...eigene
            .filter((x) => x.art === 'meilenstein' && !projekt?.meilensteine.some((m) => m.key === x.key))
            .map((x) => x.key),
        ];
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          `no milestone "${String(body.meilenstein)}" in project ${card.projekt}${known.length ? ` (open: ${known.join(', ')})` : ' (board.json names none)'}`
        );
      }
    }
    const folgt: string[] = [];
    for (const f of (body.folgt as unknown[] | undefined) ?? []) {
      const rf = typeof f === 'string' ? await deps.service.resolveForWrite(f) : null;
      const d = rf && 'task' in rf ? await deps.service.detail(rf.task) : null;
      if (!d || !('card' in d)) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, `folgt: no card ${String(f)}`);
      }
      if (d.card.task === card.task) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'folgt: a card cannot follow itself');
      }
      folgt.push(d.card.task);
    }
    if (!limiter.take(from ?? 'browser')) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = from ? ctx.sessions.get(from) : undefined;
    const label = [
      body.meilenstein === null
        ? 'ohne Meilenstein'
        : body.meilenstein
          ? `Meilenstein ${String(body.meilenstein)}`
          : '',
      folgt.length
        ? `folgt aus ${folgt.map((t) => t.slice(0, 8)).join(', ')}`
        : body.folgt !== undefined
          ? 'folgt aus keiner Karte mehr'
          : '',
    ]
      .filter(Boolean)
      .join(' · ');
    try {
      const { entry } = deps.store.append({
        task: card.task,
        station: 'meilenstein',
        text: label,
        meilenstein: {
          ...(body.meilenstein !== undefined ? { key: body.meilenstein as string | null } : {}),
          ...(folgt.length || body.folgt !== undefined ? { folgt } : {}),
        },
        autor: from
          ? {
              session: from,
              name: session?.name ?? from.slice(0, 8),
              ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
            }
          : null,
        ...(ui ? { ort: 'Board (Zielkarte)' } : {}),
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      return { success: true, data: { id: entry.id, task: card.task, meilenstein: entry.meilenstein } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // A card's progress line (`board stand`, F1): what is done, what runs, what comes next, what is waited for. Only a Codeman
  // session writes it (the browser has no way; Joe writes comments), and only who may also set the card's milestone: its owner,
  // the lead of its department, the project's coordinator (`darfAufKarte`). Technical words are a hint in the answer, never a
  // refusal: the lead reads it again. A finished imported card (read only) and a deleted one take none.
  // S1 (helpers): the lead (owner, lead, coordinator: `darfAufKarte`) names a session that may ALSO write the card's progress line.
  // The NAME is stored (a new worker has a new id); an id is turned into its current name, refused when that name is ambiguous.
  app.post('/api/board/:task/helfer', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'helpers are named from a Codeman session (codeman agent board helfer)'
      );
    }
    const body = (req.body ?? {}) as { name?: unknown; session?: unknown; weg?: unknown };
    let name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name && typeof body.session === 'string' && body.session.trim()) {
      const key = body.session.trim().toLowerCase();
      const hits = [...ctx.sessions.values()].filter((x) => String(x.id).toLowerCase().startsWith(key));
      if (hits.length !== 1) {
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          hits.length
            ? 'session id prefix is not unique: use the full id or the name'
            : 'no running session with this id'
        );
      }
      name = String(hits[0].name ?? '').trim();
    }
    if (!helferNameOk(name)) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'helfer: a session id or name (one line, at most 64 characters)'
      );
    }
    const weg = body.weg === true;
    if (!weg && deps.service.rolleAmbig(name)) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `the name "${name}" belongs to more than one running session: a helper by this name would never take effect (rename one of them)`
      );
    }
    const r = await deps.service.resolveForWrite(typed);
    const det = 'task' in r ? await deps.service.detail(r.task) : r;
    if (!('card' in det)) {
      const e = resolveError(det as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const card = det.card;
    if (!darfAufKarte(deps, card, from)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `helpers of this card: its owner (${card.owner?.name ?? 'none'}), the lead of ${card.abt ?? 'its department'} or the coordinator of ${card.projekt}`
      );
    }
    const aktuell = helferVon(deps.store.read(card.task));
    const hat = aktuell.some((x) => x.toLowerCase() === name.toLowerCase());
    if (weg ? !hat : hat) return { success: true, data: { task: card.task, helfer: aktuell, unveraendert: true } };
    if (!weg && aktuell.length >= MAX_HELFER_JE_KARTE) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        `a card has at most ${MAX_HELFER_JE_KARTE} helpers: remove one first (board helfer … --weg)`
      );
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    try {
      deps.store.append({
        task: card.task,
        station: HELFER_STATION,
        text: `${weg ? 'Helfer weg' : 'Helfer'}: ${name}`,
        helfer: { art: weg ? 'weg' : 'add', name },
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      return { success: true, data: { task: card.task, helfer: helferVon(deps.store.read(card.task)) } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // S2 (slot): a planned stretch of work on a machine ("Huff 14:47-15:04 build"). `{ neu: {...} }` makes one, `{ slot, aenderung: {...} }`
  // changes one (a line per change, the newest wins per field). Rights: the COORDINATION of the project and the lead of the department
  // `qa` (on cards of every department); nobody else (not the owner, not a helper, not a session that is only named qa-…). The writer
  // is the resolved session, never a body field. The SERVER turns `zeit`/`datum`/`morgen` into two instants in Berlin. A slot is
  // planning only: no flow node, no owner, no activity (board-slot.ts).
  app.post('/api/board/:task/slot', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'slots come from a Codeman session (codeman agent board slot)'
      );
    }
    const bad = (msg: string) => {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, msg);
    };
    const body = (req.body ?? {}) as { neu?: unknown; slot?: unknown; aenderung?: unknown };
    const istObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    const neu = body.neu !== undefined;
    if (neu === (body.slot !== undefined || body.aenderung !== undefined))
      return bad('slot: either { neu: {...} } or { slot: <id>, aenderung: {...} }');
    const felder = neu ? body.neu : body.aenderung;
    if (!istObj(felder)) return bad(neu ? 'neu must be an object' : 'aenderung must be an object');
    if (!neu && (typeof body.slot !== 'string' || !UUID_RE.test(body.slot)))
      return bad('slot: the id of the slot (a uuid)');
    const ERLAUBT = ['zeit', 'datum', 'morgen', 'wer', 'was', 'ort', 'sha', 'status'];
    for (const k of Object.keys(felder)) if (!ERLAUBT.includes(k)) return bad(`slot: unknown field ${k}`);
    const r = await deps.service.resolveForWrite(typed);
    const det = 'task' in r ? await deps.service.detail(r.task) : r;
    if (!('card' in det)) {
      const e = resolveError(det as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const card = det.card;
    if (
      !deps.service.istKoordinator(card.projekt, from) &&
      !deps.service.istLeitungDerAbteilung(card.projekt, 'qa', from)
    ) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `slots are set by the coordination of ${card.projekt} or the lead of the department qa`
      );
    }
    const alle = foldSlots(deps.store.read(card.task));
    const alt = neu ? null : (alle.find((x) => x.slot === body.slot) ?? null);
    if (!neu && !alt) {
      reply.code(404);
      return createErrorResponse(
        ApiErrorCode.NOT_FOUND,
        'no slot with this id on this card (board slot <card> lists them)'
      );
    }
    const zeile: Record<string, unknown> = { slot: neu ? randomUUID() : alt!.slot };
    // Time: `zeit` (+ `datum` or `morgen`); `datum`/`morgen` alone move a slot to that day and keep its times of day.
    const hatZeit = felder.zeit !== undefined;
    const hatTag = felder.datum !== undefined || felder.morgen !== undefined;
    if (neu && !hatZeit) return bad('zeit: HH:MM-HH:MM is required');
    if (hatZeit || hatTag) {
      let zeit = felder.zeit;
      let heute: string | null = null;
      if (!hatZeit && alt) {
        zeit = `${uhrzeit(Date.parse(alt.von))}-${uhrzeit(Date.parse(alt.bis))}`;
      } else if (alt) heute = datumVon(Date.parse(alt.von));
      const z = slotZeitAufloesen({ zeit, datum: felder.datum, morgen: felder.morgen }, deps.service.now(), heute);
      if ('error' in z) return bad(z.error);
      zeile.von = z.von;
      zeile.bis = z.bis;
    }
    let werName: string | null = null;
    if (felder.wer !== undefined || neu) {
      if (typeof felder.wer !== 'string' || !felder.wer.trim())
        return bad('wer: the session that does the work (name or id)');
      let name = felder.wer.trim();
      // An id (prefix) is turned into the session's current name, as for helpers; an ambiguous name never works.
      if (!helferNameOk(name)) return bad('wer: a session name (one line, at most 64 characters)');
      const byId = [...ctx.sessions.values()].filter((x) => String(x.id).toLowerCase().startsWith(name.toLowerCase()));
      if (name.length >= 8 && /^[0-9a-f-]+$/i.test(name) && byId.length === 1)
        name = String(byId[0].name ?? '').trim() || name;
      if (deps.service.rolleAmbig(name))
        return bad(`wer: the name "${name}" belongs to more than one running session (rename one of them)`);
      zeile.wer = name;
      werName = name;
    }
    if (neu && typeof felder.was !== 'string') return bad('was: a short word (1-24 characters), required');
    if (felder.was !== undefined || neu) zeile.was = felder.was;
    if (felder.ort !== undefined || neu) {
      if (typeof felder.ort !== 'string' || !(SLOT_ORTE as readonly string[]).includes(felder.ort))
        return bad(`ort: one of ${SLOT_ORTE.join(', ')}`);
      zeile.ort = felder.ort;
    }
    if (felder.sha !== undefined) zeile.sha = felder.sha;
    if (felder.status !== undefined) zeile.status = felder.status;
    else if (neu) zeile.status = 'geplant';
    if (!neu && Object.keys(zeile).length < 2) return bad('slot: nothing to change');
    const n = normalizeSlotZeile(zeile);
    if ('error' in n) return bad(n.error);
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    // D5': foreign to the owner = marked (the same rule as an entry on the card).
    let fremd: string | undefined;
    if (hatOwner(deps, card) && !istOwnerDerKarte(deps, card, from)) {
      const p = deps.service.projects().list.find((x) => x.key === card.projekt);
      const abt = p ? abteilungOf(p, { id: from, name: session?.name ?? '' }) : null;
      fremd = fremdLabel(deps.service.istKoordinator(card.projekt, from) ? 'koordination' : 'andere', abt);
    }
    try {
      const alsText = (z: SlotZeile) =>
        neu
          ? `Slot: ${z.ort} ${z.was} (${z.wer})`
          : `Slot geändert: ${Object.keys(z)
              .filter((k) => k !== 'slot')
              .join(', ')}`;
      deps.store.append({
        task: card.task,
        station: SLOT_STATION,
        text: alsText(n),
        slot: n,
        ...(fremd ? { fremd } : {}),
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
    } catch (err) {
      return storeError(err, reply);
    }
    const neuStand = foldSlots(deps.store.read(card.task)).find((x) => x.slot === n.slot)!;
    // The mailbox: the owner and the doer hear of a new slot and of a change of time, status or doer (bundled per writer and card, K10).
    // The doer's name is resolved when sending; one that cannot be found or is ambiguous gets no line, and the answer says so (K9).
    let hinweis: string | undefined;
    const meldet = neu || n.von !== undefined || n.bis !== undefined || n.status !== undefined || werName !== null;
    if (meldet) {
      const empfaenger = new Set<string>();
      if (card.owner?.session?.id) empfaenger.add(card.owner.session.id);
      const wer = werName ?? neuStand.wer;
      const treffer = [...ctx.sessions.values()].filter(
        (x) => String(x.name ?? '').toLowerCase() === wer.toLowerCase()
      );
      // The hint is decided BEFORE the bundling, so it is in every answer (K3).
      if (treffer.length === 1) empfaenger.add(String(treffer[0].id));
      else
        hinweis = treffer.length
          ? `wer "${wer}" is ambiguous: no mailbox line to it`
          : `wer "${wer}" is not a running session: no mailbox line to it`;
      empfaenger.delete(from);
      // W2: a key of its own (not the one of the foreign entries), and no times in the text (they may change a second later).
      if (fremdMelder.nimm(from, `slot:${card.task}`)) {
        const titel = (card.titelJoe?.text ?? card.title).slice(0, 80);
        const text = `[Board] Slot ${neu ? 'neu' : 'geändert'} auf Karte ${card.task.slice(0, 8)} „${titel}“, ansehen mit: codeman agent board slot ${card.task.slice(0, 8)}`;
        for (const to of empfaenger) postTo(to, text, deps);
      }
    }
    return {
      success: true,
      data: { task: card.task, slot: slotAnsicht(neuStand, deps.service.now()), ...(hinweis ? { hinweis } : {}) },
    };
  });

  // S1 (adopt): an old Taskwarrior card without a board head gets one (`board uebernehmen <task> --abt …`). The head has the form AND the
  // author of the import (`tw-import` = nobody, so the one who adopts does not become the owner); who adopted stands in a visible note
  // right after. Rights: the project's coordination or the lead of the target department. Taskwarrior is not touched. `parken` writes
  // the head and the parking as lines of one call with no await between (both or none: the reason is checked first).
  app.post('/api/board/:task/uebernehmen', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'adopting a card comes from a Codeman session (codeman agent board uebernehmen)'
      );
    }
    const b = (req.body ?? {}) as { abt?: unknown; titel?: unknown; parken?: unknown };
    const abt = typeof b.abt === 'string' ? b.abt.trim() : '';
    if (!ABT_RE.test(abt)) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        'abt: the department of the card (a-z, 0-9, _ or -), required'
      );
    }
    let titel: string | null = null;
    if (b.titel !== undefined) {
      const t = typeof b.titel === 'string' ? b.titel.trim() : '';
      if (!t || t.length > MAX_KARTE_TITEL || /[\n\r\t]/.test(t)) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, `titel: one line, 1-${MAX_KARTE_TITEL} characters`);
      }
      titel = t;
    }
    let parken: string | null = null;
    if (b.parken !== undefined) {
      const g = typeof b.parken === 'string' ? b.parken.trim() : '';
      if (!g || g.length > MAX_GRUND || /[\n\r\t]/.test(g)) {
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          `parken: the reason, one line, 1-${MAX_GRUND} characters`
        );
      }
      parken = g;
    }
    const r = await deps.service.resolveForWrite(typed);
    const det = 'task' in r ? await deps.service.detail(r.task) : r;
    if (!('card' in det)) {
      const e = resolveError(det as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const card = det.card;
    if (card.karte) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'schon übernommen: the card has its board head');
    }
    if (card.twStatus === 'completed' || card.twStatus === 'deleted') {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        'this Taskwarrior task is finished: the import keeps such cards read only, they are not adopted'
      );
    }
    const projekt = deps.service.projects().list.find((x) => x.key === card.projekt);
    if (projekt?.abteilungen.length && !projekt.abteilungen.includes(abt)) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `abt "${abt}" is not a department of ${card.projekt} (${projekt.abteilungen.join(', ')})`
      );
    }
    if (
      !deps.service.istKoordinator(card.projekt, from) &&
      !deps.service.istLeitungDerAbteilung(card.projekt, abt, from)
    ) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `adopting: the coordination of ${card.projekt} or the lead of ${abt} (${deps.service.abteilungsLeitungOf(card.projekt, abt)?.name ?? 'none running'})`
      );
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    const wer = session?.name ?? from.slice(0, 8);
    const tags = [...new Set(card.tags)].filter((x) => TAG_RE.test(x)).slice(0, MAX_TAGS);
    try {
      // From here on no await: the head, the owner, the note and (optionally) the parking are all written or the call failed before.
      deps.store.append({
        task: card.task,
        station: 'karte',
        text: 'Übernommen: Board-Kopf nachträglich angelegt',
        autor: IMPORT_AUTOR,
        karte: { titel: titel ?? card.title, abt, art: 'task', tw: card.task, ...(tags.length ? { tags } : {}) },
      });
      if (card.owner)
        deps.store.append({
          task: card.task,
          station: 'zustaendig',
          text: `Zuständig: ${card.owner.name}`,
          autor: IMPORT_AUTOR,
          zustaendig: { session: card.owner.session?.id ?? null, name: card.owner.name.slice(0, 80) },
        });
      // Taskwarrior's own state through the import's mapping: a waiting task waits; nothing else is invented.
      if (card.twStatus === 'waiting')
        deps.store.append({
          task: card.task,
          station: 'status',
          text: 'wartet (aus Taskwarrior)',
          autor: IMPORT_AUTOR,
          status: { wert: 'wartet', grund: 'wartet (aus Taskwarrior)' },
        });
      deps.store.append({
        task: card.task,
        station: 'notiz',
        text: `übernommen von ${wer}`,
        fremd: 'Übernahme',
        autor: { session: from, name: wer, ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}) },
      });
      if (parken)
        deps.store.append({
          task: card.task,
          station: 'status',
          text: parken,
          autor: { session: from, name: wer, ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}) },
          status: { wert: 'geparkt', grund: parken },
        });
    } catch (err) {
      return storeError(err, reply);
    }
    ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
    return {
      success: true,
      data: {
        task: card.task,
        abt,
        titel: titel ?? card.title,
        geparkt: !!parken,
        ...(card.projektUnklar
          ? { hinweis: 'the card lies in the folder _ohne: move it with `board projekt <task> <projekt>`' }
          : {}),
      },
    };
  });

  app.post('/api/board/:task/stand', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'a progress line comes from a Codeman session (codeman agent board stand)'
      );
    }
    // S1 (b): `uebernehmen: true` = the fields not named are taken from the newest line, on the server, at writing time; `-` clears
    // a field. Without it the line is a whole new one as before (a `-` there is an empty field).
    const rohKoerper =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? { ...(req.body as Record<string, unknown>) }
        : req.body;
    let uebernehmen = false;
    if (rohKoerper && typeof rohKoerper === 'object' && !Array.isArray(rohKoerper) && 'uebernehmen' in rohKoerper) {
      uebernehmen = (rohKoerper as Record<string, unknown>).uebernehmen === true;
      delete (rohKoerper as Record<string, unknown>).uebernehmen;
    }
    let eingabe: Record<string, string | undefined> | null = null;
    let felder: StandFelder | { error: string };
    if (uebernehmen) {
      // Each given field alone through the usual check ('-' is the clearing mark and passes as a value of its own).
      eingabe = {};
      felder = {};
      const r0 = (rohKoerper ?? {}) as Record<string, unknown>;
      let fehler: string | null = null;
      for (const k of Object.keys(r0)) {
        if (!(STAND_FELDER as readonly string[]).includes(k)) {
          fehler = `stand: unknown field "${k.slice(0, 40)}" (${STAND_FELDER.join(', ')})`;
          break;
        }
        const v = r0[k];
        if (typeof v !== 'string') {
          fehler = `stand.${k} must be a string`;
          break;
        }
        if (v.trim() === '-') eingabe[k] = '-';
        else if (v.trim()) {
          const n = normalizeStand({ [k]: v });
          if ('error' in n) {
            fehler = n.error;
            break;
          }
          eingabe[k] = n[k as StandFeld];
        }
      }
      if (!fehler && !Object.keys(eingabe).length) fehler = 'stand: give at least one field';
      if (fehler) felder = { error: fehler };
    } else {
      const roh =
        rohKoerper && typeof rohKoerper === 'object' && !Array.isArray(rohKoerper)
          ? { ...(rohKoerper as Record<string, unknown>) }
          : rohKoerper;
      if (roh && typeof roh === 'object' && !Array.isArray(roh))
        for (const [k, v] of Object.entries(roh as Record<string, unknown>))
          if (typeof v === 'string' && v.trim() === '-') (roh as Record<string, unknown>)[k] = '';
      felder = normalizeStand(roh);
    }
    if ('error' in felder) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, felder.error);
    }
    const r = await deps.service.resolveForWrite(typed);
    const det = 'task' in r ? await deps.service.detail(r.task) : r;
    if (!('card' in det)) {
      const e = resolveError(det as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const card = det.card;
    // S1 (helpers): also a named helper (by name, a running unambiguous session). `darfAufKarte` itself stays as it was.
    if (!darfAufKarte(deps, card, from) && !card.helferSessions.includes(from)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        `the progress of this card: its owner (${card.owner?.name ?? 'none'}), the lead of ${card.abt ?? 'its department'} or the coordinator of ${card.projekt} (${deps.service.koordinatorOf(card.projekt)?.name ?? 'none in board.json'}); the lead can name you as a helper (board helfer ${card.task.slice(0, 8)} <you>) or as owner`
      );
    }
    if (card.karte?.geloescht) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'this card is deleted: it takes no progress line');
    }
    if (card.karte?.kopf.nurLesen) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        'this card is finished and read only: it takes no progress line'
      );
    }
    // Reading, merging, comparing and writing without an await in between (S1 K2): two reports in a row cannot lose a field.
    if (uebernehmen && eingabe) {
      const alt = neuesterStand(deps.store.read(card.task))?.felder ?? null;
      const m = standMischen(alt, eingabe);
      if (m.leer) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'stand: nothing would be left after clearing');
      }
      if (!m.geaendert) return { success: true, data: { task: card.task, unveraendert: true, stand: m.felder } };
      felder = m.felder;
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const woerter = jargonIn(Object.values(felder).join(' '));
    const session = ctx.sessions.get(from);
    try {
      const { entry } = deps.store.append({
        task: card.task,
        station: 'stand',
        text: standSatz(felder),
        stand: felder,
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      return {
        success: true,
        data: {
          id: entry.id,
          task: card.task,
          ts: entry.ts,
          stand: entry.stand,
          ...(woerter.length
            ? {
                hinweis: `Fachbegriffe im Stand: ${woerter.join(', ')}. Joe liest ihn direkt: besser in Alltagssprache.`,
                fachwoerter: woerter,
              }
            : {}),
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // The project map (Zielkarte): areas, milestones, cards, arrows; Taskwarrior first, else vorläufig.
  app.get('/api/board/projekt/:key/karte', async (req, reply) => {
    const { key } = req.params as { key: string };
    const tage = Number((req.query as { tage?: string } | null)?.tage) || 14;
    const map = await deps.service.projectMap(key, tage);
    if (!map) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `no project ${key}`);
    }
    return { success: true, data: map };
  });

  // The finished cards imported from Taskwarrior of one project: the list shows them collapsed
  // (only a count) and loads these rows when Joe opens the group.
  app.get('/api/board/projekt/:key/erledigt-tw', async (req, reply) => {
    const { key } = req.params as { key: string };
    if (!deps.service.projects().list.some((p) => p.key === key)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `no project ${key}`);
    }
    const q = (req.query as { limit?: string; offset?: string } | null) ?? {};
    const limit = Math.min(Math.max(Math.trunc(Number(q.limit)) || 50, 1), 200);
    const offset = Math.max(Math.trunc(Number(q.offset)) || 0, 0);
    return { success: true, data: await deps.service.erledigtTw(key, limit, offset) };
  });

  // Joe's title for a card (`board titel`): one line, at most 80 characters, newest wins. A board
  // entry only: Taskwarrior's description stays as it is (shown small below).
  app.post('/api/board/:task/titel', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'titles come from a Codeman session (codeman agent board)');
    }
    const raw = (req.body as { text?: unknown } | null)?.text;
    const text = typeof raw === 'string' ? raw.trim() : raw;
    const why =
      textProblem(text, MAX_JOE_TITLE_CHARS, 'titel') ??
      (typeof text === 'string' && /[\n\t]/.test(text) ? 'titel must be one line' : null);
    if (why) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, why);
    }
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    if (!limiter.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    try {
      const { entry } = deps.store.append({
        task: r.task,
        station: 'joetitel',
        text: text as string,
        autor: {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      return { success: true, data: { id: entry.id, task: r.task, titel: entry.text } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // Move a card to another project folder (`codeman agent board projekt <task> <neu>`, or Joe in
  // the board). Allowed: the board UI, the target project's coordinator, and for `_ohne` also the
  // coordinator of the card's current project. Order, not security (no password, see header).
  app.post('/api/board/:task/projekt', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const nach = (req.body as { nach?: unknown } | null)?.nach;
    const ps = deps.service.projects();
    if (typeof nach !== 'string' || (nach !== OHNE && !ps.list.some((p) => p.key === nach))) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `nach must be a project of board.json (${[...ps.list.map((p) => p.key), OHNE].join(', ')})`
      );
    }
    const from = caller(req);
    if (!from && clickOrigin(req) !== 'browser-ui') {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'a move comes from the board or a coordinator session');
    }
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const d = deps.service.cardNow(r.task);
    const von = deps.store.projektOf(r.task) ?? (d && !d.card.projektUnklar ? d.card.projekt : OHNE);
    if (from) {
      if (
        !(nach !== OHNE && istKoordinator(deps, nach, from)) &&
        !(nach === OHNE && von !== OHNE && istKoordinator(deps, von, from))
      ) {
        reply.code(403);
        return createErrorResponse(
          ApiErrorCode.FORBIDDEN,
          `only the coordinator of ${nach === OHNE ? von : nach} or Joe in the board moves a card there`
        );
      }
    }
    if (!limiter.take(from ?? 'browser')) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries (30 per 10 min)');
    }
    const session = from ? ctx.sessions.get(from) : undefined;
    const autor = from
      ? {
          session: from,
          name: session?.name ?? from.slice(0, 8),
          ...(session?.remote?.hostId ? { host: session.remote.hostId } : {}),
        }
      : null;
    try {
      let res: { entry: BoardEntry } | null;
      if (deps.store.projektOf(r.task)) {
        res = deps.store.moveTo(r.task, nach, autor);
      } else {
        // No protocol yet: the move is the card's first line, written straight into the target.
        res =
          von === nach
            ? null
            : deps.store.append({
                task: r.task,
                station: 'projekt',
                text: `Projekt gewechselt: ${von} → ${nach}`,
                autor,
                projekt: nach,
                wechsel: { von, nach },
              });
      }
      if (res) ctx.broadcast(BOARD_UPDATED_EVENT, { task: r.task });
      return { success: true, data: { task: r.task, von, nach, geaendert: !!res } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // Copy of a station file (`--datei` picture or video), uploaded by the agent's CLI right before
  // its entry: the board keeps the file as it was, so the preview no longer needs the session.
  // 10 MB per file, 50 MB per card (plan attachments included). Multipart field `datei`.
  app.post('/api/board/:task/kopie', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const from = caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'copies come from a Codeman session (codeman agent board)');
    }
    if (!String(req.headers['content-type'] ?? '').includes('multipart/form-data')) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected multipart/form-data with field "datei"');
    }
    const r = await deps.service.resolveForWrite(typed);
    if (!('task' in r)) {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const declared = Number(req.headers['content-length'] ?? 0);
    const used = cardBytes(r.task);
    if (used + Math.min(Number.isFinite(declared) ? declared : 0, MAX_ANHANG_BYTES) > MAX_KARTE_BYTES) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'card limit 50 MB reached');
    }
    if (!limiter.take(`${from}:kopie`)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many copies from this session (30 per 10 min)');
    }
    let part: import('@fastify/multipart').MultipartFile | undefined;
    try {
      part = await req.file({ limits: { fileSize: MAX_ANHANG_BYTES, files: 1 }, throwFileSizeLimit: false });
    } catch {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'invalid multipart payload');
    }
    if (!part || part.fieldname !== 'datei') {
      if (part) part.file.resume();
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected one file in field "datei"');
    }
    const mime = (part.mimetype || '').toLowerCase().split(';')[0].trim();
    if (!KOPIE_MIME.has(mime)) {
      part.file.resume();
      reply.code(415);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `type not allowed: ${[...KOPIE_MIME].join(', ')}`);
    }
    const id = randomUUID();
    const path = deps.store.anhangPath(r.task, id);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      await pipeline(part.file, createWriteStream(path, { mode: 0o600, flags: 'wx' }));
    } catch {
      rmSync(path, { force: true });
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not store the file');
    }
    let size = 0;
    let head = Buffer.alloc(0);
    try {
      size = statSync(path).size;
      const buf = Buffer.alloc(16);
      const fd = openSync(path, 'r');
      try {
        head = buf.subarray(0, readSync(fd, buf, 0, 16, 0));
      } finally {
        closeSync(fd);
      }
    } catch {
      rmSync(path, { force: true });
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not read the stored file');
    }
    if (part.file.truncated || size === 0 || !sniffOk(mime, head)) {
      rmSync(path, { force: true });
      reply.code(part.file.truncated ? 413 : 415);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        part.file.truncated ? 'file larger than 10 MB' : 'file content does not match its type'
      );
    }
    // Concurrent uploads may have filled the card meanwhile: the stored total decides.
    if (cardBytes(r.task) > MAX_KARTE_BYTES) {
      rmSync(path, { force: true });
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'card limit 50 MB reached');
    }
    const now = Date.now();
    for (const [k, v] of pendingKopien) if (now - v.at > 3_600_000) pendingKopien.delete(k);
    pendingKopien.set(id, { task: r.task, from, mime, size, at: now });
    return { success: true, data: { task: r.task, kopie: { id, mime, size } } };
  });

  // The CLI takes back a copy whose entry failed (text refused, rate limit, …): only its own,
  // only one no entry names yet, so a later `--datei` does not hit a card limit of dead files.
  app.delete('/api/board/:task/kopie/:id', async (req, reply) => {
    const { task: typed, id } = req.params as { task: string; id: string };
    const from = caller(req);
    const p = pendingKopien.get(id);
    const r = deps.service.resolve(typed, await deps.service.snapshot());
    if (!from || !p || p.from !== from || !('task' in r) || p.task !== r.task) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such pending copy of this session');
    }
    pendingKopien.delete(id);
    try {
      rmSync(deps.store.anhangPath(p.task, id), { force: true });
    } catch {
      /* the id passed the upload's own check; nothing else to remove */
    }
    return { success: true, data: { task: p.task, id } };
  });

  // A copy's bytes: only one an entry of this card refers to, with that entry's type.
  app.get('/api/board/:task/kopie/:id', async (req, reply) => {
    const { task: typed, id } = req.params as { task: string; id: string };
    const snap = await deps.service.snapshot();
    const r = deps.service.resolve(typed, snap);
    // A DELETED card is gone from `resolve`, its copies are not (the "Verlauf" shows them): the FULL id of a deleted card in the store is
    // accepted here, GET only, and only for copies an entry of that card refers to. No prefix: a short id never finds a deleted card.
    let eintraege: readonly BoardEntry[];
    if ('task' in r) {
      // The card's entries with an accepted draft's merged in: a copy made on the draft still shows.
      eintraege = deps.service.entriesFor(r.task);
    } else if (r.error === 'none' && UUID_RE.test(typed) && deps.store.tasks().includes(typed)) {
      const es = deps.store.read(typed);
      if (!istGeloescht(es)) {
        reply.code(404);
        return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such copy');
      }
      eintraege = es;
    } else {
      const e = resolveError(r);
      reply.code(e.code);
      return e.body;
    }
    const own = eintraege.find((e) => (e.refs ?? []).some((x) => x.art === 'datei' && x.kopie?.id === id));
    const ref = own?.refs.find((x) => x.art === 'datei' && x.kopie?.id === id);
    const kopie = ref?.art === 'datei' ? ref.kopie : undefined;
    let path = '';
    try {
      path = own && kopie ? deps.store.anhangPath(own.task, kopie.id) : '';
    } catch {
      path = '';
    }
    if (!kopie || !path || !existsSync(path)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such copy');
    }
    reply
      .header('Content-Type', kopie.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Content-Disposition', 'inline')
      .header('Cache-Control', 'private, max-age=86400, immutable');
    sendFileBody(reply, statSync(path).size, req.headers.range, (range) => ({
      content: createReadStream(path, range),
    }));
    return reply;
  });

  app.post('/api/board/:task/klick', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as {
      art?: unknown;
      text?: unknown;
      ort?: unknown;
      anfrage?: unknown;
      bilder?: unknown;
    };
    // Any session header refuses, resolvable or not: a click never comes from an agent's CLI.
    if (parentHeader(req)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'an agent session cannot approve or send back: board clicks are for Joe in the browser'
      );
    }
    if (body.art !== 'abnahme' && body.art !== 'nachbessern') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'art must be abnahme or nachbessern');
    }
    const ort = typeof body.ort === 'string' && body.ort.trim() ? body.ort.trim().slice(0, 60) : 'Board';
    let grund = typeof body.text === 'string' ? body.text.trim() : '';
    const detail = await deps.service.detail(typed);
    if (!('card' in detail)) {
      const e = resolveError(detail as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const { card } = detail;
    // Decide only what is open (an agent's request, nobody decided yet): no approval without
    // evidence, no second approval, no repeated rework.
    if (!detail.flow.waitNodeId) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        card.category === 'ok'
          ? 'already approved'
          : 'nothing to decide: no open approval request from the agent, or already decided'
      );
    }
    if (!limiter.take(klickSchluessel(clickOrigin(req), klickWeg(req.raw.socket.remoteAddress, req.headers.host)))) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board clicks (30 per 10 min)');
    }
    const ua = req.headers['user-agent'];
    // Joe's pictures: each must be one he uploaded for this card from this origin.
    const bilder = joeBilder.claim(body.bilder, card.task, clickOrigin(req), deps.store);
    if ('fehler' in bilder) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, bilder.fehler);
    }
    // Re-check without an await before the append: two clicks racing past the check above
    // must not both land.
    const now = deriveFlow(deps.service.entriesFor(card.task));
    if (!now.waitNodeId) {
      joeBilder.release(bilder.ids);
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'already decided');
    }
    // The decision answers the request on screen: a newer request is not approved blind. While a
    // request is open both clicks name it; a rework without one open needs none.
    const openId = now.waitNodeId;
    if ((body.art === 'abnahme' || openId || body.anfrage !== undefined) && (body.anfrage ?? null) !== openId) {
      joeBilder.release(bilder.ids);
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        'a newer approval request arrived since this view: reload and look again'
      );
    }
    // Check points (vertrag-pruefpunkte §4): approved only once every point is ok; a rework without
    // a reason takes it from the verdicts.
    const offeneAnfrage = now.nodes.find((n) => n.id === openId);
    const punkte = offeneAnfrage?.pruefpunkte;
    const stand = pruefStand(punkte);
    if (body.art === 'abnahme' && stand.nichtOk.length) {
      joeBilder.release(bilder.ids);
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        `noch nicht alle Prüfpunkte ok (${stand.ok} von ${stand.n}): ${nichtOkText(punkte ?? [])}`
      );
    }
    // A rework keeps Joe's own words as the reason and says where it came from (Kleinpaket A): the server decides by `text`
    // alone (`nurPruefpunkte` of the browser is only a check and is not used). Nothing typed: the verdicts give the reason.
    const pruefGrund = nachbessernAusUrteilen(punkte ?? []);
    const grundQuelle: 'joe' | 'pruefpunkte' = grund ? 'joe' : 'pruefpunkte';
    if (body.art === 'nachbessern' && !grund) grund = pruefGrund;
    if (body.art === 'nachbessern' && !grund) {
      joeBilder.release(bilder.ids);
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'nachbessern needs a reason');
    }
    const standZeile = stand.n ? ` (Prüfpunkte: ${standText(punkte ?? [])})` : '';
    try {
      const { entry } = deps.store.append({
        task: card.task,
        station: body.art,
        text: body.art === 'abnahme' ? `Board-Abnahme (${KONSOLE_HINWEIS})` : grund,
        ...(body.art === 'nachbessern' ? { grundQuelle } : {}),
        autor: null,
        ort,
        klick: {
          quelle: clickOrigin(req),
          weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host),
          ...(typeof ua === 'string' ? { ua } : {}),
          ip: req.ip,
        },
        anfrageId: openId,
        // N5: a request whose picture has no state and no commit / reason of the request is decided all the same; the click carries a note.
        ...(offeneAnfrage && bildOhneStand(offeneAnfrage.refs, offeneAnfrage.anfrage)
          ? { nachpruefung: { grund: 'stand-fehlt' as const } }
          : {}),
        ...(bilder.refs.length ? { refs: bilder.refs } : {}),
      });
      joeBilder.done(bilder.ids);
      // A card the board owns takes the click as its state: approved = fertig, sent back = aktiv.
      // The click is no agent, so the chips check of `fertig` does not apply.
      const z = deriveKarte(deps.store.read(card.task));
      const wert = body.art === 'abnahme' ? 'fertig' : 'aktiv';
      if (z && z.status !== wert) {
        try {
          deps.store.append({
            task: card.task,
            station: 'status',
            text: wert,
            autor: null,
            ort,
            status: { wert },
          });
        } catch {
          /* the click itself is stored; a refused status line must not undo it */
        }
      }
      let posted: PostResult | null = null;
      let cc: PostResult | null = null;
      {
        // Both clicks reach the owner (Spieltest 1: an approval too), each with its event id so a
        // re-sent line can be told from a new one. The title only when Taskwarrior gave it: an
        // agent-set `titel` must not speak in a board click.
        const titel = card.twMissing ? '' : ` „${card.title}“`;
        const ereignis = `Ereignis ${entry.id.slice(0, 8)}`;
        const kopf = (art: string) =>
          art === 'nachbessern'
            ? `Nachbessern für Task ${card.task.slice(0, 8)}${titel} (${ereignis})${standZeile}: ${nachbessernGrundText(grundQuelle, grund, pruefGrund)}${bilder.refs.length ? `\n${bilderZeile(entry.refs)}` : ''}\n`
            : `Abgenommen: Task ${card.task.slice(0, 8)}${titel} (${ereignis})${standZeile}${bilder.refs.length ? `\n${bilderZeile(entry.refs)}` : ''}\n`;
        const head = `[Board-Klick] ${kopf(body.art)}`;
        const tail = `${herkunft(entry)}; ${KONSOLE_HINWEIS}. Karte: codeman agent board show ${card.task.slice(0, 8)}`;
        const owner = card.owner?.session;
        if (owner) posted = postTo(owner.id, head + `(${tail})`, deps);
        // A sleeping, gone or session-less owner would leave Joe's reason unnoticed: copy the coordinator.
        if (!owner || owner.status === 'sleep' || owner.status === 'gone') {
          const k = deps.koordinator?.(cardProjekt(card));
          if (k && k.id !== owner?.id) {
            const why = !owner
              ? `Owner ${card.owner?.name ?? '?'} hat keine Codeman-Session`
              : `Owner ${card.owner?.name} ${owner.status === 'sleep' ? 'schläft' : 'ist offline'}, der Post wartet in dessen Mailbox`;
            // The coordinator's copy says what it is (Review Spieltest 1, K3): for his knowledge, nothing to approve.
            cc = postTo(
              k.id,
              `[Board-Klick, Kopie zur Kenntnis] ${kopf(body.art)}` + `(cc Koordinator: ${why}. ${tail})`,
              deps
            );
          }
        }
      }
      // S3: Joe approves the request as a whole: every picture of it with a state is marked (not for a rework: that is no choice).
      if (body.art === 'abnahme' && offeneAnfrage)
        void standDienst.klick({
          quelle: clickOrigin(req),
          scope: 'task',
          karte: card.task,
          projekt: card.projekt,
          ereignis: entry.id,
          typ: 'abnahme',
          klickTs: entry.ts,
          bilder: bilderEinerWahl({ typ: 'abnahme', refs: offeneAnfrage.refs ?? [] }),
        });
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      const flow = deriveFlow(deps.service.entriesFor(card.task));
      return {
        success: true,
        data: {
          id: entry.id,
          task: card.task,
          art: body.art,
          quelle: entry.klick?.quelle,
          weg: entry.klick?.weg,
          ...(bilder.refs.length ? { bilder: bilder.refs.length } : {}),
          posted,
          cc,
          category: flow.category,
        },
      };
    } catch (err) {
      joeBilder.release(bilder.ids); // a no-op once the entry named them
      return storeError(err, reply);
    }
  });

  // Joe's verdict on one check point of the open request (vertrag-pruefpunkte §4): the same gates as a click.
  app.post('/api/board/:task/urteil', async (req, reply) => {
    const { task: typed } = req.params as { task: string };
    const body = (req.body ?? {}) as {
      anfrage?: unknown;
      punkt?: unknown;
      wert?: unknown;
      text?: unknown;
      ort?: unknown;
    };
    if (parentHeader(req)) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'an agent session cannot judge check points: board clicks are for Joe in the browser'
      );
    }
    const urteil = normalizeUrteil({ punkt: body.punkt, wert: body.wert, text: body.text });
    if ('error' in urteil) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, urteil.error);
    }
    const detail = await deps.service.detail(typed);
    if (!('card' in detail)) {
      const e = resolveError(detail as Exclude<ResolveResult, { task: string }>);
      reply.code(e.code);
      return e.body;
    }
    const { card } = detail;
    const openId = detail.flow.waitNodeId;
    if (!openId || body.anfrage !== openId) {
      reply.code(409);
      return createErrorResponse(
        ApiErrorCode.CONFLICT,
        openId ? 'a newer approval request arrived since this view: reload and look again' : 'no open approval request'
      );
    }
    const punkte = detail.flow.nodes.find((n) => n.id === openId)?.pruefpunkte ?? [];
    const punkt = punkte.find((x) => x.id === urteil.punkt);
    if (!punkt) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `this request has no check point ${urteil.punkt}`);
    }
    const weg = klickWeg(req.raw.socket.remoteAddress, req.headers.host);
    if (!limiterUrteil.take(`urteil:${klickSchluessel(clickOrigin(req), weg)}`)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many check point verdicts (120 per 10 min)');
    }
    // Re-check without an await before the append (a decision racing past the check above).
    if (deriveFlow(deps.service.entriesFor(card.task)).waitNodeId !== openId) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'already decided: reload and look again');
    }
    const ort = typeof body.ort === 'string' && body.ort.trim() ? body.ort.trim().slice(0, 60) : 'Board';
    const ua = req.headers['user-agent'];
    try {
      const { entry } = deps.store.append({
        task: card.task,
        station: 'urteil',
        text: `${urteil.punkt} ${urteil.wert}${urteil.text ? `: ${urteil.text}` : ''}`,
        autor: null,
        ort,
        ref: openId,
        urteil,
        klick: { quelle: clickOrigin(req), weg, ...(typeof ua === 'string' ? { ua } : {}), ip: req.ip },
      });
      const jetzt =
        deriveFlow(deps.service.entriesFor(card.task)).nodes.find((n) => n.id === openId)?.pruefpunkte ?? [];
      // Only a rework goes out at once (Review O1); ok and offen show as the state in the closing line.
      let posted: PostResult | null = null;
      let cc: PostResult | null = null;
      if (urteil.wert === 'nachbessern') {
        const titel = card.twMissing ? '' : ` „${card.title}“`;
        const line = `Task ${card.task.slice(0, 8)}${titel} ${urteil.punkt.toUpperCase()} „${kurz(punkt.text, 60)}“: nachbessern${urteil.text ? ` – ${urteil.text}` : ''} (Ereignis ${entry.id.slice(0, 8)}; ${standText(jetzt)}) | ${herkunft(entry)}; ${KONSOLE_HINWEIS}.`;
        const owner = card.owner?.session;
        if (owner) posted = postTo(owner.id, `[Board-Prüfpunkt] ${line}`, deps);
        if (!owner || owner.status === 'sleep' || owner.status === 'gone') {
          const k = deps.koordinator?.(cardProjekt(card));
          if (k && k.id !== owner?.id) cc = postTo(k.id, `[Board-Prüfpunkt, Kopie zur Kenntnis] ${line}`, deps);
        }
      }
      ctx.broadcast(BOARD_UPDATED_EVENT, { task: card.task });
      return {
        success: true,
        data: {
          id: entry.id,
          punkt: urteil.punkt,
          wert: urteil.wert,
          stand: pruefStand(jetzt),
          quelle: entry.klick?.quelle,
          weg: entry.klick?.weg,
          posted,
          cc,
        },
      };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  registerJoeBildRoute(app, {
    store: deps.store,
    resolveTask: async (typed) => {
      const r = await deps.service.resolveForWrite(typed);
      if ('task' in r) return r;
      const e = resolveError(r);
      return { code: e.code, body: e.body };
    },
    cardBytes,
    take: (key) => limiter.take(key),
    bilder: joeBilder,
    origin: (req) => ({ quelle: clickOrigin(req), weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host) }),
    hasSessionHeader: (req) => !!parentHeader(req),
  });
  registerBoardPlanRoutes(app, ctx, { ...deps, take: (key) => limiter.take(key), caller });
  registerBoardCommentRoutes(app, ctx, { ...deps, take: (key) => limiter.take(key), caller, bilder: joeBilder });
  registerBoardKarteRoutes(app, ctx, {
    ...deps,
    take: (key) => limiter.take(key),
    takeNeu: (key) => limiterNeu.take(key),
    caller,
  });
  registerBoardLevelkarteRoutes(app, { levelkarten: deps.levelkarten });
  let baumHolder: BaumHolder | undefined;
  let punktLeitung: ((projekt: string, key: string, session: string) => Promise<boolean>) | undefined;
  if (deps.msInfo) {
    const msInfo = deps.msInfo;
    const kommentare = new MsKommentarStore((p, k) => msInfo.dateiPfad(p, k));
    // The look stage of a point (G2a): one store and one check, asked by the profile answer and by the look routes.
    const looks = new MsLookStore((p, k) => msInfo.dateiPfad(p, k));
    const look = lookDienst({ service: deps.service, punkte: deps.punkte, looks });
    standDienst.setLooks(looks);
    // A refused report of the game on a look point: the note goes to the point as a hint of the board (like a note on a card).
    standDienst.setPunktNotiz((projekt, key, text) => {
      kommentare.neu({
        projekt,
        key,
        text,
        typ: 'hinweis',
        anker: { teil: 'punkt' },
        autor: { session: 'board', name: 'Board' },
        joe: false,
      });
    });
    punktLeitung = async (projekt, key, session) => {
      const r = await look.lookAn(projekt, key);
      return 'punkt' in r && deps.service.istLeitung(projekt, r.punkt.bereich, session);
    };
    // Families and the picture board (G2b) read the tree the points' routes build: they fill the holder.
    baumHolder = { baumVon: null };
    // The road profile of a type (G2c): one reader with its cache for the server's life.
    const strasse = strasseDienst({ service: deps.service, punkte: deps.punkte });
    const familie = familieDienst({
      service: deps.service,
      msInfo,
      looks,
      ordnung: deps.ordnung,
      baum: baumHolder,
      strasse,
    });
    registerBoardFamilieRoutes(app, familie);
    // The matrix "Abgenommener Stand" of an area: reads the look stage of the check points (child points); no new way to write.
    if (deps.punkte)
      registerBoardAbnahmeRoutes(app, abnahmeDienst({ service: deps.service, punkte: deps.punkte, looks }));
    // ONE place knows what waits for an entry (a session's copies and Joe's drawing views): the sweep asks only there.
    const pending = new MsPending(kommentare);
    registerBoardMsRoutes(app, ctx, {
      ...deps,
      msInfo,
      kommentare,
      pending,
      look,
      familie,
      strasse,
      arbeit: arbeitDienst({ service: deps.service, punkte: deps.punkte, store: deps.store }),
      take: (key) => limiter.take(key),
      caller,
    });
    registerBoardPunktKommentarRoutes(app, ctx, {
      ...deps,
      standDienst,
      msInfo,
      kommentare,
      pending,
      looks,
      lookDienst: look,
      take: (key) => limiter.take(key),
      caller,
    });
  }
  registerBoardSpielstandRoutes(app, ctx, {
    ...deps,
    dienst: standDienst,
    stand: standStore,
    take: (key) => limiter.take(key),
    caller,
    ...(punktLeitung ? { punktLeitung } : {}),
  });
  if (deps.entscheide)
    registerBoardEntscheidRoutes(app, ctx, {
      ...deps,
      entscheide: deps.entscheide,
      take: (key) => limiter.take(key),
      caller,
    });
  // The service reads milestones made with `board punkt` (punkte.jsonl) for the profile.
  if (deps.punkte) deps.service.punkte = deps.punkte;
  if (deps.punkte)
    registerBoardPunkteRoutes(app, ctx, {
      ...deps,
      punkte: deps.punkte,
      baumHolder,
      take: (key) => limiter.take(key),
      caller,
    });
}

const kurz = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** The points not ok yet, for the 409 of an approval: "p2 nachbessern, p3 offen". */
export function nichtOkText(punkte: readonly FlowPruefpunkt[]): string {
  return punkte
    .filter((p) => p.urteil?.wert !== 'ok')
    .map((p) => `${p.id} ${p.urteil?.wert ?? 'offen'}`)
    .join(', ');
}

/** Where the points stand in one line: "3 ok" or "1 ok, 1 nachbessern, 1 offen". */
export function standText(punkte: readonly FlowPruefpunkt[]): string {
  const st = pruefStand(punkte);
  const offen = st.n - st.ok - st.nachbessern;
  return [
    st.ok ? `${st.ok} ok` : '',
    st.nachbessern ? `${st.nachbessern} nachbessern` : '',
    offen ? `${offen} offen` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** A rework's reason from the verdicts (no reason typed): "P2 nachbessern: <text>; P3 offen", at most 2000 characters (Review K3). */
export function nachbessernAusUrteilen(punkte: readonly FlowPruefpunkt[]): string {
  const teile = punkte
    .filter((p) => p.urteil?.wert === 'nachbessern' || p.urteil?.wert === 'offen' || !p.urteil)
    .map((p) => {
      const id = p.id.toUpperCase();
      if (p.urteil?.wert === 'nachbessern') return `${id} nachbessern: ${kurz(p.urteil.text ?? p.text, 300)}`;
      return `${id} offen (${kurz(p.text, 80)})`;
    });
  if (!punkte.some((p) => p.urteil?.wert === 'nachbessern' || p.urteil?.wert === 'offen')) return '';
  return kurz(teile.join('; '), 2000);
}

/**
 * The reason of a rework as the owner reads it: Joe's own words in quotes (and, when check points are not ok, the verdicts on a
 * line of their own), or the plain statement that he wrote nothing and the reason comes only from the verdicts.
 */
export function nachbessernGrundText(quelle: 'joe' | 'pruefpunkte', grund: string, pruefGrund: string): string {
  if (quelle === 'pruefpunkte')
    return `Joe hat keinen eigenen Text geschrieben, der Grund kommt nur aus den Prüfpunkten: ${pruefGrund}`;
  return `Joe schreibt: „${grund}“${pruefGrund ? `\nPrüfpunkte dazu: ${pruefGrund}` : ''}`;
}

export interface PostResult {
  to: string;
  ok: boolean;
  reason?: string;
}

/** A reason on one line, shortened with an ellipsis. */
function oneLineText(t: string, n: number): string {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

export function postTo(to: string, text: string, deps: BoardRouteDeps): PostResult {
  const res = agentInbox.post(to, null, text);
  if (!res.ok) return { to, ok: false, reason: res.reason };
  sessionWaits.notifyInbox(to);
  deps.nudger?.schedule(to, 'user', { messageId: res.message.id });
  return { to, ok: true };
}

export function storeError(err: unknown, reply: { code: (n: number) => unknown }) {
  if (err instanceof BoardInputError) {
    reply.code(err.kind === 'full' ? 409 : 400);
    return createErrorResponse(err.kind === 'full' ? ApiErrorCode.CONFLICT : ApiErrorCode.INVALID_INPUT, err.message);
  }
  throw err;
}
