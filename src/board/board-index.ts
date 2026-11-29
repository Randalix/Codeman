/**
 * @fileoverview The board's index per project (downstream, Randalix fork; Stufe 1, Block 7).
 *
 * bezug → entries: what is known about a point, a card, an area or a decision, from
 *   - recorded decisions (entscheide.jsonl, their bezug[]),
 *   - relations (beziehungen.jsonl, both ends),
 *   - the card protocols: Joe's approval and send-back clicks and his answers to an agent's
 *     decision (station entschieden), filed under the card, its milestone and what the card
 *     relates to.
 * Every entry says whether a person clicked or wrote it, or whether it was recorded
 * automatically (import, extractor): an automatic one is never shown as Joe's click.
 *
 * Nothing is copied: the index only points at the files. It is rebuilt whenever one of its
 * files changed (fingerprint over size and mtime), so every write shows on the next read.
 * `projekte/<p>/index.json` is only a cache against slow starts: delete it and the same index
 * is built again.
 */

import { existsSync, readFileSync, renameSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { dataPath } from '../config/instance.js';
import { kartenDir, projektDir } from './board-paths.js';
import type { BoardEntry, BoardStore } from './board-store.js';
import type { EntscheidStore } from './board-entscheide.js';
import { gilt, type PunktStore } from './board-punkte.js';

export type IndexArt = 'entscheid' | 'klick' | 'board-entscheidung' | 'beziehung';

export interface IndexEintrag {
  art: IndexArt;
  /** The decision's, entry's or relation's id. */
  id: string;
  ts: string;
  /** Wortlaut, the click's text, Joe's choice, or "von art nach" for a relation. */
  text: string;
  /** The card a click or answer is on. */
  task?: string;
  /** Where it comes from: the decision's quelle (tw:<uuid>, wiki:…), or the click's origin. */
  quelle?: string;
  /** decision: session · import · extraktor; click: joe; relation: its herkunft. */
  herkunft: string;
  /** Recorded automatically (import, extractor): never Joe's click. */
  automatisch: boolean;
  /** A decision someone checked (false: a proposal); a relation in force. */
  belegt?: boolean;
  /** abnahme · nachbessern for a click; the kind for a relation. */
  unterart?: string;
  /** The reference it was filed under when that is not the asked one (e.g. karte:<uuid>). */
  ueber?: string;
}

interface ProjektIndex {
  v: 1;
  fp: string;
  bezug: Record<string, IndexEintrag[]>;
}

/** `ms:` and `stelle:` are points (the stored form of board-punkte.ts). */
export function indexRef(ref: string): string {
  return ref.replace(/^(ms|stelle):/, 'punkt:');
}

export class BoardIndex {
  private readonly mem = new Map<string, ProjektIndex>();

  constructor(
    private readonly deps: { store: BoardStore; entscheide?: EntscheidStore; punkte?: PunktStore },
    private readonly root: string = dataPath('board')
  ) {}

  private cacheFile(projekt: string): string {
    return join(projektDir(this.root, projekt), 'index.json');
  }

  /** Size and mtime of every file the index reads, as one hash. */
  private fingerprint(projekt: string): string {
    const h = createHash('sha256');
    const stat = (f: string) => {
      try {
        const s = statSync(f);
        h.update(`${f}\0${s.size}\0${s.mtimeMs}\n`);
      } catch {
        h.update(`${f}\0-\n`);
      }
    };
    const dir = projektDir(this.root, projekt);
    stat(join(dir, 'entscheide.jsonl'));
    stat(join(dir, 'beziehungen.jsonl'));
    const k = kartenDir(this.root, projekt);
    for (const t of this.deps.store.tasksIn(projekt)) stat(join(k, `${t}.jsonl`));
    return h.digest('hex');
  }

  /** The project's index, current with its files (memory, else index.json, else built). */
  private get(projekt: string): ProjektIndex {
    const fp = this.fingerprint(projekt);
    const hit = this.mem.get(projekt);
    if (hit?.fp === fp) return hit;
    const file = this.cacheFile(projekt);
    if (existsSync(file)) {
      try {
        const c = JSON.parse(readFileSync(file, 'utf8')) as ProjektIndex;
        if (c?.v === 1 && c.fp === fp && c.bezug && typeof c.bezug === 'object') {
          this.mem.set(projekt, c);
          return c;
        }
      } catch {
        /* a broken cache is rebuilt */
      }
    }
    const built = this.build(projekt, fp);
    this.mem.set(projekt, built);
    try {
      mkdirSync(projektDir(this.root, projekt), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify(built));
      renameSync(tmp, file);
    } catch {
      /* the cache is optional */
    }
    return built;
  }

  /** Everything filed under a reference (ms:/stelle: mean the point), newest first. */
  zu(projekt: string, ref: string): IndexEintrag[] {
    return [...(this.get(projekt).bezug[indexRef(ref)] ?? [])].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  }

  /** Rebuild from the files (also what a test compares a cached read with). */
  build(projekt: string, fp = this.fingerprint(projekt)): ProjektIndex {
    const bezug: Record<string, IndexEintrag[]> = {};
    const add = (ref: string, e: IndexEintrag) => {
      const list = (bezug[ref] ??= []);
      if (!list.some((x) => x.art === e.art && x.id === e.id)) list.push(e);
    };

    for (const e of this.deps.entscheide?.read(projekt) ?? []) {
      const eintrag: IndexEintrag = {
        art: 'entscheid',
        id: e.id,
        ts: e.datum ? `${e.datum}T00:00:00.000Z` : e.ts,
        text: e.wortlaut,
        quelle: e.quelle,
        herkunft: e.herkunft,
        automatisch: e.herkunft !== 'session',
        belegt: e.belegt,
        unterart: e.art,
      };
      add(`entscheid:${e.id}`, eintrag);
      for (const r of e.bezug) add(indexRef(r), eintrag);
    }

    // What each card relates to (in force): its entries are filed there too.
    const beziehungen = this.deps.punkte?.beziehungen(projekt) ?? [];
    const kartenBezug = new Map<string, Set<string>>();
    for (const b of beziehungen) {
      const g = gilt(b);
      const eintrag: IndexEintrag = {
        art: 'beziehung',
        id: b.id,
        ts: b.ts,
        text: `${b.von} ${b.art} ${b.nach}`,
        herkunft: b.herkunft,
        automatisch: b.herkunft === 'berechnet',
        belegt: g,
        unterart: b.art,
        ...(b.quelle ? { quelle: b.quelle } : {}),
      };
      add(b.von, eintrag);
      add(b.nach, eintrag);
      if (!g) continue;
      for (const [a, z] of [
        [b.von, b.nach],
        [b.nach, b.von],
      ]) {
        if (!a.startsWith('karte:')) continue;
        const set = kartenBezug.get(a.slice(6)) ?? new Set<string>();
        set.add(z);
        kartenBezug.set(a.slice(6), set);
      }
    }

    for (const task of this.deps.store.tasksIn(projekt)) {
      const entries = this.deps.store.read(task);
      const refs = new Set<string>([`karte:${task}`, ...(kartenBezug.get(task) ?? [])]);
      const ms = latestMs(entries);
      if (ms) refs.add(`punkt:${ms}`);
      for (const e of entries) {
        const eintrag = cardEintrag(e);
        if (!eintrag) continue;
        for (const r of refs) add(r, r === `karte:${task}` ? eintrag : { ...eintrag, ueber: `karte:${task}` });
      }
    }
    return { v: 1, fp, bezug };
  }
}

function latestMs(entries: readonly BoardEntry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const m = entries[i].meilenstein;
    if (entries[i].station === 'meilenstein' && m && m.key !== undefined) return m.key ?? null;
  }
  return null;
}

/** Joe's clicks and answers in a card protocol; null for everything else. */
function cardEintrag(e: BoardEntry): IndexEintrag | null {
  if (e.station === 'abnahme' || e.station === 'nachbessern') {
    return {
      art: 'klick',
      id: e.id,
      ts: e.ts,
      text: e.text,
      task: e.task,
      herkunft: 'joe',
      automatisch: false,
      unterart: e.station,
      ...(e.klick ? { quelle: [e.klick.quelle, e.klick.weg].filter(Boolean).join(' · ') } : {}),
    };
  }
  if (e.station === 'entschieden' && e.wahl) {
    return {
      art: 'board-entscheidung',
      id: e.id,
      ts: e.ts,
      text: e.wahl.text,
      task: e.task,
      herkunft: 'joe',
      automatisch: false,
      ...(e.klick ? { quelle: [e.klick.quelle, e.klick.weg].filter(Boolean).join(' · ') } : {}),
    };
  }
  return null;
}
