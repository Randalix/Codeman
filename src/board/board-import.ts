/**
 * @fileoverview One-off, idempotent import of the Neon tasks from Taskwarrior into the board's own
 * store (Stufe 2, way A; downstream, Randalix fork). Pure functions plus one apply step: nothing
 * here calls the Taskwarrior wrapper. The answers it reads were collected beforehand (one list
 * per department, limit 200 with offset: see `listPayload`) and are parsed here, with the full
 * annotations and start/wait that `tw-source.ts` drops.
 *
 *  - Filter: project `neon` or `neon.<abt>`; pending, waiting and ALL completed tasks; deleted
 *    ones never. Tasks tagged `meilenstein` are only listed (they become points with block 6b).
 *  - Open task: `karte` head, then owner → `zustaendig`, start/wait → `status`, other annotations
 *    → `notiz` (the `plan:`/`next:` prefixes stay in the text), `depends` → `braucht` (only
 *    targets inside the same import).
 *  - Completed task: the head alone with `nurLesen` and the task's `end` as its time; annotations
 *    become `kommentar` lines (the one station a read-only card still takes).
 *  - Idempotent over the task uuid: a card with a head is skipped, an old Taskwarrior-linked
 *    protocol (lines, no head) gets the head and the rest appended to it.
 *  - `joe…` annotations and the tag `joe_ok` become decision candidates in the extractor's
 *    format (`kandidaten-tw.jsonl`); the import never writes them to the board itself.
 */

import type { AppendInput, BoardAuthor, BoardEntry, BoardStore } from './board-store.js';
import { UUID_RE, MAX_TEXT_CHARS } from './board-store.js';
import { ABT_RE, MAX_BRAUCHT, MAX_GRUND, MAX_KARTE_TITEL, NS_RE, TAG_RE, MAX_TAGS } from './board-karte.js';
import { nsHash } from './board-ntask.js';

export const IMPORT_LIMIT = 200;
export const IMPORT_AUTOR: BoardAuthor = { session: 'tw-import', name: 'Import aus Taskwarrior' };

export interface ImportAnnotation {
  /** Taskwarrior time as sent (compact or ISO); may be missing. */
  entry?: string;
  description: string;
}

export interface ImportTask {
  uuid: string;
  description: string;
  project: string;
  /** pending | waiting | completed | deleted | recurring (as sent). */
  status: string;
  tags: string[];
  annotations: ImportAnnotation[];
  depends: string[];
  entry?: string;
  modified?: string;
  start?: string;
  wait?: string;
  end?: string;
  /** Fields the board has no place for (present on the task): name → value as text. */
  extra: Record<string, string>;
}

/** Fields of a task the board does not carry; counted in the probe report. */
const UNMAPPED_FIELDS = ['due', 'scheduled', 'until', 'priority', 'recur', 'rtype', 'parent', 'imask'] as const;

/** The request for one page of the wrapper's `list` (collecting the answers is not this module's job). */
export function listPayload(
  abt: string,
  status: 'pending' | 'waiting' | 'completed',
  offset = 0
): Record<string, unknown> {
  return { cmd: 'list', project: `neon.${abt}`, status, limit: IMPORT_LIMIT, offset };
}

const asStr = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() ? x : undefined);

