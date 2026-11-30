/**
 * @fileoverview Pictures from Joe on a board entry (downstream, Randalix fork; see board-ui.js).
 *
 * "Beim Nachbessern etc. will ich auch Bilder anhängen können": the Nachbessern/Abnehmen panel,
 * the comment composer and the "Für dich" comment all get one picker. A pick is kept in the
 * browser (a draft per card and place, so an SSE re-render keeps it), shown as tiles with a
 * remove button, and uploaded ONLY when Joe sends: one `POST /api/board/:task/joe-bild` per
 * picture (field `bild`, marker `X-Codeman-Board-Ui: 1`, no session header), then the existing
 * call (`klick`, `kommentar`) carries `bilder: [id, …]`. If one upload fails, nothing is sent.
 *
 * Rules: at most 6 pictures, 10 MB each, PNG/JPEG/WebP only, checked here AND by the server.
 * The file input has no `capture` (a phone offers camera and gallery). Paste: an image on the
 * clipboard goes into the draft. Everything the page shows is built with textContent; the tiles
 * show blob URLs that are revoked when a picture is removed, sent, or the board closes.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, _boardToast)
 * @loadorder after board-media-ui.js (the callers guard with `typeof boardBildBox`)
 */

const BOARD_BILD_MAX = 6;
const BOARD_BILD_BYTES = 10 * 1024 * 1024;
const BOARD_BILD_TYPEN = ['image/png', 'image/jpeg', 'image/webp'];
const BOARD_BILD_ENDUNG = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
/** An upload stays usable on the server for 1 h; re-upload well before that. */
const BOARD_BILD_FRISCH_MS = 50 * 60 * 1000;

/** A draft: the picked pictures, each `{ file, url, id? }` (`id` once uploaded). */
function boardBildState() {
  return { items: [] };
}

/** Add what passes the checks; returns how many were added. `toast(msg)` says why one did not. */
function boardBildAdd(state, files, toast) {
  let added = 0;
  for (const file of files) {
    // Some Android file managers send no type: then the extension decides here; the server checks the bytes.
    const ext = (
      String(file.name || '')
        .split('.')
        .pop() || ''
    ).toLowerCase();
    const typ = file.type || BOARD_BILD_ENDUNG[ext] || '';
    if (!BOARD_BILD_TYPEN.includes(typ)) {
      toast('Nur PNG, JPEG oder WebP.');
      continue;
    }
    if (file.size > BOARD_BILD_BYTES) {
      toast('Das Bild ist größer als 10 MB.');
      continue;
    }
    if (state.items.length >= BOARD_BILD_MAX) {
      toast(`Höchstens ${BOARD_BILD_MAX} Bilder.`);
      break;
    }
    state.items.push({ file, url: URL.createObjectURL(file) });
    added++;
  }
  return added;
}

function boardBildRelease(state) {
  for (const it of state.items) URL.revokeObjectURL(it.url);
  state.items = [];
}

