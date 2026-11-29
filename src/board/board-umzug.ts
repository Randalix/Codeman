/**
 * @fileoverview The move from the old board layout to one folder per project (Weg A;
 * downstream, Randalix fork; src/board/). Library behind `scripts/board/umzug-weg-a.mjs`.
 *
 *   board/<task>.jsonl            -> board/projekte/<projekt>/karten/<task>.jsonl
 *   board/files/<task>/<id>       -> board/projekte/<projekt>/dateien/<task>/<id>
 *   board/meilensteine/<p>/...    -> board/projekte/<p>/meilensteine/...
 *
 * The project of a card comes from its protocol, by the rules BoardStore uses (a `projekt`
 * entry's `nach`, else the newest plan's `projekt`), then from an optional task -> project map
 * (`zuordnung`, what the board showed), else `_ohne`. Paths are built with board-paths.ts and
 * lines are read with parseEntryLine, so the checks are the store's own.
 *
 * Order of a real run: plan (every deviation stops), tar backup, copy to `<target>.umzug-tmp`
 * and rename, check each copy by sha256, and only then remove the old files. Nothing is
 * removed before every copy checked out; a second run finds nothing to do. Every deviation is
 * a `UmzugStopp` (the script exits non-zero). The data folder is always passed in: this module
 * knows no default and never looks at the live data directory.
 */

import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { OHNE, PROJEKT_DIR_RE, dateienDir, kartenDir, meilensteineDir } from './board-paths.js';
import { UUID_RE, parseEntryLine } from './board-store.js';

export class UmzugStopp extends Error {}

export type UmzugArt = 'karte' | 'datei' | 'meilenstein';

export interface UmzugPosten {
  art: UmzugArt;
  projekt: string;
  /** Relative to the board folder. */
  von: string;
  nach: string;
  sha256: string;
  size: number;
  /** The old file still exists (false: only the new one does, nothing to copy). */
  alt: boolean;
  /** The target already holds exactly these bytes. */
  schonDa: boolean;
}

export interface UmzugPlan {
  posten: UmzugPosten[];
  /** Entries of the board folder the move does not touch (listed, never changed). */
  ignoriert: string[];
  /** Cards that end in `_ohne`, by where that came from; only `keins` counts against `ohneErlaubt`.
   * `nurKopien`: a copies folder (files/<task>) with no protocol anywhere: reported apart, never counted as a card. */
  nachOhne: { zuordnung: string[]; protokoll: string[]; keins: string[]; nurKopien: string[] };
  /** Half-written targets (`*.umzug-tmp`) a crashed run left in the new layout; a real run removes them. */
  tmpReste: string[];
}

export interface UmzugOptionen {
  /** task uuid -> project key, used when the protocol names none. */
  zuordnung?: Record<string, string>;
  /** How many cards may end in `_ohne` with neither a protocol project nor an entry in the map (default 0). */
  ohneErlaubt?: number;
  /** Test hooks: called after the n-th (1-based) copy / removal; may throw to simulate a crash. */
  nachKopie?: (n: number, p: UmzugPosten) => void;
  nachLoeschen?: (n: number, p: UmzugPosten) => void;
}

