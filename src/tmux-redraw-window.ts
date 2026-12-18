/**
 * @fileoverview Server-wide tmux redraw window.
 *
 * Any tmux `set-option` (server, session, window or pane scope alike) ends in
 * `options_push_changes()`, which redraws EVERY client attached to the server.
 * Each Codeman session is one such client, so the repaint reaches every PTY as
 * ordinary output, and `Session._markActivity()` would restamp the wire
 * `lastActivityAt` of all of them within the same few milliseconds. That stamp
 * is what the sorted tab rail and both home screens order quiet sessions by;
 * measured live (2026-12-18) one `set-option -t <one session> mouse off` moved
 * 89 of 89 stamps to the same instant, flattening the order to tab order.
 *
 * TmuxManager notes the window around every option command it runs
 * (`isTmuxOptionCommand`); Session holds its wire stamp while the window is
 * open unless the activity is a real action (input, task, respawn). The
 * private idle clock is untouched.
 *
 * Module state, not per-instance: the redraw hits every session on the
 * server regardless of which TmuxManager issued the command.
 */

/**
 * How long after an option command its redraw is expected. The repaint itself
 * lands within milliseconds of tmux running the command; the margin covers a
 * loaded host (the note is taken both before and after the exec). A turn that
 * really ends inside the window keeps a stamp at most this much too early.
 */
export const TMUX_REDRAW_QUIET_MS = 3000;

let quietUntil = 0;

/** Open (or extend) the window: a server-wide redraw is about to happen or just did. */
export function noteTmuxRedrawAll(now: number = Date.now()): void {
  quietUntil = Math.max(quietUntil, now + TMUX_REDRAW_QUIET_MS);
}

/** True while output may be a redraw rather than the pane's own activity. */
export function isTmuxRedrawQuiet(now: number = Date.now()): boolean {
  return now < quietUntil;
}

/** Tests only. */
export function resetTmuxRedrawWindow(): void {
  quietUntil = 0;
}

// The tmux binary and its global flags (`tmux -L codeman`, `tmux -L 'name'`),
// then the first command; further commands follow a `\;` separator.
const TMUX_PREFIX = /^\s*tmux(?:\s+-[A-Za-z]\s+\S+)*\s+/;
const COMMAND_SEPARATOR = /\s+\\?;\s+/;
const OPTION_COMMAND_WORD = /^(?:set-option|set-window-option|setw|set)\s/;

/**
 * Does this shell command run a tmux option command? Looks at the command word
 * of every command in a `\;` chain, so `send-keys -l "set-option"` does not count.
 */
export function isTmuxOptionCommand(cmd: string): boolean {
  const prefix = TMUX_PREFIX.exec(cmd);
  if (!prefix) return false;
  return cmd
    .slice(prefix[0].length)
    .split(COMMAND_SEPARATOR)
    .some((part) => OPTION_COMMAND_WORD.test(part.trimStart()));
}
