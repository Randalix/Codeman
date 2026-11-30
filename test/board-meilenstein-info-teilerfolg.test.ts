/**
 * @fileoverview `board meilenstein-info` with a profile AND a level concept (L1b2 B, Review L3 K1): when only the
 * concept is refused the output says the profile is saved and the concept is not, with the command to repeat it, an
 * input-error exit code and both results in separate JSON fields; when the profile fails the concept is not sent.
 */
import { describe, expect, it } from 'vitest';
import { BOARD_EXIT, agentBoardMeilensteinInfo } from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const ID = '0a1b2c3d-1111-4111-8111-000000000001';

function lauf(
  antworten: { info?: { status: number; json: unknown }; konzept?: { status: number; json: unknown } },
  json = false
) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json,
    now: () => Date.now(),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      const a = o.path.endsWith('/konzept') ? antworten.konzept : antworten.info;
      return { status: a?.status ?? 200, text: '', json: (a?.json ?? { success: true, data: {} }) as never };
    },
  };
  return { d, calls, out, err };
}
const OK_INFO = { status: 200, json: { success: true, data: { id: ID, projekt: 'neon', key: 'lv-07' } } };
const OPT = {
  meilenstein: 'lv-07',
  projekt: 'neon',
  felder: ['stand=läuft'],
  spieltyp: 'Flucht',
  interessant: ["Sperre mit 'Ausweg'|m=600"],
};

describe('meilenstein-info: profile and concept', () => {
  it('the concept is refused after the profile was saved: both halves named, the repeat command, an input-error exit', async () => {
    const x = lauf({
      info: OK_INFO,
      konzept: {
        status: 400,
        json: { success: false, errorCode: 'INVALID_INPUT', error: 'm liegt hinter dem Ende der Strecke' },
      },
    });
    const code = await agentBoardMeilensteinInfo(x.d, OPT);
    expect(code).toBe(BOARD_EXIT.refused);
    const t = x.err.join('\n');
    expect(t).toContain('Steckbrief gespeichert (0a1b2c3d).');
    expect(t).toContain('Konzept NICHT gespeichert: ');
    expect(t).toContain('m liegt hinter dem Ende der Strecke');
    expect(t).toContain(
      "Nur das Konzept wiederholen: codeman agent board meilenstein-info lv-07 --spieltyp 'Flucht' --interessant 'Sperre mit '\\''Ausweg'\\''|m=600'"
    );
    expect(x.calls.map((c) => c.path.split('/').pop())).toEqual(['info', 'konzept']);
  });

  it('--json: both results in separate fields', async () => {
    const x = lauf(
      {
        info: OK_INFO,
        konzept: { status: 400, json: { success: false, errorCode: 'INVALID_INPUT', error: 'zu lang' } },
      },
      true
    );
    expect(await agentBoardMeilensteinInfo(x.d, OPT)).toBe(BOARD_EXIT.refused);
    const j = JSON.parse(x.out[0]);
    expect(j.steckbrief).toEqual({ gespeichert: true, id: ID, projekt: 'neon', key: 'lv-07' });
    expect(j.konzept).toMatchObject({ gespeichert: false, status: 400 });
    expect(j.konzept.fehler).toContain('zu lang');
  });

  it('the profile fails: the concept is not sent, and the output says so', async () => {
    const x = lauf({
      info: { status: 400, json: { success: false, errorCode: 'INVALID_INPUT', error: 'unknown field' } },
    });
    const code = await agentBoardMeilensteinInfo(x.d, OPT);
    expect(code).not.toBe(0);
    expect(x.calls.map((c) => c.path.split('/').pop())).toEqual(['info']);
    expect(x.err.join('\n')).toContain('Das Konzept wurde nicht gesendet.');
  });

  it('a call without a concept keeps its output (no mention of a concept)', async () => {
    const x = lauf({
      info: { status: 400, json: { success: false, errorCode: 'INVALID_INPUT', error: 'unknown field' } },
    });
    await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-07', projekt: 'neon', felder: ['stand=x'] });
    expect(x.err.join('\n')).not.toContain('Konzept');
  });

  it('only a concept (no profile entry): a refusal is the plain error, no talk of a saved profile', async () => {
    const x = lauf({
      konzept: { status: 400, json: { success: false, errorCode: 'INVALID_INPUT', error: 'zu lang' } },
    });
    await agentBoardMeilensteinInfo(x.d, { meilenstein: 'lv-07', projekt: 'neon', spieltyp: 'Flucht' });
    expect(x.err.join('\n')).not.toContain('Steckbrief gespeichert');
  });

  it('both saved: unchanged success', async () => {
    const x = lauf({
      info: OK_INFO,
      konzept: {
        status: 200,
        json: {
          success: true,
          data: { id: ID, genannt: ['spieltyp'], levelkonzept: { spieltyp: 'Flucht', kapitel: null, interessant: [] } },
        },
      },
    });
    expect(await agentBoardMeilensteinInfo(x.d, OPT)).toBe(0);
    expect(x.out.join('\n')).toContain('Level-Konzept neon/lv-07');
  });
});
