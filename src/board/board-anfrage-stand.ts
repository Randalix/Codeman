/**
 * @fileoverview The state ("Stand") an approval is about (downstream, Randalix fork; Pflicht-Stand, abnahme-sha-pflicht-plan.md; Stand-Sperren
 * S2a, stand-sperren-s2-plan-nachtrag-*.md), derived when it is READ and never stored again: a Joe click (`abnahme` / `nachbessern`)
 * carries its request's id (`anfrageId`), a check-point verdict (`urteil`) names the request (`ref`), and the request carries `commit`,
 * `ohneStand` or, for pictures of several states, `stand` (made by the server) with the states on its pictures. Also: the one rule that
 * turns the states of a decision's or request's pictures into the state of the whole (`ereignisStand`). Pure.
 *
 *   { sha, branch, repo, devRef, inDev, geprueftAm }   the commit the agent's own git named (a request with `--sha`)
 *   { ohneStand: "<Grund>" }                            a request for something without code
 *   { mehrere: true, bilder: [...] }                    pictures of SEVERAL states: each picture's own state is in `bilder`
 *   { ohneStand: { mehrere: true }, bilder: [...] }     pictures without code, with different reasons
 *   null                                                "Stand unklar": an old request, or a click that names no request
 *
 * Nothing is guessed: a click without `anfrageId` (from before the id was recorded) is `null`, never "the request before it".
 * A request is never changed (the protocol is append-only; a new version is a new entry with a new id, and the click names the id Joe
 * saw), so the state a click inherits through its id stays the one he saw.
 *
 * @module board/board-anfrage-stand
 */
import type { AnfrageCommit, BildStand, BoardAnfrage, BoardEntry, BoardRef, EreignisStand } from './board-store.js';

/** One picture's own state as the exports and the pages show it. */
export interface BildStandZeile {
  datei: string;
  kopie: string | null;
  stand: BildStand | { ohneStand: string };
}

export type AnfrageStand =
  | AnfrageCommit
  | { ohneStand: string }
  | { mehrere: true; bilder: BildStandZeile[] }
  | { ohneStand: { mehrere: true }; bilder: BildStandZeile[] }
  | null;

type DateiRef = Extract<BoardRef, { art: 'datei' }>;

/** The pictures of an entry that carry their own state (or their own "no code"), in the entry's order. */
export function bilderMitStand(refs: readonly BoardRef[] | undefined): BildStandZeile[] {
  return (refs ?? [])
    .filter((r): r is DateiRef => r.art === 'datei' && (!!r.stand || !!r.ohneStand))
    .map((r) => ({
      datei: r.pfad.split('/').pop() || r.pfad,
      kopie: r.kopie?.id ?? null,
      stand: r.stand ?? { ohneStand: r.ohneStand!.grund },
    }));
}

/** The fields that make two states "the same state" (not the picture's own hash or the rest of its sidecar). */
const gleich = (a: BildStand, b: BildStand): boolean =>
  a.sha === b.sha &&
  a.head_sha === b.head_sha &&
  a.branch === b.branch &&
  a.repo === b.repo &&
  a.dirty === b.dirty &&
  a.patch_sha256 === b.patch_sha256;

/**
 * The state of a decision or request as a whole, made from its pictures (the server does this; nothing a client says about it counts):
 * all pictures in the same state = that state (without the picture's own hash and extras); all without code with ONE reason = that reason;
 * all without code with different reasons = `{ ohneStand: { mehrere: true } }` (a real reason that reads "mehrere" stays a reason, K10);
 * anything else = `{ mehrere: true }`. Null without any picture that has a state.
 */
export function ereignisStand(refs: readonly BoardRef[] | undefined): EreignisStand | null {
  const bilder = (refs ?? []).filter((r): r is DateiRef => r.art === 'datei' && (!!r.stand || !!r.ohneStand));
  if (!bilder.length) return null;
  const mit = bilder.filter((r) => r.stand);
  const ohne = bilder.filter((r) => !r.stand);
  if (!ohne.length) {
    const [erste, ...rest] = mit.map((r) => r.stand!);
    if (rest.every((x) => gleich(erste, x))) {
      const { bild_sha256: _b, extra: _e, ...gemeinsam } = erste;
      return gemeinsam;
    }
    return { mehrere: true };
  }
  if (!mit.length) {
    const gruende = new Set(ohne.map((r) => r.ohneStand!.grund));
    return gruende.size === 1 ? { ohneStand: { grund: [...gruende][0] } } : { ohneStand: { mehrere: true } };
  }
  return { mehrere: true };
}

/** What of a request covers its pictures as a whole: its own `commit` (`--sha`) or its own `ohneStand` (the agent said "no code" for all). */
export type AnfrageDeckung = { commit?: unknown; ohneStand?: { grund?: string } | unknown } | null | undefined;

