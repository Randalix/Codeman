/**
 * @fileoverview The mask of the mailbox archive (src/web/agent-inbox-archiv-maske.ts): one example per pattern, a text without a secret
 * stays as it is, the mask is idempotent, the count is right, and (review K2) it is LINEAR: a 16 KiB text of near misses for every pattern
 * is masked within a time limit (a quadratic pattern needs seconds for these inputs).
 */
import { describe, expect, it } from 'vitest';
import { MASKE, archivMaske } from '../src/web/agent-inbox-archiv-maske.js';

// Secret-shaped test values are put together at RUN TIME from parts: no line of this file holds a complete token or webhook URL (a push
// protection that scans the source must not see one), and the tests still feed the mask the complete shapes.
const Z = (...teile: string[]): string => teile.join('');
const GH = Z('gh', 'p_', 'A1b2C3d4E5'.repeat(4));
const SLACK_HOOK = Z('https://hooks.', 'slack.com/services/', 'T00000000/', 'B00000000/', 'X'.repeat(24));
const DISCORD_HOOK = Z(
  'https://discord.',
  'com/api/webhooks/',
  '123456789012345678',
  '/',
  'abcdEFGH_ijklMNOP-qrstUVWX0123'
);
const DISCORD_HOOK_PTB = Z(
  'https://ptb.discordapp.',
  'com/api/webhooks/',
  '123456789012',
  '/',
  'abcdEFGH_ijklMNOP-qrst'
);
const SLACK_XOXP = Z('xo', 'xp-', '123456789012', '-', 'abcdefghij');
const BEARER_WERT = Z('eyJhbGci', 'Oi.', 'abcdef', '.', 'ghijkl');
const URL_ZUGANG = Z('https://joe', ':', 'hunter2', '@github.com/x/y.git');
const SSH_ZUGANG = Z('ssh://deploy', ':', 'pa55w0rd', '@host:22/repo');
const BEISPIELE: [string, string, string][] = [
  ['Authorization line', Z('Authorization: Basic ', 'dXNlcjpw', 'YXNz'), `Authorization: ${MASKE}`],
  ['Authorization line, lower case, indented', '  authorization:   Token abc123abc123', `  authorization:   ${MASKE}`],
  ['Bearer token', `curl -H "x: Bearer ${BEARER_WERT}" url`, `curl -H "x: Bearer ${MASKE}" url`],
  ['GitHub ghp_', `token ${GH} ende`, `token ${MASKE} ende`],
  [
    'GitHub gho_/ghu_/ghs_/ghr_',
    `a gho_${'x'.repeat(30)} b ghu_${'y'.repeat(30)} c ghs_${'z'.repeat(30)} d ghr_${'w'.repeat(30)}`,
    `a ${MASKE} b ${MASKE} c ${MASKE} d ${MASKE}`,
  ],
  ['GitHub fine-grained', `github_pat_${'A'.repeat(40)}_${'b'.repeat(20)}`, MASKE],
  ['sk- key', `key sk-${'a1B2c3D4'.repeat(4)} z`, `key ${MASKE} z`],
  ['sk-ant- key', `sk-ant-api03-${'Zz9'.repeat(12)}`, MASKE],
  ['Slack token', `xoxb-${'1234567890-'.repeat(3)}abcdef`, MASKE],
  ['Slack token xoxp', SLACK_XOXP, MASKE],
  ['Discord webhook', DISCORD_HOOK, MASKE],
  ['Discord webhook, discordapp.com and a subdomain', DISCORD_HOOK_PTB, MASKE],
  ['Slack webhook', SLACK_HOOK, MASKE],
  [
    'token= in a query',
    'https://x.example/api?token=abc123def456&page=2',
    `https://x.example/api?token=${MASKE}&page=2`,
  ],
  [
    'key= / secret= / api_key= / apikey= / access_token= / auth= / password= in a query',
    'u?a=1&key=K1&secret=S2&api_key=A3&apikey=A4&access_token=T5&auth=U6&password=P7',
    `u?a=1&key=${MASKE}&secret=${MASKE}&api_key=${MASKE}&apikey=${MASKE}&access_token=${MASKE}&auth=${MASKE}&password=${MASKE}`,
  ],
  ['a query name in capitals', 'u?TOKEN=abc', `u?TOKEN=${MASKE}`],
  ['user:secret@ in a URL', `git clone ${URL_ZUGANG}`, `git clone https://${MASKE}@github.com/x/y.git`],
  ['ssh url with user:secret', SSH_ZUGANG, `ssh://${MASKE}@host:22/repo`],
];

describe('one example per pattern', () => {
  it.each(BEISPIELE)('%s', (_n, roh, soll) => {
    const r = archivMaske(roh);
    expect(r.text).toBe(soll);
    expect(r.n).toBeGreaterThanOrEqual(1);
  });
});

