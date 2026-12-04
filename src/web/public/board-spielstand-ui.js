/**
 * @fileoverview S4 (downstream, Randalix fork; server: routes/board-spielstand-routes.ts, board/board-stand-meldung.ts): how far a pick of Joe is in the game, shown
 * under the picture (card detail, "Für dich" history, the look candidate and approval, the matrix cell) and, after two days, as a hint in "Wartet auf dich".
 *
 * The page reads `GET /api/board/spielstand` with the list (on open and on `board:updated`) and shows what the SERVER derived, never a guess: "Noch nicht im Spiel · seit
 * 3 Tagen" (warning colour), "In dev, Bild ungeprüft", "In dev, Bild nicht prüfbar" (warning), "Bild passt, noch nicht in dev", "Im Spiel" with "Bild passt, geprüft auf
 * <sha7>" and "dev ist seitdem weiter (<sha7>)", "Bild weicht ab" (red, with the proof), "Abgelöst", "Bild keiner Option zugeordnet", and "Markierung ausstehend" while the
 * platform has not confirmed the mark. A picture Joe did not choose shows nothing. Text only (textContent), never markup.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge)
 * @loadorder after board-stand-ui.js
 */

/** The picks the server knows (null until the first answer). */
let boardSpielstandDaten = null;

/** The newest pick of a picture (and of an event when given), as the server derived it: `{ anzeige, ... }` or null. */
function boardSpielstandWahl(kopieId, ereignisId) {
  const liste = boardSpielstandDaten?.wahlen;
  if (!Array.isArray(liste) || !kopieId) return null;
  let best = null;
  for (const w of liste) {
    if (w.kopie !== kopieId || (ereignisId && w.ereignis !== ereignisId) || !w.anzeige) continue;
    if (!best || Date.parse(w.klickTs) >= Date.parse(best.klickTs)) best = w;
  }
  return best;
}

const BOARD_SPIEL_TEXT = {
  'noch-nicht-im-spiel': { t: 'Noch nicht im Spiel', k: 'warn', seit: true },
  'in-dev-bild-ungeprueft': { t: 'In dev, Bild ungeprüft', k: 'warn', seit: true },
  'in-dev-bild-nicht-pruefbar': { t: 'In dev, Bild nicht prüfbar', k: 'warn', seit: true },
  'bild-passt-nicht-in-dev': { t: 'Bild passt, noch nicht in dev', k: 'warn', seit: true },
  'im-spiel': { t: 'Im Spiel', k: 'ok', seit: false },
  'bild-weicht': { t: 'Bild weicht ab', k: 'bad', seit: false },
  abgeloest: { t: 'Abgelöst: Joe hat seine Wahl geändert', k: 'ohne', seit: false },
  unzugeordnet: { t: 'Bild keiner Option zugeordnet', k: 'ohne', seit: false },
};

/** The one line of a derived state, as plain text. */
function boardSpielstandText(a) {
  const d = BOARD_SPIEL_TEXT[a?.zustand];
  if (!d) return '';
  const teile = [d.t];
  if (d.seit && a.seit) teile.push(`seit ${boardAge(a.seit)}`);
  if (a.zustand === 'im-spiel' || a.zustand === 'in-dev-bild-nicht-pruefbar') {
    if (a.geprueftAuf)
      teile.push(
        a.zustand === 'im-spiel' ? `Bild passt, geprüft auf ${a.geprueftAuf}` : `geprüft auf ${a.geprueftAuf}`
      );
    if (a.devSeitdem) teile.push(`dev ist seitdem weiter (${a.devSeitdem})`);
  }
  if (a.zustand === 'bild-passt-nicht-in-dev' && a.geprueftAuf) teile.push(`geprüft auf ${a.geprueftAuf}`);
  if (a.zustand === 'bild-weicht') {
    if (a.geprueftAuf) teile.push(`verglichen auf ${a.geprueftAuf}`);
    if (a.beleg) teile.push(a.beleg);
  }
  if (a.markierung === 'ausstehend') {
    const wann = typeof boardLookDatum === 'function' ? boardLookDatum(a.markierungSeit) : '';
    teile.push(wann ? `Markierung ausstehend seit ${wann}` : 'Markierung ausstehend');
  } else if (a.markierung === 'ok') teile.push('markiert');
  return teile.join(' · ');
}

/** The line under a picture, or null when the picture has no pick of Joe (or Joe did not choose it). */
function boardSpielstandZeileEl(kopieId, ereignisId) {
  const w = boardSpielstandWahl(kopieId, ereignisId);
  if (!w) return null;
  const text = boardSpielstandText(w.anzeige);
  if (!text) return null;
  const klasse = (BOARD_SPIEL_TEXT[w.anzeige.zustand] || {}).k || 'ohne';
  const p = boardEl('p', `pb-bild-stand-zeile pb-spielstand ${klasse}`, text);
  p.dataset.zustand = w.anzeige.zustand;
  return p;
}

Object.assign(CodemanApp.prototype, {
  /** Reads the picks (on open, on `board:updated`); the page is drawn again only when something changed. A failure keeps what was there. */
  async _boardSpielstandLaden() {
    const b = this._board;
    if (!b?.open) return;
    let d = null;
    try {
      d = await this._apiJson('/api/board/spielstand');
    } catch {
      d = null;
    }
    if (!this._board?.open || this._board !== b || !d || !Array.isArray(d.wahlen)) return;
    const vorher = JSON.stringify(boardSpielstandDaten);
    boardSpielstandDaten = { wahlen: d.wahlen, hinweise: Array.isArray(d.hinweise) ? d.hinweise : [] };
    if (JSON.stringify(boardSpielstandDaten) !== vorher) this._renderBoard?.();
  },

  /**
   * The hints for "Wartet auf dich": "Deine Wahl … ist seit 2 Tagen nicht im Spiel" / "… weicht ab". No button, nothing else of the list moves (K4).
   * One line per pick; the title of the card when the page knows it.
   */
  _boardSpielstandHinweisEls() {
    const out = [];
    for (const h of boardSpielstandDaten?.hinweise ?? []) {
      const karte = (this._board?.list?.cards ?? []).find((c) => c.task === h.karte);
      const titel = karte ? karte.titelJoe?.text || karte.title : '';
      const was = h.art === 'weicht' ? 'weicht ab' : `ist seit ${boardAge(h.anzeige?.seit)} nicht im Spiel`;
      const el = boardEl(
        'p',
        `pb-note pb-spielstand-hinweis ${h.art === 'weicht' ? 'bad' : 'warn'}`,
        `Deine Wahl${titel ? ` „${titel}“` : ''} ${was}.`
      );
      el.dataset.art = h.art;
      out.push(el);
    }
    return out;
  },
});