/**
 * The ONE rule "which picture has no state and nothing covers it" (Stand fehlt je Bild; stand-fehlt-je-bild-plan.md, Nachtrag 1 W1/K15):
 * the copy ids of the pictures that are stored copies (a `datei` ref with a copy) with neither their own `stand` nor their own `ohneStand`
 * and that the REQUEST does not cover. Covered only by what the request itself says:
 *   - `anfrage.ohneStand` covers every such picture ("no code" for the whole request, an act of the agent);
 *   - `anfrage.commit` covers them ONLY when NO picture of the request has its own `stand`: since Fix S2a-1 a real `--sha` gives each picture its
 *     own state (quelle git), so a commit next to a picture with its own state was made from the OTHER pictures and covers nothing (old
 *     Gang-2 data, a commit and no picture state, stays covered).
 * A state made from the pictures (`stand` of the decision or request) never covers. A decision has no request state (`anfrage` left out).
 */
export function bilderOhneStand(refs: readonly BoardRef[] | undefined, anfrage?: AnfrageDeckung): string[] {
  const alle = (refs ?? []).filter((r): r is DateiRef => r.art === 'datei');
  const offen = alle.filter((r) => !!r.kopie && !r.stand && !r.ohneStand);
  if (!offen.length) return [];
  const a = (anfrage ?? {}) as { commit?: unknown; ohneStand?: unknown };
  if (a.ohneStand) return [];
  if (a.commit && !alle.some((r) => !!r.stand)) return [];
  return offen.map((r) => r.kopie!.id);
}

/**
 * The refs as a PAGE gets them: every `datei` ref with a copy carries `standFehlt` (true or false, by `bilderOhneStand`), worked out on delivery and
 * never stored (a copy of the ref; the stored one is not touched). "No field" then only means an old server (the page falls back to its own rule).
 */
export function mitStandFehlt<T extends BoardRef>(
  refs: readonly T[] | undefined,
  anfrage?: AnfrageDeckung
): (T | (T & { standFehlt: boolean }))[] | undefined {
  if (!refs) return undefined;
  const fehlt = new Set(bilderOhneStand(refs, anfrage));
  return refs.map((r) =>
    r.art === 'datei' && (r as DateiRef).kopie ? { ...r, standFehlt: fehlt.has((r as DateiRef).kopie!.id) } : r
  );
}

/** The state of one request (`anfrage` of its entry; `refs` are the entry's pictures). */
export function standVonAnfrage(
  a: Pick<BoardAnfrage, 'commit' | 'ohneStand' | 'stand'> | null | undefined,
  refs?: readonly BoardRef[]
): AnfrageStand {
  if (a?.commit) {
    const c = a.commit;
    return { sha: c.sha, branch: c.branch, repo: c.repo, devRef: c.devRef, inDev: c.inDev, geprueftAm: c.geprueftAm };
  }
  if (a?.ohneStand?.grund) return { ohneStand: a.ohneStand.grund };
  const s = a?.stand;
  if (s && 'mehrere' in s) return { mehrere: true, bilder: bilderMitStand(refs) };
  if (s && 'ohneStand' in s && 'mehrere' in s.ohneStand)
    return { ohneStand: { mehrere: true }, bilder: bilderMitStand(refs) };
  if (s && 'ohneStand' in s && 'grund' in s.ohneStand) return { ohneStand: s.ohneStand.grund };
  // The one state of all pictures: the picture's own state without its own hash and extras (what `ereignisStand` made of it).
  if (s && 'sha' in s) return s;
  return null;
}

/** The state of the request an id names, among the entries of a card; `null` for no id or an id that names no request of the card. */
export function standZuAnfrageId(
  entries: readonly Pick<BoardEntry, 'id' | 'station' | 'anfrage' | 'refs'>[],
  anfrageId: string | undefined | null
): AnfrageStand {
  if (!anfrageId) return null;
  const an = entries.find((e) => e.station === 'anfrage' && e.id === anfrageId);
  return standVonAnfrage(an?.anfrage, an?.refs);
}

/** The short text of a state for one line: `abc1234`, `kein Code-Stand: <Grund>`, `mehrere Stände` or `Stand unklar`. */
export function standKurz(s: AnfrageStand): string {
  if (!s) return 'Stand unklar';
  if ('mehrere' in s) return 'mehrere Stände (je Bild)';
  if ('ohneStand' in s)
    return typeof s.ohneStand === 'string' ? `kein Code-Stand: ${s.ohneStand}` : 'kein Code-Stand (je Bild)';
  return s.sha.slice(0, 7);
}
