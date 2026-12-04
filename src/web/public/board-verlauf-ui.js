/**
 * @fileoverview The "Verlauf" in "Für dich" (downstream, Randalix fork; fuerdich-verlauf-plan.md): every decision, approval and verdict
 * of the past in one list, newest first. Reading only: `GET /api/board/verlauf` (board-fuerdich-verlauf.ts reads the card protocols; nothing
 * is stored for it). No buttons to answer or to change: changing an answer stays where it is today.
 *
 * - A button "Verlauf" in the side list of "Für dich" (beside "Heute") opens the view in the main area (the same plumbing as "Heute":
 *   `fuerAnsicht`, a back button).
 * - Head: a search field (300 ms after the last key), the department (the chosen project's, or with all projects the union of every project's; "alle"), the kinds (Entscheidung,
 *   Abnahme, Nachbessern; several may be on), the count "N Einträge". "Mehr laden" at the end pages on by the server's cursor.
 * - A row is a small, calm version of the decision card: date, kind, the card (with "Zur Karte"; a deleted card says "Karte gelöscht" and has
 *   no link), the question, ALL options as a list with Joe's choice marked and the recommendation named, his own words ("Anderes"), the
 *   pictures with the large view that exists, "früher: … abgelöst durch …", a withdrawal after the answer ("zurückgezogen"), and for approvals
 *   the result with his reason and the verdicts on the check points. An answer that came over the API says so and is NOT marked as his choice.
 *
 * Everything the server sent goes in through textContent, never as markup.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTeileEl, boardUrl), board-laeuft-ui.js (_boardLaeuftZurueckKnopf), board-fuerdich-ui.js (_boardFuerShowInProject)
 * @loadorder after board-heute-ui.js
 */

const BOARD_VL_ARTEN = { entscheidung: 'Entscheidung', abnahme: 'Abnahme', nachbessern: 'Nachbessern' };
const BOARD_VL_WERT = { ok: 'in Ordnung', nachbessern: 'nachbessern', offen: 'offen' };
const BOARD_VL_SUCHE_MS = 300;
const BOARD_VL_N = 50;