/** One task object (Taskwarrior export shape), or null when it has no usable uuid and description. */
export function parseImportTask(raw: unknown): ImportTask | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  if (typeof t.uuid !== 'string' || typeof t.description !== 'string') return null;
  const uuid = t.uuid.toLowerCase();
  if (!UUID_RE.test(uuid)) return null;
  const task: ImportTask = {
    uuid,
    description: t.description,
    project: typeof t.project === 'string' ? t.project : '',
    status: typeof t.status === 'string' ? t.status : 'pending',
    tags: Array.isArray(t.tags) ? t.tags.filter((x): x is string => typeof x === 'string') : [],
    annotations: [],
    depends: [],
    extra: {},
  };
  for (const f of ['entry', 'modified', 'start', 'wait', 'end'] as const) {
    const v = asStr(t[f]);
    if (v) task[f] = v;
  }
  for (const a of Array.isArray(t.annotations) ? t.annotations : []) {
    const o = a && typeof a === 'object' ? (a as { description?: unknown; entry?: unknown }) : null;
    if (typeof o?.description !== 'string') continue;
    const ann: ImportAnnotation = { description: o.description };
    const entry = asStr(o.entry);
    if (entry) ann.entry = entry;
    task.annotations.push(ann);
  }
  const deps = Array.isArray(t.depends) ? t.depends : typeof t.depends === 'string' ? t.depends.split(',') : [];
  task.depends = [
    ...new Set(
      deps
        .filter((x): x is string => typeof x === 'string')
        .map((x) => x.trim().toLowerCase())
        .filter((x) => UUID_RE.test(x))
    ),
  ];
  for (const f of UNMAPPED_FIELDS) {
    const v = t[f];
    if (v !== undefined && v !== null && v !== '') task.extra[f] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return task;
}

/** The task list of one wrapper answer: a bare list, `{tasks}`, `{aufgaben}`, or the envelope `{ergebnis: …}`. */
export function parseImportAnswer(answer: unknown): ImportTask[] | { error: string } {
  let o: unknown = answer;
  if (typeof o === 'string') {
    try {
      o = JSON.parse(o.trim());
    } catch {
      return { error: 'answer is not JSON' };
    }
  }
  if (Array.isArray(o)) return o.map(parseImportTask).filter((t): t is ImportTask => t !== null);
  if (!o || typeof o !== 'object') return { error: 'answer is not an object' };
  const a = o as Record<string, unknown>;
  if (typeof a.fehler === 'string') return { error: `wrapper: ${a.fehler.slice(0, 200)}` };
  if (a.ok === false) return { error: 'wrapper: ok is false' };
  const list = 'ergebnis' in a ? a.ergebnis : a;
  if (Array.isArray(list)) return list.map(parseImportTask).filter((t): t is ImportTask => t !== null);
  if (list && typeof list === 'object') {
    const inner = (list as { tasks?: unknown; aufgaben?: unknown }).tasks ?? (list as { aufgaben?: unknown }).aufgaben;
    if (Array.isArray(inner)) return inner.map(parseImportTask).filter((t): t is ImportTask => t !== null);
  }
  return { error: 'answer has no task list' };
}

/**
 * A file of collected answers: one JSON document, several (one per line, or concatenated), or an
 * array of answers. Later answers win for a repeated uuid; a broken answer is reported, never fatal.
 */
export function parseImportFile(text: string): { tasks: ImportTask[]; fehler: string[]; antworten: number } {
  const docs: unknown[] = [];
  const fehler: string[] = [];
  const whole = text.trim();
  let parsedWhole = false;
  try {
    docs.push(JSON.parse(whole));
    parsedWhole = true;
  } catch {
    /* several documents: one per line */
  }
  if (!parsedWhole) {
    for (const [i, line] of whole.split('\n').entries()) {
      if (!line.trim()) continue;
      try {
        docs.push(JSON.parse(line));
      } catch {
        fehler.push(`line ${i + 1}: not JSON`);
      }
    }
  }
  // An array whose elements are answers (objects with a list), not tasks, is a list of answers.
  const flat: unknown[] = [];
  for (const d of docs) {
    if (Array.isArray(d) && d.length && d.every((x) => x && typeof x === 'object' && !('uuid' in (x as object))))
      flat.push(...d);
    else flat.push(d);
  }
  const byUuid = new Map<string, ImportTask>();
  let antworten = 0;
  for (const d of flat) {
    const r = parseImportAnswer(d);
    if ('error' in r) {
      fehler.push(r.error);
      continue;
    }
    antworten++;
    for (const t of r) byUuid.set(t.uuid, t);
  }
  return { tasks: [...byUuid.values()], fehler, antworten };
}

/** Taskwarrior's compact time (20261129T101500Z) or ISO → ISO, or null. */
export function twToIso(v: string | undefined): string | null {
  if (!v) return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v);
  const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.parse(v);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** `neon` → {abt: null}; `neon.<abt>[.…]` → {abt}; anything else → null (not a Neon task). */
