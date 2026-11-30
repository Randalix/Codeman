/**
 * @fileoverview The board's index (Stufe 1, Block 7; tests F6–F9): bezug → decisions, Joe's
 * clicks and answers on the cards, relations; current after every write; memory only (no index.json);
 * the profile's "entscheide" section; an automatic candidate never reads as Joe's click.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { BoardStore } from '../src/board/board-store.js';
import { EntscheidStore } from '../src/board/board-entscheide.js';
import { PunktStore } from '../src/board/board-punkte.js';
import { BoardIndex } from '../src/board/board-index.js';

const T1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const T2 = 'bbbbbbbb-2222-4222-8222-222222222222';
const TW = 'cccccccc-3333-4333-8333-333333333333';
const W = { session: 'dddddddd-4444-4444-8444-444444444444', name: 'welt-w2' };

describe('BoardIndex', () => {
  let dir: string;
  let store: BoardStore;
  let ent: EntscheidStore;
  let punkte: PunktStore;
  let index: BoardIndex;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-index-'));
    store = new BoardStore(dir);
    store.projektFor = () => 'neon';
    ent = new EntscheidStore(dir);
    punkte = new PunktStore(dir);
    index = new BoardIndex({ store, entscheide: ent, punkte }, dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const seed = () => {
    ent.append('neon', {
      datum: '2026-11-20',
      wortlaut: 'Ampel bleibt rot',
      art: 'entscheidung',
      quelle: 'mailbox:abc',
      bezug: ['ms:lv-06'],
      belegt: true,
      herkunft: 'session',
      erfasstVon: W,
    });
    ent.append('neon', {
      datum: '2026-11-21',
      wortlaut: 'joe_ok (Tag in Taskwarrior)',
      art: 'entscheidung',
      quelle: `tw:${TW}`,
      bezug: ['ms:lv-06'],
      belegt: false,
      herkunft: 'import',
      erfasstVon: null,
    });
    // T1 sits under lv-06 by its milestone entry; T2 only by a relation in force.
    store.append({
      task: T1,
      station: 'meilenstein',
      text: 'Meilenstein lv-06',
      meilenstein: { key: 'lv-06' },
      autor: W,
    });
    store.append({
      task: T1,
      station: 'nachbessern',
      text: 'Kante flackert',
      autor: null,
      klick: { quelle: 'api', weg: 'lokal' },
    });
    store.append({ task: T2, station: 'notiz', text: 'erste Notiz', autor: W });
    punkte.addBeziehung(
      'neon',
      {
        von: `karte:${T2}`,
        nach: 'punkt:lv-06',
        art: 'bezieht_sich_auf',
        herkunft: 'agent',
        quelle: null,
        warum: null,
      },
      W
    );
  };

  it('F6: bezug ms:lv-06 lists decisions, clicks and relations; a new write shows on the next read', () => {
    seed();
    const list = index.zu('neon', 'ms:lv-06');
    const arten = list.map((e) => `${e.art}:${e.text}`);
    expect(arten).toEqual(
      expect.arrayContaining([
        'entscheid:Ampel bleibt rot',
        'entscheid:joe_ok (Tag in Taskwarrior)',
        'klick:Kante flackert',
        `beziehung:karte:${T2} bezieht_sich_auf punkt:lv-06`,
      ])
    );
    const klick = list.find((e) => e.art === 'klick')!;
    // K7: the click came from a local caller (api), not the board UI.
    expect(klick).toMatchObject({ task: T1, herkunft: 'api', automatisch: false, ueber: `karte:${T1}` });
    expect(klick.quelle).toBe('api · lokal');
    // The card itself carries its click without "ueber".
    expect(index.zu('neon', `karte:${T1}`).find((e) => e.art === 'klick')?.ueber).toBeUndefined();
    // A click on T2 (related by the relation) lands under lv-06 at once.
    store.append({
      task: T2,
      station: 'nachbessern',
      text: 'Farbe zu blass',
      autor: null,
      klick: { quelle: 'browser-ui', weg: 'domain' },
    });
    expect(index.zu('neon', 'ms:lv-06').map((e) => e.text)).toContain('Farbe zu blass');
    // stelle:/punkt: name the same point.
    expect(index.zu('neon', 'punkt:lv-06')).toEqual(index.zu('neon', 'ms:lv-06'));
  });

  it('F7/K1: the index lives in memory only; an index.json on disk (even a forged one) is ignored', () => {
    seed();
    const first = index.zu('neon', 'ms:lv-06');
    const file = join(dir, 'projekte', 'neon', 'index.json');
    expect(existsSync(file)).toBe(false);
    const fake = {
      v: 1,
      fp: 'x',
      bezug: {
        'punkt:lv-06': [
          {
            art: 'klick',
            id: 'f',
            ts: '2099-01-01T00:00:00.000Z',
            text: 'gefälscht',
            herkunft: 'joe',
            automatisch: false,
          },
        ],
      },
    };
    writeFileSync(file, JSON.stringify(fake));
    expect(new BoardIndex({ store, entscheide: ent, punkte }, dir).zu('neon', 'ms:lv-06')).toEqual(first);
    // A write: the next read rebuilds.
    store.append({ task: T1, station: 'nachbessern', text: 'noch einmal', autor: null });
    expect(index.zu('neon', 'ms:lv-06').map((e) => e.text)).toContain('noch einmal');
  });

  it('a relation that is only a proposal is listed but does not pull the card in', () => {
    store.append({ task: T2, station: 'nachbessern', text: 'Farbe', autor: null });
    punkte.addBeziehung(
      'neon',
      {
        von: `karte:${T2}`,
        nach: 'punkt:lv-06',
        art: 'bezieht_sich_auf',
        herkunft: 'berechnet',
        quelle: 'skript',
        warum: null,
      },
      null
    );
    const list = index.zu('neon', 'ms:lv-06');
    expect(list.map((e) => e.art)).toEqual(['beziehung']);
    expect(list[0]).toMatchObject({ automatisch: true, belegt: false });
  });

  it('F9: a TW candidate reads "automatisch erfasst, Quelle tw:<uuid>", never as a click by Joe', () => {
    seed();
    const src = readFileSync(join(__dirname, '../src/web/public/board-steckbrief-ui.js'), 'utf8');
    const box: Record<string, unknown> = { CodemanApp: { prototype: {} } };
    vm.runInNewContext(`${src}\nthis.boardIndexHerkunft = boardIndexHerkunft;`, box);
    const her = box.boardIndexHerkunft as (e: unknown) => { cls: string; label: string; warn: string | null };
    const list = index.zu('neon', 'ms:lv-06');
    const tw = her(list.find((e) => e.quelle === `tw:${TW}`));
    expect(tw.label).toBe(`automatisch erfasst, Quelle tw:${TW}`);
    expect(tw.cls).toBe('auto');
    expect(tw.label).not.toMatch(/Joe|Klick/);
    expect(tw.warn).toBe('Vorschlag, unbelegt');
    const klick = her(list.find((e) => e.art === 'klick'));
    expect(klick.cls).toBe('joe');
    expect(klick.label).toContain('Board-Klick von Joe');
    expect(klick.warn).toBe('nicht über die Oberfläche');
    expect(her(list.find((e) => e.text === 'Ampel bleibt rot')).label).toBe(
      'von einer Session erfasst, Quelle mailbox:abc'
    );
  });
});

describe('BoardIndex: a changed answer', () => {
  it("only the valid answer of a question stands in the card's list (the replaced line is dropped)", () => {
    const dir = mkdtempSync(join(tmpdir(), 'board-index-'));
    try {
      const store = new BoardStore(dir);
      store.projektFor = () => 'neon';
      const index = new BoardIndex({ store, entscheide: new EntscheidStore(dir), punkte: new PunktStore(dir) }, dir);
      const frage = store.append({
        task: T1,
        station: 'entscheidung',
        text: 'Welche Farbe?',
        entscheidung: {
          optionen: [
            { key: 'a', text: 'Blau' },
            { key: 'b', text: 'Schwarz' },
          ],
        },
        autor: W,
      }).entry;
      const klick = { quelle: 'browser-ui' as const, weg: 'lokal' as const };
      const a1 = store.append({
        task: T1,
        station: 'entschieden',
        text: 'Blau',
        ref: frage.id,
        wahl: { option: 'a', text: 'Blau' },
        autor: null,
        klick,
      }).entry;
      expect(
        index
          .zu('neon', `karte:${T1}`)
          .filter((e) => e.art === 'board-entscheidung')
          .map((e) => e.text)
      ).toEqual(['Blau']);
      const a2 = store.append({
        task: T1,
        station: 'entschieden',
        text: 'Schwarz',
        ref: frage.id,
        aendert: a1.id,
        wahl: { option: 'b', text: 'Schwarz' },
        autor: null,
        klick,
      }).entry;
      const liste = index.zu('neon', `karte:${T1}`).filter((e) => e.art === 'board-entscheidung');
      expect(liste.map((e) => [e.id, e.text])).toEqual([[a2.id, 'Schwarz']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
