/**
 * @fileoverview Paket S1, the units: `standMischen` (named fields replace, `-` clears, the rest is taken over, "unchanged" is
 * detected), `standFeldTs` (each field's own time from the chain of lines), `helferVon` (add minus weg, by name, case-insensitive),
 * the helper line at the reader (a malformed one is dropped, a station the reader does not know is dropped and the neighbours stay:
 * the way back, at today's reader, no copy of an old store), and the age of each field in the Stand box (jsdom).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { standFeldTs, standMischen } from '../src/board/board-stand.js';
import { BoardStore, helferVon, parseEntryLine, type BoardEntry } from '../src/board/board-store.js';

const T = '3f2a91c0-1111-4111-8111-000000000001';
const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const stand = (i: number, felder: Record<string, string>): BoardEntry =>
  ({
    v: 1,
    id: String(i),
    ts: `2026-12-03T10:0${i}:00.000Z`,
    task: T,
    station: 'stand',
    text: 'x',
    refs: [],
    autor: A,
    stand: felder,
  }) as never;

describe('standMischen', () => {
  const alt = { fertig: 'A', laeuft: 'B', naechstes: 'C' };
  it('named fields replace, "-" clears, the rest is taken over', () => {
    expect(standMischen(alt, { laeuft: 'B2' }).felder).toEqual({ fertig: 'A', laeuft: 'B2', naechstes: 'C' });
    expect(standMischen(alt, { naechstes: '-' }).felder).toEqual({ fertig: 'A', laeuft: 'B' });
    expect(standMischen(alt, { wartet: 'Grafik' }).felder).toEqual({ ...alt, wartet: 'Grafik' });
  });
  it('without an older line the named fields are the line; an empty or blank value counts as clearing', () => {
    expect(standMischen(null, { laeuft: 'x' }).felder).toEqual({ laeuft: 'x' });
    expect(standMischen(alt, { fertig: ' ' }).felder).toEqual({ laeuft: 'B', naechstes: 'C' });
  });
  it('unchanged is detected after the merge; clearing everything is `leer`', () => {
    expect(standMischen(alt, { laeuft: 'B' }).geaendert).toBe(false);
    expect(standMischen(alt, { laeuft: 'B', fertig: 'A' }).geaendert).toBe(false);
    expect(standMischen(alt, { laeuft: 'B2' }).geaendert).toBe(true);
    expect(standMischen(alt, { fertig: '-', laeuft: '-', naechstes: '-' }).leer).toBe(true);
    expect(standMischen(null, { laeuft: 'x' }).geaendert).toBe(true);
  });
});

describe('standFeldTs', () => {
  it('each field has the time of the line in which its value became what it is; a carried-over value keeps its time', () => {
    const t = standFeldTs([
      stand(1, { fertig: 'A', laeuft: 'B' }),
      stand(2, { fertig: 'A', laeuft: 'B2', naechstes: 'C' }),
    ]);
    expect(t.fertig).toBe('2026-12-03T10:01:00.000Z');
    expect(t.laeuft).toBe('2026-12-03T10:02:00.000Z');
    expect(t.naechstes).toBe('2026-12-03T10:02:00.000Z');
  });
  it('a cleared field has no time; set again it has the newest; lines of other stations and empty lines are ignored', () => {
    const e = [
      stand(1, { fertig: 'A', laeuft: 'B' }),
      stand(2, { laeuft: 'B' }),
      stand(3, { fertig: 'A', laeuft: 'B' }),
    ];
    expect(standFeldTs(e.slice(0, 2)).fertig).toBeUndefined();
    expect(standFeldTs(e).fertig).toBe('2026-12-03T10:03:00.000Z');
    expect(standFeldTs(e).laeuft).toBe('2026-12-03T10:01:00.000Z');
    expect(standFeldTs([{ ...e[0], station: 'befund' } as never])).toEqual({});
    expect(standFeldTs([])).toEqual({});
  });
});

describe('helferVon', () => {
  const h = (i: number, art: 'add' | 'weg', name: string): BoardEntry =>
    ({
      v: 1,
      id: String(i),
      ts: `2026-12-03T10:0${i}:00.000Z`,
      task: T,
      station: 'helfer',
      text: name,
      refs: [],
      autor: A,
      helfer: { art, name },
    }) as never;
  it('add minus weg, by name without regard to case, in the order they came', () => {
    expect(helferVon([h(1, 'add', 'qa-w1'), h(2, 'add', 'x-w2'), h(3, 'add', 'QA-W1'), h(4, 'weg', 'X-W2')])).toEqual([
      'qa-w1',
    ]);
    expect(helferVon([h(1, 'weg', 'nie'), h(2, 'add', 'a')])).toEqual(['a']);
    expect(helferVon([])).toEqual([]);
  });
});

describe('the helper line at the reader (the way back)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-s1-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const zeile = (extra: Record<string, unknown>) =>
    JSON.stringify({
      v: 1,
      id: crypto.randomUUID(),
      ts: '2026-12-03T10:00:00.000Z',
      task: T,
      station: 'helfer',
      text: 'Helfer',
      refs: [],
      autor: A,
      ...extra,
    });

  it('a valid line is read; a malformed one is dropped by the reader', () => {
    expect(parseEntryLine(zeile({ helfer: { art: 'add', name: 'qa-w1' } }), T)!.helfer).toEqual({
      art: 'add',
      name: 'qa-w1',
    });
    for (const bad of [
      {},
      { helfer: { art: 'x', name: 'a' } },
      { helfer: { art: 'add', name: '' } },
      { helfer: { art: 'add', name: 'x'.repeat(65) } },
      { helfer: 'a' },
    ])
      expect(parseEntryLine(zeile(bad), T), JSON.stringify(bad)).toBeNull();
  });
  it('a station the reader does not know is dropped and the neighbours stay (a reader before S1 treats `helfer` this way)', () => {
    const store = new BoardStore(dir);
    store.append({ task: T, station: 'befund', text: 'davor', autor: A } as never);
    const datei = (function find(d: string): string {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) {
          const r = find(p);
          if (r) return r;
        } else if (e.name.includes(T)) return p;
      }
      return '';
    })(dir);
    expect(datei).not.toBe('');
    appendFileSync(datei, `${zeile({ station: 'zukunftsstation', helfer: { art: 'add', name: 'x' } })}\n`);
    store.append({ task: T, station: 'befund', text: 'danach', autor: A } as never);
    expect(parseEntryLine(zeile({ station: 'zukunftsstation' }), T)).toBeNull();
    expect(store.read(T).map((e) => e.text)).toEqual(['davor', 'danach']);
  });
  it('a helper line is no flow node, no owner and no activity', async () => {
    const store = new BoardStore(dir);
    store.append({
      task: T,
      station: 'helfer',
      text: 'Helfer: x',
      helfer: { art: 'add', name: 'x' },
      autor: A,
    } as never);
    const { NO_FLOW_STATION_SET } = await import('../src/board/board-store.js');
    expect(NO_FLOW_STATION_SET.has('helfer')).toBe(true);
  });
  it('the helper station takes only its own shape; `helfer` on another station is refused', () => {
    const store = new BoardStore(dir);
    expect(() => store.append({ task: T, station: 'helfer', text: 'x', autor: A } as never)).toThrow(/helfer/);
    expect(() =>
      store.append({ task: T, station: 'befund', text: 'x', helfer: { art: 'add', name: 'a' }, autor: A } as never)
    ).toThrow(/only with the station helfer/);
  });
});

describe('the Stand box: each field says when it changed (K1)', () => {
  const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
  const ts = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const box = (anzeige: Record<string, unknown>) => {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
    const win = dom.window as any;
    win.matchMedia = () => ({ matches: false });
    win.eval(
      `class CodemanApp {}\n${['board-ui.js', 'board-stand-ui.js'].map(pub).join('\n')}\nwindow.__App = CodemanApp;`
    );
    const app = Object.create(win.__App.prototype);
    return app._boardStandBlockEl({ standAnzeige: anzeige }) as HTMLElement;
  };
  const basis = {
    stand: { fertig: 'Rampe', laeuft: 'Ampeln' },
    notiz: null,
    quelle: 'stand',
    ts: ts(1),
    von: 'w2',
    alterStufe: 'neutral',
    hinweis: null,
    zeile: 'Läuft: Ampeln',
  };
  it('a small age behind each field that has one; none without the data (older server)', () => {
    const mit = box({ ...basis, feldTs: { fertig: ts(30), laeuft: ts(0.1) } });
    expect(mit.querySelector('dd[data-feld="fertig"] .pb-stand-alter')!.textContent).toMatch(
      /vor 1 Tag|vor 30 h|vor 1 d/
    );
    expect(mit.querySelector('dd[data-feld="laeuft"] .pb-stand-alter')!.textContent).toBe('von gerade eben');
    const ohne = box(basis);
    expect(ohne.querySelector('.pb-stand-alter')).toBeNull();
    expect(ohne.querySelector('dd[data-feld="fertig"]')!.textContent).toBe('Rampe');
  });
});
