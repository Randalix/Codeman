/**
 * @fileoverview Stand-Sperren S3/S4 (downstream, Randalix fork; stand-sperren-s3s4-plan.md and its Nachträge 1-4). PURE: the lines the board keeps about Joe's picks
 * ("Joe's click marks for good", "a choice stays open until it is in the game"), what they say, and what is due. No file, no clock of its own, no mailbox.
 *
 *   S3  A click of Joe (`entschieden`, `abnahme`, `look abgenommen`) on a picture WITH a state sends one mailbox line `[Board-Stand] {json}` per picture to the
 *       lead of the department `plattform` of the project: {karte, ereignis, typ, kopie {id, pfad, sha256}, sha, repo, sidecar, [quelle], [wahl], [ersetzt],
 *       gewaehlt}. `gewaehlt` is true, false or null (null: the board does not know which picture Joe chose, and says so, never guesses). The tag is set by
 *       the platform, never here; no git runs in the click path.
 *   S4  The platform reports how far a pick is in the game (`board spielstand`): `in-dev`, `bild-passt`, `bild-weicht`, `nicht-geprueft`, `markiert`. The state of
 *       a pick is DERIVED from those lines (never guessed): "im Spiel" is the newest `in-dev` AND the newest picture report `bild-passt`.
 *
 * The three kinds of line live in a store of their own (board-stand-store.ts); nothing in the card files changes, so an older reader is not touched.
 *
 * @module board/board-stand-meldung
 */
import type { BildStand } from './board-store.js';

/** The timer of S3/S4 runs this often (one `setInterval`, also the repeat of an unconfirmed mark). */
export const STAND_TICK_MS = 15 * 60_000;
/** An unconfirmed mark (`gewaehlt: true`, no `markiert`) is sent again after this long, for the first 24 hours (Nachtrag 2, W2). */
export const STAND_WIEDERHOLUNG_MS = 30 * 60_000;
/** After the 24 hours the repeat goes on every 6 hours, WITHOUT an end, as long as `markiert` is missing (Auftrag-Nachtrag 1, point 7: a stop would be a shortcut). */
export const STAND_WIEDERHOLUNG_SPAET_MS = 6 * 3_600_000;
/** At most ONE note per (sender, card) in this time for a refused report of the game (W2 of the review); more 403s of the hour only count in the log. */
export const STAND_ABGELEHNT_NOTIZ_MS = 3_600_000;
/** A state file with this many lines gives a log warning and ONE line to the role bk (`stand-warnung`); writing and repeating go on. */
export const STAND_DATEI_WARN_ZEILEN = 2000;
/** After this long without `markiert` ONE line goes to the role `bk` (W2). */
export const STAND_BK_MS = 24 * 3_600_000;
/** A pick that is not "im Spiel" after this long is reported ONCE to the role `gf` and shown to Joe (S4 point 4). The deadline is the order's. */
export const STAND_OFFEN_MS = 48 * 3_600_000;

export const SPIELSTAND_STATUS = ['in-dev', 'bild-passt', 'bild-weicht', 'nicht-geprueft', 'markiert'] as const;
export type SpielstandStatus = (typeof SPIELSTAND_STATUS)[number];
/** The three reports about the PICTURE (K1: one kind of report beside the dev report). They carry the dev sha they compared on (K10). */
export const BILD_STATUS = ['bild-passt', 'bild-weicht', 'nicht-geprueft'] as const;
export const istBildStatus = (s: string): boolean => (BILD_STATUS as readonly string[]).includes(s);

export type Gewaehlt = true | false | null;
export type StandTyp = 'abnahme' | 'entschieden';

/** The body of `[Board-Stand]`, in the order of the agreed form (BK fa6ed589 + F1 + the later fields). */
export interface StandPayload {
  karte: string;
  ereignis: string;
  typ: StandTyp;
  kopie: { id: string; pfad: string; sha256: string };
  sha: string;
  repo: string;
  /** The branch of the state (a sidecar's, the agent's git, or the one handed in); null when unknown, never guessed (platform 2764b8c6). */
  branch: string | null;
  /** The stored state of the picture (all fields, `extra` too) when it came from a sidecar; null for a state from git or one handed in. */
  sidecar: BildStand | null;
  /** Only a line that was too large for the mailbox: it went out WITHOUT `sidecar.extra`; the full state is at the event (`board ereignis <id> --json`). */
  extra_weggelassen?: true;
  /** Only `nachgereicht`: the state was handed in at the candidate and is NOT bound to the bytes of the picture. */
  quelle?: 'nachgereicht';
  /** `entschieden`: the option Joe took; null for "Anderes". */
  wahl?: string | null;
  /** The earlier event Joe's changed answer replaces. */
  ersetzt?: string;
  gewaehlt: Gewaehlt;
}

