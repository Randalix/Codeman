/**
 * @fileoverview Board data for Stufe 1 going live (downstream, Randalix fork; plan §10 and the
 * notes on points). Library behind `scripts/board/stufe1-einrichten.mjs`.
 *
 *   - board.json: `leitung` per area (session names from the GF's list; an area that already
 *     names another lead is a STOPP) and `abendliste: "21:00"` when not set.
 *   - punkte.jsonl: the 19 zones of the map as points of kind `stelle` (the base set), and,
 *     unless switched off, ONE point "Absturzstellen (Karten-Audit 29.11.)" with the 61 crash
 *     spots as sub-points, each with its `zustand` from the audit report.
 *
 * Plan first (every deviation stops, nothing is written), then write. A second run writes
 * nothing: board.json stays byte-equal and setPunkt skips unchanged points. Points are written
 * as Joe (autor null), the folders are always passed in: no default, never the live store by
 * accident. The caller (the live script) runs it while the service is stopped.
 */

import { chmodSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { loadProjects } from './board-projects.js';
import { normalizePunkt, PunktStore, startPunkte, type PunktInput, type PunktNorm } from './board-punkte.js';
import type { BoardConfig } from './tw-source.js';

export class EinrichtenStopp extends Error {}

export const ABSTURZ_KEY = 'absturzstellen-karten-audit-2026-11-29';
export const ABSTURZ_NAME = 'Absturzstellen (Karten-Audit 29.11.)';

export interface Stelle {
  key: string;
  name: string;
  ort: { x: number; y: number };
  karte: string;
  quelle: string;
  status?: string;
}

/** `{ "<projekt>": { "<bereich>": "<session name>" } }` */
export type Leitungen = Record<string, Record<string, string>>;

export interface BoardJsonPlan {
  text: string;
  aenderungen: string[];
}

/** board.json with the leads and the evening list; STOPP when an area names another lead. */
export function planeBoardJson(roh: string, leitungen: Leitungen): BoardJsonPlan {
  let cfg: Record<string, unknown>;
  try {
    cfg = JSON.parse(roh) as Record<string, unknown>;
  } catch {
    throw new EinrichtenStopp('board.json is not valid JSON');
  }
  const aenderungen: string[] = [];
  const projekte = (cfg.projekte ?? {}) as Record<string, { bereiche?: { key?: string; leitung?: string | null }[] }>;
  for (const [p, je] of Object.entries(leitungen)) {
    const bereiche = projekte[p]?.bereiche;
    if (!Array.isArray(bereiche)) throw new EinrichtenStopp(`board.json: project ${p} has no areas`);
    for (const [bk, name] of Object.entries(je)) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) throw new EinrichtenStopp(`lead for ${p}/${bk}: not a session name`);
      const b = bereiche.find((x) => x.key === bk);
      if (!b) throw new EinrichtenStopp(`board.json: project ${p} has no area ${bk}`);
      if (b.leitung === name) continue;
      if (b.leitung) throw new EinrichtenStopp(`board.json: ${p}/${bk} already names lead ${b.leitung}, not ${name}`);
      b.leitung = name;
      aenderungen.push(`${p}/${bk}: leitung ${name}`);
    }
  }
  if (cfg.abendliste === undefined) {
    cfg.abendliste = '21:00';
    aenderungen.push('abendliste 21:00');
  }
  return { text: aenderungen.length ? `${JSON.stringify(cfg, null, 2)}\n` : roh, aenderungen };
}

function stellen(roh: string, name: string, mitStatus: boolean): Stelle[] {
  let d: unknown;
  try {
    d = JSON.parse(roh);
  } catch {
    throw new EinrichtenStopp(`${name}: not valid JSON`);
  }
  if (!Array.isArray(d) || !d.length) throw new EinrichtenStopp(`${name}: expected a non-empty list`);
  const keys = new Set<string>();
  for (const s of d as Stelle[]) {
    if (!s || typeof s.key !== 'string' || keys.has(s.key)) throw new EinrichtenStopp(`${name}: missing or double key`);
    keys.add(s.key);
    if (mitStatus && s.status !== 'offen' && s.status !== 'behoben')
      throw new EinrichtenStopp(`${name}: ${s.key} has status ${String(s.status)} (offen|behoben)`);
  }
  return d as Stelle[];
}

/** The points in write order (a parent before its children). */
export function planeStellen(zonenRoh: string, absturzRoh: string | null, bereich: string): PunktInput[] {
  const out: PunktInput[] = stellen(zonenRoh, 'zones', false).map((s) => ({
    key: s.key,
    art: 'stelle',
    name: s.name,
    bereich,
    ort: { x: s.ort?.x, y: s.ort?.y, karte: s.karte },
    quelle: s.quelle,
  }));
  if (absturzRoh !== null) {
    const list = stellen(absturzRoh, 'crash spots', true);
    out.push({
      key: ABSTURZ_KEY,
      art: 'punkt',
      name: ABSTURZ_NAME,
      bereich,
      quelle: `Karten-Audit 29.11., ${list.length} Stellen`,
    });
    for (const s of list)
      out.push({
        key: s.key,
        art: 'stelle',
        name: s.name,
        eltern: ABSTURZ_KEY,
        ort: { x: s.ort?.x, y: s.ort?.y, karte: s.karte },
        zustand: s.status,
        quelle: s.quelle,
      });
  }
  return out;
}

