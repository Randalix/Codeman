/**
 * @fileoverview A board card's own state (Stufe 1, "Board = Wahrheit"; downstream, Randalix fork).
 *
 * A card the board owns starts with one `karte` head line; its state is DERIVED from later lines,
 * newest wins (the protocol doubles as the audit):
 *
 *   karte       {titel, abt, art, ns?, tw?, tags?, nurLesen?}   exactly once, first
 *   status      {wert: neu|aktiv|wartet|fertig|geparkt, grund?, ohneChips?}
 *   zustaendig  {session|null, name}
 *   braucht     {add[], del[]}   other cards (full uuids) this one waits for
 *   tags        {add[], del[]}
 *   bearbeitet  {titel?, text?, abt?, alt: {…}}   an edit (Joe 30.11.: change old cards instead of new ones);
 *               the line keeps the old version, so the protocol shows both
 *   geloescht   {grund}   the card is gone from lists, tree and counts; its lines stay (never after Joe's
 *               answer or approval)
 *
 * A card without a head is still a Taskwarrior card: these lines are refused there until the
 * import gives it one. An imported finished card (`nurLesen`) takes none of them either.
 */

/** Same as board-store's UUID_RE; kept here so board-store can import this module without a cycle. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const KARTE_STATIONS = ['karte', 'status', 'zustaendig', 'braucht', 'tags', 'bearbeitet', 'geloescht'] as const;
export type KarteStation = (typeof KARTE_STATIONS)[number];
export const KARTE_STATION_SET: ReadonlySet<string> = new Set(KARTE_STATIONS);

export const STATUS_WERTE = ['neu', 'aktiv', 'wartet', 'fertig', 'geparkt'] as const;
export type StatusWert = (typeof STATUS_WERTE)[number];

/** ntask's chip tags: `fertig` needs all of them, or a reason (`--ohne-chips`), as `ntask done`. */
export const CHIPS = ['plan', 'impl', 'tests', 'commit', 'review', 'wiki'] as const;
/** Tags nobody removes (as in the wrapper). */
export const FESTE_TAGS: ReadonlySet<string> = new Set(['agent', 'joe', 'geparkt']);
/** Set or removed only by a click in the board (author null). */
export const JOE_TAGS: ReadonlySet<string> = new Set(['joe_ok']);

export const TAG_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const ABT_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const NS_RE = /^[0-9a-f]{8}$/;
export const MAX_TAGS = 30;
export const MAX_BRAUCHT = 50;
export const MAX_KARTE_TITEL = 200;
export const MAX_GRUND = 300;
/** The card's description (`board bearbeiten --text`). */
export const MAX_KARTE_TEXT = 2000;
/** State lines per card: their own pot, so a busy card never blocks its flow or comments. */
export const MAX_KARTE_LINES = 500;

export interface KarteKopf {
  titel: string;
  abt: string | null;
  art: 'task' | 'plan';
  /** ntask's idempotency hash: sha1(titel.casefold()|projekt)[:8]. */
  ns?: string;
  /** The Taskwarrior task this card came from (import), a reference only. */
  tw?: string;
  tags?: string[];
  /** A finished task imported from Taskwarrior: history, read only (comments and decisions still go). */
  nurLesen?: true;
}
export interface KarteStatus {
  wert: StatusWert;
  grund?: string;
  /** fertig without all chips: the reason given. */
  ohneChips?: string;
}
export interface KarteZustaendig {
  session: string | null;
  name: string;
}
export interface KarteDelta {
  add: string[];
  del: string[];
}
/** The fields an edit may change. */
export interface KarteFelder {
  titel?: string;
  text?: string;
  abt?: string;
}
/** An edit: the new values and, for the protocol, what they were before. */
export interface KarteBearbeitet extends KarteFelder {
  alt: { titel?: string; text?: string | null; abt?: string | null };
}
export interface KarteGeloescht {
  grund: string;
}

/** What a card's state lines add up to. */
export interface KarteZustand {
  kopf: KarteKopf;
  status: StatusWert;
  statusGrund: string | null;
  statusTs: string;
  /** When the card first became active, and when it last became fertig (null while not fertig). */
  startTs: string | null;
  fertigTs: string | null;
  zustaendig: KarteZustaendig | null;
  braucht: string[];
  tags: string[];
  /** The description (`board bearbeiten --text`), null while none. */
  text: string | null;
  /** Deleted (`board loeschen`): out of lists, tree and counts; the lines stay. */
  geloescht: { grund: string; ts: string; von: string | null } | null;
}

