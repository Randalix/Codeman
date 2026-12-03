/**
 * @fileoverview Work per point (F2, Paket C-1): the working light `arbeitsAmpel` (one value per card, every row of the table,
 * the precedence: a question for Joe beats everything, approval beats the status; a card without a head goes by its category),
 * the same inputs as the age chip, and on the card the light comes from `card.wartet` ("Für dich"'s source), not from the flow.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AMPEL_REIHE, arbeitsAmpel, type AmpelEingabe } from '../src/board/board-stand.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { loadProjects } from '../src/board/board-projects.js';
import { TwSource } from '../src/board/tw-source.js';

const an = (over: Partial<AmpelEingabe> = {}) =>
  arbeitsAmpel({ status: 'aktiv', tags: [], category: 'run', wartetAufJoe: false, ...over });

describe('arbeitsAmpel: every row of the table', () => {
  it.each([
    [{ status: 'aktiv' as const, category: 'ok' }, 'abgenommen', 'abgenommen'],
    [{ status: 'geparkt' as const }, 'geparkt', 'geparkt'],
    [{ status: 'fertig' as const }, 'fertig', 'fertig'],
    [{ status: 'wartet' as const }, 'wartet', 'wartet'],
    [{ status: 'aktiv' as const }, 'in_arbeit', 'in Arbeit'],
    [{ status: 'neu' as const }, 'geplant', 'geplant'],
  ])('with a head: %j', (eingabe, wert, text) => {
    expect(an(eingabe)).toEqual({ wert, text });
  });
  it.each([
    ['plan', 'geplant', 'geplant'],
    ['run', 'in_arbeit', 'in Arbeit'],
    ['stuck', 'haengt', 'hängt'],
    ['wait', 'wartet_joe', 'wartet auf Joe'],
    ['ok', 'abgenommen', 'abgenommen'],
  ])('a Taskwarrior card without a head, category %s', (category, wert, text) => {
    expect(an({ status: null, category })).toEqual({ wert, text });
  });
  it('a question for Joe (card.wartet): waits for Joe', () => {
    expect(an({ wartetAufJoe: true })).toEqual({ wert: 'wartet_joe', text: 'wartet auf Joe' });
  });
  it('a card without a head whose category is wait but has no open question in card.wartet still waits for Joe', () => {
    expect(an({ status: null, category: 'wait', wartetAufJoe: false }).wert).toBe('wartet_joe');
  });
  it('the tag wartet_joe: "angehalten" (the chip\'s word), for any status that is not finished or parked', () => {
    for (const status of ['aktiv', 'neu', 'wartet'] as const)
      expect(an({ status, tags: ['wartet_joe'] })).toEqual({ wert: 'wartet', text: 'angehalten' });
    expect(an({ status: 'fertig', tags: ['wartet_joe'] }).wert).toBe('fertig');
    expect(an({ status: 'geparkt', tags: ['wartet_joe'] }).wert).toBe('geparkt');
  });
  it('never "wartet auf Joe" from the status or the tag alone', () => {
    for (const o of [{ status: 'wartet' as const }, { tags: ['wartet_joe'] }])
      expect(an(o).wert).not.toBe('wartet_joe');
  });
});

describe('precedence', () => {
  it('a question for Joe beats an approved card, a planned one, every status', () => {
    for (const status of ['neu', 'aktiv', 'wartet', 'fertig', 'geparkt'] as const)
      expect(an({ status, wartetAufJoe: true }).wert).toBe('wartet_joe');
    expect(an({ category: 'ok', wartetAufJoe: true }).wert).toBe('wartet_joe');
    expect(an({ status: null, category: 'ok', wartetAufJoe: true }).wert).toBe('wartet_joe');
  });
  it('approval (category ok) beats the status', () => {
    for (const status of ['neu', 'aktiv', 'wartet', 'fertig', 'geparkt'] as const)
      expect(an({ status, category: 'ok' }).wert).toBe('abgenommen');
  });
  it('parked and finished beat waiting and working; the tag does not beat them', () => {
    expect(an({ status: 'geparkt', tags: ['wartet_joe'] }).wert).toBe('geparkt');
    expect(an({ status: 'fertig', tags: ['wartet_joe'] }).wert).toBe('fertig');
  });
});

describe('the order of the list', () => {
  it('waits for Joe, in work, stuck, waiting, planned, then the rest', () => {
    expect(AMPEL_REIHE).toEqual([
      'wartet_joe',
      'in_arbeit',
      'haengt',
      'wartet',
      'geplant',
      'abgenommen',
      'fertig',
      'geparkt',
    ]);
  });
  it('every value of the light is in the list', () => {
    const werte = new Set([
      an({ wartetAufJoe: true }).wert,
      an({ category: 'ok' }).wert,
      an({ status: 'geparkt' }).wert,
      an({ status: 'fertig' }).wert,
      an({ status: 'wartet' }).wert,
      an().wert,
      an({ status: 'neu' }).wert,
      an({ status: null, category: 'stuck' }).wert,
    ]);
    for (const w of werte) expect(AMPEL_REIHE).toContain(w);
    expect(werte.size).toBe(AMPEL_REIHE.length);
  });
});

describe('on the card (card()): the light comes from card.wartet', () => {
  const T = '3f2a91c0-1111-4111-8111-000000000001';
  const A = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
  let dir: string;
  let store: BoardStore;
  let service: BoardService;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-ampel-'));
    store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    service = new BoardService(
      store,
      tw,
      () => [],
      Date.now,
      () => loadProjects({ projekte: { neon: { name: 'N', abteilungen: ['welt'] } } } as never)
    );
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const kopf = (status?: string) => {
    store.append({
      task: T,
      station: 'karte',
      text: 'K',
      autor: A,
      projekt: 'neon',
      karte: { titel: 'Kegel', abt: 'welt', art: 'task' },
    });
    if (status) store.append({ task: T, station: 'status', text: status, autor: A, status: { wert: status } } as never);
  };
  const frage = () =>
    store.append({
      task: T,
      station: 'entscheidung',
      text: 'Welche Spur?',
      autor: A,
      entscheidung: {
        optionen: [
          { key: 'a', text: 'A' },
          { key: 'b', text: 'B' },
        ],
      },
    } as never);
  const genehmigt = () => {
    const b = store.append({
      task: T,
      station: 'beleg',
      text: 'B',
      autor: A,
      refs: [{ art: 'datei', host: 'h', pfad: '/x/a.mp4' }],
    }).entry;
    const q = store.append({
      task: T,
      station: 'anfrage',
      text: 'Q',
      autor: A,
      anfrage: { aenderung: 'Neu', frage: 'Passt es?' },
    } as never).entry;
    store.append({
      task: T,
      station: 'abnahme',
      text: 'ok',
      autor: null,
      anfrageId: q.id,
      beleg: b.id,
      klick: { quelle: 'browser-ui' },
    } as never);
  };
  const karte = () => service.card(T, null, store.read(T));

  it('an active card without a question: in work', () => {
    kopf('aktiv');
    expect(karte().ampel.wert).toBe('in_arbeit');
  });
  it('an approved card (category ok) is approved', () => {
    kopf('aktiv');
    genehmigt();
    const c = karte();
    expect(c.category).toBe('ok');
    expect(c.ampel.wert).toBe('abgenommen');
  });
  it('W1: an approved card with an open question waits for Joe (card.wartet), not "approved"', () => {
    kopf('aktiv');
    genehmigt();
    frage();
    const c = karte();
    expect(c.category).toBe('ok');
    expect(c.wartet).not.toBeNull();
    expect(c.ampel).toEqual({ wert: 'wartet_joe', text: 'wartet auf Joe' });
  });
  it('a planned card (status neu) with an open question waits for Joe', () => {
    kopf('neu');
    frage();
    expect(karte().ampel.wert).toBe('wartet_joe');
  });
  it('a card without a head: the category decides (run → in work)', () => {
    store.append({ task: T, station: 'ursache', text: 'U', autor: A });
    expect(karte().ampel.wert).toBe('in_arbeit');
  });
  it('the light and the age chip read the same inputs: a stopped card has no chip and says "angehalten"', () => {
    kopf('aktiv');
    store.append({ task: T, station: 'tags', text: 't', autor: A, tags: { add: ['wartet_joe'], del: [] } } as never);
    const c = karte();
    expect(c.ampel).toEqual({ wert: 'wartet', text: 'angehalten' });
    expect(c.standAnzeige.hinweis).toBe('angehalten');
    expect(c.standAnzeige.alterStufe).toBeNull();
  });
});
