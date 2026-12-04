/** @fileoverview `codeman agent board …` (src/cli-agent-board.ts): request shapes, local checks, one-line output, no approval verb. */
import { describe, expect, it } from 'vitest';
import {
  mkdtempSync,
  readFileSync as lies,
  rmSync as weg,
  symlinkSync,
  writeFileSync as schreibe,
  existsSync as da,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pfad } from 'node:path';
import { Command } from 'commander';
import {
  agentBoardLs,
  agentBoardShow,
  agentBoardWrite,
  agentBoardAnnehmen,
  agentBoardAnmerkungen,
  agentBoardKommentar,
  nsOf,
  wrapperArgv,
  registerBoardCommands,
  BOARD_EXIT,
  stationMarks,
  multipartFile,
  agentBoardTitel,
  agentBoardProjekt,
  agentBoardNeu,
  agentBoardBearbeiten,
  agentBoardLoeschen,
  agentBoardStatus,
  agentBoardBraucht,
  agentBoardListe,
  agentBoardZeige,
  agentBoardTag,
  WARTEN_STANDARDGRUND,
  artFor,
  agentBoardAbnahme,
  agentBoardEntscheidung,
  agentBoardMeilenstein,
  agentBoardMeilensteinInfo,
  agentBoardWeitergeben,
  agentBoardEntscheid,
  agentBoardPunkt,
  agentBoardBeziehung,
  parseTeile,
  agentBoardPunktKommentar,
  agentBoardPunktKommentarZeichnung,
} from '../src/cli-agent-board.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const T1 = '3f2a91c0-1111-4111-8111-000000000001';

function deps(reply: { status?: number; json: unknown }) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => Date.parse('2026-11-29T10:00:00Z'),
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_ctx, o) => {
      calls.push(o);
      return { status: reply.status ?? 200, text: '', json: reply.json as never };
    },
  };
  return { d, calls, out, err };
}

const okWrite = { json: { success: true, data: { nr: 4, task: T1, station: 'beleg' } } };

describe('agent board write', () => {
  it('beleg without --datei is refused before any request', async () => {
    const x = deps(okWrite);
    expect(await agentBoardWrite(x.d, { verb: 'beleg', task: '3f2a', text: 'Testfahrt' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
  });

  it('checks --datei locally, stores it absolute with this host, and answers in one line', async () => {
    const x = deps(okWrite);
    const code = await agentBoardWrite(x.d, {
      verb: 'beleg',
      task: '3f2a',
      text: 'Testfahrt nach Fix 2\nkeine Ringe',
      dateien: ['fahrt.log'],
      commits: ['a1b2c3d@nightburn'],
      host: 'albus',
      cwd: '/work',
      fileExists: (p) => p === '/work/fahrt.log',
    });
    expect(code).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/eintrag',
      body: {
        station: 'beleg',
        text: 'Testfahrt nach Fix 2\nkeine Ringe',
        refs: [
          { art: 'datei', host: 'albus', pfad: '/work/fahrt.log' },
          { art: 'commit', sha: 'a1b2c3d', repo: 'nightburn' },
        ],
      },
    });
    expect(x.out).toEqual([
      'ok beleg #4 (3f2a91c0) – Tipp: --joe "<ein Satz für Joe>", sonst sieht er nur den gekürzten Titel',
    ]);
  });

  describe('copies pictures and videos into the board before the entry', () => {
    const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
    function routed(kopie: { status: number; json: unknown }) {
      const calls: RequestOptions[] = [];
      const out: string[] = [];
      const d: AgentDeps = {
        ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
        json: false,
        now: () => Date.parse('2026-11-29T10:00:00Z'),
        io: { out: (l) => out.push(l), err: () => {} },
        request: async (_ctx, o) => {
          calls.push(o);
          if (o.path.endsWith('/kopie')) return { status: kopie.status, text: '', json: kopie.json as never };
          return { status: 200, text: '', json: okWrite.json as never };
        },
      };
      return { d, calls, out };
    }
    const base = {
      verb: 'beleg' as const,
      task: '3f2a',
      text: 'Strecke L6 von oben',
      host: 'albus',
      cwd: '/work',
      fileExists: () => true,
      fileSize: () => 8,
      readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
    };

    it('uploads the picture as multipart, then the entry names the copy', async () => {
      const x = routed({ status: 200, json: { success: true, data: { task: T1, kopie: KOPIE } } });
      expect(await agentBoardWrite(x.d, { ...base, dateien: ['l6.png', 'fahrt.log'] })).toBe(0);
      expect(x.calls.map((c) => c.path)).toEqual(['/api/board/3f2a/kopie', '/api/board/3f2a/eintrag']);
      const up = x.calls[0].raw!;
      expect(up.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(up.body.toString('latin1')).toContain('name="datei"; filename="l6.png"\r\nContent-Type: image/png');
      expect(x.calls[1].body?.refs).toEqual([
        { art: 'datei', host: 'albus', pfad: '/work/l6.png', kopie: KOPIE },
        { art: 'datei', host: 'albus', pfad: '/work/fahrt.log' },
      ]);
      expect(x.out).toEqual([
        'ok beleg #4 (3f2a91c0) – 1 Bild(er) im Board gespeichert – Tipp: --joe "<ein Satz für Joe>", sonst sieht er nur den gekürzten Titel',
      ]);
    });

    it('a refused entry takes its copies back', async () => {
      const calls: RequestOptions[] = [];
      const d: AgentDeps = {
        ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
        json: false,
        now: () => 0,
        io: { out: () => {}, err: () => {} },
        request: async (_ctx, o) => {
          calls.push(o);
          if (o.path.endsWith('/kopie'))
            return { status: 200, text: '', json: { success: true, data: { kopie: KOPIE } } as never };
          if (o.method === 'DELETE') return { status: 200, text: '', json: { success: true, data: {} } as never };
          return {
            status: 429,
            text: '',
            json: { success: false, errorCode: 'RATE_LIMITED', error: 'too many' } as never,
          };
        },
      };
      expect(await agentBoardWrite(d, { ...base, dateien: ['l6.png'] })).toBe(BOARD_EXIT.rateLimited);
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
        'POST /api/board/3f2a/kopie',
        'POST /api/board/3f2a/eintrag',
        `DELETE /api/board/3f2a/kopie/${KOPIE.id}`,
      ]);
    });

    it('a full card stores only the reference and says so in one line', async () => {
      const x = routed({ status: 409, json: { success: false, error: 'card limit 50 MB reached' } });
      expect(await agentBoardWrite(x.d, { ...base, dateien: ['l6.png'] })).toBe(0);
      expect(x.calls[1].body?.refs).toEqual([{ art: 'datei', host: 'albus', pfad: '/work/l6.png' }]);
      expect(x.out).toEqual([
        'ok beleg #4 (3f2a91c0) – Kartenlimit 50 MB erreicht, nur Verweis gespeichert – Tipp: --joe "<ein Satz für Joe>", sonst sieht er nur den gekürzten Titel',
      ]);
    });

    it('over 10 MB is never uploaded; an old server without the route keeps the reference', async () => {
      const big = routed({ status: 200, json: { success: true, data: { kopie: KOPIE } } });
      await agentBoardWrite(big.d, { ...base, dateien: ['fahrt.mp4'], fileSize: () => 11 * 1024 * 1024 });
      expect(big.calls.map((c) => c.path)).toEqual(['/api/board/3f2a/eintrag']);
      expect(big.out[0]).toContain('fahrt.mp4: größer als 10 MB, nur Verweis gespeichert');
      const old = routed({ status: 404, json: { success: false, errorCode: 'NOT_FOUND', error: 'Not Found' } });
      expect(await agentBoardWrite(old.d, { ...base, dateien: ['l6.png'] })).toBe(0);
      expect(old.calls[1].body?.refs).toEqual([{ art: 'datei', host: 'albus', pfad: '/work/l6.png' }]);
      expect(old.out[0]).toContain(
        'l6.png: Kopie nicht möglich (NOT_FOUND: Not Found (HTTP 404)), nur Verweis gespeichert'
      );
    });
  });

  it('an unknown task: exit 3 and a plain German line, no card', async () => {
    const x = deps({ status: 404, json: { success: false, errorCode: 'NOT_FOUND', error: 'no such task or plan' } });
    expect(await agentBoardWrite(x.d, { verb: 'notiz', task: '9777d3e4-ffff-0000-0000-000000000000', text: 'x' })).toBe(
      BOARD_EXIT.unknown
    );
    expect(x.err[0]).toContain('Task nicht gefunden: 9777d3e4-ffff-0000-0000-000000000000');
  });

  it('projekt: one POST, says when nothing changed, refuses a bad key before any request', async () => {
    const x = deps({ json: { success: true, data: { task: T1, von: 'neon', nach: 'landingpage', geaendert: true } } });
    expect(await agentBoardProjekt(x.d, '3f2a', 'landingpage')).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/projekt',
      body: { nach: 'landingpage' },
    });
    expect(x.out).toEqual(['ok Projekt (3f2a91c0): neon → landingpage']);
    const same = deps({ json: { success: true, data: { task: T1, von: 'neon', nach: 'neon', geaendert: false } } });
    expect(await agentBoardProjekt(same.d, '3f2a', 'neon')).toBe(0);
    expect(same.out[0]).toContain('nichts geändert');
    const no = deps({ status: 403, json: { success: false, errorCode: 'FORBIDDEN', error: 'only the coordinator' } });
    expect(await agentBoardProjekt(no.d, '3f2a', 'neon')).toBe(BOARD_EXIT.refused);
    const bad = deps({ json: {} });
    for (const k of ['../x', 'Neon', '']) expect(await agentBoardProjekt(bad.d, '3f2a', k)).toBe(BOARD_EXIT.refused);
    expect(bad.calls).toHaveLength(0);
  });

  it('titel: one POST, refuses over 80 characters before any request', async () => {
    const x = deps({ json: { success: true, data: { task: T1, titel: 'Kegel ohne Ringe' } } });
    expect(await agentBoardTitel(x.d, '3f2a', 'Kegel ohne Ringe')).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/titel',
      body: { text: 'Kegel ohne Ringe' },
    });
    expect(x.out).toEqual(['ok Titel (3f2a91c0): Kegel ohne Ringe']);
    const y = deps({ json: {} });
    expect(await agentBoardTitel(y.d, '3f2a', 'x'.repeat(81))).toBe(BOARD_EXIT.refused);
    expect(y.calls).toHaveLength(0);
  });

  it('multipartFile keeps quotes and line breaks out of the header', () => {
    const m = multipartFile('a"b\r\nc.png', 'image/png', Buffer.from('x'));
    expect(m.body.toString('latin1')).toContain('filename="a_b__c.png"');
  });

  it('refuses a missing file and a non-sha commit', async () => {
    const x = deps(okWrite);
    expect(
      await agentBoardWrite(x.d, {
        verb: 'befund',
        task: '3f2a',
        text: 't',
        dateien: ['nope'],
        fileExists: () => false,
      })
    ).toBe(4);
    expect(await agentBoardWrite(x.d, { verb: 'fix', task: '3f2a', text: 't', commits: ['main'] })).toBe(4);
    expect(x.calls).toHaveLength(0);
  });

  it('fix without commit goes through with a warning', async () => {
    const x = deps({ json: { success: true, data: { nr: 3, task: T1, station: 'fix' } } });
    expect(await agentBoardWrite(x.d, { verb: 'fix', task: '3f2a', text: 'Offset' })).toBe(0);
    expect(x.out[0]).toMatch(/^ok fix #3 \(3f2a91c0\) – Warnung/);
  });

  it('maps server refusals to exit codes', async () => {
    for (const [status, code] of [
      [404, BOARD_EXIT.unknown],
      [409, BOARD_EXIT.refused],
      [403, BOARD_EXIT.refused],
      [429, BOARD_EXIT.rateLimited],
      [500, BOARD_EXIT.error],
    ] as const) {
      const x = deps({ status, json: { success: false, error: 'nein' } });
      expect(await agentBoardWrite(x.d, { verb: 'notiz', task: '3f2a', text: 't' })).toBe(code);
    }
  });
});

