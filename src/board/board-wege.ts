/**
 * @fileoverview Paths through the project tree and "Kenne ich" (downstream, Randalix fork;
 * Projektbaum v4b, §7).
 *
 *   <data>/board/projekte/<projekt>/wege.jsonl
 *     {v, ts, key, name, ziel?, schritte: [{knoten, abstecher?}], autor}   a path (the newest line of a key counts)
 *     {v, ts, key, loesch: true, autor}                                    it is taken back
 *   <data>/board/projekte/<projekt>/kenne.jsonl
 *     {v, ts, knoten, an, nutzer: 'joe', quelle: 'browser-ui', weg}        Joe's "Kenne ich" (the newest line per node counts)
 *
 * A step is a node id (`punkt:` · `bereich:` · `karte:<uuid>` · `entscheid:<id>`), stored in full.
 * "Kenne ich" is only ever written by the browser click (the route checks the marker, a line
 * without `quelle: 'browser-ui'` is not read): nothing but Joe knows what Joe knows.
 */

import { join } from 'node:path';
import { projektDir } from './board-paths.js';
import { dataPath } from '../config/instance.js';
import { BoardInputError } from './board-store.js';
import { JsonlFile, type BoardAutor } from './board-punkte.js';
import type { KlickWeg } from './board-leitplanke.js';

export const WEG_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const WEG_NAME_MAX = 80;
export const WEG_SCHRITTE_MIN = 2;
export const WEG_SCHRITTE_MAX = 20;

export interface WegSchritt {
  knoten: string;
  abstecher?: true;
}

export interface WegNorm {
  key: string;
  name: string;
  ziel: string | null;
  schritte: WegSchritt[];
}

export interface Weg extends WegNorm {
  ts: string;
  autor: BoardAutor | null;
}

interface WegZeile {
  v: 1;
  ts: string;
  key: string;
  name?: string;
  ziel?: string | null;
  schritte?: WegSchritt[];
  loesch?: true;
  autor: BoardAutor | null;
}

interface KenneZeile {
  v: 1;
  ts: string;
  knoten: string;
  an: boolean;
  nutzer: 'joe';
  quelle?: 'browser-ui';
  weg?: KlickWeg;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isWegZeile = (x: unknown): x is WegZeile =>
  isObj(x) && typeof x.key === 'string' && typeof x.ts === 'string' && (x.loesch === true || Array.isArray(x.schritte));
const isKenneZeile = (x: unknown): x is KenneZeile =>
  isObj(x) && typeof x.knoten === 'string' && typeof x.an === 'boolean' && typeof x.ts === 'string';

/** What a node reference resolves to (the full stored id, its name and kind), or an error in German. */
export type KnotenAufloesung = { ref: string; name: string; art: string } | { error: string };

/**
 * A path as written, checked: key, name, 2-20 steps that exist (completed to full ids), no node
 * twice, the first step no side trip (a side trip returns to the step before it), a goal that exists.
 */
export function normalizeWeg(
  b: { key?: unknown; name?: unknown; schritte?: unknown; ziel?: unknown },
  loese: (ref: string) => KnotenAufloesung
): WegNorm | { error: string } {
  const key = typeof b.key === 'string' ? b.key.trim().toLowerCase() : '';
  if (!WEG_KEY_RE.test(key)) return { error: 'key: a-z, 0-9, _ -, höchstens 40 Zeichen, z.B. grundkurs-verkehr' };
  const name = typeof b.name === 'string' ? b.name.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > WEG_NAME_MAX) return { error: `name: 1 bis ${WEG_NAME_MAX} Zeichen, eine Zeile` };
  if (!Array.isArray(b.schritte)) return { error: 'schritte: eine Liste von {knoten, abstecher?}' };
  if (b.schritte.length < WEG_SCHRITTE_MIN || b.schritte.length > WEG_SCHRITTE_MAX)
    return { error: `schritte: ${WEG_SCHRITTE_MIN} bis ${WEG_SCHRITTE_MAX} Schritte` };
  const schritte: WegSchritt[] = [];
  for (const [i, s] of b.schritte.entries()) {
    const o = isObj(s) ? s : {};
    if (typeof o.knoten !== 'string') return { error: `schritt ${i + 1}: knoten fehlt` };
    if (o.abstecher !== undefined && typeof o.abstecher !== 'boolean')
      return { error: `schritt ${i + 1}: abstecher ist true oder false` };
    const r = loese(o.knoten);
    if ('error' in r) return { error: `schritt ${i + 1}: ${r.error}` };
    if (schritte.some((x) => x.knoten === r.ref)) return { error: `schritt ${i + 1}: ${r.ref} kommt schon im Weg vor` };
    if (o.abstecher === true && !schritte.some((x) => !x.abstecher))
      return { error: `schritt ${i + 1}: ein Abstecher braucht einen Schritt davor, zu dem er zurückführt` };
    schritte.push({ knoten: r.ref, ...(o.abstecher === true ? { abstecher: true as const } : {}) });
  }
  let ziel: string | null = null;
  if (b.ziel !== undefined && b.ziel !== null && b.ziel !== '') {
    if (typeof b.ziel !== 'string') return { error: 'ziel: ein Knoten wie entscheid:<id> oder bereich:<key>' };
    const z = loese(b.ziel);
    if ('error' in z) return { error: `ziel: ${z.error}` };
    ziel = z.ref;
  }
  return { key, name, ziel, schritte };
}