/** What `gewaehlt` is for one picture of a click (K15, W1, ohneOption: see the tests). */
export function gewaehltFuer(o: {
  typ: StandTyp;
  kopie: string;
  /** `entschieden`: the option key Joe took, or null for "Anderes". */
  wahl?: string | null;
  optionen?: readonly { key: string; bilder?: readonly string[] }[];
  ohneOption?: readonly string[];
}): Gewaehlt {
  // Joe takes an approval (a request, a candidate) as a whole: every picture of it counts.
  if (o.typ === 'abnahme') return true;
  // "Anderes": no picture is chosen, whatever the mapping says (the mapping is known: nothing was taken).
  if (o.wahl === null || o.wahl === undefined) return false;
  const opt = o.optionen?.find((x) => x.key === o.wahl);
  if (opt?.bilder?.includes(o.kopie)) return true;
  // The picture belongs to another option, or the agent said it belongs to none: known, not chosen.
  if (o.optionen?.some((x) => x.key !== o.wahl && x.bilder?.includes(o.kopie))) return false;
  if (o.ohneOption?.includes(o.kopie)) return false;
  // Nothing says where the picture belongs: the board does not know, and does not guess.
  return null;
}

/** The payload of one picture; the stored state decides `sha`, `repo`, `sidecar` and `quelle`. */
export function standPayload(o: {
  karte: string;
  ereignis: string;
  typ: StandTyp;
  kopie: { id: string; pfad: string; sha256: string };
  stand: BildStand;
  gewaehlt: Gewaehlt;
  wahl?: string | null;
  ersetzt?: string;
}): StandPayload {
  return {
    karte: o.karte,
    ereignis: o.ereignis,
    typ: o.typ,
    kopie: o.kopie,
    sha: o.stand.sha,
    repo: o.stand.repo,
    branch: o.stand.branch || null,
    sidecar: o.stand.quelle === 'sidecar' ? o.stand : null,
    ...(o.stand.quelle === 'nachgereicht' ? { quelle: 'nachgereicht' as const } : {}),
    ...(o.wahl !== undefined ? { wahl: o.wahl } : {}),
    ...(o.ersetzt ? { ersetzt: o.ersetzt } : {}),
    gewaehlt: o.gewaehlt,
  };
}

/** The mailbox line. One line (JSON never holds a raw line break); the tag name is not in it, the platform forms it. */
export const standZeile = (p: StandPayload): string => `[Board-Stand] ${JSON.stringify(p)}`;

// ── The stored lines ────────────────────────────────────────────────────────────────────────────────────────────────

/** A send of the line of one pick (every send is one line; the first one also records the pick: its payload and the click's time). */
export interface GesendetZeile {
  v: 1;
  art: 'stand-gesendet';
  id: string;
  ts: string;
  /** `task:<uuid>` or `look:<projekt>/<key>`. */
  scope: string;
  ereignis: string;
  kopie: string;
  /** The line went into a mailbox (`an`), or why not. */
  ok: boolean;
  an?: string;
  grund?: string;
  /** The first send only: what the click was. Later sends repeat the payload of the first one. */
  klickTs?: string;
  payload?: StandPayload;
  projekt?: string;
}

/** The platform's report (`board spielstand`). */
export interface SpielstandZeile {
  v: 1;
  art: 'spielstand';
  id: string;
  ts: string;
  scope: string;
  ereignis: string;
  kopie: string;
  status: SpielstandStatus;
  devSha?: string;
  beleg?: string;
  tag?: string;
  autor: { session: string; name: string };
}

export const GEMELDET_ARTEN = ['offen48', 'weicht', 'markierung24'] as const;
export type GemeldetArt = (typeof GEMELDET_ARTEN)[number];
/** What was told about a pick, once per kind and basis (so a restart never says it twice). */
export interface GemeldetZeile {
  v: 1;
  art: 'spielstand-gemeldet';
  id: string;
  ts: string;
  scope: string;
  ereignis: string;
  kopie: string;
  was: GemeldetArt;
  /** `weicht`: the id of the report; `offen48`: the id of the newest `bild-weicht` report ('' before one), so the clock restarts after it. */
  basis: string;
  an?: string;
}

