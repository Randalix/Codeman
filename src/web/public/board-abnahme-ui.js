/**
 * @fileoverview The matrix "Abgenommener Stand" on an area's pane (downstream, Randalix fork; server: src/board/board-abnahme.ts,
 * routes/board-abnahme-routes.ts; fahrzeug-abnahme-plan.md and its Nachträge). Shown only for an area whose `uebersicht` is "abnahme" (a board.json script
 * sets it, with `abnahme.spalten`); the code names no area and no kind of thing.
 *
 * - On top three numbers: abgenommen / Kandidat / offen (a cell "gilt nicht" is not counted).
 * - A table: one row per top point (a click opens its page), one column per check point (the column head is the key part; the child
 *   point's name stands in the tooltip). A cell shows the picture (small, a click opens it big), the state as a pill ("abgenommen"
 *   green / "Kandidat" yellow / "offen" grey), the day (of Joe's approval, else of the newest picture) and, after an approval, "neuer
 *   Kandidat vom …" when a newer candidate came. No picture: "noch kein Bild", no placeholder. A click on the cell opens the check
 *   point's page. A top point without that check point: "gilt nicht" (grey; the tooltip names the key it would have).
 * - The approval button is the existing look: a candidate cell has "✓ abnehmen" (a second tap confirms, no `confirm()`), an approval
 *   Joe may still take back has "Rückgängig"; both call the look route of the CHILD point (`POST …/meilenstein/<key>/look`, `…/look/<id>/zurueck`)
 *   with the board UI marker; the server decides who may (only Joe in the browser) and until when. No new way to write.
 * - Notes below name what the matrix left out: top points without any check point, child points that are no column, columns cut at 12,
 *   an area whose page has no look stage.
 * - On a phone the table becomes one card per top point (stylesheet only), no horizontal scrolling.
 *
 * Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-media-ui.js (boardUrl, _boardOpenLightbox), board-look-ui.js (boardLookPost)
 * @loadorder after board-familie-ui.js
 */

const BOARD_ABN_NEU_MS = 2000;
const BOARD_ABN_STAND = { abgenommen: 'abgenommen', kandidat: 'Kandidat', offen: 'offen' };

