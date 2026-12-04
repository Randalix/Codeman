/**
 * @fileoverview `board abnahme --commit <sha[@repo]> [--dev <ref>]` (C2, CLI side): the agent's own git is asked (a fake runner here,
 * and once a REAL temporary repository), an unknown commit or a bad ref is an error with nothing sent, the full sha / branch / repo /
 * devRef / inDev / time go with the request, no fetch, no shell; without --commit the request goes through with a yellow warning.
 * No git is started outside src/board-git.ts (test/git-spawn-gate.test.ts pins that).
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentBoardAbnahme, BOARD_EXIT } from '../src/cli-agent-board.js';
import { commitStand, refOk, runGit, SHA_RE, type GitRunner } from '../src/board-git.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
const NOW = new Date('2026-12-03T10:41:00.000Z');

/** A fake git: answers by the first arguments; every call is recorded. */
function fakeGit(over: { top?: string; verify?: number; branch?: string; refs?: string[]; ancestor?: number } = {}) {
  const calls: string[][] = [];
  const run: GitRunner = async (args) => {
    calls.push(args);
    const [a, b] = args;
    if (a === 'check-ref-format') return { code: /^[A-Za-z0-9._/-]+$/.test(args[2]) ? 0 : 1, stdout: '' };
    if (a === 'rev-parse' && b === '--show-toplevel')
      return over.top === '' ? { code: 128, stdout: '' } : { code: 0, stdout: `${over.top ?? '/work/neon-game'}\n` };
    if (a === 'rev-parse' && b === '--verify') {
      const ref = args[args.length - 1].replace('^{commit}', '');
      if (ref === SHA.slice(0, 7) || ref === SHA)
        return over.verify === 1 ? { code: 1, stdout: '' } : { code: 0, stdout: `${SHA}\n` };
      return (over.refs ?? ['origin/dev']).includes(ref) ? { code: 0, stdout: 'x\n' } : { code: 1, stdout: '' };
    }
    if (a === 'rev-parse' && b === '--abbrev-ref') return { code: 0, stdout: `${over.branch ?? 'feat/x'}\n` };
    if (a === 'merge-base') return { code: over.ancestor ?? 0, stdout: '' };
    return { code: 1, stdout: '' };
  };
  return { run, calls };
}

function routed() {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => 0,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_ctx, o) => {
      calls.push(o);
      if (o.path.endsWith('/kopie'))
        return { status: 200, text: '', json: { success: true, data: { kopie: KOPIE } } as never };
      if ((o.body as { vorschau?: boolean } | undefined)?.vorschau)
        return {
          status: 200,
          text: '',
          json: { success: true, data: { ok: true, fehler: [], anzeige: 'x' } } as never,
        };
      return { status: 200, text: '', json: { success: true, data: { id: 'x', task: T1 } } as never };
    },
  };
  return { d, calls, out, err };
}
const base = {
  task: '3f2a',
  aenderung: 'Kegel ohne Ringe',
  frage: 'Sind die Ringe weg?',
  dateien: ['l6.png'],
  pruef: ['Sind die Ringe am Kegel weg?|l6.png'],
  host: 'albus',
  cwd: '/work',
  fileExists: () => true,
  fileSize: () => 8,
  readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
  now: () => NOW,
};
const anfrageBody = (c: RequestOptions[]) => c.find((x) => x.path.endsWith('/anfrage'))!.body as Record<string, any>;

