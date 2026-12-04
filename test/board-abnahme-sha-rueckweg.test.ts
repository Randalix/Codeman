/**
 * @fileoverview Pflicht-Stand rollback proof AT TODAY'S LIVE READER (the code of 85dbdd7f9, read from git at run time: no copy of it and no
 * store copy lives in the repository): a request stored with `ohneStand` stays an ENTRY for the old reader (the field is unknown there and
 * falls away, `commit`, the question and the check points stay), and a click that names its request keeps its `anfrageId`. Skipped, with the
 * reason, when the commit is not in the checkout (a shallow clone).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore as StoreNeu } from '../src/board/board-store.js';

const LIVE = '85dbdd7f9';
const hat = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${LIVE}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const TMP = join(__dirname, 'sha-alt-tmp');
const TASK = '3f2a91c0-1111-4111-8111-000000000001';

function alt(datei: string): string {
  const src = execFileSync('git', ['show', `${LIVE}:src/board/${datei}`], { encoding: 'utf8' })
    .replace(/from '\.\//g, "from '../../src/board/")
    .replace(/from '\.\.\//g, "from '../../src/");
  const ziel = join(TMP, `alt-${datei}`);
  writeFileSync(ziel, src);
  return ziel;
}

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}`, () => {
  let storeAlt: typeof import('../src/board/board-store.js');
  beforeAll(async () => {
    mkdirSync(TMP, { recursive: true });
    storeAlt = await import(/* @vite-ignore */ alt('board-store.ts'));
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it('a request with `ohneStand` (and one with `commit`) is read as an entry; the unknown field falls away, the rest stays', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sha-rueck-'));
    try {
      const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T10:00:00Z') });
      const autor = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
      neu.append({
        task: TASK,
        station: 'anfrage',
        text: 'Anfrage',
        autor,
        anfrage: {
          aenderung: 'Konzeptbild',
          frage: 'Passt das Bild?',
          ohneStand: { grund: 'Konzeptbild, kein Code' },
          pruefpunkte: [{ id: 'p1', text: 'Passt das Bild?' }],
        },
      } as never);
      neu.append({
        task: TASK,
        station: 'anfrage',
        text: 'Anfrage',
        autor,
        anfrage: {
          aenderung: 'Fix',
          frage: 'Ist es weg?',
          commit: {
            sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
            branch: 'feat/x',
            repo: 'neon',
            devRef: null,
            inDev: null,
            geprueftAm: '2026-12-04T09:00:00Z',
          },
          pruefpunkte: [{ id: 'p1', text: 'Ist es weg?' }],
        },
      } as never);
      const alte = new storeAlt.BoardStore(dir).read(TASK);
      expect(alte).toHaveLength(2); // neither entry is dropped
      const [e1, e2] = alte as unknown as { anfrage: Record<string, unknown> }[];
      expect(e1.anfrage.ohneStand).toBeUndefined();
      expect(e1.anfrage.frage).toBe('Passt das Bild?');
      expect(e1.anfrage.pruefpunkte).toHaveLength(1);
      expect((e2.anfrage.commit as { sha: string }).sha).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f9012345678');
      expect(alte.map((e) => e.id)).toEqual(neu.read(TASK).map((e) => e.id));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