export function neonAbt(project: string): { abt: string | null; rest?: string } | null {
  if (project === 'neon') return { abt: null };
  if (!project.startsWith('neon.')) return null;
  const parts = project.slice(5).split('.');
  return { abt: parts[0], rest: parts.length > 1 ? parts.slice(1).join('.') : undefined };
}

const OWNER_RE = /^owner[\s:=]+([\w.@-]+)\s*$/i;
const NS_ANN_RE = /^ns:\s*([0-9a-f]{8})\s*$/i;
/** Anything that starts with "joe" is a candidate; only the wrapper's exact `joe:` prefix is Joe's word. */
const JOE_RE = /^joe(?![\p{L}\p{N}_])/iu;
const JOE_EXAKT_RE = /^joe:\s/;

export interface PlannedLine {
  input: AppendInput;
  ts: string;
}
export interface PlannedCard {
  task: string;
  /** The card's ns (K8: several tasks with one ns are reported). */
  ns: string;
  /** Project folder of a first write: `neon`, or `_ohne` for no or an unknown department. */
  projekt: string;
  abt: string | null;
  offen: boolean;
  /** `neu`: whole card; `ergaenzt`: an old protocol without a head gets the rest; `vervollstaendigt`: a card of an earlier, interrupted run gets its missing lines. */
  art: 'neu' | 'ergaenzt' | 'vervollstaendigt';
  lines: PlannedLine[];
}
export interface Kandidat {
  id: string;
  quelle: string;
  quelle_typ: 'tw';
  zitat: string;
  datum: string | null;
  zeit: string | null;
  art_vorschlag: 'entscheidung';
  marker: 'joe' | 'joe_ok';
  belegt: boolean;
  unklar: boolean;
  unklar_grund: string | null;
  vorschlag_bezug: string[];
  kontext: string;
  zitat_typ: 'annotation' | 'tag';
  /** A pointer for Joe, never a claim: the tag joe_ok is the one marker agents cannot set or remove. */
  hinweis?: string;
}
export interface Konflikt {
  uuid: string;
  grund: string;
}
export interface NichtAbbildbar {
  uuid: string;
  feld: string;
  grund: string;
}
export interface ImportPlan {
  karten: PlannedCard[];
  /** Cards already carrying their head from an earlier run. */
  schon: number;
  konflikte: Konflikt[];
  nichtAbbildbar: NichtAbbildbar[];
  kandidaten: Kandidat[];
  meilensteine: { uuid: string; titel: string; abt: string | null; status: string }[];
  /** Same ns for several tasks of this import (same title and project): all are imported, none is merged. */
  doppelteNs: { ns: string; uuids: string[] }[];
  /** Cards per project folder the import writes to (`_ohne`: no or unknown department). */
  ordner: Record<string, number>;
  /** Department keys the import found that board.json does not know (key → tasks). */
  unbekannteAbteilungen: Record<string, number>;
  /** Tasks the filter let through, per department: [open, done]. */
  jeAbteilung: Record<string, { offen: number; erledigt: number }>;
  /** Input tasks the filter dropped (other projects, deleted, recurring). */
  verworfen: { fremdesProjekt: number; geloescht: number; andererStatus: number };
  /** Counts of task fields the board has no place for. */
  ungenutzteFelder: Record<string, number>;
}

export interface PlanOptions {
  /** Time for a head whose task has none of end/modified/entry. */
  jetzt: string;
  /** Now, to tell a wait date still ahead from one that has passed. */
  nowMs?: number;
  /** The departments board.json names for project `neon`; a card of any other goes to `_ohne`. Absent: no check. */
  abteilungen?: readonly string[];
  /** Trust the wrapper's `joe: ` prefix as Joe's word (belegt). Off by default: nothing guards the prefix. */
  joePraefixBelegt?: boolean;
}

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, ' ').trim();

/**
 * Read the store (never write it) and work out what the import would do. `store.read(uuid)` answers
 * an old protocol; the ns of existing board cards is collected once to catch a card made by hand.
 */
