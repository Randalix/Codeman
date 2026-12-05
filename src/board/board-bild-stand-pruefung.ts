/**
 * @fileoverview What the SERVER requires of the states of the pictures of a new decision or approval request (downstream, Randalix fork;
 * Stand-Sperren S2a, stand-sperren-s2-plan.md Bau 4, Nachtrag 3 §4 / K7). Pure: it looks at the refs as sent, never at a file or at git.
 *
 *   - Every picture (a `datei` ref) has its own `stand` (a `BildStand`, strictly formed) OR its own `ohneStand { grund }`, never both; or it is
 *     covered by the request's own global `commit` / `ohneStand` (the way a request has always been asked). A picture that is none of these
 *     is refused (the Abnahme keeps its old sentence, STAND_PFLICHT_FEHLER).
 *   - No statement contradicts another (K7): a global `commit` next to a picture whose own state names another sha, or a global `ohneStand`
 *     next to a picture that has a state, is refused. A picture that says "no code" beside a commit stays (a reference photo).
 *   - The state of the whole (`entscheidung.stand` / `anfrage.stand`) is made HERE from the pictures (`ereignisStand`), never taken from a
 *     client, so it cannot contradict them. For a decision a global `ohneStand` gives every picture without a state of its own that reason.
 *
 * The check of `bild_sha256` against the stored copy needs the bytes and is done by the route.
 *
 * @module board/board-bild-stand-pruefung
 */
import { bilderOhneStand, ereignisStand } from './board-anfrage-stand.js';
import { normalizeRef, type AnfrageCommit, type BoardRef, type EreignisStand } from './board-store.js';

export type DateiRef = Extract<BoardRef, { art: 'datei' }>;

export interface BildStaendePruefung {
  /** The refs, normalized (each picture's own state kept; for a decision the global reason added to the pictures that had none). */
  refs: BoardRef[];
  /** The state of the whole, made from the pictures; null when no picture has one. */
  stand: EreignisStand | null;
}

const name = (r: DateiRef) => r.pfad.split('/').pop() || r.pfad;

export function pruefeBildStaende(o: {
  refs: unknown[];
  verb: 'entscheidung' | 'abnahme';
  /** The request's own global state (Abnahme: `commit` or `ohneStand`; a decision: only `ohneStand`). */
  commit?: AnfrageCommit;
  ohneStand?: { grund: string };
  /** What to say for a picture without any state. */
  pflichtFehler: string;
  /** `stand_pflicht` of board.json (board-stand-pflicht.ts); false: a picture without a state is allowed (a state that IS sent is still checked). Default true. */
  pflicht?: boolean;
}): BildStaendePruefung | { error: string } {
  const refs: BoardRef[] = [];
  for (const raw of o.refs) {
    const n = normalizeRef(raw, 'strikt');
    if ('error' in n) return n;
    refs.push(n);
  }
  const bilder = refs.filter((r): r is DateiRef => r.art === 'datei');
  // Which pictures the request itself covers: the ONE rule of board-anfrage-stand.ts (a `commit` covers only when no picture has its own state, K15).
  const ungedeckt = new Set(bilderOhneStand(refs, { commit: o.commit, ohneStand: o.ohneStand }));
  for (const b of bilder) {
    const eigen = !!b.stand || !!b.ohneStand;
    const global = !!o.commit || !!o.ohneStand;
    // A picture without a stored copy is not counted by the rule (as before): the request's own commit / reason covers it.
    const fehlt = b.kopie ? ungedeckt.has(b.kopie.id) : !global;
    if (!eigen && fehlt && o.pflicht !== false) return { error: `${o.pflichtFehler} (Bild: ${name(b)})` };
    if (b.stand && o.commit && !b.stand.sha.startsWith(o.commit.sha) && !o.commit.sha.startsWith(b.stand.sha))
      return {
        error: `${o.verb}: the commit (${o.commit.sha.slice(0, 7)}) and the state of picture ${name(b)} (${b.stand.sha.slice(0, 7)}) contradict each other`,
      };
    if (b.stand && o.ohneStand)
      return { error: `${o.verb}: picture ${name(b)} has a state, but the ${o.verb} says it has no code (ohneStand)` };
    // A decision has no field of its own for a global state: its reason goes to the pictures that have none.
    if (o.verb === 'entscheidung' && !eigen && o.ohneStand) b.ohneStand = o.ohneStand;
  }
  // A state of the whole only when EVERY picture has one (switch off: a picture without it is shown as "Stand fehlt", the whole has none).
  const alleGedeckt = bilder.every((b) => !!b.stand || !!b.ohneStand);
  return { refs, stand: alleGedeckt ? ereignisStand(refs) : null };
}

/**
 * Nachtrag 6: which picture of a decision belongs to which option. Every id (`optionen[].bilder`, `ohneOption`) must be a copy this entry names;
 * the same picture under an option AND under "no option" is a contradiction (K16); with TWO OR MORE pictures every picture must be named by an
 * option or by `ohneOption` (with one picture the mapping is optional). It has nothing to do with the state of a picture and holds when the
 * switch `stand_pflicht` is off. Returns an error text or null.
 */
export function pruefeOptionBilder(o: { optionen: unknown; ohneOption: unknown; refs: BoardRef[] }): string | null {
  const bilder = o.refs.filter((r): r is DateiRef => r.art === 'datei' && !!r.kopie);
  const ids = new Set(bilder.map((b) => b.kopie!.id));
  const liste = (v: unknown, wo: string): string[] | { error: string } => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return { error: `${wo}: a list of copy ids` };
    const bad = v.find((x) => !ids.has(x));
    return bad === undefined ? v : { error: `${wo}: ${String(bad).slice(0, 40)} is not a copy this decision names` };
  };
  const unterOption = new Set<string>();
  for (const opt of Array.isArray(o.optionen) ? o.optionen : []) {
    const x = (opt ?? {}) as { key?: unknown; bilder?: unknown };
    const l = liste(x.bilder, `option ${String(x.key)}: bilder`);
    if ('error' in l) return l.error;
    for (const id of l) unterOption.add(id);
  }
  const ohne = liste(o.ohneOption, 'ohneOption');
  if ('error' in ohne) return ohne.error;
  const name = (id: string) =>
    bilder
      .find((b) => b.kopie!.id === id)!
      .pfad.split('/')
      .pop() ?? id;
  const beides = ohne.filter((id) => unterOption.has(id));
  if (beides.length) return `${beides.map(name).join(', ')}: a picture belongs to an option OR to no option, not both`;
  // BK 7fcac22d (F1): from the FIRST picture on (a decision with a picture says which option it belongs to, or that it belongs to none).
  if (bilder.length >= 1) {
    const frei = bilder.filter((b) => !unterOption.has(b.kopie!.id) && !ohne.includes(b.kopie!.id));
    if (frei.length)
      return `${frei.map((b) => b.pfad.split('/').pop()).join(', ')}: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei> (gehört zu keiner Option)`;
  }
  return null;
}
