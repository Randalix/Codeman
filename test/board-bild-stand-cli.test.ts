/**
 * @fileoverview The state of EACH picture in `board entscheidung` and `board abnahme` (Stand-Sperren S2a, Plan Bau 2/3, Nachtrag 1-4):
 * the sidecar read per picture (with its `bild_sha256` against the file), `--stand <datei>=<sha>` / `--ohne-stand-fuer <datei>=<Grund>` with
 * the K11 split of the `=`, the global `--sha` / `--ohne-stand` for the rest, every contradiction and every missing state is rc 2 with
 * NOTHING uploaded (the request stub stays empty), K1 (the agent's git runs only for a picture without a sidecar), a video, the request's
 * own `commit` from one shared sidecar state and none for several, a decision without a picture is unchanged. All with a fake transport,
 * a fake git and fake files: no real file, no real git.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentBoardAbnahme, agentBoardEntscheidung } from '../src/cli-agent-board.js';
import { trenneDateiWert } from '../src/board/board-bild-stand.js';
import type { SidecarIo, SidecarLesen } from '../src/board/board-bild-stand.js';
import type { GitRunner } from '../src/board-git.js';
import { MAX_COMMIT_REPO, MAX_COMMIT_TEXT } from '../src/board/board-store.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const SHA2 = 'fedcba9876543210fedcba9876543210fedcba98';
const NOW = new Date('2026-12-04T21:00:00.000Z');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const inhalt = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const H64 = (c: string) => c.repeat(64);

function sc(datei: string, over: Record<string, unknown> = {}) {
  return {
    sha: SHA,
    head_sha: SHA,
    branch: 'feat/x',
    repo: 'neon',
    dirty: false,
    gesichert: true,
    bild_sha256: hash(inhalt(datei)),
    profil: '-',
    schalterwerte_sha256: H64('d'),
    werkzeug: 'capture.sh',
    repro_cmd: './c.sh',
    zeit: '2026-12-04T21:40:00+01:00',
    geraet: 'Huff',
    ...over,
  };
}
/** Sidecars by picture name: a value is the parsed JSON, or a `SidecarLesen` for the odd cases. */
function io(map: Record<string, unknown>): SidecarIo {
  return {
    lies(pfad: string): SidecarLesen {
      const name = (pfad.split('/').pop() ?? '').replace(/\.stand\.json$/, '');
      if (!(name in map)) return { art: 'keins' };
      const v = map[name] as { art?: string };
      if (
        v &&
        typeof v === 'object' &&
        typeof v.art === 'string' &&
        ['symlink', 'keine-datei', 'zu-gross', 'fehler'].includes(v.art)
      )
        return v as SidecarLesen;
      return { art: 'ok', text: typeof v === 'string' ? v : JSON.stringify(v) };
    },
  };
}
function fakeGit(verify = 0) {
  const calls: string[][] = [];
  const run: GitRunner = async (args) => {
    calls.push(args);
    const [a, b] = args;
    if (a === 'check-ref-format') return { code: 0, stdout: '' };
    if (a === 'rev-parse' && b === '--show-toplevel') return { code: 0, stdout: '/work/neon\n' };
    if (a === 'rev-parse' && b === '--verify') {
      const ref = args[args.length - 1].replace('^{commit}', '');
      if (ref === SHA.slice(0, 7) || ref === SHA)
        return verify ? { code: 1, stdout: '' } : { code: 0, stdout: `${SHA}\n` };
      if (ref === SHA2.slice(0, 7) || ref === SHA2) return { code: 0, stdout: `${SHA2}\n` };
      return ref === 'origin/dev' ? { code: 0, stdout: 'x\n' } : { code: 1, stdout: '' };
    }
    if (a === 'rev-parse' && b === '--abbrev-ref') return { code: 0, stdout: 'feat/x\n' };
    if (a === 'merge-base') return { code: 0, stdout: '' };
    return { code: 1, stdout: '' };
  };
  return { run, calls };
}
let n = 0;
function stub(kopieStatus = 200) {
  const calls: RequestOptions[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const d: AgentDeps = {
    ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
    json: false,
    now: () => 0,
    io: { out: (l) => out.push(l), err: (l) => err.push(l) },
    request: async (_c, o) => {
      calls.push(o);
      if (o.path.endsWith('/kopie') && o.method === 'POST')
        return {
          status: kopieStatus,
          text: '',
          json: {
            success: true,
            data: {
              kopie: { id: `c0c0c0c0-1111-4222-8333-${String(++n).padStart(12, '0')}`, mime: 'image/png', size: 8 },
            },
          } as never,
        };
      if ((o.body as { vorschau?: boolean } | undefined)?.vorschau)
        return {
          status: 200,
          text: '',
          json: { success: true, data: { ok: true, fehler: [], anzeige: 'x' } } as never,
        };
      return {
        status: 200,
        text: '',
        json: { success: true, data: { id: 'e1', task: '3f2a91c0-1111-4111-8111-000000000001' } } as never,
      };
    },
  };
  return { d, calls, out, err };
}
const body = (x: ReturnType<typeof stub>, ende: string) =>
  x.calls.find((c) => c.path.endsWith(ende))!.body as Record<string, any>;
// N5: nothing is uploaded or sent. The ONLY call that may be there is the read-only question of the switch: exactly one GET /api/board/stand-pflicht.
const nichtsGesendet = (x: ReturnType<typeof stub>) => {
  const k = x.calls.map((c) => `${c.method} ${c.path}`);
  expect(k.length ? k : ['GET /api/board/stand-pflicht']).toEqual(['GET /api/board/stand-pflicht']);
};

const dateien = (...namen: string[]) => ({
  cwd: '/w',
  dateien: namen.map((x) => `/w/${x}`),
  fileExists: () => true,
  fileSize: () => 8,
  readFile: (p: string) => inhalt(p.split('/').pop()!),
});
const ent = (extra: Record<string, unknown>) => ({
  // N6 (from the first picture on, BK F1): every picture must belong to an option (or to none): the tests give a default mapping a=first, b=second.
  optionBild:
    ((extra.dateien as string[] | undefined) ?? []).length >= 1
      ? (extra.dateien as string[]).map((d, i) => `${'ab'[i] ?? 'a'}=${d.split('/').pop()}`)
      : undefined,
  task: '3f2a',
  frage: 'Welche Farbe?',
  optionen: ['a=Blau', 'b=Rot'],
  now: () => NOW,
  ...extra,
});
const abn = (extra: Record<string, unknown>) => ({
  task: '3f2a',
  aenderung: 'Kegel ohne Ringe',
  frage: 'Sind die Ringe weg?',
  now: () => NOW,
  ...extra,
});
const pruef = (...namen: string[]) => [`Passt es?|${namen.join(',')}`];

describe('K11: <datei>=<wert> is split at the shortest prefix that is a file of this call', () => {
  const d = ['/w/foto.png', '/w/a=b.png', '/w/a'];
  it('a reason with a "=" stays whole: foto.png=Referenz a=b', () => {
    expect(trenneDateiWert('foto.png=Referenz a=b', d, '/w', '--ohne-stand-fuer')).toEqual({
      datei: '/w/foto.png',
      wert: 'Referenz a=b',
    });
  });
  it('a file name with a "=": the right file, or ambiguous when a shorter prefix is another file of the call', () => {
    expect(trenneDateiWert('a=b.png=abc1234', ['/w/a=b.png'], '/w', '--stand')).toEqual({
      datei: '/w/a=b.png',
      wert: 'abc1234',
    });
    expect(trenneDateiWert('a=b.png=abc1234', d, '/w', '--stand')).toMatchObject({
      error: expect.stringContaining('mehrdeutig'),
    });
  });
  it('no prefix that fits, an empty value, a file of another call: refused', () => {
    expect(trenneDateiWert('x.png=abc1234', d, '/w', '--stand')).toMatchObject({
      error: expect.stringContaining("keine Datei dieses Aufrufs vor einem '='"),
    });
    expect(trenneDateiWert('foto.png=', d, '/w', '--stand')).toMatchObject({ error: expect.stringContaining('Wert') });
    expect(trenneDateiWert('foto.png', d, '/w', '--stand')).toMatchObject({ error: expect.any(String) });
  });
});

describe('board entscheidung: a state for EVERY picture', () => {
  it('a picture with a valid sidecar: its state goes with the ref, extra unchanged; the git of the agent is not asked (K1)', async () => {
    const x = stub();
    const g = fakeGit();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({
          ...dateien('a.png'),
          sidecar: io({ 'a.png': { ...sc('a.png'), dev_boot: 'z1\nz2', unbekannt: 3 } }),
          git: g.run,
        })
      )
    ).toBe(0);
    const ref = body(x, '/entscheidung').refs[0];
    expect(ref.stand).toMatchObject({
      sha: SHA,
      branch: 'feat/x',
      repo: 'neon',
      dirty: false,
      quelle: 'sidecar',
      devRef: null,
      inDev: null,
      bild_sha256: hash(inhalt('a.png')),
    });
    expect(ref.stand.extra).toMatchObject({ dev_boot: 'z1\nz2', unbekannt: 3, profil: '-', gesichert: true });
    expect(g.calls).toHaveLength(0);
  });
  it('two pictures, two states (the garage case): each keeps its own', async () => {
    const x = stub();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({
          ...dateien('a.png', 'b.png'),
          sidecar: io({ 'a.png': sc('a.png'), 'b.png': sc('b.png', { sha: SHA2, head_sha: SHA2 }) }),
        })
      )
    ).toBe(0);
    const refs = body(x, '/entscheidung').refs;
    expect(refs.map((r: any) => r.stand.sha)).toEqual([SHA, SHA2]);
  });
  it('--sha equal to the sidecar (also a short one): ok, the sidecar\'s data are stored, git is not asked; another sha: rc 2 "Widerspruch"', async () => {
    const x = stub();
    const g = fakeGit();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({ ...dateien('a.png'), sha: SHA.slice(0, 7), sidecar: io({ 'a.png': sc('a.png') }), git: g.run })
      )
    ).toBe(0);
    expect(body(x, '/entscheidung').refs[0].stand.quelle).toBe('sidecar');
    expect(g.calls).toHaveLength(0);
    const y = stub();
    expect(
      await agentBoardEntscheidung(
        y.d,
        ent({ ...dateien('a.png'), sha: SHA2.slice(0, 7), sidecar: io({ 'a.png': sc('a.png') }) })
      )
    ).toBe(2);
    expect(y.err.join('\n')).toMatch(/Widerspruch: --sha .* Sidecar von a\.png/);
    nichtsGesendet(y);
  });
  it("a picture without a sidecar: --sha is checked with the agent's git, quelle git, dirty null, no head_sha, no bild_sha256", async () => {
    const x = stub();
    const g = fakeGit();
    expect(await agentBoardEntscheidung(x.d, ent({ ...dateien('a.png'), sha: SHA.slice(0, 7), git: g.run }))).toBe(0);
    const s = body(x, '/entscheidung').refs[0].stand;
    expect(s).toMatchObject({ sha: SHA, quelle: 'git', dirty: null, branch: 'feat/x' });
    expect(s.head_sha).toBeUndefined();
    expect(s.bild_sha256).toBeUndefined();
    expect(g.calls.length).toBeGreaterThan(0);
  });
  it('an unknown commit is rc 4 and nothing is uploaded', async () => {
    const x = stub();
    expect(
      await agentBoardEntscheidung(x.d, ent({ ...dateien('a.png'), sha: SHA.slice(0, 7), git: fakeGit(1).run }))
    ).toBe(4);
    nichtsGesendet(x);
  });
  it('--stand <datei>=<sha> per picture without a sidecar: two pictures, two states', async () => {
    const x = stub();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({
          ...dateien('a.png', 'b.png'),
          stand: [`a.png=${SHA.slice(0, 7)}`, `b.png=${SHA2.slice(0, 7)}`],
          git: fakeGit().run,
        })
      )
    ).toBe(0);
    expect(body(x, '/entscheidung').refs.map((r: any) => r.stand.sha)).toEqual([SHA, SHA2]);
  });
  it('--ohne-stand-fuer: a render with a sidecar and a reference photo without code: both stored', async () => {
    const x = stub();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({
          ...dateien('render.png', 'foto.png'),
          ohneStandFuer: ['foto.png=Referenz a=b'],
          sidecar: io({ 'render.png': sc('render.png') }),
        })
      )
    ).toBe(0);
    const refs = body(x, '/entscheidung').refs;
    expect(refs[0].stand.sha).toBe(SHA);
    expect(refs[1].ohneStand).toEqual({ grund: 'Referenz a=b' });
    expect(refs[1].stand).toBeUndefined();
  });
  it('--ohne-stand: every picture without a sidecar gets that reason', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, ent({ ...dateien('a.png', 'b.png'), ohneStand: 'Konzeptbilder' }))).toBe(
      0
    );
    expect(body(x, '/entscheidung').refs.map((r: any) => r.ohneStand)).toEqual([
      { grund: 'Konzeptbilder' },
      { grund: 'Konzeptbilder' },
    ]);
  });
  it('a decision without a picture needs no state (unchanged); --stand without a file is refused', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, ent({ cwd: '/w' }))).toBe(0);
    expect(body(x, '/entscheidung').refs).toEqual([]);
    const y = stub();
    expect(await agentBoardEntscheidung(y.d, ent({ cwd: '/w', stand: [`a.png=${SHA.slice(0, 7)}`] }))).toBe(2);
    nichtsGesendet(y);
  });
  it('the pictures of a --teil need a state too', async () => {
    const x = stub();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({
          cwd: '/w',
          fileExists: () => true,
          fileSize: () => 8,
          readFile: (p: string) => inhalt(p),
          teile: ['L6|ok|t.png|Kurve'],
        })
      )
    ).toBe(2);
    nichtsGesendet(x);
    const y = stub();
    expect(
      await agentBoardEntscheidung(
        y.d,
        ent({
          cwd: '/w',
          fileExists: () => true,
          fileSize: () => 8,
          readFile: (p: string) => inhalt(p),
          teile: ['L6|ok|t.png|Kurve'],
          optionBild: ['-=t.png'], // Zuordnung ab dem ersten Bild (BK F1): the input only
          ohneStand: 'Plan',
        })
      )
    ).toBe(0);
    expect(body(y, '/entscheidung').refs[0].ohneStand).toEqual({ grund: 'Plan' });
  });
});

