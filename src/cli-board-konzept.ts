/**
 * @fileoverview The `--spieltyp`, `--kapitel` and `--interessant` values of `codeman agent board meilenstein-info`
 * (level concept, Auftrag L3; the server side is board-ms-konzept.ts). Pure: nothing here reads a file or calls the board.
 *
 *   --spieltyp 'Flucht'                          one line, at most 40 characters; '' empties it
 *   --kapitel '2|Stadtrand|Details …'            nr|name|details, split only at the FIRST TWO '|' (N2); nr empty or 0-99; '' empties it
 *   --interessant 'Satz|bild=<uuid>|m=600'       repeat, up to 6; fixed keys only at the END, first bild= then m= (N3); '' alone empties
 *
 * The metre limit (the route length) and whether `bild` is a copy of the point are the server's to judge.
 */

export interface KonzeptKapitelEingabe {
  nr?: number;
  name: string;
  details: string;
}
export interface KonzeptInteressantEingabe {
  text: string;
  m?: number;
  bild?: string;
}
export interface KonzeptEingabeCli {
  spieltyp?: string;
  /** null = empty the part. */
  kapitel?: KonzeptKapitelEingabe | null;
  interessant?: KonzeptInteressantEingabe[];
}

export const KONZEPT_CLI_METER_MAX = 100_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METER = /^m=(\d+(?:\.\d)?)$/;
const BILD = /^bild=(.+)$/;

export function parseSpieltyp(v: string | undefined): { spieltyp: string } | { error: string } | null {
  if (v === undefined) return null;
  const t = v.trim();
  if (t.length > 40) return { error: '--spieltyp: höchstens 40 Zeichen' };
  if (/[\n\t]/.test(t)) return { error: '--spieltyp: eine Zeile' };
  return { spieltyp: t };
}

export function parseKapitel(
  v: string | undefined
): { kapitel: KonzeptKapitelEingabe | null } | { error: string } | null {
  if (v === undefined) return null;
  if (!v.trim()) return { kapitel: null };
  const hint = `--kapitel ${v.slice(0, 40)}: so angeben: '2|Stadtrand|Details …' (Nummer 0-99 oder leer | Name | Details)`;
  const i = v.indexOf('|');
  if (i < 0) return { error: hint };
  const j = v.indexOf('|', i + 1);
  const nrText = v.slice(0, i).trim();
  const name = (j < 0 ? v.slice(i + 1) : v.slice(i + 1, j)).trim();
  const details = (j < 0 ? '' : v.slice(j + 1)).trim();
  let nr: number | undefined;
  if (nrText) {
    if (!/^\d{1,2}$/.test(nrText)) return { error: `${hint}; die Nummer ist eine ganze Zahl von 0 bis 99` };
    nr = Number(nrText);
  }
  if (!name) return { error: `${hint}; der Name fehlt` };
  if (name.length > 80) return { error: '--kapitel: Name höchstens 80 Zeichen' };
  if (/[\n\t]/.test(name)) return { error: '--kapitel: der Name ist eine Zeile' };
  if (details.length > 1000) return { error: '--kapitel: Details höchstens 1000 Zeichen' };
  return { kapitel: { ...(nr !== undefined ? { nr } : {}), name, details } };
}

export function parseInteressant(
  raw: string[] | undefined
): { interessant: KonzeptInteressantEingabe[] } | { error: string } | null {
  if (raw === undefined) return null;
  if (raw.length === 1 && !raw[0].trim()) return { interessant: [] };
  if (raw.length > 6) return { error: '--interessant: höchstens 6' };
  const out: KonzeptInteressantEingabe[] = [];
  for (const v of raw) {
    const felder = v.split('|').map((x) => x.trim());
    const hint = `--interessant ${v.slice(0, 40)}: so angeben: 'Ein Satz|bild=<Kopie-Id>|m=600' (Schlüssel nur am Ende, erst bild=, dann m=)`;
    const schluessel = (f: string | undefined) => !!f && /^(m|bild)=/.test(f);
    const rest = [...felder];
    let m: number | undefined;
    let bild: string | undefined;
    if (rest.length > 1 && rest[rest.length - 1].startsWith('m=')) {
      const mm = METER.exec(rest.pop() as string);
      if (!mm) return { error: `${hint} (m= so: 600 oder 70.5)` };
      m = Number(mm[1]);
      if (m > KONZEPT_CLI_METER_MAX)
        return { error: `--interessant ${v.slice(0, 40)}: m= von 0 bis ${KONZEPT_CLI_METER_MAX}` };
    }
    if (rest.length > 1 && rest[rest.length - 1].startsWith('bild=')) {
      const mb = BILD.exec(rest.pop() as string);
      if (!mb || !UUID.test(mb[1])) return { error: `${hint} (bild= ist die Kopie-Id, eine uuid)` };
      bild = mb[1].toLowerCase();
    }
    // A key field left in front of the end (wrong order, twice) is a mistake, not part of the sentence.
    if (rest.length > 1 && schluessel(rest[rest.length - 1])) return { error: hint };
    const text = rest.join('|').trim();
    if (!text) return { error: `${hint}; der Satz fehlt` };
    if (text.length > 200) return { error: '--interessant: Satz höchstens 200 Zeichen' };
    if (/[\n\t]/.test(text)) return { error: '--interessant: der Satz ist eine Zeile' };
    if (out.some((x) => x.text === text))
      return {
        error: `--interessant: derselbe Satz steht zweimal ("${text.slice(0, 40)}"), jeder Höhepunkt nur einmal`,
      };
    out.push({ text, ...(m !== undefined ? { m } : {}), ...(bild ? { bild } : {}) });
  }
  return { interessant: out };
}

/** All three options at once: the parts the call names, or the first error. Null when none is given. */
export function parseKonzeptOptionen(o: {
  spieltyp?: string;
  kapitel?: string;
  interessant?: string[];
}): KonzeptEingabeCli | { error: string } | null {
  const s = parseSpieltyp(o.spieltyp);
  if (s && 'error' in s) return s;
  const k = parseKapitel(o.kapitel);
  if (k && 'error' in k) return k;
  const i = parseInteressant(o.interessant);
  if (i && 'error' in i) return i;
  if (!s && !k && !i) return null;
  return {
    ...(s ? { spieltyp: (s as { spieltyp: string }).spieltyp } : {}),
    ...(k ? { kapitel: (k as { kapitel: KonzeptKapitelEingabe | null }).kapitel } : {}),
    ...(i ? { interessant: (i as { interessant: KonzeptInteressantEingabe[] }).interessant } : {}),
  };
}
