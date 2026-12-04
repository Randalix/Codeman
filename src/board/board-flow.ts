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
 * `ort`) or a rework click. Only an agent's approval request (`anfrage`: what changes for Joe,
 * one question, pictures) opens the decision; the newest open request is the one the buttons
 * answer, an older one stays visible as replaced. Evidence alone opens nothing any more. The Taskwarrior tag `joe_ok` does not enter the flow at all: the
 * card shows it as a badge, DISPLAY ONLY until the app's protection on Albus is verified.
 */

import { standVonAnfrage, standZuAnfrageId, type AnfrageStand } from './board-anfrage-stand.js';
import {
  NO_FLOW_STATION_SET,
  type BoardAnfrage,
  type BoardAnhang,
  type BoardEntry,
  type BoardRef,
} from './board-store.js';

export const FLOW_STATIONS = ['plan', 'ursache', 'befund', 'fix', 'beleg', 'abnahme'] as const;
export type FlowStation = (typeof FLOW_STATIONS)[number];

export type NodeState = 'ok' | 'wait' | 'bad';
export type Category = 'plan' | 'wait' | 'run' | 'stuck' | 'ok';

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
  /** Way the click came in (domain or lokal); absent on clicks stored before the Leitplanke. */
  klickWeg?: 'domain' | 'lokal';
  /** plan node: the draft's attachments. */
  anhaenge?: BoardAnhang[];
  /** An agent's approval request (abnahme column). */
  anfrage?: BoardAnfrage;
  /** D5': the entry came from a session that is not the card's owner ("QA", "Koordination", a department). */
  fremd?: string;
  /** The agent's one sentence for Joe (`--joe`); without it the picture strip shows the title, marked. */
  joe?: string;
  joeUebersteuert?: string[];
  /** A request a newer one replaced (no buttons; stays in the history). */
  ersetzt?: boolean;
  /** A request its owner or the coordinator withdrew (`board zurueckziehen`): no buttons, nothing waits. */
  zurueckgezogen?: { grund: string; von: string | null; ts: string };
  /** A beleg or fix written while a request was open. */
  neuSeitAnfrage?: boolean;
  /** An open request with a fix written after it: the pictures may show the old state. */
  fixSeitAnfrage?: boolean;
  /** Evidence is there but no request yet: no buttons, the agent has to ask first. */
  wartetAufAnfrage?: boolean;
  /** A decision: the request it answered. */
  anfrageId?: string;
  /**
   * Pflicht-Stand (read, never stored): the state the request this click answers hangs on, through `anfrageId` (board-anfrage-stand.ts):
   * the commit, `{ ohneStand }`, or null = "Stand unklar" (an old click without the id, or a request without a state). Click nodes only.
   */
  stand?: AnfrageStand;
  /** A rework (`nachbessern`): whose words the reason is; a line without the field counts as `joe` (Kleinpaket A). */
  grundQuelle?: 'joe' | 'pruefpunkte';
  /** An approval request's check points with Joe's newest verdict each (vertrag-pruefpunkte §2). */
  pruefpunkte?: FlowPruefpunkt[];
}

/** One check point of a request and Joe's newest verdict on it (none yet = not judged). */
export interface FlowPruefpunkt {
  id: string;
  text: string;
  urteil?: {
    id: string;
    ts: string;
    wert: 'ok' | 'nachbessern' | 'offen';
    text?: string;
    quelle?: 'browser-ui' | 'api';
    weg?: 'domain' | 'lokal';
    /** The state of the request the point belongs to (same format as a click node's `stand`). */
    stand?: AnfrageStand;
  };
}

/** Where the check points of a request stand: how many, ok, to rework, the ids not ok yet. */
export function pruefStand(punkte: readonly FlowPruefpunkt[] | undefined): {
  n: number;
  ok: number;
  nachbessern: number;
  nichtOk: string[];
} {
  const list = punkte ?? [];
  const ok = list.filter((p) => p.urteil?.wert === 'ok').length;
  const nachbessern = list.filter((p) => p.urteil?.wert === 'nachbessern').length;
  return { n: list.length, ok, nachbessern, nichtOk: list.filter((p) => p.urteil?.wert !== 'ok').map((p) => p.id) };
}

/** Where a draft stands: assigned (to whom, since when), accepted (by whom, which task). */
export interface PlanState {
  nodeId: string;
  abt?: string;
  projekt?: string;
  verbunden: string[];
  an: { session: string; name: string } | null;
  assignedAt: string | null;
  angenommen: { name: string; session: string; ts: string } | null;
  tw: string | null;
  erinnert: boolean;
  /** Assigned for longer than PLAN_ACCEPT_MS and nobody accepted. */
  ueberfaellig: boolean;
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
  plan: PlanState | null;
  /** A beleg arrived after the last approval: the decision is open again. */
  neuSeitAbnahme: boolean;
}