describe('agent board ls/show', () => {
  const card = {
    task: T1,
    title: 'Kegel-Ringe',
    abt: 'welt',
    category: 'wait',
    dots: ['', 'on', 'on', 'on', 'on', 'wait'],
    owner: { name: 'welt-w2', session: null },
    lastActivity: '2026-11-29T09:00:00Z',
    joeOk: false,
  };

  it('ls prints one line per problem and filters by department', async () => {
    const x = deps({
      json: {
        success: true,
        data: { tw: { state: 'ok' }, cards: [card, { ...card, task: 'b'.repeat(8) + T1.slice(8), abt: 'ui' }] },
      },
    });
    expect(await agentBoardLs(x.d, { abt: 'welt' })).toBe(0);
    expect(x.out).toHaveLength(1);
    expect(x.out[0]).toMatch(/^3f2a91c0 {2}·UBFE\? {2}wartet-auf-joe\s+1h {2}welt-w2\s+Kegel-Ringe$/);
  });

  it('ls marks waiting for Joe as ? and rework as !, never as the done letter', () => {
    expect(stationMarks(['', 'on', 'on', 'on', 'on', 'wait'])).toBe('·UBFE?');
    expect(stationMarks(['', 'on', 'on', 'on', 'on', 'bad'])).toBe('·UBFE!');
    expect(stationMarks(['on', 'on', '', '', '', ''])).toBe('PU····');
    expect(stationMarks(['', 'on', 'on', 'on', 'on', 'on'])).toBe('·UBFEA');
  });

  it('show is a handful of lines, never the whole protocol', async () => {
    const node = (station: string, title: string, extra = {}) => ({ station, title, ...extra });
    const x = deps({
      json: {
        success: true,
        data: {
          card,
          flow: {
            nodes: [
              node('ursache', 'U'),
              node('befund', 'B1'),
              node('befund', 'B2'),
              node('fix', 'F', { warn: 'Fix ohne Commit' }),
              node('beleg', 'Beleg fehlt', { empty: true }),
              node('abnahme', 'noch nicht möglich', { empty: true }),
            ],
            notes: [{}],
          },
        },
      },
    });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    expect(x.out.length).toBeLessThanOrEqual(7);
    expect(x.out[2]).toMatch(/befund\s+da\s+B2 \(\+1\)/);
    expect(x.out[3]).toMatch(/! Fix ohne Commit/);
    expect(x.out[4]).toMatch(/beleg\s+fehlt/);
  });
});

describe('board show: a decision Joe answered or changed', () => {
  const dec = (antwort: unknown) => ({
    id: 'e1e1e1e1-1111-4222-8333-444455556666',
    frage: 'Welche Farbe soll der Himmel nachts haben?',
    optionen: [{ key: 'a', text: 'Dunkelblau' }],
    antwort,
  });
  const show = async (entscheidungen: unknown[]) => {
    const x = deps({
      json: {
        success: true,
        data: {
          card: { task: T1, title: 'Himmel', category: 'run', dots: [], owner: null },
          flow: { nodes: [], notes: [] },
          entscheidungen,
        },
      },
    });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    return x.out.join('\n');
  };

  it('shows the valid answer; "(geändert, vorher: …)" only after a change; open and withdrawn ones are not listed', async () => {
    const einfach = await show([
      dec({ id: 'x1', option: 'a', text: 'Dunkelblau', ts: '2026-11-30T10:00:00.000Z', frueher: [] }),
    ]);
    expect(einfach).toMatch(/entscheid e1e1e1e1 Welche Farbe.*: Joe: a\) Dunkelblau$/m);
    expect(einfach).not.toContain('geändert');
    const geaendert = await show([
      dec({
        id: 'x2',
        text: 'Violett',
        ts: '2026-11-30T11:00:00.000Z',
        frueher: [
          { option: 'a', text: 'Dunkelblau', ts: '2026-11-30T10:00:00.000Z' },
          { text: 'Rot', ts: '2026-11-30T10:30:00.000Z' },
        ],
      }),
    ]);
    expect(geaendert).toContain('Joe: Anderes: Violett (geändert, vorher: Anderes: Rot · 2026-11-30 10:30)');
    expect(geaendert).not.toContain('Dunkelblau');
    expect(
      await show([
        dec(null),
        { ...dec({ id: 'x', text: 't', ts: '2026-11-30T10:00:00.000Z' }), zurueckgezogen: { grund: 'g' } },
      ])
    ).not.toContain('entscheid ');
  });
});

describe('board show: approval request versions with full id', () => {
  const card = {
    task: T1,
    title: 'Kegel-Ringe',
    abt: 'welt',
    category: 'wait',
    dots: ['', 'on', 'on', 'on', 'on', 'wait'],
    owner: { name: 'welt-w2', session: null },
    lastActivity: '2026-11-29T09:00:00Z',
    joeOk: false,
  };
  const req = (id: string, extra: Record<string, unknown>) => ({
    id,
    station: 'abnahme',
    anfrage: {},
    title: `Titel ${id}`,
    state: 'ok',
    ts: '2026-11-29T09:05:00.000Z',
    ...extra,
  });
  const nodes = [
    req('a'.repeat(32), { ersetzt: true }),
    req('b'.repeat(32), { zurueckgezogen: { grund: 'falsch', von: 'welt-w2', ts: '2026-11-29T10:00:00Z' } }),
    req('c'.repeat(32), { state: 'ok' }),
    { id: 'r1', station: 'abnahme', anfrageId: 'c'.repeat(32), autor: 'joe', state: 'ok', title: 'ok' },
    req('d'.repeat(32), { state: 'wait' }),
  ];
  const run = async (n: unknown[], kurz = false) => {
    const x = deps({ json: { success: true, data: { card, flow: { nodes: n, notes: [] } } } });
    expect(await agentBoardShow(x.d, '3f2a', kurz ? { kurz: true } : {})).toBe(0);
    return x.out.join('\n');
  };

  it('long form: one line per version, oldest first, with state', async () => {
    const t = await run(nodes);
    expect(t).toContain('anfragen (je Fassung, volle Id für codeman agent board zurueckziehen):');
    expect(t).toContain(`  F1 ${'a'.repeat(32)} ersetzt · 2026-11-29 09:05 · Titel ${'a'.repeat(32)}`);
    expect(t).toContain(`  F2 ${'b'.repeat(32)} zurückgezogen von welt-w2: falsch · 2026-11-29 09:05`);
    expect(t).toContain(`  F3 ${'c'.repeat(32)} abgenommen ·`);
    expect(t).toContain(`  F4 ${'d'.repeat(32)} offen ·`);
    expect(t.indexOf('F1 ')).toBeLessThan(t.indexOf('F4 '));
  });

  it('short form: only the open version', async () => {
    const t = await run(nodes, true);
    expect(t).toContain(`F4 ${'d'.repeat(32)} offen`);
    expect(t).not.toContain('F1 ');
    expect(t).not.toContain('F3 ');
  });

  it('nachbessern answer, and no section without a request', async () => {
    const t = await run([
      req('e'.repeat(32), {}),
      { id: 'r', station: 'abnahme', anfrageId: 'e'.repeat(32), autor: 'joe', state: 'bad', title: 'x' },
    ]);
    expect(t).toContain(`F1 ${'e'.repeat(32)} nachbessern`);
    expect(await run([])).not.toContain('anfragen');
  });
});

describe("board show: check points with Joe's last verdict and its origin (§3)", () => {
  it('lists the points of the newest request; offen without a verdict', async () => {
    const card = {
      task: T1,
      title: 'Kegel-Ringe',
      abt: 'welt',
      category: 'wait',
      dots: ['', 'on', 'on', 'on', 'on', 'wait'],
      owner: { name: 'welt-w2', session: null },
      lastActivity: '2026-11-29T09:00:00Z',
      joeOk: false,
    };
    const x = deps({
      json: {
        success: true,
        data: {
          card,
          flow: {
            nodes: [
              {
                station: 'abnahme',
                title: 'Sind die Ringe weg?',
                state: 'wait',
                pruefpunkte: [
                  {
                    id: 'p1',
                    text: 'Ringe am Kegel weg?',
                    urteil: { wert: 'ok', quelle: 'browser-ui', weg: 'domain' },
                  },
                  {
                    id: 'p2',
                    text: 'Kurve L6 fahrbar?',
                    urteil: { wert: 'nachbessern', text: 'zu eng', quelle: 'api', weg: 'lokal' },
                  },
                  { id: 'p3', text: 'Schilder lesbar?' },
                ],
              },
            ],
            notes: [],
          },
        },
      },
    });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    const t = x.out.join('\n');
    expect(t).toMatch(/P1\s+ok\s+Ringe am Kegel weg\? {2}\(Joe · domain\)/);
    expect(t).toMatch(/P2\s+nachbessern Kurve L6 fahrbar\? – zu eng {2}\(nicht Joe \(API\) · lokal\)/);
    expect(t).toMatch(/P3\s+offen\s+Schilder lesbar\?$/m);
  });
});

describe('board show: imported notes are never open (review K4)', () => {
  it('counts only real open comments', async () => {
    const row = (id: string, extra = {}) => ({
      id: id.repeat(8),
      text: 'x',
      status: 'offen',
      autor: null,
      antworten: [],
      ...extra,
    });
    const x = deps({
      json: {
        success: true,
        data: {
          card: {
            task: T1,
            title: 'Alt',
            abt: 'welt',
            category: 'done',
            dots: ['', '', '', '', '', ''],
            owner: null,
            lastActivity: '2026-11-29T09:00:00Z',
            joeOk: false,
          },
          flow: { nodes: [], notes: [] },
          kommentare: [
            row('a', { autor: { name: 'Import aus Taskwarrior' }, notiz: true }),
            row('b', { autor: { name: 'Import aus Taskwarrior' }, notiz: true }),
          ],
        },
      },
    });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    expect(x.out.join('\n')).not.toMatch(/anmerk\./);
    const y = deps({
      json: {
        success: true,
        data: {
          card: {
            task: T1,
            title: 'Alt',
            abt: 'welt',
            category: 'done',
            dots: ['', '', '', '', '', ''],
            owner: null,
            lastActivity: '2026-11-29T09:00:00Z',
            joeOk: false,
          },
          flow: { nodes: [], notes: [] },
          kommentare: [row('a', { notiz: true }), row('c')],
        },
      },
    });
    expect(await agentBoardShow(y.d, '3f2a')).toBe(0);
    expect(y.out.join('\n')).toMatch(/anmerk\.\s+1 offen/);
  });
});

describe('board show: Joe pictures', () => {
  const card = {
    task: T1,
    title: 'Kegel-Ringe',
    abt: 'welt',
    category: 'wait',
    dots: ['', 'on', 'on', 'on', 'on', 'wait'],
    owner: { name: 'welt-w2', session: null },
    lastActivity: '2026-11-29T09:00:00Z',
    joeOk: false,
  };
  it("lists the stored paths of pictures Joe attached, never an agent's own copies", async () => {
    const x = deps({
      json: {
        success: true,
        data: {
          card,
          flow: {
            nodes: [
              {
                station: 'beleg',
                title: 'E',
                autor: { name: 'w2' },
                refs: [{ art: 'datei', pfad: '/a/agent.png', kopie: { id: 'x' } }],
              },
              {
                station: 'abnahme',
                title: 'Nachbessern',
                autor: null,
                refs: [
                  { art: 'datei', pfad: '/board/dateien/t/u1', kopie: { id: 'u1' } },
                  { art: 'datei', pfad: '/board/dateien/t/u2', kopie: { id: 'u2' } },
                ],
              },
            ],
            notes: [],
          },
          kommentare: [
            {
              id: 'k'.repeat(8),
              text: 'da',
              status: 'offen',
              autor: null,
              antworten: [],
              bilder: ['/board/dateien/t/u3'],
            },
          ],
        },
      },
    });
    expect(await agentBoardShow(x.d, '3f2a')).toBe(0);
    expect(x.out.join('\n')).toContain('bilder   abnahme: /board/dateien/t/u1, /board/dateien/t/u2');
    expect(x.out.join('\n')).not.toContain('/a/agent.png');
    const k = deps({
      json: {
        success: true,
        data: {
          card,
          flow: { nodes: [], notes: [] },
          kommentare: [
            { id: 'k'.repeat(8), text: 'da', status: 'offen', autor: null, antworten: [], bilder: ['/p/u3'] },
          ],
        },
      },
    });
    expect(await agentBoardShow(k.d, '3f2a', { kurz: true })).toBe(0);
    expect(k.out.join('\n')).toContain('| Bilder: /p/u3');
  });
});

