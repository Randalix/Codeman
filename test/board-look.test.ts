/**
 * @fileoverview The look stage of a point (G2a), pure parts: `seiteOf` takes `stand: "look"` (anything else is a warning
 * and the option falls away), the stage is derived from the append-only lines (offen, candidate, approval, a new candidate
 * after an approval, Joe's withdrawal; Joe's approval stays until HE takes it back, whatever the lead puts after it), and
 * an older reader (the profile, the comments, the catch-up) passes over all three kinds of line without a trace.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { seiteHatLook, seiteOf } from '../src/board/board-seite.js';
import {
  LOOK_RUECKGAENGIG_MS,
  MAX_LOOK_ZEILEN,
  MsLookStore,
  leiteLookAb,
  lookRueckgaengigErlaubt,
  parseLookZeile,
} from '../src/board/board-ms-look.js';
import { MsInfoStore } from '../src/board/board-ms-info.js';
import { MsKommentarStore, parseKommentarZeile } from '../src/board/board-ms-kommentar.js';
import { parseKommentarZeile as altParse } from './fixtures/board-ms-kommentar-e0189b01.js';

const FELDER = [{ key: 'fahrbahn' }];
const BILD = randomUUID();
const BILD2 = randomUUID();
const LEITUNG = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const JOE = { session: '', name: 'Joe' };

describe('seiteOf: kopf { stand: "look" }', () => {
  it('stand look at kopf is kept; the page carries a look', () => {
    const r = seiteOf([{ baustein: 'kopf', stand: 'look' }, { baustein: 'bilder' }], FELDER);
    expect(r.warnungen).toEqual([]);
    expect(r.seite?.[0]).toEqual({ id: 'kopf', baustein: 'kopf', stand: 'look' });
    expect(seiteHatLook(r.seite ?? [])).toBe(true);
  });
  it('another value: a warning, the option falls away, the page stays', () => {
    for (const stand of ['abgenommen', 'Look', 1, true, null, ['look']]) {
      const r = seiteOf([{ baustein: 'kopf', stand }, { baustein: 'bilder' }], FELDER);
      expect(r.warnungen, String(stand)).toHaveLength(1);
      expect(r.warnungen[0]).toMatch(/seite\[0\].*stand/);
      expect(r.seite?.[0]).toEqual({ id: 'kopf', baustein: 'kopf' });
      expect(r.seite).toHaveLength(2);
      expect(seiteHatLook(r.seite ?? [])).toBe(false);
    }
  });
  it('at another block it is ignored (no look from a `bilder` block)', () => {
    const r = seiteOf([{ baustein: 'kopf' }, { baustein: 'bilder', stand: 'look' }], FELDER);
    expect(r.seite?.[1]).toEqual({ id: 'bilder', baustein: 'bilder' });
    expect(seiteHatLook(r.seite ?? [])).toBe(false);
  });
  it('the templates carry no look', () => {
    expect(seiteHatLook(seiteOf('standard', []).seite ?? [])).toBe(false);
    expect(seiteHatLook(seiteOf('level', []).seite ?? [])).toBe(false);
  });
});

describe('the stage from the lines', () => {
  let dir: string;
  let jetzt: number;
  let store: MsLookStore;
  const pfad = (p: string, k: string) => join(dir, p, `${k}.jsonl`);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-look-'));
    jetzt = Date.parse('2026-12-01T10:00:00Z');
    store = new MsLookStore(pfad, () => new Date(jetzt));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const stand = () => store.stand('neon', 'st-1');
  const lead = (stufe: 'offen' | 'kandidat', bild?: string, text?: string) =>
    store.neu({
      projekt: 'neon',
      key: 'st-1',
      stufe,
      bild,
      bildName: bild ? 'Tunnel' : undefined,
      text,
      autor: LEITUNG,
      joe: false,
    });
  const joe = (bild = BILD, text?: string) =>
    store.neu({
      projekt: 'neon',
      key: 'st-1',
      stufe: 'abgenommen',
      bild,
      bildName: 'Tunnel',
      text,
      autor: JOE,
      joe: true,
    });
  const zurueck = (ref: string) => store.zurueck({ projekt: 'neon', key: 'st-1', ref, autor: JOE });

  it('no line: offen', () => {
    expect(stand()).toEqual({ stufe: 'offen', aktuell: null, abnahme: null, rueckgaengigBis: null });
  });
  it('a candidate: stufe kandidat with picture, name and sentence', () => {
    lead('kandidat', BILD, 'neuer Asphalt');
    const s = stand();
    expect(s.stufe).toBe('kandidat');
    expect(s.aktuell).toMatchObject({
      stufe: 'kandidat',
      bild: BILD,
      bildName: 'Tunnel',
      text: 'neuer Asphalt',
      autor: 'welt-w2',
      joe: false,
    });
    expect(s.abnahme).toBeNull();
  });
  it('Joe approves: abgenommen, carried as `abnahme`, withdrawable for 24 h', () => {
    lead('kandidat', BILD);
    const a = joe(BILD, 'passt');
    const s = stand();
    expect(s.stufe).toBe('abgenommen');
    expect(s.abnahme).toMatchObject({ id: a.id, bild: BILD, text: 'passt', joe: true });
    expect(s.rueckgaengigBis).toBe(new Date(jetzt + LOOK_RUECKGAENGIG_MS).toISOString());
  });
  it('a new candidate after an approval: stufe kandidat, the approval stays (W)', () => {
    const a = joe(BILD);
    lead('kandidat', BILD2);
    const s = stand();
    expect(s.stufe).toBe('kandidat');
    expect(s.aktuell?.bild).toBe(BILD2);
    expect(s.abnahme?.id).toBe(a.id);
    expect(s.abnahme?.bild).toBe(BILD);
  });
  it('approval → offen (lead): stufe offen, the approval stays in the derivation (W)', () => {
    const a = joe(BILD);
    lead('offen');
    const s = stand();
    expect(s.stufe).toBe('offen');
    expect(s.abnahme?.id).toBe(a.id);
    // Joe's withdrawal afterwards takes it away: the stage is offen with no approval
    zurueck(a.id);
    expect(stand()).toMatchObject({ stufe: 'offen', abnahme: null });
  });
  it("approval → candidate → offen: the approval stays; Joe's withdrawal removes it (W)", () => {
    const a = joe(BILD);
    lead('kandidat', BILD2);
    lead('offen');
    expect(stand()).toMatchObject({ stufe: 'offen', abnahme: { id: a.id } });
    zurueck(a.id);
    const s = stand();
    expect(s.abnahme).toBeNull();
    expect(s.stufe).toBe('offen');
  });
  it('the lead cannot take an approval away: no line of the lead removes it', () => {
    const a = joe(BILD);
    // a `look-zurueck` written by anybody but Joe (joe !== true) is no valid line at all
    const z = {
      v: 1,
      art: 'look-zurueck',
      id: randomUUID(),
      ts: new Date(jetzt).toISOString(),
      projekt: 'neon',
      key: 'st-1',
      ref: a.id,
      autor: LEITUNG,
      joe: false,
    };
    mkdirSync(dirname(pfad('neon', 'st-1')), { recursive: true });
    appendFileSync(pfad('neon', 'st-1'), `${JSON.stringify(z)}\n`);
    expect(parseLookZeile(JSON.stringify(z), 'neon', 'st-1')).toBeNull();
    expect(stand().abnahme?.id).toBe(a.id);
  });
  it('a withdrawal of a candidate line does nothing (only approvals are withdrawn)', () => {
    const k = lead('kandidat', BILD);
    zurueck(k.id);
    expect(stand()).toMatchObject({ stufe: 'kandidat' });
  });
  it('after a withdrawal the stage falls back to the newest line that is left', () => {
    lead('kandidat', BILD);
    const a = joe(BILD);
    zurueck(a.id);
    expect(stand()).toMatchObject({ stufe: 'kandidat', abnahme: null });
  });
  it('the 24 hours: after them `rueckgaengigBis` is null, the approval stays', () => {
    const a = joe(BILD);
    jetzt += LOOK_RUECKGAENGIG_MS + 1;
    expect(stand()).toMatchObject({ stufe: 'abgenommen', abnahme: { id: a.id }, rueckgaengigBis: null });
  });
  it('a reaction of the lead ends the withdrawal period (any later line of another author)', () => {
    const a = joe(BILD);
    expect(lookRueckgaengigErlaubt(store.zeilen('neon', 'st-1'), a.id, jetzt).ok).toBe(true);
    lead('offen');
    const r = lookRueckgaengigErlaubt(store.zeilen('neon', 'st-1'), a.id, jetzt);
    expect(r).toMatchObject({ ok: false, code: 409 });
    expect(stand().rueckgaengigBis).toBeNull();
  });
  it('withdrawal rules: unknown id 404, a candidate line 404, twice 409, not the newest 409, late 409', () => {
    const a1 = joe(BILD);
    const a2 = joe(BILD2);
    const z = () => store.zeilen('neon', 'st-1');
    expect(lookRueckgaengigErlaubt(z(), randomUUID(), jetzt)).toMatchObject({ ok: false, code: 404 });
    expect(lookRueckgaengigErlaubt(z(), a1.id, jetzt)).toMatchObject({ ok: false, code: 409 });
    expect(lookRueckgaengigErlaubt(z(), a2.id, jetzt).ok).toBe(true);
    zurueck(a2.id);
    expect(lookRueckgaengigErlaubt(z(), a2.id, jetzt)).toMatchObject({
      ok: false,
      code: 409,
      grund: 'schon zurückgezogen',
    });
    jetzt += LOOK_RUECKGAENGIG_MS + 1;
    expect(lookRueckgaengigErlaubt(z(), a1.id, jetzt)).toMatchObject({ ok: false, code: 409 });
  });
  it('a candidate or an approval without a picture is no line; text of one line, at most 300', () => {
    expect(() => store.neu({ projekt: 'neon', key: 'st-1', stufe: 'kandidat', autor: LEITUNG, joe: false })).toThrow();
    expect(() => lead('kandidat', BILD, 'a\nb')).toThrow();
    expect(() => lead('kandidat', BILD, 'x'.repeat(301))).toThrow();
    expect(() => lead('kandidat', BILD, 'x'.repeat(300))).not.toThrow();
    const roh = {
      v: 1,
      art: 'look',
      id: randomUUID(),
      ts: 'x',
      projekt: 'neon',
      key: 'st-1',
      stufe: 'kandidat',
      autor: LEITUNG,
    };
    expect(parseLookZeile(JSON.stringify(roh), 'neon', 'st-1')).toBeNull();
  });
  it('a full file is an error (409 as `full`), never a silent drop', () => {
    for (let i = 0; i < MAX_LOOK_ZEILEN; i++) lead('offen');
    expect(() => lead('offen')).toThrow(/look lines/);
  });
  it('no inheritance: the stage of a point is its own file; an approval at the parent changes no child', () => {
    store.neu({ projekt: 'neon', key: 'st-eltern', stufe: 'abgenommen', bild: BILD, autor: JOE, joe: true });
    expect(store.stand('neon', 'st-eltern').stufe).toBe('abgenommen');
    expect(store.stand('neon', 'st-kind')).toEqual({
      stufe: 'offen',
      aktuell: null,
      abnahme: null,
      rueckgaengigBis: null,
    });
    // and the pure derivation knows no other point's lines
    expect(leiteLookAb([], jetzt).stufe).toBe('offen');
  });
});

describe('the way back: an older build over a file with the three look lines', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-look-alt-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("the profile reader, the comment reader (today's and the pinned old one) skip all three lines: no exception, no info, no comment", () => {
    const ms = new MsInfoStore(dir);
    const kk = new MsKommentarStore((p, k) => ms.dateiPfad(p, k));
    const look = new MsLookStore((p, k) => ms.dateiPfad(p, k));
    const a = look.neu({
      projekt: 'neon',
      key: 'st-1',
      stufe: 'abgenommen',
      bild: BILD,
      bildName: 'Tunnel',
      text: 'passt',
      autor: JOE,
      joe: true,
    });
    look.neu({ projekt: 'neon', key: 'st-1', stufe: 'kandidat', bild: BILD2, autor: LEITUNG, joe: false });
    look.gemeldet({ projekt: 'neon', key: 'st-1', ref: a.id, an: [LEITUNG.session] });
    look.zurueck({ projekt: 'neon', key: 'st-1', ref: a.id, autor: JOE });
    const zeilen = readFileSync(ms.dateiPfad('neon', 'st-1'), 'utf8').split('\n').filter(Boolean);
    expect(zeilen).toHaveLength(4);
    expect(ms.read('neon', 'st-1')).toEqual([]);
    expect(kk.alle('neon', 'st-1')).toEqual([]);
    for (const z of zeilen) {
      expect(parseKommentarZeile(z, 'neon', 'st-1')).toBeNull();
      expect(altParse(z, 'neon', 'st-1')).toBeNull();
    }
  });
  it('mixed with real lines the others read as before, and the look reader skips theirs', () => {
    const ms = new MsInfoStore(dir);
    const kk = new MsKommentarStore((p, k) => ms.dateiPfad(p, k));
    const look = new MsLookStore((p, k) => ms.dateiPfad(p, k));
    kk.neu({
      projekt: 'neon',
      key: 'st-1',
      text: 'Zu hell',
      typ: 'kommentar',
      anker: { teil: 'merkmal', ref: 'licht' },
      autor: JOE,
      joe: true,
    });
    look.neu({ projekt: 'neon', key: 'st-1', stufe: 'offen', autor: LEITUNG, joe: false });
    expect(kk.alle('neon', 'st-1')).toHaveLength(1);
    expect(look.zeilen('neon', 'st-1')).toHaveLength(1);
  });
});
