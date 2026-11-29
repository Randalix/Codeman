/**
 * @fileoverview One line appended to a board JSONL file (downstream, Randalix fork; Review K4).
 *
 * The directory is 0700 and the file 0600 (only Joe's user reads the board). A last line torn
 * by a crash (no trailing newline) is closed first, so the new line never glues onto it and the
 * readers, which skip a line they cannot parse, only lose the torn one.
 */

import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';

export function appendJsonl(file: string, row: unknown): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${endetOffen(file) ? '\n' : ''}${JSON.stringify(row)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'a',
  });
}

/** Whether the file exists, is not empty and its last byte is not a newline. */
function endetOffen(file: string): boolean {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return false;
  }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return false;
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } finally {
    closeSync(fd);
  }
}
