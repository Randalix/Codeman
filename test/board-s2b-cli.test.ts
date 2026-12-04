/**
 * @fileoverview Stand-Sperren S2b, the CLI: `board meilenstein-info --datei/--teil` gives EVERY picture its state like an approval (sidecar, `--stand`,
 * `--ohne-stand-fuer`, global `--sha` / `--ohne-stand`; a sidecar error is rc 2, nothing uploaded; the switch `stand_pflicht` off lifts only the requirement)
 * and `board look <punkt> kandidat --bild <id> [--bild <id> …]` takes 1 to MAX_KANDIDAT_BILDER pictures, each with its own state from `--sha`, `--stand
 * <bild-id>=<sha>`, `--ohne-stand`, `--ohne-stand-fuer <bild-id>=<Grund>` (the server has the last word: a picture with a stored state needs none). Fake
 * transport, fake git, fake files.
 */
import { createHash } from 'node:crypto';
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import {
  BOARD_EXIT,
  agentBoardLook,
  agentBoardMeilensteinInfo,
  registerBoardCommands,
} from '../src/cli-agent-board.js';
import { MAX_KANDIDAT_BILDER } from '../src/board/board-ms-look.js';
import type { SidecarIo, SidecarLesen } from '../src/board/board-bild-stand.js';
import type { GitRunner } from '../src/board-git.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const NOW = new Date('2026-12-04T21:00:00.000Z');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const inhalt = (name: string) => Buffer.concat([PNG, Buffer.from(name)]);
const H64 = (c: string) => c.repeat(64);
const sc = (datei: string, over: Record<string, unknown> = {}) => ({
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
});
function io(map: Record<string, unknown>): SidecarIo {
  return {
    lies(pfad: string): SidecarLesen {
      const name = (pfad.split('/').pop() ?? '').replace(/\.stand\.json$/, '');
      if (!(name in map)) return { art: 'keins' };
      return { art: 'ok', text: JSON.stringify(map[name]) };
    },
  };
}
function fakeGit() {
  const calls: string[][] = [];
  const run: GitRunner = async (args) => {
    calls.push(args);
    const [a, b] = args;
    if (a === 'check-ref-format') return { code: 0, stdout: '' };
    if (a === 'rev-parse' && b === '--show-toplevel') return { code: 0, stdout: '/work/neon\n' };
    if (a === 'rev-parse' && b === '--verify') {
      const ref = args[args.length - 1].replace('^{commit}', '');
      if (ref === SHA.slice(0, 7) || ref === SHA) return { code: 0, stdout: `${SHA}\n` };
      return ref === 'origin/dev' ? { code: 0, stdout: 'x\n' } : { code: 1, stdout: '' };
    }
    if (a === 'rev-parse' && b === '--abbrev-ref') return { code: 0, stdout: 'feat/x\n' };
    if (a === 'merge-base') return { code: 0, stdout: '' };
    return { code: 1, stdout: '' };
  };
  return { run, calls };
}
let n = 0;
function stub(opts: { pflicht?: unknown; pflichtStatus?: number; info?: { status: number; json: unknown } } = {}) {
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
      if (o.path === '/api/board/stand-pflicht')
        return opts.pflichtStatus
          ? { status: opts.pflichtStatus, text: '', json: { success: false, error: 'x' } as never }
          : { status: 200, text: '', json: { success: true, data: { an: opts.pflicht ?? true } } as never };
      if (o.path.endsWith('/kopie') && o.method === 'POST')
        return {
          status: 200,
          text: '',
          json: {
            success: true,
            data: {
              kopie: { id: `c0c0c0c0-1111-4222-8333-${String(++n).padStart(12, '0')}`, mime: 'image/png', size: 8 },
            },
          } as never,
        };
      if (o.path.endsWith('/info') && opts.info) return { ...opts.info, text: '', json: opts.info.json as never };
      return {
        status: 200,
        text: '',
        json: { success: true, data: { id: 'e1', projekt: 'neon', key: 'st-1' } } as never,
      };
    },
  };
  return { d, calls, out, err };
}
const body = (x: ReturnType<typeof stub>, ende: string) =>
  x.calls.find((c) => c.path.endsWith(ende))!.body as Record<string, any>;
const gesendet = (x: ReturnType<typeof stub>) =>
  x.calls.filter((c) => c.method !== 'GET' || c.path !== '/api/board/stand-pflicht');
const dateien = (...namen: string[]) => ({
  cwd: '/w',
  dateien: namen.map((x) => `/w/${x}`),
  fileExists: () => true,
  fileSize: () => 8,
  readFile: (p: string) => inhalt(p.split('/').pop()!),
});
const info = (extra: Record<string, unknown>) => ({ meilenstein: 'st-1', projekt: 'neon', now: () => NOW, ...extra });

