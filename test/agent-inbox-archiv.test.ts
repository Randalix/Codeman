/**
 * @fileoverview The mailbox archive (src/web/agent-inbox-archiv.ts + the `onPost` hook of agent-inbox.ts): the hook hears every accepted and
 * every refused post and nothing else; the writer appends (old bytes never change), one file per month, 0700/0600, in post order for a burst,
 * survives a write failure (the post succeeds), refuses symlinks, flushes; ack, clear, expiry, drop and a restart leave the archive alone;
 * the reader filters, skips broken lines, stops at n, applies the owner filter (W1) and never shows an unmasked secret (K3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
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
import {
  AgentInbox,
  INBOX_POST_BODY_LIMIT,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGES_PER_INBOX,
  type PostEvent,
} from '../src/web/agent-inbox.js';
import {
  ARCHIV_WARN_BYTES,
  AgentInboxArchiv,
  MAX_ARCHIV_ZEILE,
  lesenArchiv,
  monatVon,
  type ArchivZeile,
} from '../src/web/agent-inbox-archiv.js';
import { MASKE } from '../src/web/agent-inbox-archiv-maske.js';

const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
const C = 'cccccccc-3333-4333-8333-333333333333';
const T0 = Date.parse('2026-12-04T10:00:00.000Z');

describe('the onPost hook of the mailbox', () => {
  let inbox: AgentInbox;
  let now: number;
  let heard: PostEvent[];
  beforeEach(() => {
    now = T0;
    inbox = new AgentInbox(() => now);
    heard = [];
    inbox.onPost((e) => heard.push(e));
  });

  it('hears an accepted post with id, receiver, sender, text, time, quiet, size', () => {
    const r = inbox.post(A, B, 'Hallo', { quiet: false });
    expect(r.ok).toBe(true);
    expect(heard).toEqual([
      {
        id: (r as { message: { id: string } }).message.id,
        to: A,
        from: B,
        text: 'Hallo',
        createdAt: T0,
        quiet: false,
        bytes: 5,
      },
    ]);
  });
  it('a post of the user (no session) has `from: null`; a quiet status line says so', () => {
    inbox.post(A, null, 'von Joe');
    inbox.post(A, B, 'Status', { quiet: true, replaceQuiet: true });
    expect(heard.map((e) => [e.from, e.quiet])).toEqual([
      [null, false],
      [B, true],
    ]);
  });
  it('a post REFUSED for a full inbox (count and bytes) is heard, marked `rejected`, with a fresh id', () => {
    for (let i = 0; i < MAX_MESSAGES_PER_INBOX; i++) inbox.post(A, B, `m${i}`);
    heard.length = 0;
    expect(inbox.post(A, B, 'zu viel').ok).toBe(false);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ to: A, from: B, text: 'zu viel', rejected: 'inbox-full-count' });
    expect(heard[0].id).toMatch(/^[0-9a-f-]{36}$/);
    const inbox2 = new AgentInbox(() => now);
    const h2: PostEvent[] = [];
    inbox2.onPost((e) => h2.push(e));
    const gross = 'x'.repeat(MAX_MESSAGE_BYTES);
    for (let i = 0; i < 32; i++) expect(inbox2.post(A, B, gross).ok).toBe(true);
    h2.length = 0;
    expect(inbox2.post(A, B, 'noch eine').ok).toBe(false);
    expect(h2[0].rejected).toBe('inbox-full-bytes');
  });
  it('a too-large post is heard (rejected), an empty one is not', () => {
    expect(inbox.post(A, B, 'y'.repeat(MAX_MESSAGE_BYTES + 1)).ok).toBe(false);
    expect(heard[0]).toMatchObject({ rejected: 'message-too-large', bytes: MAX_MESSAGE_BYTES + 1 });
    heard.length = 0;
    expect(inbox.post(A, B, '').ok).toBe(false);
    expect(heard).toEqual([]);
  });
  it('NEVER heard for ack, ack-all, clear, expiry, drop, prune or restore', () => {
    const m = inbox.post(A, B, 'eins') as { message: { id: string } };
    inbox.post(A, B, 'zwei');
    heard.length = 0;
    inbox.read(A, { receiver: true });
    inbox.ack(A, [m.message.id]);
    inbox.ackSeen(A);
    inbox.clear(A);
    inbox.post(C, B, 'drei');
    heard.length = 0;
    inbox.drop(C);
    inbox.pruneExcept([]);
    inbox.restore(inbox.snapshot());
    now += 13 * 3_600_000; // past the TTL
    inbox.pendingCount(A);
    inbox.summary();
    expect(heard).toEqual([]);
  });
  it('a withdrawn quiet line is no post; the new status line is one', () => {
    inbox.post(A, B, 'Status 1', { quiet: true, replaceQuiet: true });
    heard.length = 0;
    inbox.withdrawQuiet(A, B);
    expect(heard).toEqual([]);
  });
  it('a listener that throws never breaks a post, and the others still hear it', () => {
    const spaeter: string[] = [];
    inbox.onPost(() => {
      throw new Error('kaputt');
    });
    inbox.onPost((e) => spaeter.push(e.text));
    const r = inbox.post(A, B, 'bleibt');
    expect(r.ok).toBe(true);
    expect(inbox.read(A, { receiver: false }).messages.map((m) => m.text)).toEqual(['bleibt']);
    expect(spaeter).toEqual(['bleibt']);
  });
  it('unsubscribe stops it; resetForTests drops every listener', () => {
    const aus = inbox.onPost(() => heard.push({} as PostEvent));
    aus();
    inbox.post(A, B, 'x');
    expect(heard).toHaveLength(1);
    inbox.resetForTests();
    inbox.post(A, B, 'y');
    expect(heard).toHaveLength(1);
  });
  it('without a listener nothing is built (no cost for a mailbox that nobody archives)', () => {
    const leer = new AgentInbox(() => now);
    expect(leer.post(A, B, 'x').ok).toBe(true);
  });
});

describe('the archive writer', () => {
  let dir: string;
  let inbox: AgentInbox;
  let archiv: AgentInboxArchiv;
  let warnungen: string[];
  const ordner = () => join(dir, 'agent-inbox-archiv');
  const monat = (m: string) => join(ordner(), `${m}.jsonl`);
  const zeilen = (m: string): ArchivZeile[] =>
    readFileSync(monat(m), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  const neu = (opts: ConstructorParameters<typeof AgentInboxArchiv>[0] = {}) =>
    new AgentInboxArchiv({ dir: ordner, warn: (m) => warnungen.push(m), ...opts });
  let now: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'archiv-'));
    now = T0;
    warnungen = [];
    inbox = new AgentInbox(() => now);
    archiv = neu();
    inbox.onPost((e) => archiv.schreibe(e));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a post becomes one line: id, von, an, zeit (ISO UTC), masked text; the user is `user`', async () => {
    const r = inbox.post(A, B, 'Hallo') as { message: { id: string } };
    inbox.post(A, null, 'von Joe', { quiet: true });
    await archiv.flush();
    expect(zeilen('2026-12')).toEqual([
      { v: 1, id: r.message.id, von: B, an: A, zeit: '2026-12-04T10:00:00.000Z', text: 'Hallo', maskiert: 0 },
      {
        v: 1,
        id: expect.any(String),
        von: 'user',
        an: A,
        zeit: '2026-12-04T10:00:00.000Z',
        text: 'von Joe',
        maskiert: 0,
        quiet: true,
      },
    ]);
  });

  it('APPEND ONLY: the file only grows; the bytes already there never change', async () => {
    inbox.post(A, B, 'eins');
    await archiv.flush();
    const vorher = readFileSync(monat('2026-12'));
    inbox.post(A, B, 'zwei');
    inbox.post(A, B, 'drei');
    await archiv.flush();
    const nachher = readFileSync(monat('2026-12'));
    expect(nachher.length).toBeGreaterThan(vorher.length);
    expect(nachher.subarray(0, vorher.length).equals(vorher)).toBe(true);
    expect(zeilen('2026-12').map((z) => z.text)).toEqual(['eins', 'zwei', 'drei']);
  });

  it("one file per month, by the message's own time (UTC); the change of the month starts a new file and leaves the old one alone", async () => {
    now = Date.parse('2026-11-30T23:59:59.999Z');
    inbox.post(A, B, 'letzter');
    now = Date.parse('2026-12-01T00:00:00.000Z');
    inbox.post(A, B, 'erster');
    await archiv.flush();
    expect(readdirSync(ordner()).sort()).toEqual(['2026-11.jsonl', '2026-12.jsonl']);
    expect(zeilen('2026-11').map((z) => z.text)).toEqual(['letzter']);
    expect(zeilen('2026-12').map((z) => z.text)).toEqual(['erster']);
    expect(monatVon(Date.parse('2027-01-31T23:59:59Z'))).toBe('2027-01');
  });

  it('modes: the folder 0700, the files 0600', async () => {
    inbox.post(A, B, 'x');
    await archiv.flush();
    expect(statSync(ordner()).mode & 0o777).toBe(0o700);
    expect(statSync(monat('2026-12')).mode & 0o777).toBe(0o600);
  });
  it('an existing folder that is too open is tightened to 0700; the file keeps being 0600', async () => {
    mkdirSync(ordner(), { mode: 0o755 });
    chmodSync(ordner(), 0o755);
    inbox.post(A, B, 'x');
    await archiv.flush();
    expect(statSync(ordner()).mode & 0o777).toBe(0o700);
  });

  it('K1 a burst of 200 posts: all there, in post order, nothing lost (no collecting by time)', async () => {
    for (let i = 0; i < 200; i++)
      archiv.schreibe({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        to: A,
        from: B,
        text: `m${i}`,
        createdAt: T0 + i,
        quiet: false,
        bytes: 2,
      });
    await archiv.flush();
    const z = zeilen('2026-12');
    expect(z).toHaveLength(200);
    expect(z.map((x) => x.text)).toEqual(Array.from({ length: 200 }, (_, i) => `m${i}`));
    expect(archiv.geschrieben).toBe(200);
    expect(archiv.offen).toBe(0);
  });
  it('K1 the line is built at once, not later: a post followed by a change of the text object is archived as posted', async () => {
    let text = 'vorher';
    inbox.post(A, B, text);
    text = 'nachher';
    await archiv.flush();
    expect(zeilen('2026-12')[0].text).toBe('vorher');
    void text;
  });
  it('K1 flush waits for the chain, and gives up after its time limit when the disk hangs (a stop must not hang)', async () => {
    inbox.post(A, B, 'x');
    expect(await archiv.flush(2000)).toBe(true);
    // a chain that never ends: the limit answers false
    const haengt = neu();
    (haengt as unknown as { kette: Promise<void> }).kette = new Promise<void>(() => undefined);
    const t0 = Date.now();
    expect(await haengt.flush(80)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
  it('the line is in the chain the moment the post returns (the window of a crash is the append in flight only)', () => {
    inbox.post(A, B, 'x');
    expect(archiv.offen + archiv.geschrieben).toBe(1);
  });

  it('a write that FAILS is counted and logged; the post itself succeeded and the mailbox is intact', async () => {
    mkdirSync(join(dir, 'blockiert'));
    writeFileSync(join(dir, 'datei'), 'ich bin eine Datei, kein Ordner');
    const kaputt = neu({ dir: () => join(dir, 'datei', 'archiv') });
    const inbox2 = new AgentInbox(() => now);
    inbox2.onPost((e) => kaputt.schreibe(e));
    const r = inbox2.post(A, B, 'kommt an');
    expect(r.ok).toBe(true);
    await kaputt.flush();
    expect(kaputt.fehler).toBe(1);
    expect(kaputt.geschrieben).toBe(0);
    expect(warnungen.join('\n')).toMatch(/could not write 2026-12\.jsonl/);
    expect(inbox2.read(A, { receiver: false }).messages.map((m) => m.text)).toEqual(['kommt an']);
    // and the chain goes on: a later post with a working folder is written
    const spaeter = neu();
    spaeter.schreibe({
      id: '00000000-0000-4000-8000-000000000001',
      to: A,
      from: B,
      text: 'ok',
      createdAt: T0,
      quiet: false,
      bytes: 2,
    });
    await spaeter.flush();
    expect(spaeter.geschrieben).toBe(1);
  });
  it('one failed write does not stop the lines behind it', async () => {
    inbox.post(A, B, 'eins');
    await archiv.flush();
    rmSync(ordner(), { recursive: true });
    writeFileSync(ordner(), 'jetzt eine Datei');
    inbox.post(A, B, 'zwei');
    await archiv.flush();
    expect(archiv.fehler).toBe(1);
    rmSync(ordner());
    inbox.post(A, B, 'drei');
    await archiv.flush();
    expect(zeilen('2026-12').map((z) => z.text)).toEqual(['drei']);
  });

  it('K4 a folder that is a SYMLINK is not written through: nothing lands outside, a warning says so', async () => {
    const aussen = mkdtempSync(join(tmpdir(), 'archiv-aussen-'));
    try {
      symlinkSync(aussen, ordner());
      inbox.post(A, B, 'nicht nach draußen');
      await archiv.flush();
      expect(readdirSync(aussen)).toEqual([]);
      expect(archiv.fehler).toBe(1);
      expect(warnungen.join('\n')).toMatch(/symlink or no folder/);
    } finally {
      rmSync(aussen, { recursive: true, force: true });
    }
  });
  it('K4 a month FILE that is a symlink is not written through either (also to a file that exists)', async () => {
    const aussen = mkdtempSync(join(tmpdir(), 'archiv-aussen-'));
    try {
      mkdirSync(ordner(), { mode: 0o700 });
      writeFileSync(join(aussen, 'ziel.jsonl'), 'fremd\n');
      symlinkSync(join(aussen, 'ziel.jsonl'), monat('2026-12'));
      inbox.post(A, B, 'nicht in die fremde Datei');
      await archiv.flush();
      expect(readFileSync(join(aussen, 'ziel.jsonl'), 'utf8')).toBe('fremd\n');
      expect(archiv.fehler).toBe(1);
      expect(warnungen.join('\n')).toMatch(/symlink or no file/);
    } finally {
      rmSync(aussen, { recursive: true, force: true });
    }
  });
  it('K4 a month "file" that is a directory is refused', async () => {
    mkdirSync(monat('2026-12'), { recursive: true });
    inbox.post(A, B, 'x');
    await archiv.flush();
    expect(archiv.fehler).toBe(1);
  });

  it('ack, ack-all, clear, expiry, drop, a restart and a restore leave the archive exactly as it was', async () => {
    const m = inbox.post(A, B, 'bleibt für immer') as { message: { id: string } };
    inbox.post(A, B, 'auch');
    await archiv.flush();
    const vorher = readFileSync(monat('2026-12'));
    inbox.read(A, { receiver: true });
    inbox.ack(A, [m.message.id]);
    inbox.ackSeen(A);
    inbox.clear(A);
    inbox.drop(A);
    inbox.pruneExcept([]);
    now += 30 * 24 * 3_600_000;
    inbox.summary();
    inbox.restore({ version: 1, inboxes: {} });
    // a "restart": a new writer on the same folder appends after what is there
    const nach = neu();
    nach.schreibe({
      id: '00000000-0000-4000-8000-0000000000aa',
      to: A,
      from: B,
      text: 'nach dem Neustart',
      createdAt: T0 + 1000,
      quiet: false,
      bytes: 3,
    });
    await nach.flush();
    await archiv.flush();
    const jetzt = readFileSync(monat('2026-12'));
    expect(jetzt.subarray(0, vorher.length).equals(vorher)).toBe(true);
    expect(zeilen('2026-12').map((z) => z.text)).toEqual(['bleibt für immer', 'auch', 'nach dem Neustart']);
  });

  it('a REFUSED post is archived whole and marked: a full inbox, and a too-large message with its COMPLETE (masked) text, found by the search', async () => {
    for (let i = 0; i < MAX_MESSAGES_PER_INBOX; i++) inbox.post(A, B, `m${i}`);
    inbox.post(A, B, 'kam nie an');
    const gross40 = `ANFANG ${'z'.repeat(40 * 1024)} ENDE-UNIKAT-4711`;
    inbox.post(C, B, gross40);
    await archiv.flush();
    const z = zeilen('2026-12');
    const voll = z.find((x) => x.text === 'kam nie an')!;
    expect(voll).toMatchObject({ abgelehnt: 'inbox-full-count', an: A, bytes: 10 });
    const gross = z.find((x) => x.an === C)!;
    expect(gross.abgelehnt).toBe('message-too-large');
    expect(gross.text).toBe(gross40); // nothing cut
    expect(gross.bytes).toBe(Buffer.byteLength(gross40, 'utf8'));
    // the reader takes the long line and the search finds the END of it
    const r = await lesenArchiv({ seit: 0, n: 5, dir: ordner(), suche: 'ende-unikat-4711' });
    expect(r.kaputt).toBe(0);
    expect(r.zeilen).toHaveLength(1);
    expect(r.zeilen[0]).toMatchObject({ abgelehnt: 'message-too-large', an: C, text: gross40 });
  });
  it('a refused too-large message is masked like every other (whole text, secrets gone)', async () => {
    const geheim = ['gh', 'p_', 'Mm1Nn2Oo3P'.repeat(4)].join('');
    inbox.post(C, B, `${'a'.repeat(20_000)} ${geheim} ${'b'.repeat(20_000)}`);
    await archiv.flush();
    const roh = readFileSync(monat('2026-12'), 'utf8');
    expect(roh).not.toContain('Mm1Nn2Oo3P');
    expect(zeilen('2026-12')[0]).toMatchObject({ abgelehnt: 'message-too-large', maskiert: 1 });
    expect(zeilen('2026-12')[0].text.length).toBeGreaterThan(40_000);
  });

  it('every line stays below the 16 KiB post limit plus its frame (one line per message, no line break inside)', async () => {
    inbox.post(A, B, `Zeile 1\nZeile 2\n${'ä'.repeat(8000)}`);
    await archiv.flush();
    const roh = readFileSync(monat('2026-12'), 'utf8');
    expect(roh.split('\n').filter(Boolean)).toHaveLength(1);
    expect(zeilen('2026-12')[0].text).toContain('Zeile 2');
  });

  it('the secrets are masked BEFORE the line is written; the count is stored', async () => {
    inbox.post(A, B, 'Bearer abcdefgh' + '12345 und https://x.example/?token=geheim123');
    await archiv.flush();
    const roh = readFileSync(monat('2026-12'), 'utf8');
    expect(roh).not.toContain('abcdefgh' + '12345');
    expect(roh).not.toContain('geheim123');
    expect(zeilen('2026-12')[0]).toMatchObject({
      maskiert: 2,
      text: `Bearer ${MASKE} und https://x.example/?token=${MASKE}`,
    });
  });

  it('W1 the owners of receiver and sender at post time are stamped (multi-user), and stay after the session is gone', async () => {
    const owner: Record<string, string> = { [A]: 'alice', [B]: 'bob' };
    const a2 = neu({ ownerOf: (id) => owner[id] });
    const i2 = new AgentInbox(() => now);
    i2.onPost((e) => a2.schreibe(e));
    i2.post(A, B, 'x');
    i2.post(A, null, 'von Joe');
    delete owner[A];
    delete owner[B];
    await a2.flush();
    const z = zeilen('2026-12');
    expect(z[0]).toMatchObject({ anOwner: 'alice', vonOwner: 'bob' });
    expect(z[1].anOwner).toBe('alice');
    expect('vonOwner' in z[1]).toBe(false);
  });
  it('single-user mode (no owner lookup answers): no owner fields at all', async () => {
    inbox.post(A, B, 'x');
    await archiv.flush();
    const z = zeilen('2026-12')[0];
    expect('anOwner' in z || 'vonOwner' in z).toBe(false);
  });

  it('a month file over the threshold gets ONE log warning per file and process; nothing is deleted, cut or stopped; the next month warns on its own', async () => {
    const w: string[] = [];
    const a = neu({ warnBytes: 500, warn: (m) => w.push(m) });
    const i2 = new AgentInbox(() => now);
    i2.onPost((e) => a.schreibe(e));
    for (let i = 0; i < 12; i++) i2.post(A, B, `Nachricht ${i} ${'x'.repeat(60)}`);
    await a.flush();
    const grosse = w.filter((m) => /2026-12\.jsonl is [\d.]+ MiB/.test(m));
    expect(grosse).toHaveLength(1);
    expect(grosse[0]).toMatch(/nothing is deleted or cut, writing goes on/);
    expect(zeilen('2026-12')).toHaveLength(12);
    now = Date.parse('2027-01-02T00:00:00.000Z');
    for (let i = 0; i < 12; i++) i2.post(A, B, `Januar ${i} ${'y'.repeat(60)}`);
    await a.flush();
    expect(w.filter((m) => /2027-01\.jsonl is/.test(m))).toHaveLength(1);
    expect(w.filter((m) => /2026-12\.jsonl is/.test(m))).toHaveLength(1);
    expect(zeilen('2027-01')).toHaveLength(12);
    expect(a.fehler).toBe(0);
  });
  it('under the threshold there is no warning; the default threshold is 200 MiB', async () => {
    const w: string[] = [];
    const a = neu({ warn: (m) => w.push(m) });
    const i2 = new AgentInbox(() => now);
    i2.onPost((e) => a.schreibe(e));
    for (let i = 0; i < 20; i++) i2.post(A, B, `ok ${i}`);
    await a.flush();
    expect(w).toEqual([]);
    expect(ARCHIV_WARN_BYTES).toBe(200 * 1024 * 1024);
  });

  it("the opt-in snapshot's open messages go in ONCE at boot, by id (no doubles), also after a second boot", async () => {
    const offen: PostEvent[] = [
      {
        id: '00000000-0000-4000-8000-000000000001',
        to: A,
        from: B,
        text: 'offen 1',
        createdAt: T0,
        quiet: false,
        bytes: 7,
      },
      {
        id: '00000000-0000-4000-8000-000000000002',
        to: A,
        from: null,
        text: 'offen 2',
        createdAt: T0 + 1,
        quiet: true,
        bytes: 7,
      },
    ];
    expect(await archiv.uebernehme(offen)).toBe(2);
    await archiv.flush();
    expect(await archiv.uebernehme(offen)).toBe(0);
    const zweiter = neu();
    expect(await zweiter.uebernehme(offen)).toBe(0);
    expect(zeilen('2026-12').map((z) => z.text)).toEqual(['offen 1', 'offen 2']);
    expect(await archiv.uebernehme([])).toBe(0);
  });
  it('a message that was already archived by its post is not taken over again', async () => {
    const r = inbox.post(A, B, 'schon da') as { message: { id: string } };
    await archiv.flush();
    expect(
      await archiv.uebernehme([
        { id: r.message.id, to: A, from: B, text: 'schon da', createdAt: T0, quiet: false, bytes: 8 },
      ])
    ).toBe(0);
    expect(zeilen('2026-12')).toHaveLength(1);
  });
});

describe('the archive reader', () => {
  let dir: string;
  const ordner = () => join(dir, 'agent-inbox-archiv');
  const zeile = (over: Partial<ArchivZeile> & { id: string }): string =>
    `${JSON.stringify({ v: 1, von: B, an: A, zeit: '2026-12-04T10:00:00.000Z', text: 'text', maskiert: 0, ...over })}\n`;
  const lege = (monat: string, inhalt: string) => {
    mkdirSync(ordner(), { recursive: true, mode: 0o700 });
    appendFileSync(join(ordner(), `${monat}.jsonl`), inhalt);
  };
  const frage = (f: Partial<Parameters<typeof lesenArchiv>[0]> = {}) =>
    lesenArchiv({ seit: Date.parse('2026-01-01T00:00:00Z'), n: 50, dir: ordner(), ...f });
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'archiv-lesen-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('no folder: an empty answer, never an error', async () => {
    expect(await frage()).toEqual({ zeilen: [], kaputt: 0, dateien: 0 });
  });
  it('newest first across months; the same time by id; the owners never leave', async () => {
    lege('2026-11', zeile({ id: id(1), zeit: '2026-11-20T10:00:00.000Z', text: 'alt', anOwner: 'alice' }));
    lege(
      '2026-12',
      zeile({ id: id(2), zeit: '2026-12-04T10:00:00.000Z', text: 'mittel' }) +
        zeile({ id: id(3), zeit: '2026-12-04T10:00:00.000Z', text: 'gleich' }) +
        zeile({ id: id(4), zeit: '2026-12-05T10:00:00.000Z', text: 'neu', vonOwner: 'bob' })
    );
    const r = await frage();
    expect(r.zeilen.map((z) => z.text)).toEqual(['neu', 'gleich', 'mittel', 'alt']);
    expect(JSON.stringify(r)).not.toMatch(/alice|bob|anOwner|vonOwner/);
    expect(r.dateien).toBe(2);
  });
  it('suche: case-insensitive part of the text', async () => {
    lege('2026-12', zeile({ id: id(1), text: 'Der Build ist GRÜN' }) + zeile({ id: id(2), text: 'rot' }));
    expect((await frage({ suche: 'grün' })).zeilen.map((z) => z.id)).toEqual([id(1)]);
    expect((await frage({ suche: 'nichts' })).zeilen).toEqual([]);
  });
  it('von / an: `user` exactly, or a prefix of the id (case-insensitive)', async () => {
    lege(
      '2026-12',
      zeile({ id: id(1), von: 'user', an: A }) +
        zeile({ id: id(2), von: B, an: A }) +
        zeile({ id: id(3), von: B, an: C })
    );
    expect((await frage({ von: 'user' })).zeilen.map((z) => z.id)).toEqual([id(1)]);
    expect((await frage({ von: 'bbbbbbbb' })).zeilen.map((z) => z.id).sort()).toEqual([id(2), id(3)]);
    expect((await frage({ von: 'BBBBBBBB-2222' })).zeilen).toHaveLength(2);
    expect((await frage({ an: 'cccccccc' })).zeilen.map((z) => z.id)).toEqual([id(3)]);
    expect((await frage({ an: 'user' })).zeilen).toEqual([]);
    expect((await frage({ von: 'bbbbbbbb', an: 'aaaaaaaa' })).zeilen.map((z) => z.id).sort()).toEqual([id(2)]);
  });
  it('seit: nothing older, also inside a month file; months before are not even opened', async () => {
    lege('2026-10', zeile({ id: id(1), zeit: '2026-10-31T23:00:00.000Z' }));
    lege(
      '2026-12',
      zeile({ id: id(2), zeit: '2026-12-01T10:00:00.000Z' }) + zeile({ id: id(3), zeit: '2026-12-04T10:00:00.000Z' })
    );
    const r = await frage({ seit: Date.parse('2026-12-02T00:00:00Z') });
    expect(r.zeilen.map((z) => z.id)).toEqual([id(3)]);
    expect(r.dateien).toBe(1);
  });
  it('n: the newest n only; stops reading older months once it has them', async () => {
    let z = '';
    for (let i = 0; i < 30; i++)
      z += zeile({ id: id(100 + i), zeit: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z` });
    lege('2026-12', z);
    lege('2026-11', zeile({ id: id(1), zeit: '2026-11-01T00:00:00.000Z' }));
    const r = await frage({ n: 5 });
    expect(r.zeilen).toHaveLength(5);
    expect(r.dateien).toBe(1); // November was not opened: December already holds five
    const zeiten = r.zeilen.map((x) => Date.parse(x.zeit));
    expect([...zeiten].sort((a, b) => b - a)).toEqual(zeiten);
  });
  it('a BROKEN line is skipped and counted: bad JSON, the wrong shape, a bad time, a line that is far too long', async () => {
    lege(
      '2026-12',
      zeile({ id: id(1), text: 'gut 1' }) +
        'das ist kein json\n' +
        '{"v":2,"id":"x"}\n' +
        `${JSON.stringify({ v: 1, id: id(9), von: B, an: A, zeit: 'gestern', text: 't' })}\n` +
        `${JSON.stringify({ v: 1, id: id(8), von: B, an: A, zeit: '2026-12-04T10:00:00.000Z', text: 'y'.repeat(MAX_ARCHIV_ZEILE + 10) })}\n` +
        zeile({ id: id(2), text: 'gut 2' }) +
        '{"abgebrochen": '
    );
    const r = await frage();
    expect(r.zeilen.map((x) => x.text).sort()).toEqual(['gut 1', 'gut 2']);
    expect(r.kaputt).toBe(5);
  });
  it('the line limit is derived from the post body limit: one constant, with the frame on top', () => {
    expect(INBOX_POST_BODY_LIMIT).toBe(6 * 4 * MAX_MESSAGE_BYTES + 4096);
    expect(MAX_ARCHIV_ZEILE).toBeGreaterThan(INBOX_POST_BODY_LIMIT);
    expect(MAX_ARCHIV_ZEILE - INBOX_POST_BODY_LIMIT).toBeLessThanOrEqual(8192);
  });
  it('AT the limit: a line of exactly MAX_ARCHIV_ZEILE characters is read; one character more is `kaputt` (and the next line is still read)', async () => {
    const bau = (n: number, i: number): string => {
      const leer = JSON.stringify({
        v: 1,
        id: id(i),
        von: B,
        an: A,
        zeit: '2026-12-04T10:00:00.000Z',
        text: '',
        maskiert: 0,
      });
      return JSON.stringify({
        v: 1,
        id: id(i),
        von: B,
        an: A,
        zeit: '2026-12-04T10:00:00.000Z',
        text: 'q'.repeat(n - leer.length),
        maskiert: 0,
      });
    };
    const genau = bau(MAX_ARCHIV_ZEILE, 1);
    const zuLang = bau(MAX_ARCHIV_ZEILE + 1, 2);
    expect(genau.length).toBe(MAX_ARCHIV_ZEILE);
    expect(zuLang.length).toBe(MAX_ARCHIV_ZEILE + 1);
    lege('2026-12', `${genau}\n${zuLang}\n` + zeile({ id: id(3), text: 'danach' }));
    const r = await frage();
    expect(r.zeilen.map((x) => x.id).sort()).toEqual([id(1), id(3)]);
    expect(r.kaputt).toBe(1);
    expect(r.zeilen.find((x) => x.id === id(1))!.text.length).toBeGreaterThan(MAX_ARCHIV_ZEILE - 300);
  });
  it('other files in the folder are ignored (only YYYY-MM.jsonl), and a symlinked month file is not read', async () => {
    lege('2026-12', zeile({ id: id(1), text: 'echt' }));
    writeFileSync(join(ordner(), 'notiz.txt'), 'x');
    writeFileSync(join(ordner(), '2026-12.jsonl.bak'), zeile({ id: id(2), text: 'bak' }));
    const aussen = mkdtempSync(join(tmpdir(), 'archiv-aussen-'));
    try {
      writeFileSync(join(aussen, 'x.jsonl'), zeile({ id: id(3), text: 'fremd' }));
      symlinkSync(join(aussen, 'x.jsonl'), join(ordner(), '2026-11.jsonl'));
      expect((await frage()).zeilen.map((z) => z.text)).toEqual(['echt']);
    } finally {
      rmSync(aussen, { recursive: true, force: true });
    }
  });
  it('a folder that is a symlink is not read', async () => {
    const aussen = mkdtempSync(join(tmpdir(), 'archiv-aussen-'));
    try {
      writeFileSync(join(aussen, '2026-12.jsonl'), zeile({ id: id(1), text: 'fremd' }));
      symlinkSync(aussen, ordner());
      expect((await frage()).zeilen).toEqual([]);
    } finally {
      rmSync(aussen, { recursive: true, force: true });
    }
  });
  it('W1 `sichtbar` decides line by line', async () => {
    lege(
      '2026-12',
      zeile({ id: id(1), anOwner: 'alice' }) +
        zeile({ id: id(2), anOwner: 'bob' }) +
        zeile({ id: id(3), vonOwner: 'alice', anOwner: 'bob' })
    );
    const nurAlice = await frage({ sichtbar: (z) => z.anOwner === 'alice' || z.vonOwner === 'alice' });
    expect(nurAlice.zeilen.map((z) => z.id).sort()).toEqual([id(1), id(3)]);
  });

  it('K3 the output is the STORED, masked text: a secret that would straddle the 200-character cut of a line is already gone', async () => {
    const archiv = new AgentInboxArchiv({ dir: ordner });
    const geheim = ['gh', 'p_', 'Qq1Ww2Ee3R'.repeat(4)].join('');
    const text = `${'a'.repeat(190)} ${geheim} ${'b'.repeat(50)}`;
    archiv.schreibe({ id: id(1), to: A, from: B, text, createdAt: T0, quiet: false, bytes: text.length });
    await archiv.flush();
    const r = await frage();
    expect(r.zeilen[0].text).not.toContain('gh' + 'p_');
    expect(r.zeilen[0].text.slice(0, 200)).not.toMatch(/gh[p]_|Qq1Ww/);
    expect(r.zeilen[0].text).toContain(MASKE);
    expect(readFileSync(join(ordner(), '2026-12.jsonl'), 'utf8')).not.toContain('Qq1Ww2Ee3R');
  });
  it('an OLD line written before a pattern existed is masked on the way out too (idempotent)', async () => {
    lege('2026-12', zeile({ id: id(1), text: 'Bearer abcdefgh' + '12345 noch roh gespeichert' }));
    expect((await frage()).zeilen[0].text).toBe(`Bearer ${MASKE} noch roh gespeichert`);
  });
  it('reading writes nothing: no file added, no byte changed', async () => {
    lege('2026-12', zeile({ id: id(1) }));
    const vorher = readFileSync(join(ordner(), '2026-12.jsonl'));
    const dateien = readdirSync(ordner());
    await frage();
    await frage({ suche: 'x' });
    expect(readFileSync(join(ordner(), '2026-12.jsonl')).equals(vorher)).toBe(true);
    expect(readdirSync(ordner())).toEqual(dateien);
    expect(existsSync(join(dir, 'agent-inbox-archiv.json'))).toBe(false);
  });
});

describe("the default folder is the data dir's agent-inbox-archiv", () => {
  it('a writer without a folder option writes under dataPath("agent-inbox-archiv") of the (test) HOME', async () => {
    const a = new AgentInboxArchiv({ warn: vi.fn() });
    a.schreibe({
      id: '00000000-0000-4000-8000-0000000000cc',
      to: A,
      from: B,
      text: 'default',
      createdAt: T0,
      quiet: false,
      bytes: 7,
    });
    await a.flush();
    const r = await lesenArchiv({ seit: 0, n: 5, suche: 'default' });
    expect(r.zeilen.map((z) => z.text)).toContain('default');
  });
});
