/**
 * @fileoverview Plan Board view "Baum" (Baum 6a; downstream, Randalix fork; see board-ui.js).
 *
 * The project as an outline (GET /api/board/projekt/:p/baum, read only): area → milestone →
 * point / sub-point → cards, with the ↗ rows of every relation under both of its ends. On the
 * right the profile of the selected node: for a milestone the existing Steckbrief
 * (board-steckbrief-ui.js), else a short card with the relations.
 *
 * Keys: j/k next/previous row, ← fold (or to the parent), → unfold (or into the first child),
 * Enter select / jump. A click on a ↗ row jumps: the target unfolds, its row lights up briefly,
 * the profile changes; "← Zurück" (up to 40 jumps, browser only) goes back. On a phone (≤ 599 px)
 * the outline fills the screen and the profile is an overlay.
 *
 * Same rules as board-ui.js: server text only through textContent, touch targets ≥ 44 px, no
 * writes, nothing stored. Finished Taskwarrior cards carry only their title in the tree; their
 * details load when one is selected.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge), board-steckbrief-ui.js (_boardSteckbriefEl, _boardSteckbriefLoad),
 *   board-ziel-ui.js (_boardZielGo), board-fuerdich-ui.js (_boardRenderView calls _boardRenderBaum)
 * @loadorder after board-steckbrief-ui.js
 */

const BAUM_HISTORIE_MAX = 40;
const BAUM_BEZUG_FALTEN_AB = 3;
const BAUM_HERKUNFT = {
  board: 'Board',
  joe: 'Joe',
  agent: 'Agent',
  berechnet: 'berechnet',
  vorschlag: 'Vorschlag',
  text: 'Text',
};
const BAUM_STAND = { entwurf: 'Entwurf', luecke: 'Lücke', joe_ok: 'Joe: stimmt so' };
const BAUM_ART = {
  bereich: 'Bereich',
  meilenstein: 'Meilenstein',
  punkt: 'Punkt',
  unterpunkt: 'Unterpunkt',
  stelle: 'Stelle',
  karte: 'Karte',
  gruppe: 'Gruppe',
  ordner: 'Ordner',
  verweis: '↗',
};

/** Index of a tree: node key → { node, parent, level }, and the main node of each id. */
function boardBaumIndex(data) {
  const byKey = new Map();
  const byId = new Map();
  const walk = (node, parent, level) => {
    byKey.set(node.key, { node, parent, level });
    if (node.haupt !== false && !byId.has(node.id)) byId.set(node.id, node.key);
    for (const k of node.kinder) walk(k, node, level + 1);
  };
  for (const w of data.wurzeln) walk(w, null, 0);
  return { byKey, byId };
}

