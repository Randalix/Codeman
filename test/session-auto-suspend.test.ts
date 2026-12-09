/**
 * @fileoverview Auto-suspend (src/session-auto-suspend.ts): which sessions a tick suspends,
 * when idle starts counting, what it leaves alone, and how the settings are read.
 */
import { describe, expect, it } from 'vitest';
import {
  AUTO_SUSPEND_DEFAULT_IDLE_MINUTES,
  AUTO_SUSPEND_REMOTE_HOST_RETRY_MS,
  AUTO_SUSPEND_RETRY_MS,
  AutoSuspendService,
  autoSuspendSettingsFrom,
  type AutoSuspendableSession,
  type AutoSuspendSettings,
} from '../src/session-auto-suspend.js';
import type { SuspendResult } from '../src/session-suspend.js';

const MIN = 60_000;
const T0 = 1_700_000_000_000;

class FakeSession implements AutoSuspendableSession {
  mode = 'claude';
  status = 'idle';
  isWorking = false;
  muxName = 'codeman-x';
  suspended = false;
  remote: { hostId?: string; owned?: boolean; commands?: { claude?: string } } | null = null;
  lastRealPromptAt = 0;
  lastHumanInputAt = 0;
  turnEndedAt: number | null = null;
  constructor(public id: string) {}
  setSuspended(at: number | null) {
    this.suspended = at !== null;
  }
  async restartCli() {
    return true;
  }
  async writeViaMux() {
    return true;
  }
  write() {
    return true;
  }
}

function harness(
  opts: {
    settings?: Partial<AutoSuspendSettings>;
    refuse?: SuspendResult;
    isPaneAlive?: (muxName: string) => boolean;
    /** Per-session override of the suspend outcome; null/undefined falls through to the default. */
    suspendResult?: (session: FakeSession) => SuspendResult | null;
  } = {}
) {
  let now = T0;
  const sessions: FakeSession[] = [];
  const calls: string[] = [];
  const logs: string[] = [];
  const resumed = new Map<string, number>();
  let settings: AutoSuspendSettings = { enabled: true, idleMinutes: 60, ...opts.settings };
  let settingsError: Error | null = null;
  let refuse = opts.refuse ?? null;
  let suspendResult = opts.suspendResult ?? null;
  const service = new AutoSuspendService({
    sessions: () => sessions,
    registry: {
      suspend: async (s) => {
        calls.push(s.id);
        const custom = suspendResult?.(s as FakeSession);
        if (custom) return custom;
        if (refuse) return refuse;
        s.setSuspended(now);
        return { ok: true };
      },
      isHolding: (s) => s.suspended,
      lastResumedAt: (id) => resumed.get(id) ?? 0,
    },
    readSettings: async () => {
      if (settingsError) throw settingsError;
      return settings;
    },
    now: () => now,
    log: (m) => logs.push(m),
    ...(opts.isPaneAlive ? { isPaneAlive: opts.isPaneAlive } : {}),
  });
  return {
    service,
    sessions,
    calls,
    logs,
    resumed,
    advance: (ms: number) => (now += ms),
    now: () => now,
    setSettings: (s: Partial<AutoSuspendSettings>) => (settings = { ...settings, ...s }),
    failSettings: (e: Error | null) => (settingsError = e),
    setRefuse: (r: SuspendResult | null) => (refuse = r),
    setSuspendResult: (fn: ((s: FakeSession) => SuspendResult | null) | null) => (suspendResult = fn),
    add: (id: string) => {
      const s = new FakeSession(id);
      sessions.push(s);
      return s;
    },
  };
}

describe('autoSuspendSettingsFrom', () => {
  it('is off with the default idle time when nothing is set', () => {
    expect(autoSuspendSettingsFrom({})).toEqual({ enabled: false, idleMinutes: AUTO_SUSPEND_DEFAULT_IDLE_MINUTES });
    expect(autoSuspendSettingsFrom(null)).toEqual({ enabled: false, idleMinutes: 60 });
  });

  it('takes a valid value and falls back on an invalid one', () => {
    expect(autoSuspendSettingsFrom({ autoSuspendEnabled: true, autoSuspendIdleMinutes: 30 })).toEqual({
      enabled: true,
      idleMinutes: 30,
    });
    for (const bad of [4, 1441, 12.5, '30', null]) {
      expect(autoSuspendSettingsFrom({ autoSuspendIdleMinutes: bad }).idleMinutes).toBe(60);
    }
    expect(autoSuspendSettingsFrom({ autoSuspendEnabled: 'yes' }).enabled).toBe(false);
  });
});

