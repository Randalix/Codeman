/**
 * @fileoverview The read side of topics (downstream, Randalix fork; Projektbaum v4a, Server).
 *
 * A topic is a point with `thema: true` (board-punkte.ts); its text is the profile (Steckbrief,
 * board-ms-info.ts). This module joins what is spread over files, writes nothing:
 *
 *  - the text state per topic (board-thema.ts) and the relations the links in the texts mean
 *    (board-textlinks.ts), derived on every read and never stored,
 *  - `begriffe`: one entry per alias (and per topic name) for the browser's word recognition,
 *  - the profile enriched with topic, aliases, state, version, responsible session, Joe's words
 *    (live from their source) and the links of each field,
 *  - `fragen`: the decisions and approvals that relate to a node, as a history,
 *  - `zustaendig`: whom a node's questions will go to later (shown only).
 */

import type { BoardProject } from './board-projects.js';
import type { BoardService } from './board-service.js';
import type { PunktStore, Punkt } from './board-punkte.js';
import { bereichVonPunkt, gilt, normRef, startPunkte } from './board-punkte.js';
import {
  MS_FELDER_LEVEL,
  type MsAbschnitt,
  type MsFeldDef,
  type MsInfoEntry,
  type MsInfoStore,
  type Steckbrief,
} from './board-ms-info.js';
import type { EntscheidStore } from './board-entscheide.js';
import { berId, findeTreffer, VORSCHLAEGE_MAX, VORSCHLAG_ART } from './board-vorschlaege.js';
import type { KnotenAufloesung } from './board-wege.js';
import { deriveDecisions } from './board-decisions.js';
import { deriveComments } from './board-comments.js';
import type { BoardEntry } from './board-store.js';
import { aktuelleFelder, deriveTextStand, fassungOf, type TextStand } from './board-thema.js';
import {
  leiteTextBezuege,
  parseTextLinks,
  type KnotenId,
  type LinkZiel,
  type TextBezug,
  type TextTeil,
} from './board-textlinks.js';

export interface Zustaendig {
  rolle: 'leitung' | 'koordinator';
  session: string | null;
  name: string;
}

export interface Begriff {
  alias: string;
  knoten: string;
  name: string;
  kurz: string;
  bild?: string;
  /** The ready path of the picture (a profile copy, not a card copy), or null. */
  bildUrl: string | null;
  beispiel?: string;
  textStand: TextStand;
}

export interface JoeWort {
  ref: string;
  ts: string | null;
  /** Joe's wording, live from its source; null when the source is gone or was not Joe's click. */
  text: string | null;
  quelle: string | null;
  /**
   * A recorded decision (entscheide.jsonl) is written by an agent or the import, never by Joe's
   * click: its wording is not `text`, it is shown apart as recorded by someone.
   */
  erfasst?: { text: string; von: string | null; herkunft: 'session' | 'import' | 'extraktor' };
  /** A card decision that has no answer yet (the UI says "Noch nicht beantwortet."). */
  offen?: true;
}

export interface FeldTeil {
  ziel: KnotenId | null;
  wort: string;
  name?: string;
  art?: string;
  hinweis?: string;
}

export interface TextLinkZeile {
  id: string;
  richtung: 'aus' | 'ein';
  art: 'verweist';
  artName: string;
  ziel: KnotenId | null;
  zielName: string;
  zielArt: string | null;
  herkunft: 'text';
  quelle: string;
  bestaetigt: null;
  hinweis?: string;
}

export type SteckbriefMitThema = Omit<Steckbrief, 'felder'> & {
  felder: (Steckbrief['felder'][number] & { teile: (string | FeldTeil)[] })[];
  thema: boolean;
  alias: string[];
  textStand: TextStand | null;
  fassung: string | null;
  zustaendig: Zustaendig;
  joeWorte: JoeWort[];
  beispielLevel: { key: string; name: string } | null;
  links: TextLinkZeile[];
  /** The level's stretches (v4b), or null. */
  abschnitte: { liste: MsAbschnitt[]; ts: string; autor: string } | null;
  /** Wiki extracts put on this point, the newest per page section (v4b). */
  wiki: WikiAuszug[];
  /** Open proposals that tie a card or decision to this topic (v4b); only confirmed ones count elsewhere. */
  vorschlaege: Vorschlag[];
};

