/**
 * @fileoverview Parts with a place on a level's route: `m`, `m_bis` and `bildart` in the store (normalizeTeile)
 * and in the CLI value `--teil 'Name|zustand|datei|Satz|bildart=spiel|m=70-200'` (parseTeile).
 *
 * Way back: an older build's normalizeTeile reads only name, zustand, bild and text, so the three new fields
 * are dropped on read and nothing breaks (written down here as the old function's shape, not run).
 */
import { describe, expect, it } from 'vitest';
import { normalizeTeile } from '../src/board/board-store.js';
import { agentBoardMeilensteinInfo, parseTeile, type AgentDeps } from '../src/cli-agent-board.js';

const U = '3f2a91c0-1111-4222-8333-444455556666';
const ist = (v: unknown) => expect(v).not.toHaveProperty('error');
const fehler = (v: unknown) => expect(v).toHaveProperty('error');
const teil = (extra: Record<string, unknown>) => normalizeTeile([{ name: 'L7', zustand: 'ok', ...extra }]);

describe('normalizeTeile: m, m_bis, bildart', () => {
  it('takes them, rounded to 0.1, and an old entry without them stays valid', () => {
    expect(teil({ m: 640.04, m_bis: 700.06, bildart: 'spiel' })).toEqual([
      { name: 'L7', zustand: 'ok', m: 640, m_bis: 700.1, bildart: 'spiel' },
    ]);
    expect(teil({ bild: U, text: 'Satz' })).toEqual([{ name: 'L7', zustand: 'ok', bild: U, text: 'Satz' }]);
    ist(teil({ m: 0 }));
    ist(teil({ m: 100000 }));
  });
  it('refuses a wrong metre, an end without a start or before it, and an unknown bildart', () => {
    for (const m of [-1, 100001, NaN, Infinity, '5', null]) fehler(teil({ m }));
    fehler(teil({ m_bis: 50 }));
    fehler(teil({ m: 70, m_bis: 70 }));
    fehler(teil({ m: 200, m_bis: 70 }));
    fehler(teil({ m: 70, m_bis: 100001 }));
    fehler(teil({ bildart: 'foto' }));
    fehler(teil({ bildart: 1 }));
  });
});

describe('--teil with bildart= and m=', () => {
  const p = (...v: string[]) => parseTeile(v, { fileExists: () => true });
  it('reads m, a stretch and bildart in the fixed order', () => {
    expect(p('L7 Kreuzung|ok||Satz|m=640')).toEqual([{ name: 'L7 Kreuzung', zustand: 'ok', text: 'Satz', m: 640 }]);
    expect(p('A|ok||Satz|m=70-200')).toEqual([{ name: 'A', zustand: 'ok', text: 'Satz', m: 70, m_bis: 200 }]);
    expect(p('A|ok||Satz|m=70.5-200.5')).toEqual([{ name: 'A', zustand: 'ok', text: 'Satz', m: 70.5, m_bis: 200.5 }]);
    expect(p('A|ok||Satz|bildart=spiel|m=255')).toEqual([
      { name: 'A', zustand: 'ok', text: 'Satz', m: 255, bildart: 'spiel' },
    ]);
    expect(p('A|ok||Satz|bildart=schema')).toEqual([{ name: 'A', zustand: 'ok', text: 'Satz', bildart: 'schema' }]);
    expect(p('A|ok||m=12')).toEqual([{ name: 'A', zustand: 'ok', m: 12 }]);
  });
  it('keeps a "|" in the sentence as long as the last field is no key field', () => {
    expect(p('A|ok||erst|dann')).toEqual([{ name: 'A', zustand: 'ok', text: 'erst|dann' }]);
    expect(p('A|ok||erst|dann|m=9')).toEqual([{ name: 'A', zustand: 'ok', text: 'erst|dann', m: 9 }]);
  });
  it('refuses wrong forms, writing nothing (an error comes back, no part)', () => {
    for (const bad of [
      'A|ok||S|m=200-70',
      'A|ok||S|m=70-',
      'A|ok||S|m=-5',
      'A|ok||S|m=70-70',
      'A|ok||S|m=abc',
      'A|ok||S|m=1.25',
      'A|ok||S|m=100001',
      'A|ok||S|m=5|bildart=spiel', // wrong order
      'A|ok||S|m=5|m=6',
      'A|ok||S|bildart=foto',
      'A|ok||S|bildart=spiel|bildart=schema',
      'A|ok||S|bildart=spiel|m=',
    ]) {
      const r = p(bad);
      expect(r, bad).toHaveProperty('error');
      expect(Array.isArray(r)).toBe(false);
    }
  });
  it('a sentence that only ends in "m=5 ..." text is not read as metres', () => {
    expect(p('A|ok||Bei m=5 knapp')).toEqual([{ name: 'A', zustand: 'ok', text: 'Bei m=5 knapp' }]);
  });
});

describe('way back', () => {
  it('an older normalizeTeile (name, zustand, bild, text only) drops the new fields', () => {
    const alt = (t: Record<string, unknown>) => ({
      name: t.name,
      zustand: t.zustand,
      ...(typeof t.bild === 'string' ? { bild: t.bild } : {}),
      ...(typeof t.text === 'string' ? { text: t.text } : {}),
    });
    const neu = teil({ m: 5, bildart: 'schema', text: 'x' }) as Record<string, unknown>[];
    expect(alt(neu[0])).toEqual({ name: 'L7', zustand: 'ok', text: 'x' });
  });
});

describe('meilenstein-info with a place', () => {
  const files = {
    host: 'albus',
    cwd: '/work',
    fileExists: () => true,
    fileSize: () => 8,
    readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
  };
  function lauf() {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const d = {
      ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      json: false,
      now: () => 0,
      io: { out: () => undefined, err: () => undefined },
      request: async (_c: unknown, o: { method: string; path: string; body?: unknown }) => {
        calls.push(o);
        if (o.path.endsWith('/kopie'))
          return {
            status: 200,
            text: '',
            json: {
              success: true,
              data: { kopie: { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 } },
            },
          };
        return { status: 200, text: '', json: { success: true, data: { id: 'e1', projekt: 'neon', key: 'lv-07' } } };
      },
    } as unknown as AgentDeps;
    return { d, calls };
  }
  it('sends m, m_bis and bildart with the part', async () => {
    const x = lauf();
    const code = await agentBoardMeilensteinInfo(x.d, {
      meilenstein: 'lv-07',
      projekt: 'neon',
      teile: ['A|ok|a.png|Satz|bildart=spiel|m=70-200', 'B|ok|a.png|Satz|m=300'],
      ohneStand: 'Testbild ohne Code',
      ...files,
    });
    expect(code).toBe(0);
    const info = x.calls.find((c) => c.path.endsWith('/info'))!.body as { teile: Record<string, unknown>[] };
    expect(info.teile[0]).toMatchObject({ name: 'A', m: 70, m_bis: 200, bildart: 'spiel' });
    expect(info.teile[1]).toMatchObject({ name: 'B', m: 300 });
    expect(info.teile[1]).not.toHaveProperty('bildart');
  });
  it('a wrong form is refused before anything is uploaded or written', async () => {
    const x = lauf();
    const code = await agentBoardMeilensteinInfo(x.d, {
      meilenstein: 'lv-07',
      projekt: 'neon',
      teile: ['A|ok|a.png|Satz|m=200-70'],
      ...files,
    });
    expect(code).not.toBe(0);
    expect(x.calls).toEqual([]);
  });
});
