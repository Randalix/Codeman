/**
 * @fileoverview Delivers Plan Board annotations to the right agent, cheaply (downstream fork).
 *
 * Routing (one recipient per comment, never a cc):
 *   task → its owner; an assigned, not yet accepted plan → the assignee; an unassigned plan →
 *   nobody (the comment stays on the card). An owner that sleeps or is offline still gets it in
 *   ITS mailbox (no wake-up nudge). Only an owner without any session (deleted / unknown) → the
 *   coordinator. The author's own comment → no post.
 *
 * Token budget per recipient:
 *   - one line per post: a single comment as `[Board] <id8> <node>: <text≤200> | antworten: …`,
 *     several as `[Board] N Anmerkungen an M Karten offen: codeman agent board anmerkungen`;
 *   - an awake recipient's comments within DEBOUNCE_MS are bundled into one post;
 *   - while the recipient's last board post is still pending in its mailbox (not acked), no new
 *     post goes out: new comments wait on the card and come with the next line;
 *   - a post that expired unread (inbox TTL) is re-sent once, never again.
 *
 * Everything is derived from the protocol on each tick (`zugestellt`/`gesehen` entries carry the
 * state), so a restart loses nothing but a pending debounce. Reads Taskwarrior only from cache.
 */

import { deriveFlow } from './board-flow.js';
import { cardProjekt } from './board-projects.js';
import type { BoardCard, BoardService } from './board-service.js';
import type { BoardSessionView } from './board-service.js';
import { MAX_KIDS, type BoardStore } from './board-store.js';
import { deriveComments, herkunft, oneLine, wer, type BoardKommentar } from './board-comments.js';

export const DEBOUNCE_MS = 2 * 60_000;
export const TICK_MS = 30_000;

export interface MailerDeps {
  store: BoardStore;
  service: BoardService;
  /** The coordinator of a project (never another project's). */
  koordinator?: (projekt?: string | null) => BoardSessionView | null;
  /** Pending (unacked) messages of a mailbox: id and whether the receiver has read them. */
  peek: (session: string) => { id: string; seen: boolean }[];
  /** Post one line; returns the message id, or null when the mailbox refused it. */
  send: (session: string, text: string, opts: { nudge: boolean }) => string | null;
  /** Inbox message lifetime (an unread post older than this has expired). */
  ttlMs: number;
  now?: () => number;
  debounceMs?: number;
}

export interface Recipient {
  id: string;
  name: string;
  /** Wake it with a nudge: only when it is awake (not sleeping, not offline). */
  nudge: boolean;
  /** Why the coordinator gets it instead of the owner (shown on the card). */
  via?: string;
}

/** Who gets a comment, or null (with the reason) when nobody does. */
export function recipientOf(
  card: BoardCard,
  k: Pick<BoardKommentar, 'autor'>,
  koordinator: BoardSessionView | null
): Recipient | { none: string } {
  const draftOpen = !!card.plan && !card.plan.angenommen;
  if (draftOpen && !card.plan?.an) return { none: 'noch niemandem zugewiesen' };
  const owner = card.owner;
  let r: Recipient | null = null;
  if (owner?.session) {
    const s = owner.session;
    r = { id: s.id, name: s.name, nudge: s.status !== 'sleep' && s.status !== 'gone' };
  } else if (koordinator) {
    r = {
      id: koordinator.id,
      name: koordinator.name,
      nudge: !koordinator.suspended,
      via: owner ? `${owner.name} hat keine Session` : 'kein Owner',
    };
  }
  if (!r) return { none: owner ? `${owner.name} hat keine Session, kein Koordinator eingetragen` : 'kein Owner' };
  if (k.autor && k.autor.session === r.id) return { none: 'eigene Anmerkung' };
  return r;
}

/** "Fix 2" for the node a comment is about (station + its number on the card). */
export function nodeLabel(entries: Parameters<typeof deriveFlow>[0], ref: string | null): string | null {
  if (!ref) return null;
  const nodes = deriveFlow(entries).nodes;
  const n = nodes.find((x) => x.id === ref);
  if (!n) return null;
  const nr = nodes.filter((x) => x.station === n.station && !x.empty).findIndex((x) => x.id === ref) + 1;
  return `${n.station.charAt(0).toUpperCase()}${n.station.slice(1)}${nr > 1 || n.station !== 'plan' ? ` ${nr}` : ''}`;
}

interface Item {
  card: BoardCard;
  entries: Parameters<typeof deriveFlow>[0];
  k: BoardKommentar;
  /** Part of a re-send after a lost post. */
  erneut?: boolean;
}

interface LastPost {
  post: string;
  ts: number;
  erneut: boolean;
  /** Comments of that post (on every card), still open. */
  open: Item[];
  /** Comments of that post that have no `gesehen` record yet. */
  unseen: Item[];
}

export interface TickResult {
  sent: { to: string; text: string; kids: string[]; erneut: boolean }[];
  held: string[];
  seen: string[];
}

