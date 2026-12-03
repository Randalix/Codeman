/**
 * @fileoverview Plan Board check points (downstream, Randalix fork; see board-ui.js): the points an
 * agent asked Joe to check with `codeman agent board abnahme --pruef`. Joe judges each one with
 * ✓ ok, ✕ nachbessern (with a sentence) or ? offen; "Abnehmen" works only once every point is ok.
 * One list for the approval dialog and for "Für dich" (vertrag-pruefpunkte §6).
 *
 * Each verdict goes to POST /api/board/:task/urteil with the board UI marker; the state shown is
 * the server's (reloaded after the click), never set ahead. Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, _boardToast, loadBoard), board-plan-ui.js (boardPost)
 * @loadorder after board-plan-ui.js
 */

const BOARD_PRUEF_WERTE = [
  { wert: 'ok', zeichen: '✓', label: 'ok' },
  { wert: 'nachbessern', zeichen: '✕', label: 'nachbessern' },
  { wert: 'offen', zeichen: '?', label: 'offen' },
];

/** Where the points stand: { n, ok, nachbessern, offen }. */
function boardPruefStand(punkte) {
  const list = punkte || [];
  const ok = list.filter((p) => p.urteil?.wert === 'ok').length;
  const nachbessern = list.filter((p) => p.urteil?.wert === 'nachbessern').length;
  return { n: list.length, ok, nachbessern, offen: list.length - ok - nachbessern };
}

/** "noch 2 Punkte offen" for the disabled approval, or '' when every point is ok. */
function boardPruefHinweis(punkte) {
  const st = boardPruefStand(punkte);
  const rest = st.n - st.ok;
  return rest ? `noch ${rest} ${rest === 1 ? 'Punkt' : 'Punkte'} nicht ok` : '';
}

/** The rework reason prefilled from the verdicts: "P2 nachbessern: <Satz>; P3 offen (<Punkt>)". */
function boardPruefGrund(punkte) {
  const teile = (punkte || [])
    .filter((p) => p.urteil?.wert !== 'ok')
    .map((p) =>
      p.urteil?.wert === 'nachbessern'
        ? `${p.id.toUpperCase()} nachbessern: ${p.urteil.text || p.text}`
        : `${p.id.toUpperCase()} offen (${p.text})`
    );
  return teile.join('; ');
}

/** Who gave the verdict, as the click stored it; red when it did not come from the board UI by the domain. */
function boardPruefHerkunft(u) {
  if (!u) return null;
  const api = u.quelle !== 'browser-ui';
  const el = boardEl(
    'span',
    `pb-pruef-wer${api || u.weg === 'lokal' ? ' pb-herkunft-rot' : ''}`,
    api ? 'über API, nicht Joe' : u.weg === 'lokal' ? 'Joe, lokal' : 'Joe'
  );
  el.title = 'Herkunft als Angabe gespeichert, kein Beweis';
  return el;
}

/**
 * The list: one row per point, its text, three buttons (aria-pressed shows the stored verdict) and,
 * at ✕, a field for one sentence (≤ 200, a counter instead of a silent limit: over it the sentence stays whole and sending is
 * blocked). `onUrteil(punkt, wert, text)` saves and resolves to true on success; without it (a decided or replaced request)
 * the list is read-only. `opt.app` + `opt.task`: the sentence is kept as a draft (memory and `localStorage`, per request and
 * point, Kleinpaket A K3) until the server saved it.
 */
