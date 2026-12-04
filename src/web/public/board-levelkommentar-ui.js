/**
 * @fileoverview Comments, change requests, hints and "Rückgängig" on the level page (L1b; downstream, Randalix
 * fork; levelseite-plan.md §4.4, §13, §14; server: src/board/board-ms-kommentar.ts, routes/board-punkt-kommentar-routes.ts).
 *
 * A click on the map (not a drag, not a pin) or the "Kommentar" button of a picture opens a small field with the
 * choice "Kommentar | Änderung wünschen" and a text. The server decides where it sits (the browser only proposes:
 * a click within 40 m of the route snaps to its metre, else it stays beside the route with x/z). Pins on the map
 * come from `d.kommentare` of the profile: Joe's comments orange 📍 (a change request ✎), the lead's hints blue "i",
 * done ones grey, taken-back ones gone. After saving, a toast "Gespeichert · Rückgängig" (10 s) and, while the
 * server still allows it, a button "Rückgängig" at the entry itself. No global Ctrl+Z. Everything from the
 * server goes in through textContent / createElementNS, never as an HTML string.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime), board-plan-ui.js (boardPost), board-media-ui.js (boardUrl),
 *   board-levelkarte-ui.js (the layer API), board-steckbrief-ui.js (_boardSteckbriefLoad)
 * @loadorder after board-levelkarte-ui.js, before board-levelseite-ui.js
 */

const BOARD_KM_MAX = 500;
const BOARD_KM_UNDO_MS = 10_000;
const BOARD_KM_TYP = { kommentar: 'Kommentar', aenderung: 'Änderungswunsch', hinweis: 'Hinweis der Leitung' };
const BOARD_KM_GLYPH = { kommentar: '📍', aenderung: '✎', hinweis: 'i' };

/** "an der Strecke bei m 412", "neben der Strecke", "Bild 3 (m 640)". `nr`: the picture's number on the page. */
function boardKmOrt(anker, nr, konzept) {
  if (!anker) return '';
  if (anker.teil === 'konzept') {
    if (anker.ref === 'spieltyp') return 'Konzept, Spieltyp';
    if (anker.ref === 'kapitel') return 'Konzept, Kapitel';
    // The letter A to F is only a display: it is worked out from the version in force; a highlight that is gone
    // shows the text stored with the comment and "(ältere Fassung)".
    const hid = String(anker.ref || '').replace(/^interessant-/, '');
    const liste = Array.isArray(konzept?.interessant) ? konzept.interessant : null;
    const i = liste ? liste.findIndex((h) => h.hid === hid) : -1;
    const text = anker.refText ? ` „${anker.refText}“` : '';
    if (i >= 0) return `Konzept, Höhepunkt ${'ABCDEF'[i] ?? i + 1}${text}`;
    return `Konzept, Höhepunkt${text}${liste ? ' (ältere Fassung)' : ''}`;
  }
  // C-2 (W4): a comment on the whole point (an instruction to a chapter, a hint without a place).
  if (anker.teil === 'punkt') return 'zum ganzen Punkt';
  if (anker.teil === 'karte') return anker.m != null ? `an der Strecke bei m ${anker.m}` : 'neben der Strecke';
  // The cross-section of a road type (G2c): `x` is the place across the road, 0 = left edge, 1 = right edge.
  if (anker.teil === 'querschnitt')
    return anker.x != null ? `Querschnitt (${Math.round(anker.x * 100)} % von links)` : 'Querschnitt';
  // A feature (field) of a block page: the label as it was when the comment was written.
  if (anker.teil === 'merkmal') return `Merkmal „${anker.refText ?? anker.ref ?? ''}“`;
  const stelle = anker.m != null ? `m ${anker.m}${anker.m_bis != null ? `–${anker.m_bis}` : ''}` : null;
  if (stelle) return nr ? `Bild ${nr} (${stelle})` : `Bild (${stelle})`;
  // On a block page a picture has no place on a map: its name says which one.
  if (anker.refText) return `Bild „${anker.refText}“`;
  return 'Bild (ohne Stelle)';
}

/** The comments that count on the page: everything but the taken-back ones. */
function boardKmSichtbar(liste) {
  return (liste || []).filter((k) => k.status !== 'zurueckgezogen');
}

/**
 * The map layer "Kommentare": one pin per comment with a spot (`m` on the route or `x/z` beside it). A pin is
 * focusable, Enter/Space and click call `o.onKlick(k, { fx, fy })` (fractions of the picture, for the popover).
 */
