/**
 * @fileoverview The history of one point (vertrag-punktseite.md §3–§5, §12, §13): everything that
 * happened at it, newest first, read from the stores on every request (nothing copied, nothing
 * written). Also the hint "veraltet?" (a newer confirmed decision than a field's value) and the
 * chain "abgelöst durch" (relations of kind `ersetzt`). Pure: the route hands in the sources.
 *
 * Who did it is told as strictly as `joeWorte` (board-themen.ts): Joe's click only with
 * `klick.quelle === 'browser-ui'` (a comment also without author), never from an index origin;
 * a recorded decision (entscheide.jsonl) is always `erfasst`, never Joe's click.
 */

import { ankerText, type MsKommentar } from './board-ms-kommentar.js';
import { createHash } from 'node:crypto';
import type { BoardEntry, BoardAuthor } from './board-store.js';
import type { Entscheid } from './board-entscheide.js';
import { bezugFeld, bezugOhneFeld } from './board-entscheide.js';
import { antwortKette, type AntwortGlied } from './board-decisions.js';
import { feldWert, type MsFeldDef, type MsInfoEntry } from './board-ms-info.js';
import { type MsKonzeptEntry, konzeptTeile } from './board-ms-konzept.js';
import {
  elternGrund,
  gilt,
  type Beziehung,
  type BoardAutor,
  type Punkt,
  type PunktZeile,
  type StimmtZeile,
} from './board-punkte.js';
import type { OrdnungZeile } from './board-ordnung.js';

export const VERLAUF_LIMIT = 100;
export const VERLAUF_LIMIT_MAX = 500;
export const VERLAUF_TEXT_MAX = 300;
export const VERLAUF_KARTEN_MAX = 50;
export const VERLAUF_JE_KARTE = 50;
export const VERLAUF_FILTER = ['worte', 'entscheidungen', 'arbeit', 'texte'] as const;
export type VerlaufFilter = (typeof VERLAUF_FILTER)[number];

export type VerlaufArt =
  | 'feld'
  | 'joe-satz'
  | 'bilder'
  | 'konzept'
  | 'entscheid'
  | 'klick'
  | 'board-entscheidung'
  | 'beziehung'
  | 'bestaetigt'
  | 'karte'
  | 'punkt'
  | 'stimmt'
  | 'ablage'
  /** A comment, change request or hint on a level page (board-ms-kommentar.ts); status and answer in its text. */
  | 'kommentar';

export interface VerlaufEintrag {
  art: VerlaufArt;
  /** Unique per entry (§12 W2): ms:<line>#<feld>, entscheid:<id>, karte:<entry>, bez:<id>, punkte:/stimmt:<sha1>, ord:<line>. */
  id: string;
  /** When the source recorded it (never a decision's `datum`). */
  ts: string;
  text: string;
  /** art feld: the field key; text '' = emptied. */
  feld?: string;
  /** art feld / joe-satz: the same value as before ("bestätigt", §12 K3). */
  unveraendert?: true;
  wer: { name: string; session?: string } | null;
  joeKlick: boolean;
  automatisch: boolean;
  /** Joe's words an agent recorded ("Erfasst, nicht dein Klick"). */
  erfasst?: true;
  /** art entscheid: the day Joe said it (shown only), and whether it is confirmed. */
  datum?: string | null;
  belegt?: boolean;
  task?: string;
  /** 'karte:<uuid>' or 'sammel:<key>' when not at the point itself. */
  ueber?: string;
  station?: string;
  /** art board-entscheidung: the question it answers (its id is also an `entscheid:` end). */
  frage?: string;
  /** art board-entscheidung: the answer line that replaced this one (Joe changed his answer); never counts for "veraltet?". */
  ersetztDurch?: string;
}

export interface VeraltetHinweis {
  feld: string;
  feldTs: string;
  /** true: the decision names this field (`punkt:<key>#<feld>`); false: it is about the whole point. */
  feldgenau: boolean;
  durch: { art: 'entscheid' | 'board-entscheidung'; id: string; ts: string; text: string; ueber?: string };
}

export interface ErsetztKante {
  id: string;
  /** The newer decision (`entscheid:<id>`). */
  von: string;
  /** The one it replaces. */
  nach: string;
  /** In force (confirmed); false: a proposal, shown grey with ✓/✕. */
  gilt: boolean;
}

