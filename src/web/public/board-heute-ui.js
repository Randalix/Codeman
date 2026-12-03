/**
 * @fileoverview The timeline "Heute" in "Für dich" (S2c, downstream, Randalix fork). Reading only: `GET /api/board/heute` (the server
 * reads the stations that exist: a `beleg`/`befund` that begins "in dev:", a `notiz`/`beleg` that begins "auf Gerät <name>:", and
 * every request or decision to Joe put today, with its result). Joe sees what ran today in one place.
 *
 * - A button "Heute (N)" at the top of the side list in "Für dich" opens the view in the main area (like the overview of C-1b: a
 *   back button, Esc closes it while it is open and nothing sits above it).
 * - One row per entry: time, a chip for the kind ("in dev", "aufs Gerät", "wartet auf Joe"), the card's title, the text, who (a
 *   foreign writer marked like everywhere). A click opens the card view (L2) and "Zurück" comes back here.
 * - One switch per kind (all on); it only hides rows, the count in the button stays the server's.
 *
 * Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime), board-laeuft-ui.js (_boardLaeuftOeffne, _boardLaeuftZurueckKnopf)
 * @loadorder after board-laeuft-ui.js
 */

const BOARD_HEUTE_ARTEN = { dev: 'in dev', geraet: 'aufs Gerät', joe: 'wartet auf Joe' };

Object.assign(CodemanApp.prototype, {
  /** The day's entries, read with the list (on open, on `board:updated`, and every 5 minutes with it); a failure keeps the last answer. */
  async _boardHeuteLaden() {
    const b = this._board;
    if (!b?.open) return;
    let d = null;
    try {
      d = await this._apiJson('/api/board/heute');
    } catch {
      d = null;
    }
    if (!this._board?.open || this._board !== b) return;
    if (!d || !Array.isArray(d.eintraege)) {
      b.heute = { ...(b.heute ?? { eintraege: [] }), fehler: true };
    } else b.heute = { eintraege: d.eintraege, von: d.von, fehler: false };
    if (b.view === 'fuer') this._boardRenderFuer();
  },

  /** The button in the side list: "Heute (N)". */
  _boardHeuteKnopfEl() {
    const n = this._board?.heute?.eintraege?.length ?? 0;
    const btn = boardEl('button', 'pb-fuer-lk-kopf pb-fuer-heute', `Heute (${n})`);
    btn.type = 'button';
    btn.title = 'Was heute lief: in dev, auf dem Gerät, bei Joe';
    btn.onclick = () => this._boardHeuteOeffne();
    return btn;
  },

  _boardHeuteOeffne() {
    const b = this._board;
    const vor = b.fuerAnsicht?.art === 'heute' ? b.fuerAnsicht : null;
    b.fuerAnsicht = { art: 'heute', aus: vor?.aus ?? [] };
    b.fuerOpen = null;
    this._boardRenderFuer();
  },

  /** The switch of one kind: hides or shows its rows (all on at the start). */
  _boardHeuteSchalte(art) {
    const a = this._board?.fuerAnsicht;
    if (a?.art !== 'heute') return;
    a.aus = a.aus.includes(art) ? a.aus.filter((x) => x !== art) : [...a.aus, art];
    this._boardRenderFuer();
  },

  /** The view in the main area. */
  _boardHeuteEl(a) {
    const heute = this._board.heute ?? { eintraege: [], fehler: false };
    const el = boardEl('article', 'pb-fuer-card pb-lf pb-heute');
    const kopf = boardEl('div', 'pb-lf-kopfzeile');
    kopf.append(this._boardLaeuftZurueckKnopf(), boardEl('h2', null, `Heute (${heute.eintraege.length})`));
    el.append(kopf);
    if (heute.fehler)
      el.append(boardEl('p', 'pb-note pb-lf-fehler', 'Konnte nicht aktualisiert werden (letzter Stand).'));
    const schalter = boardEl('div', 'pb-lf-schalter');
    schalter.setAttribute('role', 'group');
    for (const [art, text] of Object.entries(BOARD_HEUTE_ARTEN)) {
      const an = !a.aus.includes(art);
      const btn = boardEl('button', `pb-chip${an ? ' on' : ''}`, text);
      btn.type = 'button';
      btn.dataset.art = art;
      btn.setAttribute('aria-pressed', String(an));
      btn.onclick = () => this._boardHeuteSchalte(art);
      schalter.append(btn);
    }
    el.append(schalter);
    const zeilen = heute.eintraege.filter((e) => !a.aus.includes(e.art));
    if (!zeilen.length) {
      el.append(
        boardEl('p', 'pb-note', heute.eintraege.length ? 'Alles ausgeblendet.' : 'Heute ist noch nichts gelaufen.')
      );
      return el;
    }
    for (const e of zeilen) {
      const row = boardEl('button', `pb-lf-zeile pb-heute-zeile ${e.art}`);
      row.type = 'button';
      row.dataset.task = e.task;
      const k = boardEl('span', 'pb-lf-kopf');
      k.append(
        boardEl('span', 'pb-note pb-heute-zeit', boardTime(e.ts)),
        boardEl('span', `pb-pill pb-heute-art ${e.art}`, BOARD_HEUTE_ARTEN[e.art] ?? e.art),
        boardEl('b', 'pb-lf-titel', e.titel)
      );
      row.append(k, boardEl('span', 'pb-heute-text', e.text));
      const wer = boardEl('span', 'pb-note pb-heute-wer', e.wer || '');
      if (e.fremd) wer.append(' ', boardEl('span', 'pb-pill pb-fremd', e.fremd));
      if (e.ergebnis) wer.append(` · ${e.ergebnis}`);
      row.append(wer);
      row.onclick = () => this._boardLaeuftOeffne(e.task);
      el.append(row);
    }
    return el;
  },
});
