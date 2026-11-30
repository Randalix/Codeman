/**
 * @fileoverview Page builder, G0a (downstream, Randalix fork; seitenbaukasten-plan.md §4.2): the page of a milestone
 * that belongs to an area is put together from building blocks in the order board.json names (`bereiche[].seite`,
 * checked by the server's `seiteOf`, carried in the area list as `seite`), or from the standard page when the area
 * names none. Read only: no comment and no drawing button yet (G0b).
 *
 * `BOARD_BAUSTEINE[name] = { titel, bau(ctx, cfg) }`: `bau` returns the section element (`ctx.sec(cfg, titel)` makes it
 * with the unique id of the section, `pbPs-<id>`, and its heading) or null: then there is no section, no heading and
 * no entry in the jump bar. A block knows nothing of the page type. `ctx = { app, n, hit, d, laedt, fehler, bereich,
 * offen, sec, seite }`; `d` is the milestone profile already loaded for the page (`b.steckbrief.data`), else null.
 * The old sections (jetzt, unterpunkte, karten, fragen, bezuege, verlauf, chat, rechte) are only hooked in: they call
 * the unchanged `_boardPunkt_<id>(sec, n)` of board-punkt-ui.js. A section's number for the jump bar comes from that
 * call (kept in `sec.dataset.zahl`).
 *
 * The point page's weiche (`_boardPunktRender`) sends a milestone with an area here, after the checks for the level
 * pages (`lv-NN`, collection points), which stay as they are until G1. Everything else keeps today's page.
 * Everything from the server goes in through textContent (boardEl) and createElement, never as markup.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge), board-media-ui.js (boardUrl, _boardOpenLightbox),
 *   board-punkt-ui.js (the sections, PUNKT_SEITE_RECHTE), board-punkt-verlauf-ui.js (_boardPunktVeraltetFelder),
 *   board-steckbrief-ui.js (_boardSteckbriefLoad, _boardSteckbriefVerlauf)
 * @loadorder after board-punkt-ui.js and board-punkt-verlauf-ui.js
 */

/** What `mehr` holds on the standard page; `steckbrief` is the old profile renderer, so nothing it shows is lost. */
const BOARD_SEITE_MEHR_STANDARD = ['steckbrief', 'karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'];
/** The standard page (an area without a valid `seite`). Mirrors STANDARD_SEITE of src/board/board-seite.ts. */
const BOARD_SEITE_STANDARD = [
  { id: 'kopf', baustein: 'kopf' },
  { id: 'jetzt', baustein: 'jetzt' },
  { id: 'bilder', baustein: 'bilder' },
  { id: 'merkmale', baustein: 'merkmale' },
  { id: 'kinder', baustein: 'kinder' },
  { id: 'unterpunkte', baustein: 'unterpunkte' },
  { id: 'mehr', baustein: 'mehr', inhalt: BOARD_SEITE_MEHR_STANDARD },
];

/** An old section as a block: the existing `_boardPunkt_<name>(sec, n)` fills the section, its return value is the number. */
function boardSeiteAlt(name, titel, opt) {
  return {
    titel,
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, titel);
      const o = opt?.(ctx);
      const zahl = ctx.app[`_boardPunkt_${name}`]?.(sec, ctx.n, o) ?? null;
      // A block that asked for it drops the whole section when there is nothing to show.
      if (o?.leerWeg && !zahl) return null;
      if (zahl != null && zahl !== 0) {
        sec.querySelector(':scope > h2')?.append(boardEl('span', 'pb-ps-n', ` ${zahl}`));
        sec.dataset.zahl = String(zahl);
      }
      return sec;
    },
  };
}

/** The pictures of the milestone's newest picture entry that carry a picture, in their order. */
function boardSeiteBilder(d) {
  const kopien = new Map(
    (d?.bilder?.refs || []).filter((r) => r.art === 'datei' && r.kopie?.id).map((r) => [r.kopie.id, r.kopie.mime || ''])
  );
  return (d?.bilder?.teile || [])
    .filter((t) => t.bild)
    .map((t) => ({
      id: t.bild,
      name: t.name,
      text: t.text || '',
      bildart: t.bildart === 'spiel' || t.bildart === 'schema' ? t.bildart : '',
      kind: kopien.get(t.bild)?.startsWith('video/') ? 'video' : 'bild',
    }));
}

