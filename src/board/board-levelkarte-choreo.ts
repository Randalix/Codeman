/**
 * @fileoverview The figures file of the layer "Choreografie" (`Lxx_choreo.json`; downstream, Randalix fork; levelkarte-ebenen-plan-nachtrag-6.md
 * and -7.md, choreo-json-form.md): checked field by field, pure. A field that is not there is simply not there; a field that is there but has
 * the wrong type is LEFT OUT and its name goes into `ungueltig` (never a value, never quietly); unknown fields of `kennzahlen` are kept as text
 * under `weitere` (never swallowed). `legende` is read as Nachtrag 7 says (in order, a single bad entry left out with its number, at most 64
 * entries), `autos` and `abschnitte` are NOT read (only their presence is noted, K23). Nothing here reads a file or the clock.
 *
 * The limit for this file is its own constant, `MAX_CHOREO_JSON_BYTES` (256 KiB), next to MAX_KENNZAHLEN_BYTES (64 KiB, the run's file):
 * the two must not be mixed up (K21).
 *
 * @module board/board-levelkarte-choreo
 */

/** What the choreography's JSON may weigh (the run's file: MAX_KENNZAHLEN_BYTES, 64 KiB). */
export const MAX_CHOREO_JSON_BYTES = 256 * 1024;
/** At most this many entries of `legende` are read; the rest is only counted ("+N weitere"). */
export const MAX_LEGENDE_EINTRAEGE = 64;
/** Display cap of the long lists (gaps, braking points, stretches without oncoming traffic, hints, other fields): "+N weitere", never cut quietly. */
export const CHOREO_LISTE_ANZEIGE = 50;

export const LEGENDE_ARTEN = [
  'linie_tempo',
  'linie_gegenspur',
  'bremsstelle',
  'typ',
  'auto',
  'gegenverkehr',
  'ohne_gegenverkehr',
  'luecke',
  'luecke_lang',
  'start',
  'ziel',
  'polizei',
  'linie_quelle',
] as const;
export const LEGENDE_SYMBOLE = ['linie', 'kreis', 'rechteck', 'pfeil', 'gestrichelt', 'quadrat'] as const;
export const ABSCHNITT_TYPEN = ['U', 'E', 'B', 'V', 'R', 'P', '?'] as const;

export interface LegendeEintrag {
  art: (typeof LEGENDE_ARTEN)[number];
  farbe: string;
  text: string;
  symbol: (typeof LEGENDE_SYMBOLE)[number] | null;
  typ: (typeof ABSCHNITT_TYPEN)[number] | null;
  von: number | null;
  bis: number | null;
  einheit: string | null;
  farbe_bis?: string;
}

export interface ChoreoKopf {
  level?: number;
  karte?: string;
  erzeugt?: string;
  dauer_s?: number;
  dev_sha?: string;
  veraltet?: boolean;
  input_sha_gespeichert?: string;
  input_sha_berechnet?: string;
  hinweise?: string[];
  bild_px?: [number, number];
  linie_quelle?: { datei: string; input_sha: string };
}

/**
 * The figures of `kennzahlen`. A field that is NOT in the file is absent here (and named in `ChoreoDaten.fehlend`: a delivery error, W3); a field
 * that is `null` in the file stays `null` (the producer says "no value": the page shows "–", no note).
 */
export interface ChoreoWerte {
  laenge_m?: number | null;
  szene_m?: number | null;
  abschnitte?: number | null;
  autos?: number | null;
  luecken?: number | null;
  luecken_summe_m?: number | null;
  luecke_max_m?: number | null;
  luecken_ueber_250?: [number, number][] | null;
  linie_kmh_min?: number | null;
  linie_kmh_max?: number | null;
  bremsstellen?: number | null;
  zeit_im_bremsen_pct?: number | null;
  bremsstellen_liste?: [number, number, number][] | null;
  aktive_bots_max?: number | null;
  autos_gegenrichtung?: number | null;
  ohne_gegenverkehr_strecken?: [number, number][] | null;
  ohne_gegenverkehr_laengste_m?: number | null;
  muster?: Partial<Record<(typeof ABSCHNITT_TYPEN)[number], number>> | null;
}

export interface ChoreoLegende {
  /**
   * `ok`: a valid list (entries in the given order); `fehlt`: no field (the fixed values, no note); `unlesbar`: there but no list (fixed values +
   * note); `leer`: a list without any entry (fixed values + the note "Legende in der Datei leer", K24).
   */
  z: 'ok' | 'fehlt' | 'unlesbar' | 'leer';
  eintraege: LegendeEintrag[];
  /** The 1-based positions of entries that were left out ("Legenden-Eintrag N unlesbar"). */
  ungueltig: number[];
  /** Entries beyond the 64 that are read ("+N weitere"). */
  mehr: number;
}

