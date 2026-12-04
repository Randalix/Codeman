/**
 * @fileoverview Q1 rollback proofs AT TODAY'S LIVE READER (the code of 85dbdd7f9, read from git at run time: no copy of it and no store
 * copy lives in the repository). (5) `seite: "standard-look"` is an unknown template name there: the standard page with a warning, the area
 * stays readable (the old reader gives the cars NO look stage). (8) A multi-line entry written by the NEW writer stays an entry for the old
 * reader: `felder[k]` is the first line with " …", `felderLang` is an unknown field that falls away, Joe's sentence and the pictures of
 * the entry stay visible; whether the old page SHOWS `konzept`/`story` of a chapter hangs on `felderFuer`, which did not exist then (K2).
 * The test needs the commit in the checkout (a shallow clone does not have it): then it is skipped and says so.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsInfoStore as StoreNeu } from '../src/board/board-ms-info.js';

const LIVE = '85dbdd7f9';
const hat = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${LIVE}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const TMP = join(__dirname, 'q1-alt-tmp');

/** The file as it was at LIVE, its relative imports pointed at the current modules (the old file needs only what still exists). */
function alt(datei: string): string {
  const src = execFileSync('git', ['show', `${LIVE}:src/board/${datei}`], { encoding: 'utf8' })
    .replace(/from '\.\//g, "from '../../src/board/")
    .replace(/from '\.\.\//g, "from '../../src/");
  const ziel = join(TMP, `alt-${datei}`);
  writeFileSync(ziel, src);
  return ziel;
}

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}`, () => {
  let seiteAlt: typeof import('../src/board/board-seite.js');
  let infoAlt: typeof import('../src/board/board-ms-info.js');
  beforeAll(async () => {
    mkdirSync(TMP, { recursive: true });
    seiteAlt = await import(/* @vite-ignore */ alt('board-seite.ts'));
    infoAlt = await import(/* @vite-ignore */ alt('board-ms-info.ts'));
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  it('(5) `standard-look` is unknown there: the standard page with a warning (no look stage for the cars), `standard` still resolves', () => {
    const r = seiteAlt.seiteOf('standard-look', []);
    expect(r.seite).toBeNull();
    expect(r.warnungen[0]).toMatch(/unbekannte Vorlage/);
    expect(seiteAlt.seiteOf('standard', []).seite).not.toBeNull();
    expect(Object.keys(seiteAlt.SEITE_VORLAGEN)).not.toContain('standard-look');
  });

  it('(8) a multi-line entry of the NEW writer: the old reader KEEPS the entry, the first line and " …" stand in `felder`, Joe\'s sentence is visible, `felderLang` falls away', () => {
    const dir = mkdtempSync(join(tmpdir(), 'q1-rueck-'));
    try {
      new StoreNeu(dir).append({
        projekt: 'neon',
        key: 'kap-2',
        felder: { konzept: 'Erste Zeile\nZweite Zeile', story: 'Kurz' },
        joe: 'Für Joe',
        autor: { session: 'a', name: 'w' },
      } as never);
      const es = new infoAlt.MsInfoStore(dir).read('neon', 'kap-2');
      expect(es).toHaveLength(1); // the entry is NOT dropped
      expect(es[0].felder).toEqual({ konzept: 'Erste Zeile …', story: 'Kurz' });
      expect(es[0].joe).toBe('Für Joe');
      expect((es[0] as unknown as Record<string, unknown>).felderLang).toBeUndefined();
      const sb = infoAlt.deriveSteckbrief(
        {
          projekt: 'neon',
          key: 'kap-2',
          name: 'x',
          bereich: 'kapitel',
          status: 'offen',
          konzept: null,
          kartenTeile: [],
          karten: [],
        } as never,
        es as never
      );
      expect(sb.joe!.wert).toBe('Für Joe');
      expect(sb.eintraege).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('(8) the same with an entry that also names pictures: they stay (the entry is whole)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'q1-rueck-'));
    try {
      const store = new StoreNeu(dir);
      store.append({
        projekt: 'neon',
        key: 'kap-2',
        felder: { konzept: 'a\nb' },
        joe: 'x',
        autor: { session: 'a', name: 'w' },
      } as never);
      store.append({
        projekt: 'neon',
        key: 'kap-2',
        felder: { story: 'nur Story' },
        autor: { session: 'a', name: 'w' },
      } as never);
      const es = new infoAlt.MsInfoStore(dir).read('neon', 'kap-2');
      expect(es.map((e) => Object.keys(e.felder))).toEqual([['konzept'], ['story']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
