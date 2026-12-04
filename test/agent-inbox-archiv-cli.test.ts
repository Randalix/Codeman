/**
 * @fileoverview `codeman agent archiv suche` (src/cli-agent.ts): the line `zeit von → an [id8] text` cut to 200 characters, `--json`, an unknown
 * option and a bad value exit 2, read only (the verb sends nothing but one GET), the options reach the route, a Board decision ("from user",
 * `from = null`) is found, and (review K3) a secret that would straddle the 200-character cut is already masked in what the CLI prints. The
 * second half drives the REAL route with the REAL archive, so the whole way from a post to the printed line is covered.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EXIT,
  agentArchivSuche,
  agentPost,
  archivSucheArgs,
  registerAgentCommands,
  type AgentDeps,
} from '../src/cli-agent.js';
import { registerInboxRoutes } from '../src/web/routes/inbox-routes.js';
import { INBOX_POST_BODY_LIMIT, MAX_MESSAGE_BYTES, agentInbox } from '../src/web/agent-inbox.js';
import { AgentInboxArchiv } from '../src/web/agent-inbox-archiv.js';
import { MASKE } from '../src/web/agent-inbox-archiv-maske.js';
import { createMockRouteContext, createMockSession } from './mocks/index.js';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';

type Call = { method: string; path: string; query?: Record<string, unknown> };

function deps(antwort: (c: Call) => { status: number; json: unknown }) {
  const calls: Call[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d = {
    ctx: { apiUrl: 'http://localhost:1', selfId: A },
    json: false,
    now: () => Date.now(),
    io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
    request: async (_c: unknown, o: Call) => {
      calls.push(o);
      const a = antwort(o);
      return { status: a.status, text: '', json: a.json as never };
    },
  } as unknown as AgentDeps;
  return { d, calls, out, err };
}
const ok =
  (zeilen: unknown[], kaputt = 0) =>
  () => ({ status: 200, json: { success: true, data: { zeilen, kaputt, dateien: 1 } } });
const row = (over: Record<string, unknown> = {}) => ({
  v: 1,
  id: 'abcdef12-0000-4000-8000-000000000001',
  von: B,
  an: A,
  zeit: '2026-12-04T10:00:00.000Z',
  text: 'Hallo',
  maskiert: 0,
  ...over,
});

describe('the words and the unknown options', () => {
  it('the text is the words joined; a word that starts with `-` is an unknown option; no text is refused', () => {
    expect(archivSucheArgs(['Build', 'grün'])).toEqual({ text: 'Build grün' });
    for (const w of [['--foo'], ['text', '--sort'], ['-x', 'text']])
      expect(archivSucheArgs(w)).toMatchObject({ error: expect.stringMatching(/unbekannte Option/) });
    expect(archivSucheArgs([])).toMatchObject({ error: expect.stringMatching(/Suchtext fehlt/) });
    expect(archivSucheArgs(['  '])).toMatchObject({ error: expect.stringMatching(/Suchtext fehlt/) });
  });
  it('registered as `agent archiv suche` with its options; an unknown option and a missing text exit 2 (through the real commander parse)', async () => {
    const program = new Command();
    registerAgentCommands(program);
    const agent = program.commands.find((c) => c.name() === 'agent')!;
    const archiv = agent.commands.find((c) => c.name() === 'archiv')!;
    expect(archiv.description()).toMatch(/read only/i);
    expect(archiv.description()).toMatch(/all messages you may see/i);
    const suche = archiv.commands.find((c) => c.name() === 'suche')!;
    expect(suche.options.map((o) => o.long).sort()).toEqual(['--an', '--json', '--n', '--seit', '--von']);
    expect(suche.description()).toMatch(/read only/i);
    expect(suche.description()).toMatch(/all messages you may see/i);
    // Nothing here can write: there is no verb under `archiv` but `suche`.
    expect(archiv.commands.map((c) => c.name())).toEqual(['suche']);
    // unknown option → exit code 2 (not commander's 1), before any request; inside a managed session (the guard variables are set)
    const prev = process.exitCode;
    const env = { MUX: process.env.CODEMAN_MUX, URL: process.env.CODEMAN_API_URL, ID: process.env.CODEMAN_SESSION_ID };
    const orig = console.error;
    const errs: string[] = [];
    console.error = (m: unknown) => errs.push(String(m));
    process.env.CODEMAN_MUX = '1';
    process.env.CODEMAN_API_URL = 'http://127.0.0.1:1';
    process.env.CODEMAN_SESSION_ID = A;
    try {
      for (const argv of [['x', '--bogus'], ['--bogus'], []]) {
        process.exitCode = undefined;
        await program.parseAsync(['node', 'codeman', 'agent', 'archiv', 'suche', ...argv]).catch(() => undefined);
        expect(process.exitCode, argv.join(' ')).toBe(2);
      }
    } finally {
      console.error = orig;
      process.exitCode = prev;
      for (const [k, v] of [
        ['CODEMAN_MUX', env.MUX],
        ['CODEMAN_API_URL', env.URL],
        ['CODEMAN_SESSION_ID', env.ID],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('agentArchivSuche with a fake transport', () => {
  it('one GET, nothing else; the options reach the route as query', async () => {
    const t = deps(ok([]));
    expect(
      await agentArchivSuche(t.d, { text: 'Build', von: 'bbbbbbbb', an: 'user', seit: '2026-12-01', n: '7' })
    ).toBe(EXIT.ok);
    expect(t.calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/agent-inbox/archiv',
        query: { suche: 'Build', von: 'bbbbbbbb', an: 'user', seit: '2026-12-01', n: 7 },
      },
    ]);
  });
  it('the line is `zeit von → an [id8] text`; the user is `user`; ids are cut to 8', async () => {
    const t = deps(ok([row(), row({ id: 'fedcba98-0000-4000-8000-000000000002', von: 'user', text: 'von Joe' })]));
    await agentArchivSuche(t.d, { text: 'x' });
    expect(t.out).toEqual([
      '2026-12-04T10:00:00.000Z bbbbbbbb → aaaaaaaa [abcdef12] Hallo',
      '2026-12-04T10:00:00.000Z user → aaaaaaaa [fedcba98] von Joe',
    ]);
  });
  it('the text is ONE line cut to 200 characters (control characters and line breaks out)', async () => {
    const t = deps(ok([row({ text: `Zeile 1\nZeile 2\t${'x'.repeat(400)}\u001b[31mrot` })]));
    await agentArchivSuche(t.d, { text: 'x' });
    const text = t.out[0].split('] ')[1];
    expect(text.length).toBe(200);
    expect(text.endsWith('…')).toBe(true);
    expect(t.out[0]).not.toContain('\n');
    expect(t.out[0]).not.toContain(String.fromCharCode(27));
    expect(text.startsWith('Zeile 1 Zeile 2 ')).toBe(true);
  });
  it('a refused post is marked in the line', async () => {
    const t = deps(ok([row({ abgelehnt: 'inbox-full-count', text: 'kam nie an' })]));
    await agentArchivSuche(t.d, { text: 'x' });
    expect(t.out[0]).toContain('‹abgelehnt: inbox-full-count› kam nie an');
  });
  it('no hits: "keine Treffer", exit 0; broken lines are named on stderr', async () => {
    const t = deps(ok([], 3));
    expect(await agentArchivSuche(t.d, { text: 'x' })).toBe(EXIT.ok);
    expect(t.out.join('\n')).toContain('keine Treffer');
    expect(t.err.join('\n')).toContain('3 unlesbare Zeile(n)');
  });
  it('--json prints the whole answer (full text, no cut)', async () => {
    const lang = 'y'.repeat(500);
    const t = deps(ok([row({ text: lang })]));
    t.d.json = true;
    await agentArchivSuche(t.d, { text: 'x' });
    const j = JSON.parse(t.out.join('\n'));
    expect(j.zeilen[0].text).toBe(lang);
    expect(j).toMatchObject({ kaputt: 0, dateien: 1 });
  });
  it('--n outside 1-500 or no number: exit 2 before any request', async () => {
    for (const n of ['0', '501', 'abc', '1.5', '-1', '']) {
      const t = deps(ok([]));
      expect(await agentArchivSuche(t.d, { text: 'x', n }), n).toBe(2);
      expect(t.calls).toEqual([]);
    }
  });
  it("a 400 from the server (a bad --von, --seit) is exit 2 with the server's words; another error is exit 1", async () => {
    const bad = deps(() => ({
      status: 400,
      json: {
        success: false,
        error: 'von: "user" or at least 8 characters of a session id',
        errorCode: 'INVALID_INPUT',
      },
    }));
    expect(await agentArchivSuche(bad.d, { text: 'x', von: 'abc' })).toBe(2);
    expect(bad.err.join('\n')).toContain('von:');
    const kaputt = deps(() => ({ status: 500, json: { success: false, error: 'kaputt' } }));
    expect(await agentArchivSuche(kaputt.d, { text: 'x' })).toBe(EXIT.error);
  });
});

describe('end to end: a real post, the real archive, the real route, the real verb', () => {
  let app: FastifyInstance;
  let archiv: AgentInboxArchiv;
  let datenDir: string;

  beforeEach(async () => {
    datenDir = mkdtempSync(join(tmpdir(), 'archiv-cli-'));
    process.env.CODEMAN_DATA_DIR = datenDir;
    agentInbox.resetForTests();
    archiv = new AgentInboxArchiv();
    agentInbox.onPost((e) => archiv.schreibe(e));
    app = Fastify({ logger: false });
    const ctx = createMockRouteContext({ sessionId: A });
    ctx.sessions.set(B, createMockSession(B) as never);
    registerInboxRoutes(app, ctx as never);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    agentInbox.resetForTests();
    delete process.env.CODEMAN_DATA_DIR;
    rmSync(datenDir, { recursive: true, force: true });
  });

  const lauf = async (o: Parameters<typeof agentArchivSuche>[1]) => {
    await archiv.flush();
    const out: string[] = [];
    const d = {
      ctx: { apiUrl: 'http://localhost:1', selfId: A },
      json: false,
      now: () => Date.now(),
      io: { out: (l: string) => out.push(l), err: () => undefined },
      request: async (_c: unknown, r: Call) => {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined) q.set(k, String(v));
        const res = await app.inject({ method: 'GET', url: `${r.path.replace('/api/v1/', '/api/')}?${q}` });
        return { status: res.statusCode, text: res.body, json: res.json() };
      },
    } as unknown as AgentDeps;
    const rc = await agentArchivSuche(d, o);
    return { rc, out };
  };

  it('a Board decision ("from user", no session) is found, with `user` as the sender', async () => {
    agentInbox.post(A, null, 'Entscheidung von Joe zu „Brücke oder Tunnel?“: Tunnel');
    agentInbox.post(A, B, 'etwas anderes');
    const { rc, out } = await lauf({ text: 'Brücke', von: 'user' });
    expect(rc).toBe(EXIT.ok);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/ user → aaaaaaaa \[[0-9a-f]{8}\] Entscheidung von Joe zu „Brücke oder Tunnel\?“: Tunnel$/);
  });
  it('an acknowledged message is still found', async () => {
    const m = agentInbox.post(A, B, 'bitte ackte mich') as { message: { id: string } };
    agentInbox.ack(A, [m.message.id]);
    expect(agentInbox.pendingCount(A)).toBe(0);
    const { out } = await lauf({ text: 'ackte' });
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('bbbbbbbb → aaaaaaaa');
  });
  it('K3 a secret across the 200-character cut: the printed line (cut at 200) has no part of it, only the mask', async () => {
    const geheim = ['gh', 'p_', 'Zz9Yy8Xx7W'.repeat(4)].join('');
    for (const vorlauf of [150, 190, 195, 199]) {
      agentInbox.post(A, B, `${'a'.repeat(vorlauf)} ${geheim} ${'b'.repeat(60)} ende${vorlauf}`);
    }
    const { out } = await lauf({ text: 'ende' });
    expect(out).toHaveLength(4);
    for (const l of out) {
      const text = l.split('] ')[1];
      expect(text.length).toBeLessThanOrEqual(200);
      expect(l).not.toMatch(/gh[p]_|Zz9Yy8|Xx7W/);
    }
    expect(out.some((l) => l.includes(MASKE))).toBe(true);
  });
  it('searching for the secret itself finds nothing (only the masked text exists)', async () => {
    agentInbox.post(A, B, 'Bearer abcdefgh' + '12345');
    expect((await lauf({ text: 'abcdefgh' + '12345' })).out).toEqual(
      ['keine Treffer'].map((x) => expect.stringContaining(x))
    );
    expect((await lauf({ text: 'Bearer' })).out[0]).toContain(`Bearer ${MASKE}`);
  });

  it("`agent post` of a body over the route's limit: the server answers 413 and the CLI says so understandably (exit 1, like another refusal), nothing archived", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const d = {
      ctx: { apiUrl: 'http://localhost:1', selfId: B },
      json: false,
      now: () => Date.now(),
      io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) },
      request: async (_c: unknown, r: Call & { body?: unknown }) => {
        const res = await app.inject({
          method: r.method as 'POST',
          url: r.path.replace('/api/v1/', '/api/'),
          payload: JSON.stringify({ ...(r.body as object), pad: 'p'.repeat(INBOX_POST_BODY_LIMIT) }),
          headers: { 'content-type': 'application/json' },
        });
        let json: unknown;
        try {
          json = res.json();
        } catch {
          json = undefined;
        }
        return { status: res.statusCode, text: res.body, json };
      },
    } as unknown as AgentDeps;
    const rc = await agentPost(d, { id: A, text: 'zu groß' });
    expect(rc).toBe(EXIT.error);
    const meldung = err.join('\n');
    expect(meldung).toContain('HTTP 413');
    expect(meldung).toMatch(/larger than the server accepts/);
    expect(meldung).toContain(`${MAX_MESSAGE_BYTES / 1024} KiB`);
    expect(meldung).toMatch(/post its path/);
    await archiv.flush();
    expect((await lauf({ text: 'zu groß' })).out.join('\n')).toContain('keine Treffer');
  });
  it('the 413 text is only for 413: another failure keeps its own words', async () => {
    const t = deps(() => ({ status: 409, json: { success: false, error: 'Inbox full', errorCode: 'CONFLICT' } }));
    expect(await agentPost(t.d, { id: B, text: 'x' })).toBe(EXIT.error);
    expect(t.err.join('\n')).toContain('CONFLICT: Inbox full (HTTP 409)');
  });
});
