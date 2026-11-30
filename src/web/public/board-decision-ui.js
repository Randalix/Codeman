/**
 * @fileoverview Plan Board decisions (downstream, Randalix fork; see board-ui.js): questions an
 * agent asks Joe with `codeman agent board entscheidung`. Each one is a box above the flowchart:
 * the question, one button per option (the recommended one marked), "Anderes …" for his own
 * words (≤ 500), and the agent's pictures. After his click the buttons go and the answer shows.
 * The click goes to POST /api/board/entscheidung/:id/antwort with the board UI marker.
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

Object.assign(CodemanApp.prototype, {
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
      el.append(boardTeileEl(d.card.task, e.teile, e.refs, (list, k) => this._boardOpenLightbox?.(list, k)));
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
    }
    if (e.uebersteuert?.length) {
      const f = boardEl('span', 'pb-pill warn', '⚑ Prüfer übersteuert');
      f.title = `Beanstandet: ${e.uebersteuert.join(', ')}`;
      el.append(f);
    }
    // A path of background texts that leads to this question (board-wege-ui.js).
    const weg = this._boardWegKnopfFrage?.(e.id);
    if (weg) el.append(weg);
    if (e.antwort) {
      const o = e.optionen.find((x) => x.key === e.antwort.option);
      el.append(
        boardEl(
          'p',
          'pb-ent-a',
          `Deine Antwort: ${o ? o.text : `Anderes: ${e.antwort.text}`} · ${boardTime(e.antwort.ts, true)}`
        )
      );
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
    const acts = boardEl('div', 'pb-actions');
    for (const o of e.optionen) {
      const b = boardEl('button', `pb-btn${o.key === e.empfehlung ? ' primary' : ''}`);
      b.append(bText('span', null, o.text, { inButton: true, anker: () => acts }));
      b.type = 'button';
      if (o.key === e.empfehlung) b.title = 'Empfehlung des Agenten';
      b.onclick = () => {
        b.disabled = true;
        this._boardAnswerDecision(e.id, { option: o.key });
      };
      acts.append(b);
    }
    const other = boardEl('button', 'pb-btn', 'Anderes …');
    other.type = 'button';
    acts.append(other);
    el.append(acts);
    if (e.empfehlung) {
      const o = e.optionen.find((x) => x.key === e.empfehlung);
      if (o) el.append(boardEl('p', 'pb-note', `Empfehlung des Agenten: ${o.text}`));
    }
    const openOther = (focus) => {
      other.disabled = true;
      const ta = boardEl('textarea', 'pb-textarea');
      ta.dataset.ent = e.id;
      ta.value = this._entDrafts?.[e.id] ?? '';
      ta.maxLength = 500;
      ta.placeholder = 'Deine Antwort in eigenen Worten';
      const send = boardEl('button', 'pb-btn', 'Antwort senden');
      send.type = 'button';
      send.onclick = () => {
        const v = ta.value.trim();
        if (!v) {
          ta.focus();
          return;
        }
        send.disabled = true;
        this._boardAnswerDecision(e.id, { text: v });
      };
      el.append(ta, send);
      if (focus) ta.focus();
    };
    other.onclick = () => openOther(true);
    if (this._entDrafts && e.id in this._entDrafts) openOther(false);
    el.append(boardEl('p', 'pb-note', 'Geht als Angabe an den Agenten, kein Beweis, nie dein Wort für Freigaben.'));
    return el;
  },

  async _boardAnswerDecision(id, payload) {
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
    this._boardToast?.(
      body.data.posted?.ok ? 'Antwort gespeichert und an den Agenten geschickt.' : 'Antwort gespeichert.'
    );
    await this.loadBoard?.();
    if (this._entDrafts) delete this._entDrafts[id];
    return true;
  },
});
