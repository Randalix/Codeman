/**
 * @fileoverview Level map component for the level page (downstream, Randalix fork; levelseite-plan.md §4.1,
 * src/board/board-levelkarte.ts, routes/board-levelkarte-routes.ts).
 *
 * `boardLevelkarteEl({ karte, bildUrl, ebenen, onKlick, onHover, lauf })`: the map picture as a plain <img> (PNG only),
 * above it ONE <svg> built only with createElementNS from checked numbers (the server's whitelist,
 * `pruefeLevelkarte`), texts only through textContent, never innerHTML. Layers: route with start ● and goal ◆,
 * tunnels (hatched), bridges, plus any layer a caller passes (`{ id, name, an?, bau(h) }`; the picture marks ①②③
 * are one, `boardLkMarkenEbene`; a later drive trace is another). A switch of check boxes above the map turns layers
 * on and off. `lauf` (`{ z, info, bildUrl }`, from the page loader) adds the switch "Karte / Letzter Lauf": a second picture over the
 * map in the same zoom element and a band with the run's figures under it (`z: 'fehler'` = the layer could not be asked: no switch) (levelkarte-lauf-auftrag.md). Zoom, pinch, drag and the wheel come from `boardZoomSteuerung` (board-media-ui.js), the same
 * code the lightbox uses.
 *
 * Maths (the run contract): px = (x − x_min)·px_per_m, py = (z − z_min)·px_per_m + y_offset_px; m → xz by
 * linear interpolation on the route; xz → m by the nearest point ON the route, only within 40 m (§10 F2).
 *
 * @dependency board-ui.js (boardEl), board-media-ui.js (boardZoomSteuerung)
 * @loadorder after board-media-ui.js
 */

const BOARD_LK_SNAP_M = 40;
const BOARD_LK_NS = 'http://www.w3.org/2000/svg';

const boardLkFin = (v) => typeof v === 'number' && Number.isFinite(v);

/** World (x, z) to picture pixels. */
function boardLkWeltZuPx(k, x, z) {
  return [(x - k.welt.x_min) * k.bild.px_per_m, (z - k.welt.z_min) * k.bild.px_per_m + k.bild.y_offset_px];
}

/** Picture pixels back to the world. */
function boardLkPxZuWelt(k, px, py) {
  return [px / k.bild.px_per_m + k.welt.x_min, (py - k.bild.y_offset_px) / k.bild.px_per_m + k.welt.z_min];
}

/** Metres on the route to (x, z), interpolated between route points; before the start/after the end: that end. */
function boardLkMZuXz(k, m) {
  const r = k?.route;
  if (!r?.length || !boardLkFin(m)) return null;
  if (m <= r[0][0]) return [r[0][1], r[0][2]];
  const last = r[r.length - 1];
  if (m >= last[0]) return [last[1], last[2]];
  let lo = 0;
  let hi = r.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (r[mid][0] <= m) lo = mid;
    else hi = mid;
  }
  const a = r[lo];
  const b = r[hi];
  const t = b[0] === a[0] ? 0 : (m - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

/** (x, z) to metres on the route: the nearest point on it, or null when that is further than `max` metres away. */
function boardLkXzZuM(k, x, z, max = BOARD_LK_SNAP_M) {
  const r = k?.route;
  if (!r?.length || !boardLkFin(x) || !boardLkFin(z)) return null;
  let best = null;
  for (let i = 0; i < r.length - 1; i++) {
    const [s0, x0, z0] = r[i];
    const [s1, x1, z1] = r[i + 1];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len2 = dx * dx + dz * dz;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / len2));
    const d = Math.hypot(x - (x0 + dx * t), z - (z0 + dz * t));
    if (!best || d < best.d) best = { d, m: s0 + (s1 - s0) * t };
  }
  if (!best) {
    const d = Math.hypot(x - r[0][1], z - r[0][2]);
    best = { d, m: r[0][0] };
  }
  return best.d <= max ? best.m : null;
}

