/**
 * @fileoverview Page layout of an area's milestones, read from board.json (page builder G0a; downstream, Randalix
 * fork; seitenbaukasten-plan.md §4.1).
 *
 * `bereiche[].seite` is a list of sections, each naming a building block of the page (`baustein`) with a few options:
 *
 *   { "baustein": "bilder", "anordnung": "tafel" }, { "baustein": "merkmale", "felder": ["fahrbahn"] },
 *   { "baustein": "mehr", "inhalt": ["karten", "fragen"] }
 *
 * `seiteOf()` is the ONE place that turns that raw list into what the browser gets. Everything in board.json is
 * foreign input: the block must be on the list, options go through a whitelist (anything else is dropped without a
 * word), texts are short single lines. A wrong SECTION falls away on its own, with a warning; only when no section is
 * left the page falls back to the standard page (`null`). Nothing here reads a file or a path: board.json only picks
 * from what the code brings along.
 *
 * Every section has a unique `id` (`bilder`, `bilder-2`, …): the jump bar, the DOM ids, the observer and the address
 * `#/p/<key>/<section>` all use it. What stands as its own section is not built a second time inside `mehr`.
 */

import { KAPITEL_PUNKT_RE, type MsFeldDef } from './board-ms-info.js';

/** The blocks a page may be made of. `kopf` and `mehr` at most once. */
export const SEITE_BAUSTEINE = [
  'kopf',
  'jetzt',
  'bilder',
  'merkmale',
  'kinder',
  'unterpunkte',
  'karten',
  'fragen',
  'bezuege',
  'verlauf',
  'chat',
  'rechte',
  'mehr',
  // Level page (G1): the map with its layers, the level concept, the key data.
  'karte',
  'konzept',
  'eckdaten',
  // G2b: the family of a type (its parent type's common rules and its siblings as tiles).
  'familie',
  // Road type page (G2c): the cross-section drawn from the profile, and where the type is in the game.
  'zeichnung',
  'imspiel',
  // F2 (Paket C-1): the cards at a point with their working light and progress line.
  'arbeit',
  // C-2 (C3c): the chapter's "Anweisung an das Kapitel": Joe's input and the instructions so far.
  'anweisung',
] as const;
export type SeiteBaustein = (typeof SEITE_BAUSTEINE)[number];

/** What `mehr` may hold: the old sections of the point page. */
export const SEITE_MEHR_INHALT = [
  'jetzt',
  'unterpunkte',
  'karten',
  'fragen',
  'bezuege',
  'verlauf',
  'chat',
  'rechte',
] as const;
/** `mehr` without `inhalt` holds these (less those that already stand as their own section). */
export const SEITE_MEHR_STANDARD = ['karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'] as const;
/**
 * Blocks that may stand only once on a page: `kopf` and `mehr`, and the old sections of the point page, which are built
 * by `_boardPunkt_<id>` with fixed element ids (a second one would double the ids, the chat field, the history load).
 * Only `bilder`, `merkmale` and `kinder` may repeat.
 */
const SEITE_EINMAL: ReadonlySet<SeiteBaustein> = new Set<SeiteBaustein>([
  'kopf',
  'mehr',
  'jetzt',
  'unterpunkte',
  'karten',
  'fragen',
  'bezuege',
  'verlauf',
  'chat',
  'rechte',
  // G1-2: the three level blocks stand once (their parts hang together: hover, jump, layers).
  'karte',
  'konzept',
  'eckdaten',
  // G2b: one family section per page.
  'familie',
  // G2c: once per page (a drawing and a list of places)
  'zeichnung',
  'imspiel',
  'arbeit',
  'anweisung',
]);
export const SEITE_ANORDNUNG = ['raster', 'tafel'] as const;
export type SeiteAnordnung = (typeof SEITE_ANORDNUNG)[number];

export const MAX_SEITE_ABSCHNITTE = 12;
export const MAX_SEITE_TITEL = 40;
export const MAX_SEITE_FELDER = 10;
const MAX_WARNUNGEN = 20;

