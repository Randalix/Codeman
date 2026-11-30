/**
 * @fileoverview Folders in the Baum view, part 2 (O2; downstream, Randalix fork; vertrag-ordner.md §6):
 * the bar above the list ("n markiert: In Ordner… / Neuer Ordner / Verknüpfen…", Rückgängig, Spur),
 * the row menu (right click, long press on a phone), the folder choice list ("Verschieben nach…",
 * "Verknüpfen mit…") and the trail (GET …/ordnung/verlauf, newest first, taken-back steps struck out).
 *
 * Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge), board-baum-ordner-ui.js (_boardOrd…)
 * @loadorder after board-baum-ordner-ui.js
 */

const ORD_SPUR_MAX = 100;

Object.assign(CodemanApp.prototype, {
  // ── Bar, menu, folder choice, trail ─────────────────────────────────────

  /** The bar above the list: marked rows, Ctrl+Z, the trail. */
  _boardOrdLeiste(box) {
    const s = this._boardOrd();
    const bar = boardEl('div', 'pb-ord-leiste');
    const knopf = (text, fn, title) => {
      const k = boardEl('button', 'pb-btn', text);
      k.type = 'button';
      if (title) k.title = title;
      k.onclick = fn;
      bar.append(k);
      return k;
    };
    if (s.mehr.size > 1) {
      bar.append(boardEl('b', null, `${s.mehr.size} markiert:`));
      knopf('In Ordner …', () => this._boardOrdWahlOeffnen('legen', [...s.mehr]));
      knopf(
        'Neuer Ordner',
        () => this._boardOrdNeu(s.focus ?? [...s.mehr][0], { knoten: [...s.mehr] }),
        'F oder Strg+G'
      );
      knopf('Verknüpfen …', () => this._boardOrdWahlOeffnen('verknuepfen', [...s.mehr]));
      knopf(
        '✕',
        () => {
          s.mehr.clear();
          this._renderBoard();
        },
        'Auswahl aufheben (Esc)'
      );
    }
    const z = knopf(
      '↶ Rückgängig',
      () => this._boardOrdRueck(),
      s.undo.length ? `Zurück: ${s.undo[s.undo.length - 1].titel} (Strg+Z)` : 'Strg+Z'
    );
    z.disabled = !s.undo.length;
    knopf(s.spurOffen ? 'Spur ✕' : 'Spur', () => this._boardOrdSpurUmschalten());
    const hinweis = boardEl('span', 'pb-ord-hinweis');
    hinweis.id = 'pbOrdHinweis';
    hinweis.setAttribute('role', 'status');
    bar.append(hinweis);
    box.append(bar);
  },

  _boardOrdMenue(key, x, y) {
    const s = this._boardOrd();
    // A phone may send both the long press and contextmenu: open once (review O2 K3).
    const jetzt = Date.now();
    if (s.menue?.key === key && jetzt - (s.menueSeit ?? 0) < 800) return;
    s.menueSeit = jetzt;
    s.menue = { key, x, y };
    this._renderBoard();
  },

  /** The menu entries for a row (right click, long press). */
  _boardOrdMenuePunkte(key) {
    const n = this._boardOrdNode(key);
    if (!n) return [];
    const s = this._boardOrd();
    const keys = s.mehr.has(key) && s.mehr.size > 1 ? [...s.mehr] : [key];
    const out = [];
    const add = (text, fn) => out.push({ text, fn });
    if (this._boardOrdBewegbar(n)) {
      add('Verschieben nach …', () => this._boardOrdWahlOeffnen('legen', keys));
      add('Verknüpfen mit …', () => this._boardOrdWahlOeffnen('verknuepfen', keys));
    }
    if (this._boardOrdAblage(n)) {
      add('Verknüpfung verschieben nach …', () => this._boardOrdWahlOeffnen('ablage', [key]));
      add('Verknüpfung entfernen', () => this._boardOrdAblageWeg(key));
    }
    if (this._boardOrdListbar(n)) {
      add('Nach oben', () => this._boardOrdSortiere(key, -1));
      add('Nach unten', () => this._boardOrdSortiere(key, 1));
    }
    if (n.art !== 'verweis' && n.art !== 'gruppe')
      add('Neuer Ordner hier', () => this._boardOrdNeu(key, { knoten: keys.length > 1 ? keys : null }));
    if (n.art === 'ordner' || n.art === 'bereich')
      add('Neuer Ordner darin', () => this._boardOrdNeu(key, { darin: true }));
    if (n.art === 'ordner') {
      add('Umbenennen (F2)', () => {
        s.umbenennen = key;
        this._renderBoard();
      });
      if (n.vorschlag) {
        add('Bestätigen (samt Inhalt)', () => this._boardOrdOrdnerTat(key, 'bestaetigen'));
        add('Ablehnen', () => this._boardOrdOrdnerTat(key, 'ablehnen'));
      }
      if (!n.kinder.some((k) => k.art !== 'gruppe'))
        add('Auflösen (leer)', () => this._boardOrdOrdnerTat(key, 'aufloesen'));
    }
    return out;
  },

  _boardOrdMenueEl(box) {
    const s = this._boardOrd();
    if (!s.menue) return;
    const m = boardEl('div', 'pb-ord-menue');
    m.setAttribute('role', 'menu');
    m.style.left = `${Math.max(4, s.menue.x)}px`;
    m.style.top = `${Math.max(4, s.menue.y)}px`;
    for (const p of this._boardOrdMenuePunkte(s.menue.key)) {
      const k = boardEl('button', 'pb-btn', p.text);
      k.type = 'button';
      k.setAttribute('role', 'menuitem');
      k.onclick = () => {
        s.menue = null;
        p.fn();
        this._renderBoard();
      };
      m.append(k);
    }
    const zu = boardEl('button', 'pb-btn', 'Schließen');
    zu.type = 'button';
    zu.onclick = () => {
      s.menue = null;
      this._renderBoard();
    };
    m.append(zu);
    box.append(m);
    setTimeout(() => m.querySelector('button')?.focus?.(), 0);
  },

  /** Every folder as "path / name", for the choice list. */
  _boardOrdAlleOrdner() {
    const s = this._board.baum;
    const out = [];
    const walk = (k, pfad) => {
      const name = k.art === 'ordner' || k.art === 'bereich' ? [...pfad, k.name] : pfad;
      if (k.art === 'ordner') out.push({ key: k.key, id: k.id, pfad: name.join(' / ') });
      for (const c of k.kinder) if (c.art === 'ordner' || c.art === 'bereich') walk(c, name);
    };
    for (const w of s.data.wurzeln) walk(w, []);
    return out;
  },

  _boardOrdWahlOeffnen(modus, keys) {
    const s = this._boardOrd();
    s.wahl = { modus, keys };
    s.menue = null;
    this._renderBoard();
  },

  _boardOrdWahlEl(box) {
    const s = this._boardOrd();
    const w = s.wahl;
    if (!w) return;
    const el = boardEl('div', 'pb-ord-wahl');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Ordner wählen');
    const titel = w.modus === 'verknuepfen' ? 'Verknüpfen mit …' : 'Verschieben nach …';
    el.append(boardEl('div', 'pb-panel-h', `${titel} (${w.keys.length})`));
    const ul = boardEl('div', 'pb-ord-wahl-liste');
    const geprueft = w.modus === 'legen' ? (k) => this._boardOrdVerbot(w.keys, k) : () => null;
    if (w.modus === 'legen' && w.keys.some((k) => this._boardOrdHeimat(k))) {
      const k = boardEl('button', 'pb-btn', 'An den Standardort (aus dem Ordner)');
      k.type = 'button';
      k.onclick = () => {
        s.wahl = null;
        this._boardOrdLegen(w.keys, null, undefined);
      };
      ul.append(k);
    }
    for (const o of this._boardOrdAlleOrdner()) {
      const nein = geprueft(o.key);
      const k = boardEl('button', 'pb-btn', o.pfad);
      k.type = 'button';
      k.disabled = !!nein;
      if (nein) k.title = nein;
      k.onclick = () => {
        s.wahl = null;
        if (w.modus === 'legen') this._boardOrdLegen(w.keys, o.id, undefined);
        else if (w.modus === 'ablage') this._boardOrdAblageNach(w.keys[0], o.id, undefined);
        else this._boardOrdVerknuepfe(w.keys, o.id, undefined);
      };
      ul.append(k);
    }
    if (!ul.childElementCount) ul.append(boardEl('p', 'pb-note', 'Es gibt noch keinen Ordner.'));
    const zu = boardEl('button', 'pb-btn', 'Abbrechen');
    zu.type = 'button';
    zu.onclick = () => {
      s.wahl = null;
      this._renderBoard();
    };
    el.append(ul, zu);
    box.append(el);
  },

  async _boardOrdSpurUmschalten() {
    const s = this._boardOrd();
    s.spurOffen = !s.spurOffen;
    this._renderBoard();
    if (!s.spurOffen) return;
    const p = this._boardProjekt?.();
    const d = await this._apiJson(`/api/board/projekt/${encodeURIComponent(p)}/ordnung/verlauf?limit=${ORD_SPUR_MAX}`);
    s.spur = Array.isArray(d?.zeilen) ? d.zeilen : [];
    this._renderBoard();
  },

  /** One trail line as text: what, who, when. */
  _boardOrdSpurText(z) {
    const name = (ref) => {
      const key = ref && this._board.baum.idx.byId.get(ref);
      return (key && this._boardOrdNode(key)?.name) || ref || '';
    };
    const was = {
      ordner: () => `Ordner „${z.name}“ angelegt`,
      name: () => `umbenannt in „${z.name}“`,
      platz: () =>
        `${z.knoten.length > 1 ? `${z.knoten.length} Zeilen` : name(z.knoten[0])} → ${z.heimat ? name(z.heimat) : 'Standardort'}`,
      folge: () => `sortiert in ${z.eltern === 'wurzel' ? 'oberster Ebene' : name(z.eltern)}`,
      ablage: () => `${name(z.knoten)} ${z.entfernt ? 'nicht mehr verknüpft in' : 'verknüpft in'} ${name(z.ordner)}`,
      bestaetigt: () => `Ordner ${name(`ordner:${z.key}`)} bestätigt`,
      abgelehnt: () => `Vorschlag ${z.key} abgelehnt`,
      aufgeloest: () => `Ordner ${z.key} aufgelöst`,
      wieder: () => `Ordner ${z.key} wieder da`,
    }[z.t];
    const wer =
      z.herkunft === 'import'
        ? 'Übernahme'
        : z.autor
          ? z.autor.name
          : z.klick?.quelle === 'browser-ui'
            ? 'Du (Joe)'
            : 'API';
    return { was: was ? was() : z.t, wer };
  },

  _boardOrdSpurEl(pane) {
    const s = this._boardOrd();
    if (!s.spurOffen) return;
    const box = boardEl('section', 'pb-ord-spur');
    box.append(boardEl('div', 'pb-panel-h', 'Spur der Ordnung'));
    if (!s.spur) {
      box.append(boardEl('p', 'pb-note', 'Lädt …'));
      pane.prepend(box);
      return;
    }
    const zurueck = new Set(s.spur.map((z) => z.rueck).filter(Boolean));
    const ul = boardEl('ul', 'pb-ord-spur-liste');
    for (const z of s.spur) {
      const { was, wer } = this._boardOrdSpurText(z);
      const li = boardEl('li', zurueck.has(z.id) ? 'zurueck' : null);
      li.append(
        boardEl('span', null, was),
        boardEl(
          'small',
          null,
          `${wer} · ${typeof boardAge === 'function' ? boardAge(z.ts) : z.ts}${z.rueck ? ' · nimmt zurück' : ''}`
        )
      );
      ul.append(li);
    }
    if (!s.spur.length) box.append(boardEl('p', 'pb-note', 'Noch keine Schritte.'));
    box.append(ul);
    pane.prepend(box);
  },
});
