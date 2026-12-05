/**
 * @fileoverview The service of S3/S4 (downstream, Randalix fork; board-stand-meldung.ts has the rules, board-stand-store.ts the lines). It does the three things
 * with the world around: it sends the line `[Board-Stand]` for a click of Joe, it answers the platform's `board spielstand`, and one timer (every 15 minutes, one
 * `setInterval`, cleared when the server closes) repeats an unconfirmed mark, reports to the roles `gf` and `bk`, and nothing else.
 *
 * What the click path may do (Auftrag): no git, never refuse and never delay the click. So `klick()` is started WITHOUT waiting (`void`), swallows every error,
 * and does its work after the answer is on its way: the hash of the stored copy, the address (resolved NOW, K9), the post, the record. A pick that cannot be sent
 * (no address, a full mailbox, a line too large) is recorded all the same (`ok: false` + reason), so the timer and the list of checks find it.
 *
 * @module web/routes/board-stand-dienst
 */
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import type { BoardService } from '../../board/board-service.js';
import type { BoardStore, BildStand, BoardRef } from '../../board/board-store.js';
import { MAX_MESSAGE_BYTES } from '../agent-inbox.js';
import { StandStore, lookScope, taskScope } from '../../board/board-stand-store.js';
import {
  STAND_ABGELEHNT_NOTIZ_MS,
  STAND_DATEI_WARN_ZEILEN,
  STAND_OFFEN_MS,
  STAND_TICK_MS,
  bkZeile,
  faelligkeiten,
  gewaehltFuer,
  leiteSpielstand,
  standMeldungVon,
  offenZeile,
  standPayload,
  standZeile,
  wahlenVon,
  weichtZeile,
  type Faellig,
  type SpielAnzeige,
  type StandMeldung,
  type StandPayload,
  type StandTyp,
  type Wahl,
} from '../../board/board-stand-meldung.js';
import type { MsLookStore } from '../../board/board-ms-look.js';

export interface StandDienstDeps {
  store: BoardStore;
  service: BoardService;
  stand: StandStore;
  /** Into a session's mailbox (no git, no waiting); `ok: false` with a reason when it does not go in. */
  post: (to: string, text: string) => { ok: boolean; reason?: string };
  now?: () => number;
  /** Where the stored copy of a picture of a point lies (look scope). */
  kopiePfad?: (projekt: string, key: string, id: string) => string;
  /** The look lines of a point (a taken-back approval ends the pick, K3). */
  looks?: MsLookStore;
  /** sha256 of a file, or null; default: streamed from disk. */
  hash?: (pfad: string) => Promise<string | null>;
  log?: (m: string) => void;
}

/** One picture of a click, with the state it was made at (a picture without one is not in the list: it is a case for the list of checks). */
export interface KlickBild {
  kopie: string;
  stand: BildStand;
  gewaehlt: boolean | null;
}

export interface KlickEreignis {
  /** Where the click came from: only Joe's own click in the browser marks (Plan S3 point 1); an API click gets the note `ueber-api` and nothing else. */
  quelle: 'browser-ui' | 'api';
  scope: 'task' | 'look';
  /** `task`: the card's uuid. `look`: the point's key (its `projekt` is below). */
  karte: string;
  projekt: string;
  ereignis: string;
  typ: StandTyp;
  /** When Joe clicked. */
  klickTs: string;
  /** `entschieden`: the option he took; null for "Anderes". */
  wahl?: string | null;
  ersetzt?: string;
  bilder: KlickBild[];
}

const sha256Datei = (pfad: string): Promise<string | null> =>
  new Promise((resolve) => {
    const h = createHash('sha256');
    const st = createReadStream(pfad);
    st.on('data', (c) => h.update(c));
    st.on('end', () => resolve(h.digest('hex')));
    st.on('error', () => resolve(null));
  });

