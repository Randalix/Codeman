/**
 * @fileoverview Folders in the Baum view (O2; downstream, Randalix fork; vertrag-ordner.md §6).
 *
 * A folder is a shelf in the tree: a name, a parent, nothing else (no owner, no profile). Joe makes
 * one with "+ Ordner" on a row or key F (the name is typed in the row: Enter keeps, Esc drops),
 * renames with F2, sorts with Alt+↑/↓, lays a node into the folder above with Alt+→ and out with
 * Alt+←, marks several with Shift/Ctrl+click or Shift+↑/↓ (a bar offers "In Ordner…", "Neuer
 * Ordner", "Verknüpfen…"; F or Ctrl+G lays them into a new folder) and takes a step back with
 * Ctrl+Z or the button: up to 50 steps, each sent again as its counter step with `rueck`. The
 * right-click menu (on a phone: a long press) holds the same and "Verschieben nach…". Dragging is in
 * board-baum-ziehen-ui.js; the bar, the menu, the folder choice and the trail in
 * board-baum-ordner-leiste-ui.js.
 *
 * The server checks every step and decides on rights; a refusal comes back as a toast. Server text
 * only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge), board-plan-ui.js (boardPost), board-baum-ui.js (_boardBaumRows,
 *   _boardBaumLoad, _boardBaumSpringe, _boardBaumSelect)
 * @loadorder after board-baum-ui.js
 */

const ORD_UNDO_MAX = 50;