type Line = {
  station: string;
  ts: string;
  karte?: KarteKopf;
  status?: KarteStatus;
  zustaendig?: KarteZustaendig;
  braucht?: KarteDelta;
  tags?: KarteDelta;
  bearbeitet?: KarteBearbeitet;
  geloescht?: KarteGeloescht;
  autor?: { name: string } | null;
};

const str = (x: unknown): x is string => typeof x === 'string';
const oneLine = (x: string) => !/[\n\r\t]/.test(x);

export function normalizeKopf(raw: unknown): KarteKopf | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'karte needs its fields' };
  const r = raw as Record<string, unknown>;
  const titel = str(r.titel) ? r.titel.trim() : '';
  if (!titel || titel.length > MAX_KARTE_TITEL || !oneLine(titel))
    return { error: `karte.titel: one line, 1-${MAX_KARTE_TITEL} characters` };
  if (r.abt !== null && r.abt !== undefined && (!str(r.abt) || !ABT_RE.test(r.abt)))
    return { error: 'karte.abt must be a department key' };
  if (r.art !== 'task' && r.art !== 'plan') return { error: 'karte.art: task or plan' };
  const k: KarteKopf = { titel, abt: str(r.abt) ? r.abt : null, art: r.art };
  if (r.ns !== undefined) {
    if (!str(r.ns) || !NS_RE.test(r.ns)) return { error: 'karte.ns: 8 hex characters' };
    k.ns = r.ns;
  }
  if (r.tw !== undefined) {
    if (!str(r.tw) || !UUID_RE.test(r.tw)) return { error: 'karte.tw must be a task uuid' };
    k.tw = r.tw;
  }
  if (r.tags !== undefined) {
    const t = tagList(r.tags);
    if (!t) return { error: `karte.tags: at most ${MAX_TAGS} tags (a-z, 0-9, _ -)` };
    if (t.length) k.tags = t;
  }
  if (r.nurLesen === true) k.nurLesen = true;
  return k;
}

export function normalizeStatus(raw: unknown): KarteStatus | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'status needs a value' };
  const r = raw as Record<string, unknown>;
  if (!str(r.wert) || !(STATUS_WERTE as readonly string[]).includes(r.wert))
    return { error: `status: ${STATUS_WERTE.join(', ')}` };
  const s: KarteStatus = { wert: r.wert as StatusWert };
  for (const f of ['grund', 'ohneChips'] as const) {
    if (r[f] === undefined) continue;
    const v = r[f];
    if (!str(v) || !v.trim() || v.length > MAX_GRUND || !oneLine(v))
      return { error: `status.${f}: one line, 1-${MAX_GRUND} characters` };
    s[f] = v.trim();
  }
  if ((s.wert === 'wartet' || s.wert === 'geparkt') && !s.grund) return { error: `${s.wert} needs a reason` };
  return s;
}

export function normalizeZustaendig(raw: unknown): KarteZustaendig | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'zustaendig needs a session' };
  const r = raw as Record<string, unknown>;
  if (r.session !== null && (!str(r.session) || !UUID_RE.test(r.session)))
    return { error: 'zustaendig.session must be a session id or null' };
  if (!str(r.name) || !r.name.trim() || r.name.length > 80 || !oneLine(r.name))
    return { error: 'zustaendig.name: one line, 1-80 characters' };
  return { session: r.session as string | null, name: r.name.trim() };
}

export function normalizeDelta(raw: unknown, what: 'braucht' | 'tags'): KarteDelta | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: `${what} needs add or del` };
  const r = raw as Record<string, unknown>;
  const ok = what === 'braucht' ? (x: string) => UUID_RE.test(x) : (x: string) => TAG_RE.test(x);
  const max = what === 'braucht' ? MAX_BRAUCHT : MAX_TAGS;
  const list = (v: unknown): string[] | null =>
    v === undefined
      ? []
      : Array.isArray(v) && v.length <= max && v.every((x) => str(x) && ok(x))
        ? [...new Set(v as string[])]
        : null;
  const add = list(r.add);
  const del = list(r.del);
  if (!add || !del)
    return {
      error: what === 'braucht' ? `braucht: full card uuids, at most ${max}` : `tags: a-z, 0-9, _ -, at most ${max}`,
    };
  if (!add.length && !del.length) return { error: `${what} needs add or del` };
  if (add.some((x) => del.includes(x))) return { error: `${what}: the same one in add and del` };
  return { add, del };
}

