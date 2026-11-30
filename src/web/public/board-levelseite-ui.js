/**
 * @fileoverview Level page and the tree's short profile for a level (downstream, Randalix fork;
 * levelseite-plan.md §3, §4.3, §4.7, §13, Auftrag L1a; see board-levelkarte-ui.js, board-punkt-ui.js).
 *
 * A point `lv-NN` (a milestone) shows, in ONE column: head with pills, 1 Karte, 2 Bilder entlang der Strecke,
 * 5 Eckdaten with "Details" (closed), "Mehr" (closed: cards, questions, relations, history, chat, rights). Parts 3
 * and 4 (concept, bots) do not exist yet and show nothing, not even an empty heading. Every other point keeps its
 * page. The pictures are the parts of the milestone's newest picture entry (`--teil`): a part with `m` (and
 * `m_bis`) gets a number on the map, sorted by metre; the others stand in "ohne Stelle"; no placeholder.
 *
 * The map data (GET /api/board/levelkarte/:lv) is loaded once per level and kept for the project
 * (`_boardLevelkarte`); another project empties the cache. Everything from the server goes in through
 * textContent. URLs through `boardUrl` (works behind --base-url).
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge), board-media-ui.js (boardUrl, _boardOpenLightbox),
 *   board-levelkarte-ui.js, board-punkt-ui.js (the sections of "Mehr"), board-punkt-verlauf-ui.js (head)
 * @loadorder after board-punkt-verlauf-ui.js
 */

const BOARD_LV_KEY_RE = /^lv-(\d{2})$/;
const BOARD_LV_SPIELTYP = { REACH: 'Ziel erreichen', SHAKE: 'Abschütteln', ARSENAL: 'Arsenal' };
/** The sections of "Mehr", in the page's own order. */
const BOARD_LV_MEHR = ['karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'];
const BOARD_LV_RETRY_MS = 30_000;

/** `L07` for the point `lv-07`; null for any other key. */
function boardLevelAusKey(key) {
  const m = BOARD_LV_KEY_RE.exec(key || '');
  return m ? `L${m[1]}` : null;
}

/** "m 255" or "m 70–200". */
function boardLvMeter(t) {
  const f = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
  return t.m_bis != null ? `m ${f(t.m)}–${f(t.m_bis)}` : `m ${f(t.m)}`;
}

/** "1,6 km" from 1627 m, "640 m" below a kilometre. */
function boardLvLaenge(m) {
  if (!Number.isFinite(m) || m <= 0) return '';
  return m >= 1000 ? `${(Math.round(m / 100) / 10).toString().replace('.', ',')} km` : `${Math.round(m)} m`;
}

/**
 * The pictures of a steckbrief as the page shows them, sorted by metre: { mit: [{nr, …}], ohne: [{…}] }.
 * `laenge` (route length, when the map is known) puts a `m` beyond the route into `ohne` ("ausserhalb").
 * Parts without a picture are left out; copies no part names (an overview) come after, without a spot.
 */
function boardLvBilder(d, laenge, src) {
  const refs = (d?.bilder?.refs || []).filter((r) => r.art === 'datei' && r.kopie?.id);
  const mime = new Map(refs.map((r) => [r.kopie.id, r.kopie.mime || '']));
  const art = (id) => (mime.get(id)?.startsWith('video/') ? 'video' : 'bild');
  const alle = [];
  const benannt = new Set();
  for (const t of d?.bilder?.teile || []) {
    if (!t.bild) continue;
    benannt.add(t.bild);
    const hatM = Number.isFinite(t.m);
    alle.push({
      id: t.bild,
      name: t.name,
      text: t.text || '',
      bildart: t.bildart === 'spiel' || t.bildart === 'schema' ? t.bildart : '',
      m: hatM ? t.m : null,
      m_bis: hatM && Number.isFinite(t.m_bis) && t.m_bis > t.m ? t.m_bis : null,
      kind: art(t.bild),
      src: src(t.bild),
      draussen: hatM && Number.isFinite(laenge) && t.m > laenge,
    });
  }
  for (const r of refs) {
    if (benannt.has(r.kopie.id)) continue;
    alle.push({
      id: r.kopie.id,
      name: typeof r.pfad === 'string' ? r.pfad.split('/').pop() || 'Bild' : 'Bild',
      text: '',
      bildart: '',
      m: null,
      m_bis: null,
      kind: art(r.kopie.id),
      src: src(r.kopie.id),
      draussen: false,
    });
  }
  const mit = alle.filter((x) => x.m !== null && !x.draussen).sort((a, b) => a.m - b.m);
  mit.forEach((x, i) => {
    x.nr = i + 1;
  });
  const ohne = alle.filter((x) => x.m === null || x.draussen);
  return { mit, ohne };
}