/** One picture to the board's own store; `{ ok, id }` or `{ ok: false, error }`. */
async function boardBildUpload(task, file) {
  const fd = new FormData();
  fd.append('bild', file, file.name || 'bild');
  let res = null;
  try {
    res = await fetch(`/api/board/${encodeURIComponent(task)}/joe-bild`, {
      method: 'POST',
      headers: { 'X-Codeman-Board-Ui': '1' },
      body: fd,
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
  if (res && res.ok && json?.success && typeof json.data?.id === 'string') return { ok: true, id: json.data.id };
  return {
    ok: false,
    error: json?.error || json?.message || (res ? `Fehler ${res.status}` : 'Server nicht erreichbar'),
  };
}

/** Upload the draft one by one (a picture already uploaded is not sent again); `{ ok, ids }` or `{ ok: false, error }`. */
async function boardBildHochladen(task, state) {
  const ids = [];
  for (const it of state.items) {
    // An id is good for one send and less than an hour: after a failed send the server may have
    // dropped the file (409, expiry), so a draft sent again uploads again.
    if (!it.id || it.gesendet || Date.now() - (it.at || 0) > BOARD_BILD_FRISCH_MS) {
      const r = await boardBildUpload(task, it.file);
      if (!r.ok) return { ok: false, error: r.error };
      it.id = r.id;
      it.at = Date.now();
      it.gesendet = false;
    }
    ids.push(it.id);
  }
  for (const it of state.items) it.gesendet = true;
  return { ok: true, ids };
}

/**
 * The picker element for one draft. `opts.paste` is the textarea whose paste events take an image,
 * `opts.toast` shows a message, `opts.onChange` runs after the draft changed.
 */
function boardBildBox(state, opts) {
  const wrap = boardEl('div', 'pb-bild');
  const row = boardEl('div', 'pb-bild-row');
  const pick = boardEl('button', 'pb-btn pb-bild-btn', 'Bild anhängen');
  pick.type = 'button';
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = [...BOARD_BILD_TYPEN, '.png', '.jpg', '.jpeg', '.webp'].join(',');
  input.multiple = true;
  input.hidden = true;
  input.setAttribute('aria-label', 'Bild auswählen');
  const count = boardEl('span', 'pb-note pb-bild-n');
  const tiles = boardEl('div', 'pb-bild-tiles');
  row.append(pick, count);
  wrap.append(row, input, tiles);

  const render = () => {
    tiles.replaceChildren();
    state.items.forEach((it, i) => {
      const t = boardEl('div', 'pb-bild-tile');
      const img = document.createElement('img');
      img.src = it.url;
      img.alt = it.file.name || 'Bild';
      const x = boardEl('button', 'pb-bild-x', '✕');
      x.type = 'button';
      x.setAttribute('aria-label', `Bild ${i + 1} entfernen`);
      x.onclick = () => {
        URL.revokeObjectURL(it.url);
        state.items.splice(state.items.indexOf(it), 1);
        render();
        opts.onChange?.();
      };
      t.append(img, x);
      tiles.append(t);
    });
    count.textContent = state.items.length ? `${state.items.length} von ${BOARD_BILD_MAX}` : '';
    pick.disabled = state.items.length >= BOARD_BILD_MAX;
  };
  const add = (files) => {
    if (boardBildAdd(state, files, opts.toast)) {
      render();
      opts.onChange?.();
    }
  };
  pick.onclick = () => input.click();
  input.onchange = () => {
    add([...input.files]);
    input.value = '';
  };
  if (opts.paste) {
    opts.paste.addEventListener('paste', (ev) => {
      const items = [...(ev.clipboardData?.items || [])];
      const files = items
        .filter((i) => i.kind === 'file' && BOARD_BILD_TYPEN.includes(i.type))
        .map((i) => i.getAsFile())
        .filter(Boolean);
      if (!files.length) return;
      // A screenshot carries only the picture: do not let the field also take it. Text stays.
      if (!items.some((i) => i.kind === 'string' && i.type === 'text/plain')) ev.preventDefault();
      add(files);
    });
  }
  render();
  return wrap;
}

Object.assign(CodemanApp.prototype, {
  /** The draft of one place (`<task>:<where>`), kept across re-renders of the board. */
  _boardBildDraft(key) {
    const b = this._board;
    b.bildDrafts = b.bildDrafts || {};
    return (b.bildDrafts[key] = b.bildDrafts[key] || boardBildState());
  },

  /** Picker for one place; `paste` is the textarea that takes a pasted picture. */
  _boardBildPicker(key, paste) {
    return boardBildBox(this._boardBildDraft(key), { paste, toast: (m) => this._boardToast(m) });
  },

  /** Upload the draft before sending. `{ ok, ids }`; on a failure the user is told and nothing may be sent. */
  async _boardBildSenden(task, key) {
    const st = this._boardBildDraft(key);
    if (!st.items.length) return { ok: true, ids: [] };
    const r = await boardBildHochladen(task, st);
    if (!r.ok) this._boardToast(`Bild nicht hochgeladen: ${r.error}. Es wurde nichts gesendet.`);
    return r;
  },

  /** The entry was saved: drop the draft and free its blob URLs. */
  _boardBildFertig(key) {
    const st = this._board?.bildDrafts?.[key];
    if (st) boardBildRelease(st);
  },

  _boardBildReleaseAll() {
    for (const st of Object.values(this._board?.bildDrafts || {})) boardBildRelease(st);
  },

  /** Small preview tiles for the pictures (`refs` with a board copy) of an entry; click opens the lightbox. */
  _boardBildRefs(task, refs) {
    const pics = (refs || []).filter((r) => r.art === 'datei' && r.kopie?.id && r.kopie.mime?.startsWith('image/'));
    if (!pics.length) return null;
    const media = pics.map((r) => ({
      kind: 'bild',
      name: 'Bild von Joe',
      src: boardUrl(`/api/board/${encodeURIComponent(task)}/kopie/${encodeURIComponent(r.kopie.id)}`),
    }));
    const box = boardEl('div', 'pb-bild-tiles pb-bild-refs');
    media.forEach((m, k) => {
      const b = boardEl('button', 'pb-bild-tile');
      b.type = 'button';
      b.setAttribute('aria-label', `Bild ${k + 1} von ${media.length} groß ansehen`);
      const img = document.createElement('img');
      img.src = m.src;
      img.alt = m.name;
      img.setAttribute('loading', 'lazy');
      b.append(img);
      b.onclick = () => this._boardOpenLightbox?.(media, k);
      box.append(b);
    });
    return box;
  },
});
