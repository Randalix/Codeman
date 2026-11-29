/**
 * @fileoverview Projects on the Plan Board (downstream, Randalix fork).
 *
 * Every card belongs to exactly one project. board.json:
 *
 *   { "projekte": {
 *       "neon":        { "name": "Neon Getaway", "koordinator": "<session id or name>",
 *                        "tw_projekt": "neon", "ordner": ["Neon Getaway", "neon_build"],
 *                        "abteilungen": ["welt", …] },
 *       "landingpage": { "name": "Landing Page", "koordinator": "…" } },
 *     "standard": "neon" }
 *
 * The old single format (`koordinator`/`gf` at the top) still reads: it is project `neon`.
 * A Taskwarrior task belongs to the project whose `tw_projekt` prefixes its TW project
 * (`neon.welt` → neon); a task no project claims falls to the standard project, marked unclear.
 * A plan carries its project from creation. Coordinators never cross projects: a card's
 * assignment, copy and annotation fallback use its own project's coordinator, or nobody.
 */

import type { BoardConfig } from './tw-source.js';

export interface BoardProject {
  key: string;
  name: string;
  koordinator: string | null;
  gf: string | null;
  /** Taskwarrior project prefix (`neon` covers `neon.*`), or null while Taskwarrior has none. */
  twProjekt: string | null;
  /** Working-directory fragments of the project's agents (assign list pre-filter). */
  ordner: string[];
  abteilungen: string[];
}

export interface BoardProjects {
  list: BoardProject[];
  standard: string;
  /** board.json names no usable `projekte` (old single format or none): everything behaves as before projects. */
  legacy: boolean;
}

export const KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;

/** Neon's departments and folders, used when board.json names none (and for the old format). */
export const NEON_DEFAULTS = {
  name: 'Neon Getaway',
  twProjekt: 'neon',
  ordner: ['Neon Getaway', 'neon_build'],
  abteilungen: ['welt', 'fahrzeuge', 'gameplay', 'ui', 'qa', 'plattform'],
};

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .map(str)
        .filter((x): x is string => x !== null)
        .slice(0, 20)
    : [];

export function loadProjects(cfg: BoardConfig | null): BoardProjects {
  const raw = cfg?.projekte;
  const list: BoardProject[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!KEY_RE.test(key) || !v || typeof v !== 'object') continue;
      const p = v as Record<string, unknown>;
      const neon = key === 'neon';
      const ordner = strList(p.ordner);
      const abteilungen = strList(p.abteilungen);
      list.push({
        key,
        name: str(p.name) ?? (neon ? NEON_DEFAULTS.name : key),
        koordinator: str(p.koordinator),
        gf: str(p.gf),
        twProjekt: str(p.tw_projekt) ?? (neon && !('tw_projekt' in p) ? NEON_DEFAULTS.twProjekt : null),
        ordner: ordner.length ? ordner : neon ? NEON_DEFAULTS.ordner : [],
        abteilungen: abteilungen.length ? abteilungen : neon ? NEON_DEFAULTS.abteilungen : [],
      });
    }
  }
  const legacy = !list.length;
  if (legacy) {
    // The old single format, or no board.json at all: one project, Neon.
    list.push({
      key: 'neon',
      name: NEON_DEFAULTS.name,
      koordinator: str(cfg?.koordinator),
      gf: str(cfg?.gf),
      twProjekt: NEON_DEFAULTS.twProjekt,
      ordner: NEON_DEFAULTS.ordner,
      abteilungen: NEON_DEFAULTS.abteilungen,
    });
  }
  const want = str(cfg?.standard);
  const standard = want && list.some((p) => p.key === want) ? want : list[0].key;
  return { list, standard, legacy };
}

/**
 * The project whose coordinator a card may reach: none while the project is unclear (a card no
 * configured project claims never goes to the standard project's coordinator).
 */
export function cardProjekt(card: { projekt: string; projektUnklar: boolean }): string | null {
  return card.projektUnklar ? null : card.projekt;
}

export function projectByKey(ps: BoardProjects, key: string | null | undefined): BoardProject {
  return ps.list.find((p) => p.key === key) ?? ps.list.find((p) => p.key === ps.standard)!;
}

/** The project of a Taskwarrior project name, and the department (the rest after the prefix). */
export function projectOfTw(
  ps: BoardProjects,
  twProject: string | undefined | null
): { key: string; unklar: boolean; abt: string | null } {
  const name = twProject?.trim() ?? '';
  // The longest matching prefix wins (`neon.art` over `neon`, should both be configured).
  let best: BoardProject | null = null;
  for (const p of ps.list) {
    const t = p.twProjekt;
    if (!t || !(name === t || name.startsWith(`${t}.`))) continue;
    if (!best || t.length > (best.twProjekt ?? '').length) best = p;
  }
  if (!best) return { key: ps.standard, unklar: true, abt: name || null };
  const rest = name.slice(best.twProjekt!.length + 1);
  return { key: best.key, unklar: false, abt: rest || null };
}