export interface VerlaufKarte {
  task: string;
  meilenstein: string | null;
}

export interface VerlaufQuellen {
  key: string;
  /** Every point of the project as the tree sees it (its parents give the "by meaning" ancestors). */
  punkte: readonly Punkt[];
  /** The project's area keys, so the ancestors follow the tree's rule exactly (absent: every area counts). */
  bereiche?: readonly string[];
  /** The profile fields of the point's area. */
  felder: readonly MsFeldDef[];
  /** The point's ms-info lines (art info), oldest first. */
  msInfo: readonly MsInfoEntry[];
  /** The point's level concept lines (art konzept, L3), oldest first. */
  konzept?: readonly MsKonzeptEntry[];
  entscheide: readonly Entscheid[];
  /** The project's relations (not rejected; proposals included). */
  beziehungen: readonly Beziehung[];
  karten: readonly VerlaufKarte[];
  /** A card's protocol, oldest first (read only for the cards at the point, at most 50). */
  protokoll: (task: string) => readonly BoardEntry[];
  /** When a card last changed (ms), to pick the 50 without reading every protocol (Review P1 K1). */
  geaendert?: (task: string) => number;
  /** punkte.jsonl lines of this key, oldest first. */
  punktZeilen: readonly PunktZeile[];
  /** stimmt.jsonl lines of this point (with or without origin), oldest first. */
  stimmt: readonly StimmtZeile[];
  /** The project's order lines (ordnung.jsonl), oldest first. */
  ordnung: readonly OrdnungZeile[];
  /** The point's comments with their state (L1b); a taken-back one stays, marked. */
  kommentare?: readonly MsKommentar[];
}

export interface Verlauf {
  knoten: string;
  eintraege: VerlaufEintrag[];
  veraltet: VeraltetHinweis[];
  ersetzt: ErsetztKante[];
  /** More than VERLAUF_KARTEN_MAX cards at the point: only the most recently changed were read. */
  gekuerzt: boolean;
}

// eslint-disable-next-line no-control-regex -- removing control characters is the point
const STEUER_RE = /[\u0000-\u001f\u007f]+/g;

/** One line, at most 300 characters (… at the end), control characters out. */
export function kurz(s: string | null | undefined): string {
  const t = String(s ?? '')
    .replace(STEUER_RE, ' ')
    .trim();
  return t.length > VERLAUF_TEXT_MAX ? `${t.slice(0, VERLAUF_TEXT_MAX - 1)}…` : t;
}

const sha12 = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 12);

const werVon = (a: BoardAuthor | BoardAutor | { session: string; name: string } | null | undefined) =>
  a ? { name: a.name, ...(a.session ? { session: a.session } : {}) } : null;

/** `ms:` and `stelle:` are points (the stored form, as the index files them). */
const alsPunkt = (r: string) => r.replace(/^(ms|stelle):/, 'punkt:');

/** The end of day D in Europe/Berlin as epoch ms (23:59:59.999 local). */
export function tagesendeBerlin(datum: string): number {
  const [y, m, d] = datum.split('-').map(Number);
  const lokal = Date.UTC(y, m - 1, d, 23, 59, 59, 999);
  // Berlin's offset at about that moment (+1 h or +2 h): read the wall clock there.
  const probe = new Date(lokal - 3_600_000);
  const teile = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Berlin',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(probe);
  const n = (t: string) => Number(teile.find((x) => x.type === t)?.value);
  const wand = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  const offset = wand - Math.floor(probe.getTime() / 1000) * 1000;
  return lokal - offset;
}

/** When a decision counts for "veraltet?" (§12 W2): min(ts, end of its day in Berlin), else ts. */
export function entscheidZeit(e: Pick<Entscheid, 'ts' | 'datum'>): number {
  const t = Date.parse(e.ts);
  return e.datum ? Math.min(t, tagesendeBerlin(e.datum)) : t;
}