/** The file of a scope has grown large: told once to the role bk (a record, nothing stops). */
export interface WarnungZeile {
  v: 1;
  art: 'stand-warnung';
  id: string;
  ts: string;
  scope: string;
  zeilen: number;
  an?: string;
}

/** A click that came over the API (not Joe's own click in the browser): it makes no mark and no pick; the note is how the list of checks finds it. */
export interface VermerkZeile {
  v: 1;
  art: 'stand-vermerk';
  id: string;
  ts: string;
  scope: string;
  ereignis: string;
  ok: false;
  grund: 'ueber-api';
}

export type StandZeileAlle = GesendetZeile | SpielstandZeile | GemeldetZeile | WarnungZeile | VermerkZeile;

const GEMELDET_SET = new Set<string>(GEMELDET_ARTEN);
const STATUS_SET = new Set<string>(SPIELSTAND_STATUS);
const UUIDISH = /^[0-9a-f-]{36}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const STEUER_RE = /[\n\r\u0000-\u0008\u000b-\u001f\u007f]/;
const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !STEUER_RE.test(v) ? v : undefined;

/** One stored line, or null when it is none of the three (anything else is ignored). */
export function leseStandZeile(line: string): StandZeileAlle | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.v !== 1) return null;
  const id = str(raw.id, 40);
  const ts = typeof raw.ts === 'string' && !Number.isNaN(Date.parse(raw.ts)) ? raw.ts : undefined;
  const scope = str(raw.scope, 200);
  if (raw.art === 'stand-vermerk') {
    const ev = typeof raw.ereignis === 'string' && UUIDISH.test(raw.ereignis) ? raw.ereignis : undefined;
    if (!id || !ts || !scope || !ev || raw.grund !== 'ueber-api') return null;
    return { v: 1, art: 'stand-vermerk', id, ts, scope, ereignis: ev, ok: false, grund: 'ueber-api' };
  }
  if (raw.art === 'stand-warnung') {
    if (!id || !ts || !scope) return null;
    const w: WarnungZeile = {
      v: 1,
      art: 'stand-warnung',
      id,
      ts,
      scope,
      zeilen: typeof raw.zeilen === 'number' ? raw.zeilen : 0,
    };
    const an = str(raw.an, 80);
    if (an) w.an = an;
    return w;
  }
  const ereignis = typeof raw.ereignis === 'string' && UUIDISH.test(raw.ereignis) ? raw.ereignis : undefined;
  const kopie = typeof raw.kopie === 'string' && UUIDISH.test(raw.kopie) ? raw.kopie : undefined;
  if (!id || !ts || !scope || !ereignis || !kopie) return null;
  if (raw.art === 'stand-gesendet') {
    const z: GesendetZeile = { v: 1, art: 'stand-gesendet', id, ts, scope, ereignis, kopie, ok: raw.ok === true };
    const an = str(raw.an, 80);
    if (an) z.an = an;
    const grund = str(raw.grund, 300);
    if (grund) z.grund = grund;
    if (typeof raw.klickTs === 'string' && !Number.isNaN(Date.parse(raw.klickTs))) z.klickTs = raw.klickTs;
    if (isObj(raw.payload) && typeof raw.payload.karte === 'string' && isObj(raw.payload.kopie))
      z.payload = raw.payload as unknown as StandPayload;
    const projekt = str(raw.projekt, 40);
    if (projekt) z.projekt = projekt;
    return z;
  }
  if (raw.art === 'spielstand') {
    if (typeof raw.status !== 'string' || !STATUS_SET.has(raw.status)) return null;
    const a = raw.autor;
    if (!isObj(a) || typeof a.session !== 'string' || typeof a.name !== 'string') return null;
    const z: SpielstandZeile = {
      v: 1,
      art: 'spielstand',
      id,
      ts,
      scope,
      ereignis,
      kopie,
      status: raw.status as SpielstandStatus,
      autor: { session: a.session.slice(0, 80), name: a.name.slice(0, 120) },
    };
    if (typeof raw.devSha === 'string' && /^[0-9a-f]{40}$/.test(raw.devSha)) z.devSha = raw.devSha;
    const beleg = typeof raw.beleg === 'string' && raw.beleg.length <= 300 ? raw.beleg : undefined;
    if (beleg) z.beleg = beleg;
    const tag = str(raw.tag, 200);
    if (tag) z.tag = tag;
    return z;
  }
  if (raw.art === 'spielstand-gemeldet') {
    if (typeof raw.was !== 'string' || !GEMELDET_SET.has(raw.was)) return null;
    const z: GemeldetZeile = {
      v: 1,
      art: 'spielstand-gemeldet',
      id,
      ts,
      scope,
      ereignis,
      kopie,
      was: raw.was as GemeldetArt,
      basis: typeof raw.basis === 'string' ? raw.basis.slice(0, 40) : '',
    };
    const an = str(raw.an, 80);
    if (an) z.an = an;
    return z;
  }
  return null;
}

