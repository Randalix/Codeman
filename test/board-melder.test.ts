/**
 * @fileoverview "Board: wartet auf dich" (board-melder.ts): what waits for Joe comes from the board's own
 * files (no Taskwarrior), only something new sends, gathered and at most every 15 minutes, the state file is
 * written before the push, the first start announces nothing, counts only (never card wording).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BoardEntry, BoardStore } from '../src/board/board-store.js';
import type { BoardConfig } from '../src/board/tw-source.js';
import { deriveFlow } from '../src/board/board-flow.js';
import { MELDER_EVENT, Melder, melderText, wartendAufKarte } from '../src/board/board-melder.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

let n = 0;
const e = (task: string, station: string, extra: Partial<BoardEntry> = {}): BoardEntry =>
  ({
    id: `e${++n}`,
    task,
    station,
    text: 'geheimer Kartentext',
    ts: new Date(Date.UTC(2026, 10, 30, 12, 0, n)).toISOString(),
    autor: { name: 'w1', session: 'abcdef12' },
    ...extra,
  }) as BoardEntry;

const anfrage = (task: string) => e(task, 'anfrage', { anfrage: { aenderung: 'Ring', frage: 'Passt das?' } } as never);
const entscheidung = (task: string) =>
  e(task, 'entscheidung', { entscheidung: { optionen: [{ key: 'a', text: 'A' }] } } as never);

describe('board-melder', () => {
  let dir: string;
  let files: Record<string, BoardEntry[]>;
  let stamps: Record<string, number>;
  let folder: Record<string, string | null>;
  let reads: number;
  let clock: Date;
  let cfg: BoardConfig | null;
  let pushes: Array<{ event: string; data: Record<string, unknown> }>;
  let melder: Melder;

  const store = {
    tasks: () => Object.keys(files),
    read: (t: string) => {
      reads++;
      return files[t] ?? [];
    },
    geaendert: (t: string) => stamps[t] ?? 0,
    projektOf: (t: string) => folder[t] ?? null,
  } as unknown as BoardStore;

  const add = (task: string, entry: BoardEntry) => {
    (files[task] ??= []).push(entry);
    stamps[task] = (stamps[task] ?? 0) + 1;
    return entry;
  };
  const later = (min: number) => {
    clock = new Date(clock.getTime() + min * 60_000);
  };
  const state = () => JSON.parse(readFileSync(join(dir, 'melder.json'), 'utf8'));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-melder-'));
    files = {};
    stamps = {};
    folder = { [A]: 'neon', [B]: 'welt' };
    reads = 0;
    clock = new Date('2026-11-30T15:00:00Z');
    cfg = {};
    pushes = [];
    melder = new Melder({
      store,
      config: () => cfg,
      standard: () => 'neon',
      push: (event, data) => {
        pushes.push({ event, data });
      },
      root: dir,
      now: () => clock,
      warn: () => undefined,
    });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('first start remembers the current state and announces nothing', () => {
    add(A, anfrage(A));
    expect(melder.tick().art).toBe('erster-start');
    expect(pushes).toEqual([]);
    expect(state().gemeldet).toHaveLength(1);
    expect(melder.tick().art).toBe('nichts-neu');
    expect(pushes).toEqual([]);
  });

  it('something new sends one notification with counts only and the project of the new entry', () => {
    melder.tick(); // empty first start
    add(A, anfrage(A));
    add(B, entscheidung(B));
    add(B, entscheidung(B));
    const r = melder.tick();
    expect(r.art).toBe('gesendet');
    expect(pushes).toHaveLength(1);
    expect(pushes[0].event).toBe(MELDER_EVENT);
    expect(pushes[0].data.text).toBe('1 Abnahme, 2 Entscheidungen warten');
    expect(pushes[0].data.url).toBe('/board/welt');
    expect(JSON.stringify(pushes[0].data)).not.toContain('geheim');
    // the same state never twice
    later(30);
    expect(melder.tick().art).toBe('nichts-neu');
    expect(pushes).toHaveLength(1);
  });

  it('a second new entry within 15 minutes waits and is sent gathered after the pause', () => {
    melder.tick();
    add(A, anfrage(A));
    melder.tick();
    later(5);
    add(B, entscheidung(B));
    expect(melder.tick().art).toBe('sperre');
    later(5);
    add(A, entscheidung(A));
    expect(melder.tick().art).toBe('sperre');
    expect(pushes).toHaveLength(1);
    later(6);
    const r = melder.tick();
    expect(r.art).toBe('gesendet');
    expect(r.text).toBe('1 Abnahme, 2 Entscheidungen warten (neu: 2 Entscheidungen)');
    expect(pushes).toHaveLength(2);
  });

  it('withdrawn, answered, replaced and deleted drop out without a notification', () => {
    melder.tick();
    const req = add(A, anfrage(A));
    const dec = add(B, entscheidung(B));
    melder.tick();
    expect(pushes).toHaveLength(1);
    later(20);
    add(A, e(A, 'zurueckgezogen', { ref: req.id } as never));
    add(B, e(B, 'entschieden', { ref: dec.id, wahl: { option: 'a', text: 'A' } } as never));
    expect(melder.tick().art).toBe('nichts-neu');
    expect(state().gemeldet).toEqual([]);
    expect(pushes).toHaveLength(1);
    // a new request on the same card counts as new again
    add(A, anfrage(A));
    expect(melder.tick().art).toBe('gesendet');
    // a deleted card does not wait any more
    const kopf = e(A, 'karte', { karte: { titel: 'x' } } as never);
    const offen = anfrage(A);
    expect(wartendAufKarte([kopf, offen], Date.now())).toHaveLength(1);
    expect(
      wartendAufKarte([kopf, offen, e(A, 'geloescht', { geloescht: { grund: 'doppelt' } } as never)], Date.now())
    ).toEqual([]);
  });

  it('an open decision waits on a plan card and on an approved card too, like "Für dich" (Review K1)', () => {
    const draft = e(A, 'plan', { text: 'Plan\nBeschreibung', plan: {} } as never);
    const frage = entscheidung(A);
    expect(deriveFlow([draft], { now: Date.now() }).category).toBe('plan');
    expect(wartendAufKarte([draft, frage], Date.now())).toEqual([`entscheid:${frage.id}`]);
    // Answered: nothing waits.
    expect(
      wartendAufKarte(
        [draft, frage, e(A, 'entschieden', { ref: frage.id, wahl: { option: 'a', text: 'A' } } as never)],
        Date.now()
      )
    ).toEqual([]);
  });

  it('a newer request replaces the older one: one approval waits, and it counts as new', () => {
    melder.tick();
    add(A, anfrage(A));
    melder.tick();
    later(20);
    add(A, anfrage(A));
    const r = melder.tick();
    expect(r.art).toBe('gesendet');
    expect(r.text).toBe('1 Abnahme wartet');
  });

  it('writes the state before the push (a throwing push sends nothing twice)', () => {
    melder.tick();
    add(A, anfrage(A));
    const before = existsSync(join(dir, 'melder.json')) ? state().letzte : null;
    let seenState: unknown = null;
    melder = new Melder({
      store,
      config: () => cfg,
      standard: () => 'neon',
      push: () => {
        seenState = state();
        throw new Error('push kaputt');
      },
      root: dir,
      now: () => clock,
    });
    expect(melder.tick().art).toBe('gesendet');
    expect(before).toBeNull();
    expect((seenState as { letzte: string }).letzte).toBe(clock.toISOString());
    later(30);
    expect(melder.tick().art).toBe('nichts-neu');
  });

  it('board.json benachrichtigung: false switches it off', () => {
    cfg = { benachrichtigung: false };
    add(A, anfrage(A));
    expect(melder.tick().art).toBe('aus');
    expect(existsSync(join(dir, 'melder.json'))).toBe(false);
  });

  it('only changed cards are read again (no Taskwarrior, cheap ticks)', () => {
    add(A, anfrage(A));
    add(B, entscheidung(B));
    melder.tick();
    expect(reads).toBe(2);
    melder.tick();
    expect(reads).toBe(2);
    add(B, entscheidung(B));
    melder.tick();
    expect(reads).toBe(3);
  });

  it('a broken state file counts as a first start', () => {
    writeFileSync(join(dir, 'melder.json'), '{kaputt');
    add(A, anfrage(A));
    expect(melder.tick().art).toBe('erster-start');
    expect(pushes).toEqual([]);
  });

  it('falls back to the standard project when the new entries have no folder', () => {
    folder = {};
    melder.tick();
    add(A, anfrage(A));
    melder.tick();
    expect(pushes[0].data.url).toBe('/board/neon');
  });

  it('text: singular and plural', () => {
    expect(melderText(['abnahme:x'], ['abnahme:x'])).toBe('1 Abnahme wartet');
    expect(melderText(['abnahme:x', 'abnahme:y'], ['abnahme:y'])).toBe('2 Abnahmen warten (neu: 1 Abnahme)');
    expect(melderText(['entscheid:x'], ['entscheid:x'])).toBe('1 Entscheidung wartet');
    expect(melderText(['entscheid:x', 'entscheid:y', 'abnahme:z'], ['abnahme:z'])).toBe(
      '1 Abnahme, 2 Entscheidungen warten (neu: 1 Abnahme)'
    );
  });
});

describe('board-melder on the server (Web Push only, click target)', () => {
  it('board:wartet is a push event, its body is the counts text, the url must be a same-origin path', async () => {
    const { WebServer } = await import('../src/web/server.js');
    const W = WebServer as unknown as Record<string, any>;
    expect(W.PUSH_EVENT_MAP[MELDER_EVENT]).toEqual({ title: 'Board: wartet auf dich', urgency: 'info' });
    expect(W.PUSH_ONLY_EVENTS.has(MELDER_EVENT)).toBe(true);
    expect(W.pushBodyText(MELDER_EVENT, { text: '1 Abnahme wartet' }, '')).toBe('1 Abnahme wartet');
    expect(W.pushUrl('/board/neon')).toBe('/board/neon');
    expect(W.pushUrl('/board/m%C3%BChle')).toBe('/board/m%C3%BChle');
    for (const bad of [
      '//evil.test/x',
      '/\\evil',
      'https://evil.test/',
      'javascript:alert(1)',
      '/board/<x>',
      42,
      null,
    ]) {
      expect(W.pushUrl(bad)).toBeUndefined();
    }
  });
});
