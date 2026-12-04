/**
 * @fileoverview The state of EACH picture of a `board entscheidung` or `board abnahme` call, resolved in the CLI before anything is uploaded
 * (downstream, Randalix fork; Stand-Sperren S2a, stand-sperren-s2-plan.md with Nachträge 1-4). The sources, per picture, in this order and
 * never two for the same picture:
 *
 *   1. its sidecar `<file>.stand.json` (board-sidecar.ts: THE one check; its `bild_sha256` must equal the sha256 of the file),
 *   2. `--stand <datei>=<sha>` / `--ohne-stand-fuer <datei>="<Grund>"` (the picture's own statement; K11 for the `=`),
 *   3. the global `--sha` / `--ohne-stand "<Grund>"` for every picture without a sidecar and without a statement of its own.
 *
 * A picture with a sidecar may not be "without code", and a `--sha` / `--stand` that names another commit than its sidecar is a contradiction
 * (rc 2). The agent's own git (`commitStand`) runs only for a picture WITHOUT a sidecar (K1): the working tree of the agent can be another
 * one than the one that made the picture. Nothing here talks to the server, and nothing is guessed: a picture with no state at all is refused
 * with the file named. Every refusal is a usage error (rc 2); an unknown commit stays rc 4 as it is for the Abnahme today.
 *
 * @module board/board-bild-stand
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { commitStand, type CommitStand, type GitRunner } from '../board-git.js';
import { SIDECAR_MAX_BYTES, pruefeSidecar, sidecarPfad } from './board-sidecar.js';
import { normalizeOhneStand, type BildStand } from './board-store.js';

/** What the file system says about a sidecar (injectable: the tests never touch a real sidecar they did not write). */
export type SidecarLesen =
  | { art: 'keins' }
  | { art: 'symlink' }
  | { art: 'keine-datei' }
  | { art: 'zu-gross'; size: number }
  | { art: 'ok'; text: string }
  | { art: 'fehler'; grund: string };

export interface SidecarIo {
  lies(pfad: string): SidecarLesen;
}

/** The real thing: `lstat` first (a link is never followed), the size before the read. */
export const echtesSidecarIo: SidecarIo = {
  lies(pfad) {
    let st;
    try {
      st = lstatSync(pfad);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      return code === 'ENOENT' || code === 'ENOTDIR'
        ? { art: 'keins' }
        : { art: 'fehler', grund: String(code ?? 'unlesbar') };
    }
    if (st.isSymbolicLink()) return { art: 'symlink' };
    if (!st.isFile()) return { art: 'keine-datei' };
    if (st.size > SIDECAR_MAX_BYTES) return { art: 'zu-gross', size: st.size };
    try {
      return { art: 'ok', text: readFileSync(pfad, 'utf8') };
    } catch (err) {
      return { art: 'fehler', grund: String((err as NodeJS.ErrnoException).code ?? 'unlesbar') };
    }
  },
};

/** The state of one picture: a `BildStand` or a reason it has no code. */
export type BildAngabe = { stand: BildStand } | { ohneStand: { grund: string } };

export interface BildStandEingabe {
  /** Absolute paths of every picture of the call (`--datei`, the pictures of `--teil` and `--pruef`). */
  dateien: string[];
  /** Global `--sha <hex 7-40>` (for the Abnahme also `--commit <sha[@repo]>`: `sha@repo` is accepted). */
  sha?: string;
  /** Global `--ohne-stand "<Grund>"`. */
  ohneStand?: string;
  /** `--stand <datei>=<sha>`, repeatable. */
  stand?: string[];
  /** `--ohne-stand-fuer <datei>="<Grund>"`, repeatable. */
  ohneStandFuer?: string[];
  dev?: string;
  cwd: string;
  git?: GitRunner;
  now?: () => Date;
  sidecar?: SidecarIo;
  readFile?: (p: string) => Buffer;
  /** The sentence for a picture that has no state at all (names the file). */
  hinweis: (datei: string) => string;
  /**
   * Asked ONCE, and only when a picture has no state at all: is the state still required (`stand_pflicht` of board.json, as the server reads it)?
   * Not answerable (an old server, an error): the caller says true. `false`: that picture goes on without a state (`ohnePflicht`).
   */
  pflicht?: () => Promise<boolean>;
}

export type BildStandErgebnis =
  | {
      angaben: Map<string, BildAngabe>;
      /** The pictures whose state came ONLY from the global `--sha` / `--ohne-stand` (no sidecar, no statement of their own). */
      nurGlobal: Set<string>;
      /** At least one picture went on without a state because the switch `stand_pflicht` is off. */
      ohnePflicht?: boolean;
      /** The agent's own git was asked for the global `--sha` (so a request may keep the `commit` it always had). */
      globalCommit?: CommitStand;
    }
  | { error: string; rc: number };