export class WegStore {
  private readonly wegFiles = new Map<string, JsonlFile<WegZeile>>();
  private readonly kenneFiles = new Map<string, JsonlFile<KenneZeile>>();
  private readonly now: () => Date;

  constructor(
    private readonly root: string = dataPath('board'),
    options: { now?: () => Date } = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  private wegFile(projekt: string): JsonlFile<WegZeile> {
    let f = this.wegFiles.get(projekt);
    if (!f)
      this.wegFiles.set(projekt, (f = new JsonlFile(join(projektDir(this.root, projekt), 'wege.jsonl'), isWegZeile)));
    return f;
  }

  private kenneFile(projekt: string): JsonlFile<KenneZeile> {
    let f = this.kenneFiles.get(projekt);
    if (!f)
      this.kenneFiles.set(
        projekt,
        (f = new JsonlFile(join(projektDir(this.root, projekt), 'kenne.jsonl'), isKenneZeile))
      );
    return f;
  }

  /** The paths in force: the newest line per key, a taken-back one gone; in the order they were first written. */
  wege(projekt: string): Weg[] {
    const out = new Map<string, Weg>();
    for (const z of this.wegFile(projekt).rows()) {
      if (z.loesch) {
        out.delete(z.key);
        continue;
      }
      if (typeof z.name !== 'string' || !Array.isArray(z.schritte)) continue;
      out.set(z.key, {
        key: z.key,
        name: z.name,
        ziel: typeof z.ziel === 'string' ? z.ziel : null,
        schritte: z.schritte.filter((s) => isObj(s) && typeof s.knoten === 'string'),
        ts: z.ts,
        autor: z.autor ?? null,
      });
    }
    return [...out.values()];
  }

  /** Set a path; the same content again is not written. */
  setWeg(projekt: string, n: WegNorm, autor: BoardAutor | null): { weg: Weg; neu: boolean } {
    const alt = this.wege(projekt).find((w) => w.key === n.key);
    const same =
      alt && alt.name === n.name && alt.ziel === n.ziel && JSON.stringify(alt.schritte) === JSON.stringify(n.schritte);
    if (same) return { weg: alt, neu: false };
    this.wegFile(projekt).append({
      v: 1,
      ts: this.now().toISOString(),
      key: n.key,
      name: n.name,
      ...(n.ziel ? { ziel: n.ziel } : {}),
      schritte: n.schritte,
      autor,
    });
    return { weg: this.wege(projekt).find((w) => w.key === n.key)!, neu: !alt };
  }

  /** Take a path back; false when there is none. */
  loescheWeg(projekt: string, key: string, autor: BoardAutor | null): boolean {
    if (!this.wege(projekt).some((w) => w.key === key)) return false;
    this.wegFile(projekt).append({ v: 1, ts: this.now().toISOString(), key, loesch: true, autor });
    return true;
  }

  /** The nodes Joe knows: newest line per node, only `an` and only Joe's browser click. */
  kenne(projekt: string): Record<string, true> {
    const stand = new Map<string, boolean>();
    for (const z of this.kenneFile(projekt).rows())
      if (z.quelle === 'browser-ui' && z.nutzer === 'joe') stand.set(z.knoten, z.an);
    const out: Record<string, true> = {};
    for (const [k, an] of stand) if (an) out[k] = true;
    return out;
  }

  /** Joe's click; unchanged state is not written (returns false). */
  setKenne(projekt: string, knoten: string, an: boolean, weg?: KlickWeg): boolean {
    if (!knoten) throw new BoardInputError('knoten fehlt');
    if (!!this.kenne(projekt)[knoten] === an) return false;
    this.kenneFile(projekt).append({
      v: 1,
      ts: this.now().toISOString(),
      knoten,
      an,
      nutzer: 'joe',
      quelle: 'browser-ui',
      ...(weg ? { weg } : {}),
    });
    return true;
  }
}