const BOARD_BAUSTEINE = {
  // The head is always drawn at the top of the page by _boardPunktRender; in the list it is only a place holder.
  kopf: { titel: '', bau: () => null },
  jetzt: boardSeiteAlt('jetzt', 'Jetzt wichtig'),
  unterpunkte: boardSeiteAlt('unterpunkte', 'Unterpunkte', (ctx) => ({
    // With a `kinder` section on the page the milestones stand there, so here only the others (G0a-3).
    nur: ctx.seite.some((a) => a.baustein === 'kinder') ? 'ohne-meilensteine' : undefined,
    leerWeg: true,
  })),
  karten: boardSeiteAlt('karten', 'Karten'),
  fragen: boardSeiteAlt('fragen', 'Fragen und Entscheidungen'),
  bezuege: boardSeiteAlt('bezuege', 'Bezüge und Wege'),
  verlauf: boardSeiteAlt('verlauf', 'Verlauf'),
  chat: boardSeiteAlt('chat', 'Chat'),
  rechte: boardSeiteAlt('rechte', 'Wer darf was'),
  steckbrief: boardSeiteAlt('steckbrief', 'Steckbrief (alles)'),

  kinder: {
    titel: 'Meilensteine darunter',
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, this.titel);
      const zahl = ctx.app._boardPunkt_unterpunkte(sec, ctx.n, { nur: 'meilensteine', stand: true, leerWeg: true });
      if (!zahl) return null;
      sec.querySelector(':scope > h2')?.append(boardEl('span', 'pb-ps-n', ` ${zahl}`));
      sec.dataset.zahl = String(zahl);
      return sec;
    },
  },

  bilder: {
    titel: 'Bilder',
    bau(ctx, cfg) {
      if (!ctx.d) {
        if (ctx.fehler) return null;
        const sec = ctx.sec(cfg, this.titel);
        sec.append(boardEl('p', 'pb-note', 'Lädt …'));
        return sec;
      }
      const bilder = boardSeiteBilder(ctx.d);
      if (!bilder.length) return null;
      const d = ctx.d;
      const src = (id) =>
        boardUrl(
          `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}/kopie/${encodeURIComponent(id)}`
        );
      const liste = bilder.map((x) => ({
        kind: x.kind,
        src: src(x.id),
        name: x.name,
        title: '',
        ...(x.text ? { hinweis: x.text } : {}),
      }));
      const sec = ctx.sec(cfg, this.titel);
      sec.dataset.zahl = String(bilder.length);
      sec.querySelector(':scope > h2')?.append(boardEl('span', 'pb-ps-n', ` ${bilder.length}`));
      const grid = boardEl('div', `pb-seite-bilder ${cfg.anordnung === 'tafel' ? 'tafel' : 'raster'}`);
      bilder.forEach((x, i) => {
        const fig = boardEl('figure', 'pb-seite-bild');
        fig.dataset.bild = x.id;
        let med;
        if (x.kind === 'video') {
          med = boardEl('video', 'pb-seite-medium');
          med.controls = true;
          med.preload = 'metadata';
          med.playsInline = true;
          med.src = liste[i].src;
        } else {
          med = boardEl('img', 'pb-seite-medium');
          med.alt = x.name;
          med.setAttribute('loading', 'lazy');
          med.src = liste[i].src;
          med.tabIndex = 0;
          med.setAttribute('role', 'button');
          med.title = 'Groß ansehen';
          const auf = () => ctx.app._boardOpenLightbox?.(liste, i);
          med.onclick = auf;
          med.onkeydown = (ev) => {
            if (ev.key !== 'Enter' && ev.key !== ' ') return;
            ev.preventDefault();
            auf();
          };
        }
        const cap = boardEl('figcaption', 'pb-seite-unter');
        const kopf = boardEl('div', 'pb-seite-bildkopf');
        kopf.append(boardEl('b', null, x.name));
        if (x.bildart)
          kopf.append(boardEl('span', `pb-pill pb-lv-art ${x.bildart}`, x.bildart === 'spiel' ? 'Spiel' : 'Schema'));
        cap.append(kopf);
        if (x.text) cap.append(boardEl('p', 'pb-seite-satz', x.text));
        fig.append(med, cap);
        grid.append(fig);
      });
      sec.append(grid);
      return sec;
    },
  },

  merkmale: {
    titel: 'Merkmale',
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, this.titel);
      const d = ctx.d;
      if (!d) {
        sec.append(boardEl('p', 'pb-note', ctx.fehler ? 'Die Merkmale konnten nicht geladen werden.' : 'Lädt …'));
        return sec;
      }
      // The area's fields in its order, or the subset the block names, in the block's order.
      const alle = d.felder || [];
      const felder = cfg.felder ? cfg.felder.map((k) => alle.find((f) => f.key === k)).filter(Boolean) : alle;
      const gefuellt = felder.filter((f) => f.aktuell);
      const leer = felder.filter((f) => !f.aktuell);
      if (gefuellt.length) {
        const dl = boardEl('dl', 'pb-sb-felder pb-seite-felder');
        for (const f of gefuellt) {
          const dt = boardEl('dt', null, f.label);
          const dd = boardEl('dd');
          dd.dataset.feld = f.key;
          dd.append(
            ctx.app._boardFeldWert ? ctx.app._boardFeldWert(f, d) : boardEl('span', 'pb-sb-wert', f.aktuell.wert)
          );
          dd.append(boardEl('small', 'pb-sb-her', `${f.aktuell.autor}, vor ${boardAge(f.aktuell.ts)}`));
          const aelter = f.verlauf.slice(1);
          if (aelter.length && ctx.app._boardSteckbriefVerlauf)
            dd.append(ctx.app._boardSteckbriefVerlauf(aelter, f.key));
          dl.append(dt, dd);
        }
        // The "veraltet?" marks stay (board-punkt-verlauf-ui.js looks for the `dd[data-feld]` inside).
        ctx.app._boardPunktVeraltetFelder?.(dl);
        sec.append(dl);
      }
      // Fields nobody has described yet: ONE line, never one row each.
      if (leer.length)
        sec.append(
          boardEl('p', 'pb-note pb-seite-leer', `Noch nicht beschrieben: ${leer.map((f) => f.label).join(', ')}`)
        );
      if (!felder.length) return null;
      return sec;
    },
  },

  mehr: {
    titel: 'Mehr',
    bau(ctx, cfg) {
      const inhalt = (cfg.inhalt || []).filter((x) => BOARD_BAUSTEINE[x]);
      if (!inhalt.length) return null;
      const det = boardEl('details', 'pb-ps-sec pb-seite-mehr');
      det.id = `pbPs-${cfg.id}`;
      det.dataset.ps = cfg.id;
      det.append(boardEl('summary', null, cfg.titel || this.titel));
      for (const name of inhalt) {
        // Each part is the old section under its own heading; it never stands in the jump bar.
        const sub = BOARD_BAUSTEINE[name].bau(ctx, { id: name, baustein: name });
        if (!sub) continue;
        sub.classList.replace('pb-ps-sec', 'pb-ps-sub');
        det.append(sub);
      }
      return det;
    },
  },
};

