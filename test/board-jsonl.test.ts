/**
 * @fileoverview Review K4: a board JSONL append closes a torn last line and writes 0600.
 */

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendJsonl } from '../src/board/board-jsonl.js';

describe('appendJsonl', () => {
  it('creates the file 0600 in a 0700 directory', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'board-jsonl-')), 'neu');
    const f = join(dir, 'a.jsonl');
    appendJsonl(f, { a: 1 });
    expect(readFileSync(f, 'utf8')).toBe('{"a":1}\n');
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('a torn last line stays alone: the new line does not glue onto it', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'board-jsonl-')), 'b.jsonl');
    writeFileSync(f, '{"a":1}\n{"halb":');
    appendJsonl(f, { b: 2 });
    const lines = readFileSync(f, 'utf8').split('\n');
    expect(lines).toEqual(['{"a":1}', '{"halb":', '{"b":2}', '']);
  });
});
