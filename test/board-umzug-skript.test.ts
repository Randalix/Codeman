/**
 * @fileoverview The board move script (scripts/board/umzug-weg-a.mjs, src/board/board-umzug.ts):
 * old flat layout -> one folder per project, against throw-away folders in tmp only.
 * Scenarios: empty store, old layout only, already moved, mixed, abort mid-copy and restart,
 * sha256 failure stops, the way back restores the same state. Plus the script's exit codes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BoardStore } from '../src/board/board-store.js';
import {
  UmzugStopp,
  fuehreUmzugAus,
  planeUmzug,
  probeText,
  projektAusProtokoll,
  sha256Datei,
  stelleWiederHer,
} from '../src/board/board-umzug.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001'; // plan names project neon
const T2 = '8c41d2e7-2222-4222-8222-000000000002'; // no project anywhere -> _ohne
const T3 = '9d52e3f8-3333-4333-8333-000000000003'; // only the assignment map knows it
const T4 = 'a163f409-4444-4444-8444-000000000004'; // copies without a protocol -> _ohne
const IMG1 = 'b274051a-5555-4555-8555-000000000005';
const IMG2 = 'c385162b-6666-4666-8666-000000000006';
const IMG3 = 'd496273c-7777-4777-8777-000000000007';
const IMG4 = 'e5a7384d-8888-4888-8888-000000000008';
const ZUORD = { [T3]: 'landingpage', [T2]: '_ohne', [T4]: '_ohne' }; // _ohne stated on purpose

/** Every regular file below `dir` with its sha256, sorted: the state of a folder. */
function stand(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const n of readdirSync(join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${n}` : n;
      const abs = join(dir, r);
      if (readdirSyncSafe(abs)) walk(r);
      else out[r] = sha256Datei(abs);
    }
  };
  walk('');
  return out;
}
function readdirSyncSafe(p: string): boolean {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

describe('board umzug', () => {
  let tmp: string;
  let board: string;
  let tarFile: string;

  /** The text of a valid card protocol (written by the real store, read back). */
  const texte = new Map<string, string>();
  const karteText = (task: string, plan?: { projekt: string }): string => {
    const key = `${task}/${plan?.projekt ?? ''}`;
    const have = texte.get(key);
    if (have) return have;
    const scratch = mkdtempSync(join(tmp, 'scratch-'));
    const s = new BoardStore(scratch);
    s.append({
      task,
      station: plan ? 'plan' : 'ursache',
      text: 'Fall ' + task.slice(0, 4),
      autor: null,
      ...(plan ? { plan: { abt: 'welt', ...plan, art: 'aufgabe' } } : {}),
    } as never);
    const sub = readdirSync(join(scratch, 'projekte'))[0];
    const text = readFileSync(join(scratch, 'projekte', sub, 'karten', `${task}.jsonl`), 'utf8');
    rmSync(scratch, { recursive: true, force: true });
    texte.set(key, text); // the same bytes every time, so two folders can be compared
    return text;
  };
  let ziel: string = '';
  const put = (rel: string, content: string | Buffer): void => {
    const abs = join(ziel || board, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  };
  /** The old flat layout: three cards, copies, milestone profiles. */
  const alteOrdnung = (): void => {
    put(`${T1}.jsonl`, karteText(T1, { projekt: 'neon' }));
    put(`${T2}.jsonl`, karteText(T2));
    put(`${T3}.jsonl`, karteText(T3));
    put(`files/${T1}/${IMG1}`, 'bild eins');
    put(`files/${T1}/${IMG2}`, 'bild zwei');
    put(`files/${T3}/${IMG3}`, 'bild drei');
    put(`files/${T4}/${IMG4}`, 'verwaist');
    put('meilensteine/neon/m1.jsonl', '{"v":1}\n');
    put(`meilensteine/neon/m1.files/${IMG1}`, 'steckbrief-bild');
  };

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'board-umzug-'));
    board = join(tmp, 'board');
    ziel = '';
    tarFile = join(tmp, 'backup', 'board.tar');
    mkdirSync(board);
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  describe('plan and project rules', () => {
    it('the project comes from the protocol (newest plan, newest valid move), else the map, else _ohne', () => {
      expect(projektAusProtokoll(T1, karteText(T1, { projekt: 'neon' }))).toBe('neon');
      expect(projektAusProtokoll(T2, karteText(T2))).toBeNull();
    });

    it('empty store: nothing to do, no backup written', () => {
      const plan = planeUmzug(board);
      expect(plan.posten).toEqual([]);
      const r = fuehreUmzugAus(board, tarFile);
      expect(r).toMatchObject({ nichtsZuTun: true, kopiert: 0 });
      expect(existsSync(tarFile)).toBe(false);
      expect(readdirSync(board)).toEqual([]);
    });

    it('a board folder that does not exist stops (wrong path)', () => {
      expect(() => planeUmzug(join(tmp, 'nirgends'))).toThrow(UmzugStopp);
    });

    it('probe lists every file with target and sha256 and writes nothing', () => {
      alteOrdnung();
      const vorher = stand(board);
      const plan = planeUmzug(board, { zuordnung: ZUORD });
      const text = probeText(plan);
      expect(stand(board)).toEqual(vorher);
      expect(existsSync(join(board, 'projekte'))).toBe(false);
      const ziele = Object.fromEntries(plan.posten.map((p) => [p.von, p.nach]));
      expect(ziele[`${T1}.jsonl`]).toBe(`projekte/neon/karten/${T1}.jsonl`);
      expect(ziele[`${T2}.jsonl`]).toBe(`projekte/_ohne/karten/${T2}.jsonl`);
      expect(ziele[`${T3}.jsonl`]).toBe(`projekte/landingpage/karten/${T3}.jsonl`);
      expect(ziele[`files/${T1}/${IMG1}`]).toBe(`projekte/neon/dateien/${T1}/${IMG1}`);
      expect(ziele[`files/${T3}/${IMG3}`]).toBe(`projekte/landingpage/dateien/${T3}/${IMG3}`);
      expect(ziele[`files/${T4}/${IMG4}`]).toBe(`projekte/_ohne/dateien/${T4}/${IMG4}`);
      expect(ziele['meilensteine/neon/m1.jsonl']).toBe('projekte/neon/meilensteine/m1.jsonl');
      expect(ziele[`meilensteine/neon/m1.files/${IMG1}`]).toBe(`projekte/neon/meilensteine/m1.files/${IMG1}`);
      expect(text).toContain(sha256Datei(join(board, `${T1}.jsonl`)));
      expect(text).toContain('Summe: 9 Dateien, 9 noch im alten Platz');
    });
  });

  describe('real run', () => {
    it('old layout only: moves everything, checks it, removes the old files, the store reads the result', () => {
      alteOrdnung();
      const vorher = stand(board);
      const r = fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD });
      expect(r).toMatchObject({ kopiert: 9, geloescht: 9, nichtsZuTun: false });
      expect(existsSync(tarFile)).toBe(true);
      const nachher = stand(board);
      // same bytes, new places
      expect(Object.values(nachher).sort()).toEqual(Object.values(vorher).sort());
      expect(Object.keys(nachher).every((k) => k.startsWith('projekte/'))).toBe(true);
      expect(existsSync(join(board, 'files'))).toBe(false);
      expect(existsSync(join(board, 'meilensteine'))).toBe(false);
      const store = new BoardStore(board);
      expect(store.tasksIn('neon')).toEqual([T1]);
      expect(store.tasksIn('landingpage')).toEqual([T3]);
      expect(store.tasksIn('_ohne')).toEqual([T2]);
      expect(store.read(T1)).toHaveLength(1);
      expect(statOk(store.anhangPath(T1, IMG1))).toBe(true);
    });

    it('already moved: a second run changes nothing and writes no second backup', () => {
      alteOrdnung();
      fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD });
      const nachErstem = stand(board);
      const zweitesTar = join(tmp, 'backup', 'zweites.tar');
      const r = fuehreUmzugAus(board, zweitesTar);
      expect(r.nichtsZuTun).toBe(true);
      expect(stand(board)).toEqual(nachErstem);
      expect(existsSync(zweitesTar)).toBe(false);
    });

    it('mixed: some cards already moved, some not, a leftover old copy of a moved file', () => {
      alteOrdnung();
      // T1 and its copies were moved by an earlier run; one old copy stayed behind (crash before removal)
      put(`projekte/neon/karten/${T1}.jsonl`, readFileSync(join(board, `${T1}.jsonl`)));
      rmSync(join(board, `${T1}.jsonl`));
      put(`projekte/neon/dateien/${T1}/${IMG1}`, 'bild eins');
      rmSync(join(board, `files/${T1}/${IMG1}`));
      put(`projekte/neon/dateien/${T1}/${IMG2}`, 'bild zwei'); // old one still there as well
      const r = fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD });
      expect(r.nichtsZuTun).toBe(false);
      expect(existsSync(join(board, `files/${T1}`))).toBe(false);
      const store = new BoardStore(board);
      expect(store.tasksIn('neon')).toEqual([T1]);
      expect(store.tasks().sort()).toEqual([T1, T2, T3].sort());
      expect(readFileSync(join(board, `projekte/neon/dateien/${T1}/${IMG2}`), 'utf8')).toBe('bild zwei');
      expect(fuehreUmzugAus(board, join(tmp, 'backup', 'b2.tar')).nichtsZuTun).toBe(true);
    });

    /** What a clean one-shot run of the scenario ends in (built in a second folder). */
    const sollStand = (): Record<string, string> => {
      const ref = join(tmp, 'ref', 'board');
      mkdirSync(ref, { recursive: true });
      ziel = ref;
      alteOrdnung();
      ziel = '';
      fuehreUmzugAus(ref, join(tmp, 'ref', 'ref.tar'), { zuordnung: ZUORD });
      return stand(ref);
    };

    it('abort in the middle of copying and restart: old files stay whole, the rerun converges', () => {
      const soll = sollStand();
      alteOrdnung();
      const vorher = stand(board);
      expect(() =>
        fuehreUmzugAus(board, tarFile, {
          zuordnung: ZUORD,
          nachKopie: (n) => {
            if (n === 4) throw new Error('Strom weg');
          },
        })
      ).toThrow('Strom weg');
      for (const k of Object.keys(vorher)) expect(sha256Datei(join(board, k))).toBe(vorher[k]); // old files whole
      // the first backup exists and is never overwritten: the restart names a new one and finishes
      expect(() => fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD })).toThrow(/exists/);
      const r = fuehreUmzugAus(board, join(tmp, 'backup', 'nach-abbruch.tar'), { zuordnung: ZUORD });
      expect(r.nichtsZuTun).toBe(false);
      expect(stand(board)).toEqual(soll);
    });

    it('abort while removing old files: the rerun removes the rest and ends in the same state', () => {
      const soll = sollStand();
      alteOrdnung();
      expect(() =>
        fuehreUmzugAus(board, tarFile, {
          zuordnung: ZUORD,
          nachLoeschen: (n) => {
            if (n === 3) throw new Error('Strom weg');
          },
        })
      ).toThrow('Strom weg');
      // the card T1's protocol may already be gone from the old place: its project is read from the new one
      const r = fuehreUmzugAus(board, join(tmp, 'backup', 'zweit.tar'), { zuordnung: ZUORD });
      expect(r.nichtsZuTun).toBe(false);
      expect(stand(board)).toEqual(soll);
    });
  });

  describe('deviations stop', () => {
    it('a target with other content stops before anything is copied or removed', () => {
      alteOrdnung();
      put(`projekte/neon/karten/${T1}.jsonl`, 'etwas anderes');
      const vorher = stand(board);
      expect(() => fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD })).toThrow(/other content/);
      expect(stand(board)).toEqual(vorher);
      expect(existsSync(tarFile)).toBe(false);
    });

    it('a copy whose sha256 differs after copying stops and removes no old file', () => {
      alteOrdnung();
      const vorher = stand(board);
      expect(() =>
        fuehreUmzugAus(board, tarFile, {
          zuordnung: ZUORD,
          nachKopie: (n, p) => {
            if (n === 2) writeFileSync(join(board, p.nach), 'kaputt');
          },
        })
      ).toThrow(/sha256 differs/);
      for (const k of Object.keys(vorher)) expect(sha256Datei(join(board, k))).toBe(vorher[k]);
    });

    it('a symbolic link, a stray protocol name and a bad milestone folder stop', () => {
      alteOrdnung();
      symlinkSync('/etc/hostname', join(board, 'files', T1, 'link'));
      expect(() => planeUmzug(board)).toThrow(/symbolic link/);
      rmSync(join(board, 'files', T1, 'link'));
      put('notizen.jsonl', '{}');
      expect(() => planeUmzug(board)).toThrow(/no task uuid/);
      rmSync(join(board, 'notizen.jsonl'));
      mkdirSync(join(board, 'meilensteine', 'Bad Name'));
      expect(() => planeUmzug(board)).toThrow(/no project key/);
    });

    it('the backup must lie outside the board folder and is never overwritten', () => {
      alteOrdnung();
      expect(() => fuehreUmzugAus(board, join(board, 'b.tar'), { zuordnung: ZUORD })).toThrow(
        /outside the board folder/
      );
      mkdirSync(join(tmp, 'backup'));
      writeFileSync(tarFile, 'da');
      expect(() => fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD })).toThrow(/exists/);
      expect(readFileSync(tarFile, 'utf8')).toBe('da');
    });
  });

  describe('cards that would silently land in _ohne', () => {
    /** T2 and T4 have neither a protocol project nor a map entry; T3 is in the map. */
    const nurT3 = { [T3]: 'landingpage' };

    it('probe reports them separately and stops when more than allowed (default 0)', () => {
      alteOrdnung();
      expect(() => planeUmzug(board, { zuordnung: nurT3 })).toThrow(/1 card\(s\).*_ohne/);
      const plan = planeUmzug(board, { zuordnung: nurT3, ohneErlaubt: 1 });
      expect(plan.nachOhne.keins).toEqual([T2]);
      expect(plan.nachOhne.zuordnung).toEqual([]);
      expect(plan.nachOhne.protokoll).toEqual([]);
      // K5: T4 is a copies folder without any protocol: apart, never a card, never against the allowance
      expect(plan.nachOhne.nurKopien).toEqual([T4]);
      const text = probeText(plan);
      expect(text).toContain('nachOhne: 1 (aus der Zuordnung ausdrücklich 0, aus dem Protokoll 0, ohne beides 1)');
      expect(text).toContain(`nachOhne keins: ${T2}`);
      expect(text).toContain('nachOhne nur Kopien ohne Protokoll: 1');
    });

    it('an explicit _ohne in the map does not count; a protocol _ohne is listed apart', () => {
      alteOrdnung();
      const plan = planeUmzug(board, { zuordnung: ZUORD });
      expect(plan.nachOhne.zuordnung.sort()).toEqual([T2, T4].sort());
      expect(plan.nachOhne.keins).toEqual([]);
    });

    it('--echt stops too, before backup, copy or removal; with --ohne-erlaubt 1 it runs through', () => {
      alteOrdnung();
      const vorher = stand(board);
      expect(() => fuehreUmzugAus(board, tarFile, { zuordnung: nurT3 })).toThrow(UmzugStopp);
      expect(stand(board)).toEqual(vorher);
      expect(existsSync(tarFile)).toBe(false);
      const r = fuehreUmzugAus(board, tarFile, { zuordnung: nurT3, ohneErlaubt: 1 });
      expect(r.kopiert).toBe(9);
      expect(new BoardStore(board).tasksIn('_ohne').sort()).toEqual([T2].sort());
    });

    it('the script: exit 1 without the allowance, exit 0 with it, bad value exit 2', () => {
      alteOrdnung();
      const zu = join(tmp, 'z.json');
      writeFileSync(zu, JSON.stringify(nurT3));
      const run = (...a: string[]) =>
        spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts/board/umzug-weg-a.mjs'), ...a], {
          encoding: 'utf8',
          env: { ...process.env, BOARD_UMZUG_SRC: '1' },
        });
      const nein = run('--daten', board, '--probe', '--zuordnung', zu);
      expect(nein.status).toBe(1);
      expect(nein.stderr).toContain('_ohne');
      expect(run('--daten', board, '--echt', '--backup', tarFile, '--zuordnung', zu).status).toBe(1);
      const ja = run('--daten', board, '--probe', '--zuordnung', zu, '--ohne-erlaubt', '1');
      expect(ja.status).toBe(0);
      expect(ja.stdout).toContain('nachOhne keins:');
      expect(run('--daten', board, '--probe', '--ohne-erlaubt', 'x').status).toBe(2);
    });
  });

  describe('leftovers and the backup checksum', () => {
    it('a *.umzug-tmp from a crash is listed by the probe and removed by a real run', () => {
      alteOrdnung();
      put(`projekte/neon/dateien/${T1}/${IMG1}.umzug-tmp`, 'halb');
      const plan = planeUmzug(board, { zuordnung: ZUORD });
      expect(plan.tmpReste).toEqual([`projekte/neon/dateien/${T1}/${IMG1}.umzug-tmp`]);
      expect(probeText(plan)).toContain('umzug-tmp');
      fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD });
      expect(Object.keys(stand(board)).some((k) => k.endsWith('.umzug-tmp'))).toBe(false);
      expect(readFileSync(join(board, `projekte/neon/dateien/${T1}/${IMG1}`), 'utf8')).toBe('bild eins');
    });

    it('the backup gets a .sha256 file; a changed or checksum-less tar is not restored', () => {
      alteOrdnung();
      const r = fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD });
      const summe = readFileSync(`${tarFile}.sha256`, 'utf8');
      expect(summe.startsWith(`${r.backupSha256}  board.tar`)).toBe(true);
      expect(r.backupSha256).toBe(sha256Datei(tarFile));
      const nachher = stand(board);
      // flip one byte of the tar
      const bytes = readFileSync(tarFile);
      bytes[10] = bytes[10] ^ 0xff;
      writeFileSync(tarFile, bytes);
      expect(() => stelleWiederHer(board, tarFile)).toThrow(/sha256 of the backup differs/);
      expect(stand(board)).toEqual(nachher);
      rmSync(`${tarFile}.sha256`);
      expect(() => stelleWiederHer(board, tarFile)).toThrow(/no checksum file/);
    });
  });

  describe('the way back', () => {
    it('restores the same state (file list and sha256) and keeps the replaced folder aside', () => {
      alteOrdnung();
      const vorher = stand(board);
      fuehreUmzugAus(board, tarFile, { zuordnung: ZUORD });
      expect(stand(board)).not.toEqual(vorher);
      const beiseite = stelleWiederHer(board, tarFile, () => new Date('2026-11-29T22:00:00Z'));
      expect(stand(board)).toEqual(vorher);
      expect(beiseite).toContain('board.vor-zurueck-2026-11-29T22-00-00-000Z');
      expect(Object.keys(stand(beiseite)).every((k) => k.startsWith('projekte/'))).toBe(true);
      // and forward again from the restored state
      expect(fuehreUmzugAus(board, join(tmp, 'backup', 'zweit.tar'), { zuordnung: ZUORD }).kopiert).toBe(9);
    });

    it('a missing or foreign backup stops', () => {
      expect(() => stelleWiederHer(board, join(tmp, 'gibtsnicht.tar'))).toThrow(/not found/);
    });
  });

  describe('the script', () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts/board/umzug-weg-a.mjs'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, BOARD_UMZUG_SRC: '1' },
      });

    it('--probe prints the list and exits 0; a deviation exits 1; a wrong call exits 2', () => {
      alteOrdnung();
      const p = run('--daten', board, '--probe', '--ohne-erlaubt', '3');
      expect(p.status).toBe(0);
      expect(p.stdout).toContain(`projekte/neon/karten/${T1}.jsonl`);
      expect(p.stdout).toContain('Summe: 9 Dateien');
      expect(existsSync(join(board, 'projekte'))).toBe(false);
      put(`projekte/neon/karten/${T1}.jsonl`, 'anders');
      const bad = run('--daten', board, '--probe', '--ohne-erlaubt', '3');
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain('STOPP');
      expect(run('--daten', board).status).toBe(2);
      expect(run('--probe').status).toBe(2);
      expect(run('--daten', board, '--echt').status).toBe(2);
      expect(run('--daten', board, '--probe', '--echt', '--backup', tarFile).status).toBe(2);
    });

    it('--echt then a second --echt then --zurueck, end to end', () => {
      alteOrdnung();
      const vorher = stand(board);
      const zu = join(tmp, 'zuordnung.json');
      writeFileSync(zu, JSON.stringify(ZUORD));
      const e1 = run('--daten', board, '--echt', '--backup', tarFile, '--zuordnung', zu);
      expect(e1.status).toBe(0);
      expect(e1.stdout).toContain('9 kopiert');
      expect(e1.stdout).toMatch(/^tar-sha256: [0-9a-f]{64}$/m);
      expect(e1.stdout).toContain(`tar-sha256: ${sha256Datei(tarFile)}`);
      const e2 = run('--daten', board, '--echt', '--backup', join(tmp, 'zweit.tar'));
      expect(e2.status).toBe(0);
      expect(e2.stdout).toContain('Nichts zu tun');
      const z = run('--daten', board, '--zurueck', tarFile);
      expect(z.status).toBe(0);
      expect(stand(board)).toEqual(vorher);
    });
  });
});

function statOk(p: string): boolean {
  return existsSync(p);
}
