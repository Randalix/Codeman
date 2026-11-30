/**
 * @fileoverview Dragging in the Baum view (O2; downstream, Randalix fork; vertrag-ordner.md §6).
 *
 * A row dropped onto a folder goes into it (orange frame); dropped between two rows it goes there (an
 * insert line). With Alt held on release it is linked instead of moved. Dragging a ↗ link row moves
 * only the link. An invalid target (another area, a folder into itself) shows its reason while
 * dragging and sends nothing. The insert position is counted over the children a list names (no
 * ↗ rows of a point, no reference copies, no groups; review O1 K4), as the server counts it.
 *
 * On a phone (≤ 599 px) nothing is dragged: a long press opens the row's menu instead.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-baum-ordner-ui.js (_boardOrd…)
 * @loadorder after board-baum-ordner-ui.js
 */

const ORD_LANG_MS = 550;

Object.assign(CodemanApp.prototype, {
  _boardOrdHandy() {
    return !!window.matchMedia?.('(max-width: 599px)')?.matches;
  },

  /** Where a drop on a row at height `y` (0..1) lands: into a folder, or before/after the row. */
  _boardOrdZielVon(key, y) {
    const n = this._boardOrdNode(key);
    if (!n) return null;
    if (n.art === 'ordner' && y > 0.25 && y < 0.75) return { art: 'rein', key };
    if (!this._boardOrdListbar(n)) return null;
    return { art: y <= 0.5 ? 'vor' : 'nach', key };
  },

  /**
   * What a drop does, or why not: `{ tat, args }` or `{ nein }`. `zieh` = `{ keys, ablage }`.
   */
  _boardOrdDropPlan(zieh, ziel, alt) {
    if (!ziel) return { nein: 'Hier kann nichts hin' };
    if (zieh.keys.includes(ziel.key)) return { nein: '' };
    // Into a folder.
    if (ziel.art === 'rein') {
      const f = this._boardOrdNode(ziel.key);
      if (zieh.ablage) return { tat: 'ablage', args: [zieh.keys[0], f.id, undefined] };
      if (alt) return { tat: 'verknuepfen', args: [zieh.keys, f.id, undefined] };
      const nein = this._boardOrdVerbot(zieh.keys, ziel.key);
      return nein ? { nein } : { tat: 'legen', args: [zieh.keys, f.id, undefined] };
    }
    // Between rows: the parent of the row decides.
    const par = this._boardOrdParent(ziel.key);
    const zielNode = this._boardOrdNode(ziel.key);
    const ids = zieh.keys.map((k) => this._boardOrdNode(k)?.id);
    const rest = this._boardOrdKinder(par).filter((id) => !ids.includes(id));
    const at = rest.indexOf(zielNode.id);
    if (at < 0) return { nein: 'Hier kann nichts hin' };
    const index = at + (ziel.art === 'nach' ? 1 : 0);
    if (par?.art === 'ordner') {
      if (zieh.ablage) return { tat: 'ablage', args: [zieh.keys[0], par.id, index] };
      if (alt) return { tat: 'verknuepfen', args: [zieh.keys, par.id, index] };
      const nein = this._boardOrdVerbot(zieh.keys, par.key);
      return nein ? { nein } : { tat: 'legen', args: [zieh.keys, par.id, index] };
    }
    if (zieh.ablage || alt) return { nein: 'Verknüpfen geht nur in einen Ordner' };
    // Not in a folder: only sorting among its own siblings, or back out to its default place.
    const parId = par ? par.id : 'wurzel';
    if (zieh.keys.length === 1 && (this._boardOrdParent(zieh.keys[0])?.id ?? 'wurzel') === parId)
      return { tat: 'folge', args: [zieh.keys[0], index] };
    const zuHause = zieh.keys.every((k) => this._boardOrdStandard(k) === parId);
    return zuHause
      ? { tat: 'legen', args: [zieh.keys, null, index] }
      : { nein: 'Hier nur sortieren oder in einen Ordner legen' };
  },

  /**
   * The default parent of a node that lies in a folder: the point that shows its ↗ row, else its
   * area ('wurzel' for an area or a top folder). Null when it is not known here.
   */
  _boardOrdStandard(key) {
    const n = this._boardOrdNode(key);
    if (!n) return null;
    const s = this._board.baum;
    const heim = s.idx.byKey.get(`heim:${n.id}`);
    if (heim?.parent) return heim.parent.id;
    if (n.art === 'bereich') return 'wurzel';
    const zone = this._boardOrdZone(key);
    if (zone === '#oben') return 'wurzel';
    if (n.art === 'ordner') return `bereich:${zone}`;
    // A sub-point has its point; a node without ↗ row in a folder lies directly under its area.
    return this._boardOrdHeimat(key) ? `bereich:${zone}` : (this._boardOrdParent(key)?.id ?? 'wurzel');
  },

  async _boardOrdDrop(plan) {
    const [a, b, c] = plan.args;
    if (plan.tat === 'legen') return this._boardOrdLegen(a, b, c);
    if (plan.tat === 'verknuepfen') return this._boardOrdVerknuepfe(a, b, c);
    if (plan.tat === 'ablage') return this._boardOrdAblageNach(a, b, c);
    if (plan.tat === 'folge') {
      const n = this._boardOrdNode(a);
      const liste = this._boardOrdKinder(this._boardOrdParent(a));
      // The index counts the siblings without the moved node: as a step from where it stands.
      const delta = b - liste.indexOf(n.id);
      return delta ? this._boardOrdSortiere(a, delta) : false;
    }
    return false;
  },

  _boardOrdHinweis(text) {
    const el = document.getElementById('pbOrdHinweis');
    if (el) el.textContent = text || '';
  },

  _boardOrdMarkeWeg() {
    for (const el of document.querySelectorAll('.pb-ord-rein, .pb-ord-vor, .pb-ord-nach, .pb-ord-verbot'))
      el.classList.remove('pb-ord-rein', 'pb-ord-vor', 'pb-ord-nach', 'pb-ord-verbot');
  },

  /** Make a row draggable (desktop) or long-pressable (phone). */
  _boardOrdZiehbar(row, r) {
    const n = r.node;
    if (this._boardOrdHandy()) {
      let t = null;
      row.addEventListener('touchstart', () => {
        clearTimeout(t);
        t = setTimeout(() => {
          const rect = row.getBoundingClientRect?.() ?? { left: 0, bottom: 0 };
          this._boardOrdMenue(r.key, rect.left + 16, rect.bottom);
        }, ORD_LANG_MS);
      });
      for (const ev of ['touchend', 'touchmove', 'touchcancel']) row.addEventListener(ev, () => clearTimeout(t));
      return;
    }
    const ablage = this._boardOrdAblage(n);
    if (!this._boardOrdBewegbar(n) && !ablage) {
      // Not draggable itself, but a drop target (between rows, or into a folder).
      if (n.id.startsWith('heim:') || n.art === 'gruppe') return;
    } else {
      row.draggable = true;
      row.addEventListener('dragstart', (ev) => {
        const s = this._boardOrd();
        const keys =
          !ablage && s.mehr.has(r.key) && s.mehr.size > 1
            ? this._boardOrdOberste([...s.mehr].filter((k) => this._boardOrdBewegbar(this._boardOrdNode(k))))
            : [r.key];
        s.zieh = { keys, ablage: !!ablage };
        ev.dataTransfer?.setData?.('text/plain', n.name);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'copyMove';
      });
      row.addEventListener('dragend', () => {
        this._boardOrd().zieh = null;
        this._boardOrdMarkeWeg();
        this._boardOrdHinweis('');
      });
    }
    const planFuer = (ev) => {
      const s = this._boardOrd();
      if (!s.zieh) return null;
      const rect = row.getBoundingClientRect?.() ?? { top: 0, height: 1 };
      const y = rect.height ? (ev.clientY - rect.top) / rect.height : 0.5;
      return this._boardOrdDropPlan(s.zieh, this._boardOrdZielVon(r.key, y), !!ev.altKey);
    };
    row.addEventListener('dragover', (ev) => {
      const plan = planFuer(ev);
      if (!plan) return;
      this._boardOrdMarkeWeg();
      if (plan.nein !== undefined) {
        row.classList.add('pb-ord-verbot');
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'none';
        this._boardOrdHinweis(plan.nein);
        return;
      }
      ev.preventDefault?.();
      const rect = row.getBoundingClientRect?.() ?? { top: 0, height: 1 };
      const y = rect.height ? (ev.clientY - rect.top) / rect.height : 0.5;
      const ziel = this._boardOrdZielVon(r.key, y);
      row.classList.add(ziel.art === 'rein' ? 'pb-ord-rein' : ziel.art === 'vor' ? 'pb-ord-vor' : 'pb-ord-nach');
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = plan.tat === 'verknuepfen' ? 'link' : 'move';
      this._boardOrdHinweis(plan.tat === 'verknuepfen' ? 'Loslassen: verknüpfen' : '');
    });
    row.addEventListener('dragleave', () =>
      row.classList.remove('pb-ord-rein', 'pb-ord-vor', 'pb-ord-nach', 'pb-ord-verbot')
    );
    row.addEventListener('drop', (ev) => {
      const plan = planFuer(ev);
      ev.preventDefault?.();
      this._boardOrdMarkeWeg();
      this._boardOrd().zieh = null;
      if (!plan || plan.nein !== undefined) {
        if (plan?.nein) this._boardToast?.(plan.nein);
        return;
      }
      this._boardOrdDrop(plan);
    });
  },
});
