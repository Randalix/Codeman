/**
 * @fileoverview Families and the picture board of an area (G2b; downstream, Randalix fork; server:
 * src/board/board-familie.ts, routes/board-familie-routes.ts; seitenbaukasten-g2b-auftrag.md and its Nachtrag).
 *
 * Block `familie` (board-seite-ui.js registers it, this builds it from the profile answer's `familie`): on the parent
 * type's page "Familie <Ordner>" with "Was alle gemeinsam haben" (the field `gemeinsam`, one entry per line, each with the
 * comment button of a feature) and the other members as tiles; on another member's page the link to the parent type and the
 * siblings as tiles. A tile: the big tile picture (or none, no placeholder), the title, the sentence `unterschied`, the look
 * pill. A click on the tile opens the type; the picture carries the same buttons as every picture ("Kommentar", "✎ Änderung
 * wünschen"), and what is written there goes to the MEMBER's point (`basis` of the item), never to the page's own.
 * The picture board of an area (`uebersicht: "tafel"`): on top of the area's pane the three numbers and a block per family.
 * Everything from the server goes in through textContent, never as an HTML string.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-media-ui.js (boardUrl), board-seite-ui.js (BOARD_BAUSTEINE entry, _boardSeiteBildKnoepfe),
 *   board-levelkommentar-ui.js (_boardKmMerkmalKnoepfe), board-punkt-ui.js (_boardPunktOeffnen)
 * @loadorder after board-look-ui.js
 */

const BOARD_FAM_STUFE = { offen: 'offen', kandidat: 'Kandidat', abgenommen: 'abgenommen' };
/** A tile picture and a tile open the type; these elements keep their own click. */
const BOARD_FAM_EIGEN = 'button, a, input, textarea, label, .pb-km-pop, video';

/** The lines of the field `gemeinsam`: one entry per line (also split at ";" and "·" for a one-line field). */
function boardFamilieZeilen(text) {
  return String(text || '')
    .split(/\n|;|·|•/)
    .map((z) => z.trim())
    .filter(Boolean);
}

/** The look pill(s) of a member: the stage, and an older approval beside a newer candidate or "offen". */
function boardFamiliePille(look) {
  const box = boardEl('span', 'pb-fam-look');
  const ab = look.abnahme;
  const akt = look.aktuell;
  if (ab && akt && akt.id !== ab.id) {
    box.append(
      boardEl('span', 'pb-pill pb-look-pille abgenommen alt', 'Look: abgenommen (älter)'),
      boardEl(
        'span',
        `pb-pill pb-look-pille ${look.stufe}`,
        look.stufe === 'kandidat' ? 'neuer Kandidat' : 'jetzt offen'
      )
    );
  } else
    box.append(
      boardEl('span', `pb-pill pb-look-pille ${look.stufe}`, `Look: ${BOARD_FAM_STUFE[look.stufe] ?? look.stufe}`)
    );
  return box;
}