describe('agent board commands', () => {
  it('has no verb that approves; "board abnehmen"/"nachbessern" are refused with exit 4 (abnahme only asks)', async () => {
    const program = new Command().exitOverride();
    const agent = program.command('agent');
    let ran = false;
    registerBoardCommands(agent, async () => {
      ran = true;
    });
    const names = agent.commands.find((c) => c.name() === 'board')!.commands.map((c) => c.name());
    expect(names).toEqual([
      'ls',
      'show',
      'anmerkungen',
      'antwort',
      'erledigt',
      'kommentar',
      'verlauf', // Pflicht-Stand, Nachtrag 1/2
      'ereignis', // Nachtrag 4
      'abnahme',
      'meilenstein-info',
      'entscheidung',
      'meilenstein',
      'meilensteine',
      'stand',
      'uebernehmen', // S1
      'helfer', // S1
      'slot', // S2
      'titel',
      'neu',
      'bearbeiten',
      'loeschen',
      'entscheid',
      'punkt',
      'weg',
      'abschnitte',
      'punkt-kommentar',
      'look',
      'spielstand',
      'kopie',
      'wiki-auszug',
      'beziehung',
      'start',
      'stop',
      'warten',
      'fertig',
      'parken',
      'braucht',
      'tag',
      'liste',
      'zeige',
      'projekt',
      'weitergeben',
      'zurueckziehen',
      'annehmen',
      'ursache',
      'befund',
      'fix',
      'beleg',
      'notiz',
    ]);
    const before = process.exitCode;
    const origErr = console.error;
    console.error = () => {};
    try {
      for (const verb of ['abnehmen', 'nachbessern']) {
        process.exitCode = 0;
        await program.parseAsync(['node', 'x', 'agent', 'board', verb, '3f2a', 'ok'], { from: 'node' });
        expect(process.exitCode).toBe(BOARD_EXIT.refused);
      }
      expect(ran).toBe(false);
    } finally {
      console.error = origErr;
      process.exitCode = before;
    }
  });
});

describe('agent board abnahme (ask Joe)', () => {
  const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
  function routed(
    anfrage: { status: number; json: unknown },
    kopie = { status: 200, json: { success: true, data: { kopie: KOPIE } } as unknown }
  ) {
    const calls: RequestOptions[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      json: false,
      now: () => 0,
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      request: async (_ctx, o) => {
        calls.push(o);
        if (o.path.endsWith('/kopie')) return { status: kopie.status, text: '', json: kopie.json as never };
        if (o.method === 'DELETE') return { status: 200, text: '', json: { success: true, data: {} } as never };
        return { status: anfrage.status, text: '', json: anfrage.json as never };
      },
    };
    return { d, calls, out, err };
  }
  const base = {
    task: '3f2a',
    aenderung: 'Kegel ohne Ringe',
    frage: 'Sind die Ringe weg?',
    dateien: ['l6.png'],
    pruef: ['Sind die Ringe am Kegel weg?|l6.png'],
    // Pflicht-Stand: a request names its state or says why it has none (no git needed here).
    ohneStand: 'Test ohne Code',
    host: 'albus',
    cwd: '/work',
    fileExists: () => true,
    fileSize: () => 8,
    readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
  };
  const ok = { status: 200, json: { success: true, data: { id: 'x', task: T1 } } };

  it('--teil: parsed, its file copied, the tile names the copy; bad state, too many and jargon refused', async () => {
    const x = routed(ok);
    expect(
      await agentBoardAbnahme(x.d, {
        ...base,
        teile: ['L6|knapp|l6.png|Die Kurve ist eng.', 'L7|geht nicht||', 'L8|ok|l8.png|'],
        pruef: ['Sind die Ringe am Kegel weg?|l6.png,l8.png'],
      })
    ).toBe(0);
    const uploads = x.calls.filter((c) => c.path.endsWith('/kopie'));
    expect(uploads).toHaveLength(2); // l6.png once (also --datei), l8.png
    const body = x.calls.find((c) => c.path.endsWith('/anfrage'))!.body as { teile: unknown };
    expect(body.teile).toEqual([
      { name: 'L6', zustand: 'knapp', bild: KOPIE.id, text: 'Die Kurve ist eng.' },
      { name: 'L7', zustand: 'geht-nicht' },
      { name: 'L8', zustand: 'ok', bild: KOPIE.id },
    ]);
    for (const teile of [
      ['L6|super||'],
      ['L6|ok||', 'L6|ok||'],
      Array.from({ length: 13 }, (_, i) => `L${i}|ok||`),
      ['L6|ok||cone_ring.wgsl ist kaputt'],
    ]) {
      const y = routed(ok);
      expect(await agentBoardAbnahme(y.d, { ...base, teile })).toBe(BOARD_EXIT.refused);
      expect(y.calls).toHaveLength(0);
    }
    expect(parseTeile(['L6|ok|weg.png|'], { fileExists: () => false, cwd: '/w', host: 'albus' })).toEqual({
      error: '--teil L6: Datei nicht gefunden (albus): /w/weg.png',
    });
  });

  it('--teil: each tile names the copy of its own file; parts alone are enough without --datei', async () => {
    const x = routed(ok);
    let n = 0;
    const inner = x.d.request;
    x.d.request = async (ctx, o) => {
      if (!o.path.endsWith('/kopie')) return inner(ctx, o);
      x.calls.push(o);
      n += 1;
      const id = `c${n}c0c0c0-1111-4222-8333-444455556666`;
      return { status: 200, text: '', json: { success: true, data: { kopie: { ...KOPIE, id } } } as never };
    };
    expect(
      await agentBoardAbnahme(x.d, {
        ...base,
        dateien: [],
        teile: ['L6|knapp|l6.png|', 'L8|ok|l8.png|'],
        pruef: ['Ist L6 gut?|l6.png', 'Ist L8 gut?|l8.png'],
      })
    ).toBe(0);
    const body = x.calls.find((c) => c.path.endsWith('/anfrage'))!.body as { teile: { bild: string }[] };
    expect(body.teile.map((t) => t.bild)).toEqual([
      'c1c0c0c0-1111-4222-8333-444455556666',
      'c2c0c0c0-1111-4222-8333-444455556666',
    ]);
  });

  it('copies the picture, then sends the request; one line back', async () => {
    const x = routed(ok);
    expect(await agentBoardAbnahme(x.d, { ...base, technik: 'commit a1b2c3d' })).toBe(0);
    expect(x.calls.map((c) => c.path)).toEqual(['/api/board/3f2a/kopie', '/api/board/3f2a/anfrage']);
    expect(x.calls[1].body).toEqual({
      aenderung: 'Kegel ohne Ringe',
      frage: 'Sind die Ringe weg?',
      technik: 'commit a1b2c3d',
      ohneStand: { grund: 'Test ohne Code' },
      pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: [KOPIE.id] }],
      refs: [
        { art: 'datei', host: 'albus', pfad: '/work/l6.png', kopie: KOPIE, ohneStand: { grund: 'Test ohne Code' } },
      ],
    });
    expect(x.out).toEqual([
      'ok Abnahme-Anfrage (3f2a91c0) – 1 Bild(er) – 1 Prüfpunkt – Joe sieht sie unter „Wartet auf dich“',
    ]);
  });

  it('refuses before any request: jargon, two questions, too long, not a picture', async () => {
    for (const bad of [
      { aenderung: 'Fix in board-flow.ts' },
      { frage: 'Passt das? Und das?' },
      { aenderung: 'x'.repeat(81) },
      { dateien: ['fahrt.log'] },
      // Check points: needed, at most 8, one line, no twice, every picture named, no jargon.
      { pruef: [] },
      { pruef: Array.from({ length: 9 }, (_, i) => `Punkt ${i}|l6.png`) },
      { pruef: ['Zwei\nZeilen|l6.png'] },
      { pruef: ['Gleich|l6.png', 'Gleich'] },
      { pruef: ['Ringe weg?'] },
      { pruef: ['Ist cone_ring.wgsl ok?|l6.png'] },
      { pruef: ['Ringe weg?|notiz.txt'] },
    ]) {
      const x = routed(ok);
      expect(await agentBoardAbnahme(x.d, { ...base, ...bad })).toBe(BOARD_EXIT.refused);
      expect(x.calls).toHaveLength(0);
    }
    const j = routed(ok);
    await agentBoardAbnahme(j.d, { ...base, aenderung: 'Fix in board-flow.ts (a1b2c3d)' });
    expect(j.err[0]).toContain('Fachbegriffe im Text für Joe: a1b2c3d, board-flow.ts');
    // --trotzdem sends and the server marks it.
    const t = routed({
      status: 200,
      json: { success: true, data: { id: 'x', task: T1, uebersteuert: ['board-flow.ts'] } },
    });
    expect(await agentBoardAbnahme(t.d, { ...base, aenderung: 'Fix in board-flow.ts', trotzdem: true })).toBe(0);
    expect(t.calls[1].body?.trotzdem).toBe(true);
    expect(t.out[0]).toContain('Prüfer übersteuert: board-flow.ts');
  });

  it('no picture could be stored: refused with the hint to shorten or send a still', async () => {
    const x = routed(ok);
    expect(
      await agentBoardAbnahme(x.d, {
        ...base,
        dateien: ['fahrt.mp4'],
        pruef: ['Fährt er sauber?|fahrt.mp4'],
        fileSize: () => 20 * 1024 * 1024,
      })
    ).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
    expect(x.err[0]).toContain('Video kürzen (unter 10 MB) oder ein Standbild schicken');
  });

  it('a picture without a check point is refused before any upload, naming it', async () => {
    const x = routed(ok);
    expect(await agentBoardAbnahme(x.d, { ...base, dateien: ['l6.png', 'l7.png'] })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
    expect(x.err[0]).toContain('l7.png: kein Prüfpunkt nennt dieses Bild');
  });

  it('--vorschau: nothing uploaded, the server checks, the view is printed; exit 1 on problems', async () => {
    const x = routed({
      status: 200,
      json: {
        success: true,
        data: { ok: true, fehler: [], anzeige: 'Änderung: Kegel ohne Ringe\nFrage: Sind die Ringe weg?' },
      },
    });
    expect(await agentBoardAbnahme(x.d, { ...base, vorschau: true })).toBe(0);
    expect(x.calls.map((c) => c.path)).toEqual(['/api/board/3f2a/anfrage']);
    expect(x.calls[0].body).toEqual({
      vorschau: true,
      aenderung: 'Kegel ohne Ringe',
      frage: 'Sind die Ringe weg?',
      ohneStand: { grund: 'Test ohne Code' },
      pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', dateien: ['/work/l6.png'] }],
      refs: [
        { art: 'datei', host: 'albus', pfad: '/work/l6.png', typ: 'image/png', ohneStand: { grund: 'Test ohne Code' } },
      ],
    });
    expect(x.out.join('\n')).toContain('Vorschau ok');
    const y = routed({
      status: 200,
      json: { success: true, data: { ok: false, fehler: ['dieser Plan ist noch nicht angenommen'], anzeige: 'A' } },
    });
    expect(await agentBoardAbnahme(y.d, { ...base, vorschau: true, fileSize: () => 20 * 1024 * 1024 })).toBe(1);
    expect(y.out.join('\n')).toMatch(/2 Problem\(e\):\n {2}- l6.png: größer als 10 MB.*\n {2}- dieser Plan/);
  });

  it('a refused request takes its copies back', async () => {
    const x = routed({ status: 400, json: { success: false, errorCode: 'INVALID_INPUT', error: 'nope' } });
    expect(await agentBoardAbnahme(x.d, base)).toBe(BOARD_EXIT.refused);
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/board/3f2a/kopie',
      'POST /api/board/3f2a/anfrage',
      `DELETE /api/board/3f2a/kopie/${KOPIE.id}`,
    ]);
  });
});

