/**
 * @fileoverview Stand-Sperren S2b rollback proof AT TODAY'S LIVE READER (the code of 68d41fda1, read from git at run time: no copy of it lives in the repository;
 * skipped, with the reason, when the commit is not in the checkout). What the NEW writer stores is still an entry for the old reader, and what it shows is what it
 * showed before: a look candidate with several pictures and a state on each shows its FIRST picture (the single field `bild`, `bildName`), the new lists fall
 * away; Joe's approval of that candidate is read as an approval with its first picture; a profile entry whose pictures and parts carry a state is read with all
 * pictures and parts, without the states, and without an error.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsInfoStore as InfoNeu } from '../src/board/board-ms-info.js';
import { MsLookStore as LookNeu } from '../src/board/board-ms-look.js';

const LIVE = '68d41fda1'; // GEPRUEFT_AB of the S2b Gang (the S2a tip, live before it): the reader the rollback is proven against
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
const H40 = (c: string) => c.repeat(40);
const B = (k: number) => `c0c0c0c0-1111-4222-8333-${String(k).padStart(12, '0')}`;
const AUTOR = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const STAND = {
  sha: H40('a'),
  head_sha: H40('a'),
  branch: 'feat/x',
  repo: 'neon',
  dirty: false,
  bild_sha256: 'c'.repeat(64),
  quelle: 'sidecar' as const,
  devRef: null,
  inDev: null,
  geprueftAm: '2026-12-04T21:00:00.000Z',
};
const NACHG = {
  sha: H40('b'),
  branch: 'feat/x',
  repo: 'neon',
  devRef: 'origin/dev',
  inDev: true,
  geprueftAm: '2026-12-04T21:00:00.000Z',
  dirty: null,
  quelle: 'nachgereicht' as const,
};

/** The code of the live commit; its store import points at the OLD store (also read from git), every other relative import at the current source. */
function alt(datei: string, store?: string): string {
  let src = execFileSync('git', ['show', `${LIVE}:src/board/${datei}`], { encoding: 'utf8' });
  if (store) src = src.replace(/from '\.\/board-store\.js'/g, `from '${store}'`);
  src = src.replace(/from '\.\//g, `from '${REPO}/src/board/`).replace(/from '\.\.\//g, `from '${REPO}/src/`);
  const ziel = join(TMP, `alt-${datei}`);
  writeFileSync(ziel, src);
  return ziel;
}

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}`, () => {
  let LookAlt: typeof LookNeu;
  let InfoAlt: typeof InfoNeu;
  beforeAll(async () => {
    TMP = mkdtempSync(join(tmpdir(), 'board-rueckweg-'));
    const store = alt('board-store.ts');
    LookAlt = (await import(/* @vite-ignore */ alt('board-ms-look.ts', store))).MsLookStore;
    InfoAlt = (await import(/* @vite-ignore */ alt('board-ms-info.ts', store))).MsInfoStore;
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));

  const pfad = (dir: string) => (projekt: string, key: string) => {
    const d = join(dir, projekt);
    mkdirSync(d, { recursive: true });
    return join(d, `${key}.jsonl`);
  };

  it("a candidate with 3 pictures and a state on each: the old reader shows the FIRST picture as the stage; Joe's approval of it is read as an approval with that picture", () => {
    const dir = mkdtempSync(join(tmpdir(), 's2b-rueck-look-'));
    try {
      const neu = new LookNeu(pfad(dir), () => new Date('2026-12-04T21:00:00Z'));
      const k = neu.neu({
        projekt: 'neon',
        key: 'st-1',
        stufe: 'kandidat',
        bild: B(1),
        bildName: 'Heck links',
        bilder: [
          {
            bild: B(1),
            bildName: 'Heck links',
            stand: STAND,
            herkunft: { art: 'bild', at: '2026-12-03T08:00:00.000Z' },
          },
          { bild: B(2), bildName: 'Heck rechts', stand: NACHG, herkunft: { art: 'nachgereicht', at: '' } },
          {
            bild: B(3),
            bildName: 'Lichtspur',
            ohneStand: { grund: 'Foto' },
            herkunft: { art: 'nachgereicht', at: '' },
          },
        ],
        text: 'neues Licht',
        autor: AUTOR,
        joe: false,
      });
      expect(k.bilder).toHaveLength(3);
      expect(k.bilder![1].herkunft).toEqual({ art: 'nachgereicht', at: k.ts });
      const alt1 = new LookAlt(pfad(dir), () => new Date('2026-12-04T21:00:00Z')).stand('neon', 'st-1') as any;
      expect(alt1.stufe).toBe('kandidat');
      expect(alt1.aktuell).toMatchObject({ bild: B(1), bildName: 'Heck links', text: 'neues Licht' });
      expect(alt1.aktuell.bilder).toBeUndefined();
      neu.neu({
        projekt: 'neon',
        key: 'st-1',
        stufe: 'abgenommen',
        bild: B(1),
        bildName: 'Heck links',
        bilder: k.bilder,
        autor: { session: '', name: 'Joe' },
        joe: true,
      });
      const alt2 = new LookAlt(pfad(dir), () => new Date('2026-12-04T21:00:00Z')).stand('neon', 'st-1') as any;
      expect(alt2.stufe).toBe('abgenommen');
      expect(alt2.abnahme).toMatchObject({ bild: B(1), joe: true });
      // the new reader reads the same file whole, with every state
      const n = new LookNeu(pfad(dir), () => new Date('2026-12-04T21:00:00Z')).stand('neon', 'st-1');
      expect(n.abnahme!.bilder.map((b) => b.bild)).toEqual([B(1), B(2), B(3)]);
      expect(n.abnahme!.bilder[1].stand!.quelle).toBe('nachgereicht');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('an older line (no `bilder`) is read by the NEW reader as its one picture without a state: "Stand fehlt", nothing guessed', () => {
    const dir = mkdtempSync(join(tmpdir(), 's2b-rueck-alt-'));
    try {
      // written by the OLD writer
      new LookAlt(pfad(dir), () => new Date('2026-12-04T21:00:00Z')).neu({
        projekt: 'neon',
        key: 'st-1',
        stufe: 'kandidat',
        bild: B(1),
        bildName: 'Heck',
        autor: AUTOR,
        joe: false,
      } as never);
      const z = new LookNeu(pfad(dir), () => new Date('2026-12-04T21:00:00Z')).stand('neon', 'st-1');
      expect(z.aktuell!.bilder).toEqual([{ bild: B(1), bildName: 'Heck' }]);
      expect(readFileSync(pfad(dir)('neon', 'st-1'), 'utf8')).not.toContain('"bilder"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('a profile entry whose pictures and parts carry a state: the old reader reads ALL pictures and parts without an error, the states fall away', () => {
    const dir = mkdtempSync(join(tmpdir(), 's2b-rueck-info-'));
    try {
      const neu = new InfoNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') } as never);
      const kopie = (k: number) => ({ id: B(k), mime: 'image/png', size: 8 });
      neu.append({
        projekt: 'neon',
        key: 'st-1',
        felder: {},
        refs: [
          { art: 'datei', host: 'albus', pfad: '/x/a.png', kopie: kopie(1), stand: STAND },
          { art: 'datei', host: 'albus', pfad: '/x/b.png', kopie: kopie(2), ohneStand: { grund: 'Konzeptbild' } },
        ],
        teile: [
          { name: 'Heck', zustand: 'ok', bild: B(1), stand: STAND },
          { name: 'Konzept', zustand: 'ok', bild: B(2), ohneStand: { grund: 'Konzeptbild' } },
        ],
        autor: AUTOR,
      } as never);
      const neuGelesen = new InfoNeu(dir).read('neon', 'st-1') as any[];
      expect(neuGelesen[0].refs[0].stand.sha).toBe(H40('a'));
      expect(neuGelesen[0].teile[0].stand.sha).toBe(H40('a'));
      const altGelesen = new InfoAlt(dir).read('neon', 'st-1') as any[];
      expect(altGelesen).toHaveLength(1);
      expect(altGelesen[0].refs.map((r: any) => r.kopie.id)).toEqual([B(1), B(2)]);
      expect(altGelesen[0].teile.map((t: any) => [t.name, t.bild])).toEqual([
        ['Heck', B(1)],
        ['Konzept', B(2)],
      ]);
      for (const r of altGelesen[0].refs) expect(r.stand ?? r.ohneStand).toBeUndefined();
      for (const t of altGelesen[0].teile) expect(t.stand ?? t.ohneStand).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
