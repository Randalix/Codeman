/**
 * @fileoverview "Läuft gerade" in "Für dich" (C-1b, downstream, Randalix fork): who works on what. Reading only: no store, no
 * station, no Joe click.
 *
 * - L1: the list is the cards whose working light (`c.ampel`, C1a) is "in Arbeit" or "hängt", never the raw category
 *   (an untouched card of category `run` is not work). Stuck = light "hängt" OR ("in Arbeit" and category `stuck`, K2); the same
 *   selection feeds the count line, the heading and the list (K1).
 * - L2: a click on a running card opens its view in the main area: who (agent, department, the leads from the card's GET, K4),
 *   the "Stand" box (F1), the light and the last activity, the last 3 stations; "Im Baum zeigen" and "Karte öffnen". The data
 *   beyond the list line come from `GET /api/board/:task` (K3: "Lädt …", on a failure "Neu laden").
 * - L3: the heading "Läuft gerade (N)" is a button: the overview of all running work, by agent or by department, stuck cards
 *   on top of each group, a row opens the L2 view.
 * Escape closes the view only while it is open and nothing sits above it (a modal such as the lightbox takes Esc first, K5).
 *
 * Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge, boardTime), board-stand-ui.js (boardAmpelEl, _boardStandBlockEl, _boardStandListeEl),
 *   board-fuerdich-ui.js (_boardFuerSide, _boardFuerShowInProject, _boardRenderFuer)
 * @loadorder after board-stand-ui.js
 */

/** Twin of `haengtKarte` (board-stand.ts); test/board-laeuft.test.ts holds both to one table. */
function boardHaengt(c) {
  const w = c?.ampel?.wert;
  return w === 'haengt' || (w === 'in_arbeit' && c?.category === 'stuck');
}

/** Twin of `laeuftGerade` (board-stand.ts). */
function boardLaeuft(c) {
  return c?.ampel?.wert === 'in_arbeit' || boardHaengt(c);
}

const BOARD_LAEUFT_GRUPPEN = { agent: 'nach Agent', abt: 'nach Abteilung' };
const BOARD_LAEUFT_STATIONEN = 3;

