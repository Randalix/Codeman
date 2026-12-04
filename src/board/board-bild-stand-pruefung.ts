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
import { ereignisStand } from './board-anfrage-stand.js';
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
}): BildStaendePruefung | { error: string } {
  const refs: BoardRef[] = [];
  for (const raw of o.refs) {
    const n = normalizeRef(raw, 'strikt');
    if ('error' in n) return n;
    refs.push(n);
  }
  const bilder = refs.filter((r): r is DateiRef => r.art === 'datei');
  for (const b of bilder) {
    const eigen = !!b.stand || !!b.ohneStand;
    const global = !!o.commit || !!o.ohneStand;
    if (!eigen && !global) return { error: `${o.pflichtFehler} (Bild: ${name(b)})` };
    if (b.stand && o.commit && !b.stand.sha.startsWith(o.commit.sha) && !o.commit.sha.startsWith(b.stand.sha))
      return {
        error: `${o.verb}: the commit (${o.commit.sha.slice(0, 7)}) and the state of picture ${name(b)} (${b.stand.sha.slice(0, 7)}) contradict each other`,
      };
    if (b.stand && o.ohneStand)
      return { error: `${o.verb}: picture ${name(b)} has a state, but the ${o.verb} says it has no code (ohneStand)` };
    // A decision has no field of its own for a global state: its reason goes to the pictures that have none.
    if (o.verb === 'entscheidung' && !eigen && o.ohneStand) b.ohneStand = o.ohneStand;
  }
  return { refs, stand: ereignisStand(refs) };
}
