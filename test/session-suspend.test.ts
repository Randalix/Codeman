/**
 * @fileoverview Session suspend (session-suspend.ts): stop an idle session's CLI to
 * free memory, keep the session, resume the same conversation on the next input.
 *
 * Pinned here:
 *  1. Only an idle LOCAL claude session is suspendable; everything else is refused
 *     with a reason, and nothing is stopped.
 *  2. The session is marked suspended BEFORE the stop (the pane watcher's exit read
 *     must meet a suspended session), and unmarked again when the stop fails.
 *  3. Input while suspended is held, starts ONE resume, and is written only after
 *     the composer shows, in arrival order. Input that arrives during the resume is
 *     held too, so it cannot overtake.
 *  4. A failed relaunch keeps the session suspended and the held input.
 *  5. The buffer is capped; the oldest chunk goes first, an oversize chunk is dropped.
 *  6. The clean-exit sweep never closes a suspended session.
 *  7. Held keystrokes that end in Enter arm the submit verifier's Enter retry (#836).
 *  8. Nothing types into a suspended session on its own: a running respawn refuses the
 *     suspend, respawn cannot start on it, the usage-limit auto-resume skips it, and
 *     Session drops any write that still arrives.
 *
 * Port: none (pure, fake deps)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SUSPEND_INPUT_BUFFER_BYTES,
  SessionSuspendRegistry,
  attachSuspendRegistry,
  lastSubmittedLine,
  HELD_ENTER_GAP_MS,
  splitHeldKeys,
  paneShowsComposer,
  suspendRefusal,
  suspendRegistryOf,
  type SessionSuspendDeps,
  type SuspendableSession,
} from '../src/session-suspend.js';
import { shouldCloseCleanlyExitedSession } from '../src/pane-exit-sweep.js';
import { Session } from '../src/session.js';
import { buildRemoteLaunchCommand } from '../src/tmux-manager.js';
import { buildSpawnCommandFromRegistry } from '../src/session-cli-registry-bridge.js';
import { getCli } from '../src/config/cli-registry/registry.js';
import type { SessionMode, SessionRemote } from '../src/types.js';

const COMPOSER = 'previous answer\n\n────\n❯ \n────\n  Opus  ctx:14%\n';

class FakeSession implements SuspendableSession {
  id = '11111111-2222-3333-4444-555555555555';
  mode = 'claude';
  status = 'idle';
  isWorking = false;
  remote: SuspendableSession['remote'] = undefined;
  docker: unknown = undefined;
  adopt: unknown = undefined;
  muxName: string | null = 'codeman-11111111';
  suspendedAt: number | null = null;
  restartResult = true;
  restarts = 0;
  written: string[] = [];
  events: string[] = [];
  get suspended(): boolean {
    return this.suspendedAt !== null;
  }
  setSuspended(at: number | null): void {
    this.suspendedAt = at;
    this.events.push(at === null ? 'unmark' : 'mark');
  }
  async restartCli(): Promise<boolean> {
    this.restarts += 1;
    this.events.push('restart');
    return this.restartResult;
  }
  async writeViaMux(data: string): Promise<boolean> {
    this.written.push(`mux:${data}`);
    return true;
  }
  write(data: string): boolean {
    this.written.push(data);
    return true;
  }
  verified: string[] = [];
  verifySubmitted(text: string): void {
    this.verified.push(text);
  }
}

function deps(
  session: FakeSession,
  overrides: Partial<SessionSuspendDeps> = {}
): SessionSuspendDeps & { persisted: number; logs: string[]; screens: (string | null)[] } {
  let clock = 1_000;
  const screens: (string | null)[] = [];
  const out = {
    persisted: 0,
    logs: [] as string[],
    screens,
    stopPane: async () => {
      session.events.push(`stop(suspended=${session.suspended})`);
      return true;
    },
    capturePane: () => (screens.length > 1 ? screens.shift()! : (screens[0] ?? COMPOSER)),
    persist: () => {
      out.persisted += 1;
    },
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    log: (m: string) => out.logs.push(m),
    readyTimeoutMs: 2_000,
    readyPollMs: 100,
    ...overrides,
  };
  return out;
}

describe('background work blocks a suspend (Ark0N, #836)', () => {
  // The real Session reader over the registry's claude patterns, on a fake pane.
  const real = (screen: string) =>
    new Session({
      workingDir: '/tmp',
      mode: 'claude',
      mux: { isAvailable: () => true, capturePaneText: () => screen } as never,
      muxSession: { muxName: 'codeman-test', sessionId: 'test', createdAt: Date.now() },
    } as ConstructorParameters<typeof Session>[0]);
  const footer = (row: string) => `answer\n╭────╮\n│ ❯  │\n╰────╯\n  ~/x [main] Opus ctx: 11%\n  ${row}\n`;
  const MONITOR = footer('⏵⏵ bypass permissions on · 1 monitor · ← for agents');
  const SHELLS = footer('⏵⏵ bypass permissions on · 2 shells · ← for agents');
  const WORKFLOW = [
    '⏺ The research is running now.',
    '✻ Waiting for 1 dynamic workflow to finish',
    '────',
    '❯ ',
    '────',
    '  ⏵⏵ bypass permissions on (shift+tab to cycle)',
    '',
  ].join('\n');
  const PLAIN = footer('⏵⏵ bypass permissions on (shift+tab to cycle)');

  it('Session.backgroundWorkOnScreen reads the chip and the waiting row', () => {
    const s = real('');
    expect(s.backgroundWorkOnScreen(MONITOR)).toBe('1 monitor');
    expect(s.backgroundWorkOnScreen(SHELLS)).toBe('2 shells');
    expect(s.backgroundWorkOnScreen(WORKFLOW)).toBe('workers it is waiting for');
    expect(s.backgroundWorkOnScreen(PLAIN)).toBeNull();
  });

  it('refuses with background-work, read fresh off the pane, and stops nothing', async () => {
    const s = new FakeSession();
    const reader = real('');
    Object.assign(s, { backgroundWorkOnScreen: (t: string) => reader.backgroundWorkOnScreen(t) });
    const d = deps(s);
    d.screens.push(MONITOR);
    const r = new SessionSuspendRegistry(d);
    const result = await r.suspend(s);
    expect(result).toMatchObject({ ok: false, reason: 'background-work' });
    expect(!result.ok && result.message).toContain('1 monitor');
    expect(s.events).toEqual([]);
    expect(s.suspended).toBe(false);
  });

  it('a fresh screen without work wins over a stale cached label', async () => {
    const s = new FakeSession();
    const reader = real('');
    Object.assign(s, {
      watching: '1 monitor',
      backgroundWorkOnScreen: (t: string) => reader.backgroundWorkOnScreen(t),
    });
    const d = deps(s);
    d.screens.push(PLAIN);
    expect((await new SessionSuspendRegistry(d).suspend(s)).ok).toBe(true);
  });

  it('an unreadable pane falls back to the cached label', async () => {
    const s = new FakeSession();
    Object.assign(s, { watching: '1 shell', backgroundWorkOnScreen: () => null });
    const d = deps(s, { capturePane: () => null });
    expect(await new SessionSuspendRegistry(d).suspend(s)).toMatchObject({ ok: false, reason: 'background-work' });
  });
});

describe('suspendRefusal', () => {
  it('accepts an idle local claude session', () => {
    expect(suspendRefusal(new FakeSession())).toBeNull();
  });

  it('accepts an owned remote claude session', () => {
    const s = new FakeSession();
    s.remote = { owned: true };
    expect(suspendRefusal(s)).toBeNull();
    s.remote = {}; // pre-`owned` records count as owned
    expect(suspendRefusal(s)).toBeNull();
  });

  it.each([
    ['remote-not-owned', (s: FakeSession) => (s.remote = { owned: false })],
    ['remote-override', (s: FakeSession) => (s.remote = { commands: { claude: 'my-claude' } })],
    ['docker', (s: FakeSession) => (s.docker = { container: 'x' })],
    ['adopted', (s: FakeSession) => (s.adopt = { pane: '%1' })],
    ['unsupported-mode', (s: FakeSession) => (s.mode = 'shell')],
    ['no-mux', (s: FakeSession) => (s.muxName = null)],
    ['busy', (s: FakeSession) => (s.isWorking = true)],
    ['busy', (s: FakeSession) => (s.status = 'busy')],
    ['already-suspended', (s: FakeSession) => (s.suspendedAt = 5)],
  ])('refuses %s', (reason, mutate) => {
    const s = new FakeSession();
    mutate(s);
    expect(suspendRefusal(s)?.reason).toBe(reason);
  });

  it.each(['antigravity', 'pi', 'opencode'])('accepts an idle local %s session', (mode) => {
    const s = new FakeSession();
    s.mode = mode;
    expect(suspendRefusal(s)).toBeNull();
  });

  it.each(['antigravity', 'pi', 'opencode'])('accepts an owned remote %s session', (mode) => {
    const s = new FakeSession();
    s.mode = mode;
    s.remote = { owned: true, hostId: 'hufflepuff' };
    expect(suspendRefusal(s)).toBeNull();
  });

  it.each([
    ['pi', 'my-pi'],
    ['antigravity', 'my-agy'],
    ['opencode', 'my-oc'],
  ])('refuses a %s session under a remote %s command override', (mode, command) => {
    const s = new FakeSession();
    s.mode = mode;
    s.remote = { owned: true, commands: { [mode]: command } };
    expect(suspendRefusal(s)?.reason).toBe('remote-override');
  });
});

describe('paneShowsComposer', () => {
  it('needs a ❯ row among the last rows', () => {
    expect(paneShowsComposer(COMPOSER)).toBe(true);
    expect(paneShowsComposer(null)).toBe(false);
    expect(paneShowsComposer('Resuming conversation…\n')).toBe(false);
  });

  it('ignores a ❯ far up in the scrolled-back conversation', () => {
    const old = ['❯ an old prompt', ...Array.from({ length: 12 }, (_, i) => `answer line ${i}`)].join('\n');
    expect(paneShowsComposer(old)).toBe(false);
  });

  it.each([
    // Each CLI's own composer row, as measured in its registry entry's workDetect notes.
    ['claude', 'answer\n\n────\n❯ \n────\n  Opus  ctx:14%\n'],
    ['antigravity', 'answer\n\n? for shortcuts\n'],
    ['pi', 'answer\n─────────────────\n─────────────────\n 0.8%/253k (auto)  qwen3.8-27b-pi\n'],
    ['opencode', 'answer\n┃  Build  Big Pickle OpenCode Zen\n╹▀▀▀▀▀▀▀▀▀▀▀▀▀\n'],
  ])('recognises the %s composer among the last rows', (mode, screen) => {
    expect(paneShowsComposer(screen, mode)).toBe(true);
  });

  it.each([
    ['claude', 'answer\nresuming conversation…\n'],
    ['antigravity', 'answer\nGenerating...\n'],
    // No `─` rule at all: pi's working frame sits INSIDE its rule, which still counts as
    // the glyph row — a screen without any rule is the "prompt missing" case here.
    ['pi', 'answer\nloading transcript…\n'],
    ['opencode', 'answer\n⬝■■■■■■⬝  esc interrupt\n'],
  ])('returns false for %s without its composer row', (mode, screen) => {
    expect(paneShowsComposer(screen, mode)).toBe(false);
  });

  it('ignores a composer glyph far up in the scrolled-back conversation', () => {
    const old = ['? for shortcuts', ...Array.from({ length: 12 }, (_, i) => `answer line ${i}`)].join('\n');
    expect(paneShowsComposer(old, 'antigravity')).toBe(false);
  });
});

describe('SessionSuspendRegistry.suspend', () => {
  it('marks before the stop, persists, and leaves the session suspended', async () => {
    const s = new FakeSession();
    const d = deps(s);
    const reg = new SessionSuspendRegistry(d);
    expect(await reg.suspend(s)).toEqual({ ok: true });
    expect(s.events).toEqual(['mark', 'stop(suspended=true)']);
    expect(s.suspended).toBe(true);
    expect(d.persisted).toBe(1);
    expect(reg.isHolding(s)).toBe(true);
  });

  it('refuses without stopping anything', async () => {
    const s = new FakeSession();
    s.isWorking = true;
    const reg = new SessionSuspendRegistry(deps(s));
    expect(await reg.suspend(s)).toMatchObject({ ok: false, reason: 'busy' });
    expect(s.events).toEqual([]);
  });

  it('unmarks again when the stop fails', async () => {
    const s = new FakeSession();
    const reg = new SessionSuspendRegistry(deps(s, { stopPane: async () => false }));
    expect(await reg.suspend(s)).toMatchObject({ ok: false, reason: 'stop-failed' });
    expect(s.suspended).toBe(false);
    expect(s.events).toEqual(['mark', 'unmark']);
  });

  it.each(['antigravity', 'pi', 'opencode'])(
    'refuses a %s session while a sibling shares its cwd, stopping nothing',
    async (mode) => {
      const s = new FakeSession();
      s.mode = mode;
      const reg = new SessionSuspendRegistry(deps(s, { hasSiblingInCwd: () => true }));
      expect(await reg.suspend(s)).toMatchObject({ ok: false, reason: 'sibling-in-cwd' });
      expect(s.events).toEqual([]);
      expect(s.suspended).toBe(false);
    }
  );

  it('suspends a continue-mode session when it is alone in its cwd', async () => {
    const s = new FakeSession();
    s.mode = 'pi';
    const reg = new SessionSuspendRegistry(deps(s, { hasSiblingInCwd: () => false }));
    expect(await reg.suspend(s)).toEqual({ ok: true });
  });

  it('ignores hasSiblingInCwd for a tracked-id CLI (claude pins its id)', async () => {
    const s = new FakeSession();
    const reg = new SessionSuspendRegistry(deps(s, { hasSiblingInCwd: () => true }));
    expect(await reg.suspend(s)).toEqual({ ok: true });
  });
});

describe('SessionSuspendRegistry: input wakes the session', () => {
  it('holds input, resumes once, writes after the composer, in order', async () => {
    const s = new FakeSession();
    const d = deps(s);
    const reg = new SessionSuspendRegistry(d);
    await reg.suspend(s);
    d.screens.push('Resuming…', COMPOSER, COMPOSER);

    expect(reg.handleInput(s, 'h')).toBe('buffered');
    expect(reg.handleInput(s, 'i')).toBe('buffered');
    const run = reg.resume(s); // joins the resume handleInput started
    expect(reg.handleInput(s, '\r')).toBe('buffered');
    expect(s.written).toEqual([]);
    expect(await run).toBe(true);

    expect(s.restarts).toBe(1);
    expect(s.written).toEqual(['h', 'i', '\r']);
    expect(s.suspended).toBe(false);
    expect(reg.isHolding(s)).toBe(false);
  });

  it('records when the CLI came back (auto-suspend idle clock) and forgets it with the session', async () => {
    const s = new FakeSession();
    const d = deps(s);
    const reg = new SessionSuspendRegistry(d);
    expect(reg.lastResumedAt(s.id)).toBe(0);
    await reg.suspend(s);
    const relaunchedAt = d.now(); // stamped at the relaunch, before the composer wait moves the clock
    expect(await reg.resume(s)).toBe(true);
    expect(reg.lastResumedAt(s.id)).toBe(relaunchedAt);
    reg.forget(s.id);
    expect(reg.lastResumedAt(s.id)).toBe(0);
  });

  it('keystrokes go back raw, so a lone space survives; a plain prompt goes through the mux', async () => {
    // Live 2026-11-18: typed in the browser, "Reply with exactly" arrived as
    // "Replywithexactly" because each held keystroke went through writeViaMux, which
    // trims whitespace.
    const s = new FakeSession();
    const d = deps(s);
    const reg = new SessionSuspendRegistry(d);
    await reg.suspend(s);
    for (const k of ['a', ' ', 'b', '\r']) reg.handleInput(s, k);
    reg.handleInput(s, 'next prompt\r', 'mux');
    expect(await reg.resume(s)).toBe(true);
    expect(s.written).toEqual(['a', ' ', 'b', '\r', 'mux:next prompt\r']);
  });

  it('delivers after the timeout when the composer never shows', async () => {
    const s = new FakeSession();
    const d = deps(s);
    const reg = new SessionSuspendRegistry(d);
    await reg.suspend(s);
    d.screens.push('loading', 'loading');
    reg.handleInput(s, 'go\r');
    expect(await reg.resume(s)).toBe(true);
    expect(s.written).toEqual(['go', '\r']); // the Enter is its own write, after HELD_ENTER_GAP_MS
    expect(d.logs.some((l) => l.includes('composer not seen'))).toBe(true);
  });

  it('keeps the session suspended and the input when the relaunch fails', async () => {
    const s = new FakeSession();
    s.restartResult = false;
    const reg = new SessionSuspendRegistry(deps(s));
    await reg.suspend(s);
    reg.handleInput(s, 'x');
    expect(await reg.resume(s)).toBe(false);
    expect(s.suspended).toBe(true);
    expect(s.written).toEqual([]);
    // A later successful resume still delivers it.
    s.restartResult = true;
    expect(await reg.resume(s)).toBe(true);
    expect(s.written).toEqual(['x']);
  });

  it('remote: wakes the host before the relaunch, and lifts the reconnect lock after it', async () => {
    const s = new FakeSession();
    s.remote = { owned: true };
    const order: string[] = [];
    const d = deps(s, {
      wakeHostForResume: async () => {
        order.push(`wake(restarts=${s.restarts})`);
        return true;
      },
      onResumed: () => order.push(`resumed(suspended=${s.suspended})`),
    });
    const reg = new SessionSuspendRegistry(d);
    await reg.suspend(s);
    reg.handleInput(s, 'x');
    expect(await reg.resume(s)).toBe(true);
    expect(order).toEqual(['wake(restarts=0)', 'resumed(suspended=false)']);
    expect(s.written).toEqual(['x']);
  });

  it('remote: a host that stays unreachable keeps the session suspended and the input held', async () => {
    const s = new FakeSession();
    s.remote = { owned: true };
    let awake = false;
    const reg = new SessionSuspendRegistry(deps(s, { wakeHostForResume: async () => awake }));
    await reg.suspend(s);
    reg.handleInput(s, 'x');
    expect(await reg.resume(s)).toBe(false);
    expect(s.restarts).toBe(0);
    expect(s.suspended).toBe(true);
    awake = true;
    expect(await reg.resume(s)).toBe(true);
    expect(s.written).toEqual(['x']);
  });

  it('a local session never asks for a host wake', async () => {
    const s = new FakeSession();
    let asked = 0;
    const reg = new SessionSuspendRegistry(
      deps(s, {
        wakeHostForResume: async () => {
          asked++;
          return false;
        },
      })
    );
    await reg.suspend(s);
    expect(await reg.resume(s)).toBe(true);
    expect(asked).toBe(0);
  });

  it('resume of a running session is a no-op', async () => {
    const s = new FakeSession();
    const reg = new SessionSuspendRegistry(deps(s));
    expect(await reg.resume(s)).toBe(true);
    expect(s.restarts).toBe(0);
  });

  it('caps the buffer: oldest goes first, an oversize chunk is dropped', async () => {
    const s = new FakeSession();
    s.restartResult = false;
    const reg = new SessionSuspendRegistry(deps(s));
    await reg.suspend(s);
    expect(reg.handleInput(s, 'x'.repeat(SUSPEND_INPUT_BUFFER_BYTES + 1))).toBe('dropped');
    const half = 'a'.repeat(SUSPEND_INPUT_BUFFER_BYTES / 2);
    reg.handleInput(s, 'first');
    reg.handleInput(s, half);
    reg.handleInput(s, half);
    await reg.resume(s);
    s.restartResult = true;
    await reg.resume(s);
    expect(s.written).toEqual([half, half]);
  });

  it('forget drops held input', async () => {
    const s = new FakeSession();
    s.restartResult = false;
    const reg = new SessionSuspendRegistry(deps(s));
    await reg.suspend(s);
    reg.handleInput(s, 'x');
    await reg.resume(s);
    reg.forget(s.id);
    s.restartResult = true;
    await reg.resume(s);
    expect(s.written).toEqual([]);
  });
});

describe('Enter retry for held keystrokes (#836)', () => {
  it('lastSubmittedLine: the last line typed before Enter, as the composer shows it', () => {
    expect(lastSubmittedLine('hi\r')).toBe('hi');
    expect(lastSubmittedLine('old\rnew one\r')).toBe('new one');
    expect(lastSubmittedLine('hex\x7fllo\r')).toBe('hello');
    expect(lastSubmittedLine('\x1b[Ax\x1b[200~y\x1b[201~\r')).toBe('xy');
    expect(lastSubmittedLine('typed, no enter')).toBe('');
    expect(lastSubmittedLine('\r')).toBe('');
    expect(lastSubmittedLine('done\rhalf')).toBe('done');
  });

  it('raw keystrokes ending in Enter arm the verifier; mux chunks arm their own', async () => {
    const s = new FakeSession();
    const reg = new SessionSuspendRegistry(deps(s));
    await reg.suspend(s);
    for (const k of ['g', 'o', '\r']) reg.handleInput(s, k);
    expect(await reg.resume(s)).toBe(true);
    expect(s.verified).toEqual(['go']);

    const t = new FakeSession();
    const reg2 = new SessionSuspendRegistry(deps(t));
    await reg2.suspend(t);
    reg2.handleInput(t, 'a prompt\r', 'mux');
    reg2.handleInput(t, 'draft');
    expect(await reg2.resume(t)).toBe(true);
    expect(t.verified).toEqual([]);

    // Keystrokes first, then a prompt through the mux: the prompt is the newest submit.
    const u = new FakeSession();
    const reg3 = new SessionSuspendRegistry(deps(u));
    await reg3.suspend(u);
    for (const k of ['o', 'k', '\r']) reg3.handleInput(u, k);
    reg3.handleInput(u, 'then this\r', 'mux');
    expect(await reg3.resume(u)).toBe(true);
    expect(u.verified).toEqual([]);
  });
});

describe('held Enter after typed text (local echo burst, Ark0N #836)', () => {
  it('splitHeldKeys gives every Enter its own write, but keeps a paste frame whole', () => {
    expect(splitHeldKeys('a long prompt\r')).toEqual(['a long prompt', '\r']);
    expect(splitHeldKeys('one\rtwo\r\r')).toEqual(['one', '\r', 'two', '\r', '\r']);
    expect(splitHeldKeys('\r')).toEqual(['\r']);
    expect(splitHeldKeys('\x1b[200~a\rb\x1b[201~\r')).toEqual(['\x1b[200~a\rb\x1b[201~\r']);
  });

  it('waits HELD_ENTER_GAP_MS between held text and its Enter, as the browser does', async () => {
    const s = new FakeSession();
    const sleeps: number[] = [];
    const d = deps(s);
    const base = d.sleep;
    d.sleep = async (ms) => {
      sleeps.push(ms);
      await base(ms);
    };
    const reg = new SessionSuspendRegistry(d);
    await reg.suspend(s);
    const prompt = 'x'.repeat(150);
    reg.handleInput(s, prompt); // local echo: the text frame ...
    reg.handleInput(s, '\r'); // ... and its Enter, 80 ms later in the browser
    reg.handleInput(s, 'and more\r'); // a chunk carrying both is cut as well
    sleeps.length = 0; // only the delivery's pauses count from here
    s.written.length = 0;
    expect(await reg.resume(s)).toBe(true);
    expect(s.written).toEqual([prompt, '\r', 'and more', '\r']);
    expect(sleeps.filter((ms) => ms === HELD_ENTER_GAP_MS)).toHaveLength(2);
    expect(s.verified).toEqual(['and more']);
  });

  it('an Enter with no text before it is written at once', async () => {
    const s = new FakeSession();
    const sleeps: number[] = [];
    const d = deps(s);
    d.sleep = async (ms) => void sleeps.push(ms);
    const reg = new SessionSuspendRegistry(d);
    await reg.suspend(s);
    reg.handleInput(s, '\r');
    sleeps.length = 0;
    expect(await reg.resume(s)).toBe(true);
    expect(sleeps).not.toContain(HELD_ENTER_GAP_MS);
  });
});

describe('automation leaves a suspended session alone (#836)', () => {
  it('a running respawn refuses the suspend and stops nothing', async () => {
    const s = new FakeSession();
    const d = deps(s, { respawnRunning: (id) => id === s.id });
    expect(await new SessionSuspendRegistry(d).suspend(s)).toMatchObject({ ok: false, reason: 'respawn-active' });
    expect(s.events).toEqual([]);
  });

  it('respawn routes refuse a suspended session (start, interactive-respawn, enable)', () => {
    const src = readFileSync(join(import.meta.dirname, '../src/web/routes/respawn-routes.ts'), 'utf-8');
    expect(src.match(/if \(session\.suspended\) \{/g)?.length).toBe(3);
    const routes = readFileSync(join(import.meta.dirname, '../src/web/routes/session-routes.ts'), 'utf-8');
    expect(routes).toMatch(/respawnRunning: \(sessionId\) => ctx\.respawnControllers\?\.get\(sessionId\)\?\.isRunning/);
  });

  it('Session drops writes while suspended and writes again once resumed', async () => {
    const sent: string[] = [];
    const session = new Session({
      workingDir: '/tmp',
      mode: 'claude',
      mux: {
        isAvailable: () => true,
        capturePaneText: () => '',
        sendInput: async (_id: string, data: string) => {
          sent.push(data);
          return true;
        },
      } as never,
      muxSession: { muxName: 'codeman-test', sessionId: 'test', createdAt: Date.now() },
    } as ConstructorParameters<typeof Session>[0]);
    session.setSuspended(1_000);
    expect(await session.writeViaMux('continue\r')).toBe(false);
    expect(session.write('x')).toBe(false);
    expect(sent).toEqual([]);
    session.setSuspended(null);
    expect(await session.writeViaMux('hello\r')).toBe(true);
    expect(sent).toEqual(['hello\r']);
    session.setSuspended(null);
  });
});

describe('ctx wiring', () => {
  it('hangs the registry on the shared ctx', () => {
    const ctx = {};
    expect(suspendRegistryOf(ctx)).toBeUndefined();
    const reg = new SessionSuspendRegistry(deps(new FakeSession()));
    attachSuspendRegistry(ctx, reg);
    expect(suspendRegistryOf(ctx)).toBe(reg);
  });
});

describe('clean-exit sweep', () => {
  it('never closes a suspended session, even on a clean 0 exit', () => {
    const base = {
      paneExit: { status: 0, at: 100_000 },
      confirmingReads: 5,
      paneLifecycleInFlight: false,
      closing: false,
      paneStartedAt: 1,
    };
    expect(shouldCloseCleanlyExitedSession(base)).toBe(true);
    expect(shouldCloseCleanlyExitedSession({ ...base, suspended: true })).toBe(false);
  });
});

describe('suspend wiring guard', () => {
  // A remote resume wakes the host (`wakeHostForResume`), which is allowed only on a
  // user's request. The registry is reachable from the HTTP and WebSocket input routes
  // only; the server holds it for cleanup (`forget`). Boot recovery, the reconnect
  // watcher, the nudger or a timer must never resume a suspended session.
  it('only the routes reach the registry, and the server only forgets', () => {
    const SRC = join(__dirname, '..', 'src');
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []
      );
    const users = walk(SRC)
      .filter((f) => /suspendRegistryOf\s*\(|new SessionSuspendRegistry\s*\(/.test(readFileSync(f, 'utf-8')))
      .map((f) => relative(SRC, f))
      .sort();
    expect(users).toEqual(
      [
        'session-suspend.ts', // the definition
        join('web', 'routes', 'inbox-routes.ts'), // a post resumes the receiver (request only)
        join('web', 'routes', 'agent-session-routes.ts'), // guarded stage/submit only ask isHolding
        join('web', 'routes', 'session-routes.ts'),
        join('web', 'routes', 'ws-routes.ts'),
        join('web', 'server.ts'),
      ].sort()
    );
    const server = readFileSync(join(SRC, 'web', 'server.ts'), 'utf-8');
    expect(server).not.toMatch(/sessionSuspend\??\.(resume|handleInput|suspend)\s*\(/);
  });
});

describe('continueLatest: the suspend resume flag for continue-mode CLIs', () => {
  const SESSION_ID = 'abcd1234-0000-0000-0000-000000000000';
  const remote: SessionRemote = {
    hostId: 'hufflepuff',
    label: 'Hufflepuff',
    host: '10.0.0.7',
    username: 'ubuntu',
    remotePath: '/home/ubuntu/work',
  };

  it.each([
    ['antigravity', 'agy'],
    ['pi', 'pi'],
    ['opencode', 'opencode'],
  ])('buildRemoteLaunchCommand carries %s -c with continueLatest, and only then', (mode, binary) => {
    const withFlag = buildRemoteLaunchCommand({
      mode: mode as SessionMode,
      remote,
      sessionId: SESSION_ID,
      continueLatest: true,
    });
    expect(withFlag).toContain(`${binary} -c`);
    const without = buildRemoteLaunchCommand({ mode: mode as SessionMode, remote, sessionId: SESSION_ID });
    expect(without).toContain(`'${binary}'`);
    expect(without).not.toContain(`${binary} -c`);
  });

  it('buildSpawnCommandFromRegistry appends the flag exactly once, even when the config already carries it', () => {
    const pi = getCli('pi')!;
    const cmd = buildSpawnCommandFromRegistry(pi, {
      mode: 'pi',
      sessionId: SESSION_ID,
      continueLatest: true,
      piConfig: { continueSession: true },
    });
    expect(cmd?.match(/(?:^|\s)-c(?=\s|$)/g)).toHaveLength(1);
  });

  it('buildSpawnCommandFromRegistry appends the flag for antigravity, unless a resume id is pinned', () => {
    const agy = getCli('antigravity')!;
    const cmd = buildSpawnCommandFromRegistry(agy, {
      mode: 'antigravity',
      sessionId: SESSION_ID,
      continueLatest: true,
    });
    expect(cmd?.match(/(?:^|\s)-c(?=\s|$)/g)).toHaveLength(1);
    const pinned = buildSpawnCommandFromRegistry(agy, {
      mode: 'antigravity',
      sessionId: SESSION_ID,
      continueLatest: true,
      antigravityConfig: { resumeConversationId: 'conv-1' },
    });
    expect(pinned).toContain('--conversation conv-1');
    expect(pinned).not.toMatch(/(?:^|\s)-c(?=\s|$)/);
  });
});
