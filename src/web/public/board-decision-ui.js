/**
 * @fileoverview Plan Board decisions (downstream, Randalix fork; see board-ui.js): questions an
 * agent asks Joe with `codeman agent board entscheidung`. Each one is a box above the flowchart:
 * the question, one button per option (the recommended one marked), "Anderes …" for his own
 * words (≤ 500), and the agent's pictures. A click only MARKS an option (second click lifts it);
 * "Bestätigen" sends it, once. After that the buttons go and the answer shows, with "Ändern", which
 * replaces it by a new answer (the old one stays in the record, the asker is told). The send goes to
 * POST /api/board/entscheidung/:id/antwort with the board UI marker (and `aendert` for a change).
 * The marking (`_entWahl`) is shared with "Für dich" (board-fuerdich-ui.js) and survives a re-render.
 *
 * Same rules as board-ui.js: server text only through textContent, never innerHTML.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime), board-media-ui.js (boardUrl, _boardOpenLightbox)
 * @loadorder after board-media-ui.js
 */

/**
 * Context above a decision, so Joe knows what it is about: the heading (the agent's --titel, else
 * the card's title), the card's title under it when the heading is the agent's own, the background
 * (--worum), and the question asked before on the same card with Joe's answer. Text only.
 */
function boardEntKontext(card, list, e, opts = {}) {
  const box = boardEl('div', 'pb-ent-kontext');
  // Terms unfold in the agent's own words (title, background); the caller hands its text builder.
  const text = opts.bText || ((tag, cls, t) => boardEl(tag, cls, t));
  // "Für dich" already shows the card's title big above the decision: there only the agent's own heading.
  const kartentitel = opts.ohneKarte ? '' : card?.titelJoe?.text || card?.title || '';
  if (e.titel || kartentitel) box.append(text('h4', 'pb-ent-titel', e.titel || kartentitel));
  if (e.titel && kartentitel) box.append(boardEl('p', 'pb-ent-karte', `Karte: ${kartentitel}`));
  if (e.worum) box.append(text('p', 'pb-ent-worum', e.worum));
  const vorher = (list || []).filter((x) => x.id !== e.id && x.antwort && x.ts < e.ts).pop();
  if (vorher) {
    const o = vorher.optionen.find((x) => x.key === vorher.antwort.option);
    const v = boardEl('div', 'pb-ent-vorher');
    v.append(
      boardEl('p', null, `Vorher gefragt: ${vorher.frage}`),
      // Only a click in the browser is Joe's own; anything else came by a direct API call.
      boardEl(
        'p',
        null,
        `${vorher.antwort.quelle === 'browser-ui' ? 'Deine Antwort' : 'Antwort (direkter API-Aufruf)'}: ${o ? o.text : vorher.antwort.text}`
      )
    );
    box.append(v);
  }
  return box;
}

/** Whether two choices are the same: the same option, or the same own words. */
function boardEntWahlGleich(a, b) {
  if (!a || !b) return false;
  return a.option ? a.option === b.option : !b.option && a.text === b.text;
}

/** An answer as Joe reads it: the option's text, or "Anderes: <his words>". */
function boardEntAntwortText(e, a) {
  const o = a.option ? e.optionen.find((x) => x.key === a.option) : null;
  return o ? o.text : `Anderes: ${a.text}`;
}

/** The choice of an answer in the shape the mark uses ({ option } or { text }). */
function boardEntAlsWahl(a) {
  return a.option ? { option: a.option } : { text: a.text };
}