export interface ChoreoDaten {
  kopf: ChoreoKopf;
  werte: ChoreoWerte;
  /** Unknown fields of `kennzahlen` as `[key, text]` (the value as short JSON text), never swallowed. */
  weitere: [string, string][];
  legende: ChoreoLegende;
  /** `autos` / `abschnitte` are in the file but not read (K23): the page says so, in grey. */
  autosAbschnittePresent: boolean;
  /** Names (no values) of the fields that were there but invalid and are left out. */
  ungueltig: string[];
  /** The known fields of `kennzahlen` that are not in the file at all (a delivery error, W3: "Feld <name> fehlt"); `null` is not missing. */
  fehlend: string[];
}

// eslint-disable-next-line no-control-regex
const STEUER_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !STEUER_RE.test(v);
const zahl = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const ganz = (v: unknown): v is number => zahl(v) && Number.isInteger(v);
const HEX6 = /^#[0-9a-fA-F]{6}$/;
const ERZEUGT_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const paare = (v: unknown, n: number): boolean =>
  Array.isArray(v) &&
  v.every((p) => Array.isArray(p) && p.length === n && p.every((x) => typeof x === 'number' && Number.isFinite(x)));

const ZAHL_FELDER = [
  'laenge_m',
  'szene_m',
  'luecken_summe_m',
  'luecke_max_m',
  'linie_kmh_min',
  'linie_kmh_max',
  'zeit_im_bremsen_pct',
  'ohne_gegenverkehr_laengste_m',
] as const;
const GANZ_FELDER = [
  'abschnitte',
  'autos',
  'luecken',
  'bremsstellen',
  'aktive_bots_max',
  'autos_gegenrichtung',
] as const;
const LISTEN_FELDER = { luecken_ueber_250: 2, bremsstellen_liste: 3, ohne_gegenverkehr_strecken: 2 } as const;
const BEKANNT = new Set<string>([...ZAHL_FELDER, ...GANZ_FELDER, ...Object.keys(LISTEN_FELDER), 'muster']);

function pruefeLegende(raw: unknown, vorhanden: boolean): ChoreoLegende {
  if (!vorhanden) return { z: 'fehlt', eintraege: [], ungueltig: [], mehr: 0 };
  if (!Array.isArray(raw)) return { z: 'unlesbar', eintraege: [], ungueltig: [], mehr: 0 };
  const eintraege: LegendeEintrag[] = [];
  const ungueltig: number[] = [];
  raw.slice(0, MAX_LEGENDE_EINTRAEGE).forEach((e, i) => {
    const r = e && typeof e === 'object' && !Array.isArray(e) ? (e as Record<string, unknown>) : null;
    const symbol = r?.symbol ?? null;
    const typ = r?.typ ?? null;
    const von = r?.von ?? null;
    const bis = r?.bis ?? null;
    const einheit = r?.einheit ?? null;
    const gut =
      r &&
      (LEGENDE_ARTEN as readonly unknown[]).includes(r.art) &&
      typeof r.farbe === 'string' &&
      HEX6.test(r.farbe) &&
      typeof r.text === 'string' &&
      r.text.length <= 200 &&
      !STEUER_RE.test(r.text) &&
      (symbol === null || (LEGENDE_SYMBOLE as readonly unknown[]).includes(symbol)) &&
      (typ === null || (ABSCHNITT_TYPEN as readonly unknown[]).includes(typ)) &&
      (von === null || (typeof von === 'number' && Number.isFinite(von))) &&
      (bis === null || (typeof bis === 'number' && Number.isFinite(bis))) &&
      (einheit === null || text(einheit, 20)) &&
      (r.farbe_bis === undefined || (typeof r.farbe_bis === 'string' && HEX6.test(r.farbe_bis)));
    if (!gut || !r) {
      ungueltig.push(i + 1);
      return;
    }
    eintraege.push({
      art: r.art as LegendeEintrag['art'],
      farbe: r.farbe as string,
      text: r.text as string,
      symbol: symbol as LegendeEintrag['symbol'],
      typ: typ as LegendeEintrag['typ'],
      von: von as number | null,
      bis: bis as number | null,
      einheit: einheit as string | null,
      ...(r.farbe_bis !== undefined ? { farbe_bis: r.farbe_bis as string } : {}),
    });
  });
  if (raw.length === 0) return { z: 'leer', eintraege: [], ungueltig: [], mehr: 0 };
  return { z: 'ok', eintraege, ungueltig, mehr: Math.max(0, raw.length - MAX_LEGENDE_EINTRAEGE) };
}