describe('what is not a secret stays', () => {
  it.each([
    'Der Build läuft, siehe https://github.com/Ark0N/Codeman/issues/12 und die Datei src/web/agent-inbox.ts:42.',
    'key without a query: the key to success, token of thanks, secret sauce',
    'a://b and http://example.com/x?page=2&sort=asc and user@example.com and 12:30@home',
    'Bearer is a word, Bearer x1 is too short',
    'sk-short and ghp_short and xoxb-1 and github_pat_x',
    'Authorization is needed but this line has no colon',
    'git clone https://github.com/x/y.git (no credentials)',
    '',
    'Zeile 1\nZeile 2 mit ‹maskiert› schon drin',
  ])('%j', (t) => {
    const r = archivMaske(t);
    expect(r.text).toBe(t);
    expect(r.n).toBe(0);
  });
});

describe('count and idempotence', () => {
  it('counts every secret and masking the result changes nothing', () => {
    const t = `a ${GH} b Bearer ${'abcdefgh'}12345 c u?token=zzz d https://u:p@h.example/`;
    const r = archivMaske(t);
    expect(r.n).toBe(4);
    expect(r.text).not.toContain('abcdefgh' + '12345');
    expect(r.text).not.toContain(GH);
    expect(r.text).not.toContain('zzz');
    expect(archivMaske(r.text)).toEqual({ text: r.text, n: 0 });
  });
  it('the same pattern twice in one text; a global regex keeps no state between calls', () => {
    for (let i = 0; i < 3; i++)
      expect(archivMaske(`sk-${'a'.repeat(20)} und sk-${'b'.repeat(20)}`)).toEqual({
        text: `${MASKE} und ${MASKE}`,
        n: 2,
      });
  });
  it('a secret at the very end and the very start of a text', () => {
    expect(archivMaske(`sk-${'a'.repeat(20)}`).text).toBe(MASKE);
    expect(archivMaske(`x ghp_${'a'.repeat(30)}`).text).toBe(`x ${MASKE}`);
  });
  it('a `$&` or `$1` inside the label text cannot change the replacement', () => {
    expect(archivMaske('?token=$&$1x').text).toBe(`?token=${MASKE}&$1x`); // the value ends at the `&`; nothing of it is read as a replacement pattern
  });
});

describe('K2 linear: 16 KiB of near misses stay under the limit', () => {
  const KIB16 = 16 * 1024;
  const wiederhole = (stueck: string) => stueck.repeat(Math.ceil(KIB16 / stueck.length)).slice(0, KIB16);
  const FAELLE: [string, string][] = [
    ['colons after a scheme', `a://${':'.repeat(KIB16)}`],
    ['many schemes without credentials', wiederhole('a://b:')],
    ['user: without an @', wiederhole('https://user:pass-and-no-at ')],
    ['Bearer + too short', wiederhole('Bearer abc ')],
    ['Bearer + a long token that never ends the class', `Bearer ${'a'.repeat(KIB16)}`],
    ['ghp_ one short of the length', wiederhole(`ghp_${'a'.repeat(19)} `)],
    ['github_pat_ near miss', wiederhole(`github_pat_${'a'.repeat(19)} `)],
    ['sk- near miss', wiederhole(`sk-${'a'.repeat(15)} `)],
    ['xox near miss', wiederhole('xoxb-123456789 ')],
    ['discord webhook prefix only', wiederhole('https://discord.com/api/webhooks/1234/abc ')],
    ['slack webhook prefix only', wiederhole('https://hooks.slack.com/services/T0 ')],
    ['query names without a value', wiederhole('?token= &key= &secret= ')],
    ['one query value that never ends', `?token=${'x'.repeat(KIB16)}`],
    ['Authorization many times', wiederhole('Authorization Authorization: ')],
    ['Authorization + spaces', `Authorization${' '.repeat(KIB16)}x`],
    ['Authorization: one huge line', `Authorization: ${'y'.repeat(KIB16)}`],
    ['a run of word characters (the \\b scans)', 'sk'.repeat(KIB16 / 2)],
    ['a run of dashes and underscores', `sk-${'-_'.repeat(KIB16 / 2)}`],
    ['nested-looking brackets', `${'['.repeat(KIB16 / 2)}${']'.repeat(KIB16 / 2)}`],
  ];
  it.each(FAELLE)('%s', (_n, text) => {
    expect(text.length).toBeGreaterThan(8000);
    const t0 = performance.now();
    archivMaske(text);
    const ms = performance.now() - t0;
    expect(ms, `${ms.toFixed(1)} ms`).toBeLessThan(250);
  });
  it('all of them together, 16 KiB, ten times: still fast (the hot path runs on every post)', () => {
    const alles = FAELLE.map(([, t]) => t.slice(0, 800))
      .join('\n')
      .slice(0, KIB16);
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) archivMaske(alles);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});
