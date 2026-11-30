/**
 * @fileoverview Joe's recorded decisions per project (downstream, Randalix fork; Stufe 1, Block 6).
 *
 * `<data>/board/projekte/<projekt>/entscheide.jsonl`, append-only, one decision per line:
 *
 *   {id, ts, datum, wortlaut, art, quelle, bezug[], bezugVorschlag[], erfasstVon, belegt, herkunft,
 *    externId?, unklarGrund?}
 *
 * - `wortlaut` is Joe's sentence word for word; nothing here rewrites it (no jargon check on a quote).
 * - `art` is entscheidung · vorgabe · streichung. An approval or a send-back is never a decision
 *   here: those come only as a click on the board (Abnahme-Leitplanke).
 * - `quelle` names where Joe said it: mailbox:<id> · wiki:<datei:zeile> · commit:<sha> · tw:<uuid>
 *   · extraktor:<id>. Every entry needs one: a decision without a source is not recorded.
 * - `herkunft`: session (an agent wrote it with the CLI), import (Taskwarrior), extraktor (a bulk
 *   run over the extractor's candidates). `belegt: false` marks a proposal nobody checked yet.
 *
 * Idempotent: the same `quelle` with the same `externId` (bulk) or the same wortlaut (single) is
 * the existing entry, never a second one.
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dataPath } from '../config/instance.js';
import { projektDir } from './board-paths.js';
import { appendJsonl } from './board-jsonl.js';
import { BoardInputError } from './board-store.js';

export const ENTSCHEID_ARTEN = ['entscheidung', 'vorgabe', 'streichung'] as const;
export type EntscheidArt = (typeof ENTSCHEID_ARTEN)[number];
export type EntscheidHerkunft = 'session' | 'import' | 'extraktor';

/** Arts that are clicks only (Leitplanke): refused here, with this reason. */
const NUR_KLICK = new Set(['abnahme', 'nachbessern']);
export const NUR_KLICK_GRUND = 'abnahme und nachbessern kommen nur als Klick auf dem Board, nicht als Entscheid';

export const QUELLE_ARTEN = ['mailbox', 'wiki', 'commit', 'tw', 'extraktor'] as const;
/** `art:rest`, one line, no control characters. */
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
export const QUELLE_RE = /^(mailbox|wiki|commit|tw|extraktor):[^\u0000-\u001f\u007f]{1,300}$/;
/** What a decision is about: a project, an area, a milestone, a card, a point, a place. */
export const BEZUG_RE = /^(projekt|bereich|ms|karte|punkt|stelle):[a-z0-9][a-z0-9_.-]{0,63}$/;
/** A point's field after `#` (vertrag-punktseite §4, W3): only on points, a profile field key. */
const BEZUG_FELD_RE = /^(punkt|ms|stelle):[a-z0-9][a-z0-9_.-]{0,63}#[a-z_]{1,20}$/;

/** The reference without its field part (`punkt:lv-07#verkehr` → `punkt:lv-07`): what every reader files it under. */
export function bezugOhneFeld(r: string): string {
  const i = r.indexOf('#');
  return i < 0 ? r : r.slice(0, i);
}

/** The field a reference names (`punkt:lv-07#verkehr` → `verkehr`), else null. */
export function bezugFeld(r: string): string | null {
  const i = r.indexOf('#');
  return i < 0 ? null : r.slice(i + 1);
}

/** ms:/stelle: and punkt: name the same point. */
const alsPunktRef = (r: string) => r.replace(/^(ms|stelle):/, 'punkt:');

/** A well-formed reference: as before, or a point with one field (the field does not count in the 64). */
export function bezugOk(r: string): boolean {
  return r.includes('#') ? BEZUG_FELD_RE.test(r) : BEZUG_RE.test(r);
}
const DATUM_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_WORTLAUT = 2000;
const MAX_BEZUG = 10;

export interface Entscheid {
  id: string;
  /** When it was recorded. */
  ts: string;
  /** When Joe said it (YYYY-MM-DD), null when the source has no date. */
  datum: string | null;
  wortlaut: string;
  art: EntscheidArt;
  quelle: string;
  bezug: string[];
  /** The extractor's guesses that are no board reference (level:…, viertel:…): kept, not indexed. */
  bezugVorschlag: string[];
  erfasstVon: { session: string; name: string } | null;
  belegt: boolean;
  herkunft: EntscheidHerkunft;
  /** The candidate's id in a bulk file (idempotency with `quelle`). */
  externId?: string;
  unklarGrund?: string;
}