export const STUCK_MS = 48 * 3600_000;
/** An assigned draft nobody accepted for this long turns yellow and reminds the coordinator once. */
export const PLAN_ACCEPT_MS = 2 * 3600_000;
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
  let plan: PlanState | null = null;
  let neuSeitAbnahme = false;
  let openReq: FlowNode | null = null;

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
    // Annotations live beside the flow (board-comments.ts): no node, no state, no activity.
    if (NO_FLOW_STATION_SET.has(e.station)) continue;
    // Joe's verdict on a check point: no node, no round, no activity (Review W2); the newest wins.
    if (e.station === 'urteil') {
      const req = e.ref ? nodes.find((n) => n.id === e.ref && n.pruefpunkte) : undefined;
      const p = req?.pruefpunkte?.find((x) => x.id === e.urteil?.punkt);
      if (p && e.urteil)
        p.urteil = {
          id: e.id,
          ts: e.ts,
          wert: e.urteil.wert,
          ...(e.urteil.text ? { text: e.urteil.text } : {}),
          ...(e.klick ? { quelle: e.klick.quelle, ...(e.klick.weg ? { weg: e.klick.weg } : {}) } : {}),
          stand: standVonAnfrage(req?.anfrage, req?.refs),
        };
      continue;
    }
    // A quiet server note (a refused milestone) shows with the notes but is no activity (Review K5).
    if (e.station === 'notiz' && e.leise) {
      notes.push(e);
      continue;
    }
    lastActivity = e.ts;
    if (e.station === 'notiz') {
      notes.push(e);
      continue;
    }
    if (e.station === 'plan') {
      // One draft node; an edit replaces its content in place.
      const { title, text } = splitText(e.text);
      const existing = plan ? nodes.find((n) => n.id === plan!.nodeId) : undefined;
      const node: FlowNode = existing ?? { id: e.id, station: 'plan', lane: 0, parents: [], title };
      node.title = e.titel ?? title;
      const body = e.titel ? (e.text !== e.titel ? e.text : '') : text;
      if (body) node.text = body;
      else delete node.text;
      node.ts = e.ts;
      node.autor = e.autor;
      node.via = e.ort ?? 'Board';
      if (e.klick) {
        node.klick = e.klick.quelle;
        if (e.klick.weg) node.klickWeg = e.klick.weg;
      }
      if (e.plan?.anhaenge?.length) node.anhaenge = e.plan.anhaenge;
      else delete node.anhaenge;
      if (!existing) {
        nodes.push(node);
        roundEntry = [node.id];
      }
      plan = {
        ...(plan ?? { an: null, assignedAt: null, angenommen: null, tw: null, erinnert: false, ueberfaellig: false }),
        nodeId: node.id,
        verbunden: e.plan?.verbunden ?? [],
        ...(e.plan?.abt ? { abt: e.plan.abt } : {}),
        ...(e.plan?.projekt ? { projekt: e.plan.projekt } : {}),
      };
      continue;
    }
    if (e.station === 'zuweisung' || e.station === 'annahme' || e.station === 'erinnerung') {
      if (!plan) continue; // only a draft is assigned, accepted or reminded about
      if (e.station === 'zuweisung' && e.an) {
        plan.an = e.an;
        plan.assignedAt = e.ts;
        plan.erinnert = false;
      } else if (e.station === 'annahme' && e.autor) {
        plan.angenommen = { name: e.autor.name, session: e.autor.session, ts: e.ts };
        if (e.tw) plan.tw = e.tw;
      } else if (e.station === 'erinnerung') {
        plan.erinnert = true;
      }
      continue;
    }
    if (e.station === 'anfrage') {
      // A newer request replaces the open one; the old one stays in the history.
      if (openReq) {
        openReq.ersetzt = true;
        delete openReq.state;
      }
      const k = stack.get('abnahme') ?? 0;
      stack.set('abnahme', k + 1);
      const node: FlowNode = {
        id: e.id,
        station: 'abnahme',
        lane: laneBase + k,
        parents: lastNodes(),
        title: e.anfrage?.aenderung ?? 'Abnahme-Anfrage',
        text: e.anfrage?.frage,
        ts: e.ts,
        autor: e.autor,
        refs: e.refs,
        state: 'wait',
      };
      if (e.anfrage) node.anfrage = e.anfrage;
      if (e.anfrage?.pruefpunkte?.length) node.pruefpunkte = e.anfrage.pruefpunkte.map((x) => ({ ...x }));
      nodes.push(node);
      openReq = node;
      roundApproved = false;
      continue;
    }
    if (e.station === 'zurueckgezogen') {
      // A withdrawn request stays in the history, marked; an open one stops waiting.
      const req = e.ref ? nodes.find((n) => n.id === e.ref && n.station === 'abnahme' && n.anfrage) : undefined;
      if (req && !req.zurueckgezogen) {
        req.zurueckgezogen = { grund: e.text, von: e.autor?.name ?? null, ts: e.ts };
        delete req.state;
        if (openReq === req) openReq = null;
      }
      continue;
    }
    if (e.station === 'nachbessern' || e.station === 'abnahme') {
      // Several decisions in one round (approved, then a new beleg, approved again) stack down.
      const k = stack.get('abnahme') ?? 0;
      stack.set('abnahme', k + 1);
      const node: FlowNode = {
        id: e.id,
        station: 'abnahme',
        lane: laneBase + k,
        parents: lastNodes(),
        title: e.station === 'abnahme' ? 'Abgenommen' : 'Nachbessern',
        text: e.text,
        ts: e.ts,
        autor: e.autor,
        state: e.station === 'abnahme' ? 'ok' : 'bad',
        via: e.ort ?? 'Board',
        ...(e.refs.length ? { refs: e.refs } : {}),
      };
      if (e.klick) {
        node.klick = e.klick.quelle;
        if (e.klick.weg) node.klickWeg = e.klick.weg;
      }
      if (e.anfrageId) node.anfrageId = e.anfrageId;
      // Pflicht-Stand: through the id, never "the request before it" (an old click without the id is null: "Stand unklar").
      node.stand = standZuAnfrageId(entries, e.anfrageId);
      if (e.station === 'nachbessern') node.grundQuelle = e.grundQuelle ?? 'joe';
      nodes.push(node);
      openReq = null;
      if (e.station === 'abnahme') {
        roundApproved = true;
        neuSeitAbnahme = false;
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
    // An approval holds for the evidence it saw: a new beleg reopens the decision.
    if (station === 'beleg' && roundApproved) {
      roundApproved = false;
      neuSeitAbnahme = true;
    }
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
    if (e.joe) node.joe = e.joe;
    if (e.fremd) node.fremd = e.fremd;
    if (e.joeUebersteuert?.length) node.joeUebersteuert = e.joeUebersteuert;
    if ((station === 'beleg' || station === 'fix') && openReq) {
      node.neuSeitAnfrage = true;
      if (station === 'fix') openReq.fixSeitAnfrage = true;
    }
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
  const pending = plan as PlanState | null;
  const draftOpen = !!pending && !pending.angenommen;
  if (pending) {
    pending.ueberfaellig = draftOpen && !!pending.assignedAt && now - Date.parse(pending.assignedAt) > PLAN_ACCEPT_MS;
  }
  // An open request shows what is asked; "… fehlt" placeholders beside it would only confuse.
  if (!roundApproved && !draftOpen && !openReq) {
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
  const open = openReq as FlowNode | null;
  // A request in an unaccepted draft opens nothing: nobody has taken the plan on yet.
  if (open) {
    if (!draftOpen) waitNodeId = open.id;
    else delete open.state;
  } else if (!roundApproved && !draftOpen) {
    if (evidenceComplete) {
      // Evidence alone opens nothing: the agent asks first (what changes, one question, a picture).
      nodes.push({
        id: `offen-${round}`,
        station: 'abnahme',
        lane: laneBase + (stack.get('abnahme') ?? 0),
        parents: prev,
        title: 'wartet auf Abnahme-Anfrage des Agenten',
        text: neuSeitAbnahme
          ? 'Ein neuer Beleg kam nach der letzten Abnahme. Der Agent muss noch fragen, was du abnehmen sollst.'
          : 'Beleg liegt vor. Der Agent muss noch fragen, was du abnehmen sollst.',
        empty: true,
        wartetAufAnfrage: true,
      });
    } else {
      nodes.push({
        id: `leer-${round}-abnahme`,
        station: 'abnahme',
        lane: laneBase + (stack.get('abnahme') ?? 0),
        parents: prev,
        title: 'noch nicht möglich',
        empty: true,
      });
    }
  }

  const approved = roundApproved;
  let category: Category;
  if (draftOpen) category = 'plan';
  else if (approved) category = 'ok';
  else if (waitNodeId) category = 'wait';
  else if (lastActivity && now - Date.parse(lastActivity) > STUCK_MS) category = 'stuck';
  else category = 'run';

  const dots = FLOW_STATIONS.map((s) => {
    if (s === 'abnahme') {
      if (approved) return 'okk';
      if (waitNodeId) return 'wait';
      return round > 0 ? 'bad' : '';
    }
    if (s === 'plan' && pending) return pending.angenommen ? 'on' : pending.ueberfaellig ? 'bad' : 'wait';
    return nodes.some((n) => n.station === s && !n.empty) ? 'on' : '';
  });

  return { nodes, notes, waitNodeId, category, dots, lastActivity, rounds: round + 1, plan: pending, neuSeitAbnahme };
}

const LABEL: Record<FlowStation, string> = {
  plan: 'Plan',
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
