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
 *
 * A card without a head is still a Taskwarrior card: these lines are refused there until the
 * import gives it one. An imported finished card (`nurLesen`) takes none of them either.
 */

/** Same as board-store's UUID_RE; kept here so board-store can import this module without a cycle. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const KARTE_STATIONS = ['karte', 'status', 'zustaendig', 'braucht', 'tags'] as const;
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
}

type Line = {
  station: string;
  ts: string;
  karte?: KarteKopf;
  status?: KarteStatus;
  zustaendig?: KarteZustaendig;
  braucht?: KarteDelta;
  tags?: KarteDelta;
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