export interface WikiAuszug {
  pfad: string;
  abschnitt: string;
  text: string;
  sha256: string;
  mtime: string;
  seitenStatus?: string;
  ts: string;
  autor: string;
  /** A newer change of the same page was reported since this extract. */
  veraltet: boolean;
}

export interface Vorschlag {
  id: string;
  von: string;
  nach: string;
  art: string;
  artName: string;
  herkunft: 'berechnet';
  bestaetigt: false;
  vonName: string;
  vonArt: 'karte' | 'entscheidung';
  treffer: string;
  warum: string;
  /** What the confirmed relation will carry as its `quelle`. */
  quelle: string;
}

export interface Frage {
  art: 'entscheidung' | 'abnahme';
  id: string;
  task: string;
  ts: string;
  frage: string;
  optionen?: { key: string; text: string }[];
  antwort?: { text: string; option?: string; ts: string; quelle: 'browser-ui' | 'api' | null };
  /** Withdrawn by the owner or coordinator before Joe answered. */
  zurueckgezogen?: { grund: string; von: string | null; ts: string };
}

export const BEISPIEL_LEVEL_STANDARD = 'lv-07';
export const BEISPIEL_LEVEL_FELD = 'beispiel_level';
const FRAGEN_MAX = 200;

const kurzText = (t: string, n: number): string => {
  const one = t.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};

interface Lage {
  punkt: Punkt;
  entries: MsInfoEntry[];
  felder: Record<string, string>;
  fassung: string | null;
  kurzKey: string | undefined;
  defs: readonly MsFeldDef[];
}

export class Themen {
  constructor(
    private readonly d: {
      service: BoardService;
      punkte: PunktStore;
      /** Without profiles (a board set up without them) every topic reads as having no text. */
      msInfo?: MsInfoStore;
      entscheide?: EntscheidStore;
    }
  ) {}

  punkteOf(p: BoardProject): Punkt[] {
    return this.d.punkte.punkte(p.key, startPunkte(p));
  }

  /** The profile fields of the area a point lies in (the level set without area). */
  private felderDefs(p: BoardProject, punkte: readonly Punkt[], key: string): readonly MsFeldDef[] {
    const b = bereichVonPunkt(key, punkte);
    return p.bereiche.find((x) => x.key === b)?.steckbriefFelder ?? MS_FELDER_LEVEL;
  }

  /** The cards of a project with their protocol entries (after a fresh look at Taskwarrior). */
  private async karten(p: BoardProject): Promise<{ task: string; title: string; entries: BoardEntry[] }[]> {
    await this.d.service.snapshot();
    return this.d.service
      .cardsNow()
      .filter((c) => c.card.projekt === p.key)
      .map((c) => ({ task: c.card.task, title: c.card.titelJoe?.text ?? c.card.title, entries: c.entries }));
  }

  /** What a link may point at: this project's points, cards (id prefix) and decisions (id prefix). */
  private async aufloeser(p: BoardProject, punkte: readonly Punkt[]): Promise<(z: KnotenId) => LinkZiel> {
    const karten = await this.karten(p);
    const rec = this.d.entscheide?.read(p.key) ?? [];
    const kartenEntscheidungen = karten.flatMap((k) => deriveDecisions(k.entries));
    return (ziel) => {
      const i = ziel.indexOf(':');
      const art = ziel.slice(0, i);
      const key = ziel.slice(i + 1);
      if (art === 'punkt') {
        const q = punkte.find((x) => x.key === key);
        return q
          ? { ref: `punkt:${q.key}`, name: q.name, art: q.thema ? 'thema' : q.art }
          : { hinweis: `Link ins Leere: ${key}` };
      }
      if (art === 'bereich') {
        const b = p.bereiche.find((x) => x.key === key);
        return b ? { ref: `bereich:${b.key}`, name: b.name, art: 'bereich' } : { hinweis: `Link ins Leere: ${key}` };
      }
      if (art === 'karte') {
        const hits = karten.filter((k) => k.task.startsWith(key));
        if (hits.length === 1) return { ref: `karte:${hits[0].task}`, name: hits[0].title, art: 'karte' };
        return { hinweis: hits.length ? `Link nicht eindeutig: ${key}` : `Link ins Leere: ${key}` };
      }
      const ids = [
        ...rec.filter((e) => e.id.startsWith(key)).map((e) => ({ id: e.id, name: kurzText(e.wortlaut, 60) })),
        ...kartenEntscheidungen
          .filter((e) => e.id.startsWith(key))
          .map((e) => ({ id: e.id, name: kurzText(e.frage, 60) })),
      ];
      if (ids.length === 1) return { ref: `entscheid:${ids[0].id}`, name: ids[0].name, art: 'entscheidung' };
      return { hinweis: ids.length ? `Link nicht eindeutig: ${key}` : `Link ins Leere: ${key}` };
    };
  }