describe('commitStand (fake git)', () => {
  it('known commit, in dev: full sha, branch, repo folder name, devRef, inDev true, the time', async () => {
    const g = fakeGit();
    expect(await commitStand(SHA.slice(0, 7), undefined, '/work', g.run, () => NOW)).toEqual({
      sha: SHA,
      branch: 'feat/x',
      repo: 'neon-game',
      devRef: 'origin/dev',
      inDev: true,
      geprueftAm: NOW.toISOString(),
    });
  });
  it('not an ancestor: inDev false', async () => {
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ ancestor: 1 }).run)).toMatchObject({
      inDev: false,
      devRef: 'origin/dev',
    });
  });
  it('ref order: --dev, else origin/dev, else dev; none: inDev null, devRef null', async () => {
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ refs: ['dev'] }).run)).toMatchObject({
      devRef: 'dev',
      inDev: true,
    });
    expect(await commitStand(SHA, 'release', '/work', fakeGit({ refs: ['release', 'origin/dev'] }).run)).toMatchObject({
      devRef: 'release',
    });
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ refs: [] }).run)).toMatchObject({
      devRef: null,
      inDev: null,
    });
  });
  it('a --dev that does not exist is NOT replaced by origin/dev: unknown', async () => {
    expect(await commitStand(SHA, 'nirgends', '/work', fakeGit({ refs: ['origin/dev'] }).run)).toMatchObject({
      devRef: null,
      inDev: null,
    });
  });
  it('an error of merge-base (code 128) is unknown, not "no"', async () => {
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ ancestor: 128 }).run)).toMatchObject({
      inDev: null,
      devRef: null,
    });
  });
  it('detached head', async () => {
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ branch: 'HEAD' }).run)).toMatchObject({
      branch: 'detached',
    });
  });
  it('unknown commit, no repository, bad sha, bad --dev: an error each', async () => {
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ verify: 1 }).run)).toMatchObject({
      error: expect.stringContaining('no such commit'),
    });
    expect(await commitStand(SHA, undefined, '/work', fakeGit({ top: '' }).run)).toMatchObject({
      error: expect.stringContaining('git repository'),
    });
    for (const bad of ['abc', '-abc1234', 'xyz1234', `${SHA}0`, '--upload-pack=x'])
      expect(await commitStand(bad, undefined, '/work', fakeGit().run)).toHaveProperty('error');
    for (const bad of ['--output=x', '-x', 'a b', ''])
      expect(await commitStand(SHA, bad, '/work', fakeGit().run)).toMatchObject({
        error: expect.stringContaining('--dev'),
      });
  });
  it('only reading git commands, no fetch, no shell; the sha always goes in as a value after --verify', async () => {
    const g = fakeGit();
    await commitStand(SHA, undefined, '/work', g.run);
    for (const c of g.calls) expect(['rev-parse', 'merge-base', 'check-ref-format']).toContain(c[0]);
    expect(g.calls.flat()).not.toContain('fetch');
  });
  it('SHA_RE: 7 to 40 hex, no leading dash', () => {
    expect(SHA_RE.test('abc1234')).toBe(true);
    expect(SHA_RE.test('abc123')).toBe(false);
    expect(SHA_RE.test(`${'a'.repeat(41)}`)).toBe(false);
    expect(SHA_RE.test('-abc1234')).toBe(false);
  });
});

