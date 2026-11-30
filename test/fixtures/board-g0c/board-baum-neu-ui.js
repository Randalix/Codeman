/**
 * @fileoverview "+ Aufgabe hier" and "+ Punkt darunter" in the Baum view (Baum rund, part 1;
 * downstream, Randalix fork; see board-baum-ui.js).
 *
 * Both reuse the dialogs that exist already (board-plan-ui.js `_boardOpenDraft`, board-ziel-ui.js
 * `_boardZielNeuPunkt`) and only fill them from the node Joe stands on:
 *
 *   - "+ Aufgabe hier": the node is the new card's relation (`bezug[]`, a box he may clear); a
 *     milestone of the area is pre-selected as its place; it goes to the area's lead, else the
 *     coordinator. Every tree row has a "+" for it, the profile has the button, key N.
 *   - "+ Punkt darunter": the node is the parent (`eltern`), its area the area; on an area row the
 *     point starts at the top of that area. Key P.
 *
 * The browser is Joe's, so both are always offered; the server decides about rights on every write
 * and its refusal comes back as a toast. Nothing is written from here but what the dialogs write.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-plan-ui.js (_boardOpenDraft), board-ziel-ui.js (_boardZielNeuPunkt,
 *   _boardZielSession), board-baum-ui.js (_boardBaumSpringe, _boardBaumLoad)
 * @loadorder after board-baum-suche-ui.js
 */

Object.assign(CodemanApp.prototype, {
  /** The area key a node lies in (its tree root `bereich:<key>`), or null. */
  _boardBaumBereichVon(key) {
    const s = this._board.baum;
    let hit = s?.idx?.byKey.get(key);
    // Up to the area (a folder above the areas may stand over it).
    while (hit?.parent && !hit.node.id.startsWith('bereich:')) hit = s.idx.byKey.get(hit.parent.key);
    const id = hit?.node?.id;
    return typeof id === 'string' && id.startsWith('bereich:') ? id.slice('bereich:'.length) : null;
  },

  /** A node a task or point can hang under: not a group, not a reference copy. */
  _boardBaumNeuOk(n) {
    return !!n && !['gruppe', 'ordner', 'verweis'].includes(n.art) && !(n.art === 'karte' && !n.haupt);
  },

  /** A point can have children: everything but a card and a group. */
  _boardBaumPunktOk(n) {
    return !!n && !['gruppe', 'karte', 'ordner', 'verweis'].includes(n.art);
  },

  /** "+ Aufgabe hier" for a node: the dialog, filled from the node and its area. */
  _boardBaumNeuAufgabe(n) {
    const b = this._board;
    if (!this._boardBaumNeuOk(n)) return false;
    const bereich = this._boardBaumBereichVon(n.key);
    const area = (b.karte?.bereiche ?? []).find((x) => x.key === bereich) ?? null;
    const offen = (area ? area.meilensteine : []).filter((x) => x.status !== 'fertig');
    const msKey = n.id.startsWith('punkt:') ? n.id.slice('punkt:'.length) : null;
    const lead = area?.leitung ? this._boardZielSession?.(area.leitung) : null;
    this._boardOpenDraft?.(null, {
      projekt: this._boardProjekt?.(),
      abt: area?.abteilungen?.[0] ?? null,
      meilensteine: offen.map((x) => ({ key: x.key, name: x.name })),
      ms: msKey && offen.some((x) => x.key === msKey) ? msKey : null,
      an: lead,
      bezug: [{ ref: n.id, name: n.name }],
    });
    return true;
  },

  /** "+ Punkt darunter": the dialog with the node as parent (an area row: top level of that area). */
  _boardBaumNeuPunkt(n) {
    if (!this._boardBaumPunktOk(n)) return false;
    const s = this._board.baum;
    const bereich = this._boardBaumBereichVon(n.key);
    const istBereich = n.art === 'bereich';
    this._boardZielNeuPunkt?.({
      bereich,
      eltern: istBereich ? null : n.id.slice('punkt:'.length),
      elternName: n.name,
      fertig: async (p) => {
        if (s) s.offen.add(n.key);
        await this._boardBaumLoad?.();
        if (this._board.baum?.idx?.byId.has(`punkt:${p.key}`)) this._boardBaumSpringe?.(`punkt:${p.key}`, n.key);
      },
    });
    return true;
  },

  /** The small "+" at the end of a tree row (the row's own click selects; this one opens the dialog). */
  _boardBaumPlusKnopf(n) {
    if (!this._boardBaumNeuOk(n)) return null;
    const b = boardEl('button', 'pb-baum-plus', '+');
    b.type = 'button';
    b.tabIndex = -1;
    b.title = '+ Aufgabe hier';
    b.setAttribute('aria-label', `+ Aufgabe hier: ${n.name}`);
    b.onclick = (ev) => {
      ev.stopPropagation();
      this._boardBaumNeuAufgabe(n);
    };
    return b;
  },

  /** The two buttons in the profile of the selected node. */
  _boardBaumNeuKnoepfe(pane, n) {
    if (!this._boardBaumNeuOk(n)) return;
    const row = boardEl('div', 'pb-baum-neu');
    const a = boardEl('button', 'pb-btn pb-baum-neu-a', '+ Aufgabe hier');
    a.type = 'button';
    a.setAttribute('aria-keyshortcuts', 'N');
    a.onclick = () => this._boardBaumNeuAufgabe(n);
    row.append(a);
    if (this._boardBaumPunktOk(n)) {
      const p = boardEl('button', 'pb-btn pb-baum-neu-p', '+ Punkt darunter');
      p.type = 'button';
      p.setAttribute('aria-keyshortcuts', 'P');
      p.onclick = () => this._boardBaumNeuPunkt(n);
      row.append(p);
    }
    pane.append(row);
  },

  /** Keys N and P act on the selected node (the profile's node). */
  _boardBaumNeuTaste(key) {
    const s = this._board.baum;
    const n = s?.sel ? s.idx?.byKey.get(s.sel)?.node : null;
    if (!n) return false;
    return key === 'n' ? this._boardBaumNeuAufgabe(n) : this._boardBaumNeuPunkt(n);
  },
});