/** The point's ancestors by meaning (point parents), nearest first; areas, the project and folders are no points. */
export function vorfahren(key: string, punkte: readonly Punkt[], bereiche?: readonly string[]): string[] {
  const byKey = new Map(punkte.map((p) => [p.key, p]));
  const echt = bereiche ? new Set(bereiche) : undefined;
  const out: string[] = [];
  const seen = new Set([key]);
  // The tree's rule (elternGrund): a parent that does not count there ends the chain here too.
  for (let p = byKey.get(key); p?.eltern && !elternGrund(p, byKey, echt) && !seen.has(p.eltern); ) {
    out.push(p.eltern);
    seen.add(p.eltern);
    p = byKey.get(p.eltern);
  }
  return out;
}

const KARTEN_STATIONEN = new Set([
  // F1: the progress line stands in the history as one line ("Läuft: … · Als Nächstes: …", the entry's text)
  'stand',
  'plan',
  'zuweisung',
  'meilenstein',
  'abnahme',
  'nachbessern',
  'entschieden',
  'zurueckgezogen',
  'erledigt',
  'kommentar',
  'antwort',
  // Joe's verdict on a check point (Review Prüfpunkte W2): a click, joeKlick only from the browser.
  'urteil',
  // An edit of the card (title, text, department): the older version stays readable here (BK db786f62).
  'bearbeitet',
]);
const KOMMENTAR = new Set(['kommentar', 'antwort']);

/** "Text geändert. Vorher: „…“" – what an edit changed, with the older version (≤ 300). */
function bearbeitetText(e: BoardEntry): string {
  const b = e.bearbeitet;
  if (!b) return e.text;
  const kurz = (t: string) => (t.length > 300 ? `${t.slice(0, 299)}…` : t);
  const teile: string[] = [];
  if (b.titel !== undefined) teile.push(`Titel geändert${b.alt.titel ? `. Vorher: „${kurz(b.alt.titel)}“` : ''}`);
  if (b.text !== undefined) teile.push(`Text geändert${b.alt.text ? `. Vorher: „${kurz(b.alt.text)}“` : ''}`);
  if (b.abt !== undefined) teile.push(`Abteilung ${b.alt.abt ?? '–'} → ${b.abt}`);
  return teile.join(' · ') || e.text;
}

/** The cards at the point: its own (milestone), related in force, and those of an ancestor (§5). */
/**
 * The points as the tree sees them, plus the milestones only the project map knows (board.json, Taskwarrior): shaped like points,
 * so the ancestors and the cards at a point are found for those too. ONE place for the history and for "Arbeit jetzt".
 */
export function punkteMitKartenMeilensteinen(
  punkte: readonly Punkt[],
  meilensteine: readonly { key: string; name: string; bereich: string | null; quelle: string | null }[]
): Punkt[] {
  const out = [...punkte];
  const da = new Set(out.map((x) => x.key));
  for (const ms of meilensteine) {
    if (da.has(ms.key)) continue;
    da.add(ms.key);
    out.push({
      key: ms.key,
      art: 'meilenstein',
      name: ms.name,
      bereich: ms.bereich,
      eltern: null,
      ort: null,
      zustand: null,
      autor: null,
      quelle: ms.quelle,
      ts: null,
      aus: 'board.json',
      thema: false,
      alias: [],
      joe: [],
    });
  }
  return out;
}

/** The points each card hangs at: its milestone and the points a valid relation names (both directions). Pure; one rule for the history and the work block. */
export function punkteDerKarten(
  beziehungen: readonly Beziehung[],
  karten: readonly { task: string; meilenstein: string | null }[]
): Map<string, Set<string>> {
  const bezogen = new Map<string, Set<string>>();
  for (const b of beziehungen) {
    if (!gilt(b)) continue;
    for (const [a, z] of [
      [b.von, b.nach],
      [b.nach, b.von],
    ]) {
      if (!a.startsWith('karte:') || !z.startsWith('punkt:')) continue;
      const set = bezogen.get(a.slice(6)) ?? new Set<string>();
      set.add(z.slice(6));
      bezogen.set(a.slice(6), set);
    }
  }
  const out = new Map<string, Set<string>>();
  for (const k of karten)
    out.set(k.task, new Set<string>([...(k.meilenstein ? [k.meilenstein] : []), ...(bezogen.get(k.task) ?? [])]));
  return out;
}