/** Joe's picks of a picture: derive which of a decision's pictures he chose (the rules of `gewaehltFuer`). */
export function bilderEinerWahl(o: {
  typ: StandTyp;
  refs: readonly BoardRef[];
  wahl?: string | null;
  optionen?: readonly { key: string; bilder?: readonly string[] }[];
  ohneOption?: readonly string[];
}): KlickBild[] {
  const out: KlickBild[] = [];
  for (const r of o.refs) {
    if (r.art !== 'datei' || !r.kopie || !r.stand) continue; // no state, no line (it is a case for the list of checks)
    out.push({
      kopie: r.kopie.id,
      stand: r.stand,
      gewaehlt: gewaehltFuer({
        typ: o.typ,
        kopie: r.kopie.id,
        ...(o.wahl !== undefined ? { wahl: o.wahl } : {}),
        ...(o.optionen ? { optionen: o.optionen } : {}),
        ...(o.ohneOption ? { ohneOption: o.ohneOption } : {}),
      }),
    });
  }
  return out;
}

export class StandDienst {
  private readonly laufend = new Set<string>();
  private readonly offen = new Set<Promise<unknown>>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private warnte = new Set<string>();

  constructor(private readonly d: StandDienstDeps) {}

  /** The place a note for a look point goes (set where the point comments exist, like `setLooks`). */
  setPunktNotiz(f: (projekt: string, key: string, text: string) => void): void {
    this.punktNotiz = f;
  }

  private punktNotiz: ((projekt: string, key: string, text: string) => void) | null = null;
  private abgelehntNotiz = new Map<string, number>();

  /**
   * A refused report (403): ONE note on the card or the look point per (sender, card) and hour, under the name of the board; further refusals of the hour only go to the log.
   */
  notizAbgelehnt(scope: string, absender: string, status: string): void {
    const text = `abgelehnt: spielstand ${status} von ${absender.slice(0, 8)} (keine Berechtigung)`;
    const jetzt = this.jetzt();
    for (const [k, t] of this.abgelehntNotiz) if (jetzt - t >= STAND_ABGELEHNT_NOTIZ_MS) this.abgelehntNotiz.delete(k);
    (this.d.log ?? ((m: string) => console.warn(m)))(`[board] ${text} (${scope})`);
    const key = `${absender}|${scope}`;
    if (this.abgelehntNotiz.has(key)) return;
    this.abgelehntNotiz.set(key, jetzt);
    try {
      if (scope.startsWith('task:'))
        this.d.store.append({
          task: scope.slice(5),
          station: 'notiz',
          text,
          autor: { session: 'board', name: 'Board' },
          leise: true,
        });
      else {
        const m = /^look:([^/]+)\/(.+)$/.exec(scope);
        if (m) this.punktNotiz?.(m[1], m[2], text);
      }
    } catch {
      // a full or read-only card: the log has it
    }
  }

  /** The look lines are known once the milestone routes exist (they are made after the click routes). */
  setLooks(l: MsLookStore): void {
    this.d.looks = l;
  }

  private jetzt(): number {
    return (this.d.now ?? Date.now)();
  }

  private warn(schluessel: string, text: string): void {
    if (this.warnte.has(schluessel)) return;
    if (this.warnte.size > 500) this.warnte.clear();
    this.warnte.add(schluessel);
    (this.d.log ?? ((m: string) => console.warn(m)))(`[board] ${text}`);
  }

  /** Tests: wait until everything started so far is done. */
  async idle(): Promise<void> {
    while (this.offen.size) await Promise.allSettled([...this.offen]);
  }

  private merke<T>(p: Promise<T>): Promise<T> {
    this.offen.add(p);
    void p.finally(() => this.offen.delete(p)).catch(() => undefined);
    return p;
  }

  /** The lead `plattform` of the project: the address NOW, or why there is none. */
  private plattform(projekt: string): { an: string } | { grund: string } {
    return this.d.service.leitungAdresse(projekt, 'plattform');
  }

  private kopieOrt(scope: string, k: { projekt?: string; karte: string }, kopie: string): string {
    if (scope.startsWith('task:')) return this.d.store.anhangPath(k.karte, kopie);
    const pfad = this.d.kopiePfad;
    if (!pfad || !k.projekt) throw new Error('no copy path for a look');
    return pfad(k.projekt, k.karte, kopie);
  }

