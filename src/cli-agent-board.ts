/**
 * @fileoverview `codeman agent board …` (downstream, Randalix fork): agents fill a problem's
 * stations on the problem board (src/board/, web/routes/board-routes.ts).
 *
 *   codeman agent board ls [--abt X] [--haengt] [--json]
 *   codeman agent board show <task>
 *   codeman agent board ursache|befund|fix|beleg|notiz <task> "<text>" [--datei pfad]… [--commit sha[@repo]]…
 *
 * Answers are one line (`ok beleg #4 (3f2a91c0)`): the board never lands in an agent's
 * context whole. There is deliberately NO verb for approval or rework: those are Joe's clicks
 * in the browser, and the server refuses them from a session.
 *
 * Exit codes: 0 ok · 1 error · 3 unknown problem · 4 refused (input, ambiguous prefix) ·
 * 5 rate limit.
 */

import { existsSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import type { Command } from 'commander';
import { describeFailure, type AgentDeps } from './cli-agent.js';
import { GLYPH, palette } from './cli-style.js';

// Literal, not spread from EXIT: cli-agent.ts imports this module, so EXIT is not initialised yet at load time.
export const BOARD_EXIT = { ok: 0, error: 1, unknown: 3, refused: 4, rateLimited: 5 } as const;

const WRITE_VERBS = ['ursache', 'befund', 'fix', 'beleg', 'notiz'] as const;
type WriteVerb = (typeof WRITE_VERBS)[number];

type Run = (json: boolean, verb: (deps: AgentDeps) => Promise<number>) => Promise<void>;

interface CardRow {
  task: string;
  title: string;
  abt: string | null;
  category: 'wait' | 'run' | 'stuck' | 'ok';
  dots: string[];
  owner: { name: string; session: { id: string; status: string } | null } | null;
  lastActivity: string | null;
  joeOk: boolean;
}

interface FlowNodeRow {
  station: string;
  title: string;
  empty?: boolean;
  state?: string;
  warn?: string;
  ts?: string;
  autor?: { name: string } | null;
  via?: string;
}

const CATEGORY_WORD: Record<CardRow['category'], string> = {
  wait: 'wartet-auf-joe',
  run: 'in-arbeit',
  stuck: 'haengt',
  ok: 'abgenommen',
};

function out(deps: AgentDeps, line: string): void {
  deps.io.out(line);
}

function failWith(deps: AgentDeps, message: string, code: number): number {
  if (deps.json) deps.io.out(JSON.stringify({ success: false, error: message }));
  else deps.io.err(palette.err(`${GLYPH.fail} ${message}`));
  return code;
}

function codeFor(status: number): number {
  if (status === 404) return BOARD_EXIT.unknown;
  if (status === 400 || status === 409 || status === 403) return BOARD_EXIT.refused;
  if (status === 429) return BOARD_EXIT.rateLimited;
  return BOARD_EXIT.error;
}

function stationMarks(dots: string[]): string {
  const letters = ['U', 'B', 'F', 'E', 'A'];
  return dots.map((d, i) => (d ? letters[i] : '·')).join('');
}

function ageOf(iso: string | null, now: number): string {
  if (!iso) return '-';
  const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3600_000));
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

export async function agentBoardLs(deps: AgentDeps, options: { abt?: string; haengt?: boolean } = {}): Promise<number> {
  const res = await deps.request(deps.ctx, { method: 'GET', path: '/api/board' });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const data = res.json.data as { tw: { state: string; error?: string }; cards: CardRow[] };
  let cards = data.cards;
  if (options.abt) cards = cards.filter((c) => c.abt === options.abt);
  if (options.haengt) cards = cards.filter((c) => c.category === 'stuck');
  if (deps.json) {
    deps.io.out(JSON.stringify({ tw: data.tw, cards }, null, 2));
    return BOARD_EXIT.ok;
  }
  const now = (deps.now ?? Date.now)();
  if (data.tw.state !== 'ok')
    out(deps, palette.muted(`taskwarrior: ${data.tw.state}${data.tw.error ? ` (${data.tw.error})` : ''}`));
  if (cards.length === 0) {
    out(deps, palette.muted('(keine Probleme)'));
    return BOARD_EXIT.ok;
  }
  for (const c of cards) {
    out(
      deps,
      `${c.task.slice(0, 8)}  ${stationMarks(c.dots)}  ${CATEGORY_WORD[c.category].padEnd(14)} ${ageOf(c.lastActivity, now).padStart(4)}  ${(c.owner?.name ?? '-').padEnd(14)} ${c.title}`
    );
  }
  return BOARD_EXIT.ok;
}

