/**
 * @fileoverview The project map (board-map.ts): Taskwarrior milestones first (tag meilenstein,
 * depends), board.json and the board entry as the provisional source, areas by department,
 * arrows, finished cards.
 */
import { describe, expect, it } from 'vitest';
import { deriveProjectMap, latestMilestoneEntry, type MapKarte } from '../src/board/board-map.js';
import { loadProjectMap, type BoardProject } from '../src/board/board-projects.js';
import type { TwTask } from '../src/board/tw-source.js';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4222-8333-444455556666`;
const MS = 'aaaaaaaa-1111-4222-8333-444455556666';

const projekt = (raw: Record<string, unknown>): BoardProject => ({
  key: 'neon',
  name: 'Neon Getaway',
  koordinator: null,
  gf: null,
  twProjekt: 'neon',
  ordner: [],
  abteilungen: ['welt', 'gameplay'],
  ...loadProjectMap(raw),
});

const P = projekt({
  bereiche: [
    {
      key: 'welt',
      name: 'Welt',
      farbe: '#4ade80',
      abteilungen: ['welt'],
      baut_auf: ['level', { nach: 'release', quelle: 'BM', abgeleitet: true }],
    },
    { key: 'level', name: 'Level L1–L14', baut_auf: ['release', 'gibtsnicht'] },
    { key: 'polizei', name: 'Polizei', abteilungen: ['gameplay'] },
    { key: 'release', name: 'Release' },
  ],
  meilensteine: [
    { key: 'l6-10', bereich: 'level', name: 'Strecken L6–L10', status: 'offen', quelle: 'API 1a874519' },
    { key: 'l1-5', bereich: 'level', name: 'Strecken L1–L5', status: 'fertig' },
    { key: 'respekt', bereich: 'polizei', name: 'Polizei respektiert Verkehr', tw: MS },
    { key: 'kaputt', bereich: 'gibtsnicht' },
  ],
  release_pfad: ['l1-5', 'l6-10', 'nix'],
});

const karte = (n: number, extra: Partial<MapKarte> = {}): MapKarte => ({
  task: U(n),
  title: `Karte ${n}`,
  category: 'run',
  abt: 'welt',
  meilensteinEintrag: null,
  depends: [],
  ...extra,
});

describe('board.json project map', () => {
  it('reads areas, arrows only between known areas, milestones only in known areas', () => {
    expect(P.bereiche.map((b) => b.key)).toEqual(['welt', 'level', 'polizei', 'release']);
    expect(P.bereiche[0].bautAuf).toEqual([
      { nach: 'level', quelle: null, abgeleitet: false },
      { nach: 'release', quelle: 'BM', abgeleitet: true },
    ]);
    expect(P.bereiche[1].bautAuf.map((a) => a.nach)).toEqual(['release']);
    expect(P.meilensteine.map((m) => m.key)).toEqual(['l6-10', 'l1-5', 'respekt']);
    expect(P.releasePfad).toEqual(['l1-5', 'l6-10']);
  });
});

describe('deriveProjectMap', () => {
  it('vorläufig: board entry places a card, others sit by department, unknown ones under ohne Bereich', () => {
    const m = deriveProjectMap({
      projekt: P,
      karten: [
        karte(1, { meilensteinEintrag: { key: 'l6-10', folgt: [U(2)], autor: 'koord', ts: 't' } }),
        karte(2),
        karte(3, { abt: 'gameplay', category: 'wait' }),
        karte(4, { abt: 'ui' }),
      ],
      twMeilensteine: null,
      twErledigt: { state: 'nicht-unterstuetzt', tasks: [], fetchedAt: null, tage: 14 },
      boardErledigt: [{ task: U(9), title: 'Alt', ts: '2026-11-28T10:00:00Z' }],
    });
    expect(m.quelle).toBe('vorlaeufig');
    expect(m.zuordnung[U(1)]).toEqual({ meilenstein: 'l6-10', bereich: 'level', herkunft: 'board' });
    const level = m.bereiche.find((b) => b.key === 'level')!;
    expect(level.meilensteine.find((x) => x.key === 'l6-10')).toMatchObject({
      karten: [U(1)],
      vorlaeufig: true,
      herkunft: 'board.json',
    });
    expect(level.zaehler.meilensteineFertig).toBe(1);
    expect(m.bereiche.find((b) => b.key === 'welt')!.ohneMeilenstein).toEqual([U(2)]);
    expect(m.bereiche.find((b) => b.key === 'polizei')!).toMatchObject({
      ohneMeilenstein: [U(3)],
      zaehler: { wartet: 1 },
    });
    expect(m.ohneBereich.karten).toEqual([U(4)]);
    expect(m.pfeile).toEqual([{ von: U(2), nach: U(1), art: 'folgt', herkunft: 'board' }]);
    expect(m.erledigt).toEqual({
      state: 'nur-board',
      tage: 14,
      karten: [{ task: U(9), title: 'Alt', end: '2026-11-28T10:00:00Z' }],
    });
  });

  it('Taskwarrior: a milestone depends on its cards and wins over the board entry; done when all are done', () => {
    const ms: TwTask = {
      uuid: MS,
      description: 'Respekt',
      status: 'pending',
      tags: ['meilenstein'],
      depends: [U(1), U(5)],
    };
    const free: TwTask = { uuid: U(7), description: 'Heli', status: 'pending', tags: ['meilenstein'], depends: [U(2)] };
    const base = {
      projekt: P,
      karten: [
        karte(1, { meilensteinEintrag: { key: 'l6-10', folgt: [], autor: 'k', ts: 't' } }),
        karte(2, { depends: [U(1)] }),
      ],
      twMeilensteine: [ms, free],
      boardErledigt: [],
    };
    let m = deriveProjectMap({ ...base, twErledigt: { state: 'ok', tasks: [], fetchedAt: 1, tage: 14 } });
    expect(m.quelle).toBe('tw');
    expect(m.zuordnung[U(1)]).toEqual({ meilenstein: 'respekt', bereich: 'polizei', herkunft: 'tw' });
    const respekt = m.bereiche.find((b) => b.key === 'polizei')!.meilensteine[0];
    expect(respekt).toMatchObject({
      key: 'respekt',
      herkunft: 'tw',
      vorlaeufig: false,
      status: 'offen',
      karten: [U(1)],
      unbekannt: 1,
    });
    // A TW milestone board.json does not place is shown under "ohne Bereich", named by TW.
    expect(m.ohneBereich.meilensteine).toMatchObject([{ key: `tw-${U(7).slice(0, 8)}`, name: 'Heli', karten: [U(2)] }]);
    expect(m.pfeile).toEqual([{ von: U(1), nach: U(2), art: 'braucht', herkunft: 'tw' }]);
    // Every dependency done → the milestone is done, even while TW still has it open.
    const doneTasks: TwTask[] = [U(1), U(5)].map((u) => ({
      uuid: u,
      description: 'x',
      status: 'completed',
      tags: ['problem'],
    }));
    m = deriveProjectMap({ ...base, twErledigt: { state: 'ok', tasks: doneTasks, fetchedAt: 1, tage: 14 } });
    expect(m.bereiche.find((b) => b.key === 'polizei')!.meilensteine[0].status).toBe('fertig');
    expect(m.erledigt.state).toBe('ok');
    expect(m.erledigt.karten.map((k) => k.task)).toEqual([U(1), U(5)]);
  });

  it('latestMilestoneEntry: the newest key and the newest folgt, each may come alone', () => {
    const e = (meilenstein: { key?: string | null; folgt?: string[] }, ts: string) => ({
      station: 'meilenstein',
      meilenstein,
      autor: { name: 'k' },
      ts,
    });
    expect(latestMilestoneEntry([])).toBeNull();
    expect(
      latestMilestoneEntry([e({ key: 'a', folgt: [U(1)] }, '1'), e({ key: 'b' }, '2'), e({ folgt: [U(2)] }, '3')])
    ).toEqual({
      key: 'b',
      folgt: [U(2)],
      autor: 'k',
      ts: '2',
    });
    expect(latestMilestoneEntry([e({ key: 'a' }, '1'), e({ key: null }, '2')])?.key).toBeNull();
  });
});
