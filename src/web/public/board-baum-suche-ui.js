/**
 * @fileoverview Search and filters in the Baum view (Baum rund, part 2 and 4; downstream, Randalix
 * fork; see board-baum-ui.js). Browser only: nothing is written, nothing survives a reload.
 *
 * A search finds a node by its name, an alias of a theme (the terms of board-begriffe-ui.js) or a
 * card's title; every word must appear. Three filters narrow it further: "wartet auf mich" (cards
 * waiting for Joe), "Entwurf/Lücke" (themes whose text is not confirmed) and "mit offenen Karten".
 * A hit opens its way: the rows that lead to it unfold and the rest is hidden; while a search or
 * filter is on, the relation rows stay out of the list.
 *
 * `boardBaumFilter` is pure. Key `/` puts the focus in the search field (not while another field
 * has it); Escape clears it, ArrowDown goes down to the list.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-baum-ui.js (_boardBaumRows, _boardRenderBaum)
 * @loadorder after board-baum-ui.js
 */

const BAUM_FILTER = [
  ['wartet', 'wartet auf mich'],
  ['entwurf', 'Entwurf/Lücke'],
  ['offen', 'mit offenen Karten'],
];

/**
 * Which nodes a search shows. `opt`: `{ q, f: {wartet, entwurf, offen}, aliasse: Map<knotenId, string[]>,
 * wartet: Set<task> }`. Returns `{ aktiv, treffer: Set<key>, sichtbar: Set<key> }`: a hit passes every
 * active criterion itself; its ancestors are visible too.
 */
function boardBaumFilter(wurzeln, opt) {
  const woerter = String(opt.q ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const f = opt.f || {};
  const aktiv = woerter.length > 0 || !!(f.wartet || f.entwurf || f.offen);
  const treffer = new Set();
  const sichtbar = new Set();
  if (!aktiv) return { aktiv, treffer, sichtbar };
  const passt = (n) => {
    if (n.art === 'bereich' || n.art === 'gruppe' || n.art === 'verweis') return false; // ↗ rows are no hits (K6)
    if (n.art === 'karte' && !n.haupt) return false; // a reference copy is no hit of its own
    if (woerter.length) {
      const hay = `${n.name} ${(opt.aliasse?.get(n.id) || []).join(' ')}`.toLowerCase();
      if (!woerter.every((w) => hay.includes(w))) return false;
    }
    if (f.wartet && !(n.art === 'karte' && opt.wartet?.has(n.id.slice('karte:'.length)))) return false;
    if (f.entwurf && !(n.textStand === 'entwurf' || n.textStand === 'luecke')) return false;
    if (f.offen) {
      const offen = n.art === 'karte' ? n.status !== 'fertig' : (n.zaehler?.offen ?? 0) > 0;
      if (!offen) return false;
    }
    return true;
  };
  const walk = (n) => {
    let vis = false;
    for (const k of n.kinder) if (walk(k)) vis = true;
    if (passt(n)) {
      treffer.add(n.key);
      vis = true;
    }
    if (vis) sichtbar.add(n.key);
    return vis;
  };
  for (const w of wurzeln) walk(w);
  return { aktiv, treffer, sichtbar };
}

Object.assign(CodemanApp.prototype, {
  _boardBaumSuche() {
    const b = this._board;
    return (b.baumSuche = b.baumSuche || { q: '', f: { wartet: false, entwurf: false, offen: false } });
  },

  /** The current result, or null while no search or filter is on. */
  _boardBaumSicht() {
    const b = this._board;
    const st = this._boardBaumSuche();
    const aliasse = new Map();
    for (const x of b.begriffe?.liste || []) {
      if (!aliasse.has(x.knoten)) aliasse.set(x.knoten, []);
      aliasse.get(x.knoten).push(x.alias);
    }
    const wartet = new Set((b.list?.cards || []).filter((c) => c.wartet || c.category === 'wait').map((c) => c.task));
    const r = boardBaumFilter(b.baum.data.wurzeln, { q: st.q, f: st.f, aliasse, wartet });
    return r.aktiv ? r : null;
  },

  /** The search line above the list; built once, then only updated, so typing keeps its focus. */
  _boardBaumToolbar(box) {
    let tb = box.querySelector(':scope > .pb-baum-tb');
    if (!tb) {
      tb = boardEl('div', 'pb-baum-tb');
      tb.setAttribute('role', 'search');
      const input = document.createElement('input');
      input.type = 'search';
      input.id = 'pbBaumSuche';
      input.className = 'pb-input pb-baum-suche';
      input.placeholder = 'Suchen: Namen, Alias, Karten …';
      input.setAttribute('aria-label', 'Im Baum suchen');
      input.setAttribute('aria-keyshortcuts', '/');
      input.autocomplete = 'off';
      input.oninput = () => {
        this._boardBaumSuche().q = input.value;
        this._renderBoard();
      };
      input.onkeydown = (ev) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          if (input.value) {
            input.value = '';
            this._boardBaumSuche().q = '';
            this._renderBoard();
          } else input.blur();
        } else if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          input.blur();
          const s = this._board.baum;
          document.querySelector(`.pb-baum-row[data-key="${boardCssEsc(s.focus ?? s.sel ?? '')}"]`)?.focus?.();
        }
      };
      const chips = boardEl('div', 'pb-baum-chips');
      for (const [k, t] of BAUM_FILTER) {
        const c = boardEl('button', 'pb-chip', t);
        c.type = 'button';
        c.dataset.filter = k;
        c.onclick = () => {
          const st = this._boardBaumSuche();
          st.f[k] = !st.f[k];
          this._renderBoard();
        };
        chips.append(c);
      }
      const n = boardEl('span', 'pb-mono pb-baum-n');
      n.setAttribute('aria-live', 'polite');
      const weg = boardEl('button', 'pb-btn pb-baum-tb-zu', 'Zurücksetzen');
      weg.type = 'button';
      weg.onclick = () => {
        const st = this._boardBaumSuche();
        st.q = '';
        st.f = { wartet: false, entwurf: false, offen: false };
        this._renderBoard();
      };
      tb.append(input, chips, n, weg);
      box.prepend(tb);
    }
    // Keep the toolbar in step with the state (the field only when it is not what changed).
    const st = this._boardBaumSuche();
    const input = tb.querySelector('input');
    if (input.value !== st.q) input.value = st.q;
    for (const c of tb.querySelectorAll('.pb-chip')) c.setAttribute('aria-pressed', String(!!st.f[c.dataset.filter]));
    const sicht = this._boardBaumSicht();
    tb.querySelector('.pb-baum-n').textContent = sicht ? `${sicht.treffer.size} Treffer` : '';
    tb.querySelector('.pb-baum-tb-zu').hidden = !sicht;
    return tb;
  },

  /** `/` anywhere in the tree view: the focus goes to the search (not from a text field: _boardKeys). */
  _boardBaumSucheFokus() {
    const el = document.getElementById('pbBaumSuche');
    if (!el) return false;
    el.focus();
    el.select?.();
    return true;
  },
});
