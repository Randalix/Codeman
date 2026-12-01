/**
 * @fileoverview "✎ Änderung wünschen": a change request drawn into a picture of the level page (Teil Z of L1b;
 * downstream, Randalix fork; levelseite-plan.md §15; server: board-ms-kommentar.ts, board-punkt-kommentar-routes.ts).
 *
 * The drawing view fills the area (the whole screen under 700 px): the picture, contained, and over it a layer that
 * takes Pointer Events (`touch-action: none` on that layer only). Only the first pointer counts; a second one ends
 * the stroke in progress without keeping it; there is no zoom while drawing. A stroke starts only inside the picture,
 * points outside are held at its edge. Points are normalised to the picture's natural size (0…1), thinned to a spacing
 * of 0.003, at most 30 strokes, 600 points a stroke, 5000 in all. "Weiter" shows the check step (the picture with
 * the strokes, the text, who gets it); "Abschicken" renders the view on a canvas (long edge at most 1600 px, PNG, JPEG
 * 0.85 above 3 MB), uploads it and posts the comment with the vector, which is the truth: the view is only what readers
 * and agents look at. Shown again from the vector as SVG polylines (createElementNS), never as an HTML string.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-plan-ui.js (boardPost), board-media-ui.js (boardUrl),
 *   board-levelkommentar-ui.js (_boardKmBasis, _boardKmUndoToast, boardKmOrt)
 * @loadorder after board-levelkommentar-ui.js, before board-levelseite-ui.js
 */

const BOARD_ZE_NS = 'http://www.w3.org/2000/svg';
const BOARD_ZE_ABSTAND = 0.003;
const BOARD_ZE_MAX_STRICHE = 30;
const BOARD_ZE_MAX_PUNKTE_STRICH = 600;
const BOARD_ZE_MAX_PUNKTE = 5000;
const BOARD_ZE_LANG = 1600;
const BOARD_ZE_PNG_MAX = 3 * 1024 * 1024;
const BOARD_ZE_FARBE = '#ff2d2d';
const BOARD_ZE_TEXT_MAX = 500;

const boardZeSvg = (tag, attrs) => {
  const e = document.createElementNS(BOARD_ZE_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
  return e;
};

/** A client position as 0…1 of the rectangle; `klemmen` holds a point outside at its edge. */
function boardZeNormiere(r, x, y, klemmen = true) {
  if (!(r.width > 0) || !(r.height > 0)) return null;
  let nx = (x - r.left) / r.width;
  let ny = (y - r.top) / r.height;
  if (!klemmen && (nx < 0 || nx > 1 || ny < 0 || ny > 1)) return null;
  nx = Math.min(1, Math.max(0, nx));
  ny = Math.min(1, Math.max(0, ny));
  return [Math.round(nx * 1000) / 1000, Math.round(ny * 1000) / 1000];
}

/** Stroke width in pixels for an image whose long edge is `lang` px: 0.6 %, at least 3 px. */
function boardZeStrichBreite(lang) {
  return Math.max(3, lang * 0.006);
}

/** The size of the rendered view: the natural size, scaled down so the long edge is at most 1600 px (never up). */
function boardZeAusgabeGroesse(w, h) {
  const s = Math.min(1, BOARD_ZE_LANG / Math.max(w, h));
  return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
}

/** The strokes of a comment as SVG polylines over a 0…1 box, fixed colour and width (not stored). */
function boardZeStricheSvg(striche, pxLang) {
  const svg = boardZeSvg('svg', { viewBox: '0 0 1 1', preserveAspectRatio: 'none', class: 'pb-ze-svg' });
  for (const s of striche || []) {
    if (!Array.isArray(s) || s.length < 4 || s.length % 2) continue;
    const pts = [];
    for (let i = 0; i < s.length; i += 2)
      if (Number.isFinite(s[i]) && Number.isFinite(s[i + 1])) pts.push(`${s[i]},${s[i + 1]}`);
    svg.append(
      boardZeSvg('polyline', {
        points: pts.join(' '),
        class: 'pb-ze-strich',
        fill: 'none',
        stroke: BOARD_ZE_FARBE,
        'stroke-width': boardZeStrichBreite(pxLang || 600),
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'vector-effect': 'non-scaling-stroke',
      })
    );
  }
  return svg;
}

/** The picture with the strokes drawn in on a canvas, as a Blob (PNG; JPEG 0.85 when the PNG is over 3 MB), or null. */
async function boardZeRendern(img, striche) {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (!(nw > 0) || !(nh > 0)) return null;
  const [w, h] = boardZeAusgabeGroesse(nw, nh);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext?.('2d');
  if (!g) return null;
  try {
    g.drawImage(img, 0, 0, w, h);
    g.strokeStyle = BOARD_ZE_FARBE;
    g.lineWidth = boardZeStrichBreite(Math.max(w, h));
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const s of striche) {
      g.beginPath();
      for (let i = 0; i < s.length; i += 2) {
        if (i === 0) g.moveTo(s[i] * w, s[i + 1] * h);
        else g.lineTo(s[i] * w, s[i + 1] * h);
      }
      g.stroke();
    }
    const blob = (typ, q) => new Promise((ok) => c.toBlob((b) => ok(b), typ, q));
    let b = await blob('image/png');
    if (b && b.size > BOARD_ZE_PNG_MAX) b = (await blob('image/jpeg', 0.85)) || b;
    return b;
  } catch {
    // A canvas that cannot be read back: the vector still goes with the comment.
    return null;
  }
}