function boardPruefEl(node, onUrteil, opt = {}) {
  const punkte = node?.pruefpunkte || [];
  const box = boardEl('div', 'pb-pruef');
  if (!punkte.length) return box;
  const st = boardPruefStand(punkte);
  const kopf = boardEl('div', 'pb-pruef-kopf');
  kopf.append(
    boardEl('span', 'pb-alabel', 'Worauf du achten sollst'),
    boardEl('span', 'pb-pruef-stand', `${st.ok} von ${st.n} ok`)
  );
  box.append(kopf);
  const ul = boardEl('ul', 'pb-pruef-liste');
  for (const p of punkte) {
    const li = boardEl('li', `pb-pruef-punkt${p.urteil ? ` ${p.urteil.wert}` : ' offen'}`);
    li.dataset.punkt = p.id;
    const zeile = boardEl('div', 'pb-pruef-zeile');
    zeile.append(boardEl('span', 'pb-pruef-id', p.id.toUpperCase()), boardEl('span', 'pb-pruef-text', p.text));
    li.append(zeile);
    const knoepfe = boardEl('div', 'pb-pruef-knoepfe');
    knoepfe.setAttribute('role', 'group');
    knoepfe.setAttribute('aria-label', `Urteil zu ${p.id.toUpperCase()}`);
    const aktuell = p.urteil?.wert || 'offen';
    const feld = boardEl('div', 'pb-pruef-feld');
    const ta = boardEl('textarea', 'pb-input');
    ta.rows = 2;
    ta.placeholder = 'Was fehlt? (ein Satz, freiwillig)';
    // A draft (typed, not saved yet) comes before the stored sentence; the key holds the request id (ids hold per request).
    const feldName = `pruef.${node.id}.${p.id}`;
    const entwurf = opt.app && opt.task ? opt.app._boardEntwurfText?.(opt.task, feldName) : '';
    ta.value = entwurf || (p.urteil?.wert === 'nachbessern' ? p.urteil.text || '' : '');
    const senden = boardEl('button', 'pb-btn danger', 'Zurück mit diesem Satz');
    senden.type = 'button';
    const zaehler =
      typeof boardZaehlerEl === 'function'
        ? boardZaehlerEl(ta, 200, (zu) => (senden.disabled = zu || !onUrteil))
        : null;
    feld.append(ta, ...(zaehler ? [zaehler] : []), senden);
    // A sentence typed but not saved keeps its field open.
    feld.hidden = aktuell !== 'nachbessern' && !entwurf;
    if (opt.app && opt.task)
      ta.addEventListener('input', () => opt.app._boardEntwurfSetzen?.(opt.task, feldName, ta.value));
    const speichern = async (wert, text, btn) => {
      if (!onUrteil) return;
      btn.disabled = true;
      const ok = await onUrteil(p.id, wert, text);
      if (!ok) btn.disabled = false;
      // Saved: the sentence's draft is no longer needed.
      else if (opt.app && opt.task) opt.app._boardEntwurfWeg?.(opt.task, feldName);
    };
    for (const w of BOARD_PRUEF_WERTE) {
      const b = boardEl('button', `pb-btn pb-pruef-btn ${w.wert}`);
      b.type = 'button';
      b.dataset.wert = w.wert;
      b.setAttribute('aria-pressed', String(p.urteil ? aktuell === w.wert : false));
      b.append(boardEl('span', 'pb-pruef-z', w.zeichen), boardEl('span', null, w.label));
      b.disabled = !onUrteil;
      b.onclick = () => {
        if (w.wert === 'nachbessern') {
          // The sentence first: the field opens, its button saves.
          feld.hidden = false;
          ta.focus();
          return;
        }
        speichern(w.wert, undefined, b);
      };
      knoepfe.append(b);
    }
    senden.disabled = !onUrteil || (zaehler?.classList.contains('zu-lang') ?? false);
    senden.onclick = () => speichern('nachbessern', ta.value.trim() || undefined, senden);
    li.append(knoepfe);
    if (onUrteil) li.append(feld);
    else if (p.urteil?.wert === 'nachbessern' && p.urteil.text) li.append(boardEl('p', 'pb-pruef-satz', p.urteil.text));
    const wer = boardPruefHerkunft(p.urteil);
    if (wer) li.append(wer);
    ul.append(li);
  }
  box.append(ul);
  return box;
}

Object.assign(CodemanApp.prototype, {
  /** Save one verdict on the open request, then reload (the state comes from the server). */
  async _boardUrteil(task, anfrage, punkt, wert, text) {
    const r = await boardPost(`/api/board/${encodeURIComponent(task)}/urteil`, {
      anfrage,
      punkt,
      wert,
      ...(text ? { text } : {}),
    });
    if (!r.ok) {
      this._boardToast(`Nicht gespeichert: ${r.error}`);
      return false;
    }
    if (wert === 'nachbessern')
      this._boardToast(
        r.data.posted?.ok || r.data.cc?.ok
          ? `${punkt.toUpperCase()} zurück: steht in der Mailbox des Zuständigen.`
          : `${punkt.toUpperCase()} nachbessern gespeichert. Kein Mailbox-Post: keine passende Codeman-Session.`
      );
    await this.loadBoard();
    return true;
  },

  /** The list for a request node: active only on the open request (and not `nurLesen`), else read-only. */
  _boardPruefFuer(d, n, opt = {}) {
    // `nurLesen`: the card shows the verdicts, no button (Joe judges only in "Für dich").
    const offen = !opt.nurLesen && n.state === 'wait' && !n.ersetzt && !n.zurueckgezogen && d.flow.waitNodeId === n.id;
    return boardPruefEl(
      n,
      offen ? (punkt, wert, text) => this._boardUrteil(d.card.task, n.id, punkt, wert, text) : null,
      offen ? { app: this, task: d.card.task } : {}
    );
  },
});