Object.assign(CodemanApp.prototype, {
  /** `L07` when point node `n` is a level milestone (`lv-07`), else null. */
  _boardLevelLv(n) {
    if (!n || n.art !== 'meilenstein' || n.haupt === false || !n.id?.startsWith('punkt:')) return null;
    return boardLevelAusKey(n.id.slice(6));
  },

  /**
   * The level map of `lv` from the cache: { z: 'laedt'|'ok'|'fehlt'|'unlesbar'|'aus'|'fehler', k?, bildUrl }.
   * The first call starts the load (once per level and project); a failed read is tried again after 30 s.
   */
  _boardLevelkarte(lv) {
    const projekt = this._boardProjekt?.() ?? '';
    if (!this._boardLvCache || this._boardLvCache.projekt !== projekt) this._boardLvCache = { projekt, map: new Map() };
    const cache = this._boardLvCache;
    const alt = cache.map.get(lv);
    if (alt && !((alt.z === 'unlesbar' || alt.z === 'fehler') && Date.now() - alt.ts > BOARD_LV_RETRY_MS)) return alt;
    const e = { z: 'laedt', ts: Date.now(), bildUrl: boardUrl(`/api/board/levelkarte/${lv}/bild`) };
    cache.map.set(lv, e);
    void (async () => {
      const res = await this._api(boardUrl(`/api/board/levelkarte/${lv}`));
      if (cache.map.get(lv) !== e) return;
      e.ts = Date.now();
      if (!res) e.z = 'fehler';
      else if (res.status === 503) e.z = 'unlesbar';
      else if (res.status === 404) {
        let b = null;
        try {
          // The server wraps every /api answer: the reason sits in `data.error` (or `error` in a bare body).
          const roh = await res.json();
          b = boardApiEntpacken(roh) ?? roh;
        } catch {
          /* no body */
        }
        e.z = b?.error === 'levelkarten aus' ? 'aus' : 'fehlt';
      } else if (!res.ok) e.z = 'fehler';
      else {
        try {
          e.k = boardApiEntpacken(await res.json());
          e.z = e.k?.bild && e.k?.welt && Array.isArray(e.k?.route) ? 'ok' : 'fehler';
        } catch {
          e.z = 'fehler';
        }
      }
      if (this._board?.open) this._renderBoard?.();
    })();
    return e;
  },

  /**
   * Level before / after (head of a level page): the neighbouring levels by number, in the tree's order of
   * levels, instead of the siblings. Plain buttons (focusable, no global keys); greyed at either end.
   */
  _boardLevelNav(nach, n) {
    const s = this._board?.baum;
    if (!s?.idx) return;
    const levels = [...s.idx.byKey.values()]
      .map((h) => h.node)
      .filter((x) => this._boardLevelLv(x))
      .sort((a, b) => this._boardLevelLv(a).localeCompare(this._boardLevelLv(b)));
    const i = levels.findIndex((x) => x.key === n.key);
    const knopf = (txt, ziel, cls) => {
      const k = boardEl('button', `pb-btn pb-lv-nav ${cls}`, txt);
      k.type = 'button';
      k.disabled = !ziel;
      if (ziel) {
        k.title = ziel.name;
        k.onclick = () => this._boardPunktOeffnen(ziel.id.slice(6), { weg: 'replace' });
      }
      return k;
    };
    nach.replaceChildren(
      knopf('‹ Level zurück', levels[i - 1], 'zurueck'),
      boardEl('span', 'pb-mono', levels.length ? `${i + 1}/${levels.length}` : ''),
      knopf('Level vor ›', levels[i + 1], 'vor')
    );
  },

  /** The Steckbrief data of this level, once loaded (the page and the tree load it with the selection). */
  _boardLevelDaten(n) {
    const s = this._board?.steckbrief;
    return s?.key === n.id.slice(6) && s.data ? s.data : null;
  },

  _boardLevelFeld(d, key) {
    const f = d?.felder?.find((x) => x.key === key);
    return f?.aktuell?.wert || '';
  },

  /** Pills of the head: state · length · play type · lead · number of cards. What is missing is left out. */
  _boardLevelPillen(n, bereich) {
    const d = this._boardLevelDaten(n);
    const e = this._boardLevelkarte(this._boardLevelLv(n));
    const pills = boardEl('div', 'pb-baum-pills pb-lv-pillen');
    const status = d?.status ?? n.status;
    if (status) pills.append(boardEl('span', `pb-pill${status === 'fertig' ? ' ok' : ''}`, status));
    const laenge = boardLvLaenge(e.k?.route_length_m) || this._boardLevelFeld(d, 'laenge');
    if (laenge) pills.append(boardEl('span', 'pb-pill pb-lv-laenge', laenge));
    const typ = BOARD_LV_SPIELTYP[e.k?.objective];
    if (typ) pills.append(boardEl('span', 'pb-pill pb-lv-typ', typ));
    const key = bereich?.id?.startsWith('bereich:') ? bereich.id.slice(8) : null;
    const leitung = (this._board?.karte?.bereiche || []).find((x) => x.key === key)?.leitung ?? null;
    if (leitung) pills.append(boardEl('span', 'pb-pill pb-lv-leitung', `Leitung ${leitung}`));
    if (d?.karten?.length) pills.append(boardEl('span', 'pb-pill pb-lv-karten', `${d.karten.length} Karten`));
    return pills;
  },

  /** The body of the level page: parts 1, 2, 5 and "Mehr". Returns the element with the parts. */
  _boardLevelseiteBau(n, hit, lv, offen) {
    const d = this._boardLevelDaten(n);
    const e = this._boardLevelkarte(lv);
    const main = boardEl('div', 'pb-ps-main pb-lv');
    main.dataset.lv = lv;
    const teil = (id, titel) => {
      const sec = boardEl('section', 'pb-ps-sec pb-lv-teil');
      sec.id = `pbPs-${id}`;
      sec.dataset.ps = id;
      sec.append(boardEl('h2', null, titel));
      main.append(sec);
      return sec;
    };
    const bilder = d ? boardLvBilder(d, e.k?.route_length_m, (id) => this._boardLevelBildSrc(d, id)) : null;
    // Level concept (L3, board-levelkonzept-ui.js): its highlights with a metre are marks in the layer "Konzept".
    const hoehe = this._boardLevelKonzeptHoehepunkte(d, e.k?.route_length_m);
    const konzeptEbene = this._boardLevelKonzeptEbene(hoehe, {
      onHover: (i) => this._boardLevelKonzeptHover(main, karte, i),
      onKlick: (i) => this._boardLevelKonzeptZuZeile(main, karte, i),
    });
    // The picture numbers on this page, for comments that name a picture (board-levelkommentar-ui.js).
    this._boardLvNr = new Map((bilder?.mit || []).map((x) => [x.id, x.nr]));

    // 1 Karte
    const sk = teil('lv-karte', 'Karte');
    let karte = null;
    const verknuepfe = { nr: null };
    if (e.z === 'laedt') sk.append(boardEl('p', 'pb-note', 'Lädt …'));
    else if (e.z === 'ok') {
      const marken = (bilder?.mit || []).map((x) => ({ nr: x.nr, m: x.m, m_bis: x.m_bis, name: x.name }));
      const ebenen = [];
      if (marken.length)
        ebenen.push(
          boardLkMarkenEbene(marken, {
            onHover: (nr) => this._boardLevelHover(main, karte, nr),
            onKlick: (nr) => this._boardLevelZuBild(main, karte, nr),
          })
        );
      if (konzeptEbene) ebenen.push(konzeptEbene);
      // Comments (L1b): the layer with the pins, and a click on the map opens the field at that spot.
      if (d && this._boardKmEbene) ebenen.push(this._boardKmEbene(() => karte));
      karte = boardLevelkarteEl({
        karte: e.k,
        bildUrl: e.bildUrl,
        ebenen,
        onKlick: d && this._boardKmKarteKlick ? (p) => this._boardKmKarteKlick(karte, p) : undefined,
      });
      this._boardKmEbeneMerken?.(karte);
      sk.append(karte);
      const km = d ? (this._boardKmListeEl?.() ?? null) : null;
      if (km) sk.append(km);
    } else if (e.z === 'unlesbar') sk.append(boardEl('p', 'pb-note pb-lv-keine', 'Karte gerade nicht lesbar'));
    else if (e.z === 'fehler') sk.append(boardEl('p', 'pb-note pb-lv-keine', 'Karte konnte nicht geladen werden'));
    else {
      sk.append(boardEl('p', 'pb-note pb-lv-keine', `Karte fehlt (${lv})`));
      sk.append(boardEl('p', 'pb-note pb-lv-nachreichen', 'Die Welt-Leitung liefert sie nach.'));
    }
    void verknuepfe;

    // 2 Bilder entlang der Strecke (only when there are pictures)
    if (bilder && (bilder.mit.length || bilder.ohne.length)) {
      const sb = teil('lv-bilder', 'Bilder entlang der Strecke');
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
                ...(this._boardZeichnen
                  ? [{ text: '✎ Änderung wünschen', onClick: () => this._boardZeichnen(x) }]
                  : []),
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
    }

    // 3 Level-Konzept (board-levelkonzept-ui.js)
    this._boardLevelKonzeptTeil(teil('lv-konzept', 'Level-Konzept'), main, n, d, e, karte, hoehe);

    // 5 Eckdaten with Details
    const se = teil('lv-eckdaten', 'Eckdaten');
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
    se.append(this._boardLevelDetails(d, e, offen));

    // Mehr: the rest of the point page, unchanged
    main.append(this._boardLevelMehrEl(n, offen));
    return main;
  },

  /** "Mehr" (closed): cards, questions, relations, history, chat, rights; the rest of the point page, unchanged. */
  _boardLevelMehrEl(n) {
    const mehr = boardEl('details', 'pb-lv-mehr');
    mehr.dataset.ps = 'lv-mehr';
    mehr.append(boardEl('summary', null, 'Mehr'));
    for (const id of BOARD_LV_MEHR) {
      const sec = boardEl('section', 'pb-ps-sec');
      sec.id = `pbPs-${id}`;
      sec.dataset.ps = id;
      const titel = PUNKT_SEITE_ABSCHNITTE.find((x) => x[0] === id)?.[1] ?? id;
      const h = boardEl('h2', null, titel);
      sec.append(h);
      const zahl = this[`_boardPunkt_${id}`]?.(sec, n) ?? null;
      if (zahl != null) h.append(boardEl('span', 'pb-ps-n', ` ${zahl}`));
      mehr.append(sec);
    }
    return mehr;
  },

  /** The copy of a part's picture, served by the milestone's own copy route. */
  _boardLevelBildSrc(d, id) {
    return boardUrl(
      `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}/kopie/${encodeURIComponent(id)}`
    );
  },

  /** "Details" (closed): every field of the profile with its source, map version, md5, hint on the state. */
  _boardLevelDetails(d, e) {
    const det = boardEl('details', 'pb-lv-details');
    det.dataset.ps = 'lv-details';
    det.append(boardEl('summary', null, 'Details'));
    const dl = boardEl('dl', 'pb-baum-kv pb-lv-det');
    for (const f of d?.felder || []) {
      dl.append(boardEl('dt', null, f.label));
      const dd = boardEl('dd', f.aktuell ? null : 'offen');
      dd.dataset.feld = f.key;
      dd.append(boardEl('span', 'pb-sb-wert', f.aktuell ? f.aktuell.wert : 'noch offen'));
      if (f.aktuell) dd.append(boardEl('small', 'pb-sb-her', ` ${f.aktuell.autor}, vor ${boardAge(f.aktuell.ts)}`));
      dl.append(dd);
    }
    const kv = e?.k?.kartenversion;
    const extra = (k, v) => {
      if (!v) return;
      dl.append(boardEl('dt', null, k), boardEl('dd', 'pb-mono', v));
    };
    extra('Kartenstand', kv?.dev_sha);
    extra('roads_json_md5', e?.k?.roads_json_md5);
    extra('Hinweis zum Stand', kv?.stand_hinweis);
    det.append(dl);
    return det;
  },

  /** A two-column grid of picture cards; hover and focus couple a card with its mark on the map. */
  _boardLevelRaster(liste, alle, lightbox, main, karte, ohneNummer) {
    const grid = boardEl('div', 'pb-lv-raster');
    for (const x of liste) {
      const nr = !ohneNummer && x.nr ? x.nr : null;
      const fig = boardEl('figure', 'pb-lv-bild');
      if (nr) fig.dataset.nr = String(nr);
      fig.tabIndex = 0;
      const idx = alle.indexOf(x);
      let med;
      if (x.kind === 'video') {
        med = boardEl('video', 'pb-lv-medium');
        med.controls = true;
        med.preload = 'metadata';
        med.playsInline = true;
        med.src = x.src;
      } else {
        med = boardEl('img', 'pb-lv-medium');
        med.alt = x.name;
        med.setAttribute('loading', 'lazy');
        med.src = x.src;
        med.title = 'Groß ansehen';
        med.onclick = () => this._boardOpenLightbox?.(lightbox, Math.max(0, idx));
      }
      const cap = boardEl('figcaption', 'pb-lv-unter');
      const kopf = boardEl('div', 'pb-lv-bildkopf');
      if (nr) kopf.append(boardEl('span', 'pb-lv-nr', String(nr)));
      kopf.append(boardEl('b', null, x.name));
      if (x.m !== null) kopf.append(boardEl('span', 'pb-mono pb-lv-m', boardLvMeter(x)));
      if (x.draussen) kopf.append(boardEl('span', 'pb-pill warn', 'außerhalb der Strecke'));
      if (x.bildart)
        kopf.append(boardEl('span', `pb-pill pb-lv-art ${x.bildart}`, x.bildart === 'spiel' ? 'Spiel' : 'Schema'));
      cap.append(kopf);
      if (x.text) cap.append(boardEl('p', 'pb-lv-satz', x.text));
      // The row of the picture's buttons: comment (L1b), later the drawing.
      const akt = boardEl('div', 'pb-lv-bild-akt');
      if (x.id) {
        this._boardKmBildKnoepfe?.(akt, fig, x);
        this._boardZeBildKnoepfe?.(akt, fig, x);
      }
      if (nr && karte) {
        const zk = boardEl('button', 'pb-link pb-lv-zur-karte', 'auf der Karte');
        zk.type = 'button';
        zk.onclick = () => {
          karte.scrollIntoView?.({ block: 'center' });
          this._boardLevelHover(main, karte, nr);
        };
        akt.append(zk);
      }
      cap.append(akt);
      fig.append(med, cap);
      if (nr && karte) {
        const an = () => this._boardLevelHover(main, karte, nr);
        const aus = () => this._boardLevelHover(main, karte, null);
        fig.addEventListener('mouseenter', an);
        fig.addEventListener('mouseleave', aus);
        fig.addEventListener('focusin', an);
        fig.addEventListener('focusout', aus);
      }
      grid.append(fig);
    }
    return grid;
  },

  /** Highlight card and mark `nr` (null: none) in both directions. */
  _boardLevelHover(main, karte, nr) {
    for (const f of main.querySelectorAll('.pb-lv-bild[data-nr]'))
      f.classList.toggle('hervor', nr !== null && Number(f.dataset.nr) === nr);
    if (karte?.boardLk) {
      karte.boardLk.hervor(nr ?? -1, nr !== null);
    }
  },

  /** A click on a mark: scroll to its picture and keep both highlighted. */
  _boardLevelZuBild(main, karte, nr) {
    const f = main.querySelector(`.pb-lv-bild[data-nr="${nr}"]`);
    f?.scrollIntoView?.({ block: 'center' });
    this._boardLevelHover(main, karte, nr);
  },

  /**
   * The short profile in the tree (Joe 30.11.): area and title, mini map, length, play type, traffic, pictures, cards,
   * the "Stand" sentence and "Ganze Seite ↗". Missing values are left out. Returns true when it drew the profile.
   */
  _boardLevelBaumPane(pane, n, hit) {
    const lv = this._boardLevelLv(n);
    if (!lv) return false;
    const e = this._boardLevelkarte(lv);
    const d = this._boardLevelDaten(n);
    const s = this._board.baum;
    const box = boardEl('section', 'pb-lv-kurz');
    let b = hit?.parent;
    while (b && b.art !== 'bereich') b = s.idx.byKey.get(b.key)?.parent ?? null;
    if (b) box.append(boardEl('small', 'pb-lv-oberbereich', b.name));
    if (e.z === 'laedt') box.append(boardEl('p', 'pb-note', 'Lädt …'));
    else if (e.z === 'ok') {
      box.append(boardLevelMiniEl({ karte: e.k, bildUrl: e.bildUrl }));
      if (e.k.platzhalter || e.k.kartenversion?.stand_hinweis)
        box.append(boardEl('p', 'pb-note pb-lv-vorlaeufig', 'vorläufige Strecke'));
    } else if (e.z === 'fehlt') box.append(boardEl('p', 'pb-note pb-lv-keine', `Karte fehlt (${lv})`));
    const dl = boardEl('dl', 'pb-baum-kv pb-lv-kurzdaten');
    const zeile = (k, v) => {
      if (!v) return;
      dl.append(boardEl('dt', null, k), boardEl('dd', null, v));
    };
    zeile('Länge', boardLvLaenge(e.k?.route_length_m) || this._boardLevelFeld(d, 'laenge'));
    zeile('Spieltyp', this._boardLevelKonzeptSpieltyp(d, e));
    zeile('Kapitel', this._boardLevelKonzeptKapitel(d));
    const ab = e.k?.choreo_abschnitte || [];
    if (ab.length) {
      const autos = ab.reduce((a, x) => a + (x.cars || 0), 0);
      zeile(
        'Verkehr',
        `${ab.length} ${ab.length === 1 ? 'Abschnitt' : 'Abschnitte'}, ${autos} ${autos === 1 ? 'Auto' : 'Autos'}`
      );
    }
    if (d) {
      const bl = boardLvBilder(d, e.k?.route_length_m, () => '');
      const zahl = bl.mit.length + bl.ohne.length;
      if (zahl) zeile('Bilder', String(zahl));
      if (d.karten?.length) zeile('Karten', String(d.karten.length));
      zeile('Stand', this._boardLevelFeld(d, 'stand'));
    }
    if (dl.children.length) box.append(dl);
    const seite = boardEl('button', 'pb-btn primary pb-baum-seite', 'Ganze Seite ↗');
    seite.type = 'button';
    seite.onclick = () => this._boardPunktOeffnen(n.id.slice(6));
    box.append(seite);
    pane.append(box);
    return true;
  },
});