describe('abnahme/entscheidung: copies refused for an unknown card', () => {
  it('exit 3 with the plain line, not "Video kürzen"', async () => {
    const x = deps({ status: 404, json: { success: false, errorCode: 'NOT_FOUND', error: 'no such task' } });
    const files = { fileExists: () => true, fileSize: () => 8, readFile: () => Buffer.from('x') };
    expect(
      await agentBoardAbnahme(x.d, {
        task: '3f2a',
        aenderung: 'Der Himmel ist nachts dunkel',
        frage: 'Ist der Himmel jetzt dunkel?',
        dateien: ['/x/a.png'],
        pruef: ['Ist der Himmel dunkel?|/x/a.png'],
        ohneStand: 'Test ohne Code',
        ...files,
      })
    ).toBe(BOARD_EXIT.unknown);
    expect(x.err.join('\n')).toContain('Task nicht gefunden');
    const y = deps({ status: 404, json: { success: false, errorCode: 'NOT_FOUND', error: 'no such task' } });
    expect(
      await agentBoardEntscheidung(y.d, {
        task: '3f2a',
        frage: 'Welche Farbe?',
        optionen: ['a=Blau', 'b=Schwarz'],
        dateien: ['/x/a.png'],
        // Pflicht-Stand bei Bild (Stand-Sperren S2a, Plan Bau 3/4): the input only; the expectation stays.
        ohneStand: 'Test ohne Code',
        // Zuordnung ab dem ersten Bild (BK F1): the input only.
        optionBild: ['-=/x/a.png'],
        ...files,
      })
    ).toBe(BOARD_EXIT.unknown);
  });
  it('S2a: the earlier input WITHOUT a state is now refused (exit 2) before anything is uploaded', async () => {
    const x = deps({ status: 404, json: { success: false, errorCode: 'NOT_FOUND', error: 'no such task' } });
    const files = { fileExists: () => true, fileSize: () => 8, readFile: () => Buffer.from('x') };
    expect(
      await agentBoardEntscheidung(x.d, {
        task: '3f2a',
        frage: 'Welche Farbe?',
        optionen: ['a=Blau', 'b=Schwarz'],
        dateien: ['/x/a.png'],
        ...files,
      })
    ).toBe(2);
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/board/stand-pflicht']);
  });
});

describe('agent board entscheidung', () => {
  const ok = { success: true, data: { id: 'e1e1e1e1-1111-4222-8333-444455556666', task: T1 } };
  const base = {
    task: '3f2a',
    frage: 'Welche Farbe soll der Himmel nachts haben?',
    optionen: ['a=Dunkelblau', 'b=Schwarz mit Sternen'],
  };

  it('parses key=text options and the recommendation; one POST; one line back', async () => {
    const x = deps({ json: ok });
    expect(await agentBoardEntscheidung(x.d, { ...base, empfehlung: 'B' })).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/entscheidung',
      body: {
        frage: base.frage,
        optionen: [
          { key: 'a', text: 'Dunkelblau' },
          { key: 'b', text: 'Schwarz mit Sternen' },
        ],
        empfehlung: 'b',
        refs: [],
      },
    });
    expect(x.out[0]).toBe(
      'ok Entscheidung e1e1e1e1 (3f2a91c0) – Joes Antwort kommt als [Board-Entscheidung] in die Mailbox'
    );
  });

  it('--titel and --worum go along, whitespace folded; too long or jargon is refused before any request', async () => {
    const x = deps({ json: ok });
    expect(
      await agentBoardEntscheidung(x.d, {
        ...base,
        titel: '  Nachthimmel  ',
        worum: 'Der Himmel ist nachts zu hell.\n Joe hat das bei der Abnahme bemerkt.',
      })
    ).toBe(0);
    expect(x.calls[0].body).toMatchObject({
      titel: 'Nachthimmel',
      worum: 'Der Himmel ist nachts zu hell. Joe hat das bei der Abnahme bemerkt.',
    });
    const plain = deps({ json: ok });
    expect(await agentBoardEntscheidung(plain.d, base)).toBe(0);
    expect(plain.calls[0].body).not.toHaveProperty('titel');
    expect(plain.calls[0].body).not.toHaveProperty('worum');
    for (const bad of [
      { titel: 'x'.repeat(81) },
      { worum: 'x'.repeat(601) },
      { worum: 'Im sky_shader.wgsl ist es falsch.' },
    ]) {
      const y = deps({ json: ok });
      expect(await agentBoardEntscheidung(y.d, { ...base, ...bad })).toBe(BOARD_EXIT.refused);
      expect(y.calls).toHaveLength(0);
    }
  });

  it('refuses before any request: one option, bad form, unknown recommendation, jargon', async () => {
    for (const bad of [
      { optionen: ['a=Dunkelblau'] },
      { optionen: ['Dunkelblau', 'b=Schwarz'] },
      { empfehlung: 'c' },
      { optionen: ['a=sky_shader.wgsl', 'b=Schwarz'] },
      { frage: 'Zeile eins\nZeile zwei' },
    ]) {
      const x = deps({ json: ok });
      expect(await agentBoardEntscheidung(x.d, { ...base, ...bad })).toBe(BOARD_EXIT.refused);
      expect(x.calls).toHaveLength(0);
    }
  });
});

describe('agent board write --joe', () => {
  it('sends the sentence; refuses jargon unless --trotzdem; no tip once given', async () => {
    const x = deps(okWrite);
    expect(
      await agentBoardWrite(x.d, {
        verb: 'fix',
        task: '3f2a',
        text: 'Ringe weg',
        commits: ['9e1f2a7'],
        joe: 'Die Ringe am Kegel sind weg.',
      })
    ).toBe(0);
    expect(x.calls[0].body).toMatchObject({ joe: 'Die Ringe am Kegel sind weg.' });
    expect(x.out[0]).not.toContain('Tipp');
    const y = deps(okWrite);
    expect(await agentBoardWrite(y.d, { verb: 'fix', task: '3f2a', text: 'x', joe: 'cone_ring.wgsl repariert' })).toBe(
      BOARD_EXIT.refused
    );
    expect(y.calls).toHaveLength(0);
    const z = deps(okWrite);
    await agentBoardWrite(z.d, {
      verb: 'fix',
      task: '3f2a',
      text: 'x',
      joe: 'cone_ring.wgsl repariert',
      trotzdem: true,
    });
    expect(z.calls[0].body).toMatchObject({ joe: 'cone_ring.wgsl repariert', trotzdem: true });
  });

  it('refuses --joe on notiz and over the length; says when --trotzdem did nothing; prints the override', async () => {
    const n = deps(okWrite);
    expect(await agentBoardWrite(n.d, { verb: 'notiz', task: '3f2a', text: 'x', joe: 'Ein Satz.' })).toBe(
      BOARD_EXIT.refused
    );
    expect(n.calls).toHaveLength(0);
    const l = deps(okWrite);
    expect(await agentBoardWrite(l.d, { verb: 'fix', task: '3f2a', text: 'x', joe: 'a'.repeat(161) })).toBe(
      BOARD_EXIT.refused
    );
    const t = deps(okWrite);
    await agentBoardWrite(t.d, { verb: 'ursache', task: '3f2a', text: 'x', trotzdem: true });
    expect(t.calls[0].body).not.toHaveProperty('trotzdem');
    expect(t.out[0]).toContain('--trotzdem ohne --joe hat nichts bewirkt');
    const u = deps({
      json: { success: true, data: { nr: 2, task: T1, station: 'ursache', uebersteuert: ['renderFlow'] } },
    });
    await agentBoardWrite(u.d, { verb: 'ursache', task: '3f2a', text: 'x', joe: 'renderFlow kaputt', trotzdem: true });
    expect(u.out[0]).toContain('Prüfer übersteuert: renderFlow');
  });
});

describe('agent board meilenstein', () => {
  const ok = { json: { success: true, data: { task: T1, meilenstein: { key: 'l6-10', folgt: [T1] } } } };
  it('sends the key, "-" as null, folgt; refuses nothing to set and bad keys before any request', async () => {
    const x = deps(ok);
    expect(await agentBoardMeilenstein(x.d, { task: '3f2a', meilenstein: 'l6-10', folgt: ['7b7b'] })).toBe(0);
    expect(x.calls[0]).toMatchObject({
      path: '/api/board/3f2a/meilenstein',
      body: { meilenstein: 'l6-10', folgt: ['7b7b'] },
    });
    expect(x.out[0]).toBe(
      'ok Meilenstein l6-10 · folgt aus 3f2a91c0 (3f2a91c0) – vorläufig, bis Taskwarrior Meilensteine liefert'
    );
    const y = deps(ok);
    await agentBoardMeilenstein(y.d, { task: '3f2a', meilenstein: '-' });
    expect(y.calls[0].body).toEqual({ meilenstein: null });
    for (const bad of [{}, { meilenstein: 'L6 10' }]) {
      const z = deps(ok);
      expect(await agentBoardMeilenstein(z.d, { task: '3f2a', ...bad })).toBe(BOARD_EXIT.refused);
      expect(z.calls).toHaveLength(0);
    }
  });
});