export interface EinrichtenPlan {
  boardJson: BoardJsonPlan;
  punkte: { norm: PunktNorm; neu: boolean; geaendert: boolean }[];
}

export interface EinrichtenInput {
  daten: string;
  boardJson: string;
  leitungen: Leitungen;
  zonen: string;
  absturz: string | null;
  projekt: string;
  bereich: string;
}

/** Check everything against board.json (as it will be) and the points there; writes nothing. */
export function planeEinrichten(x: EinrichtenInput): EinrichtenPlan {
  const boardJson = planeBoardJson(readFileSync(x.boardJson, 'utf8'), x.leitungen);
  const cfg = JSON.parse(boardJson.text) as BoardConfig;
  const p = loadProjects(cfg).list.find((q) => q.key === x.projekt);
  if (!p) throw new EinrichtenStopp(`board.json: no project ${x.projekt}`);
  const bereiche = p.bereiche.map((b) => b.key);
  if (!bereiche.includes(x.bereich)) throw new EinrichtenStopp(`board.json: no area ${x.bereich} in ${x.projekt}`);
  const store = new PunktStore(x.daten);
  const start = startPunkte(p);
  // Planned points count for the parent check as if written.
  const punkte = [...store.punkte(x.projekt, start)];
  const out: EinrichtenPlan['punkte'] = [];
  for (const input of planeStellen(
    readFileSync(x.zonen, 'utf8'),
    x.absturz === null ? null : readFileSync(x.absturz, 'utf8'),
    x.bereich
  )) {
    const n = normalizePunkt(input, { bereiche, punkte });
    if ('error' in n) throw new EinrichtenStopp(`point ${String(input.key)}: ${n.error}`);
    const alt = punkte.find((q) => q.key === n.key);
    const geaendert =
      !!alt &&
      JSON.stringify([alt.art, alt.name, alt.bereich, alt.eltern, alt.ort, alt.zustand, alt.quelle]) !==
        JSON.stringify([n.art, n.name, n.bereich, n.eltern, n.ort, n.zustand, n.quelle]);
    out.push({ norm: n, neu: !alt, geaendert });
    if (!alt) punkte.push({ ...n, autor: null, ts: '', aus: 'punkte' } as (typeof punkte)[number]);
  }
  return { boardJson, punkte: out };
}

export function planText(plan: EinrichtenPlan): string {
  const neu = plan.punkte.filter((p) => p.neu).length;
  const geaendert = plan.punkte.filter((p) => p.geaendert).length;
  const lines = [
    `board.json: ${plan.boardJson.aenderungen.length ? plan.boardJson.aenderungen.join('; ') : 'nichts zu tun'}`,
    `Punkte: ${plan.punkte.length} geplant, ${neu} neu, ${geaendert} geändert, ${plan.punkte.length - neu - geaendert} schon da`,
  ];
  if (geaendert)
    lines.push(`STOPP im echten Lauf: ${geaendert} Punkt(e) weichen von der Datei ab und würden zurückgesetzt`);
  const abs = plan.punkte.filter((p) => p.norm.eltern === ABSTURZ_KEY);
  if (abs.length) {
    const z = (s: string) => abs.filter((p) => p.norm.zustand === s).length;
    lines.push(`Absturzstellen: ${abs.length} (offen ${z('offen')}, behoben ${z('behoben')})`);
  } else lines.push('Absturzstellen: aus');
  return lines.join('\n');
}

/** Plan, then write board.json (tmp + rename) and the points. Returns the plan. */
export function fuehreEinrichtenAus(x: EinrichtenInput): EinrichtenPlan {
  const plan = planeEinrichten(x);
  // Nachprüfung N5: a point that differs from the file was changed after it was set up (a lead
  // marked a crash site fixed, say). Never reset it silently: stop before writing anything.
  const geaendert = plan.punkte.filter((q) => q.geaendert).map((q) => q.norm.key);
  if (geaendert.length)
    throw new EinrichtenStopp(
      `${geaendert.length} point(s) differ from the file and would be reset: ${geaendert.slice(0, 10).join(', ')}${geaendert.length > 10 ? ', …' : ''}`
    );
  if (plan.boardJson.aenderungen.length) {
    // Nachprüfung N6: the new file keeps the old one's mode (board.json may be 0600).
    const mode = statSync(x.boardJson).mode & 0o777;
    const tmp = `${x.boardJson}.stufe1-tmp`;
    writeFileSync(tmp, plan.boardJson.text, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, x.boardJson);
  }
  const cfg = JSON.parse(plan.boardJson.text) as BoardConfig;
  const p = loadProjects(cfg).list.find((q) => q.key === x.projekt)!;
  const store = new PunktStore(x.daten);
  const start = startPunkte(p);
  for (const { norm, neu } of plan.punkte) if (neu) store.setPunkt(x.projekt, norm, null, start);
  return plan;
}