/** "03.12.2026" from an ISO time (the day, local), '' when it is none. */
function boardAbnahmeTag(iso) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  return new Date(t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

Object.assign(CodemanApp.prototype, {
  /** Whether the area has the overview `uebersicht: "abnahme"` (the area list the board loaded): only then it has a matrix. */
  _boardAbnahmeBlock(key) {
    const area = (this._board?.karte?.bereiche || []).find((x) => x.key === key);
    return area?.uebersicht === 'abnahme';
  },

  /** The matrix data of an area: read once, again after 30 s or when asked (a failed read says so and offers "Neu laden"). */
  _boardAbnahmeDaten(projekt, bereich) {
    const b = this._board;
    const t =
      b.abnahme && b.abnahme.key === `${projekt}/${bereich}`
        ? b.abnahme
        : (b.abnahme = { key: `${projekt}/${bereich}` });
    const alt = t.geladenAm && Date.now() - t.geladenAm > 30_000;
    if (!t.laedt && (!t.geladenAm || alt) && !t.fehler) {
      t.laedt = true;
      Promise.resolve(
        this._apiJson?.(
          boardUrl(`/api/board/projekt/${encodeURIComponent(projekt)}/bereich/${encodeURIComponent(bereich)}/abnahme`)
        )
      )
        .then((d) => {
          t.laedt = false;
          if (d && Array.isArray(d.zeilen)) {
            t.data = d;
            t.fehler = false;
          } else t.fehler = true;
        })
        .catch(() => {
          t.laedt = false;
          t.fehler = true;
        })
        .finally(() => {
          t.geladenAm = t.neuNoetig ? 0 : Date.now();
          t.neuNoetig = false;
          if (b.baum?.sel === `bereich:${bereich}`) this._renderBoard?.();
        });
    }
    return t;
  },

  /** `board:updated` for the project: the next draw reads the matrix again (at most every 2 s). */
  _boardAbnahmeNeu(d) {
    const t = this._board?.abnahme;
    if (!t || !d || typeof d !== 'object') return;
    const projekt = t.key.split('/')[0];
    const betrifft =
      d.projekt === projekt || (typeof d.meilenstein === 'string' && d.meilenstein.startsWith(`${projekt}/`));
    if (!betrifft) return;
    const warten = Math.max(0, BOARD_ABN_NEU_MS - (Date.now() - (this._boardAbnahmeNeuAm || 0)));
    clearTimeout(this._boardAbnahmeNeuTimer);
    const los = () => {
      this._boardAbnahmeNeuAm = Date.now();
      const tt = this._board?.abnahme;
      if (!tt) return;
      if (tt.laedt) tt.neuNoetig = true;
      else tt.geladenAm = 0;
      tt.fehler = false;
      if (this._board.baum?.sel === `bereich:${tt.key.split('/')[1]}`) this._renderBoard?.();
    };
    if (warten) this._boardAbnahmeNeuTimer = setTimeout(los, warten);
    else los();
  },

  /** A cell: picture, state, day, the newer candidate, the buttons; "gilt nicht" for a missing check point. */
  _boardAbnahmeZelleEl(projekt, zeile, c, ok) {
    const td = boardEl('td', 'pb-abn-zelle');
    td.dataset.pruefpunkt = c.pruefpunkt;
    td.dataset.label = c.pruefpunkt;
    if (!c.gilt) {
      td.classList.add('gilt-nicht');
      const s = boardEl('span', 'pb-abn-gilt-nicht', 'gilt nicht');
      s.title = `kein Kindpunkt ${c.erwartet}`;
      td.append(s);
      return td;
    }
    td.classList.add(c.zeigt);
    td.dataset.key = c.key;
    td.title = c.name || c.key;
    const bildUrl = (id) =>
      boardUrl(
        `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(c.key)}/kopie/${encodeURIComponent(id)}`
      );
    // The entry the cell shows (Joe's approval or the candidate) may hold several pictures (S2b, up to 8): every one is shown, the first one first.
    const gezeigt = c.zeigt === 'abgenommen' ? c.abnahme : c.zeigt === 'kandidat' ? c.aktuell : null;
    const ids =
      gezeigt && Array.isArray(gezeigt.bilder) && gezeigt.bilder.length > 1
        ? gezeigt.bilder.map((x) => x.bild)
        : c.bild
          ? [c.bild]
          : [];
    if (ids.length) {
      const gross = ids.map((id) => ({
        kind: 'bild',
        src: bildUrl(id),
        name: `${zeile.auto.name} · ${c.pruefpunkt}`,
        title: '',
      }));
      ids.forEach((id, i) => {
        const knopf = boardEl('button', 'pb-abn-bild');
        knopf.type = 'button';
        knopf.title = 'Bild groß';
        const img = boardEl('img', 'pb-abn-img');
        img.alt = '';
        img.setAttribute('loading', 'lazy');
        img.src = bildUrl(id);
        knopf.append(img);
        knopf.onclick = () => this._boardOpenLightbox?.(ids.length > 1 ? gross : [gross[0]], ids.length > 1 ? i : 0);
        td.append(knopf);
      });
    } else td.append(boardEl('span', 'pb-abn-kein-bild', 'noch kein Bild'));
    const kopf = boardEl('div', 'pb-abn-kopf');
    kopf.append(boardEl('span', `pb-pill pb-abn-pille ${c.zeigt}`, BOARD_ABN_STAND[c.zeigt] ?? c.zeigt));
    const tag = boardAbnahmeTag(c.datum);
    if (tag) kopf.append(boardEl('span', 'pb-abn-datum', tag));
    td.append(kopf);
    // The state of every picture of what the cell shows (a field of its own; a picture without one says "Stand fehlt").
    const staende =
      gezeigt && typeof boardLookStaendeEl === 'function' ? boardLookStaendeEl(gezeigt, 'Stand der Bilder') : null;
    if (staende) td.append(staende);
    if (c.neuerKandidat)
      td.append(boardEl('span', 'pb-abn-neu', `neuer Kandidat vom ${boardAbnahmeTag(c.neuerKandidat.at)}`));
    // The existing look: a candidate is approved by Joe (second tap confirms), an approval is taken back while the server allows it.
    if (ok && c.zeigt === 'kandidat' && c.bild) td.append(this._boardAbnahmeKnopfEl(projekt, c));
    if (c.zeigt === 'abgenommen' && c.abnahme && c.rueckgaengigBis && Date.now() <= Date.parse(c.rueckgaengigBis)) {
      const r = boardEl('button', 'pb-btn pb-abn-rueck', 'Rückgängig');
      r.type = 'button';
      r.onclick = async () => {
        r.disabled = true;
        const res = await boardLookPost(
          boardUrl(
            `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(c.key)}/look/${encodeURIComponent(c.abnahme.id)}/zurueck`
          ),
          {}
        );
        if (!res.ok) {
          this._boardToast?.(`Nicht zurückgenommen: ${res.error}`);
          r.disabled = false;
        } else this._boardToast?.('Abnahme zurückgenommen.');
        this._boardAbnahmeNeuLaden();
      };
      td.append(r);
    }
    // A click on the cell (not on a button) opens the check point's page.
    td.onclick = (ev) => {
      if (ev.target?.closest?.('button')) return;
      this._boardPunktOeffnen?.(c.key);
    };
    return td;
  },

  /** "✓ abnehmen" of a candidate cell: the first tap asks, the second sends the candidate's picture through the look route. */
  _boardAbnahmeKnopfEl(projekt, c) {
    const box = boardEl('div', 'pb-abn-aktion');
    const an = boardEl('button', 'pb-btn primary pb-abn-abnehmen', '✓ abnehmen');
    an.type = 'button';
    const fehler = boardEl('p', 'pb-note pb-abn-fehler');
    fehler.hidden = true;
    an.onclick = async () => {
      if (!an.dataset.bestaetigen) {
        an.dataset.bestaetigen = '1';
        an.textContent = 'Wirklich abnehmen?';
        clearTimeout(an.__t);
        an.__t = setTimeout(() => {
          delete an.dataset.bestaetigen;
          an.textContent = '✓ abnehmen';
        }, 5000);
        return;
      }
      clearTimeout(an.__t);
      an.disabled = true;
      const r = await boardLookPost(
        boardUrl(`/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(c.key)}/look`),
        { stufe: 'abgenommen', bild: c.bild }
      );
      if (!r.ok) {
        fehler.textContent = `Nicht gespeichert: ${r.error}`;
        fehler.hidden = false;
        an.disabled = false;
        delete an.dataset.bestaetigen;
        an.textContent = r.status === 0 || r.status >= 500 ? 'Neu versuchen' : '✓ abnehmen';
        return;
      }
      this._boardToast?.('Abgenommen.');
      this._boardAbnahmeNeuLaden();
    };
    box.append(an, fehler);
    return box;
  },

  /** After a write: the next draw reads the matrix again. */
  _boardAbnahmeNeuLaden() {
    const t = this._board?.abnahme;
    if (!t) return;
    if (t.laedt) t.neuNoetig = true;
    else t.geladenAm = 0;
    t.fehler = false;
    this._renderBoard?.();
  },

  /** The matrix section on an area's pane, or null for an area without `uebersicht: "abnahme"`. */
  _boardAbnahmeEl(n) {
    if (n?.art !== 'bereich' || !n.id.startsWith('bereich:')) return null;
    const key = n.id.slice('bereich:'.length);
    if (!this._boardAbnahmeBlock(key)) return null;
    const projekt = this._board?.karte?.projekt ?? this._boardProjekt?.();
    if (!projekt) return null;
    const t = this._boardAbnahmeDaten(projekt, key);
    const sec = boardEl('section', 'pb-abn');
    sec.dataset.bereich = key;
    sec.append(boardEl('h3', 'pb-abn-titel', 'Abgenommener Stand'));
    if (!t.data) {
      if (t.fehler) {
        sec.append(boardEl('p', 'pb-note pb-abn-fehler-laden', 'Der abgenommene Stand ließ sich nicht laden.'));
        const neu = boardEl('button', 'pb-btn', 'Neu laden');
        neu.type = 'button';
        neu.onclick = () => {
          t.fehler = false;
          t.geladenAm = 0;
          this._renderBoard?.();
        };
        sec.append(neu);
      } else sec.append(boardEl('p', 'pb-note', 'Lädt …'));
      return sec;
    }
    const d = t.data;
    const zahlen = boardEl('div', 'pb-abn-zahlen');
    for (const [wert, text, cls] of [
      [d.zahlen.abgenommen, 'abgenommen', 'abgenommen'],
      [d.zahlen.kandidat, 'Kandidat', 'kandidat'],
      [d.zahlen.offen, 'offen', 'offen'],
    ]) {
      const z = boardEl('div', `pb-abn-zahl ${cls}`);
      z.append(boardEl('b', null, String(wert)), boardEl('span', null, text));
      zahlen.append(z);
    }
    sec.append(zahlen);
    if (!d.zeilen.length) sec.append(boardEl('p', 'pb-note pb-abn-leer', 'Noch keine Prüfpunkte angelegt.'));
    else {
      const tab = boardEl('table', 'pb-abn-tabelle');
      const kopf = boardEl('tr');
      kopf.append(boardEl('th', 'pb-abn-eck', ''));
      for (const s of d.spalten) kopf.append(boardEl('th', 'pb-abn-spalte', s.pruefpunkt));
      const th = boardEl('thead');
      th.append(kopf);
      const body = boardEl('tbody');
      for (const z of d.zeilen) {
        const tr = boardEl('tr', 'pb-abn-zeile');
        tr.dataset.auto = z.auto.key;
        const h = boardEl('th', 'pb-abn-auto');
        h.scope = 'row';
        const a = boardEl('button', 'pb-link pb-abn-auto-link', z.auto.name);
        a.type = 'button';
        a.onclick = () => this._boardPunktOeffnen?.(z.auto.key);
        h.append(a);
        tr.append(h);
        for (const c of z.zellen) tr.append(this._boardAbnahmeZelleEl(projekt, z, c, d.lookStufe));
        body.append(tr);
      }
      tab.append(th, body);
      // Wide on a desktop pane (many columns): the table scrolls inside its box, the page never does; a phone gets cards instead.
      const rolle = boardEl('div', 'pb-abn-scroll');
      rolle.append(tab);
      sec.append(rolle);
    }
    const hinweis = (text) => sec.append(boardEl('p', 'pb-note pb-abn-hinweis', text));
    const h = d.hinweise || {};
    if (h.ohnePruefpunkte?.length)
      hinweis(`ohne Prüfpunkte: ${h.ohnePruefpunkte.map((x) => x.name || x.key).join(', ')}`);
    if (h.fremdeKinder?.length)
      hinweis(`kein Prüfpunkt-Schlüssel (nicht als Spalte gezählt): ${h.fremdeKinder.map((x) => x.key).join(', ')}`);
    if (h.spaltenGekappt?.length)
      // 12 = MAX_ABNAHME_SPALTEN of src/board/board-abnahme.ts (the server cuts there and names what it left out).
      hinweis(`Nicht gezeigt (mehr als 12 Spalten): ${h.spaltenGekappt.join(', ')}`);
    if (d.zeilen.length && !d.lookStufe)
      hinweis('Die Seite dieses Bereichs hat keine Look-Stufe: hier lässt sich nichts abnehmen.');
    return sec;
  },
});
