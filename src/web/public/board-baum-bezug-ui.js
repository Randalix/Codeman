/**
 * @fileoverview "+ Bezug" in the Baum profile (Baum rund, part 3; downstream, Randalix fork; see
 * board-baum-ui.js).
 *
 * A form under the profile's buttons: the kind (the project's relation kinds, `bezugsarten` of
 * `GET …/punkte`), the target (a search over the tree's nodes, the same words as the tree's own
 * search: name, alias, card title) and an optional "Warum?" (≤ 300 characters). It goes to the
 * existing route `POST /api/board/projekt/:p/beziehung {von, art, nach, warum?}` with the selected
 * node as `von`. The server decides the origin (Joe's click from the board is `joe`) and the rights;
 * a refusal is a toast and the form stays. The tree shows the new relation at both ends afterwards.
 *
 * The draft (kind, target, reason) lives in the browser for the open board and survives a redraw;
 * it is dropped when the selection changes. Nothing is `joe_ok` here: this writes a relation only.
 *
 * `boardBaumZiele` is pure.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-plan-ui.js (boardPost), board-baum-ui.js (_boardBaumLoad)
 * @loadorder after board-baum-neu-ui.js
 */

const BAUM_BEZUG_ARTEN = [
  ['bezieht_sich_auf', 'bezieht sich auf'],
  ['kommt_vorbei_an', 'kommt vorbei an'],
  ['fuehrt_durch', 'führt durch'],
  ['faehrt_ueber', 'fährt über'],
  ['liegt_in', 'liegt in'],
  ['haengt_ab_von', 'hängt ab von'],
  ['entscheidung_zu', 'Entscheidung zu'],
];

/**
 * The tree's nodes that match `q` (all words, in the name or an alias), at most `max`, never `selfId`,
 * never a group or a reference copy: `[{ id, name, art }]`. A node whose id starts the query matches too.
 */
function boardBaumZiele(wurzeln, q, aliasse, selfId, max = 8) {
  const woerter = String(q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!woerter.length) return [];
  const out = [];
  const walk = (n) => {
    if (out.length >= max) return;
    if (n.art !== 'gruppe' && !(n.art === 'karte' && !n.haupt) && n.id !== selfId) {
      const hay = `${n.name} ${(aliasse?.get(n.id) || []).join(' ')}`.toLowerCase();
      if (woerter.every((w) => hay.includes(w))) out.push({ id: n.id, name: n.name, art: n.art });
    }
    for (const k of n.kinder) walk(k);
  };
  for (const w of wurzeln) walk(w);
  return out;
}

