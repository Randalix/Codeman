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
 * The three tabs over the level map (Nachtrag 5, Joe's choice "echte Reiter, je eine Ansicht"): Karte | Letzter Lauf | Choreografie, one
 * tab of them is always active, never two layers at once. A tab exists for every layer of the server's list (EBENEN, board-levelkarte.ts),
 * also without a file (then it shows the map and one sentence).
 */
const BOARD_LK_REITER = [
  { id: 'karte', name: 'Karte' },
  { id: 'lauf', name: 'Letzter Lauf' },
  { id: 'choreo', name: 'Choreografie' },
];
/** The figures file counts as older than the picture when the picture came this long after it (file times only). */
const BOARD_LK_LAUF_ALT_MS = 10 * 60 * 1000;
/** The check "is a new run there" (Nachtrag 6, point 3): every 15 s while the tab and the page are visible; 10 s for the second file; 60 s after 3 failures. */
const BOARD_LK_ABGLEICH_MS = 15000;
const BOARD_LK_ABGLEICH_TEIL_MS = 10000;
const BOARD_LK_ABGLEICH_LANGSAM_MS = 60000;
const BOARD_LK_ABGLEICH_FEHLER = 3;
/** Long lists (gaps, braking points, hints …) show this many entries, then "+N weitere" (never cut quietly). */
const BOARD_LK_LISTE_MAX = 50;

/** What the page says instead of a picture, per state of the layer (never an error dialog; the map stays). */
function boardLkLaufSatz(z, lv) {
  if (z === 'fehlt') return `Noch kein Lauf-Bild für ${lv}.`;
  if (z === 'unlesbar') return 'Lauf-Bild gerade nicht lesbar.';
  if (z === 'groesse') return 'Lauf-Bild passt nicht zur Karte (Größe).';
  if (z === 'kein-png') return 'Lauf-Bild ist keine gültige PNG-Datei.';
  if (z === 'zu-gross') return 'Lauf-Bild ist zu groß.';
  return 'Lauf-Bild konnte nicht geladen werden.';
}

function boardLkChoreoSatz(z, lv) {
  if (z === 'fehlt') return `Noch keine Choreo-Karte für ${lv}.`;
  if (z === 'unlesbar') return 'Choreo-Karte gerade nicht lesbar.';
  if (z === 'groesse') return 'Choreo-Karte passt nicht zur Karte (Größe).';
  if (z === 'kein-png') return 'Choreo-Karte ist keine gültige PNG-Datei.';
  if (z === 'zu-gross') return 'Choreo-Karte ist zu groß.';
  return 'Choreo-Karte konnte nicht geladen werden.';
}

const boardLkEbenenSatz = (id, z, lv) => (id === 'choreo' ? boardLkChoreoSatz(z, lv) : boardLkLaufSatz(z, lv));

/**
 * `2026-12-04T09:30:00+01:00` as `04.12.2026 09:30 (+01:00)`: the time in the drive's own zone, with the zone from the text (nothing is
 * converted; `Z` reads `UTC`). Joe's choice (w1): the zone always stands next to the time.
 */
function boardLkDatum(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.exec(
    String(iso ?? '')
  );
  if (!m) return '';
  const zone = m[6] === 'Z' ? 'UTC' : m[6].length === 5 ? `${m[6].slice(0, 3)}:${m[6].slice(3)}` : m[6];
  return `${m[3]}.${m[2]}.${m[1]} ${m[4]}:${m[5]} (${zone})`;
}

/** A moment in ms as `04.12.2026 09:30` (the viewer's own time). */
function boardLkZeit(ms) {
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const z = (n) => String(n).padStart(2, '0');
  return `${z(d.getDate())}.${z(d.getMonth() + 1)}.${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
}

const boardLkZahl = (n) => String(Math.round(n * 10) / 10).replace('.', ',');

/** German number format with a fixed number of decimals: `1.234,5` (thousands point, decimal comma), the same in every browser. */
function boardLkDe(n, dez = 0) {
  const s = Math.abs(n).toFixed(dez);
  const [g, d] = s.split('.');
  const mit = g.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${n < 0 ? '−' : ''}${mit}${d ? `,${d}` : ''}`;
}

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

// ─── The legends (Nachtrag 6, point 1 and 2; Nachtrag 7): fixed values in ONE place, a JSON `legende` of the choreography goes before them ───

/** The colour stops of the run's speed scale (levelkarte `legenden-quellen.md`, "Letzter Lauf"; linear per channel, clamped at 200 km/h). */
const BOARD_LK_LAUF_LEGENDE = {
  tempo: {
    von: 0,
    bis: 200,
    einheit: 'km/h',
    stuetzen: [
      { t: 0, farbe: '#3c78ff' },
      { t: 100, farbe: '#ffeb3c' },
      { t: 200, farbe: '#ff5a28' },
    ],
  },
  spur: { rand: '#000000', randPx: 16, tempoPx: 10, luecke_m: 60 },
  crash: { ring: '#eb1e1e', r: 14, strich: 3, aussen: '#000000', aussenR: 16, aussenStrich: 7 },
};

/**
 * The fixed legend of the choreography (`legenden-quellen.md`, "Choreografie"), in the shape of an entry of the JSON field `legende`
 * (Nachtrag 7), so that both go through the same renderer. `akzent` (the arrow colour of the oncoming traffic) exists only here.
 */
const BOARD_LK_CHOREO_LEGENDE = [
  {
    art: 'linie_tempo',
    farbe: '#3c78ff',
    farbe_bis: '#ff9614',
    text: 'Linie: Tempo (ab 200 km/h gleiche Farbe)',
    symbol: 'linie',
    typ: null,
    von: 0,
    bis: 200,
    einheit: 'km/h',
  },
  {
    art: 'linie_gegenspur',
    farbe: '#ffffff',
    text: 'Linie: Abschnitt auf der Gegenspur',
    symbol: 'linie',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  {
    art: 'bremsstelle',
    farbe: '#ff2828',
    text: 'Bremsstelle (Abfall ≥ 10 km/h auf 100 m, Text −n km/h)',
    symbol: 'kreis',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  { art: 'typ', farbe: '#4696ff', text: 'Umfahren', symbol: 'quadrat', typ: 'U', von: null, bis: null, einheit: null },
  {
    art: 'typ',
    farbe: '#3cd278',
    text: 'Einscheren / ferne Spur',
    symbol: 'quadrat',
    typ: 'E',
    von: null,
    bis: null,
    einheit: null,
  },
  {
    art: 'typ',
    farbe: '#ff4646',
    text: 'Brems-Slalom',
    symbol: 'quadrat',
    typ: 'B',
    von: null,
    bis: null,
    einheit: null,
  },
  { art: 'typ', farbe: '#c878ff', text: 'Speeding', symbol: 'quadrat', typ: 'V', von: null, bis: null, einheit: null },
  {
    art: 'typ',
    farbe: '#ffc83c',
    text: 'Rhythmus-Gasse',
    symbol: 'quadrat',
    typ: 'R',
    von: null,
    bis: null,
    einheit: null,
  },
  { art: 'typ', farbe: '#ffffff', text: 'gepinnt', symbol: 'quadrat', typ: 'P', von: null, bis: null, einheit: null },
  { art: 'typ', farbe: '#c8c8c8', text: 'unbekannt', symbol: 'quadrat', typ: '?', von: null, bis: null, einheit: null },
  {
    art: 'auto',
    farbe: '#ebebf0',
    text: 'Auto (Rechteck in der Farbe des Abschnittstyps, Pfeil = Fahrtrichtung, Schweif etwa 3 s)',
    symbol: 'rechteck',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  {
    art: 'gegenverkehr',
    farbe: '#ff3c3c',
    akzent: '#ff6e6e',
    text: 'Gegenverkehr (roter Rahmen, Pfeil)',
    symbol: 'pfeil',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  {
    art: 'ohne_gegenverkehr',
    farbe: '#ff9600',
    text: 'ohne Gegenverkehr (länger als 250 m, orange gestrichelt)',
    symbol: 'gestrichelt',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  {
    art: 'luecke',
    farbe: '#7d808c',
    text: 'Lücke ohne Szene',
    symbol: 'linie',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  {
    art: 'luecke_lang',
    farbe: '#ffd728',
    text: 'Lücke ohne Szene, länger als 250 m',
    symbol: 'linie',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
  { art: 'start', farbe: '#3ce678', text: 'Start', symbol: 'kreis', typ: null, von: null, bis: null, einheit: null },
  { art: 'ziel', farbe: '#ffcd28', text: 'Ziel', symbol: 'kreis', typ: null, von: null, bis: null, einheit: null },
  {
    art: 'polizei',
    farbe: '#3c78ff',
    text: 'Polizei / Sperre (blaues Quadrat, weißer Rand, Kürzel)',
    symbol: 'quadrat',
    typ: null,
    von: null,
    bis: null,
    einheit: null,
  },
];

/** A small inline SVG symbol (28 x 16) for a legend entry; colours exactly as given; the letter of a type goes in as text. */
function boardLkSymbolEl(e) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 28 16');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '16');
  svg.setAttribute('class', 'pb-lk-leg-symbol');
  svg.setAttribute('aria-hidden', 'true');
  const el = (name, attrs) => {
    const n = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    svg.append(n);
    return n;
  };
  const s = e.symbol;
  if (s === 'linie') {
    el('line', { x1: 2, y1: 8, x2: 26, y2: 8, stroke: '#000000', 'stroke-width': 8, 'stroke-linecap': 'round' });
    el('line', { x1: 2, y1: 8, x2: 26, y2: 8, stroke: e.farbe, 'stroke-width': 4, 'stroke-linecap': 'round' });
  } else if (s === 'kreis') el('circle', { cx: 14, cy: 8, r: 6, fill: 'none', stroke: e.farbe, 'stroke-width': 3 });
  else if (s === 'rechteck')
    el('rect', { x: 4, y: 3, width: 20, height: 10, fill: e.farbe, stroke: '#000000', 'stroke-width': 1.5 });
  else if (s === 'pfeil') {
    el('rect', { x: 2, y: 2, width: 24, height: 12, fill: 'none', stroke: e.farbe, 'stroke-width': 2 });
    el('polygon', { points: '8,5 18,5 18,3 24,8 18,13 18,11 8,11', fill: e.akzent || e.farbe });
  } else if (s === 'gestrichelt')
    el('line', { x1: 2, y1: 8, x2: 26, y2: 8, stroke: e.farbe, 'stroke-width': 3, 'stroke-dasharray': '5 3' });
  else if (s === 'quadrat') {
    el('rect', {
      x: 6,
      y: 1,
      width: 14,
      height: 14,
      fill: e.farbe,
      stroke: e.art === 'polizei' ? '#ffffff' : '#000000',
      'stroke-width': e.art === 'polizei' ? 2 : 1,
    });
    if (e.typ) {
      const t = el('text', {
        x: 13,
        y: 12,
        'text-anchor': 'middle',
        'font-size': 10,
        'font-weight': 700,
        fill: '#000000',
      });
      t.textContent = e.typ;
    }
  }
  return svg;
}

/** One entry of a legend as a row: the symbol (or, for the speed line, the colour bar with its ends) and the text, set as text. */
function boardLkLegendeZeile(e) {
  const li = boardEl('li', `pb-lk-leg-zeile pb-lk-leg-${String(e.art).replace(/_/g, '-')}`);
  li.dataset.art = e.art;
  // `farbe: null` (Nachtrag 8 §2): the entry shows its text and no colour symbol, without a note.
  if (e.farbe === null) {
    li.append(boardEl('span', 'pb-lk-leg-text', e.text));
    return li;
  }
  if (e.art === 'linie_tempo' && e.farbe_bis) {
    const balken = boardEl('span', 'pb-lk-leg-balken');
    balken.style.background = `linear-gradient(to right, ${e.farbe}, ${e.farbe_bis})`;
    li.append(balken);
    const u = e.einheit ? ` ${e.einheit}` : '';
    const ende = boardEl(
      'span',
      'pb-lk-leg-enden',
      `${e.von === null ? '' : boardLkZahl(e.von)}${u} – ${e.bis === null ? '' : boardLkZahl(e.bis)}${u}`.trim()
    );
    li.append(ende);
  } else if (e.symbol) li.append(boardLkSymbolEl(e));
  else {
    const punkt = boardEl('span', 'pb-lk-leg-farbe');
    punkt.style.background = e.farbe;
    li.append(punkt);
  }
  li.append(boardEl('span', 'pb-lk-leg-text', e.text));
  return li;
}

/** The legend of the layer "Letzter Lauf": the speed scale 0-200 km/h (or the file's own), the track symbol, the crash ring. */
function boardLkLaufLegende(info) {
  const f = BOARD_LK_LAUF_LEGENDE;
  const box = boardEl('div', 'pb-lk-legende pb-lk-legende-lauf');
  box.append(boardEl('p', 'pb-lk-leg-titel', 'Legende'));
  const ul = boardEl('ul', 'pb-lk-leg-liste');
  const t = info?.kennzahlen?.tempo_skala ?? null;
  const eigene = !!t && !(t.min === f.tempo.von && t.max === f.tempo.bis && t.einheit === f.tempo.einheit);
  const von = eigene ? t.min : f.tempo.von;
  const bis = eigene ? t.max : f.tempo.bis;
  const einheit = eigene ? t.einheit : f.tempo.einheit;
  const li = boardEl('li', 'pb-lk-leg-zeile pb-lk-leg-skala');
  const balken = boardEl('span', 'pb-lk-leg-balken');
  balken.style.background = `linear-gradient(to right, ${f.tempo.stuetzen.map((s) => s.farbe).join(', ')})`;
  li.append(balken);
  const mitte = (von + bis) / 2;
  li.append(
    boardEl('span', 'pb-lk-leg-enden', `${boardLkZahl(von)} · ${boardLkZahl(mitte)} · ${boardLkZahl(bis)} ${einheit}`)
  );
  li.append(
    boardEl('span', 'pb-lk-leg-text', eigene ? 'Tempo (Skala aus der Lauf-Datei)' : 'Tempo, ab 200 km/h gleiche Farbe')
  );
  ul.append(li);
  ul.append(
    boardLkLegendeZeile({
      art: 'spur',
      farbe: '#ffeb3c',
      symbol: 'linie',
      typ: null,
      text: `Spur: Tempofarbe auf schwarzem Rand; Lücken über ${f.spur.luecke_m} m sind nicht verbunden`,
    })
  );
  const crash = boardEl('li', 'pb-lk-leg-zeile pb-lk-leg-crash');
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('class', 'pb-lk-leg-symbol');
  svg.setAttribute('aria-hidden', 'true');
  for (const [r, farbe, w] of [
    [f.crash.aussenR, f.crash.aussen, f.crash.aussenStrich],
    [f.crash.r, f.crash.ring, f.crash.strich],
  ]) {
    const c = document.createElementNS(NS, 'circle');
    for (const [k, v] of Object.entries({ cx: 20, cy: 20, r, fill: 'none', stroke: farbe, 'stroke-width': w }))
      c.setAttribute(k, String(v));
    svg.append(c);
  }
  crash.append(svg, boardEl('span', 'pb-lk-leg-text', 'Crash'));
  ul.append(crash);
  if (eigene)
    box.append(
      boardEl(
        'p',
        'pb-note pb-lk-band-klein pb-lk-leg-hinweis',
        `Die Skala weicht von 0–200 km/h ab: ${boardLkZahl(von)}–${boardLkZahl(bis)} ${einheit} laut Lauf-Datei.`
      )
    );
  box.append(ul);
  return box;
}

/** The legend of the choreography: the entries of the file's `legende` in their order, else the fixed values; the notes about the file's list. */
function boardLkChoreoLegende(choreo) {
  const l = choreo?.legende ?? { z: 'fehlt', eintraege: [], ungueltig: [], mehr: 0 };
  const box = boardEl('div', 'pb-lk-legende pb-lk-legende-choreo');
  box.append(boardEl('p', 'pb-lk-leg-titel', 'Legende'));
  const ausDatei = l.z === 'ok' && l.eintraege.length > 0;
  // A list without any valid entry shows the fixed values (the notes below say why).
  const eintraege = ausDatei ? l.eintraege : BOARD_LK_CHOREO_LEGENDE;
  const ul = boardEl('ul', 'pb-lk-leg-liste');
  for (const e of eintraege) ul.append(boardLkLegendeZeile(e));
  box.append(ul);
  if (l.z === 'leer')
    box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-leg-hinweis', 'Legende in der Datei leer'));
  if (l.z === 'unlesbar')
    box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-leg-hinweis', 'Legende im JSON unlesbar'));
  for (const n of l.ungueltig ?? [])
    box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-leg-hinweis', `Legenden-Eintrag ${n} unlesbar`));
  if (l.mehr > 0) box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-leg-hinweis', `+${l.mehr} weitere`));
  return box;
}

/** Colour and name of a section type (U, E, B, V, R, P, ?) from the legend that is shown (the file's entries first, else the fixed ones). */
function boardLkTypInfo(choreo, typ) {
  const l = choreo?.legende;
  const aus = l?.z === 'ok' && l.eintraege.length ? l.eintraege : [];
  return (
    aus.find((e) => e.art === 'typ' && e.typ === typ) ??
    BOARD_LK_CHOREO_LEGENDE.find((e) => e.art === 'typ' && e.typ === typ) ??
    null
  );
}

/** The head of the choreography (Nachtrag 6, 7): one line, "veraltet" in red, the file's hints in red, "Linie: …", a grey note for each missing field. */
function boardLkChoreoKopf(choreo, lv) {
  const box = boardEl('div', 'pb-lk-choreo-kopf');
  const k = choreo?.kopf ?? {};
  const nr = Number.isInteger(k.level) ? String(k.level).padStart(2, '0') : String(lv ?? '').replace(/^L/, '');
  let zeile = `Choreografie L${nr}`;
  if (k.karte) zeile += ` – ${k.karte}`;
  const teile = [];
  if (k.erzeugt)
    teile.push(`erzeugt ${k.erzeugt}${typeof k.dauer_s === 'number' ? ` (${boardLkZahl(k.dauer_s)} s)` : ''}`);
  else if (typeof k.dauer_s === 'number') teile.push(`(${boardLkZahl(k.dauer_s)} s)`);
  // Only a file of the form before the rebuild (v1) has `dev_sha`: it reads as it always did.
  if (k.dev_sha) teile.push(`Stand ${String(k.dev_sha).slice(0, 9)}`);
  if (teile.length) zeile += `, ${teile.join(', ')}`;
  box.append(boardEl('p', 'pb-lk-choreo-zeile', zeile));
  if (choreo?.v === 2) boardLkWerkzeugDaten(box, k);
  if (k.veraltet === true) {
    const sh = [];
    if (k.input_sha_gespeichert) sh.push(`gespeichert ${k.input_sha_gespeichert}`);
    if (k.input_sha_berechnet) sh.push(`berechnet ${k.input_sha_berechnet}`);
    box.append(
      boardEl('p', 'pb-lk-rot pb-lk-veraltet', `veraltet: Eingabe geändert${sh.length ? ` (${sh.join(', ')})` : ''}`)
    );
  }
  const h = k.hinweise ?? [];
  for (const t of h.slice(0, BOARD_LK_LISTE_MAX)) box.append(boardEl('p', 'pb-lk-rot pb-lk-hinweis-rot', t));
  if (h.length > BOARD_LK_LISTE_MAX)
    box.append(boardEl('p', 'pb-lk-rot pb-lk-hinweis-rot', `+${h.length - BOARD_LK_LISTE_MAX} weitere`));
  if (k.linie_quelle)
    box.append(
      boardEl(
        'p',
        'pb-lk-choreo-linie',
        `Linie: ${k.linie_quelle.datei} (Eingabe ${String(k.linie_quelle.input_sha).slice(0, 12)})`
      )
    );
  // The server names the missing fields (v1: the five it always named; v2: the whole field list); an older answer without the list: the five.
  const fehlt = Array.isArray(choreo?.fehlendKopf)
    ? choreo.fehlendKopf
    : ['level', 'karte', 'erzeugt', 'dauer_s', 'dev_sha'].filter(
        (f) => k[f] === undefined && !(choreo?.ungueltig ?? []).includes(f)
      );
  for (const f of fehlt) box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-feld-fehlt', `Feld ${f} fehlt`));
  for (const t of choreo?.kopfHinweise ?? [])
    box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-kopf-hinweis', t));
  return box;
}

/**
 * The lines of the new head (v2, Nachtrag 8, 9, K26, K38): the TOOL ("Werkzeug <sha9> (<branch>)", "Werkzeug: git unbekannt", "Werkzeug schmutzig" in red) and the DATA. Where
 * the data lie outside the repo, grey text and NO sha of the data (`daten_dev_sha` is then the tool's merge base); in the repo "Daten <sha9>" and "gleich dev: ja / nein
 * (warning colour) / unbekannt"; without a usable `daten_ausserhalb_repo` the sha stands with "(ob im Repo: unklar)" and "gleich dev: unbekannt", never like "in the repo".
 */
function boardLkWerkzeugDaten(box, k) {
  const k9 = (x) => String(x).slice(0, 9);
  if (k.werkzeug_sha === null) box.append(boardEl('p', 'pb-lk-werkzeug', 'Werkzeug: git unbekannt'));
  else if (typeof k.werkzeug_sha === 'string')
    box.append(
      boardEl(
        'p',
        'pb-lk-werkzeug',
        `Werkzeug ${k9(k.werkzeug_sha)}${k.werkzeug_branch ? ` (${k.werkzeug_branch})` : ''}`
      )
    );
  if (k.schmutzig === true) box.append(boardEl('p', 'pb-lk-rot pb-lk-werkzeug-schmutzig', 'Werkzeug schmutzig'));
  if (k.daten_ausserhalb_repo === true) {
    box.append(
      boardEl(
        'p',
        'pb-note pb-lk-band-klein pb-lk-daten-aussen',
        'Daten außerhalb des Repos (kein git-Stand der Daten)'
      )
    );
    return;
  }
  const bekannt = k.daten_ausserhalb_repo === false;
  let daten = null;
  if (k.daten_dev_sha === null) daten = 'Daten: git unbekannt';
  else if (typeof k.daten_dev_sha === 'string') daten = `Daten ${k9(k.daten_dev_sha)}`;
  if (daten === null && bekannt) return;
  const p = boardEl('p', 'pb-lk-daten');
  const gleich = bekannt ? k.daten_gleich_dev : null;
  const gleichText = gleich === true ? 'ja' : gleich === false ? 'nein' : 'unbekannt';
  p.append(document.createTextNode(`${daten ?? 'Daten'}${bekannt ? '' : ' (ob im Repo: unklar)'} · gleich dev: `));
  p.append(boardEl('span', gleich === false ? 'pb-lk-warn' : 'pb-lk-gleich', gleichText));
  box.append(p);
}

/** The figures of the choreography as definition lists in groups; unknown fields of `kennzahlen` raw under "weitere". Text only. */
function boardLkChoreoKennzahlen(choreo) {
  const w = choreo?.werte ?? {};
  const box = boardEl('div', 'pb-lk-choreo-kennzahlen');
  const gruppe = (titel, zeilen) => {
    const rows = zeilen.filter(Boolean);
    if (!rows.length) return;
    const sec = boardEl('section', 'pb-lk-gruppe');
    sec.append(boardEl('h4', 'pb-lk-gruppe-titel', titel));
    const dl = boardEl('dl', 'pb-lk-dl');
    for (const [name, wert] of rows) {
      dl.append(boardEl('dt', null, name));
      const dd = boardEl('dd');
      if (Array.isArray(wert)) {
        const ul = boardEl('ul', 'pb-lk-liste');
        for (const t of wert.slice(0, BOARD_LK_LISTE_MAX)) ul.append(boardEl('li', null, t));
        if (wert.length > BOARD_LK_LISTE_MAX)
          ul.append(boardEl('li', 'pb-lk-mehr', `+${wert.length - BOARD_LK_LISTE_MAX} weitere`));
        dd.append(ul);
      } else if (wert instanceof Node) dd.append(wert);
      else dd.textContent = wert;
      dl.append(dd);
    }
    sec.append(dl);
    box.append(sec);
  };
  const m = (v) => `${boardLkDe(v, 0)} m`;
  const z = (v) => (typeof v === 'number' ? v : null);
  // `null` in the file = the producer says "no value": a dash, no note. A field that is not in the file is simply not here (it is named in
  // `choreo.fehlend`, W3). An empty list is shown as "–" too.
  const eintrag = (name, v, fmt) => (v === null ? [name, '–'] : z(v) === null ? null : [name, fmt(v)]);
  const liste = (name, l, fmt) =>
    l === null ? [name, '–'] : Array.isArray(l) ? (l.length ? [name, l.map(fmt)] : [name, '–']) : null;
  gruppe('Strecke', [
    eintrag('Länge', w.laenge_m, m),
    eintrag('Szene', w.szene_m, m),
    eintrag('Abschnitte', w.abschnitte, (v) => boardLkDe(v, 0)),
    eintrag('Autos', w.autos, (v) => boardLkDe(v, 0)),
  ]);
  gruppe('Lücken', [
    eintrag('Lücken', w.luecken, (v) => boardLkDe(v, 0)),
    eintrag('Summe', w.luecken_summe_m, m),
    eintrag('Größte', w.luecke_max_m, m),
    liste('Über 250 m', w.luecken_ueber_250, ([a, b]) => `${boardLkDe(a, 0)}–${boardLkDe(b, 0)} m`),
  ]);
  gruppe('Linie', [
    z(w.linie_kmh_min) !== null && z(w.linie_kmh_max) !== null
      ? ['Tempo', `${boardLkDe(w.linie_kmh_min, 0)}–${boardLkDe(w.linie_kmh_max, 0)} km/h`]
      : null,
    z(w.linie_kmh_min) !== null && z(w.linie_kmh_max) !== null
      ? null
      : eintrag('Tempo (kleinstes)', w.linie_kmh_min, (v) => `${boardLkDe(v, 0)} km/h`),
    z(w.linie_kmh_min) !== null && z(w.linie_kmh_max) !== null
      ? null
      : eintrag('Tempo (größtes)', w.linie_kmh_max, (v) => `${boardLkDe(v, 0)} km/h`),
  ]);
  gruppe('Bremsen', [
    eintrag('Bremsstellen', w.bremsstellen, (v) => boardLkDe(v, 0)),
    eintrag('Zeit im Bremsen', w.zeit_im_bremsen_pct, (v) => `${boardLkDe(v, 1)} %`),
    liste(
      'Liste',
      w.bremsstellen_liste,
      ([a, b, c]) => `${boardLkDe(a, 0)}–${boardLkDe(b, 0)} m: −${boardLkDe(c, 0)} km/h`
    ),
  ]);
  gruppe('Verkehr', [
    eintrag('Aktive Bots (höchstens)', w.aktive_bots_max, (v) => boardLkDe(v, 0)),
    eintrag('Autos Gegenrichtung', w.autos_gegenrichtung, (v) => boardLkDe(v, 0)),
    liste('Ohne Gegenverkehr', w.ohne_gegenverkehr_strecken, ([a, b]) => `${boardLkDe(a, 0)}–${boardLkDe(b, 0)} m`),
    eintrag('Längste Strecke ohne Gegenverkehr', w.ohne_gegenverkehr_laengste_m, m),
  ]);
  if (w.muster === null) gruppe('Muster', [['Typ', '–']]);
  else if (w.muster) {
    const zeilen = [];
    for (const typ of ['U', 'E', 'B', 'V', 'R', 'G', 'P', '?']) {
      if (!Number.isInteger(w.muster[typ])) continue;
      const t = boardLkTypInfo(choreo, typ);
      const span = boardEl('span', 'pb-lk-muster');
      // An entry with `farbe: null` has no colour symbol (Nachtrag 8 §2).
      const farbe = boardEl('span', 'pb-lk-leg-farbe');
      farbe.style.background = t?.farbe ?? '#c8c8c8';
      if (t && t.farbe === null)
        span.append(document.createTextNode(`${typ}${t?.text ? ` ${t.text}` : ''}: ${boardLkDe(w.muster[typ], 0)}`));
      else
        span.append(
          farbe,
          document.createTextNode(`${typ}${t?.text ? ` ${t.text}` : ''}: ${boardLkDe(w.muster[typ], 0)}`)
        );
      zeilen.push(['', span]);
    }
    gruppe(
      'Muster',
      zeilen.map(([, s]) => ['Typ', s])
    );
  }
  const weitere = choreo?.weitere ?? [];
  if (weitere.length) {
    gruppe(
      'weitere',
      weitere.slice(0, BOARD_LK_LISTE_MAX).map(([k, v]) => [k, v])
    );
    if (weitere.length > BOARD_LK_LISTE_MAX)
      box.append(boardEl('p', 'pb-note pb-lk-band-klein', `+${weitere.length - BOARD_LK_LISTE_MAX} weitere`));
  }
  if (choreo?.ungueltig?.length)
    box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-ungueltig', `ungültig: ${choreo.ungueltig.join(', ')}`));
  // A known field that is not in the file is a delivery error (W3): one grey note each. (`null` is a dash above, never a note.)
  for (const f of choreo?.fehlend ?? [])
    box.append(boardEl('p', 'pb-note pb-lk-band-klein pb-lk-feld-fehlt', `Feld ${f} fehlt`));
  return box;
}

/** The area below the map for one layer: head, figures and legend (choreography) or band and legend (run), from the layer's state. Text only. */
function boardLkFlaeche(id, st, lv) {
  const f = boardEl('div', 'pb-lk-flaeche');
  f.dataset.ebene = id;
  const name = id === 'choreo' ? 'Choreografie' : 'Letzter Lauf';
  if (!st || st.z !== 'ok') {
    const satz = boardEl('p', 'pb-note pb-lk-ebene-fehlt', boardLkEbenenSatz(id, st?.z ?? 'fehler', lv));
    satz.setAttribute('role', 'status');
    f.append(satz);
    return f;
  }
  const info = st.info ?? {};
  // No transparency in the picture: shown half covering, with one sentence (Nachtrag 4, point 5; no change of the file).
  if (info.alpha === false)
    f.append(boardEl('p', 'pb-note pb-lk-alpha', `${name}: Bild ohne Durchsichtigkeit, halb deckend gezeigt.`));
  if (id === 'lauf') {
    f.append(boardLkLaufBand(info), boardLkLaufLegende(info));
    return f;
  }
  if (info.band && st.bandUrl) {
    const band = boardEl('img', 'pb-lk-streckenband');
    band.alt = `Streckenband Choreografie ${lv}`.trim();
    band.decoding = 'async';
    band.loading = 'lazy';
    band.onerror = () => band.remove();
    band.src = `${st.bandUrl}${st.bandUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(String(info.stand ?? ''))}`;
    f.append(band);
  }
  if (info.choreo) f.append(boardLkChoreoKopf(info.choreo, lv));
  if (Number.isFinite(info.stand))
    f.append(boardEl('p', 'pb-lk-band-bild', `Choreografie vom ${boardLkZeit(info.stand)}`));
  if (info.kennzahlenFehler) f.append(boardEl('p', 'pb-note pb-lk-band-klein', 'Kennzahlen nicht lesbar'));
  else if (!info.choreo) f.append(boardEl('p', 'pb-note pb-lk-band-klein', 'Keine Kennzahlen zu diesem Bild'));
  if (info.choreo) {
    f.append(boardLkChoreoKennzahlen(info.choreo));
    if (info.choreo.autosAbschnittePresent)
      f.append(
        boardEl(
          'p',
          'pb-note pb-lk-band-klein pb-lk-autos-hinweis',
          'Auto- und Abschnittsliste aus der Datei werden noch nicht gelesen'
        )
      );
  }
  f.append(boardLkChoreoLegende(info.choreo ?? null));
  return f;
}

/** The two parts of a layer's `abgleich` (picture, figures); a server that does not send it: the file times. */
function boardLkAbgleichTeile(info) {
  if (typeof info?.abgleich === 'string' && info.abgleich.includes('|')) return info.abgleich.split('|');
  return [String(info?.stand ?? ''), String(info?.standKennzahlen ?? '-')];
}

/**
 * The tabs above the map: "Karte", "Letzter Lauf", "Choreografie" (role tablist, roving tabindex, arrows / Home / End). The layer pictures
 * are two more <img> in the zoom element, in the order map, choreography, run, under the SVG layers (so pins, comments, marks and the click
 * stay the same in every tab; zoom and panning count for map and layer together). Below the map one area per layer (boardLkFlaeche). Start:
 * "Letzter Lauf" when its info answered ok, else "Karte" (the choice is not stored).
 *
 * `holen(id)` asks the server again for the state of a layer (the page's loader, 4 s limit, never throws; `z: 'fehler'` = no answer). While
 * the page is visible and a layer tab is shown it is asked every 15 s: when the picture AND the figures file are new (or 10 s after the first
 * of them changed, with the note "Lauf-Daten unvollständig"), the area and the picture are rebuilt; the map, the pins and an open comment are
 * not touched. After 3 failures in a row it says "Abgleich unterbrochen" and asks every 60 s; the first answer clears that.
 */
function boardLkReiter(k, zustaende, holen, zoomEl, img, svg) {
  const lv = k.lv ?? '';
  const stand = { lauf: zustaende.lauf ?? { z: 'fehler' }, choreo: zustaende.choreo ?? { z: 'fehler' } };
  const bilder = {};
  for (const id of ['choreo', 'lauf']) {
    const b = boardEl('img', `pb-lk-bild pb-lk-ebene-bild pb-lk-${id}`);
    b.alt = `${id === 'choreo' ? 'Choreografie' : 'Letzter Lauf'} ${lv}`.trim();
    b.decoding = 'async';
    b.draggable = false;
    b.hidden = true;
    bilder[id] = b;
  }
  zoomEl.append(img, bilder.choreo, bilder.lauf, svg);
  const flaechen = boardEl('div', 'pb-lk-flaechen');
  flaechen.setAttribute('role', 'tabpanel');
  const hinweise = boardEl('div', 'pb-lk-abgleich-hinweise');
  let aktiv = 'karte';
  let flaeche = null;
  const zeige = (id, fokus) => {
    for (const [e, b] of knoepfe) {
      const an = e === id;
      b.setAttribute('aria-selected', an ? 'true' : 'false');
      b.tabIndex = an ? 0 : -1;
      b.classList.toggle('aktiv', an);
      if (an && fokus) b.focus();
    }
    aktiv = id;
    teilSeit = false;
    fuelle();
  };
  // The picture and the area of the active tab, from the state of its layer (also called again after a new run was found).
  function fuelle() {
    for (const b of Object.values(bilder)) b.hidden = true;
    flaeche?.remove();
    flaeche = null;
    flaechen.hidden = aktiv === 'karte';
    flaechen.setAttribute('aria-labelledby', `pb-lk-reiter-${lv}-${aktiv}`);
    if (aktiv === 'karte') return;
    const st = stand[aktiv];
    flaeche = boardLkFlaeche(aktiv, st, lv);
    flaechen.prepend(flaeche);
    if (st.z !== 'ok') return;
    const b = bilder[aktiv];
    // The stand of the picture's file is the cache key; a new file shows without a hard reload.
    const src = `${st.bildUrl}${st.bildUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(String(st.info?.stand ?? ''))}`;
    if (b.getAttribute('src') !== src) b.src = src;
    b.classList.toggle('pb-lk-halb', st.info?.alpha === false);
    b.onerror = () => {
      b.hidden = true;
      const f = flaeche;
      if (f && !f.querySelector('.pb-lk-bild-fehler'))
        f.prepend(boardEl('p', 'pb-note pb-lk-ebene-fehlt pb-lk-bild-fehler', boardLkEbenenSatz(aktiv, 'fehler', lv)));
    };
    b.hidden = false;
  }
  const reiter = boardEl('div', 'pb-lk-umschalter');
  reiter.setAttribute('role', 'tablist');
  reiter.setAttribute('aria-label', 'Kartenansicht');
  const knoepfe = new Map();
  for (const e of BOARD_LK_REITER) {
    const b = boardEl('button', 'pb-btn pb-lk-reiter pb-lk-umschalt', e.name);
    b.type = 'button';
    b.id = `pb-lk-reiter-${lv}-${e.id}`;
    b.setAttribute('role', 'tab');
    b.dataset.ebene = e.id;
    b.onclick = () => zeige(e.id, false);
    b.onkeydown = (ev) => {
      const i = BOARD_LK_REITER.findIndex((x) => x.id === e.id);
      const n = BOARD_LK_REITER.length;
      let j = null;
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') j = (i + 1) % n;
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') j = (i + n - 1) % n;
      else if (ev.key === 'Home') j = 0;
      else if (ev.key === 'End') j = n - 1;
      if (j === null) return;
      ev.preventDefault();
      zeige(BOARD_LK_REITER[j].id, true);
    };
    knoepfe.set(e.id, b);
    reiter.append(b);
  }

  // ─── The check for a new run (Nachtrag 6, point 3) ───
  let timer = null;
  let fehlerZahl = 0;
  let teilSeit = false;
  const notiz = (klasse, text) => {
    let p = hinweise.querySelector(`.${klasse}`);
    if (!text) {
      p?.remove();
      return;
    }
    if (!p) {
      p = boardEl('p', `pb-note pb-lk-band-klein ${klasse}`);
      hinweise.append(p);
    }
    p.textContent = text;
  };
  const planen = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(pruefen, ms);
  };
  async function pruefen() {
    if (!zoomEl.isConnected) return; // the page was drawn anew: this tab strip is gone, no more checks
    const sichtbar = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    if (aktiv === 'karte' || !sichtbar) {
      planen(fehlerZahl >= BOARD_LK_ABGLEICH_FEHLER ? BOARD_LK_ABGLEICH_LANGSAM_MS : BOARD_LK_ABGLEICH_MS);
      return;
    }
    const id = aktiv;
    const alt = stand[id];
    let neu = null;
    try {
      neu = await holen(id);
    } catch {
      neu = null;
    }
    if (!zoomEl.isConnected) return;
    if (!neu || neu.z === 'fehler') {
      fehlerZahl++;
      if (fehlerZahl >= BOARD_LK_ABGLEICH_FEHLER) notiz('pb-lk-unterbrochen', 'Abgleich unterbrochen');
      planen(fehlerZahl >= BOARD_LK_ABGLEICH_FEHLER ? BOARD_LK_ABGLEICH_LANGSAM_MS : BOARD_LK_ABGLEICH_MS);
      return;
    }
    fehlerZahl = 0;
    notiz('pb-lk-unterbrochen', '');
    let weiter = BOARD_LK_ABGLEICH_MS;
    if (aktiv === id) {
      if (alt.z !== neu.z) {
        // The layer appeared or went away.
        stand[id] = neu;
        teilSeit = false;
        notiz('pb-lk-unvollstaendig', '');
        fuelle();
      } else if (neu.z === 'ok') {
        const [ap, aj] = boardLkAbgleichTeile(alt.info);
        const [np, nj] = boardLkAbgleichTeile(neu.info);
        const pngNeu = np !== ap;
        const jsonNeu = nj !== aj;
        if (pngNeu && jsonNeu) {
          stand[id] = neu;
          teilSeit = false;
          notiz('pb-lk-unvollstaendig', '');
          fuelle();
        } else if (pngNeu || jsonNeu) {
          // One file is new, the other not yet: wait 10 s more (no clock, the second look is the 10 s timer), then show it anyway.
          if (!teilSeit) {
            teilSeit = true;
            weiter = BOARD_LK_ABGLEICH_TEIL_MS;
          } else {
            // The second file did not follow within 10 s: shown anyway, with the note.
            stand[id] = neu;
            teilSeit = false;
            fuelle();
            notiz('pb-lk-unvollstaendig', 'Lauf-Daten unvollständig');
          }
        } else teilSeit = false;
      }
    }
    planen(weiter);
  }
  if (typeof holen === 'function') planen(BOARD_LK_ABGLEICH_MS);
  flaechen.append(hinweise);
  zeige(stand.lauf.z === 'ok' ? 'lauf' : 'karte', false);
  return { reiter, flaechen };
}

/**
 * The map. `ebenen` are extra layers after the standard ones. `onKlick({ x, z, m })` fires for a click on the
 * map itself (not after a drag, not on a mark); `m` is null when no route point is within 40 m. The returned
 * element carries `boardLk = { hervor(nr, an) }`.
 */
function boardLevelkarteEl({
  karte: k,
  bildUrl,
  ebenen = [],
  onKlick,
  onHover,
  lauf = null,
  choreo = null,
  holen = null,
}) {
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
  // The tabs "Karte | Letzter Lauf | Choreografie": a layer's picture lies exactly over the map's, in the same zoom element (so zoom and
  // panning count for it); the SVG layers (route, marks, pins) stay above. K18: they show as soon as AT LEAST ONE layer could be asked; the
  // plain map without tabs only when every layer failed (`fehler`: no answer, a server error) or none was given (an old caller).
  const frage = [lauf, choreo].filter(Boolean);
  const lauf2 =
    frage.length && frage.some((x) => x.z !== 'fehler')
      ? boardLkReiter(k, { lauf, choreo }, holen, zoomEl, img, svg)
      : null;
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
  if (lauf2) wrap.append(lauf2.reiter, leiste, stage, lauf2.flaechen);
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