export function kartenAmPunkt(
  q: Pick<VerlaufQuellen, 'key' | 'punkte' | 'bereiche' | 'beziehungen' | 'karten'>
): Map<string, string> {
  const ahnen = vorfahren(q.key, q.punkte, q.bereiche);
  const out = new Map<string, string>();
  const an = punkteDerKarten(q.beziehungen, q.karten);
  for (const k of q.karten) {
    const punkte = an.get(k.task) ?? new Set<string>();
    if (punkte.has(q.key)) {
      out.set(k.task, `karte:${k.task}`);
      continue;
    }
    const s = ahnen.find((a) => punkte.has(a));
    if (s) out.set(k.task, `sammel:${s}`);
  }
  return out;
}

/** How deep and how many sub-points "Arbeit jetzt" collects (D, K3): the walk stops there and says so. */
export const NACHFAHREN_TIEFE = 4;
export const NACHFAHREN_MAX = 60;

export interface Nachfahre {
  key: string;
  name: string;
  /** From the point's child down to this one: the names ("an lv-04 › Verkehr"). */
  pfad: string[];
}

/**
 * The point's descendants by meaning (point `eltern`, NOT folders), nearest first, by the tree's own rule (`elternGrund`: a
 * parent that does not count there, a loop, or another area ends the branch). Bounded while collecting (depth NACHFAHREN_TIEFE,
 * NACHFAHREN_MAX points): `abgeschnitten` says a bound was hit. Pure.
 */
export function nachfahren(
  key: string,
  punkte: readonly Punkt[],
  bereiche?: readonly string[]
): { liste: Nachfahre[]; abgeschnitten: boolean } {
  const byKey = new Map(punkte.map((p) => [p.key, p]));
  const echt = bereiche ? new Set(bereiche) : undefined;
  const kinder = new Map<string, Punkt[]>();
  for (const p of punkte) {
    if (!p.eltern || p.key === key || elternGrund(p, byKey, echt)) continue;
    const l = kinder.get(p.eltern) ?? [];
    l.push(p);
    kinder.set(p.eltern, l);
  }
  const liste: Nachfahre[] = [];
  const gesehen = new Set([key]);
  let abgeschnitten = false;
  let rand: { key: string; pfad: string[] }[] = [{ key, pfad: [] }];
  for (let tiefe = 1; rand.length && !abgeschnitten; tiefe++) {
    const naechste: { key: string; pfad: string[] }[] = [];
    for (const von of rand) {
      for (const k of [...(kinder.get(von.key) ?? [])].sort((a, b) => a.key.localeCompare(b.key))) {
        if (gesehen.has(k.key)) continue;
        if (tiefe > NACHFAHREN_TIEFE || liste.length >= NACHFAHREN_MAX) {
          abgeschnitten = true;
          break;
        }
        gesehen.add(k.key);
        const pfad = [...von.pfad, k.name];
        liste.push({ key: k.key, name: k.name, pfad });
        naechste.push({ key: k.key, pfad });
      }
      if (abgeschnitten) break;
    }
    rand = naechste;
  }
  return { liste, abgeschnitten };
}

