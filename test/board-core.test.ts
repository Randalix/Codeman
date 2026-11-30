/**
 * @fileoverview Problem board core (src/board/): append-only store, flow derivation,
 * Taskwarrior source (cached, single-flight, wrapper only) and the service that joins them.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BoardInputError,
  BoardRateLimiter,
  BoardStore,
  MAX_ENTRIES_PER_PROBLEM,
  normalizeRef,
  type AppendInput,
} from '../src/board/board-store.js';
import { deriveFlow, STUCK_MS } from '../src/board/board-flow.js';
import { parseTwTask, parseWrapperAnswer, TwSource, type ExecFn } from '../src/board/tw-source.js';
import {
  BoardService,
  matchOwner,
  matchRolle,
  rolleMehrdeutig,
  rollenName,
  type BoardSessionView,
} from '../src/board/board-service.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';
const AUTOR = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const FILE = { art: 'datei', host: 'albus', pfad: '/x/beleg.mp4' };
const COMMIT = { art: 'commit', sha: '9e1f2a7' };

let dir: string;
let clock: number;
let store: BoardStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'board-core-'));
  clock = Date.parse('2026-11-29T09:00:00Z');
  store = new BoardStore(dir, { now: () => new Date(clock) });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const add = (station: AppendInput['station'], text: string, extra: Partial<AppendInput> = {}) => {
  clock += 60_000;
  return store.append({ task: T1, station, text, autor: AUTOR, ...extra });
};
/** An agent's approval request (what changes for Joe, one question). */
const ask = (aenderung = 'Kegel ohne Ringe', frage = 'Sind die Ringe weg?') =>
  add('anfrage', frage, { refs: [FILE], anfrage: { aenderung, frage } });

describe('BoardStore', () => {
  it('appends JSONL with 0600, numbers entries and reads them back', () => {
    expect(add('ursache', 'Zwei Decals').nr).toBe(1);
    expect(add('befund', 'Ringe ab 40 m', { refs: [FILE] }).nr).toBe(2);
    const file = join(dir, 'projekte', '_ohne', 'karten', `${T1}.jsonl`);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);
    const entries = store.read(T1);
    expect(entries.map((e) => e.station)).toEqual(['ursache', 'befund']);
    expect(entries[1].refs).toEqual([FILE]);
    expect(store.tasks()).toEqual([T1]);
  });

  it('refuses a non-uuid task, empty or oversized text and bad refs', () => {
    expect(() => store.append({ task: '3f2a', station: 'fix', text: 'x', autor: AUTOR })).toThrow(BoardInputError);
    expect(() => add('fix', '   ')).toThrow(BoardInputError);
    expect(() => add('fix', 'x'.repeat(2001))).toThrow(BoardInputError);
    expect(() => add('fix', 'x', { refs: [{ art: 'datei', host: 'a', pfad: 'relativ' }] })).toThrow(BoardInputError);
    expect('error' in normalizeRef({ art: 'commit', sha: 'zz' })).toBe(true);
    expect(normalizeRef({ art: 'commit', sha: 'ABCDEF1', repo: 'nightburn' })).toEqual({
      art: 'commit',
      sha: 'abcdef1',
      repo: 'nightburn',
    });
  });

  it('skips corrupt lines and lines with a foreign task', () => {
    add('ursache', 'a');
    appendFileSync(
      join(dir, 'projekte', '_ohne', 'karten', `${T1}.jsonl`),
      '{kaputt\n' + JSON.stringify({ v: 1, task: T2, station: 'fix' }) + '\n'
    );
    add('befund', 'b');
    expect(store.read(T1).map((e) => e.text)).toEqual(['a', 'b']);
  });

  it('stops at the per-problem cap with kind "full"', () => {
    for (let i = 0; i < MAX_ENTRIES_PER_PROBLEM; i++) add('notiz', `n${i}`);
    try {
      add('notiz', 'zu viel');
      expect.unreachable();
    } catch (e) {
      expect((e as BoardInputError).kind).toBe('full');
    }
  });

  it('strips control characters from a click origin', () => {
    const { entry } = add('abnahme', 'ok', {
      autor: null,
      klick: { quelle: 'api', ua: 'curl\n\u001b[31mX', ip: '127.0.0.1' },
    });
    expect(entry.klick?.ua).not.toMatch(/[\n\u001b]/);
  });
});

