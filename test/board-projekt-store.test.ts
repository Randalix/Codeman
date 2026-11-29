/**
 * @fileoverview One folder per project (Weg A, Joe 29.11.: "eigene Datei je Projekt"): card
 * protocols, copies and milestone profiles live under board/projekte/<projekt>/; a card moves
 * between projects with `moveTo`, and a crash mid-move is finished on the next start.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardInputError, BoardStore } from '../src/board/board-store.js';
import { MsInfoStore } from '../src/board/board-ms-info.js';
import { OHNE, projektDir } from '../src/board/board-paths.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';
const T3 = '8c41d2e7-3333-4333-8333-000000000003';
const K1 = '0f0f0f0f-1111-4222-8333-444455556666';
const AUTOR = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };

let dir: string;
let store: BoardStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'board-projekt-'));
  store = new BoardStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const karte = (p: string, t: string) => join(dir, 'projekte', p, 'karten', `${t}.jsonl`);
const note = (task: string, extra: Record<string, unknown> = {}) =>
  store.append({ task, station: 'notiz', text: 'x', autor: AUTOR, ...extra });

describe('board store, one folder per project', () => {
  it('a first write lands in the named project, else the service guess, else _ohne; later writes follow the card', () => {
    note(T1, { projekt: 'neon' });
    expect(existsSync(karte('neon', T1))).toBe(true);
    store.projektFor = (t) => (t === T2 ? 'landingpage' : null);
    note(T2);
    note(T3);
    expect(existsSync(karte('landingpage', T2))).toBe(true);
    expect(existsSync(karte(OHNE, T3))).toBe(true);
    // The folder is fixed at the first write: a later caller's project does not move it.
    note(T1, { projekt: 'landingpage' });
    expect(store.read(T1)).toHaveLength(2);
    expect(existsSync(karte('landingpage', T1))).toBe(false);
    expect(store.projektOf(T1)).toBe('neon');
    expect(store.tasks()).toEqual([T1, T2, T3].sort());
    expect(store.tasksIn('neon')).toEqual([T1]);
  });

  it('a plan brings its own project', () => {
    store.append({
      task: T1,
      station: 'plan',
      text: 'Neue Strecke',
      autor: null,
      plan: { abt: 'welt', projekt: 'landingpage', art: 'aufgabe' },
    } as never);
    expect(store.projektOf(T1)).toBe('landingpage');
  });

  it('a new store finds every card again from the folders (index rebuilt)', () => {
    note(T1, { projekt: 'neon' });
    note(T2, { projekt: 'landingpage' });
    const fresh = new BoardStore(dir);
    expect(fresh.projektOf(T2)).toBe('landingpage');
    expect(fresh.read(T1)).toHaveLength(1);
    expect(fresh.tasks()).toEqual([T1, T2].sort());
  });

  it('copies live in the card folder; a card with copies but no protocol yet keeps that folder', () => {
    store.projektFor = () => 'neon';
    const p = store.anhangPath(T1, K1);
    expect(p).toBe(join(dir, 'projekte', 'neon', 'dateien', T1, K1));
    mkdirSync(join(dir, 'projekte', 'neon', 'dateien', T1), { recursive: true });
    writeFileSync(p, 'abc');
    expect(store.filesBytes(T1)).toBe(3);
    // The guess changes later, the card stays where its copies are.
    store.projektFor = () => 'landingpage';
    note(T1);
    expect(store.projektOf(T1)).toBe('neon');
    // Also after a restart: the copies folder alone places the card.
    note(T2, { projekt: 'neon' });
    mkdirSync(join(dir, 'projekte', 'landingpage', 'dateien', T3), { recursive: true });
    expect(new BoardStore(dir).projektOf(T3)).toBe('landingpage');
  });

  it('moveTo: protocol and copies move, the protocol records it; the same project again changes nothing', () => {
    note(T1, { projekt: 'neon' });
    mkdirSync(join(dir, 'projekte', 'neon', 'dateien', T1), { recursive: true });
    writeFileSync(store.anhangPath(T1, K1), 'abc');
    const r = store.moveTo(T1, 'landingpage', AUTOR);
    expect(r?.entry).toMatchObject({ station: 'projekt', wechsel: { von: 'neon', nach: 'landingpage' } });
    expect(existsSync(karte('neon', T1))).toBe(false);
    expect(existsSync(karte('landingpage', T1))).toBe(true);
    expect(readdirSync(join(dir, 'projekte', 'landingpage', 'dateien', T1))).toEqual([K1]);
    expect(store.filesBytes(T1)).toBe(3);
    expect(store.read(T1).map((e) => e.station)).toEqual(['notiz', 'projekt']);
    expect(store.moveTo(T1, 'landingpage', AUTOR)).toBeNull();
    expect(store.read(T1)).toHaveLength(2);
    expect(new BoardStore(dir).projektOf(T1)).toBe('landingpage');
  });

  it('moveTo: a copies folder already at the target takes the missing files, a shared name stays', () => {
    note(T1, { projekt: 'neon' });
    const von = join(dir, 'projekte', 'neon', 'dateien', T1);
    const nach = join(dir, 'projekte', 'landingpage', 'dateien', T1);
    mkdirSync(von, { recursive: true });
    mkdirSync(nach, { recursive: true });
    writeFileSync(join(von, K1), 'alt');
    writeFileSync(join(von, 'nur-alt'), 'x');
    writeFileSync(join(nach, K1), 'neu');
    store.moveTo(T1, 'landingpage', AUTOR);
    expect(readdirSync(nach).sort()).toEqual([K1, 'nur-alt'].sort());
    expect(readFileSync(join(nach, K1), 'utf8')).toBe('neu');
    expect(readdirSync(von)).toEqual([K1]);
    expect(readFileSync(join(von, K1), 'utf8')).toBe('alt');
  });

  it('moveTo refuses a card without protocol, a bad project, a target that has the card', () => {
    expect(() => store.moveTo(T1, 'neon', AUTOR)).toThrow(BoardInputError);
    note(T1, { projekt: 'neon' });
    for (const bad of ['..', 'Neon', 'a/b', '', '-x'])
      expect(() => store.moveTo(T1, bad, AUTOR)).toThrow(BoardInputError);
    mkdirSync(join(dir, 'projekte', 'landingpage', 'karten'), { recursive: true });
    writeFileSync(karte('landingpage', T1), '');
    expect(() => store.moveTo(T1, 'landingpage', AUTOR)).toThrow(/exists/);
    expect(store.read(T1)).toHaveLength(1);
  });

  it('a crash after the move entry is finished on the next start, without a double card', () => {
    note(T1, { projekt: 'neon' });
    mkdirSync(join(dir, 'projekte', 'neon', 'dateien', T1), { recursive: true });
    writeFileSync(join(dir, 'projekte', 'neon', 'dateien', T1, K1), 'abc');
    // What moveTo writes first, then "crash": nothing renamed yet.
    const line = {
      v: 1,
      id: '9e9e9e9e-1111-4222-8333-444455556666',
      ts: '2026-11-29T10:00:00.000Z',
      task: T1,
      station: 'projekt',
      text: 'Projekt gewechselt: neon → landingpage',
      refs: [],
      autor: AUTOR,
      wechsel: { von: 'neon', nach: 'landingpage' },
    };
    appendFileSync(karte('neon', T1), `${JSON.stringify(line)}\n`);
    const fresh = new BoardStore(dir);
    expect(fresh.projektOf(T1)).toBe('landingpage');
    expect(existsSync(karte('neon', T1))).toBe(false);
    expect(existsSync(karte('landingpage', T1))).toBe(true);
    expect(fresh.filesBytes(T1)).toBe(3);
    expect(fresh.tasks()).toEqual([T1]);
  });

  it('a projekt line without its move fields is skipped, a foreign folder name is ignored', () => {
    note(T1, { projekt: 'neon' });
    appendFileSync(
      karte('neon', T1),
      `${JSON.stringify({ v: 1, id: 'x', ts: '2026-11-29T10:00:00Z', task: T1, station: 'projekt', text: 'x', refs: [], autor: null })}\n`
    );
    mkdirSync(join(dir, 'projekte', '..bad', 'karten'), { recursive: true });
    writeFileSync(join(dir, 'projekte', '..bad', 'karten', `${T2}.jsonl`), '');
    const fresh = new BoardStore(dir);
    expect(fresh.read(T1)).toHaveLength(1);
    expect(fresh.projektOf(T2)).toBeNull();
    expect(() => projektDir(dir, '..bad')).toThrow(BoardInputError);
  });

  it('milestone profiles live in their project folder', () => {
    const ms = new MsInfoStore(dir);
    ms.append({ projekt: 'neon', key: 'lv-06', joe: 'Level 6 steht.', autor: AUTOR } as never);
    expect(existsSync(join(dir, 'projekte', 'neon', 'meilensteine', 'lv-06.jsonl'))).toBe(true);
    expect(ms.kopiePath('neon', 'lv-06', K1)).toBe(join(dir, 'projekte', 'neon', 'meilensteine', 'lv-06.files', K1));
    expect(ms.keys('neon')).toEqual(['lv-06']);
  });
});

describe('old flat layout', () => {
  it('is not read, and the store warns once', () => {
    const d = mkdtempSync(join(tmpdir(), 'board-alt-'));
    try {
      writeFileSync(join(d, `${T1}.jsonl`), '');
      const warn: string[] = [];
      const orig = console.warn;
      console.warn = (m: string) => void warn.push(m);
      try {
        const s = new BoardStore(d);
        expect(s.tasks()).toEqual([]);
        s.tasks();
      } finally {
        console.warn = orig;
      }
      expect(warn).toHaveLength(1);
      expect(warn[0]).toContain('old layout');
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
