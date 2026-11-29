/**
 * @fileoverview Derives a problem's flow (the board's chart) from its protocol entries
 * (downstream, Randalix fork). Pure: no I/O, so every state in the design table is a unit test.
 *
 * Columns are the stations Ursache → Befund → Fix → Beleg → Abnahme. Lanes are variants:
 * several entries of one station in one round stack into lanes below each other, and a
 * rework click ("nachbessern") ends a round, so the next fix starts a new lane with a red
 * back edge from the rework node.
 *
 * The approval column is never set by an agent: it shows a board click (`abnahme`, with its
 * `ort`) or a rework click. The Taskwarrior tag `joe_ok` does not enter the flow at all: the
 * card shows it as a badge, DISPLAY ONLY until the app's protection on Albus is verified.
 */

import type { BoardEntry, BoardRef } from './board-store.js';

export const FLOW_STATIONS = ['ursache', 'befund', 'fix', 'beleg', 'abnahme'] as const;
export type FlowStation = (typeof FLOW_STATIONS)[number];

export type NodeState = 'ok' | 'wait' | 'bad';
export type Category = 'wait' | 'run' | 'stuck' | 'ok';

export interface FlowNode {
  id: string;
  station: FlowStation;
  lane: number;
  parents: string[];
  title: string;
  text?: string;
  ts?: string;
  autor?: { name: string; session: string; host?: string } | null;
  refs?: BoardRef[];
  state?: NodeState;
  warn?: string;
  empty?: boolean;
  /** Where a click came from (board place). */
  via?: string;
  /** A click's origin: the board UI, or a direct API call. */
  klick?: 'browser-ui' | 'api';
}

export interface Flow {
  nodes: FlowNode[];
  notes: BoardEntry[];
  /** The open approval node, when evidence is complete and nobody decided yet. */
  waitNodeId: string | null;
  category: Category;
  /** Per station: '' | 'on' | 'okk' | 'wait' | 'bad'. */
  dots: string[];
  lastActivity: string | null;
  rounds: number;
}

export const STUCK_MS = 48 * 3600_000;
const TITLE_MAX = 90;

/** First line as the node title, the rest as its text. */
export function splitText(text: string): { title: string; text?: string } {
  const nl = text.indexOf('\n');
  const first = (nl === -1 ? text : text.slice(0, nl)).trim();
  if (first.length > TITLE_MAX) return { title: `${first.slice(0, TITLE_MAX - 1)}…`, text };
  const rest = nl === -1 ? '' : text.slice(nl + 1).trim();
  return rest ? { title: first, text: rest } : { title: first };
}

const ix = (s: FlowStation) => FLOW_STATIONS.indexOf(s);

export interface DeriveOptions {
  now?: number;
}