Object.assign(CodemanApp.prototype, {
  /** The project's relation kinds: from the points answer, else the seven standard ones. */
  async _boardBezugArtenLaden() {
    const b = this._board;
    const projekt = this._boardProjekt?.();
    if (b.bezugsarten || !projekt) return;
    b.bezugsarten = BAUM_BEZUG_ARTEN.map(([key, name]) => ({ key, name }));
    const d = await this._apiJson(`/api/board/projekt/${encodeURIComponent(projekt)}/punkte`);
    if (Array.isArray(d?.bezugsarten) && d.bezugsarten.length) {
      b.bezugsarten = d.bezugsarten
        .filter((x) => typeof x?.key === 'string')
        .map((x) => ({ key: x.key, name: x.name ?? x.key }));
      if (b.view === 'baum') this._renderBoard?.();
    }
  },

  /** The button and, when open, the form for the selected node. */
  _boardBaumBezugEl(pane, n) {
    if (!this._boardBaumNeuOk?.(n)) return;
    const s = this._board.baum;
    // A draft belongs to its node: another selection starts clean.
    if (s.bezugForm && s.bezugForm.von !== n.id) s.bezugForm = null;
    const offen = !!s.bezugForm;
    const knopf = boardEl('button', 'pb-btn pb-bezug-knopf', offen ? '− Bezug' : '+ Bezug');
    knopf.type = 'button';
    knopf.setAttribute('aria-expanded', String(offen));
    knopf.onclick = () => {
      s.bezugForm = offen ? null : { von: n.id, art: 'bezieht_sich_auf', ziel: null, q: '', warum: '' };
      this._renderBoard?.();
      if (!offen) setTimeout(() => document.getElementById('pbBezugSuche')?.focus(), 0);
    };
    // The button sits with the profile's other buttons, the form right under them.
    const neu = pane.querySelector('.pb-baum-neu');
    (neu ?? pane).append(knopf);
    if (offen) {
      const f = this._boardBaumBezugForm(n, s.bezugForm);
      if (neu) neu.after(f);
      else pane.append(f);
    }
  },

  _boardBaumBezugForm(n, d) {
    const projekt = this._boardProjekt?.();
    const form = boardEl('form', 'pb-form pb-bezug-form');
    form.setAttribute('aria-label', `Neuer Bezug von ${n.name}`);
    const art = boardEl('select', 'pb-input');
    art.id = 'pbBezugArt';
    for (const a of this._board.bezugsarten || BAUM_BEZUG_ARTEN.map(([key, name]) => ({ key, name }))) {
      const o = boardEl('option', null, a.name);
      o.value = a.key;
      art.append(o);
    }
    art.value = d.art;
    art.onchange = () => (d.art = art.value);
    const lArt = boardEl('label', 'pb-label', 'Art');
    lArt.append(art);

    const q = boardEl('input', 'pb-input');
    q.id = 'pbBezugSuche';
    q.type = 'search';
    q.autocomplete = 'off';
    q.placeholder = 'Ziel suchen: Namen, Alias, Karten …';
    q.value = d.q;
    const treffer = boardEl('div', 'pb-bezug-treffer');
    const gewaehlt = boardEl('div', 'pb-bezug-ziel');
    const zeige = () => {
      gewaehlt.replaceChildren();
      if (d.ziel) {
        gewaehlt.append(boardEl('span', 'pb-pill', `Ziel: ${d.ziel.name}`));
        const x = boardEl('button', 'pb-btn', '×');
        x.type = 'button';
        x.setAttribute('aria-label', 'Ziel entfernen');
        x.onclick = () => {
          d.ziel = null;
          zeige();
          liste();
        };
        gewaehlt.append(x);
      }
    };
    const liste = () => {
      treffer.replaceChildren();
      if (d.ziel) return;
      const aliasse = new Map();
      for (const x of this._board.begriffe?.liste || []) {
        if (!aliasse.has(x.knoten)) aliasse.set(x.knoten, []);
        aliasse.get(x.knoten).push(x.alias);
      }
      const gefunden = boardBaumZiele(this._board.baum.data.wurzeln, d.q, aliasse, n.id);
      if (d.q.trim() && !gefunden.length) treffer.append(boardEl('p', 'pb-note', 'Nichts gefunden.'));
      for (const z of gefunden) {
        const b = boardEl('button', 'pb-btn pb-bezug-t');
        b.type = 'button';
        b.append(boardEl('span', null, z.name), boardEl('small', null, z.art));
        b.onclick = () => {
          d.ziel = z;
          zeige();
          liste();
        };
        treffer.append(b);
      }
    };
    q.oninput = () => {
      d.q = q.value;
      liste();
    };
    const lZiel = boardEl('label', 'pb-label', 'Ziel');
    lZiel.append(q);

    const warum = boardEl('input', 'pb-input');
    warum.maxLength = 300;
    warum.placeholder = 'Warum? (optional, eine Zeile)';
    warum.value = d.warum;
    warum.oninput = () => (d.warum = warum.value);
    const lWarum = boardEl('label', 'pb-label', 'Warum?');
    lWarum.append(warum);

    const send = boardEl('button', 'pb-btn primary', 'Bezug anlegen');
    send.type = 'submit';
    form.append(lArt, lZiel, gewaehlt, treffer, lWarum, send);
    zeige();
    liste();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      if (!d.ziel) {
        this._boardToast?.('Bitte ein Ziel wählen.');
        q.focus();
        return;
      }
      send.disabled = true;
      const r = await boardPost(`/api/board/projekt/${encodeURIComponent(projekt)}/beziehung`, {
        von: n.id,
        art: d.art,
        nach: d.ziel.id,
        ...(d.warum.trim() ? { warum: d.warum.trim() } : {}),
      });
      if (!r.ok) {
        send.disabled = false;
        this._boardToast?.(`Nicht gespeichert: ${r.error}`);
        return;
      }
      this._board.baum.bezugForm = null;
      this._boardToast?.(`Bezug gespeichert: ${n.name} → ${d.ziel.name}.`);
      await this._boardBaumLoad?.();
      this._renderBoard?.();
    };
    return form;
  },
});