Object.assign(CodemanApp.prototype, {
  // ── Where things stand ──────────────────────────────────────────────────

  _boardOrd() {
    const s = this._board.baum;
    s.mehr = s.mehr || new Set();
    s.undo = s.undo || [];
    return s;
  },

  _boardOrdNode(key) {
    return this._board.baum?.idx?.byKey.get(key)?.node ?? null;
  },

  /** The parent node of a row (null: a root). */
  _boardOrdParent(key) {
    return this._board.baum?.idx?.byKey.get(key)?.parent ?? null;
  },

  /** A node a list names (no reference copy, no group, no ↗ row of a point). */
  _boardOrdListbar(n) {
    return !!n && !(n.art === 'karte' && !n.haupt) && n.art !== 'gruppe' && !n.id.startsWith('heim:');
  },

  /** A node that can be laid into a folder: a point, a card (main), an area, a folder. */
  _boardOrdBewegbar(n) {
    return this._boardOrdListbar(n) && n.art !== 'verweis';
  },

  /** The stored link a row stands for (`ablage:<id>`), else null. */
  _boardOrdAblage(n) {
    return n?.art === 'verweis' && n.id.startsWith('ablage:') ? n.id.slice('ablage:'.length) : null;
  },

  /** The ids of a parent's children as a list names them ('wurzel' for the top). */
  _boardOrdKinder(parent) {
    const s = this._board.baum;
    const kinder = parent ? parent.kinder : s.data.wurzeln;
    return kinder.filter((k) => this._boardOrdListbar(k)).map((k) => k.id);
  },

  /** The home of a node as it stands: the folder it lies in, else null (its default place). */
  _boardOrdHeimat(key) {
    const p = this._boardOrdParent(key);
    return p?.art === 'ordner' ? p.id : null;
  },

  /** The order area of a node: its area key, '#oben' for an area or a folder above the areas. */
  _boardOrdZone(key) {
    const n = this._boardOrdNode(key);
    if (!n) return null;
    if (n.art === 'bereich') return '#oben';
    for (let k = key; k; ) {
      const hit = this._board.baum.idx.byKey.get(k);
      if (!hit) break;
      if (hit.node.art === 'bereich') return hit.node.id.slice('bereich:'.length);
      k = hit.parent?.key ?? null;
    }
    return '#oben';
  },

  /** A folder's zone for what goes into it: its area, '#oben' above the areas. */
  _boardOrdZoneOrdner(key) {
    const p = this._boardOrdParent(key);
    return p ? this._boardOrdZone(key) : '#oben';
  },

  /** Why these nodes cannot go into that folder, or null. */
  _boardOrdVerbot(keys, ordnerKey) {
    const ziel = this._boardOrdNode(ordnerKey);
    if (ziel?.art !== 'ordner') return 'Nur in einen Ordner';
    const zone = this._boardOrdZoneOrdner(ordnerKey);
    for (const k of keys) {
      const n = this._boardOrdNode(k);
      if (!this._boardOrdBewegbar(n)) return 'Diese Zeile lässt sich nicht verschieben';
      if (n.art === 'bereich' && zone !== '#oben') return 'Ein Bereich liegt nur in einem Ordner ganz oben';
      if (n.art !== 'bereich' && this._boardOrdZone(k) !== zone) return 'Der Ordner liegt in einem anderen Bereich';
      if (n.art === 'ordner')
        for (let p = ordnerKey; p; p = this._boardOrdParent(p)?.key ?? null)
          if (p === k) return 'Ein Ordner kann nicht in sich selbst liegen';
    }
    return null;
  },

  /** The marked rows (or the focused one), as keys of movable nodes; only the topmost ones. */
  _boardOrdAuswahl() {
    const s = this._boardOrd();
    const keys = s.mehr.size > 1 ? [...s.mehr] : [s.focus ?? s.sel].filter(Boolean);
    return this._boardOrdOberste(keys.filter((k) => this._boardOrdNode(k)));
  },

  /**
   * Leave out every key whose ancestor is in the list too: a marked range over an open folder or
   * point takes the folder or point along, never its children one by one (review O2 W1).
   */
  _boardOrdOberste(keys) {
    const set = new Set(keys);
    return keys.filter((k) => {
      for (let p = this._boardOrdParent(k); p; p = this._boardOrdParent(p.key)) if (set.has(p.key)) return false;
      return true;
    });
  },

  // ── Writes, each with its counter step ──────────────────────────────────

  async _boardOrdPost(pfad, body) {
    const p = this._boardProjekt?.();
    const r = await boardPost(`/api/board/projekt/${encodeURIComponent(p)}/ordnung${pfad}`, body);
    if (!r.ok) {
      this._boardToast?.(`Nicht gespeichert: ${r.error}`);
      return null;
    }
    return r.data ?? {};
  },

  /** Remember a step: its counter steps, sent with `rueck` = the first line each step wrote. */
  _boardOrdMerke(titel, gegen) {
    const s = this._boardOrd();
    if (!gegen.length) return;
    s.undo.push({ titel, gegen });
    if (s.undo.length > ORD_UNDO_MAX) s.undo.shift();
  },

  async _boardOrdFertig(neu) {
    await this._boardBaumLoad?.();
    if (neu && this._board.baum?.idx?.byId.has(neu)) {
      const key = this._board.baum.idx.byId.get(neu);
      for (let p = this._boardOrdParent(key); p; p = this._boardOrdParent(p.key)) this._board.baum.offen.add(p.key);
      this._board.baum.focus = key;
    }
    this._renderBoard();
  },

  /** The counter steps that put these nodes back where they stand now (grouped by home). */
  _boardOrdZurueckNach(keys) {
    const gruppen = new Map();
    for (const k of keys) {
      const n = this._boardOrdNode(k);
      const heimat = this._boardOrdHeimat(k);
      const par = this._boardOrdParent(k);
      const index = this._boardOrdKinder(par).indexOf(n.id);
      const g = gruppen.get(heimat) ?? { knoten: [], index };
      g.knoten.push(n.id);
      g.index = Math.min(g.index, index);
      gruppen.set(heimat, g);
    }
    return [...gruppen].map(([heimat, g]) => ({ pfad: '/platz', body: { knoten: g.knoten, heimat, index: g.index } }));
  },

  /** Lay nodes into a folder (heimat `ordner:…`) or back to their default place (null). */
  async _boardOrdLegen(keys, heimat, index) {
    const ids = keys.map((k) => this._boardOrdNode(k)?.id).filter(Boolean);
    if (!ids.length) return false;
    const gegen = this._boardOrdZurueckNach(keys);
    const d = await this._boardOrdPost('/platz', { knoten: ids, heimat, ...(index !== undefined ? { index } : {}) });
    if (!d) return false;
    this._boardOrdMerke(
      'Verschieben',
      gegen.map((g) => ({ ...g, rueck: d.zeilen?.[0] }))
    );
    if (heimat && this._board.baum.idx.byId.has(heimat))
      this._board.baum.offen.add(this._board.baum.idx.byId.get(heimat));
    this._boardOrd().mehr.clear();
    await this._boardOrdFertig(ids[0]);
    return true;
  },

  /** Alt+↑/↓: one place up or down among its siblings. */
  async _boardOrdSortiere(key, delta) {
    const n = this._boardOrdNode(key);
    if (!this._boardOrdListbar(n)) return false;
    const par = this._boardOrdParent(key);
    const liste = this._boardOrdKinder(par);
    const i = liste.indexOf(n.id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= liste.length) return false;
    const eltern = par ? par.id : 'wurzel';
    const d = await this._boardOrdPost('/folge', { eltern, knoten: n.id, index: j });
    if (!d) return false;
    this._boardOrdMerke('Sortieren', [
      { pfad: '/folge', body: { eltern, knoten: n.id, index: i }, rueck: d.zeilen?.[0] },
    ]);
    await this._boardOrdFertig(n.id);
    return true;
  },

  /** Alt+→: into the folder just above (its last place); Alt+←: out of the folder it lies in. */
  async _boardOrdRein(key) {
    const par = this._boardOrdParent(key);
    const n = this._boardOrdNode(key);
    const kinder = par ? par.kinder : this._board.baum.data.wurzeln;
    const i = kinder.indexOf(n);
    const oben = kinder
      .slice(0, Math.max(0, i))
      .reverse()
      .find((k) => k.art === 'ordner');
    if (!oben) return this._boardToast?.('Darüber steht kein Ordner.') && false;
    const nein = this._boardOrdVerbot([key], oben.key);
    if (nein) return this._boardToast?.(nein) && false;
    return this._boardOrdLegen([key], oben.id, undefined);
  },

  async _boardOrdRaus(key) {
    const par = this._boardOrdParent(key);
    if (par?.art !== 'ordner') return this._boardToast?.('Die Zeile liegt in keinem Ordner.') && false;
    const oben = this._boardOrdParent(par.key);
    // One level up: into the folder above, else back to the default place (W1: never under a point).
    const heimat = oben?.art === 'ordner' ? oben.id : null;
    const index = heimat ? this._boardOrdKinder(oben).indexOf(par.id) + 1 : undefined;
    return this._boardOrdLegen([key], heimat, index);
  },

  /** A new folder: the name was typed in the row; `knoten` go in right after (two steps, one Ctrl+Z). */
  async _boardOrdAnlegen(name, eltern, index, knoten) {
    const d = await this._boardOrdPost('/ordner', { name, eltern, ...(index !== undefined ? { index } : {}) });
    if (!d) return false;
    const id = `ordner:${d.key}`;
    const gegen = [{ pfad: `/ordner/${d.key}/aufloesen`, body: {}, rueck: d.zeilen?.[0] }];
    if (knoten?.length) {
      const zurueck = this._boardOrdZurueckNach(knoten);
      const ids = knoten.map((k) => this._boardOrdNode(k).id);
      const p = await this._boardOrdPost('/platz', { knoten: ids, heimat: id, index: 0 });
      if (p) gegen.unshift(...zurueck.map((g) => ({ ...g, rueck: p.zeilen?.[0] })));
    }
    this._boardOrdMerke('Neuer Ordner', gegen);
    this._boardOrd().mehr.clear();
    const s = this._board.baum;
    if (eltern && s.idx.byId.has(eltern)) s.offen.add(s.idx.byId.get(eltern));
    s.offen.add(id);
    await this._boardOrdFertig(id);
    return true;
  },

  /** Where a new folder goes from a row: into a folder or area row ("darin"), else beside the row ("hier"). */
  _boardOrdNeuOrt(key, darin) {
    const n = this._boardOrdNode(key);
    if (!n) return { eltern: null, index: undefined, nach: null };
    if (darin && (n.art === 'ordner' || n.art === 'bereich')) return { eltern: n.id, index: 0, nach: key, darin: true };
    let par = this._boardOrdParent(key);
    let vor = n;
    // Beside a point's child: beside the point (folders hang under areas and folders only).
    while (par && par.art !== 'ordner' && par.art !== 'bereich') {
      vor = par;
      par = this._boardOrdParent(par.key);
    }
    const index = this._boardOrdKinder(par).indexOf(vor.id) + 1;
    return { eltern: par ? par.id : null, index, nach: vor.key };
  },

  /** Open the name line for a new folder (F, "+ Ordner", the menu). */
  _boardOrdNeu(key, opt = {}) {
    const s = this._boardOrd();
    const ort = this._boardOrdNeuOrt(key, opt.darin ?? false);
    s.neuOrdner = { ...ort, knoten: opt.knoten ?? null };
    s.menue = null;
    this._renderBoard();
    return true;
  },

  async _boardOrdUmbenennen(key, name) {
    const n = this._boardOrdNode(key);
    if (n?.art !== 'ordner' || name === n.name) return false;
    const fk = n.id.slice('ordner:'.length);
    const d = await this._boardOrdPost(`/ordner/${encodeURIComponent(fk)}/name`, { name });
    if (!d) return false;
    this._boardOrdMerke('Umbenennen', [
      { pfad: `/ordner/${encodeURIComponent(fk)}/name`, body: { name: n.name }, rueck: d.zeilen?.[0] },
    ]);
    await this._boardOrdFertig(n.id);
    return true;
  },

  async _boardOrdOrdnerTat(key, tat) {
    const n = this._boardOrdNode(key);
    if (n?.art !== 'ordner') return false;
    const fk = encodeURIComponent(n.id.slice('ordner:'.length));
    if (
      tat === 'ablehnen' &&
      !window.confirm(
        `Vorschlag „${n.name}“ ablehnen? Der Inhalt geht an seinen Standardort zurück. Das lässt sich nicht mit Strg+Z zurücknehmen.`
      )
    )
      return false;
    const d = await this._boardOrdPost(`/ordner/${fk}/${tat}`, {});
    if (!d) return false;
    if (tat === 'aufloesen')
      this._boardOrdMerke('Auflösen', [{ pfad: `/ordner/${fk}/wieder`, body: {}, rueck: d.zeilen?.[0] }]);
    this._boardToast?.(
      tat === 'bestaetigen'
        ? `„${n.name}“ bestätigt, samt Inhalt.`
        : tat === 'ablehnen'
          ? `„${n.name}“ abgelehnt.`
          : `„${n.name}“ aufgelöst.`
    );
    await this._boardOrdFertig(null);
    return true;
  },

  /** Link nodes into a folder (Alt on drop, "Verknüpfen…"); their home stays. */
  async _boardOrdVerknuepfe(keys, ordnerId, index) {
    const gegen = [];
    for (const k of keys) {
      const n = this._boardOrdNode(k);
      if (!this._boardOrdBewegbar(n)) continue;
      const d = await this._boardOrdPost('/ablage', {
        knoten: n.id,
        ordner: ordnerId,
        ...(index !== undefined ? { index } : {}),
      });
      if (d) gegen.push({ pfad: `/ablage/${d.ablage}/entfernen`, body: {}, rueck: d.zeilen?.[0] });
    }
    this._boardOrdMerke('Verknüpfen', gegen);
    this._boardOrd().mehr.clear();
    await this._boardOrdFertig(null);
    return gegen.length > 0;
  },

  /** A ↗ link row moved (dragging it moves only the link). */
  async _boardOrdAblageNach(key, ordnerId, index) {
    const n = this._boardOrdNode(key);
    const id = this._boardOrdAblage(n);
    const alt = this._boardOrdParent(key);
    if (!id || !alt) return false;
    const altIndex = this._boardOrdKinder(alt).indexOf(n.id);
    const d = await this._boardOrdPost(`/ablage/${id}`, {
      ordner: ordnerId,
      ...(index !== undefined ? { index } : {}),
    });
    if (!d) return false;
    this._boardOrdMerke('Verknüpfung verschieben', [
      { pfad: `/ablage/${id}`, body: { ordner: alt.id, index: altIndex }, rueck: d.zeilen?.[0] },
    ]);
    await this._boardOrdFertig(null);
    return true;
  },

  async _boardOrdAblageWeg(key) {
    const n = this._boardOrdNode(key);
    const id = this._boardOrdAblage(n);
    const ordner = this._boardOrdParent(key);
    if (!id || !ordner) return false;
    const d = await this._boardOrdPost(`/ablage/${id}/entfernen`, {});
    if (!d) return false;
    this._boardOrdMerke('Verknüpfung entfernen', [
      { pfad: '/ablage', body: { knoten: n.ziel, ordner: ordner.id }, rueck: d.zeilen?.[0] },
    ]);
    await this._boardOrdFertig(null);
    return true;
  },

  /** Ctrl+Z: the newest step's counter steps, in order, as one group. */
  async _boardOrdRueck() {
    const s = this._boardOrd();
    const step = s.undo.pop();
    if (!step) return this._boardToast?.('Nichts zum Zurücknehmen.') && false;
    const gruppe = step.gegen.length > 1 ? `rz-${Date.now().toString(36)}` : undefined;
    for (const g of step.gegen) {
      const d = await this._boardOrdPost(g.pfad, {
        ...g.body,
        ...(g.rueck ? { rueck: g.rueck } : {}),
        ...(gruppe ? { gruppe } : {}),
      });
      if (!d) break;
    }
    this._boardToast?.(`Zurückgenommen: ${step.titel}`);
    await this._boardOrdFertig(null);
    return true;
  },

  // ── Keys ────────────────────────────────────────────────────────────────

  /** Keys with modifiers and the folder keys; only in the tree, never from a text field. */
  _boardBaumOrdnerTaste(ev) {
    const b = this._board;
    const s = b?.baum;
    // The point page runs in the Baum view too: its keys are its own (review O2 K2).
    if (b?.view !== 'baum' || !s?.data || s.seite) return false;
    const t = ev.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
    const o = this._boardOrd();
    const key = s.focus ?? s.sel;
    const take = (fn) => {
      ev.preventDefault?.();
      fn();
      return true;
    };
    const strg = ev.ctrlKey || ev.metaKey;
    if (strg && !ev.altKey && ev.key.toLowerCase() === 'z') return take(() => this._boardOrdRueck());
    if (strg && !ev.altKey && ev.key.toLowerCase() === 'g')
      return take(
        () =>
          key &&
          this._boardOrdNeu(key, {
            knoten: this._boardOrdAuswahl().filter((k) => this._boardOrdBewegbar(this._boardOrdNode(k))),
          })
      );
    if (ev.altKey && !strg && key) {
      if (ev.key === 'ArrowUp') return take(() => this._boardOrdSortiere(key, -1));
      if (ev.key === 'ArrowDown') return take(() => this._boardOrdSortiere(key, 1));
      if (ev.key === 'ArrowRight') return take(() => this._boardOrdRein(key));
      if (ev.key === 'ArrowLeft') return take(() => this._boardOrdRaus(key));
      return false;
    }
    if (strg || ev.altKey) return false;
    if (ev.shiftKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && key) {
      const rows = this._boardBaumRows().filter((r) => r.typ === 'knoten');
      const i = rows.findIndex((r) => r.key === key);
      const r = rows[i + (ev.key === 'ArrowUp' ? -1 : 1)];
      if (!r) return take(() => {});
      return take(() => {
        // Only rows that can move are marked (no ↗ rows of a point, no groups).
        for (const k of [key, r.key]) if (this._boardOrdBewegbar(this._boardOrdNode(k))) o.mehr.add(k);
        s.focus = r.key;
        s.scrollTo = r.key;
        this._renderBoard();
      });
    }
    if ((ev.key === 'f' || ev.key === 'F') && key)
      return take(() =>
        this._boardOrdNeu(
          key,
          o.mehr.size > 1
            ? { knoten: this._boardOrdAuswahl().filter((k) => this._boardOrdBewegbar(this._boardOrdNode(k))) }
            : {}
        )
      );
    if (ev.key === 'F2' && key && this._boardOrdNode(key)?.art === 'ordner')
      return take(() => {
        o.umbenennen = key;
        this._renderBoard();
      });
    if (ev.key === 'Delete' && key) {
      // Entf removes only a stored link; on a ↗ row of a point (heim:) and anywhere else it does nothing.
      if (!this._boardOrdAblage(this._boardOrdNode(key))) return false;
      return take(() => this._boardOrdAblageWeg(key));
    }
    if (ev.key === 'Escape' && (o.menue || o.wahl || o.neuOrdner || o.umbenennen || o.mehr.size))
      return take(() => {
        if (o.menue || o.wahl) [o.menue, o.wahl] = [null, null];
        else if (o.neuOrdner || o.umbenennen) [o.neuOrdner, o.umbenennen] = [null, null];
        else o.mehr.clear();
        this._renderBoard();
      });
    return false;
  },

  /** Shift/Ctrl+click on a row: mark a range or one more (true: handled, no plain select). */
  _boardOrdKlick(ev, key) {
    const s = this._boardOrd();
    if (ev.shiftKey && (s.focus ?? s.sel)) {
      const rows = this._boardBaumRows().filter((r) => r.typ === 'knoten');
      const a = rows.findIndex((r) => r.key === (s.focus ?? s.sel));
      const z = rows.findIndex((r) => r.key === key);
      if (a < 0 || z < 0) return false;
      for (const r of rows.slice(Math.min(a, z), Math.max(a, z) + 1))
        if (this._boardOrdBewegbar(r.node)) s.mehr.add(r.key);
    } else if (ev.ctrlKey || ev.metaKey) {
      if (!s.mehr.size && (s.focus ?? s.sel)) s.mehr.add(s.focus ?? s.sel);
      if (s.mehr.has(key)) s.mehr.delete(key);
      else s.mehr.add(key);
    } else {
      s.mehr.clear();
      return false;
    }
    s.focus = key;
    this._renderBoard();
    return true;
  },

  // ── Rows ────────────────────────────────────────────────────────────────

  /** Extra rows: the name line of a new folder right after its place. */
  _boardOrdZusatzZeilen(rows) {
    const s = this._board.baum;
    const neu = s?.neuOrdner;
    if (!neu) return rows;
    const i = neu.nach ? rows.findIndex((r) => r.key === neu.nach) : -1;
    const at = rows[i];
    let j = i + 1;
    // Beside a row: after everything below it.
    if (at && !neu.darin) while (rows[j] && rows[j].level > at.level) j++;
    const level = at ? at.level + (neu.darin ? 1 : 0) : 0;
    rows.splice(i < 0 ? rows.length : j, 0, { typ: 'ordner-neu', key: '#ordner-neu', level });
    return rows;
  },

  /** The name field of a new folder or a rename: Enter keeps, Esc (or leaving it empty) drops. */
  _boardOrdNameFeld(start, fertig, abbruch) {
    const inp = boardEl('input', 'pb-ord-name');
    inp.type = 'text';
    inp.maxLength = 60;
    inp.value = start;
    inp.placeholder = 'Name des Ordners';
    inp.setAttribute('aria-label', 'Name des Ordners');
    let done = false;
    inp.onkeydown = (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' && inp.value.trim()) {
        done = true;
        fertig(inp.value.trim());
      } else if (ev.key === 'Escape') {
        done = true;
        abbruch();
      }
    };
    inp.onblur = () => {
      if (!done) abbruch();
    };
    inp.onclick = (ev) => ev.stopPropagation();
    setTimeout(() => inp.focus?.(), 0);
    return inp;
  },

  _boardOrdNeuZeile(r) {
    const s = this._boardOrd();
    const row = boardEl('div', 'pb-baum-row art-ordner pb-ord-neu');
    row.dataset.key = r.key;
    row.style.paddingInlineStart = `${8 + r.level * 18}px`;
    row.append(boardEl('span', 'pb-baum-tg', '▸'));
    const neu = s.neuOrdner;
    row.append(
      this._boardOrdNameFeld(
        '',
        (name) => {
          s.neuOrdner = null;
          this._boardOrdAnlegen(name, neu.eltern, neu.index, neu.knoten);
        },
        () => {
          s.neuOrdner = null;
          this._renderBoard();
        }
      )
    );
    if (neu.knoten?.length) row.append(boardEl('span', 'pb-mono', `${neu.knoten.length} Zeilen kommen hinein`));
    return row;
  },

  /** What a folder or ↗ row adds to a tree row; marks, the "+ Ordner" knob, the menu, the drag. */
  _boardOrdZeile(row, r) {
    const s = this._boardOrd();
    const n = r.node;
    if (s.mehr.has(r.key)) row.classList.add('pb-ord-mehr');
    const meta = row.querySelector('.pb-baum-meta');
    if (n.art === 'ordner') {
      if (s.umbenennen === r.key) {
        const t = row.querySelector('.pb-baum-t');
        t?.replaceWith(
          this._boardOrdNameFeld(
            n.name,
            (name) => {
              s.umbenennen = null;
              this._boardOrdUmbenennen(r.key, name);
            },
            () => {
              s.umbenennen = null;
              this._renderBoard();
            }
          )
        );
      }
      if (n.vorschlag) meta?.prepend(boardEl('span', 'pb-pill pb-ord-vorschlag', 'Vorschlag'));
      const drin = n.kinder.filter((k) => k.art !== 'verweis' && k.art !== 'gruppe').length;
      const teile = [`${drin} drin`, `${n.zaehler.offen} offen`];
      for (const el of meta?.querySelectorAll('.pb-mono') ?? []) if (/offen · /.test(el.textContent)) el.remove();
      meta?.append(boardEl('span', 'pb-mono', teile.join(' · ')));
      // The number of cards waiting below a folder is the mark `● n` every row carries (board-baum-ui.js).
    }
    if (n.unsicher) meta?.prepend(boardEl('span', 'pb-pill pb-ord-pruefen', '? prüfen'));
    if (n.inOrdnern) meta?.append(boardEl('span', 'pb-mono', `${n.inOrdnern} in Ordnern`));
    if (n.art === 'verweis') {
      const heim = n.heimat ? this._boardOrdNode(this._board.baum.idx.byId.get(n.heimat)) : null;
      const t = row.querySelector('.pb-baum-t');
      if (t) t.textContent = n.heimat ? `${n.name} · liegt in Ordner ${heim?.name ?? n.heimat}` : n.name;
      row.classList.add('springt');
      row.onclick = (ev) => {
        if (this._boardOrdKlick(ev, r.key)) return;
        this._boardBaumSpringe(n.ziel, r.key);
      };
    } else {
      const select = row.onclick;
      row.onclick = (ev) => {
        if (this._boardOrdKlick(ev, r.key)) return;
        select?.(ev);
      };
    }
    if (this._boardOrdBewegbar(n) && n.art !== 'bereich' && n.art !== 'karte') {
      const plus = boardEl('button', 'pb-ord-plus', '+ Ordner');
      plus.type = 'button';
      plus.tabIndex = -1;
      plus.title = 'Neuer Ordner (F)';
      plus.onclick = (ev) => {
        ev.stopPropagation();
        this._boardOrdNeu(r.key, { darin: n.art === 'ordner' });
      };
      row.append(plus);
    } else if (n.art === 'bereich') {
      const plus = boardEl('button', 'pb-ord-plus', '+ Ordner');
      plus.type = 'button';
      plus.tabIndex = -1;
      plus.title = 'Neuer Ordner in diesem Bereich (F)';
      plus.onclick = (ev) => {
        ev.stopPropagation();
        this._boardOrdNeu(r.key, { darin: true });
      };
      row.append(plus);
    }
    row.oncontextmenu = (ev) => {
      ev.preventDefault?.();
      this._boardOrdMenue(r.key, ev.clientX ?? 0, ev.clientY ?? 0);
    };
    this._boardOrdZiehbar?.(row, r);
  },
});