const RC_AUFRUF = 2;
const RC_UNBEKANNT = 4;
const kurz = (p: string) => p.split('/').pop() || p;
const fehler = (error: string, rc = RC_AUFRUF): { error: string; rc: number } => ({ error, rc });

/**
 * `--stand` / `--ohne-stand-fuer` take `<datei>=<wert>`; both may hold a `=` (K11). The file is the SHORTEST prefix before a `=` that, resolved
 * like `--datei` (relative to the working folder), is exactly one file of this call; the rest after that `=` is the value. No prefix that
 * fits, several prefixes that fit DIFFERENT files, or an empty value is refused.
 */
export function trenneDateiWert(
  arg: string,
  dateien: readonly string[],
  cwd: string,
  option: string
): { datei: string; wert: string } | { error: string } {
  const treffer: { datei: string; at: number }[] = [];
  for (let i = arg.indexOf('='); i >= 0; i = arg.indexOf('=', i + 1)) {
    const prefix = arg.slice(0, i).trim();
    if (!prefix) continue;
    const abs = resolvePath(cwd, prefix);
    if (dateien.includes(abs)) treffer.push({ datei: abs, at: i });
  }
  if (!treffer.length) return { error: `${option} ${arg}: keine Datei dieses Aufrufs vor einem '='` };
  if (new Set(treffer.map((t) => t.datei)).size > 1)
    return { error: `${option} ${arg}: mehrdeutig (mehrere Dateien dieses Aufrufs passen vor einem '=')` };
  const wert = arg.slice(treffer[0].at + 1).trim();
  if (!wert) return { error: `${option} ${arg}: der Wert nach dem '=' fehlt` };
  return { datei: treffer[0].datei, wert };
}

