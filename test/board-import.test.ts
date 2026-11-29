/**
 * @fileoverview The one-off Taskwarrior import (Stufe 2, Block 9): parsing the wrapper's answer
 * shapes, the neon filter, open and finished mappings, idempotency over the uuid, the decision
 * candidates file and a probe that writes nothing (board/board-import.ts, src/board-import.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../src/board/board-store.js';
import { deriveKarte } from '../src/board/board-karte.js';
import { nsHash } from '../src/board/board-ntask.js';
import {
  applyPlan,
  listPayload,
  neonAbt,
  parseImportAnswer,
  parseImportFile,
  planImport,
  quellGrenzen,
  twToIso,
  WRAPPER_ANN_MAX,
  WRAPPER_TEXT_MAX,
  type ImportTask,
} from '../src/board/board-import.js';
import { parseArgs, runImport, serverProblem } from '../src/board-import.js';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const MISSING = '99999999-9999-4999-8999-999999999999';
const FIXTURE = join(__dirname, 'fixtures', 'board-import', 'antworten.json');
const NOW = '2026-11-30T09:00:00.000Z';

let dir: string;
let store: BoardStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'board-import-'));
  store = new BoardStore(join(dir, 'board'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const task = (over: Record<string, unknown>) => ({
  uuid: A,
  description: 'Aufgabe',
  project: 'neon.verkehr',
  status: 'pending',
  ...over,
});
const parse = (...raw: Record<string, unknown>[]): ImportTask[] => {
  const r = parseImportAnswer(raw);
  if ('error' in r) throw new Error(r.error);
  return r;
};
const fixtureTasks = () => parseImportFile(readFileSync(FIXTURE, 'utf8')).tasks;

describe('wrapper answer shapes', () => {
  const t = task({
    annotations: [{ entry: '20261101T080000Z', description: 'owner: welt-w2' }],
    start: '20261105T090000Z',
  });
  it('reads a bare list, {tasks}, {aufgaben} and the envelope', () => {
    for (const a of [
      [t],
      { tasks: [t] },
      { aufgaben: [t] },
      { ok: true, ergebnis: [t] },
      { ok: true, ergebnis: { tasks: [t] } },
      { ergebnis: { aufgaben: [t] } },
    ]) {
      const r = parseImportAnswer(a);
      expect(Array.isArray(r) && r.length).toBe(1);
    }
  });
  it('keeps the full annotations and start/wait that tw-source drops', () => {
    const [x] = parse(t);
    expect(x.annotations).toEqual([{ entry: '20261101T080000Z', description: 'owner: welt-w2' }]);
    expect(x.start).toBe('20261105T090000Z');
  });
  it('answers errors', () => {
    expect(parseImportAnswer({ fehler: 'kein Zugriff' })).toEqual({ error: 'wrapper: kein Zugriff' });
    expect(parseImportAnswer({ ok: false })).toHaveProperty('error');
    expect(parseImportAnswer('{nope')).toEqual({ error: 'answer is not JSON' });
    expect(parseImportAnswer({ ergebnis: 5 })).toHaveProperty('error');
  });
  it('drops a row without a uuid and reads a file of several answers; a broken one is reported', () => {
    expect(parse(t, { description: 'x' })).toHaveLength(1);
    const f = parseImportFile(
      `${JSON.stringify([t])}\nnot json\n${JSON.stringify({ tasks: [{ ...t, description: 'neu' }] })}\n`
    );
    expect(f.antworten).toBe(2);
    expect(f.fehler).toHaveLength(1);
    expect(f.tasks).toHaveLength(1);
    expect(f.tasks[0].description).toBe('neu');
  });
  it('builds the paged list request', () => {
    expect(listPayload('verkehr', 'completed', 200)).toEqual({
      cmd: 'list',
      project: 'neon.verkehr',
      status: 'completed',
      limit: 200,
      offset: 200,
    });
  });
  it('converts times', () => {
    expect(twToIso('20261130T090000Z')).toBe('2026-11-30T09:00:00.000Z');
    expect(twToIso('nonsense')).toBeNull();
    expect(neonAbt('neon')).toEqual({ abt: null });
    expect(neonAbt('neonx.y')).toBeNull();
  });
});

describe('plan and mapping', () => {
  const plan = () => planImport(fixtureTasks(), store, { jetzt: NOW, nowMs: Date.parse(NOW) });

  it('takes only neon.*, no deleted, milestones only listed', () => {
    const p = plan();
    expect(p.karten.map((c) => c.task).sort()).toEqual([A, B, C]);
    expect(p.verworfen).toEqual({ fremdesProjekt: 1, geloescht: 1, andererStatus: 0 });
    expect(p.meilensteine).toEqual([
      { uuid: '66666666-6666-4666-8666-666666666666', titel: 'Meilenstein M1', abt: 'plattform', status: 'pending' },
    ]);
    expect(p.jeAbteilung.verkehr).toEqual({ offen: 2, erledigt: 0 });
    expect(p.jeAbteilung.hud).toEqual({ offen: 0, erledigt: 1 });
    expect(p.ungenutzteFelder.priority).toBe(1);
  });

  it('maps an open started task: head, owner, status, notes with prefixes, braucht inside the import only', () => {
    applyPlan(plan(), store);
    const z = deriveKarte(store.read(A))!;
    expect(z.kopf).toMatchObject({
      titel: 'Reaktive Bots',
      abt: 'verkehr',
      art: 'task',
      tw: A,
      ns: nsHash('Reaktive Bots', 'neon.verkehr'),
    });
    expect(z.status).toBe('aktiv');
    expect(z.startTs).toBe('2026-11-05T09:00:00.000Z');
    expect(z.zustaendig).toEqual({ session: null, name: 'welt-w2' });
    expect(z.braucht).toEqual([B]);
    expect(z.tags).toEqual(['plan', 'joe_ok']);
    const notes = store
      .read(A)
      .filter((e) => e.station === 'notiz')
      .map((e) => e.text);
    expect(notes).toEqual(['plan: erst messen', 'joe: erst mergen, dann Runde 2']);
    expect(store.read(A)[0].ts).toBe('2026-11-01T08:00:00.000Z');
  });

  it('maps wait/waiting to wartet with the date, and takes ns from an annotation', () => {
    const [w] = parse(
      task({ uuid: B, status: 'waiting', wait: '20261210T000000Z', annotations: [{ description: 'ns: abcdef01' }] })
    );
    const p = planImport([w], store, { jetzt: NOW });
    applyPlan(p, store);
    const z = deriveKarte(store.read(B))!;
    expect(z.status).toBe('wartet');
    expect(z.statusGrund).toBe('wartet bis 2026-12-10');
    expect(z.kopf.ns).toBe('abcdef01');
    expect(store.read(B).some((e) => e.station === 'notiz')).toBe(false);
  });

  it('a task with neither start nor wait stays neu', () => {
    applyPlan(planImport(parse(task({})), store, { jetzt: NOW }), store);
    expect(deriveKarte(store.read(A))!.status).toBe('neu');
  });

  it('maps a finished task to a read-only head at its end, with its notes as kommentar', () => {
    applyPlan(plan(), store);
    const e = store.read(C);
    expect(e[0].station).toBe('karte');
    expect(e[0].ts).toBe('2026-10-10T12:00:00.000Z');
    const z = deriveKarte(e)!;
    expect(z.kopf.nurLesen).toBe(true);
    expect(z.status).toBe('fertig');
    expect(z.fertigTs).toBe('2026-10-10T12:00:00.000Z');
    expect(e.filter((x) => x.station !== 'karte' && x.station !== 'kommentar')).toEqual([]);
    expect(e.filter((x) => x.station === 'kommentar').map((x) => x.text)).toEqual([
      'next: Chip ausblenden',
      'Joe 09.11. passt',
    ]);
  });

  it('reports what the board cannot carry', () => {
    const [x] = parse(task({ description: 'Z'.repeat(250), tags: ['Gross', 'ok'], depends: [MISSING] }));
    const p = planImport([x], store, { jetzt: NOW });
    const felder = p.nichtAbbildbar.map((n) => n.feld);
    expect(felder).toEqual(expect.arrayContaining(['description', 'tags', 'depends']));
    applyPlan(p, store);
    expect(deriveKarte(store.read(A))!.kopf.titel).toHaveLength(200);
  });
});

describe('idempotency', () => {
  it('a second run writes nothing twice', () => {
    const tasks = fixtureTasks();
    const first = applyPlan(planImport(tasks, store, { jetzt: NOW }), store);
    expect(first.fehler).toEqual([]);
    expect(first.karten).toBe(3);
    const sizes = store.tasks().map((t) => store.read(t).length);
    const second = planImport(tasks, store, { jetzt: NOW });
    expect(second.karten).toEqual([]);
    expect(second.schon).toBe(3);
    expect(applyPlan(second, store).zeilen).toBe(0);
    expect(store.tasks().map((t) => store.read(t).length)).toEqual(sizes);
  });

  it('adds the head to an existing Taskwarrior-linked protocol instead of making a new card', () => {
    store.append({
      task: A,
      station: 'ursache',
      text: 'schon da',
      autor: { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' },
      projekt: 'neon',
    });
    const p = planImport(fixtureTasks(), store, { jetzt: NOW });
    expect(p.karten.find((c) => c.task === A)!.art).toBe('ergaenzt');
    applyPlan(p, store);
    const e = store.read(A);
    expect(e[0].station).toBe('ursache');
    expect(deriveKarte(e)!.kopf.tw).toBe(A);
    expect(store.tasks().filter((t) => t === A)).toHaveLength(1);
  });

  it('abort after the head: the second run completes the card, the third changes nothing', () => {
    const tasks = fixtureTasks();
    const p = planImport(tasks, store, { jetzt: NOW });
    const a = p.karten.find((c) => c.task === A)!;
    const c = p.karten.find((x) => x.task === C)!;
    store.appendImport(a.lines[0].input, a.lines[0].ts); // head only
    store.appendImport(c.lines[0].input, c.lines[0].ts);
    store.appendImport(c.lines[1].input, c.lines[1].ts); // head + first comment
    const second = planImport(tasks, store, { jetzt: NOW });
    expect(
      second.karten
        .filter((x) => x.art === 'vervollstaendigt')
        .map((x) => x.task)
        .sort()
    ).toEqual([A, C]);
    expect(second.karten.find((x) => x.task === A)!.lines).toHaveLength(a.lines.length - 1);
    expect(second.karten.find((x) => x.task === C)!.lines).toHaveLength(c.lines.length - 2);
    const r = applyPlan(second, store);
    expect(r.fehler).toEqual([]);
    expect(store.read(A)).toHaveLength(a.lines.length);
    expect(store.read(C)).toHaveLength(c.lines.length);
    expect(deriveKarte(store.read(A))!.braucht).toEqual([B]);
    const third = planImport(tasks, store, { jetzt: NOW });
    expect(third.karten).toEqual([]);
    expect(third.schon).toBe(3);
    const sizes = store.tasks().map((t) => store.read(t).length);
    expect(applyPlan(third, store).zeilen).toBe(0);
    expect(store.tasks().map((t) => store.read(t).length)).toEqual(sizes);
  });

  it('a uuid with a head that is not from this import is a conflict', () => {
    store.append({
      task: A,
      station: 'karte',
      karte: { titel: 'Anderes', abt: null, art: 'task' },
      text: 'x',
      autor: null,
      projekt: 'neon',
    });
    const p = planImport(fixtureTasks(), store, { jetzt: NOW });
    expect(p.konflikte.map((k) => k.uuid)).toEqual([A]);
    expect(p.karten.map((c) => c.task)).not.toContain(A);
  });

  it('a board card with the same ns is a conflict, not a twin', () => {
    store.append({
      task: MISSING,
      station: 'karte',
      karte: { titel: 'Reaktive Bots', abt: 'verkehr', art: 'task', ns: nsHash('Reaktive Bots', 'neon.verkehr') },
      text: 'x',
      autor: null,
      projekt: 'neon',
    });
    const p = planImport(fixtureTasks(), store, { jetzt: NOW });
    expect(p.konflikte[0].grund).toMatch(/ns .* belongs to the board card/);
  });
});

describe('decision candidates', () => {
  it('without the option nothing is belegt, not even the exact joe: prefix', () => {
    const p = planImport(fixtureTasks(), store, { jetzt: NOW });
    expect(p.kandidaten.length).toBe(4);
    expect(p.kandidaten.every((k) => !k.belegt && k.unklar)).toBe(true);
    expect(p.kandidaten.find((k) => k.id === 'tw-11111111-1')!.unklar_grund).toBe('Wrapper sichert Präfix nicht ab');
  });

  it('writes joe annotations and the joe_ok tag word for word, with the date', () => {
    const p = planImport(fixtureTasks(), store, { jetzt: NOW, joePraefixBelegt: true });
    const ann = p.kandidaten.find((k) => k.id === 'tw-11111111-1')!;
    expect(ann).toMatchObject({
      id: 'tw-11111111-1',
      quelle: `tw:${A}`,
      quelle_typ: 'tw',
      zitat: 'joe: erst mergen, dann Runde 2',
      datum: '2026-11-03',
      zeit: '2026-11-03T08:00:00.000Z',
      art_vorschlag: 'entscheidung',
      belegt: true,
      unklar: false,
      unklar_grund: null,
      vorschlag_bezug: [`karte:${A}`],
      kontext: 'Reaktive Bots',
      zitat_typ: 'annotation',
    });
    const tags = p.kandidaten.filter((k) => k.marker === 'joe_ok');
    expect(tags.map((k) => k.quelle).sort()).toEqual([`tw:${A}`, `tw:${C}`]);
    expect(tags.every((k) => k.zitat === 'joe_ok (Tag in Taskwarrior)' && k.zitat_typ === 'tag')).toBe(true);
    expect(tags.every((k) => !k.belegt && k.unklar && k.unklar_grund === 'nur Tag joe_ok, kein Wortlaut')).toBe(true);
    expect(tags.every((k) => k.datum !== null)).toBe(true);
    expect(tags.every((k) => k.hinweis === 'Tag joe_ok (laut Plattform verlässlicher)')).toBe(true);
    expect(p.kandidaten.filter((k) => k.marker === 'joe').every((k) => k.hinweis === undefined)).toBe(true);
    const exakt = p.kandidaten.find((k) => k.id === 'tw-11111111-1')!;
    expect(exakt.belegt).toBe(true);
    // "Joe 09.11. passt" is not the wrapper's `joe:` prefix: a suggestion, not Joe's word
    const lose = p.kandidaten.find((k) => k.zitat.startsWith('Joe 09.11.'))!;
    expect(lose).toMatchObject({
      belegt: false,
      unklar: true,
      unklar_grund: 'Präfix nicht exakt "joe:", kann Agententext sein',
    });
    expect(p.kandidaten.some((k) => k.zitat.startsWith('Joe 09.11.'))).toBe(true);
    // none of it reaches the board
    applyPlan(p, store);
    expect(store.read(A).some((e) => e.station === 'entscheidung')).toBe(false);
  });
});

describe('departments (W4), double ns (K8), index stop (B2)', () => {
  it('an unknown or missing department goes to _ohne and is reported', () => {
    const ts = parse(
      task({ uuid: A, project: 'neon.verkehr' }),
      task({ uuid: B, project: 'neon.gp', description: 'x' }),
      task({ uuid: C, project: 'neon', description: 'y' })
    );
    const p = planImport(ts, store, { jetzt: NOW, abteilungen: ['verkehr'] });
    expect(p.karten.map((c) => [c.task, c.projekt]).sort()).toEqual([
      [A, 'neon'],
      [B, '_ohne'],
      [C, '_ohne'],
    ]);
    expect(p.unbekannteAbteilungen).toEqual({ gp: 1 });
    expect(p.ordner).toEqual({ neon: 1, _ohne: 2 });
    expect(p.nichtAbbildbar.some((n) => n.feld === 'abt' && n.uuid === B)).toBe(true);
    applyPlan(p, store);
    expect(store.projektOf(B)).toBe('_ohne');
    expect(store.projektOf(A)).toBe('neon');
  });

  it('two tasks with one title and project share an ns: reported, both imported', () => {
    const ts = parse(task({ uuid: A, description: 'Gleich' }), task({ uuid: B, description: 'Gleich' }));
    const p = planImport(ts, store, { jetzt: NOW });
    expect(p.karten).toHaveLength(2);
    expect(p.doppelteNs).toEqual([{ ns: nsHash('Gleich', 'neon.verkehr'), uuids: [A, B] }]);
  });

  it('the store stops on a card with a protocol in two project folders', () => {
    const line = JSON.stringify({
      v: 1,
      id: 'e1',
      ts: NOW,
      task: A,
      station: 'notiz',
      text: 'x',
      refs: [],
      autor: null,
    });
    for (const p of ['neon', '_ohne']) {
      mkdirSync(join(dir, 'board', 'projekte', p, 'karten'), { recursive: true });
      writeFileSync(join(dir, 'board', 'projekte', p, 'karten', `${A}.jsonl`), `${line}\n`);
    }
    expect(() => new BoardStore(join(dir, 'board')).tasks()).toThrow(/two project folders/);
  });
});

describe('limits of the source (wrapper v8.5)', () => {
  it('counts tasks at the annotation limit, probably cut texts, and says when no depends came', () => {
    const viele = Array.from({ length: WRAPPER_ANN_MAX }, (_, i) => ({
      description: `n${i}`,
      entry: '20261101T000000Z',
    }));
    const tasks = parse(
      task({ uuid: A, annotations: viele }),
      task({ uuid: B, annotations: [{ description: 'x'.repeat(WRAPPER_TEXT_MAX) }] }),
      task({ uuid: C, annotations: [{ description: 'kurz …' }, { description: 'y'.repeat(WRAPPER_TEXT_MAX - 1) }] })
    );
    const g = quellGrenzen(tasks);
    expect(g.annotationenAmLimit).toBe(1);
    expect(g.beispiele.annotationenAmLimit).toEqual([A]);
    expect(g.textVermutlichGekuerzt).toBe(1);
    expect(g.beispiele.textVermutlichGekuerzt).toEqual([B]);
    expect(g.aufgabenMitDepends).toBe(0);
    expect(g.hinweise.join(' ')).toMatch(/keine Abhängigkeiten.*braucht/);
    expect(g.hinweise).toHaveLength(3);
  });

  it('says nothing about depends when tasks bring them', () => {
    const g = quellGrenzen(parse(task({ uuid: A, depends: [B] }), task({ uuid: B })));
    expect(g.aufgabenMitDepends).toBe(1);
    expect(g.hinweise).toEqual([]);
  });

  it('the probe report carries the block', () => {
    const rep = runImport(
      { modus: 'probe', daten: join(dir, 'daten'), tw: FIXTURE, out: join(dir, 'o') },
      () => new Date(NOW)
    );
    expect(rep.quelleGrenzen).toBeDefined();
    expect(rep.quelleGrenzen?.annotationenAmLimit).toBe(0);
  });
});

describe('command line', () => {
  it('a real run needs the service declared stopped and refuses a live pid file', () => {
    const base = { modus: 'echt' as const, daten: join(dir, 'd'), tw: FIXTURE, out: join(dir, 'o') };
    expect(serverProblem(base)).toMatch(/--server-gestoppt/);
    expect(() => runImport(base)).toThrow(/--server-gestoppt/);
    expect(serverProblem({ ...base, serverGestoppt: true })).toBeNull();
    mkdirSync(base.daten, { recursive: true });
    writeFileSync(join(base.daten, 'web.pid'), String(process.pid));
    expect(serverProblem({ ...base, serverGestoppt: true })).toMatch(/running process/);
    expect(serverProblem({ ...base, modus: 'probe' })).toBeNull();
  });

  const out = () => join(dir, 'out');
  const snapshot = (root: string): string[] => {
    const acc: string[] = [];
    const walk = (d: string) => {
      for (const n of readdirSync(d).sort()) {
        const f = join(d, n);
        const s = statSync(f);
        acc.push(`${f}:${s.mtimeMs}:${s.size}`);
        if (s.isDirectory()) walk(f);
      }
    };
    if (existsSync(root)) walk(root);
    return acc;
  };

  it('--probe writes nothing into the store but the report and the candidates file', () => {
    const daten = join(dir, 'daten');
    const before = snapshot(daten);
    const rep = runImport({ modus: 'probe', daten, tw: FIXTURE, out: out() }, () => new Date(NOW));
    expect(snapshot(daten)).toEqual(before);
    expect(existsSync(join(daten, 'board'))).toBe(false);
    expect(rep.summe).toEqual({ offen: 2, erledigt: 1 });
    expect(rep.zuSchreiben).toEqual({ neu: 3, ergaenzt: 0, vervollstaendigt: 0, schon: 0 });
    expect(rep.kandidaten.anzahl).toBe(4);
    expect(rep.meilensteine).toHaveLength(1);
    expect(existsSync(join(out(), 'import-bericht-probe.json'))).toBe(true);
    const lines = readFileSync(join(out(), 'kandidaten-tw.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(4);
    expect(JSON.parse(lines[0]).quelle_typ).toBe('tw');
  });

  it('--echt writes the cards, then a second --echt adds nothing', () => {
    const daten = join(dir, 'daten');
    const args = { modus: 'echt' as const, daten, tw: FIXTURE, out: out(), serverGestoppt: true };
    const r1 = runImport(args, () => new Date(NOW));
    expect(r1.geschrieben).toMatchObject({ karten: 3, fehler: [] });
    expect(r1.nachher).toEqual({ zuSchreiben: { neu: 0, ergaenzt: 0, vervollstaendigt: 0, schon: 3 }, konflikte: 0 });
    const files = snapshot(join(daten, 'board'));
    const r2 = runImport(args, () => new Date(NOW));
    expect(r2.geschrieben).toMatchObject({ karten: 0, zeilen: 0 });
    expect(snapshot(join(daten, 'board'))).toEqual(files);
  });

  it('parses its arguments', () => {
    expect(parseArgs(['--probe', '--daten', '/d', '--tw', '/t.json'])).toMatchObject({
      modus: 'probe',
      out: '/d/board-import',
    });
    expect(parseArgs(['--probe', '--echt', '--daten', '/d', '--tw', '/t'])).toHaveProperty('error');
    expect(parseArgs(['--daten', '/d', '--tw', '/t'])).toHaveProperty('error');
    const full = [
      '--echt',
      '--daten',
      '/d',
      '--tw',
      '/t',
      '--server-gestoppt',
      '--port',
      '3000',
      '--joe-praefix-belegt',
    ];
    expect(parseArgs(full)).toMatchObject({ serverGestoppt: true, port: 3000, joePraefixBelegt: true });
    expect(parseArgs(full.slice(0, -1))).toMatchObject({ joePraefixBelegt: false });
    expect(parseArgs(['--probe', '--daten'])).toHaveProperty('error');
  });
});