// ── A pick and its state ────────────────────────────────────────────────────────────────────────────────────────────

/** One pick of Joe (ereignis, kopie) as the stored lines tell it. */
export interface Wahl {
  scope: string;
  ereignis: string;
  kopie: string;
  /** When Joe clicked. */
  klickTs: string;
  payload: StandPayload;
  projekt?: string;
  /** The first send (it recorded the pick) and the newest one. */
  ersteSendung: GesendetZeile;
  letzteSendung: GesendetZeile;
  /** Every send of the pick, oldest first (the first one recorded the pick). */
  sendungen: GesendetZeile[];
  /** Sends that really went into a mailbox. */
  versendet: number;
  spielstaende: SpielstandZeile[];
  gemeldet: GemeldetZeile[];
}

/** All picks of a scope, in order of the click. A pick exists from its first `stand-gesendet` line (it carries the payload). */
export function wahlenVon(zeilen: readonly StandZeileAlle[]): Wahl[] {
  const map = new Map<string, Wahl>();
  for (const z of zeilen) {
    if (z.art !== 'stand-gesendet') continue;
    const k = `${z.ereignis}|${z.kopie}`;
    const w = map.get(k);
    if (!w) {
      if (!z.payload) continue; // a line that cannot start a pick (written by hand into the file)
      map.set(k, {
        scope: z.scope,
        ereignis: z.ereignis,
        kopie: z.kopie,
        klickTs: z.klickTs ?? z.ts,
        payload: z.payload,
        ...(z.projekt ? { projekt: z.projekt } : {}),
        ersteSendung: z,
        letzteSendung: z,
        sendungen: [z],
        versendet: z.ok ? 1 : 0,
        spielstaende: [],
        gemeldet: [],
      });
    } else {
      w.letzteSendung = z;
      w.sendungen.push(z);
      if (z.ok) w.versendet++;
    }
  }
  for (const z of zeilen) {
    if (z.art === 'stand-gesendet' || z.art === 'stand-warnung' || z.art === 'stand-vermerk') continue;
    const w = map.get(`${z.ereignis}|${z.kopie}`);
    if (!w) continue;
    if (z.art === 'spielstand') w.spielstaende.push(z);
    else w.gemeldet.push(z);
  }
  return [...map.values()];
}

/** What the history export says of the mark of ONE picture (`bilder[i].stand_meldung`): did the line go into a mailbox. NOT the same as "markiert". */
export interface StandMeldung {
  ok: boolean;
  /** Only `ok: false`: why (no recipient, the mailbox, a line too large). */
  grund?: string;
  /** `ok: false`: the time of the first failure of the series that still goes on; `ok: true`: the time of the first success of the current run (ISO, with zone). */
  seit: string;
}

/**
 * The current state of the mark of a pick, from its sends: the newest send decides (`ok: false` only while no later send succeeded); `seit` is the start of the run
 * of equal results the newest send belongs to, so it does not move with every repeat.
 */
export function standMeldungVon(w: Pick<Wahl, 'sendungen'>): StandMeldung {
  const s = w.sendungen;
  const letzte = s[s.length - 1];
  let i = s.length - 1;
  while (i > 0 && s[i - 1].ok === letzte.ok) i--;
  return letzte.ok
    ? { ok: true, seit: s[i].ts }
    : { ok: false, ...(letzte.grund ? { grund: letzte.grund } : {}), seit: s[i].ts };
}