describe('board meilenstein-info: a state for EVERY picture (N7 point 1, N9 W1)', () => {
  it('a picture with a valid sidecar: its state goes with the ref (sidecar, extra unchanged); git is not asked', async () => {
    const x = stub();
    const g = fakeGit();
    expect(
      await agentBoardMeilensteinInfo(
        x.d,
        info({ ...dateien('a.png'), sidecar: io({ 'a.png': { ...sc('a.png'), dev_boot: 'z1' } }), git: g.run })
      )
    ).toBe(0);
    const ref = body(x, '/info').refs[0];
    expect(ref.stand).toMatchObject({
      sha: SHA,
      branch: 'feat/x',
      quelle: 'sidecar',
      bild_sha256: hash(inhalt('a.png')),
    });
    expect(ref.stand.extra).toMatchObject({ dev_boot: 'z1' });
    expect(ref.ohneStand).toBeUndefined();
    expect(g.calls).toHaveLength(0);
  });
  it('--sha: every picture without a sidecar gets the agent-git state (quelle git, dirty null); a part carries its picture', async () => {
    const x = stub();
    const g = fakeGit();
    expect(
      await agentBoardMeilensteinInfo(
        x.d,
        info({ ...dateien('a.png', 'b.png'), teile: ['Heck|ok|/w/b.png|Heck links'], sha: SHA.slice(0, 7), git: g.run })
      )
    ).toBe(0);
    const refs = body(x, '/info').refs;
    expect(refs).toHaveLength(2);
    for (const r of refs) expect(r.stand).toMatchObject({ sha: SHA, quelle: 'git', dirty: null });
  });
  it('--ohne-stand and --ohne-stand-fuer: the reason goes with the ref; --stand <datei>=<sha> for one picture', async () => {
    const x = stub();
    expect(
      await agentBoardMeilensteinInfo(
        x.d,
        info({
          ...dateien('a.png', 'b.png', 'c.png'),
          ohneStand: 'Konzeptbild',
          ohneStandFuer: ['b.png=Foto'],
          stand: ['c.png=' + SHA.slice(0, 7)],
          git: fakeGit().run,
        })
      )
    ).toBe(0);
    const [a, b, c] = body(x, '/info').refs;
    expect(a.ohneStand).toEqual({ grund: 'Konzeptbild' });
    expect(b.ohneStand).toEqual({ grund: 'Foto' });
    expect(c.stand).toMatchObject({ sha: SHA, quelle: 'git' });
  });
  it('a picture without any state: rc 2 naming the file and the ways; NOTHING uploaded or sent (only the question of the switch)', async () => {
    const x = stub();
    expect(await agentBoardMeilensteinInfo(x.d, info({ ...dateien('a.png') }))).toBe(2);
    expect(gesendet(x)).toHaveLength(0);
    expect(x.err.join(' ')).toMatch(/board meilenstein-info braucht für jedes Bild einen Stand/);
    expect(x.err.join(' ')).toMatch(/a\.png.stand\.json/);
  });
  it('the switch OFF: the picture goes on without a state (a warning line); an error reading the switch counts as ON', async () => {
    const aus = stub({ pflicht: false });
    expect(await agentBoardMeilensteinInfo(aus.d, info({ ...dateien('a.png') }))).toBe(0);
    expect(body(aus, '/info').refs[0].stand).toBeUndefined();
    expect(body(aus, '/info').refs[0].ohneStand).toBeUndefined();
    expect(aus.err.join(' ')).toMatch(/Stand-Pflicht ist aus/);
    const fehler = stub({ pflichtStatus: 500 });
    expect(await agentBoardMeilensteinInfo(fehler.d, info({ ...dateien('a.png') }))).toBe(2);
    expect(gesendet(fehler)).toHaveLength(0);
  });
  it('a sidecar error is rc 2 even with the switch OFF, nothing uploaded: a wrong hash, gesichert false, a state that contradicts --sha', async () => {
    for (const [side, extra, re] of [
      [sc('a.png', { bild_sha256: H64('f') }), {}, /passt nicht zu seinem Sidecar/],
      [sc('a.png', { gesichert: false }), {}, /gesichert/],
      [sc('a.png'), { sha: 'abcdef1' }, /Widerspruch/],
    ] as const) {
      const x = stub({ pflicht: false });
      expect(
        await agentBoardMeilensteinInfo(
          x.d,
          info({ ...dateien('a.png'), sidecar: io({ 'a.png': side }), git: fakeGit().run, ...extra })
        )
      ).toBe(2);
      expect(gesendet(x)).toHaveLength(0);
      expect(x.err.join(' ')).toMatch(re);
    }
  });
  it('the server refuses (400): the copies are taken back, the exit code is the refusal', async () => {
    const x = stub({
      info: {
        status: 400,
        json: {
          success: false,
          error: 'Bild passt nicht zu seinem Stand (bild_sha256 weicht vom gespeicherten Bild ab): a.png',
        },
      },
    });
    expect(await agentBoardMeilensteinInfo(x.d, info({ ...dateien('a.png'), ohneStand: 'x' }))).not.toBe(0);
    expect(x.err.join(' ')).toMatch(/bild_sha256/);
    expect(x.calls.some((c) => c.method === 'DELETE')).toBe(true);
  });
  it('only fields (no picture): no state is asked for and none is needed', async () => {
    const x = stub();
    expect(await agentBoardMeilensteinInfo(x.d, info({ felder: ['strecke=Hafen'] }))).toBe(0);
    expect(x.calls.some((c) => c.path === '/api/board/stand-pflicht')).toBe(false);
  });
  it('--dev needs --sha (or --stand), as with the other verbs: rc 2, nothing uploaded or sent', async () => {
    const x = stub();
    expect(await agentBoardMeilensteinInfo(x.d, info({ ...dateien('a.png'), dev: 'origin/dev', ohneStand: 'x' }))).toBe(
      2
    );
    expect(x.err.join(' ')).toMatch(/--dev needs --sha/);
    expect(gesendet(x)).toHaveLength(0);
    const y = stub();
    expect(
      await agentBoardMeilensteinInfo(
        y.d,
        info({ ...dateien('a.png'), dev: 'origin/dev', sha: SHA.slice(0, 7), git: fakeGit().run })
      )
    ).toBe(0);
  });
  it('--dev with a sidecar picture and no --sha: rc 2 "--dev needs --sha", as in S2a (agentBoardAbnahme), nothing sent', async () => {
    const x = stub();
    expect(
      await agentBoardMeilensteinInfo(
        x.d,
        info({ ...dateien('a.png'), sidecar: io({ 'a.png': sc('a.png') }), dev: 'origin/dev' })
      )
    ).toBe(2);
    expect(x.err.join(' ')).toMatch(/--dev needs --sha/);
    expect(gesendet(x)).toHaveLength(0);
  });
  it('--zeige reads only: not together with the state options', async () => {
    const x = stub();
    expect(await agentBoardMeilensteinInfo(x.d, info({ zeige: true, sha: SHA }))).toBe(BOARD_EXIT.refused);
    expect(x.err.join(' ')).toMatch(/--sha/);
  });
  it('the options are registered on the verb', () => {
    const agent = new Command().command('agent');
    registerBoardCommands(agent, async () => 0);
    const cmd = (agent.commands.find((c) => c.name() === 'board')?.commands ?? []).find(
      (c) => c.name() === 'meilenstein-info'
    )!;
    for (const o of ['--sha', '--ohne-stand', '--stand', '--ohne-stand-fuer', '--dev'])
      expect(
        cmd.options.some((x) => x.long === o),
        o
      ).toBe(true);
  });
});

