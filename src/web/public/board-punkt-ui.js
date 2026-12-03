/**
 * @fileoverview Plan Board "Punkt-Seite" (vertrag-punktseite.md §2, §6, §7, §13; Teil P2; downstream,
 * Randalix fork; see board-baum-ui.js).
 *
 * A click on a point's row in the tree opens its page in place of the tree list (`b.baum.seite`), the
 * tree's state (open, sel, hist, scroll, focus) untouched: head with crumbs and ‹ › siblings, numbers,
 * the "Verwalten" bar, a jump bar on the left (chips on a phone) and the sections from the GETs the board
 * already has: Jetzt wichtig, Steckbrief, Unterpunkte, Karten, Fragen und Entscheidungen, Bezüge und
 * Wege, Chat (placeholder), Wer darf was. The history section with filters and the hints come with P3.
 *
 * Address `#/p/<key>[/<abschnitt>]` (pushState on open, replaceState for a sibling); back by "← Baum",
 * Esc, a crumb to the project, or the browser's back. The last opened row stays orange.
 *
 * Every button calls an existing write path with today's rights (§6); no merge, play, delete or
 * acceptance here. Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime, boardAge, _boardAgentEl), board-baum-ui.js (BAUM_ART,
 *   BAUM_STAND, BAUM_HERKUNFT, _boardBaumSelect, _boardBaumSelected), board-steckbrief-ui.js
 *   (_boardSteckbriefEl), board-thema-ui.js (_boardFragen, BOARD_VERLAUF_ARTEN), board-baum-neu-ui.js
 *   (_boardBaumNeuKnoepfe), board-baum-bezug-ui.js (_boardBaumBezugEl), board-wege-ui.js (_boardWegStart),
 *   board-punkt-verlauf-ui.js (_boardPunktKopf: head and numbers), board-plan-ui.js (boardPost)
 * @loadorder after board-plus-ui.js
 */

const PUNKT_SEITE_KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const PUNKT_SEITE_HASH_RE = /^#\/p\/([^/]+)(?:\/([a-z][a-z0-9-]{0,31}))?$/;
const PUNKT_SEITE_ABSCHNITTE = [
  ['jetzt', 'Jetzt wichtig'],
  ['steckbrief', 'Steckbrief'],
  ['unterpunkte', 'Unterpunkte'],
  ['karten', 'Karten'],
  ['fragen', 'Fragen und Entscheidungen'],
  ['bezuege', 'Bezüge und Wege'],
  ['verlauf', 'Verlauf'],
  ['chat', 'Chat'],
  ['rechte', 'Wer darf was'],
];
/** §6, shown as it stands (no rights are derived from it). */
const PUNKT_SEITE_RECHTE = [
  ['Stimmt so', 'nur Joe im Browser, bei einem Thema mit Text'],
  ['+ Unterpunkt', 'Joe, der Koordinator, die Leitung des Bereichs'],
  ['+ Bezug, Vorschlag ✓/✕', 'wie im Baum; „ersetzt“ bestätigen nur Joe oder der Koordinator'],
  ['+ Aufgabe', 'wie „Neue Karte“, mit diesem Punkt vorbelegt'],
  ['Frage beantworten', 'Joe, an der Karte'],
  ['Felder, Bilder', 'Sessions über meilenstein-info (hier kein Knopf)'],
  ['Merge, Play, Löschen, Abnahme', 'nie auf dieser Seite; Abnahme im Karten-Detail'],
];