describe('BoardRateLimiter', () => {
  it('allows max per window per key', () => {
    let t = 0;
    const l = new BoardRateLimiter(2, 1000, () => t);
    expect([l.take('a'), l.take('a'), l.take('a'), l.take('b')]).toEqual([true, true, false, true]);
    t = 1001;
    expect(l.take('a')).toBe(true);
  });
});

describe('deriveFlow', () => {
  const now = () => clock;

  it('Review K5: a quiet server note (refused milestone) shows with the notes but is no activity; leise only with notiz', () => {
    add('ursache', 'U');
    const vorher = deriveFlow(store.read(T1), { now: now() }).lastActivity;
    const { entry } = add('notiz', 'abgelehnt: Meilenstein keiner → l6-10 durch level-w5', { leise: true });
    expect(store.read(T1).at(-1)).toMatchObject({ id: entry.id, leise: true });
    const f = deriveFlow(store.read(T1), { now: now() });
    expect(f.notes.map((e) => e.id)).toEqual([entry.id]);
    expect(f.lastActivity).toBe(vorher);
    add('notiz', 'laut');
    expect(deriveFlow(store.read(T1), { now: now() }).lastActivity).not.toBe(vorher);
    expect(() => add('befund', 'B', { leise: true })).toThrow(/leise only with notiz/);
  });

  it('shows placeholders; complete evidence waits for the request; only the request opens the decision', () => {
    add('ursache', 'U');
    let f = deriveFlow(store.read(T1), { now: now() });
    expect(f.nodes.filter((n) => n.empty).map((n) => n.station)).toEqual(['befund', 'fix', 'beleg', 'abnahme']);
    expect(f.category).toBe('run');
    add('befund', 'B');
    add('fix', 'F', { refs: [COMMIT] });
    add('beleg', 'E', { refs: [FILE] });
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.waitNodeId).toBeNull();
    expect(f.category).toBe('run');
    expect(f.nodes.at(-1)).toMatchObject({ wartetAufAnfrage: true, empty: true });
    const { entry } = ask();
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.waitNodeId).toBe(entry.id);
    expect(f.category).toBe('wait');
    expect(f.dots.at(-1)).toBe('wait');
    expect(f.nodes.find((n) => n.id === entry.id)).toMatchObject({
      station: 'abnahme',
      title: 'Kegel ohne Ringe',
      text: 'Sind die Ringe weg?',
      state: 'wait',
    });
  });

  it('a newer request replaces the open one (kept as replaced); a decision closes it', () => {
    add('beleg', 'E', { refs: [FILE] });
    const a = ask().entry;
    const b = ask('Kegel ohne Ringe, nachts', 'Passt es nachts?').entry;
    let f = deriveFlow(store.read(T1), { now: now() });
    expect(f.waitNodeId).toBe(b.id);
    expect(f.nodes.find((n) => n.id === a.id)).toMatchObject({ ersetzt: true });
    expect(f.nodes.find((n) => n.id === a.id)?.state).toBeUndefined();
    add('abnahme', 'Board-Abnahme', { autor: null, klick: { quelle: 'browser-ui' }, anfrageId: b.id });
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.category).toBe('ok');
    expect(f.nodes.find((n) => n.state === 'ok')).toMatchObject({ anfrageId: b.id });
  });

  it('warns about a fix without commit, evidence without file and evidence older than the fix', () => {
    add('fix', 'F');
    add('beleg', 'E', { refs: [COMMIT] });
    const f = deriveFlow(store.read(T1), { now: now() });
    expect(f.nodes.find((n) => n.station === 'fix')?.warn).toBe('Fix ohne Commit');
    expect(f.nodes.find((n) => n.station === 'beleg' && !n.empty)?.warn).toBe('Beleg ohne Datei');
    expect(f.waitNodeId).toBeNull();
  });

  it('rework starts a new round at fix; approval closes it', () => {
    add('ursache', 'U');
    add('befund', 'B');
    add('fix', 'F1', { refs: [COMMIT] });
    add('beleg', 'E1', { refs: [FILE] });
    add('nachbessern', 'bei 0:13 noch sichtbar', { autor: null, ort: 'Board', klick: { quelle: 'browser-ui' } });
    let f = deriveFlow(store.read(T1), { now: now() });
    expect(f.rounds).toBe(2);
    expect(f.category).toBe('run');
    expect(f.nodes.find((n) => n.station === 'abnahme' && n.state === 'bad')).toBeTruthy();
    add('fix', 'F2', { refs: [COMMIT] });
    add('beleg', 'E2', { refs: [FILE] });
    expect(deriveFlow(store.read(T1), { now: now() }).category).toBe('run');
    ask();
    expect(deriveFlow(store.read(T1), { now: now() }).category).toBe('wait');
    add('abnahme', 'Board-Abnahme', { autor: null, ort: 'Board (Kopfzeile)', klick: { quelle: 'browser-ui' } });
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.category).toBe('ok');
    expect(f.waitNodeId).toBeNull();
    const ok = f.nodes.find((n) => n.state === 'ok');
    expect(ok?.via).toBe('Board (Kopfzeile)');
    expect(ok?.klick).toBe('browser-ui');
  });

  it('a beleg after an approval is "neu seit Abnahme" and waits for a new request, which sits below', () => {
    add('fix', 'F', { refs: [COMMIT] });
    add('beleg', 'E1', { refs: [FILE] });
    const a = ask().entry;
    add('abnahme', 'Board-Abnahme', { autor: null, klick: { quelle: 'browser-ui' }, anfrageId: a.id });
    let f = deriveFlow(store.read(T1), { now: now() });
    expect([f.category, f.neuSeitAbnahme]).toEqual(['ok', false]);
    add('beleg', 'E2', { refs: [FILE] });
    f = deriveFlow(store.read(T1), { now: now() });
    expect([f.category, f.neuSeitAbnahme, f.waitNodeId]).toEqual(['run', true, null]);
    expect(f.nodes.at(-1)?.text).toContain('neuer Beleg kam nach der letzten Abnahme');
    const b = ask().entry;
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.category).toBe('wait');
    const okNode = f.nodes.find((n) => n.state === 'ok')!;
    expect(f.nodes.find((n) => n.id === b.id)!.lane).toBeGreaterThan(okNode.lane);
    // A beleg while the request is open is marked.
    add('beleg', 'E3', { refs: [FILE] });
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.nodes.filter((n) => n.station === 'beleg').at(-1)?.neuSeitAnfrage).toBe(true);
    add('abnahme', 'Board-Abnahme', { autor: null, klick: { quelle: 'browser-ui' }, anfrageId: b.id });
    f = deriveFlow(store.read(T1), { now: now() });
    expect([f.category, f.neuSeitAbnahme]).toEqual(['ok', false]);
  });

  it('a fix after an open request is marked on the fix and on the request', () => {
    add('ursache', 'U');
    add('befund', 'B');
    add('fix', 'F');
    add('beleg', 'E', { refs: [FILE] });
    const a = ask().entry;
    add('fix', 'F2');
    let f = deriveFlow(store.read(T1), { now: now() });
    expect(f.waitNodeId).toBe(a.id);
    expect(f.nodes.find((n) => n.id === a.id)?.fixSeitAnfrage).toBe(true);
    expect(f.nodes.filter((n) => n.station === 'fix').at(-1)?.neuSeitAnfrage).toBe(true);
  });

  it('a request in an unaccepted draft opens nothing', () => {
    add('plan', 'Ampel\nnachts gelb', { autor: null, klick: { quelle: 'browser-ui' }, plan: { abt: 'welt' } });
    const d = ask().entry;
    const f = deriveFlow(store.read(T1), { now: now() });
    expect([f.category, f.waitNodeId]).toEqual(['plan', null]);
    expect(f.nodes.find((n) => n.id === d.id)?.state).toBeUndefined();
  });

  it('a draft is a plan node before ursache: no placeholders until accepted, then the stations follow', () => {
    add('plan', 'Ampel\nnachts gelb', { autor: null, klick: { quelle: 'browser-ui' }, plan: { abt: 'welt' } });
    let f = deriveFlow(store.read(T1), { now: now() });
    expect(f.category).toBe('plan');
    expect(f.nodes.map((n) => n.station)).toEqual(['plan']);
    expect(f.plan).toMatchObject({ abt: 'welt', an: null, angenommen: null, ueberfaellig: false });
    add('zuweisung', 'an ui-w1', {
      autor: null,
      klick: { quelle: 'browser-ui' },
      an: { session: 'bbbbbbbb', name: 'ui-w1' },
    });
    const assigned = clock;
    f = deriveFlow(store.read(T1), { now: assigned + 2 * 3600_000 + 1 });
    expect(f.plan?.ueberfaellig).toBe(true);
    expect(f.dots[0]).toBe('bad');
    add('annahme', 'ok', { tw: '7a7a7a7a-9999-4999-8999-000000000009' });
    f = deriveFlow(store.read(T1), { now: now() });
    expect(f.category).toBe('run');
    expect(f.plan).toMatchObject({
      angenommen: { name: 'welt-w2' },
      tw: '7a7a7a7a-9999-4999-8999-000000000009',
      ueberfaellig: false,
    });
    expect(f.nodes.filter((n) => n.empty).map((n) => n.station)).toEqual([
      'ursache',
      'befund',
      'fix',
      'beleg',
      'abnahme',
    ]);
    expect(f.nodes.find((n) => n.station === 'ursache')?.parents).toEqual([f.plan?.nodeId]);
  });

  it('notes stay out of the flow', () => {
    add('notiz', 'warte auf Refactor');
    const f = deriveFlow(store.read(T1), { now: now() });
    expect(f.notes).toHaveLength(1);
    expect(f.nodes.some((n) => !n.empty)).toBe(false);
  });

  it('is stuck after 48 h without an entry', () => {
    add('ursache', 'U');
    expect(deriveFlow(store.read(T1), { now: clock + STUCK_MS + 1 }).category).toBe('stuck');
  });
});