/** The route points between two metres, ends included: [[x, z], …] (for a highlighted stretch). */
function boardLkBogen(k, m1, m2) {
  const a = boardLkMZuXz(k, m1);
  const b = boardLkMZuXz(k, m2);
  if (!a || !b) return [];
  const mitte = (k.route || []).filter((p) => p[0] > m1 && p[0] < m2).map((p) => [p[1], p[2]]);
  return [a, ...mitte, b];
}

/** An SVG element from numbers and short strings only; a non-finite number is never written. */
function boardLkSvg(tag, attrs, text) {
  const e = document.createElementNS(BOARD_LK_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (typeof v === 'number' && !Number.isFinite(v)) continue;
    e.setAttribute(k, String(v));
  }
  if (text != null) e.textContent = text;
  return e;
}

/** The helper a layer's `bau(h)` gets: conversions and element makers for one map. */
function boardLkHelfer(k) {
  const r = Math.max(8, k.bild.breite_px * 0.009);
  const px = (x, z) => boardLkWeltZuPx(k, x, z);
  const punkte = (liste) =>
    liste
      .map(([x, z]) =>
        px(x, z)
          .map((v) => Math.round(v * 10) / 10)
          .join(',')
      )
      .join(' ');
  return {
    k,
    r,
    px,
    pm: (m) => {
      const xz = boardLkMZuXz(k, m);
      return xz ? px(xz[0], xz[1]) : null;
    },
    punkte,
    svg: boardLkSvg,
    linie: (liste, cls, extra) => boardLkSvg('polyline', { points: punkte(liste), class: cls, ...extra }),
  };
}

/** The standard layers: route with start and goal, tunnels, bridges. `nurStrecke`: the mini map's two. */
function boardLkStandardEbenen(k, nurStrecke = false) {
  const strecke = {
    id: 'strecke',
    name: 'Strecke',
    an: true,
    bau: (h) => {
      const out = [];
      if (k.route?.length > 1)
        out.push(
          h.linie(
            k.route.map((p) => [p[1], p[2]]),
            'pb-lk-strecke',
            { 'stroke-width': h.r * 0.55 }
          )
        );
      if (k.start) {
        const [x, y] = h.px(...k.start.xz);
        const g = h.svg('g', { class: 'pb-lk-start' });
        g.append(h.svg('circle', { cx: x, cy: y, r: h.r * 0.8 }), h.svg('title', {}, 'Start'));
        out.push(g);
      }
      if (k.ziel) {
        const [x, y] = h.px(...k.ziel.xz);
        const s = h.r * 0.95;
        const g = h.svg('g', { class: 'pb-lk-ziel' });
        g.append(
          h.svg('polygon', { points: `${x},${y - s} ${x + s},${y} ${x},${y + s} ${x - s},${y}` }),
          h.svg('title', {}, 'Ziel')
        );
        out.push(g);
      }
      return out;
    },
  };
  if (nurStrecke) return [strecke];
  return [
    strecke,
    {
      id: 'tunnel',
      name: 'Tunnel',
      an: true,
      bau: (h) => (k.tunnel || []).map((t) => h.linie(t.polyline, 'pb-lk-tunnel', { 'stroke-width': h.r * 0.9 })),
    },
    {
      id: 'bruecken',
      name: 'Brücken',
      an: true,
      bau: (h) => (k.bruecken || []).map((t) => h.linie(t.polyline, 'pb-lk-bruecke', { 'stroke-width': h.r * 0.9 })),
    },
  ];
}

/**
 * The picture marks as one layer. `marken`: [{ nr, m, m_bis?, name }]. A mark sits at the start of its metres;
 * a stretch also gets an arc along the route, shown on hover. Hover and focus call `onHover(nr | null)`, a click
 * `onKlick(nr)`.
 */