  /** Every topic with its current text. */
  private lagen(p: BoardProject, punkte: readonly Punkt[]): Lage[] {
    return punkte
      .filter((x) => x.thema)
      .sort((a, b) => a.key.localeCompare(b.key, 'de', { numeric: true }))
      .map((punkt) => {
        const entries = this.d.msInfo?.read(p.key, punkt.key) ?? [];
        const defs = this.felderDefs(p, punkte, punkt.key);
        return {
          punkt,
          entries,
          felder: aktuelleFelder(entries),
          fassung: fassungOf(entries),
          kurzKey: defs.some((f) => f.key === 'kurz') ? 'kurz' : defs[0]?.key,
          defs,
        };
      });
  }

  /** The text state per topic and the relations the links in the texts mean. */
  async lage(p: BoardProject): Promise<{ stand: Map<string, TextStand>; bezuege: TextBezug[] }> {
    const punkte = this.punkteOf(p);
    const lagen = this.lagen(p, punkte);
    const bezuege = leiteTextBezuege(
      lagen.map((l) => ({ key: l.punkt.key, felder: l.felder })),
      await this.aufloeser(p, punkte)
    );
    const stand = new Map<string, TextStand>();
    for (const l of lagen) {
      const knoten = `punkt:${l.punkt.key}`;
      stand.set(
        l.punkt.key,
        deriveTextStand({
          kurz: l.kurzKey ? l.felder[l.kurzKey] : undefined,
          linkInsLeere: bezuege.some((b) => b.von === knoten && b.nach === null),
          fassung: l.fassung,
          stimmtFassung: this.d.punkte.stimmtFassung(p.key, knoten),
        })
      );
    }
    return { stand, bezuege };
  }

  /** Beziehung-shaped rows of the derived text relations (only those that point somewhere). */
  async textBeziehungen(p: BoardProject, ts: string): Promise<import('./board-punkte.js').Beziehung[]> {
    const { bezuege } = await this.lage(p);
    return bezuege
      .filter((b) => b.nach !== null)
      .map((b) => ({
        id: b.id,
        ts,
        von: b.von,
        nach: b.nach as string,
        art: 'verweist',
        herkunft: 'text' as const,
        quelle: b.quelle,
        warum: null,
        autor: null,
        bestaetigt: null,
      }));
  }

  /** One entry per alias (the topic's name counts as one); the first topic (by key) keeps a contested word. */
  async begriffe(p: BoardProject): Promise<Begriff[]> {
    const punkte = this.punkteOf(p);
    const { stand } = await this.lage(p);
    const seen = new Set<string>();
    const out: Begriff[] = [];
    for (const l of this.lagen(p, punkte)) {
      const sets = [...l.entries].reverse().find((e) => e.refs.length);
      const kopie = sets?.refs.find((r) => r.art === 'datei' && r.kopie);
      const kurz = (l.kurzKey ? l.felder[l.kurzKey] : '') ?? '';
      const beispiel = l.felder.beispiel;
      for (const alias of [l.punkt.name, ...l.punkt.alias]) {
        const k = alias.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({
          alias,
          knoten: `punkt:${l.punkt.key}`,
          name: l.punkt.name,
          kurz,
          ...(kopie && kopie.art === 'datei' && kopie.kopie ? { bild: kopie.kopie.id } : {}),
          bildUrl:
            kopie && kopie.art === 'datei' && kopie.kopie
              ? `/api/board/projekt/${p.key}/meilenstein/${l.punkt.key}/kopie/${kopie.kopie.id}`
              : null,
          ...(beispiel ? { beispiel } : {}),
          textStand: stand.get(l.punkt.key) ?? 'luecke',
        });
      }
    }
    return out;
  }