describe('rc 2 before anything is uploaded (the request stub stays empty)', () => {
  const faelle: [string, Record<string, unknown>, RegExp][] = [
    ['a picture without a sidecar, --sha or --ohne-stand', { ...dateien('a.png') }, /a\.png: kein Stand/],
    [
      '--ohne-stand next to a sidecar picture',
      { ...dateien('a.png'), ohneStand: 'x', sidecar: io({ 'a.png': sc('a.png') }) },
      /kann nicht .ohne Code/,
    ],
    [
      '--ohne-stand-fuer for a sidecar picture',
      { ...dateien('a.png'), ohneStandFuer: ['a.png=Foto'], sidecar: io({ 'a.png': sc('a.png') }) },
      /kann nicht .ohne Code/,
    ],
    [
      '--sha and --ohne-stand together',
      { ...dateien('a.png'), sha: SHA, ohneStand: 'x' },
      /schließen sich aus|excludes/,
    ],
    [
      'two own statements for one picture',
      { ...dateien('a.png'), stand: [`a.png=${SHA.slice(0, 7)}`], ohneStandFuer: ['a.png=Foto'] },
      /zwei eigene Angaben/,
    ],
    [
      '--stand naming another commit than the sidecar',
      { ...dateien('a.png'), stand: [`a.png=${SHA2.slice(0, 7)}`], sidecar: io({ 'a.png': sc('a.png') }) },
      /Widerspruch/,
    ],
    ['--stand with a bad sha', { ...dateien('a.png'), stand: ['a.png=xyz'] }, /7 bis 40 Hex/],
    ['--ohne-stand-fuer with an empty reason', { ...dateien('a.png'), ohneStandFuer: ['a.png='] }, /Wert/],
    [
      '--ohne-stand-fuer for a file that is not in the call',
      { ...dateien('a.png'), ohneStandFuer: ['b.png=Foto'] },
      /keine Datei dieses Aufrufs/,
    ],
    ['a bad --sha', { ...dateien('a.png'), sha: 'xyz' }, /hex/i],
    [
      'a sidecar with dirty and no patch',
      { ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { dirty: true }) }) },
      /patch_sha256/,
    ],
    [
      'a sidecar with gesichert false',
      { ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { gesichert: false }) }) },
      /nicht gesichert \(Push fehlgeschlagen\)/,
    ],
    ['a broken sidecar (no JSON)', { ...dateien('a.png'), sidecar: io({ 'a.png': '{kaputt' }) }, /kein gültiges JSON/],
    [
      'a sidecar over 16 KiB',
      { ...dateien('a.png'), sidecar: io({ 'a.png': { art: 'zu-gross', size: 20000 } }) },
      /zu groß/,
    ],
    ['a sidecar that is a symlink', { ...dateien('a.png'), sidecar: io({ 'a.png': { art: 'symlink' } }) }, /Symlink/],
    [
      'an unreadable sidecar',
      { ...dateien('a.png'), sidecar: io({ 'a.png': { art: 'fehler', grund: 'EACCES' } }) },
      /nicht lesbar/,
    ],
    [
      'an object in extra',
      { ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { schalter: { a: 1 } }) }) },
      /schalter/,
    ],
    [
      'bild_sha256 that does not match the file (swapped picture)',
      { ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { bild_sha256: H64('0') }) }) },
      /passt nicht zu seinem Sidecar/,
    ],
    [
      'a sidecar with `ref` and no `branch`',
      {
        ...dateien('a.png'),
        sidecar: io({
          'a.png': (() => {
            const s: any = sc('a.png');
            delete s.branch;
            s.ref = 'main';
            return s;
          })(),
        }),
      },
      /branch/,
    ],
    [
      'ESC in dev_boot',
      { ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { dev_boot: 'x\u001b[0m' }) }) },
      /dev_boot/,
    ],
    [
      'one of two pictures without a state',
      { ...dateien('a.png', 'b.png'), sidecar: io({ 'a.png': sc('a.png') }) },
      /b\.png: kein Stand/,
    ],
  ];
  for (const verb of ['entscheidung', 'abnahme'] as const)
    it.each(faelle)(`${verb}: %s`, async (_n, opts, re) => {
      const x = stub();
      const rc =
        verb === 'entscheidung'
          ? await agentBoardEntscheidung(x.d, ent(opts))
          : await agentBoardAbnahme(
              x.d,
              abn({ ...opts, pruef: pruef(...(opts.dateien as string[]).map((p) => p.split('/').pop()!)) })
            );
      expect(rc).toBe(2);
      expect(x.err.join('\n')).toMatch(re);
      nichtsGesendet(x);
    });
});