describe('abnahme --commit', () => {
  it('sends the commit with the request; no warning', async () => {
    const x = routed();
    const g = fakeGit();
    expect(await agentBoardAbnahme(x.d, { ...base, commit: SHA.slice(0, 7), git: g.run })).toBe(BOARD_EXIT.ok);
    expect(anfrageBody(x.calls).commit).toEqual({
      sha: SHA,
      branch: 'feat/x',
      repo: 'neon-game',
      devRef: 'origin/dev',
      inDev: true,
      geprueftAm: NOW.toISOString(),
    });
  });
  it('sha@repo: the repo name is the one given', async () => {
    const x = routed();
    await agentBoardAbnahme(x.d, { ...base, commit: `${SHA.slice(0, 7)}@spiel`, git: fakeGit().run });
    expect(anfrageBody(x.calls).commit.repo).toBe('spiel');
  });
  it('an unknown commit: refused, NOTHING is sent (no upload, no request)', async () => {
    const x = routed();
    expect(await agentBoardAbnahme(x.d, { ...base, commit: SHA.slice(0, 7), git: fakeGit({ verify: 1 }).run })).toBe(
      BOARD_EXIT.refused
    );
    expect(x.calls).toHaveLength(0);
    expect(x.err.join('\n')).toContain('no such commit');
  });
  it('--dev without --sha/--commit: refused (exit 2), nothing sent', async () => {
    const x = routed();
    expect(await agentBoardAbnahme(x.d, { ...base, ohneStand: 'Konzept', dev: 'origin/dev', git: fakeGit().run })).toBe(
      2
    );
    expect(await agentBoardAbnahme(x.d, { ...base, dev: 'origin/dev', git: fakeGit().run })).toBe(2);
    expect(x.calls).toHaveLength(0);
  });
  it('Pflicht-Stand: neither --sha/--commit nor --ohne-stand: exit 2, the hint names BOTH ways, nothing is sent or uploaded', async () => {
    const x = routed();
    expect(await agentBoardAbnahme(x.d, { ...base })).toBe(2);
    // N5: the CLI asks the switch `stand_pflicht` (exactly ONE read-only GET) before it refuses; no upload, no request, no second call.
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/board/stand-pflicht']);
    expect(x.err.join('\n')).toContain('--sha <stand>');
    expect(x.err.join('\n')).toContain('--ohne-stand "<Grund>"');
    expect(x.err.join('\n')).toContain('git rev-parse --short HEAD');
  });
  it('Pflicht-Stand with --json: the refusal is a JSON error and the exit is 2', async () => {
    const x = routed();
    x.d.json = true;
    expect(await agentBoardAbnahme(x.d, { ...base })).toBe(2);
    expect(JSON.parse(x.out.join('')).success).toBe(false);
  });
  it('--vorschau sends the checked commit with the preview', async () => {
    const x = routed();
    await agentBoardAbnahme(x.d, { ...base, vorschau: true, commit: SHA.slice(0, 7), git: fakeGit().run });
    expect(x.calls.find((c) => c.path.endsWith('/anfrage'))!.body).toMatchObject({
      vorschau: true,
      commit: { sha: SHA },
    });
  });
});

describe('the real git in a temporary repository (and the gate)', () => {
  const git = (cwd: string, ...a: string[]) =>
    execFileSync('git', a, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
    }).trim();
  it('in dev yes / no, detached, unknown, outside a repository', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-git-'));
    try {
      git(dir, 'init', '-q', '-b', 'dev');
      writeFileSync(join(dir, 'a'), '1');
      git(dir, 'add', 'a');
      git(dir, 'commit', '-q', '-m', 'eins');
      const inDev = git(dir, 'rev-parse', 'HEAD');
      git(dir, 'checkout', '-q', '-b', 'feat/neu');
      writeFileSync(join(dir, 'a'), '2');
      git(dir, 'commit', '-q', '-am', 'zwei');
      const neu = git(dir, 'rev-parse', 'HEAD');
      const a = await commitStand(inDev, undefined, dir, runGit, () => NOW);
      expect(a).toMatchObject({ sha: inDev, branch: 'feat/neu', devRef: 'dev', inDev: true });
      expect((a as { repo: string }).repo).toBe(dir.split('/').pop());
      expect(await commitStand(neu, undefined, dir)).toMatchObject({ inDev: false, devRef: 'dev' });
      expect(await commitStand(neu, 'nope', dir)).toMatchObject({ inDev: null, devRef: null });
      git(dir, 'checkout', '-q', '--detach');
      expect(await commitStand(neu, undefined, dir)).toMatchObject({ branch: 'detached' });
      expect(await commitStand('deadbeef', undefined, dir)).toMatchObject({
        error: expect.stringContaining('no such commit'),
      });
      expect(await refOk('dev', dir, runGit)).toBe(true);
      expect(await refOk('a..b', dir, runGit)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const leer = mkdtempSync(join(tmpdir(), 'board-nogit-'));
    try {
      expect(await commitStand(SHA, undefined, leer)).toHaveProperty('error');
    } finally {
      rmSync(leer, { recursive: true, force: true });
    }
  });
});