Object.assign(CodemanApp.prototype, {
  /** The running cards of `cards` (L1/K1): the one selection for the count, the heading and the list. */
  _boardLaeuftKarten(cards) {
    return (cards ?? []).filter(boardLaeuft);
  },

  /** The title a card shows (Joe's own title first). */
  _boardLaeuftTitel(c) {
    return c.titelJoe?.text || c.title;
  },

  /** L4: the plans nobody is assigned to (the count line and the list "Plan ohne Zuständigen" use this ONE function). */
  _boardFuerPlaeneOhneZustaendige(cards) {
    return (cards ?? []).filter((c) => c.category === 'plan' && !c.plan?.an);
  },

  // ── State ────────────────────────────────────────────────────────────────

  /** L2: open a running card's view (`von`: it came from the overview, so "Zurück" goes there). */
  _boardLaeuftOeffne(task) {
    const b = this._board;
    // A card opened from a list goes back to that list (with its grouping and filter).
    const vor = b.fuerAnsicht;
    b.fuerAnsicht = {
      art: 'karte',
      task,
      von: vor && (vor.art === 'uebersicht' || vor.art === 'plaene') ? vor.art : null,
      zurueckZu: vor && (vor.art === 'uebersicht' || vor.art === 'plaene') ? vor : null,
    };
    b.fuerOpen = null;
    this._boardLaeuftLade(task);
    this._boardRenderFuer();
  },

  /** L3: the overview of all running work. */
  _boardLaeuftUebersicht(gruppe, nur) {
    const b = this._board;
    const vor = b.fuerAnsicht?.art === 'uebersicht' ? b.fuerAnsicht : null;
    b.fuerAnsicht = {
      art: 'uebersicht',
      gruppe: gruppe || vor?.gruppe || 'agent',
      // The filter ("nur hängende") stays while the grouping is switched; a call that names none keeps it, `null` lifts it.
      nur: nur === undefined ? (vor?.nur ?? null) : nur,
    };
    b.fuerOpen = null;
    this._boardRenderFuer();
  },

  /** L4: the list of plans without an assignee. */
  _boardLaeuftPlaene() {
    const b = this._board;
    b.fuerAnsicht = { art: 'plaene' };
    b.fuerOpen = null;
    this._boardRenderFuer();
  },

  /** Back: from a card to the overview it came from, else to the queue; the queue stays where it was. */
  _boardLaeuftZurueck() {
    const b = this._board;
    const a = b?.fuerAnsicht;
    if (!a) return false;
    b.fuerAnsicht = a.art === 'karte' && a.zurueckZu ? a.zurueckZu : null;
    this._boardRenderFuer();
    return true;
  },

  /** True while a view of this module is open. */
  _boardLaeuftOffen() {
    return !!this._board?.fuerAnsicht;
  },

  /** K3: the card's GET, once per open (and again on "Neu laden"); a late answer for another view is dropped. */
  async _boardLaeuftLade(task, neu = false) {
    const b = this._board;
    b.laeuftDetail = b.laeuftDetail || {};
    const alt = b.laeuftDetail[task];
    if (alt && !neu && alt.stand !== 'fehler') return;
    b.laeuftDetail[task] = { stand: 'laedt', d: alt?.d ?? null };
    if (neu) this._boardRenderFuer();
    let d = null;
    try {
      d = await this._apiJson(`/api/board/${encodeURIComponent(task)}`);
    } catch {
      d = null;
    }
    if (!this._board?.open || this._board !== b) return;
    b.laeuftDetail[task] = d?.card ? { stand: 'da', d } : { stand: 'fehler', d: null };
    if (b.view === 'fuer' && b.fuerAnsicht?.art === 'karte' && b.fuerAnsicht.task === task) this._boardRenderFuer();
  },

  // ── Views ────────────────────────────────────────────────────────────────

  /** The view in the main area for the open `fuerAnsicht`. */
  _boardLaeuftAnsichtEl() {
    const a = this._board.fuerAnsicht;
    return a.art === 'uebersicht'
      ? this._boardLaeuftUebersichtEl(a)
      : a.art === 'plaene'
        ? this._boardLaeuftPlaeneEl()
        : this._boardLaeuftKarteEl(a);
  },

  _boardLaeuftZurueckKnopf() {
    const a = this._board.fuerAnsicht;
    const btn = boardEl(
      'button',
      'pb-btn pb-lf-zurueck',
      a?.von === 'uebersicht' ? '← Übersicht' : a?.von === 'plaene' ? '← Pläne' : '← Zurück'
    );
    btn.type = 'button';
    btn.onclick = () => this._boardLaeuftZurueck();
    return btn;
  },

  /** One row: title, light, the one line of the progress, the age; a stuck card is marked. */
  _boardLaeuftZeileEl(c) {
    const row = boardEl('button', `pb-lf-zeile${boardHaengt(c) ? ' haengt' : ''}`);
    row.type = 'button';
    row.dataset.task = c.task;
    const kopf = boardEl('span', 'pb-lf-kopf');
    kopf.append(boardEl('b', 'pb-lf-titel', this._boardLaeuftTitel(c)));
    if (c.ampel) kopf.append(boardAmpelEl(c.ampel));
    if (boardHaengt(c)) kopf.append(boardEl('span', 'pb-pill pb-lf-haengt', 'hängt'));
    row.append(kopf);
    const stand = this._boardStandListeEl?.(c);
    if (stand) row.append(stand);
    if (c.lastActivity)
      row.append(boardEl('span', 'pb-note pb-lf-alter', `Letzte Änderung ${boardStandAlter(c.lastActivity)}`));
    row.onclick = () => this._boardLaeuftOeffne(c.task);
    return row;
  },

  /** L3: all running work, grouped by agent or by department; stuck cards on top of each group. */
  _boardLaeuftUebersichtEl(a) {
    const gruppe = a.gruppe === 'abt' ? 'abt' : 'agent';
    // L4: "hängt" opens the same overview with the stuck ones only (the one selection `_boardFuerHaengt` the counter uses).
    const nurHaengt = a.nur === 'haengt';
    const karten = nurHaengt
      ? this._boardFuerHaengt(this._boardFuerCards())
      : this._boardLaeuftKarten(this._boardFuerCards());
    const el = boardEl('article', 'pb-fuer-card pb-lf');
    const kopf = boardEl('div', 'pb-lf-kopfzeile');
    kopf.append(
      this._boardLaeuftZurueckKnopf(),
      boardEl('h2', null, `${nurHaengt ? 'Hängende' : 'Läuft gerade'} (${karten.length})`)
    );
    el.append(kopf);
    if (nurHaengt) {
      const alle = boardEl('button', 'pb-chip pb-lf-alle', 'nur hängende ✕ alle zeigen');
      alle.type = 'button';
      alle.onclick = () => this._boardLaeuftUebersicht(undefined, null);
      el.append(alle);
    }
    const schalter = boardEl('div', 'pb-lf-schalter');
    schalter.setAttribute('role', 'group');
    for (const [k, t] of Object.entries(BOARD_LAEUFT_GRUPPEN)) {
      const btn = boardEl('button', `pb-chip${k === gruppe ? ' on' : ''}`, t);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(k === gruppe));
      btn.onclick = () => this._boardLaeuftUebersicht(k);
      schalter.append(btn);
    }
    el.append(schalter);
    if (!karten.length) {
      el.append(boardEl('p', 'pb-note', 'Gerade läuft nichts.'));
      return el;
    }
    const gruppen = new Map();
    for (const c of karten) {
      const name = gruppe === 'agent' ? (c.owner?.name ?? 'ohne Agent') : (c.abt ?? 'ohne Abteilung');
      if (!gruppen.has(name)) gruppen.set(name, []);
      gruppen.get(name).push(c);
    }
    const alter = (c) => c.lastActivity || '';
    for (const name of [...gruppen.keys()].sort((x, y) => x.localeCompare(y, 'de'))) {
      const liste = gruppen
        .get(name)
        .sort((x, y) => Number(boardHaengt(y)) - Number(boardHaengt(x)) || alter(x).localeCompare(alter(y)));
      const sec = boardEl('section', 'pb-lf-gruppe');
      sec.dataset.gruppe = name;
      const h3 = boardEl('h3', null);
      const owner = gruppe === 'agent' ? liste.find((c) => c.owner)?.owner : null;
      if (owner && this._boardAgentEl) {
        h3.append(this._boardAgentEl(owner, { knopf: true }), ` (${liste.length})`);
      } else h3.append(`${name} (${liste.length})`);
      sec.append(h3);
      for (const c of liste) sec.append(this._boardLaeuftZeileEl(c));
      el.append(sec);
    }
    return el;
  },

  /** L4: the plans nobody is assigned to, as rows (a click opens the card view). */
  _boardLaeuftPlaeneEl() {
    const plaene = this._boardFuerPlaeneOhneZustaendige(this._boardFuerCards());
    const el = boardEl('article', 'pb-fuer-card pb-lf');
    const kopf = boardEl('div', 'pb-lf-kopfzeile');
    kopf.append(this._boardLaeuftZurueckKnopf(), boardEl('h2', null, `Plan ohne Zuständigen (${plaene.length})`));
    el.append(kopf);
    if (!plaene.length) el.append(boardEl('p', 'pb-note', 'Kein Plan ohne Zuständigen.'));
    for (const c of plaene) el.append(this._boardLaeuftZeileEl(c));
    return el;
  },

  /** L2: one running card, read only. */
  _boardLaeuftKarteEl(a) {
    const b = this._board;
    const c = (b.list?.cards ?? []).find((x) => x.task === a.task);
    const el = boardEl('article', 'pb-fuer-card pb-lf pb-lf-karte');
    const kopf = boardEl('div', 'pb-lf-kopfzeile');
    kopf.append(this._boardLaeuftZurueckKnopf());
    el.append(kopf);
    if (!c) {
      el.append(boardEl('h2', null, 'Diese Karte gibt es nicht mehr.'));
      return el;
    }
    el.append(boardEl('h2', null, this._boardLaeuftTitel(c)));
    // Who: the agent as everywhere, the department of the card, the leads (only what is known: nothing is guessed).
    const det = b.laeuftDetail?.[a.task];
    const wer = boardEl('p', 'pb-lf-wer');
    wer.append(this._boardAgentEl(c.owner, { knopf: true }));
    if (c.abt) wer.append(boardEl('span', 'pb-note', ` Abteilung ${c.abt}`));
    const leit = det?.d?.leitung ?? [];
    if (leit.length)
      wer.append(
        boardEl(
          'span',
          'pb-note pb-lf-leitung',
          ` · Leitung ${leit.map((l) => `${l.name} (${l.art === 'bereich' ? 'Bereich' : 'Abteilung'})`).join(', ')}`
        )
      );
    el.append(wer);
    const meta = boardEl('p', 'pb-lf-meta');
    if (c.ampel) meta.append(boardAmpelEl(c.ampel));
    if (boardHaengt(c)) meta.append(boardEl('span', 'pb-pill pb-lf-haengt', 'hängt'));
    if (c.lastActivity) meta.append(boardEl('span', 'pb-note', ` Letzte Aktivität ${boardStandAlter(c.lastActivity)}`));
    el.append(meta);
    // K3: the Stand box and the stations need the card's own GET.
    if (!det || det.stand === 'laedt') {
      el.append(boardEl('p', 'pb-note pb-lf-laedt', 'Lädt …'));
    } else if (det.stand === 'fehler') {
      const fehler = boardEl('p', 'pb-note pb-lf-fehler', 'Die Karte ließ sich nicht laden. ');
      const neu = boardEl('button', 'pb-btn', 'Neu laden');
      neu.type = 'button';
      neu.onclick = () => this._boardLaeuftLade(a.task, true);
      fehler.append(neu);
      el.append(fehler);
    } else {
      const box = this._boardStandBlockEl?.(det.d.card);
      el.append(box ?? boardEl('p', 'pb-note', 'Noch nichts über den Stand geschrieben.'));
      el.append(this._boardLaeuftStationenEl(det.d));
    }
    const knoepfe = boardEl('div', 'pb-lf-knoepfe');
    const baum = boardEl('button', 'pb-btn', 'Im Baum zeigen');
    baum.type = 'button';
    baum.onclick = () => this._boardFuerShowInProject(a.task);
    knoepfe.append(baum);
    if (this._boardPunktZurKarte) {
      const voll = boardEl('button', 'pb-btn', 'Karte öffnen');
      voll.type = 'button';
      voll.onclick = () => this._boardPunktZurKarte(a.task);
      knoepfe.append(voll);
    }
    el.append(knoepfe);
    return el;
  },

  /** The last 2 to 3 stations of the flow (station, short text, age); no buttons. */
  _boardLaeuftStationenEl(d) {
    const sec = boardEl('section', 'pb-lf-stationen');
    sec.append(boardEl('h3', null, 'Letzte Stationen'));
    const knoten = (d.flow?.nodes ?? [])
      .filter((n) => !n.empty && n.ts)
      .sort((x, y) => String(x.ts).localeCompare(String(y.ts)));
    const letzte = knoten.slice(-BOARD_LAEUFT_STATIONEN).reverse();
    if (!letzte.length) sec.append(boardEl('p', 'pb-note', 'Noch keine Station.'));
    for (const n of letzte) {
      const z = boardEl('p', 'pb-lf-station');
      const name = n.anfrage ? 'Abnahme-Anfrage' : (BOARD_ST_LABEL[n.station] ?? n.station);
      z.append(
        boardEl('b', null, name),
        boardEl('span', null, ` ${boardKurzTitelUi(n.joe || n.title, 90)} `),
        boardEl('span', 'pb-note', boardStandAlter(n.ts))
      );
      sec.append(z);
    }
    return sec;
  },
});