export interface EntscheidInput {
  datum?: unknown;
  wortlaut?: unknown;
  art?: unknown;
  quelle?: unknown;
  bezug?: unknown;
}

type Norm = Pick<Entscheid, 'datum' | 'wortlaut' | 'art' | 'quelle' | 'bezug'>;

function validDatum(d: string): boolean {
  if (!DATUM_RE.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
}

/** A decision from the route or the CLI, checked; or the reason it is refused. */
export function normalizeEntscheid(b: EntscheidInput): Norm | { error: string } {
  if (typeof b.wortlaut !== 'string' || !b.wortlaut.trim()) return { error: 'wortlaut: Joes Satz wörtlich' };
  const wortlaut = b.wortlaut.trim();
  if (wortlaut.length > MAX_WORTLAUT) return { error: `wortlaut: höchstens ${MAX_WORTLAUT} Zeichen` };
  if (typeof b.quelle !== 'string' || !QUELLE_RE.test(b.quelle.trim()))
    return { error: `quelle: ${QUELLE_ARTEN.join('|')}:<…> (wo Joe es gesagt hat)` };
  const art = b.art === undefined ? 'entscheidung' : b.art;
  if (typeof art !== 'string') return { error: `art: ${ENTSCHEID_ARTEN.join(', ')}` };
  if (NUR_KLICK.has(art)) return { error: NUR_KLICK_GRUND };
  if (!(ENTSCHEID_ARTEN as readonly string[]).includes(art)) return { error: `art: ${ENTSCHEID_ARTEN.join(', ')}` };
  let datum: string | null = null;
  if (b.datum !== undefined && b.datum !== null) {
    if (typeof b.datum !== 'string' || !validDatum(b.datum)) return { error: 'datum: YYYY-MM-DD' };
    datum = b.datum;
  }
  const raw = b.bezug === undefined ? [] : b.bezug;
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string'))
    return { error: 'bezug: Liste wie ms:lv-06, karte:<uuid>' };
  const bezug = [...new Set((raw as string[]).map((x) => x.trim().toLowerCase()))];
  const bad = bezug.filter((x) => !bezugOk(x));
  if (bad.length) return { error: `bezug: unbekannte Form ${bad.slice(0, 3).join(', ')}` };
  if (bezug.length > MAX_BEZUG) return { error: `bezug: höchstens ${MAX_BEZUG}` };
  // A point with and without a field at once is unclear (field-precise or point-wide?): refused (Review P1 K2).
  const ohneFeld = new Set(bezug.filter((x) => !x.includes('#')).map(alsPunktRef));
  const beide = bezug.filter((x) => x.includes('#') && ohneFeld.has(alsPunktRef(bezugOhneFeld(x))));
  if (beide.length)
    return { error: `bezug: ${bezugOhneFeld(beide[0])} steht mit und ohne Feld; feldgenau nur ${beide[0]} angeben` };
  return { datum, wortlaut, art: art as EntscheidArt, quelle: b.quelle.trim(), bezug };
}

/** One line of the extractor's `kandidaten.jsonl` (and the import's `kandidaten-tw.jsonl`). */
export interface Kandidat {
  id?: unknown;
  zitat?: unknown;
  datum?: unknown;
  art_vorschlag?: unknown;
  quelle?: unknown;
  quelle_typ?: unknown;
  vorschlag_bezug?: unknown;
  belegt?: unknown;
  unklar?: unknown;
  unklar_grund?: unknown;
}

/** The candidate's source as a board `quelle`: wiki → wiki:<datei:zeile>, git → commit:<…>, tw as given. */
export function kandidatQuelle(k: Kandidat): string | null {
  if (typeof k.quelle !== 'string' || !k.quelle.trim()) return null;
  const q = k.quelle.trim();
  if (QUELLE_RE.test(q)) return q;
  const typ = typeof k.quelle_typ === 'string' ? k.quelle_typ : '';
  const prefix = typ === 'git' ? 'commit' : typ === 'wiki' ? 'wiki' : typ === 'tw' ? 'tw' : null;
  if (!prefix) return null;
  const out = `${prefix}:${q}`;
  return QUELLE_RE.test(out) ? out : null;
}

export interface BulkZeile {
  zeile: number;
  id: string | null;
}

export interface BulkBericht {
  trocken: boolean;
  neu: (BulkZeile & { belegt: boolean })[];
  schonDa: BulkZeile[];
  abgelehnt: (BulkZeile & { grund: string })[];
  /**
   * New candidates naming a point field (`punkt:k#feld`): the field set of the area is checked only by
   * the route, not here. A field the area lacks never marks anything "veraltet?" (Review P1 K3): check them.
   */
  mitFeld: (BulkZeile & { bezug: string[] })[];
}

const EXTERN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

/** A candidate as a decision, or the reason it is refused. */
export function kandidatZuEntscheid(
  k: Kandidat
): (Norm & Pick<Entscheid, 'bezugVorschlag' | 'belegt' | 'herkunft' | 'externId' | 'unklarGrund'>) | { error: string } {
  if (!k || typeof k !== 'object') return { error: 'keine JSON-Zeile' };
  if (typeof k.id !== 'string' || !EXTERN_ID_RE.test(k.id)) return { error: 'id fehlt oder ungültig' };
  const quelle = kandidatQuelle(k);
  if (!quelle) return { error: 'quelle fehlt oder unbekannte quelle_typ' };
  const artRaw = typeof k.art_vorschlag === 'string' ? k.art_vorschlag : 'entscheidung';
  if (NUR_KLICK.has(artRaw)) return { error: NUR_KLICK_GRUND };
  // `unklar` as art: a decision nobody could classify, kept as a proposal.
  const art = (ENTSCHEID_ARTEN as readonly string[]).includes(artRaw) ? artRaw : 'entscheidung';
  const vorschlag = Array.isArray(k.vorschlag_bezug)
    ? k.vorschlag_bezug.filter((x): x is string => typeof x === 'string').map((x) => x.trim().toLowerCase())
    : [];
  const n = normalizeEntscheid({
    wortlaut: k.zitat,
    quelle,
    art,
    datum: typeof k.datum === 'string' ? k.datum.slice(0, 10) : null,
    bezug: vorschlag.filter((x) => bezugOk(x)).slice(0, MAX_BEZUG),
  });
  if ('error' in n) return n;
  const unklar = k.unklar === true || artRaw === 'unklar';
  const grund =
    typeof k.unklar_grund === 'string' && k.unklar_grund.trim() ? k.unklar_grund.trim().slice(0, 200) : null;
  return {
    ...n,
    bezugVorschlag: vorschlag.filter((x) => !bezugOk(x) && x.length <= 64).slice(0, MAX_BEZUG),
    // Only a checked, clear candidate is belegt; an unclear one stays a proposal.
    belegt: k.belegt === true && !unklar,
    herkunft: quelle.startsWith('tw:') ? 'import' : 'extraktor',
    externId: k.id,
    ...(unklar ? { unklarGrund: grund ?? (artRaw === 'unklar' ? 'art unklar' : 'unklar') } : {}),
  };
}

interface Slot {
  size: number;
  mtimeMs: number;
  entries: Entscheid[];
}

export class EntscheidStore {
  private readonly cache = new Map<string, Slot>();
  private readonly now: () => Date;

  constructor(
    private readonly root: string = dataPath('board'),
    options: { now?: () => Date } = {}
  ) {
    this.now = options.now ?? (() => new Date());
  }

  fileOf(projekt: string): string {
    return join(projektDir(this.root, projekt), 'entscheide.jsonl');
  }

  /** Every decision of a project, in file order (a torn or foreign line is skipped). */
  read(projekt: string): Entscheid[] {
    const file = this.fileOf(projekt);
    let st;
    try {
      st = statSync(file);
    } catch {
      return [];
    }
    const hit = this.cache.get(file);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.entries;
    const entries: Entscheid[] = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as Entscheid;
        if (e && typeof e.id === 'string' && typeof e.wortlaut === 'string' && typeof e.quelle === 'string')
          entries.push(e);
      } catch {
        /* a torn last line from a crash: skipped */
      }
    }
    this.cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, entries });
    return entries;
  }

  /** The entry this one would repeat: same source and same candidate id, or same source and wortlaut. */
  findSame(projekt: string, x: { quelle: string; externId?: string; wortlaut: string }): Entscheid | null {
    return (
      this.read(projekt).find((e) =>
        x.externId
          ? e.quelle === x.quelle && e.externId === x.externId
          : e.quelle === x.quelle && e.wortlaut === x.wortlaut
      ) ?? null
    );
  }

  /** Record one decision (idempotent): the stored entry, and whether it is new. */
  append(
    projekt: string,
    x: Norm &
      Partial<Pick<Entscheid, 'bezugVorschlag' | 'externId' | 'unklarGrund'>> &
      Pick<Entscheid, 'belegt' | 'herkunft' | 'erfasstVon'>
  ): { entscheid: Entscheid; neu: boolean } {
    const same = this.findSame(projekt, x);
    if (same) return { entscheid: same, neu: false };
    const e: Entscheid = {
      id: randomUUID(),
      ts: this.now().toISOString(),
      datum: x.datum,
      wortlaut: x.wortlaut,
      art: x.art,
      quelle: x.quelle,
      bezug: x.bezug,
      bezugVorschlag: x.bezugVorschlag ?? [],
      erfasstVon: x.erfasstVon,
      belegt: x.belegt,
      herkunft: x.herkunft,
      ...(x.externId ? { externId: x.externId } : {}),
      ...(x.unklarGrund ? { unklarGrund: x.unklarGrund } : {}),
    };
    const file = this.fileOf(projekt);
    try {
      appendJsonl(file, e);
    } catch (err) {
      throw new BoardInputError(`entscheide.jsonl not writable: ${String(err)}`, 'full');
    }
    return { entscheid: e, neu: true };
  }

  /**
   * A bulk run over candidate lines. `trocken`: checks every line and reports, writes nothing.
   * Otherwise it writes the new ones (the real run belongs to a Joe script with a backup first).
   */
  bulk(projekt: string, lines: readonly string[], trocken: boolean): BulkBericht {
    const r = bulkPruefen(lines, this.read(projekt));
    if (!trocken) for (const { entscheid } of r.schreiben) this.append(projekt, { ...entscheid, erfasstVon: null });
    return { ...r.bericht, trocken };
  }
}