/** An edit: at least one of titel, text, abt; `alt` is filled by the writer (route), checked for form only. */
export function normalizeBearbeitet(raw: unknown): KarteBearbeitet | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'bearbeitet needs titel, text or abt' };
  const r = raw as Record<string, unknown>;
  const out: KarteBearbeitet = { alt: {} };
  if (r.titel !== undefined) {
    const t = str(r.titel) ? r.titel.trim() : '';
    if (!t || t.length > MAX_KARTE_TITEL || !oneLine(t))
      return { error: `bearbeitet.titel: one line, 1-${MAX_KARTE_TITEL} characters` };
    out.titel = t;
  }
  if (r.text !== undefined) {
    const t = str(r.text) ? r.text.trim() : '';
    if (!t || t.length > MAX_KARTE_TEXT) return { error: `bearbeitet.text: 1-${MAX_KARTE_TEXT} characters` };
    out.text = t;
  }
  if (r.abt !== undefined) {
    if (!str(r.abt) || !ABT_RE.test(r.abt)) return { error: 'bearbeitet.abt must be a department key' };
    out.abt = r.abt;
  }
  if (out.titel === undefined && out.text === undefined && out.abt === undefined)
    return { error: 'bearbeitet needs titel, text or abt' };
  const a = r.alt && typeof r.alt === 'object' ? (r.alt as Record<string, unknown>) : {};
  if (str(a.titel)) out.alt.titel = a.titel.slice(0, MAX_KARTE_TITEL);
  if (str(a.text) || a.text === null)
    out.alt.text = a.text === null ? null : (a.text as string).slice(0, MAX_KARTE_TEXT);
  if (str(a.abt) || a.abt === null) out.alt.abt = a.abt as string | null;
  return out;
}

export function normalizeGeloescht(raw: unknown): KarteGeloescht | { error: string } {
  const g = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).grund : undefined;
  if (!str(g) || !g.trim() || g.length > MAX_GRUND || !oneLine(g))
    return { error: `geloescht.grund: one line, 1-${MAX_GRUND} characters` };
  return { grund: g.trim() };
}

function tagList(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_TAGS || !v.every((x) => str(x) && TAG_RE.test(x))) return null;
  return [...new Set(v as string[])];
}

/** The state a card's lines add up to; null for a card without a head (a Taskwarrior card). */
export function deriveKarte(entries: readonly Line[]): KarteZustand | null {
  const head = entries.find((e) => e.station === 'karte' && e.karte);
  if (!head?.karte) return null;
  const z: KarteZustand = {
    kopf: head.karte,
    status: 'neu',
    statusGrund: null,
    statusTs: head.ts,
    startTs: null,
    fertigTs: null,
    zustaendig: null,
    braucht: [],
    tags: [...(head.karte.tags ?? [])],
    text: null,
    geloescht: null,
  };
  // An imported finished card is finished from its head on (it takes no status line).
  if (head.karte.nurLesen) {
    z.status = 'fertig';
    z.fertigTs = head.ts;
  }
  const braucht = new Set<string>();
  const tags = new Set(z.tags);
  for (const e of entries) {
    if (e.station === 'status' && e.status) {
      z.status = e.status.wert;
      z.statusGrund = e.status.grund ?? null;
      z.statusTs = e.ts;
      if (e.status.wert === 'aktiv' && !z.startTs) z.startTs = e.ts;
      z.fertigTs = e.status.wert === 'fertig' ? e.ts : null;
    } else if (e.station === 'zustaendig' && e.zustaendig) {
      z.zustaendig = e.zustaendig;
    } else if (e.station === 'braucht' && e.braucht) {
      for (const x of e.braucht.add) braucht.add(x);
      for (const x of e.braucht.del) braucht.delete(x);
    } else if (e.station === 'tags' && e.tags) {
      for (const x of e.tags.add) tags.add(x);
      for (const x of e.tags.del) if (!FESTE_TAGS.has(x)) tags.delete(x);
    } else if (e.station === 'bearbeitet' && e.bearbeitet) {
      const b = e.bearbeitet;
      if (b.titel !== undefined || b.abt !== undefined)
        z.kopf = {
          ...z.kopf,
          ...(b.titel !== undefined ? { titel: b.titel } : {}),
          ...(b.abt !== undefined ? { abt: b.abt } : {}),
        };
      if (b.text !== undefined) z.text = b.text;
    } else if (e.station === 'geloescht' && e.geloescht && !z.geloescht) {
      z.geloescht = { grund: e.geloescht.grund, ts: e.ts, von: e.autor?.name ?? null };
    }
  }
  z.braucht = [...braucht];
  z.tags = [...tags];
  return z;
}

/** Chips a card still lacks for `fertig`. */
export function fehlendeChips(tags: readonly string[]): string[] {
  return CHIPS.filter((c) => !tags.includes(c));
}

/**
 * Whether adding `add` to card `task`'s needs closes a loop. `needsOf` answers another card's
 * current needs (the service reads them from the store).
 */
