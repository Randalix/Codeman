/**
 * @fileoverview Annotations on Plan Board cards (downstream, Randalix fork).
 *
 * A comment is a protocol entry `kommentar` on the card's own file, optionally about one flow
 * node (`ref` = entry id). Answers (`antwort`) and "done" (`erledigt`) point at the comment by
 * `ref`. The server records each delivery (`zugestellt`, with the mailbox message id) and when
 * the receiver saw it (`gesehen`: post acked, or the recipient answered). Status: erledigt > gesehen > offen.
 *
 * Routing and delivery live in board-comment-mailer.ts; this module only derives.
 * A comment is never Joe's word for a gate, whoever wrote it.
 */

import type { BoardAuthor, BoardEntry, BoardRef } from './board-store.js';

export type KommentarStatus = 'offen' | 'gesehen' | 'erledigt';

export interface BoardAntwort {
  id: string;
  ts: string;
  text: string;
  autor: BoardAuthor | null;
  quelle?: 'browser-ui' | 'api';
  /** The entry's refs (pictures with a stored copy), as stored. */
  refs: BoardRef[];
}

export interface BoardKommentar {
  id: string;
  task: string;
  ts: string;
  text: string;
  /** The flow node it is about, or null for the whole card. */
  ref: string | null;
  /** The agent session that wrote it; null = a board click (Joe, by the UI's own marking). */
  autor: BoardAuthor | null;
  quelle?: 'browser-ui' | 'api';
  /** How the click came: domain or local (Review Spieltest 1, K1). */
  weg?: 'domain' | 'lokal';
  /** Paths of the pictures attached to it (Joe's, kept in the board's own store). */
  bilder?: string[];
  /** The entry's refs as stored (pictures carry `kopie`); always an array. */
  refs: BoardRef[];
  /** The stored copies behind them (GET /api/board/:task/kopie/:id serves each). */
  kopien?: { id: string; mime: string; size: number }[];
  status: KommentarStatus;
  erledigt: { ts: string; von: string } | null;
  antworten: BoardAntwort[];
  /** The newest delivery: to whom, when, which message. */
  zugestellt: { an: { session: string; name: string }; ts: string; post: string | null; erneut: boolean } | null;
  /** A note the Taskwarrior import carried over (an old annotation): shown, never open, never mailed. */
  notiz?: true;
}

/** The import's author session (IMPORT_AUTOR in board-import.ts; a test keeps both equal). */
export const IMPORT_SESSION = 'tw-import';

/** The paths of the pictures an entry carries (refs with a stored copy). */
export function bilderPfade(refs: BoardEntry['refs'] | undefined): string[] {
  return (refs ?? []).flatMap((r) => (r.art === 'datei' && r.kopie ? [r.pfad] : []));
}

/**
 * A name for who wrote an entry: the session's name; "Joe" only for a click the board UI marked
 * (`quelle` browser-ui, an assertion, no proof); any other call without a session is "über API".
 * Spieltest 1 (BK, 30.11.): never "Joe" without browser-ui.
 */
export function wer(e: { autor: BoardAuthor | null; klick?: { quelle?: string } | null; quelle?: string }): string {
  if (e.autor) return e.autor.name;
  return (e.quelle ?? e.klick?.quelle) === 'browser-ui' ? 'Joe' : 'über API';
}

/**
 * The tail of every mailbox line about a board event: where it came from, in one fixed wording
 * (GF 30.11.): Joe only by the UI's own marking (an assertion, not proof).
 */
/** The one hint about gates a click line may carry (GF 30.11.): board clicks count, these do not. */
export const KONSOLE_HINWEIS = 'Merge main, Play, Löschen nur an der Konsole';

export function herkunft(e: {
  autor?: BoardAuthor | null;
  klick?: { quelle?: string; weg?: string } | null;
  quelle?: string;
  weg?: string;
}): string {
  if (e.autor) return `Herkunft: Session ${e.autor.name}`;
  const wer = (e.quelle ?? e.klick?.quelle) === 'browser-ui' ? 'Herkunft: Joe (Browser)' : 'Herkunft: nicht Joe (API)';
  // The way the click came (domain or local), for comments too (Review Spieltest 1, K1).
  const weg = e.weg ?? e.klick?.weg;
  return weg ? `${wer} · ${weg}` : wer;
}

/** Every comment on a card, oldest first, with answers, delivery and status. */
export function deriveComments(entries: readonly BoardEntry[]): BoardKommentar[] {
  const byId = new Map<string, BoardKommentar>();
  const out: BoardKommentar[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (e.station === 'kommentar') {
      const k: BoardKommentar = {
        id: e.id,
        task: e.task,
        ts: e.ts,
        text: e.text,
        refs: e.refs,
        ref: e.ref ?? null,
        autor: e.autor,
        ...(e.klick ? { quelle: e.klick.quelle, ...(e.klick.weg ? { weg: e.klick.weg } : {}) } : {}),
        ...(bilderPfade(e.refs).length
          ? {
              bilder: bilderPfade(e.refs),
              kopien: e.refs.flatMap((r) => (r.art === 'datei' && r.kopie ? [r.kopie] : [])),
            }
          : {}),
        status: 'offen',
        erledigt: null,
        antworten: [],
        zugestellt: null,
        ...(e.autor?.session === IMPORT_SESSION ? { notiz: true as const } : {}),
      };
      byId.set(e.id, k);
      out.push(k);
      continue;
    }
    if ((e.station === 'antwort' || e.station === 'erledigt') && e.ref) {
      const k = byId.get(e.ref);
      if (!k) continue;
      if (e.station === 'antwort') {
        k.antworten.push({
          id: e.id,
          ts: e.ts,
          text: e.text,
          autor: e.autor,
          ...(e.klick ? { quelle: e.klick.quelle } : {}),
          refs: e.refs,
        });
      } else if (!k.erledigt) {
        k.erledigt = { ts: e.ts, von: wer(e) };
      }
      continue;
    }
    if (e.station === 'zugestellt' && e.kids && e.an) {
      for (const id of e.kids) {
        const k = byId.get(id);
        if (k) k.zugestellt = { an: e.an, ts: e.ts, post: e.post ?? null, erneut: !!e.erneut };
      }
      continue;
    }
    if (e.station === 'gesehen' && e.kids) for (const id of e.kids) seen.add(id);
  }
  for (const k of out) {
    if (k.erledigt) k.status = 'erledigt';
    // Seen = a `gesehen` record: the receiver acked the post, or answered (the route records it).
    else if (seen.has(k.id)) k.status = 'gesehen';
  }
  return out;
}

export function openComments(list: readonly BoardKommentar[]): BoardKommentar[] {
  return list.filter((k) => k.status !== 'erledigt' && !k.notiz);
}

/** One line of at most `max` characters: whitespace folded, the rest cut with "…". */
export function oneLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