function boardLkMarkenEbene(marken, o = {}) {
  return {
    id: 'bilder',
    name: 'Bilder',
    an: true,
    bau: (h) => {
      const out = [];
      for (const mk of marken) {
        if (mk.m_bis != null) {
          const bg = boardLkBogen(h.k, mk.m, mk.m_bis);
          if (bg.length > 1) out.push(h.linie(bg, 'pb-lk-bogen', { 'data-nr': mk.nr, 'stroke-width': h.r * 1.1 }));
        }
      }
      for (const mk of marken) {
        const p = h.pm(mk.m);
        if (!p) continue;
        const g = h.svg('g', {
          class: 'pb-lk-marke',
          'data-nr': mk.nr,
          tabindex: 0,
          role: 'button',
          'aria-label': `Bild ${mk.nr}${mk.name ? `: ${mk.name}` : ''}`,
        });
        g.append(
          h.svg('circle', { cx: p[0], cy: p[1], r: h.r * 1.15 }),
          h.svg(
            'text',
            { x: p[0], y: p[1], 'font-size': h.r * 1.3, 'text-anchor': 'middle', 'dominant-baseline': 'central' },
            String(mk.nr)
          )
        );
        const an = () => o.onHover?.(mk.nr);
        const aus = () => o.onHover?.(null);
        g.addEventListener('mouseenter', an);
        g.addEventListener('mouseleave', aus);
        g.addEventListener('focus', an);
        g.addEventListener('blur', aus);
        g.addEventListener('click', (ev) => {
          ev.stopPropagation();
          o.onKlick?.(mk.nr);
        });
        g.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter' && ev.key !== ' ') return;
          ev.preventDefault();
          o.onKlick?.(mk.nr);
        });
        out.push(g);
      }
      return out;
    },
  };
}

/**
 * B9: the `m` of the address, `?m=<metres>`: only a plain number of up to 7 digits (and up to 3 decimals) counts, anything else
 * (empty, negative, text, exponent, a list) is ignored without a word; a value beyond the route lands on its end (`zoomZuM`
 * clamps). Returns the metres or null.
 */
function boardLkMLesen(search) {
  let wert = null;
  try {
    wert = new URLSearchParams(search || '').get('m');
  } catch {
    return null;
  }
  if (wert === null || !/^\d{1,7}(\.\d{1,3})?$/.test(wert)) return null;
  const m = Number(wert);
  return Number.isFinite(m) ? m : null;
}

/** B9: a jump on the page writes `m` back with `replaceState`; path, the other parameters and the hash stay. */
function boardLkMSchreiben(m) {
  try {
    if (typeof history === 'undefined' || !Number.isFinite(m)) return;
    const q = new URLSearchParams(location.search);
    q.set('m', String(Math.round(m)));
    history.replaceState(history.state, '', `${location.pathname}?${q.toString()}${location.hash}`);
  } catch {
    /* an address that cannot be written is no error */
  }
}

/** The address's `m` is used once per page opening, by the map of the page's own level (never by a later page: it is no state). */
let boardLkAdresseVerbraucht = false;

/** A jump into a level page writes a new `?m=`: the next map of that level may use it (C-2, C3f). */
function boardLkAdresseFrei() {
  boardLkAdresseVerbraucht = false;
}

/**
 * The map the address's `m` belongs to: the level of the page (`#/p/lv-07` → `L07`). A page with several level maps (a chapter, a
 * collection) must give `m` to the map of ITS level, not to the first one built; null = the page is no level (old behaviour).
 */
function boardLkSeitenLevel() {
  try {
    const z = typeof boardPunktAusHash === 'function' ? boardPunktAusHash(location.hash) : null;
    const m = /^lv-(\d{2})$/.exec(z?.key ?? '');
    return m ? `L${m[1]}` : null;
  } catch {
    return null;
  }
}

/**
 * The `m` of the address for the map of level `lv` (`L07`), or null: used once per page opening, and only by the map of the page's own
 * level (C3f: a page with several level maps gives it to the right one, not to the first one built).
 */
function boardLkAdresseM(lv) {
  if (boardLkAdresseVerbraucht) return null;
  const seitenLv = boardLkSeitenLevel();
  if (seitenLv !== null && seitenLv !== lv) return null;
  boardLkAdresseVerbraucht = true;
  return boardLkMLesen(typeof location !== 'undefined' ? location.search : '');
}

/**
 * The extra pictures of a map ("Letzter Lauf"): the fixed list the server knows (EBENEN, board-levelkarte.ts); a button exists only for
 * a name in it. `choreo` joins here and there when Joe has chosen.
 */
