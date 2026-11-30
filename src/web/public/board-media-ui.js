/**
 * @fileoverview Plan Board pictures in the flowchart (downstream, Randalix fork; see board-ui.js).
 *
 * A node with a picture shows a real preview, 16:9 and as wide as the node: plan attachments
 * through the board's own attachment route, station files (`--datei`) through the author
 * session's workspace-confined file-raw route. A video shows its first frame (the browser reads
 * it with preload="metadata", no server work) and its length. More than one: the first big, a
 * "+N" badge. A click opens a lightbox with arrows through every picture of the card. Pictures
 * load lazily; a node without one stays compact. A toggle in the header makes them small.
 *
 * Same rules as board-ui.js: server text only through textContent, never innerHTML.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardFileKind, BOARD_ST_LABEL), board-plan-ui.js (_boardModalEl)
 * @loadorder after board-comment-ui.js
 */

const BOARD_MEDIA_SMALL_KEY = 'codeman-board-media-small';

function boardUrl(path) {
  return typeof CodemanBase !== 'undefined' && CodemanBase?.url ? CodemanBase.url(path) : path;
}

function boardDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

Object.assign(CodemanApp.prototype, {
  /**
   * The pictures and videos of one node, in their order: [{ kind: 'bild'|'video', src, name }].
   * A station file counts only while its author session is known (file-raw is scoped to it).
   */
  _boardNodeMedia(n, task) {
    const out = [];
    for (const a of n.anhaenge || []) {
      const kind = a.mime?.startsWith('image/') ? 'bild' : a.mime?.startsWith('video/') ? 'video' : null;
      if (!kind) continue;
      out.push({
        kind,
        name: a.name || 'Anhang',
        src: boardUrl(`/api/board/${encodeURIComponent(task)}/anhang/${encodeURIComponent(a.id)}`),
      });
    }
    const sid = n.autor?.session && this.sessions?.has?.(n.autor.session) ? n.autor.session : null;
    for (const f of n.refs || []) {
      if (f.art !== 'datei') continue;
      // Joe's pictures have a board copy and no path: only the copy branch below can show them.
      if (typeof f.pfad !== 'string' && !f.kopie?.id) continue;
      // The board's own copy first: the file as it was at entry time, served without the session.
      if (f.kopie?.id && typeof f.kopie.mime === 'string') {
        const kind = f.kopie.mime.startsWith('image/') ? 'bild' : f.kopie.mime.startsWith('video/') ? 'video' : null;
        if (kind) {
          out.push({
            kind,
            name: typeof f.pfad === 'string' ? f.pfad.split('/').pop() || f.pfad : 'Bild von Joe',
            src: boardUrl(`/api/board/${encodeURIComponent(task)}/kopie/${encodeURIComponent(f.kopie.id)}`),
          });
          continue;
        }
      }
      if (sid && typeof f.pfad === 'string') {
        const kind = boardFileKind(f.pfad);
        if (kind !== 'bild' && kind !== 'video') continue;
        // Outside the session workspace (or `~/…`): file-raw cannot serve it, it stays a file chip.
        if (this._isExternalPreviewPath?.(f.pfad, sid)) continue;
        out.push({
          kind,
          name: f.pfad.split('/').pop() || f.pfad,
          src: boardUrl(`/api/sessions/${encodeURIComponent(sid)}/file-raw?path=${encodeURIComponent(f.pfad)}`),
        });
      }
    }
    return out;
  },

  /** Detail pane: open the lightbox at this node's copy of `ref` (all pictures of the card). */
  _boardOpenKopie(n, ref) {
    const d = this._boardCurrent?.();
    if (!d) return;
    // Search all pictures of the card for the lightbox arrows.
    const all = this._boardCardMedia(d.flow.nodes, d.card.task);
    const at = all.findIndex((m) => m.nid === n.id && m.src.endsWith(`/kopie/${encodeURIComponent(ref.kopie.id)}`));
    this._boardOpenLightbox(all, Math.max(0, at));
  },

  /** Every picture of the card in flow order, each with its node, for the lightbox arrows. */
  _boardCardMedia(nodes, task) {
    return nodes.flatMap((n) =>
      n.empty
        ? []
        : this._boardNodeMedia(n, task).map((m, k) => ({ ...m, nid: n.id, k, station: n.station, title: n.title }))
    );
  },

  _boardMediaSmall() {
    try {
      return localStorage.getItem(BOARD_MEDIA_SMALL_KEY) === '1';
    } catch {
      return false;
    }
  },

  /** Header toggle "Bilder groß/klein" (remembered in this browser). */
  _boardMediaToggle() {
    const t = boardEl('button', 'pb-chip pb-media-toggle');
    t.type = 'button';
    const paint = () => {
      const small = this._boardMediaSmall();
      t.textContent = small ? 'Bilder: klein' : 'Bilder: groß';
      t.setAttribute('aria-pressed', small ? 'true' : 'false');
      t.title = small ? 'Bilder im Flowchart groß zeigen' : 'Bilder im Flowchart klein zeigen';
    };
    t.onclick = () => {
      try {
        localStorage.setItem(BOARD_MEDIA_SMALL_KEY, this._boardMediaSmall() ? '0' : '1');
      } catch {
        /* blocked storage: stays as it is */
      }
      paint();
      if (this._board?.open) this._renderBoardFlow();
    };
    paint();
    return t;
  },

  /**
   * Append the node's preview to its button. Returns true when it showed one (the caller then
   * leaves out the plain file chips for pictures). `all` is the card's list for the lightbox.
   */
  _boardAppendNodeMedia(btn, n, task, all) {
    const media = this._boardNodeMedia(n, task);
    if (!media.length) return false;
    const first = media[0];
    const small = this._boardMediaSmall();
    const box = boardEl('span', `pb-media ${first.kind}${small ? ' small' : ''}`);
    box.title = media.length > 1 ? `Groß ansehen (${media.length} Bilder)` : 'Groß ansehen';
    if (first.kind === 'bild') {
      const img = boardEl('img');
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      img.alt = first.name;
      img.src = first.src;
      img.onerror = () => box.replaceChildren(boardEl('span', 'pb-thumb big bild'));
      box.append(img);
    } else {
      const v = boardEl('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'metadata';
      // #t: the first frame instead of black, read from the file's start (no server thumbnail).
      v.src = `${first.src}#t=0.1`;
      v.setAttribute('aria-label', first.name);
      const len = boardEl('span', 'pb-media-len');
      v.onloadedmetadata = () => {
        len.textContent = boardDuration(v.duration);
      };
      v.onerror = () => box.replaceChildren(boardEl('span', 'pb-thumb big video'));
      box.append(v, boardEl('span', 'pb-media-play'), len);
    }
    if (media.length > 1) box.append(boardEl('span', 'pb-media-more', `+${media.length - 1}`));
    box.onclick = (ev) => {
      // Inside the node's button: open the lightbox instead of only selecting the node.
      ev.stopPropagation();
      ev.preventDefault();
      this._boardOpenLightbox(
        all,
        Math.max(
          0,
          all.findIndex((m) => m.nid === n.id && m.k === 0)
        )
      );
    };
    // Keyboard: the preview is its own control inside the node (Enter or Space opens the lightbox).
    box.tabIndex = 0;
    box.setAttribute('role', 'button');
    box.setAttribute('aria-label', box.title);
    box.onkeydown = (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      box.onclick(ev);
    };
    btn.classList.add('has-media');
    btn.append(box);
    return true;
  },

  /** Big view of the card's pictures: arrows (buttons and ←/→), Escape or the backdrop closes. */
  _boardOpenLightbox(list, start) {
    if (!list.length) return;
    const body = this._boardModal?.('Bilder', true);
    if (!body) return;
    const back = this._boardModalEl;
    back.classList.add('pb-lightbox-back');
    body.classList.add('pb-lightbox');
    let i = start;
    const stage = boardEl('div', 'pb-lightbox-stage');
    const cap = boardEl('p', 'pb-lightbox-cap');
    const prev = boardEl('button', 'pb-chip pb-lightbox-nav', '‹');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Vorheriges Bild');
    const next = boardEl('button', 'pb-chip pb-lightbox-nav', '›');
    next.type = 'button';
    next.setAttribute('aria-label', 'Nächstes Bild');
    const show = () => {
      const m = list[i];
      let el;
      if (m.kind === 'bild') {
        el = boardEl('img');
        el.alt = m.name;
        el.decoding = 'async';
      } else {
        el = boardEl('video');
        el.controls = true;
        el.playsInline = true;
        el.preload = 'metadata';
      }
      el.src = m.src;
      stage.replaceChildren(el);
      cap.textContent = `${i + 1} / ${list.length} · ${BOARD_ST_LABEL[m.station] ?? m.station}: ${m.title} · ${m.name}`;
      prev.disabled = i === 0;
      next.disabled = i === list.length - 1;
    };
    const go = (d) => {
      const j = i + d;
      if (j < 0 || j >= list.length) return;
      i = j;
      show();
    };
    prev.onclick = () => go(-1);
    next.onclick = () => go(1);
    back.addEventListener('keydown', (ev) => {
      // Inside the video's own controls the arrows seek; elsewhere they page.
      if (ev.target?.tagName === 'VIDEO') return;
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        ev.stopPropagation();
        go(ev.key === 'ArrowLeft' ? -1 : 1);
      }
    });
    const row = boardEl('div', 'pb-lightbox-row');
    row.append(prev, stage, next);
    body.append(row, cap);
    show();
    back.tabIndex = -1;
    back.focus();
  },
});
