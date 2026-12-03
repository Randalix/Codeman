/**
 * @fileoverview The cross-section of a road type and its page blocks (G2c; downstream, Randalix fork; server:
 * src/board/board-strassenprofile.ts, `strasse` in the profile answer; seitenbaukasten-g2c-auftrag.md and its Nachtrag).
 *
 * `boardQuerschnittSvg(profil, { massstab, mini })` draws the road from the checked profile as an SVG, built ONLY with
 * createElementNS (never a markup string). Left to right: pavement, hard shoulder, the lanes (a disc with a dot: towards
 * you, a disc with a cross: away from you; the central reservation where the direction changes), hard shoulder, pavement.
 * Crash barrier at both edges of the carriageway (full line, or dashed "ab 2 m Abfall"), lamp (symbol, "alle 32 m"),
 * deck on a pillar, tunnel arch, hillside (one side lower). Colours come from the board's CSS variables through classes
 * (board.css), so light and dark follow the board's switch. `role="img"` with an `aria-label` that says the sizes in words.
 *
 * THE SCALE: 1 m = `massstab` px, the same for every drawing of a page (and of a family). `boardQuerschnittMassstab()` picks
 * it from the column width so that the widest profile still fits (no sideways scrolling, at any width); the page's
 * own picture and the page's drawing share it. The small version (`mini`) has no text, only shapes.
 *
 * Blocks: `zeichnung` (the drawing with "Kommentar" and "✎ Änderung wünschen" at anchor `querschnitt`; a click on the
 * drawing takes the place across the road as `x`, 0 to 1) and `imspiel` (the sections per level). Both come from
 * `ctx.d.strasse`; without it the block is missing altogether. Everything from the server goes in through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign (the block entries are added to BOARD_BAUSTEINE)
 * @dependency board-ui.js (boardEl), board-seite-ui.js (BOARD_BAUSTEINE), board-levelkommentar-ui.js (_boardKmDialog, _boardKmKarte)
 * @loadorder after board-seite-ui.js and board-levelkommentar-ui.js
 */

const BOARD_QS_NS = 'http://www.w3.org/2000/svg';
/** px per metre, smallest and largest; 20 m should about fill a column. */
const BOARD_QS_MASSSTAB_MIN = 4;
const BOARD_QS_MASSSTAB_MAX = 36;
/** What a column holds in metres at least (a narrow road still gets the same scale as a 20 m one). */
const BOARD_QS_SPALTE_M = 20;

/** A number of metres as the board writes it: comma, no trailing zero ("11,5", "18"). */
function boardQuerschnittMeter(v) {
  return String(Math.round(v * 100) / 100).replace('.', ',');
}

/**
 * The scale for a drawing area of `spaltePx` (what the drawing itself may occupy, frame and margins already taken off) that must
 * hold `breiteM` metres (the page's widest profile): 20 m about fills a column, a wider profile gets a smaller scale, so there
 * is never sideways scrolling, at any width.
 */
function boardQuerschnittMassstab(spaltePx, breiteM) {
  const m = Math.floor((spaltePx || 280) / Math.max(BOARD_QS_SPALTE_M, breiteM || 0));
  return Math.min(BOARD_QS_MASSSTAB_MAX, Math.max(BOARD_QS_MASSSTAB_MIN, m));
}

/**
 * A rough drawing width before the page is in the document: the screen less the page gutter (16 px each side), the drawing's
 * frame (14) and its own margin (28); a tile's picture area is 200 px on a desktop, a phone's full column.
 */
function boardQuerschnittSpalte(klein) {
  const w = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1280;
  if (klein) return (w <= 700 ? w - 32 : 200) - 12 - 12;
  return (w <= 700 ? w - 32 : 720) - 14 - 28;
}

function boardQsEl(name, attrs, text) {
  const e = document.createElementNS(BOARD_QS_NS, name);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}