export interface SeitenAbschnitt {
  /** Unique on the page: the block's name, `-2`, `-3` for repeats. */
  id: string;
  baustein: SeiteBaustein;
  titel?: string;
  /** `merkmale`: only these fields, in this order. */
  felder?: string[];
  /** `bilder`: the arrangement; absent = `raster`. */
  anordnung?: SeiteAnordnung;
  /** `mehr`: what it holds, in this order (always set by `seiteOf`). */
  inhalt?: string[];
  /** `bilder`: sorted by metre on the route, numbered for the map (the level page); absent = in the order they were given. */
  sortiert?: 'm';
  /** `kopf`: `false` = no jump bar, one column (the level page's layout); absent = jump bar and chips. */
  leiste?: false;
  /** `kopf`: `look` = the point carries a look stage (G2a): a pill, the approval button, marks at the pictures. */
  stand?: 'look';
  /** `kopf` with `stand: 'look'`: `nur-unterpunkte` = only sub-points carry the stage, a milestone of the area does not (the matrix "Abgenommener Stand"). */
  look?: 'nur-unterpunkte';
  /** `zeichnung`: which drawing; only `querschnitt` (the road's cross-section) is known (absent = `querschnitt`). */
  art?: 'querschnitt';
}

export interface SeiteErgebnis {
  seite: SeitenAbschnitt[] | null;
  warnungen: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const istSteuer = (ch: string): boolean => {
  const c = ch.charCodeAt(0);
  return c < 32 || (c >= 127 && c <= 159);
};
const ohneSteuer = (t: string): string => [...t].map((ch) => (istSteuer(ch) ? ' ' : ch)).join('');

/** A piece of board.json text for a warning: one line, at most 80 characters. */
const zeig = (v: unknown): string => {
  const t = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  const kurz = ohneSteuer(t).slice(0, 80);
  return t.length > 80 ? `${kurz}…` : kurz;
};

/** A short single line of text (control characters refuse it), at most `MAX_SEITE_TITEL`; null = unusable. */
function titelOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t || [...t].some(istSteuer)) return null;
  return t.slice(0, MAX_SEITE_TITEL);
}

/**
 * The page of an area from its raw `seite`. `felder`: the area's profile fields (what `merkmale.felder` may name).
 * Returns `seite: null` for no list, an empty one, or when no section survives (the latter with a warning).
 */