const BOARD_LK_EBENEN = [{ id: 'lauf', name: 'Letzter Lauf' }];
/** The figures file counts as older than the picture when the picture came this long after it (file times only). */
const BOARD_LK_LAUF_ALT_MS = 10 * 60 * 1000;

/** What the page says instead of a picture, per state of the layer (never an error dialog; the map stays). */
function boardLkLaufSatz(z, lv) {
  if (z === 'fehlt') return `Noch kein Lauf-Bild für ${lv}.`;
  if (z === 'unlesbar') return 'Lauf-Bild gerade nicht lesbar.';
  if (z === 'groesse') return 'Lauf-Bild passt nicht zur Karte (Größe).';
  if (z === 'kein-png') return 'Lauf-Bild ist keine gültige PNG-Datei.';
  if (z === 'zu-gross') return 'Lauf-Bild ist zu groß.';
  return 'Lauf-Bild konnte nicht geladen werden.';
}

/** `2026-12-04T09:30:00+01:00` as `04.12.2026 09:30`, read from the text itself (the start of the drive in its own zone). */
function boardLkDatum(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(iso ?? ''));
  return m ? `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]}` : '';
}

/** A moment in ms as `04.12.2026 09:30` (the viewer's own time). */
function boardLkZeit(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const z = (n) => String(n).padStart(2, '0');
  return `${z(d.getDate())}.${z(d.getMonth() + 1)}.${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

const boardLkZahl = (n) => String(Math.round(n * 10) / 10).replace('.', ',');

/**
 * The band under the map for the layer "Letzter Lauf": drive, device, length, time, crashes, build, the speed scale as text, the
 * picture's time, the note "evtl. von einem älteren Lauf" (only from the FILE times, N3) and the small "ungültig: …". Every
 * value goes in as text, never as markup.
 */
function boardLkLaufBand(info) {
  const band = boardEl('div', 'pb-lk-band');
  const k = info?.kennzahlen ?? null;
  const teile = [];
  if (k?.datum && boardLkDatum(k.datum)) teile.push(`Lauf vom ${boardLkDatum(k.datum)}`);
  if (k?.geraet) teile.push(k.geraet);
  if (typeof k?.strecke_m === 'number')
    teile.push(k.strecke_m >= 1000 ? `${boardLkZahl(k.strecke_m / 1000)} km` : `${boardLkZahl(k.strecke_m)} m`);
  if (typeof k?.fahrzeit_s === 'number') {
    const s = Math.round(k.fahrzeit_s);
    teile.push(s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
  }
  if (typeof k?.crashes === 'number') teile.push(`${k.crashes} ${k.crashes === 1 ? 'Crash' : 'Crashes'}`);
  if (k?.sha) teile.push(`Stand ${String(k.sha).slice(0, 7)}`);
  if (teile.length) band.append(boardEl('p', 'pb-lk-band-zeile', teile.join(' · ')));
  if (k?.tempo_skala) {
    const t = k.tempo_skala;
    band.append(boardEl('p', 'pb-lk-band-tempo', `Tempo ${boardLkZahl(t.min)}–${boardLkZahl(t.max)} ${t.einheit}`));
  }
  if (Number.isFinite(info?.stand)) band.append(boardEl('p', 'pb-lk-band-bild', `Bild vom ${boardLkZeit(info.stand)}`));
  if (info?.kennzahlenFehler) band.append(boardEl('p', 'pb-note pb-lk-band-klein', 'Kennzahlen nicht lesbar'));
  else if (!k) band.append(boardEl('p', 'pb-note pb-lk-band-klein', 'Keine Kennzahlen zu diesem Bild'));
  if (info?.ungueltig?.length)
    band.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-ungueltig', `ungültig: ${info.ungueltig.join(', ')}`));
  // The file times decide (the drive's own date is only shown): the picture is written first, then the figures.
  const alt =
    !Number.isFinite(info?.standKennzahlen) ||
    (Number.isFinite(info?.stand) && info.stand - info.standKennzahlen > BOARD_LK_LAUF_ALT_MS);
  if (alt && !info?.kennzahlenFehler)
    band.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-aelter', 'Kennzahlen evtl. von einem älteren Lauf'));
  return band;
}

/**
 * The switch above the map: "Karte" and one button per layer of BOARD_LK_EBENEN, a radio group with the arrow keys. The layer's picture
 * is a second <img> in the zoom element; a sentence or the band below the map tells what is shown. Start on the layer when the server
 * had its picture and figures (`lauf.z === 'ok'`), else on the map. Returns the pieces for the caller to place.
 */
function boardLkUmschalter(k, lauf, zoomEl, img, svg) {
  const lv = k.lv ?? '';
  const img2 = boardEl('img', 'pb-lk-bild pb-lk-lauf');
  img2.alt = `Letzter Lauf ${lv}`.trim();
  img2.decoding = 'async';
  img2.draggable = false;
  img2.hidden = true;
  img2.onerror = () => {
    img2.hidden = true;
    satz.textContent = boardLkLaufSatz('fehler', lv);
    satz.hidden = false;
  };
  zoomEl.append(img, img2, svg);
  const satz = boardEl('p', 'pb-note pb-lk-lauf-fehlt');
  satz.hidden = true;
  satz.setAttribute('role', 'status');
  const band = lauf.z === 'ok' ? boardLkLaufBand(lauf.info) : boardEl('div', 'pb-lk-band');
  band.hidden = true;
  const umschalter = boardEl('div', 'pb-lk-umschalter');
  umschalter.setAttribute('role', 'radiogroup');
  umschalter.setAttribute('aria-label', 'Kartenansicht');
  const eintraege = [{ id: 'karte', name: 'Karte' }, ...BOARD_LK_EBENEN];
  const knoepfe = new Map();
  const waehle = (id, fokus) => {
    for (const [e, b] of knoepfe) {
      const an = e === id;
      b.setAttribute('aria-checked', an ? 'true' : 'false');
      b.tabIndex = an ? 0 : -1;
      b.classList.toggle('aktiv', an);
      if (an && fokus) b.focus();
    }
    const lauf_an = id === 'lauf';
    satz.hidden = true;
    band.hidden = true;
    img2.hidden = true;
    if (!lauf_an) return;
    if (lauf.z !== 'ok') {
      satz.textContent = boardLkLaufSatz(lauf.z, lv);
      satz.hidden = false;
      return;
    }
    // The stand of the picture's file is the cache key; a new file shows without a hard reload.
    const src = `${lauf.bildUrl}${lauf.bildUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(String(lauf.info?.stand ?? ''))}`;
    if (img2.getAttribute('src') !== src) img2.src = src;
    img2.hidden = false;
    band.hidden = false;
  };
  for (const e of eintraege) {
    const b = boardEl('button', 'pb-btn pb-lk-umschalt', e.name);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.ebene = e.id;
    b.onclick = () => waehle(e.id, false);
    b.onkeydown = (ev) => {
      const i = eintraege.findIndex((x) => x.id === e.id);
      let j = null;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') j = (i + 1) % eintraege.length;
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') j = (i + eintraege.length - 1) % eintraege.length;
      else if (ev.key === 'Home') j = 0;
      else if (ev.key === 'End') j = eintraege.length - 1;
      if (j === null) return;
      ev.preventDefault();
      waehle(eintraege[j].id, true);
    };
    knoepfe.set(e.id, b);
    umschalter.append(b);
  }
  waehle(lauf.z === 'ok' ? 'lauf' : 'karte', false);
  return { umschalter, satz, band };
}

/**
 * The map. `ebenen` are extra layers after the standard ones. `onKlick({ x, z, m })` fires for a click on the
 * map itself (not after a drag, not on a mark); `m` is null when no route point is within 40 m. The returned
 * element carries `boardLk = { hervor(nr, an) }`.
 */
function boardLevelkarteEl({ karte: k, bildUrl, ebenen = [], onKlick, onHover, lauf = null }) {
  const wrap = boardEl('div', 'pb-lk');
  wrap.dataset.lv = k.lv ?? '';
  if (k.platzhalter || k.kartenversion?.stand_hinweis) {
    const t = boardEl('p', 'pb-lk-hinweis', 'vorläufige Strecke');
    if (k.kartenversion?.stand_hinweis) t.title = k.kartenversion.stand_hinweis;
    wrap.append(t);
    // The date or note of the map version, as a second line of the same band.
    if (k.kartenversion?.stand_hinweis)
      wrap.append(boardEl('p', 'pb-lk-hinweis pb-lk-stand', k.kartenversion.stand_hinweis));
  }
  const alle = [...boardLkStandardEbenen(k), ...ebenen];
  const leiste = boardEl('div', 'pb-lk-leiste');
  const stage = boardEl('div', 'pb-lk-stage');
  const zoomEl = boardEl('div', 'pb-lk-zoom');
  const img = boardEl('img', 'pb-lk-bild');
  img.alt = `Karte ${k.lv ?? ''}`.trim();
  img.decoding = 'async';
  img.draggable = false;
  const svg = boardLkSvg('svg', {
    class: 'pb-lk-svg',
    viewBox: `0 0 ${k.bild.breite_px} ${k.bild.hoehe_px}`,
    preserveAspectRatio: 'none',
  });
  stage.style.aspectRatio = `${k.bild.breite_px} / ${k.bild.hoehe_px}`;
  // Fit: the stage is at most as tall as the visible area, and its width follows from that (stylesheet, `.pb-lk-stage`),
  // so the whole level is in view at zoom 1. Only this number comes from here; no pixel size is written (a turned phone
  // fits again by itself).
  stage.style.setProperty('--pb-lk-ratio', String(Math.round((k.bild.breite_px / k.bild.hoehe_px) * 10000) / 10000));
  const h = boardLkHelfer(k);
  const gruppen = new Map();
  for (const e of alle) {
    const g = boardLkSvg('g', {
      class: `pb-lk-ebene pb-lk-e-${String(e.id).replace(/[^a-z0-9_-]/gi, '')}`,
      'data-ebene': e.id,
    });
    try {
      for (const n of [].concat(e.bau(h) ?? [])) if (n) g.append(n);
    } catch {
      /* one broken layer never takes the map down */
    }
    g.style.display = e.an === false ? 'none' : '';
    gruppen.set(e.id, g);
    svg.append(g);
    const lab = boardEl('label', 'pb-lk-schalter');
    const cb = boardEl('input');
    cb.type = 'checkbox';
    cb.checked = e.an !== false;
    cb.dataset.ebene = e.id;
    cb.onchange = () => {
      g.style.display = cb.checked ? '' : 'none';
    };
    lab.append(cb, boardEl('span', null, e.name));
    leiste.append(lab);
  }
  const zoom = boardZoomSteuerung({ stage, getEl: () => zoomEl, max: 6, wheel: true, fruehCapture: false });
  const knopf = (txt, titel, f) => {
    const b = boardEl('button', 'pb-btn pb-lk-zk', txt);
    b.type = 'button';
    b.title = titel;
    b.setAttribute('aria-label', titel);
    b.onclick = f;
    return b;
  };
  const zk = boardEl('span', 'pb-lk-zoomknoepfe');
  zk.append(
    knopf('+', 'Hineinzoomen', () => zoom.zoomTo(zoom.scale() * 1.5, 0, 0)),
    knopf('−', 'Herauszoomen', () => zoom.zoomTo(zoom.scale() / 1.5, 0, 0)),
    // Zoom 1 is the fit (the stage is already the whole level), also after zooming and panning.
    knopf('◻', 'Ganze Strecke', () => zoom.zoomTo(1, 0, 0))
  );
  leiste.append(zk);
  img.onerror = () => {
    stage.replaceChildren(boardEl('p', 'pb-note pb-lk-fehlt', `Karte fehlt (${k.lv ?? '?'})`));
    stage.style.aspectRatio = '';
    // No picture: no fit either; the message keeps the full width and its own height.
    stage.style.removeProperty('--pb-lk-ratio');
    stage.classList.add('fehlt');
  };
  img.src = bildUrl;
  // "Letzter Lauf": a second picture exactly over the map's, in the same zoom element (so zoom and panning count for it); the SVG
  // layers (route, marks, pins) stay above both.
  // A layer that could not even be asked (`fehler`: no answer, a server error) offers nothing: the plain map, as before.
  const lauf2 = lauf && lauf.z !== 'fehler' ? boardLkUmschalter(k, lauf, zoomEl, img, svg) : null;
  if (!lauf2) zoomEl.append(img, svg);
  stage.append(zoomEl);
  stage.addEventListener('click', (ev) => {
    if (ev.target?.closest?.('.pb-lk-marke, .pb-lk-pin') || zoom.warZiehen()) return;
    const r = svg.getBoundingClientRect();
    if (!(r.width > 0) || !(r.height > 0)) return;
    const px = ((ev.clientX - r.left) / r.width) * k.bild.breite_px;
    const py = ((ev.clientY - r.top) / r.height) * k.bild.hoehe_px;
    const [x, z] = boardLkPxZuWelt(k, px, py);
    onKlick?.({
      x,
      z,
      m: boardLkXzZuM(k, x, z),
      fx: (ev.clientX - r.left) / r.width,
      fy: (ev.clientY - r.top) / r.height,
    });
  });
  if (lauf2) wrap.append(lauf2.umschalter, leiste, stage, lauf2.satz, lauf2.band);
  else wrap.append(leiste, stage);
  wrap.boardLk = {
    /** Zoom in on metre `m` of the route (3x, centred where the layout is known). */
    zoomZuM(m) {
      const xz = boardLkMZuXz(k, m);
      if (!xz) return;
      // The address follows the jump (B9), inside the route: a value beyond it is written as its end.
      const route = k.route;
      boardLkMSchreiben(Math.min(Math.max(m, route[0][0]), route[route.length - 1][0]));
      const [px, py] = boardLkWeltZuPx(k, xz[0], xz[1]);
      const s = 3;
      zoom.zoomTo(1, 0, 0);
      const r = stage.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) {
        zoom.zoomTo(s, 0, 0);
        return;
      }
      const dx = (px / k.bild.breite_px - 0.5) * r.width;
      const dy = (py / k.bild.hoehe_px - 0.5) * r.height;
      zoom.zoomTo(s, (s * dx) / (s - 1), (s * dy) / (s - 1));
    },
    /** Highlight (or release) the mark and arc of picture `nr`. */
    hervor(nr, an) {
      for (const e of svg.querySelectorAll('[data-nr]'))
        e.classList.toggle('hervor', an && Number(e.getAttribute('data-nr')) === nr);
    },
  };
  void onHover;
  // B9: `?m=` in the address jumps there once the picture is in (the first map of this page load only).
  const m0 = boardLkAdresseM(k.lv ?? null);
  if (m0 !== null) {
    const los = () => wrap.boardLk.zoomZuM(m0);
    if (img.complete && img.naturalWidth > 0) los();
    else img.addEventListener('load', los, { once: true });
  }
  return wrap;
}

/** The small map of the tree's profile: picture, route, start and goal only; no zoom, no switches, no clicks. */
function boardLevelMiniEl({ karte: k, bildUrl }) {
  const stage = boardEl('div', 'pb-lk-mini');
  stage.style.aspectRatio = `${k.bild.breite_px} / ${k.bild.hoehe_px}`;
  const img = boardEl('img', 'pb-lk-bild');
  img.alt = `Karte ${k.lv ?? ''}`.trim();
  img.setAttribute('loading', 'lazy');
  img.onerror = () => img.remove();
  img.src = bildUrl;
  const svg = boardLkSvg('svg', {
    class: 'pb-lk-svg',
    viewBox: `0 0 ${k.bild.breite_px} ${k.bild.hoehe_px}`,
    preserveAspectRatio: 'none',
  });
  const h = boardLkHelfer(k);
  for (const e of boardLkStandardEbenen(k, true)) for (const n of [].concat(e.bau(h) ?? [])) svg.append(n);
  stage.append(img, svg);
  return stage;
}
