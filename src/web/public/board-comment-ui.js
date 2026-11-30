/**
 * @fileoverview Plan Board annotations (downstream, Randalix fork; see board-ui.js).
 *
 * Under the flow: every comment of the card as a thread (author, node, status, answers), a
 * composer for a new one (about the selected node or the whole card), and per comment
 * "Antworten" and "Erledigt". The server routes each comment to the card's owner (or a plan's
 * assignee) as one short mailbox line; the reply says who gets it, or why nobody does yet.
 *
 * Same rules as board-ui.js: server text only through textContent; writes carry the
 * `X-Codeman-Board-Ui: 1` marker (an origin claim, not proof). A comment is never Joe's word
 * for merge, deploy or deletion. Typed text survives the SSE re-render.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime, BOARD_ST_LABEL), board-plan-ui.js (boardPost)
 * @loadorder after board-plan-ui.js
 */

const BOARD_K_STATUS = { offen: 'offen', gesehen: 'gesehen', erledigt: 'erledigt' };

Object.assign(CodemanApp.prototype, {
  _boardRenderComments() {
    const box = document.getElementById('pbComments');
    if (!box) return;
    const b = this._board;
    // Keep what Joe is typing across a re-render (SSE reloads, node clicks).
    // Drafts belong to their card and comment: switching cards or threads never carries text over.
    const typing = box.querySelector('#pbKText');
    if (typing) b.kDrafts = { ...(b.kDrafts || {}), [typing.dataset.task]: typing.value };
    const replying = box.querySelector('.pb-k-reply textarea');
    if (replying) b.kReplyDrafts = { ...(b.kReplyDrafts || {}), [replying.dataset.kid]: replying.value };
    const hadFocus = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : null;
    box.replaceChildren();
    const d = this._boardCurrent();
    if (!d) return;
    const list = d.kommentare || [];
    // Imported Taskwarrior notes are history: shown, but never counted as open.
    const offen = list.filter((k) => k.status !== 'erledigt' && !k.notiz).length;
    const h = boardEl('div', 'pb-panel-h', `Anmerkungen${list.length ? ` · ${offen} offen` : ''}`);
    box.append(h);

    const node = d.flow.nodes.find((n) => n.id === b.nid && !n.empty) || null;
    const nodeName = (id) => {
      const n = d.flow.nodes.find((x) => x.id === id);
      return n ? `${BOARD_ST_LABEL[n.station]}: ${n.title}` : 'Knoten';
    };

    for (const k of list) {
      const item = boardEl('article', `pb-k ${k.status}`);
      const top = boardEl('div', 'pb-k-h');
      top.append(
        boardEl('span', 'pb-k-who', k.autor ? k.autor.name : 'Joe'),
        boardEl('span', 'pb-mono', boardTime(k.ts, true)),
        k.notiz
          ? boardEl('span', 'pb-pill k-erledigt', 'Notiz aus Taskwarrior')
          : boardEl('span', `pb-pill k-${k.status}`, BOARD_K_STATUS[k.status] || k.status)
      );
      if (k.ref) top.append(boardEl('span', 'pb-k-ref', nodeName(k.ref)));
      item.append(top, boardEl('p', 'pb-text', k.text));
      const pics = this._boardBildRefs?.(
        d.card.task,
        (k.kopien || []).map((kopie) => ({ art: 'datei', kopie }))
      );
      if (pics) item.append(pics);
      const meta = [];
      const unassigned = d.card.plan && !d.card.plan.angenommen && !d.card.plan.an;
      if (k.zugestellt) meta.push(`an ${k.zugestellt.an.name}${k.zugestellt.erneut ? ' (erneut)' : ''}`);
      else if (unassigned && k.status !== 'erledigt' && !k.notiz) meta.push('keine Post: noch niemandem zugewiesen');
      if (k.notiz) meta.push('beim Import übernommen, keine offene Anmerkung');
      else if (k.autor) meta.push('Agenten-Anmerkung');
      else if (k.quelle) meta.push(k.quelle === 'browser-ui' ? 'Board im Browser' : 'API-Aufruf');
      if (k.erledigt) meta.push(`erledigt von ${k.erledigt.von}`);
      if (meta.length) item.append(boardEl('p', 'pb-k-meta', meta.join(' · ')));
      for (const a of k.antworten) {
        const r = boardEl('div', 'pb-k-ans');
        r.append(
          boardEl('span', 'pb-k-who', a.autor ? a.autor.name : 'Joe'),
          boardEl('span', 'pb-mono', boardTime(a.ts, false)),
          boardEl('p', 'pb-text', a.text)
        );
        item.append(r);
      }
      if (k.status !== 'erledigt' && !k.notiz) {
        const acts = boardEl('div', 'pb-actions');
        const ans = boardEl('button', 'pb-btn', 'Antworten');
        ans.type = 'button';
        ans.onclick = () => {
          b.kReply = b.kReply === k.id ? null : k.id;
          this._boardRenderComments();
          setTimeout(() => document.getElementById('pbKReply')?.focus(), 0);
        };
        const done = boardEl('button', 'pb-btn', 'Erledigt');
        done.type = 'button';
        done.onclick = async () => {
          done.disabled = true;
          const r = await boardPost(`/api/board/kommentar/${encodeURIComponent(k.id)}/erledigt`, {});
          if (!r.ok) this._boardToast(`Nicht gespeichert: ${r.error}`);
          await this.loadBoard();
        };
        acts.append(ans, done);
        item.append(acts);
        if (b.kReply === k.id) {
          const f = boardEl('form', 'pb-k-reply');
          const t = boardEl('textarea', 'pb-input');
          t.id = 'pbKReply';
          t.dataset.kid = k.id;
          t.rows = 2;
          t.maxLength = 2000;
          t.placeholder = 'Antwort';
          t.value = (b.kReplyDrafts || {})[k.id] || '';
          const send = boardEl('button', 'pb-btn primary', 'Antwort senden');
          send.type = 'submit';
          f.append(t, send);
          f.onsubmit = async (ev) => {
            ev.preventDefault();
            if (!t.value.trim()) return;
            send.disabled = true;
            const r = await boardPost(`/api/board/kommentar/${encodeURIComponent(k.id)}/antwort`, { text: t.value });
            if (!r.ok) {
              send.disabled = false;
              this._boardToast(`Nicht gespeichert: ${r.error}`);
              return;
            }
            b.kReply = null;
            // A re-render during the await may have replaced the field: clear the live one.
            t.value = '';
            const liveR = document.querySelector('#pbComments .pb-k-reply textarea');
            if (liveR && liveR.dataset.kid === k.id) liveR.value = '';
            if (b.kReplyDrafts) delete b.kReplyDrafts[k.id];
            await this.loadBoard();
          };
          item.append(f);
        }
      }
      box.append(item);
    }
    if (!list.length) box.append(boardEl('p', 'pb-note', 'Noch keine Anmerkungen an dieser Karte.'));

    // Composer: about the selected node, or the whole card.
    const form = boardEl('form', 'pb-k-new');
    const lab = boardEl('label', 'pb-field');
    lab.htmlFor = 'pbKText';
    lab.append(boardEl('span', null, 'Neue Anmerkung'));
    const t = boardEl('textarea', 'pb-input');
    t.id = 'pbKText';
    t.dataset.task = d.card.task;
    t.rows = 3;
    t.maxLength = 2000;
    t.placeholder = 'Landet beim Zuständigen dieser Karte, als eine kurze Zeile in seiner Mailbox.';
    t.value = (b.kDrafts || {})[d.card.task] || '';
    const about = boardEl('select', 'pb-input');
    about.id = 'pbKRef';
    const whole = boardEl('option', null, 'ganze Karte');
    whole.value = '';
    about.append(whole);
    if (node) {
      const o = boardEl('option', null, `zu ${nodeName(node.id)}`);
      o.value = node.id;
      about.append(o);
      about.value = b.kRefWhole ? '' : node.id;
    }
    about.onchange = () => {
      b.kRefWhole = about.value === '';
    };
    const send = boardEl('button', 'pb-btn primary', 'Anmerkung senden');
    send.type = 'submit';
    const row = boardEl('div', 'pb-actions');
    row.append(about, send);
    form.append(lab, t);
    const bildKey = `${d.card.task}:kommentar`;
    if (typeof boardBildBox === 'function') form.append(this._boardBildPicker(bildKey, t));
    form.append(row);
    form.append(
      boardEl('p', 'pb-note', 'Eine Anmerkung ist ein Hinweis, nie eine Freigabe für Merge, Deploy oder Löschen.')
    );
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      if (!t.value.trim()) return;
      send.disabled = true;
      const up = (await this._boardBildSenden?.(d.card.task, bildKey)) ?? { ok: true, ids: [] };
      if (!up.ok) {
        send.disabled = false;
        return;
      }
      const r = await boardPost(`/api/board/${encodeURIComponent(d.card.task)}/kommentar`, {
        text: t.value,
        ...(about.value ? { ref: about.value } : {}),
        ...(up.ids.length ? { bilder: up.ids } : {}),
      });
      if (!r.ok) {
        send.disabled = false;
        this._boardToast(`Nicht gespeichert: ${r.error}`);
        return;
      }
      this._boardBildFertig?.(bildKey);
      // Clear the field itself too: the reload's re-render reads drafts back from it.
      t.value = '';
      const live = document.getElementById('pbKText');
      if (live && live.dataset.task === d.card.task) live.value = '';
      if (b.kDrafts) delete b.kDrafts[d.card.task];
      send.disabled = false;
      this._boardToast(
        r.data.an
          ? `Anmerkung gespeichert, geht an ${r.data.an}${r.data.hinweis ? ` (${r.data.hinweis})` : ''}.`
          : `Anmerkung gespeichert, keine Post: ${r.data.hinweis}.`
      );
      await this.loadBoard();
    };
    box.append(form);
    if (hadFocus) document.getElementById(hadFocus)?.focus();
  },
});
