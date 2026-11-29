/**
 * @fileoverview Board data for Stufe 1 going live (board-einrichten.ts and
 * scripts/board/stufe1-einrichten.mjs): leads and evening list in board.json, zones as points,
 * crash spots under one parent (switchable), probe writes nothing, a second run writes nothing,
 * an area with another lead is a STOPP.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ABSTURZ_KEY,
  EinrichtenStopp,
  fuehreEinrichtenAus,
  planeEinrichten,
  type EinrichtenInput,
} from '../src/board/board-einrichten.js';
import { PunktStore, startPunkte } from '../src/board/board-punkte.js';
import { loadProjects } from '../src/board/board-projects.js';

const BOARD_JSON = {
  koordinator: 'x',
  projekte: {
    neon: {
      name: 'Neon',
      bereiche: [
        { key: 'welt', name: 'Welt' },
        { key: 'level', name: 'Level' },
      ],
      meilensteine: [{ key: 'lv-06', name: 'Level 6', bereich: 'level' }],
    },
  },
  taskwarrior: { argv: ['/fake'] },
};
const ZONEN = [
  { key: 'zone-z1', name: 'Z1 Tor', ort: { x: -624, y: 196 }, karte: 'nk_konzept', quelle: 'roads z1' },
  { key: 'zone-z2', name: 'Z2 Deck', ort: { x: -180, y: 214 }, karte: 'nk_konzept', quelle: 'roads z2' },
];
const ABSTURZ = [
  {
    key: 'absturz-a1-1',
    name: 'A1-1 Kante',
    ort: { x: 1, y: 2 },
    karte: 'nk_konzept',
    quelle: 'audit A1-1',
    status: 'behoben',
  },
  {
    key: 'absturz-a1-2',
    name: 'A1-2 Kante',
    ort: { x: 3, y: 4 },
    karte: 'nk_konzept',
    quelle: 'audit A1-2',
    status: 'offen',
  },
];

describe('Stufe 1 einrichten', () => {
  let dir: string;
  let x: EinrichtenInput;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-einr-'));
    writeFileSync(join(dir, 'board.json'), JSON.stringify(BOARD_JSON));
    writeFileSync(join(dir, 'zonen.json'), JSON.stringify(ZONEN));
    writeFileSync(join(dir, 'absturz.json'), JSON.stringify(ABSTURZ));
    x = {
      daten: join(dir, 'board'),
      boardJson: join(dir, 'board.json'),
      leitungen: { neon: { level: 'gameplay-leitung', welt: 'welt-leitung' } },
      zonen: join(dir, 'zonen.json'),
      absturz: join(dir, 'absturz.json'),
      projekt: 'neon',
      bereich: 'welt',
    };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const punkte = () => {
    const p = loadProjects(JSON.parse(readFileSync(x.boardJson, 'utf8'))).list[0];
    return new PunktStore(x.daten).punkte('neon', startPunkte(p)).filter((q) => q.aus === 'punkte');
  };

  it('probe writes nothing; the real run sets leads, evening list, zones and crash spots; again writes nothing', () => {
    const vorher = readFileSync(x.boardJson, 'utf8');
    const plan = planeEinrichten(x);
    expect(plan.boardJson.aenderungen).toEqual([
      'neon/level: leitung gameplay-leitung',
      'neon/welt: leitung welt-leitung',
      'abendliste 21:00',
    ]);
    expect(plan.punkte.filter((p) => p.neu)).toHaveLength(5);
    expect(readFileSync(x.boardJson, 'utf8')).toBe(vorher);
    expect(existsSync(join(x.daten, 'projekte', 'neon', 'punkte.jsonl'))).toBe(false);

    fuehreEinrichtenAus(x);
    const cfg = JSON.parse(readFileSync(x.boardJson, 'utf8'));
    expect(cfg.abendliste).toBe('21:00');
    expect(cfg.projekte.neon.bereiche.map((b: { leitung?: string }) => b.leitung)).toEqual([
      'welt-leitung',
      'gameplay-leitung',
    ]);
    expect(cfg.taskwarrior).toEqual({ argv: ['/fake'] });
    const ps = punkte();
    expect(ps.find((p) => p.key === 'zone-z1')).toMatchObject({
      art: 'stelle',
      bereich: 'welt',
      eltern: null,
      ort: { x: -624, y: 196, karte: 'nk_konzept' },
      autor: null,
    });
    expect(ps.find((p) => p.key === ABSTURZ_KEY)).toMatchObject({
      art: 'punkt',
      name: 'Absturzstellen (Karten-Audit 29.11.)',
    });
    expect(ps.find((p) => p.key === 'absturz-a1-2')).toMatchObject({
      art: 'stelle',
      eltern: ABSTURZ_KEY,
      bereich: 'welt',
      zustand: 'offen',
    });

    const json = readFileSync(x.boardJson, 'utf8');
    const file = join(x.daten, 'projekte', 'neon', 'punkte.jsonl');
    const lines = readFileSync(file, 'utf8');
    const again = fuehreEinrichtenAus(x);
    expect(again.boardJson.aenderungen).toEqual([]);
    expect(again.punkte.every((p) => !p.neu && !p.geaendert)).toBe(true);
    expect(readFileSync(x.boardJson, 'utf8')).toBe(json);
    expect(readFileSync(file, 'utf8')).toBe(lines);
  });

  it('N5/N6: a point changed after setup stops the run (nothing reset); board.json keeps its mode', () => {
    chmodSync(x.boardJson, 0o600);
    fuehreEinrichtenAus(x);
    expect(statSync(x.boardJson).mode & 0o777).toBe(0o600);
    new PunktStore(x.daten).setPunkt(
      'neon',
      { ...punkte().find((p) => p.key === 'absturz-a1-2')!, zustand: 'behoben' } as never,
      null,
      []
    );
    const vorher = readFileSync(join(x.daten, 'projekte', 'neon', 'punkte.jsonl'), 'utf8');
    expect(
      planeEinrichten(x)
        .punkte.filter((p) => p.geaendert)
        .map((p) => p.norm.key)
    ).toEqual(['absturz-a1-2']);
    expect(() => fuehreEinrichtenAus(x)).toThrow(EinrichtenStopp);
    expect(readFileSync(join(x.daten, 'projekte', 'neon', 'punkte.jsonl'), 'utf8')).toBe(vorher);
  });

  it('the switch leaves the crash spots out', () => {
    fuehreEinrichtenAus({ ...x, absturz: null });
    expect(punkte().map((p) => p.key)).toEqual(['zone-z1', 'zone-z2']);
  });

  it('STOPP: another lead already named, unknown area, bad status, double key; nothing written', () => {
    const cfg = structuredClone(BOARD_JSON) as typeof BOARD_JSON & {
      projekte: { neon: { bereiche: { key: string; name: string; leitung?: string }[] } };
    };
    cfg.projekte.neon.bereiche[1].leitung = 'jemand-anders';
    writeFileSync(x.boardJson, JSON.stringify(cfg));
    expect(() => fuehreEinrichtenAus(x)).toThrow(/already names lead jemand-anders/);
    writeFileSync(x.boardJson, JSON.stringify(BOARD_JSON));
    expect(() => planeEinrichten({ ...x, leitungen: { neon: { gibtsnicht: 'a' } } })).toThrow(EinrichtenStopp);
    writeFileSync(x.absturz, JSON.stringify([{ ...ABSTURZ[0], status: 'bleibt-vielleicht' }]));
    expect(() => fuehreEinrichtenAus(x)).toThrow(/status/);
    writeFileSync(x.absturz, JSON.stringify([ABSTURZ[0], ABSTURZ[0]]));
    expect(() => fuehreEinrichtenAus(x)).toThrow(/double key/);
    expect(readFileSync(x.boardJson, 'utf8')).toBe(JSON.stringify(BOARD_JSON));
    expect(existsSync(join(x.daten, 'projekte', 'neon', 'punkte.jsonl'))).toBe(false);
  });

  it('the script: probe, echt, switch required, exit codes', () => {
    const lt = join(dir, 'leitungen.json');
    writeFileSync(lt, JSON.stringify(x.leitungen));
    const run = (...a: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', resolve('scripts/board/stufe1-einrichten.mjs'), ...a], {
        encoding: 'utf8',
        env: { ...process.env, BOARD_UMZUG_SRC: '1' },
      });
    const base = ['--daten', x.daten, '--board-json', x.boardJson, '--leitungen', lt, '--zonen', x.zonen];
    expect(run(...base, '--probe').status).toBe(2);
    const mtime = statSync(x.boardJson).mtimeMs;
    const probe = run(...base, '--absturz', x.absturz, '--probe');
    expect(probe.status, probe.stderr).toBe(0);
    expect(probe.stdout).toContain('Absturzstellen: 2 (offen 1, behoben 1)');
    expect(statSync(x.boardJson).mtimeMs).toBe(mtime);
    const echt = run(...base, '--ohne-absturz', '--echt');
    expect(echt.status, echt.stderr).toBe(0);
    expect(echt.stdout).toContain('Absturzstellen: aus');
    writeFileSync(lt, JSON.stringify({ neon: { level: 'anders' } }));
    const stopp = run(...base, '--ohne-absturz', '--echt');
    expect(stopp.status).toBe(1);
    expect(stopp.stderr).toContain('STOPP');
  });
});