export function planImport(tasks: readonly ImportTask[], store: BoardStore, opts: PlanOptions): ImportPlan {
  const plan: ImportPlan = {
    karten: [],
    schon: 0,
    konflikte: [],
    nichtAbbildbar: [],
    kandidaten: [],
    meilensteine: [],
    doppelteNs: [],
    ordner: {},
    unbekannteAbteilungen: {},
    jeAbteilung: {},
    verworfen: { fremdesProjekt: 0, geloescht: 0, andererStatus: 0 },
    ungenutzteFelder: {},
  };
  // 1. Filter.
  const kept: { t: ImportTask; abt: string | null; rest?: string }[] = [];
  for (const t of tasks) {
    const p = neonAbt(t.project);
    if (!p) {
      plan.verworfen.fremdesProjekt++;
      continue;
    }
    if (t.status === 'deleted') {
      plan.verworfen.geloescht++;
      continue;
    }
    if (t.status !== 'pending' && t.status !== 'waiting' && t.status !== 'completed') {
      plan.verworfen.andererStatus++;
      continue;
    }
    kept.push({ t, abt: p.abt && ABT_RE.test(p.abt) ? p.abt : null, rest: p.rest });
    if (p.abt && !ABT_RE.test(p.abt))
      plan.nichtAbbildbar.push({ uuid: t.uuid, feld: 'project', grund: `abt "${p.abt}" is no department key` });
    if (p.rest)
      plan.nichtAbbildbar.push({ uuid: t.uuid, feld: 'project', grund: `sub-project ".${p.rest}" is dropped` });
  }
  kept.sort((a, b) => (a.t.entry ?? '').localeCompare(b.t.entry ?? '') || a.t.uuid.localeCompare(b.t.uuid));

  // 2. Milestones are only listed.
  const inImport = new Set<string>();
  const cards: typeof kept = [];
  for (const k of kept) {
    if (k.t.tags.includes('meilenstein')) {
      plan.meilensteine.push({ uuid: k.t.uuid, titel: k.t.description, abt: k.abt, status: k.t.status });
      continue;
    }
    cards.push(k);
    inImport.add(k.t.uuid);
  }

  // ns of the board's own cards, to catch a card someone made by hand from the same title.
  const nsOwner = new Map<string, string>();
  for (const id of store.tasks()) {
    const head = store.read(id).find((e) => e.station === 'karte' && e.karte);
    const k = head?.karte as { ns?: string } | undefined;
    if (k?.ns) nsOwner.set(k.ns, id);
  }

  const nsSeen = new Map<string, string[]>();
  const addNs = (ns: string, uuid: string) => nsSeen.set(ns, [...(nsSeen.get(ns) ?? []), uuid]);
  const zaehleOrdner = (ordner: string) => (plan.ordner[ordner] = (plan.ordner[ordner] ?? 0) + 1);

  for (const { t, abt } of cards) {
    const offen = t.status !== 'completed';
    const key = abt ?? '(ohne)';
    const count = (plan.jeAbteilung[key] ??= { offen: 0, erledigt: 0 });
    if (offen) count.offen++;
    else count.erledigt++;
    for (const f of Object.keys(t.extra)) plan.ungenutzteFelder[f] = (plan.ungenutzteFelder[f] ?? 0) + 1;

    // Candidates come from every kept card, imported or not.
    collectKandidaten(t, plan.kandidaten, opts.joePraefixBelegt === true);

    // Idempotency over the uuid.
    const existing = store.read(t.uuid);
    const head = existing.find((e) => e.station === 'karte' && e.karte);
    if (head) {
      const hk = head.karte as { tw?: string; ns?: string };
      if (hk.ns) addNs(hk.ns, t.uuid);
      if (hk.tw !== t.uuid) {
        plan.konflikte.push({ uuid: t.uuid, grund: 'the uuid has a board head that is not from this import' });
        continue;
      }
      // An earlier run may have stopped after the head: add what the plan expects and the card lacks.
      const full = card(t, abt, offen, inImport, opts, nsOwner, plan);
      const missing = full ? missingLines(full.lines, existing) : [];
      if (full && missing.length) {
        plan.karten.push({ ...full, art: 'vervollstaendigt', lines: missing });
        zaehleOrdner(store.projektOf(t.uuid) ?? full.projekt);
      } else plan.schon++;
      continue;
    }
    const nn = card(t, abt, offen, inImport, opts, nsOwner, plan);
    if (nn) {
      nn.art = existing.length ? 'ergaenzt' : 'neu';
      plan.karten.push(nn);
      addNs(nn.ns, t.uuid);
      zaehleOrdner(store.projektOf(t.uuid) ?? nn.projekt);
    }
  }
  for (const [ns, uuids] of nsSeen) if (uuids.length > 1) plan.doppelteNs.push({ ns, uuids });
  return plan;
}