function boardLkKommentarEbene(liste, o = {}) {
  return {
    id: 'kommentare',
    name: 'Kommentare',
    an: o.an !== false,
    bau: (h) => {
      const out = [];
      for (const k of boardKmSichtbar(liste)) {
        const a = k.anker || {};
        const p = a.xz ? h.px(a.xz[0], a.xz[1]) : a.m != null ? h.pm(a.m) : null;
        if (!p) continue;
        const klasse = ['pb-lk-pin', k.typ === 'hinweis' ? 'hinweis' : k.typ === 'aenderung' ? 'aenderung' : 'joe'];
        if (k.status === 'erledigt') klasse.push('erledigt');
        const g = h.svg('g', {
          class: klasse.join(' '),
          'data-kid': k.id,
          tabindex: 0,
          role: 'button',
          'aria-label': `${BOARD_KM_TYP[k.typ] ?? 'Kommentar'}: ${String(k.text).slice(0, 60)}`,
        });
        g.append(
          // A wide invisible disc: the pin itself is small on a phone-sized map, a finger needs more.
          h.svg('circle', { cx: p[0], cy: p[1], r: h.r * 5, class: 'pb-lk-pin-treffer' }),
          h.svg('circle', { cx: p[0], cy: p[1], r: h.r * 1.6, class: 'pb-lk-pin-punkt' }),
          h.svg(
            'text',
            { x: p[0], y: p[1], 'font-size': h.r * 1.9, 'text-anchor': 'middle', 'dominant-baseline': 'central' },
            BOARD_KM_GLYPH[k.typ] ?? '📍'
          )
        );
        const fx = p[0] / h.k.bild.breite_px;
        const fy = p[1] / h.k.bild.hoehe_px;
        const auf = () => o.onKlick?.(k, { fx, fy });
        g.addEventListener('click', (ev) => {
          ev.stopPropagation();
          auf();
        });
        g.addEventListener('keydown', (ev) => {
          if (ev.key !== 'Enter' && ev.key !== ' ') return;
          ev.preventDefault();
          auf();
        });
        out.push(g);
      }
      return out;
    },
  };
}

