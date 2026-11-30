/**
 * @fileoverview The evening list names "Stimmt so" clicks (Review v4a, W3): its own part "Text
 * bestätigt: <Thema>, …" with the origin like a click, a push even when only those happened, no
 * push when both are empty, nothing from a line without quelle browser-ui.
 */
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../src/board/board-store.js';
import { Abendliste, formatListe, sammleStimmt, type StimmtEintrag } from '../src/board/board-abendliste.js';
import type { StimmtZeile } from '../src/board/board-punkte.js';

const KOORD = 'kkkkkkkk-neon';
const at = (d: string, hm: string) => {
  const [y, m, day] = d.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  return new Date(y, m - 1, day, h, mi, 0, 0);
};
const zeile = (knoten: string, when: Date, extra: Partial<StimmtZeile> = {}): StimmtZeile => ({
  v: 1,
  ts: when.toISOString(),
  knoten,
  nutzer: 'joe',
  fassung: 'f',
  quelle: 'browser-ui',
  weg: 'domain',
  ...extra,
});

describe('sammleStimmt', () => {
  const namen = (k: string) => ({ 'punkt:gegen': 'Gegenverkehr', 'punkt:slalom': 'Brems-Slalom' })[k] ?? '';
  it('the window (von, bis], oldest first, over projects; a line without browser-ui is skipped', () => {
    const r = sammleStimmt(
      [
        {
          projekt: 'neon',
          name: namen,
          zeilen: [
            zeile('punkt:slalom', at('2026-11-30', '12:00')),
            zeile('punkt:gegen', at('2026-11-30', '10:00'), { weg: 'lokal' }),
            zeile('punkt:gegen', at('2026-11-29', '20:00')), // before the window
            zeile('punkt:gegen', at('2026-11-30', '11:00'), { quelle: undefined }), // no quelle
            { ...zeile('punkt:gegen', at('2026-11-30', '11:30')), quelle: 'api' as never }, // another origin
          ],
        },
        { projekt: 'x', name: () => 'Anderes', zeilen: [zeile('punkt:a', at('2026-11-30', '21:00'))] }, // exactly bis: inside
      ],
      at('2026-11-29', '21:00'),
      at('2026-11-30', '21:00')
    );
    expect(r.map((x) => [x.projekt, x.name, x.weg ?? null])).toEqual([
      ['neon', 'Gegenverkehr', 'lokal'],
      ['neon', 'Brems-Slalom', 'domain'],
      ['x', 'Anderes', 'domain'],
    ]);
  });
});

describe('formatListe with "Stimmt so"', () => {
  const stimmt = (name: string, weg?: 'domain' | 'lokal'): StimmtEintrag => ({
    projekt: 'neon',
    knoten: 'punkt:x',
    name,
    ts: '2026-11-30T10:00:00.000Z',
    quelle: 'browser-ui',
    ...(weg ? { weg } : {}),
  });
  const klick = {
    task: 't1',
    art: 'abnahme' as const,
    ts: '2026-11-30T10:00:00.000Z',
    quelle: 'browser-ui' as const,
    weg: 'domain' as const,
    projekt: 'neon',
  };

  it('its own part with the origin like a click; "Heute" when it is the only part', () => {
    expect(formatListe([], () => '', [], undefined, [stimmt('Gegenverkehr', 'domain')])).toBe(
      'Heute Text bestätigt: Gegenverkehr'
    );
    expect(formatListe([], () => '', [], undefined, [stimmt('Gegenverkehr', 'lokal'), stimmt('Slalom')])).toBe(
      'Heute Text bestätigt: Gegenverkehr (Oberfläche, lokal), Slalom (Oberfläche, Weg unbekannt)'
    );
    expect(formatListe([klick], () => 'Kegel', [], undefined, [stimmt('Gegenverkehr', 'domain')])).toBe(
      'Heute abgenommen: Kegel · Text bestätigt: Gegenverkehr'
    );
    expect(formatListe([], () => '', [], '27.11.', [stimmt('G', 'domain')])).toBe('Seit 27.11. Text bestätigt: G');
  });
});

describe('Abendliste with "Stimmt so"', () => {
  let dir: string;
  let clock: Date;
  let pushes: string[];
  let posts: { to: string; text: string }[];
  let eintraege: StimmtEintrag[];
  const build = () =>
    new Abendliste({
      store: new BoardStore(dir),
      config: () => ({}),
      titel: () => '',
      koordinatorId: (p) => (p === 'neon' ? KOORD : null),
      post: (to, text) => void posts.push({ to, text }),
      push: (_e, d) => void pushes.push(String(d.text)),
      root: dir,
      now: () => clock,
      stimmt: (von, bis) =>
        eintraege.filter((x) => Date.parse(x.ts) > von.getTime() && Date.parse(x.ts) <= bis.getTime()),
    });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-abend-stimmt-'));
    pushes = [];
    posts = [];
    eintraege = [];
    clock = at('2026-11-30', '21:00');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('only "Stimmt so" clicks: one push and the coordinator\'s copy', () => {
    eintraege = [
      {
        projekt: 'neon',
        knoten: 'punkt:g',
        name: 'Gegenverkehr',
        ts: at('2026-11-30', '10:00').toISOString(),
        quelle: 'browser-ui',
        weg: 'domain',
      },
    ];
    const r = build().tick();
    expect(r).toMatchObject({ art: 'gesendet', klicks: 0, stimmt: 1 });
    expect(pushes).toEqual(['Heute Text bestätigt: Gegenverkehr']);
    expect(posts).toEqual([{ to: KOORD, text: '[Board-Abendliste] Heute Text bestätigt: Gegenverkehr' }]);
  });

  it('neither a click nor a "Stimmt so" in the window: no push, no mail', () => {
    eintraege = [
      {
        projekt: 'neon',
        knoten: 'punkt:g',
        name: 'G',
        ts: at('2026-11-29', '20:00').toISOString(),
        quelle: 'browser-ui',
        weg: 'domain',
      },
    ];
    expect(build().tick().art).toBe('leer');
    expect(pushes).toEqual([]);
    expect(posts).toEqual([]);
  });

  it('without the extension nothing changes (a board without topics)', () => {
    const l = new Abendliste({
      store: new BoardStore(dir),
      config: () => ({}),
      titel: () => '',
      koordinatorId: () => null,
      post: () => undefined,
      push: () => undefined,
      root: dir,
      now: () => clock,
    });
    expect(l.tick().art).toBe('leer');
  });
});