Object.assign(CodemanApp.prototype, {
  // ── The marking and the confirm button (shared with "Für dich") ──────────

  _boardEntWahl(id) {
    return (this._entWahl ||= {})[id] || null;
  },

  /** Mark `wahl` for decision `id`; the same choice again lifts the mark. Returns the mark now. */
  _boardEntWaehlen(id, wahl) {
    const w = (this._entWahl ||= {});
    if (!wahl || boardEntWahlGleich(w[id], wahl)) delete w[id];
    else w[id] = wahl;
    return w[id] || null;
  },

  /** Lift the mark and the "Ändern" mode of a decision (after a save, or "Abbrechen"). */
  _boardEntZuruecksetzen(id) {
    if (this._entWahl) delete this._entWahl[id];
    if (this._entAendern) delete this._entAendern[id];
  },

  /**
   * The "Bestätigen" row: the warning when an agent already acted on the answer being changed, and
   * the one button that sends. `root` holds the option buttons (data-ent-opt = option key, or "*" for
   * "Anderes"); `wrap.sync()` repaints their mark and the button after any change of the mark.
   * `onSend(payload)` returns a promise, false when nothing was saved. `bisher`: the choice that is
   * being changed (it can not be confirmed again).
   */
  _boardEntBestaetigenEl(e, { root, onSend, bisher = null }) {
    const wrap = boardEl('div', 'pb-ent-ok');
    if (bisher && e.gehandelt) {
      const g = e.gehandelt;
      wrap.append(
        boardEl(
          'p',
          'pb-note warn',
          `⚠ ${g.autor || 'Jemand'} hat schon danach gehandelt: ${g.station} · ${boardTime(g.ts, true)} (${g.text}). Deine Änderung geht auch an die Leitung und die GF.`
        )
      );
    }
    const btn = boardEl('button', 'pb-btn primary pb-ent-bestaetigen', 'Bestätigen');
    btn.type = 'button';
    wrap.append(btn);
    let busy = false;
    wrap.sync = () => {
      const w = this._boardEntWahl(e.id);
      for (const b of root.querySelectorAll('[data-ent-opt]')) {
        const an = !!w && (b.dataset.entOpt === '*' ? w.text !== undefined : w.option === b.dataset.entOpt);
        b.classList.toggle('selected', an);
        b.setAttribute('aria-pressed', String(an));
      }
      const o = w?.option ? e.optionen.find((x) => x.key === w.option) : null;
      const was = w ? (o ? o.text : 'Anderes') : '';
      btn.textContent = w ? `Bestätigen: ${was.length > 60 ? `${was.slice(0, 59)}…` : was}` : 'Bestätigen';
      btn.disabled = busy || !w || boardEntWahlGleich(w, bisher);
    };
    btn.onclick = async () => {
      const w = this._boardEntWahl(e.id);
      if (busy || !w || boardEntWahlGleich(w, bisher)) return;
      busy = true;
      wrap.sync();
      const payload = { ...w, ...(bisher && e.antwort ? { aendert: e.antwort.id } : {}) };
      let ok = false;
      try {
        ok = (await onSend(payload)) !== false;
      } finally {
        busy = false;
      }
      if (ok) this._boardEntZuruecksetzen(e.id);
      if (wrap.isConnected) wrap.sync();
    };
    return wrap;
  },

  _boardRenderDecisions() {
    const box = document.getElementById('pbEnts');
    if (!box) return;
    // "Anderes …" text survives a re-render (any board update redraws this box).
    const drafts = (this._entDrafts ||= {});
    for (const ta of box.querySelectorAll('textarea[data-ent]')) drafts[ta.dataset.ent] = ta.value;
    box.replaceChildren();
    const d = this._boardCurrent?.();
    const list = d?.entscheidungen || [];
    box.hidden = !list.length;
    if (!list.length) return;
    // Open ones first, newest answered after them.
    const open = list.filter((x) => !x.antwort && !x.zurueckgezogen);
    const done = list.filter((x) => x.antwort || x.zurueckgezogen).reverse();
    for (const e of [...open, ...done]) box.append(this._boardDecisionEl(d, e));
  },

  _boardDecisionEl(d, e) {
    const el = boardEl('div', `pb-ent${e.antwort || e.zurueckgezogen ? ' done' : ' wait'}`);
    const top = boardEl('div', 'pb-st');
    top.append(boardEl('span', null, 'Entscheidung'));
    if (e.ts) top.append(boardEl('span', 'pb-mono', boardTime(e.ts, false)));
    if (e.autor?.name) top.append(boardEl('span', null, e.autor.name));
    const bText = (tag, cls, t, o) => (this._boardBText ? this._boardBText(tag, cls, t, o) : boardEl(tag, cls, t));
    el.append(top, boardEntKontext(d.card, d.entscheidungen, e, { bText }), bText('p', 'pb-frage', e.frage));
    const pics = e.teile?.length ? [] : (e.refs || []).filter((r) => r.art === 'datei' && r.kopie?.id);
    if (e.teile?.length)
      el.append(
        boardTeileEl(d.card.task, e.teile, e.refs, (list, k) => this._boardOpenLightbox?.(list, k), undefined, {
          fehlt: true,
        })
      );
    if (pics.length) {
      const media = pics.map((r) => ({
        kind: r.kopie.mime.startsWith('video/') ? 'video' : 'bild',
        name: r.pfad.split('/').pop() || r.pfad,
        src: boardUrl(`/api/board/${encodeURIComponent(d.card.task)}/kopie/${encodeURIComponent(r.kopie.id)}`),
      }));
      const g = boardEl('div', 'pb-abig');
      media.forEach((m, k) => {
        const v = boardEl(m.kind === 'video' ? 'video' : 'img', 'pb-abig-m');
        if (m.kind === 'video') {
          v.controls = true;
          v.muted = true;
          v.playsInline = true;
          v.preload = 'metadata';
        } else {
          v.alt = m.name;
          v.setAttribute('loading', 'lazy');
          v.onclick = () => this._boardOpenLightbox?.(media, k);
        }
        v.src = m.src;
        g.append(v);
      });
      el.append(g);
      const bs = typeof boardBilderStandEl === 'function' ? boardBilderStandEl(e.refs, { fehlt: true }) : null;
      if (bs) el.append(bs);
    }
    const ob = typeof boardOptionBilderEl === 'function' ? boardOptionBilderEl(d.card.task, e) : null;
    if (ob) el.append(ob);
    if (e.uebersteuert?.length) {
      const f = boardEl('span', 'pb-pill warn', '⚑ Prüfer übersteuert');
      f.title = `Beanstandet: ${e.uebersteuert.join(', ')}`;
      el.append(f);
    }
    // A path of background texts that leads to this question (board-wege-ui.js).
    const weg = this._boardWegKnopfFrage?.(e.id);
    if (weg) el.append(weg);
    if (e.antwort) {
      const aendern = !!this._entAendern?.[e.id] && !e.zurueckgezogen;
      const a = boardEl(
        'p',
        'pb-ent-a',
        `Deine Antwort: ${boardEntAntwortText(e, e.antwort)} · ${boardTime(e.antwort.ts, true)}`
      );
      el.append(a);
      const vor = e.antwort.frueher?.[e.antwort.frueher.length - 1];
      if (vor)
        el.append(
          boardEl('p', 'pb-note', `(geändert, vorher: ${boardEntAntwortText(e, vor)} · ${boardTime(vor.ts, true)})`)
        );
      if (!aendern) {
        if (e.zurueckgezogen) return el;
        const chg = boardEl('button', 'pb-btn pb-ent-aendern', 'Ändern');
        chg.type = 'button';
        chg.onclick = () => {
          (this._entAendern ||= {})[e.id] = true;
          this._boardRenderDecisions();
        };
        el.append(chg);
        return el;
      }
      this._boardEntAuswahlEl(el, e, bText, boardEntAlsWahl(e.antwort));
      return el;
    }
    // Withdrawn by its owner or coordinator (BK 30.11.): shown, nothing left to click.
    if (e.zurueckgezogen) {
      el.append(
        boardEl('span', 'pb-pill', 'zurückgezogen'),
        boardEl(
          'p',
          'pb-ent-a',
          `Zurückgezogen von ${e.zurueckgezogen.von ?? 'einer Session'}: ${e.zurueckgezogen.grund}. Hier ist nichts mehr zu tun.`
        )
      );
      return el;
    }
    this._boardEntAuswahlEl(el, e, bText, null);
    return el;
  },

  /**
   * The options, "Anderes …", the warning and "Bestätigen" of one decision (the open one, or an
   * answered one in "Ändern" mode: `bisher` is its answer). Clicks mark only; nothing is sent
   * before "Bestätigen".
   */
  _boardEntAuswahlEl(el, e, bText, bisher) {
    const acts = boardEl('div', 'pb-actions');
    const markiere = (wahl) => {
      this._boardEntWaehlen(e.id, wahl);
      ok.sync();
    };
    for (const o of e.optionen) {
      const b = boardEl('button', `pb-btn${o.key === e.empfehlung ? ' primary' : ''}`);
      b.append(bText('span', null, o.text, { inButton: true, anker: () => acts }));
      if (bisher?.option === o.key) b.append(boardEl('small', 'pb-ent-bisher', ' (bisher)'));
      b.type = 'button';
      b.dataset.entOpt = o.key;
      if (o.key === e.empfehlung) b.title = 'Empfehlung des Agenten';
      b.onclick = () => markiere({ option: o.key });
      acts.append(b);
    }
    const other = boardEl('button', 'pb-btn', 'Anderes …');
    other.type = 'button';
    other.dataset.entOpt = '*';
    acts.append(other);
    el.append(acts);
    if (e.empfehlung) {
      const o = e.optionen.find((x) => x.key === e.empfehlung);
      if (o) el.append(boardEl('p', 'pb-note', `Empfehlung des Agenten: ${o.text}`));
    }
    let ta = null;
    const openOther = (focus) => {
      if (ta) {
        // Open already: a click on "Anderes" lifts / sets the mark like any option.
        const v = ta.value.trim();
        if (v) markiere({ text: v });
        else ta.focus();
        return;
      }
      ta = boardEl('textarea', 'pb-textarea');
      ta.dataset.ent = e.id;
      ta.value = this._entDrafts?.[e.id] ?? '';
      ta.maxLength = 500;
      ta.placeholder = bisher?.text ? 'Deine neue Antwort in eigenen Worten' : 'Deine Antwort in eigenen Worten';
      // Text in the field IS the choice; an empty field gives it up.
      ta.oninput = () => {
        (this._entDrafts ||= {})[e.id] = ta.value;
        const v = ta.value.trim();
        const cur = this._boardEntWahl(e.id);
        if (v) (this._entWahl ||= {})[e.id] = { text: v };
        else if (cur?.text !== undefined) delete this._entWahl[e.id];
        ok.sync();
      };
      acts.after(ta);
      if (focus) ta.focus();
    };
    other.onclick = () => openOther(true);
    // Enter on a focused option button confirms a marked choice (instead of the button's own toggle).
    for (const b of acts.querySelectorAll('[data-ent-opt]')) {
      b.onkeydown = (ev) => {
        if (ev.key !== 'Enter' || !this._boardEntWahl(e.id)) return;
        const btn = el.querySelector('.pb-ent-bestaetigen');
        if (!btn || btn.disabled) return;
        ev.preventDefault();
        btn.click();
      };
    }
    const ok = this._boardEntBestaetigenEl(e, {
      root: el,
      bisher,
      onSend: async (payload) => this._boardAnswerDecision(e.id, payload, this._boardCurrent?.()?.card?.task),
    });
    const cur = this._boardEntWahl(e.id);
    if ((this._entDrafts && e.id in this._entDrafts) || cur?.text !== undefined) openOther(false);
    const zeile = boardEl('div', 'pb-actions');
    zeile.append(ok);
    if (bisher) {
      const cancel = boardEl('button', 'pb-btn', 'Abbrechen');
      cancel.type = 'button';
      cancel.onclick = () => {
        this._boardEntZuruecksetzen(e.id);
        if (this._entDrafts) delete this._entDrafts[e.id];
        this._boardRenderDecisions();
      };
      zeile.append(cancel);
    }
    el.append(zeile);
    ok.sync();
    el.append(boardEl('p', 'pb-note', 'Geht als Angabe an den Agenten, kein Beweis, nie dein Wort für Freigaben.'));
  },

  /**
   * Send the confirmed choice. `payload`: { option } or { text }, plus `aendert` (the id of the answer
   * it replaces) for a change. `task`: the card, for "← Vorige Frage" in "Für dich".
   */
  async _boardAnswerDecision(id, payload, task) {
    let res = null;
    let body = null;
    try {
      res = await fetch(boardUrl(`/api/board/entscheidung/${encodeURIComponent(id)}/antwort`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Codeman-Board-Ui': '1' },
        body: JSON.stringify(payload),
      });
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res || !res.ok || !body?.success) {
      this._boardToast?.(`Nicht gespeichert: ${body?.error || 'Server nicht erreichbar'}`);
      this._renderBoard?.();
      return false;
    }
    const geaendert = !!payload?.aendert;
    this._boardToast?.(
      geaendert
        ? body.data.posted?.ok
          ? 'Änderung gespeichert und an den Agenten geschickt.'
          : 'Änderung gespeichert.'
        : body.data.posted?.ok
          ? 'Antwort gespeichert und an den Agenten geschickt.'
          : 'Antwort gespeichert.'
    );
    // "← Vorige Frage" in "Für dich": the answered questions of this tab, newest last (at most 20).
    const b = this._board;
    const t = task || b?.task;
    if (b && t) {
      const z = (b.fuerZurueck ||= []);
      if (!z.length || z[z.length - 1].id !== id) z.push({ task: t, id });
      if (z.length > 20) z.splice(0, z.length - 20);
    }
    await this.loadBoard?.();
    if (this._entDrafts) delete this._entDrafts[id];
    return true;
  },
});