describe('a video has its sidecar too', () => {
  it('x.mp4.stand.json is read for x.mp4, bild_sha256 over the video file', async () => {
    const x = stub();
    const mp4 = Buffer.concat([Buffer.from('0000001866747970', 'hex'), Buffer.from('video')]);
    const o = ent({
      cwd: '/w',
      dateien: ['/w/x.mp4'],
      fileExists: () => true,
      fileSize: () => 8,
      readFile: () => mp4,
      sidecar: io({ 'x.mp4': sc('x.mp4', { bild_sha256: hash(mp4) }) }),
    });
    expect(await agentBoardEntscheidung(x.d, o)).toBe(0);
    expect(body(x, '/entscheidung').refs[0].stand.bild_sha256).toBe(hash(mp4));
    const y = stub();
    expect(await agentBoardEntscheidung(y.d, ent({ ...o, readFile: () => Buffer.from('anderes video') }))).toBe(2);
    expect(y.err.join('\n')).toContain('passt nicht zu seinem Sidecar');
  });
});

describe('board abnahme', () => {
  it('only sidecars with ONE state: no --sha needed, the request gets a `commit` from the sidecar (devRef/inDev null, time of the run), each picture its state', async () => {
    const x = stub();
    const o = abn({
      ...dateien('a.png', 'b.png'),
      pruef: pruef('a.png', 'b.png'),
      sidecar: io({ 'a.png': sc('a.png'), 'b.png': sc('b.png') }),
    });
    expect(await agentBoardAbnahme(x.d, o)).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.commit).toEqual({
      sha: SHA,
      branch: 'feat/x',
      repo: 'neon',
      devRef: null,
      inDev: null,
      geprueftAm: NOW.toISOString(),
    });
    expect(b.ohneStand).toBeUndefined();
    expect(b.refs.map((r: any) => r.stand.quelle)).toEqual(['sidecar', 'sidecar']);
  });
  it('two states: NO commit on the request, the states stand on the pictures', async () => {
    const x = stub();
    const o = abn({
      ...dateien('a.png', 'b.png'),
      pruef: pruef('a.png', 'b.png'),
      sidecar: io({ 'a.png': sc('a.png'), 'b.png': sc('b.png', { sha: SHA2, head_sha: SHA2 }) }),
    });
    expect(await agentBoardAbnahme(x.d, o)).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.commit).toBeUndefined();
    expect(b.ohneStand).toBeUndefined();
    expect(b.refs.map((r: any) => r.stand.sha)).toEqual([SHA, SHA2]);
  });
  it('a render with a sidecar and a reference photo without code (--ohne-stand-fuer): no commit, both stored', async () => {
    const x = stub();
    const o = abn({
      ...dateien('render.png', 'foto.png'),
      pruef: pruef('render.png', 'foto.png'),
      ohneStandFuer: ['foto.png=Referenz'],
      sidecar: io({ 'render.png': sc('render.png') }),
    });
    expect(await agentBoardAbnahme(x.d, o)).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.commit).toBeUndefined();
    expect(b.refs[1].ohneStand).toEqual({ grund: 'Referenz' });
  });
  it("the old way is unchanged: --sha only, pictures without a sidecar: the request's `commit` from the agent's git, the refs carry no state of their own", async () => {
    const x = stub();
    expect(
      await agentBoardAbnahme(
        x.d,
        abn({ ...dateien('a.png'), pruef: pruef('a.png'), sha: SHA.slice(0, 7), git: fakeGit().run })
      )
    ).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.commit).toMatchObject({ sha: SHA, repo: 'neon', inDev: true });
    // Fix S2a-1, W1: the picture carries its own state too (the agent's git data, quelle git, dirty null); the request keeps its commit.
    expect(b.refs[0].stand).toMatchObject({ sha: SHA, repo: 'neon', quelle: 'git', dirty: null });
    expect(b.refs[0].ohneStand).toBeUndefined();
  });
  it('--sha with a sidecar picture and a plain picture: git runs for the plain one only; the request keeps the commit git gave', async () => {
    const x = stub();
    const g = fakeGit();
    const o = abn({
      ...dateien('a.png', 'b.png'),
      pruef: pruef('a.png', 'b.png'),
      sha: SHA.slice(0, 7),
      git: g.run,
      sidecar: io({ 'a.png': sc('a.png') }),
    });
    expect(await agentBoardAbnahme(x.d, o)).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.commit.inDev).toBe(true);
    expect(b.refs[0].stand.quelle).toBe('sidecar');
    expect(b.refs[1].stand).toMatchObject({ quelle: 'git', dirty: null }); // W1
  });
  it("--vorschau carries the pictures' own states, uploads nothing", async () => {
    const x = stub();
    expect(
      await agentBoardAbnahme(
        x.d,
        abn({ ...dateien('a.png'), pruef: pruef('a.png'), vorschau: true, sidecar: io({ 'a.png': sc('a.png') }) })
      )
    ).toBe(0);
    expect(x.calls.some((c) => c.path.endsWith('/kopie'))).toBe(false);
    expect(body(x, '/anfrage').refs[0].stand.sha).toBe(SHA);
  });
  it('the hint of the Abnahme still names both ways and the picture', async () => {
    const x = stub();
    expect(await agentBoardAbnahme(x.d, abn({ ...dateien('a.png'), pruef: pruef('a.png') }))).toBe(2);
    const t = x.err.join('\n');
    for (const w of [
      '--sha <stand>',
      '--ohne-stand "<Grund>"',
      'git rev-parse --short HEAD',
      'a.png.stand.json',
      '--stand a.png=<sha>',
    ])
      expect(t).toContain(w);
  });
});