export type SpielZustand =
  | 'noch-nicht-im-spiel'
  | 'in-dev-bild-ungeprueft'
  | 'in-dev-bild-nicht-pruefbar'
  | 'bild-passt-nicht-in-dev'
  | 'im-spiel'
  | 'bild-weicht'
  | 'abgeloest'
  | 'unzugeordnet';

export interface SpielAnzeige {
  zustand: SpielZustand;
  /** Since when this state holds (for "seit 3 Tagen"): the click, or the report the state rests on. */
  seit: string;
  /** `bild-*`: the dev sha (7) the picture was compared on (K10). */
  geprueftAuf?: string;
  /** The newest `in-dev` report names another sha than the comparison: dev has moved on since (7). */
  devSeitdem?: string;
  beleg?: string;
  /** Only for a pick with `gewaehlt: true`: `ok` when the platform confirmed the mark, else `ausstehend` (always, also without an address and after 24 hours). */
  markierung?: 'ok' | 'ausstehend';
  /** `ausstehend`: since when (the click). */
  markierungSeit?: string;
  tag?: string;
}

const kurz7 = (s: string | undefined) => (s ? s.slice(0, 7) : undefined);

/**
 * The state of ONE pick, derived from its lines, never guessed (K1, K3, K10). `null` for a picture that was not chosen (`gewaehlt: false`): nothing to show.
 * `abgeloest`: Joe's choice was replaced (or taken back), so nothing runs for it any more.
 */
export function leiteSpielstand(w: Wahl, abgeloest: boolean): SpielAnzeige | null {
  const g = w.payload.gewaehlt;
  if (g === false) return null;
  if (g === null) return { zustand: 'unzugeordnet', seit: w.klickTs };
  if (abgeloest) return { zustand: 'abgeloest', seit: w.klickTs };
  const neueste = (f: (z: SpielstandZeile) => boolean) => [...w.spielstaende].reverse().find(f);
  const dev = neueste((z) => z.status === 'in-dev');
  const bild = neueste((z) => istBildStatus(z.status));
  const markiert = neueste((z) => z.status === 'markiert');
  const mark: Pick<SpielAnzeige, 'markierung' | 'markierungSeit' | 'tag'> = markiert
    ? { markierung: 'ok', ...(markiert.tag ? { tag: markiert.tag } : {}) }
    : { markierung: 'ausstehend' as const, markierungSeit: w.klickTs };
  const dazu = (a: Omit<SpielAnzeige, 'markierung' | 'markierungSeit' | 'tag'>): SpielAnzeige => ({ ...a, ...mark });
  const geprueft = bild ? { geprueftAuf: kurz7(bild.devSha) } : {};
  const seitdem =
    dev && bild && dev.devSha && bild.devSha && dev.devSha !== bild.devSha ? { devSeitdem: kurz7(dev.devSha) } : {};
  if (bild?.status === 'bild-weicht')
    return dazu({
      zustand: 'bild-weicht',
      seit: bild.ts,
      ...geprueft,
      ...seitdem,
      ...(bild.beleg ? { beleg: bild.beleg } : {}),
    });
  if (dev && bild?.status === 'bild-passt')
    return dazu({ zustand: 'im-spiel', seit: bild.ts > dev.ts ? bild.ts : dev.ts, ...geprueft, ...seitdem });
  if (dev && bild?.status === 'nicht-geprueft')
    return dazu({
      zustand: 'in-dev-bild-nicht-pruefbar',
      seit: bild.ts,
      ...geprueft,
      ...seitdem,
      ...(bild.beleg ? { beleg: bild.beleg } : {}),
    });
  if (dev) return dazu({ zustand: 'in-dev-bild-ungeprueft', seit: dev.ts });
  if (bild?.status === 'bild-passt') return dazu({ zustand: 'bild-passt-nicht-in-dev', seit: bild.ts, ...geprueft });
  return dazu({ zustand: 'noch-nicht-im-spiel', seit: w.klickTs });
}

/** "Im Spiel" is the only state that ends the wait. */
export const istImSpiel = (a: SpielAnzeige | null): boolean => a?.zustand === 'im-spiel';

// ── What is due ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ms = (iso: string) => Date.parse(iso);

/** Has this kind of report been made for this basis? */
const gemeldetHat = (w: Wahl, was: GemeldetArt, basis: string) =>
  w.gemeldet.some((g) => g.was === was && g.basis === basis);