/** The page's key from an address fragment, or null (wrong form, bad escape, not a point key). */
function boardPunktAusHash(hash) {
  const m = PUNKT_SEITE_HASH_RE.exec(hash || '');
  if (!m) return null;
  let key;
  try {
    key = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return PUNKT_SEITE_KEY_RE.test(key) ? { key, abschnitt: m[2] ?? null } : null;
}

Object.assign(CodemanApp.prototype, {
  // ── Open / close ───────────────────────────────────────────────────────

  /** The tree row of point `key` (its main row), or null. */
  _boardPunktZeile(key) {
    const s = this._board?.baum;
    const k = s?.idx?.byId.get(`punkt:${key}`);
    return k ? s.idx.byKey.get(k) : null;
  },

  /**
   * Open the page of point `key`. `opt.weg`: 'push' (a new history entry, default), 'replace' (a sibling,
   * a crumb) or 'none' (popstate, the address already says so).
   */
  _boardPunktOeffnen(key, opt = {}) {
    const b = this._board;
    const s = b?.baum;
    if (!s?.idx) return false;
    const hit = PUNKT_SEITE_KEY_RE.test(key) ? this._boardPunktZeile(key) : null;
    if (!hit) {
      this._boardSteckbriefFruehVerwerfen?.(key);
      this._boardToast?.(`Den Punkt ${key} gibt es im Baum nicht.`);
      this._boardPunktAdresse(null, 'replace');
      return false;
    }
    if (!s.seite) s.scroll = document.querySelector('#pbBaum .pb-baum-list')?.scrollTop ?? s.scroll ?? 0;
    // Selected and marked in the tree (orange until the next selection), the profile data loads.
    clearTimeout(s.markT);
    s.sel = hit.node.key;
    s.focus = hit.node.key;
    s.mark = hit.node.key;
    const gleich = s.seite?.key === key;
    s.seite = {
      key,
      abschnitt: opt.abschnitt ?? null,
      zuletzt: gleich ? s.seite.zuletzt : undefined,
      verlauf: gleich ? s.seite.verlauf : undefined,
    };
    this._boardBaumSelected(false);
    // `?m=` (B9) written for THIS page opening only; the first map of this level uses it (board-levelkarte-ui.js).
    if (Number.isFinite(opt.m) && typeof boardLkAdresseFrei === 'function') boardLkAdresseFrei();
    this._boardPunktAdresse(key, opt.weg ?? 'push', opt.abschnitt, opt.m);
    this._boardPunktLaden();
    this._renderBoard();
    if (!gleich) document.querySelector('.pb-ps-main')?.scrollTo?.(0, 0);
    if (opt.abschnitt) queueMicrotask(() => this._boardPunktSpringe(opt.abschnitt));
    return true;
  },

  /** Back to the tree: open/sel/scroll as they were, the row stays marked. */
  _boardPunktSchliessen(opt = {}) {
    const s = this._board?.baum;
    if (!s?.seite) return;
    // The page is closed: its profile's watchdog and request end with it (no retry for a page nobody sees).
    this._boardSteckbriefStop?.(this._board.steckbrief);
    s.seite = null;
    s.scrollZurueck = s.scroll ?? 0;
    s.scrollTo = null;
    if (!opt.vonAdresse) this._boardPunktAdresse(null, 'replace');
    this._renderBoard();
  },

  /** The address while the page is open; null clears `#/p/…` (the rest of the address stays). */
  _boardPunktAdresse(key, weg, abschnitt, m) {
    if (weg === 'none' || typeof history === 'undefined') return;
    // `?m=<metres>` (B9) belongs to the level page it was written for: another page never carries it along.
    let such = location.search;
    try {
      const q = new URLSearchParams(such);
      if (q.has('m')) {
        q.delete('m');
        such = q.toString() ? `?${q.toString()}` : '';
      }
    } catch {
      /* keep the query as it is */
    }
    // The metre of a jump into a level page (C3f): `?m=` goes along with this opening, never with another page.
    if (key && Number.isFinite(m)) {
      try {
        const q = new URLSearchParams(such);
        q.set('m', String(Math.round(m)));
        such = `?${q.toString()}`;
      } catch {
        /* keep the query as it is */
      }
    }
    const ohne = `${location.pathname}${such}`;
    const url = key ? `${ohne}#/p/${encodeURIComponent(key)}${abschnitt ? `/${abschnitt}` : ''}` : ohne;
    if (!key && !location.hash.startsWith('#/p/')) return;
    if (weg === 'push') history.pushState(null, '', url);
    else history.replaceState(null, '', url);
  },

  /** popstate: the hash decides (the path bar sets replaceState(null), so history.state says nothing). */
  _boardPunktPop() {
    const b = this._board;
    if (!b?.open || b.view !== 'baum') return;
    const ziel = boardPunktAusHash(location.hash);
    if (ziel) this._boardPunktOeffnen(ziel.key, { weg: 'none', abschnitt: ziel.abschnitt });
    else if (b.baum?.seite) this._boardPunktSchliessen({ vonAdresse: true });
  },

  /** On load: `#/p/<key>` opens the board, the tree and then the page (not in a solo window). */
  _boardPunktStart() {
    if (!this._boardPunktPopH) {
      this._boardPunktPopH = () => this._boardPunktPop();
      window.addEventListener('popstate', this._boardPunktPopH);
    }
    if (this.isSoloWindow) return;
    const ziel = boardPunktAusHash(location.hash);
    if (!ziel || !(this._boardEnabledOverride ?? this.isBoardEnabled?.())) return;
    if (!this._board?.open) this.openBoard();
    const b = this._board;
    b.view = 'baum';
    b.punktWartet = ziel;
    // The profile does not wait for the tree: asked for now, the tree's selection finds it running.
    this._boardSteckbriefFrueh?.(ziel.key);
    this._boardBaumLoad?.();
  },

  /** After the tree has loaded: a waiting address opens; an open page reloads its own bits. */
  _boardPunktNachBaum() {
    const b = this._board;
    const s = b?.baum;
    if (!s?.idx) return;
    if (b.punktWartet) {
      const z = b.punktWartet;
      b.punktWartet = null;
      this._boardPunktOeffnen(z.key, { weg: 'none', abschnitt: z.abschnitt });
      return;
    }
    if (s.seite) {
      if (!this._boardPunktZeile(s.seite.key)) {
        this._boardToast?.('Diesen Punkt gibt es nicht mehr.');
        this._boardPunktSchliessen();
        return;
      }
      this._boardPunktLaden();
    }
  },

  /** What the page reads besides the tree: its history, the hints and the place (board-punkt-verlauf-ui.js). */
  _boardPunktLaden() {
    return this._boardPunktVerlaufLaden?.();
  },

  // ── Keys ───────────────────────────────────────────────────────────────

  /** Keys while the page is open: Esc back, Alt+←/→ siblings. Text fields keep their keys. */
  _boardPunktKeys(ev) {
    const t = ev.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
    if (ev.key === 'Escape' && !ev.altKey && !ev.ctrlKey && !ev.metaKey) {
      this._boardPunktSchliessen();
      return true;
    }
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault?.();
      this._boardPunktGeschwister(ev.key === 'ArrowLeft' ? -1 : 1);
      return true;
    }
    return false;
  },

  /** The points beside this one, in the order of the tree GET (folders and ↗ rows skipped). */
  _boardPunktNachbarn(key) {
    const s = this._board.baum;
    const hit = this._boardPunktZeile(key);
    if (!hit) return { liste: [], i: -1 };
    const kinder = hit.parent ? hit.parent.kinder : s.data.wurzeln;
    const liste = kinder.filter((k) => k.id.startsWith('punkt:') && k.haupt !== false);
    return { liste, i: liste.findIndex((k) => k.key === hit.node.key) };
  },

  _boardPunktGeschwister(d) {
    const s = this._board.baum;
    if (!s?.seite) return;
    const { liste, i } = this._boardPunktNachbarn(s.seite.key);
    const n = liste[i + d];
    if (n) this._boardPunktOeffnen(n.id.slice(6), { weg: 'replace' });
  },

  _boardPunktSpringe(abschnitt) {
    // An old address to the Steckbrief lands on the fields on a page built from blocks (board-seite-ui.js).
    if (abschnitt === 'steckbrief' && document.getElementById('pbPs-merkmale')) abschnitt = 'merkmale';
    const el = document.getElementById(`pbPs-${abschnitt}`);
    // A section inside a closed "Mehr" of a level page: open it first, or there is nothing to scroll to.
    const zu = el?.closest?.('details');
    if (zu && !zu.open) zu.open = true;
    el?.scrollIntoView?.({ block: 'start' });
    const s = this._board?.baum?.seite;
    if (s) s.abschnitt = abschnitt;
  },

  // ── Page ───────────────────────────────────────────────────────────────

  /** Renders the page into the tree box (called by _boardRenderBaum while `seite` is set). */
  _boardPunktRender(box) {
    const b = this._board;
    const s = b.baum;
    const hit = this._boardPunktZeile(s.seite.key);
    if (!hit) {
      box.replaceChildren(boardEl('p', 'pb-note', 'Lädt …'));
      return true;
    }
    const n = hit.node;
    const alt = box.querySelector('.pb-ps-main');
    const scroll = alt?.scrollTop ?? 0;
    const offen = new Set([...(box.querySelectorAll('.pb-ps details[open]') ?? [])].map((x) => x.dataset.ps));
    // The search line stays (hidden, its text kept for the way back); everything else is the page.
    for (const el of box.querySelectorAll(':scope > :not(.pb-baum-tb)')) el.remove();
    const tb = box.querySelector(':scope > .pb-baum-tb');
    if (tb) tb.hidden = true;
    box.classList.remove('panel-offen');
    box.classList.add('pb-ps-offen');
    const seite = boardEl('div', 'pb-ps');
    seite.dataset.key = s.seite.key;
    seite.append(this._boardPunktKopf(n, hit));
    // A collection point with levels under it (board-levelkonzept-ui.js): a plain overview of them, no jump bar.
    const sammel = this._boardLevelSammelBau?.(n, hit, offen);
    if (sammel) {
      seite.append(sammel);
      box.append(seite);
      for (const det of seite.querySelectorAll('details')) if (offen.has(det.dataset.ps)) det.open = true;
      sammel.scrollTop = scroll;
      return true;
    }
    // A milestone with an area, and a level point `lv-NN`: the page is built from blocks (board-seite-ui.js, G1): the area's
    // `seite`, the level page for a level point, else the standard page.
    const bs = this._boardSeiteBau?.(n, hit, s.seite.abschnitt);
    if (bs) {
      seite.append(bs.leib);
      box.append(seite);
      for (const det of seite.querySelectorAll('details')) if (offen.has(det.dataset.ps)) det.open = true;
      bs.main.scrollTop = scroll;
      // One column (the level page): no jump bar, nothing to observe.
      if (bs.nav) this._boardPunktBeobachte(bs.main, bs.nav);
      return true;
    }
    const nav = boardEl('nav', 'pb-ps-nav');
    nav.setAttribute('aria-label', 'Abschnitte');
    const main = boardEl('div', 'pb-ps-main');
    const zahlen = {};
    for (const [id, titel] of PUNKT_SEITE_ABSCHNITTE) {
      const sec = boardEl('section', 'pb-ps-sec');
      sec.id = `pbPs-${id}`;
      sec.dataset.ps = id;
      const h = boardEl('h2', null, titel);
      sec.append(h);
      zahlen[id] = this[`_boardPunkt_${id}`](sec, n) ?? null;
      if (zahlen[id] != null) h.append(boardEl('span', 'pb-ps-n', ` ${zahlen[id]}`));
      main.append(sec);
    }
    for (const [id, titel] of PUNKT_SEITE_ABSCHNITTE) {
      const a = boardEl('button', 'pb-ps-sprung', titel);
      a.type = 'button';
      a.dataset.ps = id;
      if (zahlen[id]) a.append(boardEl('span', 'pb-ps-n', String(zahlen[id])));
      if (s.seite.abschnitt === id) a.classList.add('aktiv');
      a.onclick = () => this._boardPunktSpringe(id);
      nav.append(a);
    }
    const leib = boardEl('div', 'pb-ps-leib');
    leib.append(nav, main);
    seite.append(leib);
    box.append(seite);
    for (const det of seite.querySelectorAll('details')) if (offen.has(det.dataset.ps)) det.open = true;
    main.scrollTop = scroll;
    this._boardPunktBeobachte(main, nav);
    return true;
  },

  /** The jump bar marks the section in view (no observer in old browsers or tests: no marking). */
  _boardPunktBeobachte(main, nav) {
    this._boardPunktObs?.disconnect?.();
    if (typeof IntersectionObserver === 'undefined') return;
    this._boardPunktObs = new IntersectionObserver(
      (es) => {
        const sichtbar = es.filter((e) => e.isIntersecting).map((e) => e.target.dataset.ps);
        if (!sichtbar.length) return;
        const s = this._board?.baum?.seite;
        if (s) s.abschnitt = sichtbar[0];
        for (const a of nav.querySelectorAll('.pb-ps-sprung'))
          a.classList.toggle('aktiv', a.dataset.ps === sichtbar[0]);
      },
      { root: main, rootMargin: '0px 0px -60% 0px' }
    );
    for (const sec of main.querySelectorAll('.pb-ps-sec')) this._boardPunktObs.observe(sec);
  },

  /** The cards at this point in the tree (own and relation rows, finished groups unfolded). */
  _boardPunktKarten(n) {
    const out = [];
    const walk = (k) => {
      for (const c of k.kinder) {
        if (c.art === 'karte') out.push(c);
        else if (c.art === 'gruppe') walk(c);
      }
    };
    walk(n);
    return out;
  },

  /**
   * Cards of the ancestors by meaning (§5, §13): a card at S counts, marked, for every point below S.
   * Up to the area (the area and the project do not count); a folder has no cards and is passed: a point
   * in a folder goes on at the point it belongs to (its ↗ row), else at the folder's parent. Never by key.
   */
  _boardPunktSammel(hit) {
    const s = this._board.baum;
    const out = [];
    const gesehen = new Set();
    const eltern = (h) => {
      const p = h?.parent;
      if (!p || p.art !== 'ordner') return p ?? null;
      for (const { node, parent } of s.idx.byKey.values())
        if (node.art === 'verweis' && node.ziel === h.node.id && parent?.id.startsWith('punkt:')) return parent;
      return p;
    };
    for (let p = eltern(hit); p && p.art !== 'bereich' && !gesehen.has(p.key); ) {
      gesehen.add(p.key);
      if (p.id.startsWith('punkt:')) for (const k of this._boardPunktKarten(p)) out.push({ k, ueber: p });
      const ph = s.idx.byKey.get(p.key);
      p = p.art === 'ordner' ? (ph?.parent ?? null) : eltern(ph);
    }
    return out;
  },

  // ── Sections (each appends to its section and returns its number, or null) ──

  _boardPunkt_jetzt(sec, n) {
    const b = this._board;
    const cards = new Map((b.list?.cards || []).map((c) => [c.task, c]));
    const punkte = [];
    for (const e of this._boardFragen?.(`punkt:${n.id.slice(6)}`)?.liste || [])
      if (!e.antwort) punkte.push({ text: `Offene Frage: ${e.frage ?? String(e.id).slice(0, 8)}`, task: e.task });
    for (const k of this._boardPunktKarten(n)) {
      const c = cards.get(k.id.slice(6));
      if (c?.category === 'wait') punkte.push({ text: `Karte „${k.name}“ wartet auf dich`, task: c.task });
      if (c?.category === 'stuck') punkte.push({ text: `Karte „${k.name}“ hängt`, task: c.task });
    }
    // "veraltet?" about the whole point: one hint here, the fields get a small "?" (§4).
    for (const h of this._boardPunktVeraltetPunktweit?.() ?? []) punkte.push({ ...h, hinweis: true });
    if (!punkte.length) {
      sec.append(boardEl('p', 'pb-note', 'Nichts wartet auf dich.'));
      return null;
    }
    for (const p of punkte) {
      const row = boardEl('button', `pb-ps-wichtig${p.hinweis ? ' pb-ps-veraltet-punkt' : ''}`, p.text);
      row.type = 'button';
      if (p.task) row.onclick = () => this._boardPunktZurKarte(p.task);
      else if (p.hinweis) row.onclick = () => this._boardPunktSpringe('steckbrief');
      else row.disabled = true;
      sec.append(row);
    }
    return punkte.length;
  },

  _boardPunkt_steckbrief(sec, n) {
    const b = this._board;
    if (!((n.art === 'meilenstein' || n.thema) && b.steckbrief && this._boardSteckbriefEl)) {
      sec.append(
        boardEl('p', 'pb-note', 'Einen Steckbrief haben Meilensteine und Themen. Dieser Punkt hat noch keinen.')
      );
      return null;
    }
    // The existing renderer (no second one): the panel without its frame and ✕.
    const wrap = this._boardSteckbriefEl();
    const sb = wrap.querySelector('.pb-sb') ?? wrap;
    sb.removeAttribute('role');
    sb.removeAttribute('aria-modal');
    sb.classList.add('pb-ps-sb');
    this._boardPunktVeraltetFelder?.(sb);
    sec.append(sb);
    return null;
  },

  /**
   * `opt` (page builder, board-seite-ui.js; without it everything is as before): `nur` 'meilensteine' | 'ohne-meilensteine'
   * narrows the children, `stand` adds the state pill, `leerWeg` leaves out the "none" note (the block drops the section).
   */
  _boardPunkt_unterpunkte(sec, n, opt = {}) {
    let kinder = n.kinder.filter((k) => k.id.startsWith('punkt:') && k.haupt !== false);
    if (opt.nur === 'meilensteine') kinder = kinder.filter((k) => k.art === 'meilenstein');
    else if (opt.nur === 'ohne-meilensteine') kinder = kinder.filter((k) => k.art !== 'meilenstein');
    if (!kinder.length && !opt.leerWeg) sec.append(boardEl('p', 'pb-note', 'Keine Unterpunkte.'));
    const ul = boardEl('ul', 'pb-ps-liste');
    for (const k of kinder) {
      const li = boardEl('li');
      const a = boardEl('button', 'pb-btn pb-ps-zeile-k');
      a.type = 'button';
      a.append(boardEl('span', 'pb-baum-art', k.artName ?? BAUM_ART[k.art] ?? ''), boardEl('span', null, ` ${k.name}`));
      if (k.zaehler?.offen || k.zaehler?.erledigt)
        a.append(boardEl('small', 'pb-mono', ` ${k.zaehler.offen} offen · ${k.zaehler.erledigt} erledigt`));
      if (opt.stand && k.status) a.append(boardEl('span', `pb-pill${k.status === 'fertig' ? ' ok' : ''}`, k.status));
      a.onclick = () => this._boardPunktOeffnen(k.id.slice(6));
      li.append(a);
      ul.append(li);
    }
    if (kinder.length) sec.append(ul);
    return kinder.length;
  },

  _boardPunkt_karten(sec, n) {
    const b = this._board;
    const eigene = this._boardPunktKarten(n);
    const ids = new Set(eigene.map((k) => k.id));
    const sammel = this._boardPunktSammel(this._boardPunktZeile(n.id.slice(6))).filter(
      (x) => !ids.has(x.k.id) && ids.add(x.k.id)
    );
    const karten = [...eigene.map((k) => ({ k, ueber: null })), ...sammel];
    if (!karten.length) sec.append(boardEl('p', 'pb-note', 'Noch keine Karte an diesem Punkt.'));
    const cards = new Map((b.list?.cards || []).map((c) => [c.task, c]));
    for (const { k, ueber } of karten) {
      const task = k.id.slice(6);
      const c = cards.get(task);
      const row = boardEl('div', 'pb-ps-karte');
      const t = boardEl('button', 'pb-link pb-ps-karte-t', k.name);
      t.type = 'button';
      t.onclick = () => this._boardPunktZurKarte(task);
      row.append(t);
      const meta = boardEl('div', 'pb-ps-karte-m');
      if (c) meta.append(this._boardCatPill?.(c) ?? boardEl('span', 'pb-pill', c.category));
      else if (k.status) meta.append(boardEl('span', `pb-pill ${k.status === 'fertig' ? 'ok' : ''}`, k.status));
      if (!k.haupt) meta.append(boardEl('span', 'pb-pill', 'Bezug'));
      if (ueber) {
        row.classList.add('pb-ps-sammel');
        meta.append(
          boardEl('span', 'pb-pill pb-ps-ueber', `über ${BAUM_ART[ueber.art] ?? ''} ${ueber.name}`.replace('  ', ' '))
        );
      }
      if (c?.owner) meta.append(this._boardAgentEl?.(c.owner) ?? boardEl('span', null, c.owner.name));
      if (c?.lastActivity) meta.append(boardEl('small', 'pb-mono', `zuletzt ${boardTime(c.lastActivity, true)}`));
      meta.append(boardEl('small', 'pb-mono', task.slice(0, 8)));
      row.append(meta);
      // F1 (board-stand-ui.js): the one line of the card's progress with its age chip, the same as in the list.
      const standZeile = c ? this._boardStandListeEl?.(c) : null;
      if (standZeile) row.append(standZeile);
      sec.append(row);
    }
    return karten.length;
  },

  _boardPunkt_fragen(sec, n) {
    const fragen = this._boardFragen?.(`punkt:${n.id.slice(6)}`);
    if (!fragen || fragen.laedt) {
      sec.append(boardEl('p', 'pb-note', 'Lädt …'));
      return null;
    }
    if (fragen.fehler) {
      sec.append(boardEl('p', 'pb-note', 'Die Fragen konnten nicht geladen werden.'));
      return null;
    }
    if (!fragen.liste.length)
      sec.append(boardEl('p', 'pb-note', 'Noch keine Frage oder Entscheidung zu diesem Punkt.'));
    // The question card of the board (board-thema-ui.js), no second renderer; an answer is given at the card.
    const verlauf = boardEl('div', 'pb-verlauf');
    for (const e of fragen.liste) {
      const bau = typeof BOARD_VERLAUF_ARTEN !== 'undefined' ? BOARD_VERLAUF_ARTEN[e.art] : null;
      const el = bau
        ? bau(this, e)
        : boardEl('div', 'pb-verlauf-e', `${e.art ?? 'Eintrag'} ${String(e.id ?? '').slice(0, 8)}`);
      if (!e.antwort && e.task) {
        const go = boardEl('button', 'pb-btn', 'An der Karte beantworten');
        go.type = 'button';
        go.onclick = () => this._boardPunktZurKarte(e.task);
        el.append(go);
      }
      verlauf.append(el);
    }
    if (fragen.liste.length) sec.append(verlauf);
    return fragen.liste.length;
  },

  _boardPunkt_bezuege(sec, n) {
    const b = this._board;
    const s = b.baum;
    if (!n.bezuege.length) sec.append(boardEl('p', 'pb-note', 'Keine Bezüge.'));
    const ul = boardEl('ul', 'pb-baum-bz');
    for (const bz of n.bezuege) {
      const li = boardEl('li');
      const btn = boardEl('button', 'pb-btn pb-baum-bzb');
      btn.type = 'button';
      btn.append(
        boardEl('span', null, `↗ ${bz.richtung === 'ein' ? 'von ' : ''}${bz.artName}: ${bz.zielName}`),
        boardEl(
          'small',
          null,
          `${BAUM_HERKUNFT[bz.herkunft] ?? bz.herkunft} · ${bz.bestaetigt ? 'bestätigt' : 'unbestätigt'}${bz.warum ? ` · ${bz.warum}` : ''}`
        )
      );
      // A point opens its page; anything else jumps in the tree.
      const ziel = bz.zielKnoten ? s.idx.byKey.get(s.idx.byId.get(bz.zielKnoten) ?? bz.zielKnoten)?.node : null;
      if (ziel?.id.startsWith('punkt:')) btn.onclick = () => this._boardPunktOeffnen(ziel.id.slice(6));
      else if (bz.zielKnoten)
        btn.onclick = () => {
          this._boardPunktSchliessen();
          this._boardBaumSpringe(bz.zielKnoten, s.sel);
        };
      else btn.disabled = true;
      li.append(btn);
      // An unconfirmed proposal: ✓/✕ on the existing paths; the server decides who may (§6).
      if (bz.herkunft === 'vorschlag' && !bz.bestaetigt) li.append(this._boardPunktVorschlag(bz));
      ul.append(li);
    }
    if (n.bezuege.length) sec.append(ul);
    const wege = (b.wege || []).filter((w) => w.schritte.some((x) => x.knoten === n.id));
    if (wege.length) {
      sec.append(boardEl('h3', null, `Wege durch diesen Punkt (${wege.length})`));
      for (const w of wege) {
        const k = boardEl('button', 'pb-btn', `▶ ${w.name ?? w.key}`);
        k.type = 'button';
        k.onclick = () => {
          this._boardPunktSchliessen();
          this._boardWegStart?.(w.key);
        };
        sec.append(k);
      }
    }
    if (this._boardKenneKnopf) sec.append(this._boardKenneKnopf(n.id));
    return n.bezuege.length + wege.length || null;
  },

  /** ✓ Bestätigen / ✕ Ablehnen for a proposed relation (POST …/beziehung/:id/bestaetigen · /ablehnen). */
  _boardPunktVorschlag(bz) {
    const box = boardEl('span', 'pb-ps-vorschlag');
    const knopf = (txt, was, meldung) => {
      const k = boardEl('button', `pb-btn pb-ps-v-${was}`, txt);
      k.type = 'button';
      k.onclick = async () => {
        for (const x of box.querySelectorAll('button')) x.disabled = true;
        const r = await boardPost(
          `/api/board/projekt/${encodeURIComponent(this._boardProjekt?.() ?? '')}/beziehung/${encodeURIComponent(bz.id)}/${was}`,
          {}
        );
        if (!r.ok) {
          for (const x of box.querySelectorAll('button')) x.disabled = false;
          this._boardToast?.(`Nicht gespeichert: ${r.error}`);
          return;
        }
        this._boardToast?.(meldung);
        this._boardBaumLoad?.();
      };
      return k;
    };
    box.append(
      boardEl('span', 'pb-pill warn', 'Vorschlag'),
      knopf('✓ Bestätigen', 'bestaetigen', 'Bestätigt: der Bezug zählt jetzt.'),
      knopf('✕ Ablehnen', 'ablehnen', 'Abgelehnt: der Vorschlag kommt nicht wieder.')
    );
    return box;
  },

  _boardPunkt_chat(sec) {
    sec.append(
      boardEl('p', 'pb-note', 'Chat je Punkt kommt als eigenes Paket. Bis dahin: die Leitung über ihre Session.')
    );
    return null;
  },

  _boardPunkt_rechte(sec) {
    const det = boardEl('details', 'pb-ps-rechte');
    det.dataset.ps = 'rechte';
    det.append(boardEl('summary', null, 'Tabelle aufklappen'));
    const dl = boardEl('dl', 'pb-baum-kv');
    for (const [k, v] of PUNKT_SEITE_RECHTE) dl.append(boardEl('dt', null, k), boardEl('dd', null, v));
    det.append(dl);
    sec.append(det);
    return null;
  },

  /** A card from the page: the card detail as from the tree (the page closes, the tree stays as it was). */
  _boardPunktZurKarte(task) {
    const b = this._board;
    const c = b.list?.cards?.find((x) => x.task === task);
    if (b.baum) b.baum.seite = null;
    this._boardPunktAdresse(null, 'replace');
    b.steckbrief = null;
    b.view = 'projekt';
    this._boardZielGo?.(3, c?.abt ?? null, task);
  },
});

document.addEventListener('DOMContentLoaded', () => {
  window.app?._boardPunktStart?.();
});
