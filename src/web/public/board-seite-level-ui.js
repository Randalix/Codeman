/**
 * @fileoverview The level page as blocks of the page builder (G1; downstream, Randalix fork; seitenbaukasten-plan.md §5 G1;
 * the code of the former `_boardLevelseiteBau` of board-levelseite-ui.js, moved here block by block): `karte` (the level map
 * with its layers, click and comment list), `bilder` with `sortiert: 'm'` (pictures along the route: numbers, "ohne Stelle",
 * hover and jump to the map, the big view with its actions), `konzept` (part 3), `eckdaten` (length, goal, state, "Details")
 * and, in the one-column layout (`kopf { leiste: false }`), the folded "Mehr" of the old point page.
 *
 * These blocks hang together (hover, jump, the concept's marks on the map, the picture numbers): ONE level context per page
 * build (`ctx.level`, made by `_boardSeiteLevelKontext`: the data, the map entry, the picture list, the highlights, the
 * concept layer, and the map element as soon as it is built). The blocks read it, none builds it twice. The map block is
 * always built FIRST (the page puts the sections in the order of the list afterwards), so a list that names `bilder` before
 * `karte` jumps to the map all the same. The sections keep the ids and classes of the old level page (`lv-karte`, …): the
 * page looks exactly as before.
 *
 * Everything from the server goes in through textContent (boardEl) and createElement(NS), never as markup.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign (and BOARD_BAUSTEINE of board-seite-ui.js)
 * @dependency board-seite-ui.js (BOARD_BAUSTEINE), board-levelseite-ui.js (boardLvBilder, the helpers of the level page),
 *   board-levelkarte-ui.js, board-levelkommentar-ui.js, board-levelkonzept-ui.js
 * @loadorder after board-levelkonzept-ui.js
 */

/** A section of the level page: the old classes and ids (`pbPs-lv-karte`), so the page is the same as before. */
function boardSeiteLevelSec(id, titel) {
  const sec = boardEl('section', 'pb-ps-sec pb-lv-teil');
  sec.id = `pbPs-${id}`;
  sec.dataset.ps = id;
  sec.append(boardEl('h2', null, titel));
  return sec;
}

