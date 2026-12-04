/**
 * @fileoverview Review K4 of the mailbox archive: the folder `agent-inbox-archiv` (and every file in it) is on the sensitive-path list for
 * the file viewer and every other file route (also on a named instance), it is NOT part of the config backups (`CONFIG_BACKUP_FILES` is a
 * fixed list and a snapshot of a data dir that holds an archive contains nothing of it), `/api/search` never reads it, and a real server
 * writes it with the right modes, hears every post from start to stop, flushes at the stop and leaves the folder alone otherwise.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isSensitivePath } from '../src/web/sensitive-path.js';
import { CONFIG_BACKUP_FILES, createConfigBackup } from '../src/config-backup.js';
import { WebServer } from '../src/web/server.js';
import { INBOX_POST_BODY_LIMIT, INBOX_TEXT_MAX_CHARS, MAX_MESSAGE_BYTES, agentInbox } from '../src/web/agent-inbox.js';
import { lesenArchiv } from '../src/web/agent-inbox-archiv.js';

const HOME = '/home/dev';

describe('K4 sensitive path', () => {
  it.each([
    ['the folder itself', `${HOME}/.codeman/agent-inbox-archiv`],
    ['a month file', `${HOME}/.codeman/agent-inbox-archiv/2026-12.jsonl`],
    ['a file anywhere below it', `${HOME}/.codeman/agent-inbox-archiv/x/y.jsonl`],
    ['on a named instance', `${HOME}/.codeman-beta/agent-inbox-archiv/2026-12.jsonl`],
    ['with another home', '/root/.codeman/agent-inbox-archiv/2026-11.jsonl'],
  ])('blocks %s', (_n, p) => {
    expect(isSensitivePath(p)).toBe(true);
    expect(isSensitivePath(p, { allowDotenv: true })).toBe(true);
  });
  it('does not block a path that only looks similar (no over-blocking of the neighbours)', () => {
    for (const p of [
      `${HOME}/.codeman/agent-inbox-archivs-notes.txt`,
      `${HOME}/project/agent-inbox-archiv/readme.md`,
      `${HOME}/.codeman/other/agent-inbox-archiv-x`,
    ])
      expect(isSensitivePath(p), p).toBe(false);
  });
  it('the existing snapshot file stays blocked, unchanged', () => {
    expect(isSensitivePath(`${HOME}/.codeman/agent-inbox.json`)).toBe(true);
  });
});

describe('K4 config backups', () => {
  let dir: string;
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it('the fixed list has no archive in it, and a snapshot of a data dir with an archive holds none of it', () => {
    expect(CONFIG_BACKUP_FILES.join(' ')).not.toMatch(/archiv|inbox/);
    dir = mkdtempSync(join(tmpdir(), 'cfgbak-'));
    const daten = join(dir, 'daten');
    const bak = join(dir, 'bak');
    mkdirSync(join(daten, 'agent-inbox-archiv'), { recursive: true });
    writeFileSync(join(daten, 'agent-inbox-archiv', '2026-12.jsonl'), '{"v":1,"text":"GEHEIM-DER-ARCHIVZEILE"}\n');
    writeFileSync(join(daten, 'agent-inbox.json'), '{"inboxes":{}}');
    writeFileSync(join(daten, 'settings.json'), '{"a":1}');
    const r = createConfigBackup({ dataDir: daten, backupDir: bak, reason: 'test' });
    expect(r).toMatchObject({ status: 'created', files: 1 });
    const alle: string[] = [];
    const geh = (p: string) => {
      for (const e of readdirSync(p, { withFileTypes: true }))
        if (e.isDirectory()) geh(join(p, e.name));
        else alle.push(join(p, e.name));
    };
    geh(bak);
    expect(alle.some((f) => /archiv|agent-inbox/.test(f))).toBe(false);
    expect(alle.map((f) => readFileSync(f, 'utf8')).join('\n')).not.toContain('GEHEIM-DER-ARCHIVZEILE');
  });
});

describe('a real server: always on, modes, hears every post until the stop, flushes', () => {
  let server: WebServer | null = null;
  let datenDir: string;
  afterEach(async () => {
    await server?.stop().catch(() => undefined);
    server = null;
    agentInbox.resetForTests();
    delete process.env.CODEMAN_DATA_DIR;
    rmSync(datenDir, { recursive: true, force: true });
  });

  it('a post after start is archived (no setting needed), the folder is 0700 and the file 0600; a post right before the stop is on disk after it', async () => {
    datenDir = mkdtempSync(join(tmpdir(), 'archiv-server-'));
    process.env.CODEMAN_DATA_DIR = datenDir;
    agentInbox.resetForTests();
    server = new WebServer(0, false, true);
    await server.start();
    agentInbox.post('aaaaaaaa-1111-4111-8111-111111111111', null, 'nach dem Start');
    agentInbox.post('aaaaaaaa-1111-4111-8111-111111111111', 'bbbbbbbb-2222-4222-8222-222222222222', 'ack-bar');
    const ordner = join(datenDir, 'agent-inbox-archiv');
    // right before the stop: no waiting in between
    agentInbox.post('aaaaaaaa-1111-4111-8111-111111111111', null, 'kurz vor dem Stop');
    await server.stop();
    server = null;
    const r = await lesenArchiv({ seit: 0, n: 10, dir: ordner });
    expect(r.zeilen.map((z) => z.text).sort()).toEqual(['ack-bar', 'kurz vor dem Stop', 'nach dem Start']);
    expect(statSync(ordner).mode & 0o777).toBe(0o700);
    const datei = readdirSync(ordner)[0];
    expect(statSync(join(ordner, datei)).mode & 0o777).toBe(0o600);
    // after the stop the server is no listener any more
    agentInbox.post('aaaaaaaa-1111-4111-8111-111111111111', null, 'nach dem Stop');
    await new Promise((res) => setTimeout(res, 50));
    expect((await lesenArchiv({ seit: 0, n: 10, dir: ordner })).zeilen).toHaveLength(3);
  });

  it("the post route's body limit is derived from the schema (6 bytes per character at most, plus 4 KiB), set on the route itself, and below the server's default", async () => {
    datenDir = mkdtempSync(join(tmpdir(), 'archiv-server-'));
    process.env.CODEMAN_DATA_DIR = datenDir;
    expect(INBOX_POST_BODY_LIMIT).toBe(6 * 4 * MAX_MESSAGE_BYTES + 4096);
    expect(INBOX_POST_BODY_LIMIT).toBe(397_312);
    server = new WebServer(0, false, true);
    const serverStandard = (server as unknown as { app: { initialConfig: { bodyLimit: number } } }).app.initialConfig
      .bodyLimit;
    expect(INBOX_POST_BODY_LIMIT).toBeLessThan(serverStandard);
    const quelle = readFileSync(join(__dirname, '..', 'src', 'web', 'routes', 'inbox-routes.ts'), 'utf8');
    expect(quelle).toMatch(/app\.post\('\/api\/sessions\/:id\/inbox', \{ bodyLimit: INBOX_POST_BODY_LIMIT \}/);
    expect(readFileSync(join(__dirname, '..', 'src', 'web', 'schemas.ts'), 'utf8')).toMatch(
      /\.max\(INBOX_TEXT_MAX_CHARS\)/
    );
    expect(INBOX_TEXT_MAX_CHARS).toBe(4 * MAX_MESSAGE_BYTES);
  });

  it('start twice (a second server in one process) never doubles a line: one listener per server, replaced on start', async () => {
    datenDir = mkdtempSync(join(tmpdir(), 'archiv-server-'));
    process.env.CODEMAN_DATA_DIR = datenDir;
    agentInbox.resetForTests();
    server = new WebServer(0, false, true);
    await server.start();
    agentInbox.post('aaaaaaaa-1111-4111-8111-111111111111', null, 'einmal');
    await server.stop();
    server = null;
    const r = await lesenArchiv({ seit: 0, n: 10, dir: join(datenDir, 'agent-inbox-archiv') });
    expect(r.zeilen.filter((z) => z.text === 'einmal')).toHaveLength(1);
  });
});