Object.assign(CodemanApp.prototype, {
  /** The base URL of a member's own point (what a comment or a drawing at its picture is written to). */
  _boardFamilieBasis(projekt, key) {
    return `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(key)}`;
  },

  /**
   * One tile of a member `m` ({key, titel, look?, bild?, unterschied?}). `eigen`: the key of the page it stands on, whose own
   * tile is not drawn by the caller. The picture keeps a fixed 16:9 shape (nothing jumps), loads lazily and carries the buttons.
   */
  _boardFamilieKachel(projekt, m) {
    const fig = boardEl('figure', 'pb-seite-bild pb-fam-kachel');
    fig.dataset.key = m.key;
    const basis = this._boardFamilieBasis(projekt, m.key);
    const auf = () => this._boardPunktOeffnen?.(m.key);
    let item = null;
    if (m.bild) {
      fig.dataset.bild = m.bild.id;
      const src = boardUrl(`${basis}/kopie/${encodeURIComponent(m.bild.id)}`);
      item = { id: m.bild.id, name: m.bild.name || m.titel, ortName: m.titel, src, basis };
      const flaeche = boardEl('div', 'pb-fam-bildflaeche');
      const img = boardEl('img', 'pb-fam-bildbild');
      img.loading = 'lazy';
      img.alt = m.bild.name || m.titel;
      img.draggable = false;
      img.src = src;
      img.addEventListener('error', () => {
        img.remove();
        flaeche.append(boardEl('span', 'pb-seite-fehler', `Bild nicht ladbar: ${m.bild.name || m.titel}`));
      });
      flaeche.append(img);
      fig.append(flaeche);
    }
    const cap = boardEl('figcaption', 'pb-seite-unter pb-fam-unter');
    const titel = boardEl('button', 'pb-link pb-fam-titel', m.titel);
    titel.type = 'button';
    titel.onclick = auf;
    const kopf = boardEl('div', 'pb-seite-bildkopf');
    kopf.append(titel);
    if (m.look) kopf.append(boardFamiliePille(m.look));
    cap.append(kopf);
    if (m.unterschied) cap.append(boardEl('p', 'pb-seite-satz pb-fam-satz', m.unterschied));
    if (item && this._boardSeiteBildKnoepfe) {
      const akt = boardEl('div', 'pb-seite-akt');
      this._boardSeiteBildKnoepfe(akt, fig, item);
      if (akt.children.length) cap.append(akt);
    }
    fig.append(cap);
    // A click anywhere on the tile that is no button or field of its own opens the type.
    fig.addEventListener('click', (ev) => {
      if (ev.target.closest?.(BOARD_FAM_EIGEN)) return;
      auf();
    });
    return fig;
  },

  /** The tiles of some members in a grid (one column on a phone, `minmax(220px, 1fr)` on a desktop). */
  _boardFamilieRaster(projekt, mitglieder) {
    const grid = boardEl('div', 'pb-fam-raster');
    for (const m of mitglieder) grid.append(this._boardFamilieKachel(projekt, m));
    return grid;
  },

  /** The small grey notes under a family or a board: a warning, "+ n weitere im Baum". */
  _boardFamilieHinweise(f) {
    const out = [];
    if (f.warnung) out.push(boardEl('p', 'pb-note pb-fam-warnung', f.warnung));
    if (f.weitere) out.push(boardEl('p', 'pb-note pb-fam-weitere', `+ ${f.weitere} weitere im Baum`));
    return out;
  },

  /** The block `familie` of a point page (called by the block registry of board-seite-ui.js); null without data. */
  _boardFamilieBau(ctx, cfg) {
    const f = ctx.d?.familie;
    if (!f) return null;
    const key = ctx.d.key;
    const projekt = ctx.d.projekt;
    const sec = ctx.sec(cfg, `Familie ${f.ordner.name}`);
    const istEltern = f.eltern === key;
    if (istEltern && f.gemeinsam) {
      const zeilen = boardFamilieZeilen(f.gemeinsam);
      const box = boardEl('div', 'pb-fam-gemeinsam');
      box.append(boardEl('h3', 'pb-fam-h', 'Was alle gemeinsam haben'));
      const ul = boardEl('ul', 'pb-fam-regeln');
      for (const z of zeilen) {
        const li = boardEl('li', 'pb-fam-regel');
        li.dataset.feld = 'gemeinsam';
        li.append(boardEl('span', 'pb-fam-regeltext', z));
        const akt = boardEl('span', 'pb-seite-akt');
        this._boardKmMerkmalKnoepfe?.(akt, li, 'gemeinsam', 'Was alle gemeinsam haben');
        if (akt.children.length) li.append(akt);
        ul.append(li);
      }
      box.append(ul);
      sec.append(box);
      // The comments at this field stand here, not under "Weitere Kommentare".
      ctx.gezeigt.felder.add('gemeinsam');
    } else if (f.eltern && !istEltern) {
      const eltern = f.mitglieder.find((m) => m.key === f.eltern);
      const zeile = boardEl('p', 'pb-fam-eltern');
      zeile.append('Die gemeinsamen Regeln stehen bei ');
      const a = boardEl('button', 'pb-link pb-fam-eltern-link', eltern?.titel ?? f.eltern);
      a.type = 'button';
      a.onclick = () => this._boardPunktOeffnen?.(f.eltern);
      zeile.append(a);
      sec.append(zeile);
    }
    const andere = f.mitglieder.filter((m) => m.key !== key);
    if (andere.length) sec.append(this._boardFamilieRaster(projekt, andere));
    else sec.append(boardEl('p', 'pb-note', 'Keine weiteren Typen in dieser Familie.'));
    for (const h of this._boardFamilieHinweise(f)) sec.append(h);
    sec.dataset.zahl = String(andere.length);
    return sec;
  },

  /** The tafel data of an area: loaded once, again when older than 30 s (a re-render picks the new data up). */
  _boardTafelDaten(projekt, bereich) {
    const b = this._board;
    const t =
      b.tafel && b.tafel.key === `${projekt}/${bereich}` ? b.tafel : (b.tafel = { key: `${projekt}/${bereich}` });
    const alt = t.geladenAm && Date.now() - t.geladenAm > 30_000;
    if (!t.laedt && (!t.geladenAm || alt) && !t.fehler) {
      t.laedt = true;
      Promise.resolve(
        this._apiJson?.(
          boardUrl(`/api/board/projekt/${encodeURIComponent(projekt)}/bereich/${encodeURIComponent(bereich)}/tafel`)
        )
      )
        .then((d) => {
          t.laedt = false;
          if (d) {
            t.data = d;
            t.fehler = false;
          } else t.fehler = true;
        })
        .catch(() => {
          t.laedt = false;
          t.fehler = true;
        })
        .finally(() => {
          t.geladenAm = Date.now();
          if (b.baum?.sel === `bereich:${bereich}`) this._renderBoard?.();
        });
    }
    return t;
  },

  /** The picture board on top of an area's pane (`uebersicht: "tafel"`), or null for an area without one. */
  _boardTafelEl(n) {
    if (n?.art !== 'bereich' || !n.id.startsWith('bereich:')) return null;
    const key = n.id.slice('bereich:'.length);
    const area = (this._board?.karte?.bereiche || []).find((x) => x.key === key);
    if (area?.uebersicht !== 'tafel') return null;
    const projekt = this._board?.karte?.projekt ?? this._boardProjekt?.();
    if (!projekt) return null;
    const t = this._boardTafelDaten(projekt, key);
    const sec = boardEl('section', 'pb-tafel');
    sec.dataset.bereich = key;
    if (!t.data) {
      if (t.fehler) {
        sec.append(boardEl('p', 'pb-note pb-tafel-fehler', 'Die Bildtafel ließ sich nicht laden.'));
        const neu = boardEl('button', 'pb-btn', 'Neu laden');
        neu.type = 'button';
        neu.onclick = () => {
          t.fehler = false;
          t.geladenAm = 0;
          this._renderBoard?.();
        };
        sec.append(neu);
      } else sec.append(boardEl('p', 'pb-note', 'Lädt …'));
      return sec;
    }
    const d = t.data;
    const zahlen = boardEl('div', 'pb-tafel-zahlen');
    for (const [wert, text] of [
      [d.zahlen.typen, 'Typen'],
      [d.zahlen.mitBild, 'mit Bild'],
      [d.zahlen.lookAbgenommen, 'Look abgenommen'],
    ]) {
      const z = boardEl('div', 'pb-tafel-zahl');
      z.append(boardEl('b', null, String(wert)), boardEl('span', null, text));
      zahlen.append(z);
    }
    sec.append(zahlen);
    for (const f of d.familien) {
      const block = boardEl('section', 'pb-tafel-familie');
      block.dataset.ordner = f.ordner.key;
      const ziel = f.eltern ?? f.mitglieder[0]?.key;
      const h = boardEl('h3', 'pb-fam-h');
      const a = boardEl('button', 'pb-link pb-tafel-ordner', f.ordner.name);
      a.type = 'button';
      if (ziel) a.onclick = () => this._boardPunktOeffnen?.(ziel);
      h.append(a);
      block.append(h);
      if (f.leitsatz) block.append(boardEl('p', 'pb-seite-satz pb-tafel-leitsatz', f.leitsatz));
      block.append(this._boardFamilieRaster(projekt, f.mitglieder));
      for (const w of this._boardFamilieHinweise({ warnung: f.warnung })) block.append(w);
      sec.append(block);
    }
    if (d.ohneOrdner.length) {
      const block = boardEl('section', 'pb-tafel-familie pb-tafel-weitere-typen');
      block.append(boardEl('h3', 'pb-fam-h', 'Weitere'));
      block.append(this._boardFamilieRaster(projekt, d.ohneOrdner));
      sec.append(block);
    }
    for (const w of this._boardFamilieHinweise({ weitere: d.weitere })) sec.append(w);
    return sec;
  },
});
