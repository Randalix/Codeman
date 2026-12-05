/**
 * @fileoverview Problem board service (downstream, Randalix fork): joins Taskwarrior's problem
 * tasks (tw-source.ts), the protocol files (board-store.ts) and Codeman's sessions (the owner's
 * live status and a link to its terminal) into cards and flows (board-flow.ts).
 *
 * A problem is a Taskwarrior task with tag `problem`, or, while Taskwarrior cannot be read
 * (no key yet, wrapper down), any task uuid that has a protocol file. Nothing here writes to
 * Taskwarrior.
 *
 * A draft (station `plan`) has its own board uuid and no Taskwarrior task until its recipient
 * accepts it and creates one; from then on the task's card carries the draft's entries too,
 * and the draft no longer shows as a card of its own.
 */

import type { BoardEntry, BoardStore } from './board-store.js';
import { deriveDecisions, gehandeltNach, openDecisions, type BoardEntscheidung } from './board-decisions.js';
import { mitStandFehlt } from './board-anfrage-stand.js';
import { deriveProjectMap, latestMilestoneEntry, type MapKarte, type ProjectMap } from './board-map.js';
import { NO_FLOW_STATION_SET, SLOT_STATION, UUID_RE, helferVon } from './board-store.js';
import { heuteEintraege, type HeuteEintrag } from './board-heute.js';
import { createHash } from 'node:crypto';
import {
  vergleicheEreignisse,
  vergleicheVerlauf,
  verlaufEreignisse,
  verlaufZeilen,
  type VerlaufEreignis,
  type VerlaufKarte,
  type VerlaufZeile,
} from './board-fuerdich-verlauf.js';
import { tagesanfang } from './board-zeit.js';
import { foldSlots, slotAnzeige, slotsDesTages, type SlotAnsicht } from './board-slot.js';
import { IMPORT_SESSION, deriveComments, openComments, type BoardKommentar } from './board-comments.js';
import { arbeitsAmpel, neuesterStand, ruhtKarte, standAnzeige, type Ampel, type StandAnzeige } from './board-stand.js';
import { deriveFlow, pruefStand, STUCK_MS, type Category, type Flow, type PlanState } from './board-flow.js';
import { loadBoardConfig, type TwSnapshot, type TwSource, type TwTask } from './tw-source.js';
import { loadProjects, projectOfTw, type BoardProject, type BoardProjects, type Rolle } from './board-projects.js';
import type { BaumKarte } from './board-baum.js';
import { bereichVonPunkt, startPunkte, traegtProfil, type PunktStore } from './board-punkte.js';
import { OHNE } from './board-paths.js';
import { deriveKarte, istGeloescht, type KarteZustand } from './board-karte.js';
import {
  felderFuer,
  deriveSteckbrief,
  type MsFeldDef,
  type MsInfoStore,
  type MsKartenTeil,
  type Steckbrief,
} from './board-ms-info.js';
import type { MapMeilenstein } from './board-map.js';

/** What the board needs from a Codeman session. */
export interface BoardSessionView {
  id: string;
  name: string;
  status: string;
  suspended: boolean;
  host?: string;
}

export type OwnerStatus = 'busy' | 'idle' | 'sleep' | 'gone';

export interface BoardOwner {
  name: string;
  session: { id: string; name: string; status: OwnerStatus; host?: string } | null;
  /**
   * How many sessions carry the owner's name, when more than one (W5): the UI then offers no jump
   * ("Zum Agenten"), since it cannot know which one is meant. Routing keeps matchOwner's choice.
   */
  mehrdeutig?: number;
}

export interface BoardCard {
  task: string;
  title: string;
  abt: string | null;
  /** The project (board.json `projekte` key); every card has exactly one. */
  projekt: string;
  /** No project claims the task's Taskwarrior project: shown under the standard project. */
  projektUnklar: boolean;
  /** The card's own state when the board owns it (Stufe 1, board-karte.ts); null for a Taskwarrior card. */
  karte: KarteZustand | null;
  twStatus: string | null;
  tags: string[];
  /** The task is not in Taskwarrior's problem list (unknown, finished, or Taskwarrior unread). */
  twMissing: boolean;
  joeOk: boolean;
  owner: BoardOwner | null;
  category: Category;
  dots: string[];
  lastActivity: string | null;
  entries: number;
  /** The newest entry is a rework click: the owner has not answered it yet. */
  reworkOpen: boolean;
  /** Draft state (plan phase), or null for a problem that never was a draft. */
  plan: PlanState | null;
  /** The board uuid of the draft this task came from (its files and protocol). */
  entwurf: string | null;
  /** A beleg arrived after the last approval. */
  neuSeitAbnahme: boolean;
  /** Annotations not marked done yet. */
  offeneAnmerkungen: number;
  /** The newest `board titel` (any session): shown big, the Taskwarrior title small below. */
  titelJoe: { text: string; autor: string; ts: string } | null;
  /** Decisions an agent asked and Joe has not answered yet. */
  entscheidungenOffen: number;
  /** The newest `board meilenstein` entry (the provisional milestone source). */
  meilensteinEintrag: MapKarte['meilensteinEintrag'];
  /** Taskwarrior `depends` ("braucht"); empty until the wrapper delivers it. */
  depends: string[];
  /** The newest picture the board keeps for this card (a video when there is no picture): the thumbnail. */
  vorschau: { kopie: string; mime: string; station?: string; ts?: string } | null;
  /** F4: the card's own newest picture or video (a board copy of one of ITS entries, by entry time); never a point's picture. */
  bildNeu: { kopie: string; mime: string; station: string; ts: string } | null;
  /** F1: the progress line, its age and the chip (board-stand.ts); the list carries the one line only (`zeile`). */
  standAnzeige: StandAnzeige;
  /** F2: the working light, one value per card (board-stand.ts `arbeitsAmpel`). */
  ampel: Ampel;
  /** S1 (K5): the session that wrote the newest entry of the card and when (no Joe, no server, no quiet line, no import); null without one. */
  letzterEintragVon: { session: string; ts: string } | null;
  /** S1: the names that may help write the card's progress line (board helfer), and the running sessions they mean (unambiguous ones only). */
  helfer: string[];
  helferSessions: string[];
  /** S2: in work, not stuck, and 4 h of DAY time (8-22 h Berlin) without activity (board-stand.ts `ruhtKarte`); the server decides, with its own clock. */
  ruhend: boolean;
  /** S2: the one slot the lists show for this card (a running one, else the next planned one), or null (board-slot.ts). */
  slot: SlotAnsicht | null;
  /** What waits for Joe: the open approval request or the oldest open decision (its question). */
  wartet: {
    art: 'abnahme' | 'entscheidung';
    text: string;
    ts: string;
    id: string;
    /** An approval request with check points: how many, ok, to rework (vertrag-pruefpunkte §2). */
    pruef?: { n: number; ok: number; nachbessern: number };
  } | null;
}

