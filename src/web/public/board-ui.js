/**
 * @fileoverview Plan Board, internally "problem board" (downstream, Randalix fork): a full-screen panel showing every
 * problem (Taskwarrior tag `problem`) as a flow Ursache → Befund → Fix → Beleg → Abnahme, after
 * the prototype Joe approved (board-workflow/prototyp/problem-board.html).
 *
 * Per-device switch: localStorage `codeman-board-enabled` (App Settings → Header chip "Problem board"), default ON: no entry
 * means on, only an explicit '0' (the chip switched off) keeps it off; blocked storage means on. While off, the header button is
 * hidden and nothing is fetched. Phones never show the header button (mobile.css); /board and push open the board all the same.
 * Note: with no entry the chord Alt+Shift+P is taken by the board everywhere and no longer reaches the terminal.
 *
 * Reads only when it is open: `GET /api/board` and `GET /api/board/:task` on open, on a manual
 * reload, and (debounced) on the SSE event `board:updated`. No poll: the server's Taskwarrior
 * read is cached and shared, and the wrapper's read budget is common to all agents.
 *
 * Drafts, assignments, quick search and before/after live in board-plan-ui.js; the project view's
 * map (Zielkarte, three zoom levels) in board-ziel-ui.js.
 *
 * Writes: Joe's two clicks, approve (with a confirm tap) and send back (with a reason),
 * `POST /api/board/:task/klick` with the `X-Codeman-Board-Ui: 1` marker. A click is an
 * approval like the approval page, NEVER a release for merge, deploy or deletion. The
 * Taskwarrior tag `joe_ok` shows as a badge, display only until its protection is verified.
 *
 * Everything from the server is untrusted text: written with `textContent`, never `innerHTML`.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency app.js (this.sessions, this.selectSession), api-client.js (_apiJson), panels-ui.js (openFilePreview)
 * @loadorder after edit-history-ui.js
 */

const BOARD_ENABLED_KEY = 'codeman-board-enabled';
/** The board's own light/dark choice (G1 C): "auto" (the system and the app skin, as always), "hell" or "dunkel". */
const BOARD_THEMA_KEY = 'codeman-board-thema';
const BOARD_THEMEN = [
  ['auto', 'Auto'],
  ['hell', 'Hell'],
  ['dunkel', 'Dunkel'],
];