export function seiteOf(raw: unknown, felder: readonly Pick<MsFeldDef, 'key'>[]): SeiteErgebnis {
  const warnungen: string[] = [];
  const warn = (t: string) => {
    if (warnungen.length < MAX_WARNUNGEN) warnungen.push(t);
  };
  if (raw === undefined || raw === null) return { seite: null, warnungen };
  // G1: a template name ("standard", "level") stands for a fixed list; it goes through the same check as a list.
  if (typeof raw === 'string') {
    const name = raw.trim().toLowerCase();
    // Own keys only: a board.json must not reach `constructor` or `__proto__`.
    if (Object.hasOwn(SEITE_VORLAGEN, name)) return seiteOf(SEITE_VORLAGEN[name], felder);
    warn(`seite: unbekannte Vorlage ${zeig(raw)}, Standardseite`);
    return { seite: null, warnungen };
  }
  if (!Array.isArray(raw)) {
    warn(`seite: keine Liste (${zeig(raw)}), Standardseite`);
    return { seite: null, warnungen };
  }
  if (!raw.length) return { seite: null, warnungen };
  let liste: unknown[] = raw;
  if (liste.length > MAX_SEITE_ABSCHNITTE) {
    warn(`seite: ${liste.length} Abschnitte, nur die ersten ${MAX_SEITE_ABSCHNITTE} zählen`);
    liste = liste.slice(0, MAX_SEITE_ABSCHNITTE);
  }
  const bekannt = new Set(felder.map((f) => f.key));
  const roh: { a: Omit<SeitenAbschnitt, 'id'>; inhaltRoh?: unknown }[] = [];
  const gesehen = new Set<string>();
  for (const [i, e] of liste.entries()) {
    if (!isObj(e) || typeof e.baustein !== 'string' || !(SEITE_BAUSTEINE as readonly string[]).includes(e.baustein)) {
      warn(`seite[${i}]: unbekannter Baustein ${zeig(isObj(e) ? e.baustein : e)}, Abschnitt fällt weg`);
      continue;
    }
    const baustein = e.baustein as SeiteBaustein;
    // G2c: a drawing of a kind the code does not know falls away with a warning (nothing is guessed).
    if (baustein === 'zeichnung' && e.art !== undefined && e.art !== 'querschnitt') {
      warn(`seite[${i}]: zeichnung art ${zeig(e.art)} unbekannt (nur querschnitt), Abschnitt fällt weg`);
      continue;
    }
    if (SEITE_EINMAL.has(baustein) && gesehen.has(baustein)) {
      warn(`seite[${i}]: ${baustein} steht nur einmal, der zweite fällt weg`);
      continue;
    }
    gesehen.add(baustein);
    const a: Omit<SeitenAbschnitt, 'id'> = { baustein };
    if (e.titel !== undefined) {
      const t = titelOf(e.titel);
      if (t) a.titel = t;
      else warn(`seite[${i}]: titel unbrauchbar (${zeig(e.titel)}), ohne Titel`);
    }
    if (baustein === 'merkmale' && e.felder !== undefined) {
      const eingang = Array.isArray(e.felder) ? e.felder : [];
      if (!Array.isArray(e.felder)) warn(`seite[${i}]: felder ist keine Liste, alle Felder`);
      const ok: string[] = [];
      for (const f of eingang.slice(0, MAX_SEITE_FELDER)) {
        if (typeof f === 'string' && bekannt.has(f)) {
          if (!ok.includes(f)) ok.push(f);
        } else warn(`seite[${i}]: Feld ${zeig(f)} gehört nicht zum Bereich, fällt weg`);
      }
      if (ok.length) a.felder = ok;
      else if (Array.isArray(e.felder)) warn(`seite[${i}]: kein gültiges Feld in felder, alle Felder`);
    }
    if (baustein === 'bilder' && e.anordnung !== undefined) {
      if ((SEITE_ANORDNUNG as readonly unknown[]).includes(e.anordnung)) a.anordnung = e.anordnung as SeiteAnordnung;
      else warn(`seite[${i}]: anordnung ${zeig(e.anordnung)} unbekannt, Standard raster`);
    }
    // G1: `sortiert` only at `bilder` and only 'm'; `leiste` only at `kopf` and only `false`. Anything else is dropped.
    if (baustein === 'bilder' && e.sortiert === 'm') a.sortiert = 'm';
    if (baustein === 'kopf' && e.leiste === false) a.leiste = false;
    // G2a: `stand` only at `kopf` and only 'look'; another value is a warning and the option falls away.
    if (baustein === 'kopf' && e.stand !== undefined) {
      if (e.stand === 'look') a.stand = 'look';
      else warn(`seite[${i}]: stand ${zeig(e.stand)} unbekannt, ohne Stand`);
    }
    // `look` only at `kopf`, only with `stand: "look"` and only 'nur-unterpunkte'; another value falls away with a warning.
    if (baustein === 'kopf' && e.look !== undefined) {
      if (e.look !== 'nur-unterpunkte')
        warn(`seite[${i}]: look ${zeig(e.look)} unbekannt (nur nur-unterpunkte), ohne Option`);
      else if (a.stand !== 'look') warn(`seite[${i}]: look nur zusammen mit stand "look", ohne Option`);
      else a.look = 'nur-unterpunkte';
    }
    if (baustein === 'zeichnung') a.art = 'querschnitt';
    roh.push({ a, ...(baustein === 'mehr' ? { inhaltRoh: e.inhalt } : {}) });
  }
  if (!roh.length) {
    warn('seite: kein gültiger Abschnitt, Standardseite');
    return { seite: null, warnungen };
  }
  // Unique section ids: the first of a block keeps its name, repeats get -2, -3 …
  const zaehler = new Map<string, number>();
  const seite: SeitenAbschnitt[] = roh.map(({ a }) => {
    const n = (zaehler.get(a.baustein) ?? 0) + 1;
    zaehler.set(a.baustein, n);
    return { id: n === 1 ? a.baustein : `${a.baustein}-${n}`, ...a };
  });
  // What stands as its own section is not built a second time inside `mehr`.
  const oben = new Set(seite.filter((a) => a.baustein !== 'mehr').map((a) => a.baustein as string));
  for (const [i, r] of roh.entries()) {
    if (r.a.baustein !== 'mehr') continue;
    seite[i].inhalt = mehrInhalt(r.inhaltRoh, oben, (t) => warn(`seite[${i}]: ${t}`));
  }
  return { seite, warnungen };
}

