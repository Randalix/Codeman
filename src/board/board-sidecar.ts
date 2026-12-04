/**
 * @fileoverview The sidecar of a picture or video (`<full file name>.stand.json`, e.g. `x.png.stand.json`, `x.mp4.stand.json`): the platform's
 * statement of the state the picture was made at (downstream, Randalix fork; Stand-Sperren S2a, stand-sperren-s2-plan-nachtrag-3.md,
 * "FELDVERZEICHNIS Sidecar v1" of plan-bild-sha-sperren.md). Pure.
 *
 * `pruefeSidecar` is THE ONE function that says what a valid sidecar is (review N4): a later Nachtrag changes only it. It reads the fields
 * exactly as the directory names them and invents nothing: a required field that is missing or has the wrong type is refused with its NAME
 * (`ref` is no field: a sidecar with `ref` and no `branch` lacks `branch`), `gesichert` must be present and true, a time needs its zone, the
 * unknown keys go UNCHANGED into `extra` (scalars only: a list or an object is refused with the key), and the limits are refused loudly,
 * never cut. Text values may hold a newline and a tab (dev_boot is the content of a file, K12); any other control character is refused;
 * the hex and time fields stay strict. The result is a `BildStand` that has passed `normalizeBildStand`, the same check the server runs.
 *
 * @module board/board-sidecar
 */
import {
  MAX_BILD_EXTRA_KEYS,
  MAX_BILD_TEXT,
  bildTextProblem,
  normalizeBildExtra,
  normalizeBildStand,
  type BildStand,
} from './board-store.js';

/** What a sidecar file may weigh (the platform's contract: below 4 KB). */
export const SIDECAR_MAX_BYTES = 16 * 1024;
export const SIDECAR_ENDUNG = '.stand.json';

/** The sidecar's path for a picture or video file: the full name plus `.stand.json`. */
export const sidecarPfad = (bild: string): string => `${bild}${SIDECAR_ENDUNG}`;

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ZEIT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** The fields the directory names that are NOT text/hex of their own kind in `BildStand`: they live in `extra` (or are consumed). */
const EIGENE = new Set(['sha', 'head_sha', 'branch', 'repo', 'dirty', 'patch_sha256', 'bild_sha256']);
const TEXT_PFLICHT = ['profil', 'werkzeug', 'repro_cmd', 'geraet'] as const;
const HEX64_PFLICHT = ['schalterwerte_sha256'] as const;

/** `branch` and `repo` of a picture's state: the platform's text limit (1000), like every text; not trimmed (a space at the edge is refused, K30). */
const MAX_BRANCH = MAX_BILD_TEXT;
const MAX_REPO = MAX_BILD_TEXT;

export interface SidecarErgebnis {
  stand: BildStand;
}