/** Planned lines no entry of the card matches (station, time and text; repeated lines are counted). */
function missingLines(planned: readonly PlannedLine[], existing: readonly BoardEntry[]): PlannedLine[] {
  const have = new Map<string, number>();
  const key = (station: string, ts: string, text: string) => `${station}\u0000${ts}\u0000${text}`;
  for (const e of existing) {
    const k = key(e.station, e.ts, e.text);
    have.set(k, (have.get(k) ?? 0) + 1);
  }
  return planned.filter((l) => {
    const k = key(l.input.station, l.ts, l.input.text);
    const n = have.get(k) ?? 0;
    if (n > 0) have.set(k, n - 1);
    return n === 0;
  });
}

function card(
  t: ImportTask,
  abt: string | null,
  offen: boolean,
  inImport: ReadonlySet<string>,
  opts: PlanOptions,
  nsOwner: ReadonlyMap<string, string>,
  plan: ImportPlan
): PlannedCard | null {
  const nota = (feld: string, grund: string) => plan.nichtAbbildbar.push({ uuid: t.uuid, feld, grund });
  const nowMs = opts.nowMs ?? Date.parse(opts.jetzt);

  // Title: one line, at most MAX_KARTE_TITEL.
  let titel = oneLine(t.description);
  if (!titel) {
    nota('description', 'empty title, task skipped');
    return null;
  }
  if (titel.length > MAX_KARTE_TITEL) {
    nota('description', `title cut to ${MAX_KARTE_TITEL} characters`);
    titel = titel.slice(0, MAX_KARTE_TITEL).trimEnd();
  }

  // ns: the annotation, else ntask's hash over the title as Taskwarrior had it and the project.
  let ns: string | undefined;
  for (const a of t.annotations) {
    const m = NS_ANN_RE.exec(a.description.trim());
    if (m) ns = m[1].toLowerCase();
  }
  ns = ns && NS_RE.test(ns) ? ns : nsHash(t.description, t.project);
  const other = nsOwner.get(ns);
  if (other && other !== t.uuid) {
    plan.konflikte.push({ uuid: t.uuid, grund: `ns ${ns} belongs to the board card ${other} already` });
    return null;
  }

  const tags = [...new Set(t.tags)].filter((x) => TAG_RE.test(x));
  for (const x of new Set(t.tags)) if (!TAG_RE.test(x)) nota('tags', `tag "${x}" is not a board tag, dropped`);
  if (tags.length > MAX_TAGS) {
    nota('tags', `${tags.length - MAX_TAGS} tags over the limit, dropped`);
    tags.length = MAX_TAGS;
  }

  const entryIso = twToIso(t.entry) ?? twToIso(t.modified) ?? opts.jetzt;
  const endIso = twToIso(t.end) ?? twToIso(t.modified) ?? entryIso;
  const bekannt = abt !== null && (!opts.abteilungen || opts.abteilungen.includes(abt));
  if (abt !== null && !bekannt) {
    nota('abt', `department "${abt}" is not in board.json, card goes to _ohne`);
    plan.unbekannteAbteilungen[abt] = (plan.unbekannteAbteilungen[abt] ?? 0) + 1;
  }
  const projekt = bekannt ? 'neon' : '_ohne';
  const mk = (ts: string, input: Omit<AppendInput, 'task' | 'autor' | 'text'> & { text?: string }): PlannedLine => ({
    ts,
    input: { task: t.uuid, autor: IMPORT_AUTOR, text: '', projekt, ...input },
  });

  const kopf = { titel, abt, art: 'task' as const, ns, tw: t.uuid, ...(tags.length ? { tags } : {}) };
  const lines: PlannedLine[] = [];
  const noteTs = (a: ImportAnnotation) => twToIso(a.entry) ?? entryIso;
  const noteText = (text: string): string | null => {
    const s = text.trim();
    if (!s) return null;
    if (s.length <= MAX_TEXT_CHARS) return s;
    nota('annotations', `annotation cut to ${MAX_TEXT_CHARS} characters`);
    return s.slice(0, MAX_TEXT_CHARS);
  };

  if (!offen) {
    lines.push(
      mk(endIso, { station: 'karte', karte: { ...kopf, nurLesen: true }, text: 'Import aus Taskwarrior (erledigt)' })
    );
    for (const a of t.annotations) {
      if (NS_ANN_RE.test(a.description.trim())) continue;
      const text = noteText(a.description);
      if (text) lines.push(mk(noteTs(a), { station: 'kommentar', text }));
    }
    return { task: t.uuid, ns, projekt, abt, offen, art: 'neu', lines };
  }

  lines.push(mk(entryIso, { station: 'karte', karte: kopf, text: 'Import aus Taskwarrior' }));

  // Owner: the newest owner annotation.
  let owner: { name: string; ts: string } | null = null;
  for (const a of t.annotations) {
    const m = OWNER_RE.exec(a.description.trim());
    if (m) owner = { name: m[1], ts: noteTs(a) };
  }
  if (owner)
    lines.push(
      mk(owner.ts, {
        station: 'zustaendig',
        zustaendig: { session: null, name: owner.name.slice(0, 80) },
        text: `Zuständig: ${owner.name}`,
      })
    );

  // Status: waiting beats started.
  const waitIso = twToIso(t.wait);
  const wartet = t.status === 'waiting' || (waitIso !== null && Date.parse(waitIso) > nowMs);
  if (wartet) {
    const grund = `wartet bis ${waitIso ? waitIso.slice(0, 10) : 'unbekannt'}`.slice(0, MAX_GRUND);
    lines.push(
      mk(twToIso(t.modified) ?? entryIso, { station: 'status', status: { wert: 'wartet', grund }, text: grund })
    );
  } else if (t.start) {
    const ts = twToIso(t.start) ?? entryIso;
    lines.push(mk(ts, { station: 'status', status: { wert: 'aktiv' }, text: 'aktiv (aus Taskwarrior)' }));
  }

  // Other annotations: notes, prefixes kept.
  for (const a of t.annotations) {
    const d = a.description.trim();
    if (NS_ANN_RE.test(d) || OWNER_RE.test(d)) continue;
    const text = noteText(a.description);
    if (text) lines.push(mk(noteTs(a), { station: 'notiz', text }));
  }

  // depends: only targets of this import.
  const needs = t.depends.filter((d) => inImport.has(d) && d !== t.uuid);
  if (t.depends.length > needs.length)
    nota('depends', `${t.depends.length - needs.length} dependency target(s) are not in this import, dropped`);
  if (needs.length > MAX_BRAUCHT) {
    nota('depends', `${needs.length - MAX_BRAUCHT} dependencies over the limit, dropped`);
    needs.length = MAX_BRAUCHT;
  }
  if (needs.length)
    lines.push(mk(entryIso, { station: 'braucht', braucht: { add: needs }, text: `braucht ${needs.length} Karte(n)` }));

  return { task: t.uuid, ns, projekt, abt, offen, art: 'neu', lines };
}