describe('agent board annehmen', () => {
  const D = '1d1d1d1d-6666-4666-8666-000000000006';
  const TW = '7a7a7a7a-9999-4999-8999-000000000009';
  function seq(replies: { status?: number; json: unknown }[]) {
    const x = deps(replies[0]);
    let i = 0;
    x.d.request = async (_ctx, o) => {
      x.calls.push(o);
      const r = replies[Math.min(i++, replies.length - 1)];
      return { status: r.status ?? 200, text: '', json: r.json as never };
    };
    return x;
  }
  const checked = {
    json: { success: true, data: { task: D, titel: 'Ampel blinkt falsch', abt: 'welt', name: 'ui-w1' } },
  };
  const linked = { json: { success: true, data: { task: D, tw: TW } } };

  it('checks with the board first, adds via the own wrapper with ns, then links the uuid', async () => {
    const x = seq([checked, linked]);
    const wcalls: Record<string, unknown>[] = [];
    const code = await agentBoardAnnehmen(x.d, {
      entwurf: '1d1d1d1d',
      wrapper: ['ssh', 'neontask@host'],
      call: async (argv, req) => {
        expect(argv).toEqual(['ssh', 'neontask@host']);
        wcalls.push(req);
        return { code: 0, json: { ok: true, ergebnis: { uuid: TW } }, raw: '' };
      },
    });
    expect(code).toBe(BOARD_EXIT.ok);
    expect(x.calls[0]).toMatchObject({ path: '/api/board/1d1d1d1d/annahme', body: { pruefen: true } });
    expect(wcalls).toEqual([
      {
        cmd: 'add',
        abt: 'welt',
        text: 'Ampel blinkt falsch',
        tags: ['problem'],
        owner: 'ui-w1',
        annotations: { ns: nsOf('Ampel blinkt falsch', 'welt'), plan: 'board-1d1d1d1d', owner: 'ui-w1' },
      },
    ]);
    expect(nsOf('Ampel blinkt falsch', 'welt')).toMatch(/^[0-9a-f]{8}$/);
    expect(x.calls[1]).toMatchObject({ body: { tw: TW } });
    expect(x.out[0]).toBe('ok angenommen 1d1d1d1d → Aufgabe 7a7a7a7a (angelegt)');
  });

  it('an existing task of THIS plan is linked; a same-titled foreign task is not', async () => {
    const x = seq([checked, linked]);
    const code = await agentBoardAnnehmen(x.d, {
      entwurf: D,
      wrapper: ['w'],
      call: async (_a, req) =>
        req.cmd === 'add'
          ? { code: 2, json: { fehler: 'ns existiert schon' }, raw: '' }
          : {
              code: 0,
              json: {
                ok: true,
                ergebnis: [{ uuid: TW, description: 'x', annotations: [{ description: 'plan board-1d1d1d1d' }] }],
              },
              raw: '',
            },
    });
    expect(code).toBe(BOARD_EXIT.ok);
    expect(x.out[0]).toContain('gab es schon, verknüpft');

    const y = seq([checked]);
    const code2 = await agentBoardAnnehmen(y.d, {
      entwurf: D,
      wrapper: ['w'],
      call: async (_a, req) =>
        req.cmd === 'add'
          ? { code: 2, json: { fehler: 'ns existiert schon' }, raw: '' }
          : { code: 0, json: { ok: true, ergebnis: [{ uuid: TW, description: 'Ampel blinkt falsch' }] }, raw: '' },
    });
    expect(code2).toBe(BOARD_EXIT.error);
    expect(y.err.join('\n')).toContain('--task <uuid>');
  });

  it("another project's plan: the wrapper (neon only) is never called; --task still links", async () => {
    const lp = {
      json: {
        success: true,
        data: { task: D, titel: 'Kalender', abt: null, name: 'ui-w1', projekt: 'landingpage', twProjekt: null },
      },
    };
    let called = false;
    const call = async () => {
      called = true;
      return { code: 0, json: null, raw: '' };
    };
    const x = seq([lp]);
    expect(await agentBoardAnnehmen(x.d, { entwurf: D, wrapper: ['w'], call })).toBe(BOARD_EXIT.refused);
    expect(called).toBe(false);
    expect(x.err.join('\n')).toMatch(/landingpage has no Taskwarrior project yet.*--task <uuid>/);
    const y = seq([lp, linked]);
    expect(await agentBoardAnnehmen(y.d, { entwurf: D, task: TW, wrapper: null, call })).toBe(BOARD_EXIT.ok);
  });

  it("an unclear plan is never filed under the standard project's Taskwarrior project", async () => {
    const unklar = {
      json: {
        success: true,
        data: {
          task: D,
          titel: 'Alt',
          abt: 'welt',
          name: 'ui-w1',
          projekt: null,
          projektUnklar: true,
          twProjekt: null,
        },
      },
    };
    let called = false;
    const call = async () => {
      called = true;
      return { code: 0, json: null, raw: '' };
    };
    const x = seq([unklar]);
    expect(await agentBoardAnnehmen(x.d, { entwurf: D, wrapper: ['w'], call })).toBe(BOARD_EXIT.refused);
    expect(called).toBe(false);
    expect(x.err.join('\n')).toMatch(/project is unclear.*--task <uuid>/);
  });

  it('refused by the board: no wrapper call; no wrapper and no --task: refused; --task links directly', async () => {
    const x = seq([{ status: 403, json: { success: false, error: 'assigned to koord, not to this session' } }]);
    let called = false;
    const call = async () => {
      called = true;
      return { code: 0, json: null, raw: '' };
    };
    expect(await agentBoardAnnehmen(x.d, { entwurf: D, wrapper: ['w'], call })).toBe(BOARD_EXIT.refused);
    expect(called).toBe(false);
    const y = seq([checked, linked]);
    expect(await agentBoardAnnehmen(y.d, { entwurf: D, wrapper: null, call })).toBe(BOARD_EXIT.refused);
    expect(y.calls).toHaveLength(1);
    const z = seq([checked, linked]);
    expect(await agentBoardAnnehmen(z.d, { entwurf: D, task: TW, wrapper: null, call })).toBe(BOARD_EXIT.ok);
    expect(z.calls[1]).toMatchObject({ body: { tw: TW } });
    expect(called).toBe(false);
    expect(await agentBoardAnnehmen(z.d, { entwurf: D, task: '7a7a' })).toBe(BOARD_EXIT.refused);
  });

  it('wrapper argv: env JSON array first, then ~/.codeman/board-agent.json', () => {
    expect(wrapperArgv({ CODEMAN_TW_WRAPPER: '["ssh","-i","k","t@h"]' }, '/nonexistent')).toEqual([
      'ssh',
      '-i',
      'k',
      't@h',
    ]);
    expect(wrapperArgv({ CODEMAN_TW_WRAPPER: 'ssh t@h' }, '/nonexistent')).toBeNull();
    expect(wrapperArgv({}, '/nonexistent')).toBeNull();
  });
});

describe('agent board annotations', () => {
  const K = 'c0c0c0c0-1111-4111-8111-00000000000c';
  it('anmerkungen: one line each, with the answer hint; --alle asks for every one', async () => {
    const x = deps({
      json: {
        success: true,
        data: {
          anmerkungen: [
            {
              kid: K,
              task: T1,
              titel: 'Kegel-Ringe',
              knoten: 'Fix 2',
              text: 'Bei 0:13 noch sichtbar',
              wer: 'Joe',
              status: 'offen',
              antworten: 0,
              an: 'welt-w2',
              hinweis: null,
            },
          ],
        },
      },
    });
    expect(await agentBoardAnmerkungen(x.d)).toBe(BOARD_EXIT.ok);
    expect(x.calls[0].path).toBe('/api/board/anmerkungen');
    expect(x.out[0]).toBe('c0c0c0c0  3f2a91c0 Fix 2  offen   Joe: Bei 0:13 noch sichtbar');
    expect(x.out[1]).toContain('codeman agent board antwort <kid>');
    const y = deps({ json: { success: true, data: { anmerkungen: [] } } });
    await agentBoardAnmerkungen(y.d, { alle: true });
    expect(y.calls[0].path).toBe('/api/board/anmerkungen?alle=1');
    expect(y.out[0]).toContain('keine offenen Anmerkungen');
  });

  it('kommentar/antwort/erledigt: right endpoint, one line back with the recipient', async () => {
    const x = deps({ json: { success: true, data: { kid: K, task: T1, an: 'welt-w2', hinweis: null } } });
    await agentBoardKommentar(x.d, { art: 'kommentar', id: '3f2a', text: 'siehe auch', knoten: K });
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/3f2a/kommentar',
      body: { text: 'siehe auch', ref: K },
    });
    expect(x.out[0]).toBe('ok Anmerkung c0c0c0c0 an 3f2a91c0 → welt-w2');
    const y = deps({ json: { success: true, data: { kid: K, task: T1 } } });
    await agentBoardKommentar(y.d, { art: 'erledigt', id: 'c0c0' });
    expect(y.calls[0].path).toBe('/api/board/kommentar/c0c0/erledigt');
    expect(y.out[0]).toBe('ok erledigt c0c0c0c0 an 3f2a91c0');
  });
});

describe('agent board meilenstein-info', () => {
  const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 8 };
  function routed(
    info: { status: number; json: unknown } = {
      status: 200,
      json: { success: true, data: { id: 'e1', projekt: 'neon', key: 'lv-06' } },
    }
  ) {
    const calls: RequestOptions[] = [];
    const out: string[] = [];
    const err: string[] = [];
    let n = 0;
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      json: false,
      now: () => 0,
      io: { out: (l) => out.push(l), err: (l) => err.push(l) },
      request: async (_ctx, o) => {
        calls.push(o);
        if (o.method === 'GET')
          return { status: 200, text: '', json: { success: true, data: { standard: 'neon' } } as never };
        if (o.path.endsWith('/kopie')) {
          n += 1;
          return {
            status: 200,
            text: '',
            json: { success: true, data: { kopie: { ...KOPIE, id: `c${n}${KOPIE.id.slice(2)}` } } } as never,
          };
        }
        if (o.method === 'DELETE') return { status: 200, text: '', json: { success: true } as never };
        return { status: info.status, text: '', json: info.json as never };
      },
    };
    return { d, calls, out, err };
  }
  const files = {
    host: 'albus',
    cwd: '/work',
    fileExists: () => true,
    fileSize: () => 8,
    readFile: () => Buffer.from('89504e470d0a1a0a', 'hex'),
  };

  it('fields, sentence, pictures and parts go to the milestone; standard project when none given', async () => {
    const x = routed();
    const code = await agentBoardMeilensteinInfo(x.d, {
      meilenstein: 'lv-06',
      felder: ['strecke=Hafen bis Brücke', 'verkehr='],
      joe: 'Fahr bitte einmal Level 6.',
      dateien: ['karte.png'],
      teile: ['L6|knapp|karte.png|Sperre noch offen'],
      ohneStand: 'Testbild ohne Code',
      ...files,
    });
    expect(code).toBe(0);
    expect(x.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/board',
      'POST /api/board/projekt/neon/meilenstein/lv-06/kopie',
      'POST /api/board/projekt/neon/meilenstein/lv-06/info',
    ]);
    const id = 'c1' + KOPIE.id.slice(2);
    expect(x.calls[2].body).toEqual({
      felder: { strecke: 'Hafen bis Brücke', verkehr: '' },
      joe: 'Fahr bitte einmal Level 6.',
      refs: [
        {
          art: 'datei',
          host: 'albus',
          pfad: '/work/karte.png',
          kopie: { ...KOPIE, id },
          ohneStand: { grund: 'Testbild ohne Code' },
        },
      ],
      teile: [{ name: 'L6', zustand: 'knapp', bild: id, text: 'Sperre noch offen' }],
    });
    expect(x.out[0]).toBe(
      'ok Steckbrief neon/lv-06 – Felder: strecke, verkehr – Satz für Joe – 1 Bild(er) – 1 Teil(e)'
    );
  });

  it('weitergeben: posts the recipient, prints who got it; refusals and bad input', async () => {
    const ok = routed({
      status: 200,
      json: {
        success: true,
        data: {
          task: 'f00df00d-0000-4000-8000-000000000000',
          an: { session: 'c', name: 'gameplay-leitung (Huff)' },
          posted: { to: 'c', ok: true },
          cc: null,
        },
      },
    });
    expect(await agentBoardWeitergeben(ok.d, 'f00df00d', 'verkehr')).toBe(0);
    expect(ok.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/f00df00d/weitergeben',
      body: { an: 'verkehr' },
    });
    expect(ok.out[0]).toBe('ok Plan f00df00d weitergegeben an gameplay-leitung (Huff): Auftrag in der Mailbox');
    const nein = routed({
      status: 403,
      json: {
        success: false,
        error: 'the coordinator of neon or the session it is assigned to hands it on',
        errorCode: 'FORBIDDEN',
      },
    });
    expect(await agentBoardWeitergeben(nein.d, 'f00df00d', 'verkehr')).not.toBe(0);
    expect(nein.err.join(' ')).toContain('coordinator');
    const leer = routed();
    expect(await agentBoardWeitergeben(leer.d, 'f00df00d', '  ')).toBe(BOARD_EXIT.refused);
    expect(leer.calls).toHaveLength(0);
  });

  it('a long field (over 300, up to 2000) goes to the server, which sets the limit; its refusal is shown', async () => {
    const lang = 'a'.repeat(1200);
    const ok = routed();
    expect(
      await agentBoardMeilensteinInfo(ok.d, {
        meilenstein: 'verkehr-kurve',
        projekt: 'neon',
        felder: [`genauer=${lang}`],
      })
    ).toBe(0);
    expect(ok.calls.at(-1)?.body).toMatchObject({ felder: { genauer: lang } });
    const nein = routed({
      status: 400,
      json: {
        success: false,
        error: 'Feld genauer: genauer is longer than 600 characters',
        errorCode: 'INVALID_INPUT',
      },
    });
    expect(
      await agentBoardMeilensteinInfo(nein.d, {
        meilenstein: 'lv-06',
        projekt: 'neon',
        felder: [`beispiel=${'b'.repeat(700)}`],
      })
    ).not.toBe(0);
    expect(nein.err.join(' ')).toContain('longer than 600');
  });

  it('refused before any request: bad field, nothing to save, too long, jargon; --trotzdem sends', async () => {
    for (const felder of [
      ['Strecke=x'],
      ['strecke'],
      ['ziel=a', 'ziel=b'],
      [`ziel=${'a'.repeat(2001)}`],
      ['ziel=Siehe level_starts.json'],
    ]) {
      const y = routed();
      expect(await agentBoardMeilensteinInfo(y.d, { meilenstein: 'lv-06', projekt: 'neon', felder })).toBe(
        BOARD_EXIT.refused
      );
      expect(y.calls).toHaveLength(0);
    }
    const z = routed();
    expect(await agentBoardMeilensteinInfo(z.d, { meilenstein: 'lv-06', projekt: 'neon' })).toBe(BOARD_EXIT.refused);
    expect(await agentBoardMeilensteinInfo(z.d, { meilenstein: 'LV 6', projekt: 'neon', felder: ['ziel=x'] })).toBe(
      BOARD_EXIT.refused
    );
    expect(await agentBoardMeilensteinInfo(z.d, { meilenstein: 'lv-06', projekt: 'neon', joe: 'a'.repeat(161) })).toBe(
      BOARD_EXIT.refused
    );
    expect(z.calls).toHaveLength(0);
    const t = routed();
    expect(
      await agentBoardMeilensteinInfo(t.d, {
        meilenstein: 'lv-06',
        projekt: 'neon',
        felder: ['ziel=Siehe level_starts.json'],
        trotzdem: true,
      })
    ).toBe(0);
    expect(t.calls[0].body).toMatchObject({ trotzdem: true });
  });

  it('an unknown milestone or a refused entry takes the copies back', async () => {
    const x = routed({ status: 404, json: { success: false, error: 'no milestone', errorCode: 'NOT_FOUND' } });
    expect(
      await agentBoardMeilensteinInfo(x.d, {
        meilenstein: 'lv-99',
        projekt: 'neon',
        dateien: ['a.png'],
        ohneStand: 'Testbild ohne Code',
        ...files,
      })
    ).toBe(BOARD_EXIT.unknown);
    expect(x.calls.map((c) => c.method)).toEqual(['POST', 'POST', 'DELETE']);
    expect(x.calls[2].path).toBe(`/api/board/projekt/neon/meilenstein/lv-99/kopie/c1${KOPIE.id.slice(2)}`);
  });

  it('a dead server on the entry still takes the copies back; more than 10 files refused before upload', async () => {
    const x = routed();
    const req = x.d.request;
    x.d.request = async (ctx, o) => {
      if (o.path.endsWith('/info')) {
        x.calls.push(o);
        throw new Error('connect ECONNREFUSED');
      }
      return req(ctx, o);
    };
    await expect(
      agentBoardMeilensteinInfo(x.d, {
        meilenstein: 'lv-06',
        projekt: 'neon',
        dateien: ['a.png'],
        ohneStand: 'Testbild ohne Code',
        ...files,
      })
    ).rejects.toThrow('ECONNREFUSED');
    expect(x.calls.map((c) => c.method)).toEqual(['POST', 'POST', 'DELETE']);
    const y = routed();
    const many = Array.from({ length: 11 }, (_, i) => `b${i}.png`);
    expect(
      await agentBoardMeilensteinInfo(y.d, {
        meilenstein: 'lv-06',
        projekt: 'neon',
        dateien: many,
        ohneStand: 'Testbild ohne Code',
        ...files,
      })
    ).toBe(BOARD_EXIT.refused);
    expect(y.calls).toHaveLength(0);
  });

  it('is registered with its options', () => {
    const program = new Command();
    registerBoardCommands(program.command('agent'));
    const board = program.commands[0].commands.find((c) => c.name() === 'board')!;
    const cmd = board.commands.find((c) => c.name() === 'meilenstein-info')!;
    expect(cmd.options.map((o) => o.long)).toEqual([
      '--projekt',
      '--feld',
      '--feld-aus-wiki', // C-2
      '--joe',
      '--datei',
      '--teil',
      '--spieltyp',
      '--kapitel',
      '--interessant',
      '--sha',
      '--ohne-stand',
      '--stand',
      '--ohne-stand-fuer',
      '--dev',
      '--trotzdem',
      '--zeige',
      '--json',
    ]);
  });
});