describe('AutoSuspendService', () => {
  it('suspends nothing while the setting is off', async () => {
    const h = harness({ settings: { enabled: false } });
    h.add('a');
    h.advance(600 * MIN);
    expect(await h.service.tick()).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it('counts idle from its own start, so a restart does not suspend everything at once', async () => {
    const h = harness();
    h.add('a'); // never prompted: every timestamp is 0
    h.advance(59 * MIN);
    expect(await h.service.tick()).toEqual([]);
    h.advance(1 * MIN);
    expect(await h.service.tick()).toEqual(['a']);
    expect(h.logs.some((l) => l.includes('suspended after 60 min idle'))).toBe(true);
  });

  it('a prompt, a keystroke, a turn end or a resume each restart the clock', async () => {
    const h = harness();
    const s = h.add('a');
    h.advance(120 * MIN);
    for (const touch of [
      () => (s.lastRealPromptAt = h.now()),
      () => (s.lastHumanInputAt = h.now()),
      () => (s.turnEndedAt = h.now()),
      () => h.resumed.set('a', h.now()),
    ]) {
      touch();
      h.advance(59 * MIN);
      expect(await h.service.tick()).toEqual([]);
      h.advance(2 * MIN);
    }
    expect(await h.service.tick()).toEqual(['a']);
  });

  it('follows a changed idle time on the next tick', async () => {
    const h = harness();
    h.add('a');
    h.advance(20 * MIN);
    expect(await h.service.tick()).toEqual([]);
    h.setSettings({ idleMinutes: 15 });
    expect(await h.service.tick()).toEqual(['a']);
  });

  it('leaves non-owned and overridden remote sessions, other CLIs, working and suspended sessions alone, without a log line', async () => {
    const h = harness();
    h.add('remote').remote = { owned: false };
    h.add('remote-override').remote = { owned: true, hostId: 'hufflepuff', commands: { claude: 'my-claude' } };
    h.add('shell').mode = 'shell';
    h.add('busy').isWorking = true;
    h.add('done').suspended = true;
    h.advance(600 * MIN);
    expect(await h.service.tick()).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  it('suspends an owned remote claude session with a live pane once it is idle', async () => {
    const h = harness();
    const s = h.add('remote');
    s.remote = { hostId: 'hufflepuff', owned: true };
    h.advance(61 * MIN);
    expect(await h.service.tick()).toEqual(['remote']);
    expect(h.calls).toEqual(['remote']);
    expect(h.logs.some((l) => l.includes('suspended after 60 min idle'))).toBe(true);
  });

  it('silently skips remote and local sessions whose pane is dead, without calling suspend', async () => {
    const h = harness({ isPaneAlive: () => false });
    h.add('remote').remote = { hostId: 'hufflepuff', owned: true };
    h.add('local');
    h.advance(600 * MIN);
    expect(await h.service.tick()).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(h.logs).toEqual([]);
  });

  it('a remote stop-failed backs off the whole host for 15 minutes, other hosts and locals keep going', async () => {
    const failed = { ok: false as const, reason: 'stop-failed' as const, message: 'ssh timed out' };
    const h = harness({
      suspendResult: (s) => (s.remote?.hostId === 'hufflepuff' ? failed : null),
    });
    h.add('hp1').remote = { hostId: 'hufflepuff', owned: true };
    h.add('hp2').remote = { hostId: 'hufflepuff', owned: true };
    h.add('other').remote = { hostId: 'other', owned: true };
    h.add('local');
    h.advance(61 * MIN);
    // hp1 fails and backs off its host, so hp2 is skipped in the same tick; the other
    // host and the local session are still suspended.
    expect(await h.service.tick()).toEqual(['other', 'local']);
    expect(h.calls).toEqual(['hp1', 'other', 'local']);
    expect(h.logs.some((l) => l.includes('left running (stop-failed)'))).toBe(true);
    // Just before the backoff expires: the host stays untouched even when a stop would succeed.
    h.setSuspendResult(null);
    h.advance(AUTO_SUSPEND_REMOTE_HOST_RETRY_MS - MIN);
    const hp3 = h.add('hp3');
    hp3.remote = { hostId: 'hufflepuff', owned: true };
    expect(await h.service.tick()).toEqual([]);
    expect(h.calls).toEqual(['hp1', 'other', 'local']);
    // After it expires: the failed and the never-tried sessions on the host are attempted again.
    h.advance(MIN);
    expect(await h.service.tick()).toEqual(['hp1', 'hp2', 'hp3']);
    expect(h.calls).toEqual(['hp1', 'other', 'local', 'hp1', 'hp2', 'hp3']);
  });

  it('suspends an idle remote antigravity or pi session with a live pane', async () => {
    for (const mode of ['antigravity', 'pi'] as const) {
      const h = harness();
      const s = h.add(mode);
      s.mode = mode;
      s.remote = { hostId: 'hufflepuff', owned: true };
      h.advance(61 * MIN);
      expect(await h.service.tick()).toEqual([mode]);
      expect(h.calls).toEqual([mode]);
      expect(h.logs.some((l) => l.includes('suspended after 60 min idle'))).toBe(true);
    }
  });

  it('a sibling-in-cwd refusal on a remote session sets no host backoff', async () => {
    const h = harness({
      suspendResult: (s) =>
        s.id === 'agy1'
          ? { ok: false, reason: 'sibling-in-cwd', message: 'another antigravity session shares this cwd' }
          : null,
    });
    const first = h.add('agy1');
    first.mode = 'antigravity';
    first.remote = { hostId: 'hufflepuff', owned: true };
    const second = h.add('agy2');
    second.mode = 'antigravity';
    second.remote = { hostId: 'hufflepuff', owned: true };
    h.advance(61 * MIN);
    // agy1 sits beside a sibling, agy2 on the same host is suspended in the same tick.
    expect(await h.service.tick()).toEqual(['agy2']);
    expect(h.calls).toEqual(['agy1', 'agy2']);
    // The refused session is tried again after the plain retry time and then suspends.
    h.setSuspendResult(null);
    h.advance(AUTO_SUSPEND_RETRY_MS);
    expect(await h.service.tick()).toEqual(['agy1']);
    expect(h.calls).toEqual(['agy1', 'agy2', 'agy1']);
  });

  it('a screen refusal on a remote session sets no host backoff', async () => {
    const h = harness({
      suspendResult: (s) => (s.id === 'r1' ? { ok: false, reason: 'dialog-open', message: 'dialog' } : null),
    });
    h.add('r1').remote = { hostId: 'hufflepuff', owned: true };
    h.add('r2').remote = { hostId: 'hufflepuff', owned: true };
    h.advance(61 * MIN);
    // r1 sits on a dialog, r2 on the same host is suspended in the same tick.
    expect(await h.service.tick()).toEqual(['r2']);
    expect(h.calls).toEqual(['r1', 'r2']);
    // The refused session is tried again after the plain retry time and then suspends.
    h.setSuspendResult(null);
    h.advance(AUTO_SUSPEND_RETRY_MS);
    expect(await h.service.tick()).toEqual(['r1']);
    expect(h.calls).toEqual(['r1', 'r2', 'r1']);
  });

  it('a refused session is tried again after the retry time, and the reason is logged once', async () => {
    const h = harness({ refuse: { ok: false, reason: 'dialog-open', message: 'dialog' } });
    h.add('a');
    h.advance(61 * MIN);
    await h.service.tick();
    h.advance(MIN);
    await h.service.tick();
    expect(h.calls).toEqual(['a']);
    h.advance(AUTO_SUSPEND_RETRY_MS);
    await h.service.tick();
    expect(h.calls).toEqual(['a', 'a']);
    expect(h.logs.filter((l) => l.includes('left running (dialog-open)'))).toHaveLength(1);
    h.setRefuse(null);
    h.advance(AUTO_SUSPEND_RETRY_MS);
    expect(await h.service.tick()).toEqual(['a']);
  });

  it('an unreadable settings file suspends nothing and is logged once', async () => {
    const h = harness();
    h.add('a');
    h.advance(600 * MIN);
    h.failSettings(new Error('bad json'));
    await h.service.tick();
    await h.service.tick();
    expect(h.calls).toEqual([]);
    expect(h.logs.filter((l) => l.includes('settings unreadable'))).toHaveLength(1);
    h.failSettings(null);
    expect(await h.service.tick()).toEqual(['a']);
  });

  it('never runs two passes at once', async () => {
    const h = harness();
    h.add('a');
    h.advance(61 * MIN);
    const [first, second] = await Promise.all([h.service.tick(), h.service.tick()]);
    expect(first).toEqual(['a']);
    expect(second).toEqual([]);
    expect(h.calls).toEqual(['a']);
  });
});