/** The whole history of a point, unfiltered, newest first (ts, then id), plus the hints. */
export function deriveVerlauf(q: VerlaufQuellen): Verlauf {
  const ref = `punkt:${q.key}`;
  const out = new Map<string, VerlaufEintrag>();
  const add = (e: VerlaufEintrag) => {
    if (!out.has(e.id)) out.set(e.id, { ...e, text: kurz(e.text) });
  };

  // 1. ms-info: one entry per field set (K3: same value → unveraendert), Joe's sentence, pictures.
  const vorher = new Map<string, string>();
  for (const l of q.msInfo) {
    const wer = werVon(l.autor);
    for (const feld of Object.keys(l.felder)) {
      const wert = feldWert(l, feld) ?? '';
      const gleich = vorher.get(feld) === wert;
      vorher.set(feld, wert);
      add({
        art: 'feld',
        id: `ms:${l.id}#${feld}`,
        ts: l.ts,
        text: wert,
        feld,
        ...(gleich ? { unveraendert: true as const } : {}),
        wer,
        joeKlick: false,
        automatisch: false,
      });
    }
    if (l.joe !== undefined) {
      const gleich = vorher.get('#joe') === l.joe;
      vorher.set('#joe', l.joe);
      add({
        art: 'joe-satz',
        id: `ms:${l.id}#joe`,
        ts: l.ts,
        text: l.joe,
        ...(gleich ? { unveraendert: true as const } : {}),
        wer,
        joeKlick: false,
        automatisch: false,
      });
    }
    if (l.refs.length)
      add({
        art: 'bilder',
        id: `ms:${l.id}#bilder`,
        ts: l.ts,
        text: `${l.refs.length} Bild${l.refs.length === 1 ? '' : 'er'}`,
        wer,
        joeKlick: false,
        automatisch: false,
      });
  }

  // 1b. Level concept versions (L3): one line each, naming what it set.
  const KZ_NAME = { spieltyp: 'Spieltyp', kapitel: 'Kapitel', interessant: 'Was das Level interessant macht' };
  for (const l of q.konzept ?? []) {
    add({
      art: 'konzept',
      id: `ms:${l.id}#konzept`,
      ts: l.ts,
      text: `Konzept geändert: ${konzeptTeile(l)
        .map((t) => KZ_NAME[t])
        .join(', ')}`,
      wer: werVon(l.autor),
      joeKlick: false,
      automatisch: false,
    });
  }

  // 2. Cards at the point (K4: at most 50, the most recently changed), each its last 50 entries.
  const amPunkt = [...kartenAmPunkt(q)];
  const gekuerzt = amPunkt.length > VERLAUF_KARTEN_MAX;
  if (gekuerzt) {
    // The most recently changed first, by the cheap time when there is one; only those 50 are read.
    const zeit = q.geaendert
      ? q.geaendert
      : (t: string) => {
          const p = q.protokoll(t);
          return p.length ? Date.parse(p[p.length - 1].ts) : 0;
        };
    const z = new Map(amPunkt.map(([t]) => [t, zeit(t)]));
    amPunkt.sort(([a], [b]) => z.get(b)! - z.get(a)! || (a < b ? -1 : a > b ? 1 : 0));
    amPunkt.length = VERLAUF_KARTEN_MAX;
  }
  const karten = amPunkt.map(([task, ueber]) => ({ task, ueber, p: q.protokoll(task) }));
  const kartenUeber = new Map(karten.map((k) => [k.task, k.ueber]));
  /** Card answers by Joe's click (for §4) and every answer id (an `entscheid:` end of the chain). */
  const antworten: { id: string; frage: string; ts: string; text: string; ueber: string; joe: boolean }[] = [];
  /** Every answer line of the cards with its chain (one rule, board-decisions.ts). */
  const kette = new Map<string, AntwortGlied>();
  for (const k of karten) {
    for (const [id, g] of antwortKette(k.p)) kette.set(id, g);
    const liste = k.p.filter((e) => KARTEN_STATIONEN.has(e.station)).slice(-VERLAUF_JE_KARTE);
    for (const e of liste) {
      const antwort = e.station === 'entschieden' && !!e.wahl;
      const art: VerlaufArt =
        e.station === 'abnahme' || e.station === 'nachbessern' || e.station === 'urteil'
          ? 'klick'
          : antwort
            ? 'board-entscheidung'
            : 'karte';
      const browser = e.klick?.quelle === 'browser-ui';
      const joeKlick = KOMMENTAR.has(e.station) ? browser && e.autor === null : browser;
      const text = antwort ? (e.wahl?.text ?? '') : e.station === 'bearbeitet' ? bearbeitetText(e) : e.text;
      const ersetztDurch = antwort ? kette.get(e.id)?.ersetztDurch : undefined;
      if (antwort && !ersetztDurch)
        antworten.push({ id: e.id, frage: e.ref ?? '', ts: e.ts, text, ueber: k.ueber, joe: joeKlick });
      add({
        art,
        id: `karte:${e.id}`,
        ts: e.ts,
        text,
        wer: werVon(e.autor),
        joeKlick,
        automatisch: false,
        task: k.task,
        ueber: k.ueber,
        station: e.station,
        ...(antwort && e.ref ? { frage: e.ref } : {}),
        ...(ersetztDurch ? { ersetztDurch } : {}),
      });
    }
  }

  // 3. Recorded decisions (entscheide.jsonl): at the point, at its cards, and at an ancestor (only shown, K6).
  const ahnen = new Set(vorfahren(q.key, q.punkte, q.bereiche).map((a) => `punkt:${a}`));
  const beruehrt: { e: Entscheid; felder: Set<string>; ueber?: string }[] = [];
  for (const e of q.entscheide) {
    const refs = e.bezug.map((r) => ({ r: alsPunkt(bezugOhneFeld(r)), feld: bezugFeld(r) }));
    const felder = new Set(refs.filter((x) => x.r === ref && x.feld).map((x) => x.feld as string));
    let ueber: string | undefined;
    let zaehlt = refs.some((x) => x.r === ref);
    if (!zaehlt) {
      const karte = refs.find((x) => x.r.startsWith('karte:') && kartenUeber.has(x.r.slice(6)));
      if (karte) {
        ueber = kartenUeber.get(karte.r.slice(6));
        zaehlt = true;
      }
    }
    let gruppe: string | undefined;
    if (!zaehlt) {
      const s = refs.find((x) => ahnen.has(x.r));
      if (!s) continue;
      gruppe = `sammel:${s.r.slice(6)}`;
    }
    if (zaehlt) beruehrt.push({ e, felder, ...(ueber ? { ueber } : {}) });
    const u = ueber ?? gruppe;
    add({
      art: 'entscheid',
      id: `entscheid:${e.id}`,
      ts: e.ts,
      text: e.wortlaut,
      ...(felder.size === 1 ? { feld: [...felder][0] } : {}),
      wer: werVon(e.erfasstVon),
      joeKlick: false,
      automatisch: e.herkunft !== 'session',
      erfasst: true,
      datum: e.datum,
      belegt: e.belegt,
      ...(u ? { ueber: u } : {}),
      ...(u?.startsWith('karte:') ? { task: u.slice(6) } : {}),
    });
  }

  // 4. Relations of the point, and their confirmation (Joe's only with the browser click).
  for (const b of q.beziehungen) {
    if (b.von !== ref && b.nach !== ref) continue;
    add({
      art: 'beziehung',
      id: `bez:${b.id}`,
      ts: b.ts,
      text: `${b.von} ${b.art} ${b.nach}`,
      wer: werVon(b.autor),
      joeKlick: b.klick?.quelle === 'browser-ui',
      automatisch: b.herkunft === 'berechnet',
    });
    if (b.bestaetigt)
      add({
        art: 'bestaetigt',
        id: `bez:${b.id}#bestaetigt`,
        ts: b.bestaetigt.ts,
        text: `bestätigt: ${b.von} ${b.art} ${b.nach}`,
        wer: werVon(b.bestaetigt.autor),
        joeKlick: b.bestaetigt.klick?.quelle === 'browser-ui',
        automatisch: false,
      });
  }

  // 5. punkte.jsonl: created, and changes of name, parent, area, state (K5: no author = Board, never Joe's click).
  let alt: PunktZeile | null = null;
  for (const z of q.punktZeilen) {
    const was: string[] = [];
    if (!alt) was.push(`angelegt: ${z.name}`);
    else {
      if (z.name !== alt.name) was.push(`Name: ${z.name}`);
      if (z.eltern !== alt.eltern) was.push(z.eltern ? `unter ${z.eltern}` : 'ohne Eltern');
      if (z.bereich !== alt.bereich) was.push(`Bereich: ${z.bereich ?? '–'}`);
      if (z.zustand !== alt.zustand) was.push(`Zustand: ${z.zustand ?? '–'}`);
    }
    alt = z;
    if (!was.length) continue;
    add({
      art: 'punkt',
      id: `punkte:${sha12(z)}`,
      ts: z.ts,
      text: was.join(', '),
      wer: z.autor ? werVon(z.autor) : { name: 'Board' },
      joeKlick: false,
      automatisch: false,
    });
  }

  // 6. "Stimmt so" (K3): Joe's click only with origin browser-ui.
  for (const s of q.stimmt) {
    if (s.knoten !== ref) continue;
    const joe = s.quelle === 'browser-ui';
    add({
      art: 'stimmt',
      id: `stimmt:${sha12(s)}`,
      ts: s.ts,
      text: joe ? 'Stimmt so' : 'Stimmt so (ohne Herkunft)',
      wer: null,
      joeKlick: joe,
      automatisch: false,
    });
  }

  // 7. The order (§13 Quelle 5): where the node was put, in which folder it was filed.
  const namen = new Map<string, string>();
  for (const z of q.ordnung) {
    if (z.t === 'ordner' || z.t === 'name') namen.set(z.key, z.name);
    const ordner = (r: string | null) => {
      const k = r?.startsWith('ordner:') ? r.slice(7) : null;
      return k ? `„${namen.get(k) ?? k}“` : (r ?? 'den Standardort');
    };
    let text: string | null = null;
    if (z.t === 'platz' && z.knoten.includes(ref))
      text = z.heimat ? `verschoben nach ${ordner(z.heimat)}` : 'an den Standardort gelegt';
    else if (z.t === 'ablage' && z.knoten === ref)
      text = z.entfernt ? `Ablage in ${ordner(z.ordner)} entfernt` : `abgelegt in ${ordner(z.ordner)}`;
    if (!text) continue;
    add({
      art: 'ablage',
      id: `ord:${z.id}`,
      ts: z.ts,
      text: z.herkunft === 'import' ? `${text} (Übernahme)` : text,
      wer: werVon(z.autor),
      joeKlick: z.klick?.quelle === 'browser-ui',
      automatisch: z.herkunft === 'import',
    });
  }

  // 8. Comments, change requests and hints of the level page: one line each, the state and answer in its text.
  for (const k of q.kommentare ?? []) {
    const art = k.typ === 'aenderung' ? 'Änderungswunsch' : k.typ === 'hinweis' ? 'Hinweis' : 'Kommentar';
    const stand =
      k.status === 'offen'
        ? ''
        : ` [${k.status === 'zurueckgezogen' ? 'zurückgezogen' : k.status}${k.antwort ? `: ${k.antwort}` : ''}]`;
    add({
      art: 'kommentar',
      id: `kommentar:${k.id}`,
      ts: k.at,
      text: `${art} ${ankerText(k.anker, null)}: ${k.text}${stand}`,
      wer: k.joe ? { name: 'Joe' } : werVon(k.autor),
      joeKlick: k.joe,
      automatisch: false,
    });
  }

  const eintraege = [...out.values()].sort(verlaufOrdnung);

  // "veraltet?" (§4, §12): fields with a value, a touching confirmed decision newer than the value.
  const feldTs = new Map<string, string>();
  for (const d of q.felder) {
    for (let i = q.msInfo.length - 1; i >= 0; i--) {
      const l = q.msInfo[i];
      if (!Object.prototype.hasOwnProperty.call(l.felder, d.key)) continue;
      if (feldWert(l, d.key)) feldTs.set(d.key, l.ts);
      break;
    }
  }
  type Kandidat = { zeit: number; felder: Set<string> | null; durch: VeraltetHinweis['durch'] };
  const kandidaten: Kandidat[] = [];
  for (const { e, felder, ueber } of beruehrt) {
    if (!e.belegt) continue;
    kandidaten.push({
      zeit: entscheidZeit(e),
      felder: felder.size ? felder : null,
      durch: { art: 'entscheid', id: e.id, ts: e.ts, text: kurz(e.wortlaut), ...(ueber ? { ueber } : {}) },
    });
  }
  for (const a of antworten) {
    if (!a.joe) continue;
    kandidaten.push({
      zeit: Date.parse(a.ts),
      felder: null,
      durch: { art: 'board-entscheidung', id: a.id, ts: a.ts, text: kurz(a.text), ueber: a.ueber },
    });
  }
  const veraltet: VeraltetHinweis[] = [];
  for (const [feld, ts] of feldTs) {
    const t = Date.parse(ts);
    let best: Kandidat | null = null;
    for (const k of kandidaten) {
      if (k.felder && !k.felder.has(feld)) continue;
      if (k.zeit <= t) continue;
      if (!best || k.zeit > best.zeit) best = k;
    }
    if (best) veraltet.push({ feld, feldTs: ts, feldgenau: !!best.felder, durch: best.durch });
  }

  // "abgelöst durch": relations of kind `ersetzt` touching a decision in this history.
  const ids = new Set<string>([
    ...eintraege.filter((x) => x.art === 'entscheid').map((x) => x.id),
    ...antworten.flatMap((a) => [`entscheid:${a.id}`, ...(a.frage ? [`entscheid:${a.frage}`] : [])]),
  ]);
  // A chain end that names an answer line hangs on the valid answer of that question after a change (W2).
  const abbilden = (ende: string): string => {
    const g = ende.startsWith('entscheid:') ? kette.get(ende.slice(10)) : undefined;
    return g ? `entscheid:${g.gueltig}` : ende;
  };
  const ersetzt: ErsetztKante[] = q.beziehungen
    .filter((b) => b.art === 'ersetzt')
    .map((b) => ({ id: b.id, von: abbilden(b.von), nach: abbilden(b.nach), gilt: gilt(b) }))
    .filter((b) => ids.has(b.von) || ids.has(b.nach));

  return { knoten: ref, eintraege, veraltet, ersetzt, gekuerzt };
}

