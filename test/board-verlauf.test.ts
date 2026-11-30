/**
 * @fileoverview The history of a point (vertrag-punktseite.md §3–§5, §12, §13; Punkt-Seite P1,
 * Test 1): entries from every source with a strict "who", cards by milestone/relation/ancestor,
 * filter and cursor, "veraltet?", the chain "abgelöst durch", shortening.
 */

import { describe, expect, it } from 'vitest';
import type { BoardEntry } from '../src/board/board-store.js';
import type { Entscheid } from '../src/board/board-entscheide.js';
import type { MsInfoEntry } from '../src/board/board-ms-info.js';
import type { Beziehung, Punkt, PunktZeile, StimmtZeile } from '../src/board/board-punkte.js';
import type { OrdnungZeile } from '../src/board/board-ordnung.js';
import {
  deriveVerlauf,
  entscheidZeit,
  kurz,
  tagesendeBerlin,
  verlaufAbfrage,
  verlaufSeite,
  type VerlaufQuellen,
} from '../src/board/board-verlauf.js';

const W = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '33333333-3333-4333-8333-333333333333';
const T4 = '44444444-4444-4444-8444-444444444444';
const FELDER = [
  { key: 'verkehr', label: 'Verkehr' },
  { key: 'polizei', label: 'Polizei' },
  { key: 'ziel', label: 'Ziel' },
];

const punkt = (key: string, eltern: string | null = null, bereich: string | null = 'level'): Punkt => ({
  key,
  art: 'meilenstein',
  name: key,
  bereich,
  eltern,
  ort: null,
  zustand: null,
  autor: null,
  quelle: null,
  ts: null,
  aus: 'punkte',
  thema: false,
  alias: [],
  joe: [],
});

const info = (
  id: string,
  ts: string,
  felder: Record<string, string>,
  extra: Partial<MsInfoEntry> = {}
): MsInfoEntry => ({
  v: 1,
  art: 'info',
  id,
  ts,
  projekt: 'neon',
  key: 'lv-07',
  felder,
  refs: [],
  autor: W,
  ...extra,
});

const ent = (id: string, ts: string, bezug: string[], extra: Partial<Entscheid> = {}): Entscheid => ({
  id,
  ts,
  datum: null,
  wortlaut: `Satz ${id}`,
  art: 'entscheidung',
  quelle: 'mailbox:x',
  bezug,
  bezugVorschlag: [],
  erfasstVon: W,
  belegt: true,
  herkunft: 'session',
  ...extra,
});

let n = 0;
const eintrag = (task: string, station: string, ts: string, extra: Partial<BoardEntry> = {}): BoardEntry =>
  ({
    v: 1,
    id: `e${String(++n).padStart(4, '0')}`,
    ts,
    task,
    station,
    text: `${station} ${n}`,
    refs: [],
    autor: W,
    ...extra,
  }) as BoardEntry;

const bez = (id: string, von: string, nach: string, extra: Partial<Beziehung> = {}): Beziehung => ({
  id,
  ts: '2026-11-10T10:00:00.000Z',
  von,
  nach,
  art: 'bezieht_sich_auf',
  herkunft: 'agent',
  quelle: null,
  warum: null,
  autor: W,
  bestaetigt: null,
  ...extra,
});

function quellen(over: Partial<VerlaufQuellen> & { protokolle?: Record<string, BoardEntry[]> } = {}): VerlaufQuellen {
  const protokolle = over.protokolle ?? {};
  return {
    key: 'lv-07',
    punkte: [punkt('lv-6-10'), punkt('lv-07', 'lv-6-10'), punkt('lv-08', 'lv-6-10'), punkt('lv-07-kran', 'lv-07')],
    felder: FELDER,
    msInfo: [],
    entscheide: [],
    beziehungen: [],
    karten: [],
    protokoll: (t) => protokolle[t] ?? [],
    punktZeilen: [],
    stimmt: [],
    ordnung: [],
    ...over,
  };
}