describe('tw-source', () => {
  it('parses tasks; owner from field or newest owner annotation', () => {
    expect(parseTwTask({ uuid: T1, description: 'x', tags: ['problem'], owner: 'welt-w2' })?.owner).toBe('welt-w2');
    const viaAnno = parseTwTask({
      uuid: T1,
      description: 'x',
      annotations: [
        { entry: '20261128T100000Z', description: 'owner alt-w1' },
        { entry: '20261129T100000Z', description: 'owner neu-w2' },
      ],
    });
    expect(viaAnno?.owner).toBe('neu-w2');
    // A takeover (`start --owner <session id>`) adds an annotation; the old `owner` field stays.
    // The newest annotation wins over the field, ordered by its entry time, not by array position.
    const takenOver = parseTwTask({
      uuid: T1,
      description: 'x',
      owner: 'ui-w2',
      annotations: [
        { entry: '20261129T150500Z', description: 'owner a3e1dfe6' },
        { entry: '20261129T090000Z', description: 'owner ui-w2' },
        { entry: '20261129T150000Z', description: 'Befund: rot' },
      ],
    });
    expect(takenOver?.owner).toBe('a3e1dfe6');
    // Without any owner annotation the field still counts.
    expect(
      parseTwTask({ uuid: T1, description: 'x', owner: 'welt-w2', annotations: [{ description: 'nur Text' }] })?.owner
    ).toBe('welt-w2');
    // A field changed by hand later (no annotation names it) wins over the creation annotation.
    expect(
      parseTwTask({
        uuid: T1,
        description: 'x',
        owner: 'other-w3',
        annotations: [{ entry: '20261129T090000Z', description: 'owner ui-w2' }],
      })?.owner
    ).toBe('other-w3');
    // Free-text notes that start with "owner" never take ownership.
    expect(
      parseTwTask({
        uuid: T1,
        description: 'x',
        owner: 'welt-w2',
        annotations: [
          { entry: '20261129T090000Z', description: 'owner welt-w2' },
          { entry: '20261129T100000Z', description: 'Owner: unklar, bitte klären' },
          { entry: '20261129T110000Z', description: 'owner wechselt morgen' },
        ],
      })?.owner
    ).toBe('welt-w2');
    expect(parseTwTask({ uuid: 'nope', description: 'x' })).toBeNull();
  });

  it('reads the wrapper answer shapes and errors', () => {
    expect(parseWrapperAnswer(JSON.stringify({ ok: true, ergebnis: [{ uuid: T1, description: 'a' }] }))).toHaveLength(
      1
    );
    expect(
      parseWrapperAnswer(JSON.stringify({ ok: true, ergebnis: { tasks: [{ uuid: T1, description: 'a' }] } }))
    ).toHaveLength(1);
    expect(parseWrapperAnswer(JSON.stringify({ fehler: 'rate' }))).toEqual({ error: expect.stringContaining('rate') });
    expect('error' in (parseWrapperAnswer('kein json') as object)).toBe(true);
  });

  it('is unconfigured without board.json and never execs then', async () => {
    let calls = 0;
    const exec: ExecFn = async () => {
      calls++;
      return { code: 0, stdout: '', stderr: '' };
    };
    const tw = new TwSource({ loadConfig: () => null, exec });
    expect((await tw.get()).state).toBe('unconfigured');
    expect(calls).toBe(0);
  });

  it('sends list tag problem on stdin, caches for the TTL and shares one read', async () => {
    let t = 0;
    const seen: { argv: string[]; stdin: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const exec: ExecFn = async (argv, stdin) => {
      seen.push({ argv, stdin });
      await gate;
      return { code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [{ uuid: T1, description: 'a' }] }), stderr: '' };
    };
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/bin/wrapper'], limit: 50 } }),
      exec,
      now: () => t,
    });
    const a = tw.get();
    const b = tw.get();
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toBe(rb);
    expect(ra.state).toBe('ok');
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0].stdin)).toEqual({ cmd: 'list', tag: 'problem', limit: 50 });
    t = 30_000;
    await tw.get();
    expect(tw.reads).toBe(1);
    t = 61_000;
    await tw.get();
    expect(tw.reads).toBe(2);
  });

  it('keeps the last good list as stale when a later read fails, and caches the failure', async () => {
    let t = 0;
    let fail = false;
    const exec: ExecFn = async () =>
      fail
        ? { code: 2, stdout: JSON.stringify({ fehler: 'kaputt' }), stderr: '' }
        : { code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [{ uuid: T1, description: 'a' }] }), stderr: '' };
    const tw = new TwSource({ loadConfig: () => ({ taskwarrior: { argv: ['/w'] } }), exec, now: () => t });
    await tw.get();
    fail = true;
    t = 61_000;
    const s = await tw.get();
    expect(s.state).toBe('stale');
    expect(s.tasks).toHaveLength(1);
    t = 62_000;
    await tw.get();
    expect(tw.reads).toBe(2);
  });
});

