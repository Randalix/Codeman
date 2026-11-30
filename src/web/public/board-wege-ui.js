/**
 * @fileoverview Paths through the tree and "Kenne ich" (Projektbaum v4b, B3; downstream, Randalix fork).
 *
 * A path (`GET /api/board/projekt/:p/wege`, contract §7) is a short list of nodes a lead put in
 * reading order, some of them side trips (`abstecher`). Joe walks it in the Baum view:
 *
 *   - the path bar on top of the profile: "x von n", one dot per step, ‹, "Kenne ich ›", "Weiter ›", ✕;
 *   - the steps carry their number in the tree (`data-knoten` rows get a badge);
 *   - at the foot of the profile the card "Weiter" names the next step;
 *   - a side trip shows a blue bar with "↩ zurück zu <step>";
 *   - the start: "▶ Hintergrund-Weg zu dieser Frage" at a decision with a path whose `ziel` is it, and
 *     "▶ Grundkurs" at an area whose path ends in `bereich:<key>`.
 *
 * The state is only in the browser: `this._board.weg = { key, i }`, mirrored to `?weg=<key>&i=<n>` in
 * the address (replaceState; opening such an address starts the path). "Kenne ich"
 * (`kenne.jsonl`, `GET …/kenne`, `POST …/kenne {knoten, an}`, only Joe's click) dims what Joe knows.
 * Same rules as board-ui.js: server text only through textContent.
 *
 * `boardWegPlan(weg, i)` is pure.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-plan-ui.js (boardPost), board-baum-ui.js (_boardBaumGoto)
 * @loadorder after board-thema-ui.js
 */

/** Where a step leads: the position text, the way back from a side trip, the next step. Pure. */
function boardWegPlan(weg, i) {
  const n = weg.schritte.length;
  const s = weg.schritte[i];
  let zurueck = -1;
  if (s?.abstecher)
    for (let k = i - 1; k >= 0; k--)
      if (!weg.schritte[k].abstecher) {
        zurueck = k;
        break;
      }
  return {
    x: i + 1,
    n,
    abstecher: !!s?.abstecher,
    zurueck,
    weiter: i + 1 < n ? i + 1 : -1,
    zurueckName: zurueck >= 0 ? weg.schritte[zurueck].name : null,
    weiterName: i + 1 < n ? weg.schritte[i + 1].name : null,
  };
}

/** Whether a path's `ziel` names this decision (full id or an 8+ character prefix, either way). */
function boardWegZielPasst(ziel, id) {
  if (typeof ziel !== 'string' || !ziel.startsWith('entscheid:') || typeof id !== 'string') return false;
  const z = ziel.slice('entscheid:'.length);
  return z.length >= 8 && id.length >= 8 && (id.startsWith(z) || z.startsWith(id));
}