export class CommentMailer {
  private readonly now: () => number;
  private readonly debounceMs: number;
  /** Posts the receiver acknowledged (from the inbox's ack hook; lost on restart, which is safe). */
  private readonly acked = new Set<string>();
  /** Comments already sent whose `zugestellt` record could not be written: never sent twice. */
  private readonly sentUnrecorded = new Map<string, { to: string; post: string; ts: number }>();
  /** The last post this process sent per recipient: breaks a same-millisecond tie in the protocol. */
  private readonly lastSent = new Map<string, string>();

  constructor(private readonly deps: MailerDeps) {
    this.now = deps.now ?? Date.now;
    this.debounceMs = deps.debounceMs ?? DEBOUNCE_MS;
  }

  /** The inbox reports acknowledged message ids here. */
  noteAcked(ids: readonly string[]): void {
    for (const id of ids) this.acked.add(id);
    // Bounded: older entries only matter until the next tick saw them.
    if (this.acked.size > 5000) for (const id of [...this.acked].slice(0, 2500)) this.acked.delete(id);
  }

  /** One pass: record what was seen, then send what is due. `flush` skips the debounce (shutdown). */
  tick(options: { flush?: boolean } = {}): TickResult {
    const now = this.now();
    const result: TickResult = { sent: [], held: [], seen: [] };
    // Owners come from Taskwarrior: until it was read once (fresh start), nothing is routed.
    if (!this.deps.service.twKnown()) return result;
    const kOf = (card: BoardCard) => this.deps.koordinator?.(cardProjekt(card)) ?? null;
    const due = new Map<string, { r: Recipient; items: Item[] }>();
    // Every delivery, grouped by its post (message id): one post may cover several cards.
    const posts = new Map<string, { to: string; ts: number; erneut: boolean; open: Item[]; unseen: Item[] }>();

    for (const { card, entries } of this.deps.service.cardsNow()) {
      const comments = deriveComments(entries);
      const seenIds = new Set(entries.filter((e) => e.station === 'gesehen').flatMap((e) => e.kids ?? []));
      for (const c of comments) {
        // Imported Taskwarrior notes are history, not questions: nobody gets mail for them.
        if (c.notiz) continue;
        const item: Item = { card, entries, k: c };
        // A send whose record failed is newer than anything on disk: it wins.
        const z =
          this.unrecorded(c.id) ??
          (c.zugestellt
            ? {
                to: c.zugestellt.an.session,
                post: c.zugestellt.post,
                ts: Date.parse(c.zugestellt.ts),
                erneut: c.zugestellt.erneut,
              }
            : null);
        if (z) {
          if (!z.post) continue;
          const p = posts.get(z.post) ?? {
            to: z.to,
            ts: z.ts,
            erneut: z.erneut,
            open: [] as Item[],
            unseen: [] as Item[],
          };
          p.ts = Math.max(p.ts, z.ts);
          if (c.status !== 'erledigt') p.open.push(item);
          // Each comment carries its own delivery's erneut flag: a re-send happens once per comment.
          if (!seenIds.has(c.id) && c.status === 'offen') p.unseen.push({ ...item, erneut: z.erneut });
          posts.set(z.post, p);
          continue;
        }
        // Only open comments are due: one the recipient already answered (seen) needs no post.
        if (c.status !== 'offen') continue;
        const r = recipientOf(card, c, kOf(card));
        if ('none' in r) continue;
        const slot = due.get(r.id) ?? { r, items: [] };
        slot.items.push(item);
        due.set(r.id, slot);
      }
    }
    // Each recipient's newest post decides whether it may get another one.
    const last = new Map<string, LastPost>();
    for (const [post, p] of posts) {
      const prev = last.get(p.to);
      const newer = !prev || p.ts > prev.ts || (p.ts === prev.ts && this.lastSent.get(p.to) === post);
      if (newer) last.set(p.to, { post, ts: p.ts, erneut: p.erneut, open: p.open, unseen: p.unseen });
    }

    // A: what became of every post that still has unseen comments (not only the newest: an older
    // lost post must not lose its re-send when the recipient got another post since).
    //   pending: still in the mailbox (seen or not); the newest one holds further posts;
    //   done:    acknowledged (ack hook) or every comment of it already seen;
    //   lost:    gone without a confirmed ack (expired unread, restart without inbox persistence,
    //            session deleted) → its unseen comments are routed afresh and re-sent, once each.
    const inbox = new Map<string, { id: string; seen: boolean }[]>();
    const peek = (to: string) => {
      let q = inbox.get(to);
      if (!q) inbox.set(to, (q = this.deps.peek(to)));
      return q;
    };
    const stateOf = (post: string, to: string, unseen: Item[]): { st: 'pending' | 'done' | 'lost'; seen: boolean } => {
      const msg = peek(to).find((m) => m.id === post);
      if (msg) return { st: 'pending', seen: msg.seen };
      if (this.acked.has(post)) return { st: 'done', seen: true };
      return { st: unseen.length ? 'lost' : 'done', seen: false };
    };
    const state = new Map<string, 'pending' | 'done' | 'lost'>();
    for (const [to, lp] of last) state.set(to, stateOf(lp.post, to, lp.unseen).st);
    for (const [post, p] of posts) {
      if (!p.unseen.length) continue;
      const { st, seen } = stateOf(post, p.to, p.unseen);
      if (seen) {
        this.record(p.unseen, 'gesehen', {});
        result.seen.push(...p.unseen.map((i) => i.k.id));
        continue;
      }
      if (st !== 'lost') continue;
      // B0: routed again (the owner may have changed), once; a second loss leaves them on the cards.
      for (const item of p.unseen) {
        if (item.erneut) continue;
        const r = recipientOf(item.card, item.k, kOf(item.card));
        if ('none' in r) continue;
        const slot = due.get(r.id) ?? { r, items: [] };
        slot.items.push({ ...item, erneut: true });
        due.set(r.id, slot);
      }
    }

    // B: send what is due, one line per recipient; a recipient with a pending newest post waits.
    for (const [to, slot] of due) {
      if (state.get(to) === 'pending') {
        result.held.push(to);
        continue;
      }
      const items = slot.items;
      const again = items.filter((i) => i.erneut);
      const fresh = items.filter((i) => !i.erneut);
      const r = slot.r;
      if (!options.flush && !again.length && r.nudge) {
        // Bundle: the first comment waits DEBOUNCE for others to the same recipient.
        const oldest = Math.min(...fresh.map((i) => Date.parse(i.k.ts)));
        if (now - oldest < this.debounceMs) continue;
      }
      const text = lineFor(items);
      // A fresh comment for an awake recipient nudges; a pure re-send never does.
      const post = this.deps.send(r.id, text, { nudge: r.nudge && fresh.length > 0 });
      if (!post) continue;
      this.lastSent.set(r.id, post);
      const an = { session: r.id, name: r.name };
      // Recorded per item: a fresh comment keeps its one re-send even when it shared a re-send's post.
      let ok = true;
      if (fresh.length) ok = this.record(fresh, 'zugestellt', { an, post, erneut: false }) && ok;
      if (again.length) ok = this.record(again, 'zugestellt', { an, post, erneut: true }) && ok;
      if (!ok) for (const i of items) this.sentUnrecorded.set(i.k.id, { to: r.id, post, ts: now });
      result.sent.push({ to: r.id, text, kids: items.map((i) => i.k.id), erneut: again.length > 0 });
    }
    return result;
  }