  /** Whom a node's questions go to: an area → its lead, else the coordinator (a lead's name stays when no session runs). */
  zustaendig(p: BoardProject, knoten: KnotenId): Zustaendig {
    const punkte = this.punkteOf(p);
    const art = knoten.slice(0, knoten.indexOf(':'));
    const key = knoten.slice(knoten.indexOf(':') + 1);
    const bereich = art === 'bereich' ? key : art === 'punkt' ? bereichVonPunkt(key, punkte) : null;
    const b = bereich ? p.bereiche.find((x) => x.key === bereich) : undefined;
    if (b?.leitung) {
      const s = this.d.service.leitungOf(p.key, b.key);
      return { rolle: 'leitung', session: s?.id ?? null, name: s?.name ?? b.leitung };
    }
    const k = this.d.service.koordinatorOf(p.key);
    return { rolle: 'koordinator', session: k?.id ?? null, name: k?.name ?? p.koordinator ?? 'Koordinator' };
  }

  /** Joe's words behind a topic's references, live from their sources. */
  async joeWorte(p: BoardProject, refs: readonly string[]): Promise<JoeWort[]> {
    if (!refs.length) return [];
    const karten = await this.karten(p);
    const rec = this.d.entscheide?.read(p.key) ?? [];
    return refs.map((ref): JoeWort => {
      const i = ref.indexOf(':');
      const art = ref.slice(0, i);
      const id = ref.slice(i + 1);
      const leer: JoeWort = { ref, ts: null, text: null, quelle: null };
      if (art === 'entscheid') {
        for (const k of karten) {
          const d = deriveDecisions(k.entries).find((x) => x.id === id);
          if (!d) continue;
          // Joe's click only: an answer an API caller wrote is not shown as his wording.
          const joe = d.antwort?.quelle === 'browser-ui';
          return {
            ref,
            ts: d.antwort?.ts ?? d.ts,
            text: joe ? (d.antwort?.text ?? null) : null,
            quelle: `Entscheidung „${kurzText(d.frage, 60)}“ (Karte ${kurzText(k.title, 40)})`,
            ...(d.antwort || d.zurueckgezogen ? {} : { offen: true as const }),
          };
        }
        // A recorded decision is written by an agent or the import, never by Joe's click: no wording.
        const e = rec.find((x) => x.id === id);
        return e
          ? {
              ref,
              ts: e.ts,
              text: null,
              quelle: e.quelle,
              erfasst: {
                text: e.wortlaut,
                von: typeof e.erfasstVon === 'string' ? e.erfasstVon : (e.erfasstVon?.name ?? null),
                herkunft: e.herkunft,
              },
            }
          : leer;
      }
      if (art === 'kommentar') {
        for (const k of karten) {
          const c = deriveComments(k.entries).find((x) => x.id === id);
          if (!c) continue;
          const joe = c.autor === null && c.quelle === 'browser-ui';
          return { ref, ts: c.ts, text: joe ? c.text : null, quelle: `Anmerkung zur Karte „${kurzText(k.title, 40)}“` };
        }
        return leer;
      }
      if (art === 'klick') {
        for (const k of karten) {
          const e = k.entries.find((x) => x.id === id && (x.station === 'abnahme' || x.station === 'nachbessern'));
          if (!e) continue;
          const joe = e.autor === null && e.klick?.quelle === 'browser-ui';
          return {
            ref,
            ts: e.ts,
            text: joe ? e.text : null,
            quelle: `Klick (${e.station}) auf Karte „${kurzText(k.title, 40)}“`,
          };
        }
      }
      return leer;
    });
  }