/** The checked content of a choreography JSON; `null` when it is not an object at all. */
export function pruefeChoreo(raw: unknown): ChoreoDaten | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const has = (k: string) => Object.hasOwn(r, k) && r[k] !== undefined;
  const ungueltig: string[] = [];
  const kopf: ChoreoKopf = {};
  const setze = <K extends keyof ChoreoKopf>(k: K, ok: boolean) => {
    if (!has(k)) return;
    if (ok) kopf[k] = r[k] as ChoreoKopf[K];
    else ungueltig.push(k);
  };
  setze('level', ganz(r.level));
  setze('karte', text(r.karte, 120));
  setze(
    'erzeugt',
    typeof r.erzeugt === 'string' &&
      ERZEUGT_RE.test(r.erzeugt) &&
      Number.isFinite(Date.parse(r.erzeugt.replace(' ', 'T')))
  );
  setze('dauer_s', zahl(r.dauer_s));
  setze('dev_sha', typeof r.dev_sha === 'string' && /^[0-9a-f]{40}$/.test(r.dev_sha));
  setze('veraltet', typeof r.veraltet === 'boolean');
  setze(
    'input_sha_gespeichert',
    typeof r.input_sha_gespeichert === 'string' && /^[0-9a-f]{16}$/.test(r.input_sha_gespeichert)
  );
  setze(
    'input_sha_berechnet',
    typeof r.input_sha_berechnet === 'string' && /^[0-9a-f]{16}$/.test(r.input_sha_berechnet)
  );
  setze(
    'hinweise',
    Array.isArray(r.hinweise) && r.hinweise.every((h) => typeof h === 'string' && h.length <= 300 && !STEUER_RE.test(h))
  );
  setze('bild_px', Array.isArray(r.bild_px) && r.bild_px.length === 2 && r.bild_px.every((x) => ganz(x) && x > 0));
  if (has('linie_quelle')) {
    const q = r.linie_quelle as Record<string, unknown> | null;
    if (q && typeof q === 'object' && !Array.isArray(q) && text(q.datei, 300) && text(q.input_sha, 64))
      kopf.linie_quelle = { datei: q.datei as string, input_sha: q.input_sha as string };
    else ungueltig.push('linie_quelle');
  }

  const werte: ChoreoWerte = {};
  const weitere: [string, string][] = [];
  if (has('kennzahlen')) {
    const k = r.kennzahlen as Record<string, unknown> | null;
    if (!k || typeof k !== 'object' || Array.isArray(k)) ungueltig.push('kennzahlen');
    else {
      const kk = (n: string) => Object.hasOwn(k, n) && k[n] !== undefined;
      const w = werte as Record<string, unknown>;
      const prueft = (f: string, ok: boolean) => {
        if (!kk(f)) return;
        if (k[f] === null) w[f] = null;
        else if (ok) w[f] = k[f];
        else ungueltig.push(`kennzahlen.${f}`);
      };
      for (const f of ZAHL_FELDER) prueft(f, zahl(k[f]));
      for (const f of GANZ_FELDER) prueft(f, ganz(k[f]));
      for (const [f, n] of Object.entries(LISTEN_FELDER)) prueft(f, paare(k[f], n));
      if (kk('muster') && k.muster === null) werte.muster = null;
      else if (kk('muster')) {
        const m = k.muster as Record<string, unknown> | null;
        if (
          m &&
          typeof m === 'object' &&
          !Array.isArray(m) &&
          Object.entries(m).every(([t, n]) => (ABSCHNITT_TYPEN as readonly string[]).includes(t) && ganz(n))
        )
          werte.muster = m as ChoreoWerte['muster'];
        else ungueltig.push('kennzahlen.muster');
      }
      for (const [key, v] of Object.entries(k)) {
        if (BEKANNT.has(key) || v === undefined) continue;
        let t: string;
        try {
          t = JSON.stringify(v) ?? '';
        } catch {
          t = '';
        }
        weitere.push([key.slice(0, 60), t.length > 200 ? `${t.slice(0, 200)}…` : t]);
      }
    }
  }
  // `autos` and `abschnitte` (announced data lists) are NOT read; only that they are there is noted (K23).
  return {
    kopf,
    werte,
    weitere,
    legende: pruefeLegende(r.legende, has('legende')),
    fehlend:
      has('kennzahlen') && r.kennzahlen && typeof r.kennzahlen === 'object' && !Array.isArray(r.kennzahlen)
        ? [...BEKANNT].filter(
            (f) =>
              !Object.hasOwn(r.kennzahlen as object, f) || (r.kennzahlen as Record<string, unknown>)[f] === undefined
          )
        : has('kennzahlen')
          ? []
          : ['kennzahlen'],
    autosAbschnittePresent: has('autos') || has('abschnitte'),
    ungueltig,
  };
}
