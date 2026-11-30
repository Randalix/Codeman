/**
 * @fileoverview Plan Board start view "Für dich" (downstream, Randalix fork; see board-ui.js).
 *
 * Joe first sees one big card: the picture, the question, the buttons. He answers and the next
 * card moves up. Beside it: "Wartet auf dich" (every card waiting for him, as a stack) and
 * "Läuft gerade" (cards in work). Under the title one line places the card in the project
 * ("Im Projekt: Bereich ◆ Meilenstein → … → Release") with a link into the project view.
 *
 * Keys (outside text fields): j/k next/previous, a arms "Abnehmen" and Enter confirms it, n opens
 * the reason field, 1–9 MARK a decision option (Enter then confirms it, Esc lifts the mark), m opens
 * an annotation. "← Vorige Frage" goes back to the questions Joe answered in this tab ("Ändern").
 *
 * The focused card is the board's selected card (`_board.task`), so answers reuse the same
 * calls as the project view (_boardClick, _boardAnswerDecision, boardPost). Same rules as
 * board-ui.js: server text only through textContent; a click is never Joe's word for merge,
 * deploy or deletion.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime, boardAge, boardTeileEl), board-media-ui.js (boardUrl),
 *   board-plan-ui.js (boardPost), board-decision-ui.js (_boardAnswerDecision)
 * @loadorder after board-decision-ui.js
 */