  /** Checks a reference to something Joe said against the project; full stored form (a unique prefix of 8+ is completed). */
  async joeRefPruefer(p: BoardProject): Promise<(ref: string) => { ref: string } | { error: string }> {
    const karten = await this.karten(p);
    const ids: Record<'entscheid' | 'kommentar' | 'klick', string[]> = { entscheid: [], kommentar: [], klick: [] };
    for (const e of this.d.entscheide?.read(p.key) ?? []) ids.entscheid.push(e.id);
    for (const k of karten) {
      for (const d of deriveDecisions(k.entries)) ids.entscheid.push(d.id);
      for (const c of deriveComments(k.entries)) ids.kommentar.push(c.id);
      for (const e of k.entries) if (e.station === 'abnahme' || e.station === 'nachbessern') ids.klick.push(e.id);
    }
    return (ref) => {
      const i = ref.indexOf(':');
      const art = ref.slice(0, i) as keyof typeof ids;
      const id = ref.slice(i + 1);
      const hits = ids[art].filter((x) => x === id || (id.length >= 8 && x.startsWith(id)));
      const one = [...new Set(hits)];
      if (one.length === 1) return { ref: `${art}:${one[0]}` };
      return { error: one.length ? `${ref}: nicht eindeutig` : `${ref}: das gibt es im Projekt nicht` };
    };
  }

  private teileFuer(text: string, aufl: (z: KnotenId) => LinkZiel): (string | FeldTeil)[] {
    return parseTextLinks(text).teile.map((t: TextTeil) => {
      if (typeof t === 'string') return t;
      const z = aufl(t.ziel);
      return 'ref' in z
        ? { ziel: z.ref, wort: t.wort, name: z.name, art: z.art }
        : { ziel: null, wort: t.wort, hinweis: z.hinweis };
    });
  }

  /** The profile of a point with everything v4 adds (also for a point that is no topic: its fields still get `teile`). */
  async anreichern(p: BoardProject, s: Steckbrief): Promise<SteckbriefMitThema> {
    const punkte = this.punkteOf(p);
    const punkt = punkte.find((x) => x.key === s.key);
    const thema = !!punkt?.thema;
    const knoten = `punkt:${s.key}`;
    const aufl = await this.aufloeser(p, punkte);
    const lage = thema ? await this.lage(p) : null;
    const lagen = this.lagen(p, punkte);
    const eigene = lagen.find((l) => l.punkt.key === s.key);
    const level = thema && eigene?.defs.some((f) => f.key === 'beispiel') ? this.beispielLevel(eigene, punkte) : null;
    const felder = s.felder.map((f) => ({
      ...f,
      ...(f.key === 'beispiel' && level ? { label: `Am Beispiel ${level.name}` } : {}),
      teile: f.aktuell ? this.teileFuer(f.aktuell.wert, aufl) : [],
    }));
    // Links of this topic (out) and from other topics' texts (in).
    const links: TextLinkZeile[] = [];
    for (const b of lage?.bezuege ?? []) {
      const aus = b.von === knoten;
      if (!aus && b.nach !== knoten) continue;
      const ziel = aus ? b.nach : b.von;
      const name = aus ? b.nachName : (punkte.find((x) => `punkt:${x.key}` === b.von)?.name ?? b.von);
      links.push({
        id: b.id,
        richtung: aus ? 'aus' : 'ein',
        art: 'verweist',
        artName: aus ? 'verweist auf' : 'erwähnt in',
        ziel,
        zielName: name ?? ziel ?? '',
        zielArt: aus ? (b.nachArt ?? null) : 'thema',
        herkunft: 'text',
        quelle: b.quelle,
        bestaetigt: null,
        ...(b.hinweis ? { hinweis: b.hinweis } : {}),
      });
    }
    return {
      ...s,
      felder,
      thema,
      alias: punkt?.alias ?? [],
      textStand: thema ? (lage?.stand.get(s.key) ?? 'luecke') : null,
      fassung: eigene?.fassung ?? fassungOf(this.d.msInfo?.read(p.key, s.key) ?? []),
      zustaendig: this.zustaendig(p, knoten),
      joeWorte: await this.joeWorte(p, punkt?.joe ?? []),
      beispielLevel: level,
      links,
      abschnitte: this.abschnitteVon(s.key, p),
      wiki: this.wikiVon(s.key, p),
      vorschlaege: thema ? (await this.vorschlaege(p)).filter((v) => v.nach === knoten) : [],
    };
  }