/** The contents of a `mehr` block: the named ones (known, once, not already on top) or the standard set less those on top. */
function mehrInhalt(raw: unknown, oben: ReadonlySet<string>, warn: (t: string) => void): string[] {
  if (raw === undefined) return SEITE_MEHR_STANDARD.filter((x) => !oben.has(x));
  if (!Array.isArray(raw)) {
    warn('inhalt ist keine Liste, Standardinhalt');
    return SEITE_MEHR_STANDARD.filter((x) => !oben.has(x));
  }
  const out: string[] = [];
  for (const x of raw.slice(0, SEITE_MEHR_INHALT.length)) {
    if (typeof x !== 'string' || !(SEITE_MEHR_INHALT as readonly string[]).includes(x))
      warn(`inhalt ${zeig(x)} unbekannt, fällt weg`);
    else if (oben.has(x)) warn(`inhalt ${x} steht schon oben auf der Seite, fällt aus mehr weg`);
    else if (!out.includes(x)) out.push(x);
  }
  return out;
}

/**
 * The templates a board.json `seite` may name instead of a list (G1), in ONE place. `standard` is the standard page,
 * `level` the level page: no jump bar (one column), the map, the pictures sorted by metre, the concept, the key data,
 * and the old sections folded into `mehr`. The level template has no `jetzt` and no `merkmale`: today's level page
 * shows neither.
 */
const VORLAGE_STANDARD_ROH: readonly Record<string, unknown>[] = [
  { baustein: 'kopf' },
  { baustein: 'arbeit' },
  { baustein: 'jetzt' },
  { baustein: 'bilder' },
  { baustein: 'merkmale' },
  { baustein: 'kinder' },
  { baustein: 'unterpunkte' },
  { baustein: 'mehr' },
];

export const SEITE_VORLAGEN: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  standard: VORLAGE_STANDARD_ROH,
  // Q1 (5): the standard page with ONE addition, derived from `standard` in this one place (a later change to `standard` works here too):
  // the `kopf` carries the look stage, for sub-points only. An area that shows the matrix "Abgenommener Stand" names it instead of a copy.
  'standard-look': VORLAGE_STANDARD_ROH.map((a) =>
    a.baustein === 'kopf' ? { ...a, stand: 'look', look: 'nur-unterpunkte' } : a
  ),
  level: [
    { baustein: 'kopf', leiste: false },
    { baustein: 'arbeit' },
    { baustein: 'karte' },
    { baustein: 'bilder', sortiert: 'm' },
    { baustein: 'konzept' },
    { baustein: 'eckdaten' },
    { baustein: 'mehr', inhalt: ['karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'] },
  ],
  // C-2 (C3a): the chapter page: the notes (concept, story), the instruction field, the work, the levels below, the pictures.
  kapitel: [
    { baustein: 'kopf' },
    { baustein: 'merkmale' },
    { baustein: 'anweisung' },
    { baustein: 'arbeit' },
    { baustein: 'kinder' },
    { baustein: 'bilder' },
    { baustein: 'mehr' },
  ],
};

/** A level point: `lv-07` (a number, two digits); only this key has a level map and a level concept. */
export const LEVEL_PUNKT_RE = /^lv-\d{2}$/;
/** A collection point of levels: `lv-6-10`, `lv-11-14`. It shows an overview of its levels and carries no map. */
export const SAMMELPUNKT_RE = /^lv-\d{1,2}-\d{1,2}$/;

const VORLAGE_STANDARD: readonly SeitenAbschnitt[] = (() => {
  const r = seiteOf('standard', []).seite;
  return r ?? [];
})();
const VORLAGE_LEVEL: readonly SeitenAbschnitt[] = (() => {
  const r = seiteOf('level', []).seite;
  return r ?? [];
})();
const VORLAGE_KAPITEL: readonly SeitenAbschnitt[] = (() => {
  const r = seiteOf('kapitel', []).seite;
  return r ?? [];
})();