export async function agentBoardShow(deps: AgentDeps, task: string): Promise<number> {
  const res = await deps.request(deps.ctx, { method: 'GET', path: `/api/board/${encodeURIComponent(task)}` });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const data = res.json.data as { card: CardRow; flow: { nodes: FlowNodeRow[]; notes: unknown[] } };
  if (deps.json) {
    deps.io.out(JSON.stringify(data, null, 2));
    return BOARD_EXIT.ok;
  }
  const c = data.card;
  out(
    deps,
    `${c.task.slice(0, 8)} ${c.title} [${CATEGORY_WORD[c.category]}]${c.owner ? ` owner ${c.owner.name}` : ''}`
  );
  // Newest filled node per station, plus open placeholders: 3-6 lines, never the whole protocol.
  for (const st of ['ursache', 'befund', 'fix', 'beleg', 'abnahme']) {
    const nodes = data.flow.nodes.filter((n) => n.station === st);
    const last = [...nodes].reverse().find((n) => !n.empty) ?? nodes[nodes.length - 1];
    if (!last) continue;
    const extra = nodes.filter((n) => !n.empty).length > 1 ? ` (+${nodes.filter((n) => !n.empty).length - 1})` : '';
    const mark = last.empty
      ? 'fehlt'
      : last.state === 'wait'
        ? 'offen'
        : last.state === 'bad'
          ? 'nachbessern'
          : last.state === 'ok'
            ? 'ok'
            : 'da';
    out(deps, `  ${st.padEnd(8)} ${mark.padEnd(11)} ${last.title}${extra}${last.warn ? `  ! ${last.warn}` : ''}`);
  }
  if (data.flow.notes.length) out(deps, `  notizen  ${data.flow.notes.length}`);
  return BOARD_EXIT.ok;
}

export interface BoardWriteOptions {
  verb: WriteVerb;
  task: string;
  text: string;
  dateien?: string[];
  commits?: string[];
  titel?: string;
  /** Injectable for tests. */
  host?: string;
  fileExists?: (p: string) => boolean;
  cwd?: string;
}

export async function agentBoardWrite(deps: AgentDeps, o: BoardWriteOptions): Promise<number> {
  const text = o.text.trim();
  if (!text) return failWith(deps, 'text is empty', BOARD_EXIT.refused);
  const exists = o.fileExists ?? ((p: string) => existsSync(p) && statSync(p).isFile());
  const host = o.host ?? hostname().split('.')[0];
  const refs: Record<string, unknown>[] = [];
  for (const d of o.dateien ?? []) {
    const abs = resolvePath(o.cwd ?? process.cwd(), d);
    if (!exists(abs)) return failWith(deps, `--datei not found here (${host}): ${abs}`, BOARD_EXIT.refused);
    refs.push({ art: 'datei', host, pfad: abs });
  }
  for (const c of o.commits ?? []) {
    const [sha, repo] = c.split('@');
    if (!/^[0-9a-f]{4,40}$/i.test(sha)) return failWith(deps, `--commit is not a sha: ${c}`, BOARD_EXIT.refused);
    refs.push(repo ? { art: 'commit', sha, repo } : { art: 'commit', sha });
  }
  if (o.verb === 'beleg' && !refs.some((r) => r.art === 'datei')) {
    return failWith(deps, 'beleg needs --datei <pfad> (image, video, log)', BOARD_EXIT.refused);
  }
  const warn = o.verb === 'fix' && !refs.some((r) => r.art === 'commit');
  const body: Record<string, unknown> = { station: o.verb, text, refs };
  if (o.titel) body.titel = o.titel;
  const res = await deps.request(deps.ctx, {
    method: 'POST',
    path: `/api/board/${encodeURIComponent(o.task)}/eintrag`,
    body,
  });
  if (!res.json?.success) return failWith(deps, describeFailure(res), codeFor(res.status));
  const d = res.json.data as { nr: number; task: string; station: string };
  if (deps.json) {
    deps.io.out(JSON.stringify({ ...d, ...(warn ? { warning: 'fix without --commit' } : {}) }));
    return BOARD_EXIT.ok;
  }
  out(
    deps,
    `ok ${d.station} #${d.nr} (${d.task.slice(0, 8)})${warn ? ' – Warnung: fix ohne --commit, Karte zeigt gelb' : ''}`
  );
  return BOARD_EXIT.ok;
}

