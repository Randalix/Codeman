#!/usr/bin/env node
/**
 * Board data for Stufe 1 going live (plan §10): leads and evening list in board.json, the 19
 * zones as points, the crash spots (switch --ohne-absturz). Plain Node, no packages.
 *
 *   node scripts/board/stufe1-einrichten.mjs --daten <board-ordner> --board-json <datei> \
 *        --leitungen <json> --zonen <json> [--absturz <json> | --ohne-absturz] (--probe | --echt)
 *
 * --probe   checks everything and prints what would change; writes nothing.
 * --echt    writes board.json (tmp + rename) and the points (as Joe). A second run writes nothing.
 * No defaults for any path: the script never touches a live store by accident.
 * Exit 0 = fine, 1 = STOPP (any deviation), 2 = wrong call. The logic is
 * src/board/board-einrichten.ts (built to dist/); BOARD_UMZUG_SRC=1 runs it from src under tsx.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

function usage(msg) {
  if (msg) console.error(`Fehler: ${msg}`);
  console.error(
    'Aufruf: stufe1-einrichten.mjs --daten <ordner> --board-json <datei> --leitungen <json> --zonen <json> (--absturz <json> | --ohne-absturz) (--probe | --echt)'
  );
  process.exit(2);
}

const args = process.argv.slice(2);
const opt = {};
const modi = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--probe' || a === '--echt') modi.push(a);
  else if (a === '--ohne-absturz') opt.ohneAbsturz = true;
  else if (['--daten', '--board-json', '--leitungen', '--zonen', '--absturz'].includes(a)) {
    const v = args[++i];
    if (!v || v.startsWith('--')) usage(`${a} needs a value`);
    opt[a.slice(2)] = v;
  } else usage(`unknown argument ${a}`);
}
for (const k of ['daten', 'board-json', 'leitungen', 'zonen']) if (!opt[k]) usage(`--${k} is required`);
if (modi.length !== 1) usage('exactly one of --probe, --echt');
if (!opt.absturz === !opt.ohneAbsturz) usage('exactly one of --absturz <json>, --ohne-absturz');

const libPfad =
  process.env.BOARD_UMZUG_SRC === '1'
    ? join(root, 'src', 'board', 'board-einrichten.ts')
    : join(root, 'dist', 'board', 'board-einrichten.js');
if (!existsSync(libPfad)) {
  console.error(`STOPP: ${libPfad} not found (run npm run build first)`);
  process.exit(1);
}
const lib = await import(pathToFileURL(libPfad).href);

try {
  const leitungen = JSON.parse(readFileSync(opt.leitungen, 'utf8'));
  const input = {
    daten: opt.daten,
    boardJson: opt['board-json'],
    leitungen,
    zonen: opt.zonen,
    absturz: opt.ohneAbsturz ? null : opt.absturz,
    projekt: 'neon',
    bereich: 'welt',
  };
  const plan = modi[0] === '--probe' ? lib.planeEinrichten(input) : lib.fuehreEinrichtenAus(input);
  console.log(lib.planText(plan));
  console.log(modi[0] === '--probe' ? 'Probe: nichts geschrieben.' : 'Fertig: geschrieben.');
  // N5: the probe fails too when the real run would stop, so a live script stops before the service does.
  if (plan.punkte.some((q) => q.geaendert)) process.exit(1);
} catch (err) {
  console.error(`STOPP: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