export async function loeseBildStaende(e: BildStandEingabe): Promise<BildStandErgebnis> {
  if (e.sha !== undefined && e.ohneStand !== undefined)
    return fehler('--sha und --ohne-stand schließen sich aus: ein Stand oder der Grund, warum es keinen gibt');
  const jetzt = e.now ?? (() => new Date());
  const sidecarIo = e.sidecar ?? echtesSidecarIo;
  const lesen = e.readFile ?? ((p: string) => readFileSync(p));
  const ownSha = new Map<string, string>();
  const ownOhne = new Map<string, string>();
  const doppelt = (datei: string) =>
    fehler(`${kurz(datei)}: zwei eigene Angaben (--stand / --ohne-stand-fuer) für dasselbe Bild`);
  for (const a of e.stand ?? []) {
    const t = trenneDateiWert(a, e.dateien, e.cwd, '--stand');
    if ('error' in t) return fehler(t.error);
    if (!/^[0-9a-f]{7,40}$/i.test(t.wert))
      return fehler(`--stand ${a}: nach dem '=' 7 bis 40 Hex-Zeichen (git rev-parse --short HEAD)`);
    if (ownSha.has(t.datei) || ownOhne.has(t.datei)) return doppelt(t.datei);
    ownSha.set(t.datei, t.wert.toLowerCase());
  }
  for (const a of e.ohneStandFuer ?? []) {
    const t = trenneDateiWert(a, e.dateien, e.cwd, '--ohne-stand-fuer');
    if ('error' in t) return fehler(t.error);
    const g = normalizeOhneStand({ grund: t.wert });
    if ('error' in g) return fehler(`--ohne-stand-fuer ${a}: ${g.error.replace(/^ohneStand\.grund /, 'der Grund ')}`);
    if (ownSha.has(t.datei) || ownOhne.has(t.datei)) return doppelt(t.datei);
    ownOhne.set(t.datei, g.grund);
  }
  let globalSha: string | undefined;
  let globalRepo: string | undefined;
  if (e.sha !== undefined) {
    const [s, repo] = e.sha.split('@');
    if (!/^[0-9a-f]{7,40}$/i.test(s))
      return fehler(`--sha ${e.sha}: 7 bis 40 Hex-Zeichen (git rev-parse --short HEAD)`);
    globalSha = s.toLowerCase();
    globalRepo = repo ? repo.slice(0, 80) : undefined;
  }
  let globalOhne: string | undefined;
  if (e.ohneStand !== undefined) {
    const g = normalizeOhneStand({ grund: e.ohneStand });
    if ('error' in g) return fehler(`--ohne-stand: ${g.error.replace(/^ohneStand\.grund /, '')}`);
    globalOhne = g.grund;
  }
  // The sidecars first: nothing is asked of git before every file of the call has been read and judged.
  const sidecars = new Map<string, BildStand>();
  for (const datei of e.dateien) {
    const gelesen = sidecarIo.lies(sidecarPfad(datei));
    if (gelesen.art === 'keins') continue;
    const name = `${kurz(datei)}.stand.json`;
    if (gelesen.art === 'symlink') return fehler(`${name}: ein Symlink wird nicht gelesen`);
    if (gelesen.art === 'keine-datei') return fehler(`${name}: keine normale Datei`);
    if (gelesen.art === 'zu-gross')
      return fehler(`${name}: Sidecar zu groß (${gelesen.size} Byte, höchstens ${SIDECAR_MAX_BYTES})`);
    if (gelesen.art === 'fehler') return fehler(`${name}: nicht lesbar (${gelesen.grund})`);
    let roh: unknown;
    try {
      roh = JSON.parse(gelesen.text);
    } catch {
      return fehler(`${name}: kein gültiges JSON`);
    }
    const p = pruefeSidecar(roh, jetzt());
    if ('error' in p) return fehler(`${name}: ${p.error}`);
    let hash: string;
    try {
      hash = createHash('sha256').update(lesen(datei)).digest('hex');
    } catch {
      return fehler(`${kurz(datei)}: nicht lesbar, der Hash gegen den Sidecar lässt sich nicht prüfen`);
    }
    if (hash !== p.stand.bild_sha256)
      return fehler(`${kurz(datei)}: Bild passt nicht zu seinem Sidecar (ausgetauscht?)`);
    sidecars.set(datei, p.stand);
  }
  const angaben = new Map<string, BildAngabe>();
  const nurGlobal = new Set<string>();
  const gitCache = new Map<string, CommitStand>();
  const gitStand = async (
    sha: string,
    repo: string | undefined
  ): Promise<BildStand | { error: string; rc: number }> => {
    let c = gitCache.get(sha);
    if (!c) {
      const r = await commitStand(sha, e.dev, e.cwd, e.git, e.now);
      if ('error' in r) return fehler(r.error, RC_UNBEKANNT);
      gitCache.set(sha, r);
      c = r;
    }
    return { ...c, ...(repo ? { repo } : {}), dirty: null, quelle: 'git' };
  };
  let globalCommit: CommitStand | undefined;
  let pflichtAn: boolean | undefined;
  let ohnePflicht = false;
  for (const datei of e.dateien) {
    const name = kurz(datei);
    const sc = sidecars.get(datei);
    const eigenSha = ownSha.get(datei);
    const eigenOhne = ownOhne.get(datei);
    if (sc) {
      if (eigenOhne !== undefined)
        return fehler(`${name}: ein Bild mit Stand (Sidecar) kann nicht „ohne Code“ sein (--ohne-stand-fuer)`);
      if (globalOhne !== undefined)
        return fehler(`${name}: ein Bild mit Stand (Sidecar) kann nicht „ohne Code“ sein (--ohne-stand)`);
      for (const [wer, sha] of [
        ['--stand', eigenSha],
        ['--sha', globalSha],
      ] as const)
        if (sha !== undefined && !sc.sha.startsWith(sha))
          return fehler(`Widerspruch: ${wer} ${sha}, Sidecar von ${name} ${sc.sha}`);
      angaben.set(datei, { stand: sc });
      continue;
    }
    if (eigenSha !== undefined) {
      const g = await gitStand(eigenSha, undefined);
      if ('error' in g) return g;
      angaben.set(datei, { stand: g });
    } else if (eigenOhne !== undefined) angaben.set(datei, { ohneStand: { grund: eigenOhne } });
    else if (globalSha !== undefined) {
      const g = await gitStand(globalSha, globalRepo);
      if ('error' in g) return g;
      globalCommit = gitCache.get(globalSha);
      if (globalCommit && globalRepo) globalCommit = { ...globalCommit, repo: globalRepo };
      angaben.set(datei, { stand: g });
      nurGlobal.add(datei);
    } else if (globalOhne !== undefined) {
      angaben.set(datei, { ohneStand: { grund: globalOhne } });
      nurGlobal.add(datei);
    } else {
      pflichtAn ??= e.pflicht ? await e.pflicht() : true;
      if (pflichtAn) return fehler(e.hinweis(datei));
      ohnePflicht = true;
    }
  }
  return { angaben, nurGlobal, ...(ohnePflicht ? { ohnePflicht } : {}), ...(globalCommit ? { globalCommit } : {}) };
}
