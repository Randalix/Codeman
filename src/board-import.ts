#!/usr/bin/env node
/**
 * @fileoverview `node dist/board-import.js --probe|--echt --daten <data-dir> --tw <antworten.json> [--out <dir>]`
 *
 * One-off import of the Neon tasks from Taskwarrior into the board store (board/board-import.ts).
 * It reads a FILE of collected wrapper answers and never calls the wrapper. `--probe` writes
 * nothing into the store; both modes write their report and `kandidaten-tw.jsonl` into `--out`
 * (default `<data-dir>/board-import/`). Backups are the caller's job.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { BoardStore } from './board/board-store.js';
import { loadBoardConfig } from './board/tw-source.js';
import { loadProjects } from './board/board-projects.js';
import {
  applyPlan,
  bericht,
  kandidatenJsonl,
  parseImportFile,
  quellGrenzen,
  planImport,
  type ImportBericht,
} from './board/board-import.js';

export interface CliArgs {
  modus: 'probe' | 'echt';
  daten: string;
  tw: string;
  out: string;
  /** The caller asserts the Codeman service is stopped (required for --echt). */
  serverGestoppt?: boolean;
  /** A port to probe: --echt refuses while something answers there. */
  port?: number;
  /** Count the exact `joe: ` prefix as Joe's word (belegt); off unless the wrapper guards it. */
  joePraefixBelegt?: boolean;
}

export function parseArgs(argv: readonly string[]): CliArgs | { error: string } {
  let modus: 'probe' | 'echt' | null = null;
  let daten = '';
  let tw = '';
  let out = '';
  let serverGestoppt = false;
  let port: number | undefined;
  let joePraefixBelegt = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--probe' || a === '--echt') {
      if (modus && modus !== a.slice(2)) return { error: '--probe and --echt exclude each other' };
      modus = a.slice(2) as 'probe' | 'echt';
    } else if (a === '--server-gestoppt') serverGestoppt = true;
    else if (a === '--joe-praefix-belegt') joePraefixBelegt = true;
    else if (a === '--port') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 1 || v > 65535) return { error: '--port needs a port number' };
      port = v;
    } else if (a === '--daten' || a === '--tw' || a === '--out') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) return { error: `${a} needs a value` };
      if (a === '--daten') daten = v;
      else if (a === '--tw') tw = v;
      else out = v;
    } else return { error: `unknown option ${a}` };
  }
  if (!modus) return { error: 'one of --probe or --echt is required' };
  if (!daten) return { error: '--daten <data-dir> is required' };
  if (!tw) return { error: '--tw <answers file> is required' };
  daten = resolve(daten);
  return {
    modus,
    daten,
    tw: resolve(tw),
    out: out ? resolve(out) : join(daten, 'board-import'),
    serverGestoppt,
    port,
    joePraefixBelegt,
  };
}

/** Why a real run must not start now, or null: the service is not declared stopped, or its pid file names a live process. */
export function serverProblem(args: CliArgs): string | null {
  if (args.modus !== 'echt') return null;
  if (!args.serverGestoppt)
    return 'the server keeps its card index in memory: stop it first, then pass --server-gestoppt (restart it after the import)';
  const pidFile = join(args.daten, 'web.pid');
  if (existsSync(pidFile)) {
    const pid = Number.parseInt(readFileSync(pidFile, 'utf8').trim(), 10);
    if (Number.isInteger(pid) && pid > 1) {
      try {
        process.kill(pid, 0);
        return `${pidFile} names the running process ${pid}: stop the server first`;
      } catch {
        /* not running */
      }
    }
  }
  return null;
}

/** True when something accepts a connection on 127.0.0.1:port. */
export function portAntwortet(port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((done) => {
    const s = connect({ port, host: '127.0.0.1' });
    const end = (v: boolean) => {
      s.destroy();
      done(v);
    };
    s.setTimeout(timeoutMs, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
}

/** Run one import; returns the report (also written to `<out>/import-bericht-<modus>.json`). */
export function runImport(args: CliArgs, now: () => Date = () => new Date()): ImportBericht {
  const problem = serverProblem(args);
  if (problem) throw new Error(problem);
  const text = readFileSync(args.tw, 'utf8');
  const src = parseImportFile(text);
  const store = new BoardStore(join(args.daten, 'board'));
  const jetzt = now().toISOString();
  const quelle = { antworten: src.antworten, aufgaben: src.tasks.length, fehler: src.fehler };
  const neon = loadProjects(loadBoardConfig(join(args.daten, 'board.json'))).list.find((p) => p.key === 'neon');
  const opts = { jetzt, abteilungen: neon?.abteilungen, joePraefixBelegt: args.joePraefixBelegt };
  const plan = planImport(src.tasks, store, opts);

  mkdirSync(args.out, { recursive: true });
  const kFile = join(args.out, 'kandidaten-tw.jsonl');
  writeFileSync(kFile, kandidatenJsonl(plan.kandidaten));
  const rep = bericht(args.modus, plan, quelle, plan.kandidaten.length ? kFile : null, jetzt, quellGrenzen(src.tasks));
  if (args.modus === 'echt') {
    rep.geschrieben = applyPlan(plan, store);
    const after = planImport(src.tasks, new BoardStore(join(args.daten, 'board')), opts);
    const b = bericht('echt', after, quelle, null, jetzt);
    rep.nachher = { zuSchreiben: b.zuSchreiben, konflikte: after.konflikte.length };
  }
  writeFileSync(join(args.out, `import-bericht-${args.modus}.json`), JSON.stringify(rep, null, 2) + '\n');
  return rep;
}

async function main(): Promise<number> {
  const a = parseArgs(process.argv.slice(2));
  if ('error' in a) {
    console.error(`board-import: ${a.error}`);
    return 2;
  }
  try {
    // The port is --port, else CODEMAN_PORT, else 3459: the import never runs next to a live server.
    const port = a.port ?? (Number.parseInt(process.env.CODEMAN_PORT ?? '', 10) || 3459);
    if (a.modus === 'echt' && (await portAntwortet(port)))
      throw new Error(`something answers on port ${port}: stop the server first`);
    const r = runImport(a);
    console.log(
      `${r.modus}: ${r.summe.offen} offen, ${r.summe.erledigt} erledigt; neu ${r.zuSchreiben.neu}, ergaenzt ${r.zuSchreiben.ergaenzt}, schon ${r.zuSchreiben.schon}; ` +
        `${r.konflikte.length} Konflikte, ${r.kandidaten.anzahl} Kandidaten, ${r.meilensteine.length} Meilensteine` +
        (r.geschrieben
          ? `; geschrieben ${r.geschrieben.karten} Karten / ${r.geschrieben.zeilen} Zeilen, ${r.geschrieben.fehler.length} Fehler`
          : '')
    );
    for (const h of r.quelleGrenzen?.hinweise ?? []) console.log(`Grenze der Quelle: ${h}`);
    console.log(`Bericht: ${join(a.out, `import-bericht-${r.modus}.json`)}`);
    return r.geschrieben?.fehler.length ? 1 : 0;
  } catch (err) {
    console.error(`board-import: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  void main().then((c) => (process.exitCode = c));