describe('N5: the CLI asks the switch `stand_pflicht` (exactly one GET, only when a picture has no state)', () => {
  /** A transport that answers the question of the switch like the server (`antwort`), or fails it. */
  function mitSchalter(antwort: 'an' | 'aus' | 'fehler' | 'komisch') {
    const x = stub();
    const basis = x.d.request;
    x.d.request = async (c, o) => {
      if (o.path === '/api/board/stand-pflicht') {
        x.calls.push(o);
        if (antwort === 'fehler') throw new Error('boom');
        if (antwort === 'komisch')
          return { status: 200, text: '', json: { success: true, data: { an: 'nein' } } as never };
        return { status: 200, text: '', json: { success: true, data: { an: antwort === 'an' } } as never };
      }
      return basis(c, o);
    };
    return x;
  }
  const alle = (x: ReturnType<typeof stub>) => x.calls.map((c) => `${c.method} ${c.path}`);
  for (const verb of ['entscheidung', 'abnahme'] as const) {
    const lauf = (x: ReturnType<typeof stub>) =>
      verb === 'entscheidung'
        ? agentBoardEntscheidung(x.d, ent({ ...dateien('a.png') }))
        : agentBoardAbnahme(x.d, abn({ ...dateien('a.png'), pruef: pruef('a.png') }));
    it(`${verb}: an:false: the request goes out WITHOUT a state, with the warning on stderr; the question was asked once`, async () => {
      const x = mitSchalter('aus');
      expect(await lauf(x)).toBe(0);
      expect(alle(x).filter((k) => k === 'GET /api/board/stand-pflicht')).toHaveLength(1);
      const post = body(x, verb === 'entscheidung' ? '/entscheidung' : '/anfrage');
      expect(post.refs[0].stand).toBeUndefined();
      expect(post.refs[0].ohneStand).toBeUndefined();
      expect(x.err.join('\n')).toContain('Stand-Pflicht ist aus (board.json)');
    });
    for (const w of ['an', 'fehler', 'komisch'] as const)
      it(`${verb}: ${w === 'an' ? 'an:true' : w === 'fehler' ? 'the question fails (then it is ON)' : 'a strange answer (then it is ON)'}: rc 2, nothing uploaded, nothing sent, exactly one call`, async () => {
        const x = mitSchalter(w);
        expect(await lauf(x)).toBe(2);
        expect(alle(x)).toEqual(['GET /api/board/stand-pflicht']);
        expect(x.err.join('\n')).not.toContain('Stand-Pflicht ist aus');
      });
    it(`${verb}: a picture WITH a state does not ask at all`, async () => {
      const x = mitSchalter('aus');
      const o =
        verb === 'entscheidung'
          ? ent({ ...dateien('a.png'), ohneStand: 'Plan' })
          : abn({ ...dateien('a.png'), pruef: pruef('a.png'), ohneStand: 'Plan' });
      expect(await (verb === 'entscheidung' ? agentBoardEntscheidung(x.d, o) : agentBoardAbnahme(x.d, o))).toBe(0);
      expect(alle(x).some((k) => k.includes('stand-pflicht'))).toBe(false);
    });
  }
  it('with the switch off a sidecar error stays rc 2 (a state that is SENT is still checked)', async () => {
    const x = mitSchalter('aus');
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({ ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { gesichert: false }) }) })
      )
    ).toBe(2);
    expect(x.err.join('\n')).toContain('nicht gesichert');
    expect(alle(x).filter((k) => k.startsWith('POST'))).toEqual([]);
  });
});