  /**
   * A click of Joe on pictures: ONE line per picture with a state. Start it with `void` (it never throws, it is no part of the click). A pick is sent at most
   * once at the click (the record of the first send is the guard, so a second call for the same event sends nothing).
   */
  klick(k: KlickEreignis): Promise<void> {
    const p = this.klickInnen(k).catch((err) => {
      this.warn(`klick-fehler:${k.ereignis}`, `Stand-Meldung: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
    });
    return this.merke(p);
  }

  private async klickInnen(k: KlickEreignis): Promise<void> {
    const scope = k.scope === 'task' ? taskScope(k.karte) : lookScope(k.projekt, k.karte);
    if (k.quelle !== 'browser-ui') {
      // No line, no timer, no game for it; one note per event, so the list of checks finds the click.
      if (
        k.bilder.length &&
        !this.d.stand.read(scope).some((z) => z.art === 'stand-vermerk' && z.ereignis === k.ereignis)
      )
        this.d.stand.append(scope, { art: 'stand-vermerk', ereignis: k.ereignis, ok: false, grund: 'ueber-api' });
      return;
    }
    for (const b of k.bilder) {
      const schluessel = `${k.ereignis}|${b.kopie}`;
      if (this.laufend.has(schluessel)) continue;
      if (wahlenVon(this.d.stand.read(scope)).some((w) => w.ereignis === k.ereignis && w.kopie === b.kopie)) continue;
      this.laufend.add(schluessel);
      try {
        const pfad = this.kopieOrt(scope, { projekt: k.projekt, karte: k.karte }, b.kopie);
        const sha256 = (await (this.d.hash ?? sha256Datei)(pfad)) ?? '';
        const payload = standPayload({
          karte: k.karte,
          ereignis: k.ereignis,
          typ: k.typ,
          kopie: { id: b.kopie, pfad, sha256 },
          stand: b.stand,
          gewaehlt: b.gewaehlt,
          ...(k.typ === 'entschieden' ? { wahl: k.wahl ?? null } : {}),
          ...(k.ersetzt ? { ersetzt: k.ersetzt } : {}),
        });
        await this.sende(scope, k.projekt, payload, { klickTs: k.klickTs, erste: true });
      } finally {
        this.laufend.delete(schluessel);
      }
    }
  }

  /** One send of a pick's line (the first one or a repeat): address now, post, record. Never throws for a refused post. */
  private async sende(
    scope: string,
    projekt: string | undefined,
    payload: StandPayload,
    o: { klickTs?: string; erste?: boolean }
  ): Promise<{ ok: boolean }> {
    let p = payload;
    if (!p.kopie.sha256) {
      // The copy could not be read at the click: try again, never send a line with an empty hash.
      const h = await (this.d.hash ?? sha256Datei)(p.kopie.pfad);
      if (h) p = { ...p, kopie: { ...p.kopie, sha256: h } };
    }
    const proj = projekt ?? '';
    const adr = this.plattform(proj);
    let ok = false;
    let an: string | undefined;
    let grund: string | undefined;
    if ('grund' in adr) {
      grund = `kein Empfänger (Leitung plattform): ${adr.grund}`;
      this.warn(`kein-empfaenger:${proj}`, `Stand-Meldung: ${grund} (Projekt ${proj})`);
    } else if (!p.kopie.sha256) {
      an = adr.an;
      grund = 'Kopie nicht lesbar, kein sha256';
    } else {
      an = adr.an;
      let text = standZeile(p);
      let bytes = Buffer.byteLength(text, 'utf8');
      // Too large for the mailbox: the line goes out WITHOUT `sidecar.extra` and says so (`extra_weggelassen`); nothing else is cut, the full state stays at the event.
      if (bytes > MAX_MESSAGE_BYTES && p.sidecar?.extra) {
        const { extra: _extra, ...ohneExtra } = p.sidecar;
        text = standZeile({ ...p, sidecar: ohneExtra, extra_weggelassen: true });
        bytes = Buffer.byteLength(text, 'utf8');
      }
      if (bytes > MAX_MESSAGE_BYTES) grund = `Zeile zu gross (${bytes} Byte, höchstens ${MAX_MESSAGE_BYTES})`;
      else {
        const r = this.d.post(adr.an, text);
        ok = r.ok;
        if (!r.ok) grund = `Postfach: ${r.reason ?? 'abgelehnt'}`;
      }
    }
    this.d.stand.append(scope, {
      art: 'stand-gesendet',
      ereignis: p.ereignis,
      kopie: p.kopie.id,
      ok,
      ...(an ? { an } : {}),
      ...(grund ? { grund } : {}),
      ...(o.erste ? { klickTs: o.klickTs, payload: p, ...(proj ? { projekt: proj } : {}) } : {}),
    });
    return { ok };
  }

  // ── Which picks are over ─────────────────────────────────────────────────────────────────────────────────────────

  /** K3: a choice that was changed (a newer answer names it) or an approval Joe took back is replaced: nothing runs for it any more. */
  private abgeloestFn(scope: string): (w: Wahl) => boolean {
    if (scope.startsWith('task:')) {
      const ersetzt = new Set(
        this.d.store
          .read(scope.slice(5))
          .filter((e) => e.station === 'entschieden' && e.aendert)
          .map((e) => e.aendert as string)
      );
      return (w) => ersetzt.has(w.ereignis);
    }
    const m = /^look:([^/]+)\/(.+)$/.exec(scope);
    const zurueck = new Set<string>();
    if (m && this.d.looks)
      for (const z of this.d.looks.zeilen(m[1], m[2])) if (z.art === 'look-zurueck') zurueck.add(z.ref);
    return (w) => zurueck.has(w.ereignis);
  }

  // ── S4: the platform's report ───────────────────────────────────────────────────────────────────────────────────

  /** All picks of a scope with their derived state (`null`: the picture was not chosen). For the displays. */
  wahlenMitZustand(scope: string): { wahl: Wahl; anzeige: SpielAnzeige | null }[] {
    const abgeloest = this.abgeloestFn(scope);
    return wahlenVon(this.d.stand.read(scope)).map((wahl) => ({
      wahl,
      anzeige: leiteSpielstand(wahl, abgeloest(wahl)),
    }));
  }

  /** Every scope that has lines, with the state of its picks (cheap: the files are cached by their size and time). */
  alle(): { scope: string; wahl: Wahl; anzeige: SpielAnzeige | null }[] {
    return this.d.stand.scopes().flatMap((scope) => this.wahlenMitZustand(scope).map((x) => ({ scope, ...x })));
  }

  /**
   * "Joe's choice has stood open for two days" or "the picture differs": the picks that show a hint to Joe in "Für dich". Derived, so the hint goes away the moment
   * the pick is "im Spiel" or replaced. `bild-weicht` shows at once (K2).
   */
  hinweise(): { scope: string; wahl: Wahl; anzeige: SpielAnzeige; art: 'offen' | 'weicht' }[] {
    const jetzt = this.jetzt();
    const out: { scope: string; wahl: Wahl; anzeige: SpielAnzeige; art: 'offen' | 'weicht' }[] = [];
    for (const x of this.alle()) {
      const a = x.anzeige;
      if (!a || x.wahl.payload.gewaehlt !== true) continue;
      if (a.zustand === 'bild-weicht') out.push({ scope: x.scope, wahl: x.wahl, anzeige: a, art: 'weicht' });
      else if (a.zustand !== 'im-spiel' && a.zustand !== 'abgeloest' && a.zustand !== 'unzugeordnet') {
        const basisTs =
          [...x.wahl.spielstaende].reverse().find((z) => z.status === 'bild-weicht')?.ts ?? x.wahl.klickTs;
        if (jetzt - Date.parse(basisTs) >= STAND_OFFEN_MS)
          out.push({ scope: x.scope, wahl: x.wahl, anzeige: a, art: 'offen' });
      }
    }
    return out;
  }

  // ── The timer ────────────────────────────────────────────────────────────────────────────────────────────────────

  /** One pass: what is due now. Errors of one case never stop the rest. */
  tick(): Promise<void> {
    return this.merke(this.tickInnen());
  }

  private async tickInnen(): Promise<void> {
    const now = this.jetzt();
    for (const scope of this.d.stand.scopes()) {
      await this.dateiWarnung(scope);
      let due: Faellig[] = [];
      try {
        due = faelligkeiten({ wahlen: wahlenVon(this.d.stand.read(scope)), now, abgeloest: this.abgeloestFn(scope) });
      } catch (err) {
        this.warn(`tick:${scope}`, `Stand-Zeitgeber ${scope}: ${String((err as Error)?.message ?? err).slice(0, 200)}`);
        continue;
      }
      for (const f of due) {
        try {
          await this.erledige(scope, f);
        } catch (err) {
          this.warn(
            `tick:${scope}:${f.wahl.ereignis}`,
            `Stand-Zeitgeber: ${String((err as Error)?.message ?? err).slice(0, 200)}`
          );
        }
      }
    }
  }

  /** A state file that has grown to STAND_DATEI_WARN_ZEILEN lines: a log warning and ONE line to the role bk, recorded as `stand-warnung`. Nothing stops. */
  private async dateiWarnung(scope: string): Promise<void> {
    const zeilen = this.d.stand.read(scope);
    if (zeilen.length < STAND_DATEI_WARN_ZEILEN || zeilen.some((z) => z.art === 'stand-warnung')) return;
    this.warn(
      `gross:${scope}`,
      `Stand-Datei ${scope} hat ${zeilen.length} Zeilen (Warnschwelle ${STAND_DATEI_WARN_ZEILEN}); es wird weiter geschrieben`
    );
    const adr = this.d.service.rolleAdresse('bk');
    if ('grund' in adr) return; // told at the next pass
    const r = this.d.post(
      adr.an,
      `[Board-Stand Datei groß] ${scope}: ${zeilen.length} Zeilen (Schwelle ${STAND_DATEI_WARN_ZEILEN}); geschrieben und wiederholt wird weiter, bitte nach der fehlenden Markierung sehen.`
    );
    if (r.ok) this.d.stand.append(scope, { art: 'stand-warnung', zeilen: zeilen.length, an: adr.an });
  }

  /** The state of every pick by `ereignis|kopie`, for the export of the history (one pass over the files). */
  /** The events whose click came over the API (`stand_meldung`), for the export of the history. */
  vermerke(): Map<string, { ok: false; grund: string }> {
    const m = new Map<string, { ok: false; grund: string }>();
    for (const scope of this.d.stand.scopes())
      for (const z of this.d.stand.read(scope))
        if (z.art === 'stand-vermerk') m.set(z.ereignis, { ok: false, grund: z.grund });
    return m;
  }

  spielstandKarte(): Map<
    string,
    { gewaehlt: boolean | null; anzeige: SpielAnzeige | null; standMeldung: StandMeldung }
  > {
    const m = new Map<string, { gewaehlt: boolean | null; anzeige: SpielAnzeige | null; standMeldung: StandMeldung }>();
    for (const x of this.alle())
      m.set(`${x.wahl.ereignis}|${x.wahl.kopie}`, {
        gewaehlt: x.wahl.payload.gewaehlt,
        anzeige: x.anzeige,
        standMeldung: standMeldungVon(x.wahl),
      });
    return m;
  }

  private gemeldet(
    scope: string,
    w: Wahl,
    was: 'offen48' | 'weicht' | 'markierung24',
    basis: string,
    an: string
  ): void {
    this.d.stand.append(scope, { art: 'spielstand-gemeldet', ereignis: w.ereignis, kopie: w.kopie, was, basis, an });
  }

  private async erledige(scope: string, f: Faellig): Promise<void> {
    const w = f.wahl;
    if (f.was === 'wiederholen') {
      // Resolved NOW (K9). Without an address nothing is sent (Nachtrag 2: nothing to repeat to); with one, the repeat goes out and is recorded.
      if ('grund' in this.plattform(w.projekt ?? '')) return;
      await this.sende(scope, w.projekt, w.payload, {});
      return;
    }
    const rolle = f.was === 'bk24' ? 'bk' : 'gf';
    const adr = this.d.service.rolleAdresse(rolle);
    if ('grund' in adr) {
      this.warn(`rolle:${rolle}`, `Stand-Meldung: Rolle ${rolle} nicht erreichbar (${adr.grund})`);
      return; // nothing is recorded: the next pass tries again
    }
    const text =
      f.was === 'bk24'
        ? bkZeile(w)
        : f.was === 'weicht'
          ? weichtZeile(w, f.spielstand)
          : offenZeile(w, Math.floor(STAND_OFFEN_MS / 86_400_000));
    const r = this.d.post(adr.an, text);
    if (!r.ok) return; // a full mailbox: the next pass tries again, nothing is recorded as told
    this.gemeldet(
      scope,
      w,
      f.was === 'bk24' ? 'markierung24' : f.was === 'weicht' ? 'weicht' : 'offen48',
      f.was === 'bk24' ? '' : f.basis,
      adr.an
    );
  }

  /** The timer; `stop()` when the server closes. One `setInterval`, never keeps the process alive. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), STAND_TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
