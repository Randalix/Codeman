/**
 * @fileoverview Taskwarrior side lists for the project map (tw-source.ts): depends parsed,
 * finished tasks and milestones read on demand and cached, a wrapper without the command
 * answers "nicht unterstützt".
 */
import { describe, expect, it } from 'vitest';
import { parseTwTask, TwSource } from '../src/board/tw-source.js';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;

function source(answer: (req: Record<string, unknown>) => unknown) {
  const calls: Record<string, unknown>[] = [];
  const clock = { t: Date.parse('2026-11-29T10:00:00Z') };
  const tw = new TwSource({
    loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
    now: () => clock.t,
    exec: async (_argv, stdin) => {
      const req = JSON.parse(stdin) as Record<string, unknown>;
      calls.push(req);
      return { code: 0, stdout: JSON.stringify(answer(req)), stderr: '' };
    },
  });
  return { tw, calls, clock };
}

describe('Taskwarrior side lists', () => {
  it('parses depends as array or comma list, full uuids only', () => {
    expect(parseTwTask({ uuid: U(1), description: 'x', depends: [U(2), 'kaputt', U(2)] })?.depends).toEqual([U(2)]);
    expect(parseTwTask({ uuid: U(1), description: 'x', depends: `${U(2)},${U(3)}` })?.depends).toEqual([U(2), U(3)]);
    expect(parseTwTask({ uuid: U(1), description: 'x' })?.depends).toBeUndefined();
  });

  it('finished tasks: status completed, cut by end to the window, cached for 5 minutes', async () => {
    const { tw, calls, clock } = source(() => ({
      ok: true,
      ergebnis: [
        { uuid: U(1), description: 'neu', status: 'completed', tags: ['problem'], end: '20261128T090000Z' },
        { uuid: U(2), description: 'alt', status: 'completed', tags: ['problem'], end: '20261001T090000Z' },
      ],
    }));
    const a = await tw.erledigt(14);
    expect(calls[0]).toMatchObject({ cmd: 'list', tag: 'problem', status: 'completed' });
    expect(a).toMatchObject({ state: 'ok', tage: 14 });
    expect(a.tasks.map((t) => t.uuid)).toEqual([U(1)]);
    await tw.erledigt(14);
    expect(calls).toHaveLength(1);
    clock.t += 5 * 60_000 + 1;
    await tw.erledigt(14);
    expect(calls).toHaveLength(2);
  });

  it('a wrapper that ignores status (open tasks back) or does not know it: nicht unterstützt', async () => {
    const open = source(() => ({
      ok: true,
      ergebnis: [{ uuid: U(1), description: 'x', status: 'pending', tags: ['problem'] }],
    }));
    expect(await open.tw.erledigt()).toMatchObject({ state: 'nicht-unterstuetzt', tasks: [] });
    const unknown = source(() => ({ ok: false, fehler: 'unbekannter Tag meilenstein' }));
    expect(await unknown.tw.meilensteine()).toMatchObject({ state: 'nicht-unterstuetzt', tasks: [] });
  });

  it('milestones: open and finished merged', async () => {
    const { tw, calls } = source((req) => ({
      ok: true,
      ergebnis:
        req.status === 'completed'
          ? [{ uuid: U(2), description: 'fertig', status: 'completed', tags: ['meilenstein'] }]
          : [{ uuid: U(1), description: 'offen', status: 'pending', tags: ['meilenstein'], depends: [U(5)] }],
    }));
    const m = await tw.meilensteine();
    expect(calls.map((c) => [c.tag, c.status])).toEqual([
      ['meilenstein', undefined],
      ['meilenstein', 'completed'],
    ]);
    expect(m.tasks.map((t) => t.uuid)).toEqual([U(1), U(2)]);
  });
});
