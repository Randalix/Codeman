/**
 * @fileoverview `abteilungs_leitung` (board.json, per project): loading (only known departments, one line of at most 64
 * characters, own keys only, never a crash, one warning without values), the service rule (the SAME matchRolle rule as an
 * area's lead: id prefix, name, a name with a suffix, two hits = nobody, a session that does not run = nobody), the single
 * rule `istLeitungDerAbteilung` (area route or department lead), and the counter-check that the setting never moves a
 * card in the tree or on the project map.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjects } from '../src/board/board-projects.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService, type BoardSessionView } from '../src/board/board-service.js';
import { TwSource, type BoardConfig } from '../src/board/tw-source.js';

const cfgMit = (abteilungsLeitung: unknown, extra: Record<string, unknown> = {}, projekt = 'neon'): BoardConfig =>
  ({
    projekte: {
      [projekt]: {
        name: 'Neon Getaway',
        abteilungen: ['welt', 'gameplay'],
        ...(abteilungsLeitung === undefined ? {} : { abteilungs_leitung: abteilungsLeitung }),
        ...extra,
      },
    },
  }) as never;
const leitung = (c: BoardConfig, p = 'neon') => loadProjects(c).list.find((x) => x.key === p)!.abteilungsLeitung;

describe('loading abteilungs_leitung', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());
  const warnungen = () => warn.mock.calls.map((c) => c.join(' ')).filter((t) => t.includes('abteilungs_leitung'));

  it('a valid entry is kept; a missing key is {}', () => {
    expect(leitung(cfgMit({ gameplay: '0aa31b5f' }))).toEqual({ gameplay: '0aa31b5f' });
    expect(leitung(cfgMit(undefined))).toEqual({});
    expect(warnungen()).toEqual([]);
  });

  it('an unknown department is ignored, with one warning that names no value', () => {
    expect(leitung(cfgMit({ kueche: 'geheimer-name', gameplay: 'gp-leitung' }))).toEqual({ gameplay: 'gp-leitung' });
    const w = warnungen();
    expect(w.length).toBeGreaterThan(0);
    expect(w.join('\n')).toContain('kueche');
    expect(w.join('\n')).not.toContain('geheimer-name');
  });

  it.each([
    ['a number', 7],
    ['an empty text', ''],
    ['blanks only', '   '],
    ['a list', ['gp']],
    ['null', null],
    ['an object', { a: 1 }],
    ['two lines', 'gp\nleitung'],
  ])('a value that is %s is ignored', (_n, wert) => {
    expect(leitung(cfgMit({ gameplay: wert }))).toEqual({});
  });

  it("a value longer than 64 characters is cut to 64 (like an area's leitung)", () => {
    expect(leitung(cfgMit({ gameplay: 'x'.repeat(100) })).gameplay).toHaveLength(64);
  });

  it.each([
    ['a number', 5],
    ['a list', ['gameplay']],
    ['a text', 'gameplay'],
    ['null', null],
  ])('the whole key as %s is ignored (a warning, no crash)', (n, wert) => {
    // a project of its own per case: the log keeps each warning once per process
    const p = `ganz-${n.replace(/\W/g, '')}`;
    expect(leitung(cfgMit(wert, {}, p), p)).toEqual({});
    expect(warnungen().join('\n')).toContain(p);
  });

  it('__proto__, constructor and prototype as keys are never taken (own keys only)', () => {
    const roh = JSON.parse(
      '{"__proto__": "boese", "constructor": "boese", "prototype": "boese", "gameplay": "gp-leitung"}'
    );
    const c = cfgMit(roh, { abteilungen: ['welt', 'gameplay', '__proto__', 'constructor'] });
    const l = leitung(c);
    expect(l).toEqual({ gameplay: 'gp-leitung' });
    expect(Object.keys(l)).toEqual(['gameplay']);
    expect(({} as Record<string, unknown>).boese).toBeUndefined();
    expect(Object.getPrototypeOf(l)).toBe(Object.prototype);
    expect(Object.hasOwn(l, '__proto__')).toBe(false);
  });

  it('neon without a list of its own takes the standard departments', () => {
    const c = {
      projekte: { neon: { name: 'Neon', abteilungs_leitung: { gameplay: 'gp', ui: 'ui-l', ausland: 'x' } } },
    } as never;
    expect(leitung(c)).toEqual({ gameplay: 'gp', ui: 'ui-l' });
  });

  it('a project that is not neon and names no departments takes none', () => {
    const c = { projekte: { andere: { name: 'A', abteilungs_leitung: { gameplay: 'gp' } } } } as never;
    expect(leitung(c, 'andere')).toEqual({});
  });

  it('without projects (the old single format) and without any board.json: {}', () => {
    expect(loadProjects({} as never).list[0].abteilungsLeitung).toEqual({});
    expect(loadProjects(null).list[0].abteilungsLeitung).toEqual({});
  });

  it('the same warning is logged once, not on every read of the config', () => {
    const c = cfgMit({ kueche: 'x' });
    loadProjects(c);
    const nach1 = warnungen().length;
    loadProjects(c);
    loadProjects(c);
    expect(warnungen().length).toBe(nach1);
  });
});

describe('the service rule', () => {
  let dir: string;
  const sess = (id: string, name: string): BoardSessionView => ({ id, name, status: 'idle', suspended: false });
  const dienst = (c: BoardConfig, sessions: BoardSessionView[]) => {
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    return new BoardService(
      new BoardStore(dir),
      tw,
      () => sessions,
      Date.now,
      () => loadProjects(c)
    );
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-abt-leitung-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  const GP = '0aa31b5f-1111-4111-8111-111111111111';
  const ANDERE = '0bb31b5f-2222-4222-8222-222222222222';

  it('an id prefix (8+ characters) and a name hit; the right session is the lead, another is not', () => {
    const s = [sess(GP, 'gameplay-w1'), sess(ANDERE, 'welt-w2')];
    const byId = dienst(cfgMit({ gameplay: '0aa31b5f' }), s);
    expect(byId.istAbteilungsLeitung('neon', 'gameplay', GP)).toBe(true);
    expect(byId.istAbteilungsLeitung('neon', 'gameplay', ANDERE)).toBe(false);
    expect(byId.abteilungsLeitungOf('neon', 'gameplay')?.id).toBe(GP);
    const byName = dienst(cfgMit({ gameplay: 'gameplay-w1' }), s);
    expect(byName.istAbteilungsLeitung('neon', 'gameplay', GP)).toBe(true);
  });

  it('a name with a suffix: the entry "gameplay-leitung" meets the session "gameplay-leitung (Huff)" (as matchRolle)', () => {
    const s = [sess(GP, 'gameplay-leitung (Huff)')];
    const d = dienst(cfgMit({ gameplay: 'gameplay-leitung' }), s);
    expect(d.istAbteilungsLeitung('neon', 'gameplay', GP)).toBe(true);
    // the other way round is no match: the suffix belongs to the session's name
    expect(
      dienst(cfgMit({ gameplay: 'gameplay-leitung (Huff)' }), [sess(GP, 'gameplay-leitung')]).istAbteilungsLeitung(
        'neon',
        'gameplay',
        GP
      )
    ).toBe(false);
  });

  it('two sessions with that name: nobody is the lead (ambiguous); a session that does not run: nobody', () => {
    const zwei = [sess(GP, 'gameplay-leitung'), sess(ANDERE, 'gameplay-leitung (Albus)')];
    const d = dienst(cfgMit({ gameplay: 'gameplay-leitung' }), zwei);
    expect(d.abteilungsLeitungOf('neon', 'gameplay')).toBeNull();
    expect(d.istAbteilungsLeitung('neon', 'gameplay', GP)).toBe(false);
    const keine = dienst(cfgMit({ gameplay: 'gameplay-leitung' }), []);
    expect(keine.abteilungsLeitungOf('neon', 'gameplay')).toBeNull();
    expect(keine.istAbteilungsLeitung('neon', 'gameplay', GP)).toBe(false);
  });

  it('no entry, another department, no department, an unknown project: nobody', () => {
    const s = [sess(GP, 'gameplay-w1')];
    const d = dienst(cfgMit({ gameplay: 'gameplay-w1' }), s);
    expect(d.istAbteilungsLeitung('neon', 'welt', GP)).toBe(false);
    expect(d.istAbteilungsLeitung('neon', null, GP)).toBe(false);
    expect(d.abteilungsLeitungOf('neon', null)).toBeNull();
    expect(d.istAbteilungsLeitung('gibtsnicht', 'gameplay', GP)).toBe(false);
    expect(dienst(cfgMit(undefined), s).istAbteilungsLeitung('neon', 'gameplay', GP)).toBe(false);
    expect(d.abteilungsLeitungEingetragen('neon', 'gameplay')).toBe(true);
    expect(d.abteilungsLeitungEingetragen('neon', 'welt')).toBe(false);
  });

  it('istLeitungDerAbteilung: the area route works as before, the department lead is added', () => {
    const c = cfgMit(
      { gameplay: 'gameplay-w1' },
      { bereiche: [{ key: 'weltbereich', name: 'Welt', abteilungen: ['welt'], leitung: 'welt-chef' }] }
    );
    const CHEF = 'cccccccc-3333-4333-8333-333333333333';
    const d = dienst(c, [sess(GP, 'gameplay-w1'), sess(CHEF, 'welt-chef'), sess(ANDERE, 'welt-w2')]);
    expect(d.istLeitungDerAbteilung('neon', 'welt', CHEF)).toBe(true); // area lead (area holds the department)
    expect(d.istLeitungDerAbteilung('neon', 'weltbereich', CHEF)).toBe(true); // the area named like the department
    expect(d.istLeitungDerAbteilung('neon', 'gameplay', GP)).toBe(true); // department lead
    expect(d.istLeitungDerAbteilung('neon', 'welt', GP)).toBe(false); // lead of another department
    expect(d.istLeitungDerAbteilung('neon', 'gameplay', CHEF)).toBe(false);
    expect(d.istLeitungDerAbteilung('neon', 'welt', ANDERE)).toBe(false);
    expect(d.istLeitungDerAbteilung('neon', null, CHEF)).toBe(false);
  });
});

describe('counter-check: the setting places no card (tree and project map unchanged)', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-abt-leitung-'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  const dienst = (c: BoardConfig) => {
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async (_a: string[], input: string) => {
        const p = JSON.parse(input) as { tag?: string; status?: string };
        const tasks =
          p.tag === 'meilenstein' || p.status === 'completed'
            ? []
            : [
                {
                  uuid: '3f2a91c0-1111-4111-8111-000000000001',
                  description: 'Polizei-Heli',
                  project: 'neon.gameplay',
                  tags: ['problem'],
                },
                {
                  uuid: '3f2a91c0-1111-4111-8111-000000000002',
                  description: 'Neue Strecke',
                  project: 'neon.welt',
                  tags: ['problem'],
                },
              ];
        return { code: 0, stdout: JSON.stringify({ ok: true, ergebnis: tasks }), stderr: '' };
      },
      ttlMs: 0,
    } as never);
    return new BoardService(
      new BoardStore(dir),
      tw,
      () => [],
      Date.now,
      () => loadProjects(c)
    );
  };
  const basis = (abtL?: unknown) =>
    cfgMit(abtL, {
      bereiche: [{ key: 'level', name: 'Level', abteilungen: ['welt'], leitung: 'welt-chef' }],
      meilensteine: [{ key: 'lv-06', bereich: 'level', name: 'Level 6' }],
    });

  it('a gameplay card without a milestone stays "ohne Bereich" with and without abteilungs_leitung; map and tree source are equal', async () => {
    const ohne = dienst(basis());
    const mit = dienst(basis({ gameplay: 'gameplay-leitung' }));
    await ohne.snapshot();
    await mit.snapshot();
    const mapOhne = await ohne.projectMap('neon');
    const mapMit = await mit.projectMap('neon');
    expect(mapMit).toEqual(mapOhne);
    const karte = (m: typeof mapMit) => m?.ohneBereich.karten ?? [];
    expect(karte(mapMit)).toContain('3f2a91c0-1111-4111-8111-000000000001'); // the gameplay card: still without an area
    const baumOhne = await ohne.baumQuelle('neon');
    const baumMit = await mit.baumQuelle('neon');
    expect(baumMit?.map).toEqual(baumOhne?.map);
    expect(baumMit?.karten).toEqual(baumOhne?.karten);
    // the areas themselves are unchanged, and no area got the department
    const pO = loadProjects(basis()).list[0];
    const pM = loadProjects(basis({ gameplay: 'gameplay-leitung' })).list[0];
    expect(pM.bereiche).toEqual(pO.bereiche);
    expect(pM.abteilungen).toEqual(pO.abteilungen);
    expect(pM.bereiche.some((b) => b.abteilungen.includes('gameplay'))).toBe(false);
  });
});