export interface BoardProjectView {
  key: string;
  name: string;
  /** The coordinator's name when board.json names one and it matches a live session. */
  koordinator: string | null;
  /** Its session id (the assign list always offers it). */
  koordinatorId: string | null;
  /** board.json names a coordinator (it may have no live session right now). */
  koordinatorEingetragen: boolean;
  /** Role names (coordinator, gf, leads) more than one session carries: nobody holds those roles now (Review W5). */
  rollenMehrdeutig: string[];
  /** The coordinator's own name is one of them. */
  koordinatorMehrdeutig: boolean;
  twProjekt: string | null;
  ordner: string[];
  abteilungen: string[];
}

export interface BoardList {
  tw: { state: TwSnapshot['state']; fetchedAt: number | null; error?: string };
  cards: BoardCard[];
  projekte: BoardProjectView[];
  standard: string;
  /** Finished cards imported from Taskwarrior, per project: only counted here, rows on demand (`erledigtTw`). */
  erledigtTw: Record<string, number>;
}

/** One finished imported Taskwarrior card, as the collapsed list shows it. */
export interface ErledigtTwZeile {
  task: string;
  title: string;
  abt: string | null;
  fertig: string | null;
}

/** A finished card imported from Taskwarrior (`nurLesen`, finished from its head on): history, shown collapsed. */
export function istErledigtTw(c: BoardCard): boolean {
  return !!c.karte?.kopf.nurLesen;
}

/** A card the board's own status says is finished (fertig), or Joe approved. */
function istErledigt(c: BoardCard): boolean {
  return c.category === 'ok' || c.karte?.status === 'fertig';
}

export interface BoardDetail {
  card: BoardCard;
  /** C-1b (K4): who leads the card's area and its department (live, unambiguous sessions only); the route fills it. */
  leitung?: { name: string; art: 'bereich' | 'abteilung' }[];
  flow: Flow;
  kommentare: BoardKommentar[];
  entscheidungen: BoardEntscheidung[];
  /** S2: the card's slots of today and the open ones (board-slot.ts `slotsDesTages`). */
  slots: SlotAnsicht[];
}

export type ResolveResult =
  | { task: string }
  | { error: 'none' | 'ambiguous' | 'invalid' | 'unavailable'; matches?: string[] };

const CATEGORY_ORDER: Record<Category, number> = { wait: 0, plan: 1, stuck: 2, run: 3, ok: 4 };

export function ownerStatusOf(s: BoardSessionView): OwnerStatus {
  if (s.suspended) return 'sleep';
  if (s.status === 'busy') return 'busy';
  if (s.status === 'stopped' || s.status === 'error') return 'gone';
  return 'idle';
}

/** Match a Taskwarrior owner string to a session: exact name (case-insensitive), else an id prefix of 8+. */
export function matchOwner(owner: string, sessions: readonly BoardSessionView[]): BoardSessionView | null {
  const key = owner.trim().toLowerCase();
  if (!key) return null;
  const byName = sessions.filter((s) => s.name.toLowerCase() === key);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return byName.find((s) => !s.suspended && s.status !== 'stopped') ?? byName[0];
  if (key.length >= 8 && /^[0-9a-f-]+$/.test(key)) {
    const byId = sessions.filter((s) => s.id.startsWith(key));
    if (byId.length === 1) return byId[0];
  }
  return null;
}

/**
 * A session name up to its first " (" or ":", lower-cased and trimmed: "gameplay-leitung (Huff)" and
 * "fahrzeuge-leitung-2 (Huff): Leitung Fahrzeuge" are "gameplay-leitung" and "fahrzeuge-leitung-2".
 * Session names carry such suffixes; board.json names the role without them.
 */
export function rollenName(name: string): string {
  const l = name.toLowerCase();
  const cut = [l.indexOf(' ('), l.indexOf(':')].filter((i) => i >= 0);
  return (cut.length ? l.slice(0, Math.min(...cut)) : l).trim();
}

/** An id or id prefix (8+ hex characters and dashes), as board.json may name a role holder. */
const ROLLEN_ID_RE = /^[0-9a-f-]{8,}$/;

/**
 * The sessions a role entry in board.json can mean. An id-shaped entry means ids only (Review W1: a
 * session must not take a role by naming itself after the holder's id); otherwise the exact name or the
 * name without its suffix.
 */
function rollenTraeger(owner: string, sessions: readonly BoardSessionView[]): BoardSessionView[] {
  const key = owner.trim().toLowerCase();
  if (!key) return [];
  if (ROLLEN_ID_RE.test(key)) return sessions.filter((s) => s.id.toLowerCase().startsWith(key));
  return sessions.filter((s) => s.name.toLowerCase() === key || rollenName(s.name) === key);
}

/**
 * Match a role holder (coordinator, lead): an id-shaped entry (8+ hex/dashes) by id prefix only, any
 * other by name (exact, or without the suffix " (…)" / ": …"). Two candidates give nobody the role
 * (Review W5: a second session could otherwise take it by renaming itself).
 * Known gap: a unique name still counts, also when the real holder is gone; an id in board.json
 * avoids that (no name ever matches an id entry).
 */
export function matchRolle(owner: string, sessions: readonly BoardSessionView[]): BoardSessionView | null {
  const t = rollenTraeger(owner, sessions);
  return t.length === 1 ? t[0] : null;
}

/** Whether more than one session can carry this role name (case-insensitive, suffix " (…)" / ": …" ignored). */
export function rolleMehrdeutig(owner: string, sessions: readonly BoardSessionView[]): boolean {
  return rollenTraeger(owner, sessions).length > 1;
}

export class BoardService {
  constructor(
    private readonly store: BoardStore,
    private readonly tw: TwSource,
    private readonly sessions: () => BoardSessionView[],
    readonly now: () => number = Date.now,
    /** Read per use, so a changed board.json applies without a restart. */
    readonly projects: () => BoardProjects = () => loadProjects(loadBoardConfig())
  ) {}

  /** Milestone profiles (Steckbrief); set by the wiring, null in tests that do not need them. */
  msInfo: MsInfoStore | null = null;

  /** A project's coordinator (live session), or null. Never another project's. */
  koordinatorOf(projekt: string | null | undefined): BoardSessionView | null {
    // Only a configured project has one: no fallback to the standard project.
    const p = this.projects().list.find((x) => x.key === projekt);
    return p?.koordinator ? matchRolle(p.koordinator, this.sessions()) : null;
  }

  /** All of a project's coordinators that run now (each name matched on its own), first one first. */
  koordinatorenOf(projekt: string | null | undefined): BoardSessionView[] {
    const p = this.projects().list.find((x) => x.key === projekt);
    if (!p) return [];
    const out: BoardSessionView[] = [];
    for (const n of p.koordinatoren) {
      const s = matchRolle(n, this.sessions());
      if (s && !out.some((x) => x.id === s.id)) out.push(s);
    }
    return out;
  }

