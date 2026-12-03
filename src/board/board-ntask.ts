/**
 * @fileoverview A board card in the shape ntask's users read from the Taskwarrior wrapper
 * (Stufe 1; compatibility list /mnt/raid1/b/entwurf/ntask-nutzer-liste.md, section C):
 *
 *   uuid (36), description, project "<projekt>.<abt>", status pending|completed, tags (key absent
 *   when none), annotations [{entry, description}] (the 20 oldest; prefixes ns:/owner:/plan:/
 *   next:/serie:/zug:), depends, entry/modified/start/end as Taskwarrior dates.
 *
 * Extra keys the wrapper never sent (board_status, board_grund, board_stand, zustaendig) are additions only;
 * ntask's readers ignore unknown keys. The ntask shim (Plattform) maps exit codes and the error
 * envelope; this module only shapes data.
 */

import { createHash } from 'node:crypto';
import type { BoardEntry } from './board-store.js';
import { deriveKarte, type KarteZustand, type StatusWert } from './board-karte.js';
import { neuesteStandNotiz, neuesterStand } from './board-stand.js';
import { standSatz } from './board-store.js';

export const NTASK_MAX_ANNOTATIONS = 20;
export const NTASK_MAX_LIMIT = 200;

export interface NtaskAnnotation {
  entry: string;
  description: string;
}
export interface NtaskTask {
  uuid: string;
  description: string;
  project: string;
  status: 'pending' | 'completed';
  tags?: string[];
  annotations: NtaskAnnotation[];
  depends: string[];
  entry: string;
  modified: string;
  start?: string;
  end?: string;
  board_status: StatusWert;
  board_grund?: string;
  zustaendig?: string;
  /** F1: the card's current progress line as one sentence (or the old "Stand:" note, marked), only when there is one. */
  board_stand?: { text: string; ts: string; von: string | null; quelle: 'stand' | 'notiz' };
}

/** Taskwarrior's date form: 20261130T090000Z. */
export function twDate(iso: string): string {
  return new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
}

/** Python's str.casefold for the cases titles meet (lower case, ß → ss). */
export function casefold(s: string): string {
  return s.toLowerCase().replace(/ß/g, 'ss');
}

/** ntask's idempotency key: sha1(titel.casefold()|projekt)[:8], projekt = "<projekt>.<abt>". */
export function nsHash(titel: string, ntaskProjekt: string): string {
  return createHash('sha1')
    .update(`${casefold(titel)}|${ntaskProjekt}`)
    .digest('hex')
    .slice(0, 8);
}

export function ntaskProjekt(projekt: string, abt: string | null): string {
  return abt ? `${projekt}.${abt}` : projekt;
}

const NOTE_STATIONS: ReadonlySet<string> = new Set(['notiz', 'kommentar', 'ursache', 'befund', 'fix', 'beleg']);

/** The annotations a card shows ntask: its ns, owner changes and notes, oldest first, 20 at most. */
export function ntaskAnnotations(entries: readonly BoardEntry[], z: KarteZustand): NtaskAnnotation[] {
  const out: NtaskAnnotation[] = [];
  for (const e of entries) {
    if (e.station === 'karte' && z.kopf.ns) out.push({ entry: twDate(e.ts), description: `ns: ${z.kopf.ns}` });
    else if (e.station === 'zustaendig' && e.zustaendig)
      out.push({
        entry: twDate(e.ts),
        description: `owner: ${e.zustaendig.session ? e.zustaendig.session.slice(0, 8) : e.zustaendig.name}`,
      });
    else if (NOTE_STATIONS.has(e.station) && e.text.trim())
      out.push({
        entry: twDate(e.ts),
        description: e.station === 'notiz' || e.station === 'kommentar' ? e.text : `${e.station}: ${e.text}`,
      });
    if (out.length >= NTASK_MAX_ANNOTATIONS) break;
  }
  return out;
}

/** One board card as ntask reads a task; null for a card without a board head. */
export function toNtask(task: string, projekt: string, entries: readonly BoardEntry[]): NtaskTask | null {
  const z = deriveKarte(entries);
  if (!z) return null;
  const head = entries.find((e) => e.station === 'karte')!;
  const t: NtaskTask = {
    uuid: task,
    description: z.kopf.titel,
    project: ntaskProjekt(projekt, z.kopf.abt),
    status: z.status === 'fertig' ? 'completed' : 'pending',
    annotations: ntaskAnnotations(entries, z),
    depends: z.braucht,
    entry: twDate(head.ts),
    modified: twDate(entries[entries.length - 1].ts),
    board_status: z.status,
  };
  if (z.tags.length) t.tags = z.tags;
  if (z.status === 'aktiv' && z.startTs) t.start = twDate(z.startTs);
  if (z.fertigTs) t.end = twDate(z.fertigTs);
  if (z.statusGrund) t.board_grund = z.statusGrund;
  if (z.zustaendig) t.zustaendig = z.zustaendig.name;
  const st = neuesterStand(entries);
  const nz = st ? null : neuesteStandNotiz(entries);
  if (st) t.board_stand = { text: standSatz(st.felder), ts: st.ts, von: st.von, quelle: 'stand' };
  else if (nz) t.board_stand = { text: nz.text, ts: nz.ts, von: nz.von, quelle: 'notiz' };
  return t;
}