  /** The newest list of level stretches of a point, or null (an empty list clears). */
  private abschnitteVon(key: string, p: BoardProject): { liste: MsAbschnitt[]; ts: string; autor: string } | null {
    const e = [...(this.d.msInfo?.readAbschnitte(p.key, key) ?? [])].pop();
    return e && e.liste.length ? { liste: e.liste, ts: e.ts, autor: e.autor.name } : null;
  }

  /** The wiki extracts of a point: the newest per (page, section); `veraltet` once a newer change of the page was reported. */
  private wikiVon(key: string, p: BoardProject): WikiAuszug[] {
    const alle = this.d.msInfo?.readWiki(p.key, key) ?? [];
    const neuesteSeite = new Map<string, string>();
    for (const e of alle) if (e.mtime > (neuesteSeite.get(e.pfad) ?? '')) neuesteSeite.set(e.pfad, e.mtime);
    const je = new Map<string, WikiAuszug>();
    for (const e of alle) {
      je.set(`${e.pfad}#${e.abschnitt}`, {
        pfad: e.pfad,
        abschnitt: e.abschnitt,
        text: e.text,
        sha256: e.sha256,
        mtime: e.mtime,
        ...(e.seitenStatus ? { seitenStatus: e.seitenStatus } : {}),
        ts: e.ts,
        autor: e.autor.name,
        veraltet: e.mtime < (neuesteSeite.get(e.pfad) ?? e.mtime),
      });
    }
    return [...je.values()];
  }

  /** A node reference as a path step or a goal: it must exist; cards and decisions may come as a prefix (8+). */
  async knotenPruefer(p: BoardProject): Promise<(ref: string) => KnotenAufloesung> {
    const aufl = await this.aufloeser(p, this.punkteOf(p));
    return (raw) => {
      const n = normRef(raw, true);
      if ('error' in n || n.ref.startsWith('wiki:'))
        return { error: `${String(raw)}: so angeben: punkt:<key>, bereich:<key>, karte:<uuid> oder entscheid:<id>` };
      const key = n.ref.slice(n.ref.indexOf(':') + 1);
      if ((n.ref.startsWith('karte:') || n.ref.startsWith('entscheid:')) && key.length < 8)
        return { error: `${n.ref}: mindestens 8 Zeichen der Id angeben` };
      const z = aufl(n.ref);
      return 'ref' in z ? z : { error: z.hinweis.replace('Link ins Leere', 'Das gibt es im Projekt nicht') };
    };
  }

  /** What a stored node id is called and what it is (for a path's step list); art null when it is gone. */
  async knotenAnzeige(
    p: BoardProject,
    refs: readonly string[]
  ): Promise<Map<string, { name: string; art: string | null }>> {
    const aufl = await this.aufloeser(p, this.punkteOf(p));
    const out = new Map<string, { name: string; art: string | null }>();
    for (const r of refs) {
      const z = aufl(r);
      out.set(r, 'ref' in z ? { name: z.name, art: z.art } : { name: r, art: null });
    }
    return out;
  }

  /** The card a card decision belongs to (its full decision id), or null. */
  /**
   * What a card entry id is as an `entscheid:` end (§12 W4): an answer (station entschieden with a
   * choice) or the question it answers; another entry of a card is `keine-antwort`; unknown null.
   */
  async kartenEntscheid(p: BoardProject, id: string): Promise<'antwort' | 'frage' | 'keine-antwort' | null> {
    for (const k of await this.karten(p)) {
      const e = k.entries.find((x) => x.id === id);
      if (!e) continue;
      if (e.station === 'entschieden' && e.wahl) return 'antwort';
      if (e.station === 'entscheidung' && e.entscheidung) return 'frage';
      return 'keine-antwort';
    }
    return null;
  }

