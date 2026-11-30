/**
 * @fileoverview Page builder G0a, server: `bereiche[].seite` of board.json is checked by `seiteOf` (one section may
 * fall away, never the whole page unless nothing is left), carried to the browser in the area list, and an older
 * parser without `seite` leaves it alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBoardRoutes } from '../src/web/routes/board-routes.js';
import { BoardStore } from '../src/board/board-store.js';
import { BoardService } from '../src/board/board-service.js';
import { loadProjectMap, loadProjects } from '../src/board/board-projects.js';
import { MsInfoStore, MS_FELDER_LEVEL } from '../src/board/board-ms-info.js';
import { EntscheidStore } from '../src/board/board-entscheide.js';
import { PunktStore } from '../src/board/board-punkte.js';
import { BoardIndex } from '../src/board/board-index.js';
import { TwSource, type BoardConfig } from '../src/board/tw-source.js';
import { sessionView } from '../src/board/board-wiring.js';
import { STANDARD_SEITE, seiteOf } from '../src/board/board-seite.js';
import { agentInbox } from '../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../src/web/route-error-handler.js';
import { createMockRouteContext } from './mocks/index.js';

const FELDER = [{ key: 'fahrbahn' }, { key: 'material' }, { key: 'licht' }];
const ids = (r: ReturnType<typeof seiteOf>) => (r.seite ?? []).map((a) => a.id);

describe('seiteOf (page builder G0a)', () => {
  it('a valid list stays as it is, with options', () => {
    const r = seiteOf(
      [
        { baustein: 'kopf' },
        { baustein: 'bilder', anordnung: 'tafel', titel: 'Ansichten' },
        { baustein: 'merkmale', felder: ['licht', 'fahrbahn'] },
        { baustein: 'kinder' },
        { baustein: 'mehr', inhalt: ['karten', 'fragen'] },
      ],
      FELDER
    );
    expect(r.warnungen).toEqual([]);
    expect(r.seite).toEqual([
      { id: 'kopf', baustein: 'kopf' },
      { id: 'bilder', baustein: 'bilder', anordnung: 'tafel', titel: 'Ansichten' },
      { id: 'merkmale', baustein: 'merkmale', felder: ['licht', 'fahrbahn'] },
      { id: 'kinder', baustein: 'kinder' },
      { id: 'mehr', baustein: 'mehr', inhalt: ['karten', 'fragen'] },
    ]);
  });

  it('an unknown block: only that section falls away, with a warning', () => {
    const r = seiteOf([{ baustein: 'jetzt' }, { baustein: 'zauber' }, { baustein: 'bilder' }, 'x', null], FELDER);
    expect(ids(r)).toEqual(['jetzt', 'bilder']);
    expect(r.warnungen).toHaveLength(3);
    expect(r.warnungen[0]).toMatch(/seite\[1\].*zauber/);
  });

  it('a field of another area in felder falls away with a warning; the rest stays', () => {
    const r = seiteOf([{ baustein: 'merkmale', felder: ['fahrbahn', 'strecke', 7, 'fahrbahn'] }], FELDER);
    expect(r.seite?.[0].felder).toEqual(['fahrbahn']);
    expect(r.warnungen.filter((w) => /gehört nicht zum Bereich/.test(w))).toHaveLength(2);
  });

  it('only foreign fields: the option goes (all fields), the section stays', () => {
    const r = seiteOf([{ baustein: 'merkmale', felder: ['strecke'] }], FELDER);
    expect(r.seite?.[0]).toEqual({ id: 'merkmale', baustein: 'merkmale' });
    expect(r.warnungen.join(' ')).toMatch(/kein gültiges Feld/);
  });

  it('at most 10 fields, at most 12 sections', () => {
    const viele = Array.from({ length: 14 }, (_, i) => ({ key: `f${i}` }));
    const r = seiteOf([{ baustein: 'merkmale', felder: viele.map((f) => f.key) }], viele);
    expect(r.seite?.[0].felder).toHaveLength(10);
    const lang = seiteOf(
      Array.from({ length: 15 }, () => ({ baustein: 'bilder' })),
      FELDER
    );
    expect(lang.seite).toHaveLength(12);
    expect(lang.warnungen[0]).toMatch(/15 Abschnitte/);
  });

  it('G0b-1: the old sections stand once; only bilder, merkmale and kinder may repeat', () => {
    const einmal = ['jetzt', 'unterpunkte', 'karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'];
    const r = seiteOf(
      [...einmal, 'jetzt', 'karten', 'chat', 'rechte'].map((baustein) => ({ baustein })),
      FELDER
    );
    expect(ids(r)).toEqual(einmal);
    expect(r.warnungen).toHaveLength(4);
    expect(r.warnungen[0]).toMatch(/jetzt steht nur einmal/);
    const mehrfach = seiteOf(
      ['bilder', 'merkmale', 'kinder', 'bilder', 'merkmale', 'kinder'].map((baustein) => ({ baustein })),
      FELDER
    );
    expect(ids(mehrfach)).toEqual(['bilder', 'merkmale', 'kinder', 'bilder-2', 'merkmale-2', 'kinder-2']);
    expect(mehrfach.warnungen).toEqual([]);
  });

  it('a second kopf and a second mehr fall away with a warning', () => {
    const r = seiteOf([{ baustein: 'kopf' }, { baustein: 'kopf' }, { baustein: 'mehr' }, { baustein: 'mehr' }], FELDER);
    expect(ids(r)).toEqual(['kopf', 'mehr']);
    expect(r.warnungen).toHaveLength(2);
  });

  it('anordnung on another block is dropped without a word; a wrong value drops only the option (B5)', () => {
    const r = seiteOf(
      [
        { baustein: 'karten', anordnung: 'tafel' },
        { baustein: 'bilder', anordnung: 'quer' },
        { baustein: 'bilder', anordnung: 'tafel' },
      ],
      FELDER
    );
    expect(r.seite?.[0]).toEqual({ id: 'karten', baustein: 'karten' });
    expect(r.seite?.[1]).toEqual({ id: 'bilder', baustein: 'bilder' });
    expect(r.seite?.[2].anordnung).toBe('tafel');
    expect(r.warnungen).toHaveLength(1);
    expect(r.warnungen[0]).toMatch(/anordnung quer unbekannt/);
  });

  it('inhalt and felder on another block are dropped; titel is one short line', () => {
    const r = seiteOf(
      [
        { baustein: 'karten', inhalt: ['fragen'], felder: ['licht'], titel: 'x'.repeat(60) },
        { baustein: 'fragen', titel: 'a\nb' },
        { baustein: 'chat', titel: 5 },
      ],
      FELDER
    );
    expect(r.seite?.[0]).toEqual({ id: 'karten', baustein: 'karten', titel: 'x'.repeat(40) });
    expect(r.seite?.[1].titel).toBeUndefined();
    expect(r.seite?.[2].titel).toBeUndefined();
    expect(r.warnungen).toHaveLength(2);
  });

  it.each([[undefined], [null], [[]]])('no list (%j) is null, without a warning', (raw) => {
    expect(seiteOf(raw, FELDER)).toEqual({ seite: null, warnungen: [] });
  });

  it('something that is no list: null with a warning', () => {
    const r = seiteOf({ baustein: 'kopf' }, FELDER);
    expect(r.seite).toBeNull();
    expect(r.warnungen).toHaveLength(1);
  });

  it('nothing valid left: null with a warning', () => {
    const r = seiteOf([{ baustein: 'a' }, { baustein: 'b' }, 3], FELDER);
    expect(r.seite).toBeNull();
    expect(r.warnungen.at(-1)).toMatch(/kein gültiger Abschnitt/);
  });

  it('warnings quote at most 80 characters of board.json', () => {
    const r = seiteOf([{ baustein: 'x'.repeat(500) }], FELDER);
    expect(r.warnungen[0].length).toBeLessThan(160);
    expect(r.warnungen[0]).toContain('…');
  });

  describe('unique section ids (G0a-1, B4)', () => {
    it('repeats get -2, -3; the first keeps the name', () => {
      const r = seiteOf(
        [
          { baustein: 'bilder' },
          { baustein: 'karten' },
          { baustein: 'bilder', anordnung: 'tafel' },
          { baustein: 'bilder' },
        ],
        FELDER
      );
      expect(ids(r)).toEqual(['bilder', 'karten', 'bilder-2', 'bilder-3']);
      expect(new Set(ids(r)).size).toBe(4);
    });
    it('a dropped section does not take a number', () => {
      const r = seiteOf([{ baustein: 'bilder' }, { baustein: 'zauber' }, { baustein: 'bilder' }], FELDER);
      expect(ids(r)).toEqual(['bilder', 'bilder-2']);
    });
  });

  describe('mehr does not build what stands above (G0a-2)', () => {
    it('a named block above falls out of mehr.inhalt with a warning', () => {
      const r = seiteOf([{ baustein: 'verlauf' }, { baustein: 'mehr', inhalt: ['karten', 'verlauf', 'chat'] }], FELDER);
      expect(r.seite?.[1].inhalt).toEqual(['karten', 'chat']);
      expect(r.warnungen).toHaveLength(1);
      expect(r.warnungen[0]).toMatch(/verlauf steht schon oben/);
    });
    it('a block listed BELOW mehr counts as above too', () => {
      const r = seiteOf([{ baustein: 'mehr', inhalt: ['chat', 'rechte'] }, { baustein: 'chat' }], FELDER);
      expect(r.seite?.[0].inhalt).toEqual(['rechte']);
    });
    it('without inhalt: the standard set less what stands above, no warning', () => {
      const r = seiteOf([{ baustein: 'chat' }, { baustein: 'rechte' }, { baustein: 'mehr' }], FELDER);
      expect(r.seite?.[2].inhalt).toEqual(['karten', 'fragen', 'bezuege', 'verlauf']);
      expect(r.warnungen).toEqual([]);
    });
    it('unknown and repeated entries fall away; mehr inside mehr is unknown', () => {
      const r = seiteOf([{ baustein: 'mehr', inhalt: ['karten', 'karten', 'mehr', 'kopf', 5] }], FELDER);
      expect(r.seite?.[0].inhalt).toEqual(['karten']);
      expect(r.warnungen).toHaveLength(3);
    });
    it('the standard page itself has no doubles', () => {
      const mehr = STANDARD_SEITE.find((a) => a.baustein === 'mehr');
      const oben = STANDARD_SEITE.filter((a) => a.baustein !== 'mehr').map((a) => a.baustein as string);
      expect(mehr?.inhalt?.some((x) => oben.includes(x))).toBe(false);
      expect(new Set(STANDARD_SEITE.map((a) => a.id)).size).toBe(STANDARD_SEITE.length);
    });
  });
});

describe('seite in board.json (project map)', () => {
  const projekt = (b: Record<string, unknown>) => ({
    bereiche: [{ key: 'strassen', name: 'Straßen', ...b }],
    meilensteine: [],
  });

  it('is read next to steckbrief_felder; fields are checked against the area’s own list', () => {
    const m = loadProjectMap(
      projekt({
        steckbrief_felder: [{ key: 'fahrbahn', label: 'Fahrbahn' }],
        seite: [{ baustein: 'merkmale', felder: ['fahrbahn', 'strecke'] }],
      })
    );
    expect(m.bereiche[0].seite).toEqual([{ id: 'merkmale', baustein: 'merkmale', felder: ['fahrbahn'] }]);
    expect(m.bereiche[0].seiteWarnungen).toHaveLength(1);
  });

  it('without steckbrief_felder the level set is what felder may name', () => {
    const m = loadProjectMap(projekt({ seite: [{ baustein: 'merkmale', felder: ['strecke', 'fahrbahn'] }] }));
    expect(MS_FELDER_LEVEL.some((f) => f.key === 'strecke')).toBe(true);
    expect(m.bereiche[0].seite?.[0].felder).toEqual(['strecke']);
  });

  it('no seite: null and no warnings', () => {
    const m = loadProjectMap(projekt({}));
    expect(m.bereiche[0]).toMatchObject({ seite: null, seiteWarnungen: [] });
  });

  it('a warning goes to the server log once, with the area', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const b = { key: 'log-bereich', name: 'L', seite: [{ baustein: 'zauber-log' }, { baustein: 'kopf' }] };
    loadProjectMap({ bereiche: [b], meilensteine: [] });
    loadProjectMap({ bereiche: [b], meilensteine: [] });
    const mine = warn.mock.calls.filter((c) => String(c[0]).includes('log-bereich'));
    warn.mockRestore();
    expect(mine).toHaveLength(1);
    expect(String(mine[0][0])).toContain('[board] bereich log-bereich:');
  });

  it('way back: apart from the two new fields the area reads exactly as without seite', () => {
    // The parser of d9dfcb47a reads known keys only; `seite` is an unknown key to it. The new parser must
    // therefore change nothing else when `seite` is there.
    const ohne = loadProjectMap(projekt({ steckbrief_felder: [{ key: 'a', label: 'A' }], leitung: 'welt' }));
    const mit = loadProjectMap(
      projekt({ steckbrief_felder: [{ key: 'a', label: 'A' }], leitung: 'welt', seite: [{ baustein: 'kopf' }] })
    );
    const strip = (m: ReturnType<typeof loadProjectMap>) =>
      m.bereiche.map(({ seite: _s, seiteWarnungen: _w, ...rest }) => rest);
    expect(strip(mit)).toEqual(strip(ohne));
    expect(mit.meilensteine).toEqual(ohne.meilensteine);
    expect(mit.releasePfad).toEqual(ohne.releasePfad);
  });
});

describe('the area list in the GET carries seite and seiteWarnungen', () => {
  let app: FastifyInstance;
  let dir: string;
  const CFG = {
    projekte: {
      neon: {
        name: 'Neon Getaway',
        bereiche: [
          {
            key: 'strassen',
            name: 'Straßen',
            seite: [{ baustein: 'kopf' }, { baustein: 'zauber' }, { baustein: 'bilder' }],
          },
          { key: 'autos', name: 'Autos' },
        ],
        meilensteine: [{ key: 'str-1', bereich: 'strassen', name: 'Autobahn' }],
      },
    },
  } as unknown as BoardConfig;

  beforeEach(async () => {
    agentInbox.resetForTests();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), 'board-seite-'));
    app = Fastify({ logger: false });
    const ctx = createMockRouteContext({ sessionId: 'aaaaaaaa-1111-4111-8111-111111111111' });
    const store = new BoardStore(dir);
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: [] }), stderr: '' }),
      ttlMs: 0,
    } as never);
    const service = new BoardService(
      store,
      tw,
      () => [...ctx.sessions.values()].map((x) => sessionView(x as never)),
      Date.now,
      () => loadProjects(CFG)
    );
    const msInfo = new MsInfoStore(dir);
    service.msInfo = msInfo;
    const entscheide = new EntscheidStore(dir);
    const punkte = new PunktStore(dir);
    const index = new BoardIndex({ store, entscheide, punkte }, dir);
    registerBoardRoutes(app, ctx as never, { store, service, msInfo, entscheide, punkte, index });
    installRouteErrorHandler(app);
    await app.ready();
    await service.snapshot();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('GET /projekt/:key/karte', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/board/projekt/neon/karte' });
    expect(r.statusCode).toBe(200);
    const [strassen, autos] = r.json().data.bereiche;
    expect(strassen.seite).toEqual([
      { id: 'kopf', baustein: 'kopf' },
      { id: 'bilder', baustein: 'bilder' },
    ]);
    expect(strassen.seiteWarnungen).toHaveLength(1);
    expect(autos).toMatchObject({ seite: null, seiteWarnungen: [] });
  });
});