/**
 * Checks candidate lines against the decisions a project has (pure: the CLI's dry run uses it on
 * the list the server sends, the store's bulk on its file). Repeats inside the file count once.
 */
export function bulkPruefen(
  lines: readonly string[],
  vorhanden: readonly Pick<Entscheid, 'quelle' | 'externId' | 'wortlaut'>[]
): {
  bericht: BulkBericht;
  schreiben: { zeile: number; entscheid: Exclude<ReturnType<typeof kandidatZuEntscheid>, { error: string }> }[];
} {
  const bericht: BulkBericht = { trocken: true, neu: [], schonDa: [], abgelehnt: [], mitFeld: [] };
  const schreiben: { zeile: number; entscheid: Exclude<ReturnType<typeof kandidatZuEntscheid>, { error: string }> }[] =
    [];
  const keys = new Set(vorhanden.filter((e) => e.externId).map((e) => `${e.quelle}\u0000${e.externId}`));
  lines.forEach((line, i) => {
    const zeile = i + 1;
    if (!line.trim()) return;
    let k: Kandidat;
    try {
      k = JSON.parse(line) as Kandidat;
    } catch {
      bericht.abgelehnt.push({ zeile, id: null, grund: 'kein JSON' });
      return;
    }
    const id = k && typeof k.id === 'string' ? k.id : null;
    const n = kandidatZuEntscheid(k);
    if ('error' in n) {
      bericht.abgelehnt.push({ zeile, id, grund: n.error });
      return;
    }
    const key = `${n.quelle}\u0000${n.externId}`;
    if (keys.has(key)) {
      bericht.schonDa.push({ zeile, id });
      return;
    }
    keys.add(key);
    schreiben.push({ zeile, entscheid: n });
    bericht.neu.push({ zeile, id, belegt: n.belegt });
    const mitFeld = n.bezug.filter((r) => r.includes('#'));
    if (mitFeld.length) bericht.mitFeld.push({ zeile, id, bezug: mitFeld });
  });
  return { bericht, schreiben };
}