export function deriveFlow(entries: readonly BoardEntry[], options: DeriveOptions = {}): Flow {
  const now = options.now ?? Date.now();
  const nodes: FlowNode[] = [];
  const notes: BoardEntry[] = [];

  let laneBase = 0;
  let round = 0;
  let stack = new Map<FlowStation, number>();
  let byStation = new Map<FlowStation, FlowNode[]>();
  let roundEntry: string[] = [];
  let roundApproved = false;
  let lastActivity: string | null = null;

  const parentsFor = (station: FlowStation): string[] => {
    for (let i = ix(station) - 1; i >= 0; i--) {
      const prev = byStation.get(FLOW_STATIONS[i]);
      if (prev && prev.length) return prev.map((n) => n.id);
    }
    return [...roundEntry];
  };
  const lastNodes = (): string[] => parentsFor('abnahme');
  const maxLane = () => Math.max(0, ...[...stack.values()].map((c) => c - 1));

  for (const e of entries) {
    lastActivity = e.ts;
    if (e.station === 'notiz') {
      notes.push(e);
      continue;
    }
    if (e.station === 'nachbessern' || e.station === 'abnahme') {
      const node: FlowNode = {
        id: e.id,
        station: 'abnahme',
        lane: laneBase,
        parents: lastNodes(),
        title: e.station === 'abnahme' ? 'Abgenommen' : 'Nachbessern',
        text: e.text,
        ts: e.ts,
        autor: e.autor,
        state: e.station === 'abnahme' ? 'ok' : 'bad',
        via: e.ort ?? 'Board',
      };
      if (e.klick) node.klick = e.klick.quelle;
      nodes.push(node);
      if (e.station === 'abnahme') {
        roundApproved = true;
        const list = byStation.get('abnahme') ?? [];
        list.push(node);
        byStation.set('abnahme', list);
      } else {
        // A rework ends the round: the next fix starts a new lane below.
        laneBase = laneBase + maxLane() + 1;
        round++;
        stack = new Map();
        byStation = new Map();
        roundEntry = [node.id];
        roundApproved = false;
      }
      continue;
    }
    const station = e.station as FlowStation;
    const k = stack.get(station) ?? 0;
    stack.set(station, k + 1);
    const { title, text } = splitText(e.text);
    const node: FlowNode = {
      id: e.id,
      station,
      lane: laneBase + k,
      parents: parentsFor(station),
      title,
      ts: e.ts,
      autor: e.autor,
      refs: e.refs,
    };
    if (text) node.text = text;
    nodes.push(node);
    const list = byStation.get(station) ?? [];
    list.push(node);
    byStation.set(station, list);
  }

  // Warnings within the current round (and each earlier one, per node as written).
  markWarnings(nodes);

  // Placeholders for what the current round still lacks, then the approval column.
  let waitNodeId: string | null = null;
  const roundStations: FlowStation[] = round === 0 ? ['ursache', 'befund', 'fix', 'beleg'] : ['fix', 'beleg'];
  const filled = roundStations.filter((s) => (byStation.get(s) ?? []).length > 0);
  const maxFilled = filled.length ? Math.max(...filled.map(ix)) : -1;
  let prev = lastNodes();
  if (!roundApproved) {
    for (const s of roundStations) {
      if (ix(s) <= maxFilled) continue;
      const ph: FlowNode = {
        id: `leer-${round}-${s}`,
        station: s,
        lane: laneBase,
        parents: prev,
        title: `${LABEL[s]} fehlt`,
        empty: true,
      };
      nodes.push(ph);
      prev = [ph.id];
    }
  }

  const belege = byStation.get('beleg') ?? [];
  const fixes = byStation.get('fix') ?? [];
  const lastBeleg = belege[belege.length - 1];
  const lastFixTs = fixes.length ? fixes[fixes.length - 1].ts : undefined;
  const evidenceComplete =
    !!lastBeleg &&
    !lastBeleg.warn &&
    (lastBeleg.refs ?? []).some((r) => r.art === 'datei') &&
    (!lastFixTs || Date.parse(lastBeleg.ts ?? '') >= Date.parse(lastFixTs));

  // joe_ok from Taskwarrior is shown as a badge only (unverified): it never decides the flow.
  if (!roundApproved) {
    if (evidenceComplete) {
      waitNodeId = `offen-${round}`;
      nodes.push({
        id: waitNodeId,
        station: 'abnahme',
        lane: laneBase,
        parents: prev,
        title: 'Abnahme offen',
        text: 'Beleg liegt vor. Wartet auf Joe.',
        state: 'wait',
      });
    } else {
      nodes.push({
        id: `leer-${round}-abnahme`,
        station: 'abnahme',
        lane: laneBase,
        parents: prev,
        title: 'noch nicht möglich',
        empty: true,
      });
    }
  }

  const approved = roundApproved;
  let category: Category;
  if (approved) category = 'ok';
  else if (waitNodeId) category = 'wait';
  else if (lastActivity && now - Date.parse(lastActivity) > STUCK_MS) category = 'stuck';
  else category = 'run';

  const dots = FLOW_STATIONS.map((s) => {
    if (s === 'abnahme') {
      if (approved) return 'okk';
      if (waitNodeId) return 'wait';
      return round > 0 ? 'bad' : '';
    }
    return nodes.some((n) => n.station === s && !n.empty) ? 'on' : '';
  });

  return { nodes, notes, waitNodeId, category, dots, lastActivity, rounds: round + 1 };
}

const LABEL: Record<FlowStation, string> = {
  ursache: 'Ursache',
  befund: 'Befund',
  fix: 'Fix',
  beleg: 'Beleg',
  abnahme: 'Abnahme',
};

/** Fix without a commit ref; evidence without a file; evidence older than a later fix of its round. */
function markWarnings(nodes: FlowNode[]): void {
  // Rounds are separated by rework nodes; walk in order.
  let fixesInRound: FlowNode[] = [];
  const belegeInRound: FlowNode[] = [];
  const flush = () => {
    for (const b of belegeInRound) {
      const t = Date.parse(b.ts ?? '');
      if (fixesInRound.some((f) => Date.parse(f.ts ?? '') > t)) b.warn = 'Beleg älter als letzter Fix';
    }
    belegeInRound.length = 0;
    fixesInRound = [];
  };
  for (const n of nodes) {
    if (n.state === 'bad') {
      flush();
      continue;
    }
    if (n.station === 'fix') {
      if (!(n.refs ?? []).some((r) => r.art === 'commit')) n.warn = 'Fix ohne Commit';
      fixesInRound.push(n);
    }
    if (n.station === 'beleg') {
      if (!(n.refs ?? []).some((r) => r.art === 'datei')) n.warn = 'Beleg ohne Datei';
      belegeInRound.push(n);
    }
  }
  flush();
}