  /** Whether a session is one of a project's coordinators (the rights; mail goes to koordinatorOf). */
  istKoordinator(projekt: string | null | undefined, sessionId: string | null | undefined): boolean {
    return !!sessionId && this.koordinatorenOf(projekt).some((s) => s.id === sessionId);
  }

  /** Whether a session is the lead (`leitung`) of an area of a project. */
  istLeitung(projekt: string, bereich: string | null, sessionId: string): boolean {
    if (!bereich) return false;
    const b = this.projects()
      .list.find((x) => x.key === projekt)
      ?.bereiche.find((x) => x.key === bereich);
    return !!b?.leitung && matchRolle(b.leitung, this.sessions())?.id === sessionId;
  }

  /**
   * The live session of a department's lead (`abteilungs_leitung` of board.json), or null (none entered, none running,
   * or the name is ambiguous): the SAME matchRolle rule as an area's lead.
   */
  abteilungsLeitungOf(projekt: string, abt: string | null): BoardSessionView | null {
    if (!abt) return null;
    const l = this.projects().list.find((x) => x.key === projekt)?.abteilungsLeitung;
    return l && Object.hasOwn(l, abt) ? matchRolle(l[abt], this.sessions()) : null;
  }

  /**
   * The ROLE `gf` or `bk` of board.json (`rollen`), resolved NOW (never remembered): what is entered (a name or id prefix, or null) and the live
   * session it names (null: none running or the name is ambiguous). The SAME matchRolle rule as every other lead.
   */
  rolleOf(rolle: Rolle): { eingetragen: string | null; session: BoardSessionView | null } {
    const e = this.projects().rollen?.[rolle] ?? null;
    return { eingetragen: e, session: e ? matchRolle(e, this.sessions()) : null };
  }

