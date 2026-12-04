/**
 * @fileoverview `board kopie <karte> <kopie-id> --ziel <datei> [--sha256 <hex>]` (S3/S4, Nachtrag 1 F3, Nachtrag 3 K7): the bytes of a stored copy into a new file, NEVER overwriting
 * (a temporary file beside the target with O_EXCL and 0600, the hash formed from it, then `link` + `unlink`: a target that appears between the check and the link is exit 2
 * and the foreign file stays as it was). Fetches ok; a wrong hash is exit 1 with no file; a target that exists is exit 2; an unknown card or copy is exit 4; an unknown option exit 2.
 * Real files under os.tmpdir(), a fake transport.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { agentBoardKopie, registerBoardCommands } from '../src/cli-agent-board.js';
import type { AgentDeps, ApiResponse, RequestOptions } from '../src/cli-agent.js';

const KOPIE = 'c0c0c0c0-1111-4222-8333-444455556666';
const BYTES = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('kopie')]);
const SHA = createHash('sha256').update(BYTES).digest('hex');

describe('board kopie', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-kopie-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  function deps(antwort: Partial<ApiResponse> = { status: 200, text: '', body: BYTES }) {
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
        return { status: 200, text: '', ...antwort } as ApiResponse;
      },
    };
    return { d, calls, out, err };
  }
  const lauf = (x: ReturnType<typeof deps>, o: Record<string, unknown> = {}) =>
    agentBoardKopie(x.d, { karte: '3f2a', kopie: KOPIE, ziel: 'bild.png', cwd: dir, ...o });
  const dateien = () => readdirSync(dir).sort();

  it('fetches the copy with the route of the browser; the file has the bytes and mode 0600; no temporary file stays; path and hash are printed', async () => {
    const x = deps();
    expect(await lauf(x)).toBe(0);
    expect(x.calls).toEqual([{ method: 'GET', path: `/api/board/3f2a/kopie/${KOPIE}` }]);
    expect(readFileSync(join(dir, 'bild.png')).equals(BYTES)).toBe(true);
    expect(statSync(join(dir, 'bild.png')).mode & 0o777).toBe(0o600);
    expect(dateien()).toEqual(['bild.png']);
    expect(x.out[0]).toContain(join(dir, 'bild.png'));
    expect(x.out[0]).toContain(SHA);
  });
  it('safety: `board kopie` only reads (one GET); it never writes into the board, not even on a refusal or a wrong hash', async () => {
    for (const o of [{}, { sha256: 'f'.repeat(64) }]) {
      const x = deps();
      await lauf(x, o);
      expect(x.calls.every((c) => c.method === 'GET')).toBe(true);
      expect(x.calls.length).toBeLessThanOrEqual(1);
      rmSync(join(dir, 'bild.png'), { force: true });
    }
  });
  it('--json prints the path, the hash and the size', async () => {
    const x = deps();
    x.d.json = true;
    expect(await lauf(x)).toBe(0);
    expect(JSON.parse(x.out[0])).toEqual({
      datei: join(dir, 'bild.png'),
      sha256: SHA,
      bytes: BYTES.length,
      kopie: KOPIE,
    });
  });
  it('--sha256 that matches (in any case): ok', async () => {
    expect(await lauf(deps(), { sha256: SHA.toUpperCase() })).toBe(0);
    expect(existsSync(join(dir, 'bild.png'))).toBe(true);
  });
  it('a wrong hash: exit 1 "Kopie passt nicht", no file and no temporary file', async () => {
    const x = deps();
    expect(await lauf(x, { sha256: 'f'.repeat(64) })).toBe(1);
    expect(x.err.join(' ')).toMatch(/Kopie passt nicht/);
    expect(dateien()).toEqual([]);
  });
  it('a target that exists: exit 2, the file is untouched, nothing is even requested', async () => {
    writeFileSync(join(dir, 'bild.png'), 'MEINS');
    const x = deps();
    expect(await lauf(x)).toBe(2);
    expect(readFileSync(join(dir, 'bild.png'), 'utf8')).toBe('MEINS');
    expect(x.calls).toHaveLength(0);
  });
  it('a dangling symbolic link at the target counts as existing: never written through', async () => {
    symlinkSync(join(dir, 'weg.png'), join(dir, 'bild.png'));
    expect(await lauf(deps())).toBe(2);
    expect(existsSync(join(dir, 'weg.png'))).toBe(false);
  });
  it('K7: the target appears between the check and the link: exit 2, the foreign file stays as it was, the temporary file is gone', async () => {
    const x = deps();
    const code = await lauf(x, { zwischen: () => writeFileSync(join(dir, 'bild.png'), 'FREMD') });
    expect(code).toBe(2);
    expect(readFileSync(join(dir, 'bild.png'), 'utf8')).toBe('FREMD');
    expect(dateien()).toEqual(['bild.png']);
  });
  it('an unknown card or copy (404): exit 4, nothing written', async () => {
    const x = deps({ status: 404, text: '', json: { success: false, error: 'no such copy' } as never });
    expect(await lauf(x)).toBe(4);
    expect(dateien()).toEqual([]);
  });
  it('a refused or failed transport answer: not ok, nothing written', async () => {
    expect(await lauf(deps({ status: 500, text: 'boom' }))).toBe(1);
    expect(await lauf(deps({ status: 403, text: '', json: { success: false, error: 'no' } as never }))).toBe(4);
    expect(dateien()).toEqual([]);
  });
  it('a bad form is exit 2 before any request: the copy id, the hash, no --ziel', async () => {
    for (const o of [{ kopie: 'keine-id' }, { sha256: 'abc' }, { ziel: '' }]) {
      const x = deps();
      expect(await lauf(x, o), JSON.stringify(o)).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
  });
  it('an unknown option and a wrong count of words are exit 2 (refused by us, not by commander)', async () => {
    const x = deps();
    const codes: number[] = [];
    const program = new Command();
    registerBoardCommands(program.command('agent'), async (_json, verb) => {
      codes.push(await verb(x.d));
    });
    await program.parseAsync([
      'node',
      'x',
      'agent',
      'board',
      'kopie',
      '3f2a',
      KOPIE,
      '--ziel',
      join(dir, 'a.png'),
      '--bogus',
    ]);
    await program.parseAsync(['node', 'x', 'agent', 'board', 'kopie', '3f2a', '--ziel', join(dir, 'b.png')]);
    expect(codes).toEqual([2, 2]);
    expect(x.calls).toHaveLength(0);
    expect(dateien()).toEqual([]);
  });
  it('the verb is registered with its options', () => {
    const agent = new Command().command('agent');
    registerBoardCommands(agent, async () => 0);
    const cmd = (agent.commands.find((c) => c.name() === 'board')?.commands ?? []).find((c) => c.name() === 'kopie')!;
    expect(cmd.options.map((o) => o.long)).toEqual(['--ziel', '--sha256', '--json']);
  });
});
