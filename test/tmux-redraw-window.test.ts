/**
 * A tmux `set-option` redraws EVERY client attached to the server
 * (`options_push_changes` → `server_redraw_client`), and each Codeman session is
 * one such client. That repaint arrives as ordinary PTY output. Before this
 * guard it restamped `lastActivityAt` on every session at once: measured live on
 * 2026-12-18, a single `set-option -t <own session> mouse off` moved 89 of 89
 * stamps to the same 20 ms, which flattens the sorted tab rail (and both home
 * screens) to tab order every time a session is created, suspended or has its
 * mouse mode toggled.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Session } from '../src/session.js';
import {
  TMUX_REDRAW_QUIET_MS,
  isTmuxOptionCommand,
  isTmuxRedrawQuiet,
  noteTmuxRedrawAll,
  resetTmuxRedrawWindow,
} from '../src/tmux-redraw-window.js';

type SessionInternals = { _handleTerminalOutput(data: string): void };

const OLD = 1_700_000_000_000;

/** A session whose stamp is old and whose boot settle window is over: steady state. */
function settledSession(): Session {
  const session = new Session({ workingDir: '/tmp', mode: 'claude', lastActivityAt: OLD } as ConstructorParameters<
    typeof Session
  >[0]);
  (session as unknown as { _wireActivitySettleUntil: number })._wireActivitySettleUntil = 0;
  return session;
}

const output = (session: Session, data: string) => (session as unknown as SessionInternals)._handleTerminalOutput(data);

afterEach(() => resetTmuxRedrawWindow());

describe('tmux redraw window', () => {
  it('opens for TMUX_REDRAW_QUIET_MS and closes after', () => {
    const now = 1_000_000;
    expect(isTmuxRedrawQuiet(now)).toBe(false);
    noteTmuxRedrawAll(now);
    expect(isTmuxRedrawQuiet(now + TMUX_REDRAW_QUIET_MS - 1)).toBe(true);
    expect(isTmuxRedrawQuiet(now + TMUX_REDRAW_QUIET_MS)).toBe(false);
  });

  it('a second note extends the window, an earlier one never shortens it', () => {
    noteTmuxRedrawAll(2_000_000);
    noteTmuxRedrawAll(1_000_000);
    expect(isTmuxRedrawQuiet(2_000_000 + TMUX_REDRAW_QUIET_MS - 1)).toBe(true);
  });
});

describe('isTmuxOptionCommand', () => {
  it.each([
    'tmux -L codeman set-option -t "codeman-52cfa75c" mouse off',
    'tmux -L codeman set-option -sa terminal-overrides ",*:Tc"',
    'tmux -L codeman set-option -g history-limit 50000 \\; new-session -ds "codeman-x" -c /tmp',
    'tmux -L codeman new-session -ds "codeman-x" -c /tmp \\; set-option -t "codeman-x" history-limit 50000',
    'tmux -L codeman set-option -p -t "codeman-x" remain-on-exit-format \'suspended\'',
    'tmux -L codeman set -s escape-time 0',
    'tmux -L codeman setw -g aggressive-resize on',
    'tmux -L codeman set-window-option -t x aggressive-resize on',
  ])('flags %s', (cmd) => {
    expect(isTmuxOptionCommand(cmd)).toBe(true);
  });

  it.each([
    'tmux -L codeman capture-pane -p -t "codeman-x"',
    'tmux -L codeman send-keys -t "codeman-x" -l "set-option is just text"',
    'tmux -L codeman list-panes -a -F "#{pane_dead}"',
    'tmux -L codeman show-options -g history-limit',
    'tmux -L codeman has-session -t "codeman-settings"',
  ])('leaves %s alone', (cmd) => {
    expect(isTmuxOptionCommand(cmd)).toBe(false);
  });
});

describe('wire activity stamp during a server-wide tmux redraw', () => {
  it('repaint output inside the window does not restamp the session', () => {
    const session = settledSession();
    noteTmuxRedrawAll();
    output(session, '\x1b[H\x1b[2Jrepaint of an idle pane');
    expect(session.lastActivityAt).toBe(OLD);
    expect(session.toState().lastActivityAt).toBe(OLD);
  });

  it('a real action still writes through the window', () => {
    const session = settledSession();
    noteTmuxRedrawAll();
    session.assignTask('t1');
    expect(session.lastActivityAt).toBeGreaterThan(OLD);
  });

  it('output after the window moves the stamp as before', () => {
    const session = settledSession();
    noteTmuxRedrawAll(Date.now() - TMUX_REDRAW_QUIET_MS - 1);
    output(session, 'real output');
    expect(session.lastActivityAt).toBeGreaterThan(OLD);
  });

  it('without any redraw, output stamps immediately (unchanged behaviour)', () => {
    const session = settledSession();
    output(session, 'real output');
    expect(session.lastActivityAt).toBeGreaterThan(OLD);
  });
});