  /**
   * Where a mailbox line for an entered lead or role goes (S3/S4, K8/K9), resolved NOW: the session the entry names (also one that is gone: the post is
   * kept in its mailbox and in the archive), else the entry itself when it is a full session id; otherwise there is no address and the reason says why.
   */
  adresseFuer(eingetragen: string | null | undefined): { an: string } | { grund: string } {
    if (!eingetragen) return { grund: 'nichts eingetragen' };
    const s = matchRolle(eingetragen, this.sessions());
    if (s) return { an: s.id };
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(eingetragen.trim()))
      return { an: eingetragen.trim().toLowerCase() };
    return {
      grund: rolleMehrdeutig(eingetragen, this.sessions()) ? 'Name nicht eindeutig' : 'keine Sitzung mit diesem Namen',
    };
  }

  /** The address of a department's lead in a project (`abteilungs_leitung`), resolved now. */
  leitungAdresse(projekt: string, abt: string): { an: string } | { grund: string } {
    const l = this.projects().list.find((x) => x.key === projekt)?.abteilungsLeitung;
    return this.adresseFuer(l && Object.hasOwn(l, abt) ? l[abt] : null);
  }

  /** The address of a role of board.json (`rollen`), resolved now. */
  rolleAdresse(rolle: Rolle): { an: string } | { grund: string } {
    return this.adresseFuer(this.projects().rollen?.[rolle] ?? null);
  }

  /** Whether board.json names a lead for this department (running or not). */
  abteilungsLeitungEingetragen(projekt: string, abt: string | null): boolean {
    const l = abt ? this.projects().list.find((x) => x.key === projekt)?.abteilungsLeitung : null;
    return !!l && !!abt && Object.hasOwn(l, abt);
  }

  istAbteilungsLeitung(projekt: string, abt: string | null, sessionId: string): boolean {
    const s = this.abteilungsLeitungOf(projekt, abt);
    return !!s && s.id === sessionId;
  }

  /**
   * THE rule "leads the department of a card": the lead (`leitung`) of an area that is or holds the department, or the
   * department's own lead (`abteilungs_leitung`). Moving, deleting and the milestone of a card ask only this.
   */
  istLeitungDerAbteilung(projekt: string, abt: string | null, sessionId: string): boolean {
    if (!abt) return false;
    const p = this.projects().list.find((x) => x.key === projekt);
    const ueberBereich = (p?.bereiche ?? []).some(
      (b) => (b.key === abt || b.abteilungen.includes(abt)) && this.istLeitung(projekt, b.key, sessionId)
    );
    return ueberBereich || this.istAbteilungsLeitung(projekt, abt, sessionId);
  }

  /** Whether more than one session carries this role name now (a stored helper name that could never take effect). */
  rolleAmbig(wer: string): boolean {
    return rolleMehrdeutig(wer, this.sessions());
  }

  /** The live session a role name or id prefix means (matchRolle), or null. */
  sessionDerRolle(wer: string): BoardSessionView | null {
    return matchRolle(wer, this.sessions());
  }

  /** The live session of an area's lead (`leitung`), or null (none configured, none running, or the name is ambiguous). */
  leitungOf(projekt: string, bereich: string): BoardSessionView | null {
    const b = this.projects()
      .list.find((x) => x.key === projekt)
      ?.bereiche.find((x) => x.key === bereich);
    return b?.leitung ? matchRolle(b.leitung, this.sessions()) : null;
  }

  /** A card's project and milestone (the newest `board meilenstein`), or null for an unknown card. */
  async karteOrt(task: string): Promise<{ projekt: string; meilenstein: string | null } | null> {
    const { cards } = await this.allCards();
    const c = cards.find((x) => x.task === task);
    return c ? { projekt: c.projekt, meilenstein: c.meilensteinEintrag?.key ?? null } : null;
  }

  /** cc for an assignment: the project's gf, else its coordinator, else nobody. */
  gfOf(projekt: string | null | undefined): BoardSessionView | null {
    const p = this.projects().list.find((x) => x.key === projekt);
    if (!p) return null;
    return (p.gf ? matchRolle(p.gf, this.sessions()) : null) ?? this.koordinatorOf(p.key);
  }

  projectViews(): BoardProjectView[] {
    return this.projects().list.map((p) => {
      const k = this.koordinatorOf(p.key);
      const sessions = this.sessions();
      const namen = [...p.koordinatoren, p.gf, ...p.bereiche.map((b) => b.leitung)].filter((n): n is string => !!n);
      return {
        rollenMehrdeutig: [...new Set(namen.filter((n) => rolleMehrdeutig(n, sessions)))],
        koordinatorMehrdeutig: !!p.koordinator && rolleMehrdeutig(p.koordinator, sessions),
        key: p.key,
        name: p.name,
        koordinator: k?.name ?? null,
        koordinatorId: k?.id ?? null,
        koordinatorEingetragen: !!p.koordinator,
        twProjekt: p.twProjekt,
        ordner: p.ordner,
        abteilungen: p.abteilungen,
      };
    });
  }

  /** Taskwarrior snapshot: a (cached, shared) read. */
  async snapshot(): Promise<TwSnapshot> {
    return this.tw.get();
  }

  /** Accepted drafts whose task Taskwarrior lists: task uuid → draft uuid. */
  private links(snap: TwSnapshot): Map<string, string> {
    const listed = new Set(snap.tasks.map((t) => t.uuid));
    const out = new Map<string, string>();
    for (const u of this.store.tasks()) {
      const entries = this.store.read(u);
      if (!entries.some((e) => e.station === 'plan')) continue;
      const accepted = [...entries].reverse().find((e) => e.station === 'annahme' && e.tw);
      if (accepted?.tw && accepted.tw !== u && listed.has(accepted.tw)) out.set(accepted.tw, u);
    }
    return out;
  }

  /** A task's entries, with its draft's in front (merged by time) once it was accepted. */
  private entriesOf(task: string, links: Map<string, string>): { entries: BoardEntry[]; entwurf: string | null } {
    const own = this.store.read(task);
    const draft = links.get(task);
    if (!draft) return { entries: own, entwurf: own.some((e) => e.station === 'plan') ? task : null };
    const merged = [...this.store.read(draft), ...own].sort((a, b) => a.ts.localeCompare(b.ts));
    return { entries: merged, entwurf: draft };
  }

  /** A task's entries as its card shows them (with an accepted draft's merged in). Sync, cached reads. */
  entriesFor(task: string): BoardEntry[] {
    return this.entriesOf(task, this.links(this.tw.peek())).entries;
  }

  /** The protocols whose files a card shows: the task's own, and its accepted draft's. */
  fileTasks(task: string): string[] {
    const draft = this.links(this.tw.peek()).get(task);
    return draft ? [task, draft] : [task];
  }

  /** Taskwarrior was read once (owners known), or is not set up at all; until then nothing routes by owner. */
  twKnown(): boolean {
    const snap = this.tw.peek();
    return snap.fetchedAt !== null || (this.tw.attempted && (snap.state === 'unconfigured' || snap.state === 'aus'));
  }

  /** Every card with its entries, from the cached Taskwarrior snapshot (no Taskwarrior call). Sync. */
  cardsNow(): { card: BoardCard; entries: BoardEntry[] }[] {
    const snap = this.tw.peek();
    const links = this.links(snap);
    const out: { card: BoardCard; entries: BoardEntry[] }[] = [];
    for (const [task, tw] of this.universe(snap, links)) {
      const { entries, entwurf } = this.entriesOf(task, links);
      out.push({ card: this.card(task, tw, entries, entwurf), entries });
    }
    return out;
  }

  /** One card by its exact id, sync (cached snapshot); null when it is not on the board. */
  cardNow(task: string): { card: BoardCard; entries: BoardEntry[] } | null {
    const snap = this.tw.peek();
    const links = this.links(snap);
    if (!this.universe(snap, links).has(task)) return null;
    const tw = snap.tasks.find((t) => t.uuid === task) ?? null;
    const { entries, entwurf } = this.entriesOf(task, links);
    return { card: this.card(task, tw, entries, entwurf), entries };
  }

  /** Every id a card can be found by (Taskwarrior tasks, protocol files, draft ids). Sync, cached reads. */
  knownIds(): Set<string> {
    const snap = this.tw.peek();
    return new Set([...snap.tasks.map((t) => t.uuid), ...this.store.tasks()]);
  }

  /** Every known problem uuid: Taskwarrior's list plus the protocol files (minus accepted drafts). */
  private universe(snap: TwSnapshot, links = this.links(snap)): Map<string, TwTask | null> {
    const all = new Map<string, TwTask | null>();
    const merged = new Set(links.values());
    // A milestone task (tag `meilenstein`) is shown on the project map, not as a card.
    for (const t of snap.tasks) if (!t.tags.includes('meilenstein')) all.set(t.uuid, t);
    for (const u of this.store.tasks()) if (!all.has(u) && !merged.has(u)) all.set(u, null);
    // A deleted card (`board loeschen`) is gone from lists, tree and counts; its lines stay on disk.
    for (const u of this.store.tasks()) if (all.has(u) && istGeloescht(this.store.read(u))) all.delete(u);
    return all;
  }

  /** A typed task id (full uuid or a unique prefix of 4+ hex) against the known problems. */
  /**
   * The task an agent writes to. A full uuid neither the board nor the cached list knows gets
   * one fresh Taskwarrior read; still unknown → 'none' (no card from a typo or a test id), an
   * unreachable Taskwarrior → 'unavailable'. Only without a configured Taskwarrior does a new
   * uuid open a protocol-only card (the board would be unusable there otherwise).
   */
  async resolveForWrite(typed: string): Promise<ResolveResult> {
    const r = this.resolve(typed, await this.tw.get());
    const key = typed.trim().toLowerCase();
    if ('task' in r || r.error !== 'none' || !UUID_RE.test(key)) return r;
    const fresh = await this.tw.refresh();
    const again = this.resolve(typed, fresh);
    if ('task' in again) return again;
    if (fresh.state === 'unconfigured') return { task: key };
    // Switched off: a card only comes from `board neu` (or the import), never from a typed uuid.
    if (fresh.state === 'aus') return again;
    if (fresh.state !== 'ok') return { error: 'unavailable' };
    return again;
  }

  resolve(typed: string, snap: TwSnapshot, options: { allowNew?: boolean } = {}): ResolveResult {
    const key = typed.trim().toLowerCase();
    if (!/^[0-9a-f-]{4,36}$/.test(key)) return { error: 'invalid' };
    const links = this.links(snap);
    const all = this.universe(snap, links);
    if (all.has(key)) return { task: key };
    // An accepted draft's id (or prefix) leads to its task.
    const hits = [
      ...new Set([
        ...[...all.keys()].filter((u) => u.startsWith(key)),
        ...[...links].filter(([, draft]) => draft.startsWith(key)).map(([task]) => task),
      ]),
    ];
    if (hits.length === 1) return { task: hits[0] };
    if (hits.length > 1) return { error: 'ambiguous', matches: hits.slice(0, 5) };
    if (options.allowNew && UUID_RE.test(key)) return { task: key };
    return { error: 'none' };
  }

  card(task: string, tw: TwTask | null, entries?: BoardEntry[], entwurf: string | null = null): BoardCard {
    const all = entries ?? this.store.read(task);
    // Annotations never change a card's flow, owner, title or rework state.
    const list = all.filter((e) => !NO_FLOW_STATION_SET.has(e.station));
    const joeOk = !!tw?.tags.includes('joe_ok');
    const flow = deriveFlow(list, { now: this.now() });
    const titel = [...list].reverse().find((e) => e.titel)?.titel;
    let owner: BoardOwner | null = null;
    // Taskwarrior's owner is matched by name; without one, the last agent author by its session id.
    const lastAuthor = lastAgent(list);
    // A draft nobody accepted yet belongs to whoever it is assigned to.
    const assignee = flow.plan && !flow.plan.angenommen ? flow.plan.an : null;
    // A board card's own `zustaendig` (board start, or the import's owner annotation) comes next.
    const zust = deriveKarte(all)?.zustaendig ?? null;
    const bySession = assignee ?? (zust?.session ? zust : null) ?? lastAuthor;
    const byName = tw?.owner ?? (zust && !zust.session ? zust.name : null);
    const ownerName = byName ?? bySession?.name;
    if (ownerName) {
      const s = byName
        ? matchOwner(byName, this.sessions())
        : (this.sessions().find((x) => x.id === bySession?.session) ?? null);
      const key = byName ? byName.trim().toLowerCase() : '';
      const traeger = key ? this.sessions().filter((x) => x.name.toLowerCase() === key).length : 0;
      owner = {
        name: ownerName,
        session: s ? { id: s.id, name: s.name, status: ownerStatusOf(s), ...(s.host ? { host: s.host } : {}) } : null,
        ...(traeger > 1 ? { mehrdeutig: traeger } : {}),
      };
    }
    // A progress line is no flow node (so no owner, no Melder), but it is activity: the card is not stuck while its lead keeps writing it.
    const lastActivity = maxIso(
      maxIso(flow.lastActivity, tw?.modified ? twDateToIso(tw.modified) : null),
      neuesterStand(all)?.ts ?? null
    );
    const helferNamen = helferVon(all);
    const openList = openDecisions(deriveDecisions(all));
    const openDecided = openList.length;
    const waitNode = flow.waitNodeId ? flow.nodes.find((n) => n.id === flow.waitNodeId) : undefined;
    const stand = waitNode?.pruefpunkte?.length ? pruefStand(waitNode.pruefpunkte) : null;
    const wartet: BoardCard['wartet'] = waitNode?.anfrage
      ? {
          art: 'abnahme',
          text: waitNode.anfrage.frage,
          ts: waitNode.ts ?? '',
          id: waitNode.id,
          ...(stand ? { pruef: { n: stand.n, ok: stand.ok, nachbessern: stand.nachbessern } } : {}),
        }
      : waitNode
        ? { art: 'abnahme', text: waitNode.title, ts: waitNode.ts ?? '', id: waitNode.id }
        : openList[0]
          ? { art: 'entscheidung', text: openList[0].frage, ts: openList[0].ts, id: openList[0].id }
          : null;
    let vorschau: BoardCard['vorschau'] = null;
    for (let i = all.length - 1; i >= 0 && !vorschau?.mime.startsWith('image/'); i--) {
      for (const ref of all[i].refs ?? []) {
        if (ref.art !== 'datei' || !ref.kopie) continue;
        if (ref.kopie.mime.startsWith('image/')) {
          vorschau = { kopie: ref.kopie.id, mime: ref.kopie.mime, station: all[i].station, ts: all[i].ts };
          break;
        }
        if (!vorschau && ref.kopie.mime.startsWith('video/'))
          vorschau = { kopie: ref.kopie.id, mime: ref.kopie.mime, station: all[i].station, ts: all[i].ts };
      }
    }
    // F4: the newest picture or video among the card's own entries (beleg, abnahme, anything with a board copy).
    let bildNeu: BoardCard['bildNeu'] = null;
    for (let i = all.length - 1; i >= 0 && !bildNeu; i--) {
      for (const ref of all[i].refs ?? []) {
        const mime = ref.art === 'datei' ? ref.kopie?.mime : undefined;
        if (ref.art === 'datei' && ref.kopie && mime && (mime.startsWith('image/') || mime.startsWith('video/'))) {
          bildNeu = { kopie: ref.kopie.id, mime, station: all[i].station, ts: all[i].ts };
          break;
        }
      }
    }
    const karte = deriveKarte(all);
    const category: Category =
      openDecided > 0 && flow.category !== 'plan' && flow.category !== 'ok'
        ? 'wait'
        : flow.category === 'run' || flow.category === 'stuck'
          ? lastActivity && this.now() - Date.parse(lastActivity) > STUCK_MS
            ? 'stuck'
            : 'run'
          : flow.category;
    const ps = this.projects();
    // Taskwarrior decides when it knows the task; a plan carries its own project.
    const fromTw = tw ? projectOfTw(ps, tw.project) : null;
    const planKey = flow.plan?.projekt && ps.list.some((p) => p.key === flow.plan!.projekt) ? flow.plan.projekt : null;
    // A move (`board projekt`) decides over both: the card's folder is where someone put it.
    const moved = [...all].reverse().find((e) => e.station === 'projekt')?.wechsel?.nach;
    const movedKey = moved && ps.list.some((p) => p.key === moved) ? moved : null;
    // A card the board owns lives where its folder is (Weg A); Taskwarrior does not know it.
    const folder = karte && !tw ? this.store.projektOf(task) : null;
    const folderKey = folder && ps.list.some((p) => p.key === folder) ? folder : null;
    const projekt =
      movedKey ?? folderKey ?? (fromTw && !fromTw.unklar ? fromTw.key : (planKey ?? fromTw?.key ?? ps.standard));
    const ampel = arbeitsAmpel({
      status: karte?.status ?? null,
      tags: [...(karte?.tags ?? []), ...(tw?.tags ?? [])],
      category,
      wartetAufJoe: !!wartet,
    });
    return {
      task,
      // A plan's title is Joe's; an agent's --titel never replaces it.
      title:
        tw?.description ??
        karte?.kopf.titel ??
        (flow.plan ? flow.nodes.find((n) => n.id === flow.plan!.nodeId)?.title : undefined) ??
        titel ??
        `Task ${task.slice(0, 8)}`,
      // The old single format: the department exactly as before projects.
      abt: ps.legacy
        ? (tw?.project?.replace(/^neon\./, '') ?? flow.plan?.abt ?? null)
        : ((fromTw && !fromTw.unklar ? fromTw.abt : null) ??
          karte?.kopf.abt ??
          flow.plan?.abt ??
          (fromTw?.abt || null)),
      projekt,
      // Unclear: Taskwarrior names no configured project and the plan none either, or the plan's
      // project was removed from board.json (it then shows in the standard project, marked).
      // The old single format marks nothing unclear (it looks exactly as before). A new-format board
      // with one project still marks foreign tasks: they must not reach its coordinator.
      projektUnklar:
        movedKey || folderKey
          ? false
          : moved === OHNE ||
            folder === OHNE ||
            (!ps.legacy && (fromTw && !fromTw.unklar ? false : !planKey && (!!fromTw?.unklar || !!flow.plan?.projekt))),
      twStatus: tw?.status ?? null,
      tags: tw?.tags ?? [],
      karte,
      twMissing: !tw,
      joeOk,
      owner,
      // A problem without a new entry (nor a Taskwarrior change) for 48 h is stuck, entries or not.
      // An open decision waits for Joe like an open approval (a draft stays a plan, an approved
      // card stays approved and shows the "Entscheidung" pill only).
      // The open decision comes FIRST (a card with one waits, whatever its age); only then run/stuck is decided anew with the
      // merged activity (a progress line counts), since deriveFlow knows only the flow's own time.
      category: category,
      dots: flow.dots,
      lastActivity,
      entries: list.length,
      reworkOpen: list.length > 0 && list[list.length - 1].station === 'nachbessern',
      plan: flow.plan,
      entwurf: entwurf ?? (flow.plan ? task : null),
      neuSeitAbnahme: flow.neuSeitAbnahme,
      offeneAnmerkungen: openComments(deriveComments(all)).length,
      titelJoe: joeTitle(all),
      entscheidungenOffen: openDecided,
      meilensteinEintrag: latestMilestoneEntry(all),
      depends: tw?.depends ?? [],
      vorschau,
      bildNeu,
      wartet,
      letzterEintragVon: letzterEintragVon(all),
      helfer: helferNamen,
      helferSessions: helferNamen.flatMap((n) => matchRolle(n, this.sessions())?.id ?? []),
      ampel,
      ruhend: ruhtKarte(ampel, category, lastActivity, this.now()),
      slot: slotAnzeige(foldSlots(all), this.now()),
      standAnzeige: standAnzeige({
        entries: all,
        status: karte?.status ?? null,
        tags: [...(karte?.tags ?? []), ...(tw?.tags ?? [])],
        category,
        now: this.now(),
      }),
    };
  }

  /** Every card (finished imported ones included), with the snapshot it was built from. */
  private async allCards(): Promise<{ snap: TwSnapshot; cards: BoardCard[] }> {
    // D (W2): every point page and every level profile builds all cards; a short cache with one shared build keeps that cheap.
    // Off (0) unless the wiring turns it on: a test that writes to the store and asks again must see its write.
    if (this.kartenCacheMs <= 0) return this.bauKarten();
    const jetzt = Date.now();
    if (this.kartenCache && jetzt - this.kartenCache.at < this.kartenCacheMs) return this.kartenCache.bau;
    const bau = this.bauKarten();
    const eintrag = { at: jetzt, bau };
    this.kartenCache = eintrag;
    // A failed build is not kept, and a build started before a `forget()` does not come back as the cache.
    bau.catch(() => {
      if (this.kartenCache === eintrag) this.kartenCache = null;
    });
    return bau;
  }

  /** How long (ms) the built cards are reused; 0 = never (the default). The wiring sets a few seconds. */
  kartenCacheMs = 0;
  private kartenCache: { at: number; bau: Promise<{ snap: TwSnapshot; cards: BoardCard[] }> } | null = null;
  /** How often the cards were really built (tests). */
  kartenBauten = 0;

  /** Drops the cached cards: called on every `board:updated`. */
  forget(): void {
    this.kartenCache = null;
  }

  private async bauKarten(): Promise<{ snap: TwSnapshot; cards: BoardCard[] }> {
    this.kartenBauten++;
    const snap = await this.tw.get();
    const cards: BoardCard[] = [];
    const links = this.links(snap);
    for (const [task, tw] of this.universe(snap, links)) {
      const { entries, entwurf } = this.entriesOf(task, links);
      cards.push(this.card(task, tw, entries, entwurf));
    }
    return { snap, cards };
  }

  async list(): Promise<BoardList> {
    const { snap, cards: all } = await this.allCards();
    const cards: BoardCard[] = [];
    const erledigtTw: Record<string, number> = {};
    // Finished imported Taskwarrior cards are history: counted per project, loaded when opened.
    for (const c of all) {
      if (istErledigtTw(c)) erledigtTw[c.projekt] = (erledigtTw[c.projekt] ?? 0) + 1;
      // The list carries the one line of the progress (`zeile`), the card's own view loads all the fields.
      else cards.push({ ...c, standAnzeige: { ...c.standAnzeige, stand: null, notiz: null } });
    }
    cards.sort(
      (a, b) =>
        CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
        (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '')
    );
    return {
      tw: twSummary(snap),
      cards,
      projekte: this.projectViews(),
      standard: this.projects().standard,
      erledigtTw,
    };
  }

  /**
   * S2c: the timeline "Heute" over the SAME card set `list()` shows (finished imported cards are history, not in it). No pre-filter by
   * `lastActivity`: decisions and their answers are annotations and do not count as activity, so every card's entries are read.
   */
  async heute(): Promise<{ von: string; eintraege: HeuteEintrag[] }> {
    const { cards: all } = await this.allCards();
    const jetzt = this.now();
    const ab = tagesanfang(jetzt);
    const karten = all
      .filter((c) => !istErledigtTw(c))
      .map((c) => ({ task: c.task, titel: c.titelJoe?.text ?? c.title, entries: this.store.read(c.task) }));
    return { von: new Date(ab).toISOString(), eintraege: heuteEintraege(karten, jetzt) };
  }

  /** K4: the rows of the "Verlauf" of one project, kept with a fingerprint; ONE entry per project, replaced on the next read. */
  private readonly verlaufMerk = new Map<
    string,
    { fp: string; zeilen: VerlaufZeile[]; ereignisse: VerlaufEreignis[] }
  >();
  /** How often the rows were really built (tests). */
  verlaufBauten = 0;

  /**
   * "Verlauf" of "Für dich": every decision, approval and verdict of a project's cards, newest first (board-fuerdich-verlauf.ts), the cards
   * Joe deleted included. Read only. The result is kept per project under a fingerprint over the card files (size and mtime), the title and
   * the department of every card: a new entry, a rename or a move shows on the next read, and nothing grows with the filters asked.
   */
  async verlaufVon(projekt: string): Promise<VerlaufZeile[]> {
    return (await this.verlaufVonProjekte([projekt])).get(projekt) ?? [];
  }

  /** The same for several projects of ONE request: the cards and the deleted cards are read once, not once per project (K5). */
  async verlaufVonProjekte(projekte: readonly string[]): Promise<Map<string, VerlaufZeile[]>> {
    const e = await this.verlaufErgebnis(projekte);
    return new Map([...e].map(([p, v]) => [p, v.zeilen]));
  }

  /**
   * Every Joe event of the given projects, oldest first (the export form and `board ereignis`): the SAME remembered result as the rows of the
   * page (one entry per project under one fingerprint), so neither a search by id nor an export reads the protocols again per call.
   */
  async ereignisseVonProjekte(projekte: readonly string[]): Promise<VerlaufEreignis[]> {
    const e = await this.verlaufErgebnis(projekte);
    const alle = [...e.values()].flatMap((v) => v.ereignisse);
    return projekte.length > 1 ? alle.sort(vergleicheEreignisse) : alle;
  }

  private async verlaufErgebnis(
    projekte: readonly string[]
  ): Promise<Map<string, { zeilen: VerlaufZeile[]; ereignisse: VerlaufEreignis[] }>> {
    const { cards: all } = await this.allCards();
    const bekannt = new Set<string>();
    const proProjekt = new Map<string, Omit<VerlaufKarte, 'entries'>[]>(projekte.map((p) => [p, []]));
    for (const c of all) {
      bekannt.add(c.task);
      proProjekt
        .get(c.projekt)
        ?.push({ task: c.task, projekt: c.projekt, titel: c.titelJoe?.text ?? c.title, abt: c.abt ?? null });
    }
    // A deleted card is gone from the lists, its lines are not: the Verlauf shows them, marked (Joe: "alle").
    for (const t of this.store.tasks()) {
      if (bekannt.has(t)) continue;
      const entries = this.store.read(t);
      if (!istGeloescht(entries)) continue;
      const c = this.card(t, null, entries);
      proProjekt
        .get(c.projekt)
        ?.push({ task: t, projekt: c.projekt, titel: c.titelJoe?.text ?? c.title, abt: c.abt ?? null });
    }
    const out = new Map<string, { zeilen: VerlaufZeile[]; ereignisse: VerlaufEreignis[] }>();
    for (const [projekt, karten] of proProjekt) out.set(projekt, this.verlaufProjekt(projekt, karten));
    return out;
  }

  private verlaufProjekt(
    projekt: string,
    karten: Omit<VerlaufKarte, 'entries'>[]
  ): { zeilen: VerlaufZeile[]; ereignisse: VerlaufEreignis[] } {
    karten.sort((a, b) => (a.task < b.task ? -1 : 1));
    const h = createHash('sha256');
    for (const k of karten) h.update(`${k.task}\0${this.store.dateiStand(k.task)}\0${k.titel}\0${k.abt ?? ''}\n`);
    const fp = h.digest('hex');
    const hit = this.verlaufMerk.get(projekt);
    if (hit?.fp === fp) return hit;
    this.verlaufBauten++;
    const mitProtokoll = karten.map((k) => ({ ...k, entries: this.store.read(k.task) }));
    const zeilen = mitProtokoll.flatMap((k) => verlaufZeilen(k)).sort(vergleicheVerlauf);
    const ereignisse = mitProtokoll.flatMap((k) => verlaufEreignisse(k)).sort(vergleicheEreignisse);
    const neu = { fp, zeilen, ereignisse };
    this.verlaufMerk.set(projekt, neu);
    return neu;
  }

  /** The finished imported Taskwarrior cards of one project, newest first (the collapsed list opened). */
  async erledigtTw(projekt: string, limit = 50, offset = 0): Promise<{ gesamt: number; zeilen: ErledigtTwZeile[] }> {
    const { cards } = await this.allCards();
    const rows = cards
      .filter((c) => c.projekt === projekt && istErledigtTw(c))
      .map((c) => ({
        task: c.task,
        title: c.titelJoe?.text ?? c.title,
        abt: c.abt,
        fertig: c.karte?.fertigTs ?? null,
      }))
      .sort((a, b) => (b.fertig ?? '').localeCompare(a.fertig ?? '') || a.task.localeCompare(b.task));
    return { gesamt: rows.length, zeilen: rows.slice(offset, offset + limit) };
  }

  /** The project map (Zielkarte) of one project; null for an unknown project. */
  async projectMap(key: string, tage = 14): Promise<ProjectMap | null> {
    const projekt = this.projects().list.find((p) => p.key === key);
    if (!projekt) return null;
    const { cards } = await this.allCards();
    const own = cards.filter((c) => c.projekt === key);
    const [ms, done] = await Promise.all([this.tw.meilensteine(), this.tw.erledigt(tage)]);
    // The board's own finished cards: Joe approved them, or their status line says fertig (in the window).
    const since = this.now() - Math.min(Math.max(Math.round(tage) || 14, 1), 30) * 86_400_000;
    const fertigTs = (c: BoardCard) => c.karte?.fertigTs ?? null;
    // The wrapper answers for every project: keep this project's tasks (same rule as the cards).
    const ps = this.projects();
    const mine = (t: TwTask) => projectOfTw(ps, t.project).key === key;
    const map = deriveProjectMap({
      projekt,
      // Approved cards are finished: they count under Erledigtes, not as open work on the map.
      karten: own
        .filter((c) => !istErledigt(c))
        .map((c) => ({
          task: c.task,
          title: c.titelJoe?.text ?? c.title,
          category: c.category,
          abt: c.abt,
          meilensteinEintrag: c.meilensteinEintrag,
          depends: c.depends,
        })),
      twMeilensteine: ms.state === 'ok' ? ms.tasks.filter(mine) : null,
      twErledigt: done.state === 'ok' ? { ...done, tasks: done.tasks.filter(mine) } : done,
      boardErledigt: own
        .filter((c) => {
          if (c.category === 'ok' && c.karte?.status !== 'fertig') return true;
          const ts = fertigTs(c);
          return !!ts && Date.parse(ts) >= since;
        })
        .map((c) => ({ task: c.task, title: c.titelJoe?.text ?? c.title, ts: fertigTs(c) ?? c.lastActivity })),
      fertigKarten: own
        .filter((c) => istErledigt(c))
        .map((c) => ({ task: c.task, meilenstein: c.meilensteinEintrag?.key ?? null })),
    });
    const mit = new Set(this.msInfo?.keys(key) ?? []);
    for (const m of allMilestones(map)) m.steckbrief = mit.has(m.key) && !!this.msInfo?.read(key, m.key).length;
    return map;
  }

  /** What the project tree needs besides the points and relations: the map and every card of the project. */
  async baumQuelle(
    key: string
  ): Promise<{ projekt: BoardProject; map: ProjectMap; karten: BaumKarte[]; cards: BoardCard[] } | null> {
    const projekt = this.projects().list.find((p) => p.key === key);
    if (!projekt) return null;
    const map = await this.projectMap(key);
    if (!map) return null;
    const { cards } = await this.allCards();
    const eigene = cards.filter((c) => c.projekt === key);
    const karten: BaumKarte[] = eigene.map((c) => ({
      task: c.task,
      title: c.titelJoe?.text ?? c.title,
      category: c.category,
      abt: c.abt,
      erledigt: istErledigt(c),
      erledigtTw: istErledigtTw(c),
      meilenstein: map.zuordnung[c.task]?.meilenstein ?? c.meilensteinEintrag?.key ?? null,
      ...(c.wartet ? { wartet: true } : {}),
    }));
    // The project's cards themselves too (F2 "Arbeit jetzt" reads their light and progress line without a second pass).
    return { projekt, map, karten, cards: eigene };
  }

  /** The project's points (punkte.jsonl), set by the routes: milestones made with `board punkt` have no board.json entry. */
  punkte: PunktStore | null = null;

  /** A milestone only punkte.jsonl knows, shaped like a map milestone (its cards: those whose entry names it). */
  private async punktMeilenstein(projekt: string, key: string): Promise<MapMeilenstein | null> {
    const p = this.projects().list.find((x) => x.key === projekt);
    if (!p || !this.punkte) return null;
    const alle = this.punkte.punkte(projekt, startPunkte(p));
    // A milestone, a sub-point that is a topic (v4), or a sub-point under a milestone with an area (F1): all carry a profile.
    const punkt = alle.find((x) => x.key === key && traegtProfil(x, alle));
    if (!punkt) return null;
    const { cards } = await this.allCards();
    return {
      key,
      bereich: bereichVonPunkt(key, alle),
      name: punkt.name,
      status: 'offen',
      herkunft: 'board',
      vorlaeufig: true,
      wartetAuf: null,
      tw: null,
      karten: cards.filter((c) => c.projekt === projekt && c.meilensteinEintrag?.key === key).map((c) => c.task),
      unbekannt: 0,
      kartenFertig: 0,
      teile: [],
      konzept: null,
      steckbrief: false,
      quelle: punkt.quelle,
      abgeleitet: false,
    };
  }

  /**
   * A milestone of a project's map with its area's profile fields; null when the project or the
   * milestone is unknown (a profile is only written for a milestone the map shows).
   */
  async meilensteinOf(
    projekt: string,
    key: string
  ): Promise<{ map: ProjectMap; ms: MapMeilenstein; felder: readonly MsFeldDef[] } | null> {
    const map = await this.projectMap(projekt);
    if (!map) return null;
    const ms = allMilestones(map).find((m) => m.key === key) ?? (await this.punktMeilenstein(projekt, key));
    if (!ms) return null;
    const bereich = map.bereiche.find((b) => b.key === ms.bereich);
    return { map, ms, felder: felderFuer(key, bereich?.steckbriefFelder) };
  }

  /** A milestone's profile: its entries, the parts its cards show, the cards that belong here. */
  async steckbrief(projekt: string, key: string): Promise<Steckbrief | null> {
    const found = await this.meilensteinOf(projekt, key);
    if (!found) return null;
    const { ms, felder } = found;
    const { cards } = await this.allCards();
    const own = cards.filter((c) => c.projekt === projekt);
    const titleOf = (task: string) => {
      const c = own.find((x) => x.task === task);
      return c ? (c.titelJoe?.text ?? c.title) : task.slice(0, 8);
    };
    // Parts: per listed name the newest tile any card of the project shows (request or decision).
    const kartenTeile: MsKartenTeil[] = [];
    if (ms.teile.length) {
      const found = new Map<string, MsKartenTeil>();
      for (const c of own) {
        for (const e of this.entriesFor(c.task)) {
          const teile = e.anfrage?.teile ?? e.entscheidung?.teile ?? [];
          for (const t of teile) {
            if (!ms.teile.includes(t.name)) continue;
            const prev = found.get(t.name);
            if (prev && prev.ts >= e.ts) continue;
            const ref = t.bild ? e.refs.find((r) => r.art === 'datei' && r.kopie?.id === t.bild) : undefined;
            const mime = ref && ref.art === 'datei' ? (ref.kopie?.mime ?? null) : null;
            const tile: MsKartenTeil = {
              name: t.name,
              zustand: t.zustand,
              ...(t.text ? { text: t.text } : {}),
              ...(mime && t.bild ? { bild: t.bild } : {}),
              task: c.task,
              title: titleOf(c.task),
              ts: e.ts,
              mime,
            };
            found.set(t.name, tile);
          }
        }
      }
      for (const n of ms.teile) {
        const t = found.get(n);
        if (t) kartenTeile.push(t);
      }
    }
    const karten: Steckbrief['karten'] = [];
    const cat = (task: string) => own.find((x) => x.task === task)?.category ?? 'ok';
    for (const task of ms.karten) karten.push({ task, title: titleOf(task), category: cat(task), warum: 'zugeordnet' });
    for (const t of kartenTeile)
      if (!karten.some((k) => k.task === t.task))
        karten.push({ task: t.task, title: t.title, category: cat(t.task), warum: 'teil' });
    return deriveSteckbrief(
      {
        projekt,
        key,
        name: ms.name,
        bereich: ms.bereich,
        status: ms.status,
        konzept: ms.konzept,
        kartenTeile,
        karten,
      },
      this.msInfo?.read(projekt, key) ?? [],
      felder
    );
  }

  async detail(typed: string): Promise<BoardDetail | ResolveResult> {
    const snap = await this.tw.get();
    const r = this.resolve(typed, snap);
    if (!('task' in r)) return r;
    const tw = snap.tasks.find((t) => t.uuid === r.task) ?? null;
    const { entries, entwurf } = this.entriesOf(r.task, this.links(snap));
    const card = this.card(r.task, tw, entries, entwurf);
    const flow = deriveFlow(entries, { now: this.now() });
    // The page's pictures carry `standFehlt` per copy (worked out here, never stored): a request's by its own commit / reason, a decision's alone.
    // `deriveFlow` builds fresh node objects on every call (board-flow.ts: `refs: e.refs` in a new literal), and `mitStandFehlt` returns copies of the
    // refs: replacing `n.refs` here never touches a stored entry (K19).
    for (const n of flow.nodes) if (n.anfrage && n.refs) n.refs = mitStandFehlt(n.refs, n.anfrage);
    return {
      card,
      flow,
      kommentare: deriveComments(entries),
      entscheidungen: deriveDecisions(entries).map((d) => ({
        ...d,
        refs: mitStandFehlt(d.refs) ?? d.refs,
        ...(d.antwort ? { gehandelt: gehandeltNach(entries, d.antwort.ts) } : {}),
      })),
      slots: slotsDesTages(foldSlots(entries), this.now()),
    };
  }
}