Object.assign(CodemanApp.prototype, {
  // ── Loading ────────────────────────────────────────────────────────────

  async _boardWegeLaden() {
    const b = this._board;
    const projekt = this._boardProjekt?.();
    if (!b || !projekt) return;
    const [wege, kenne] = await Promise.all([
      this._apiJson(`/api/board/projekt/${encodeURIComponent(projekt)}/wege`),
      this._apiJson(`/api/board/projekt/${encodeURIComponent(projekt)}/kenne`),
    ]);
    if (!b.open || projekt !== this._boardProjekt?.()) return;
    const liste = Array.isArray(wege) ? wege : Array.isArray(wege?.wege) ? wege.wege : null;
    let changed = false;
    if (liste && JSON.stringify(liste) !== JSON.stringify(b.wege)) {
      b.wege = liste;
      changed = true;
    }
    if (kenne && typeof kenne === 'object' && !Array.isArray(kenne)) {
      const k = kenne.knoten && typeof kenne.knoten === 'object' ? kenne.knoten : kenne;
      if (JSON.stringify(k) !== JSON.stringify(b.kenne)) {
        b.kenne = k;
        changed = true;
      }
    }
    // An address with ?weg=<key>&i=<n> starts that path once.
    if (!b.wegUrlGelesen && b.wege) {
      b.wegUrlGelesen = true;
      let q = null;
      try {
        q = new URLSearchParams(window.location.search);
      } catch {
        q = null;
      }
      const key = q?.get('weg');
      const w = key ? b.wege.find((x) => x.key === key) : null;
      if (w) {
        const i = Math.max(0, Math.min(w.schritte.length - 1, Number.parseInt(q.get('i') ?? '0', 10) || 0));
        b.weg = { key, i };
        this._boardWegGehe(i);
        return;
      }
    }
    if (changed) this._renderBoard?.();
  },

  _boardWeg() {
    const b = this._board;
    if (!b?.weg) return null;
    const w = (b.wege || []).find((x) => x.key === b.weg.key);
    return w ? { weg: w, i: Math.max(0, Math.min(w.schritte.length - 1, b.weg.i)) } : null;
  },

  // ── Walking ────────────────────────────────────────────────────────────

  /** Start a path at its first step: the tree opens, the step's node is selected. */
  _boardWegStart(key) {
    const b = this._board;
    if (!(b.wege || []).some((x) => x.key === key)) return;
    b.weg = { key, i: 0 };
    this._boardWegGehe(0);
  },

  /** Go to step `i`: the address, the node (a step the tree does not hold, a decision, shows its own card). */
  _boardWegGehe(i) {
    const b = this._board;
    const cur = this._boardWeg();
    if (!cur) return;
    const k = Math.max(0, Math.min(cur.weg.schritte.length - 1, i));
    b.weg = { key: cur.weg.key, i: k };
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('weg', cur.weg.key);
      u.searchParams.set('i', String(k));
      window.history.replaceState(null, '', u);
    } catch {
      /* no address to write (a test, a locked-down frame) */
    }
    const id = cur.weg.schritte[k].knoten;
    if (typeof id === 'string' && !id.startsWith('entscheid:')) this._boardBaumGoto?.(id, { still: true });
    else this._renderBoard?.();
  },

  _boardWegEnde() {
    const b = this._board;
    b.weg = null;
    try {
      const u = new URL(window.location.href);
      u.searchParams.delete('weg');
      u.searchParams.delete('i');
      window.history.replaceState(null, '', u);
    } catch {
      /* no address */
    }
    this._renderBoard?.();
  },

  /** The number a node carries in the tree while a path is open, or null. */
  _boardWegNr(id) {
    const cur = this._boardWeg();
    if (!cur) return null;
    const i = cur.weg.schritte.findIndex((s) => s.knoten === id);
    return i < 0 ? null : i + 1;
  },

  /** True for the step Joe stands on. */
  _boardWegAktuell(id) {
    const cur = this._boardWeg();
    return !!cur && cur.weg.schritte[cur.i].knoten === id;
  },

  // ── Drawing ────────────────────────────────────────────────────────────

  /** The bar on top of the profile; nothing while no path is open. */
  _boardWegLeiste(pane) {
    const cur = this._boardWeg();
    if (!cur) return;
    const { weg, i } = cur;
    const p = boardWegPlan(weg, i);
    const bar = boardEl('div', `pb-weg${p.abstecher ? ' abstecher' : ''}`);
    bar.setAttribute('role', 'navigation');
    bar.setAttribute('aria-label', `Weg: ${weg.name}`);
    const kopf = boardEl('div', 'pb-weg-kopf');
    kopf.append(boardEl('b', null, weg.name), boardEl('span', 'pb-mono', `${p.x} von ${p.n}`));
    const zu = boardEl('button', 'pb-btn pb-weg-zu', '✕');
    zu.type = 'button';
    zu.setAttribute('aria-label', 'Weg beenden');
    zu.onclick = () => this._boardWegEnde();
    kopf.append(zu);
    bar.append(kopf);
    const dots = boardEl('div', 'pb-weg-punkte');
    weg.schritte.forEach((s, k) => {
      const d = boardEl('button', `pb-weg-punkt${k === i ? ' jetzt' : ''}${s.abstecher ? ' ab' : ''}`);
      d.type = 'button';
      d.title = `${k + 1}: ${s.name}${s.abstecher ? ' (Abstecher)' : ''}`;
      d.setAttribute('aria-label', d.title);
      if (k === i) d.setAttribute('aria-current', 'step');
      d.onclick = () => this._boardWegGehe(k);
      dots.append(d);
    });
    bar.append(dots);
    if (p.abstecher) {
      const ab = boardEl('div', 'pb-weg-ab');
      ab.append(boardEl('span', null, 'Abstecher'));
      if (p.zurueck >= 0) {
        const back = boardEl('button', 'pb-btn pb-weg-zurueck', `↩ zurück zu ${p.zurueckName}`);
        back.type = 'button';
        back.onclick = () => this._boardWegGehe(p.zurueck);
        ab.append(back);
      }
      bar.append(ab);
    }
    const nav = boardEl('div', 'pb-weg-nav');
    const prev = boardEl('button', 'pb-btn', '‹');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Vorheriger Schritt');
    prev.disabled = i === 0;
    prev.onclick = () => this._boardWegGehe(i - 1);
    const kenne = boardEl('button', 'pb-btn pb-weg-kenne', 'Kenne ich ›');
    kenne.type = 'button';
    kenne.onclick = async () => {
      await this._boardKenneSetzen(weg.schritte[i].knoten, true);
      if (p.weiter >= 0) this._boardWegGehe(p.weiter);
      else this._boardWegEnde();
    };
    const weiter = boardEl('button', 'pb-btn primary pb-weg-weiter', p.weiter >= 0 ? 'Weiter ›' : 'Fertig');
    weiter.type = 'button';
    weiter.onclick = () => (p.weiter >= 0 ? this._boardWegGehe(p.weiter) : this._boardWegEnde());
    nav.append(prev, kenne, weiter);
    bar.append(nav);
    pane.append(bar);
    // A step that is a decision is not a tree node: its name and a note stand in the profile.
    const id = weg.schritte[i].knoten;
    if (typeof id === 'string' && id.startsWith('entscheid:')) {
      const f = boardEl('div', 'pb-weg-frage');
      f.append(boardEl('small', null, 'Die Frage'), boardEl('h2', null, weg.schritte[i].name ?? id));
      pane.append(f);
    }
  },

  /** The card "Weiter" at the foot of the profile: where the next step leads. */
  _boardWegWeiter(pane) {
    const cur = this._boardWeg();
    if (!cur) return;
    const p = boardWegPlan(cur.weg, cur.i);
    if (p.weiter < 0) return;
    const card = boardEl('button', 'pb-weg-karte');
    card.type = 'button';
    card.append(boardEl('small', null, `Weiter · ${p.x + 1} von ${p.n}`), boardEl('b', null, p.weiterName ?? ''));
    card.onclick = () => this._boardWegGehe(p.weiter);
    pane.append(card);
  },

  /** "▶ Hintergrund-Weg zu dieser Frage" under a decision, when a path leads to it; else null. */
  _boardWegKnopfFrage(entscheidId) {
    const w = (this._board?.wege || []).find((x) => boardWegZielPasst(x.ziel, entscheidId));
    if (!w) return null;
    const b = boardEl('button', 'pb-btn pb-weg-start', '▶ Hintergrund-Weg zu dieser Frage');
    b.type = 'button';
    b.title = w.name;
    b.onclick = () => {
      this._board.view = 'baum';
      this._boardWegStart(w.key);
    };
    return b;
  },

  /** "▶ Grundkurs" at an area with a path whose goal is the area; else null. */
  _boardWegKnopfBereich(knotenId) {
    const w = (this._board?.wege || []).find((x) => x.ziel === knotenId);
    if (!w) return null;
    const b = boardEl('button', 'pb-btn pb-weg-start', `▶ Grundkurs ${w.name}`);
    b.type = 'button';
    b.onclick = () => this._boardWegStart(w.key);
    return b;
  },

  // ── Kenne ich ──────────────────────────────────────────────────────────

  _boardKenne(id) {
    return this._board?.kenne?.[id] === true;
  },

  /** Set or clear "Kenne ich" for a node: at once on screen, saved by Joe's click; a refusal puts it back. */
  async _boardKenneSetzen(id, an, leise = false) {
    const b = this._board;
    const projekt = this._boardProjekt?.();
    if (!b || !projekt || typeof id !== 'string') return false;
    const vorher = b.kenne?.[id] === true;
    b.kenne = { ...(b.kenne || {}) };
    if (an) b.kenne[id] = true;
    else delete b.kenne[id];
    // `leise`: only the tree rows change (a card that is open stays open).
    const zeige = () => {
      if (leise) {
        for (const row of document.querySelectorAll('.pb-baum-row')) {
          if (row.dataset.knoten === id) row.classList.toggle('pb-kenne', b.kenne[id] === true);
        }
      } else this._renderBoard?.();
    };
    zeige();
    const r = await boardPost(`/api/board/projekt/${encodeURIComponent(projekt)}/kenne`, { knoten: id, an });
    if (!r.ok) {
      b.kenne = { ...(b.kenne || {}) };
      if (vorher) b.kenne[id] = true;
      else delete b.kenne[id];
      this._boardToast?.(`Nicht gespeichert: ${r.error}`);
      zeige();
      return false;
    }
    return true;
  },

  /** The "Kenne ich" button of a term's card (board-begriffe-ui.js). */
  _boardKenneKnopf(knoten) {
    const b = boardEl('button', 'pb-btn pb-kenne-knopf');
    b.type = 'button';
    const paint = () => {
      const an = this._boardKenne(knoten);
      b.textContent = an ? 'Kenne ich ✓' : 'Kenne ich';
      b.setAttribute('aria-pressed', String(an));
    };
    paint();
    b.onclick = async () => {
      b.disabled = true;
      await this._boardKenneSetzen(knoten, !this._boardKenne(knoten), true);
      b.disabled = false;
      paint();
    };
    return b;
  },
});
