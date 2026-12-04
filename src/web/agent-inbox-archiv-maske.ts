/**
 * @fileoverview The mask of the mailbox archive (downstream, Randalix fork; postfach-archiv-plan.md, review K2/K3): secrets in a message
 * text are replaced by `‹maskiert›` BEFORE a line is written, and the same function runs on the search output.
 *
 * Why not the existing maskers: `maskWebhookUrl` (webhook-notify.ts) and `maskToken` (discord-bridge.ts) take ONE known value, and
 * `redactGitCredentials` (git-clone.ts) has an unbounded `[^/@\s]*:[^/@\s]*@` that is quadratic on a long run of colons. This mask runs
 * on EVERY post (the hot path), so every pattern here is LINEAR: fixed prefixes and character classes with bounded repetition, no nested
 * quantifiers, no alternation inside a repeat. `test/agent-inbox-archiv-maske.test.ts` holds a 16 KiB text of near misses under a time limit.
 *
 * What is masked (one example each is in the test):
 *   1. `Authorization: …` lines (the whole value)          5. Slack tokens `xoxb-…` (a, b, p, r)
 *   2. `Bearer <token>`                                     6. Discord and Slack webhook URLs (the path is the secret)
 *   3. GitHub tokens `ghp_…`, `gho_…`, `ghu_…`, `ghs_…`, `ghr_…`, `github_pat_…`
 *   4. `sk-…` keys (also `sk-ant-…`)                       7. `token=` / `key=` / `secret=` (and api_key, access_token, auth, password)
 *                                                           in a URL query                                8. credentials in the authority of a URL (user, colon, secret, at-sign)
 * A text with none of them comes back unchanged. The count is stored with the line (`maskiert`).
 *
 * @module web/agent-inbox-archiv-maske
 */

export const MASKE = '‹maskiert›';

interface Muster {
  re: RegExp;
  /** `$1` keeps a label that is no secret. */
  ersatz: string;
}

// Every repetition is bounded; the longest secret we mask is far below the bounds.
const MUSTER: readonly Muster[] = [
  { re: /^([ \t]{0,20}Authorization[ \t]{0,5}:[ \t]{0,5})(?!‹)[^\r\n]{1,4096}/gim, ersatz: `$1${MASKE}` },
  { re: /\b(Bearer[ \t]{1,5})[A-Za-z0-9._~+/=-]{8,1024}/g, ersatz: `$1${MASKE}` },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,255}/g, ersatz: MASKE },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,255}/g, ersatz: MASKE },
  { re: /\bsk-[A-Za-z0-9_-]{16,512}/g, ersatz: MASKE },
  { re: /\bxox[abpr]-[A-Za-z0-9-]{10,512}/g, ersatz: MASKE },
  {
    re: /https?:\/\/(?:[A-Za-z0-9-]{1,30}\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]{5,25}\/[A-Za-z0-9._-]{16,512}/g,
    ersatz: MASKE,
  },
  { re: /https?:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]{10,512}/g, ersatz: MASKE },
  {
    re: /([?&](?:token|key|secret|api_key|apikey|access_token|auth|password)=)(?!‹)[^&\s"'<>]{1,1024}/gi,
    ersatz: `$1${MASKE}`,
  },
  { re: /\b([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@:]{1,64}:[^\s/@]{1,128}@/gi, ersatz: `$1${MASKE}@` },
];

/** `text` with every secret replaced, and how many were. Idempotent: the replacement itself matches nothing. */
export function archivMaske(text: string): { text: string; n: number } {
  let n = 0;
  let out = text;
  for (const m of MUSTER) {
    m.re.lastIndex = 0;
    out = out.replace(m.re, (...a) => {
      n++;
      // `$1` of the ersatz: the label group is the first capture when the pattern has one.
      const g1 = typeof a[1] === 'string' && a.length > 3 ? a[1] : '';
      return m.ersatz.replace('$1', () => g1);
    });
  }
  return { text: out, n };
}