/** The id of the newest `bild-weicht` report, or '' (the clock of the 48 hours restarts after it, K2). */
export const weichtBasis = (w: Wahl): string =>
  [...w.spielstaende].reverse().find((z) => z.status === 'bild-weicht')?.id ?? '';

export type Faellig =
  | { was: 'wiederholen'; wahl: Wahl }
  | { was: 'bk24'; wahl: Wahl }
  | { was: 'offen48'; wahl: Wahl; basis: string }
  | { was: 'weicht'; wahl: Wahl; basis: string; spielstand: SpielstandZeile };

/**
 * What the timer owes, for the picks of ONE scope. Only picks Joe really chose (`gewaehlt: true`) are repeated, confirmed and reported
 * (W2: false and null go out once and are never repeated); a replaced pick runs no more (K3).
 */
export function faelligkeiten(o: {
  wahlen: readonly Wahl[];
  now: number;
  /** Replaced or taken back: no repeat, no report. */
  abgeloest: (w: Wahl) => boolean;
}): Faellig[] {
  const out: Faellig[] = [];
  for (const w of o.wahlen) {
    if (w.payload.gewaehlt !== true || o.abgeloest(w)) continue;
    const markiert = w.spielstaende.some((z) => z.status === 'markiert');
    const anzeige = leiteSpielstand(w, false)!;
    // K2: a report that the picture differs goes out at once, one time per report.
    for (const z of w.spielstaende)
      if (z.status === 'bild-weicht' && !gemeldetHat(w, 'weicht', z.id))
        out.push({ was: 'weicht', wahl: w, basis: z.id, spielstand: z });
    if (!markiert) {
      // The unconfirmed mark: sent again every 30 minutes (only when an earlier send went into a mailbox or could not).
      // Every 30 minutes for the first 24 hours after the click, then every 6 hours without an end (the interval is that of the age NOW).
      const abstand = o.now - ms(w.klickTs) >= STAND_BK_MS ? STAND_WIEDERHOLUNG_SPAET_MS : STAND_WIEDERHOLUNG_MS;
      if (o.now - ms(w.letzteSendung.ts) >= abstand) out.push({ was: 'wiederholen', wahl: w });
      if (o.now - ms(w.klickTs) >= STAND_BK_MS && !gemeldetHat(w, 'markierung24', ''))
        out.push({ was: 'bk24', wahl: w });
    }
    if (!istImSpiel(anzeige)) {
      const basis = weichtBasis(w);
      const von = basis ? ms(w.spielstaende.find((z) => z.id === basis)!.ts) : ms(w.klickTs);
      if (o.now - von >= STAND_OFFEN_MS && !gemeldetHat(w, 'offen48', basis))
        out.push({ was: 'offen48', wahl: w, basis });
    }
  }
  return out;
}

// ── The lines the board writes for S4 ───────────────────────────────────────────────────────────────────────────────

const k8 = (id: string) => id.slice(0, 8);

/** The line to the role `gf` after 48 hours (one time per pick and basis). */
export function offenZeile(w: Wahl, tage: number): string {
  return `[Board-Stand offen] ${k8(w.payload.karte)} Ereignis ${k8(w.ereignis)} Bild ${k8(w.kopie)}: Joes Wahl ist seit ${tage} Tagen nicht im Spiel (Stand ${w.payload.sha.slice(0, 7)}, ${w.payload.repo}).`;
}

/** The line to the role `gf` the moment the platform reports that the picture differs (K2: a regression, not a wait). */
export function weichtZeile(w: Wahl, z: SpielstandZeile): string {
  return `[Board-Stand weicht ab] ${k8(w.payload.karte)} Ereignis ${k8(w.ereignis)} Bild ${k8(w.kopie)}: im Spiel weicht das Bild von Joes Wahl ab (Stand ${w.payload.sha.slice(0, 7)}${z.devSha ? `, verglichen auf ${z.devSha.slice(0, 7)}` : ''})${z.beleg ? `: ${z.beleg}` : ''}.`;
}

/** The line to the role `bk` after 24 hours without `markiert`. */
export function bkZeile(w: Wahl): string {
  return `[Board-Stand Markierung fehlt] ${k8(w.payload.karte)} Ereignis ${k8(w.ereignis)} Bild ${k8(w.kopie)}: seit über 24 Stunden keine Markierung bestätigt (${w.versendet} Mal gesendet${w.letzteSendung.ok ? '' : ', zuletzt ohne Zustellung'}).`;
}