/** A parsed sidecar (any JSON value) → the state it states, or why it is refused (the field named). `jetzt`: the time of the CLI run. */
export function pruefeSidecar(raw: unknown, jetzt: Date = new Date()): SidecarErgebnis | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { error: 'Sidecar: ein JSON-Objekt erwartet (Feldverzeichnis v1)' };
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r);
  if (keys.includes('__proto__')) return { error: 'Sidecar: der Schlüssel "__proto__" ist nicht erlaubt' };
  if (keys.length > MAX_BILD_EXTRA_KEYS)
    return { error: `Sidecar: mehr als ${MAX_BILD_EXTRA_KEYS} Schlüssel (${keys.length})` };
  const fehlt = (f: string, extra = '') => ({
    error: `Sidecar: Pflichtfeld ${f} fehlt oder hat den falschen Typ${extra}`,
  });
  // gesichert first: a state that was not pushed is no state (the platform writes the field ALWAYS).
  if (r.gesichert === undefined) return fehlt('gesichert');
  if (typeof r.gesichert !== 'boolean') return fehlt('gesichert');
  if (r.gesichert !== true)
    return { error: 'Sidecar: Stand nicht gesichert (Push fehlgeschlagen): gesichert ist false' };
  for (const f of ['sha', 'head_sha'] as const)
    if (typeof r[f] !== 'string' || !HEX40.test(r[f] as string)) return fehlt(f, ' (40 Hex-Zeichen, klein)');
  for (const [f, max] of [
    ['branch', MAX_BRANCH],
    ['repo', MAX_REPO],
  ] as const) {
    if (typeof r[f] !== 'string' || !(r[f] as string).trim())
      return fehlt(
        f,
        f === 'branch' && 'ref' in r ? ' (`ref` ist kein Feld des Feldverzeichnisses: das Feld heißt `branch`)' : ''
      );
    if ((r[f] as string).length > max) return { error: `Sidecar: ${f} ist länger als ${max} Zeichen` };
    if (/[\n\r\t]/.test(r[f] as string)) return { error: `Sidecar: ${f} muss einzeilig sein` };
    if (r[f] !== (r[f] as string).trim())
      return { error: `Sidecar: ${f} darf nicht mit einem Leerzeichen beginnen oder enden` };
  }
  if (typeof r.dirty !== 'boolean') return fehlt('dirty');
  if (r.dirty === true && (typeof r.patch_sha256 !== 'string' || !HEX64.test(r.patch_sha256)))
    return fehlt('patch_sha256', ' (Pflicht bei dirty: true, 64 Hex-Zeichen)');
  if (r.patch_sha256 !== undefined && (typeof r.patch_sha256 !== 'string' || !HEX64.test(r.patch_sha256)))
    return { error: 'Sidecar: patch_sha256 muss 64 Hex-Zeichen (klein) sein' };
  if (typeof r.bild_sha256 !== 'string' || !HEX64.test(r.bild_sha256))
    return fehlt('bild_sha256', ' (64 Hex-Zeichen, klein)');
  for (const f of HEX64_PFLICHT)
    if (typeof r[f] !== 'string' || !HEX64.test(r[f] as string)) return fehlt(f, ' (64 Hex-Zeichen, klein)');
  for (const f of TEXT_PFLICHT) {
    if (typeof r[f] !== 'string' || !(r[f] as string).length) return fehlt(f);
    const why = bildTextProblem(r[f], `Sidecar: ${f}`);
    if (why) return { error: why };
  }
  if (typeof r.zeit !== 'string' || !ZEIT_RE.test(r.zeit) || !Number.isFinite(Date.parse(r.zeit)))
    return fehlt('zeit', ' (ISO-8601 MIT Zeitzone, z. B. 2026-12-04T21:40:00+01:00)');
  // Optional fields: strict when they are there.
  if (r.dev_boot !== undefined) {
    const why = bildTextProblem(r.dev_boot, 'Sidecar: dev_boot');
    if (why) return { error: why };
  }
  if (r.godot_sha256 !== undefined && (typeof r.godot_sha256 !== 'string' || !HEX64.test(r.godot_sha256)))
    return { error: 'Sidecar: godot_sha256 muss 64 Hex-Zeichen (klein) sein' };
  if (r.abgeleitet_von !== undefined) {
    const teile = typeof r.abgeleitet_von === 'string' ? r.abgeleitet_von.split(',') : null;
    if (!teile || teile.length < 1 || teile.length > 7 || !teile.every((t) => HEX64.test(t)))
      return {
        error: 'Sidecar: abgeleitet_von muss eine Komma-Liste von 1 bis 7 Werten zu je 64 Hex-Zeichen (klein) sein',
      };
  }
  // Everything the directory does not make a field of `BildStand` goes into `extra`, unchanged (scalars only, within the limits).
  const rest: Record<string, unknown> = {};
  for (const k of keys) if (!EIGENE.has(k)) rest[k] = r[k];
  const x = normalizeBildExtra(rest, 'Sidecar');
  if ('error' in x) return x;
  const stand = normalizeBildStand({
    sha: r.sha,
    head_sha: r.head_sha,
    branch: r.branch,
    repo: r.repo,
    dirty: r.dirty,
    ...(r.patch_sha256 !== undefined ? { patch_sha256: r.patch_sha256 } : {}),
    bild_sha256: r.bild_sha256,
    quelle: 'sidecar',
    devRef: null,
    inDev: null,
    geprueftAm: jetzt.toISOString(),
    ...(Object.keys(x.extra).length ? { extra: x.extra } : {}),
  });
  if ('error' in stand) return { error: `Sidecar: ${stand.error.replace(/^stand\./, '')}` };
  return { stand };
}