/** The profile as a list of bands from left to right (metres): { art, breite, richtung? }. */
function boardQuerschnittBaender(p) {
  const b = [];
  if (p.gehweg > 0) b.push({ art: 'gehweg', breite: p.gehweg });
  if (p.standstreifen > 0 && (p.standstreifen_seite === 'links' || p.standstreifen_seite === 'beide'))
    b.push({ art: 'standstreifen', breite: p.standstreifen });
  const spuren = p.spuren || [];
  // The central reservation goes where the direction changes; with one direction only, in the middle.
  let mitte = spuren.findIndex((s, i) => i > 0 && s.richtung !== spuren[i - 1].richtung);
  if (mitte < 0) mitte = Math.floor(spuren.length / 2);
  spuren.forEach((s, i) => {
    if (i === mitte && p.mittelstreifen > 0) b.push({ art: 'mittelstreifen', breite: p.mittelstreifen });
    b.push({ art: 'spur', breite: s.breite, richtung: s.richtung });
  });
  if (mitte >= spuren.length && p.mittelstreifen > 0) b.push({ art: 'mittelstreifen', breite: p.mittelstreifen });
  if (p.standstreifen > 0 && (p.standstreifen_seite === 'rechts' || p.standstreifen_seite === 'beide'))
    b.push({ art: 'standstreifen', breite: p.standstreifen });
  if (p.gehweg > 0) b.push({ art: 'gehweg', breite: p.gehweg });
  return b;
}

/** The whole width of the drawn bands in metres (what the SVG is wide for). */
function boardQuerschnittGesamt(p) {
  return boardQuerschnittBaender(p).reduce((n, x) => n + x.breite, 0);
}

/** The profile in words (for `aria-label`), e.g. "Querschnitt 22 m: Gehweg 2 m, 4 Spuren zu je 4,5 m, …". */
function boardQuerschnittWorte(p) {
  const teile = [];
  if (p.gehweg > 0) teile.push(`Gehweg ${boardQuerschnittMeter(p.gehweg)} m je Seite`);
  if (p.standstreifen > 0)
    teile.push(`Standstreifen ${boardQuerschnittMeter(p.standstreifen)} m (${p.standstreifen_seite})`);
  const n = (p.spuren || []).length;
  if (n) {
    const gleich = p.spuren.every((s) => s.breite === p.spuren[0].breite);
    teile.push(
      gleich
        ? `${n} ${n === 1 ? 'Spur' : 'Spuren'} zu je ${boardQuerschnittMeter(p.spuren[0].breite)} m`
        : `${n} Spuren (${p.spuren.map((s) => boardQuerschnittMeter(s.breite)).join(', ')} m)`
    );
  }
  if (p.mittelstreifen > 0) teile.push(`Mittelstreifen ${boardQuerschnittMeter(p.mittelstreifen)} m`);
  if (p.planke?.art === 'immer') teile.push('Leitplanke');
  if (p.planke?.art === 'ab_abfall') teile.push(`Leitplanke ab ${boardQuerschnittMeter(p.planke.meter)} m Abfall`);
  if (p.deck) teile.push('auf einer Hochstraße');
  if (p.tunnel) teile.push('im Tunnel');
  if (p.hang) teile.push('am Hang');
  return `Querschnitt ${boardQuerschnittMeter(boardQuerschnittGesamt(p))} m: ${teile.join(', ')}`;
}

/**
 * The cross-section as an SVG element. `opt.massstab`: px per metre (the page's scale); `opt.mini`: no text.
 * The width is `gesamt × massstab`; CSS keeps it inside its column (`max-width: 100%`, the height follows the view box).
 */
