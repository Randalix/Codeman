/**
 * @fileoverview S3/S4 rollback proof AT TODAY'S LIVE READER (the code of c001b906f, the S2b fix tip = GEPRUEFT_AB of this Gang, read from git at run time: no copy of it lives
 * in the repository; skipped, with the reason, when the commit is not in the checkout). What the NEW code writes next to the cards (the three kinds of line `stand-gesendet`,
 * `spielstand`, `spielstand-gemeldet` and the warning, in `<board>/stand/`) and in board.json (`rollen`) is not read by the older reader and costs it nothing: every entry, picture
 * and click of the card is as the new reader sees it, the older reader lists the cards of the board data as before (the folder `stand/` is no project and no card), it reads a
 * board.json with `rollen` without an error, and the new reader reads the lines the old code leaves (nothing of S3/S4) as "no pick".
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore as StoreNeu } from '../src/board/board-store.js';
import { StandStore, taskScope } from '../src/board/board-stand-store.js';
import { wahlenVon } from '../src/board/board-stand-meldung.js';
import { loadProjects as projekteNeu } from '../src/board/board-projects.js';

const LIVE = 'c001b906f'; // GEPRUEFT_AB of this Gang: the S2b fix tip
const hat = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${LIVE}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
let TMP = '';
const REPO = join(__dirname, '..');
const TASK = '3f2a91c0-1111-4111-8111-000000000001';
const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
const EV = 'a0a0a0a0-1111-4222-8333-444455556666';
const AUTOR = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const STAND = {
  sha: 'a'.repeat(40),
  head_sha: 'a'.repeat(40),
  branch: 'feat/x',
  repo: 'neon',
  dirty: false,
  bild_sha256: 'c'.repeat(64),
  quelle: 'sidecar',
  devRef: null,
  inDev: null,
  geprueftAm: '2026-12-04T21:00:00.000Z',
};

/** The code of the live commit; every relative import points at the current source except the store it was read with (the old one). */
function alt(datei: string, store?: string): string {
  let src = execFileSync('git', ['show', `${LIVE}:src/board/${datei}`], { encoding: 'utf8' });
  if (store) src = src.replace(/from '\.\/board-store\.js'/g, `from '${store}'`);
  src = src.replace(/from '\.\//g, `from '${REPO}/src/board/`).replace(/from '\.\.\//g, `from '${REPO}/src/`);
  const ziel = join(TMP, `alt-${datei}`);
  writeFileSync(ziel, src);
  return ziel;
}

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}`, () => {
  let StoreAlt: typeof StoreNeu;
  let projekteAlt: typeof projekteNeu;
  beforeAll(async () => {
    TMP = mkdtempSync(join(tmpdir(), 'board-rueckweg-'));
    const store = alt('board-store.ts');
    StoreAlt = (await import(/* @vite-ignore */ store)).BoardStore;
    projekteAlt = (await import(/* @vite-ignore */ alt('board-projects.ts', store))).loadProjects;
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it("a decision with Joe's answer, an approval request with Joe's approval, and all three kinds of S3/S4 line beside them: the older reader reads every entry, picture and click, and does not trip over `stand/`", () => {
    const dir = mkdtempSync(join(tmpdir(), 's3s4-rueck-'));
    try {
      const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') });
      const frage = neu.append({
        task: TASK,
        station: 'entscheidung',
        text: 'Welche Farbe?',
        autor: AUTOR,
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie: KOPIE, stand: STAND }],
        entscheidung: {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [KOPIE.id] },
            { key: 'b', text: 'Rot' },
          ],
          stand: STAND,
        },
      } as never).entry;
      const antwort = neu.append({
        task: TASK,
        station: 'entschieden',
        text: 'Blau',
        autor: null,
        ref: frage.id,
        wahl: { text: 'Blau', option: 'a' },
        klick: { quelle: 'browser-ui' },
      } as never).entry;
      const anfrage = neu.append({
        task: TASK,
        station: 'anfrage',
        text: 'Anfrage',
        autor: AUTOR,
        refs: [
          {
            art: 'datei',
            host: 'albus',
            pfad: '/x/c.png',
            kopie: { ...KOPIE, id: 'c0c0c0c0-1111-4222-8333-444455556667' },
            stand: STAND,
          },
        ],
        anfrage: {
          aenderung: 'Kegel',
          frage: 'Passt es?',
          stand: STAND,
          pruefpunkte: [{ id: 'p1', text: 'Passt es?' }],
        },
      } as never).entry;
      neu.append({
        task: TASK,
        station: 'abnahme',
        text: 'Board-Abnahme',
        autor: null,
        anfrageId: anfrage.id,
        klick: { quelle: 'browser-ui' },
      } as never);
      // what the new code writes next to the card
      const st = new StandStore(dir, () => new Date('2026-12-04T21:00:01Z'));
      const scope = taskScope(TASK);
      st.append(scope, {
        art: 'stand-gesendet',
        ereignis: antwort.id,
        kopie: KOPIE.id,
        ok: true,
        an: AUTOR.session,
        klickTs: antwort.ts,
        payload: {
          karte: TASK,
          ereignis: antwort.id,
          typ: 'entschieden',
          kopie: { id: KOPIE.id, pfad: '/p', sha256: 'd'.repeat(64) },
          sha: STAND.sha,
          repo: 'neon',
          sidecar: STAND as never,
          wahl: 'a',
          gewaehlt: true,
        },
      });
      st.append(scope, {
        art: 'spielstand',
        ereignis: antwort.id,
        kopie: KOPIE.id,
        status: 'in-dev',
        devSha: 'b'.repeat(40),
        autor: AUTOR,
      });
      st.append(scope, {
        art: 'spielstand-gemeldet',
        ereignis: antwort.id,
        kopie: KOPIE.id,
        was: 'offen48',
        basis: '',
      });
      st.append(scope, { art: 'stand-warnung', zeilen: 2000 });
      expect(readdirSync(join(dir, 'stand'))).toEqual([`task-${TASK}.jsonl`]);

      const neuGelesen = new StoreNeu(dir).read(TASK);
      const altGelesen = new StoreAlt(dir).read(TASK) as unknown as {
        id: string;
        station: string;
        refs: { kopie?: { id: string } }[];
        klick?: unknown;
        anfrageId?: string;
      }[];
      // every entry, in the same order, with its picture and its click
      expect(altGelesen.map((e) => [e.id, e.station])).toEqual(neuGelesen.map((e) => [e.id, e.station]));
      expect(altGelesen.map((e) => e.station)).toEqual(['entscheidung', 'entschieden', 'anfrage', 'abnahme']);
      expect(altGelesen[0].refs[0].kopie).toEqual(KOPIE);
      expect(altGelesen[1].klick).toMatchObject({ quelle: 'browser-ui' });
      expect(altGelesen[3].anfrageId).toBe(anfrage.id);
      // the older reader lists the board's cards as before: `stand/` is no project and no card
      expect(new StoreAlt(dir).tasks()).toEqual([TASK]);
      expect(new StoreNeu(dir).tasks()).toEqual([TASK]);
      // and the card files hold none of the S3/S4 lines
      const karten = readdirSync(join(dir, 'projekte'), { recursive: true })
        .map(String)
        .filter((f) => f.endsWith('.jsonl'));
      expect(karten).toHaveLength(1);
      expect(existsSync(join(dir, 'stand'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('board.json with `rollen`: the older reader loads it without an error and simply does not know the key; the project list is the same', () => {
    const cfg = {
      rollen: { gf: 'gf-w3', bk: 'bk-w1' },
      projekte: { neon: { name: 'Neon', abteilungs_leitung: { plattform: 'plattform-w1' } } },
    } as never;
    const a = projekteAlt(cfg);
    const n = projekteNeu(cfg);
    expect(a.list.map((p) => p.key)).toEqual(n.list.map((p) => p.key));
    expect(a.list[0].abteilungsLeitung).toEqual({ plattform: 'plattform-w1' });
    expect((a as { rollen?: unknown }).rollen).toBeUndefined();
    expect(n.rollen).toEqual({ gf: 'gf-w3', bk: 'bk-w1' });
  });
  it('the reverse: the card files an older writer leaves (no S3/S4 lines at all, no `stand/`) read as "no pick" with the new code, and nothing is created by reading', () => {
    const dir = mkdtempSync(join(tmpdir(), 's3s4-rueck-alt-'));
    try {
      new StoreAlt(dir, { now: () => new Date('2026-12-04T21:00:00Z') }).append({
        task: TASK,
        station: 'entscheidung',
        text: 'Welche Farbe?',
        autor: AUTOR,
        refs: [{ art: 'datei', host: 'albus', pfad: '/x/a.png', kopie: KOPIE }],
        entscheidung: {
          optionen: [
            { key: 'a', text: 'Blau' },
            { key: 'b', text: 'Rot' },
          ],
        },
      } as never);
      const st = new StandStore(dir);
      expect(st.scopes()).toEqual([]);
      expect(wahlenVon(st.read(taskScope(TASK)))).toEqual([]);
      expect(existsSync(join(dir, 'stand'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
