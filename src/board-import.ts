#!/usr/bin/env node
/**
 * @fileoverview `node dist/board-import.js --probe|--echt --daten <data-dir> --tw <antworten.json> [--out <dir>]`
 *
 * One-off import of the Neon tasks from Taskwarrior into the board store (board/board-import.ts).
 * It reads a FILE of collected wrapper answers and never calls the wrapper. `--probe` writes
 * nothing into the store; both modes write their report and `kandidaten-tw.jsonl` into `--out`
 * (default `<data-dir>/board-import/`). Backups are the caller's job.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BoardStore } from './board/board-store.js';
import {
  applyPlan,
  bericht,
  kandidatenJsonl,
  parseImportFile,
  planImport,
  type ImportBericht,
} from './board/board-import.js';

export interface CliArgs {
  modus: 'probe' | 'echt';
  daten: string;
  tw: string;
  out: string;
}

export function parseArgs(argv: readonly string[]): CliArgs | { error: string } {
  let modus: 'probe' | 'echt' | null = null;
  let daten = '';
  let tw = '';
  let out = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--probe' || a === '--echt') {
      if (modus && modus !== a.slice(2)) return { error: '--probe and --echt exclude each other' };
      modus = a.slice(2) as 'probe' | 'echt';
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
  return { modus, daten, tw: resolve(tw), out: out ? resolve(out) : join(daten, 'board-import') };
}

/** Run one import; returns the report (also written to `<out>/import-bericht-<modus>.json`). */
export function runImport(args: CliArgs, now: () => Date = () => new Date()): ImportBericht {
  const text = readFileSync(args.tw, 'utf8');
  const src = parseImportFile(text);
  const store = new BoardStore(join(args.daten, 'board'));
  const jetzt = now().toISOString();
  const quelle = { antworten: src.antworten, aufgaben: src.tasks.length, fehler: src.fehler };
  const plan = planImport(src.tasks, store, { jetzt });

  mkdirSync(args.out, { recursive: true });
  const kFile = join(args.out, 'kandidaten-tw.jsonl');
  writeFileSync(kFile, kandidatenJsonl(plan.kandidaten));
  const rep = bericht(args.modus, plan, quelle, plan.kandidaten.length ? kFile : null, jetzt);
  if (args.modus === 'echt') {
    rep.geschrieben = applyPlan(plan, store);
    const after = planImport(src.tasks, new BoardStore(join(args.daten, 'board')), { jetzt });
    const b = bericht('echt', after, quelle, null, jetzt);
    rep.nachher = { zuSchreiben: b.zuSchreiben, konflikte: after.konflikte.length };
  }
  writeFileSync(join(args.out, `import-bericht-${args.modus}.json`), JSON.stringify(rep, null, 2) + '\n');
  return rep;
}

function main(): number {
  const a = parseArgs(process.argv.slice(2));
  if ('error' in a) {
    console.error(`board-import: ${a.error}`);
    return 2;
  }
  try {
    const r = runImport(a);
    console.log(
      `${r.modus}: ${r.summe.offen} offen, ${r.summe.erledigt} erledigt; neu ${r.zuSchreiben.neu}, ergaenzt ${r.zuSchreiben.ergaenzt}, schon ${r.zuSchreiben.schon}; ` +
        `${r.konflikte.length} Konflikte, ${r.kandidaten.anzahl} Kandidaten, ${r.meilensteine.length} Meilensteine` +
        (r.geschrieben
          ? `; geschrieben ${r.geschrieben.karten} Karten / ${r.geschrieben.zeilen} Zeilen, ${r.geschrieben.fehler.length} Fehler`
          : '')
    );
    console.log(`Bericht: ${join(a.out, `import-bericht-${r.modus}.json`)}`);
    return r.geschrieben?.fehler.length ? 1 : 0;
  } catch (err) {
    console.error(`board-import: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

import { fileURLToPath } from 'node:url';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