describe('board look kandidat: several pictures, each with its state (N7 point 2/3, N8)', () => {
  const B = (k: number) => `c0c0c0c0-1111-4222-8333-${String(k).padStart(12, '0')}`;
  const kand = (extra: Record<string, unknown>) => ({
    key: 'st-1',
    stufe: 'kandidat',
    projekt: 'neon',
    now: () => NOW,
    cwd: '/w',
    ...extra,
  });
  it('the single picture, as always: `bild` and a `bilder` list with the one picture; no state options means none sent', async () => {
    const x = stub();
    expect(await agentBoardLook(x.d, kand({ bild: B(1), text: 'neuer Asphalt' }))).toBe(0);
    const b = body(x, '/look');
    expect(b).toMatchObject({ stufe: 'kandidat', bild: B(1), text: 'neuer Asphalt' });
    expect(b.bilder).toEqual([{ bild: B(1) }]);
  });
  it(`up to ${MAX_KANDIDAT_BILDER} pictures (--bild repeated), in order; the first one is \`bild\``, async () => {
    const x = stub();
    const ids = Array.from({ length: MAX_KANDIDAT_BILDER }, (_, i) => B(i + 1));
    expect(await agentBoardLook(x.d, kand({ bild: ids }))).toBe(0);
    expect(body(x, '/look').bilder.map((b: any) => b.bild)).toEqual(ids);
    expect(body(x, '/look').bild).toBe(ids[0]);
    expect(x.out[0]).toMatch(/8 Bilder/);
  });
  it('one more is rc 2 before any request; so is the same picture twice; a malformed id is refused as it always was', async () => {
    for (const [bild, rc] of [
      [Array.from({ length: MAX_KANDIDAT_BILDER + 1 }, (_, i) => B(i + 1)), 2],
      [[B(1), B(1)], 2],
      [[B(1), 'keine-id'], BOARD_EXIT.refused],
    ] as const) {
      const x = stub();
      expect(await agentBoardLook(x.d, kand({ bild: [...bild] })), JSON.stringify(bild).slice(0, 40)).toBe(rc);
      expect(x.calls).toHaveLength(0);
    }
  });
  it('--sha: every picture gets the agent-git state; --stand and --ohne-stand-fuer per picture win over it', async () => {
    const x = stub();
    expect(
      await agentBoardLook(
        x.d,
        kand({ bild: [B(1), B(2), B(3)], sha: SHA.slice(0, 7), ohneStandFuer: [`${B(2)}=Foto`], git: fakeGit().run })
      )
    ).toBe(0);
    const [a, b, c] = body(x, '/look').bilder;
    expect(a.stand).toMatchObject({ sha: SHA, quelle: 'git', dirty: null });
    expect(b.ohneStand).toEqual({ grund: 'Foto' });
    expect(b.stand).toBeUndefined();
    expect(c.stand).toMatchObject({ sha: SHA });
  });
  it('--ohne-stand for all; a contradiction between the options is rc 2 with nothing sent', async () => {
    const x = stub();
    expect(await agentBoardLook(x.d, kand({ bild: [B(1), B(2)], ohneStand: 'Konzeptbild' }))).toBe(0);
    expect(body(x, '/look').bilder.every((b: any) => b.ohneStand.grund === 'Konzeptbild')).toBe(true);
    const y = stub();
    expect(
      await agentBoardLook(y.d, kand({ bild: [B(1)], sha: SHA.slice(0, 7), ohneStand: 'x', git: fakeGit().run }))
    ).toBe(2);
    expect(y.calls).toHaveLength(0);
    const z = stub();
    expect(await agentBoardLook(z.d, kand({ bild: [B(1)], ohneStandFuer: [`${B(2)}=Foto`] }))).toBe(2);
    expect(z.calls).toHaveLength(0);
  });
  it('--stand <bild-id>=<sha> for one picture; an unknown sha in git is the exit 4 of the other verbs', async () => {
    const x = stub();
    expect(
      await agentBoardLook(x.d, kand({ bild: [B(1), B(2)], stand: [`${B(2)}=${SHA.slice(0, 7)}`], git: fakeGit().run }))
    ).toBe(0);
    const [a, b] = body(x, '/look').bilder;
    expect(a.stand).toBeUndefined();
    expect(b.stand).toMatchObject({ sha: SHA });
    const y = stub();
    expect(await agentBoardLook(y.d, kand({ bild: [B(1)], sha: 'abcdef1', git: fakeGit().run }))).toBe(4);
    expect(y.calls).toHaveLength(0);
  });
  it('the server asks for a state (400): the line is shown and the exit code is the refusal; it does not depend on the CLI knowing the stored state', async () => {
    const x = stub();
    x.d.request = async () => ({
      status: 400,
      text: '',
      json: { success: false, error: 'ein Kandidat braucht für jedes Bild einen Stand' } as never,
    });
    expect(await agentBoardLook(x.d, kand({ bild: [B(1)] }))).toBe(BOARD_EXIT.refused);
    expect(x.err.join(' ')).toMatch(/braucht für jedes Bild einen Stand/);
  });
  it('offen: no picture, and no state options either', async () => {
    const x = stub();
    expect(await agentBoardLook(x.d, kand({ stufe: 'offen', sha: SHA.slice(0, 7) }))).toBe(2);
    expect(x.calls).toHaveLength(0);
    expect(await agentBoardLook(x.d, kand({ stufe: 'offen' }))).toBe(0);
    expect(body(x, '/look')).toEqual({ stufe: 'offen' });
  });
  it('the options are registered: --bild repeats, the state options exist', () => {
    const agent = new Command().command('agent');
    registerBoardCommands(agent, async () => 0);
    const cmd = (agent.commands.find((c) => c.name() === 'board')?.commands ?? []).find((c) => c.name() === 'look')!;
    for (const o of ['--bild', '--sha', '--ohne-stand', '--stand', '--ohne-stand-fuer', '--dev'])
      expect(
        cmd.options.some((x) => x.long === o),
        o
      ).toBe(true);
    expect(cmd.options.find((x) => x.long === '--bild')!.description).toContain(String(MAX_KANDIDAT_BILDER));
  });
});
