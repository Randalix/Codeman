/**
 * @fileoverview Part 3 "Level-Konzept" of the level page, the concept line of the tree's profile, and the overview of a
 * collection point (downstream, Randalix fork; levelseite-plan.md §3, §4.5, Auftrag L3; see board-levelseite-ui.js).
 *
 * The data is `levelkonzept` of GET .../meilenstein/<key> ({ spieltyp, kapitel, interessant[{hid,text,m?,bild?}] }),
 * written with `codeman agent board meilenstein-info --spieltyp/--kapitel/--interessant`. Without it the part shows the
 * profile's "Ziel" and "Level-Konzept fehlt (Gameplay-Leitung)"; L11 to L14 (and maps marked as placeholders) show
 * "noch nicht ausgearbeitet". No empty frame. The highlights are lettered A to F; a highlight with a metre gets the same
 * letter as a mark on the map, in its own layer "Konzept"; hover and click couple the row and the mark both ways.
 * A collection point (`lv-11-14`, `lv-6-10`: a milestone whose children are levels) shows a plain list of its levels.
 * Everything from the server goes in through textContent (boardEl) and createElement(NS), no HTML parsing.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-levelkarte-ui.js (the map's layer contract), board-levelseite-ui.js
 * @loadorder after board-levelseite-ui.js
 */

const BOARD_KZ_BUCHSTABEN = 'ABCDEF';
const BOARD_KZ_UNBEARBEITET = /^lv-(1[1-4])$/;
/** Details longer than this start folded ("mehr"): about three lines. */
const BOARD_KZ_DETAILS_KURZ = 180;

