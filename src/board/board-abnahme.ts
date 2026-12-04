/**
 * @fileoverview The matrix "Abgenommener Stand" of an area (downstream, Randalix fork; fahrzeug-abnahme-plan.md and its Nachträge). Pure:
 * one ROW per top point of the area (a MILESTONE with no parent in the area), one COLUMN per check point. A check point is a child point
 * (`eltern` = the top point) whose key is `<top key>-<name>`; the column is `<name>`. Nothing in here names an area or a kind of thing:
 * the order of the columns is the option `abnahme.spalten` of the area (`uebersicht: "abnahme"` in board.json, set by a script), else the
 * tree's order of first appearance.
 *
 * A cell is read from the look stage of the CHILD point only (`stufe`, `aktuell`, `abnahme` of board-ms-look.ts; the stage of the top point
 * itself is never read): a valid approval of Joe wins (its picture, "abgenommen", Joe's day); a newer candidate after it is named
 * ("neuer Kandidat vom …"); else a candidate; else open. A top point without that child point has the cell "gilt nicht" (not counted).
 * The three numbers count what the cells show. A top point with no check point at all gets no row and is named below.
 */
import type { Punkt } from './board-punkte.js';
import type { LookEintrag, LookStand } from './board-ms-look.js';

/** `abnahme.spalten` in board.json: at most this many column names. */
export const MAX_ABNAHME_SPALTEN = 12;
/** A column name: the part of a child point's key behind `<parent>-`. */
export const ABNAHME_SPALTE_RE = /^[a-z0-9_-]{1,32}$/;

export type ZellenStand = 'abgenommen' | 'kandidat' | 'offen';

export interface AbnahmeZelle {
  /** The column: the key part behind `<top key>-` (never just "look": that word is only ever a column's name). */
  pruefpunkt: string;
  /** False: the top point has no such child point ("gilt nicht"). */
  gilt: boolean;
  /** `gilt: false`: the key the child point would have (for the tooltip). */
  erwartet?: string;
  /** `gilt`: the child point's key and name (the name is for the tooltip). */
  key?: string;
  name?: string;
  /** What the cell shows. */
  zeigt?: ZellenStand;
  /** The look stage of the child point (`stufe` and `abnahme` are the look's, as board-ms-look.ts names them). */
  stufe?: LookStand['stufe'];
  abnahme?: LookEintrag | null;
  aktuell?: LookEintrag | null;
  /** The copy id of the picture shown, or null (no picture: "noch kein Bild"). */
  bild?: string | null;
  /** The day shown: Joe's day of the approval, else the day of the newest picture; null without a picture. */
  datum?: string | null;
  /** An approval stands and a newer candidate came after it: its day and picture. */
  neuerKandidat?: { at: string; bild: string | null } | null;
  /** Until when Joe may still take the approval back (null: not any more). */
  rueckgaengigBis?: string | null;
}

export interface AbnahmeMatrix {
  bereich: string;
  spalten: { pruefpunkt: string }[];
  zeilen: { auto: { key: string; name: string }; zellen: AbnahmeZelle[] }[];
  zahlen: { abgenommen: number; kandidat: number; offen: number };
  hinweise: {
    /** Child points whose key does not begin with `<top key>-`: not a column, named here (nothing is dropped quietly). */
    fremdeKinder: { auto: string; key: string }[];
    /** Top points without any check point: no row. */
    ohnePruefpunkte: { key: string; name: string }[];
    /** More than `MAX_ABNAHME_SPALTEN` columns: the NAMES of those left out, in the order of the option or the tree (the first ones stand). */
    spaltenGekappt: string[];
  };
  /** False: the area's page has no look stage, so nothing here can be a candidate or approved. */
  lookStufe: boolean;
}

export interface AbnahmeEingabe {
  bereich: string;
  punkte: readonly Pick<Punkt, 'key' | 'name' | 'art' | 'bereich' | 'eltern'>[];
  /** The option `spalten` of the block (validated by `seiteOf`), if the area names one. */
  spalten?: readonly string[];
  /** The look stage of a child point; null when the area's page has no look stage. */
  look: (key: string) => LookStand | null;
}

const OFFEN: Pick<LookStand, 'stufe' | 'aktuell' | 'abnahme' | 'rueckgaengigBis'> = {
  stufe: 'offen',
  aktuell: null,
  abnahme: null,
  rueckgaengigBis: null,
};

