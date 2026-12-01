/**
 * @fileoverview `codeman agent board look <key> kandidat|offen` (G2a): the stage is fixed for this way in (never
 * `abgenommen`), a candidate needs one picture id, `offen` none, one-line sentence, the request goes to the one look
 * route, the help is registered.
 */
import { describe, expect, it } from 'vitest';
import { Command } from 'commander';
import { randomUUID } from 'node:crypto';
import { BOARD_EXIT, agentBoardLook, registerBoardCommands } from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

function deps(reply: { status?: number; json: unknown }) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => Date.parse('2026-12-01T10:00:00Z'),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_ctx, o) => {
      calls.push(o);
      return { status: reply.status ?? 200, text: '', json: reply.json as never };
    },
  };
  return { d, calls, out, err };
}
const ok = { json: { success: true, data: { id: 'x', stufe: 'kandidat' } } };
const BILD = randomUUID();

describe('agent board look', () => {
  it('kandidat with a picture: POST to the look route with stufe, bild and the sentence; one line out', async () => {
    const x = deps(ok);
    expect(
      await agentBoardLook(x.d, {
        key: 'st-autobahn',
        stufe: 'kandidat',
        bild: BILD,
        text: ' neuer Asphalt ',
        projekt: 'neon',
      })
    ).toBe(BOARD_EXIT.ok);
    expect(x.calls).toHaveLength(1);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/projekt/neon/meilenstein/st-autobahn/look',
      body: { stufe: 'kandidat', bild: BILD, text: 'neuer Asphalt' },
    });
    expect(x.out).toHaveLength(1);
    expect(x.out[0]).toMatch(/Kandidat vorgeschlagen/);
  });
  it('offen: no picture, the sentence is optional', async () => {
    const x = deps(ok);
    expect(await agentBoardLook(x.d, { key: 'st-1', stufe: 'offen', projekt: 'neon' })).toBe(BOARD_EXIT.ok);
    expect(x.calls[0].body).toEqual({ stufe: 'offen' });
    expect(x.out[0]).toMatch(/wieder offen/);
  });
  it('abgenommen is refused before any request, with the reason in plain words', async () => {
    const x = deps(ok);
    expect(await agentBoardLook(x.d, { key: 'st-1', stufe: 'abgenommen', bild: BILD })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
    expect(x.err.join(' ')).toMatch(/nur Joe/);
  });
  it('local refusals: another stage, kandidat without or with a malformed picture, offen with one, a long or two-line sentence, a bad key', async () => {
    for (const o of [
      { key: 'st-1', stufe: 'fertig' },
      { key: 'st-1', stufe: 'kandidat' },
      { key: 'st-1', stufe: 'kandidat', bild: 'nicht-eine-id' },
      { key: 'st-1', stufe: 'offen', bild: BILD },
      { key: 'st-1', stufe: 'kandidat', bild: BILD, text: 'x'.repeat(301) },
      { key: 'st-1', stufe: 'kandidat', bild: BILD, text: 'a\nb' },
      { key: 'ST_1!', stufe: 'offen' },
    ]) {
      const x = deps(ok);
      expect(await agentBoardLook(x.d, { ...o, projekt: 'neon' }), JSON.stringify(o)).toBe(BOARD_EXIT.refused);
      expect(x.calls).toHaveLength(0);
    }
  });
  it("the server's refusal is shown and its exit code kept (403 for a stranger)", async () => {
    const x = deps({ status: 403, json: { success: false, errorCode: 'FORBIDDEN', error: 'only the lead' } });
    const code = await agentBoardLook(x.d, { key: 'st-1', stufe: 'offen', projekt: 'neon' });
    expect(code).not.toBe(BOARD_EXIT.ok);
    expect(x.err.join(' ')).toMatch(/only the lead/);
  });
  it('--json prints the answer data', async () => {
    const x = deps(ok);
    x.d.json = true;
    await agentBoardLook(x.d, { key: 'st-1', stufe: 'offen', projekt: 'neon' });
    expect(JSON.parse(x.out[0])).toEqual({ id: 'x', stufe: 'kandidat' });
  });
  it('the verb is registered with its help and options', () => {
    const agent = new Command().command('agent');
    registerBoardCommands(agent, async () => 0);
    const cmd = (agent.commands.find((c) => c.name() === 'board')?.commands ?? []).find((c) => c.name() === 'look');
    expect(cmd, 'board look').toBeTruthy();
    expect(cmd!.description()).toMatch(/Only Joe approves/);
    expect(cmd!.options.map((o) => o.long)).toEqual(expect.arrayContaining(['--bild', '--projekt', '--json']));
  });

  it('on the command line `abgenommen` and every other stage but kandidat/offen is refused with exit 4: the handler does not run, no request', async () => {
    const program = new Command().exitOverride();
    const agent = program.command('agent');
    let ran = 0;
    registerBoardCommands(agent, async () => {
      ran++;
    });
    const before = process.exitCode;
    const origErr = console.error;
    const gesagt: string[] = [];
    console.error = (...a: unknown[]) => gesagt.push(a.join(' '));
    try {
      for (const stufe of ['abgenommen', 'fertig', 'ok']) {
        process.exitCode = 0;
        await program.parseAsync(['node', 'x', 'agent', 'board', 'look', 'st-1', stufe, '--bild', BILD], {
          from: 'node',
        });
        expect(process.exitCode, stufe).toBe(BOARD_EXIT.refused);
      }
      expect(ran).toBe(0);
      expect(gesagt.join(' ')).toMatch(/approval is Joe's click in the browser/);
      // the two allowed stages do reach the handler
      process.exitCode = 0;
      await program.parseAsync(['node', 'x', 'agent', 'board', 'look', 'st-1', 'offen'], { from: 'node' });
      await program.parseAsync(
        ['node', 'x', 'agent', 'board', 'look', 'st-1', 'kandidat', '--bild', BILD, 'ein', 'Satz'],
        { from: 'node' }
      );
      expect(ran).toBe(2);
    } finally {
      console.error = origErr;
      process.exitCode = before;
    }
  });
});