function collectKandidaten(t: ImportTask, out: Kandidat[], praefixBelegt: boolean): void {
  const base = `tw-${t.uuid.slice(0, 8)}`;
  let n = 0;
  const mk = (zitat: string, iso: string | null, marker: 'joe' | 'joe_ok', typ: 'annotation' | 'tag'): Kandidat => {
    // Only the wrapper's exact `joe:` prefix is Joe's word; a looser "Joe …" may be an agent's prose,
    // and the tag has no wording at all: both are suggestions only (never belegt).
    const exakt = typ === 'annotation' && JOE_EXAKT_RE.test(zitat);
    const grund =
      typ === 'tag'
        ? 'nur Tag joe_ok, kein Wortlaut'
        : !exakt
          ? 'Präfix nicht exakt "joe:", kann Agententext sein'
          : !praefixBelegt
            ? 'Wrapper sichert Präfix nicht ab'
            : iso === null
              ? 'kein Datum an der Annotation'
              : null;
    return {
      id: `${base}-${++n}`,
      quelle: `tw:${t.uuid}`,
      quelle_typ: 'tw',
      zitat,
      datum: iso ? iso.slice(0, 10) : null,
      zeit: iso,
      art_vorschlag: 'entscheidung',
      marker,
      belegt: exakt && praefixBelegt && iso !== null,
      unklar: grund !== null,
      unklar_grund: grund,
      vorschlag_bezug: [`karte:${t.uuid}`],
      kontext: t.description,
      zitat_typ: typ,
      ...(typ === 'tag' ? { hinweis: 'Tag joe_ok (laut Plattform verlässlicher)' } : {}),
    };
  };
  for (const a of t.annotations)
    if (JOE_RE.test(a.description.trim())) out.push(mk(a.description, twToIso(a.entry), 'joe', 'annotation'));
  if (t.tags.includes('joe_ok')) {
    // The tag has no wording: the quote is a fixed note, never the task title; the date is its last change.
    out.push(
      mk('joe_ok (Tag in Taskwarrior)', twToIso(t.modified) ?? twToIso(t.end) ?? twToIso(t.entry), 'joe_ok', 'tag')
    );
  }
}

