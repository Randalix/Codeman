/**
 * @fileoverview Road profiles for the cross-section and "Wo im Spiel" of a road type's page (G2c; downstream, Randalix fork;
 * strassentypen-plan.md §4.6, review K3). The world team writes ONE file (`strassenprofile.json`, board.json
 * `projekte.<p>.strassenprofile`, an absolute path to the FILE); the board only READS it, like the level maps.
 *
 * Everything in the file is foreign input: `pruefeStrassenprofile()` is the one place that turns the raw JSON into what the
 * browser gets. A WHITELIST of fields, only finite numbers in range, short names, bounded lists, null-prototype
 * objects (a profile called `__proto__` is refused by name). A bad PROFILE falls away alone with a warning; the rest stays.
 *
 * File access (`StrassenprofileLeser`): the file's folder is probed BOUNDED first (#516), only async calls follow, and
 * `unknown` (a drive that hangs) is never "missing". The root is the real path of the file's FOLDER; the real path of the
 * file must lie inside and be a regular file (a link out of the folder is "draussen"). At most 1 MB. Only the CHECKED file
 * result is cached by real path, mtime and size; filtering to the levels the project has and bundling "Wo im Spiel" run on
 * every request against the CURRENT milestones (a level made later shows without the file changing, G2c-1).
 */

import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, sep } from 'node:path';
import { probePathKind } from '../utils/bounded-path-probe.js';
import { leseBegrenzt } from './board-levelkarte.js';
import { PUNKT_KEY_RE } from './board-punkte.js';

export const MAX_PROFIL_BYTES = 1024 * 1024;
export const MAX_PROFILE = 40;
export const MAX_SPUREN = 12;
export const MAX_IM_SPIEL_EINTRAEGE = 20_000;
export const MAX_ABSCHNITTE = 200;
/** A gap of more than this many metres starts a new section. */
export const ABSCHNITT_LUECKE_M = 15;
const MAX_ZUORDNUNG = 200;
const MAX_WARNUNGEN = 40;
const NAME_RE = /^[a-z0-9_]{1,40}$/;
const LEVEL_RE = /^lv-\d{2}$/;
const MD5_RE = /^[0-9a-f]{32}$/;
/** Names that are never a profile or a type (prototype keys). */
const VERBOTEN = new Set(['__proto__', 'constructor', 'prototype']);

export type SpurRichtung = 'vor' | 'gegen';
export type StandstreifenSeite = 'keine' | 'rechts' | 'links' | 'beide';
export type Planke = null | { art: 'immer' } | { art: 'ab_abfall'; meter: number; anstieg_meter?: number };

/** A road profile as the page draws it; metres everywhere. */
export interface Strassenprofil {
  gebaut: boolean;
  typ?: string;
  breite: number;
  gesamtbreite: number;
  spuren: { breite: number; richtung: SpurRichtung }[];
  mittelstreifen: number;
  gehweg: number;
  standstreifen: number;
  standstreifen_seite: StandstreifenSeite;
  planke: Planke;
  laterne_abstand: number | null;
  deck: boolean;
  deck_anteil?: number;
  tunnel: boolean;
  hang: boolean;
}

export interface ImSpielPunkt {
  level: string;
  meter: number;
}

export interface StrassenprofileDatei {
  roads_md5: string | null;
  erzeugt: string | null;
  profile: Record<string, Strassenprofil>;
  /** st-key → profile name (a name that exists) or null. */
  typ_zu_profil: Record<string, string | null>;
  wo_im_spiel: Record<string, ImSpielPunkt[]>;
  warnungen: string[];
}

