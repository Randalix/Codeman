/** @fileoverview `codeman agent board …` (src/cli-agent-board.ts): request shapes, local checks, one-line output, no approval verb. */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import {
  agentBoardLs,
  agentBoardShow,
  agentBoardWrite,
  registerBoardCommands,
  BOARD_EXIT,
} from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';

function deps(reply: { status?: number; json: unknown }) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => Date.parse('2026-11-29T10:00:00Z'),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_ctx, o) => {
      calls.push(o);
      return { status: reply.status ?? 200, text: '', json: reply.json as never };
    },
  };
  return { d, calls, out, err };
}

const okWrite = { json: { success: true, data: { nr: 4, task: T1, station: 'beleg' } } };

describe('agent board write', () => {
  it('beleg without --datei is refused before any request', async () => {
    const x = deps(okWrite);
    expect(await agentBoardWrite(x.d, { verb: 'beleg', task: '3f2a', text: 'Testfahrt' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
  });

  it('checks --datei locally, stores it absolute with this host, and answers in one line', async () => {
    const x = deps(okWrite);
    const code = await agentBoardWrite(x.d, {
      verb: 'beleg',
      task: '3f2a',
      text: 'Testfahrt nach Fix 2\nkeine Ringe',
      dateien: ['clip.mp4'],
      commits: ['a1b2c3d@nightburn'],
      host: 'albus',
      cwd: '/work',
      fileExists: (p) => p === '/work/clip.mp4',
    });
    expect(code).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/eintrag',
      body: {
        station: 'beleg',
        text: 'Testfahrt nach Fix 2\nkeine Ringe',
        refs: [
          { art: 'datei', host: 'albus', pfad: '/work/clip.mp4' },
          { art: 'commit', sha: 'a1b2c3d', repo: 'nightburn' },
        ],
      },
    });
    expect(x.out).toEqual(['ok beleg #4 (3f2a91c0)']);
  });

  it('refuses a missing file and a non-sha commit', async () => {
    const x = deps(okWrite);
    expect(
      await agentBoardWrite(x.d, {
        verb: 'befund',
        task: '3f2a',
        text: 't',
        dateien: ['nope'],
        fileExists: () => false,
      })
    ).toBe(4);
    expect(await agentBoardWrite(x.d, { verb: 'fix', task: '3f2a', text: 't', commits: ['main'] })).toBe(4);
    expect(x.calls).toHaveLength(0);
  });

  it('fix without commit goes through with a warning', async () => {
    const x = deps({ json: { success: true, data: { nr: 3, task: T1, station: 'fix' } } });
    expect(await agentBoardWrite(x.d, { verb: 'fix', task: '3f2a', text: 'Offset' })).toBe(0);
    expect(x.out[0]).toMatch(/^ok fix #3 \(3f2a91c0\) – Warnung/);
  });

  it('maps server refusals to exit codes', async () => {
    for (const [status, code] of [
      [404, BOARD_EXIT.unknown],
      [409, BOARD_EXIT.refused],
      [403, BOARD_EXIT.refused],
      [429, BOARD_EXIT.rateLimited],
      [500, BOARD_EXIT.error],
    ] as const) {
      const x = deps({ status, json: { success: false, error: 'nein' } });
      expect(await agentBoardWrite(x.d, { verb: 'notiz', task: '3f2a', text: 't' })).toBe(code);
    }
  });
});

describe('agent board ls/show', () => {
  const card = {
    task: T1,
    title: 'Kegel-Ringe',
    abt: 'welt',
    category: 'wait',
    dots: ['on', 'on', 'on', 'on', 'wait'],
    owner: { name: 'welt-w2', session: null },
    lastActivity: '2026-11-29T09:00:00Z',
    joeOk: false,
  };

  it('ls prints one line per problem and filters by department', async () => {
    const x = deps({
      json: {
        success: true,
        data: { tw: { state: 'ok' }, cards: [card, { ...card, task: 'b'.repeat(8) + T1.slice(8), abt: 'ui' }] },
      },
    });
    expect(await agentBoardLs(x.d, { abt: 'welt' })).toBe(0);
    expect(x.out).toHaveLength(1);
    expect(x.out[0]).toMatch(/^3f2a91c0  UBFEA  wartet-auf-joe\s+1h  welt-w2\s+Kegel-Ringe$/);
  });

  it('show is a handful of lines, never the whole protocol', async () => {
    const node = (station: string, title: string, extra = {}) => ({ station, title, ...extra });
    const x = deps({
      json: {
        success: true,
        data: {
          card,
          flow: {
            nodes: [
              node('ursache', 'U'),
              node('befund', 'B1'),
              node('befund', 'B2'),
              node('fix', 'F', { warn: 'Fix ohne Commit' }),
              node('beleg', 'Beleg fehlt', { empty: true }),
              node('abnahme', 'noch nicht möglich', { empty: true }),
            ],
            notes: [{}],
          },
        },
      },
    });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    expect(x.out.length).toBeLessThanOrEqual(7);
    expect(x.out[2]).toMatch(/befund\s+da\s+B2 \(\+1\)/);
    expect(x.out[3]).toMatch(/! Fix ohne Commit/);
    expect(x.out[4]).toMatch(/beleg\s+fehlt/);
  });
});

describe('agent board commands', () => {
  it('has no approval verb; "board abnahme" is refused with exit 4', async () => {
    const program = new Command().exitOverride();
    const agent = program.command('agent');
    let ran = false;
    registerBoardCommands(agent, async () => {
      ran = true;
    });
    const names = agent.commands.find((c) => c.name() === 'board')!.commands.map((c) => c.name());
    expect(names).toEqual(['ls', 'show', 'ursache', 'befund', 'fix', 'beleg', 'notiz']);
    const before = process.exitCode;
    const origErr = console.error;
    console.error = () => {};
    try {
      await program.parseAsync(['node', 'x', 'agent', 'board', 'abnahme', '3f2a', 'ok'], { from: 'node' });
      expect(process.exitCode).toBe(BOARD_EXIT.refused);
      expect(ran).toBe(false);
    } finally {
      console.error = origErr;
      process.exitCode = before;
    }
  });
});