/** POST a picture to Joe's upload; { ok, data } or { ok: false, error }. */
async function boardZeHochladen(pfad, blob) {
  const fd = new FormData();
  fd.append('bild', blob, blob.type === 'image/jpeg' ? 'ansicht.jpg' : 'ansicht.png');
  let res = null;
  try {
    res = await fetch(pfad, { method: 'POST', headers: { 'X-Codeman-Board-Ui': '1' }, body: fd });
  } catch {
    res = null;
  }
  let json = null;
  try {
    json = res ? await res.json() : null;
  } catch {
    json = null;
  }
  return res && res.ok && json?.success
    ? { ok: true, data: json.data }
    : { ok: false, error: json?.error || 'Server nicht erreichbar' };
}

Object.assign(CodemanApp.prototype, {
  /** The area lead of the shown level, for "geht an …". */
  _boardZeLeitung() {
    const d = this._board?.steckbrief?.data;
    const b = (this._board?.karte?.bereiche || []).find((x) => x.key === d?.bereich);
    return b?.leitung ? b.leitung : null;
  },

  /** Drawings (Änderungswünsche with a vector) of one picture, not taken back. */
  _boardZeListe(bildId) {
    return (this._boardKmListe?.() || []).filter(
      (k) => k.zeichnung && k.status !== 'zurueckgezogen' && k.anker?.bild === bildId
    );
  },

  /** The buttons of a picture: "✎ Änderung wünschen" and, with drawings, the mark "✎ n". */
  _boardZeBildKnoepfe(akt, fig, x) {
    const b = boardEl('button', 'pb-link pb-lv-aenderung', '✎ Änderung wünschen');
    b.type = 'button';
    b.onclick = () => this._boardZeichnen(x, fig);
    akt.append(b);
    const n = this._boardZeListe(x.id);
    if (n.length) {
      const m = boardEl('button', 'pb-link pb-ze-marke', `✎ ${n.length}`);
      m.type = 'button';
      m.title = `${n.length} ${n.length === 1 ? 'Änderungswunsch' : 'Änderungswünsche'} mit Zeichnung`;
      m.onclick = () => this._boardZeAnsehen(n);
      akt.append(m);
    }
  },

  _boardZeZu() {
    for (const e of document.querySelectorAll('.pb-ze')) e.remove();
    document.removeEventListener('keydown', this._boardZeEsc, true);
  },

  /**
   * The drawing view for picture `x` ({ id, name, src, nr, m, m_bis }). Phone: the whole screen. Returns the root.
   */
  _boardZeichnen(x) {
    this._boardKmZu?.();
    this._boardZeZu();
    const striche = [];
    const root = boardEl('div', 'pb-ze');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Änderung wünschen');
    const kopf = boardEl('div', 'pb-ze-kopf');
    const ort = boardKmOrt(
      {
        teil: 'bild',
        ...(x.m != null ? { m: x.m } : {}),
        ...(x.m_bis != null ? { m_bis: x.m_bis } : {}),
        ...(x.ortName ? { refText: x.ortName } : {}),
      },
      x.nr ?? null
    );
    kopf.append(boardEl('b', null, `Änderung wünschen · ${ort}`));
    const flaeche = boardEl('div', 'pb-ze-flaeche');
    const rahmen = boardEl('div', 'pb-ze-bild');
    const img = boardEl('img', 'pb-ze-img');
    img.alt = x.name || 'Bild';
    img.draggable = false;
    img.src = x.src;
    const ebene = boardZeSvg('svg', { viewBox: '0 0 1 1', preserveAspectRatio: 'none', class: 'pb-ze-ebene' });
    ebene.style.touchAction = 'none';
    rahmen.append(img, ebene);
    flaeche.append(rahmen);
    const pxLang = () => {
      const r = ebene.getBoundingClientRect();
      return Math.max(r.width, r.height) || 600;
    };
    const punkteGesamt = () => striche.reduce((n, s) => n + s.pts.length / 2, 0);

    // ── drawing: the first pointer counts, a second one ends the stroke without keeping it ──────────
    let aktiv = null;
    const stricheZaehler = boardEl('small', 'pb-ze-zaehler');
    const aktualisiere = () => {
      stricheZaehler.textContent = striche.length
        ? `${striche.length} ${striche.length === 1 ? 'Strich' : 'Striche'}`
        : 'Ohne Strich: zum ganzen Bild';
      weg.disabled = !striche.length;
      alles.disabled = !striche.length;
    };
    const abbrechenStrich = () => {
      if (!aktiv) return;
      aktiv.s.el.remove();
      const i = striche.indexOf(aktiv.s);
      if (i >= 0) striche.splice(i, 1);
      aktiv = null;
      aktualisiere();
    };
    ebene.addEventListener('pointerdown', (ev) => {
      if (aktiv) {
        // A second finger: the stroke in progress is not kept; nobody zooms here.
        ev.preventDefault();
        abbrechenStrich();
        return;
      }
      if (ev.isPrimary === false || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      if (striche.length >= BOARD_ZE_MAX_STRICHE) {
        this._boardToast?.(`Höchstens ${BOARD_ZE_MAX_STRICHE} Striche.`);
        return;
      }
      const p = boardZeNormiere(ebene.getBoundingClientRect(), ev.clientX, ev.clientY, false);
      if (!p) return;
      ev.preventDefault();
      try {
        ebene.setPointerCapture?.(ev.pointerId);
      } catch {
        /* a synthetic event cannot be captured */
      }
      const el = boardZeSvg('polyline', {
        class: 'pb-ze-strich',
        fill: 'none',
        stroke: BOARD_ZE_FARBE,
        'stroke-width': boardZeStrichBreite(pxLang()),
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'vector-effect': 'non-scaling-stroke',
        points: `${p[0]},${p[1]}`,
      });
      ebene.append(el);
      const s = { pts: [p[0], p[1]], el };
      striche.push(s);
      aktiv = { id: ev.pointerId, s };
      aktualisiere();
    });
    ebene.addEventListener('pointermove', (ev) => {
      if (!aktiv || ev.pointerId !== aktiv.id) return;
      const p = boardZeNormiere(ebene.getBoundingClientRect(), ev.clientX, ev.clientY, true);
      if (!p) return;
      const pts = aktiv.s.pts;
      if (Math.hypot(p[0] - pts[pts.length - 2], p[1] - pts[pts.length - 1]) < BOARD_ZE_ABSTAND) return;
      if (pts.length / 2 >= BOARD_ZE_MAX_PUNKTE_STRICH || punkteGesamt() >= BOARD_ZE_MAX_PUNKTE) return;
      pts.push(p[0], p[1]);
      aktiv.s.el.setAttribute('points', `${aktiv.s.el.getAttribute('points')} ${p[0]},${p[1]}`);
    });
    const ende = (ev) => {
      if (!aktiv || ev.pointerId !== aktiv.id) return;
      // A dot is no stroke (at least two points).
      if (aktiv.s.pts.length < 4 || ev.type === 'pointercancel') abbrechenStrich();
      else aktiv = null;
      aktualisiere();
    };
    ebene.addEventListener('pointerup', ende);
    ebene.addEventListener('pointercancel', ende);
    ebene.addEventListener('lostpointercapture', ende);
    // Safari pinch: no zoom while drawing.
    ebene.addEventListener('gesturestart', (ev) => ev.preventDefault());

    // ── buttons and text ────────────────────────────────────────────────────────────────────────
    const knoepfe = boardEl('div', 'pb-ze-knoepfe');
    const weg = boardEl('button', 'pb-btn pb-ze-weg', 'Letzten Strich weg');
    weg.type = 'button';
    weg.onclick = () => {
      aktiv = null;
      const s = striche.pop();
      s?.el.remove();
      aktualisiere();
    };
    const alles = boardEl('button', 'pb-btn pb-ze-alles', 'Alles weg');
    alles.type = 'button';
    alles.onclick = () => {
      aktiv = null;
      for (const s of striche.splice(0)) s.el.remove();
      aktualisiere();
    };
    const ab = boardEl('button', 'pb-btn pb-ze-ab', 'Abbrechen');
    ab.type = 'button';
    ab.onclick = () => this._boardZeZu();
    knoepfe.append(weg, alles, ab, stricheZaehler);
    const ta = boardEl('textarea', 'pb-km-text pb-ze-text');
    ta.rows = 3;
    ta.maxLength = BOARD_ZE_TEXT_MAX;
    ta.placeholder = 'Was soll hier anders sein? (Pflicht)';
    ta.setAttribute('aria-label', 'Text');
    const weiter = boardEl('button', 'pb-btn primary pb-ze-weiter', 'Weiter');
    weiter.type = 'button';
    weiter.disabled = true;
    ta.addEventListener('input', () => {
      weiter.disabled = !ta.value.trim();
    });
    const fuss = boardEl('div', 'pb-ze-fuss');
    fuss.append(ta, weiter);
    root.append(kopf, flaeche, knoepfe, fuss);
    this._boardZeEsc = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      this._boardZeZu();
    };
    document.addEventListener('keydown', this._boardZeEsc, true);
    weiter.onclick = () =>
      this._boardZePruefen(
        root,
        x,
        img,
        striche.map((s) => s.pts.slice()),
        ta.value.trim()
      );
    (document.getElementById('problemBoard') ?? document.body).append(root);
    aktualisiere();
    ta.focus();
    return root;
  },

  /** The check step: the picture with the strokes, the text, who gets it; "Abschicken" or back. */
  _boardZePruefen(root, x, img, striche, text) {
    const alt = [...root.children];
    for (const e of alt) e.hidden = true;
    const box = boardEl('div', 'pb-ze-pruefen');
    const vorschau = boardEl('div', 'pb-ze-bild');
    const bild = boardEl('img', 'pb-ze-img');
    bild.alt = x.name || 'Bild';
    bild.src = img.src;
    vorschau.append(bild);
    if (striche.length) vorschau.append(boardZeStricheSvg(striche, 600));
    const satz = boardEl('p', 'pb-ze-satz', text);
    const leitung = this._boardZeLeitung();
    const an = boardEl('p', 'pb-ze-an', `geht an: ${leitung ?? 'die Geschäftsführung (keine Leitung eingetragen)'}`);
    const meldung = boardEl('p', 'pb-note pb-km-fehler');
    meldung.hidden = true;
    const zeile = boardEl('div', 'pb-ze-knoepfe');
    const senden = boardEl('button', 'pb-btn primary pb-ze-senden', 'Abschicken');
    senden.type = 'button';
    const zurueck = boardEl('button', 'pb-btn pb-ze-zurueck', 'Zurück');
    zurueck.type = 'button';
    zurueck.onclick = () => {
      box.remove();
      for (const e of alt) e.hidden = false;
    };
    zeile.append(senden, zurueck);
    box.append(
      boardEl(
        'b',
        null,
        striche.length
          ? `${striche.length} ${striche.length === 1 ? 'Strich' : 'Striche'}`
          : 'Ohne Zeichnung: zum ganzen Bild'
      ),
      vorschau,
      satz,
      an,
      meldung,
      zeile
    );
    root.append(box);
    let ohneAnsicht = false;
    senden.onclick = async () => {
      // `x.basis`: a tile of the family board writes to its MEMBER's point (G2b).
      const basis = x.basis ?? this._boardKmBasis?.();
      if (!basis) return;
      senden.disabled = true;
      zurueck.disabled = true;
      const body = { text, typ: 'aenderung', anker: { teil: 'bild', bild: x.id } };
      if (striche.length) {
        body.zeichnung = { v: 1, striche };
        if (!ohneAnsicht) {
          const blob = await boardZeRendern(img, striche);
          if (blob) {
            const up = await boardZeHochladen(boardUrl(`${basis}/joe-bild`), blob);
            if (up.ok) body.ansicht = up.data.id;
            else {
              // The vector is the truth: Joe may send it without the view.
              meldung.textContent = `Die Ansicht konnte nicht hochgeladen werden: ${up.error}. Die Striche gehen auch ohne Ansicht mit.`;
              meldung.hidden = false;
              senden.textContent = 'Ohne Ansicht abschicken';
              senden.disabled = false;
              zurueck.disabled = false;
              ohneAnsicht = true;
              return;
            }
          }
        }
      }
      const r = await boardPost(boardUrl(`${basis}/kommentar`), body);
      if (!r.ok) {
        meldung.textContent = `Nicht gespeichert: ${r.error}`;
        meldung.hidden = false;
        senden.disabled = false;
        zurueck.disabled = false;
        return;
      }
      this._boardZeZu();
      this._boardKmUndoToast?.(r.data.id, x.basis);
      this._boardSteckbriefLoad?.();
    };
  },

  /**
   * The drawings of a picture as they were drawn: the original picture with the strokes from the VECTOR (SVG
   * polylines), beside the text, state and answer. `liste`: comments with a `zeichnung`.
   */
  _boardZeAnsehen(liste) {
    this._boardKmZu?.();
    this._boardZeZu();
    const d = this._board?.steckbrief?.data;
    const root = boardEl('div', 'pb-ze pb-ze-ansicht');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Änderungswünsche mit Zeichnung');
    const zu = boardEl('button', 'pb-btn pb-ze-ab', 'Schließen');
    zu.type = 'button';
    zu.onclick = () => this._boardZeZu();
    root.append(zu);
    for (const k of liste) {
      const eintrag = boardEl('div', 'pb-ze-eintrag');
      const id = k.anker?.bildRef?.id ?? k.anker?.bild;
      const bild = boardEl('div', 'pb-ze-bild');
      const img = boardEl('img', 'pb-ze-img');
      img.alt = 'Bild';
      if (d && id) img.src = this._boardKopieSrc(d, id);
      bild.append(img, boardZeStricheSvg(k.zeichnung?.striche, 600));
      eintrag.append(bild, this._boardKmEintrag(k, null, { ohneZeichnung: true }));
      root.append(eintrag);
    }
    this._boardZeEsc = (ev) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      this._boardZeZu();
    };
    document.addEventListener('keydown', this._boardZeEsc, true);
    (document.getElementById('problemBoard') ?? document.body).append(root);
    zu.focus();
    return root;
  },
});