  async entscheidKarte(p: BoardProject, id: string): Promise<string | null> {
    for (const k of await this.karten(p)) if (deriveDecisions(k.entries).some((d) => d.id === id)) return k.task;
    return null;
  }

  /**
   * Open proposals: cards and card decisions whose words name a topic (its name or an alias),
   * minus those already tied to it by any stored relation, rejected ones, and cards that stand at
   * the topic. Newest sources do not matter: the order is stable by id.
   */
  async vorschlaege(p: BoardProject): Promise<Vorschlag[]> {
    const punkte = this.punkteOf(p);
    const themen = punkte.filter((x) => x.thema);
    if (!themen.length) return [];
    const karten = await this.karten(p);
    const gespeichert = this.d.punkte.beziehungen(p.key);
    const abgelehnt = this.d.punkte.abgelehnt(p.key);
    const verbunden = new Set(gespeichert.flatMap((b) => [`${b.von}|${b.nach}`, `${b.nach}|${b.von}`]));
    const quelle = await this.d.service.baumQuelle(p.key);
    const haupt = new Map((quelle?.karten ?? []).map((c) => [c.task, c.meilenstein]));
    const artName = p.bezugsarten.find((a) => a.key === VORSCHLAG_ART)?.name ?? 'bezieht sich auf';
    const out = new Map<string, Vorschlag>();
    const pruefe = (
      von: string,
      vonName: string,
      vonArt: Vorschlag['vonArt'],
      text: string,
      hauptKey: string | null
    ) => {
      for (const t of themen) {
        const nach = `punkt:${t.key}`;
        if (hauptKey === t.key || verbunden.has(`${von}|${nach}`)) continue;
        const wort = findeTreffer(text, [t.name, ...t.alias]);
        if (!wort) continue;
        const id = berId(von, nach);
        if (abgelehnt.has(id) || out.has(id)) continue;
        const was = vonArt === 'karte' ? 'Titel' : 'Frage';
        out.set(id, {
          id,
          von,
          nach,
          art: VORSCHLAG_ART,
          artName,
          herkunft: 'berechnet',
          bestaetigt: false,
          vonName: kurzText(vonName, 60),
          vonArt,
          treffer: wort,
          warum: `${was} nennt „${wort}“`,
          quelle: `${was} nennt „${wort}“`,
        });
      }
    };
    for (const k of karten) {
      pruefe(`karte:${k.task}`, k.title, 'karte', k.title, haupt.get(k.task) ?? null);
      for (const d of deriveDecisions(k.entries))
        pruefe(`entscheid:${d.id}`, d.titel ?? d.frage, 'entscheidung', `${d.titel ?? ''}\n${d.frage}`, null);
    }
    return [...out.values()].sort((a, b) => a.id.localeCompare(b.id)).slice(0, VORSCHLAEGE_MAX);
  }

  /** The level a topic's example is about: its own `beispiel_level` field when that names a point, else lv-07. */
  private beispielLevel(l: Lage, punkte: readonly Punkt[]): { key: string; name: string } {
    const gewaehlt = l.felder[BEISPIEL_LEVEL_FELD];
    const key = gewaehlt && punkte.some((x) => x.key === gewaehlt) ? gewaehlt : BEISPIEL_LEVEL_STANDARD;
    return { key, name: punkte.find((x) => x.key === key)?.name ?? key };
  }