/** The stored choice; no value, an unknown value or a blocked store (private window) all mean auto (L2-4). */
function boardThemaLesen() {
  try {
    const v = localStorage.getItem(BOARD_THEMA_KEY);
    return v === 'hell' || v === 'dunkel' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

function boardThemaSchreiben(v) {
  try {
    if (v === 'hell' || v === 'dunkel') localStorage.setItem(BOARD_THEMA_KEY, v);
    else localStorage.removeItem(BOARD_THEMA_KEY);
  } catch {
    /* storage blocked: the choice holds until the page is left */
  }
}

/**
 * Puts the choice on the board's root ONLY (`data-pb-thema`, none for auto). The app's own theme (`data-theme`,
 * `body.skin-light`) is never touched: this is the board's switch, not the app's.
 */
function boardThemaAnwenden(v) {
  const root = document.getElementById('problemBoard') ?? document.querySelector('.pb-root');
  if (!root) return;
  if (v === 'hell' || v === 'dunkel') root.setAttribute('data-pb-thema', v);
  else root.removeAttribute('data-pb-thema');
  for (const b of document.querySelectorAll('.pb-thema-schalter button'))
    b.setAttribute('aria-pressed', String(b.dataset.thema === (v === 'hell' || v === 'dunkel' ? v : 'auto')));
}
/**
 * Unwraps the API envelope of a body read from a `_api` response, as `_apiJson` does: `{ success: true, data }` gives
 * `data`, `{ success: false }` gives null, a bare body (an old fake, a legacy route) stays as it is. The server wraps
 * every /api answer, so whoever reads `res.json()` itself must go through this.
 */
function boardApiEntpacken(body) {
  if (body && typeof body === 'object') {
    if (body.success === false) return null;
    if (body.success === true && 'data' in body) return body.data;
  }
  return body;
}

/** The selected project, per device (board.json `projekte`; default: the server's standard). */
const BOARD_PROJEKT_KEY = 'codeman-board-projekt';
const BOARD_SSE_DEBOUNCE_MS = 400;
const BOARD_ST = ['plan', 'ursache', 'befund', 'fix', 'beleg', 'abnahme'];
const BOARD_ST_LABEL = {
  plan: 'Plan',
  ursache: 'Ursache',
  befund: 'Befund',
  fix: 'Fix',
  beleg: 'Beleg',
  abnahme: 'Abnahme',
};
const BOARD_FILTERS = [
  { k: 'alle', t: 'Alle' },
  { k: 'wait', t: 'Wartet auf dich' },
  { k: 'plan', t: 'Pläne' },
  { k: 'run', t: 'In Arbeit' },
  { k: 'stuck', t: 'Hängt > 48 h' },
  { k: 'ok', t: 'Abgenommen' },
  { k: 'anm', t: 'Offene Anmerkungen' },
];
const BOARD_SVG_NS = 'http://www.w3.org/2000/svg';

function boardEl(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
}

/** An id or id prefix (8+ hex characters and dashes), as board.json may name a role holder (ROLLEN_ID_RE, board-service.ts). */
const BOARD_ROLLEN_ID_RE = /^[0-9a-f-]{8,}$/;

/** A session's name without its suffix " (…)" / ": …", lower case (`rollenName`, board-service.ts). */
function boardRolleName(name) {
  const l = String(name || '').toLowerCase();
  const cut = [l.indexOf(' ('), l.indexOf(':')].filter((i) => i >= 0);
  return (cut.length ? l.slice(0, Math.min(...cut)) : l).trim();
}

/**
 * THE role rule of the browser, the same as `rollenTraeger` in board-service.ts (G0c): the sessions a role entry of
 * board.json (`leitung`, an area's lead) can mean. An id-shaped entry means ids only (a session must not take the
 * role by naming itself after the holder's id): the session id starts with it. Otherwise the name, compared in lower
 * case, equals it or equals it without the suffix. Returns the LIST, so "two candidates" (ambiguous: nobody has the
 * role) can be told from "none". Every place that turns such an entry into a session uses this one function.
 */
function boardRolleTraeger(wer, sessions) {
  const key = String(wer || '')
    .trim()
    .toLowerCase();
  if (!key) return [];
  const alle = [...(sessions ?? [])];
  if (BOARD_ROLLEN_ID_RE.test(key)) return alle.filter((s) => String(s.id).toLowerCase().startsWith(key));
  return alle.filter((s) => String(s.name || '').toLowerCase() === key || boardRolleName(s.name) === key);
}

/**
 * How a role entry of board.json is SHOWN (one place, used by "Zuständig" and the lead pill of a level page): the session
 * it means (`session`, null for none or ambiguous), the name to write (the session's name; without a session an id is cut
 * to 8 characters, a name stays as written) and `mehrdeutig` (the number of candidates when more than one). Built on
 * `boardRolleTraeger`, so the server's rule holds everywhere.
 */
function boardRolleAnzeige(wer, sessions) {
  const roh = String(wer ?? '').trim();
  const treffer = boardRolleTraeger(roh, sessions);
  const sess = treffer.length === 1 ? treffer[0] : null;
  const idForm = BOARD_ROLLEN_ID_RE.test(roh.toLowerCase());
  return {
    name: sess ? sess.name || String(sess.id).slice(0, 8) : idForm ? roh.slice(0, 8) : roh,
    session: sess ? { id: sess.id, name: sess.name, status: sess.status } : null,
    mehrdeutig: treffer.length > 1 ? treffer.length : 0,
  };
}

/** A long technical title cut at a word (the full one goes into the tooltip). */
function boardKurzTitelUi(t, max = 90) {
  const str = String(t || '').trim();
  if (str.length <= max) return str;
  const cut = str.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()} …`;
}

const BOARD_TEIL_ST = {
  ok: { label: 'ok', cls: 'ok' },
  knapp: { label: 'knapp', cls: 'knapp' },
  'geht-nicht': { label: 'geht nicht', cls: 'nein' },
  offen: { label: 'offen', cls: 'offen' },
};

/**
 * Parts of a request or decision (`--teil`): one big picture (the overview, else the first part's),
 * tiles below with name, state and thumbnail; a tap swaps the big picture and shows the part's
 * sentence, a second tap goes back to the overview.
 */
/** The tile picked per set of parts, so an SSE re-render does not jump back to the overview. */
const BOARD_TEIL_AT = new Map();

/**
 * Parts of a request or decision: a big picture, a line for the picked part, a tile per part, and
 * after them every other picture or video of the entry (nothing the agent attached gets hidden).
 * A tap on a tile swaps the big picture; `onOpen(list, k)` opens the lightbox for a big picture.
 * `srcOf(id)`: where a copy is served (default: the card `task`'s copies; a milestone has its own).
 */
function boardTeileEl(task, teile, refs, onOpen, srcOf, opts) {
  const src = srcOf || ((id) => boardUrl(`/api/board/${encodeURIComponent(task)}/kopie/${encodeURIComponent(id)}`));
  const copies = (refs || []).filter((r) => r.art === 'datei' && r.kopie?.id);
  const isVideo = (id) => !!copies.find((r) => r.kopie.id === id)?.kopie.mime.startsWith('video/');
  const teilIds = new Set(teile.map((t) => t.bild).filter(Boolean));
  const overview = copies.find((r) => !teilIds.has(r.kopie.id) && r.kopie.mime.startsWith('image/'));
  const extras = copies.filter((r) => !teilIds.has(r.kopie.id) && r !== overview);
  const key = `${task}:${teile.map((t) => t.name).join('|')}`;
  const wrap = boardEl('div', 'pb-teile-w');
  const big = boardEl('div', 'pb-teil-big');
  const line = boardEl('div', 'pb-teil-line');
  const tiles = boardEl('div', 'pb-teile');
  // Stand-Sperren S2a: the state of the picture that is shown, under it (`opts.fehlt`: a decision or request from before the state was required says "Stand fehlt").
  const standBox = boardEl('div', 'pb-teil-stand');
  // 0..n-1 a part, n.. an extra picture, -1 the overview.
  let at = Math.min(BOARD_TEIL_AT.get(key) ?? -1, teile.length + extras.length - 1);
  const thumb = (id) => {
    if (isVideo(id)) return boardEl('span', 'pb-teil-ohne', '▶ Video');
    const img = boardEl('img');
    img.alt = '';
    img.setAttribute('loading', 'lazy');
    img.src = src(id);
    return img;
  };
  const show = () => {
    BOARD_TEIL_AT.set(key, at);
    big.replaceChildren();
    line.replaceChildren();
    standBox.replaceChildren();
    const t = at >= 0 && at < teile.length ? teile[at] : null;
    const extra = at >= teile.length ? extras[at - teile.length] : null;
    const id = t ? t.bild : extra ? extra.kopie.id : (overview?.kopie.id ?? teile.find((x) => x.bild)?.bild);
    if (id) {
      const m = boardEl(isVideo(id) ? 'video' : 'img', 'pb-abig-m');
      if (m.tagName === 'VIDEO') {
        m.controls = true;
        m.muted = true;
        m.playsInline = true;
        m.preload = 'metadata';
      } else {
        m.alt = t ? t.name : extra ? extra.pfad.split('/').pop() || '' : 'Alle Teile auf einen Blick';
        if (onOpen) {
          // All pictures and videos of the entry; a part's picture carries its sentence as "worauf achten".
          const pics = copies.filter((r) => /^(image|video)\//.test(r.kopie.mime));
          const list = pics.map((r) => {
            const teil = teile.find((x) => x.bild === r.kopie.id);
            return {
              kind: r.kopie.mime.startsWith('video/') ? 'video' : 'bild',
              name: teil ? teil.name : r.pfad.split('/').pop() || r.pfad,
              src: src(r.kopie.id),
              ...(teil?.text ? { hinweis: teil.text } : {}),
            };
          });
          m.tabIndex = 0;
          m.setAttribute('role', 'button');
          m.title = 'Groß ansehen';
          m.onclick = () =>
            onOpen(
              list,
              Math.max(
                0,
                pics.findIndex((r) => r.kopie.id === id)
              )
            );
          m.onkeydown = (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              m.onclick();
            }
          };
        }
      }
      m.src = src(id);
      big.append(m);
      const shown = copies.find((r) => r.kopie.id === id);
      const sb = typeof boardBildStandEl === 'function' ? boardBildStandEl(shown, opts) : null;
      if (sb) standBox.append(sb);
    } else big.append(boardEl('div', 'pb-teil-ohne', t ? `${t.name}: kein Bild` : 'Kein Gesamtbild'));
    if (t || extra) {
      if (t) {
        const st = BOARD_TEIL_ST[t.zustand] ?? BOARD_TEIL_ST.offen;
        line.append(boardEl('b', null, t.name), boardEl('span', `pb-teil-st ${st.cls}`, st.label));
        if (t.text) line.append(boardEl('span', null, t.text));
      } else line.append(boardEl('b', null, extra.pfad.split('/').pop() || 'Weiteres Bild'));
      const back = boardEl('button', 'pb-btn pb-teil-back', 'Alle zeigen');
      back.type = 'button';
      back.onclick = () => {
        at = -1;
        show();
      };
      line.append(back);
    }
    line.hidden = !(t || extra);
    [...tiles.children].forEach((b, k) => b.classList.toggle('akt', k === at));
  };
  const pick = (k) => {
    at = at === k ? -1 : k;
    show();
  };
  teile.forEach((t, k) => {
    const st = BOARD_TEIL_ST[t.zustand] ?? BOARD_TEIL_ST.offen;
    const b = boardEl('button', `pb-teil ${st.cls}`);
    b.type = 'button';
    b.setAttribute('aria-label', `${t.name}: ${st.label}`);
    b.append(t.bild ? thumb(t.bild) : boardEl('span', 'pb-teil-ohne', '–'));
    const tn = boardEl('span', 'pb-teil-n');
    tn.append(boardEl('span', null, t.name), boardEl('span', 'pb-teil-st', st.label));
    b.append(tn);
    b.onclick = () => pick(k);
    tiles.append(b);
  });
  extras.forEach((r, k) => {
    const name = r.pfad.split('/').pop() || 'Weiteres Bild';
    const b = boardEl('button', 'pb-teil mehr');
    b.type = 'button';
    b.setAttribute('aria-label', `Weiteres Bild: ${name}`);
    b.append(thumb(r.kopie.id));
    const tn = boardEl('span', 'pb-teil-n');
    tn.append(boardEl('span', null, name));
    b.append(tn);
    b.onclick = () => pick(teile.length + k);
    tiles.append(b);
  });
  wrap.append(big, standBox, line, tiles);
  show();
  return wrap;
}

function boardTime(iso, withDate) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  const t = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return withDate ? `${p(d.getDate())}.${p(d.getMonth() + 1)}. ${t}` : t;
}

/** A rework the owner cannot see yet: it sleeps, is offline, or has no session. Null when fine. */
function boardReworkWaits(c) {
  if (!c.reworkOpen) return null;
  const s = c.owner?.session;
  if (!s) return 'Owner ohne Session, Post an Koordinator';
  if (s.status === 'sleep') return 'Owner schläft, Post wartet';
  if (s.status === 'gone') return 'Owner offline, Post wartet';
  return null;
}

function boardAge(iso) {
  if (!iso) return '–';
  const h = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 3600000));
  if (h < 1) return 'unter 1 h';
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} Tagen`;
}

function boardFileKind(pfad) {
  if (typeof pfad !== 'string') return 'datei'; // a picture from Joe has a board copy and no path
  const ext = (pfad.split('.').pop() || '').toLowerCase();
  if (['mp4', 'webm', 'mov', 'mkv'].includes(ext)) return 'video';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'].includes(ext)) return 'bild';
  if (['csv', 'tsv', 'json', 'log', 'txt'].includes(ext)) return 'daten';
  return 'datei';
}

/**
 * The board's own address (Joe 30.11.): `/board`, `/board/<projekt>`, `/board/<projekt>/<knoten>`.
 * Returns `{ projekt, knoten }` (each null when absent), or null for any other path.
 */
function boardPfadLesen(pathname, base = boardBasis()) {
  const p = base && (pathname || '').startsWith(`${base}/`) ? pathname.slice(base.length) : pathname || '';
  const m = /^\/board(?:\/([^/]*))?(?:\/([^/]*))?\/?$/.exec(p);
  if (!m) return null;
  const dec = (x) => {
    if (!x) return null;
    try {
      return decodeURIComponent(x) || null;
    } catch {
      return null;
    }
  };
  return { projekt: dec(m[1]), knoten: dec(m[2]) };
}

/** The address for a project and node (a node keeps its readable `art:key`). */
function boardPfadBauen(projekt, knoten, base = boardBasis()) {
  if (!projekt) return `${base}/board`;
  const enc = (x) => encodeURIComponent(x).replace(/%3A/gi, ':');
  return `${base}/board/${enc(projekt)}${knoten ? `/${enc(knoten)}` : ''}`;
}

/** The reverse-proxy base path the server injected ("" at the root, e.g. "/codeman"). */
function boardBasis() {
  const b = typeof window !== 'undefined' ? window.__CODEMAN_BASE__ : '';
  return typeof b === 'string' && b !== '/' ? b.replace(/\/$/, '') : '';
}

Object.assign(CodemanApp.prototype, {
  /** "◐ Auto · Hell · Dunkel": one switch, shown in the board's head and in the head of a level page; they stay in step. */
  _boardThemaSchalterEl() {
    const box = boardEl('div', 'pb-thema-schalter');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Darstellung: Auto, Hell oder Dunkel');
    box.append(boardEl('span', 'pb-thema-zeichen', '◐'));
    const jetzt = boardThemaLesen();
    for (const [wert, text] of BOARD_THEMEN) {
      const b = boardEl('button', 'pb-chip pb-thema-knopf', text);
      b.type = 'button';
      b.dataset.thema = wert;
      b.setAttribute('aria-pressed', String(wert === jetzt));
      b.onclick = () => {
        boardThemaSchreiben(wert);
        boardThemaAnwenden(wert);
      };
      box.append(b);
    }
    return box;
  },

  isBoardEnabled() {
    try {
      // Default ON (Joe's rule "feature switches default on"): only an explicit '0' is off.
      return localStorage.getItem(BOARD_ENABLED_KEY) !== '0';
    } catch {
      return true;
    }
  },

  setBoardEnabled(on) {
    try {
      localStorage.setItem(BOARD_ENABLED_KEY, on ? '1' : '0');
    } catch {
      /* blocked storage: applies to this page only */
    }
    this._boardEnabledOverride = !!on;
    this._boardVonAdresse = false;
    this.applyBoardVisibility();
  },

  applyBoardVisibility() {
    const on = this._boardEnabledOverride ?? this.isBoardEnabled();
    const btn = document.getElementById('problemBoardBtn');
    btn?.classList.toggle('btn-problem-board--hidden', !on);
    if (btn) {
      this._boardRefreshBtnTitle(btn);
      // A rebind in Settings → Shortcuts shows on the next hover, without a reload.
      btn.onpointerenter = () => this._boardRefreshBtnTitle(btn);
    }
    const chip = document.getElementById('appSettingsShowProblemBoard');
    if (chip) {
      // Opened via /board…: the chip keeps showing what is saved on this device, with a hint (Review K2).
      const adresse = !!this._boardVonAdresse && !this.isBoardEnabled();
      chip.checked = adresse ? false : on;
      const label = chip.closest?.('label');
      if (label) label.title = adresse ? 'Auf dieser Seite über /board geöffnet; auf diesem Gerät ist es aus.' : '';
    }
    if (!on) this.closeBoard();
  },

  /** The board chord as the user has it (rebound or disabled in Settings → Shortcuts), e.g. "Alt+Shift+P". */
  _boardShortcutLabel() {
    const s = this.getShortcutRegistry?.().find((x) => x.id === 'toggle-plan-board');
    const b = s && !s.disabled ? s.bindings?.[0] : null;
    if (!b) return '';
    const name = { ctrl: 'Ctrl', meta: 'Cmd', alt: 'Alt', shift: 'Shift' };
    const key = b.code?.startsWith('Key') ? b.code.slice(3) : b.key || b.code || '';
    return [...(b.modifiers || []).map((m) => name[m] || m), key.length === 1 ? key.toUpperCase() : key].join('+');
  },

  _boardRefreshBtnTitle(btn) {
    const keys = this._boardShortcutLabel();
    btn.title = keys ? `Plan Board (${keys})` : 'Plan Board';
    if (keys) btn.setAttribute('aria-keyshortcuts', keys);
    else btn.removeAttribute('aria-keyshortcuts');
  },

  /** The registry action: only while the board is switched on (the xterm gate asks the same). */
  togglePlanBoardFromShortcut() {
    if (!(this._boardEnabledOverride ?? this.isBoardEnabled())) return;
    this.toggleBoard();
  },

  // ── Open / close ─────────────────────────────────────────────────────────

  /** Opened at /board…: the board opens at once (also where it is switched off on this device). */
  _boardAusAdresse() {
    const a = boardPfadLesen(window.location.pathname);
    if (!a) return;
    this._boardEnabledOverride = true;
    this._boardVonAdresse = true;
    this.applyBoardVisibility();
    this.openBoard();
    this._board.adresse = a;
  },

  /**
   * A notification click in an open tab (sw.js → notification-click with url /board/<projekt>,
   * board-melder.ts): show "Für dich" in that project. False when the url is not a board address.
   */
  _boardAusMeldung(url) {
    const a = boardPfadLesen(String(url || '').split(/[?#]/)[0]);
    if (!a) return false;
    this._boardEnabledOverride = true;
    // Like an address: the header chip must not pin the state to "on" for good.
    this._boardVonAdresse = true;
    this.applyBoardVisibility();
    const b = this._board;
    if (b?.open) {
      this._boardSetView?.('fuer');
      const keys = (b.list?.projekte ?? []).map((p) => p.key);
      if (a.projekt && keys.includes(a.projekt)) this._boardSetProjekt(a.projekt, true);
    } else {
      // A notification shows "Für dich" even though every other opening starts in the tree; the project
      // follows the first list (as an address does).
      this.openBoard();
      this._boardSetView?.('fuer');
      this._board.adresse = { projekt: a.projekt, knoten: null };
    }
    return true;
  },

  /** After the first list: show the address's project and node, once. */
  _boardAdresseAnwenden() {
    const b = this._board;
    const a = b.adresse;
    if (!a || !b.list) return;
    b.adresse = null;
    const keys = (b.list.projekte ?? []).map((p) => p.key);
    if (a.projekt && keys.includes(a.projekt)) this._boardSetProjekt(a.projekt, true);
    if (a.knoten) void this._boardBaumGoto?.(a.knoten);
  },

  /** On a /board page the address follows the shown project and node (a bookmark finds it again). */
  _boardAdresseSchreiben() {
    const b = this._board;
    if (!b?.open || b.adresse || !boardPfadLesen(window.location.pathname)) return;
    const knoten = b.view === 'baum' ? (b.baum?.sel ?? null) : null;
    const pfad = boardPfadBauen(this._boardProjekt(), knoten);
    if (pfad === window.location.pathname) return;
    try {
      // The fragment stays (a point page's #/p/<key>, Review P2 K2).
      window.history.replaceState(window.history.state, '', pfad + window.location.search + window.location.hash);
    } catch {
      /* no address to write (a test, a locked-down frame) */
    }
  },

  toggleBoard() {
    if (this._board?.open) this.closeBoard();
    else this.openBoard();
  },

  openBoard() {
    if (!this._board)
      this._board = { filter: 'alle', task: null, nid: null, list: null, detail: null, epoch: 0, view: 'fuer' };
    const b = this._board;
    // Every opening starts in the tree (board-baum-ui.js); without that module at "Für dich", else the card view.
    b.view = this._boardRenderBaum ? 'baum' : this._boardRenderView ? 'fuer' : 'projekt';
    b.fuerFilter = null;
    b.fuerAnsicht = null;
    b.fuerAt = 0;
    b.steckbrief = null;
    b.baum = null;
    b.zielStufe = 1;
    b.zielMark = null;
    b.open = true;
    let root = document.getElementById('problemBoard');
    if (!root) root = this._buildBoardShell();
    root.hidden = false;
    document.getElementById('problemBoardBtn')?.setAttribute('aria-expanded', 'true');
    if (!this._boardKeyHandler) {
      this._boardKeyHandler = (ev) => {
        if (this._boardKeys?.(ev)) return;
        // Escape in a text field leaves the field, it does not close the board.
        const t = ev.target;
        if (
          ev.key === 'Escape' &&
          this._board?.open &&
          t &&
          document.getElementById('problemBoard')?.contains(t) &&
          (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
        ) {
          t.blur();
          return;
        }
        if (
          ev.key === 'Escape' &&
          this._board?.open &&
          !document.getElementById('filePreviewOverlay')?.classList.contains('visible')
        ) {
          this.closeBoard();
        }
      };
      document.addEventListener('keydown', this._boardKeyHandler);
    }
    if (!this._boardResize) {
      let rz;
      this._boardResize = () => {
        clearTimeout(rz);
        rz = setTimeout(() => this._board?.open && this._boardZielResize?.(), 120);
      };
      window.addEventListener('resize', this._boardResize);
    }
    this._renderBoard();
    this.loadBoard();
  },

  closeBoard() {
    if (!this._board?.open) return;
    this._board.open = false;
    // A modal (the lightbox with a playing video) must not keep running behind the hidden board.
    this._boardCloseModal?.();
    this._boardBildReleaseAll?.();
    this._boardUhrAus?.();
    const root = document.getElementById('problemBoard');
    if (root) root.hidden = true;
    document.getElementById('problemBoardBtn')?.setAttribute('aria-expanded', 'false');
    // A point page's address goes with the board (board-punkt-ui.js).
    this._boardPunktAdresse?.(null, 'replace');
  },

  _buildBoardShell() {
    const root = boardEl('div', 'pb-root');
    root.id = 'problemBoard';
    // The board's own light/dark choice (G1 C), read once for this root.
    const thema = boardThemaLesen();
    if (thema !== 'auto') root.setAttribute('data-pb-thema', thema);
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Plan Board');
    root.hidden = true;
    const top = boardEl('header', 'pb-top');
    const h1 = boardEl('h1', null, 'Plan Board');
    h1.append(boardEl('span', null, ' · Taskwarrior'));
    const tw = boardEl('span', 'pb-badge');
    tw.id = 'pbTwState';
    const projekt = boardEl('select', 'pb-input pb-projekt');
    projekt.id = 'pbProjekt';
    projekt.setAttribute('aria-label', 'Projekt');
    projekt.hidden = true;
    projekt.onchange = () => this._boardWahlProjekt(projekt.value);
    const filters = boardEl('div', 'pb-filters');
    filters.id = 'pbFilters';
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Filter');
    const neu = boardEl('button', 'pb-chip primary', '＋ Plan');
    neu.type = 'button';
    neu.onclick = () => this._boardOpenDraft?.();
    const find = boardEl('button', 'pb-chip', 'Suchen');
    find.type = 'button';
    find.title = 'Schnellsuche (Strg+K) · j/k blättern · a abnehmen · n nachbessern';
    find.append(boardEl('kbd', null, 'Strg+K'));
    find.onclick = () => this._boardOpenSearch?.();
    const reload = boardEl('button', 'pb-chip pb-icon', '↻');
    reload.type = 'button';
    reload.title = 'Neu laden';
    reload.setAttribute('aria-label', 'Neu laden');
    reload.onclick = () => this.loadBoard();
    const close = boardEl('button', 'pb-chip pb-close pb-icon', '✕');
    close.type = 'button';
    close.title = 'Schließen';
    close.setAttribute('aria-label', 'Plan Board schließen');
    close.onclick = () => this.closeBoard();
    const btns = boardEl('div', 'pb-top-btns');
    const mediaToggle = this._boardMediaToggle?.();
    const melder = this._boardMelderKnopf?.();
    btns.append(
      neu,
      find,
      ...(mediaToggle ? [mediaToggle] : []),
      ...(melder ? [melder] : []),
      this._boardThemaSchalterEl(),
      reload,
      close
    );
    const views = boardEl('div', 'pb-views');
    views.id = 'pbViews';
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'Ansicht');
    top.append(h1, views, tw, projekt, filters, btns);
    const warn = boardEl('p', 'pb-banner');
    warn.id = 'pbBanner';
    warn.hidden = true;
    const app = boardEl('main', 'pb-app');
    app.id = 'pbApp';
    // "Für dich" (board-fuerdich-ui.js): the start view, in place of the three columns.
    const fuer = boardEl('main', 'pb-fuer');
    fuer.id = 'pbFuer';
    fuer.hidden = true;
    // Project view (board-ziel-ui.js): crumbs and zoom, and the map's Stufe 1/2 in place of pbApp.
    const krumen = boardEl('nav', 'pb-krumen');
    krumen.id = 'pbKrumen';
    krumen.setAttribute('aria-label', 'Zielkarte');
    krumen.hidden = true;
    const ziel = boardEl('main', 'pb-ziel');
    ziel.id = 'pbZiel';
    ziel.hidden = true;
    const list = boardEl('nav', 'pb-list');
    list.id = 'pbList';
    list.setAttribute('aria-label', 'Tasks und Pläne');
    const board = boardEl('section', 'pb-board');
    board.setAttribute('aria-live', 'polite');
    const head = boardEl('div', 'pb-board-h');
    head.id = 'pbHead';
    const scroll = boardEl('div', 'pb-scroll');
    const flow = boardEl('div', 'pb-flow');
    flow.id = 'pbFlow';
    scroll.append(flow);
    const comments = boardEl('section', 'pb-comments');
    comments.id = 'pbComments';
    comments.setAttribute('aria-label', 'Anmerkungen');
    // Decisions an agent asked (board-decision-ui.js): above the flowchart, hidden when none.
    const ents = boardEl('div', 'pb-ents');
    ents.id = 'pbEnts';
    ents.hidden = true;
    board.append(head, ents, scroll, comments);
    const detail = boardEl('aside', 'pb-detail');
    detail.id = 'pbDetail';
    detail.setAttribute('aria-label', 'Details');
    app.append(list, board, detail);
    const toast = boardEl('div', 'pb-toast');
    toast.id = 'pbToast';
    toast.hidden = true;
    root.append(top, warn, krumen, fuer, ziel, app, toast);
    document.body.append(root);
    return root;
  },

  // ── Data ─────────────────────────────────────────────────────────────────

  async loadBoard() {
    const b = this._board;
    if (!b?.open) return;
    const epoch = ++b.epoch;
    const list = await this._apiJson('/api/board');
    if (epoch !== b.epoch || !b.open) return;
    if (!list) {
      b.error = 'Board konnte nicht geladen werden.';
      this._renderBoard();
      return;
    }
    b.error = null;
    b.list = list;
    if (b.adresse) this._boardAdresseAnwenden();
    // The opened "Erledigt aus Taskwarrior" rows are reloaded once their count changed.
    const er = b.erledigtTw;
    if (er && (list.erledigtTw?.[er.key] ?? 0) !== er.gesamt) b.erledigtTw = null;
    const cards = this._boardVisibleCards();
    // The selected card must belong to the selected project (a finished imported one Joe opened counts).
    const offen = (t) => !!b.erledigtTw?.zeilen?.some((z) => z.task === t);
    // "Für dich" picks its own card below (_boardFuerPick, over every project).
    const fuer = b.view === 'fuer' && !!this._boardFuerPick;
    if (!fuer && (!b.task || !(this._boardProjectCards().some((c) => c.task === b.task) || offen(b.task)))) {
      b.task = (cards[0] || this._boardProjectCards()[0])?.task ?? null;
      b.nid = null;
      // The card shown in Stufe 3 is gone: back to its area, not to some other card.
      if (b.zielStufe === 3) b.zielStufe = 2;
    }
    this._boardFuerPick?.();
    this._boardLoadKarte?.(epoch);
    // The tree is read while it is shown, and while "Für dich" is narrowed to a node of it (Review W3).
    if (b.view === 'baum' || (b.view === 'fuer' && b.fuerFilter)) this._boardBaumLoad?.();
    this._boardBegriffeLaden?.();
    this._boardHeuteLaden?.();
    this._boardSpielstandLaden?.();
    this._boardVerlaufNeu?.();
    this._boardWegeLaden?.();
    this._boardBezugArtenLaden?.();
    for (const k of Object.keys(b.fragen || {})) this._boardFragenLaden?.(k);
    if (b.steckbrief) this._boardSteckbriefLoad?.();
    await this._loadBoardDetail(epoch);
  },

  async _loadBoardDetail(epoch = this._board?.epoch) {
    const b = this._board;
    if (!b?.task) {
      b.detail = null;
      this._renderBoard();
      return;
    }
    const want = b.task;
    const d = await this._apiJson(`/api/board/${encodeURIComponent(want)}`);
    // A later selection wins over a slower answer for an earlier one.
    if (epoch !== b.epoch || !b.open || b.task !== want) return;
    b.detail = d;
    if (d && (!b.nid || !d.flow.nodes.some((n) => n.id === b.nid))) {
      const w = d.flow.nodes.find((n) => n.state === 'wait');
      const filled = d.flow.nodes.filter((n) => !n.empty);
      b.nid = (w || filled[filled.length - 1] || d.flow.nodes[0])?.id ?? null;
    }
    this._renderBoard();
  },

  /** SSE `board:updated` ({ task } | { projekt, … } | { meilenstein: '<projekt>/<key>' }): reload while open, debounced. */
  _onBoardUpdated(d) {
    if (!this._board?.open) return;
    // B8 (board-familie-ui.js): an event that concerns the project drops the picture board's 30 s cache.
    this._boardTafelNeu?.(d);
    this._boardAbnahmeNeu?.(d);
    clearTimeout(this._boardDebounce);
    this._boardDebounce = setTimeout(() => this.loadBoard(), BOARD_SSE_DEBOUNCE_MS);
  },

  /** The project shown: chosen on this device if it still exists, else the server's standard. */
  _boardProjekt() {
    const b = this._board;
    const keys = (b.list?.projekte ?? []).map((p) => p.key);
    if (b.projekt && keys.includes(b.projekt)) return b.projekt;
    let saved = null;
    try {
      saved = localStorage.getItem(BOARD_PROJEKT_KEY);
    } catch {
      /* storage blocked */
    }
    b.projekt = saved && keys.includes(saved) ? saved : (b.list?.standard ?? keys[0] ?? null);
    return b.projekt;
  },

  _boardProject() {
    const key = this._boardProjekt();
    return (this._board.list?.projekte ?? []).find((p) => p.key === key) ?? null;
  },

  /**
   * Show project `key`. `keep`: the caller has just selected a card of that project (a saved
   * plan, a search hit, a link) — only switch, no reselect, no detail load.
   */
  _boardSetProjekt(key, keep = false) {
    const b = this._board;
    if (!key || key === b.projekt) return;
    b.projekt = key;
    this._boardAdresseSchreiben();
    b.steckbrief = null;
    b.assignAll = false;
    try {
      localStorage.setItem(BOARD_PROJEKT_KEY, key);
    } catch {
      /* storage blocked */
    }
    b.karte = null;
    // The tree goes, and with it an open point page and its address (board-punkt-ui.js).
    if (b.baum?.seite) this._boardPunktAdresse?.(null, 'replace');
    b.baum = null;
    // A filter names a node of the old project's tree.
    b.fuerFilter = null;
    if (b.view === 'baum') this._boardBaumLoad?.();
    b.zielStufe = 1;
    b.zielBereich = null;
    b.zielMark = null;
    this._boardLoadKarte?.(b.epoch);
    if (keep) return;
    if (b.view === 'fuer') {
      const before = b.task;
      b.fuerAt = 0;
      this._boardFuerPick();
      if (b.task !== before) this._loadBoardDetail();
      this._renderBoard();
      return;
    }
    const vis = this._boardVisibleCards();
    if (!vis.some((c) => c.task === b.task)) {
      b.task = (vis[0] || this._boardProjectCards()[0])?.task ?? null;
      b.nid = null;
      this._loadBoardDetail();
    }
    this._renderBoard();
  },

  /** The project choice: in "Für dich" `*` (all projects) or one project; elsewhere a project. */
  _boardWahlProjekt(v) {
    const b = this._board;
    if (b.view !== 'fuer') {
      this._boardSetProjekt(v);
      return;
    }
    b.fuerAlle = v === '*';
    // A new project: _boardSetProjekt re-picks the card and renders.
    if (v !== '*' && v !== b.projekt) {
      this._boardSetProjekt(v);
      return;
    }
    const before = b.task;
    b.fuerAt = 0;
    this._boardFuerPick?.();
    if (b.task !== before) this._loadBoardDetail();
    this._renderBoard();
  },

  /** Every card of the selected project (each card has exactly one). */
  _boardProjectCards() {
    const key = this._boardProjekt();
    const cards = this._board.list?.cards ?? [];
    return key ? cards.filter((c) => (c.projekt ?? key) === key) : cards;
  },

  _boardVisibleCards() {
    const b = this._board;
    const cards = this._boardProjectCards();
    if (b.filter === 'anm') return cards.filter((c) => c.offeneAnmerkungen > 0);
    return b.filter === 'alle' ? cards : cards.filter((c) => c.category === b.filter);
  },

  // ── Render ───────────────────────────────────────────────────────────────

  /**
   * "Stand-Pflicht aus" (Nachtrag 5): when board.json `stand_pflicht` is false, ONE red note stands over every board page. The server alone knows
   * the value (`GET /api/board/stand-pflicht`); it is asked at most every 30 s while the board is open and drawn only for an explicit `an: false`
   * (an old server, an error or any other answer shows nothing). Text only, no button.
   */
  _boardStandPflichtHinweis() {
    const b = this._board;
    if (!b?.open) return;
    const zeige = () => {
      let el = document.getElementById('pbStandPflicht');
      if (!el) {
        const ref = document.getElementById('pbBanner');
        if (!ref || !ref.parentNode) return;
        el = boardEl('div', 'pb-standpflicht-aus', 'Stand-Pflicht aus');
        el.id = 'pbStandPflicht';
        el.setAttribute('role', 'alert');
        ref.parentNode.insertBefore(el, ref);
      }
      el.hidden = b.standPflichtAn !== false;
    };
    zeige();
    if (typeof this._api !== 'function') return;
    const jetzt = Date.now();
    if (b.standPflichtAt && jetzt - b.standPflichtAt < 30000) return;
    b.standPflichtAt = jetzt;
    void (async () => {
      let res = null;
      try {
        res = await this._api(boardUrl('/api/board/stand-pflicht'));
      } catch {
        res = null;
      }
      let an;
      try {
        const roh = res && res.ok ? await res.json() : null;
        const d = roh ? (boardApiEntpacken(roh) ?? roh) : null;
        an = d && typeof d.an === 'boolean' ? d.an : undefined;
      } catch {
        an = undefined;
      }
      if (b.standPflichtAn !== an) {
        b.standPflichtAn = an;
        zeige();
      }
    })();
  },

  _renderBoard() {
    if (!this._board?.open) return;
    this._boardStandPflichtHinweis();
    if (this._boardRenderView?.()) return;
    this._renderBoardTop();
    this._renderBoardList();
    this._renderBoardHead();
    this._renderBoardFlow();
    // Decisions are answered in "Für dich" only (K1): the box above the flowchart stays empty.
    const ents = document.getElementById('pbEnts');
    if (ents) {
      ents.replaceChildren();
      ents.hidden = true;
    }
    this._renderBoardDetail();
    this._boardRenderComments?.();
  },

  _renderBoardTop() {
    const b = this._board;
    const tw = b.list?.tw;
    const badge = document.getElementById('pbTwState');
    const banner = document.getElementById('pbBanner');
    if (badge) {
      const word = !tw
        ? 'lädt …'
        : tw.state === 'ok'
          ? `Taskwarrior ${boardTime(new Date(tw.fetchedAt).toISOString())}`
          : tw.state === 'aus'
            ? 'Board-Speicher'
            : `Taskwarrior: ${tw.state}`;
      badge.textContent = word;
      badge.classList.toggle('pb-badge--warn', !!tw && tw.state !== 'ok' && tw.state !== 'aus');
    }
    if (banner) {
      let text = '';
      if (b.error) text = b.error;
      else if (tw?.state === 'unconfigured') {
        text =
          'Taskwarrior ist nicht verbunden (Wrapper v8 und Leseschlüssel fehlen noch). Gezeigt werden nur Tasks und Pläne aus dem Board-Protokoll.';
      } else if (tw?.state === 'error' || tw?.state === 'stale') {
        text = `Taskwarrior nicht erreichbar${tw.state === 'stale' ? ', letzter Stand' : ''}: ${tw.error || 'unbekannter Fehler'}`;
      }
      banner.textContent = text;
      banner.hidden = !text;
    }
    const sel = document.getElementById('pbProjekt');
    const projekte = b.list?.projekte ?? [];
    if (sel) {
      sel.replaceChildren();
      // "Für dich" shows every project together; the choice narrows it to one.
      const fuer = b.view === 'fuer';
      if (fuer) {
        const o = boardEl('option', null, 'Alle Projekte');
        o.value = '*';
        sel.append(o);
      }
      for (const p of projekte) {
        const o = boardEl('option', null, p.name);
        o.value = p.key;
        sel.append(o);
      }
      sel.value = fuer && b.fuerAlle !== false ? '*' : (this._boardProjekt() ?? '');
      // One project: nothing to choose.
      sel.hidden = projekte.length < 2;
    }
    const box = document.getElementById('pbFilters');
    if (!box) return;
    box.replaceChildren();
    const cards = this._boardProjectCards();
    for (const f of BOARD_FILTERS) {
      const n =
        f.k === 'alle'
          ? cards.length
          : f.k === 'anm'
            ? cards.filter((c) => c.offeneAnmerkungen > 0).length
            : cards.filter((c) => c.category === f.k).length;
      const btn = boardEl('button', 'pb-chip', f.t);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(b.filter === f.k));
      btn.append(boardEl('span', 'pb-n', String(n)));
      btn.onclick = () => {
        b.filter = f.k;
        const vis = this._boardVisibleCards();
        if (vis.length && !vis.some((c) => c.task === b.task)) {
          b.task = vis[0].task;
          b.nid = null;
          this._loadBoardDetail();
        }
        this._renderBoard();
      };
      box.append(btn);
    }
  },

  /**
   * "Zum Agenten": a jump to the owner's session, nothing written. Off with the reason as text
   * when there is no owner, no matching session, or the name is carried by several (W5).
   */
  _boardAgentJump(owner) {
    const sid = owner?.session?.id;
    const grund = !owner
      ? 'Kein Zuständiger eingetragen'
      : owner.mehrdeutig
        ? `Name „${owner.name}“ tragen ${owner.mehrdeutig} Sessions, unklar welche`
        : !sid
          ? `Keine Codeman-Session „${owner.name}“`
          : '';
    const wrap = boardEl('span', 'pb-jump');
    const go = boardEl('button', 'pb-btn', 'Zum Agenten ↗');
    go.type = 'button';
    go.disabled = !!grund;
    if (grund) {
      go.title = grund;
      wrap.append(go, boardEl('span', 'pb-jump-why', grund));
    } else {
      go.title = `Session ${owner.session.name} öffnen`;
      go.onclick = () => {
        this.closeBoard();
        this.selectSession(sid);
      };
      wrap.append(go);
    }
    return wrap;
  },
  /**
   * The agent of a card: the readable name of its session (`owner.session.name`, else `owner.name`) with the status dot. With
   * `{ knopf: true }` it is a BUTTON that closes the board and opens the session (`selectSession`, the way of the session list, other
   * hosts too) when a busy, idle or sleeping session with a known id stands behind it (S1 L5/K9); a finished or unknown session stays
   * text with the reason as title. Never a button inside a button: rows and cards that are buttons call it without `knopf`.
   */
  _boardAgentEl(owner, opts = {}) {
    const st = owner?.session?.status;
    const sid = owner?.session?.id;
    const offen = !!sid && (st === 'busy' || st === 'idle' || st === 'sleep');
    const knopf = !!opts.knopf && offen;
    const s = boardEl(knopf ? 'button' : 'span', `pb-agent${knopf ? ' pb-agent-knopf' : ''}`);
    if (knopf) s.type = 'button';
    const d = boardEl(
      'span',
      `pb-sd ${st === 'busy' ? 'busy' : st === 'sleep' ? 'sleep' : st === 'gone' ? 'gone' : ''}`
    );
    d.title = !owner?.session
      ? 'keine Codeman-Session'
      : st === 'busy'
        ? 'arbeitet'
        : st === 'sleep'
          ? 'schläft'
          : st === 'gone'
            ? 'beendet'
            : 'frei';
    const name = owner?.session?.name || owner?.name || 'kein Zuständiger';
    s.append(d, boardEl('span', null, name));
    if (knopf) {
      s.title = `Session ${name} öffnen`;
      s.onclick = (ev) => {
        ev.stopPropagation();
        this.closeBoard();
        this.selectSession?.(sid);
      };
    } else if (owner && !offen) {
      s.title = !owner.session ? `${name}: keine laufende Codeman-Session` : `${name}: Session beendet`;
    }
    return s;
  },

  _boardCatPill(c) {
    if (c.category === 'plan') {
      if (c.plan?.ueberfaellig) return boardEl('span', 'pb-pill warn', 'über 2 h nicht angenommen');
      if (c.plan?.an) return boardEl('span', 'pb-pill plan', `zugewiesen an ${c.plan.an.name}`);
      return boardEl('span', 'pb-pill plan', 'Plan');
    }
    if (c.category === 'wait') return boardEl('span', 'pb-pill wait', 'wartet auf dich');
    if (c.category === 'ok') return boardEl('span', 'pb-pill ok', 'abgenommen');
    if (c.category === 'stuck') return boardEl('span', 'pb-pill warn', `hängt ${boardAge(c.lastActivity)}`);
    return boardEl('span', 'pb-pill run', 'in Arbeit');
  },

  _renderBoardList() {
    const b = this._board;
    const box = document.getElementById('pbList');
    if (!box) return;
    // Zielkarte Stufe 3 (board-ziel-ui.js): the column says where the card comes from instead.
    if (this._boardRenderZielSeiten?.()) return;
    box.replaceChildren(boardEl('h2', null, 'Tasks und Pläne'));
    if (!b.list) {
      box.append(boardEl('p', 'pb-note', 'Lädt …'));
      return;
    }
    for (const c of this._boardVisibleCards()) {
      const btn = boardEl('button', 'pb-pcard');
      btn.type = 'button';
      btn.setAttribute('aria-current', String(c.task === b.task));
      btn.append(boardEl('span', 'pb-t', c.titelJoe?.text || c.title));
      if (c.titelJoe) btn.append(boardEl('span', 'pb-tsub', c.title));
      const dots = boardEl('span', 'pb-dots');
      c.dots.forEach((cls, i) => {
        const d = boardEl('i', cls);
        d.title = BOARD_ST_LABEL[BOARD_ST[i]];
        dots.append(d);
      });
      const meta = boardEl('span', 'pb-meta');
      meta.append(this._boardCatPill(c), this._boardAgentEl(c.owner), boardEl('span', 'pb-mono', c.task.slice(0, 8)));
      if (c.joeOk) meta.append(boardEl('span', 'pb-pill tw', 'joe_ok'));
      if (c.neuSeitAbnahme) meta.append(boardEl('span', 'pb-pill wait', 'neu seit Abnahme'));
      if (c.entscheidungenOffen)
        meta.append(
          boardEl(
            'span',
            'pb-pill wait',
            c.entscheidungenOffen > 1 ? `Entscheidung ×${c.entscheidungenOffen}` : 'Entscheidung'
          )
        );
      if (c.projektUnklar) {
        const u = boardEl('span', 'pb-pill warn', 'Projekt unklar');
        u.title =
          'Kein Projekt in board.json passt (Taskwarrior-Projekt unbekannt oder Projekt des Plans entfernt); gezeigt im Standardprojekt.';
        meta.append(u);
      }
      if (c.offeneAnmerkungen > 0) {
        meta.append(
          boardEl(
            'span',
            'pb-pill anm',
            `${c.offeneAnmerkungen} ${c.offeneAnmerkungen === 1 ? 'Anmerkung' : 'Anmerkungen'}`
          )
        );
      }
      const waits = boardReworkWaits(c);
      if (waits) meta.append(boardEl('span', 'pb-pill warn', waits));
      btn.append(dots, meta);
      // F1: the one line of the progress with its age chip (board-stand-ui.js); the category pill above stays as it is.
      const standZeile = this._boardStandListeEl?.(c);
      if (standZeile) btn.append(standZeile);
      btn.onclick = () => {
        b.task = c.task;
        b.nid = null;
        this._renderBoardList();
        this._loadBoardDetail();
      };
      box.append(btn);
    }
    const nTw = b.list.erledigtTw?.[this._boardProjekt()] ?? 0;
    if (box.children.length === 1 && !nTw) {
      box.append(
        boardEl(
          'p',
          'pb-note',
          b.list.cards.length
            ? this._boardProjectCards().length
              ? 'Nichts in diesem Filter.'
              : `Noch nichts in ${this._boardProject()?.name ?? 'diesem Projekt'}.`
            : 'Noch keine Tasks und Pläne. Agenten tragen Tasks mit `codeman agent board …` ein, du legst Pläne mit „＋ Plan“ an.'
        )
      );
    }
    if (nTw) box.append(this._boardErledigtTwGroup(nTw));
  },

  /** Finished cards imported from Taskwarrior: one collapsed group; opening it loads the rows. */
  _boardErledigtTwGroup(n) {
    const b = this._board;
    const key = this._boardProjekt();
    const det = boardEl('details', 'pb-erl-tw');
    det.open = b.erledigtTwOffen === key;
    det.append(boardEl('summary', null, `Erledigt aus Taskwarrior (${n})`));
    const rows = boardEl('div', 'pb-erl-tw-rows');
    det.append(rows);
    det.ontoggle = () => {
      b.erledigtTwOffen = det.open ? key : null;
      if (det.open) this._boardFillErledigtTw(rows, key);
    };
    if (det.open) this._boardFillErledigtTw(rows, key);
    return det;
  },

  async _boardFillErledigtTw(rows, key) {
    const b = this._board;
    if (b.erledigtTw?.key !== key) {
      rows.replaceChildren(boardEl('p', 'pb-note', 'Lädt …'));
      const epoch = b.epoch;
      const d = await this._apiJson(`/api/board/projekt/${encodeURIComponent(key)}/erledigt-tw?limit=200`);
      if (epoch !== b.epoch || !b.open || this._boardProjekt() !== key) return;
      if (!d) {
        rows.replaceChildren(boardEl('p', 'pb-note', 'Konnte nicht geladen werden.'));
        return;
      }
      b.erledigtTw = { key, gesamt: d.gesamt, zeilen: d.zeilen };
    }
    rows.replaceChildren();
    for (const z of b.erledigtTw.zeilen) {
      const btn = boardEl('button', 'pb-pcard pb-erl-tw-row');
      btn.type = 'button';
      btn.setAttribute('aria-current', String(z.task === b.task));
      btn.append(boardEl('span', 'pb-t', z.title));
      const meta = boardEl('span', 'pb-meta');
      if (z.fertig) meta.append(boardEl('span', 'pb-note', `fertig ${boardAge(z.fertig)}`));
      meta.append(boardEl('span', 'pb-mono', z.task.slice(0, 8)));
      btn.append(meta);
      btn.onclick = () => {
        b.task = z.task;
        b.nid = null;
        this._renderBoardList();
        this._loadBoardDetail();
      };
      rows.append(btn);
    }
    if (b.erledigtTw.gesamt > b.erledigtTw.zeilen.length)
      rows.append(boardEl('p', 'pb-note', `die neuesten ${b.erledigtTw.zeilen.length} von ${b.erledigtTw.gesamt}`));
  },

  _boardCurrent() {
    const d = this._board?.detail;
    return d && d.card.task === this._board.task ? d : null;
  },

  _renderBoardHead() {
    const h = document.getElementById('pbHead');
    if (!h) return;
    h.replaceChildren();
    const d = this._boardCurrent();
    if (!d) return;
    const c = d.card;
    h.append(boardEl('h2', null, c.titelJoe?.text || c.title));
    if (c.titelJoe) {
      // Joe's title above, Taskwarrior's (the technical one) small below, with who set the title.
      const sub = boardEl('p', 'pb-tsub', c.title);
      sub.title = `Titel gesetzt von ${c.titelJoe.autor}`;
      sub.append(boardEl('span', 'pb-tby', ` · Titel von ${c.titelJoe.autor}`));
      h.append(sub);
    }
    // The card's own text (`board bearbeiten --text`, BK db786f62): on top, older versions in the history.
    if (c.karte?.text) h.append(boardEl('p', 'pb-karte-text', c.karte.text));
    // F4 and F1 (board-stand-ui.js): the card's newest picture on top, then the block "Stand".
    const kartenBild = this._boardKartenBildEl?.(c);
    if (kartenBild) h.append(kartenBild);
    const standBlock = this._boardStandBlockEl?.(c);
    if (standBlock) h.append(standBlock);
    const acts = boardEl('div', 'pb-actions');
    // Nothing is answered on the card: what waits for Joe is one line that opens "Für dich" at this card.
    const zeile = this._boardWartetKarteEl?.(c.task);
    if (zeile) acts.append(zeile);
    else if (d.flow.nodes.some((n) => n.wartetAufAnfrage)) {
      // Evidence without a request: no buttons, the agent must ask first.
      acts.append(boardEl('span', 'pb-pill', 'wartet auf Abnahme-Anfrage des Agenten'));
    }
    acts.append(this._boardAgentJump(c.owner));
    h.append(acts);
    const sub = boardEl('div', 'pb-sub');
    const draftOnly = c.plan && !c.plan.tw && c.task === c.entwurf;
    sub.append(
      this._boardAgentEl(c.owner, { knopf: true }),
      boardEl('span', 'pb-mono', draftOnly ? `Plan ${c.task} · noch kein Task` : `Taskwarrior ${c.task}`)
    );
    if (c.entwurf && c.entwurf !== c.task) sub.append(boardEl('span', 'pb-mono', `aus Plan ${c.entwurf.slice(0, 8)}`));
    if (c.abt) sub.append(boardEl('span', null, `Abteilung ${c.abt}`));
    const pjs = this._board.list?.projekte ?? [];
    if (pjs.length > 1) sub.append(boardEl('span', null, pjs.find((x) => x.key === c.projekt)?.name ?? c.projekt));
    if (c.twMissing && !draftOnly) sub.append(boardEl('span', 'pb-pill warn', 'nicht in der Taskwarrior-Liste'));
    if (c.joeOk) sub.append(boardEl('span', 'pb-pill tw', 'joe_ok per Login · nur Anzeige, Absicherung ungeprüft'));
    const waits = boardReworkWaits(c);
    if (waits) sub.append(boardEl('span', 'pb-pill warn', waits));
    sub.append(boardEl('span', null, `letzte Änderung vor ${boardAge(c.lastActivity)}`));
    h.append(sub);
    this._boardRenderExtras?.(h, d);
  },

  /**
   * The card's steps as a picture sequence (Zielkarte Stufe 3): every entry in time order with
   * its picture, the agent's sentence for Joe (or the shortened title, marked), then "Jetzt du".
   */
  _renderBoardFlow() {
    const flow = document.getElementById('pbFlow');
    if (!flow) return;
    flow.replaceChildren();
    const d = this._boardCurrent();
    if (!d) return;
    const nodes = d.flow.nodes
      .map((n, i) => ({ n, i }))
      .filter((x) => !x.n.empty)
      .sort((x, y) => (Date.parse(x.n.ts) || 0) - (Date.parse(y.n.ts) || 0) || x.i - y.i)
      .map((x) => x.n);
    const media = this._boardCardMedia?.(nodes, d.card.task) ?? [];
    nodes.forEach((n, k) => {
      if (k) flow.append(boardEl('span', 'pb-pfeilchen', '→'));
      const btn = boardEl('button', 'pb-node pb-sch');
      btn.type = 'button';
      if (n.state) btn.classList.add(n.state);
      if (n.warn) btn.classList.add('warn');
      if (n.id === this._board.nid) btn.classList.add('sel');
      // Pictures and videos as a real preview (board-media-ui.js); the chips list only the rest.
      const shown = this._boardAppendNodeMedia?.(btn, n, d.card.task, media);
      if (!shown) btn.append(boardEl('span', 'pb-sch-ohne', 'kein Bild'));
      const stl = boardEl('span', 'pb-st');
      stl.append(boardEl('span', null, n.anfrage ? 'Abnahme-Anfrage' : BOARD_ST_LABEL[n.station]));
      // D5': an entry of a session that is not the card's owner says who wrote it.
      if (n.fremd) stl.append(boardEl('span', 'pb-pill pb-fremd', n.fremd));
      if (n.ts) stl.append(boardEl('span', 'pb-mono', boardTime(n.ts, false)));
      btn.append(stl);
      // The agent's sentence for Joe (`--joe`); without one the shortened title, marked as such.
      if (n.joe) btn.append(boardEl('span', 'pb-nt', n.joe));
      else {
        const t = boardEl('span', 'pb-nt', boardKurzTitelUi(n.title));
        t.title = n.title;
        btn.append(t, boardEl('span', 'pb-pill', 'kein Satz für Joe'));
      }
      if (n.anfrage) btn.append(boardEl('span', 'pb-nq', n.anfrage.frage));
      const nb = boardEl('span', 'pb-nb');
      const who = n.autor?.name ?? (n.via ? (n.station === 'plan' ? 'Joe' : 'Board-Klick') : null);
      if (who) nb.append(boardEl('span', null, n.via ? `${who} · ${n.via}` : who));
      for (const r of n.refs || []) if (r.art === 'commit') nb.append(boardEl('span', 'pb-mono', r.sha.slice(0, 7)));
      if (n.anhaenge?.length) nb.append(boardEl('span', null, `📎 ${n.anhaenge.length}`));
      const anm = (d.kommentare || []).filter((x) => x.ref === n.id && x.status !== 'erledigt' && !x.notiz).length;
      if (anm) nb.append(boardEl('span', 'pb-anm-n', `💬 ${anm}`));
      if (n.warn) nb.append(boardEl('span', null, `⚠ ${n.warn}`));
      if (n.ersetzt) nb.append(boardEl('span', 'pb-pill', 'ersetzt'));
      if (n.zurueckgezogen) nb.append(boardEl('span', 'pb-pill', 'zurückgezogen'));
      if (n.neuSeitAnfrage) nb.append(boardEl('span', 'pb-pill wait', 'neu seit Anfrage'));
      if (n.fixSeitAnfrage) nb.append(boardEl('span', 'pb-pill warn', 'Fix nach der Anfrage'));
      for (const ub of [n.joeUebersteuert, n.anfrage?.uebersteuert]) {
        if (!ub?.length) continue;
        const f = boardEl('span', 'pb-pill warn', '⚑ Prüfer übersteuert');
        f.title = `Beanstandet: ${ub.join(', ')}`;
        nb.append(f);
      }
      if (nb.childNodes.length) btn.append(nb);
      const files = (n.refs || []).filter(
        (r) =>
          r.art === 'datei' &&
          !(shown && (['bild', 'video'].includes(boardFileKind(r.pfad)) || r.kopie?.mime?.startsWith('image/')))
      );
      if (files.length) {
        const m = boardEl('span', 'pb-mini');
        files.slice(0, 3).forEach((f) => m.append(boardEl('span', `pb-thumb ${boardFileKind(f.pfad)}`)));
        btn.append(m);
      }
      btn.setAttribute('aria-label', `${BOARD_ST_LABEL[n.station]}: ${n.joe || n.title}`);
      btn.onclick = () => {
        this._board.nid = n.id;
        this._renderBoardFlow();
        this._renderBoardDetail();
        this._boardRenderComments?.();
      };
      flow.append(btn);
    });
    if (nodes.length) flow.append(boardEl('span', 'pb-pfeilchen', '→'));
    flow.append(this._boardJetztEl(d));
  },

  /** Last tile of the sequence: what happens now, and whether it is Joe's turn. */
  _boardJetztEl(d) {
    const c = d.card;
    const listed = this._board.list?.cards?.find((x) => x.task === c.task);
    const wartet = listed?.wartet ?? null;
    const w = d.flow.nodes.find((n) => n.state === 'wait');
    const du = !!(wartet || w);
    const box = boardEl('div', `pb-sch du${du ? ' joe' : ''}`);
    box.append(boardEl('span', 'pb-st', du ? 'Jetzt du' : 'Jetzt'));
    let text;
    if (wartet?.art === 'entscheidung') text = `Entscheidung: ${wartet.text}`;
    else if (w) text = w.anfrage ? w.anfrage.frage : 'Abnehmen oder nachbessern.';
    else if (wartet) text = wartet.text;
    else if (d.flow.nodes.some((n) => n.wartetAufAnfrage))
      text = 'Der Beleg ist da, der Agent muss noch um Abnahme bitten.';
    else if (c.category === 'ok') text = 'Abgenommen. Hier ist nichts mehr zu tun.';
    else if (c.category === 'stuck') text = `Seit ${boardAge(c.lastActivity)} nichts Neues. Beim Agenten nachfragen.`;
    else if (c.category === 'plan') text = 'Ein Plan, noch kein Task.';
    else text = 'Der Agent arbeitet daran.';
    box.append(boardEl('p', 'pb-nt', text));
    // Only a card the "Für dich" queue holds (the list's `wartet`), else the jump lands elsewhere.
    if (du && this._boardSetView && (this._boardFuerQueue?.() ?? []).some((x) => x.task === c.task)) {
      const go = boardEl('button', 'pb-btn primary', 'In „Für dich“ öffnen');
      go.type = 'button';
      go.onclick = () => this._boardFuerOeffnen({ task: c.task });
      box.append(go);
    }
    return box;
  },

  _renderBoardDetail() {
    const box = document.getElementById('pbDetail');
    if (!box) return;
    box.replaceChildren();
    const d = this._boardCurrent();
    if (!d) {
      box.append(boardEl('p', 'pb-note', this._board.list ? 'Nichts gewählt.' : 'Lädt …'));
      return;
    }
    const c = d.card;
    const n = d.flow.nodes.find((x) => x.id === this._board.nid) || d.flow.nodes[0];
    if (!n) return;
    if (n.station === 'plan' && this._boardRenderPlanDetail) {
      this._boardRenderPlanDetail(box, d, n);
      return;
    }
    box.append(
      boardEl(
        'div',
        'pb-panel-h',
        `${n.anfrage ? 'Abnahme-Anfrage' : BOARD_ST_LABEL[n.station]} · ${c.titelJoe?.text || c.title}`
      )
    );
    if (n.anfrage) this._boardRenderAnfrage(box, d, n);
    else {
      box.append(boardEl('h3', null, n.title));
      if (n.text) box.append(boardEl('p', 'pb-text', n.text));
      // A rework: the entry holds only Joe's words (Kleinpaket A); the verdicts of the request it answered stay beside them.
      if (n.title === 'Nachbessern') {
        if (n.grundQuelle === 'pruefpunkte')
          box.append(boardEl('p', 'pb-note pb-nur-pruef', '(nur Prüfpunkte, kein eigener Text)'));
        const anfrageKnoten = n.anfrageId ? d.flow.nodes.find((x) => x.id === n.anfrageId) : null;
        if (anfrageKnoten?.pruefpunkte?.length && typeof boardPruefEl === 'function')
          box.append(boardPruefEl(anfrageKnoten, null));
      }
    }
    const kv = boardEl('dl', 'pb-kv');
    const row = (k, v) => {
      kv.append(boardEl('dt', null, k), boardEl('dd', null, v));
    };
    if (n.autor)
      row('Von', `${n.autor.name}${n.autor.host ? ` (${n.autor.host})` : ''} · Session ${n.autor.session.slice(0, 8)}`);
    else if (n.via) row('Von', n.via);
    if (n.ts) row('Zeit', boardTime(n.ts, true));
    // Codeman has no password: the board's header marks the origin, a curl call can copy it.
    if (n.klick) {
      // Same wording as board-leitplanke.ts herkunftText(): API calls and local ones show red.
      const api = n.klick !== 'browser-ui';
      const rot = api || n.klickWeg === 'lokal';
      const text = api
        ? 'direkter API-Aufruf (ohne Board-Kennung)'
        : n.klickWeg === 'domain'
          ? 'Oberfläche über Domain (Angabe, kein Beweis)'
          : n.klickWeg === 'lokal'
            ? 'Oberfläche, lokal (Angabe, kein Beweis)'
            : 'Board im Browser (Angabe, kein Beweis)';
      row('Herkunft', text);
      if (rot) kv.lastChild.classList.add('pb-herkunft-rot');
    }
    row('Task', c.task);
    box.append(kv);

    // A request shows its pictures big above; its file paths are technique, not repeated here.
    const refs = n.anfrage ? [] : n.refs || [];
    if (refs.length) {
      const r = boardEl('div', 'pb-refs');
      for (const f of refs) {
        if (f.art === 'commit') {
          r.append(boardEl('span', 'pb-commit', `${f.repo ? `${f.repo} · ` : ''}${f.sha}`));
          continue;
        }
        if (f.kopie?.mime?.startsWith('image/') && (typeof f.pfad !== 'string' || !n.autor)) {
          // Joe's own picture (a click entry has no agent author; the server keeps its store path for
          // the agent): a small preview of the board's copy, a click opens the lightbox.
          const pic = this._boardBildRefs?.(c.task, [f]);
          if (pic) r.append(pic);
          continue;
        }
        const w = boardEl('button', 'pb-file');
        w.type = 'button';
        w.append(
          boardEl('span', `pb-thumb big ${boardFileKind(f.pfad)}`),
          boardEl('span', 'pb-cap', `${f.host}:${f.pfad}`)
        );
        const sid = n.autor?.session && this.sessions?.has?.(n.autor.session) ? n.autor.session : null;
        if (f.kopie && this._boardOpenKopie) {
          // The board keeps a copy (as at entry time): viewable even when the session is gone.
          w.title = 'Im Board gespeicherte Kopie groß ansehen';
          w.onclick = () => this._boardOpenKopie(n, f);
        } else if (sid) {
          w.title = 'In der Datei-Vorschau öffnen';
          w.onclick = () => this.openFilePreview(f.pfad, sid);
        } else {
          w.disabled = true;
          w.title = 'Die Session des Autors gibt es nicht mehr: Vorschau nicht möglich';
        }
        r.append(w);
      }
      box.append(r);
    }

    if (n.autor) box.append(boardEl('p', 'pb-note', 'Agenten-Eintrag. Zählt nie als Joes Wort.'));
    if (n.state === 'ok') {
      box.append(boardEl('p', 'pb-note src', 'Board-Abnahme. Merge main, Play und Löschen nur an der Konsole.'));
    }
    if (n.state === 'bad')
      box.append(
        boardEl('p', 'pb-note src', 'Nachbessern per Board-Klick. Der Grund ging als Mailbox-Post an den Zuständigen.')
      );
    if (c.joeOk && n.station === 'abnahme' && n.state !== 'ok')
      box.append(
        boardEl(
          'p',
          'pb-note src',
          'Haken joe_ok in Taskwarrior: nur Anzeige, entscheidet nichts, bis die Absicherung der Taskwarrior-App auf Albus geprüft ist.'
        )
      );
    if (c.joeOk && n.state === 'ok')
      box.append(boardEl('p', 'pb-note', 'Zusätzlich in Taskwarrior per Login bestätigt (joe_ok, nur Anzeige).'));

    if (d.flow.notes.length) {
      box.append(boardEl('div', 'pb-panel-h', `Notizen (${d.flow.notes.length})`));
      for (const e of d.flow.notes.slice(-5)) {
        box.append(boardEl('p', 'pb-note', `${boardTime(e.ts, true)} · ${e.autor?.name ?? '?'}: ${e.text}`));
      }
    }
  },

  /** An approval request in the detail pane: what changes, the question, the pictures big, technique small. */
  _boardRenderAnfrage(box, d, n) {
    const a = n.anfrage;
    box.append(boardEl('p', 'pb-alabel', 'Was ändert sich für dich'), boardEl('h3', null, a.aenderung));
    box.append(boardEl('p', 'pb-alabel', 'Was du tun sollst'), boardEl('p', 'pb-frage', a.frage));
    if (n.ersetzt)
      box.append(boardEl('p', 'pb-note', 'Ersetzt durch eine neuere Anfrage. Die Knöpfe gelten der neuesten.'));
    if (n.zurueckgezogen)
      box.append(
        boardEl(
          'p',
          'pb-note',
          `Zurückgezogen von ${n.zurueckgezogen.von ?? 'einer Session'}: ${n.zurueckgezogen.grund}. Hier ist nichts mehr zu tun.`
        )
      );
    if (n.fixSeitAnfrage)
      box.append(
        boardEl(
          'p',
          'pb-note',
          'Nach dieser Anfrage hat der Agent noch etwas geändert. Die Bilder zeigen vielleicht den alten Stand.'
        )
      );
    const media = a.teile?.length ? [] : (this._boardNodeMedia?.(n, d.card.task) ?? []);
    if (a.teile?.length)
      box.append(
        boardTeileEl(d.card.task, a.teile, n.refs, (list, k) => this._boardOpenLightbox?.(list, k), undefined, {
          fehlt: !(a.commit || a.ohneStand || a.stand),
        })
      );
    if (media.length) {
      const all = this._boardCardMedia(d.flow.nodes, d.card.task);
      const g = boardEl('div', 'pb-abig');
      media.forEach((m, k) => {
        const el = boardEl(m.kind === 'video' ? 'video' : 'img', 'pb-abig-m');
        if (m.kind === 'video') {
          el.controls = true;
          el.muted = true;
          el.playsInline = true;
          el.preload = 'metadata';
        } else {
          el.alt = m.name;
          el.setAttribute('loading', 'lazy');
          el.tabIndex = 0;
          el.setAttribute('role', 'button');
          const open = () => {
            const at = all.findIndex((x) => x.nid === n.id && x.k === k);
            this._boardOpenLightbox?.(all, Math.max(0, at));
          };
          el.onclick = open;
          el.onkeydown = (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              open();
            }
          };
        }
        el.src = m.src;
        g.append(el);
      });
      box.append(g);
    }
    // Check points (board-pruef-ui.js): only read here; Joe judges them in "Für dich".
    if (n.pruefpunkte?.length && this._boardPruefFuer) box.append(this._boardPruefFuer(d, n, { nurLesen: true }));
    if (typeof boardCommitEl === 'function') box.append(boardCommitEl(a.commit, a.ohneStand, a.stand, n.refs));
    // The state of each picture that has one of its own (a sidecar, --stand ...); a request's pictures are held by its own line above.
    if (typeof boardBilderStandEl === 'function' && !(a.teile && a.teile.length)) {
      const bs = boardBilderStandEl(n.refs, { fehlt: !(a.commit || a.ohneStand || a.stand) });
      if (bs) box.append(bs);
    }
    if (a.technik) box.append(boardEl('p', 'pb-technik', `Technik: ${a.technik}`));
    if (a.uebersteuert?.length)
      box.append(boardEl('p', 'pb-note warn', `⚑ Prüfer übersteuert, beanstandet: ${a.uebersteuert.join(', ')}`));
  },

  _boardArmConfirm(btn, fn) {
    let armed = false;
    let timer;
    btn.onclick = () => {
      if (!armed) {
        armed = true;
        btn.classList.add('confirm');
        btn.textContent = 'Wirklich abnehmen? Tippen = ja';
        timer = setTimeout(() => {
          armed = false;
          btn.classList.remove('confirm');
          btn.textContent = 'Abnehmen';
        }, 4000);
      } else {
        clearTimeout(timer);
        btn.disabled = true;
        fn();
      }
    };
  },

  /** `opt.nurPruefpunkte`: the field was empty, the reason comes from the verdicts (a check only; the server decides by `text`). */
  async _boardClick(art, ort, text, bilder, opt = {}) {
    const b = this._board;
    const task = b?.task;
    if (!task) return;
    // A decision answers the request on screen: the server refuses it if a newer one arrived.
    const anfrage = this._boardCurrent()?.flow.waitNodeId || undefined;
    let res;
    try {
      res = await fetch(`/api/board/${encodeURIComponent(task)}/klick`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Codeman-Board-Ui': '1' },
        body: JSON.stringify({
          art,
          ort,
          ...(text ? { text } : {}),
          ...(anfrage ? { anfrage } : {}),
          ...(bilder?.length ? { bilder } : {}),
          ...(art === 'nachbessern' && opt.nurPruefpunkte ? { nurPruefpunkte: true } : {}),
        }),
      });
    } catch {
      res = null;
    }
    let body = null;
    try {
      body = res ? await res.json() : null;
    } catch {
      body = null;
    }
    if (!res || !res.ok || !body?.success) {
      this._boardToast(`Nicht gespeichert: ${body?.error || 'Server nicht erreichbar'}`);
      this._renderBoard();
      return false;
    }
    const owner = b.detail?.card.owner?.name ?? 'den Zuständigen';
    if (art === 'abnahme') this._boardToast('Abgenommen.');
    else if (body.data.cc?.ok) this._boardToast(`Zurück an ${owner}. Owner nicht wach: Kopie an den Koordinator.`);
    else if (body.data.posted?.ok) this._boardToast(`Zurück an ${owner}. Der Grund steht in der Mailbox.`);
    else this._boardToast('Nachbessern gespeichert. Kein Mailbox-Post: keine passende Codeman-Session.');
    b.nid = null;
    await this.loadBoard();
    return true;
  },

  _boardToast(msg) {
    const t = document.getElementById('pbToast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(this._boardToastT);
    this._boardToastT = setTimeout(() => {
      t.hidden = true;
    }, 3800);
  },
});

// Boot: apply the per-device switch once the DOM (header button, settings chip) exists; at /board…
// the board opens right away.
document.addEventListener('DOMContentLoaded', () => {
  window.app?.applyBoardVisibility?.();
  window.app?._boardAusAdresse?.();
});
