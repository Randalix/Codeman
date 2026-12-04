/**
 * @fileoverview `board spielstand <ereignis> --kopie <id> --status … [--dev-sha] [--beleg] [--tag]` (S4, Nachträge 1-4): the form is checked here (exit 2, nothing sent): a status
 * of the list, `--dev-sha` of 40 hex characters for the three picture reports (K10), `--tag` only with and always with `markiert`, one line of at most 300 for `--beleg`, an unknown
 * option; what the server answers (403 for a wrong session) is shown with its exit code.
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { agentBoardSpielstand, registerBoardCommands } from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const EV = 'a0a0a0a0-1111-4222-8333-444455556666';
const KO = 'c0c0c0c0-1111-4222-8333-444455556666';
const DEV = 'd'.repeat(40);

function deps(
  antwort: { status: number; json: unknown } = {
    status: 200,
    json: { success: true, data: { id: 'z1', zustand: 'im-spiel' } },
  }
) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => 0,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      return { status: antwort.status, text: '', json: antwort.json as never };
    },
  };
  return { d, calls, out, err };
}
const lauf = (x: ReturnType<typeof deps>, o: Record<string, unknown>) =>
  agentBoardSpielstand(x.d, { ereignis: EV, kopie: KO, status: 'in-dev', ...o });

describe('board spielstand', () => {
  it('sends the report with exactly the given fields; one line out with the state the server derived', async () => {
    const x = deps();
    expect(await lauf(x, { status: 'bild-passt', devSha: DEV, beleg: ' sieht gleich aus ' })).toBe(0);
    expect(x.calls).toHaveLength(1);
    expect(x.calls[0]).toMatchObject({ method: 'POST', path: '/api/board/spielstand' });
    expect(x.calls[0].body).toEqual({
      ereignis: EV,
      kopie: KO,
      status: 'bild-passt',
      devSha: DEV,
      beleg: 'sieht gleich aus',
    });
    expect(x.out[0]).toMatch(/bild-passt/);
    expect(x.out[0]).toMatch(/im-spiel/);
  });
  it('in-dev with and without a dev sha; markiert with a tag; the ids are lower-cased and may be prefixes', async () => {
    const a = deps();
    expect(await lauf(a, { devSha: DEV })).toBe(0);
    expect(a.calls[0].body).toEqual({ ereignis: EV, kopie: KO, status: 'in-dev', devSha: DEV });
    const b = deps();
    expect(
      await lauf(b, {
        ereignis: 'A0A0A0A0',
        kopie: 'C0C0C0C0',
        status: 'markiert',
        tag: 'joe/entschieden/3f2a91c0-a0a0a0a0-c0c0c0c0',
      })
    ).toBe(0);
    expect(b.calls[0].body).toEqual({
      ereignis: 'a0a0a0a0',
      kopie: 'c0c0c0c0',
      status: 'markiert',
      tag: 'joe/entschieden/3f2a91c0-a0a0a0a0-c0c0c0c0',
    });
  });
  it('K10: a picture report without --dev-sha is exit 2 and nothing is sent; so is a dev sha that is no 40 lower-case hex characters', async () => {
    for (const status of ['bild-passt', 'bild-weicht', 'nicht-geprueft']) {
      const x = deps();
      expect(await lauf(x, { status }), status).toBe(2);
      expect(x.err.join(' ')).toMatch(/--dev-sha/);
      expect(x.calls).toHaveLength(0);
    }
    for (const devSha of ['abc', 'D'.repeat(40), 'g'.repeat(40), `${DEV}0`]) {
      const x = deps();
      expect(await lauf(x, { status: 'bild-passt', devSha }), devSha).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
  });
  it('markiert needs --tag; a tag with any other status, a bad tag, a bad status, a bad id, a long or two-line --beleg: exit 2, nothing sent', async () => {
    const falsch: Record<string, unknown>[] = [
      { status: 'markiert' },
      { status: 'in-dev', tag: 'x' },
      { status: 'markiert', tag: 'zwei worte' },
      { status: 'markiert', tag: 'x'.repeat(121) },
      { status: 'schlaeft' },
      { status: undefined },
      { ereignis: 'xyz' },
      { kopie: undefined },
      { beleg: 'a\nb' },
      { beleg: 'x'.repeat(301) },
    ];
    for (const o of falsch) {
      const x = deps();
      expect(await lauf(x, o), JSON.stringify(o)).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
  });
  it("the server's refusal (a session that may not report) is shown and exits 4; an unknown pick (404) exits 3", async () => {
    const nein = deps({
      status: 403,
      json: { success: false, error: 'abgelehnt: bild-passt is reported only by the lead of the department plattform' },
    });
    expect(await lauf(nein, { status: 'bild-passt', devSha: DEV })).toBe(4);
    expect(nein.err.join(' ')).toMatch(/abgelehnt/);
    const weg = deps({ status: 404, json: { success: false, error: 'no such pick with a state' } });
    expect(await lauf(weg, {})).toBe(3);
  });
  it('--json prints the answer data', async () => {
    const x = deps();
    x.d.json = true;
    await lauf(x, {});
    expect(JSON.parse(x.out[0])).toEqual({ id: 'z1', zustand: 'im-spiel' });
  });
  it('the verb is registered with its options; an unknown option and a wrong count of words are exit 2', async () => {
    const x = deps();
    const codes: number[] = [];
    const program = new Command();
    registerBoardCommands(program.command('agent'), async (_j, verb) => {
      codes.push(await verb(x.d));
    });
    const cmd = program.commands[0].commands
      .find((c) => c.name() === 'board')!
      .commands.find((c) => c.name() === 'spielstand')!;
    expect(cmd.options.map((o) => o.long)).toEqual(['--kopie', '--status', '--dev-sha', '--beleg', '--tag', '--json']);
    await program.parseAsync([
      'node',
      'x',
      'agent',
      'board',
      'spielstand',
      EV,
      '--kopie',
      KO,
      '--status',
      'in-dev',
      '--bogus',
    ]);
    await program.parseAsync(['node', 'x', 'agent', 'board', 'spielstand', '--kopie', KO, '--status', 'in-dev']);
    expect(codes).toEqual([2, 2]);
    expect(x.calls).toHaveLength(0);
  });
});