/** `04.12.2026 09:30` in the viewer's time; empty for anything that is no time. */
function boardVlDatum(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

Object.assign(CodemanApp.prototype, {
  /** The project the list is limited to, or null while all projects are shown ("Für dich" with `fuerAlle`). */
  _boardVerlaufProjekt() {
    return this._board?.fuerAlle === false ? (this._boardProjekt?.() ?? null) : null;
  },

  /**
   * The departments to choose from: the chosen project's; with all projects shown the union of every project's, sorted, one entry for a name
   * two projects share (its hits come from both). The server judges the same way (a department any project has is valid).
   */
  _boardVerlaufAbteilungen(v) {
    const projekte = this._board?.list?.projekte ?? [];
    return v.projekt
      ? (projekte.find((p) => p.key === v.projekt)?.abteilungen ?? [])
      : [...new Set(projekte.flatMap((p) => p.abteilungen ?? []))].sort((a, b) => a.localeCompare(b, 'de'));
  },

  /** The request for one page (`vor` = the cursor of the page before). */
  _boardVerlaufUrl(v, vor) {
    const q = new URLSearchParams();
    if (v.projekt) q.set('projekt', v.projekt);
    if (v.abt) q.set('abt', v.abt);
    if (v.art.length) q.set('art', v.art.join(','));
    if (v.q.trim()) q.set('q', v.q.trim());
    if (vor) q.set('vor', vor);
    q.set('n', String(BOARD_VL_N));
    return boardUrl(`/api/board/verlauf?${q}`);
  },

  /**
   * Reads the first page (or, with `mehr`, the next one and appends it). An answer for a filter that has changed meanwhile is dropped;
   * a failure keeps what is there and says so.
   */
  async _boardVerlaufLade(mehr = false) {
    const b = this._board;
    const v = b?.verlauf;
    if (!v) return;
    // A chosen department the scope no longer has (another project, a changed list) is dropped, not sent: the filter starts afresh.
    if (v.abt && !this._boardVerlaufAbteilungen(v).includes(v.abt)) v.abt = '';
    const stand = ++v.lauf;
    v.laedt = true;
    v.fehler = false;
    let d = null;
    try {
      d = await this._apiJson(this._boardVerlaufUrl(v, mehr ? v.weiter : null));
    } catch {
      d = null;
    }
    if (this._board !== b || b.verlauf !== v || v.lauf !== stand) return;
    v.laedt = false;
    if (!d || !Array.isArray(d.zeilen)) v.fehler = true;
    else {
      v.zeilen = mehr ? [...v.zeilen, ...d.zeilen] : d.zeilen;
      v.weiter = typeof d.weiter === 'string' ? d.weiter : null;
      v.gesamt = Number.isFinite(d.gesamt) ? d.gesamt : v.zeilen.length;
      v.geladen = true;
    }
    if (b.view === 'fuer' && b.fuerAnsicht?.art === 'verlauf') this._boardVerlaufZeichne();
  },

  /**
   * Draws "Für dich" again and gives the search field back its focus and caret: the answer of a search lands while Joe is still typing, and
   * the view is built anew (the queue's own focus rule does not reach a view).
   */
  _boardVerlaufZeichne() {
    const alt = document.activeElement;
    const hatte = alt?.id === 'pbVlSuche' ? { von: alt.selectionStart, bis: alt.selectionEnd } : null;
    this._boardRenderFuer();
    if (!hatte) return;
    const neu = document.getElementById('pbVlSuche');
    if (!neu) return;
    neu.focus();
    try {
      neu.setSelectionRange(hatte.von, hatte.bis);
    } catch {
      /* a field type without a caret */
    }
  },

  /** After a board change: the first page again, while the view is open and nobody paged on (what is read stays where it is). */
  _boardVerlaufNeu() {
    const b = this._board;
    if (b?.fuerAnsicht?.art !== 'verlauf' || !b.verlauf || b.verlauf.zeilen.length > BOARD_VL_N) return;
    void this._boardVerlaufLade(false);
  },

  /** The button in the side list. */
  _boardVerlaufKnopfEl() {
    const btn = boardEl('button', 'pb-fuer-lk-kopf pb-fuer-verlauf', 'Verlauf');
    btn.type = 'button';
    btn.title = 'Alle vergangenen Entscheidungen, Abnahmen und Urteile';
    btn.onclick = () => this._boardVerlaufOeffne();
    return btn;
  },

  _boardVerlaufOeffne() {
    const b = this._board;
    const projekt = this._boardVerlaufProjekt();
    // The filter stays while the view is left and opened again, as long as the project is the same.
    if (!b.verlauf || b.verlauf.projekt !== projekt)
      b.verlauf = {
        projekt,
        abt: '',
        art: [],
        q: '',
        zeilen: [],
        weiter: null,
        gesamt: 0,
        geladen: false,
        laedt: false,
        fehler: false,
        lauf: 0,
      };
    b.fuerAnsicht = { art: 'verlauf' };
    b.fuerOpen = null;
    void this._boardVerlaufLade(false);
    this._boardRenderFuer();
  },

  /** A filter changed: the first page again. */
  _boardVerlaufFilter(feld, wert, sofort = true) {
    const v = this._board?.verlauf;
    if (!v) return;
    v[feld] = wert;
    clearTimeout(v.suche);
    const los = () => this._boardVerlaufLade(false);
    if (sofort) {
      void los();
      this._boardVerlaufZeichne();
    } else v.suche = setTimeout(los, BOARD_VL_SUCHE_MS);
  },

  /** The view in the main area. */
  _boardVerlaufEl() {
    const v = this._board.verlauf;
    const el = boardEl('article', 'pb-fuer-card pb-lf pb-vl');
    const kopf = boardEl('div', 'pb-lf-kopfzeile');
    kopf.append(this._boardLaeuftZurueckKnopf(), boardEl('h2', null, 'Verlauf'));
    kopf.append(
      boardEl(
        'span',
        'pb-note pb-vl-zaehler',
        v.geladen ? `${v.gesamt} ${v.gesamt === 1 ? 'Eintrag' : 'Einträge'}` : ''
      )
    );
    el.append(kopf);

    const filter = boardEl('div', 'pb-vl-filter');
    const such = boardEl('input', 'pb-vl-suche');
    such.id = 'pbVlSuche';
    such.type = 'search';
    such.placeholder = 'Suchen …';
    such.maxLength = 100;
    such.value = v.q;
    such.setAttribute('aria-label', 'Im Verlauf suchen');
    such.oninput = () => this._boardVerlaufFilter('q', such.value, false);
    filter.append(such);
    const abts = this._boardVerlaufAbteilungen(v);
    if (abts.length) {
      const sel = boardEl('select', 'pb-vl-abt');
      sel.setAttribute('aria-label', 'Abteilung');
      const alle = boardEl('option', null, 'alle Abteilungen');
      alle.value = '';
      sel.append(alle);
      for (const a of abts) {
        const o = boardEl('option', null, a);
        o.value = a;
        sel.append(o);
      }
      sel.value = v.abt;
      sel.onchange = () => this._boardVerlaufFilter('abt', sel.value);
      filter.append(sel);
    }
    const arten = boardEl('div', 'pb-lf-schalter pb-vl-arten');
    arten.setAttribute('role', 'group');
    arten.setAttribute('aria-label', 'Art');
    for (const [art, text] of Object.entries(BOARD_VL_ARTEN)) {
      const an = v.art.includes(art);
      const btn = boardEl('button', `pb-chip${an ? ' on' : ''}`, text);
      btn.type = 'button';
      btn.dataset.art = art;
      btn.setAttribute('aria-pressed', String(an));
      btn.onclick = () => this._boardVerlaufFilter('art', an ? v.art.filter((x) => x !== art) : [...v.art, art]);
      arten.append(btn);
    }
    filter.append(arten);
    el.append(filter);

    if (v.fehler) {
      const f = boardEl('p', 'pb-note pb-lf-fehler pb-vl-fehler', 'Konnte nicht geladen werden. ');
      const nochmal = boardEl('button', 'pb-btn', 'Nochmal');
      nochmal.type = 'button';
      nochmal.onclick = () => this._boardVerlaufLade(v.zeilen.length > 0 && !!v.weiter && v.geladen);
      f.append(nochmal);
      el.append(f);
    }
    if (!v.zeilen.length) {
      if (v.laedt || !v.geladen) {
        if (!v.fehler) el.append(boardEl('p', 'pb-note', 'Lädt …'));
      } else
        el.append(
          boardEl(
            'p',
            'pb-note pb-vl-leer',
            v.q.trim() || v.art.length || v.abt ? 'Nichts gefunden.' : 'Noch nichts entschieden.'
          )
        );
      return el;
    }
    const liste = boardEl('div', 'pb-vl-liste');
    for (const z of v.zeilen) liste.append(this._boardVerlaufZeileEl(z, !v.projekt));
    el.append(liste);
    if (v.weiter) {
      const mehr = boardEl('button', 'pb-btn pb-vl-mehr', v.laedt ? 'Lädt …' : 'Mehr laden');
      mehr.type = 'button';
      mehr.disabled = v.laedt;
      mehr.onclick = () => this._boardVerlaufLade(true);
      el.append(mehr);
    }
    return el;
  },

  /** One row; `mitProjekt`: the project's name goes in (all projects are shown). */
  _boardVerlaufZeileEl(z, mitProjekt) {
    const el = boardEl('article', `pb-vl-zeile ${z.art}`);
    el.dataset.id = z.id;
    el.dataset.task = z.task;
    const kopf = boardEl('div', 'pb-vl-kopf');
    kopf.append(
      boardEl('span', 'pb-note pb-vl-datum', boardVlDatum(z.ts)),
      boardEl('span', `pb-pill pb-vl-art ${z.art}`, BOARD_VL_ARTEN[z.art] ?? z.art)
    );
    if (mitProjekt && z.projekt) kopf.append(boardEl('span', 'pb-pill pb-vl-projekt', z.projekt));
    if (z.ueberApi) kopf.append(boardEl('span', 'pb-pill pb-vl-api', 'über API'));
    kopf.append(boardEl('b', 'pb-vl-karte', z.kartenTitel));
    if (z.geloescht) kopf.append(boardEl('span', 'pb-pill pb-vl-geloescht', 'Karte gelöscht'));
    else {
      const zur = boardEl('button', 'pb-fuer-lk-kopf pb-vl-zur', 'Zur Karte');
      zur.type = 'button';
      zur.onclick = () => this._boardFuerShowInProject(z.task);
      kopf.append(zur);
    }
    el.append(kopf);
    if (z.titel) el.append(boardEl('h3', 'pb-vl-titel', z.titel));
    if (z.worum) el.append(boardEl('p', 'pb-note pb-vl-worum', z.worum));
    el.append(boardEl('p', 'pb-vl-frage', z.frage));
    if (z.zurueckgezogen) {
      el.append(
        boardEl(
          'p',
          'pb-note pb-vl-zurueck',
          `zurückgezogen am ${boardVlDatum(z.zurueckgezogen.ts)}${z.zurueckgezogen.grund ? `: ${z.zurueckgezogen.grund}` : ''}`
        )
      );
    }
    const bild = this._boardVerlaufBilderEl(z);
    if (bild) el.append(bild);

    if (z.art === 'entscheidung') this._boardVerlaufOptionenEl(el, z);
    else {
      if (z.aenderung) el.append(boardEl('p', 'pb-note pb-vl-aenderung', z.aenderung));
      if (z.urteile) {
        el.append(boardEl('h4', 'pb-vl-unter', 'Prüfpunkte'));
        const ul = boardEl('ul', 'pb-vl-pruef');
        for (const p of z.pruefpunkte ?? []) {
          const li = boardEl('li', `pb-vl-urteil ${p.wert}`);
          li.append(
            boardEl('b', null, `${p.id}${p.text ? ` · ${p.text}` : ''}`),
            document.createTextNode(` — ${BOARD_VL_WERT[p.wert] ?? p.wert}`)
          );
          if (p.urteilText) li.append(boardEl('span', 'pb-note pb-vl-urteiltext', ` · ${p.urteilText}`));
          ul.append(li);
        }
        el.append(ul);
      } else {
        el.append(
          boardEl('p', 'pb-vl-ergebnis', z.art === 'abnahme' ? 'Ergebnis: abgenommen' : 'Ergebnis: nachbessern')
        );
        if (z.grund) el.append(boardEl('p', 'pb-vl-grund', z.grund));
      }
    }
    return el;
  },

  /** The options as a list: Joe's choice marked (never when it came over the API), the recommendation named, his own words, earlier answers. */
  _boardVerlaufOptionenEl(el, z) {
    const w = z.wahl;
    const ul = boardEl('ul', 'pb-vl-optionen');
    for (const o of z.optionen ?? []) {
      const gewaehlt = !!w && w.option === o.key;
      const li = boardEl('li', `pb-vl-option${gewaehlt && !w.ueberApi ? ' gewaehlt' : ''}`);
      li.dataset.key = o.key;
      li.append(boardEl('span', 'pb-vl-option-text', o.text));
      if (z.empfehlung === o.key) li.append(' ', boardEl('span', 'pb-pill pb-vl-empfohlen', 'empfohlen'));
      // Nachtrag 6: the pictures of this option, by the numbers of the row's pictures.
      if (o.bilder && o.bilder.length) {
        const kopien = (z.bilder?.refs ?? []).filter((r) => r.art === 'datei' && r.kopie?.id);
        const n = o.bilder.map((id) => kopien.findIndex((r) => r.kopie.id === id) + 1).filter((x) => x > 0);
        if (n.length) li.append(' ', boardEl('span', 'pb-vl-option-bilder', `Bild ${n.join(', ')}`));
      }
      if (gewaehlt) {
        li.append(' ', boardEl('span', 'pb-pill pb-vl-wahl', w.ueberApi ? 'gewählt (über API)' : 'Joes Wahl'));
        if (!w.ueberApi) li.setAttribute('aria-current', 'true');
      }
      ul.append(li);
    }
    el.append(ul);
    if (z.ohneOption && z.ohneOption.length) {
      const kopien = (z.bilder?.refs ?? []).filter((r) => r.art === 'datei' && r.kopie?.id);
      const n = z.ohneOption.map((id) => kopien.findIndex((r) => r.kopie.id === id) + 1).filter((x) => x > 0);
      if (n.length) el.append(boardEl('p', 'pb-note pb-vl-ohne-option', `ohne Option: Bild ${n.join(', ')}`));
    }
    if (w && !w.option) {
      const an = boardEl('p', `pb-vl-anderes${w.ueberApi ? '' : ' gewaehlt'}`);
      an.append(
        boardEl('b', null, w.ueberApi ? 'Anderes (über API): ' : 'Joes Antwort: '),
        document.createTextNode(w.text)
      );
      el.append(an);
    }
    for (const f of z.frueher ?? []) {
      const was = (x) => x.text;
      el.append(
        boardEl(
          'p',
          'pb-note pb-vl-frueher',
          `früher: ${was(f)} (${boardVlDatum(f.ts)}${f.ueberApi ? ', über API' : ''}), abgelöst durch ${was(f.abgeloestDurch)} am ${boardVlDatum(f.abgeloestDurch.ts)}`
        )
      );
    }
  },

  /** The pictures of a row: the parts with the existing large view; else the copies as small pictures. Null without any. */
  _boardVerlaufBilderEl(z) {
    const b = z.bilder ?? { refs: [] };
    const refs = Array.isArray(b.refs) ? b.refs : [];
    if (Array.isArray(b.teile) && b.teile.length) {
      const box = boardEl('div', 'pb-vl-bilder');
      box.append(
        boardTeileEl(z.task, b.teile, refs, (list, k) => this._boardOpenLightbox?.(list, k), undefined, {
          fehlt: z.art === 'entscheidung' || !z.stand,
        })
      );
      return box;
    }
    const list = refs
      .filter((r) => r.art === 'datei' && r.kopie?.id)
      .map((r) => ({
        kind: r.kopie.mime.startsWith('video/') ? 'video' : 'bild',
        name: r.pfad.split('/').pop() || r.pfad,
        src: boardUrl(`/api/board/${encodeURIComponent(z.task)}/kopie/${encodeURIComponent(r.kopie.id)}`),
      }));
    if (!list.length) return null;
    const box = boardEl('div', 'pb-vl-bilder');
    list.forEach((m, k) => {
      if (m.kind === 'video') {
        const v = boardEl('video', 'pb-vl-bild');
        v.controls = true;
        v.muted = true;
        v.playsInline = true;
        v.preload = 'metadata';
        v.src = m.src;
        box.append(v);
        return;
      }
      const img = boardEl('img', 'pb-vl-bild');
      img.alt = m.name;
      img.setAttribute('loading', 'lazy');
      img.src = m.src;
      img.onclick = () => this._boardOpenLightbox?.(list, k);
      box.append(img);
    });
    const bs =
      typeof boardBilderStandEl === 'function'
        ? boardBilderStandEl(refs, { fehlt: z.art === 'entscheidung' || !z.stand })
        : null;
    if (bs) box.append(bs);
    return box;
  },
});
