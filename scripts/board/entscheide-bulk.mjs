#!/usr/bin/env node
/**
 * The real run of `board entscheid --bulk` (plan §5): candidate lines of the extractor (or of the
 * Taskwarrior import) into projekte/<p>/entscheide.jsonl. Plain Node, no packages.
 *
 *   node scripts/board/entscheide-bulk.mjs --daten <board-ordner> --projekt <p> --datei <kandidaten.jsonl> --probe
 *   node scripts/board/entscheide-bulk.mjs --daten <board-ordner> --projekt <p> --datei <kandidaten.jsonl> --echt --backup <datei>
 *   node scripts/board/entscheide-bulk.mjs --daten <board-ordner> --projekt <p> --zurueck <datei>
 *
 * --probe    checks every line against the project's decisions: new, already there, refused (with
 *            reason). Writes nothing.
 * --echt     copies entscheide.jsonl to --backup first (an existing backup is never overwritten),
 *            then appends the new ones (herkunft extraktor/import as the candidate says, unclear
 *            ones as unconfirmed proposals). A second run adds nothing (quelle + id).
 * --zurueck  puts the backup back; the replaced file is moved aside, never deleted.
 * No defaults for any path. Exit 0 = fine, 1 = STOPP, 2 = wrong call. The logic is
 * src/board/board-entscheide.ts (dist/); BOARD_UMZUG_SRC=1 runs it from src under tsx.
 */
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

function usage(msg) {
  if (msg) console.error(`Fehler: ${msg}`);
  console.error(
    'Aufruf: entscheide-bulk.mjs --daten <ordner> --projekt <p> (--datei <jsonl> --probe | --datei <jsonl> --echt --backup <datei> | --zurueck <datei>)'
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = {};
const modi = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--probe' || a === '--echt') modi.push(a);
  else if (['--daten', '--projekt', '--datei', '--backup', '--zurueck'].includes(a)) {
    const v = args[++i];
    if (!v || v.startsWith('--')) usage(`${a} needs a value`);
    if (a === '--zurueck') modi.push(a);
    opt[a.slice(2)] = v;
  } else usage(`unknown argument ${a}`);
}
if (!opt.daten || !opt.projekt) usage('--daten and --projekt are required');
if (!/^[a-z0-9_-]{1,40}$/.test(opt.projekt)) usage('--projekt is a project key');
if (modi.length !== 1) usage('exactly one of --probe, --echt, --zurueck');
if (modi[0] !== '--zurueck' && !opt.datei) usage(`${modi[0]} needs --datei`);
if (modi[0] === '--echt' && !opt.backup) usage('--echt needs --backup <datei>');

const libPfad =
  process.env.BOARD_UMZUG_SRC === '1'
    ? join(root, 'src', 'board', 'board-entscheide.ts')
    : join(root, 'dist', 'board', 'board-entscheide.js');
if (!existsSync(libPfad)) {
  console.error(`STOPP: ${libPfad} not found (run npm run build first)`);
  process.exit(1);
}
const lib = await import(pathToFileURL(libPfad).href);

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

function bericht(r) {
  const belegt = r.neu.filter((n) => n.belegt).length;
  const out = [
    `${r.trocken ? 'Probe' : 'Geschrieben'}: neu ${r.neu.length} (belegt ${belegt}, Vorschlag unbelegt ${r.neu.length - belegt}), schon da ${r.schonDa.length}, abgelehnt ${r.abgelehnt.length}`,
  ];
  const gruende = new Map();
  for (const a of r.abgelehnt) gruende.set(a.grund, (gruende.get(a.grund) ?? 0) + 1);
  for (const [g, n] of [...gruende].sort((x, y) => y[1] - x[1]).slice(0, 10)) out.push(`  abgelehnt ${n}×: ${g}`);
  return out.join('\n');
}

try {
  const store = new lib.EntscheidStore(opt.daten);
  const file = store.fileOf(opt.projekt);
  if (modi[0] === '--zurueck') {
    if (!existsSync(opt.zurueck)) throw new Error(`backup not found: ${opt.zurueck}`);
    const beiseite = `${file}.vor-zurueck-${stamp()}`;
    if (existsSync(file)) renameSync(file, beiseite);
    copyFileSync(opt.zurueck, file);
    console.log(
      `Zurückgestellt aus ${opt.zurueck}.${existsSync(beiseite) ? ` Die ersetzte Datei liegt unter ${beiseite}.` : ''}`
    );
  } else {
    const lines = readFileSync(opt.datei, 'utf8').split('\n');
    if (modi[0] === '--echt') {
      if (existsSync(opt.backup)) throw new Error(`backup file exists, not overwritten: ${opt.backup}`);
      if (existsSync(file)) copyFileSync(file, opt.backup);
      else writeFileSync(opt.backup, '');
      console.log(`Sicherung: ${opt.backup}`);
    }
    console.log(bericht(store.bulk(opt.projekt, lines, modi[0] === '--probe')));
  }
} catch (err) {
  console.error(`STOPP: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