Object.assign(CodemanApp.prototype, {
  /** The concept in force of a profile `d`, or null. */
  _boardLevelKonzept(d) {
    const k = d?.levelkonzept;
    return k && typeof k === 'object' ? k : null;
  },

  /** Is the concept still to be written (L11 to L14, or a placeholder map)? */
  _boardLevelKonzeptOffen(n, e) {
    return BOARD_KZ_UNBEARBEITET.test(n.id.slice(6)) || e?.k?.platzhalter === true;
  },

  /** "Spieltyp" for the tree: the concept's, else the map's objective as before. */
  _boardLevelKonzeptSpieltyp(d, e) {
    return this._boardLevelKonzept(d)?.spieltyp || BOARD_LV_SPIELTYP[e?.k?.objective] || '';
  },

  /** "Kapitel 2 · Stadtrand" (without a number: "Kapitel · Stadtrand"); '' when there is none. */
  _boardLevelKonzeptKapitel(d) {
    const k = this._boardLevelKonzept(d)?.kapitel;
    if (!k?.name) return '';
    return `Kapitel${Number.isFinite(k.nr) ? ` ${k.nr}` : ''} · ${k.name}`;
  },

  /** The highlights with their letter; a metre beyond a known route length gets no mark ("draussen"). */
  _boardLevelKonzeptHoehepunkte(d, laenge) {
    const liste = this._boardLevelKonzept(d)?.interessant;
    if (!Array.isArray(liste)) return [];
    return liste.slice(0, 6).map((h, i) => {
      const hatM = Number.isFinite(h.m);
      return {
        i,
        buchstabe: BOARD_KZ_BUCHSTABEN[i],
        hid: h.hid,
        text: h.text,
        m: hatM ? h.m : null,
        bild: h.bild || null,
        draussen: hatM && Number.isFinite(laenge) && h.m > laenge,
      };
    });
  },

  /**
   * The map layer "Konzept": a lettered mark per highlight with a metre on the route. `o.onHover(i|null)`,
   * `o.onKlick(i)`. Null when no highlight has a place (no empty layer in the switch).
   */
  _boardLevelKonzeptEbene(hoehepunkte, o) {
    const marken = hoehepunkte.filter((x) => x.m !== null && !x.draussen);
    if (!marken.length) return null;
    return {
      id: 'konzept',
      name: 'Konzept',
      an: true,
      bau: (h) => {
        const out = [];
        for (const mk of marken) {
          const p = h.pm(mk.m);
          if (!p) continue;
          const g = h.svg('g', {
            class: 'pb-lk-marke pb-lk-konz',
            'data-kz': mk.i,
            tabindex: 0,
            role: 'button',
            'aria-label': `Konzept ${mk.buchstabe}: ${mk.text}`,
          });
          g.append(
            h.svg('rect', {
              x: p[0] - h.r * 1.1,
              y: p[1] - h.r * 1.1,
              width: h.r * 2.2,
              height: h.r * 2.2,
              rx: h.r * 0.5,
            }),
            h.svg(
              'text',
              { x: p[0], y: p[1], 'font-size': h.r * 1.3, 'text-anchor': 'middle', 'dominant-baseline': 'central' },
              mk.buchstabe
            )
          );
          g.addEventListener('mouseenter', () => o.onHover?.(mk.i));
          g.addEventListener('mouseleave', () => o.onHover?.(null));
          g.addEventListener('focus', () => o.onHover?.(mk.i));
          g.addEventListener('blur', () => o.onHover?.(null));
          g.addEventListener('click', (ev) => {
            ev.stopPropagation();
            o.onKlick?.(mk.i);
          });
          g.addEventListener('keydown', (ev) => {
            if (ev.key !== 'Enter' && ev.key !== ' ') return;
            ev.preventDefault();
            o.onKlick?.(mk.i);
          });
          out.push(g);
        }
        return out;
      },
    };
  },

  /** Highlight row and mark `i` (null: none), both ways. */
  _boardLevelKonzeptHover(main, karte, i) {
    for (const li of main.querySelectorAll('.pb-kz-zeile'))
      li.classList.toggle('hervor', i !== null && Number(li.dataset.kz) === i);
    for (const g of karte?.querySelectorAll?.('[data-kz]') ?? [])
      g.classList.toggle('hervor', i !== null && Number(g.getAttribute('data-kz')) === i);
  },

  /** Part 3's body: `sec` is the section (heading already in). `karte` is the map element or null. */
  _boardLevelKonzeptTeil(sec, main, n, d, e, karte, hoehepunkte) {
    const k = this._boardLevelKonzept(d);
    const hinweis = BOARD_LV_SPIELTYP[e?.k?.objective] || '';
    if (!d) {
      sec.append(boardEl('p', 'pb-note', 'Lädt …'));
      return;
    }
    if (!k) {
      if (this._boardLevelKonzeptOffen(n, e)) {
        sec.append(boardEl('p', 'pb-note pb-kz-fehlt', 'noch nicht ausgearbeitet'));
        return;
      }
      const ziel = this._boardLevelFeld(d, 'ziel');
      if (ziel) sec.append(boardEl('p', 'pb-kz-ziel', ziel));
      sec.append(boardEl('p', 'pb-note pb-kz-fehlt', 'Level-Konzept fehlt (Gameplay-Leitung)'));
      return;
    }
    const kopf = boardEl('div', 'pb-kz-kopf');
    const typ = boardEl('div', 'pb-kz-typ');
    typ.append(boardEl('small', 'pb-kz-lab', 'Spieltyp'));
    const wert = boardEl('div', 'pb-kz-wert');
    wert.append(boardEl('b', null, k.spieltyp || hinweis || '–'));
    if (k.spieltyp && hinweis && hinweis !== k.spieltyp)
      wert.append(boardEl('small', 'pb-kz-hinweis', ` (Karte: ${hinweis})`));
    typ.append(wert);
    if (k.spieltyp) {
      const akt = boardEl('span', 'pb-kz-akt');
      this._boardKmKonzeptKnoepfe?.(akt, typ, 'spieltyp', 'Spieltyp');
      if (akt.children.length) typ.append(akt);
    }
    kopf.append(typ);
    if (k.kapitel?.name) {
      const kap = boardEl('div', 'pb-kz-kapitel');
      kap.append(boardEl('small', 'pb-kz-lab', 'Kapitel'));
      kap.append(boardEl('div', 'pb-kz-wert pb-kz-kname', this._boardLevelKonzeptKapitel(d)));
      const det = k.kapitel.details || '';
      if (det) {
        const p = boardEl('p', 'pb-kz-details', det);
        kap.append(p);
        if (det.length > BOARD_KZ_DETAILS_KURZ) {
          p.classList.add('zu');
          const mehr = boardEl('button', 'pb-link pb-kz-mehr', 'mehr');
          mehr.type = 'button';
          mehr.setAttribute('aria-expanded', 'false');
          mehr.onclick = () => {
            const zu = p.classList.toggle('zu');
            mehr.textContent = zu ? 'mehr' : 'weniger';
            mehr.setAttribute('aria-expanded', String(!zu));
          };
          kap.append(mehr);
        }
      }
      const kakt = boardEl('span', 'pb-kz-akt');
      this._boardKmKonzeptKnoepfe?.(kakt, kap, 'kapitel', 'Kapitel');
      if (kakt.children.length) kap.append(kakt);
      kopf.append(kap);
    }
    sec.append(kopf);
    if (!hoehepunkte.length) return;
    sec.append(boardEl('h3', 'pb-kz-frage', 'Was macht das Level interessant?'));
    const bilder = hoehepunkte
      .filter((x) => x.bild)
      .map((x) => ({
        kind: 'bild',
        src: this._boardLevelBildSrc(d, x.bild),
        name: `${x.buchstabe}: ${x.text}`,
        title: x.m !== null ? boardLvMeter(x) : '',
      }));
    const ol = boardEl('ol', 'pb-kz-liste');
    for (const x of hoehepunkte) {
      const li = boardEl('li', 'pb-kz-zeile');
      li.dataset.kz = String(x.i);
      if (x.hid) li.dataset.hid = x.hid;
      li.tabIndex = 0;
      li.append(boardEl('span', 'pb-kz-buchstabe', x.buchstabe));
      const mitte = boardEl('div', 'pb-kz-mitte');
      const satz = boardEl('span', 'pb-kz-satz', x.text);
      mitte.append(satz);
      if (x.m !== null) {
        if (karte && !x.draussen) {
          const chip = boardEl('button', 'pb-kz-mchip pb-kz-m', boardLvMeter(x));
          chip.type = 'button';
          chip.title = 'Auf der Karte zeigen';
          chip.onclick = () => {
            karte.scrollIntoView?.({ block: 'center' });
            karte.boardLk?.zoomZuM?.(x.m);
            this._boardLevelKonzeptHover(main, karte, x.i);
          };
          mitte.append(' ', chip);
        } else {
          mitte.append(' ', boardEl('span', 'pb-kz-mchip pb-kz-m', boardLvMeter(x)));
          if (x.draussen) mitte.append(' ', boardEl('span', 'pb-pill warn', 'außerhalb der Strecke'));
        }
      }
      li.append(mitte);
      if (x.bild) {
        const img = boardEl('img', 'pb-kz-bild');
        img.alt = `Bild zu ${x.buchstabe}`;
        img.setAttribute('loading', 'lazy');
        img.src = this._boardLevelBildSrc(d, x.bild);
        img.title = 'Groß ansehen';
        img.onerror = () => img.remove();
        const idx = hoehepunkte.filter((y) => y.bild).indexOf(x);
        img.onclick = () => this._boardOpenLightbox?.(bilder, Math.max(0, idx));
        li.append(img);
      }
      if (karte && x.m !== null && !x.draussen) {
        const an = () => this._boardLevelKonzeptHover(main, karte, x.i);
        const aus = () => this._boardLevelKonzeptHover(main, karte, null);
        li.addEventListener('mouseenter', an);
        li.addEventListener('mouseleave', aus);
        li.addEventListener('focusin', an);
        li.addEventListener('focusout', aus);
      }
      // The comment buttons and counter of this row (board-levelkommentar-ui.js); a row needs its hid for that.
      const akt = boardEl('span', 'pb-kz-akt');
      if (x.hid) this._boardKmKonzeptKnoepfe?.(akt, li, `interessant-${x.hid}`, `Höhepunkt ${x.buchstabe}`);
      li.append(akt);
      ol.append(li);
    }
    sec.append(ol);
  },

  /** A click on a mark: scroll to its row, keep both highlighted. */
  _boardLevelKonzeptZuZeile(main, karte, i) {
    main.querySelector(`.pb-kz-zeile[data-kz="${i}"]`)?.scrollIntoView?.({ block: 'center' });
    this._boardLevelKonzeptHover(main, karte, i);
  },

  // ── Collection points ──────────────────────────────────────────────────

  /** The level nodes under a collection point (children, a ↗ row resolved to its point); [] when it has none. */
  _boardLevelSammelKinder(n) {
    if (!n || n.art !== 'meilenstein' || !n.id?.startsWith('punkt:') || this._boardLevelLv(n)) return [];
    const s = this._board.baum;
    const out = [];
    for (const c of n.kinder || []) {
      const ziel = c.art === 'verweis' && c.ziel ? s.idx.byKey.get(s.idx.byId.get(c.ziel))?.node : c;
      if (ziel && this._boardLevelLv(ziel) && !out.includes(ziel)) out.push(ziel);
    }
    return out;
  },

  /** The profile of a level for the overview, loaded once per level and project and kept (a failure retried after 30 s). */
  _boardLevelKonzeptCache(key) {
    const projekt = this._boardProjekt?.() ?? '';
    if (!this._boardLvKz || this._boardLvKz.projekt !== projekt) this._boardLvKz = { projekt, map: new Map() };
    const c = this._boardLvKz;
    const alt = c.map.get(key);
    if (alt && !(alt.z === 'fehler' && Date.now() - alt.ts > BOARD_LV_RETRY_MS)) return alt;
    const e = { z: 'laedt', ts: Date.now(), d: null };
    c.map.set(key, e);
    void (async () => {
      const d = await this._apiJson(
        `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(key)}`
      );
      if (c.map.get(key) !== e) return;
      e.ts = Date.now();
      e.z = d && d.key === key ? 'ok' : 'fehler';
      e.d = e.z === 'ok' ? d : null;
      if (this._board?.open) this._renderBoard?.();
    })();
    return e;
  },

  /**
   * The page of a collection point: head, a plain list of its levels (name, play type, length, state, ● n; a click opens the
   * level page) and the usual "Mehr". Returns the element, or null when the point has no level children (page as before).
   */
  _boardLevelSammelBau(n, hit, offen) {
    const kinder = this._boardLevelSammelKinder(n);
    if (!kinder.length) return null;
    const main = boardEl('div', 'pb-ps-main pb-lv pb-lv-sammel');
    const sec = boardEl('section', 'pb-ps-sec pb-lv-teil');
    sec.id = 'pbPs-lv-sammel';
    sec.dataset.ps = 'lv-sammel';
    sec.append(boardEl('h2', null, 'Level'));
    const liste = boardEl('ul', 'pb-sammel-liste');
    for (const c of kinder) {
      const key = c.id.slice(6);
      const lv = boardLevelAusKey(key);
      const e = this._boardLevelkarte(lv);
      const kz = this._boardLevelKonzeptCache(key);
      const li = boardEl('li', 'pb-sammel-zeile');
      const knopf = boardEl('button', 'pb-sammel-knopf');
      knopf.type = 'button';
      knopf.dataset.key = key;
      knopf.onclick = () => this._boardPunktOeffnen(key);
      knopf.append(boardEl('b', 'pb-sammel-name', c.name));
      const typ = this._boardLevelKonzeptSpieltyp(kz.d, e);
      if (typ) knopf.append(boardEl('span', 'pb-pill pb-sammel-typ', typ));
      const laenge = boardLvLaenge(e.k?.route_length_m) || this._boardLevelFeld(kz.d, 'laenge');
      if (laenge) knopf.append(boardEl('span', 'pb-pill pb-sammel-laenge', laenge));
      const stand = kz.d?.status ?? c.status;
      if (stand) knopf.append(boardEl('span', `pb-pill pb-sammel-stand${stand === 'fertig' ? ' ok' : ''}`, stand));
      const w = this._boardBaumWartet?.(c.key)?.size ?? 0;
      if (w) {
        const m = boardEl('span', 'pb-sammel-wartet', `● ${w}`);
        m.title = this._boardWartetText?.(w) ?? '';
        knopf.append(m);
      }
      li.append(knopf);
      liste.append(li);
    }
    sec.append(liste);
    main.append(sec);
    main.append(this._boardLevelMehrEl(n, offen));
    return main;
  },
});