/** Replies in order (a write then its show). */
function seq(...replies: { status?: number; json: unknown }[]) {
  const x = deps(replies[0]);
  let i = 0;
  x.d.request = async (_ctx, o) => {
    x.calls.push(o);
    const r = replies[Math.min(i++, replies.length - 1)];
    return { status: r.status ?? 200, text: '', json: r.json as never };
  };
  return x;
}

const SHOWN = {
  uuid: T1,
  description: 'Neue Strecke L6',
  project: 'neon.welt',
  status: 'pending',
  board_status: 'aktiv',
  zustaendig: 'welt-w2',
  depends: [],
  annotations: [{ entry: '20261129T100000Z', description: 'ns: 1a2b3c4d' }],
};

describe('agent board cards (Stufe 1, ntask shape)', () => {
  it('neu: POST karte then GET the card; --json answers {ok, ergebnis}', async () => {
    const x = seq(
      { json: { success: true, data: { task: T1, neu: true, ns: '1a2b3c4d' } } },
      { json: { success: true, data: SHOWN } }
    );
    x.d.json = true;
    expect(
      await agentBoardNeu(x.d, { titel: ' Neue  Strecke L6 ', abt: 'welt', tags: ['agent'], meilenstein: 'lv-06' })
    ).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/karte',
      body: { titel: 'Neue Strecke L6', abt: 'welt', art: 'task', tags: ['agent'], meilenstein: 'lv-06' },
    });
    expect(x.calls[1]).toMatchObject({ method: 'GET', path: `/api/board/aufgaben/${T1}` });
    expect(JSON.parse(x.out[0])).toEqual({ ok: true, ergebnis: SHOWN });
  });

  it('neu: a likely duplicate (409) lists the candidates and says to edit or delete; --trotzdem sends the reason', async () => {
    const aehnlich = [{ task: T1, titel: 'Ampel Hafen', abt: 'welt', status: 'aktiv', wert: 0.67 }];
    const x = seq({
      status: 409,
      json: { success: false, error: 'similar', errorCode: 'CONFLICT', data: { aehnlich } },
    });
    expect(await agentBoardNeu(x.d, { titel: 'Ampeln Hafen', abt: 'welt' })).toBe(BOARD_EXIT.refused);
    expect(x.err.join('\n')).toContain('codeman agent board bearbeiten');
    expect(x.err.join('\n')).toContain('codeman agent board loeschen');
    expect(x.err.join('\n')).toContain('codeman agent board neu … --trotzdem');
    expect(x.err.join('\n')).toContain(`${T1.slice(0, 8)}  aktiv   welt         67%  Ampel Hafen`);
    const j = seq({
      status: 409,
      json: { success: false, error: 'similar', errorCode: 'CONFLICT', data: { aehnlich } },
    });
    j.d.json = true;
    expect(await agentBoardNeu(j.d, { titel: 'Ampeln Hafen', abt: 'welt' })).toBe(BOARD_EXIT.refused);
    expect(JSON.parse(j.out[0])).toMatchObject({ art: 'verweigert', aehnlich });
    const t = seq({ json: { success: true, data: { task: T1, neu: true } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardNeu(t.d, { titel: 'Ampeln Hafen', abt: 'welt', trotzdem: ' anderer  Hafen ' })).toBe(0);
    expect(t.calls[0].body).toMatchObject({ trotzdem: 'anderer Hafen' });
    expect(await agentBoardNeu(t.d, { titel: 'x', abt: 'welt', trotzdem: ' ' })).toBe(BOARD_EXIT.refused);
  });

  it('bearbeiten: titel/text/abteilung in one call, --owner over zustaendig; loeschen sends the reason', async () => {
    const x = seq(
      { json: { success: true, data: {} } },
      { json: { success: true, data: {} } },
      { json: { success: true, data: SHOWN } }
    );
    expect(
      await agentBoardBearbeiten(x.d, T1, {
        titel: ' Neue  Strecke ',
        text: 'mit Tunnel',
        abteilung: 'ui',
        owner: 'aaaaaaaa',
      })
    ).toBe(0);
    expect(x.calls[0]).toMatchObject({
      method: 'POST',
      path: `/api/board/${T1}/bearbeiten`,
      body: { titel: 'Neue Strecke', text: 'mit Tunnel', abt: 'ui' },
    });
    expect(x.calls[1]).toMatchObject({ path: `/api/board/${T1}/zustaendig`, body: { session: 'aaaaaaaa' } });
    expect(x.out.join('\n')).toContain('geändert');
    const n = seq({ json: {} });
    expect(await agentBoardBearbeiten(n.d, T1, {})).toBe(BOARD_EXIT.refused);
    expect(await agentBoardBearbeiten(n.d, T1, { abteilung: 'UI!' })).toBe(BOARD_EXIT.refused);
    expect(await agentBoardBearbeiten(n.d, T1, { owner: 'xyz' })).toBe(BOARD_EXIT.refused);
    expect(n.calls).toEqual([]);
    const l = seq({ json: { success: true, data: { task: T1, geloescht: true } } });
    expect(await agentBoardLoeschen(l.d, T1, ' doppelt  zu 1a2b ')).toBe(0);
    expect(l.calls[0]).toMatchObject({ path: `/api/board/${T1}/loeschen`, body: { grund: 'doppelt zu 1a2b' } });
    expect(l.out[0]).toContain('gelöscht');
    const k = seq({
      status: 409,
      json: { success: false, error: "the card carries Joe's abnahme", errorCode: 'CONFLICT' },
    });
    expect(await agentBoardLoeschen(k.d, T1, 'weg')).toBe(BOARD_EXIT.refused);
    expect(await agentBoardLoeschen(k.d, T1, ' ')).toBe(BOARD_EXIT.refused);
  });

  it('neu: local refusals go out as {fehler, art: eingabe} before any request', async () => {
    const x = seq({ json: {} });
    x.d.json = true;
    expect(await agentBoardNeu(x.d, { titel: '', abt: 'welt' })).toBe(BOARD_EXIT.refused);
    expect(await agentBoardNeu(x.d, { titel: 'x', abt: 'Welt!' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
    expect(JSON.parse(x.out[0])).toMatchObject({ art: 'eingabe' });
  });

  it('server errors map to art and exit code: 400 eingabe, 403/409 verweigert, 404 unbekannt, 429 rate, 500 intern', async () => {
    expect([400, 403, 409, 404, 429, 500].map(artFor)).toEqual([
      'eingabe',
      'verweigert',
      'verweigert',
      'unbekannt',
      'rate',
      'intern',
    ]);
    for (const [status, art, code] of [
      [404, 'unbekannt', BOARD_EXIT.unknown],
      [409, 'verweigert', BOARD_EXIT.refused],
      [429, 'rate', BOARD_EXIT.rateLimited],
      [500, 'intern', BOARD_EXIT.error],
    ] as const) {
      const x = seq({ status, json: { success: false, error: 'nein' } });
      x.d.json = true;
      expect(await agentBoardStatus(x.d, '3f2a', 'aktiv')).toBe(code);
      expect(JSON.parse(x.out[0])).toMatchObject({ art });
    }
    const down = seq({ json: {} });
    down.d.json = true;
    down.d.request = async () => {
      throw new Error('ECONNREFUSED');
    };
    expect(await agentBoardZeige(down.d, '3f2a')).toBe(BOARD_EXIT.error);
    expect(JSON.parse(down.out[0])).toMatchObject({ art: 'intern' });
  });

  it('status: warten/parken need a reason locally; fertig passes --ohne-chips; text answers one line', async () => {
    const x = seq({ json: { success: true, data: { task: T1 } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardStatus(x.d, '3f2a', 'geparkt')).toBe(BOARD_EXIT.refused);
    expect(await agentBoardStatus(x.d, '3f2a', 'geparkt', { grund: '  ' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
    expect(await agentBoardStatus(x.d, '3f2a', 'fertig', { ohneChips: 'nur Doku' })).toBe(0);
    expect(x.calls[0]).toMatchObject({
      path: '/api/board/3f2a/status',
      body: { wert: 'fertig', ohneChips: 'nur Doku' },
    });
    expect(x.out[0]).toContain('ok fertig: 3f2a91c0  aktiv');
  });

  it('tag +x -y in one POST; stop sends neu; warten without a reason sends the standard reason', async () => {
    const x = seq({ json: { success: true, data: { task: T1 } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardTag(x.d, '3f2a', ['+problem', '-impl'])).toBe(0);
    expect(x.calls[0]).toMatchObject({ path: '/api/board/3f2a/tags', body: { add: ['problem'], del: ['impl'] } });
    const bad = seq({ json: {} });
    expect(await agentBoardTag(bad.d, '3f2a', ['problem'])).toBe(BOARD_EXIT.refused);
    expect(await agentBoardTag(bad.d, '3f2a', [])).toBe(BOARD_EXIT.refused);
    expect(bad.calls).toHaveLength(0);
    const st = seq({ json: { success: true, data: { task: T1 } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardStatus(st.d, '3f2a', 'neu')).toBe(0);
    expect(st.calls[0].body).toEqual({ wert: 'neu' });
    const w = seq({ json: { success: true, data: { task: T1 } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardStatus(w.d, '3f2a', 'wartet')).toBe(0);
    expect(w.calls[0].body).toEqual({ wert: 'wartet', grund: WARTEN_STANDARDGRUND });
  });

  it('tag -x is a change, not an option (commander)', async () => {
    const program = new Command().exitOverride();
    const seen: string[][] = [];
    registerBoardCommands(program.command('agent'), async (_json, fn) => {
      const x = seq({ json: { success: true, data: { task: T1 } } }, { json: { success: true, data: SHOWN } });
      await fn(x.d);
      seen.push((x.calls[0].body as { add?: string[]; del?: string[] }).del ?? []);
    });
    await program.parseAsync(['node', 'c', 'agent', 'board', 'tag', '3f2a', '+impl', '-prio_h', '--json']);
    expect(seen).toEqual([['prio_h']]);
  });

  it('neu passes --plan/--next', async () => {
    const x = seq({ json: { success: true, data: { task: T1, neu: true } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardNeu(x.d, { titel: 'X', abt: 'welt', plan: ' Plans/A ', next: 'erst  B' })).toBe(0);
    expect(x.calls[0].body).toMatchObject({ plan: 'Plans/A', next: 'erst B' });
  });

  it('braucht: add and --weg in one POST; nothing given is refused', async () => {
    const x = seq({ json: { success: true, data: { task: T1 } } }, { json: { success: true, data: SHOWN } });
    expect(await agentBoardBraucht(x.d, '3f2a', [], [])).toBe(BOARD_EXIT.refused);
    expect(await agentBoardBraucht(x.d, '3f2a', [T1], ['8c41d2e7-2222-4222-8222-000000000002'])).toBe(0);
    expect(x.calls[0].body).toEqual({ add: [T1], del: ['8c41d2e7-2222-4222-8222-000000000002'] });
  });

  it('liste: filters become the query; --limit over 200 refused locally; empty list says so', async () => {
    const x = seq({ json: { success: true, data: [SHOWN] } });
    x.d.json = true;
    expect(await agentBoardListe(x.d, { abt: 'welt', status: 'pending', seitTage: '7', limit: '10' })).toBe(0);
    expect(x.calls[0].path).toBe('/api/board/aufgaben?abt=welt&status=pending&limit=10&seit_tage=7');
    expect(JSON.parse(x.out[0]).ergebnis).toHaveLength(1);
    expect(await agentBoardListe(x.d, { limit: '201' })).toBe(BOARD_EXIT.refused);
    const e = seq({ json: { success: true, data: [] } });
    expect(await agentBoardListe(e.d, {})).toBe(0);
    expect(e.out).toEqual(['keine Karten']);
  });

  it('the verbs are registered with --json', () => {
    const program = new Command();
    registerBoardCommands(program.command('agent'));
    const board = program.commands[0].commands.find((c) => c.name() === 'board')!;
    for (const v of ['neu', 'start', 'stop', 'warten', 'fertig', 'parken', 'braucht', 'tag', 'liste', 'zeige']) {
      const c = board.commands.find((x) => x.name() === v);
      expect(c, v).toBeDefined();
      expect(
        c!.options.some((o) => o.long === '--json'),
        v
      ).toBe(true);
    }
    expect(board.commands.find((x) => x.name() === 'fertig')!.options.some((o) => o.long === '--ohne-chips')).toBe(
      true
    );
  });
});

describe('agent board entscheid (Stufe 1, Block 6)', () => {
  const ENT = {
    id: 'e1',
    ts: '2026-11-29T10:00:00Z',
    datum: '2026-11-29',
    wortlaut: 'Ampel bleibt rot',
    art: 'entscheidung',
    quelle: 'mailbox:abc123',
    bezug: ['ms:lv-06'],
    bezugVorschlag: [],
    erfasstVon: { session: 'x', name: 'welt-w2' },
    belegt: true,
    herkunft: 'session',
  };

  it('posts the decision word for word to the project (standard project when none is given)', async () => {
    const x = seq(
      { json: { success: true, data: { standard: 'neon' } } },
      { json: { success: true, data: { entscheid: ENT, neu: true } } }
    );
    const code = await agentBoardEntscheid(x.d, {
      zitat: '  Ampel bleibt rot ',
      quelle: 'mailbox:abc123',
      datum: '2026-11-29',
      bezug: ['ms:lv-06'],
    });
    expect(code).toBe(BOARD_EXIT.ok);
    expect(x.calls[1]).toMatchObject({
      method: 'POST',
      path: '/api/board/projekt/neon/entscheid',
      body: {
        wortlaut: 'Ampel bleibt rot',
        quelle: 'mailbox:abc123',
        datum: '2026-11-29',
        art: 'entscheidung',
        bezug: ['ms:lv-06'],
      },
    });
    expect(x.out[0]).toContain(`entscheid:${ENT.id} erfasst`);
    expect(x.out[1]).toBe(
      `  Ersetzt sie eine ältere: codeman agent board beziehung entscheid:${ENT.id} ersetzt entscheid:<alt>`
    );
  });

  it('refuses before any request: no source, an approval as art, a bad date, a bulk real run', async () => {
    for (const o of [
      { zitat: 'x' },
      { zitat: 'x', quelle: 'irgendwo' },
      { zitat: 'x', quelle: 'mailbox:1', art: 'abnahme' },
      { zitat: 'x', quelle: 'mailbox:1', datum: '2026-13-01' },
      { zitat: 'x', quelle: 'mailbox:1', bezug: ['level:6'] },
      { bulk: 'k.jsonl' },
    ]) {
      const x = deps({ json: { success: true } });
      expect(await agentBoardEntscheid(x.d, { projekt: 'neon', ...o })).toBe(BOARD_EXIT.refused);
      expect(x.calls).toHaveLength(0);
    }
  });

  it('--bulk --trocken: checks the file against the project list, reports, writes nothing', async () => {
    const x = seq({
      json: {
        success: true,
        data: { gesamt: 1, entscheide: [{ ...ENT, quelle: 'wiki:Next Steps.md:3', externId: 'ex-1' }] },
      },
    });
    const lines = [
      {
        id: 'ex-1',
        zitat: 'Alt',
        quelle: 'Next Steps.md:3',
        quelle_typ: 'wiki',
        art_vorschlag: 'entscheidung',
        belegt: true,
        unklar: false,
      },
      {
        id: 'ex-2',
        zitat: 'Neu',
        quelle: 'abc1234',
        quelle_typ: 'git',
        art_vorschlag: 'vorgabe',
        datum: '2026-11-20',
        belegt: true,
        unklar: false,
      },
      {
        id: 'ex-3',
        zitat: 'Passt',
        quelle: 'x.md:1',
        quelle_typ: 'wiki',
        art_vorschlag: 'abnahme',
        belegt: true,
        unklar: false,
      },
      {
        id: 'ex-4',
        zitat: 'Vielleicht',
        quelle: 'x.md:2',
        quelle_typ: 'wiki',
        art_vorschlag: 'unklar',
        belegt: true,
        unklar: true,
        unklar_grund: 'kein Datum',
      },
    ]
      .map((l) => JSON.stringify(l))
      .join('\n');
    x.d.json = true;
    const code = await agentBoardEntscheid(x.d, {
      projekt: 'neon',
      bulk: 'k.jsonl',
      trocken: true,
      cwd: '/tmp',
      readFile: () => `${lines}\nkaputt\n`,
    });
    expect(code).toBe(BOARD_EXIT.ok);
    expect(x.calls).toHaveLength(1);
    expect(x.calls[0]).toMatchObject({ method: 'GET', path: '/api/board/projekt/neon/entscheide?limit=10000' });
    const r = JSON.parse(x.out[0]);
    expect(r.neu).toEqual([
      { zeile: 2, id: 'ex-2', belegt: true },
      { zeile: 4, id: 'ex-4', belegt: false },
    ]);
    expect(r.schonDa).toEqual([{ zeile: 1, id: 'ex-1' }]);
    expect(r.abgelehnt.map((a: { zeile: number }) => a.zeile)).toEqual([3, 5]);
    expect(r.trocken).toBe(true);
  });
});

describe('agent board punkt / beziehung / --bezug (Stufe 1, Block 6b)', () => {
  const T = '3f2a91c0-1111-4111-8111-000000000009';
  it('neu --bezug: the card, then one relation per bezug from karte:<uuid>', async () => {
    const x = seq(
      { json: { success: true, data: { task: T, neu: true, projekt: 'neon' } } },
      { json: { success: true, data: {} } },
      { json: { success: true, data: {} } },
      { json: { success: true, data: { ...SHOWN, uuid: T } } }
    );
    const code = await agentBoardNeu(x.d, {
      titel: 'Kran',
      abt: 'welt',
      bezug: ['ms:lv-06', 'kommt_vorbei_an=stelle:zone-z3'],
    });
    expect(code).toBe(BOARD_EXIT.ok);
    expect(x.calls[1]).toMatchObject({
      method: 'POST',
      path: '/api/board/projekt/neon/beziehung',
      body: { von: `karte:${T}`, art: 'bezieht_sich_auf', nach: 'punkt:lv-06' },
    });
    expect(x.calls[2]).toMatchObject({ body: { art: 'kommt_vorbei_an', nach: 'punkt:zone-z3' } });
  });

  it('neu --bezug with a bad reference is refused before the card is made', async () => {
    const x = deps({ json: { success: true } });
    expect(await agentBoardNeu(x.d, { titel: 'Kran', abt: 'welt', bezug: ['level:6'] })).not.toBe(BOARD_EXIT.ok);
    expect(x.calls).toHaveLength(0);
  });

  it('punkt: --ort x,y,karte and the body; a bad key is refused locally', async () => {
    const x = deps({
      json: { success: true, data: { punkt: { key: 'zone-z3', name: 'Z3', bereich: null, zustand: null }, neu: true } },
    });
    expect(
      await agentBoardPunkt(x.d, {
        key: 'zone-z3',
        name: ' Z3  Hafen ',
        projekt: 'neon',
        art: 'stelle',
        ort: '-509,454.5,nk_konzept',
      })
    ).toBe(BOARD_EXIT.ok);
    expect(x.calls[0]).toMatchObject({
      path: '/api/board/projekt/neon/punkt',
      body: { key: 'zone-z3', name: 'Z3 Hafen', art: 'stelle', ort: { x: -509, y: 454.5, karte: 'nk_konzept' } },
    });
    const y = deps({ json: { success: true } });
    expect(await agentBoardPunkt(y.d, { key: 'Böse Taste', name: 'x', projekt: 'neon' })).toBe(BOARD_EXIT.refused);
    expect(await agentBoardPunkt(y.d, { key: 'ok', name: 'x', projekt: 'neon', ort: '1,2' })).toBe(BOARD_EXIT.refused);
    expect(y.calls).toHaveLength(0);
  });

  it('punkt --thema --alias --joe-ref: lists go in the body; a lone `-` clears; unsent stays out; warnings are shown', async () => {
    const x = deps({
      json: {
        success: true,
        data: {
          punkt: { key: 'slalom', name: 'Slalom', bereich: 'verkehr', zustand: null, thema: true },
          neu: true,
          warnungen: [
            'kommentar:abc12345: stammt nicht von Joe oder ist noch unbeantwortet, es wird kein Wortlaut gezeigt.',
          ],
        },
      },
    });
    expect(
      await agentBoardPunkt(x.d, {
        key: 'slalom',
        name: 'Slalom',
        projekt: 'neon',
        art: 'unterpunkt',
        thema: true,
        alias: ['Brems-Slalom', 'Bremsen'],
        joeRef: ['kommentar:abc12345'],
      })
    ).toBe(BOARD_EXIT.ok);
    expect(x.calls[0].body).toMatchObject({
      key: 'slalom',
      art: 'unterpunkt',
      thema: true,
      alias: ['Brems-Slalom', 'Bremsen'],
      joe: ['kommentar:abc12345'],
    });
    expect(x.out.join('\n')).toContain('Thema');
    expect(x.out.join('\n')).toContain('stammt nicht von Joe');
    const y = deps({ json: { success: true, data: { punkt: { key: 'slalom', name: 'S' }, neu: false } } });
    await agentBoardPunkt(y.d, { key: 'slalom', name: 'S', projekt: 'neon', alias: ['-'], joeRef: ['-'] });
    expect(y.calls[0].body).toMatchObject({ alias: [], joe: [] });
    await agentBoardPunkt(y.d, { key: 'slalom', name: 'S', projekt: 'neon' });
    expect(y.calls[1].body).not.toHaveProperty('alias');
    expect(y.calls[1].body).not.toHaveProperty('joe');
    expect(y.calls[1].body).not.toHaveProperty('thema');
    const z = deps({ json: { success: true } });
    expect(await agentBoardPunkt(z.d, { key: 'slalom', name: 'S', projekt: 'neon', alias: ['-', 'x'] })).toBe(
      BOARD_EXIT.refused
    );
    expect(z.calls).toHaveLength(0);
  });

  it('beziehung --weg: finds the relation by von/art/nach and deletes it', async () => {
    const x = seq(
      {
        json: {
          success: true,
          data: {
            beziehungen: [
              { id: 'r1', von: 'punkt:lv-06', art: 'liegt_in', nach: 'bereich:level' },
              { id: 'r2', von: 'punkt:lv-06', art: 'haengt_ab_von', nach: 'punkt:auto-1' },
            ],
          },
        },
      },
      { json: { success: true, data: { weg: 'r2' } } }
    );
    const code = await agentBoardBeziehung(x.d, {
      von: 'ms:lv-06',
      art: 'haengt_ab_von',
      nach: 'punkt:auto-1',
      projekt: 'neon',
      weg: true,
    });
    expect(code).toBe(BOARD_EXIT.ok);
    expect(x.calls[0].path).toBe('/api/board/projekt/neon/beziehungen?ref=punkt%3Alv-06');
    expect(x.calls[1]).toMatchObject({ method: 'DELETE', path: '/api/board/projekt/neon/beziehung/r2' });
  });

  it('beziehung: a proposal says so; liste --bezug passes the filter', async () => {
    const x = deps({
      json: {
        success: true,
        data: {
          neu: true,
          beziehung: {
            von: 'punkt:a',
            art: 'liegt_in',
            nach: 'bereich:level',
            herkunft: 'vorschlag',
            bestaetigt: null,
          },
        },
      },
    });
    await agentBoardBeziehung(x.d, { von: 'punkt:a', art: 'liegt_in', nach: 'bereich:level', projekt: 'neon' });
    expect(x.out[0]).toContain('Vorschlag');
    const l = deps({ json: { success: true, data: [] } });
    await agentBoardListe(l.d, { bezug: 'ms:lv-06' });
    expect(l.calls[0].path).toBe('/api/board/aufgaben?bezug=ms%3Alv-06');
  });
});

describe('agent board punkt-kommentar (L1b)', () => {
  const KID = '0a1b2c3d-1111-4111-8111-000000000001';
  /** Answers the project lookup, then the call itself. */
  function routed(reply: unknown) {
    const x = deps({ json: reply });
    const inner = x.d.request;
    x.d.request = async (c, o) => {
      if (o.path === '/api/board')
        return {
          status: 200,
          text: '',
          json: { success: true, data: { standard: 'neon', projekte: [{ key: 'neon' }] } } as never,
        };
      return inner(c, o);
    };
    return x;
  }
  const calls = (x: ReturnType<typeof deps>) => x.calls.filter((c) => c.path !== '/api/board');

  it("the verbs are exactly ls, gesehen, erledigt, hinweis: zurueckgezogen is Joe's undo, not a verb", () => {
    const agent = new Command().exitOverride().command('agent');
    registerBoardCommands(agent, async () => {});
    const pk = agent.commands.find((c) => c.name() === 'board')!.commands.find((c) => c.name() === 'punkt-kommentar')!;
    expect(pk.commands.map((c) => c.name())).toEqual(['ls', 'gesehen', 'erledigt', 'zeichnung', 'hinweis']);
  });

  it('a kid shorter than 8 characters does nothing, with a clear message', async () => {
    const x = routed({ success: true, data: {} });
    expect(await agentBoardPunktKommentar(x.d, { aktion: 'erledigt', kid: '0a1b' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
    expect(x.err.join('\n')).toMatch(/mindestens 8/);
  });

  it('erledigt sends status and the answer sentence to the comment of that level', async () => {
    const x = routed({ success: true, data: { id: KID, status: 'erledigt' } });
    expect(
      await agentBoardPunktKommentar(x.d, {
        aktion: 'erledigt',
        key: 'lv-07',
        kid: KID.slice(0, 8),
        text: 'Tunnel ist heller',
      })
    ).toBe(0);
    expect(calls(x)[0]).toMatchObject({
      method: 'POST',
      path: '/api/board/projekt/neon/kommentar/0a1b2c3d/status',
      body: { status: 'erledigt', text: 'Tunnel ist heller' },
    });
  });

  it('a 403 from the server is a refusal', async () => {
    const x = routed({ success: false, errorCode: 'FORBIDDEN', error: 'only the lead' });
    x.d.request = ((inner) => async (c: never, o: RequestOptions) =>
      o.path.includes('/status')
        ? { status: 403, text: '', json: { success: false, errorCode: 'FORBIDDEN', error: 'only the lead' } as never }
        : inner(c, o))(x.d.request);
    expect(await agentBoardPunktKommentar(x.d, { aktion: 'gesehen', kid: KID })).toBe(BOARD_EXIT.refused);
  });

  // C-2 (W4): without a place option a hint is a hint on the whole point (anchor `punkt`); at most one place.
  it('hinweis takes at most one of --m and --bild; none is the whole point', async () => {
    const x = routed({ success: true, data: {} });
    expect(await agentBoardPunktKommentar(x.d, { aktion: 'hinweis', key: 'lv-07', text: 'x', m: '5', bild: KID })).toBe(
      BOARD_EXIT.refused
    );
    expect(calls(x)).toHaveLength(0);
    expect(
      await agentBoardPunktKommentar(x.d, { aktion: 'hinweis', key: 'lv-07', text: 'Hier Tunnel', m: '255' })
    ).toBe(0);
    expect(calls(x)[0]).toMatchObject({
      path: '/api/board/projekt/neon/meilenstein/lv-07/hinweis',
      body: { text: 'Hier Tunnel', anker: { teil: 'karte', m: 255 } },
    });
  });

  it('ls prints kid, type, place, status and text; --alle asks for all', async () => {
    const k = {
      id: KID,
      typ: 'aenderung',
      status: 'offen',
      text: 'Tunnel heller',
      anker: { teil: 'karte', m: 412 },
      autor: { name: 'Joe' },
    };
    const x = routed({ success: true, data: { kommentare: [k] } });
    expect(await agentBoardPunktKommentar(x.d, { aktion: 'ls', key: 'lv-07', alle: true })).toBe(0);
    expect(calls(x)[0].path).toBe('/api/board/projekt/neon/meilenstein/lv-07/kommentare?alle=1');
    expect(x.out[0]).toBe('0a1b2c3d aenderung Karte m 412 [offen] Joe: Tunnel heller');
  });
});

describe('agent board punkt-kommentar zeichnung (Z3)', () => {
  const KID = '0a1b2c3d-1111-4111-8111-000000000001';
  const PNGB = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('rest')]);
  function mit(mime: string, bytes: Buffer) {
    const x = deps({ json: { success: true, data: { mime, id: KID, data: bytes.toString('base64') } } });
    const inner = x.d.request;
    x.d.request = async (c, o) =>
      o.path === '/api/board'
        ? { status: 200, text: '', json: { success: true, data: { standard: 'neon' } } as never }
        : inner(c, o);
    return x;
  }
  const mitDir = async (f: (dir: string) => Promise<void>) => {
    const dir = mkdtempSync(pfad(tmpdir(), 'zeichnung-'));
    try {
      await f(dir);
    } finally {
      weg(dir, { recursive: true, force: true });
    }
  };

  it('saves the view as zeichnung-<kid8>.<ending of the checked type> and names it as made by the browser', async () => {
    await mitDir(async (dir) => {
      const x = mit('image/png', PNGB);
      expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: KID.slice(0, 8), cwd: dir })).toBe(0);
      expect(lies(pfad(dir, 'zeichnung-0a1b2c3d.png')).equals(PNGB)).toBe(true);
      expect(x.out[0]).toContain('Ansicht (vom Browser erzeugt)');
      expect(x.calls.at(-1)!.path).toBe('/api/board/projekt/neon/kommentar/0a1b2c3d/bild');
    });
  });

  it('--original asks for the original; the ending follows the type, not the name asked for', async () => {
    await mitDir(async (dir) => {
      const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
      const x = mit('image/jpeg', jpg);
      expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: KID, ziel: 'so.png', original: true, cwd: dir })).toBe(
        0
      );
      expect(da(pfad(dir, 'so.jpg'))).toBe(true);
      expect(da(pfad(dir, 'so.png'))).toBe(false);
      expect(x.calls.at(-1)!.query).toEqual({ original: 1 });
    });
  });

  it('refuses a type that does not match the bytes, and a type that is none of PNG, JPEG, WEBP', async () => {
    await mitDir(async (dir) => {
      expect(
        await agentBoardPunktKommentarZeichnung(mit('image/png', Buffer.from('nope')).d, { kid: KID, cwd: dir })
      ).toBe(BOARD_EXIT.refused);
      expect(
        await agentBoardPunktKommentarZeichnung(mit('image/svg+xml', Buffer.from('<svg/>')).d, { kid: KID, cwd: dir })
      ).toBe(BOARD_EXIT.refused);
      expect(da(pfad(dir, 'zeichnung-0a1b2c3d.png'))).toBe(false);
    });
  });

  it('an existing file stays (wx) unless --force; --force replaces it', async () => {
    await mitDir(async (dir) => {
      schreibe(pfad(dir, 'zeichnung-0a1b2c3d.png'), 'alt');
      const x = mit('image/png', PNGB);
      expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: KID, cwd: dir })).toBe(BOARD_EXIT.refused);
      expect(lies(pfad(dir, 'zeichnung-0a1b2c3d.png'), 'utf8')).toBe('alt');
      expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: KID, cwd: dir, force: true })).toBe(0);
      expect(lies(pfad(dir, 'zeichnung-0a1b2c3d.png')).equals(PNGB)).toBe(true);
    });
  });

  it('--force never writes through a symbolic link', async () => {
    await mitDir(async (dir) => {
      const ziel = pfad(dir, 'wichtig.txt');
      schreibe(ziel, 'bleibt');
      symlinkSync(ziel, pfad(dir, 'zeichnung-0a1b2c3d.png'));
      const x = mit('image/png', PNGB);
      expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: KID, cwd: dir, force: true })).toBe(
        BOARD_EXIT.refused
      );
      expect(lies(ziel, 'utf8')).toBe('bleibt');
      // without --force the link counts as existing, too
      expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: KID, cwd: dir })).toBe(BOARD_EXIT.refused);
      expect(lies(ziel, 'utf8')).toBe('bleibt');
    });
  });

  it('a kid shorter than 8 characters writes nothing', async () => {
    const x = mit('image/png', PNGB);
    expect(await agentBoardPunktKommentarZeichnung(x.d, { kid: '0a1b' })).toBe(BOARD_EXIT.refused);
    expect(x.calls).toHaveLength(0);
  });
});