Object.assign(CodemanApp.prototype, {
  /** Cards waiting for Joe in the shown project, oldest question first. */
  /** The cards "Für dich" shows: every project's (the default, "Alle Projekte") or the chosen one's. */
  _boardFuerCards() {
    return this._board.fuerAlle === false ? this._boardProjectCards() : (this._board.list?.cards ?? []);
  },

  /** Every card waiting for Joe, oldest question first, never filtered (the tab's number, the tree's marks). */
  _boardFuerQueueAlle() {
    return this._boardFuerCards()
      .filter((c) => c.wartet)
      .sort((a, b) => (a.wartet.ts || '').localeCompare(b.wartet.ts || ''));
  },

  /**
   * THE one source for the number at the tab, the marks in the tree and the filter (Review W2): the
   * tasks of every waiting card, unfiltered. Unit: cards (a card with two questions counts once).
   */
  _boardWartendeTasks() {
    return new Set(this._boardFuerQueueAlle().map((c) => c.task));
  },

  /**
   * The queue "Für dich" shows: everything waiting, or only what waits below the filter's node. The
   * set is worked out anew at every call from the current tree (Review W3), nothing is frozen.
   */
  _boardFuerQueue() {
    const alle = this._boardFuerQueueAlle();
    const menge = this._boardFuerFilterMenge();
    return menge ? alle.filter((c) => menge.has(c.task)) : alle;
  },

  /**
   * The tasks the filter lets through, or null while there is no filter (or the tree is not here yet).
   * A node that is gone lifts the filter with a note.
   */
  _boardFuerFilterMenge() {
    const b = this._board;
    const f = b?.fuerFilter;
    if (!f) return null;
    const s = b.baum;
    if (!s?.idx) {
      // The tree has not loaded (a reload, another project): show everything until it does.
      if (!f.laedt) {
        f.laedt = true;
        void this._boardBaumLoad?.();
      }
      return null;
    }
    if (!s.idx.byKey.has(f.knoten)) {
      b.fuerFilter = null;
      this._boardToast?.(`Filter aufgehoben: ${f.name} gibt es nicht mehr`);
      return null;
    }
    return this._boardBaumWartet(f.knoten);
  },

  /**
   * On the card: the one line that says what waits for Joe ("⚑ wartet auf dich: Abnahme" or the question)
   * and opens "Für dich" at this card, whole queue. Null when nothing waits: no line.
   */
  _boardWartetKarteEl(task) {
    const c = this._boardFuerQueueAlle().find((x) => x.task === task);
    if (!c) return null;
    const zeile = boardEl('div', 'pb-wartet-zeile');
    const was = c.wartet.art === 'entscheidung' ? `Frage „${c.wartet.text ?? ''}“` : 'Abnahme';
    zeile.append(boardEl('span', 'pb-wartet-text', `⚑ wartet auf dich: ${was}`));
    const go = boardEl('button', 'pb-btn primary pb-wartet-go', '→ Für dich');
    go.type = 'button';
    go.onclick = () => this._boardFuerOeffnen({ task });
    zeile.append(go);
    return zeile;
  },

  /** Lifts the filter ("alle zeigen", the ✕, the tab) and shows the whole queue. */
  _boardFuerFilterAus() {
    const b = this._board;
    if (!b.fuerFilter) return;
    b.fuerFilter = null;
    if (b.view !== 'fuer') return;
    const before = b.task;
    this._boardFuerPick();
    this._renderBoard();
    if (b.task !== before) this._loadBoardDetail();
  },

  /**
   * Opens "Für dich": at `task` when the queue holds it, narrowed to `filter` ({ knoten, name }) when
   * one is given. Only a mark sets a filter; any other way in shows the whole queue.
   */
  _boardFuerOeffnen(opt = {}) {
    const b = this._board;
    b.fuerFilter = opt.filter ? { knoten: opt.filter.knoten, name: opt.filter.name } : null;
    b.fuerRueckPos = -1;
    b.fuerOpen = null;
    const before = b.task;
    if (opt.task && this._boardFuerQueue().some((c) => c.task === opt.task)) {
      b.task = opt.task;
      b.nid = null;
    }
    if (b.view !== 'fuer') this._boardSetView('fuer', { behalteFilter: true });
    else {
      this._boardFuerPick();
      this._renderBoard();
    }
    if (b.task !== before) this._loadBoardDetail();
  },

  /**
   * Called after the list loaded: in "Für dich" the selected card is the focused one. A card that
   * no longer waits (just answered) gives way to the one now at its place.
   */
  _boardFuerPick() {
    const b = this._board;
    if (b.view !== 'fuer') return;
    // Looking at an answered question ("← Vorige Frage"): the queue does not move the card away.
    if (this._boardFuerRueck()) return;
    const q = this._boardFuerQueue();
    if (q.some((c) => c.task === b.task)) {
      b.fuerAt = q.findIndex((c) => c.task === b.task);
      return;
    }
    const next = q[Math.min(b.fuerAt ?? 0, q.length - 1)];
    // Nothing waits: keep the card only while it belongs to the shown project.
    const keep = this._boardFuerCards().some((c) => c.task === b.task) ? b.task : null;
    b.task = next?.task ?? keep;
    b.nid = null;
    b.fuerAt = next ? q.indexOf(next) : 0;
  },

  /** The project map (Zielkarte data) for the line under the title; one request per load. */
  async _boardLoadKarte(epoch) {
    const b = this._board;
    const key = this._boardProjekt();
    if (!key) return;
    const tage = b.karteTage ?? 14;
    const m = await this._apiJson(`/api/board/projekt/${encodeURIComponent(key)}/karte?tage=${tage}`);
    if (epoch !== b.epoch || !b.open) return;
    // A slower answer for the project Joe just left must not overwrite the current one.
    if (key !== this._boardProjekt()) return;
    b.karte = m && m.projekt === key ? m : null;
    if (b.view === 'fuer') this._boardRenderFuerPfad?.();
    else this._renderBoard();
  },

  _boardSetView(view, opt = {}) {
    const b = this._board;
    // Only a mark in the tree sets the filter; the tab (and everything else) shows the whole queue.
    if (view === 'fuer' && b.fuerFilter && !opt.behalteFilter) {
      if (b.view === 'fuer') return this._boardFuerFilterAus();
      b.fuerFilter = null;
    }
    // The project view has no tab any more: its old entries land in the tree (board-ziel-ui.js).
    if (view === 'projekt' && !b.zielAlt) view = 'baum';
    if (b.view === view) return;
    // Another view closes a point page (board-punkt-ui.js) and clears its address.
    if (b.baum?.seite) {
      b.baum.seite = null;
      this._boardPunktAdresse?.(null, 'replace');
    }
    b.view = view;
    b.steckbrief = null;
    // The (old) project view opens at its overview each time.
    if (view === 'projekt') {
      b.zielStufe = 1;
      b.zielMark = null;
    }
    if (view === 'fuer') {
      const before = b.task;
      b.fuerAt = 0;
      this._boardFuerPick();
      if (b.task !== before) this._loadBoardDetail();
    }
    if (view === 'baum') this._boardBaumLoad?.();
    this._renderBoard();
  },

  /** Top bar: the two views, with the count of cards waiting for Joe. */
  _boardRenderViewSwitch() {
    const box = document.getElementById('pbViews');
    if (!box) return;
    const b = this._board;
    box.replaceChildren();
    // The number is the size of the one set the marks and the filter use: never narrowed by a filter.
    const n = b.list ? this._boardWartendeTasks().size : null;
    for (const [k, t] of [['fuer', 'Für dich'], ...(this._boardRenderBaum ? [['baum', 'Baum']] : [])]) {
      const btn = boardEl('button', 'pb-chip pb-view', t);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(b.view === k || (k === 'baum' && b.view === 'projekt')));
      if (k === 'fuer' && n !== null) btn.append(boardEl('span', 'pb-n', String(n)));
      btn.onclick = () => this._boardSetView(k);
      box.append(btn);
    }
  },

  /** Renders "Für dich", or the Zielkarte's Stufe 1/2; false when board-ui.js renders the card view. */
  _boardRenderView() {
    const b = this._board;
    const fuer = document.getElementById('pbFuer');
    const app = document.getElementById('pbApp');
    const filters = document.getElementById('pbFilters');
    // The project view's overview levels are gone: an old state (an open tab, an entry) lands in the tree.
    if (b.view === 'projekt' && !b.zielAlt && this._boardZielStufe?.() < 3) this._boardZielZuBaum?.();
    this._boardRenderViewSwitch();
    const baum = document.getElementById('pbBaum');
    if (baum) baum.hidden = b.view !== 'baum';
    if (b.view === 'baum' && this._boardRenderBaum) return this._boardRenderBaum();
    const on = b.view === 'fuer';
    if (fuer) fuer.hidden = !on;
    if (app) app.hidden = on;
    if (filters) filters.hidden = on;
    // The project view is the Zielkarte (board-ziel-ui.js); it renders Stufe 1/2 itself.
    if (!on) return this._boardRenderZiel?.() ?? false;
    const ziel = document.getElementById('pbZiel');
    const krumen = document.getElementById('pbKrumen');
    if (ziel) ziel.hidden = true;
    if (krumen) krumen.hidden = true;
    this._renderBoardTop();
    this._boardRenderFuer();
    return true;
  },

  _boardRenderFuer() {
    const b = this._board;
    const box = document.getElementById('pbFuer');
    if (!box) return;
    // Text Joe is typing survives the SSE re-render.
    for (const ta of box.querySelectorAll('textarea[data-fuer]')) {
      b.fuerDrafts = { ...(b.fuerDrafts || {}), [`${ta.dataset.task}:${ta.dataset.fuer}`]: ta.value };
    }
    const hadFocus = document.activeElement && box.contains(document.activeElement) ? document.activeElement.id : null;
    box.replaceChildren();
    const main = boardEl('section', 'pb-fuer-main');
    const side = boardEl('aside', 'pb-fuer-side');
    box.append(main, side);
    if (!b.list) {
      main.append(boardEl('p', 'pb-note', b.error || 'Lädt …'));
      return;
    }
    const cards = this._boardFuerCards();
    const q = this._boardFuerQueue();
    const z = boardEl('div', 'pb-fuer-z');
    const count = (n, t, cls = '') => {
      const s = boardEl('span', `pb-fuer-zn ${cls}`);
      s.append(boardEl('b', null, String(n)), document.createTextNode(t));
      return s;
    };
    z.append(
      count(q.length, 'warten auf dich', 'joe'),
      count(cards.filter((c) => c.category === 'run').length, 'laufen'),
      count(cards.filter((c) => c.category === 'plan' && !c.plan?.an).length, 'Plan ohne Zuständigen'),
      count(cards.filter((c) => c.category === 'stuck').length, 'hängt')
    );
    main.append(z);
    const filter = b.fuerFilter && this._boardFuerFilterMenge() ? b.fuerFilter : null;
    if (filter) {
      const chip = boardEl('button', 'pb-chip pb-fuer-filter');
      chip.type = 'button';
      chip.title = 'Filter aufheben';
      chip.append(boardEl('span', null, `nur: ${filter.name} `), boardEl('b', null, '✕'));
      chip.onclick = () => this._boardFuerFilterAus();
      main.append(chip);
    }
    const rueck = this._boardFuerRueck();
    const card = rueck ? cards.find((c) => c.task === rueck.task) : q.find((c) => c.task === b.task);
    if (!card) {
      const done = boardEl('div', 'pb-fuer-card pb-fuer-fertig');
      if (filter) {
        const alle = boardEl('button', 'pb-btn primary pb-fuer-alle', 'alle zeigen');
        alle.type = 'button';
        alle.onclick = () => this._boardFuerFilterAus();
        done.append(boardEl('h2', null, 'Hier wartet nichts mehr.'), alle);
      } else
        done.append(
          boardEl('h2', null, 'Alles erledigt ✓'),
          boardEl('p', 'pb-note', 'Nichts wartet mehr auf dich. Die Agenten haben deine Antworten.')
        );
      const zur = this._boardFuerZurueckKnopf();
      if (zur) done.append(zur);
      main.append(done);
    } else main.append(this._boardFuerCard(card));
    main.append(
      boardEl(
        'p',
        'pb-fuer-keys',
        'j/k nächste/vorige · a abnehmen (Enter bestätigt) · n nachbessern · 1–9 Option markieren (Enter bestätigt, Esc hebt auf) · m Anmerkung'
      )
    );
    this._boardFuerSide(side, q, cards);
    if (hadFocus) document.getElementById(hadFocus)?.focus();
  },

  _boardFuerThumb(c, cls) {
    if (c.vorschau?.mime.startsWith('image/')) {
      const img = boardEl('img', cls);
      img.alt = '';
      img.setAttribute('loading', 'lazy');
      img.src = boardUrl(`/api/board/${encodeURIComponent(c.task)}/kopie/${encodeURIComponent(c.vorschau.kopie)}`);
      return img;
    }
    return boardEl('span', `${cls} pb-fuer-ohne`, c.vorschau ? '▶ Video' : 'kein Bild');
  },

  _boardFuerSide(side, q, cards) {
    const b = this._board;
    side.append(boardEl('h3', null, 'Wartet auf dich'));
    const stack = boardEl('div', 'pb-fuer-stack');
    q.forEach((c, i) => {
      const btn = boardEl('button', 'pb-fuer-mini');
      btn.type = 'button';
      btn.setAttribute('aria-current', String(c.task === b.task));
      const t = boardEl('span');
      t.append(
        boardEl('b', null, c.titelJoe?.text || c.title),
        boardEl(
          'span',
          'pb-note',
          `${c.wartet.art === 'entscheidung' ? 'Entscheidung' : 'Abnahme'} · ${boardAge(c.wartet.ts || c.lastActivity)}`
        )
      );
      btn.append(this._boardFuerThumb(c, 'pb-fuer-mini-img'), t);
      btn.onclick = () => this._boardFuerGo(i);
      stack.append(btn);
    });
    if (!q.length) stack.append(boardEl('p', 'pb-note', 'Nichts.'));
    side.append(stack, boardEl('h3', null, 'Läuft gerade'));
    const run = boardEl('div', 'pb-fuer-run');
    for (const c of cards.filter((x) => x.category === 'run' || x.category === 'stuck')) {
      const btn = boardEl('button', `pb-fuer-lk${c.category === 'stuck' ? ' stuck' : ''}`);
      btn.type = 'button';
      btn.title = 'Im Baum zeigen';
      btn.append(
        this._boardFuerThumb(c, 'pb-fuer-lk-img'),
        boardEl('span', 'pb-fuer-lk-t', c.titelJoe?.text || c.title),
        this._boardAgentEl(c.owner)
      );
      btn.onclick = () => this._boardFuerShowInProject(c.task);
      run.append(btn);
    }
    if (!run.children.length) run.append(boardEl('p', 'pb-note', 'Gerade läuft nichts.'));
    side.append(run);
  },

  _boardFuerGo(i) {
    const b = this._board;
    const q = this._boardFuerQueue();
    if (!q.length) return;
    const k = (i + q.length) % q.length;
    b.fuerAt = k;
    const warRueck = b.fuerRueckPos >= 0;
    b.fuerRueckPos = -1;
    if (q[k].task === b.task && !warRueck) return;
    b.task = q[k].task;
    b.nid = null;
    b.fuerOpen = null;
    this._boardRenderFuer();
    this._loadBoardDetail();
  },

  /**
   * "im Baum zeigen": the tree with this card's node selected (its main point when the card has no
   * row of its own). The project view's overview levels no longer exist.
   */
  _boardFuerShowInProject(task) {
    const b = this._board;
    // "Alle Projekte": the card may live in another project than the one chosen.
    const card = (b.list?.cards ?? []).find((c) => c.task === task);
    if (card?.projekt && card.projekt !== this._boardProjekt()) this._boardSetProjekt(card.projekt, true);
    if (b.task !== task) {
      b.task = task;
      b.nid = null;
      this._loadBoardDetail();
    }
    void this._boardBaumZeigenKarte(task);
  },

  /**
   * After an answer: no animation (Joe, 30.11.), the list reloads and shows the new state. `task` is
   * the card the answer was given on: if the board moved on meanwhile (a reload picked the next
   * card), nothing is sent. Returns false when nothing was saved.
   */
  async _boardFuerAnswered(fn, task) {
    if (task && this._board.task !== task) {
      this._boardToast('Die Karte hat gewechselt, nichts gesendet. Bitte noch einmal.');
      this._boardRenderFuer();
      return false;
    }
    const was = this._board.fuerOpen;
    this._board.fuerOpen = null;
    const ok = await fn();
    if (ok === false) {
      this._board.fuerOpen = was;
      this._boardRenderFuer();
    }
    return ok;
  },

  /** The answered question being looked at ("← Vorige Frage"): { task, id }, or null in the queue. */
  _boardFuerRueck() {
    const b = this._board;
    return b?.fuerRueckPos >= 0 ? (b.fuerZurueck?.[b.fuerRueckPos] ?? null) : null;
  },

  /** The decision a card shows: the one looked back at, else the one that waits. */
  _boardFuerEnt(c, d) {
    const list = d.entscheidungen || [];
    const rueck = this._boardFuerRueck();
    if (rueck) return list.find((e) => e.id === rueck.id) || null;
    if (c.wartet?.art !== 'entscheidung') return null;
    return list.find((e) => e.id === c.wartet.id) || list.find((e) => !e.antwort && !e.zurueckgezogen) || null;
  },

  /** "← Vorige Frage": null while there is nothing earlier (a stack of this tab's answers, at most 20). */
  _boardFuerZurueckKnopf() {
    const b = this._board;
    const z = b.fuerZurueck || [];
    const pos = b.fuerRueckPos >= 0 ? b.fuerRueckPos : z.length;
    if (!z.length || pos <= 0) return null;
    const btn = boardEl('button', 'pb-btn pb-fuer-zurueck', '← Vorige Frage');
    btn.type = 'button';
    btn.onclick = () => this._boardFuerVorige();
    return btn;
  },

  _boardFuerVorige() {
    const b = this._board;
    const z = b.fuerZurueck || [];
    const pos = b.fuerRueckPos >= 0 ? b.fuerRueckPos : z.length;
    if (pos <= 0) return;
    b.fuerRueckPos = pos - 1;
    b.fuerOpen = null;
    const e = z[b.fuerRueckPos];
    if (b.task !== e.task) {
      b.task = e.task;
      b.nid = null;
      this._boardRenderFuer();
      this._loadBoardDetail();
    } else this._boardRenderFuer();
  },

  /** "Weiter →": back to the queue. */
  _boardFuerWeiter() {
    const b = this._board;
    b.fuerRueckPos = -1;
    b.fuerOpen = null;
    // The queue is worked oldest first: continue at its start.
    const q = this._boardFuerQueue();
    if (q.length) {
      b.task = q[0].task;
      b.fuerAt = 0;
      b.nid = null;
    } else this._boardFuerPick();
    this._boardRenderFuer();
    this._loadBoardDetail();
  },

  _boardFuerCard(c) {
    const b = this._board;
    const d = this._boardCurrent();
    const el = boardEl('article', 'pb-fuer-card');
    if (!d) {
      el.append(this._boardFuerThumb(c, 'pb-fuer-big'), boardEl('p', 'pb-note pb-fuer-body', 'Lädt …'));
      return el;
    }
    const rueck = this._boardFuerRueck();
    const node = !rueck && c.wartet?.art === 'abnahme' ? d.flow.nodes.find((n) => n.id === d.flow.waitNodeId) : null;
    const ent = this._boardFuerEnt(c, d);
    // Pictures: the request's (or the decision's), parts as tiles, else the card's thumbnail.
    const media = boardEl('div', 'pb-fuer-media');
    const teile = node?.anfrage?.teile || ent?.teile;
    if (teile?.length)
      media.append(boardTeileEl(c.task, teile, (node || ent).refs, (list, k) => this._boardOpenLightbox?.(list, k)));
    else {
      const list = node
        ? (this._boardNodeMedia?.(node, c.task) ?? [])
        : (ent?.refs || [])
            .filter((r) => r.art === 'datei' && r.kopie?.id)
            .map((r) => ({
              kind: r.kopie.mime.startsWith('video/') ? 'video' : 'bild',
              name: r.pfad.split('/').pop() || r.pfad,
              src: boardUrl(`/api/board/${encodeURIComponent(c.task)}/kopie/${encodeURIComponent(r.kopie.id)}`),
            }));
      if (list.length) {
        list.forEach((m, k) => {
          const v = boardEl(m.kind === 'video' ? 'video' : 'img', k ? 'pb-fuer-big more' : 'pb-fuer-big');
          if (m.kind === 'video') {
            v.controls = true;
            v.muted = true;
            v.playsInline = true;
            v.preload = 'metadata';
          } else {
            v.alt = m.name;
            v.onclick = () => this._boardOpenLightbox?.(list, k);
          }
          v.src = m.src;
          media.append(v);
        });
      } else if (c.vorschau) media.append(this._boardFuerThumb(c, 'pb-fuer-big'));
      else
        media.append(
          boardEl(
            'div',
            'pb-fuer-big pb-fuer-ohne',
            c.wartet?.art === 'abnahme' ? 'Kein Bild an der Anfrage.' : 'Ohne Bild.'
          )
        );
    }
    el.append(media);
    const body = boardEl('div', 'pb-fuer-body');
    const head = boardEl('div', 'pb-fuer-head');
    const zur = this._boardFuerZurueckKnopf();
    if (zur) head.append(zur);
    if (rueck) {
      const weiter = boardEl('button', 'pb-btn pb-fuer-weiter', 'Weiter →');
      weiter.type = 'button';
      weiter.onclick = () => this._boardFuerWeiter();
      head.append(weiter);
    }
    head.append(this._boardAgentEl(c.owner));
    if (c.abt) head.append(boardEl('span', 'pb-pill', c.abt));
    if (c.offeneAnmerkungen)
      head.append(
        boardEl(
          'span',
          'pb-pill anm',
          `${c.offeneAnmerkungen} ${c.offeneAnmerkungen === 1 ? 'Anmerkung' : 'Anmerkungen'} offen`
        )
      );
    body.append(head, boardEl('h2', null, c.titelJoe?.text || c.title));
    if (c.titelJoe) body.append(boardEl('p', 'pb-tsub', c.title));
    if (d?.card?.karte?.text) body.append(boardEl('p', 'pb-karte-text', d.card.karte.text));
    const pfad = boardEl('div', 'pb-fuer-pfad');
    pfad.id = 'pbFuerPfad';
    body.append(pfad);
    if (node) this._boardFuerAbnahme(body, c, d, node);
    else if (ent) this._boardFuerEntscheidung(body, c, ent);
    el.append(body);
    // The project line fills in when the map arrives.
    setTimeout(() => this._boardRenderFuerPfad(), 0);
    return el;
  },

  _boardFuerAbnahme(body, c, d, n) {
    const b = this._board;
    const q = boardEl('div', 'pb-fuer-frage');
    q.append(boardEl('span', 'pb-fuer-art', n.anfrage ? 'Abnahme-Anfrage' : 'Abnahme'));
    if (n.anfrage) {
      q.append(
        boardEl('b', null, n.anfrage.aenderung),
        this._boardBText ? this._boardBText('p', null, n.anfrage.frage) : boardEl('p', null, n.anfrage.frage)
      );
    } else
      q.append(this._boardBText ? this._boardBText('p', null, n.joe || n.title) : boardEl('p', null, n.joe || n.title));
    body.append(q);
    if (n.fixSeitAnfrage)
      body.append(
        boardEl(
          'p',
          'pb-note warn',
          'Nach dieser Anfrage hat der Agent noch etwas geändert. Die Bilder zeigen vielleicht den alten Stand.'
        )
      );
    if (n.anfrage?.uebersteuert?.length)
      body.append(
        boardEl('p', 'pb-note warn', `⚑ Prüfer übersteuert, beanstandet: ${n.anfrage.uebersteuert.join(', ')}`)
      );
    // Check points (board-pruef-ui.js): judged here too, approval only when every one is ok.
    if (n.pruefpunkte?.length && this._boardPruefFuer) body.append(this._boardPruefFuer(d, n));
    const pruefRest = typeof boardPruefHinweis === 'function' ? boardPruefHinweis(n.pruefpunkte) : '';
    const acts = boardEl('div', 'pb-fuer-acts');
    const ok = boardEl('button', 'pb-btn primary', 'Abnehmen');
    ok.type = 'button';
    ok.id = 'pbFuerApprove';
    if (pruefRest) {
      ok.disabled = true;
      ok.textContent = `Abnehmen (${pruefRest})`;
      ok.classList.add('pb-pruef-gesperrt');
    }
    this._boardArmConfirm(ok, () =>
      this._boardFuerAnswered(() => this._boardClick('abnahme', 'Board (Für dich)'), c.task)
    );
    const back = boardEl('button', 'pb-btn danger', '↩ Nachbessern');
    back.type = 'button';
    back.onclick = () => {
      // The verdicts give the reason ahead (a draft Joe already typed stays).
      const key = `${c.task}:grund`;
      if (pruefRest && !(b.fuerDrafts || {})[key] && typeof boardPruefGrund === 'function')
        b.fuerDrafts = { ...(b.fuerDrafts || {}), [key]: boardPruefGrund(n.pruefpunkte).slice(0, 500) };
      this._boardFuerOpen('grund');
    };
    const anm = boardEl('button', 'pb-btn', '💬 Anmerkung');
    anm.type = 'button';
    anm.onclick = () => this._boardFuerOpen('anm');
    acts.append(ok, back, anm);
    body.append(acts);
    if (b.fuerOpen === 'grund')
      body.append(
        this._boardFuerText(
          c,
          'grund',
          'Was soll anders werden?',
          'Zurückgeben',
          async (text, ids) =>
            this._boardFuerAnswered(() => this._boardClick('nachbessern', 'Board (Für dich)', text, ids), c.task),
          true
        )
      );
    if (b.fuerOpen === 'anm') body.append(this._boardFuerAnmerkung(c));
    body.append(
      boardEl(
        'p',
        'pb-note',
        `Anfrage von ${c.owner?.name ?? 'dem Agenten'}. Merge main, Play und Löschen nur an der Konsole.`
      )
    );
    if (n.anfrage?.technik) body.append(boardEl('p', 'pb-technik', `Technik: ${n.anfrage.technik}`));
  },

  _boardFuerEntscheidung(body, c, e) {
    const b = this._board;
    const q = boardEl('div', 'pb-fuer-frage');
    q.append(boardEl('span', 'pb-fuer-art', 'Entscheidung'));
    if (typeof boardEntKontext === 'function') {
      const k = boardEntKontext(c, this._boardCurrent?.()?.entscheidungen, e, {
        ohneKarte: true,
        bText: (tag, cls, t, o) => (this._boardBText ? this._boardBText(tag, cls, t, o) : boardEl(tag, cls, t)),
      });
      if (k.childNodes.length) q.append(k);
    }
    q.append(this._boardBText ? this._boardBText('p', null, e.frage) : boardEl('p', null, e.frage));
    body.append(q);
    let bisher = null;
    if (e.antwort) {
      // An answered question ("← Vorige Frage"): the answer, and "Ändern" opens the options again.
      body.append(
        boardEl(
          'p',
          'pb-ent-a',
          `Deine Antwort: ${boardEntAntwortText(e, e.antwort)} · ${boardTime(e.antwort.ts, true)}`
        )
      );
      const vor = e.antwort.frueher?.[e.antwort.frueher.length - 1];
      if (vor)
        body.append(
          boardEl('p', 'pb-note', `(geändert, vorher: ${boardEntAntwortText(e, vor)} · ${boardTime(vor.ts, true)})`)
        );
      if (e.zurueckgezogen || !this._entAendern?.[e.id]) {
        if (!e.zurueckgezogen) {
          const chg = boardEl('button', 'pb-btn pb-ent-aendern', 'Ändern');
          chg.type = 'button';
          chg.onclick = () => {
            b.fuerOpen = null;
            (this._entAendern ||= {})[e.id] = true;
            this._boardRenderFuer();
          };
          body.append(chg);
        }
        this._boardFuerEntFuss(body, c, e);
        return;
      }
      bisher = boardEntAlsWahl(e.antwort);
    }
    const opts = boardEl('div', 'pb-fuer-opts');
    const markiere = (wahl) => {
      this._boardEntWaehlen(e.id, wahl);
      ok.sync();
    };
    e.optionen.forEach((o, i) => {
      const btn = boardEl('button', `pb-btn pb-fuer-opt${o.key === e.empfehlung ? ' empf' : ''}`);
      btn.type = 'button';
      btn.dataset.key = o.key;
      btn.dataset.entOpt = o.key;
      btn.append(
        boardEl('span', 'pb-fuer-nr', i < 9 ? String(i + 1) : '·'),
        this._boardBText
          ? this._boardBText('span', null, o.text, { inButton: true, anker: () => opts })
          : boardEl('span', null, o.text)
      );
      if (o.key === e.empfehlung) btn.append(boardEl('span', 'pb-fuer-empf', 'Empfehlung des Agenten'));
      if (bisher?.option === o.key) btn.append(boardEl('span', 'pb-ent-bisher', 'bisher'));
      btn.onclick = () => markiere({ option: o.key });
      opts.append(btn);
    });
    const other = boardEl('button', 'pb-btn pb-fuer-opt');
    other.type = 'button';
    other.dataset.entOpt = '*';
    other.append(boardEl('span', 'pb-fuer-nr', '…'), boardEl('span', null, 'Anderes …'));
    other.onclick = () => {
      // Open: the field's text is the choice; a click on "Anderes" marks / lifts it like an option.
      if (b.fuerOpen !== 'anderes') return this._boardFuerOpen('anderes');
      const t = document.getElementById('pbFuer-anderes')?.value.trim();
      if (t) markiere({ text: t });
      else document.getElementById('pbFuer-anderes')?.focus();
    };
    opts.append(other);
    body.append(opts);
    const weg = this._boardWegKnopfFrage?.(e.id);
    if (weg) body.append(weg);
    const ok = this._boardEntBestaetigenEl(e, {
      root: opts,
      bisher,
      onSend: (payload) => this._boardFuerAnswered(() => this._boardAnswerDecision(e.id, payload, c.task), c.task),
    });
    if (b.fuerOpen === 'anderes' || this._boardEntWahl(e.id)?.text !== undefined) {
      if (b.fuerOpen !== 'anderes') b.fuerOpen = 'anderes';
      const lab = boardEl('label', 'pb-field');
      lab.htmlFor = 'pbFuer-anderes';
      lab.append(boardEl('span', null, 'Deine Antwort in eigenen Worten'));
      const ta = boardEl('textarea', 'pb-input');
      ta.id = 'pbFuer-anderes';
      ta.dataset.fuer = 'anderes';
      ta.dataset.task = c.task;
      ta.rows = 3;
      ta.maxLength = 500;
      ta.value = (b.fuerDrafts || {})[`${c.task}:anderes`] || this._boardEntWahl(e.id)?.text || '';
      // Text in the field IS the choice; an empty field gives it up. Nothing is sent from here.
      ta.oninput = () => {
        b.fuerDrafts = { ...(b.fuerDrafts || {}), [`${c.task}:anderes`]: ta.value };
        const v = ta.value.trim();
        if (v) (this._entWahl ||= {})[e.id] = { text: v };
        else if (this._boardEntWahl(e.id)?.text !== undefined) delete this._entWahl[e.id];
        ok.sync();
      };
      lab.append(ta);
      body.append(lab);
    }
    const sendRow = boardEl('div', 'pb-fuer-acts');
    sendRow.append(ok);
    if (bisher) {
      const cancel = boardEl('button', 'pb-btn', 'Abbrechen');
      cancel.type = 'button';
      cancel.onclick = () => {
        this._boardEntZuruecksetzen(e.id);
        b.fuerOpen = null;
        this._boardRenderFuer();
      };
      sendRow.append(cancel);
    }
    body.append(sendRow);
    ok.sync();
    this._boardFuerEntFuss(body, c, e);
  },

  /** The foot of a decision card: annotation, the checker's flag, the note. */
  _boardFuerEntFuss(body, c, e) {
    const b = this._board;
    const acts = boardEl('div', 'pb-fuer-acts');
    const anm = boardEl('button', 'pb-btn', '💬 Anmerkung');
    anm.type = 'button';
    anm.onclick = () => this._boardFuerOpen('anm');
    acts.append(anm);
    body.append(acts);
    if (b.fuerOpen === 'anm') body.append(this._boardFuerAnmerkung(c));
    if (e.uebersteuert?.length)
      body.append(boardEl('p', 'pb-note warn', `⚑ Prüfer übersteuert, beanstandet: ${e.uebersteuert.join(', ')}`));
    body.append(boardEl('p', 'pb-note', 'Geht als Angabe an den Agenten, kein Beweis, nie dein Wort für Freigaben.'));
  },

  _boardFuerOpen(what) {
    const b = this._board;
    b.fuerOpen = b.fuerOpen === what ? null : what;
    this._boardRenderFuer();
    if (b.fuerOpen) setTimeout(() => document.getElementById(`pbFuer-${what}`)?.focus(), 0);
  },

  /** A text field with one send button; its draft survives re-renders. */
  _boardFuerText(c, kind, label, sendLabel, onSend, mitBildern = false) {
    const b = this._board;
    const f = boardEl('form', 'pb-fuer-text');
    const lab = boardEl('label', 'pb-field');
    lab.htmlFor = `pbFuer-${kind}`;
    lab.append(boardEl('span', null, label));
    const ta = boardEl('textarea', 'pb-input');
    ta.id = `pbFuer-${kind}`;
    ta.dataset.fuer = kind;
    ta.dataset.task = c.task;
    ta.rows = 3;
    ta.maxLength = kind === 'anm' ? 2000 : 500;
    ta.value = (b.fuerDrafts || {})[`${c.task}:${kind}`] || '';
    const send = boardEl('button', 'pb-btn primary', sendLabel);
    send.type = 'submit';
    const bildKey = `${c.task}:fuer-${kind}`;
    f.append(lab, ta);
    if (mitBildern && typeof boardBildBox === 'function') f.append(this._boardBildPicker(bildKey, ta));
    f.append(send);
    ta.onkeydown = (ev) => {
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) f.requestSubmit();
    };
    f.onsubmit = async (ev) => {
      ev.preventDefault();
      const text = ta.value.trim();
      if (!text) return;
      send.disabled = true;
      // The draft stays until the server saved it: a refused answer keeps the text.
      const key = `${c.task}:${kind}`;
      b.fuerDrafts = { ...(b.fuerDrafts || {}), [key]: text };
      const up = mitBildern
        ? ((await this._boardBildSenden?.(c.task, bildKey)) ?? { ok: true, ids: [] })
        : { ok: true, ids: [] };
      if (!up.ok) {
        send.disabled = false;
        return;
      }
      const ok = await onSend(text, up.ids);
      if (ok !== false) this._boardBildFertig?.(bildKey);
      if (ok !== false && b.fuerDrafts) delete b.fuerDrafts[key];
      send.disabled = false;
    };
    return f;
  },

  _boardFuerAnmerkung(c) {
    return this._boardFuerText(
      c,
      'anm',
      'Anmerkung (geht an den Zuständigen)',
      'Anmerkung senden',
      async (text, ids) => {
        const r = await boardPost(`/api/board/${encodeURIComponent(c.task)}/kommentar`, {
          text,
          ...(ids?.length ? { bilder: ids } : {}),
        });
        if (!r.ok) {
          this._boardToast(`Nicht gespeichert: ${r.error}`);
          return false;
        }
        this._board.fuerOpen = null;
        this._boardToast(
          r.data.an
            ? `Anmerkung gespeichert, geht an ${r.data.an}.`
            : `Anmerkung gespeichert, keine Post: ${r.data.hinweis}.`
        );
        await this.loadBoard();
        return true;
      },
      true
    );
  },

  /** "Im Projekt: ● ● ● Bereich ◆ Meilenstein → … → Release · im Projekt zeigen →". */
  _boardRenderFuerPfad() {
    const box = document.getElementById('pbFuerPfad');
    const b = this._board;
    if (!box || b.view !== 'fuer') return;
    box.replaceChildren();
    const m = b.karte;
    if (!m || !b.task) return;
    const z = m.zuordnung?.[b.task];
    box.append(boardEl('span', 'pb-note', 'Im Projekt:'));
    for (const x of m.bereiche) {
      const dot = boardEl('i', `pb-fuer-zp${x.key === z?.bereich ? ' akt' : ''}`);
      dot.style.setProperty('--zf', /^#[0-9a-f]{3,8}$/i.test(x.farbe || '') ? x.farbe : '#9fadba');
      dot.title = x.name;
      box.append(dot);
    }
    const area = m.bereiche.find((x) => x.key === z?.bereich);
    box.append(boardEl('b', null, area ? area.kurz || area.name : 'ohne Bereich'));
    if (z?.meilenstein) {
      const ms = [...m.bereiche.flatMap((x) => x.meilensteine), ...m.ohneBereich.meilensteine].find(
        (x) => x.key === z.meilenstein
      );
      if (ms) box.append(boardEl('span', null, `◆ ${ms.name}`));
    }
    // The way on: follow "baut auf" from the card's area until no area follows (no loops).
    const chain = [];
    let at = area;
    while (at && at.bautAuf?.length && chain.length < 8) {
      const next = m.bereiche.find((x) => x.key === at.bautAuf[at.bautAuf.length - 1].nach);
      if (!next || chain.includes(next) || next === area) break;
      chain.push(next);
      at = next;
    }
    if (chain.length) box.append(boardEl('span', 'pb-note', `→ ${chain.map((x) => x.kurz || x.name).join(' → ')}`));
    if (m.quelle === 'vorlaeufig') {
      const v = boardEl('span', 'pb-pill', 'vorläufig');
      v.title = 'Meilensteine aus board.json und dem Board, bis Taskwarrior sie liefert';
      box.append(v);
    }
    const a = boardEl('a', 'pb-fuer-link', 'im Baum zeigen →');
    a.href = '#';
    a.onclick = (ev) => {
      ev.preventDefault();
      this._boardFuerShowInProject(b.task);
    };
    box.append(a);
  },

  /** Keys in "Für dich"; true when handled. */
  _boardFuerKeys(ev) {
    const b = this._board;
    const q = this._boardFuerQueue();
    const rueck = this._boardFuerRueck();
    const c = rueck ? (b.list?.cards ?? []).find((x) => x.task === rueck.task) : q.find((x) => x.task === b.task);
    if (ev.key === 'j' || ev.key === 'k') {
      this._boardFuerGo((b.fuerAt ?? 0) + (ev.key === 'j' ? 1 : -1));
      return true;
    }
    if (!c) return false;
    const art = rueck ? 'entscheidung' : c.wartet?.art;
    const tag = ev.target?.tagName;
    if (ev.key === 'a' && art === 'abnahme') {
      const btn = document.getElementById('pbFuerApprove');
      if (btn && !btn.classList.contains('confirm')) btn.click();
      return true;
    }
    if (ev.key === 'Enter' && art === 'entscheidung') {
      // Confirms a marked choice, but only where Enter means nothing else: never on a button, link
      // or field, which do their own thing (Weiter, Ändern, Anmerkung), never both (Review K2).
      // The exception: an option button (data-ent-opt) holding the focus after a mouse click, with a
      // mark set: Enter confirms, and the button's own click (a toggle) must not fire.
      const istOption = tag === 'BUTTON' && ev.target.dataset?.entOpt !== undefined;
      if (!istOption && /^(BUTTON|A|INPUT|TEXTAREA|SELECT)$/.test(tag || '')) return false;
      const ok = document.querySelector('#pbFuer .pb-ent-bestaetigen');
      if (ok && !ok.disabled) {
        ev.preventDefault();
        ok.click();
        return true;
      }
      return false;
    }
    if (ev.key === 'Escape' && art === 'entscheidung') {
      const d = this._boardCurrent?.();
      const e = d ? this._boardFuerEnt(c, d) : null;
      if (e && this._boardEntWahl(e.id)) {
        this._boardEntWaehlen(e.id, null);
        ev.preventDefault();
        this._boardRenderFuer();
        return true;
      }
      return false;
    }
    if (ev.key === 'Enter') {
      const btn = document.getElementById('pbFuerApprove');
      // Only where Enter means nothing else: focus on another button (Nachbessern, a card in the
      // stack, a link) is Joe moving on, not confirming.
      const free = ev.target === btn || [document, document.body, document.documentElement].includes(ev.target);
      if (free && btn?.classList.contains('confirm') && !btn.disabled) {
        ev.preventDefault();
        btn.click();
        return true;
      }
      return false;
    }
    if (ev.key === 'n' && art === 'abnahme') {
      if (b.fuerOpen !== 'grund') this._boardFuerOpen('grund');
      ev.preventDefault();
      return true;
    }
    if (ev.key === 'm') {
      if (b.fuerOpen !== 'anm') this._boardFuerOpen('anm');
      ev.preventDefault();
      return true;
    }
    if (/^[1-9]$/.test(ev.key) && art === 'entscheidung') {
      // Only marks (a second press lifts it); "Bestätigen" or Enter sends.
      const btn = document.querySelectorAll('#pbFuer .pb-fuer-opt[data-key]')[Number(ev.key) - 1];
      if (btn && !btn.disabled) btn.click();
      return true;
    }
    return false;
  },
});
