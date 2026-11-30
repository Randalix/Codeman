/**
 * @fileoverview Catch-up of level comments at server start (L1b2 A, Review L1b K1): what goes back into the bundle and
 * what never does, exactly one report over two starts, undo after the catch-up, one place in the bundle per comment,
 * the limit with its warning, an unreadable point is skipped.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsInfoStore } from '../src/board/board-ms-info.js';
import { MsKommentarStore } from '../src/board/board-ms-kommentar.js';
import { NACHLEGEN_MAX, PunktKommentarMailer } from '../src/board/board-punkt-kommentar-mailer.js';

const JOE = { session: '', name: 'Joe' };
const ANKER = { teil: 'karte' as const, m: 9 };

describe('catch-up at start', () => {
  let dir: string;
  let ms: MsInfoStore;
  let jetzt = Date.now();
  let kk: MsKommentarStore;
  const sent: [string, string][] = [];
  const warnungen: [string, string][] = [];
  const mailer = (punkte: string[] = ['lv-07']) =>
    new PunktKommentarMailer({
      kommentare: kk,
      eintraege: () => [],
      empfaenger: () => ({ id: 'lead', name: 'lead', nudge: false }),
      send: (s, t) => (sent.push([s, t]), 'm'),
      debounceMs: 0,
      now: () => jetzt,
      projekte: () => ['neon'],
      punkte: () => punkte,
      bereichVon: async () => 'level',
      warnen: (p, t) => warnungen.push([p, t]),
    });
  const neu = (typ: 'kommentar' | 'aenderung' | 'hinweis' = 'kommentar', joe = true, key = 'lv-07') =>
    kk.neu({
      projekt: 'neon',
      key,
      text: 'Tunnel heller',
      typ,
      anker: ANKER,
      autor: joe ? JOE : { session: 'x', name: 'gp' },
      joe,
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-nachlegen-'));
    ms = new MsInfoStore(dir);
    jetzt = Date.now();
    kk = new MsKommentarStore(
      (p, k) => ms.dateiPfad(p, k),
      () => new Date(jetzt)
    );
    sent.length = 0;
    warnungen.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('an open comment younger than 24 h is reported exactly once, with the note', async () => {
    neu('aenderung');
    const m = mailer();
    expect(await m.nachlegen()).toEqual({ gelegt: 1, zuViele: 0 });
    expect(m.tick().sent).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0][1]).toContain('(nachgesendet nach Neustart)');
    expect(sent[0][1]).toContain('Änderungswunsch');
    // the line is written after sending (A3)
    expect(kk.alle('neon', 'lv-07')[0].gemeldetAn).toEqual(['lead']);
  });

  it('nothing for: reported, older than 24 h, taken back, with a status, a hint, a lead-written entry', async () => {
    const gemeldet = neu();
    kk.gemeldet({ projekt: 'neon', key: 'lv-07', ref: gemeldet.id, an: ['x'] });
    const zurueck = neu();
    kk.status({ projekt: 'neon', key: 'lv-07', ref: zurueck.id, status: 'zurueckgezogen', autor: JOE, joe: true });
    const mitStatus = neu();
    kk.status({
      projekt: 'neon',
      key: 'lv-07',
      ref: mitStatus.id,
      status: 'gesehen',
      autor: { session: 'x', name: 'gp' },
      joe: false,
    });
    neu('hinweis', false);
    jetzt -= 25 * 3_600_000;
    neu();
    jetzt += 25 * 3_600_000;
    const m = mailer();
    expect(await m.nachlegen()).toEqual({ gelegt: 0, zuViele: 0 });
    expect(m.tick().sent).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('A4: a reported line with an: [] (nobody reachable) counts as reported', async () => {
    const k = neu();
    kk.gemeldet({ projekt: 'neon', key: 'lv-07', ref: k.id, an: [], grund: 'keine Leitung, keine GF' });
    expect((await mailer().nachlegen()).gelegt).toBe(0);
  });

  it('two starts in a row: one report', async () => {
    neu();
    const eins = mailer();
    await eins.nachlegen();
    eins.tick();
    const zwei = mailer();
    expect((await zwei.nachlegen()).gelegt).toBe(0);
    zwei.tick();
    expect(sent).toHaveLength(1);
  });

  it('undo after the catch-up: the comment drops out of the bundle, nothing is sent', async () => {
    const z = neu();
    const m = mailer();
    await m.nachlegen();
    kk.status({ projekt: 'neon', key: 'lv-07', ref: z.id, status: 'zurueckgezogen', autor: JOE, joe: true });
    expect(m.zurueckgezogen(kk.finde('neon', 'lv-07', z.id)!).art).toBe('entfernt');
    expect(m.tick().sent).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('A1: a kid goes into the bundle once, also when Joe writes it while the pass runs', async () => {
    const z = neu();
    const m = mailer();
    m.melden('neon', 'lv-07', 'level', z.id); // the normal way
    expect((await m.nachlegen()).gelegt).toBe(0); // already waiting
    m.melden('neon', 'lv-07', 'level', z.id, true); // and a second time
    expect(m.tick().sent).toHaveLength(1);
    expect(sent[0][1]).not.toContain('nachgesendet');
  });

  it('at most 200 per start: the rest is only counted and the GF gets the number', async () => {
    for (let i = 0; i < NACHLEGEN_MAX + 5; i++) neu('kommentar', true, i % 2 ? 'lv-07' : 'lv-08');
    const m = mailer(['lv-07', 'lv-08']);
    expect(await m.nachlegen()).toEqual({ gelegt: NACHLEGEN_MAX, zuViele: 5 });
    expect(warnungen).toHaveLength(1);
    expect(warnungen[0][0]).toBe('neon');
    expect(warnungen[0][1]).toContain('5 weitere');
  });

  it('an unreadable point is skipped and the pass goes on', async () => {
    neu();
    const m = mailer(['kein key!', 'lv-07']);
    expect((await m.nachlegen()).gelegt).toBe(1);
  });
});