describe('Verlauf eines Punkts', () => {
  it('ms-info: one entry per field set, emptied = "", same value = unveraendert; Joe sentence never as words', () => {
    const v = deriveVerlauf(
      quellen({
        msInfo: [
          info('m1', '2026-11-01T10:00:00.000Z', { verkehr: 'dicht', polizei: 'zwei' }, { joe: 'Für Joe' }),
          info('m2', '2026-11-02T10:00:00.000Z', { verkehr: 'dicht', polizei: '' }, { refs: [{} as never] }),
        ],
      })
    );
    const by = (id: string) => v.eintraege.find((e) => e.id === id);
    expect(by('ms:m1#verkehr')).toMatchObject({ art: 'feld', feld: 'verkehr', text: 'dicht', joeKlick: false });
    expect(by('ms:m1#verkehr')?.unveraendert).toBeUndefined();
    expect(by('ms:m2#verkehr')).toMatchObject({ unveraendert: true });
    expect(by('ms:m2#polizei')).toMatchObject({ feld: 'polizei', text: '' });
    expect(by('ms:m1#joe')).toMatchObject({ art: 'joe-satz', joeKlick: false });
    expect(by('ms:m1#joe')?.erfasst).toBeUndefined();
    expect(by('ms:m2#bilder')).toMatchObject({ art: 'bilder', text: '1 Bild' });
    expect(by('ms:m1#verkehr')?.wer).toEqual({ name: 'welt-w2', session: W.session });
    // Not under "worte": the Joe sentence is a sentence for Joe.
    const worte = verlaufSeite(v.eintraege, { filter: ['worte'], limit: 500, vor: null });
    expect(worte.eintraege).toHaveLength(0);
  });

  it('Herkunft: browser click = joeKlick; api click and click without origin are not; entscheid is erfasst; import automatisch', () => {
    const v = deriveVerlauf(
      quellen({
        karten: [{ task: T1, meilenstein: 'lv-07' }],
        protokolle: {
          [T1]: [
            eintrag(T1, 'abnahme', '2026-11-03T10:00:00.000Z', { autor: null, klick: { quelle: 'browser-ui' } }),
            eintrag(T1, 'nachbessern', '2026-11-03T11:00:00.000Z', { autor: null, klick: { quelle: 'api' } }),
            eintrag(T1, 'abnahme', '2026-11-03T12:00:00.000Z', { autor: null }),
            eintrag(T1, 'kommentar', '2026-11-03T13:00:00.000Z', { autor: null, klick: { quelle: 'browser-ui' } }),
            eintrag(T1, 'kommentar', '2026-11-03T14:00:00.000Z', { klick: { quelle: 'browser-ui' } }),
          ],
        },
        entscheide: [
          ent('d1', '2026-11-04T10:00:00.000Z', ['punkt:lv-07']),
          ent('d2', '2026-11-04T11:00:00.000Z', ['ms:lv-07'], { herkunft: 'import', erfasstVon: null, belegt: false }),
        ],
        stimmt: [
          {
            v: 1,
            ts: '2026-11-05T10:00:00.000Z',
            knoten: 'punkt:lv-07',
            nutzer: 'joe',
            fassung: 'm1',
            quelle: 'browser-ui',
          },
          { v: 1, ts: '2026-11-05T11:00:00.000Z', knoten: 'punkt:lv-07', nutzer: 'joe', fassung: 'm1' },
          {
            v: 1,
            ts: '2026-11-05T12:00:00.000Z',
            knoten: 'punkt:lv-08',
            nutzer: 'joe',
            fassung: 'm1',
            quelle: 'browser-ui',
          },
        ] as StimmtZeile[],
      })
    );
    const k = v.eintraege.filter((e) => e.task === T1 && e.art !== 'entscheid');
    expect(k.map((e) => [e.station, e.joeKlick])).toEqual([
      ['kommentar', false],
      ['kommentar', true],
      ['abnahme', false],
      ['nachbessern', false],
      ['abnahme', true],
    ]);
    expect(k.every((e) => e.ueber === `karte:${T1}`)).toBe(true);
    const d1 = v.eintraege.find((e) => e.id === 'entscheid:d1')!;
    expect(d1).toMatchObject({ erfasst: true, joeKlick: false, automatisch: false, belegt: true });
    expect(v.eintraege.find((e) => e.id === 'entscheid:d2')).toMatchObject({ automatisch: true, wer: null });
    const st = v.eintraege.filter((e) => e.art === 'stimmt');
    expect(st.map((e) => [e.text, e.joeKlick])).toEqual([
      ['Stimmt so (ohne Herkunft)', false],
      ['Stimmt so', true],
    ]);
  });

  it('Review Eltern-Bereich K1: a parent of another area (or a loop above) brings no sammel cards, as in the tree', () => {
    const karten = [{ task: T3, meilenstein: 'lv-6-10' }];
    const protokolle = { [T3]: [eintrag(T3, 'erledigt', '2026-11-01T12:00:00.000Z')] };
    const fremd = deriveVerlauf(
      quellen({
        punkte: [punkt('lv-6-10'), punkt('lv-07', 'lv-6-10', 'autos')],
        bereiche: ['level', 'autos'],
        karten,
        protokolle,
      })
    );
    expect(fremd.eintraege.some((e) => e.task === T3)).toBe(false);
    // An area the project does not know is ignored, as in the tree: the parent counts.
    const unbekannt = deriveVerlauf(
      quellen({ punkte: [punkt('lv-6-10'), punkt('lv-07', 'lv-6-10', 'weg')], bereiche: ['level'], karten, protokolle })
    );
    expect(unbekannt.eintraege.find((e) => e.task === T3)?.ueber).toBe('sammel:lv-6-10');
    const kreis = deriveVerlauf(
      quellen({
        punkte: [punkt('lv-6-10', 'lv-x'), punkt('lv-x', 'lv-6-10'), punkt('lv-07', 'lv-6-10')],
        karten,
        protokolle,
      })
    );
    expect(kreis.eintraege.some((e) => e.task === T3)).toBe(false);
  });

  it('Karten: by milestone, by a relation in force, by an ancestor (sammel, not by key); a proposal does not attach', () => {
    const v = deriveVerlauf(
      quellen({
        karten: [
          { task: T1, meilenstein: 'lv-07' },
          { task: T2, meilenstein: null },
          { task: T3, meilenstein: 'lv-6-10' },
          { task: T4, meilenstein: 'lv-08' },
        ],
        beziehungen: [
          bez('b1', `karte:${T2}`, 'punkt:lv-07'),
          bez('b2', `karte:${T4}`, 'punkt:lv-07', { herkunft: 'vorschlag' }),
        ],
        protokolle: {
          [T1]: [eintrag(T1, 'plan', '2026-11-01T10:00:00.000Z')],
          [T2]: [eintrag(T2, 'zuweisung', '2026-11-01T11:00:00.000Z')],
          [T3]: [eintrag(T3, 'erledigt', '2026-11-01T12:00:00.000Z')],
          [T4]: [eintrag(T4, 'plan', '2026-11-01T13:00:00.000Z')],
        },
      })
    );
    const ueber = Object.fromEntries(v.eintraege.filter((e) => e.task).map((e) => [e.task, e.ueber]));
    expect(ueber).toEqual({ [T1]: `karte:${T1}`, [T2]: `karte:${T2}`, [T3]: 'sammel:lv-6-10' });
    // An area or the project is no point: a card of the area root never comes along.
    const ohne = deriveVerlauf(
      quellen({
        punkte: [punkt('lv-07')],
        karten: [{ task: T3, meilenstein: 'lv-6-10' }],
        protokolle: { [T3]: [eintrag(T3, 'plan', '2026-11-01T12:00:00.000Z')] },
      })
    );
    expect(ohne.eintraege).toHaveLength(0);
  });

  it('Karten: at most 50 entries per card, no agent notes or tools; abnahme only once (from the protocol)', () => {
    const p: BoardEntry[] = [];
    for (let i = 0; i < 70; i++)
      p.push(eintrag(T1, 'kommentar', `2026-11-01T10:${String(i).padStart(2, '0')}:00.000Z`));
    p.push(eintrag(T1, 'befund', '2026-11-02T10:00:00.000Z'));
    p.push(eintrag(T1, 'notiz', '2026-11-02T10:01:00.000Z'));
    p.push(eintrag(T1, 'abnahme', '2026-11-02T10:02:00.000Z', { autor: null, klick: { quelle: 'browser-ui' } }));
    const v = deriveVerlauf(quellen({ karten: [{ task: T1, meilenstein: 'lv-07' }], protokolle: { [T1]: p } }));
    expect(v.eintraege).toHaveLength(50);
    expect(v.eintraege.some((e) => e.station === 'befund' || e.station === 'notiz')).toBe(false);
    expect(v.eintraege.filter((e) => e.station === 'abnahme')).toHaveLength(1);
  });

  it('BK db786f62: an edit of the card keeps the older text in the history; a verdict counts as a click', () => {
    const p: BoardEntry[] = [
      eintrag(T1, 'bearbeitet', '2026-11-03T10:00:00.000Z', {
        text: 'text',
        bearbeitet: { text: 'Neuer Text', alt: { text: 'Alter Text' } },
      }),
      eintrag(T1, 'bearbeitet', '2026-11-03T11:00:00.000Z', {
        text: 'titel, abt',
        bearbeitet: { titel: 'Neu', abt: 'level', alt: { titel: 'Alt', abt: 'welt' } },
      }),
      eintrag(T1, 'urteil', '2026-11-03T12:00:00.000Z', {
        autor: null,
        text: 'p1 nachbessern',
        urteil: { punkt: 'p1', wert: 'nachbessern' },
        klick: { quelle: 'browser-ui' },
      }),
    ];
    const v = deriveVerlauf(quellen({ karten: [{ task: T1, meilenstein: 'lv-07' }], protokolle: { [T1]: p } }));
    const b = v.eintraege.filter((e) => e.station === 'bearbeitet').map((e) => e.text);
    expect(b).toEqual(
      expect.arrayContaining([
        'Text geändert. Vorher: „Alter Text“',
        'Titel geändert. Vorher: „Alt“ · Abteilung welt → level',
      ])
    );
    expect(v.eintraege.find((e) => e.station === 'urteil')).toMatchObject({ art: 'klick', joeKlick: true });
  });

  it('K4: more than 50 cards → the 50 most recently changed, gekuerzt', () => {
    const karten = Array.from({ length: 55 }, (_, i) => ({
      task: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`,
      meilenstein: 'lv-07',
    }));
    const protokolle = Object.fromEntries(
      karten.map((k, i) => [
        k.task,
        [
          eintrag(
            k.task,
            'plan',
            `2026-11-${String(1 + (i % 28)).padStart(2, '0')}T${String(10 + Math.floor(i / 28)).padStart(2, '0')}:00:00.000Z`
          ),
        ],
      ])
    );
    const v = deriveVerlauf(quellen({ karten, protokolle }));
    expect(v.gekuerzt).toBe(true);
    expect(new Set(v.eintraege.map((e) => e.task)).size).toBe(50);
    expect(deriveVerlauf(quellen({ karten: karten.slice(0, 50), protokolle })).gekuerzt).toBe(false);
    // Review P1 K1: with a cheap change time only the 50 newest protocols are read.
    const gelesen: string[] = [];
    const w = deriveVerlauf(
      quellen({
        karten,
        protokoll: (t) => (gelesen.push(t), protokolle[t] ?? []),
        geaendert: (t) => karten.findIndex((k) => k.task === t),
      })
    );
    expect(gelesen).toHaveLength(50);
    expect(new Set(w.eintraege.map((e) => e.task))).toEqual(new Set(karten.slice(5).map((k) => k.task)));
  });

  it('Abfrage: art filter, stable cursor over a line with three fields (same ts, id second), limit', () => {
    const v = deriveVerlauf(
      quellen({
        msInfo: [
          info('m1', '2026-11-01T10:00:00.000Z', { verkehr: 'a', polizei: 'b', ziel: 'c' }),
          info('m2', '2026-11-02T10:00:00.000Z', { verkehr: 'x' }),
        ],
        entscheide: [ent('d1', '2026-11-01T10:00:00.000Z', ['punkt:lv-07'])],
        karten: [{ task: T1, meilenstein: 'lv-07' }],
        protokolle: { [T1]: [eintrag(T1, 'plan', '2026-11-03T10:00:00.000Z')] },
      })
    );
    const alle: string[] = [];
    let vor: { ts: string; id: string } | null = null;
    for (let i = 0; i < 10; i++) {
      const s = verlaufSeite(v.eintraege, { filter: [], limit: 2, vor });
      alle.push(...s.eintraege.map((e) => e.id));
      if (!s.weiter) break;
      const [ts, id] = s.weiter.split('|');
      vor = { ts, id };
    }
    expect(alle).toEqual(v.eintraege.map((e) => e.id));
    expect(new Set(alle).size).toBe(6);
    expect(alle.slice(2, 6)).toEqual(['ms:m1#ziel', 'ms:m1#verkehr', 'ms:m1#polizei', 'entscheid:d1']);
    const ents = verlaufSeite(v.eintraege, { filter: ['entscheidungen'], limit: 500, vor: null });
    expect(ents.eintraege.map((e) => e.id)).toEqual(['entscheid:d1']);
    const arbeit = verlaufSeite(v.eintraege, { filter: ['arbeit', 'entscheidungen'], limit: 500, vor: null });
    expect(arbeit.gesamt).toBe(2);
    const texte = verlaufSeite(v.eintraege, { filter: ['texte'], limit: 500, vor: null });
    expect(texte.eintraege.every((e) => e.art === 'feld')).toBe(true);
  });

  it('verlaufAbfrage: defaults, limit 1..500, unknown art and bad cursor refused', () => {
    expect(verlaufAbfrage({})).toEqual({ filter: [], limit: 100, vor: null });
    expect(verlaufAbfrage({ limit: '500' })).toMatchObject({ limit: 500 });
    for (const limit of ['0', '501', '-1', 'x', '1.5']) expect(verlaufAbfrage({ limit })).toHaveProperty('error');
    expect(verlaufAbfrage({ art: 'worte,texte' })).toMatchObject({ filter: ['worte', 'texte'] });
    expect(verlaufAbfrage({ art: 'worte,quatsch' })).toHaveProperty('error');
    expect(verlaufAbfrage({ vor: '2026-11-01T10:00:00.000Z|ms:m1#ziel' })).toMatchObject({
      vor: { ts: '2026-11-01T10:00:00.000Z', id: 'ms:m1#ziel' },
    });
    for (const vor of ['x', '2026-11-01|ms:a', '2026-11-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z|']) {
      expect(verlaufAbfrage({ vor })).toHaveProperty('error');
    }
  });

  describe('veraltet?', () => {
    const felder = [
      info('m1', '2026-11-10T10:00:00.000Z', { verkehr: 'dicht', polizei: 'zwei', ziel: '' }),
      info('m2', '2026-11-12T10:00:00.000Z', { polizei: 'drei' }),
    ];

    it('a field-precise decision marks only its field; a point-wide one every older field; a gap never', () => {
      const v = deriveVerlauf(
        quellen({ msInfo: felder, entscheide: [ent('d1', '2026-11-11T10:00:00.000Z', ['punkt:lv-07#verkehr'])] })
      );
      expect(v.veraltet).toEqual([
        expect.objectContaining({ feld: 'verkehr', feldgenau: true, durch: expect.objectContaining({ id: 'd1' }) }),
      ]);
      expect(v.eintraege.find((e) => e.id === 'entscheid:d1')).toMatchObject({ feld: 'verkehr' });
      const w = deriveVerlauf(
        quellen({ msInfo: felder, entscheide: [ent('d2', '2026-11-11T10:00:00.000Z', ['ms:lv-07'])] })
      );
      // polizei was written after d2; ziel is a gap.
      expect(w.veraltet.map((x) => [x.feld, x.feldgenau])).toEqual([['verkehr', false]]);
    });

    it('proposals and unconfirmed decisions do not count; a field written again (also unchanged) clears it', () => {
      const v = deriveVerlauf(
        quellen({
          msInfo: felder,
          entscheide: [
            ent('d1', '2026-11-13T10:00:00.000Z', ['punkt:lv-07'], { belegt: false, herkunft: 'extraktor' }),
          ],
        })
      );
      expect(v.veraltet).toEqual([]);
      const d = ent('d2', '2026-11-13T10:00:00.000Z', ['punkt:lv-07']);
      expect(deriveVerlauf(quellen({ msInfo: felder, entscheide: [d] })).veraltet).toHaveLength(2);
      const neu = [...felder, info('m3', '2026-11-14T10:00:00.000Z', { verkehr: 'dicht', polizei: 'drei' })];
      expect(deriveVerlauf(quellen({ msInfo: neu, entscheide: [d] })).veraltet).toEqual([]);
    });

    it('decision time: same day later counts; an import of an old datum does not mark later fields', () => {
      const f = [info('m1', '2026-11-10T08:00:00.000Z', { verkehr: 'dicht' })];
      const spaeter = ent('d1', '2026-11-10T15:00:00.000Z', ['punkt:lv-07'], { datum: '2026-11-10' });
      expect(deriveVerlauf(quellen({ msInfo: f, entscheide: [spaeter] })).veraltet).toHaveLength(1);
      const alt = ent('d2', '2026-11-20T09:00:00.000Z', ['punkt:lv-07'], { datum: '2026-10-01', herkunft: 'import' });
      expect(deriveVerlauf(quellen({ msInfo: f, entscheide: [alt] })).veraltet).toEqual([]);
      // Sorted by the recording time, never by datum.
      const v = deriveVerlauf(quellen({ msInfo: f, entscheide: [alt] }));
      expect(v.eintraege[0]).toMatchObject({ id: 'entscheid:d2', ts: '2026-11-20T09:00:00.000Z', datum: '2026-10-01' });
    });

    it('board-entscheidung counts only as Joe click; decisions at an ancestor card count, those directly at the ancestor not (K6)', () => {
      const f = [info('m1', '2026-11-10T08:00:00.000Z', { verkehr: 'dicht' })];
      const frage = eintrag(T3, 'entscheidung', '2026-11-11T08:00:00.000Z', {
        entscheidung: { optionen: [{ key: 'a', text: 'A' }] } as never,
      });
      const api = deriveVerlauf(
        quellen({
          msInfo: f,
          karten: [{ task: T3, meilenstein: 'lv-6-10' }],
          protokolle: {
            [T3]: [
              frage,
              eintrag(T3, 'entschieden', '2026-11-11T09:00:00.000Z', {
                ref: frage.id,
                wahl: { option: 'a', text: 'A' },
                autor: null,
                klick: { quelle: 'api' },
              }),
            ],
          },
        })
      );
      expect(api.veraltet).toEqual([]);
      const antwort = eintrag(T3, 'entschieden', '2026-11-11T09:00:00.000Z', {
        ref: frage.id,
        wahl: { option: 'a', text: 'A' },
        autor: null,
        klick: { quelle: 'browser-ui' },
      });
      const joe = deriveVerlauf(
        quellen({ msInfo: f, karten: [{ task: T3, meilenstein: 'lv-6-10' }], protokolle: { [T3]: [frage, antwort] } })
      );
      expect(joe.veraltet).toEqual([
        expect.objectContaining({
          feld: 'verkehr',
          durch: expect.objectContaining({ art: 'board-entscheidung', id: antwort.id, ueber: 'sammel:lv-6-10' }),
        }),
      ]);
      expect(joe.eintraege.find((e) => e.id === `karte:${antwort.id}`)).toMatchObject({
        art: 'board-entscheidung',
        joeKlick: true,
        frage: frage.id,
        ueber: 'sammel:lv-6-10',
      });
      // A decision at a card of the ancestor counts; one directly at the ancestor is only shown ("Zur Gruppe").
      const grp = deriveVerlauf(
        quellen({
          msInfo: f,
          karten: [{ task: T3, meilenstein: 'lv-6-10' }],
          entscheide: [
            ent('dg', '2026-11-12T08:00:00.000Z', ['punkt:lv-6-10']),
            ent('dk', '2026-11-11T08:00:00.000Z', [`karte:${T3}`]),
          ],
        })
      );
      expect(grp.veraltet.map((x) => x.durch.id)).toEqual(['dk']);
      expect(grp.eintraege.find((e) => e.id === 'entscheid:dg')).toMatchObject({ ueber: 'sammel:lv-6-10' });
      expect(grp.eintraege.find((e) => e.id === 'entscheid:dg')?.task).toBeUndefined();
      expect(grp.eintraege.find((e) => e.id === 'entscheid:dk')).toMatchObject({ ueber: 'sammel:lv-6-10' });
    });
  });

  it('abgelöst durch: only kind ersetzt; without it no chain; a proposal is not in force but shown', () => {
    const e = [
      ent('d1', '2026-11-01T10:00:00.000Z', ['punkt:lv-07']),
      ent('d2', '2026-11-02T10:00:00.000Z', ['punkt:lv-07']),
    ];
    expect(deriveVerlauf(quellen({ entscheide: e })).ersetzt).toEqual([]);
    const andere = bez('b0', 'entscheid:d2', 'entscheid:d1', { herkunft: 'joe' });
    expect(deriveVerlauf(quellen({ entscheide: e, beziehungen: [andere] })).ersetzt).toEqual([]);
    const v = deriveVerlauf(
      quellen({
        entscheide: e,
        beziehungen: [
          bez('b1', 'entscheid:d2', 'entscheid:d1', { art: 'ersetzt', herkunft: 'joe' }),
          bez('b2', 'entscheid:d3', 'entscheid:d2', { art: 'ersetzt', herkunft: 'vorschlag' }),
          bez('b3', 'entscheid:x', 'entscheid:y', { art: 'ersetzt', herkunft: 'joe' }),
        ],
      })
    );
    expect(v.ersetzt).toEqual([
      { id: 'b1', von: 'entscheid:d2', nach: 'entscheid:d1', gilt: true },
      { id: 'b2', von: 'entscheid:d3', nach: 'entscheid:d2', gilt: false },
    ]);
  });

  it('punkte.jsonl: created and changes, no author = Board, never joeKlick; relations and their confirmation; order lines', () => {
    const z = (ts: string, extra: Partial<PunktZeile> = {}): PunktZeile => ({
      v: 1,
      ts,
      key: 'lv-07',
      art: 'meilenstein',
      name: 'Level 7',
      bereich: 'level',
      eltern: null,
      ort: null,
      zustand: null,
      autor: null,
      quelle: null,
      ...extra,
    });
    const ord = (x: Record<string, unknown>) => ({ v: 1, autor: null, ...x }) as OrdnungZeile;
    const v = deriveVerlauf(
      quellen({
        punktZeilen: [
          z('2026-11-01T10:00:00.000Z'),
          z('2026-11-02T10:00:00.000Z', { thema: true }),
          z('2026-11-03T10:00:00.000Z', { eltern: 'lv-6-10', autor: W }),
        ],
        beziehungen: [
          bez('b1', 'punkt:lv-07', 'punkt:lv-08', {
            herkunft: 'vorschlag',
            bestaetigt: { autor: null, ts: '2026-11-04T10:00:00.000Z', klick: { quelle: 'browser-ui' } },
          }),
          bez('b2', 'punkt:lv-08', 'punkt:lv-6-10'),
        ],
        ordnung: [
          ord({
            t: 'ordner',
            id: 'o1',
            ts: '2026-11-05T09:00:00.000Z',
            key: 'l6',
            name: 'L6–L10',
            eltern: null,
            vorschlag: true,
          }),
          ord({
            t: 'platz',
            id: 'o2',
            ts: '2026-11-05T10:00:00.000Z',
            knoten: ['punkt:lv-07'],
            heimat: 'ordner:l6',
            folgeVon: 'ordner:l6',
            folge: [],
            herkunft: 'import',
          }),
          ord({
            t: 'ablage',
            id: 'o3',
            ts: '2026-11-05T11:00:00.000Z',
            ablage: 'a1',
            knoten: 'punkt:lv-07',
            ordner: 'ordner:l6',
            klick: { quelle: 'browser-ui' },
          }),
          ord({
            t: 'platz',
            id: 'o4',
            ts: '2026-11-05T12:00:00.000Z',
            knoten: ['punkt:lv-08'],
            heimat: null,
            folgeVon: null,
            folge: [],
          }),
        ],
      })
    );
    const p = v.eintraege.filter((e) => e.art === 'punkt');
    expect(p.map((e) => [e.text, e.wer?.name, e.joeKlick])).toEqual([
      ['unter lv-6-10', 'welt-w2', false],
      ['angelegt: Level 7', 'Board', false],
    ]);
    expect(p.every((e) => /^punkte:[0-9a-f]{12}$/.test(e.id))).toBe(true);
    expect(v.eintraege.filter((e) => e.art === 'beziehung').map((e) => e.id)).toEqual(['bez:b1']);
    expect(v.eintraege.find((e) => e.id === 'bez:b1#bestaetigt')).toMatchObject({ art: 'bestaetigt', joeKlick: true });
    expect(v.eintraege.filter((e) => e.art === 'ablage').map((e) => [e.text, e.automatisch, e.joeKlick])).toEqual([
      ['abgelegt in „L6–L10“', false, true],
      ['verschoben nach „L6–L10“ (Übernahme)', true, false],
    ]);
  });

  it('Kürzung und Steuerzeichen: 300 characters with …, control characters out', () => {
    expect(kurz('a\u0000b\nc\u007fd')).toBe('a b c d');
    const t = kurz('x'.repeat(400));
    expect(t).toHaveLength(300);
    expect(t.endsWith('…')).toBe(true);
    const v = deriveVerlauf(
      quellen({ msInfo: [info('m1', '2026-11-01T10:00:00.000Z', { verkehr: `a\tb${'y'.repeat(400)}` })] })
    );
    expect(v.eintraege[0].text).toHaveLength(300);
    expect(v.eintraege[0].text.startsWith('a b')).toBe(true);
  });

  it('tagesendeBerlin: 23:59:59.999 local, winter and summer', () => {
    expect(new Date(tagesendeBerlin('2026-11-10')).toISOString()).toBe('2026-11-10T22:59:59.999Z');
    expect(new Date(tagesendeBerlin('2026-07-10')).toISOString()).toBe('2026-07-10T21:59:59.999Z');
    expect(entscheidZeit({ ts: '2026-11-20T09:00:00.000Z', datum: '2026-10-01' })).toBe(
      Date.parse('2026-10-01T21:59:59.999Z')
    );
    expect(entscheidZeit({ ts: '2026-11-10T09:00:00.000Z', datum: '2026-11-10' })).toBe(
      Date.parse('2026-11-10T09:00:00.000Z')
    );
  });
});

describe('Verlauf: Joe changed an answer (aendert)', () => {
  const f = [info('m1', '2026-11-10T08:00:00.000Z', { verkehr: 'dicht' })];
  const frage = eintrag(T3, 'entscheidung', '2026-11-11T08:00:00.000Z', {
    entscheidung: { optionen: [{ key: 'a', text: 'A' }] } as never,
  });
  const a1 = eintrag(T3, 'entschieden', '2026-11-11T09:00:00.000Z', {
    ref: frage.id,
    wahl: { option: 'a', text: 'Erste' },
    autor: null,
    klick: { quelle: 'browser-ui' },
  });
  const a2 = eintrag(T3, 'entschieden', '2026-11-11T10:00:00.000Z', {
    ref: frage.id,
    aendert: a1.id,
    wahl: { text: 'Zweite' },
    autor: null,
    klick: { quelle: 'browser-ui' },
  });
  const q = (extra: Partial<VerlaufQuellen> = {}) =>
    quellen({
      msInfo: f,
      karten: [{ task: T3, meilenstein: 'lv-6-10' }],
      protokolle: { [T3]: [frage, a1, a2] },
      ...extra,
    });

  it('the replaced answer stays in the history marked "ersetzt durch", and never counts for "veraltet?"', () => {
    const v = deriveVerlauf(q());
    expect(v.eintraege.find((e) => e.id === `karte:${a1.id}`)).toMatchObject({
      art: 'board-entscheidung',
      ersetztDurch: a2.id,
    });
    expect(v.eintraege.find((e) => e.id === `karte:${a2.id}`)?.ersetztDurch).toBeUndefined();
    expect(v.veraltet).toHaveLength(1);
    expect(v.veraltet[0].durch).toMatchObject({ id: a2.id, text: 'Zweite' });
    // Without the second line the first one is the candidate, as before.
    const alt = deriveVerlauf(
      quellen({ msInfo: f, karten: [{ task: T3, meilenstein: 'lv-6-10' }], protokolle: { [T3]: [frage, a1] } })
    );
    expect(alt.veraltet[0].durch).toMatchObject({ id: a1.id });
  });

  it('a chain end that names an old answer id hangs on the valid answer of the same question', () => {
    const v = deriveVerlauf(
      q({
        entscheide: [ent('d1', '2026-11-01T10:00:00.000Z', ['punkt:lv-07'])],
        beziehungen: [bez('b1', `entscheid:${a1.id}`, 'entscheid:d1', { art: 'ersetzt', herkunft: 'joe' })],
      })
    );
    expect(v.ersetzt).toEqual([{ id: 'b1', von: `entscheid:${a2.id}`, nach: 'entscheid:d1', gilt: true }]);
    // The question id stays as it is (stable).
    const k = deriveVerlauf(
      q({
        entscheide: [ent('d1', '2026-11-01T10:00:00.000Z', ['punkt:lv-07'])],
        beziehungen: [bez('b2', `entscheid:${frage.id}`, 'entscheid:d1', { art: 'ersetzt', herkunft: 'joe' })],
      })
    );
    expect(k.ersetzt).toEqual([{ id: 'b2', von: `entscheid:${frage.id}`, nach: 'entscheid:d1', gilt: true }]);
  });
});