export interface ImSpielAbschnitt {
  level: string;
  von: number;
  bis: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const im = (v: unknown, max = 100): v is number => fin(v) && v >= 0 && v <= max;
const rund = (v: number, n = 2): number => Math.round(v * 10 ** n) / 10 ** n;
const kurz = (v: unknown, n = 60): string => {
  const t = typeof v === 'string' ? v : (JSON.stringify(v) ?? String(v));
  return [...t.slice(0, n)].map((ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('') + (t.length > n ? '…' : '');
};

/** One profile, or the reason it is refused (the first wrong field). */
function profilOf(raw: unknown): Strassenprofil | string {
  if (!isObj(raw)) return 'kein Objekt';
  if (!im(raw.breite)) return 'breite: Zahl von 0 bis 100';
  const gesamt = raw.gesamtbreite === undefined ? raw.breite : raw.gesamtbreite;
  if (!im(gesamt)) return 'gesamtbreite: Zahl von 0 bis 100';
  if (!Array.isArray(raw.spuren)) return 'spuren: eine Liste';
  if (raw.spuren.length > MAX_SPUREN) return `spuren: höchstens ${MAX_SPUREN}`;
  const spuren: Strassenprofil['spuren'] = [];
  for (const s of raw.spuren) {
    if (!isObj(s) || !im(s.breite) || (s.richtung !== 'vor' && s.richtung !== 'gegen'))
      return 'spuren: {breite 0 bis 100, richtung vor|gegen}';
    spuren.push({ breite: rund(s.breite), richtung: s.richtung });
  }
  const zahl = (name: string): number | string => {
    const v = raw[name];
    if (v === undefined || v === null) return 0;
    return im(v) ? rund(v) : `${name}: Zahl von 0 bis 100`;
  };
  const mitte = zahl('mittelstreifen');
  const gehweg = zahl('gehweg');
  const stand = zahl('standstreifen');
  for (const z of [mitte, gehweg, stand]) if (typeof z === 'string') return z;
  const seite = raw.standstreifen_seite ?? 'keine';
  if (seite !== 'keine' && seite !== 'rechts' && seite !== 'links' && seite !== 'beide')
    return 'standstreifen_seite: keine|rechts|links|beide';
  let planke: Planke = null;
  if (raw.planke !== undefined && raw.planke !== null) {
    const p = raw.planke;
    if (!isObj(p)) return 'planke: null oder Objekt';
    if (p.art === 'immer') planke = { art: 'immer' };
    else if (p.art === 'ab_abfall') {
      if (!im(p.meter)) return 'planke.meter: Zahl von 0 bis 100';
      if (p.anstieg_meter !== undefined && !im(p.anstieg_meter)) return 'planke.anstieg_meter: Zahl von 0 bis 100';
      planke = {
        art: 'ab_abfall',
        meter: rund(p.meter),
        ...(p.anstieg_meter !== undefined ? { anstieg_meter: rund(p.anstieg_meter as number) } : {}),
      };
    } else return 'planke.art: immer|ab_abfall';
  }
  let laterne: number | null = null;
  if (raw.laterne_abstand !== undefined && raw.laterne_abstand !== null) {
    if (!im(raw.laterne_abstand)) return 'laterne_abstand: null oder Zahl von 0 bis 100';
    laterne = rund(raw.laterne_abstand);
  }
  const bool = (name: string, std: boolean): boolean | string => {
    const v = raw[name];
    if (v === undefined) return std;
    return typeof v === 'boolean' ? v : `${name}: true oder false`;
  };
  const deck = bool('deck', false);
  const tunnel = bool('tunnel', false);
  const hang = bool('hang', false);
  const gebaut = bool('gebaut', true);
  for (const b of [deck, tunnel, hang, gebaut]) if (typeof b === 'string') return b;
  const out: Strassenprofil = {
    gebaut: gebaut as boolean,
    breite: rund(raw.breite),
    gesamtbreite: rund(gesamt),
    spuren,
    mittelstreifen: mitte as number,
    gehweg: gehweg as number,
    standstreifen: stand as number,
    standstreifen_seite: seite,
    planke,
    laterne_abstand: laterne,
    deck: deck as boolean,
    tunnel: tunnel as boolean,
    hang: hang as boolean,
  };
  if (typeof raw.typ === 'string' && PUNKT_KEY_RE.test(raw.typ)) out.typ = raw.typ;
  if (raw.deck_anteil !== undefined) {
    if (!im(raw.deck_anteil, 1)) return 'deck_anteil: Zahl von 0 bis 1';
    out.deck_anteil = rund(raw.deck_anteil, 3);
  }
  return out;
}

export type PruefErgebnis = { datei: StrassenprofileDatei } | { fehler: string };

/**
 * The raw `strassenprofile.json` as the page may see it, or `{ fehler }` when no usable file is left (wrong `v`). A wrong
 * profile, type or entry falls away on its own with a warning; nothing is cut silently (a list over its limit is refused whole).
 */
export function pruefeStrassenprofile(raw: unknown): PruefErgebnis {
  if (!isObj(raw)) return { fehler: 'datei ungueltig' };
  if (raw.v !== 1) return { fehler: 'v: nur 1' };
  const warnungen: string[] = [];
  const warn = (t: string) => {
    if (warnungen.length < MAX_WARNUNGEN) warnungen.push(t);
  };
  const profile = Object.create(null) as Record<string, Strassenprofil>;
  if (isObj(raw.profile)) {
    let n = 0;
    for (const [name, p] of Object.entries(raw.profile)) {
      if (VERBOTEN.has(name) || !NAME_RE.test(name)) {
        warn(`profil ${kurz(name, 40)}: Name nicht erlaubt, fällt weg`);
        continue;
      }
      if (n >= MAX_PROFILE) {
        warn(`profile: mehr als ${MAX_PROFILE}, der Rest fällt weg`);
        break;
      }
      const r = profilOf(p);
      if (typeof r === 'string') warn(`profil ${name}: ${r}, fällt weg`);
      else {
        profile[name] = r;
        n++;
      }
    }
  } else warn('profile: kein Objekt');
  const typZuProfil = Object.create(null) as Record<string, string | null>;
  if (isObj(raw.typ_zu_profil)) {
    let n = 0;
    for (const [typ, name] of Object.entries(raw.typ_zu_profil)) {
      if (VERBOTEN.has(typ) || !PUNKT_KEY_RE.test(typ)) {
        warn(`typ_zu_profil ${kurz(typ, 40)}: kein Punkt-Schlüssel, fällt weg`);
        continue;
      }
      if (n++ >= MAX_ZUORDNUNG) {
        warn(`typ_zu_profil: mehr als ${MAX_ZUORDNUNG}, der Rest fällt weg`);
        break;
      }
      typZuProfil[typ] = typeof name === 'string' && Object.hasOwn(profile, name) ? name : null;
    }
  }
  const wo = Object.create(null) as Record<string, ImSpielPunkt[]>;
  if (isObj(raw.wo_im_spiel)) {
    let n = 0;
    for (const [typ, liste] of Object.entries(raw.wo_im_spiel)) {
      if (VERBOTEN.has(typ) || !PUNKT_KEY_RE.test(typ)) {
        warn(`wo_im_spiel ${kurz(typ, 40)}: kein Punkt-Schlüssel, fällt weg`);
        continue;
      }
      if (n++ >= MAX_ZUORDNUNG) break;
      if (!Array.isArray(liste)) {
        warn(`wo_im_spiel ${typ}: keine Liste, fällt weg`);
        continue;
      }
      if (liste.length > MAX_IM_SPIEL_EINTRAEGE) {
        warn(`wo_im_spiel ${typ}: ${liste.length} Einträge (mehr als ${MAX_IM_SPIEL_EINTRAEGE}), fällt weg`);
        continue;
      }
      const punkte: ImSpielPunkt[] = [];
      let schlecht = 0;
      for (const e of liste) {
        if (
          isObj(e) &&
          typeof e.level === 'string' &&
          LEVEL_RE.test(e.level) &&
          fin(e.meter) &&
          e.meter >= 0 &&
          e.meter <= 1e6
        )
          punkte.push({ level: e.level, meter: e.meter });
        else schlecht++;
      }
      if (schlecht) warn(`wo_im_spiel ${typ}: ${schlecht} ungültige Einträge übersprungen`);
      wo[typ] = punkte;
    }
  }
  return {
    datei: {
      roads_md5: typeof raw.roads_md5 === 'string' && MD5_RE.test(raw.roads_md5) ? raw.roads_md5 : null,
      erzeugt: typeof raw.erzeugt === 'string' ? kurz(raw.erzeugt, 40) : null,
      profile,
      typ_zu_profil: typZuProfil,
      wo_im_spiel: wo,
      warnungen,
    },
  };
}

/**
 * "Wo im Spiel" of one type bundled to sections `{ level, von, bis }` (K3): the metres of each level sorted; a gap of more
 * than 15 m starts a new section (exactly 15 m stays one). Only levels in `vorhanden` (the project's milestones) count; the
 * points of any other level are counted in `ohneLevel`. At most 200 sections (`gekuerzt` says it was more).
 */
export function imSpielAbschnitte(
  punkte: readonly ImSpielPunkt[],
  vorhanden: ReadonlySet<string>
): { abschnitte: ImSpielAbschnitt[]; ohneLevel: number; gekuerzt: boolean } {
  const jeLevel = new Map<string, number[]>();
  let ohne = 0;
  for (const p of punkte) {
    if (!vorhanden.has(p.level)) {
      ohne++;
      continue;
    }
    const l = jeLevel.get(p.level);
    if (l) l.push(p.meter);
    else jeLevel.set(p.level, [p.meter]);
  }
  const out: ImSpielAbschnitt[] = [];
  for (const level of [...jeLevel.keys()].sort()) {
    const m = (jeLevel.get(level) as number[]).sort((a, b) => a - b);
    let von = m[0];
    let bis = m[0];
    for (let i = 1; i < m.length; i++) {
      if (Math.round((m[i] - bis) * 10) / 10 > ABSCHNITT_LUECKE_M) {
        out.push({ level, von: rund(von, 1), bis: rund(bis, 1) });
        von = m[i];
      }
      bis = m[i];
    }
    out.push({ level, von: rund(von, 1), bis: rund(bis, 1) });
  }
  return { abschnitte: out.slice(0, MAX_ABSCHNITTE), ohneLevel: ohne, gekuerzt: out.length > MAX_ABSCHNITTE };
}

export type LeseErgebnis =
  | { ok: true; datei: StrassenprofileDatei }
  | { ok: false; grund: 'aus' | 'fehlt' | 'unlesbar' | 'draussen' | 'zu gross' | 'kaputt' };

interface CacheEintrag {
  schluessel: string;
  ergebnis: LeseErgebnis;
}

/**
 * Reads and checks the configured file. `pfad` null, relative or empty switches the way off (`aus`). The checked result is
 * cached by real path, mtime and size: an unchanged file is not read again.
 */
export class StrassenprofileLeser {
  private cache: CacheEintrag | null = null;
  /** What was logged last, so a file that stays broken does not fill the log on every request. */
  private geloggt = '';

  constructor(private readonly log: (text: string) => void = (t) => console.warn(t)) {}

  private melde(art: string, text: string): void {
    const k = `${art}:${text}`;
    if (k === this.geloggt) return;
    this.geloggt = k;
    this.log(`[board] strassenprofile: ${text}`);
  }

  async lesen(pfad: unknown): Promise<LeseErgebnis> {
    if (typeof pfad !== 'string' || !pfad.trim() || !isAbsolute(pfad.trim())) return { ok: false, grund: 'aus' };
    const datei = pfad.trim();
    const ordner = dirname(datei);
    const rk = await probePathKind(ordner, { pastCap: true });
    // A drive that does not answer: no file this time, never "missing" and never an error for the page (G2c-3).
    if (rk === 'unknown') return { ok: false, grund: 'unlesbar' };
    if (rk !== 'directory') return { ok: false, grund: 'fehlt' };
    const fk = await probePathKind(datei, { pastCap: true });
    if (fk === 'unknown') return { ok: false, grund: 'unlesbar' };
    if (fk !== 'file') return { ok: false, grund: 'fehlt' };
    let rf: string;
    let size: number;
    let mtimeMs: number;
    try {
      const [rd, f] = await Promise.all([realpath(ordner), realpath(datei)]);
      // The root is the real path of the file's folder; the file's real path must lie inside it (G2c-2).
      if (!f.startsWith(rd.endsWith(sep) ? rd : rd + sep)) {
        this.melde('draussen', 'die Datei liegt außerhalb ihres Ordners, ignoriert');
        return { ok: false, grund: 'draussen' };
      }
      const st = await stat(f);
      if (!st.isFile()) return { ok: false, grund: 'fehlt' };
      rf = f;
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, grund: 'fehlt' };
      this.melde('unlesbar', `nicht lesbar (${code ?? 'Fehler'})`);
      return { ok: false, grund: 'unlesbar' };
    }
    const schluessel = `${rf}|${mtimeMs}|${size}`;
    if (this.cache?.schluessel === schluessel) return this.cache.ergebnis;
    const ergebnis = await this.einlesen(rf, size);
    this.cache = { schluessel, ergebnis };
    return ergebnis;
  }

  private async einlesen(pfad: string, size: number): Promise<LeseErgebnis> {
    let text: string | 'zu gross';
    try {
      text = await leseBegrenzt(pfad, size, MAX_PROFIL_BYTES);
    } catch (err) {
      this.melde('unlesbar', `nicht lesbar (${(err as NodeJS.ErrnoException)?.code ?? 'Fehler'})`);
      return { ok: false, grund: 'unlesbar' };
    }
    if (text === 'zu gross') {
      this.melde('gross', `Datei größer als ${MAX_PROFIL_BYTES} Bytes, ignoriert`);
      return { ok: false, grund: 'zu gross' };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.melde('kaputt', 'Datei ist kein JSON, ignoriert');
      return { ok: false, grund: 'kaputt' };
    }
    const r = pruefeStrassenprofile(raw);
    if ('fehler' in r) {
      this.melde('kaputt', `Datei ungültig (${r.fehler}), ignoriert`);
      return { ok: false, grund: 'kaputt' };
    }
    for (const w of r.datei.warnungen) this.melde('warnung', w);
    return { ok: true, datei: r.datei };
  }
}

/** What a type's profile answer carries (the page draws from it): the profile of the type, "Wo im Spiel", the file's stand. */
export interface StrasseAntwort {
  profil: Strassenprofil | null;
  imSpiel: ImSpielAbschnitt[];
  /** Points of the type in levels the project has no milestone for (not shown). */
  ohneLevel: number;
  stand: { erzeugt: string | null; roads_md5: string | null };
}

/** The answer for one type from the checked file and the CURRENT milestone keys; pure. */
export function strasseAntwort(
  datei: StrassenprofileDatei,
  key: string,
  vorhandeneLevel: ReadonlySet<string>
): StrasseAntwort {
  const name = Object.hasOwn(datei.typ_zu_profil, key) ? datei.typ_zu_profil[key] : null;
  const profil = name && Object.hasOwn(datei.profile, name) ? datei.profile[name] : null;
  const punkte = Object.hasOwn(datei.wo_im_spiel, key) ? datei.wo_im_spiel[key] : [];
  const w = imSpielAbschnitte(punkte, vorhandeneLevel);
  return {
    profil,
    imSpiel: w.abschnitte,
    ohneLevel: w.ohneLevel,
    stand: { erzeugt: datei.erzeugt, roads_md5: datei.roads_md5 },
  };
}

/** What the small drawing of a tile needs: no type name, no lamp spacing, no deck share. */
export type MiniProfil = Omit<Strassenprofil, 'typ' | 'deck_anteil' | 'laterne_abstand' | 'gebaut'>;

/** The small profile of one type for the family and board answers (G2c), or null when the type has none. */
export function miniProfilFuer(datei: StrassenprofileDatei | null, key: string): MiniProfil | null {
  if (!datei || !Object.hasOwn(datei.typ_zu_profil, key)) return null;
  const name = datei.typ_zu_profil[key];
  if (!name || !Object.hasOwn(datei.profile, name)) return null;
  const p = datei.profile[name];
  return {
    breite: p.breite,
    gesamtbreite: p.gesamtbreite,
    spuren: p.spuren,
    mittelstreifen: p.mittelstreifen,
    gehweg: p.gehweg,
    standstreifen: p.standstreifen,
    standstreifen_seite: p.standstreifen_seite,
    planke: p.planke,
    deck: p.deck,
    tunnel: p.tunnel,
    hang: p.hang,
  };
}