export interface ApplyResult {
  karten: number;
  zeilen: number;
  fehler: { uuid: string; zeile: string; grund: string }[];
}

/** Write the planned cards. A line that fails is reported; a card whose head failed gets nothing more. */
export function applyPlan(plan: ImportPlan, store: BoardStore): ApplyResult {
  const res: ApplyResult = { karten: 0, zeilen: 0, fehler: [] };
  for (const c of plan.karten) {
    let ok = true;
    for (const [i, l] of c.lines.entries()) {
      try {
        store.appendImport(l.input, l.ts);
        res.zeilen++;
      } catch (err) {
        res.fehler.push({
          uuid: c.task,
          zeile: l.input.station,
          grund: err instanceof Error ? err.message : String(err),
        });
        if (i === 0) {
          ok = false;
          break;
        }
      }
    }
    if (ok) res.karten++;
  }
  return res;
}

/** Wrapper v8.5 limits (Plattform, OUT_ANN_N): only the first this many annotations of a task. */
export const WRAPPER_ANN_MAX = 20;
/** Wrapper v8.5 (OUT_ANN_MAX): description and annotation texts cut hard at this length, unmarked. */
export const WRAPPER_TEXT_MAX = 320;
const amTextLimit = (x: string): boolean => x.length >= WRAPPER_TEXT_MAX;

/** What the source could not deliver: shown in the probe report so Joe decides before `--tw-aus`. */
export interface QuellGrenzen {
  /** Tasks with exactly the wrapper's maximum of annotations: further ones are probably missing. */
  annotationenAmLimit: number;
  /** Tasks whose title or an annotation has exactly the wrapper's text limit (cut, unmarked). */
  textVermutlichGekuerzt: number;
  /** Up to 10 uuids per kind, for a look in Taskwarrior. */
  beispiele: { annotationenAmLimit: string[]; textVermutlichGekuerzt: string[] };
  /** Tasks that came with dependencies; 0 means the source sent none (no `braucht` lines). */
  aufgabenMitDepends: number;
  hinweise: string[];
}

