/**
 * @fileoverview Stand-Sperren S2a rollback proof AT TODAY'S LIVE READER (the code of 85dbdd7f9, read from git at run time: no copy of it and no
 * store copy lives in the repository; skipped, with the reason, when the commit is not in the checkout): a decision or request written by the
 * NEW writer with a state on its pictures (`refs[].stand`, `refs[].ohneStand`, `entscheidung.stand`, `anfrage.stand`) is still an ENTRY for the
 * old reader: the question, the options, the pictures and the request stay visible, the new fields fall away, so it reads as a decision or
 * request WITHOUT a state ("Stand unklar").
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore as StoreNeu } from '../src/board/board-store.js';

const LIVE = '6741ba954'; // GEPRUEFT_AB of this Gang: the reader the rollback is proven against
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
const H40 = 'a'.repeat(40);
const STAND = {
  sha: H40,
  head_sha: H40,
  branch: 'feat/x',
  repo: 'neon',
  dirty: false,
  bild_sha256: 'c'.repeat(64),
  quelle: 'sidecar',
  devRef: null,
  inDev: null,
  geprueftAm: '2026-12-04T21:00:00.000Z',
  extra: { dev_boot: 'z1\nz2' },
};

function alt(datei: string): string {
  const src = execFileSync('git', ['show', `${LIVE}:src/board/${datei}`], { encoding: 'utf8' })
    .replace(/from '\.\//g, `from '${REPO}/src/board/`)
    .replace(/from '\.\.\//g, `from '${REPO}/src/`);
  const ziel = join(TMP, `alt-${datei}`);
  writeFileSync(ziel, src);
  return ziel;
}

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}`, () => {
  let storeAlt: typeof import('../src/board/board-store.js');
  beforeAll(async () => {
    TMP = mkdtempSync(join(tmpdir(), 'board-rueckweg-'));
    storeAlt = await import(/* @vite-ignore */ alt('board-store.ts'));
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it('a decision with states on its pictures and an abnahme request with `anfrage.stand`: both entries stay, the pictures and texts stay, every new field falls away', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-bild-rueck-'));
    try {
      const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') });
      const autor = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
      neu.append({
        task: TASK,
        station: 'entscheidung',
        text: 'Welche Farbe?',
        autor,
        refs: [
          { art: 'datei', host: 'albus', pfad: '/x/a.png', kopie: KOPIE, stand: STAND },
          { art: 'datei', host: 'albus', pfad: '/x/b.png', ohneStand: { grund: 'Foto' } },
        ],
        entscheidung: {
          optionen: [
            { key: 'a', text: 'Blau' },
            { key: 'b', text: 'Rot' },
          ],
          stand: { mehrere: true },
        },
      } as never);
      neu.append({
        task: TASK,
        station: 'anfrage',
        text: 'Anfrage',
        autor,
        refs: [
          {
            art: 'datei',
            host: 'albus',
            pfad: '/x/c.png',
            kopie: { ...KOPIE, id: 'c0c0c0c0-1111-4222-8333-444455556667' },
            stand: STAND,
          },
          { art: 'datei', host: 'albus', pfad: '/x/d.png', ohneStand: { grund: 'Foto' } },
        ],
        anfrage: {
          aenderung: 'Kegel',
          frage: 'Passt es?',
          stand: { mehrere: true },
          pruefpunkte: [{ id: 'p1', text: 'Passt es?' }],
        },
      } as never);
      const alte = new storeAlt.BoardStore(dir).read(TASK) as unknown as {
        station: string;
        refs: Record<string, unknown>[];
        entscheidung?: Record<string, unknown>;
        anfrage?: Record<string, unknown>;
      }[];
      expect(alte).toHaveLength(2); // neither entry is dropped
      const [e, q] = alte;
      expect(e.entscheidung?.optionen).toHaveLength(2);
      expect(e.entscheidung?.stand).toBeUndefined();
      expect(e.refs).toHaveLength(2);
      expect(e.refs[0].kopie).toEqual(KOPIE);
      expect(e.refs[0].stand).toBeUndefined();
      expect(e.refs[1].ohneStand).toBeUndefined();
      expect(q.refs[0].stand).toBeUndefined();
      expect(q.refs).toHaveLength(2); // the picture with `refs[].ohneStand` stays a picture
      expect(q.refs[1].ohneStand).toBeUndefined();
      expect(q.anfrage?.stand).toBeUndefined();
      expect(q.anfrage?.frage).toBe('Passt es?');
      expect(q.anfrage?.pruefpunkte).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('W2: an approval with a state of branch 500 and NO commit: the old reader keeps the entry, the pictures and the text; no commit, no state ("Stand unklar"), no error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-bild-rueck2-'));
    try {
      const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') });
      const autor = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
      const lang = { ...STAND, branch: 'b'.repeat(500) };
      neu.append({
        task: TASK,
        station: 'anfrage',
        text: 'Anfrage',
        autor,
        refs: [
          {
            art: 'datei',
            host: 'albus',
            pfad: '/x/c.png',
            kopie: { ...KOPIE, id: 'c0c0c0c0-1111-4222-8333-444455556668' },
            stand: lang,
          },
        ],
        anfrage: {
          aenderung: 'Kegel',
          frage: 'Passt es?',
          stand: lang,
          pruefpunkte: [{ id: 'p1', text: 'Passt es?' }],
        },
      } as never);
      const alte = new storeAlt.BoardStore(dir).read(TASK) as unknown as {
        refs: Record<string, unknown>[];
        anfrage?: Record<string, unknown>;
      }[];
      expect(alte).toHaveLength(1);
      expect(alte[0].anfrage?.frage).toBe('Passt es?');
      expect(alte[0].anfrage?.commit).toBeUndefined();
      expect(alte[0].anfrage?.stand).toBeUndefined();
      expect(alte[0].refs).toHaveLength(1);
      expect(alte[0].refs[0].stand).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('W1: an approval with `refs[].stand` / `refs[].ohneStand` AND `anfrage.commit` is read completely and without an error; the old reader shows its state as today (from the commit)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stand-bild-rueck3-'));
    try {
      const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') });
      const autor = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
      const commit = {
        sha: H40,
        branch: 'feat/x',
        repo: 'neon',
        devRef: 'origin/dev',
        inDev: true,
        geprueftAm: '2026-12-04T21:00:00.000Z',
      };
      neu.append({
        task: TASK,
        station: 'anfrage',
        text: 'Anfrage',
        autor,
        refs: [
          {
            art: 'datei',
            host: 'albus',
            pfad: '/x/e.png',
            kopie: { ...KOPIE, id: 'c0c0c0c0-1111-4222-8333-444455556669' },
            stand: { ...STAND, dirty: null, quelle: 'git' },
          },
          {
            art: 'datei',
            host: 'albus',
            pfad: '/x/f.png',
            kopie: { ...KOPIE, id: 'c0c0c0c0-1111-4222-8333-44445555666a' },
            ohneStand: { grund: 'Foto' },
          },
        ],
        anfrage: { aenderung: 'Kegel', frage: 'Passt es?', commit, pruefpunkte: [{ id: 'p1', text: 'Passt es?' }] },
      } as never);
      const alte = new storeAlt.BoardStore(dir).read(TASK) as unknown as {
        refs: Record<string, unknown>[];
        anfrage?: Record<string, unknown>;
      }[];
      expect(alte).toHaveLength(1);
      expect(alte[0].anfrage?.commit).toEqual(commit); // the state, as today
      expect(alte[0].anfrage?.frage).toBe('Passt es?');
      expect(alte[0].anfrage?.pruefpunkte).toHaveLength(1);
      expect(alte[0].refs).toHaveLength(2);
      expect(alte[0].refs.map((r) => (r.kopie as { id: string }).id)).toEqual([
        'c0c0c0c0-1111-4222-8333-444455556669',
        'c0c0c0c0-1111-4222-8333-44445555666a',
      ]);
      expect(alte[0].refs.every((r) => r.stand === undefined && r.ohneStand === undefined)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