function boardQuerschnittSvg(profil, opt = {}) {
  const s = opt.massstab > 0 ? opt.massstab : 12;
  const mini = !!opt.mini;
  const baender = boardQuerschnittBaender(profil);
  const gesamt = baender.reduce((n, x) => n + x.breite, 0);
  const pad = mini ? 6 : 14;
  // Vertical layout in px: sky for a lamp or a tunnel arch, the road, what carries it, the labels.
  const luft = (profil.tunnel ? (mini ? 3 : 6) : mini ? 2.2 : 5) * s;
  const dicke = Math.max(3, (profil.deck ? 0.9 : 0.35) * s);
  const stuetze = profil.deck ? (mini ? 2 : 3.2) * s : 0;
  const boden = (mini ? 0.8 : 1.2) * s;
  const text = mini ? 0 : 38;
  const breitePx = gesamt * s + 2 * pad;
  const hoehe = pad + luft + dicke + stuetze + boden + text + pad / 2;
  const yStrasse = pad + luft;
  const x0 = pad;
  const svg = boardQsEl('svg', {
    class: `pb-qs${mini ? ' mini' : ''}`,
    viewBox: `0 0 ${Math.round(breitePx)} ${Math.round(hoehe)}`,
    width: Math.round(breitePx),
    height: Math.round(hoehe),
    role: 'img',
    'aria-label': boardQuerschnittWorte(profil),
    preserveAspectRatio: 'xMidYMid meet',
  });
  svg.dataset.massstab = String(s);
  svg.dataset.breite = String(gesamt);
  const yBoden = yStrasse + dicke + stuetze;

  // Ground: flat, or the hillside, one side (the right) lower.
  const gelaende = profil.hang
    ? `M0,${yStrasse + dicke} L${x0 + gesamt * s * 0.55},${yStrasse + dicke} L${breitePx},${yBoden + boden} L${breitePx},${yBoden + boden * 1.6} L0,${yBoden + boden * 1.6} Z`
    : `M0,${yBoden} L${breitePx},${yBoden} L${breitePx},${yBoden + boden} L0,${yBoden + boden} Z`;
  if (!profil.deck) svg.append(boardQsEl('path', { class: 'pb-qs-boden', d: gelaende }));
  else svg.append(boardQsEl('rect', { class: 'pb-qs-boden', x: 0, y: yBoden, width: breitePx, height: boden }));

  // The pillar of a deck, under the middle.
  if (profil.deck) {
    const bw = Math.min(1.6 * s, gesamt * s * 0.2);
    svg.append(
      boardQsEl('rect', {
        class: 'pb-qs-stuetze',
        x: breitePx / 2 - bw / 2,
        y: yStrasse + dicke,
        width: bw,
        height: stuetze,
      })
    );
  }
  // The slab under the carriageway.
  svg.append(
    boardQsEl('rect', {
      class: profil.deck ? 'pb-qs-platte deck' : 'pb-qs-platte',
      x: x0,
      y: yStrasse,
      width: gesamt * s,
      height: dicke,
      rx: profil.deck ? 2 : 0,
    })
  );

  // The bands.
  let x = x0;
  const grenzen = [];
  for (const b of baender) {
    const w = b.breite * s;
    const r = boardQsEl('rect', {
      class: `pb-qs-band ${b.art}`,
      x,
      y: yStrasse - (b.art === 'spur' ? 0 : b.art === 'mittelstreifen' ? 0.5 * s : 0.25 * s),
      width: w,
      height: b.art === 'spur' ? 0.25 * s : b.art === 'mittelstreifen' ? 0.75 * s : 0.5 * s,
    });
    r.dataset.art = b.art;
    svg.append(r);
    if (b.art === 'spur' && !mini && w >= 16) {
      // A disc with a dot: the direction comes towards you; with a cross: it goes away.
      const cx = x + w / 2;
      const cy = yStrasse - 0.9 * s;
      const rad = Math.min(8, w * 0.28);
      const g = boardQsEl('g', { class: `pb-qs-pfeil ${b.richtung}` });
      g.append(boardQsEl('circle', { cx, cy, r: rad }));
      if (b.richtung === 'vor') g.append(boardQsEl('circle', { class: 'punkt', cx, cy, r: rad * 0.35 }));
      else
        g.append(
          boardQsEl('path', {
            class: 'kreuz',
            d: `M${cx - rad * 0.55},${cy - rad * 0.55} L${cx + rad * 0.55},${cy + rad * 0.55} M${cx + rad * 0.55},${cy - rad * 0.55} L${cx - rad * 0.55},${cy + rad * 0.55}`,
          })
        );
      svg.append(g);
    }
    grenzen.push({ von: x, bis: x + w, art: b.art, breite: b.breite });
    x += w;
  }
  // Lane dividers between two lanes of one direction.
  for (let i = 1; i < baender.length; i++) {
    if (baender[i].art === 'spur' && baender[i - 1].art === 'spur') {
      const lx = x0 + baender.slice(0, i).reduce((n, q) => n + q.breite, 0) * s;
      svg.append(boardQsEl('line', { class: 'pb-qs-teiler', x1: lx, x2: lx, y1: yStrasse - 0.25 * s, y2: yStrasse }));
    }
  }

  // The tunnel: an arch over the carriageway.
  if (profil.tunnel) {
    const r = (gesamt * s) / 2;
    const h = Math.min(luft - 4, r * 0.9);
    svg.append(
      boardQsEl('path', {
        class: 'pb-qs-bogen',
        d: `M${x0},${yStrasse} L${x0},${yStrasse - h * 0.45} Q${x0 + r},${yStrasse - h * 1.55} ${x0 + 2 * r},${yStrasse - h * 0.45} L${x0 + 2 * r},${yStrasse}`,
        fill: 'none',
      })
    );
  }

  // The crash barrier: both edges of the carriageway (the outermost lanes), full or dashed.
  const spurBand = grenzen.filter((g) => g.art === 'spur' || g.art === 'mittelstreifen');
  if (profil.planke && spurBand.length) {
    const rand = [spurBand[0].von, spurBand[spurBand.length - 1].bis];
    for (const px of rand) {
      svg.append(
        boardQsEl('line', {
          class: `pb-qs-planke ${profil.planke.art}`,
          x1: px,
          x2: px,
          y1: yStrasse - 1.2 * s,
          y2: yStrasse,
        })
      );
    }
  }

  // The lamp: at the central reservation, else at the right edge.
  if (profil.laterne_abstand != null) {
    const mitteBand = grenzen.find((g) => g.art === 'mittelstreifen');
    const lx = mitteBand ? (mitteBand.von + mitteBand.bis) / 2 : x0 + gesamt * s;
    const lh = Math.min(luft - 2, 4.2 * s);
    const g = boardQsEl('g', { class: 'pb-qs-laterne' });
    g.append(
      boardQsEl('line', { x1: lx, x2: lx, y1: yStrasse - 0.5 * s, y2: yStrasse - lh }),
      boardQsEl('circle', { class: 'kopf', cx: lx, cy: yStrasse - lh, r: Math.max(2, 0.35 * s) })
    );
    svg.append(g);
  }

  if (!mini) {
    // Labels: each wide enough band its width, the whole width on a line under the drawing.
    const yT = yBoden + boden * (profil.hang ? 1.6 : 1) + 14;
    for (const g of grenzen) {
      if ((g.bis - g.von) * 1 >= 22)
        svg.append(
          boardQsEl(
            'text',
            { class: 'pb-qs-text teil', x: (g.von + g.bis) / 2, y: yT, 'text-anchor': 'middle' },
            boardQuerschnittMeter(g.breite)
          )
        );
    }
    const yL = yT + 14;
    svg.append(
      boardQsEl('line', { class: 'pb-qs-mass', x1: x0, x2: x0 + gesamt * s, y1: yL - 4, y2: yL - 4 }),
      boardQsEl(
        'text',
        { class: 'pb-qs-text gesamt', x: breitePx / 2, y: yL + 9, 'text-anchor': 'middle' },
        `${boardQuerschnittMeter(gesamt)} m`
      )
    );
    if (profil.planke?.art === 'ab_abfall')
      svg.append(
        boardQsEl(
          'text',
          { class: 'pb-qs-text hinweis', x: x0, y: pad + 8, 'text-anchor': 'start' },
          `Planke ab ${boardQuerschnittMeter(profil.planke.meter)} m Abfall`
        )
      );
    if (profil.laterne_abstand != null)
      svg.append(
        boardQsEl(
          'text',
          { class: 'pb-qs-text hinweis', x: breitePx - pad, y: pad + 8, 'text-anchor': 'end' },
          `Laterne alle ${boardQuerschnittMeter(profil.laterne_abstand)} m`
        )
      );
  }
  return svg;
}