/** One cell from the look stage of the child point (W3: `abnahme` first, then the stage). */
export function zelleAusLook(pruefpunkt: string, key: string, name: string, stand: LookStand | null): AbnahmeZelle {
  const s = stand ?? OFFEN;
  const base = { pruefpunkt, gilt: true, key, name, stufe: s.stufe, abnahme: s.abnahme, aktuell: s.aktuell } as const;
  if (s.abnahme) {
    const neu = s.aktuell && s.aktuell.id !== s.abnahme.id && s.aktuell.stufe === 'kandidat' ? s.aktuell : null;
    return {
      ...base,
      zeigt: 'abgenommen',
      bild: s.abnahme.bild ?? null,
      datum: s.abnahme.at,
      neuerKandidat: neu ? { at: neu.at, bild: neu.bild ?? null } : null,
      rueckgaengigBis: s.rueckgaengigBis,
    };
  }
  if (s.stufe === 'kandidat')
    return {
      ...base,
      zeigt: 'kandidat',
      bild: s.aktuell?.bild ?? null,
      datum: s.aktuell?.bild ? s.aktuell.at : null,
      neuerKandidat: null,
      rueckgaengigBis: null,
    };
  return {
    ...base,
    zeigt: 'offen',
    bild: s.aktuell?.bild ?? null,
    datum: s.aktuell?.bild ? s.aktuell.at : null,
    neuerKandidat: null,
    rueckgaengigBis: null,
  };
}

/** The matrix of an area. */
export function abnahmeMatrix(inp: AbnahmeEingabe): AbnahmeMatrix {
  const imBereich = inp.punkte.filter((p) => p.bereich === inp.bereich);
  const keysImBereich = new Set(imBereich.map((p) => p.key));
  // A top point (a row): a MILESTONE of the area whose parent is no point of the area (none, or one that lies elsewhere).
  const oben = imBereich.filter((p) => p.art === 'meilenstein' && (!p.eltern || !keysImBereich.has(p.eltern)));
  const hinweise: AbnahmeMatrix['hinweise'] = { fremdeKinder: [], ohnePruefpunkte: [], spaltenGekappt: [] };
  const rohZeilen: { auto: { key: string; name: string }; kinder: Map<string, { key: string; name: string }> }[] = [];
  const erscheinung: string[] = [];
  for (const a of oben) {
    const kinder = new Map<string, { key: string; name: string }>();
    for (const k of inp.punkte) {
      if (k.eltern !== a.key) continue;
      // A check point is a SUB-POINT; any other child (another kind, or a key without the `<top>-` prefix) is no column and is named.
      const rest = k.key.startsWith(`${a.key}-`) ? k.key.slice(a.key.length + 1) : '';
      if (k.art !== 'unterpunkt' || !ABNAHME_SPALTE_RE.test(rest)) {
        hinweise.fremdeKinder.push({ auto: a.key, key: k.key });
        continue;
      }
      if (!kinder.has(rest)) kinder.set(rest, { key: k.key, name: k.name });
      if (!erscheinung.includes(rest)) erscheinung.push(rest);
    }
    if (!kinder.size) hinweise.ohnePruefpunkte.push({ key: a.key, name: a.name });
    else rohZeilen.push({ auto: { key: a.key, name: a.name }, kinder });
  }
  // The columns: those the option names first (only those that exist: empty columns are hidden), the others behind in the tree's order.
  const vorhanden = new Set(erscheinung);
  const gewollt = (inp.spalten ?? []).filter((s) => vorhanden.has(s));
  const alle = [...gewollt, ...erscheinung.filter((s) => !gewollt.includes(s))];
  const spalten = alle.slice(0, MAX_ABNAHME_SPALTEN);
  hinweise.spaltenGekappt = alle.slice(MAX_ABNAHME_SPALTEN);
  const zahlen = { abgenommen: 0, kandidat: 0, offen: 0 };
  const zeilen = rohZeilen.map((z) => ({
    auto: z.auto,
    zellen: spalten.map((sp): AbnahmeZelle => {
      const k = z.kinder.get(sp);
      if (!k) return { pruefpunkt: sp, gilt: false, erwartet: `${z.auto.key}-${sp}` };
      const zelle = zelleAusLook(sp, k.key, k.name, inp.look(k.key));
      zahlen[zelle.zeigt!]++;
      return zelle;
    }),
  }));
  return {
    bereich: inp.bereich,
    spalten: spalten.map((pruefpunkt) => ({ pruefpunkt })),
    zeilen,
    zahlen,
    hinweise,
    lookStufe: true,
  };
}