Object.assign(CodemanApp.prototype, {
  /**
   * The level context of this page build (once): data, map entry, pictures, highlights, the concept layer. `null` when
   * the point has no level number or the level files are not loaded.
   */
  _boardSeiteLevelKontext(ctx) {
    const lv = boardSeiteLevelNr(ctx.n);
    if (!lv || typeof boardLvBilder !== 'function' || !this._boardLevelkarte) return null;
    const d = ctx.d;
    const e = this._boardLevelkarte(lv);
    const level = {
      lv,
      d,
      e,
      karte: null,
      bilder: d ? boardLvBilder(d, e.k?.route_length_m, (id) => this._boardLevelBildSrc(d, id)) : null,
      hoehe: this._boardLevelKonzeptHoehepunkte(d, e.k?.route_length_m),
      konzeptEbene: null,
    };
    // The map is read when a click comes, not when the layer is made: the order of the list does not matter.
    level.konzeptEbene = this._boardLevelKonzeptEbene(level.hoehe, {
      onHover: (i) => this._boardLevelKonzeptHover(ctx.main, level.karte, i),
      onKlick: (i) => this._boardLevelKonzeptZuZeile(ctx.main, level.karte, i),
    });
    // The picture numbers on this page, for comments that name a picture (board-levelkommentar-ui.js).
    this._boardLvNr = new Map((level.bilder?.mit || []).map((x) => [x.id, x.nr]));
    return level;
  },

  /** Block `karte`: part 1, the level map with its layers; the states "Lädt …", "nicht lesbar", "Karte fehlt" as before. */
  _boardSeiteLevelKarte(ctx) {
    const { level, d, main } = ctx;
    if (!level) return null;
    const e = level.e;
    const sk = boardSeiteLevelSec('lv-karte', 'Karte');
    const getKarte = () => level.karte;
    if (e.z === 'laedt') sk.append(boardEl('p', 'pb-note', 'Lädt …'));
    else if (e.z === 'ok') {
      const marken = (level.bilder?.mit || []).map((x) => ({ nr: x.nr, m: x.m, m_bis: x.m_bis, name: x.name }));
      const ebenen = [];
      if (marken.length)
        ebenen.push(
          boardLkMarkenEbene(marken, {
            onHover: (nr) => this._boardLevelHover(main, getKarte(), nr),
            onKlick: (nr) => this._boardLevelZuBild(main, getKarte(), nr),
          })
        );
      if (level.konzeptEbene) ebenen.push(level.konzeptEbene);
      // Comments (L1b): the layer with the pins, and a click on the map opens the field at that spot.
      if (d && this._boardKmEbene) ebenen.push(this._boardKmEbene(getKarte));
      const karte = boardLevelkarteEl({
        karte: e.k,
        bildUrl: e.bildUrl,
        lauf: e.lauf,
        choreo: e.choreo,
        holen: (ebene) => this._boardLevelEbene(level.lv, ebene),
        ebenen,
        onKlick: d && this._boardKmKarteKlick ? (p) => this._boardKmKarteKlick(getKarte(), p) : undefined,
      });
      level.karte = karte;
      this._boardKmEbeneMerken?.(karte);
      sk.append(karte);
      const km = d ? (this._boardKmListeEl?.() ?? null) : null;
      if (km) sk.append(km);
    } else if (e.z === 'unlesbar') sk.append(boardEl('p', 'pb-note pb-lv-keine', 'Karte gerade nicht lesbar'));
    else if (e.z === 'fehler') sk.append(boardEl('p', 'pb-note pb-lv-keine', 'Karte konnte nicht geladen werden'));
    else {
      sk.append(boardEl('p', 'pb-note pb-lv-keine', `Karte fehlt (${level.lv})`));
      sk.append(boardEl('p', 'pb-note pb-lv-nachreichen', 'Die Welt-Leitung liefert sie nach.'));
    }
    return sk;
  },

  /** Block `bilder` with `sortiert: 'm'`: part 2, the pictures along the route (null when the point has none). */
  _boardSeiteLevelBilder(ctx) {
    const { level, main } = ctx;
    const bilder = level?.bilder;
    if (!bilder || !(bilder.mit.length || bilder.ohne.length)) return null;
    const karte = level.karte;
    const sb = boardSeiteLevelSec('lv-bilder', 'Bilder entlang der Strecke');
    const alle = [...bilder.mit, ...bilder.ohne];
    const lightbox = alle.map((x) => ({
      kind: x.kind,
      src: x.src,
      name: x.name,
      title: x.m !== null ? boardLvMeter(x) : '',
      ...(x.text ? { hinweis: x.text } : {}),
      ...(x.id && this._boardKmBildDialog
        ? {
            aktionen: [
              { text: 'Kommentar', onClick: () => this._boardKmBildDialog(main, x) },
              ...(this._boardZeichnen ? [{ text: '✎ Änderung wünschen', onClick: () => this._boardZeichnen(x) }] : []),
            ],
          }
        : {}),
    }));
    const kartenlos = !karte;
    // Without a map the list stays sorted by metre, without numbers.
    const liste = kartenlos ? [...alle].sort((a, b) => (a.m ?? Infinity) - (b.m ?? Infinity)) : bilder.mit;
    if (liste.length) sb.append(this._boardLevelRaster(liste, alle, lightbox, main, karte, kartenlos));
    if (!kartenlos && bilder.ohne.length) {
      sb.append(boardEl('h3', 'pb-lv-ohne', 'ohne Stelle'));
      sb.append(this._boardLevelRaster(bilder.ohne, alle, lightbox, main, karte, false));
    }
    return sb;
  },

  /** Block `konzept`: part 3, the level concept (board-levelkonzept-ui.js). */
  _boardSeiteLevelKonzept(ctx) {
    const { level, main, n } = ctx;
    if (!level) return null;
    const sec = boardSeiteLevelSec('lv-konzept', 'Level-Konzept');
    this._boardLevelKonzeptTeil(sec, main, n, level.d, level.e, level.karte, level.hoehe);
    return sec;
  },

  /** Block `eckdaten`: part 5, length, goal, state, and "Details" (closed). */
  _boardSeiteLevelEckdaten(ctx) {
    const { level } = ctx;
    if (!level) return null;
    const { d, e } = level;
    const se = boardSeiteLevelSec('lv-eckdaten', 'Eckdaten');
    const dl = boardEl('dl', 'pb-baum-kv pb-lv-eck');
    const zeile = (k, v) => {
      if (!v) return;
      dl.append(boardEl('dt', null, k), boardEl('dd', null, v));
    };
    zeile('Länge', boardLvLaenge(e.k?.route_length_m) || this._boardLevelFeld(d, 'laenge'));
    zeile('Ziel', this._boardLevelFeld(d, 'ziel'));
    zeile('Stand', this._boardLevelFeld(d, 'stand'));
    if (dl.children.length) se.append(dl);
    else if (!d) se.append(boardEl('p', 'pb-note', 'Lädt …'));
    se.append(this._boardLevelDetails(d, e));
    return se;
  },
});

BOARD_BAUSTEINE.karte = { titel: 'Karte', bau: (ctx) => ctx.app._boardSeiteLevelKarte(ctx) };
BOARD_BAUSTEINE.konzept = { titel: 'Level-Konzept', bau: (ctx) => ctx.app._boardSeiteLevelKonzept(ctx) };
BOARD_BAUSTEINE.eckdaten = { titel: 'Eckdaten', bau: (ctx) => ctx.app._boardSeiteLevelEckdaten(ctx) };