export function quellGrenzen(tasks: readonly ImportTask[]): QuellGrenzen {
  const amLimit = tasks.filter((t) => t.annotations.length >= WRAPPER_ANN_MAX);
  const gekuerzt = tasks.filter(
    (t) => amTextLimit(t.description) || t.annotations.some((a) => amTextLimit(a.description))
  );
  const mitDepends = tasks.filter((t) => t.depends.length > 0).length;
  const hinweise: string[] = [];
  if (tasks.length && mitDepends === 0)
    hinweise.push('Die Quelle liefert keine Abhängigkeiten (depends): aus Taskwarrior entstehen keine braucht-Zeilen.');
  if (amLimit.length)
    hinweise.push(
      `${amLimit.length} Aufgabe(n) mit ${WRAPPER_ANN_MAX} Annotationen (Wrapper-Grenze): weitere Annotationen fehlen vermutlich.`
    );
  if (gekuerzt.length)
    hinweise.push(
      `${gekuerzt.length} Aufgabe(n) mit Titel oder Annotation von genau ${WRAPPER_TEXT_MAX} Zeichen: vermutlich gekürzt.`
    );
  return {
    annotationenAmLimit: amLimit.length,
    textVermutlichGekuerzt: gekuerzt.length,
    beispiele: {
      annotationenAmLimit: amLimit.slice(0, 10).map((t) => t.uuid),
      textVermutlichGekuerzt: gekuerzt.slice(0, 10).map((t) => t.uuid),
    },
    aufgabenMitDepends: mitDepends,
    hinweise,
  };
}

export interface ImportBericht {
  modus: 'probe' | 'echt';
  zeit: string;
  quelle: { antworten: number; aufgaben: number; fehler: string[] };
  /** Limits of the source (wrapper v8.5): cut annotations, missing depends. */
  quelleGrenzen?: QuellGrenzen;
  jeAbteilung: ImportPlan['jeAbteilung'];
  summe: { offen: number; erledigt: number };
  zuSchreiben: { neu: number; ergaenzt: number; vervollstaendigt: number; schon: number };
  konflikte: Konflikt[];
  nichtAbbildbar: NichtAbbildbar[];
  ungenutzteFelder: Record<string, number>;
  verworfen: ImportPlan['verworfen'];
  kandidaten: { anzahl: number; datei: string | null };
  meilensteine: ImportPlan['meilensteine'];
  doppelteNs: ImportPlan['doppelteNs'];
  ordner: ImportPlan['ordner'];
  unbekannteAbteilungen: ImportPlan['unbekannteAbteilungen'];
  geschrieben?: ApplyResult;
  /** Echt run: a second plan over the store afterwards; `zuSchreiben` should read 0 there. */
  nachher?: { zuSchreiben: ImportBericht['zuSchreiben']; konflikte: number };
}

export function bericht(
  modus: 'probe' | 'echt',
  plan: ImportPlan,
  quelle: ImportBericht['quelle'],
  kandidatenDatei: string | null,
  zeit: string,
  grenzen?: QuellGrenzen
): ImportBericht {
  const summe = { offen: 0, erledigt: 0 };
  for (const v of Object.values(plan.jeAbteilung)) {
    summe.offen += v.offen;
    summe.erledigt += v.erledigt;
  }
  return {
    modus,
    zeit,
    quelle,
    ...(grenzen ? { quelleGrenzen: grenzen } : {}),
    jeAbteilung: plan.jeAbteilung,
    summe,
    zuSchreiben: {
      neu: plan.karten.filter((c) => c.art === 'neu').length,
      ergaenzt: plan.karten.filter((c) => c.art === 'ergaenzt').length,
      vervollstaendigt: plan.karten.filter((c) => c.art === 'vervollstaendigt').length,
      schon: plan.schon,
    },
    konflikte: plan.konflikte,
    nichtAbbildbar: plan.nichtAbbildbar,
    ungenutzteFelder: plan.ungenutzteFelder,
    verworfen: plan.verworfen,
    kandidaten: { anzahl: plan.kandidaten.length, datei: kandidatenDatei },
    meilensteine: plan.meilensteine,
    doppelteNs: plan.doppelteNs,
    ordner: plan.ordner,
    unbekannteAbteilungen: plan.unbekannteAbteilungen,
  };
}

/** The candidates file: one JSON object per line. */
export function kandidatenJsonl(k: readonly Kandidat[]): string {
  return k.map((x) => JSON.stringify(x)).join('\n') + (k.length ? '\n' : '');
}
