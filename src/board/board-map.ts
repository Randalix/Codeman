/**
 * @fileoverview The project map (Zielkarte): areas → milestones → cards, arrows between them.
 * Pure: derived from the project's board.json entry, the cards, and what Taskwarrior tells.
 *
 * Where milestones come from is one interface with two sources (Joe 29.11. 18:57):
 * - Taskwarrior (the real one): a milestone is a task tagged `meilenstein` that `depends` on its
 *   cards; `depends` between cards are "braucht" arrows. Done when TW has it done or every
 *   dependency is done. board.json places a TW milestone in an area (`meilensteine[].tw`).
 * - Board (vorläufig, until the wrapper delivers milestones and depends): board.json milestones
 *   and the board entry `meilenstein` (`codeman agent board meilenstein`).
 * A card with a TW milestone takes it; otherwise the board entry; otherwise it sits under "ohne
 * Meilenstein" in its area (by department), and a card no area claims under "ohne Bereich".
 */

import type { BoardBereich, BoardProject, BoardQuelle } from './board-projects.js';
import type { TwDoneSnapshot, TwTask } from './tw-source.js';

export type MapHerkunft = 'tw' | 'board.json' | 'board';

export interface MapKarte {
  task: string;
  title: string;
  category: string;
  abt: string | null;
  /** The newest board entry `meilenstein` (vorläufig source). */
  meilensteinEintrag: { key: string | null; folgt: string[]; autor: string; ts: string } | null;
  /** Taskwarrior `depends` of the card (empty until the wrapper delivers it). */
  depends: string[];
}

export interface MapMeilenstein extends BoardQuelle {
  key: string;
  bereich: string | null;
  name: string;
  status: 'fertig' | 'offen';
  herkunft: MapHerkunft;
  /** From the provisional source (board.json / board entry), not from Taskwarrior. */
  vorlaeufig: boolean;
  wartetAuf: string | null;
  tw: string | null;
  karten: string[];
  /** Dependencies Taskwarrior names that the board does not know (finished long ago, other project). */
  unbekannt: number;
  /** Finished cards (status fertig or approved) that name this milestone: the "n fertig" counter. */
  kartenFertig: number;
  /** Part names whose card tiles show in the profile (board.json `teile`). */
  teile: string[];
  konzept: string | null;
  /** A profile (Steckbrief) has entries; set by the service. */
  steckbrief: boolean;
}

export interface MapBereich extends BoardBereich {
  meilensteine: MapMeilenstein[];
  ohneMeilenstein: string[];
  zaehler: { offen: number; wartet: number; laeuft: number; haengt: number; meilensteineFertig: number };
}

export interface MapPfeil {
  von: string;
  nach: string;
  art: 'braucht' | 'folgt';
  herkunft: MapHerkunft;
}

export interface ProjectMap {
  projekt: string;
  name: string;
  /** `tw` once Taskwarrior delivers milestones, else `vorlaeufig`. */
  quelle: 'tw' | 'vorlaeufig';
  bereiche: MapBereich[];
  ohneBereich: { meilensteine: MapMeilenstein[]; karten: string[] };
  releasePfad: string[];
  pfeile: MapPfeil[];
  /** Per card: its milestone key and where that came from. */
  zuordnung: Record<string, { meilenstein: string | null; bereich: string | null; herkunft: MapHerkunft | null }>;
  erledigt: {
    state: TwDoneSnapshot['state'] | 'nur-board';
    tage: number;
    karten: { task: string; title: string; end: string | null }[];
  };
}

export interface ProjectMapInput {
  projekt: BoardProject;
  karten: MapKarte[];
  /** Milestone tasks from Taskwarrior, or null while the wrapper cannot list them. */
  twMeilensteine: TwTask[] | null;
  twErledigt: TwDoneSnapshot | null;
  /** Cards the board approved itself (shown under Erledigtes while TW cannot list finished tasks). */
  boardErledigt: { task: string; title: string; ts: string | null }[];
  /** Every finished card of the project (any age) with its milestone: the per-milestone counter. */
  fertigKarten?: { task: string; meilenstein: string | null }[];
}

