/**
 * @fileoverview The line of a look candidate with its pictures (Stand-Sperren S2b, board-ms-look.ts): `bilder` is read only when it is a well-formed list of 1 to
 * MAX_KANDIDAT_BILDER pictures that starts with the line's own `bild`, each state strictly (`nachgereicht` allowed only here), otherwise the old fields stand alone;
 * `neu()` refuses 0 or more than MAX_KANDIDAT_BILDER, fills the day of a handed-in state and keeps one that is already there; the state of a stored line never
 * changes the stage; a handed-in state never carries bytes-binding fields.
 */
import { describe, expect, it } from 'vitest';
import { MAX_KANDIDAT_BILDER, MsLookStore, bilderVon, parseLookZeile } from '../src/board/board-ms-look.js';
import { normalizeBildStand } from '../src/board/board-store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const B = (k: number) => `c0c0c0c0-1111-4222-8333-${String(k).padStart(12, '0')}`;
const AUTOR = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const NACHG = {
  sha: 'b'.repeat(40),
  branch: 'feat/x',
  repo: 'neon',
  devRef: 'origin/dev',
  inDev: true,
  geprueftAm: '2026-12-04T21:00:00.000Z',
  dirty: null,
  quelle: 'nachgereicht',
};
const zeile = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    v: 1,
    art: 'look',
    id: 'a0a0a0a0-1111-4222-8333-000000000001',
    ts: '2026-12-04T10:00:00.000Z',
    projekt: 'neon',
    key: 'st-1',
    stufe: 'kandidat',
    bild: B(1),
    bildName: 'Heck',
    autor: AUTOR,
    ...over,
  });
const lies = (o: Record<string, unknown>) => parseLookZeile(zeile(o), 'neon', 'st-1') as any;

describe('the pictures of a look line', () => {
  it("a well-formed `bilder` is read with its states and origins; the first one is the line's `bild`", () => {
    const z = lies({
      bilder: [
        {
          bild: B(1),
          bildName: 'Heck',
          stand: NACHG,
          herkunft: { art: 'nachgereicht', at: '2026-12-04T10:00:00.000Z' },
        },
        { bild: B(2), ohneStand: { grund: 'Foto' }, herkunft: { art: 'bild', at: '2026-12-03T10:00:00.000Z' } },
      ],
    });
    expect(z.bilder).toHaveLength(2);
    expect(z.bilder[0].stand.quelle).toBe('nachgereicht');
    expect(z.bilder[1].ohneStand).toEqual({ grund: 'Foto' });
    expect(bilderVon(z).map((b) => b.bild)).toEqual([B(1), B(2)]);
  });
  it('a `bilder` that does not start with `bild`, has a duplicate, is empty, too long or malformed is ignored: the old fields stand alone', () => {
    for (const bilder of [
      [{ bild: B(2) }],
      [{ bild: B(1) }, { bild: B(1) }],
      [],
      Array.from({ length: MAX_KANDIDAT_BILDER + 1 }, (_, i) => ({ bild: B(i + 1) })),
      [{ bild: 'keine-id' }],
      'x',
    ]) {
      const z = lies({ bilder });
      expect(z, JSON.stringify(bilder).slice(0, 40)).toBeTruthy();
      expect(z.bilder).toBeUndefined();
      expect(bilderVon(z)).toEqual([{ bild: B(1), bildName: 'Heck' }]);
    }
  });
  it('a malformed state in a picture is left out, the picture stays; a state AND a reason: the state wins', () => {
    const z = lies({
      bilder: [
        { bild: B(1), stand: { sha: 'xyz' }, ohneStand: { grund: 'Foto' } },
        { bild: B(2), stand: NACHG, ohneStand: { grund: 'x' } },
      ],
    });
    expect(z.bilder[0].stand).toBeUndefined();
    expect(z.bilder[0].ohneStand).toEqual({ grund: 'Foto' });
    expect(z.bilder[1].stand).toBeTruthy();
    expect(z.bilder[1].ohneStand).toBeUndefined();
  });
  it('`nachgereicht` is a state only on a look line: the strict reader of every other place refuses it, and it never carries a binding to the bytes', () => {
    expect(normalizeBildStand(NACHG)).toMatchObject({ error: expect.any(String) });
    expect(normalizeBildStand(NACHG, { nachgereicht: true })).toMatchObject({ quelle: 'nachgereicht', dirty: null });
    expect(normalizeBildStand({ ...NACHG, bild_sha256: 'c'.repeat(64) }, { nachgereicht: true })).toMatchObject({
      error: expect.stringContaining('nachgereicht'),
    });
    expect(normalizeBildStand({ ...NACHG, dirty: false }, { nachgereicht: true })).toMatchObject({
      error: expect.any(String),
    });
  });
});

describe('MsLookStore.neu with pictures', () => {
  const mit = (f: (s: MsLookStore) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 's2b-look-'));
    try {
      f(
        new MsLookStore(
          (p, k) => join(dir, `${p}-${k}.jsonl`),
          () => new Date('2026-12-04T10:00:00Z')
        )
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it('refuses 0 and more than MAX_KANDIDAT_BILDER pictures', () =>
    mit((s) => {
      const base = { projekt: 'neon', key: 'st-1', stufe: 'kandidat' as const, bild: B(1), autor: AUTOR, joe: false };
      expect(() => s.neu({ ...base, bilder: [] })).toThrow(/1 to 8/);
      expect(() =>
        s.neu({ ...base, bilder: Array.from({ length: MAX_KANDIDAT_BILDER + 1 }, (_, i) => ({ bild: B(i + 1) })) })
      ).toThrow(/1 to 8/);
      expect(() =>
        s.neu({ ...base, bilder: Array.from({ length: MAX_KANDIDAT_BILDER }, (_, i) => ({ bild: B(i + 1) })) })
      ).not.toThrow();
    }));
  it('a handed-in state gets the day of the line when it has none; an inherited one keeps its day', () =>
    mit((s) => {
      const base = { projekt: 'neon', key: 'st-1', stufe: 'kandidat' as const, bild: B(1), autor: AUTOR, joe: false };
      const z = s.neu({
        ...base,
        bilder: [
          {
            bild: B(1),
            stand: normalizeBildStand(NACHG, { nachgereicht: true }) as never,
            herkunft: { art: 'nachgereicht', at: '' },
          },
          {
            bild: B(2),
            herkunft: { art: 'nachgereicht', at: '2026-12-01T00:00:00.000Z' },
            ohneStand: { grund: 'Foto' },
          },
        ],
      });
      expect(z.bilder![0].herkunft!.at).toBe(z.ts);
      expect(z.bilder![1].herkunft!.at).toBe('2026-12-01T00:00:00.000Z');
    }));
  it('the stage does not depend on the states: a candidate without any is a candidate', () =>
    mit((s) => {
      s.neu({
        projekt: 'neon',
        key: 'st-1',
        stufe: 'kandidat',
        bild: B(1),
        bilder: [{ bild: B(1) }],
        autor: AUTOR,
        joe: false,
      });
      expect(s.stand('neon', 'st-1').stufe).toBe('kandidat');
    }));
});