Object.assign(CodemanApp.prototype, {
  /** The comments of the shown level (from the profile data). */
  _boardKmListe() {
    return this._board?.steckbrief?.data?.kommentare || [];
  },

  _boardKmBasis() {
    const d = this._board?.steckbrief?.data;
    if (!d?.projekt || !d?.key) return null;
    return `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}`;
  },

  /** Close an open comment field or card. */
  _boardKmZu() {
    for (const e of document.querySelectorAll('.pb-km-pop')) e.remove();
  },

  /**
   * Where a popover sits: at the clicked spot of the map (fractions of the picture, set as CSS variables the
   * stylesheet clamps), else in the flow of its host. On a phone the stylesheet makes it a sheet at the bottom.
   */
  _boardKmPlatz(pop, host, fx, fy) {
    // A click or drag inside the field is not a click on the map under it.
    for (const t of ['click', 'dblclick', 'pointerdown', 'pointerup', 'mousedown', 'wheel', 'touchstart'])
      pop.addEventListener(t, (ev) => ev.stopPropagation());
    if (fx == null || fy == null) return;
    const st = host.querySelector?.('.pb-lk-stage');
    let x = fx * 100;
    let y = fy * 100;
    if (st && st.offsetWidth > 0 && host.offsetWidth > 0 && host.offsetHeight > 0) {
      x = ((st.offsetLeft + fx * st.offsetWidth) / host.offsetWidth) * 100;
      y = ((st.offsetTop + fy * st.offsetHeight) / host.offsetHeight) * 100;
    }
    pop.classList.add('am-punkt');
    pop.style.setProperty('--km-x', `${Math.min(Math.max(x, 0), 100)}%`);
    pop.style.setProperty('--km-y', `${Math.min(Math.max(y, 0), 100)}%`);
  },

  /**
   * The small field: type choice, text (1–500), send, cancel; Esc closes. `o.host`: the element it sits in
   * (position: relative), `o.anker`: the proposed anchor, `o.ort`: its words, `o.fx/fy`: where it opens.
   */
  _boardKmDialog(o) {
    this._boardKmZu();
    const pop = boardEl('div', 'pb-km-pop pb-km-neu');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Kommentar schreiben');
    pop.append(boardEl('p', 'pb-km-ort', o.ort));
    const wahl = boardEl('div', 'pb-km-wahl');
    wahl.setAttribute('role', 'radiogroup');
    const name = `pbKmTyp${Math.random().toString(36).slice(2, 8)}`;
    for (const [wert, text] of [
      ['kommentar', 'Kommentar'],
      ['aenderung', 'Änderung wünschen'],
    ]) {
      const lab = boardEl('label', 'pb-km-typ');
      const r = boardEl('input');
      r.type = 'radio';
      r.name = name;
      r.value = wert;
      r.checked = wert === (o.typ || 'kommentar');
      lab.append(r, boardEl('span', null, text));
      wahl.append(lab);
    }
    const ta = boardEl('textarea', 'pb-km-text');
    ta.rows = 3;
    ta.maxLength = BOARD_KM_MAX;
    ta.placeholder = 'Was soll hier anders sein?';
    ta.setAttribute('aria-label', 'Text');
    const zaehler = boardEl('small', 'pb-km-zaehler', `0/${BOARD_KM_MAX}`);
    const zeile = boardEl('div', 'pb-km-zeile');
    const senden = boardEl('button', 'pb-btn primary pb-km-senden', 'Abschicken');
    senden.type = 'button';
    senden.disabled = true;
    const ab = boardEl('button', 'pb-btn pb-km-ab', 'Abbrechen');
    ab.type = 'button';
    zeile.append(senden, ab, zaehler);
    pop.append(wahl, ta, zeile);
    const fehler = boardEl('p', 'pb-note pb-km-fehler');
    fehler.hidden = true;
    pop.append(fehler);
    ta.addEventListener('input', () => {
      senden.disabled = !ta.value.trim();
      zaehler.textContent = `${ta.value.length}/${BOARD_KM_MAX}`;
    });
    pop.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        this._boardKmZu();
      }
    });
    ab.onclick = () => this._boardKmZu();
    senden.onclick = async () => {
      // `o.basis`: a tile of the family board writes to its MEMBER's point (G2b), not to the page's own.
      const basis = o.basis ?? this._boardKmBasis();
      const typ = pop.querySelector('input[type=radio]:checked')?.value || 'kommentar';
      if (!basis || !ta.value.trim()) return;
      senden.disabled = true;
      const r = await boardPost(boardUrl(`${basis}/kommentar`), { text: ta.value.trim(), typ, anker: o.anker });
      if (!r.ok) {
        fehler.textContent = `Nicht gespeichert: ${r.error}`;
        fehler.hidden = false;
        senden.disabled = false;
        return;
      }
      this._boardKmZu();
      this._boardKmUndoToast(r.data.id, o.basis);
      this._boardSteckbriefLoad?.();
    };
    this._boardKmPlatz(pop, o.host, o.fx, o.fy);
    o.host.append(pop);
    ta.focus();
    return pop;
  },

  /** "Gespeichert · Rückgängig" for 10 seconds; the button takes the entry back (server checks again). */
  _boardKmUndoToast(kid, basis) {
    for (const e of document.querySelectorAll('.pb-km-toast')) e.remove();
    const t = boardEl('div', 'pb-km-toast');
    t.setAttribute('role', 'status');
    t.append(boardEl('span', null, 'Gespeichert · '));
    const b = boardEl('button', 'pb-link pb-km-rueck', 'Rückgängig');
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      const ok = await this._boardKmZurueck(kid, basis);
      if (ok) t.remove();
      else b.disabled = false;
    };
    t.append(b);
    (document.getElementById('problemBoard') ?? document.body).append(t);
    clearTimeout(this._boardKmToastT);
    this._boardKmToastT = setTimeout(() => t.remove(), BOARD_KM_UNDO_MS);
    return t;
  },

  /** Take a comment back; the server's reason is shown when it refuses. Returns true when it was taken back. */
  async _boardKmZurueck(kid, basisDes) {
    const basis = basisDes ?? this._boardKmBasis();
    if (!basis) return false;
    const r = await boardPost(boardUrl(`${basis}/kommentar/${encodeURIComponent(kid)}/zurueck`), {});
    if (!r.ok) {
      this._boardToast?.(`Nicht zurückgenommen: ${r.error}`);
      this._boardSteckbriefLoad?.();
      return false;
    }
    this._boardKmZu();
    this._boardToast?.('Zurückgenommen.');
    this._boardSteckbriefLoad?.();
    return true;
  },

  /** Whether the "Rückgängig" button may be live for this comment (the server still decides). */
  _boardKmRueckOffen(k) {
    return !!k.rueckgaengigBis && Date.now() <= Date.parse(k.rueckgaengigBis);
  },

  /** One comment as a small block: type, place, text, state, answer, time, and the undo button. */
  _boardKmEintrag(k, nr, opt = {}) {
    const li = boardEl('div', `pb-km-eintrag ${k.typ}${k.status === 'erledigt' ? ' erledigt' : ''}`);
    li.dataset.kid = k.id;
    const kopf = boardEl('div', 'pb-km-kopf');
    kopf.append(
      boardEl('span', `pb-pill pb-km-art ${k.typ}`, `${BOARD_KM_GLYPH[k.typ] ?? ''} ${BOARD_KM_TYP[k.typ] ?? k.typ}`),
      boardEl(
        'span',
        'pb-mono pb-km-wo',
        boardKmOrt(
          k.anker,
          nr ?? this._boardLvNr?.get(k.anker?.bild) ?? null,
          this._boardLevelKonzept?.(this._board?.steckbrief?.data)
        )
      )
    );
    li.append(kopf, boardEl('p', 'pb-km-satz', k.text));
    const stand = k.status === 'offen' ? 'offen' : k.status === 'gesehen' ? 'gesehen' : 'erledigt';
    const wer = k.joe ? 'Joe' : k.autor?.name || '';
    li.append(boardEl('small', 'pb-km-stand', `${stand} · ${wer ? `${wer}, ` : ''}${boardTime(k.at, true)}`));
    if (k.antwort)
      li.append(boardEl('p', 'pb-km-antwort', `Antwort${k.antwortVon ? ` von ${k.antwortVon}` : ''}: ${k.antwort}`));
    if (k.anker?.bild && !opt.ohneZeichnung) {
      const zb = boardEl('button', 'pb-link pb-km-zum-bild', 'zum Bild');
      zb.type = 'button';
      zb.onclick = () => this._boardKmZumBild(k);
      li.append(zb);
    }
    if (k.anker?.teil === 'merkmal' && !opt.ohneZeichnung) {
      const zz = boardEl('button', 'pb-link pb-km-zum-bild', 'zur Zeile');
      zz.type = 'button';
      zz.onclick = () => {
        this._boardKmZu();
        const dd = [...document.querySelectorAll('dd[data-feld]')].find((e) => e.dataset.feld === k.anker.ref);
        dd?.scrollIntoView?.({ block: 'center' });
      };
      li.append(zz);
    }
    if (k.zeichnung && !opt.ohneZeichnung && this._boardZeAnsehen) {
      const za = boardEl('button', 'pb-link pb-km-zeichnung', '✎ Zeichnung ansehen');
      za.type = 'button';
      za.onclick = () => this._boardZeAnsehen([k]);
      li.append(za);
    }
    if (k.joe && k.typ !== 'hinweis') {
      const b = boardEl('button', 'pb-btn pb-km-rueck', 'Rückgängig');
      b.type = 'button';
      if (this._boardKmRueckOffen(k)) b.onclick = () => this._boardKmZurueck(k.id);
      else {
        b.disabled = true;
        b.textContent = 'schon bearbeitet, bitte neu schreiben';
        b.classList.add('grau');
      }
      li.append(b);
    }
    return li;
  },

  /** From a comment to its picture on the page: scroll there and light it. */
  _boardKmZumBild(k) {
    this._boardKmZu();
    const fig = document.querySelector(
      `.pb-lv-bild[data-bild="${k.anker?.bild}"], .pb-seite-bild[data-bild="${k.anker?.bild}"]`
    );
    if (!fig) return false;
    fig.scrollIntoView?.({ block: 'center' });
    fig.classList.add('hervor');
    setTimeout(() => fig.classList.remove('hervor'), 2500);
    return true;
  },

  /** A pin or counter opened: the card of one comment (or the list of a picture's) next to its spot. */
  _boardKmKarte(host, liste, o = {}) {
    this._boardKmZu();
    const pop = boardEl('div', 'pb-km-pop pb-km-karte');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Kommentar');
    const zu = boardEl('button', 'pb-btn pb-km-zu', '×');
    zu.type = 'button';
    zu.setAttribute('aria-label', 'Schließen');
    zu.onclick = () => this._boardKmZu();
    pop.append(zu);
    for (const k of liste) pop.append(this._boardKmEintrag(k, o.nr));
    pop.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        this._boardKmZu();
      }
    });
    this._boardKmPlatz(pop, host, o.fx, o.fy);
    host.append(pop);
    zu.focus();
    return pop;
  },

  /**
   * Comment and change-request buttons and the counter of one row of the level concept (`ref`: `spieltyp`,
   * `kapitel` or `interessant-<hid>`). The field is the map's: same dialog, same rules; no drawing here.
   */
  _boardKmKonzeptKnoepfe(akt, host, ref, ortWort) {
    const n = boardKmSichtbar(this._boardKmListe()).filter((k) => k.anker?.teil === 'konzept' && k.anker.ref === ref);
    const auf = (typ) => {
      host.scrollIntoView?.({ block: 'center' });
      this._boardKmDialog({
        host,
        typ,
        anker: { teil: 'konzept', ref },
        ort: `Neuer ${typ === 'aenderung' ? 'Änderungswunsch' : 'Kommentar'} zu ${ortWort}`,
      });
    };
    const k = boardEl('button', 'pb-link pb-kz-komm', 'Kommentar');
    k.type = 'button';
    k.onclick = () => auf('kommentar');
    const a = boardEl('button', 'pb-link pb-kz-aend', 'Änderung wünschen');
    a.type = 'button';
    a.onclick = () => auf('aenderung');
    akt.append(k, a);
    if (n.length) {
      const z = boardEl(
        'button',
        'pb-link pb-km-zahl',
        `${n.some((x) => x.typ === 'aenderung') ? '✎' : '💬'} ${n.length}`
      );
      z.type = 'button';
      z.title = `${n.length} ${n.length === 1 ? 'Kommentar' : 'Kommentare'} zu dieser Zeile`;
      z.onclick = () => this._boardKmKarte(host, n, {});
      akt.append(z);
    }
  },

  /** The comment button and the counter in a picture's button row. */
  _boardKmBildKnoepfe(akt, fig, x) {
    fig.dataset.bild = x.id;
    const n = boardKmSichtbar(this._boardKmListe()).filter((k) => k.anker?.bild === x.id);
    const b = boardEl('button', 'pb-link pb-lv-komm', 'Kommentar');
    b.type = 'button';
    b.onclick = () => this._boardKmBildDialog(fig, x);
    akt.append(b);
    if (n.length) {
      const z = boardEl('button', 'pb-link pb-km-zahl', `💬 ${n.length}`);
      z.type = 'button';
      z.title = `${n.length} ${n.length === 1 ? 'Kommentar' : 'Kommentare'} zu diesem Bild`;
      z.onclick = () => this._boardKmKarte(fig, n, { nr: x.nr ?? null });
      akt.append(z);
    }
  },

  /** The field for a picture (from the button or the big view): host is the picture's card on the page. */
  _boardKmBildDialog(host, x) {
    // The level page's card or a block page's (`pb-seite-bild`, board-seite-ui.js): same dialog.
    const fig = host.matches?.('.pb-lv-bild, .pb-seite-bild')
      ? host
      : host.querySelector?.(`.pb-lv-bild[data-bild="${x.id}"], .pb-seite-bild[data-bild="${x.id}"]`);
    if (!fig) return null;
    const ort = boardKmOrt(
      {
        teil: 'bild',
        ...(x.m != null ? { m: x.m } : {}),
        ...(x.m_bis != null ? { m_bis: x.m_bis } : {}),
        ...(x.ortName ? { refText: x.ortName } : {}),
      },
      x.nr ?? null
    );
    fig.scrollIntoView?.({ block: 'center' });
    return this._boardKmDialog({
      host: fig,
      anker: { teil: 'bild', bild: x.id },
      ort: `Neuer Kommentar zu ${ort}`,
      ...(x.basis ? { basis: x.basis } : {}),
    });
  },

  /** The URL of a milestone's copy (a picture), as every page of the profile serves it. */
  _boardKopieSrc(d, id) {
    return boardUrl(
      `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}/kopie/${encodeURIComponent(id)}`
    );
  },

  /**
   * Comment and change-request buttons and the counter of one feature of a block page (`key`: the field key, `label`
   * its words). The field is the same dialog, anchor `merkmal`; no drawing. `host` is the row the field opens in.
   */
  _boardKmMerkmalKnoepfe(akt, host, key, label) {
    const n = boardKmSichtbar(this._boardKmListe()).filter((k) => k.anker?.teil === 'merkmal' && k.anker.ref === key);
    const auf = (typ) => {
      host.scrollIntoView?.({ block: 'center' });
      this._boardKmDialog({
        host,
        typ,
        anker: { teil: 'merkmal', ref: key },
        ort: `Neuer ${typ === 'aenderung' ? 'Änderungswunsch' : 'Kommentar'} zu Merkmal „${label}“`,
      });
    };
    const k = boardEl('button', 'pb-link pb-seite-komm', 'Kommentar');
    k.type = 'button';
    k.onclick = () => auf('kommentar');
    const a = boardEl('button', 'pb-link pb-seite-aend', 'Änderung wünschen');
    a.type = 'button';
    a.onclick = () => auf('aenderung');
    akt.append(k, a);
    if (n.length) {
      const z = boardEl(
        'button',
        'pb-link pb-km-zahl',
        `${n.some((x) => x.typ === 'aenderung') ? '✎' : '💬'} ${n.length}`
      );
      z.type = 'button';
      z.title = `${n.length} ${n.length === 1 ? 'Kommentar' : 'Kommentare'} zu diesem Merkmal`;
      z.onclick = () => this._boardKmKarte(host, n, {});
      akt.append(z);
    }
  },

  /**
   * Joe's newest open change request under a row (orange): the text cut, its state, and "Rückgängig" while the server
   * still allows it. `passt(k)` says which comments belong to the row. Returns the element or null.
   */
  _boardKmWunschZeile(passt) {
    const offen = boardKmSichtbar(this._boardKmListe()).filter(
      (k) => k.joe && k.typ === 'aenderung' && k.status !== 'erledigt' && passt(k)
    );
    const k = offen[offen.length - 1];
    if (!k) return null;
    const zeile = boardEl('div', 'pb-km-wunsch');
    zeile.dataset.kid = k.id;
    const text = k.text.length > 90 ? `${k.text.slice(0, 89)}…` : k.text;
    zeile.append(boardEl('span', 'pb-km-wunsch-text', `✎ ${text}`), boardEl('small', 'pb-km-stand', ` ${k.status}`));
    if (this._boardKmRueckOffen(k)) {
      const b = boardEl('button', 'pb-link pb-km-rueck', 'Rückgängig');
      b.type = 'button';
      b.onclick = () => this._boardKmZurueck(k.id);
      zeile.append(b);
    }
    return zeile;
  },

  /** A click on the map: propose the anchor (snapped within 40 m, else beside the route) and open the field. */
  _boardKmKarteKlick(host, p) {
    const anker = p.m != null ? { teil: 'karte', m: Math.round(p.m) } : { teil: 'karte', xz: [p.x, p.z] };
    const ort = p.m != null ? boardKmOrt(anker) : 'neben der Strecke';
    return this._boardKmDialog({ host, anker, ort: `Neuer Kommentar ${ort}`, fx: p.fx, fy: p.fy });
  },

  /** The map layer with this level's pins; its switch state is kept across redraws. */
  _boardKmEbene(getHost) {
    return boardLkKommentarEbene(this._boardKmListe(), {
      an: this._boardKmEbeneAn !== false,
      onKlick: (k, pos) => this._boardKmKarte(getHost(), [k], pos),
    });
  },

  /** Remember the layer switch of this map. */
  _boardKmEbeneMerken(karte) {
    const cb = karte?.querySelector?.('input[data-ebene="kommentare"]');
    if (cb) cb.addEventListener('change', () => (this._boardKmEbeneAn = cb.checked));
  },

  /** Under the map: the open comments as a list (also the way to them on a phone, where pins are small). */
  _boardKmListeEl() {
    const sichtbar = boardKmSichtbar(this._boardKmListe());
    if (!sichtbar.length) return null;
    const box = boardEl('div', 'pb-km-liste');
    const offen = sichtbar.filter((k) => k.status !== 'erledigt');
    const erledigt = sichtbar.filter((k) => k.status === 'erledigt');
    const kopf = boardEl('h3', 'pb-km-titel', `Kommentare (${offen.length} offen)`);
    box.append(kopf);
    for (const k of [...offen, ...erledigt]) box.append(this._boardKmEintrag(k, null));
    return box;
  },
});