const collect = (v: string, prev: string[] = []) => [...prev, v];

export function registerBoardCommands(agent: Command, run: Run): void {
  const board = agent
    .command('board')
    .description(
      "Problem board (Taskwarrior tag problem): ls, show, and write a station: ursache, befund, fix, beleg, notiz. Approval is Joe's click in the browser, never a CLI verb"
    );

  board
    .command('ls', { isDefault: true })
    .description('Problems, one line each: id, stations (U B F E A), state, age, owner, title')
    .option('--abt <abt>', 'Only this department (welt, fahrzeuge, …)')
    .option('--haengt', 'Only problems without a new entry for 48 h')
    .option('--json', 'Machine-readable output')
    // `ls` is the default, so an unknown verb (`board abnahme …`) would land here: refuse it.
    .argument('[unknown...]')
    .action((unknown: string[], opts: { abt?: string; haengt?: boolean; json?: boolean }) => {
      if (unknown.length) {
        const approval = unknown[0] === 'abnahme' || unknown[0] === 'nachbessern';
        console.error(
          palette.err(
            `${GLYPH.fail} unknown board verb "${unknown[0]}"${approval ? ": approval and rework are Joe's clicks in the browser, never a CLI verb" : ' (ls, show, ursache, befund, fix, beleg, notiz)'}`
          )
        );
        process.exitCode = BOARD_EXIT.refused;
        return;
      }
      return run(Boolean(opts.json), (deps) => agentBoardLs(deps, { abt: opts.abt, haengt: opts.haengt }));
    });

  board
    .command('show <task>')
    .description('One problem as 3-6 lines (task = uuid or unique prefix)')
    .option('--json', 'Machine-readable output (full flow)')
    .action((task: string, opts: { json?: boolean }) => run(Boolean(opts.json), (deps) => agentBoardShow(deps, task)));

  const help: Record<WriteVerb, string> = {
    ursache: 'Cause',
    befund: 'Finding (measurement, log)',
    fix: 'Fix (give --commit)',
    beleg: 'Evidence after the fix (needs --datei)',
    notiz: 'Note (not a station)',
  };
  for (const verb of WRITE_VERBS) {
    board
      .command(`${verb} <task> <text...>`)
      .description(`${help[verb]}; first line is the title. One line back`)
      .option('--datei <pfad>', 'File as reference (repeatable); checked here, stored with this host', collect)
      .option('--commit <sha[@repo]>', 'Commit as reference (repeatable)', collect)
      .option('--titel <titel>', 'Problem title, shown only while Taskwarrior does not know the task')
      .option('--json', 'Machine-readable output')
      .action(
        (
          task: string,
          words: string[],
          opts: { datei?: string[]; commit?: string[]; titel?: string; json?: boolean }
        ) =>
          run(Boolean(opts.json), (deps) =>
            agentBoardWrite(deps, {
              verb,
              task,
              text: words.join(' '),
              dateien: opts.datei,
              commits: opts.commit,
              titel: opts.titel,
            })
          )
      );
  }
}