describe('BoardService', () => {
  const sessions: BoardSessionView[] = [
    { id: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2', status: 'idle', suspended: false },
  ];
  const twWith = (tasks: object[]) =>
    new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/w'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: tasks }), stderr: '' }),
    });

  it('matches owners by name (case-insensitive) or an 8+ id prefix', () => {
    expect(matchOwner('WELT-w2', sessions)?.id).toBe(sessions[0].id);
    expect(matchOwner('aaaaaaaa', sessions)?.id).toBe(sessions[0].id);
    expect(matchOwner('aaaa', sessions)).toBeNull();
  });

  it('W5: a role name two sessions carry gives nobody the role (owner routing still picks one)', () => {
    const zwei = [...sessions, { ...sessions[0], id: 'ffffffff-9999-4999-8999-999999999999' }];
    expect(matchOwner('welt-w2', zwei)).not.toBeNull();
    expect(matchRolle('welt-w2', zwei)).toBeNull();
    expect(matchRolle('welt-w2', sessions)?.id).toBe(sessions[0].id);
  });

  it('roles match the session name without its suffix " (…)" / ": …"; ambiguity counts on the short name', () => {
    const v = (id: string, name: string): BoardSessionView => ({ id, name, status: 'idle', suspended: false });
    const gp = v('0aa31b5f-94ec-40fd-b7fa-92f3a07a97ce', 'gameplay-leitung (Huff)');
    const fz = v('515274c1-1155-4f91-b23d-d514e5fa41e9', 'fahrzeuge-leitung-2 (Huff): Leitung Fahrzeuge');
    const qa = v('0d285a82-38eb-463b-b391-a2589982101f', 'qa-leitung: QA & Release');
    const live = [gp, fz, qa, v('11111111-2222-4333-8444-555555555555', 'gameplay-leitung-alt (Huff)')];
    expect(rollenName('Fahrzeuge-Leitung-2 (Huff): Leitung')).toBe('fahrzeuge-leitung-2');
    expect(matchRolle('gameplay-leitung', live)?.id).toBe(gp.id);
    expect(matchRolle('Fahrzeuge-Leitung-2', live)?.id).toBe(fz.id);
    expect(matchRolle('qa-leitung', live)?.id).toBe(qa.id);
    // ids in board.json stay valid
    expect(matchRolle('0aa31b5f-94ec-40fd-b7fa-92f3a07a97ce', live)?.id).toBe(gp.id);
    expect(matchRolle('0aa31b5f', live)?.id).toBe(gp.id);
    // a prefix of the name is not enough
    expect(matchRolle('gameplay', live)).toBeNull();
    // a second session with the same short name (or the bare name) takes the role from both
    for (const zweit of [
      v('ffffffff-9999-4999-8999-999999999999', 'gameplay-leitung: neu'),
      v('ffffffff-9999-4999-8999-999999999999', 'gameplay-leitung'),
    ]) {
      expect(matchRolle('gameplay-leitung', [...live, zweit])).toBeNull();
      expect(rolleMehrdeutig('gameplay-leitung', [...live, zweit])).toBe(true);
    }
    expect(rolleMehrdeutig('gameplay-leitung', live)).toBe(false);
    // W1: an id entry means that id only; a session named after the id never takes the role
    const fremd = v('99999999-0000-4000-8000-000000000000', '0aa31b5f (Huff)');
    const genau = v('99999999-0000-4000-8000-000000000001', '0aa31b5f-94ec-40fd-b7fa-92f3a07a97ce');
    expect(matchRolle('0aa31b5f', [fremd, genau, ...live])?.id).toBe(gp.id);
    expect(matchRolle('0aa31b5f-94ec-40fd-b7fa-92f3a07a97ce', [fremd, genau, ...live])?.id).toBe(gp.id);
    expect(matchRolle('0aa31b5f', [fremd, genau])).toBeNull();
    expect(matchRolle('99999999', [fremd, genau])).toBeNull();
    expect(rolleMehrdeutig('99999999', [fremd, genau])).toBe(true);
    // the lead check of the service uses the same rule
    const svc = new BoardService(
      store,
      twWith([]),
      () => live,
      Date.now,
      () =>
        ({
          standard: 'neon',
          list: [
            {
              key: 'neon',
              name: 'Neon',
              koordinator: null,
              gf: null,
              twProjekt: null,
              ordner: null,
              abteilungen: [],
              bereiche: [{ key: 'verkehr', name: 'Verkehr', leitung: 'gameplay-leitung' }],
            },
          ],
        }) as never
    );
    expect(svc.istLeitung('neon', 'verkehr', gp.id)).toBe(true);
    expect(svc.leitungOf('neon', 'verkehr')?.id).toBe(gp.id);
  });

  it('resolves prefixes, refuses ambiguity, allows a new full uuid only on request', async () => {
    const svc = new BoardService(
      store,
      twWith([
        { uuid: T1, description: 'a' },
        { uuid: '3f2a0000-0000-4000-8000-000000000009', description: 'b' },
      ]),
      () => sessions
    );
    const snap = await svc.snapshot();
    expect(svc.resolve('3f2a91', snap)).toEqual({ task: T1 });
    expect(svc.resolve('3f2a', snap)).toMatchObject({ error: 'ambiguous' });
    expect(svc.resolve('xyz', snap)).toMatchObject({ error: 'invalid' });
    expect(svc.resolve(T2, snap)).toMatchObject({ error: 'none' });
    expect(svc.resolve(T2, snap, { allowNew: true })).toEqual({ task: T2 });
  });

  it('lists TW problems and protocol-only problems; owner joined to a live session', async () => {
    store.append({ task: T2, station: 'ursache', text: 'nur Protokoll', autor: AUTOR, titel: 'Heli' });
    const svc = new BoardService(
      store,
      twWith([{ uuid: T1, description: 'Kegel', project: 'neon.welt', tags: ['problem', 'joe_ok'], owner: 'welt-w2' }]),
      () => sessions,
      () => clock
    );
    const { cards, tw } = await svc.list();
    expect(tw.state).toBe('ok');
    const k = cards.find((c) => c.task === T1)!;
    // joe_ok is a badge only: it never approves.
    expect(k).toMatchObject({ abt: 'welt', joeOk: true, category: 'run' });
    expect(k.owner?.session?.id).toBe(sessions[0].id);
    const h = cards.find((c) => c.task === T2)!;
    expect(h).toMatchObject({ twMissing: true, title: 'Heli' });
  });

  it('a TW problem without entries for 48 h is stuck', async () => {
    const svc = new BoardService(
      store,
      twWith([{ uuid: T1, description: 'a', modified: '20261127T000000Z' }]),
      () => [],
      () => clock
    );
    expect((await svc.list()).cards[0].category).toBe('stuck');
  });
});