/** "Level 3" for `lv-03`. */
function boardImSpielLevelName(level) {
  const m = /^lv-(\d{2})$/.exec(level);
  return m ? `Level ${Number(m[1])}` : level;
}

/** The sections of one level as a line in whole metres: "120–480 m, 900–1010 m"; a section that is one point: "0 m". */
function boardImSpielMeter(liste) {
  return liste
    .map((a) => {
      const von = Math.round(a.von);
      const bis = Math.round(a.bis);
      return von === bis ? `${von} m` : `${von}–${bis} m`;
    })
    .join(', ');
}

Object.assign(CodemanApp.prototype, {
  /** The page's scale: the widest profile on it (the drawing and, on a parent page, the family) in the page's column. */
  _boardQuerschnittMassstab(ctx) {
    if (ctx.qsMassstab) return ctx.qsMassstab;
    let breit = ctx.d?.strasse?.profil ? boardQuerschnittGesamt(ctx.d.strasse.profil) : 0;
    for (const m of ctx.d?.familie?.mitglieder ?? [])
      if (m.profil) breit = Math.max(breit, boardQuerschnittGesamt(m.profil));
    ctx.qsMassstab = boardQuerschnittMassstab(boardQuerschnittSpalte(false), breit);
    return ctx.qsMassstab;
  },

  /** The scale of a raster of tiles: the widest member in a tile (the same for every tile of the raster). */
  _boardQuerschnittKachelMassstab(mitglieder) {
    let breit = 0;
    for (const m of mitglieder) if (m.profil) breit = Math.max(breit, boardQuerschnittGesamt(m.profil));
    return boardQuerschnittMassstab(boardQuerschnittSpalte(true), breit);
  },

  /** The chip of a tile: "18 m", or "11,5 m statt 18" when the parent type is wider or narrower. */
  _boardQuerschnittChip(breite, elternBreite) {
    const text =
      elternBreite != null && Math.abs(elternBreite - breite) > 0.001
        ? `${boardQuerschnittMeter(breite)} m statt ${boardQuerschnittMeter(elternBreite)}`
        : `${boardQuerschnittMeter(breite)} m`;
    return boardEl('span', 'pb-pill pb-qs-chip', text);
  },

  /** The chip of the page head: "Breite 18 m · 4 Spuren"; null without a profile. */
  _boardQuerschnittKopfEl(n) {
    const key = n?.id?.startsWith('punkt:') ? n.id.slice(6) : '';
    const s = this._board?.steckbrief;
    const p = s && s.key === key ? s.data?.strasse?.profil : null;
    if (!p) return null;
    const z = (p.spuren || []).length;
    return boardEl(
      'span',
      'pb-pill pb-qs-kopf',
      `Breite ${boardQuerschnittMeter(p.breite)} m · ${z} ${z === 1 ? 'Spur' : 'Spuren'}`
    );
  },
});