Object.assign(CodemanApp.prototype, {
  /** The key of the area a milestone belongs to (a tree ancestor of art `bereich`), or null. */
  _boardSeiteBereichKey(n, hit) {
    if (!n || n.art !== 'meilenstein' || n.haupt === false || !n.id?.startsWith('punkt:')) return null;
    const s = this._board?.baum;
    let b = hit?.parent;
    while (b && b.art !== 'bereich') b = s?.idx?.byKey.get(b.key)?.parent ?? null;
    return b?.id?.startsWith('bereich:') ? b.id.slice(8) : null;
  },

  /** The sections of an area's page: its valid `seite`, else the standard page. */
  _boardSeiteListe(bereichKey) {
    const b = (this._board?.karte?.bereiche || []).find((x) => x.key === bereichKey);
    return Array.isArray(b?.seite) && b.seite.length ? b.seite : BOARD_SEITE_STANDARD;
  },

  /**
   * The profile data of this milestone for the page. Without it (a direct call of `#/p/<key>`, a closed profile) it is
   * loaded ONCE and the page draws again when it is there; a failed load is not tried again by a redraw.
   */
  _boardSeiteDaten(n) {
    const b = this._board;
    const key = n.id.slice(6);
    if (!b.steckbrief || b.steckbrief.key !== key) {
      b.steckbrief = { key, data: null, error: null };
      this._boardSteckbriefLoad?.();
    }
    const s = b.steckbrief;
    return { d: s.data ?? null, fehler: !!s.error };
  },

  /**
   * The page's body for milestone `n` with an area: `{ leib, main, nav }` (nav: the jump bar, chips on a phone), or
   * null when `n` is not such a milestone (today's page then). `abschnitt`: the section the address names.
   */
  _boardSeiteBau(n, hit, abschnitt) {
    const bereichKey = this._boardSeiteBereichKey(n, hit);
    if (!bereichKey) return null;
    const seite = this._boardSeiteListe(bereichKey);
    const { d, fehler } = this._boardSeiteDaten(n);
    const bereich = (this._board?.karte?.bereiche || []).find((x) => x.key === bereichKey) ?? null;
    const ctx = {
      app: this,
      n,
      hit,
      d,
      fehler,
      bereich,
      seite,
      sec: (cfg, titel) => {
        const sec = boardEl('section', 'pb-ps-sec');
        sec.id = `pbPs-${cfg.id}`;
        sec.dataset.ps = cfg.id;
        sec.append(boardEl('h2', null, cfg.titel || titel));
        return sec;
      },
    };
    const main = boardEl('div', 'pb-ps-main pb-seite');
    main.dataset.bereich = bereichKey;
    const nav = boardEl('nav', 'pb-ps-nav');
    nav.setAttribute('aria-label', 'Abschnitte');
    for (const cfg of seite) {
      const art = BOARD_BAUSTEINE[cfg.baustein];
      if (!art) continue;
      let sec = null;
      try {
        sec = art.bau(ctx, cfg);
      } catch {
        // One broken block never takes the page down.
        sec = null;
      }
      if (!sec) continue;
      main.append(sec);
      const titel = cfg.titel || art.titel;
      const a = boardEl('button', 'pb-ps-sprung', titel);
      a.type = 'button';
      a.dataset.ps = cfg.id;
      if (sec.dataset.zahl) a.append(boardEl('span', 'pb-ps-n', sec.dataset.zahl));
      if (abschnitt === cfg.id) a.classList.add('aktiv');
      a.onclick = () => this._boardPunktSpringe(cfg.id);
      nav.append(a);
    }
    const leib = boardEl('div', 'pb-ps-leib');
    leib.append(nav, main);
    return { leib, main, nav };
  },
});