/** Newest first; the same ts by id (descending), so a cursor is stable. */
export function verlaufOrdnung(a: VerlaufEintrag, b: VerlaufEintrag): number {
  if (a.ts !== b.ts) return a.ts < b.ts ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Whether an entry belongs to one of the filters (§3; stimmt and ablage are texts). */
export function passt(e: VerlaufEintrag, filter: readonly VerlaufFilter[]): boolean {
  if (!filter.length) return true;
  return filter.some((f) => {
    if (f === 'worte') return e.joeKlick || !!e.erfasst;
    if (f === 'entscheidungen') return e.art === 'entscheid' || e.art === 'board-entscheidung';
    if (f === 'arbeit') return e.art === 'karte' || e.art === 'klick';
    return ['feld', 'joe-satz', 'bilder', 'konzept', 'punkt', 'stimmt', 'ablage', 'kommentar'].includes(e.art);
  });
}

const CURSOR_RE = /^(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)\|([a-z]+:[^|\s]{1,200})$/;

export interface VerlaufAbfrage {
  filter: VerlaufFilter[];
  limit: number;
  vor: { ts: string; id: string } | null;
}

/** The query (`art`, `limit`, `vor`) checked; or the reason it is refused (400). */
export function verlaufAbfrage(q: {
  art?: unknown;
  limit?: unknown;
  vor?: unknown;
}): VerlaufAbfrage | { error: string } {
  const filter: VerlaufFilter[] = [];
  if (q.art !== undefined && q.art !== '') {
    if (typeof q.art !== 'string') return { error: `art: ${VERLAUF_FILTER.join(',')}` };
    for (const f of q.art.split(',').map((x) => x.trim())) {
      if (!(VERLAUF_FILTER as readonly string[]).includes(f))
        return { error: `art: ${f} gibt es nicht (${VERLAUF_FILTER.join(', ')})` };
      if (!filter.includes(f as VerlaufFilter)) filter.push(f as VerlaufFilter);
    }
  }
  let limit = VERLAUF_LIMIT;
  if (q.limit !== undefined && q.limit !== '') {
    const n = typeof q.limit === 'string' && /^\d{1,4}$/.test(q.limit) ? Number(q.limit) : NaN;
    if (!(n >= 1 && n <= VERLAUF_LIMIT_MAX)) return { error: `limit: 1 bis ${VERLAUF_LIMIT_MAX}` };
    limit = n;
  }
  let vor: VerlaufAbfrage['vor'] = null;
  if (q.vor !== undefined && q.vor !== '') {
    const m = typeof q.vor === 'string' ? CURSOR_RE.exec(q.vor) : null;
    if (!m || Number.isNaN(Date.parse(m[1]))) return { error: 'vor: <ts>|<id> des letzten Eintrags (aus „weiter“)' };
    vor = { ts: m[1], id: m[2] };
  }
  return { filter, limit, vor };
}

/** One page: filtered, after the cursor, at most `limit`; `weiter` is the next cursor or null. */
export function verlaufSeite(
  alle: readonly VerlaufEintrag[],
  a: VerlaufAbfrage
): { gesamt: number; eintraege: VerlaufEintrag[]; weiter: string | null } {
  const gefiltert = alle.filter((e) => passt(e, a.filter));
  const vor = a.vor;
  const rest = vor ? gefiltert.filter((e) => e.ts < vor.ts || (e.ts === vor.ts && e.id < vor.id)) : gefiltert;
  const eintraege = rest.slice(0, a.limit);
  const last = eintraege[eintraege.length - 1];
  return {
    gesamt: gefiltert.length,
    eintraege,
    weiter: rest.length > a.limit && last ? `${last.ts}|${last.id}` : null,
  };
}