export function brauchtZyklus(
  task: string,
  add: readonly string[],
  needsOf: (t: string) => readonly string[]
): boolean {
  if (add.includes(task)) return true;
  const seen = new Set<string>();
  const stack = [...add];
  while (stack.length) {
    const t = stack.pop()!;
    if (t === task) return true;
    if (seen.has(t)) continue;
    seen.add(t);
    if (seen.size > 5000) return true;
    stack.push(...needsOf(t));
  }
  return false;
}

/** Whether a card was deleted (`board loeschen`); cheap: only checked lines reach the protocol. */
export const istGeloescht = (entries: readonly { station: string }[]): boolean =>
  entries.some((e) => e.station === 'geloescht');

const FUELL = new Set(
  [
    'der die das den dem des ein eine einer eines einem einen und oder für fuer mit von vom zum zur im in am an auf aus bei bis nach ist sind wird werden soll nicht noch auch als wie zu',
    'the a an and or of for to in on at with is be',
    // Words every card of the project could carry (Review W3).
    'level karte bug fix neu test aufgabe problem todo',
  ]
    .join(' ')
    .split(' ')
);

/** A tag-like token with letters and digits (`l3`, `a1-57`, `lv-07`): the strongest sign of a duplicate. */
const istKennung = (w: string) => /[0-9]/.test(w) && /[a-z]/.test(w);

/**
 * The tokens of a title that carry meaning: lower case, umlauts folded, filler out. Tags with digits
 * stay whole (`a1-57`); other words from 3 letters, from 5 letters on with the ending cut the same way
 * on both sides ("Kurve"/"Kurven" → kurv, "Ampeln" → ampel).
 */
export function titelWorte(titel: string): Set<string> {
  const out = new Set<string>();
  const norm = titel.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  for (const tok of norm.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []) {
    if (istKennung(tok)) {
      out.add(tok);
      continue;
    }
    for (const w of tok.split('-')) {
      if (w.length < 3 || FUELL.has(w) || /^[0-9]+$/.test(w)) continue;
      out.add(w.length >= 5 ? w.replace(/(en|er|es|n|s|e)$/, '') : w);
    }
  }
  return out;
}

const gewicht = (w: string) => (istKennung(w) ? 2 : 1);
const summe = (x: Set<string>) => [...x].reduce((n, w) => n + gewicht(w), 0);

/**
 * How close two titles are, 0 when not a likely duplicate: the weighted Dice share (tags count
 * twice) from 0.6 on, or one shared tag plus one shared word. A title with less than two weights of
 * meaning (one plain word) never matches by Dice: "Ampeln" would hit every card about traffic lights.
 */
export function titelAehnlichkeit(a: Set<string>, b: Set<string>): number {
  let gleich = 0;
  let kennung = false;
  let wort = false;
  for (const w of a)
    if (b.has(w)) {
      gleich += gewicht(w);
      if (istKennung(w)) kennung = true;
      else wort = true;
    }
  const sa = summe(a);
  const sb = summe(b);
  if (!gleich || !sa || !sb) return 0;
  const dice = (2 * gleich) / (sa + sb);
  if (kennung && wort) return Math.max(dice, AEHNLICH_AB);
  if (Math.min(sa, sb) < 2) return 0;
  return dice >= AEHNLICH_AB ? dice : 0;
}

/** From this share on a new card counts as a likely duplicate (`board neu` answers 409). */
export const AEHNLICH_AB = 0.6;
export const AEHNLICH_MAX = 5;

export interface AehnlicheKarte {
  task: string;
  titel: string;
  abt: string | null;
  status: StatusWert;
  /** Weighted Dice share of the two titles (0-1), see titelAehnlichkeit. */
  wert: number;
}

/** Open cards (not fertig, not deleted) whose title is close to a new title, closest first. */
export function aehnlicheKarten(
  titel: string,
  karten: readonly { task: string; entries: readonly Line[] }[]
): AehnlicheKarte[] {
  const neu = titelWorte(titel);
  const out: AehnlicheKarte[] = [];
  for (const k of karten) {
    const z = deriveKarte(k.entries);
    if (!z || z.status === 'fertig' || z.geloescht) continue;
    const wert = titelAehnlichkeit(neu, titelWorte(z.kopf.titel));
    if (wert >= AEHNLICH_AB)
      out.push({
        task: k.task,
        titel: z.kopf.titel,
        abt: z.kopf.abt ?? null,
        status: z.status,
        wert: Math.round(wert * 100) / 100,
      });
  }
  return out.sort((a, b) => b.wert - a.wert || (a.task < b.task ? -1 : 1)).slice(0, AEHNLICH_MAX);
}
