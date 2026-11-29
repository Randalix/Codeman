#!/usr/bin/env node
/**
 * Board move to one folder per project (Weg A), plan §9. Plain Node, no packages.
 *
 *   node scripts/board/umzug-weg-a.mjs --daten <board-ordner> --probe
 *   node scripts/board/umzug-weg-a.mjs --daten <board-ordner> --echt --backup <datei.tar> [--zuordnung <datei.json>]
 *   node scripts/board/umzug-weg-a.mjs --daten <board-ordner> --zurueck <datei.tar>
 *
 * --probe     lists every file with target and sha256, writes nothing.
 * --echt      tar backup of the board folder, copy, sha256 check of every copy, and only then
 *             removes the old files. A second run changes nothing.
 * --zurueck   checks the backup against its .sha256 file, then restores it; the replaced folder is moved aside, never deleted.
 * --ohne-erlaubt <n>  how many cards may go to _ohne with neither a protocol project nor a map entry
 *             (default 0; more is STOPP for --probe and --echt; an explicit "_ohne" in the map does not count).
 * --zuordnung JSON file {"<task uuid>": "<project key>"} for cards whose protocol names no
 *             project (what the board showed); everything else goes to _ohne.
 *
 * --daten is always required: there is no default, so the script never touches a live store by
 * accident. Exit 0 = fine, 1 = STOPP (any deviation), 2 = wrong call.
 * The logic is src/board/board-umzug.ts (built to dist/); BOARD_UMZUG_SRC=1 runs it from src
 * under tsx instead.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

function usage(msg) {
  if (msg) console.error(`Fehler: ${msg}`);
  console.error(
    'Aufruf: umzug-weg-a.mjs --daten <board-ordner> (--probe | --echt --backup <tar> [--zuordnung <json>] | --zurueck <tar>)'
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = {};
const modi = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--probe' || a === '--echt') modi.push(a);
  else if (a === '--zurueck') {
    modi.push(a);
    opt.zurueck = args[++i];
  } else if (a === '--daten') opt.daten = args[++i];
  else if (a === '--backup') opt.backup = args[++i];
  else if (a === '--zuordnung') opt.zuordnung = args[++i];
  else if (a === '--ohne-erlaubt') opt.ohneErlaubt = Number(args[++i]);
  else usage(`unknown argument ${a}`);
}
if (!opt.daten) usage('--daten <board-ordner> is required');
if (modi.length !== 1) usage('exactly one of --probe, --echt, --zurueck');
if (opt.ohneErlaubt !== undefined && !(Number.isInteger(opt.ohneErlaubt) && opt.ohneErlaubt >= 0))
  usage('--ohne-erlaubt needs a whole number >= 0');
if (modi[0] === '--echt' && !opt.backup) usage('--echt needs --backup <tar>');
if (modi[0] === '--zurueck' && !opt.zurueck) usage('--zurueck needs the tar file');

const libPfad =
  process.env.BOARD_UMZUG_SRC === '1'
    ? join(root, 'src', 'board', 'board-umzug.ts')
    : join(root, 'dist', 'board', 'board-umzug.js');
if (!existsSync(libPfad)) {
  console.error(`STOPP: ${libPfad} not found (run npm run build first)`);
  process.exit(1);
}
const lib = await import(pathToFileURL(libPfad).href);

try {
  let zuordnung;
  if (opt.zuordnung) {
    zuordnung = JSON.parse(readFileSync(opt.zuordnung, 'utf8'));
    if (!zuordnung || typeof zuordnung !== 'object' || Array.isArray(zuordnung)) {
      throw new lib.UmzugStopp('the assignment file must be a JSON object');
    }
  }
  if (modi[0] === '--probe') {
    console.log(lib.probeText(lib.planeUmzug(opt.daten, { zuordnung, ohneErlaubt: opt.ohneErlaubt })));
  } else if (modi[0] === '--echt') {
    const r = lib.fuehreUmzugAus(opt.daten, opt.backup, { zuordnung, ohneErlaubt: opt.ohneErlaubt });
    console.log(
      r.nichtsZuTun
        ? 'Nichts zu tun: alles ist schon umgezogen.'
        : `Fertig: ${r.kopiert} kopiert, ${r.geloescht} alte Dateien entfernt, Backup ${opt.backup} (${r.backupEintraege} Einträge, Datei ${opt.backup}.sha256).\ntar-sha256: ${r.backupSha256}`
    );
  } else {
    const beiseite = lib.stelleWiederHer(opt.daten, opt.zurueck);
    console.log(`Zurückgestellt aus ${opt.zurueck}. Der ersetzte Ordner liegt jetzt unter ${beiseite}.`);
  }
} catch (err) {
  console.error(`STOPP: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
