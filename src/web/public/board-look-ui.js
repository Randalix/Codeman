/**
 * @fileoverview The look stage on the point page (G2a; downstream, Randalix fork; server: src/board/board-ms-look.ts,
 * routes/board-look-routes.ts; seitenbaukasten-g2a-auftrag.md and its Nachtrag).
 *
 * Only a page whose `kopf` block says `stand: "look"` shows anything of it, and only when the profile answer carries the
 * field `look` (the server sends it for a point that has a look; nothing is asked a second time). In the head: a pill
 * "Look: offen | Kandidat | abgenommen"; Joe's approval stays visible until he takes it back himself, so after a new
 * candidate or "offen" of the lead the pill reads "abgenommen (älter) · neuer Kandidat" / "· jetzt offen". The button
 * "✓ Look abnehmen …" appears only while the newest line is a candidate (Joe): not at "offen", not after an approval, and
 * not for an older approval with a newer "offen". It opens a small field: one picture of the point (required, the candidate preselected) and a free
 * sentence; "Rückgängig" in the pill while the server still allows it. At the pictures of the `bilder` block the
 * candidate's and the approved one carry a small mark ("Kandidat", "✓ abgenommen", "abgenommen (älter)"); a picture that
 * is no longer in the current set gets no mark and the pill names it from the stored line instead.
 * Everything from the server goes in through textContent, never as an HTML string.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-media-ui.js (boardUrl), board-seite-ui.js (boardSeiteHatLook, boardSeiteLookFuer, boardSeiteBilder,
 *   _boardSeiteListe, _boardSeiteBereichKey), board-levelkommentar-ui.js (_boardKmZu, _boardKmPlatz, _boardKopieSrc),
 *   board-steckbrief-ui.js (_boardSteckbriefLoad)
 * @loadorder after board-seite-level-ui.js
 */

const BOARD_LOOK_MAX = 300;
const BOARD_LOOK_STUFE = { offen: 'offen', kandidat: 'Kandidat', abgenommen: 'abgenommen' };

/** A POST of the board UI: like `boardPost`, but with the status, so a refusal (4xx) and a failure (5xx, no net) differ. */
async function boardLookPost(path, body) {
  let res = null;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Codeman-Board-Ui': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    res = null;
  }
  let json = null;
  try {
    json = res ? await res.json() : null;
  } catch {
    json = null;
  }
  if (res && res.ok && json?.success) return { ok: true, status: res.status, data: json.data };
  return { ok: false, status: res ? res.status : 0, error: json?.error || 'Server nicht erreichbar' };
}