export function twSummary(snap: TwSnapshot): BoardList['tw'] {
  const out: BoardList['tw'] = { state: snap.state, fetchedAt: snap.fetchedAt };
  if (snap.error) out.error = snap.error;
  return out;
}

/** S1 (K5): who wrote the newest entry of a card. A click, a server line, a quiet note and the import's lines do not count. */
export function letzterEintragVon(entries: readonly BoardEntry[]): { session: string; ts: string } | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    // A slot line is planning, written by the QA lead or the coordination: no one's work on the card (S2, K3).
    if (!e.autor || e.autor.session === IMPORT_SESSION || e.leise || e.klick || e.station === SLOT_STATION) continue;
    return { session: e.autor.session, ts: e.ts };
  }
  return null;
}

function lastAgent(entries: readonly BoardEntry[]): { name: string; session: string } | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const a = entries[i].autor;
    // The import wrote those lines; it is nobody's owner. Neither is a session that wrote on a card that is not its own (D5').
    if (a && a.session !== IMPORT_SESSION && !entries[i].fremd) return a;
  }
  return undefined;
}

/** Taskwarrior's compact date (20261129T101203Z) → ISO; ISO passes through. */
export function twDateToIso(d: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(d);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
  return Number.isNaN(Date.parse(d)) ? null : new Date(d).toISOString();
}

function maxIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
}

/** The newest Joe title of a card (the newest entry wins, whoever wrote it). */
function joeTitle(entries: BoardEntry[]): BoardCard['titelJoe'] {
  const e = [...entries].reverse().find((x) => x.station === 'joetitel');
  return e ? { text: e.text, autor: e.autor?.name ?? 'Board', ts: e.ts } : null;
}

function allMilestones(map: ProjectMap): MapMeilenstein[] {
  return [...map.bereiche.flatMap((b) => b.meilensteine), ...map.ohneBereich.meilensteine];
}
