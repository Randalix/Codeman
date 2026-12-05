/**
 * @fileoverview "Stand fehlt je Bild" rollback proof AT THE READER OF ee42c7274 (the tip of Kopf v2 = the base of this Gang; the code is read from git at run time:
 * no copy of it lives in the repository; skipped, with the reason, when the commit is not in the checkout). Nothing new is STORED by this Gang (the CLI only leaves a
 * `commit` away; `standFehlt` and `bilder[i].stand_fehlt` are worked out on delivery), so the older reader reads every entry the new CLI wrote, without an error. What
 * it shows is its own rule: the field per picture is missing, and for an entry whose commit the new rule no longer lets cover a picture it still says "covered". That is a fact
 * of the older reader, not an error. The new reader reads what the older code left (a request with a commit and no state on a picture) as before: covered.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore as StoreNeu } from '../src/board/board-store.js';
import { verlaufEreignisse as ereignisseNeu } from '../src/board/board-fuerdich-verlauf.js';

const LIVE = 'ee42c7274'; // the tip of Kopf v2 = the base of this Gang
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
const k = (n: number) => ({ id: `c0c0c0c0-1111-4222-8333-${String(n).padStart(12, '0')}`, mime: 'image/png', size: 8 });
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
const COMMIT = {
  sha: 'a'.repeat(40),
  branch: 'feat/x',
  repo: 'neon',
  devRef: null,
  inDev: null,
  geprueftAm: '2026-12-04T21:00:00.000Z',
};
const bild = (n: number, own: Record<string, unknown> = {}) => ({
  art: 'datei',
  host: 'albus',
  pfad: `/x/b${n}.png`,
  kopie: k(n),
  ...own,
});

/** The code of the live commit; every relative import points at the current source except the three files that are read as they were. */
function alt(datei: string, ersatz: Record<string, string> = {}): string {
  let src = execFileSync('git', ['show', `${LIVE}:src/board/${datei}`], { encoding: 'utf8' });
  for (const [von, nach] of Object.entries(ersatz))
    src = src.replace(new RegExp(`from '\\./${von}'`, 'g'), `from '${nach}'`);
  src = src.replace(/from '\.\//g, `from '${REPO}/src/board/`).replace(/from '\.\.\//g, `from '${REPO}/src/`);
  const ziel = join(TMP, `alt-${datei}`);
  writeFileSync(ziel, src);
  return ziel;
}

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}`, () => {
  let StoreAlt: typeof StoreNeu;
  let ereignisseAlt: typeof ereignisseNeu;
  beforeAll(async () => {
    TMP = mkdtempSync(join(tmpdir(), 'board-stand-fehlt-rueck-'));
    const store = alt('board-store.ts');
    const stand = alt('board-anfrage-stand.ts', { 'board-store.js': store });
    const verlauf = alt('board-fuerdich-verlauf.ts', { 'board-store.js': store, 'board-anfrage-stand.js': stand });
    StoreAlt = (await import(/* @vite-ignore */ store)).BoardStore;
    ereignisseAlt = (await import(/* @vite-ignore */ verlauf)).verlaufEreignisse;
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  /** What the NEW CLI writes: a request WITHOUT a `commit`, two pictures with a state and one without; Joe's approval with the note. */
  function schreibe(dir: string, anfrage: Record<string, unknown>, refs: unknown[]) {
    const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') });
    const an = neu.append({
      task: TASK,
      station: 'anfrage',
      text: 'Anfrage',
      autor: AUTOR,
      refs,
      anfrage: { aenderung: 'Kegel', frage: 'Passt es?', pruefpunkte: [{ id: 'p1', text: 'Passt es?' }], ...anfrage },
    } as never).entry;
    neu.append({
      task: TASK,
      station: 'abnahme',
      text: 'Board-Abnahme',
      autor: null,
      anfrageId: an.id,
      nachpruefung: { grund: 'stand-fehlt' },
      klick: { quelle: 'browser-ui' },
    } as never);
    return neu;
  }
  const karte = (entries: readonly unknown[]) => ({
    task: TASK,
    projekt: 'neon',
    titel: 'K',
    abt: 'welt',
    entries: entries as never,
  });

  it('a request without commit, a picture without a state: the older reader reads all entries, shows "Stand fehlt" for the whole and NO field per picture; the new one says it per picture', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-fehlt-rueck-'));
    try {
      const neu = schreibe(dir, {}, [bild(1, { stand: STAND }), bild(2, { stand: STAND }), bild(3)]);
      const alt = new StoreAlt(dir);
      const eAlt = alt.read(TASK);
      expect(eAlt).toHaveLength(neu.read(TASK).length);
      expect(JSON.stringify(eAlt)).toBe(JSON.stringify(neu.read(TASK)));
      const evAlt = ereignisseAlt(karte(eAlt)).find((e) => e.typ === 'abnahme')!;
      expect(evAlt.bilder).toHaveLength(3);
      expect(evAlt.stand_fehlt).toBe(true);
      for (const b of evAlt.bilder) expect('stand_fehlt' in b).toBe(false);
      const evNeu = ereignisseNeu(karte(neu.read(TASK))).find((e) => e.typ === 'abnahme')!;
      expect(evNeu.stand_fehlt).toBe(true);
      expect(evNeu.bilder.map((b) => b.stand_fehlt)).toEqual([undefined, undefined, true]);
      // Everything else of the event is the same.
      const { bilder: _a, ...restAlt } = evAlt;
      const { bilder: _n, ...restNeu } = evNeu;
      expect(restNeu).toEqual(restAlt);
      expect(evNeu.bilder.map(({ stand_fehlt: _s, ...r }) => r)).toEqual(evAlt.bilder);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an entry from the API with a commit, two own states and one picture without: the older reader reads it and still says "covered" (its own rule); the new reader says "Stand fehlt" at the third picture', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-fehlt-rueck-'));
    try {
      const neu = schreibe(dir, { commit: COMMIT }, [bild(1, { stand: STAND }), bild(2, { stand: STAND }), bild(3)]);
      const evAlt = ereignisseAlt(karte(new StoreAlt(dir).read(TASK))).find((e) => e.typ === 'abnahme')!;
      expect(evAlt.stand_fehlt).toBe(false);
      for (const b of evAlt.bilder) expect('stand_fehlt' in b).toBe(false);
      const evNeu = ereignisseNeu(karte(neu.read(TASK))).find((e) => e.typ === 'abnahme')!;
      expect(evNeu.stand_fehlt).toBe(true);
      expect(evNeu.bilder.map((b) => b.stand_fehlt)).toEqual([undefined, undefined, true]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the data of Gang 2 (a commit and no picture with its own state): older and new reader agree: covered, no field', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-fehlt-rueck-'));
    try {
      const neu = schreibe(dir, { commit: COMMIT }, [bild(1), bild(2)]);
      const evAlt = ereignisseAlt(karte(new StoreAlt(dir).read(TASK))).find((e) => e.typ === 'abnahme')!;
      const evNeu = ereignisseNeu(karte(neu.read(TASK))).find((e) => e.typ === 'abnahme')!;
      expect(evAlt.stand_fehlt).toBe(false);
      expect(evNeu).toEqual(evAlt);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