const OHNE = null;

export function deriveProjectMap(input: ProjectMapInput): ProjectMap {
  const { projekt: p, karten } = input;
  const cardIds = new Set(karten.map((k) => k.task));
  const done = new Set<string>((input.twErledigt?.state === 'ok' ? input.twErledigt.tasks : []).map((t) => t.uuid));
  const area = (key: string | null) => (key && p.bereiche.some((b) => b.key === key) ? key : OHNE);

  // 1. Milestones: Taskwarrior first, the board.json ones without a TW task after (vorläufig).
  const ms: MapMeilenstein[] = [];
  const twMs = input.twMeilensteine ?? [];
  for (const t of twMs) {
    const placed = p.meilensteine.find((m) => m.tw === t.uuid);
    const deps = t.depends ?? [];
    const known = deps.filter((d) => cardIds.has(d) || done.has(d));
    const allDone = deps.length > 0 && deps.every((d) => done.has(d));
    ms.push({
      key: placed?.key ?? `tw-${t.uuid.slice(0, 8)}`,
      bereich: area(placed?.bereich ?? null),
      name: placed?.name && placed.name !== placed.key ? placed.name : t.description.slice(0, 120),
      status: t.status === 'completed' || allDone ? 'fertig' : 'offen',
      herkunft: 'tw',
      vorlaeufig: false,
      wartetAuf: placed?.wartetAuf ?? null,
      tw: t.uuid,
      karten: deps.filter((d) => cardIds.has(d)),
      unbekannt: deps.length - known.length,
      kartenFertig: 0,
      teile: placed?.teile ?? [],
      konzept: placed?.konzept ?? null,
      steckbrief: false,
      quelle: placed?.quelle ?? `Taskwarrior ${t.uuid.slice(0, 8)}`,
      abgeleitet: false,
    });
  }
  for (const m of p.meilensteine) {
    if (m.tw && ms.some((x) => x.tw === m.tw)) continue;
    ms.push({
      key: m.key,
      bereich: area(m.bereich),
      name: m.name,
      status: m.status,
      herkunft: 'board.json',
      vorlaeufig: true,
      wartetAuf: m.wartetAuf,
      tw: m.tw,
      karten: [],
      unbekannt: 0,
      kartenFertig: 0,
      teile: m.teile,
      konzept: m.konzept,
      steckbrief: false,
      quelle: m.quelle,
      abgeleitet: m.abgeleitet,
    });
  }

  for (const f of input.fertigKarten ?? []) {
    const m = f.meilenstein ? ms.find((x) => x.key === f.meilenstein) : undefined;
    if (m) m.kartenFertig++;
  }

  // 2. Each card's milestone: TW (a milestone depends on it) wins over the board entry.
  const zuordnung: ProjectMap['zuordnung'] = {};
  for (const k of karten) {
    const viaTw = ms.find((m) => m.herkunft === 'tw' && m.karten.includes(k.task));
    let mk: MapMeilenstein | undefined = viaTw;
    let herkunft: MapHerkunft | null = viaTw ? 'tw' : null;
    if (!mk && k.meilensteinEintrag?.key) {
      mk = ms.find((m) => m.key === k.meilensteinEintrag!.key);
      if (mk) {
        herkunft = 'board';
        mk.karten.push(k.task);
      }
    }
    const byAbt = p.bereiche.find((b) => k.abt && (b.abteilungen.includes(k.abt) || b.key === k.abt));
    zuordnung[k.task] = {
      meilenstein: mk?.key ?? null,
      bereich: mk ? mk.bereich : (byAbt?.key ?? OHNE),
      herkunft,
    };
  }

  // 3. Areas with their milestones, cards without one, counters.
  const bereiche: MapBereich[] = p.bereiche.map((b) => {
    const own = ms.filter((m) => m.bereich === b.key);
    const cards = karten.filter((k) => zuordnung[k.task].bereich === b.key);
    return {
      ...b,
      meilensteine: own,
      ohneMeilenstein: cards.filter((k) => !zuordnung[k.task].meilenstein).map((k) => k.task),
      zaehler: {
        offen: cards.length,
        wartet: cards.filter((k) => k.category === 'wait').length,
        laeuft: cards.filter((k) => k.category === 'run').length,
        haengt: cards.filter((k) => k.category === 'stuck').length,
        meilensteineFertig: own.filter((m) => m.status === 'fertig').length,
      },
    };
  });
  const ohneBereich = {
    meilensteine: ms.filter((m) => m.bereich === OHNE),
    karten: karten
      .filter((k) => zuordnung[k.task].bereich === OHNE && !zuordnung[k.task].meilenstein)
      .map((k) => k.task),
  };

  // 4. Arrows between cards: TW depends ("braucht"), board entry --folgt ("folgt aus").
  const pfeile: MapPfeil[] = [];
  const milestoneTasks = new Set(twMs.map((t) => t.uuid));
  for (const k of karten) {
    for (const d of k.depends) {
      if (cardIds.has(d) && !milestoneTasks.has(d))
        pfeile.push({ von: d, nach: k.task, art: 'braucht', herkunft: 'tw' });
    }
    for (const f of k.meilensteinEintrag?.folgt ?? []) {
      if (cardIds.has(f) && f !== k.task) pfeile.push({ von: f, nach: k.task, art: 'folgt', herkunft: 'board' });
    }
  }

  // 5. Finished: Taskwarrior's list when it has one, else only what the board approved itself.
  const tw = input.twErledigt;
  const erledigt: ProjectMap['erledigt'] =
    tw?.state === 'ok'
      ? {
          state: 'ok',
          tage: tw.tage,
          karten: tw.tasks
            .filter((t) => !t.tags.includes('meilenstein'))
            .map((t) => ({ task: t.uuid, title: t.description, end: t.end ?? null })),
        }
      : {
          state: 'nur-board',
          tage: tw?.tage ?? 14,
          karten: input.boardErledigt.map((b) => ({ task: b.task, title: b.title, end: b.ts })),
        };

  return {
    projekt: p.key,
    name: p.name,
    quelle: input.twMeilensteine && input.twMeilensteine.length ? 'tw' : 'vorlaeufig',
    bereiche,
    ohneBereich,
    releasePfad: p.releasePfad.filter((k) => ms.some((m) => m.key === k)),
    pfeile,
    zuordnung,
    erledigt,
  };
}

/** The newest `meilenstein` board entry of a card's entries (the vorläufig source). */
export function latestMilestoneEntry(
  entries: readonly {
    station: string;
    meilenstein?: { key?: string | null; folgt?: string[] };
    autor: { name: string } | null;
    ts: string;
  }[]
): MapKarte['meilensteinEintrag'] {
  // The newest entry naming a milestone sets it, the newest naming folgt sets those (each may come alone).
  let key: { v: string | null; autor: string; ts: string } | null = null;
  let folgt: string[] | null = null;
  for (let i = entries.length - 1; i >= 0 && (!key || !folgt); i--) {
    const e = entries[i];
    if (e.station !== 'meilenstein' || !e.meilenstein) continue;
    if (!key && e.meilenstein.key !== undefined)
      key = { v: e.meilenstein.key, autor: e.autor?.name ?? 'Board', ts: e.ts };
    if (!folgt && e.meilenstein.folgt) folgt = e.meilenstein.folgt;
  }
  if (!key && !folgt) return null;
  return { key: key?.v ?? null, folgt: folgt ?? [], autor: key?.autor ?? 'Board', ts: key?.ts ?? '' };
}