  /** The cards a node's questions come from: placed at it (or below it), or tied to it by a relation in force. */
  private async kartenZu(p: BoardProject, knoten: KnotenId): Promise<Set<string> | null> {
    const punkte = this.punkteOf(p);
    const art = knoten.slice(0, knoten.indexOf(':'));
    const key = knoten.slice(knoten.indexOf(':') + 1);
    const quelle = await this.d.service.baumQuelle(p.key);
    const karten = quelle?.karten ?? [];
    const out = new Set<string>();
    if (art === 'karte') {
      const hits = karten.filter((c) => c.task === key || (key.length >= 8 && c.task.startsWith(key)));
      for (const c of hits) out.add(c.task);
      return hits.length === 1 ? out : null;
    }
    if (art === 'punkt') {
      if (!punkte.some((x) => x.key === key)) return null;
      const unter = new Set<string>([key]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const x of punkte) {
          if (!x.eltern || !unter.has(x.eltern) || unter.has(x.key)) continue;
          unter.add(x.key);
          grew = true;
        }
      }
      for (const c of karten) if (c.meilenstein && unter.has(c.meilenstein)) out.add(c.task);
      for (const b of this.d.punkte.beziehungen(p.key).filter(gilt)) {
        for (const [a, z] of [
          [b.von, b.nach],
          [b.nach, b.von],
        ] as const) {
          if (a.startsWith('karte:') && z.startsWith('punkt:') && unter.has(z.slice(6))) out.add(a.slice(6));
        }
      }
      return out;
    }
    if (art === 'bereich') {
      if (!p.bereiche.some((b) => b.key === key)) return null;
      for (const c of karten) if (c.meilenstein && bereichVonPunkt(c.meilenstein, punkte) === key) out.add(c.task);
      // Also the cards a relation in force ties to the area or to a point of it.
      for (const b of this.d.punkte.beziehungen(p.key).filter(gilt)) {
        for (const [a, z] of [
          [b.von, b.nach],
          [b.nach, b.von],
        ] as const) {
          if (!a.startsWith('karte:')) continue;
          const imBereich =
            z === `bereich:${key}` || (z.startsWith('punkt:') && bereichVonPunkt(z.slice(6), punkte) === key);
          if (imBereich) out.add(a.slice(6));
        }
      }
      return out;
    }
    return null;
  }

  /**
   * The decisions an agent asked Joe and the approvals it asked, with his answers, that relate to a
   * node, oldest first (the newest 200). null: no such node. `entscheid:<id>` (8+ characters) is
   * the one decision.
   */
  async fragen(p: BoardProject, knoten: KnotenId): Promise<Frage[] | null> {
    const i = knoten.indexOf(':');
    const art = knoten.slice(0, i);
    const key = knoten.slice(i + 1);
    const alle = await this.karten(p);
    const frageAus = (k: (typeof alle)[number]): Frage[] => {
      const out: Frage[] = [];
      for (const d of deriveDecisions(k.entries)) {
        out.push({
          art: 'entscheidung',
          id: d.id,
          task: k.task,
          ts: d.ts,
          frage: d.frage,
          optionen: d.optionen,
          ...(d.antwort
            ? {
                antwort: {
                  text: d.antwort.text,
                  ...(d.antwort.option ? { option: d.antwort.option } : {}),
                  ts: d.antwort.ts,
                  quelle: d.antwort.quelle ?? null,
                },
              }
            : {}),
          ...(d.zurueckgezogen ? { zurueckgezogen: d.zurueckgezogen } : {}),
        });
      }
      for (const e of k.entries) {
        if (e.station !== 'anfrage' || !e.anfrage) continue;
        const a = k.entries.find(
          (x) => (x.station === 'abnahme' || x.station === 'nachbessern') && x.anfrageId === e.id
        );
        const z = a ? undefined : k.entries.find((x) => x.station === 'zurueckgezogen' && x.ref === e.id);
        out.push({
          art: 'abnahme',
          id: e.id,
          task: k.task,
          ts: e.ts,
          frage: e.anfrage.frage,
          ...(a ? { antwort: { text: a.text, option: a.station, ts: a.ts, quelle: a.klick?.quelle ?? null } } : {}),
          ...(z ? { zurueckgezogen: { grund: z.text, von: z.autor?.name ?? null, ts: z.ts } } : {}),
        });
      }
      return out;
    };
    let liste: Frage[];
    if (art === 'entscheid') {
      if (key.length < 8) return null;
      liste = alle.flatMap(frageAus).filter((f) => f.art === 'entscheidung' && f.id.startsWith(key));
      return liste.length === 1 ? liste : null;
    }
    const tasks = await this.kartenZu(p, knoten);
    if (!tasks) return null;
    liste = alle.filter((k) => tasks.has(k.task)).flatMap(frageAus);
    liste.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    return liste.slice(-FRAGEN_MAX);
  }
}
