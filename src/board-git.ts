/**
 * @fileoverview The agent's own git for `board abnahme --commit` (C2): which commit, on which branch, in which repo, and whether it
 * is already in dev. Runs in the agent's working folder (the CLI), never on the server; no fetch, no shell (argument arrays), the
 * sha and the ref are checked in form BEFORE they reach git (no leading dash, hex only). Every spawn goes through gitSpawnAllowed().
 *
 * @module board-git
 */

import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { gitSpawnAllowed } from './utils/git-availability.js';

export type GitRunner = (args: string[], cwd: string) => Promise<{ code: number; stdout: string }>;

const GIT_TIMEOUT_MS = 10_000;

/** The one place git is started here. A refused gate reads as "git is not installed" (code 127). */
export const runGit: GitRunner = (args, cwd) =>
  new Promise((resolve) => {
    if (!gitSpawnAllowed()) return resolve({ code: 127, stdout: '' });
    execFile('git', args, { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout) => {
      if (!err) return resolve({ code: 0, stdout: String(stdout) });
      const code = (err as { code?: unknown }).code;
      resolve({ code: typeof code === 'number' ? code : 1, stdout: '' });
    });
  });

/** `--commit sha[@repo]`: the sha part, hex 7 to 40, never a leading dash. */
export const SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface CommitStand {
  sha: string;
  branch: string;
  repo: string;
  devRef: string | null;
  inDev: boolean | null;
  geprueftAm: string;
}

/** A ref name git itself accepts (no option look-alike, one-level names such as `dev` allowed). */
export async function refOk(ref: string, cwd: string, run: GitRunner): Promise<boolean> {
  if (!ref || ref.startsWith('-') || /[\s\0]/.test(ref)) return false;
  return (await run(['check-ref-format', '--allow-onelevel', ref], cwd)).code === 0;
}

/**
 * Looks the commit up where the agent stands. `{ error }` names what is wrong (unknown commit, no repo, bad ref); `inDev` is null
 * when no dev ref exists. `dev` names the ref to judge against, else origin/dev, else dev.
 */
export async function commitStand(
  shaIn: string,
  dev: string | undefined,
  cwd: string,
  run: GitRunner = runGit,
  now: () => Date = () => new Date()
): Promise<CommitStand | { error: string }> {
  if (!SHA_RE.test(shaIn)) return { error: `--commit is not a sha (7 to 40 hex characters): ${shaIn}` };
  if (dev !== undefined && !(await refOk(dev, cwd, run))) return { error: `--dev is not a valid ref name: ${dev}` };
  const top = await run(['rev-parse', '--show-toplevel'], cwd);
  if (top.code === 127) return { error: 'git is not available here, so --commit cannot be checked' };
  if (top.code !== 0 || !top.stdout.trim())
    return { error: '--commit needs a git repository (run it in the repo of the work)' };
  const full = await run(['rev-parse', '--verify', '--quiet', `${shaIn.toLowerCase()}^{commit}`], cwd);
  const sha = full.stdout.trim().toLowerCase();
  if (full.code !== 0 || !/^[0-9a-f]{40}$/.test(sha))
    return { error: `--commit ${shaIn}: no such commit in this repository` };
  const b = await run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const branchRaw = b.stdout.trim();
  const branch = b.code !== 0 || !branchRaw || branchRaw === 'HEAD' ? 'detached' : branchRaw;
  let devRef: string | null = null;
  for (const cand of dev !== undefined ? [dev] : ['origin/dev', 'dev']) {
    if ((await run(['rev-parse', '--verify', '--quiet', `${cand}^{commit}`], cwd)).code === 0) {
      devRef = cand;
      break;
    }
  }
  let inDev: boolean | null = null;
  if (devRef) {
    const r = await run(['merge-base', '--is-ancestor', sha, devRef], cwd);
    inDev = r.code === 0 ? true : r.code === 1 ? false : null;
    if (inDev === null) devRef = null;
  }
  return { sha, branch, repo: basename(top.stdout.trim()), devRef, inDev, geprueftAm: now().toISOString() };
}