Object.assign(CodemanApp.prototype, {
  /** The block `zeichnung` (board-seite-ui.js registers it): the drawing with its two buttons; null without a profile. */
  _boardZeichnungBau(ctx, cfg) {
    const p = ctx.d?.strasse?.profil;
    if (!p) return null;
    const sec = ctx.sec(cfg, 'Querschnitt');
    const box = boardEl('div', 'pb-qs-box');
    const svg = boardQuerschnittSvg(p, { massstab: this._boardQuerschnittMassstab(ctx) });
    svg.classList.add('pb-qs-klick');
    box.append(svg);
    sec.append(box);
    // Comments at the drawing stand here, not under "Weitere Kommentare".
    ctx.gezeigt.querschnitt = true;
    const stand = ctx.d.strasse.stand?.erzeugt;
    if (stand)
      sec.append(boardEl('p', 'pb-note pb-qs-stand', `Aus dem Straßenexport vom ${String(stand).slice(0, 10)}.`));
    if (!this._boardKmDialog) return sec;
    const auf = (typ, x) => {
      box.scrollIntoView?.({ block: 'center' });
      const wo = x != null ? `Querschnitt (${Math.round(x * 100)} % von links)` : 'Querschnitt';
      this._boardKmDialog({
        host: box,
        typ,
        anker: { teil: 'querschnitt', ...(x != null ? { x } : {}) },
        ort: `Neuer ${typ === 'aenderung' ? 'Änderungswunsch' : 'Kommentar'} zum ${wo}`,
      });
    };
    // A click on the drawing: the place across the road becomes the anchor's `x` (0 left edge, 1 right edge).
    svg.addEventListener('click', (ev) => {
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      auf('kommentar', Math.round(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)) * 1000) / 1000);
    });
    const akt = boardEl('div', 'pb-seite-akt');
    const k = boardEl('button', 'pb-link pb-seite-komm', 'Kommentar');
    k.type = 'button';
    k.onclick = () => auf('kommentar', null);
    const a = boardEl('button', 'pb-link pb-seite-aend', '✎ Änderung wünschen');
    a.type = 'button';
    a.onclick = () => auf('aenderung', null);
    akt.append(k, a);
    const n = (this._boardKmListe?.() || []).filter(
      (c) => c.status !== 'zurueckgezogen' && c.anker?.teil === 'querschnitt'
    );
    if (n.length) {
      const z = boardEl(
        'button',
        'pb-link pb-km-zahl',
        `${n.some((c) => c.typ === 'aenderung') ? '✎' : '💬'} ${n.length}`
      );
      z.type = 'button';
      z.title = `${n.length} ${n.length === 1 ? 'Kommentar' : 'Kommentare'} zum Querschnitt`;
      z.onclick = () => this._boardKmKarte?.(box, n, {});
      akt.append(z);
    }
    sec.append(akt);
    const wunsch = this._boardKmWunschZeile?.((c) => c.anker?.teil === 'querschnitt');
    if (wunsch) sec.append(wunsch);
    return sec;
  },

  /** The block `imspiel`: the sentence of the field `wo`, then one line per level; null when there is neither. */
  _boardImSpielBau(ctx, cfg) {
    const d = ctx.d;
    if (!d) return null;
    const satz = (d.felder || []).find((f) => f.key === 'wo')?.aktuell?.wert || '';
    const liste = d.strasse?.imSpiel || [];
    if (!satz && !liste.length) return null;
    const sec = ctx.sec(cfg, 'Wo im Spiel');
    if (satz) sec.append(boardEl('p', 'pb-seite-satz pb-is-satz', satz));
    const jeLevel = new Map();
    for (const a of liste) {
      const l = jeLevel.get(a.level);
      if (l) l.push(a);
      else jeLevel.set(a.level, [a]);
    }
    if (jeLevel.size) {
      const ul = boardEl('ul', 'pb-is-liste');
      for (const [level, abschnitte] of jeLevel) {
        const li = boardEl('li', 'pb-is-zeile');
        li.dataset.level = level;
        const b = boardEl('button', 'pb-link pb-is-level', boardImSpielLevelName(level));
        b.type = 'button';
        // The level page opens; the jump to the metre is made by the map of that page, not by an address.
        // C-2 (C3f): the level page opens at the first stretch's metre (`?m=`, B9), so the jump works from here too.
        const m0 = Math.round(abschnitte[0]?.von);
        b.onclick = () => this._boardPunktOeffnen?.(level, Number.isFinite(m0) ? { m: m0 } : {});
        li.append(b, boardEl('span', 'pb-is-meter', ` · ${boardImSpielMeter(abschnitte)}`));
        ul.append(li);
      }
      sec.append(ul);
      sec.dataset.zahl = String(jeLevel.size);
    }
    if (d.strasse?.ohneLevel > 0)
      sec.append(
        boardEl('p', 'pb-note', `${d.strasse.ohneLevel} Stellen liegen in Levels, die es hier noch nicht gibt.`)
      );
    return sec;
  },
});
