/**
 * @fileoverview Text Joe reads on the board (an approval request's "what changes for you" and
 * "what you should do"): everyday words only. `jargonIn` names the words that look technical, so
 * the CLI and the server refuse them unless the agent overrides (`--trotzdem`, marked on the board).
 */

const PATTERNS: RegExp[] = [
  // Commit hashes: 7+ hex with at least one digit and one letter.
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/gi,
  // Paths and branches: a/b, ./x, ~/x, /abs/path, feat/…
  /(?:^|[\s(„"'])((?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]+)*|[\w.@-]+\/[\w.@/-]+)/g,
  // File names with a technical extension.
  /\b[\w-]+\.(?:ts|tsx|js|mjs|cjs|jsx|json|ya?ml|toml|md|sh|py|rs|go|c|h|cpp|hpp|css|html|log|txt|png|jpe?g|webp|gif|mp4|webm|svg|glsl|wgsl|lock|cfg|conf|ini|env)\b/gi,
  // Test names.
  /\b[\w-]+\.(?:test|spec)\b|\btest_\w+|\b\w+_test\b/gi,
  // snake_case and SCREAMING_CASE identifiers.
  /\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/g,
  // camelCase / PascalCase with an inner capital (renderFlow, BoardStore).
  /\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b/g,
  // Command-line options.
  /(?:^|\s)(--?[a-z][\w-]*)/g,
  // Code and function calls.
  /`[^`]+`|\b\w+\(\)/g,
];

/** The technical-looking words in `text` (unique, in order, at most 8). */
export function jargonIn(text: string): string[] {
  const out: string[] = [];
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const w = (m[1] ?? m[0]).trim();
      // "und/oder", "Tag/Nacht": two plain words are everyday German, not a path.
      if (/^[a-zäöüß]+\/[a-zäöüß]+$/i.test(w)) continue;
      if (w && !out.includes(w)) out.push(w);
    }
  }
  // "sky_shader.wgsl" also matches as "sky_shader": name the longer one only.
  return out.filter((w) => !out.some((o) => o !== w && o.includes(w))).slice(0, 8);
}

export const MAX_AENDERUNG_CHARS = 80;
export const MAX_FRAGE_CHARS = 300;
export const MAX_TECHNIK_CHARS = 500;

/** Shape rules for a request (before jargon): the reason in German, or null. */
export function anfrageProblem(aenderung: unknown, frage: unknown, technik: unknown): string | null {
  if (typeof aenderung !== 'string' || !aenderung.trim()) return 'Was ändert sich für Joe (--aenderung) fehlt';
  if (aenderung.trim().length > MAX_AENDERUNG_CHARS)
    return `--aenderung hat ${aenderung.trim().length} Zeichen, höchstens ${MAX_AENDERUNG_CHARS}`;
  if (/[\n\t]/.test(aenderung.trim())) return '--aenderung muss eine Zeile sein';
  if (typeof frage !== 'string' || !frage.trim()) return 'Was Joe tun soll (--frage) fehlt';
  const f = frage.trim();
  if (f.length > MAX_FRAGE_CHARS) return `--frage hat ${f.length} Zeichen, höchstens ${MAX_FRAGE_CHARS}`;
  if (/[\n\t]/.test(f)) return '--frage muss eine Zeile sein';
  if (!f.endsWith('?') || f.indexOf('?') !== f.length - 1) return '--frage muss genau eine Frage sein (ein ? am Ende)';
  if (technik !== undefined && (typeof technik !== 'string' || technik.length > MAX_TECHNIK_CHARS))
    return `--technik höchstens ${MAX_TECHNIK_CHARS} Zeichen`;
  return null;
}