export function sha256Datei(pfad: string): string {
  const h = createHash('sha256');
  const fd = openSync(pfad, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}

function stopp(msg: string): never {
  throw new UmzugStopp(msg);
}

/** All regular files under `dir` (relative, `/`-joined); a symlink or special file stops the run. */
function dateien(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const n of readdirSync(join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${n}` : n;
      const st = lstatSync(join(dir, r));
      if (st.isSymbolicLink()) stopp(`symbolic link, not moved: ${join(dir, r)}`);
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) out.push(r);
      else stopp(`not a regular file: ${join(dir, r)}`);
    }
  };
  walk('');
  return out;
}

/** Which project a protocol puts its card in: the newest valid move, else the newest plan's project. */
export function projektAusProtokoll(task: string, text: string): string | null {
  let aus: string | null = null;
  let plan: string | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const e = parseEntryLine(line, task);
    if (!e) continue;
    if (e.station === 'projekt' && e.wechsel && PROJEKT_DIR_RE.test(e.wechsel.nach)) aus = e.wechsel.nach;
    const p = e.plan?.projekt;
    if (typeof p === 'string' && PROJEKT_DIR_RE.test(p)) plan = p;
  }
  return aus ?? plan;
}

/** task -> project for what already lives in the new layout (protocols decide over stray copies). */
function neuerIndex(board: string): Map<string, string> {
  const map = new Map<string, string>();
  let projekte: string[] = [];
  try {
    projekte = readdirSync(join(board, 'projekte')).filter((n) => PROJEKT_DIR_RE.test(n));
  } catch {
    return map;
  }
  for (const p of projekte.sort()) {
    for (const sub of ['karten', 'dateien'] as const) {
      let names: string[] = [];
      try {
        names = readdirSync(join(board, 'projekte', p, sub));
      } catch {
        continue;
      }
      for (const n of names) {
        const task = sub === 'karten' ? (n.endsWith('.jsonl') ? n.slice(0, -6) : '') : n;
        if (!UUID_RE.test(task)) continue;
        if (sub === 'karten' || !map.has(task)) map.set(task, p);
      }
    }
  }
  return map;
}

/** `*.umzug-tmp` files below projekte/ (our own half-written targets), relative to the board folder. */
function findeTmpReste(board: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names.sort()) {
      const abs = join(dir, n);
      const st = lstatSync(abs);
      if (st.isDirectory()) walk(abs);
      else if (st.isFile() && n.endsWith('.umzug-tmp')) out.push(relative(board, abs).split(sep).join('/'));
    }
  };
  walk(join(board, 'projekte'));
  return out;
}

/** The whole plan, reading only. Throws UmzugStopp on anything that does not fit. */
export function planeUmzug(boardIn: string, opt: UmzugOptionen = {}): UmzugPlan {
  const board = resolve(boardIn);
  let st;
  try {
    st = statSync(board);
  } catch {
    return stopp(`board folder not found: ${board}`);
  }
  if (!st.isDirectory()) stopp(`not a folder: ${board}`);
  const rel = (p: string): string => relative(board, p).split(sep).join('/');
  const posten: UmzugPosten[] = [];
  const ignoriert: string[] = [];
  const neu = neuerIndex(board);
  const zuord = opt.zuordnung ?? {};
  for (const [t, p] of Object.entries(zuord)) {
    if (!UUID_RE.test(t) || !PROJEKT_DIR_RE.test(p)) stopp(`bad entry in the assignment map: ${t} -> ${p}`);
  }

  const add = (art: UmzugArt, projekt: string, vonAbs: string, nachAbs: string): void => {
    const alt = existsSync(vonAbs);
    const da = existsSync(nachAbs);
    if (!alt && !da) return;
    const shaAlt = alt ? sha256Datei(vonAbs) : null;
    const shaNeu = da ? sha256Datei(nachAbs) : null;
    if (alt && da && shaAlt !== shaNeu)
      stopp(`target exists with other content: ${rel(nachAbs)} (source ${rel(vonAbs)})`);
    posten.push({
      art,
      projekt,
      von: rel(vonAbs),
      nach: rel(nachAbs),
      sha256: (shaAlt ?? shaNeu)!,
      size: statSync(alt ? vonAbs : nachAbs).size,
      alt,
      schonDa: da,
    });
  };

  // The project of each card, decided once per task.
  const nachOhne: UmzugPlan['nachOhne'] = { zuordnung: [], protokoll: [], keins: [], nurKopien: [] };
  const projektVon = new Map<string, string>();
  const decide = (task: string): string => {
    const have = projektVon.get(task);
    if (have) return have;
    let p: string | null = null;
    const alt = join(board, `${task}.jsonl`);
    if (existsSync(alt)) p = projektAusProtokoll(task, readFileSync(alt, 'utf8'));
    if (p && neu.has(task) && neu.get(task) !== p) {
      // The old protocol and the new one disagree about the folder: do not guess.
      stopp(`card ${task} is in projekte/${neu.get(task)} but its protocol says ${p}`);
    }
    const neuKarte = neu.has(task) && existsSync(join(kartenDir(board, neu.get(task)!), `${task}.jsonl`));
    const hatKarte = existsSync(alt) || neuKarte;
    if (p) {
      if (p === OHNE && !neu.has(task)) nachOhne.protokoll.push(task);
    } else if (neu.has(task)) {
      p = neu.get(task)!;
    } else if (zuord[task]) {
      p = zuord[task];
      if (p === OHNE) nachOhne.zuordnung.push(task);
    } else if (!hatKarte) {
      // copies of a card that was never written: not a card, listed apart
      p = OHNE;
      nachOhne.nurKopien.push(task);
    } else {
      p = OHNE;
      nachOhne.keins.push(task);
    }
    projektVon.set(task, p);
    return p;
  };

  let names: string[] = [];
  try {
    names = readdirSync(board).sort();
  } catch {
    names = [];
  }
  for (const n of names) {
    const abs = join(board, n);
    const ls = lstatSync(abs);
    if (ls.isSymbolicLink()) stopp(`symbolic link in the board folder: ${n}`);
    if (n.endsWith('.jsonl')) {
      const task = n.slice(0, -6);
      if (!UUID_RE.test(task)) stopp(`protocol file with a name that is no task uuid: ${n}`);
      if (!ls.isFile()) stopp(`not a regular file: ${n}`);
      const p = decide(task);
      add('karte', p, abs, join(kartenDir(board, p), n));
    } else if (n === 'files') {
      if (!ls.isDirectory()) stopp('board/files is not a folder');
      for (const t of readdirSync(abs).sort()) {
        if (!UUID_RE.test(t)) stopp(`board/files/${t} is no task uuid`);
        const p = decide(t);
        for (const f of dateien(join(abs, t))) {
          add('datei', p, join(abs, t, f), join(dateienDir(board, p), t, f));
        }
      }
    } else if (n === 'meilensteine') {
      if (!ls.isDirectory()) stopp('board/meilensteine is not a folder');
      for (const p of readdirSync(abs).sort()) {
        if (!PROJEKT_DIR_RE.test(p)) stopp(`board/meilensteine/${p} is no project key`);
        for (const f of dateien(join(abs, p))) {
          add('meilenstein', p, join(abs, p, f), join(meilensteineDir(board, p), f));
        }
      }
    } else if (n !== 'projekte') {
      ignoriert.push(n);
    }
  }
  const erlaubt = opt.ohneErlaubt ?? 0;
  if (nachOhne.keins.length > erlaubt) {
    stopp(
      `${nachOhne.keins.length} card(s) would go to _ohne with no project in the protocol or the assignment map ` +
        `(allowed: ${erlaubt}): ${nachOhne.keins.join(', ')}`
    );
  }
  return { posten, ignoriert, nachOhne, tmpReste: findeTmpReste(board) };
}

/** What a probe prints: one line per file, `von -> nach  sha256  bytes  [status]`. */
export function probeText(plan: UmzugPlan): string {
  const lines = plan.posten.map((p) => {
    const st = p.alt ? (p.schonDa ? 'ziel schon da' : 'zu kopieren') : 'schon umgezogen';
    return `${p.von} -> ${p.nach}\t${p.sha256}\t${p.size}\t${st}`;
  });
  const offen = plan.posten.filter((p) => p.alt).length;
  lines.push(`Summe: ${plan.posten.length} Dateien, ${offen} noch im alten Platz`);
  const o = plan.nachOhne;
  lines.push(
    `nachOhne: ${o.zuordnung.length + o.protokoll.length + o.keins.length}` +
      ` (aus der Zuordnung ausdrücklich ${o.zuordnung.length}, aus dem Protokoll ${o.protokoll.length}, ohne beides ${o.keins.length})`
  );
  lines.push(`nachOhne nur Kopien ohne Protokoll: ${o.nurKopien.length}`);
  for (const [k, ids] of Object.entries(o)) if (ids.length) lines.push(`nachOhne ${k}: ${ids.join(', ')}`);
  if (plan.tmpReste.length) lines.push(`umzug-tmp (werden beim echten Lauf entfernt): ${plan.tmpReste.join(', ')}`);
  for (const i of plan.ignoriert) lines.push(`ignoriert: ${i}`);
  return lines.join('\n');
}

function tarBin(): string {
  return process.env.BOARD_UMZUG_TAR || 'tar';
}

function tar(args: string[]): string {
  const r = spawnSync(tarBin(), args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error || r.status !== 0) stopp(`tar ${args[0]} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout;
}

/** The sidecar that holds the backup's sha256 (`sha256sum` format). */
export function tarSumme(tarPfad: string): string {
  return `${resolve(tarPfad)}.sha256`;
}

/**
 * Backup of the whole board folder as `<tar>` plus `<tar>.sha256`; refuses an existing file or a
 * path inside the folder.
 */
export function sichere(boardIn: string, tarPfad: string): { eintraege: number; sha256: string } {
  const board = resolve(boardIn);
  const ziel = resolve(tarPfad);
  if (ziel === board || ziel.startsWith(board + sep)) stopp('the backup must lie outside the board folder');
  if (existsSync(ziel)) stopp(`backup file exists, not overwritten: ${ziel}`);
  if (existsSync(tarSumme(ziel))) stopp(`checksum file exists, not overwritten: ${tarSumme(ziel)}`);
  mkdirSync(dirname(ziel), { recursive: true });
  tar(['-cf', ziel, '-C', dirname(board), basename(board)]);
  const liste = tar(['-tf', ziel]).split('\n').filter(Boolean);
  if (liste.length === 0) stopp('backup is empty');
  const sha256 = sha256Datei(ziel);
  writeFileSync(tarSumme(ziel), `${sha256}  ${basename(ziel)}\n`, { mode: 0o600 });
  return { eintraege: liste.length, sha256 };
}

export interface UmzugErgebnis {
  kopiert: number;
  geloescht: number;
  nichtsZuTun: boolean;
  backupEintraege?: number;
  backupSha256?: string;
}

/** The real run. `backup` is the tar path; it is written only when there is something to move. */
export function fuehreUmzugAus(boardIn: string, backup: string, opt: UmzugOptionen = {}): UmzugErgebnis {
  const board = resolve(boardIn);
  const plan = planeUmzug(board, opt);
  const offen = plan.posten.filter((p) => p.alt);
  if (offen.length === 0) return { kopiert: 0, geloescht: 0, nichtsZuTun: true };
  const gesichert = sichere(board, backup);
  for (const t of plan.tmpReste) rmSync(join(board, t), { force: true });

  let kopiert = 0;
  for (const p of offen) {
    const von = join(board, p.von);
    const nach = join(board, p.nach);
    if (p.schonDa) continue;
    mkdirSync(dirname(nach), { recursive: true, mode: 0o700 });
    const tmp = `${nach}.umzug-tmp`;
    copyFileSync(von, tmp);
    const st = statSync(von);
    chmodSync(tmp, st.mode & 0o777);
    utimesSync(tmp, st.atime, st.mtime);
    renameSync(tmp, nach);
    kopiert++;
    opt.nachKopie?.(kopiert, p);
  }
  // Every copy is checked before anything old goes.
  for (const p of plan.posten) {
    const nach = join(board, p.nach);
    if (!existsSync(nach)) stopp(`copy missing after the move: ${p.nach}`);
    if (sha256Datei(nach) !== p.sha256) stopp(`sha256 differs after copying: ${p.nach}`);
    if (p.alt && sha256Datei(join(board, p.von)) !== p.sha256) stopp(`source changed during the move: ${p.von}`);
  }
  let geloescht = 0;
  for (const p of offen) {
    rmSync(join(board, p.von));
    geloescht++;
    opt.nachLoeschen?.(geloescht, p);
  }
  // Emptied old folders go too; anything still holding something stays.
  for (const p of offen) {
    let d = dirname(join(board, p.von));
    while (d !== board && d.startsWith(board + sep)) {
      try {
        rmdirSync(d);
      } catch {
        break;
      }
      d = dirname(d);
    }
  }
  return {
    kopiert,
    geloescht,
    nichtsZuTun: false,
    backupEintraege: gesichert.eintraege,
    backupSha256: gesichert.sha256,
  };
}

/**
 * Restore from a backup tar: the tar is unpacked next to the board folder and checked, the
 * current folder is moved aside (`<board>.vor-zurueck-<time>`, never deleted) and the unpacked
 * one takes its place. Returns where the replaced folder went.
 */
export function stelleWiederHer(boardIn: string, tarPfad: string, jetzt: () => Date = () => new Date()): string {
  const board = resolve(boardIn);
  const tarFile = resolve(tarPfad);
  if (!existsSync(tarFile)) stopp(`backup not found: ${tarFile}`);
  if (!existsSync(tarSumme(tarFile))) stopp(`no checksum file beside the backup: ${tarSumme(tarFile)}`);
  const soll = readFileSync(tarSumme(tarFile), 'utf8').trim().split(/\s+/)[0];
  if (sha256Datei(tarFile) !== soll) stopp(`sha256 of the backup differs from ${tarSumme(tarFile)}: not restored`);
  const name = basename(board);
  const liste = tar(['-tf', tarFile]).split('\n').filter(Boolean);
  if (liste.length === 0) stopp('backup is empty');
  for (const e of liste) {
    const teile = e.split('/').filter(Boolean);
    if (e.startsWith('/') || teile.includes('..') || teile[0] !== name) stopp(`backup entry outside ${name}/: ${e}`);
  }
  const parent = dirname(board);
  const tmp = mkdtempSync(join(parent, `.${name}-zurueck-`));
  try {
    tar(['-xf', tarFile, '-C', tmp]);
    const entpackt = join(tmp, name);
    if (!existsSync(entpackt)) stopp('backup holds no board folder');
    const stamp = jetzt().toISOString().replace(/[:.]/g, '-');
    const beiseite = join(parent, `${name}.vor-zurueck-${stamp}`);
    if (existsSync(beiseite)) stopp(`target for the replaced folder exists: ${beiseite}`);
    if (existsSync(board)) renameSync(board, beiseite);
    renameSync(entpackt, board);
    return beiseite;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