  private unrecorded(kid: string): { to: string; post: string; ts: number; erneut: boolean } | null {
    const u = this.sentUnrecorded.get(kid);
    return u ? { ...u, erneut: true } : null;
  }

  /** `zugestellt`/`gesehen` records per card file, in chunks of MAX_KIDS. False when one failed. */
  private record(
    items: Item[],
    station: 'zugestellt' | 'gesehen',
    extra: { an?: { session: string; name: string }; post?: string; erneut?: boolean }
  ): boolean {
    const byTask = new Map<string, string[]>();
    for (const i of items) byTask.set(i.k.task, [...(byTask.get(i.k.task) ?? []), i.k.id]);
    let ok = true;
    for (const [task, all] of byTask) {
      for (let at = 0; at < all.length; at += MAX_KIDS) {
        try {
          this.deps.store.append({
            task,
            station,
            text:
              station === 'zugestellt'
                ? `${extra.erneut ? 'Erneut zugestellt' : 'Zugestellt'} an ${extra.an?.name ?? '?'}`
                : 'Gesehen',
            autor: null,
            kids: all.slice(at, at + MAX_KIDS),
            ...(extra.an ? { an: extra.an } : {}),
            ...(extra.post ? { post: extra.post } : {}),
            ...(extra.erneut ? { erneut: true } : {}),
          });
        } catch {
          ok = false;
        }
      }
    }
    return ok;
  }
}

/** The one line a recipient gets. */
export function lineFor(
  items: { card: BoardCard; entries: Parameters<typeof deriveFlow>[0]; k: BoardKommentar }[]
): string {
  if (items.length === 1) {
    const { card, entries, k } = items[0];
    const label = nodeLabel(entries, k.ref);
    return (
      `[Board] ${card.task.slice(0, 8)}${label ? ` ${label}` : ''}: ${oneLine(k.text)} ` +
      `(${wer(k)}, Anmerkung, keine Freigabe) | antworten: codeman agent board antwort ${k.id.slice(0, 8)} "…"` +
      (k.bilder?.length ? ` | Bilder: ${k.bilder.join(', ')}` : '') +
      ` | ${herkunft(k)}`
    );
  }
  const cards = new Set(items.map((i) => i.card.task)).size;
  return `[Board] ${items.length} Anmerkungen an ${cards} ${cards === 1 ? 'Karte' : 'Karten'} offen: codeman agent board anmerkungen`;
}