describe('Fix S2a-1: W1 (each Abnahme picture carries its state), W2 (branch up to 1000, no commit when long), K29, K30', () => {
  it('W1: only --sha: every picture has `stand` (quelle git, dirty null), the request keeps its commit', async () => {
    const x = stub();
    expect(
      await agentBoardAbnahme(
        x.d,
        abn({ ...dateien('a.png', 'b.png'), pruef: pruef('a.png', 'b.png'), sha: SHA.slice(0, 7), git: fakeGit().run })
      )
    ).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.commit).toMatchObject({ sha: SHA, inDev: true });
    for (const r of b.refs)
      expect(r.stand).toMatchObject({ sha: SHA, branch: 'feat/x', repo: 'neon', quelle: 'git', dirty: null });
    expect(b.refs[0].stand.head_sha).toBeUndefined();
    expect(b.refs[0].stand.bild_sha256).toBeUndefined();
  });
  it('W1: only --ohne-stand: every picture has `ohneStand { grund }`, the request keeps its ohneStand', async () => {
    const x = stub();
    expect(
      await agentBoardAbnahme(
        x.d,
        abn({ ...dateien('a.png', 'b.png'), pruef: pruef('a.png', 'b.png'), ohneStand: 'Konzept' })
      )
    ).toBe(0);
    const b = body(x, '/anfrage');
    expect(b.ohneStand).toEqual({ grund: 'Konzept' });
    expect(b.refs.map((r: any) => r.ohneStand)).toEqual([{ grund: 'Konzept' }, { grund: 'Konzept' }]);
    expect(b.refs.every((r: any) => r.stand === undefined)).toBe(true);
  });
  it("W1: the preview carries the pictures' states too", async () => {
    const x = stub();
    expect(
      await agentBoardAbnahme(
        x.d,
        abn({ ...dateien('a.png'), pruef: pruef('a.png'), ohneStand: 'Konzept', vorschau: true })
      )
    ).toBe(0);
    expect(body(x, '/anfrage').refs[0].ohneStand).toEqual({ grund: 'Konzept' });
  });

  const lang = (n: number) => 'b'.repeat(n);
  it('W2: ONE sidecar state with branch <= MAX_COMMIT_TEXT (120) and repo <= MAX_COMMIT_REPO (80): the request gets the commit (N1 §3); a longer branch (500) or repo: NO commit, the full state stands on the picture', async () => {
    const kurz = stub();
    expect(
      await agentBoardAbnahme(
        kurz.d,
        abn({
          ...dateien('a.png'),
          pruef: pruef('a.png'),
          sidecar: io({ 'a.png': sc('a.png', { branch: lang(MAX_COMMIT_TEXT), repo: 'r'.repeat(MAX_COMMIT_REPO) }) }),
        })
      )
    ).toBe(0);
    expect(body(kurz, '/anfrage').commit).toMatchObject({
      branch: lang(MAX_COMMIT_TEXT),
      repo: 'r'.repeat(MAX_COMMIT_REPO),
    });
    for (const over of [
      { branch: lang(500) },
      { branch: lang(MAX_COMMIT_TEXT + 1) },
      { repo: 'r'.repeat(MAX_COMMIT_REPO + 1) },
    ]) {
      const x = stub();
      expect(
        await agentBoardAbnahme(
          x.d,
          abn({ ...dateien('a.png'), pruef: pruef('a.png'), sidecar: io({ 'a.png': sc('a.png', over) }) })
        ),
        JSON.stringify(Object.keys(over))
      ).toBe(0);
      const b = body(x, '/anfrage');
      expect(b.commit).toBeUndefined();
      expect(b.refs[0].stand).toMatchObject({ sha: SHA, ...over });
    }
  });
  it('W2: 1000 characters are taken (in a decision), 1001 is rc 2; the --sha way is untouched (its branch comes from git, limit 120)', async () => {
    const x = stub();
    expect(
      await agentBoardEntscheidung(
        x.d,
        ent({ ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { branch: lang(1000) }) }) })
      )
    ).toBe(0);
    expect(body(x, '/entscheidung').refs[0].stand.branch).toHaveLength(1000);
    const y = stub();
    expect(
      await agentBoardEntscheidung(
        y.d,
        ent({ ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', { branch: lang(1001) }) }) })
      )
    ).toBe(2);
    expect(y.err.join('\n')).toContain('branch');
  });
  it('K30: a space at the edge of branch or repo is rc 2 with the field name, nothing uploaded', async () => {
    for (const over of [{ branch: ' feat/x' }, { repo: 'neon ' }]) {
      const x = stub();
      expect(
        await agentBoardEntscheidung(x.d, ent({ ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png', over) }) }))
      ).toBe(2);
      expect(x.err.join('\n')).toContain(Object.keys(over)[0]);
      nichtsGesendet(x);
    }
  });
  it('K29: a picture whose copy could not be stored is named with the reason and "sein Stand ist damit nicht gespeichert" (decision and request); no state is sent for it', async () => {
    const gross = { fileSize: (p: string) => (p.endsWith('gross.png') ? 20 * 1024 * 1024 : 8) };
    const e = stub();
    expect(
      await agentBoardEntscheidung(
        e.d,
        ent({
          ...dateien('klein.png', 'gross.png'),
          ...gross,
          ohneStand: 'Konzept',
          optionBild: ['a=klein.png', 'b=gross.png'],
        })
      )
    ).toBe(0);
    expect(e.err.join('\n')).toMatch(
      /gross\.png: nicht im Board gespeichert \(größer als 10 MB\), sein Stand ist damit nicht gespeichert/
    );
    expect(e.err.join('\n')).not.toContain('klein.png: nicht im Board');
    const a = stub();
    expect(
      await agentBoardAbnahme(
        a.d,
        abn({
          ...dateien('klein.png', 'gross.png'),
          ...gross,
          pruef: pruef('klein.png', 'gross.png'),
          sha: SHA.slice(0, 7),
          git: fakeGit().run,
        })
      )
    ).toBe(0);
    expect(a.err.join('\n')).toMatch(
      /gross\.png: nicht im Board gespeichert \(größer als 10 MB\), sein Stand ist damit nicht gespeichert/
    );
    const refs = body(a, '/anfrage').refs;
    expect(refs[0].stand).toBeDefined();
    expect(refs[1].kopie).toBeUndefined();
    expect(refs[1].stand).toBeUndefined();
  });
});