Object.assign(CodemanApp.prototype, {
  /** The tree of the shown project, loaded when the view opens and after every board update. */
  async _boardBaumLoad() {
    const b = this._board;
    const projekt = this._boardProjekt?.();
    if (!b || !projekt) return;
    b.baum = b.baum || { data: null, idx: null, offen: new Set(), sel: null, hist: [], bz: new Set(), projekt: null };
    const s = b.baum;
    const d = await this._apiJson(`/api/board/projekt/${encodeURIComponent(projekt)}/baum`);
    if (!b.open || b.baum !== s || projekt !== this._boardProjekt()) return;
    if (!d || !Array.isArray(d.wurzeln)) {
      if (!s.data) s.error = 'Der Baum konnte nicht geladen werden.';
    } else {
      const json = JSON.stringify(d);
      if (json === s.json) {
        this._boardPunktNachBaum?.();
        return;
      }
      const first = !s.data || s.projekt !== projekt;
      s.json = json;
      s.data = d;
      s.idx = boardBaumIndex(d);
      s.error = null;
      s.projekt = projekt;
      if (first) {
        s.offen = new Set(d.wurzeln.map((w) => w.key));
        s.sel = d.wurzeln[0]?.key ?? null;
        s.hist = [];
      } else if (s.sel && !s.idx.byKey.has(s.sel)) s.sel = d.wurzeln[0]?.key ?? null;
      this._boardBaumSelected(false);
    }
    // The point page (board-punkt-ui.js): a waiting address opens, an open page reloads its bits.
    this._boardPunktNachBaum?.();
    if (b.view === 'baum') this._renderBoard();
  },

  /**
   * Jump to a node from anywhere (a link in a text, a term's card): into the tree view, the node
   * unfolded and selected. A target the tree does not hold (a decision, a wiki page) says so.
   */
  async _boardBaumGoto(id, opt = {}) {
    const b = this._board;
    if (b.view !== 'baum') {
      b.view = 'baum';
      b.steckbrief = null;
      if (!b.baum?.data) await this._boardBaumLoad();
    }
    if (!b.baum?.idx) await this._boardBaumLoad();
    if (!b.baum?.idx) return;
    this._boardBaumSpringe(id, b.baum.sel, opt);
  },

  /**
   * Shows the tree with the first of `kandidaten` (node ids, best first) that the tree holds selected;
   * with none, just the tree as it stands. The way every old entry into the project view ends up here.
   */
  async _boardBaumZeigen(kandidaten) {
    const b = this._board;
    if (b.view !== 'baum') {
      if (b.baum?.seite) {
        b.baum.seite = null;
        this._boardPunktAdresse?.(null, 'replace');
      }
      b.view = 'baum';
      b.steckbrief = null;
    }
    if (!b.baum?.idx) await this._boardBaumLoad();
    const s = b.baum;
    const id = (kandidaten || []).filter(Boolean).find((i) => s?.idx?.byId.has(i) || s?.idx?.byKey.has(i));
    if (id) this._boardBaumSpringe(id, s.sel);
    else this._renderBoard();
  },

  /** The tree with `task`'s card selected: its own row, else its milestone, else its area. */
  _boardBaumZeigenKarte(task) {
    const z = this._board.karte?.zuordnung?.[task];
    return this._boardBaumZeigen([
      `karte:${task}`,
      z?.meilenstein ? `punkt:${z.meilenstein}` : null,
      z?.bereich ? `bereich:${z.bereich}` : null,
    ]);
  },

  /**
   * The cards below a node (its subtree) that wait for Joe: the main cards (no ↗ copies; a ↗ row has no
   * children, so a folder link never counts a card twice) cut with the ONE set of waiting tasks
   * (`_boardWartendeTasks`, the number at the tab). A Set of tasks: the unit is cards.
   */
  _boardBaumWartet(key) {
    const out = new Set();
    const node = this._board?.baum?.idx?.byKey.get(key)?.node;
    if (!node) return out;
    const wart = this._boardWartRender ?? this._boardWartendeTasks?.() ?? new Set();
    const walk = (k) => {
      if (k.art === 'karte' && k.haupt !== false) {
        const t = k.id.slice(6);
        if (wart.has(t)) out.add(t);
      }
      for (const c of k.kinder) walk(c);
    };
    walk(node);
    return out;
  },

  /** "3 Karten warten auf dich" (the unit is cards, not questions). */
  _boardWartetText(n) {
    return n === 1 ? '1 Karte wartet auf dich' : `${n} Karten warten auf dich`;
  },

  /** The mark `● n` of a tree row: a click opens "Für dich" narrowed to this node, the selection stays. */
  _boardBaumWartetMarke(node, n) {
    const m = boardEl('button', 'pb-baum-wartet', `● ${n}`);
    m.type = 'button';
    m.tabIndex = -1;
    m.title = this._boardWartetText(n);
    m.setAttribute('aria-label', m.title);
    m.onclick = (ev) => {
      ev.stopPropagation();
      this._boardFuerOeffnen?.({ filter: { knoten: node.key, name: node.name } });
    };
    return m;
  },

  /** The line "● n Karten warten auf dich → Für dich" of a profile or a point page; null when nothing waits. */
  _boardWartetZeileEl(node) {
    const n = this._boardBaumWartet(node.key).size;
    if (!n) return null;
    const zeile = boardEl('p', 'pb-wartet-knoten');
    zeile.append(boardEl('span', null, `● ${this._boardWartetText(n)} `));
    const go = boardEl('button', 'pb-link', '→ Für dich');
    go.type = 'button';
    go.onclick = () => this._boardFuerOeffnen?.({ filter: { knoten: node.key, name: node.name } });
    zeile.append(go);
    return zeile;
  },

  /** What the selection needs besides the tree: a milestone's Steckbrief, a finished card's detail. */
  _boardBaumSelected(render = true) {
    const b = this._board;
    const s = b.baum;
    // Any selection leaves the project profile (the head line of the list).
    if (s) s.wurzelSicht = false;
    const hit = s?.sel ? s.idx?.byKey.get(s.sel) : null;
    const n = hit?.node;
    if ((n?.art === 'meilenstein' || n?.thema) && n.id.startsWith('punkt:')) {
      const key = n.id.slice(6);
      // An early run (direct call) for another project than the one the list settled on is not this profile.
      if (b.steckbrief?.key !== key || (b.steckbrief.projekt && b.steckbrief.projekt !== this._boardProjekt?.())) {
        this._boardSteckbriefStop?.(b.steckbrief);
        b.steckbrief = { key, data: null, error: null };
        this._boardSteckbriefLoad?.();
      }
    } else if (!(b.steckbrief?.frueh && b.punktWartet?.key === b.steckbrief.key)) {
      // (An early run of a direct call survives the tree's first default selection: the page opens right after.)
      this._boardSteckbriefStop?.(b.steckbrief);
      b.steckbrief = null;
    }
    if (n?.art === 'karte' && n.erledigtTw) this._boardBaumKarteLaden(n.id.slice(6));
    this._boardAdresseSchreiben?.();
    if (render && b.view === 'baum') this._renderBoard();
  },

  /** The details of a finished Taskwarrior card, read when it is selected (not part of the tree). */
  async _boardBaumKarteLaden(task) {
    const s = this._board.baum;
    s.karten = s.karten || {};
    if (s.karten[task]) return;
    s.karten[task] = { laedt: true };
    const d = await this._apiJson(`/api/board/${encodeURIComponent(task)}`);
    s.karten[task] =
      d && d.card ? { card: d.card, notes: d.flow?.notes ?? [], kommentare: d.kommentare ?? [] } : { fehler: true };
    if (this._board.view === 'baum') this._renderBoard();
  },

  // ── Rows ────────────────────────────────────────────────────────────────

  /** The visible rows in order: nodes, and under an open node its ↗ groups and rows. */
  _boardBaumRows() {
    const s = this._board.baum;
    const rows = [];
    // A search or filter on: only hits and the rows that lead to them, their way unfolded, no relation rows.
    const sicht = this._boardBaumSicht?.() ?? null;
    const walk = (node, level) => {
      if (sicht && !sicht.sichtbar.has(node.key)) return;
      const kinder = sicht ? node.kinder.filter((k) => sicht.sichtbar.has(k.key)) : node.kinder;
      const offen = sicht ? kinder.length > 0 : s.offen.has(node.key);
      rows.push({
        typ: 'knoten',
        key: node.key,
        node,
        level,
        offen,
        hat: sicht ? kinder.length > 0 : node.kinder.length > 0 || node.bezuege.length > 0,
      });
      if (!offen) return;
      if (sicht) {
        for (const k of kinder) walk(k, level + 1);
        return;
      }
      const gruppen = new Map();
      for (const bz of node.bezuege) {
        const g = `${bz.richtung}|${bz.art}`;
        if (!gruppen.has(g)) gruppen.set(g, []);
        gruppen.get(g).push(bz);
      }
      for (const [g, list] of gruppen) {
        const gKey = `bzg:${node.key}:${g}`;
        const faltbar = list.length > BAUM_BEZUG_FALTEN_AB;
        const auf = !faltbar || s.bz.has(gKey);
        if (faltbar) rows.push({ typ: 'bezug-gruppe', key: gKey, level: level + 1, list, offen: auf, node });
        if (auf)
          for (const bz of list)
            rows.push({ typ: 'bezug', key: `bz:${node.key}:${bz.id}:${bz.richtung}`, level: level + 1, bz, node });
      }
      for (const k of node.kinder) walk(k, level + 1);
    };
    for (const w of s.data.wurzeln) walk(w, 0);
    // Folders (board-baum-ordner-ui.js): the name line of a new folder.
    return this._boardOrdZusatzZeilen?.(rows) ?? rows;
  },

  _boardBaumRowEl(r, fokus) {
    const s = this._board.baum;
    if (r.typ === 'ordner-neu' && this._boardOrdNeuZeile) return this._boardOrdNeuZeile(r);
    const row = boardEl('div', 'pb-baum-row');
    row.setAttribute('role', 'treeitem');
    row.dataset.key = r.key;
    // The node this row belongs to, for a later marker or route strip to attach to by selector.
    row.dataset.knoten = (r.node ?? s.idx.byKey.get(r.key)?.node)?.id ?? '';
    // What Joe knows is dimmed.
    if (r.typ === 'knoten' && this._boardKenne?.(row.dataset.knoten)) row.classList.add('pb-kenne');
    row.tabIndex = r.key === fokus ? 0 : -1;
    row.style.paddingInlineStart = `${8 + r.level * 18}px`;
    row.setAttribute('aria-level', String(r.level + 1));
    if (r.key === s.sel) {
      row.classList.add('sel');
      row.setAttribute('aria-selected', 'true');
    }
    if (r.key === s.mark) row.classList.add('mark');
    const toggle = (hat, offen, onToggle) => {
      const t = boardEl('button', 'pb-baum-tg', hat ? (offen ? '▾' : '▸') : '');
      t.type = 'button';
      t.tabIndex = -1;
      t.disabled = !hat;
      t.setAttribute('aria-label', offen ? 'Zuklappen' : 'Aufklappen');
      if (hat) {
        t.onclick = (ev) => {
          ev.stopPropagation();
          onToggle();
        };
      }
      return t;
    };
    if (r.typ === 'knoten') {
      const n = r.node;
      row.classList.add(`art-${n.art}`);
      if (n.art === 'karte' && !n.haupt) row.classList.add('bezug');
      // C-2 (C3e): a point whose state begins with "abgelöst" stands dimmed with the state as text; it stays clickable.
      if (n.abgeloest) row.classList.add('abgeloest');
      if (r.hat) row.setAttribute('aria-expanded', String(r.offen));
      row.append(toggle(r.hat, r.offen, () => this._boardBaumToggle(r.key)));
      const kopf = boardEl('span', 'pb-baum-name');
      if (n.punktArt) row.dataset.punktArt = n.punktArt;
      // On a path the step numbers stand in the tree, the current step marked.
      const nr = this._boardWegNr?.(n.id);
      if (nr) {
        row.classList.add('pb-weg-schritt');
        if (this._boardWegAktuell?.(n.id)) row.classList.add('pb-weg-jetzt');
        row.append(boardEl('span', 'pb-weg-nr', String(nr)));
      }
      kopf.append(boardEl('span', 'pb-baum-art', n.art === 'gruppe' ? '' : (n.artName ?? BAUM_ART[n.art])));
      kopf.append(boardEl('span', 'pb-baum-t', n.name));
      row.append(kopf);
      const meta = boardEl('span', 'pb-baum-meta');
      if (n.thema) {
        meta.append(boardEl('span', 'pb-pill pb-thema-badge', 'Thema'));
        if (n.textStand)
          meta.append(boardEl('span', `pb-pill stand-${n.textStand}`, BAUM_STAND[n.textStand] ?? n.textStand));
      }
      if (n.elternKonflikt) {
        const k = boardEl('span', 'pb-pill warn pb-baum-konflikt', 'Eltern?');
        k.title = n.elternKonflikt;
        meta.append(k);
      }
      if (n.art === 'karte' && !n.haupt) meta.append(boardEl('span', 'pb-pill', 'Bezug'));
      else if (n.art === 'karte' && n.status)
        meta.append(boardEl('span', `pb-pill ${n.status === 'fertig' ? 'ok' : ''}`, n.status));
      else if (n.status && n.art !== 'gruppe') meta.append(boardEl('span', 'pb-pill', n.status));
      if (n.abgeloest) meta.append(boardEl('span', 'pb-pill pb-baum-abgeloest', n.abgeloest));
      if (n.art !== 'karte' && n.art !== 'gruppe' && (n.zaehler.offen || n.zaehler.erledigt))
        meta.append(boardEl('span', 'pb-mono', `${n.zaehler.offen} offen · ${n.zaehler.erledigt} erledigt`));
      if (n.bezuege.length && !r.offen) meta.append(boardEl('span', 'pb-mono', `↗ ${n.bezuege.length}`));
      row.append(meta);
      const wartet = this._boardBaumWartet(r.key).size;
      if (wartet) row.append(this._boardBaumWartetMarke(n, wartet));
      const plus = this._boardBaumPlusKnopf?.(n);
      if (plus) row.append(plus);
      // A click only SELECTS and shows the profile at the right (Joe 30.11., replacing Review P2 K1: "a click
      // on the name opens"). The page opens on a double click (detail === 2, never >= 2: a triple click would
      // open twice; the row is re-rendered after the first click, so no dblclick listener), on Enter or with
      // the profile's "Ganze Seite" button (board-punkt-ui.js, §2). Only main points, not ↗ copies.
      const punkt = n.id.startsWith('punkt:') && n.haupt !== false;
      if (punkt) kopf.title = 'Doppelklick oder Enter: ganze Seite';
      row.onclick = (ev) => {
        this._boardBaumSelect(r.key, true);
        if (punkt && ev?.detail === 2 && this._boardPunktOeffnen) this._boardPunktOeffnen(n.id.slice(6));
      };
      // Folders, ↗ rows, marks, the menu, dragging (board-baum-ordner-ui.js, board-baum-ziehen-ui.js).
      this._boardOrdZeile?.(row, r);
    } else if (r.typ === 'bezug-gruppe') {
      row.classList.add('bezug-gruppe');
      row.setAttribute('aria-expanded', String(r.offen));
      row.append(toggle(true, r.offen, () => this._boardBaumBezugToggle(r.key)));
      const first = r.list[0];
      row.append(
        boardEl('span', 'pb-baum-t', `↗ ${first.richtung === 'ein' ? '← ' : ''}${first.artName} · ${r.list.length}`)
      );
      row.onclick = () => this._boardBaumBezugToggle(r.key);
    } else {
      const bz = r.bz;
      row.classList.add('bezug-zeile');
      row.append(toggle(false, false, () => {}));
      const t = boardEl('span', 'pb-baum-name');
      t.append(boardEl('span', 'pb-baum-art', '↗'));
      t.append(boardEl('span', 'pb-baum-t', `${bz.richtung === 'ein' ? 'von ' : ''}${bz.artName}: ${bz.zielName}`));
      row.append(t);
      const meta = boardEl('span', 'pb-baum-meta');
      meta.append(boardEl('span', 'pb-pill', BAUM_HERKUNFT[bz.herkunft] ?? bz.herkunft));
      meta.append(
        boardEl('span', `pb-pill ${bz.bestaetigt ? 'ok' : 'warn'}`, bz.bestaetigt ? 'bestätigt' : 'unbestätigt')
      );
      meta.append(boardEl('span', 'pb-mono', bz.ziel.length > 28 ? `${bz.ziel.slice(0, 28)}…` : bz.ziel));
      row.append(meta);
      if (bz.warum) row.title = bz.warum;
      if (bz.zielKnoten) {
        row.classList.add('springt');
        row.onclick = () => this._boardBaumSpringe(bz.zielKnoten, r.key);
      } else {
        row.classList.add('ohne-ziel');
        row.title = `${bz.warum ? `${bz.warum} · ` : ''}Dieses Ziel hat keinen Platz im Baum`;
        row.onclick = () => this._boardBaumSelect(r.key, false);
      }
    }
    return row;
  },

  _boardBaumToggle(key) {
    const s = this._board.baum;
    if (s.offen.has(key)) s.offen.delete(key);
    else s.offen.add(key);
    this._renderBoard();
  },

  _boardBaumBezugToggle(key) {
    const s = this._board.baum;
    if (s.bz.has(key)) s.bz.delete(key);
    else s.bz.add(key);
    this._renderBoard();
  },

  /** Select a row (node rows change the profile; on a phone the profile opens). */
  _boardBaumSelect(key, panel) {
    const s = this._board.baum;
    const node = s.idx?.byKey.get(key);
    s.focus = key;
    if (node) {
      s.sel = key;
      if (panel) s.panelOffen = true;
      this._boardBaumSelected(false);
    }
    this._renderBoard();
  },

  /** Jump to a node: unfold its ancestors, light its row, change the profile, remember where we came from. */
  _boardBaumSpringe(id, vonKey, opt = {}) {
    const b = this._board;
    const s = b.baum;
    const key = s.idx.byId.get(id) ?? (s.idx.byKey.has(id) ? id : null);
    if (!key) {
      this._boardToast?.('Dieses Ziel steht nicht im Baum.');
      return;
    }
    const from = s.sel;
    // A step of a path moves without filling "Zurück" (the path bar has its own way back).
    if (from && from !== key && !opt.still) {
      s.hist.push(from);
      if (s.hist.length > BAUM_HISTORIE_MAX) s.hist.shift();
    }
    for (let p = s.idx.byKey.get(key)?.parent; p; p = s.idx.byKey.get(p.key)?.parent) s.offen.add(p.key);
    s.sel = key;
    s.focus = key;
    s.mark = key;
    s.panelOffen = true;
    s.scrollTo = key;
    clearTimeout(s.markT);
    s.markT = setTimeout(() => {
      if (s.mark === key) s.mark = null;
      document.querySelector(`.pb-baum-row[data-key="${boardCssEsc(key)}"]`)?.classList.remove('mark');
    }, 1800);
    this._boardBaumSelected(false);
    this._renderBoard();
  },

  _boardBaumZurueck() {
    const s = this._board.baum;
    const key = s.hist.pop();
    if (!key || !s.idx.byKey.has(key)) {
      this._renderBoard();
      return;
    }
    for (let p = s.idx.byKey.get(key)?.parent; p; p = s.idx.byKey.get(p.key)?.parent) s.offen.add(p.key);
    s.sel = key;
    s.focus = key;
    s.scrollTo = key;
    s.panelOffen = true;
    this._boardBaumSelected(false);
    this._renderBoard();
  },

  // ── View ────────────────────────────────────────────────────────────────

  /** Renders the tree view; true (the card layout stays hidden). */
  _boardRenderBaum() {
    const b = this._board;
    for (const id of ['pbFuer', 'pbApp', 'pbZiel', 'pbKrumen', 'pbFilters']) {
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    }
    let box = document.getElementById('pbBaum');
    if (!box) {
      box = boardEl('main', 'pb-baum');
      box.id = 'pbBaum';
      const root = document.getElementById('problemBoard');
      const toast = document.getElementById('pbToast');
      if (toast) root?.insertBefore(box, toast);
      else root?.append(box);
    }
    box.hidden = false;
    this._renderBoardTop();
    const s = b.baum;
    if (!s?.data) {
      box.replaceChildren(boardEl('p', 'pb-note', s?.error || 'Lädt den Baum …'));
      if (!s) this._boardBaumLoad();
      return true;
    }
    // A point's page in place of the list (board-punkt-ui.js); the tree's state stays untouched.
    if (s.seite && this._boardPunktRender) return this._boardPunktRender(box);
    box.classList.remove('pb-ps-offen');
    box.querySelector(':scope > .pb-baum-tb')?.removeAttribute('hidden');
    const oldList = box.querySelector('.pb-baum-list');
    const scroll = oldList?.scrollTop ?? 0;
    // The search line stays (typing keeps its focus); list and profile are rebuilt.
    for (const el of box.querySelectorAll(':scope > :not(.pb-baum-tb)')) el.remove();
    this._boardBaumToolbar?.(box);
    this._boardOrdLeiste?.(box);
    box.classList.toggle('panel-offen', !!s.panelOffen);
    const list = boardEl('div', 'pb-baum-list');
    list.setAttribute('role', 'tree');
    list.setAttribute('aria-label', `Projektbaum ${s.data.name}`);
    const kopf = boardEl('div', 'pb-baum-kopf');
    const sm = s.data.summe;
    kopf.append(
      boardEl('b', null, s.data.name),
      boardEl(
        'span',
        'pb-mono',
        `${sm.punkte} Punkte · ${sm.karten} Karten · ${sm.stellen} Stellen · ${sm.bezuege} Bezüge`
      )
    );
    // The head line is the project's own row: a click shows the project profile (what finished lately).
    kopf.tabIndex = 0;
    kopf.setAttribute('role', 'button');
    kopf.classList.toggle('sel', !!s.wurzelSicht);
    kopf.setAttribute('aria-pressed', String(!!s.wurzelSicht));
    kopf.title = 'Steckbrief des Projekts';
    const zeigeWurzel = () => {
      s.wurzelSicht = true;
      s.panelOffen = true;
      this._renderBoard();
    };
    kopf.onclick = zeigeWurzel;
    kopf.onkeydown = (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      ev.stopPropagation();
      zeigeWurzel();
    };
    list.append(kopf);
    const rows = this._boardBaumRows();
    if (!rows.some((r) => r.key === s.focus)) s.focus = rows.some((r) => r.key === s.sel) ? s.sel : rows[0]?.key;
    // One set of waiting tasks for every row of this render (marks, folder numbers, the profile).
    this._boardWartRender = this._boardWartendeTasks?.() ?? new Set();
    try {
      for (const r of rows) list.append(this._boardBaumRowEl(r, s.focus));
      const pane = boardEl('aside', 'pb-baum-pane');
      pane.setAttribute('aria-label', 'Steckbrief');
      this._boardBaumPane(pane);
      box.append(list, pane);
    } finally {
      this._boardWartRender = null;
    }
    this._boardOrdMenueEl?.(box);
    this._boardOrdWahlEl?.(box);
    // Back from a point page: where the list stood before it opened.
    list.scrollTop = s.scrollZurueck ?? scroll;
    s.scrollZurueck = null;
    if (s.scrollTo) {
      const el = list.querySelector(`.pb-baum-row[data-key="${boardCssEsc(s.scrollTo)}"]`);
      el?.scrollIntoView?.({ block: 'center' });
      el?.focus?.({ preventScroll: true });
      s.scrollTo = null;
    }
    return true;
  },

  _boardBaumPane(pane) {
    const b = this._board;
    const s = b.baum;
    const hit = s.sel ? s.idx.byKey.get(s.sel) : null;
    const n = hit?.node;
    const bar = boardEl('div', 'pb-baum-bar');
    const zurueck = boardEl('button', 'pb-btn pb-baum-zurueck', '← Zurück');
    zurueck.type = 'button';
    const vor = s.hist.length ? s.idx.byKey.get(s.hist[s.hist.length - 1])?.node : null;
    if (vor) zurueck.textContent = `← ${vor.name.length > 34 ? `${vor.name.slice(0, 34)}…` : vor.name}`;
    zurueck.disabled = !s.hist.length;
    zurueck.onclick = () => this._boardBaumZurueck();
    const zu = boardEl('button', 'pb-btn pb-baum-zu', '✕');
    zu.type = 'button';
    zu.setAttribute('aria-label', 'Steckbrief schließen');
    zu.onclick = () => {
      s.panelOffen = false;
      this._renderBoard();
    };
    bar.append(zurueck, zu);
    pane.append(bar);
    if (s.wurzelSicht) {
      this._boardBaumWurzelPane(pane);
      return;
    }
    this._boardOrdSpurEl?.(pane);
    this._boardWegLeiste?.(pane);
    if (!n) {
      pane.append(boardEl('p', 'pb-note', 'Wähle links eine Zeile.'));
      return;
    }
    const head = boardEl('header', 'pb-baum-pk');
    head.append(
      boardEl('small', null, (n.artName ?? BAUM_ART[n.art]) + (n.art === 'karte' && !n.haupt ? ' (Bezug)' : ''))
    );
    head.append(boardEl('h2', null, n.name));
    // A level shows the short profile (board-levelseite-ui.js): title, mini map, a few numbers.
    const level = !!this._boardLevelLv?.(n);
    const pills = boardEl('div', 'pb-baum-pills');
    if (n.status) pills.append(boardEl('span', 'pb-pill', n.status));
    if (n.art !== 'karte' && n.art !== 'gruppe')
      pills.append(boardEl('span', 'pb-mono', `${n.zaehler.offen} offen · ${n.zaehler.erledigt} erledigt`));
    if (!level) head.append(pills);
    pane.append(head);
    const wartetZeile = this._boardWartetZeileEl(n);
    if (wartetZeile) pane.append(wartetZeile);
    if (level && this._boardLevelBaumPane(pane, n, hit)) return;
    // The picture board of an area (G2b, `uebersicht: "tafel"`) stands on top; everything the pane showed before stays below it.
    const tafel = n.art === 'bereich' ? this._boardTafelEl?.(n) : null;
    if (tafel) pane.append(tafel);
    // The matrix "Abgenommener Stand" (board-abnahme-ui.js): only for an area whose `seite` has the block `abnahme`.
    const abnahme = n.art === 'bereich' ? this._boardAbnahmeEl?.(n) : null;
    if (abnahme) pane.append(abnahme);
    // The whole page of a main point (not a ↗ copy); below 600px this is the only way in.
    if (n.id.startsWith('punkt:') && n.haupt !== false && this._boardPunktOeffnen) {
      const seite = boardEl('button', 'pb-btn primary pb-baum-seite', 'Ganze Seite ↗');
      seite.type = 'button';
      seite.onclick = () => this._boardPunktOeffnen(n.id.slice(6));
      pane.append(seite);
    }
    // The folders a node is linked into besides its home (links never count).
    if (n.liegtAuch?.length) {
      const auch = n.liegtAuch.map((id) => s.idx.byKey.get(s.idx.byId.get(id))?.node?.name ?? id);
      pane.append(boardEl('p', 'pb-note', `Liegt auch in: ${auch.join(', ')}`));
    }
    this._boardBaumNeuKnoepfe?.(pane, n);
    this._boardBaumBezugEl?.(pane, n);

    if (b.steckbrief && n.art === 'meilenstein' && this._boardSteckbriefEl) {
      const sb = this._boardSteckbriefEl();
      sb.classList.add('pb-baum-sb');
      pane.append(sb);
    }
    if (n.art === 'karte') this._boardBaumKarte(pane, n);

    if (n.art === 'bereich') this._boardBaumAbhaengig(pane, n);

    if (n.bezuege.length) {
      pane.append(boardEl('div', 'pb-panel-h', `Bezüge (${n.bezuege.length})`));
      const ul = boardEl('ul', 'pb-baum-bz');
      for (const bz of n.bezuege) {
        const li = boardEl('li');
        const btn = boardEl('button', 'pb-btn pb-baum-bzb');
        btn.type = 'button';
        btn.append(
          boardEl('span', null, `↗ ${bz.richtung === 'ein' ? 'von ' : ''}${bz.artName}: ${bz.zielName}`),
          boardEl(
            'small',
            null,
            `${BAUM_HERKUNFT[bz.herkunft] ?? bz.herkunft} · ${bz.bestaetigt ? 'bestätigt' : 'unbestätigt'}${bz.warum ? ` · ${bz.warum}` : ''}`
          )
        );
        if (bz.zielKnoten) btn.onclick = () => this._boardBaumSpringe(bz.zielKnoten, s.sel);
        else btn.disabled = true;
        li.append(btn);
        ul.append(li);
      }
      pane.append(ul);
    } else if (n.art !== 'gruppe') pane.append(boardEl('p', 'pb-note', 'Keine Bezüge.'));
    if (n.art === 'bereich') {
      const kurs = this._boardWegKnopfBereich?.(n.id);
      if (kurs) pane.append(kurs);
    }
    this._boardWegWeiter?.(pane);
  },

  /**
   * "Abhängigkeiten" of an area (K1b, what level 2 of the old project view showed at its sides): the data are
   * the map's `bautAuf` (board.json), read exactly as level 2 read it. "baut auf" = the OTHER areas whose
   * `bautAuf` names this one; "ermöglicht" = this area's own `bautAuf` targets. The node of an area is
   * `bereich:<key>`, the key being the map area's key. A click jumps to that area's node.
   */
  _boardBaumAbhaengig(pane, n) {
    const m = this._board.karte;
    const s = this._board.baum;
    const sec = boardEl('section', 'pb-baum-abh');
    sec.append(boardEl('div', 'pb-panel-h', 'Abhängigkeiten'));
    pane.append(sec);
    if (!m) {
      sec.append(boardEl('p', 'pb-note', 'Lädt …'));
      return;
    }
    const key = n.id.slice('bereich:'.length);
    const area = m.bereiche.find((x) => x.key === key) ?? null;
    const vor = area ? m.bereiche.filter((x) => x !== area && (x.bautAuf || []).some((p) => p.nach === key)) : [];
    const nach = area ? (area.bautAuf || []).map((p) => m.bereiche.find((x) => x.key === p.nach)).filter(Boolean) : [];
    if (!vor.length && !nach.length) {
      sec.append(boardEl('p', 'pb-note', 'Nichts bekannt.'));
      return;
    }
    const liste = (titel, bereiche, art) => {
      const zeile = boardEl('div', `pb-baum-abh-zeile ${art}`);
      zeile.append(boardEl('b', null, `${titel}: `));
      if (!bereiche.length) zeile.append(boardEl('span', 'pb-note', '–'));
      for (const x of bereiche) {
        const knopf = boardEl('button', 'pb-link pb-baum-abh-b', `${x.kurz || x.name} · ${x.zaehler.offen} offen`);
        knopf.type = 'button';
        knopf.dataset.bereich = x.key;
        knopf.onclick = () => this._boardBaumSpringe(`bereich:${x.key}`, s.sel);
        zeile.append(knopf);
      }
      return zeile;
    };
    sec.append(liste('baut auf', vor, 'auf'), liste('ermöglicht', nach, 'ermoeglicht'));
  },

  /**
   * The profile of the project itself (a click on the head line of the list): the counts, what waits, and what
   * finished lately (K1b, Joe F5: the "Erledigt" list of the old overview, with its source).
   */
  _boardBaumWurzelPane(pane) {
    const b = this._board;
    const s = b.baum;
    const head = boardEl('header', 'pb-baum-pk');
    head.append(boardEl('small', null, 'Projekt'), boardEl('h2', null, s.data.name));
    const sm = s.data.summe;
    head.append(boardEl('p', 'pb-mono', `${sm.punkte} Punkte · ${sm.karten} Karten · ${sm.stellen} Stellen`));
    pane.append(head);
    const wart = this._boardWartendeTasks?.().size ?? 0;
    if (wart) {
      const zeile = boardEl('p', 'pb-wartet-knoten');
      zeile.append(boardEl('span', null, `● ${this._boardWartetText(wart)} `));
      const go = boardEl('button', 'pb-link', '→ Für dich');
      go.type = 'button';
      go.onclick = () => this._boardFuerOeffnen?.({});
      zeile.append(go);
      pane.append(zeile);
    }
    const m = b.karte;
    pane.append(boardEl('div', 'pb-panel-h', 'Erledigt'));
    if (!m || !this._boardZielErledigt) {
      pane.append(boardEl('p', 'pb-note', 'Lädt …'));
      return;
    }
    const fertig = this._boardZielAllMs(m).filter((x) => x.status === 'fertig');
    pane.append(
      this._boardZielErledigt(m, undefined, fertig, (ms) => this._boardBaumSpringe(`punkt:${ms.key}`, s.sel))
    );
  },

  /** A card in the profile: its state from the board list, or the lazily loaded detail of a finished TW card. */
  _boardBaumKarte(pane, n) {
    const b = this._board;
    const s = b.baum;
    const task = n.id.slice(6);
    const c = b.list?.cards?.find((x) => x.task === task);
    const kv = boardEl('dl', 'pb-baum-kv');
    const row = (k, v) => {
      if (v) kv.append(boardEl('dt', null, k), boardEl('dd', null, v));
    };
    if (c) {
      row('Stand', c.category);
      row('Zuständig', c.owner?.name ?? null);
      row('Abteilung', c.abt);
    }
    const dt = s.karten?.[task];
    if (n.erledigtTw) {
      if (!dt || dt.laedt) row('Details', 'Lädt …');
      else if (dt.fehler) row('Details', 'Konnten nicht geladen werden.');
      else {
        row('Abteilung', dt.card.abt);
        for (const e of dt.notes.slice(-5)) row('Notiz', e.text);
        for (const k of dt.kommentare.slice(-3)) row('Anmerkung', k.text);
      }
    }
    pane.append(kv);
    const open = boardEl('button', 'pb-btn primary', 'Karte öffnen');
    open.type = 'button';
    open.onclick = () => {
      b.steckbrief = null;
      b.view = 'projekt';
      this._boardZielGo?.(3, c?.abt ?? null, task);
    };
    pane.append(open);
  },

  /** Keys of the tree view: j/k, ← →, Enter. */
  _boardBaumKeys(ev) {
    const b = this._board;
    const s = b.baum;
    if (b.view !== 'baum' || !s?.data) return false;
    // `/`: the search line (not from a text field: _boardKeys already stood aside for those).
    if (ev.key === '/') {
      if (!this._boardBaumSucheFokus?.()) return false;
      ev.preventDefault?.();
      return true;
    }
    // N: a task on this node, P: a point below it (the dialogs of the Zielkarte, filled from the node).
    if (['n', 'N', 'p', 'P'].includes(ev.key)) {
      if (!this._boardBaumNeuTaste?.(ev.key.toLowerCase())) return false;
      ev.preventDefault?.();
      return true;
    }
    const rows = this._boardBaumRows();
    if (!rows.length) return false;
    const at = Math.max(
      0,
      rows.findIndex((r) => r.key === (s.focus ?? s.sel))
    );
    const go = (i) => {
      const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
      s.focus = r.key;
      if (r.typ === 'knoten') {
        s.sel = r.key;
        this._boardBaumSelected(false);
      }
      s.scrollTo = r.key;
      this._renderBoard();
    };
    const r = rows[at];
    switch (ev.key) {
      case 'j':
      case 'ArrowDown':
        go(at + 1);
        return true;
      case 'k':
      case 'ArrowUp':
        go(at - 1);
        return true;
      case 'ArrowLeft': {
        const open = r.typ === 'knoten' ? r.offen : r.typ === 'bezug-gruppe' ? r.offen : false;
        if (open && r.typ === 'knoten') this._boardBaumToggle(r.key);
        else if (open) this._boardBaumBezugToggle(r.key);
        else {
          const up = r.typ === 'knoten' ? s.idx.byKey.get(r.key)?.parent : r.node;
          const i = up ? rows.findIndex((x) => x.key === up.key) : -1;
          if (i >= 0) go(i);
        }
        return true;
      }
      case 'ArrowRight': {
        if (r.typ === 'knoten' && r.hat && !r.offen) this._boardBaumToggle(r.key);
        else if (r.typ === 'bezug-gruppe' && !r.offen) this._boardBaumBezugToggle(r.key);
        else if (rows[at + 1] && rows[at + 1].level > r.level) go(at + 1);
        return true;
      }
      case 'Enter':
        if (r.typ === 'bezug') {
          if (r.bz.zielKnoten) this._boardBaumSpringe(r.bz.zielKnoten, r.key);
        } else if (r.typ === 'bezug-gruppe') this._boardBaumBezugToggle(r.key);
        else {
          this._boardBaumSelect(r.key, true);
          const n = r.node;
          if (n?.id.startsWith('punkt:') && n.haupt !== false && this._boardPunktOeffnen)
            this._boardPunktOeffnen(n.id.slice(6));
        }
        return true;
      case 'Escape':
        if (s.panelOffen) {
          s.panelOffen = false;
          this._renderBoard();
          return true;
        }
        return false;
      default:
        return false;
    }
  },
});