Object.assign(CodemanApp.prototype, {
  /** The look of the shown point from its profile data, or null (no data yet, or the point has none). */
  _boardLookDaten(key) {
    const s = this._board?.steckbrief;
    if (!s || s.key !== key) return null;
    return s.data?.look ?? null;
  },

  _boardLookBasis() {
    const d = this._board?.steckbrief?.data;
    if (!d?.projekt || !d?.key) return null;
    return `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}`;
  },

  /** The pictures of the point's current set (what a candidate or an approval may name now). */
  _boardLookBilder(key) {
    const s = this._board?.steckbrief;
    return s && s.key === key && s.data ? boardSeiteBilder(s.data) : [];
  },

  /** The line of the head: the pill(s), "Rückgängig" and, only at a candidate, "✓ Look abnehmen …"; null on a page without a look. */
  _boardLookKopfEl(n, hit) {
    const key = n?.id?.startsWith('punkt:') ? n.id.slice(6) : '';
    if (!key) return null;
    const seite = this._boardSeiteListe?.(key, this._boardSeiteBereichKey?.(n, hit));
    if (!boardSeiteLookFuer(seite, n?.punktArt)) return null;
    const look = this._boardLookDaten(key);
    if (!look) return null;
    const box = boardEl('div', 'pb-look');
    box.dataset.stufe = look.stufe;
    box.setAttribute('aria-label', 'Look-Stand');
    const imSatz = new Set(this._boardLookBilder(key).map((x) => x.id));
    // A picture that is gone from the set: the name from the stored line, no error.
    const bildTeil = (e) => (e?.bild && !imSatz.has(e.bild) && e.bildName ? ` · Bild „${e.bildName}“` : '');
    const ab = look.abnahme;
    const akt = look.aktuell;
    if (ab && akt && akt.id !== ab.id) {
      box.append(
        boardEl('span', 'pb-pill pb-look-pille abgenommen alt', `Look: abgenommen (älter)${bildTeil(ab)}`),
        boardEl('span', 'pb-look-punkt', ' · '),
        boardEl(
          'span',
          `pb-pill pb-look-pille ${look.stufe}`,
          look.stufe === 'kandidat' ? `neuer Kandidat${bildTeil(akt)}` : 'jetzt offen'
        )
      );
    } else {
      box.append(
        boardEl(
          'span',
          `pb-pill pb-look-pille ${look.stufe}`,
          `Look: ${BOARD_LOOK_STUFE[look.stufe] ?? look.stufe}${bildTeil(akt)}`
        )
      );
    }
    if (ab && look.rueckgaengigBis && Date.now() <= Date.parse(look.rueckgaengigBis)) {
      const r = boardEl('button', 'pb-btn pb-look-rueck', 'Rückgängig');
      r.type = 'button';
      r.onclick = () => this._boardLookZurueck(ab.id);
      box.append(r);
    }
    if (look.stufe === 'kandidat') {
      const b = boardEl('button', 'pb-btn primary pb-look-abnehmen', '✓ Look abnehmen …');
      b.type = 'button';
      b.onclick = () => this._boardLookDialog(box, look, key);
      box.append(b);
    }
    return box;
  },

  /** The small field of the approval: one picture (required), a free sentence, "Abnehmen". */
  _boardLookDialog(host, look, key) {
    this._boardKmZu?.();
    for (const e of document.querySelectorAll('.pb-look-pop')) e.remove();
    const pop = boardEl('div', 'pb-km-pop pb-look-pop');
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Look abnehmen');
    pop.append(boardEl('p', 'pb-km-ort', 'Look abnehmen: welches Bild gilt?'));
    const bilder = this._boardLookBilder(key);
    const d = this._board?.steckbrief?.data;
    const vor = look.aktuell?.stufe === 'kandidat' ? look.aktuell.bild : null;
    const wahl = boardEl('div', 'pb-look-wahlliste');
    wahl.setAttribute('role', 'radiogroup');
    const name = `pbLookBild${Math.random().toString(36).slice(2, 8)}`;
    for (const x of bilder) {
      const lab = boardEl('label', 'pb-look-wahl');
      const r = boardEl('input');
      r.type = 'radio';
      r.name = name;
      r.value = x.id;
      r.checked = x.id === vor;
      lab.append(r);
      if (x.kind === 'bild' && d) {
        const img = boardEl('img', 'pb-look-vorschau');
        img.loading = 'lazy';
        img.alt = '';
        img.src = this._boardKopieSrc(d, x.id);
        lab.append(img);
      }
      lab.append(boardEl('span', null, x.id === vor ? `${x.name} (Kandidat)` : x.name));
      wahl.append(lab);
    }
    const hinweis = boardEl('p', 'pb-note pb-look-leer', 'Ohne Bild keine Abnahme.');
    hinweis.hidden = bilder.length > 0;
    const satz = boardEl('input', 'pb-km-text pb-look-satz');
    satz.type = 'text';
    satz.maxLength = BOARD_LOOK_MAX;
    satz.placeholder = 'Ein Satz dazu (frei)';
    satz.setAttribute('aria-label', 'Satz (frei)');
    const zeile = boardEl('div', 'pb-km-zeile');
    const senden = boardEl('button', 'pb-btn primary pb-look-senden', 'Abnehmen');
    senden.type = 'button';
    const ab = boardEl('button', 'pb-btn pb-km-ab', 'Abbrechen');
    ab.type = 'button';
    zeile.append(senden, ab);
    const fehler = boardEl('p', 'pb-note pb-km-fehler');
    fehler.hidden = true;
    pop.append(wahl, hinweis, satz, zeile, fehler);
    const gewaehlt = () => pop.querySelector('input[type=radio]:checked')?.value || '';
    const frei = () => {
      senden.disabled = !gewaehlt();
    };
    frei();
    pop.addEventListener('change', frei);
    pop.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        pop.remove();
      }
    });
    ab.onclick = () => pop.remove();
    senden.onclick = async () => {
      const basis = this._boardLookBasis();
      const bild = gewaehlt();
      if (!basis || !bild) return;
      senden.disabled = true;
      const text = satz.value.trim();
      const r = await boardLookPost(boardUrl(`${basis}/look`), {
        stufe: 'abgenommen',
        bild,
        ...(text ? { text } : {}),
      });
      if (!r.ok) {
        // A refusal (4xx) is a line in the field; a failure (5xx, no network) offers "Neu versuchen".
        fehler.textContent = `Nicht gespeichert: ${r.error}`;
        fehler.hidden = false;
        senden.disabled = false;
        if (r.status === 0 || r.status >= 500) senden.textContent = 'Neu versuchen';
        return;
      }
      pop.remove();
      this._boardToast?.('Look abgenommen.');
      this._boardSteckbriefLoad?.();
    };
    this._boardKmPlatz?.(pop, host, null, null);
    host.append(pop);
    (pop.querySelector('input[type=radio]:checked') ?? pop.querySelector('input[type=radio]') ?? senden).focus?.();
    return pop;
  },

  /** Joe takes his approval back; the server's reason is shown when it refuses. */
  async _boardLookZurueck(id) {
    const basis = this._boardLookBasis();
    if (!basis) return false;
    const r = await boardLookPost(boardUrl(`${basis}/look/${encodeURIComponent(id)}/zurueck`), {});
    if (!r.ok) {
      this._boardToast?.(`Nicht zurückgenommen: ${r.error}`);
      this._boardSteckbriefLoad?.();
      return false;
    }
    this._boardToast?.('Abnahme zurückgenommen.');
    this._boardSteckbriefLoad?.();
    return true;
  },

  /**
   * The marks at one picture of the `bilder` block: "Kandidat" for the candidate's, "✓ abgenommen" for the approved one
   * (the older approval: "abgenommen (älter)"). A picture without a mark, or a page without a look, gives null.
   */
  _boardLookBildMarke(bildId, seite, art) {
    if (!boardSeiteLookFuer(seite, art)) return null;
    const key = this._board?.steckbrief?.key;
    const look = key ? this._boardLookDaten(key) : null;
    if (!look) return null;
    const marken = [];
    const ab = look.abnahme;
    const akt = look.aktuell;
    if (ab && ab.bild === bildId) {
      const aktuell = akt && akt.id === ab.id;
      marken.push(['abgenommen', aktuell ? '✓ abgenommen' : 'abgenommen (älter)']);
    }
    if (akt && akt.stufe === 'kandidat' && akt.bild === bildId) marken.push(['kandidat', 'Kandidat']);
    if (!marken.length) return null;
    const box = boardEl('span', 'pb-look-marken');
    for (const [klasse, text] of marken) box.append(boardEl('span', `pb-pill pb-look-marke ${klasse}`, text));
    return box;
  },
});
