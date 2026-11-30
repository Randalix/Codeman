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

/**
 * Zoom and pan of one element inside a stage (shared by the lightbox and the level map, board-levelkarte-ui.js).
 * Double click zooms in and out, two fingers pinch, one finger or the mouse pans while zoomed; with `wheel` the
 * mouse wheel zooms. The element never leaves the stage (offset within ±(s−1)·size/2). Options:
 *   stage       the clipping box that gets the events (class "zoom" while zoomed)
 *   getEl()     the element that is transformed (null: nothing to zoom)
 *   zoombar(el) whether `el` may be zoomed at all (default: always), e.g. a picture but not a video
 *   ignoriere(ev) true: leave this pointerdown alone (a video's own controls)
 *   onWisch(dx) a clear horizontal swipe while NOT zoomed (the lightbox pages with it)
 *   max         largest scale (default 4); wheel: the wheel zooms; fruehCapture: false captures the pointer only
 *               once a drag starts, so a click on something inside the stage still reaches it
 * Returns { zoomTo(s, cx, cy), reset(), paint(), scale(), warZiehen() } (cx, cy relative to the stage's centre).
 */
function boardZoomSteuerung(o) {
  const stage = o.stage;
  const max = o.max ?? 4;
  const frueh = o.fruehCapture !== false;
  const zoombar = (el) => !!el && (o.zoombar ? o.zoombar(el) : true);
  let z = { s: 1, x: 0, y: 0 };
  const pts = new Map();
  let g = null;
  let gezogen = false;
  const paint = () => {
    const el = o.getEl();
    if (!zoombar(el)) return;
    // Review K3: the picture never leaves the stage (offset within ±(s−1)·size/2; unknown size: no limit).
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (w > 0) z.x = Math.max(-((z.s - 1) * w) / 2, Math.min(((z.s - 1) * w) / 2, z.x));
    if (h > 0) z.y = Math.max(-((z.s - 1) * h) / 2, Math.min(((z.s - 1) * h) / 2, z.y));
    el.style.transform = z.s === 1 ? '' : `translate(${z.x}px, ${z.y}px) scale(${z.s})`;
    stage.classList.toggle('zoom', z.s > 1);
  };
  // Zoom to `s`, keeping the point (cx, cy) (relative to the stage's centre) where it is.
  const zoomTo = (s, cx, cy) => {
    const ns = Math.min(max, Math.max(1, s));
    z = ns === 1 ? { s: 1, x: 0, y: 0 } : { s: ns, x: cx - ((cx - z.x) * ns) / z.s, y: cy - ((cy - z.y) * ns) / z.s };
    paint();
  };
  // Review K1: a pointer left over from the last picture never turns the next finger into a pinch.
  const reset = () => {
    z = { s: 1, x: 0, y: 0 };
    pts.clear();
    g = null;
    gezogen = false;
  };
  const rel = (x, y) => {
    const r = stage.getBoundingClientRect();
    return [x - (r.left + r.width / 2), y - (r.top + r.height / 2)];
  };
  stage.addEventListener('dblclick', (ev) => {
    if (!zoombar(o.getEl())) return;
    ev.preventDefault();
    if (z.s > 1) zoomTo(1, 0, 0);
    else zoomTo(2.5, ...rel(ev.clientX, ev.clientY));
  });
  if (o.wheel) {
    stage.addEventListener(
      'wheel',
      (ev) => {
        if (!zoombar(o.getEl())) return;
        ev.preventDefault();
        zoomTo(z.s * (ev.deltaY < 0 ? 1.25 : 0.8), ...rel(ev.clientX, ev.clientY));
      },
      { passive: false }
    );
  }
  // Pointers: one finger swipes (unzoomed) or pans (zoomed), two fingers pinch.
  const two = () => [...pts.values()];
  const fang = (ev) => {
    try {
      stage.setPointerCapture?.(ev.pointerId);
    } catch {
      /* not capturable (synthetic event) */
    }
  };
  stage.addEventListener('pointerdown', (ev) => {
    if (o.ignoriere?.(ev) || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (frueh) fang(ev);
    if (pts.size === 1) gezogen = false;
    if (pts.size === 2 && zoombar(o.getEl())) {
      const [a, b] = two();
      g = { art: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: z.s };
      gezogen = true;
      if (!frueh) fang(ev);
    } else if (pts.size === 1) g = { art: z.s > 1 ? 'pan' : 'wisch', x: ev.clientX, y: ev.clientY, zx: z.x, zy: z.y };
  });
  stage.addEventListener('pointermove', (ev) => {
    if (!pts.has(ev.pointerId) || !g) return;
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (g.art === 'pinch' && pts.size === 2) {
      const [a, b] = two();
      zoomTo((g.s * Math.hypot(a.x - b.x, a.y - b.y)) / g.d, ...rel((a.x + b.x) / 2, (a.y + b.y) / 2));
    } else if (g.art === 'pan') {
      if (!gezogen && Math.hypot(ev.clientX - g.x, ev.clientY - g.y) >= 5) {
        gezogen = true;
        if (!frueh) fang(ev);
      }
      z.x = g.zx + ev.clientX - g.x;
      z.y = g.zy + ev.clientY - g.y;
      paint();
    } else if (g.art === 'wisch' && Math.hypot(ev.clientX - g.x, ev.clientY - g.y) >= 5) gezogen = true;
  });
  const up = (ev) => {
    if (!pts.has(ev.pointerId)) return;
    pts.delete(ev.pointerId);
    if (g?.art === 'wisch' && !pts.size && ev.type === 'pointerup' && o.onWisch) {
      const dx = ev.clientX - g.x;
      const dy = ev.clientY - g.y;
      // A clear horizontal swipe pages; a tap or a vertical move does nothing.
      if (Math.abs(dx) >= 50 && Math.abs(dx) > 1.5 * Math.abs(dy)) o.onWisch(dx);
    }
    if (!pts.size || g?.art === 'pinch') g = null;
  };
  stage.addEventListener('pointerup', up);
  stage.addEventListener('pointercancel', up);
  stage.addEventListener('lostpointercapture', up);
  return { zoomTo, reset, paint, scale: () => z.s, warZiehen: () => gezogen };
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

  /**
   * Big view (Joe 30.11. "bilder navigierbar"): one picture or video at a time over the whole list, arrows
   * (buttons and ←/→), swipe on touch, Escape or the backdrop closes, counter "2 / 5", zoom by double click or
   * pinch (drag pans while zoomed). Under the picture Joe's "worauf achten" (`achten`, Prüfpunkte) and the
   * agent's note on a part (`hinweis`), each when present. Every change is instant (no animation, Joe's rule).
   * List entries: `{ kind, src, name?, station?, title?, achten?, hinweis? }`.
   */
  _boardOpenLightbox(list, start) {
    if (!list?.length) return;
    const body = this._boardModal?.('Bilder', true);
    if (!body) return;
    const back = this._boardModalEl;
    back.classList.add('pb-lightbox-back');
    body.classList.add('pb-lightbox');
    let i = Math.min(Math.max(0, start | 0), list.length - 1);
    const stage = boardEl('div', 'pb-lightbox-stage');
    const zahl = boardEl('span', 'pb-lightbox-zahl');
    const info = boardEl('span', 'pb-lightbox-info');
    const cap = boardEl('p', 'pb-lightbox-cap');
    cap.append(zahl, info);
    const achten = boardEl('p', 'pb-lightbox-achten');
    const hinweis = boardEl('p', 'pb-lightbox-hinweis');
    // An optional action of the shown picture (the level page: "Kommentar"); the big view closes first.
    const akt = boardEl('p', 'pb-lightbox-akt');
    const prev = boardEl('button', 'pb-chip pb-lightbox-nav', '‹');
    prev.type = 'button';
    prev.setAttribute('aria-label', 'Vorheriges Bild');
    const next = boardEl('button', 'pb-chip pb-lightbox-nav', '›');
    next.type = 'button';
    next.setAttribute('aria-label', 'Nächstes Bild');
    // Zoom of the shown picture (the shared helper above): reset on every change; a video keeps its controls.
    let el = null;
    const zoom = boardZoomSteuerung({
      stage,
      getEl: () => el,
      zoombar: (e) => e.tagName === 'IMG',
      ignoriere: (ev) => ev.target?.tagName === 'VIDEO',
      onWisch: (dx) => go(dx < 0 ? 1 : -1),
    });
    const show = () => {
      const m = list[i];
      zoom.reset();
      if (m.kind === 'video') {
        el = boardEl('video');
        el.controls = true;
        el.playsInline = true;
        el.preload = 'metadata';
      } else {
        el = boardEl('img');
        el.alt = m.name || m.achten || 'Bild';
        el.decoding = 'async';
        el.draggable = false;
      }
      el.src = m.src;
      stage.replaceChildren(el);
      stage.classList.remove('zoom');
      zahl.textContent = `${i + 1} / ${list.length}`;
      const wo = [m.station ? (BOARD_ST_LABEL[m.station] ?? m.station) : '', m.title || ''].filter(Boolean).join(': ');
      const rest = [wo, m.name].filter(Boolean).join(' · ');
      info.textContent = rest ? ` · ${rest}` : '';
      achten.textContent = m.achten ? `Worauf achten: ${m.achten}` : '';
      achten.hidden = !m.achten;
      hinweis.textContent = m.hinweis ? `Hinweis des Agenten: ${m.hinweis}` : '';
      hinweis.hidden = !m.hinweis;
      akt.replaceChildren();
      const aktionen = m.aktionen ?? (m.aktion ? [m.aktion] : []);
      akt.hidden = !aktionen.length;
      for (const a of aktionen) {
        const ab = boardEl('button', 'pb-btn', a.text);
        ab.type = 'button';
        ab.onclick = () => {
          this._boardCloseModal?.();
          a.onClick();
        };
        akt.append(ab);
      }
      stage.classList.toggle('mit-zeile', !!(m.achten || m.hinweis));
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
    body.append(row, cap, achten, hinweis, akt);
    show();
    back.tabIndex = -1;
    back.focus();
  },
});