/**
 * THE rule which page a point gets (G1; the browser has its twin `boardSeiteFuer` in board-seite-ui.js, a test holds
 * them together): a collection point always the standard page (G1-W1: its comments must not take `karte`/`konzept`, and
 * its display has its own overview); else the area's valid `seite`; else, as a TRANSITION, a level point `lv-NN` the
 * template `level`, so level pages look the same whether the board.json script runs before or after the code; else the
 * standard page. The transition line is meant to go once every level area names its page: removal only after talking to
 * the owner (a test holds exactly this line).
 */
export function seiteFuer(key: string, seite: readonly SeitenAbschnitt[] | null): readonly SeitenAbschnitt[] {
  return mitArbeit(seiteOhnePflicht(key, seite));
}

function seiteOhnePflicht(key: string, seite: readonly SeitenAbschnitt[] | null): readonly SeitenAbschnitt[] {
  if (SAMMELPUNKT_RE.test(key)) return VORLAGE_STANDARD;
  // C-2 (C3a): a chapter `kap-N` always has the chapter page (like a collection point: before the area's own page).
  if (KAPITEL_PUNKT_RE.test(key)) return VORLAGE_KAPITEL;
  if (seite && seite.length) return seite;
  if (LEVEL_PUNKT_RE.test(key)) return VORLAGE_LEVEL; // TRANSITION (G1): remove only after talking to the owner
  return VORLAGE_STANDARD;
}

/**
 * D (K2): THE one place that puts "Arbeit jetzt" on every point page: a page without the block gets it directly under `kopf` (at
 * the top when there is no `kopf`), like a required line; board.json is never written. The browser has its twin
 * (`boardMitArbeit`); a test holds them together.
 */
export function mitArbeit(seite: readonly SeitenAbschnitt[]): readonly SeitenAbschnitt[] {
  if (seite.some((a) => a.baustein === 'arbeit')) return seite;
  const ids = new Set(seite.map((a) => a.id));
  let id = 'arbeit';
  for (let i = 2; ids.has(id); i++) id = `arbeit-${i}`;
  const nach = seite.findIndex((a) => a.baustein === 'kopf') + 1;
  return [...seite.slice(0, nach), { id, baustein: 'arbeit' }, ...seite.slice(nach)];
}

/** Whether a page has the block `familie` (G2b). */
export function seiteHatFamilie(seite: readonly SeitenAbschnitt[]): boolean {
  return seite.some((a) => a.baustein === 'familie');
}

/** Whether a page has a block of this kind (the server asks it for what a point's answer carries, G2c). */
export function seiteHat(seite: readonly SeitenAbschnitt[], baustein: SeiteBaustein): boolean {
  return seite.some((a) => a.baustein === baustein);
}

/** Whether the page's look stage is for sub-points only (`kopf.look: 'nur-unterpunkte'`). */
export function seiteLookNurUnterpunkte(seite: readonly SeitenAbschnitt[]): boolean {
  return seite.some((a) => a.baustein === 'kopf' && a.stand === 'look' && a.look === 'nur-unterpunkte');
}

/**
 * THE rule whether a point of kind `art` (`meilenstein`, `unterpunkt`, …) has a look stage on this page: the page carries one
 * (`kopf.stand: "look"`), and with `look: 'nur-unterpunkte'` only a sub-point does. The rule hangs on the kind, not on "has a parent".
 */
export function seiteLookFuer(seite: readonly SeitenAbschnitt[], art: string): boolean {
  return seiteHatLook(seite) && (!seiteLookNurUnterpunkte(seite) || art === 'unterpunkt');
}

/** Whether a page carries the look stage (G2a): a `kopf` block with `stand: "look"`. */
export function seiteHatLook(seite: readonly SeitenAbschnitt[]): boolean {
  return seite.some((a) => a.baustein === 'kopf' && a.stand === 'look');
}

/**
 * The standard page (an area without a valid `seite`): ONE description, the template `standard` of `SEITE_VORLAGEN`, resolved
 * (B5): this constant is derived from it, like the list `seiteFuer` hands out. The browser keeps its twin in board-seite-ui.js
 * (`BOARD_SEITE_STANDARD`); test/board-seite-ui.test.ts compares the two.
 */
export const STANDARD_SEITE: readonly SeitenAbschnitt[] = VORLAGE_STANDARD;
