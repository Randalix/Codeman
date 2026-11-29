/**
 * @fileoverview Problem board service (downstream, Randalix fork): joins Taskwarrior's problem
 * tasks (tw-source.ts), the protocol files (board-store.ts) and Codeman's sessions (the owner's
 * live status and a link to its terminal) into cards and flows (board-flow.ts).
 *
 * A problem is a Taskwarrior task with tag `problem`, or, while Taskwarrior cannot be read
 * (no key yet, wrapper down), any task uuid that has a protocol file. Nothing here writes to
 * Taskwarrior.
 */

import type { BoardEntry, BoardStore } from './board-store.js';
import { UUID_RE } from './board-store.js';
import { deriveFlow, STUCK_MS, type Category, type Flow } from './board-flow.js';
import type { TwSnapshot, TwSource, TwTask } from './tw-source.js';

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
}

export interface BoardCard {
  task: string;
  title: string;
  abt: string | null;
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
}

export interface BoardList {
  tw: { state: TwSnapshot['state']; fetchedAt: number | null; error?: string };
  cards: BoardCard[];
}

export interface BoardDetail {
  card: BoardCard;
  flow: Flow;
}

export type ResolveResult = { task: string } | { error: 'none' | 'ambiguous' | 'invalid'; matches?: string[] };

const CATEGORY_ORDER: Record<Category, number> = { wait: 0, stuck: 1, run: 2, ok: 3 };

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

export class BoardService {
  constructor(
    private readonly store: BoardStore,
    private readonly tw: TwSource,
    private readonly sessions: () => BoardSessionView[],
    private readonly now: () => number = Date.now
  ) {}

  /** Taskwarrior snapshot: a (cached, shared) read. */
  async snapshot(): Promise<TwSnapshot> {
    return this.tw.get();
  }

  /** Every known problem uuid: Taskwarrior's list plus the protocol files. */
  private universe(snap: TwSnapshot): Map<string, TwTask | null> {
    const all = new Map<string, TwTask | null>();
    for (const t of snap.tasks) all.set(t.uuid, t);
    for (const u of this.store.tasks()) if (!all.has(u)) all.set(u, null);
    return all;
  }

  /** A typed task id (full uuid or a unique prefix of 4+ hex) against the known problems. */
  resolve(typed: string, snap: TwSnapshot, options: { allowNew?: boolean } = {}): ResolveResult {
    const key = typed.trim().toLowerCase();
    if (!/^[0-9a-f-]{4,36}$/.test(key)) return { error: 'invalid' };
    const all = this.universe(snap);
    if (all.has(key)) return { task: key };
    const hits = [...all.keys()].filter((u) => u.startsWith(key));
    if (hits.length === 1) return { task: hits[0] };
    if (hits.length > 1) return { error: 'ambiguous', matches: hits.slice(0, 5) };
    if (options.allowNew && UUID_RE.test(key)) return { task: key };
    return { error: 'none' };
  }

  card(task: string, tw: TwTask | null, entries?: BoardEntry[]): BoardCard {
    const list = entries ?? this.store.read(task);
    const joeOk = !!tw?.tags.includes('joe_ok');
    const flow = deriveFlow(list, { now: this.now() });
    const titel = [...list].reverse().find((e) => e.titel)?.titel;
    let owner: BoardOwner | null = null;
    // Taskwarrior's owner is matched by name; without one, the last agent author by its session id.
    const lastAuthor = lastAgent(list);
    const ownerName = tw?.owner ?? lastAuthor?.name;
    if (ownerName) {
      const s = tw?.owner
        ? matchOwner(tw.owner, this.sessions())
        : (this.sessions().find((x) => x.id === lastAuthor?.session) ?? null);
      owner = {
        name: ownerName,
        session: s ? { id: s.id, name: s.name, status: ownerStatusOf(s), ...(s.host ? { host: s.host } : {}) } : null,
      };
    }
    const lastActivity = maxIso(flow.lastActivity, tw?.modified ? twDateToIso(tw.modified) : null);
    return {
      task,
      title: tw?.description ?? titel ?? `Problem ${task.slice(0, 8)}`,
      abt: tw?.project?.replace(/^neon\./, '') ?? null,
      twStatus: tw?.status ?? null,
      tags: tw?.tags ?? [],
      twMissing: !tw,
      joeOk,
      owner,
      // A problem without a new entry (nor a Taskwarrior change) for 48 h is stuck, entries or not.
      category:
        flow.category === 'run' && lastActivity && this.now() - Date.parse(lastActivity) > STUCK_MS
          ? 'stuck'
          : flow.category,
      dots: flow.dots,
      lastActivity,
      entries: list.length,
      reworkOpen: list.length > 0 && list[list.length - 1].station === 'nachbessern',
    };
  }

  async list(): Promise<BoardList> {
    const snap = await this.tw.get();
    const cards: BoardCard[] = [];
    for (const [task, tw] of this.universe(snap)) {
      // While Taskwarrior is readable, a task outside its problem list shows only if it has a protocol.
      cards.push(this.card(task, tw));
    }
    cards.sort(
      (a, b) =>
        CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category] ||
        (b.lastActivity ?? '').localeCompare(a.lastActivity ?? '')
    );
    return { tw: twSummary(snap), cards };
  }

  async detail(typed: string): Promise<BoardDetail | ResolveResult> {
    const snap = await this.tw.get();
    const r = this.resolve(typed, snap);
    if (!('task' in r)) return r;
    const tw = snap.tasks.find((t) => t.uuid === r.task) ?? null;
    const entries = this.store.read(r.task);
    const card = this.card(r.task, tw, entries);
    return { card, flow: deriveFlow(entries, { now: this.now() }) };
  }
}

export function twSummary(snap: TwSnapshot): BoardList['tw'] {
  const out: BoardList['tw'] = { state: snap.state, fetchedAt: snap.fetchedAt };
  if (snap.error) out.error = snap.error;
  return out;
}

function lastAgent(entries: readonly BoardEntry[]): { name: string; session: string } | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const a = entries[i].autor;
    if (a) return a;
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
