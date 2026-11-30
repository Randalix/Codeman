/**
 * @fileoverview Plan Board milestone profile "Steckbrief" (downstream, Randalix fork; see
 * board-ziel-ui.js and src/board/board-ms-info.ts).
 *
 * A click on a milestone head on Stufe 2 (or a finished milestone in the "Erledigt" box) opens
 * the profile as a panel over the map (GET /api/board/projekt/:p/meilenstein/:key): the sentence
 * for Joe, the current pictures with their parts, the parts cards show under the milestone's part
 * names ("aus Karte …"), the area's fields in their order (an empty one says "noch offen"), each
 * with its history to unfold, the concept, the cards that belong here, earlier pictures. Agents
 * fill it with `codeman agent board meilenstein-info`; Joe only reads. Escape or ✕ closes.
 * Same rules as board-ui.js: server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge, boardTime, boardTeileEl, BOARD_TEIL_ST),
 *   board-media-ui.js (boardUrl, _boardOpenLightbox), board-ziel-ui.js (_boardZielGo, boardKurzTitel)
 * @loadorder after board-ziel-ui.js
 */

/** How long a profile may stay without an answer before one automatic retry (and again before the error). */
const BOARD_SB_WARTEN_MS = 10_000;
/** After a 5xx or a network failure: the one automatic retry comes after this. */
const BOARD_SB_NOCHMAL_MS = 2_000;

/** The envelope of a board answer: `{ success: true, data }` gives data, `{ success: false }` nothing, a bare body itself. */
function boardSbEntpacken(body) {
  if (body && typeof body === 'object') {
    if (body.success === false) return null;
    if (body.success === true && 'data' in body) return body.data;
  }
  return body;
}

Object.assign(CodemanApp.prototype, {
  /** Open the profile of milestone `key` of the shown project. */
  _boardSteckbriefOpen(key) {
    const b = this._board;
    b.steckbrief = { key, data: null, error: null };
    this._renderBoard();
    this._boardSteckbriefLoad();
  },

  _boardSteckbriefClose() {
    const b = this._board;
    if (!b.steckbrief) return;
    const key = b.steckbrief.key;
    this._boardSteckbriefStop(b.steckbrief);
    b.steckbrief = null;
    this._renderBoard();
    document.querySelector(`.pb-msk[data-n="ms-${boardCssEsc(key)}"]`)?.focus?.();
  },

  /**
   * (Re)load the open profile. Every call is a RUN with a number: an answer of an overtaken run never overwrites a
   * newer one (also a late one), and the earlier request is aborted, so two are never in flight. While there is no
   * data a watchdog waits `BOARD_SB_WARTEN_MS`: no answer = ONE automatic retry, no answer to that either = the error
   * "Konnte nicht laden" with a button (`_boardSteckbriefNeuLaden`); no page stays on "Lädt …" for good. A failed
   * reload keeps the profile that is showing.
   *
   * The answer is read from the response itself (`_api`, not `_apiJson`, which drops the status): 404 is "this point
   * has no profile" (a sub point, a topic, a wrong link) and is neither an error line nor a retry; another 4xx is the
   * error line at once, no automatic retry; a 5xx or a network failure gets ONE retry after `BOARD_SB_NOCHMAL_MS`,
   * then the error line. An aborted request is an overtaken run (`_boardSteckbriefStop` raised the number) and
   * never an error.
   */
  _boardSteckbriefLoad(opt = {}) {
    // Never a promise without a catch: callers do not wait for it (a direct call, a board update), so anything that
    // goes wrong inside the run is logged here and never becomes an unhandled rejection.
    return this._boardSteckbriefLauf(opt).catch((err) => {
      console.error('[board] profile load failed:', err);
    });
  },

  async _boardSteckbriefLauf(opt = {}) {
    const b = this._board;
    const s = b?.steckbrief;
    const projekt = s?.projekt || this._boardProjekt();
    if (!s || !projekt) return;
    // The early request of a direct call is still on its way and has no data yet: a passive refresh (the board list
    // arriving, a board update) must not abort it for a second one. The watchdog, its retry and "Neu laden" pass `neu`.
    if (s.laedt && s.frueh && !s.data && !opt.neu) return;
    // A known "no profile here" stays until the page asks on purpose (Neu laden, another selection): a redraw
    // must never start the same request again.
    if (s.nichtDa) return;
    this._boardSteckbriefStop(s);
    const lauf = s.lauf;
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    s.ctl = ctl;
    s.laedt = true;
    if (!s.data) s.timer = setTimeout(() => this._boardSteckbriefZeit(s, lauf), BOARD_SB_WARTEN_MS);
    const url = `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(s.key)}`;
    let res = null;
    try {
      res = await this._api(url, ctl ? { signal: ctl.signal } : {});
    } catch {
      // `_api` missing or throwing counts as a network failure (one retry, then the line with its button); an abort
      // has already been dropped as an overtaken run below.
      res = null;
    }
    const ueberholt = () => b.steckbrief !== s || lauf !== s.lauf || projekt !== (s.projekt || this._boardProjekt());
    // Overtaken (another run, the page left, another project): dropped, nothing of it is kept.
    if (ueberholt()) return;
    let d = null;
    if (res?.ok) {
      try {
        d = boardSbEntpacken(await res.json());
      } catch {
        d = null;
      }
      if (ueberholt()) return;
    }
    clearTimeout(s.timer);
    s.timer = null;
    s.laedt = false;
    s.ctl = null;
    const status = res ? res.status : 0;
    if (d && d.key === s.key) {
      s.wiederholt = false;
      s.nichtDa = false;
      // Unchanged (most board updates are other cards): no redraw.
      const json = JSON.stringify(d);
      if (json === s.json && !s.error) return;
      s.json = json;
      s.data = d;
      s.error = null;
      this._renderBoard();
      return;
    }
    // A failed reload keeps the profile that is showing.
    if (s.data) return;
    if (status === 404) {
      // No profile for this key: no error line, no retry.
      s.nichtDa = true;
      s.error = null;
      this._renderBoard();
      return;
    }
    if ((status === 0 || status >= 500) && !s.wiederholt) {
      s.wiederholt = true;
      s.laedt = true;
      s.nochmal = setTimeout(() => {
        s.nochmal = null;
        if (b.steckbrief === s && s.lauf === lauf && !s.data) this._boardSteckbriefLoad({ neu: true });
      }, BOARD_SB_NOCHMAL_MS);
      return;
    }
    s.error = 'Steckbrief konnte nicht geladen werden.';
    s.zeit = false;
    this._renderBoard();
  },

  /**
   * Early start (direct call `#/p/<key>`): as soon as the key is known from the address and the project is known (the
   * one shown, else the one remembered in this browser), the profile is asked for, in parallel with the tree and the
   * rest. The run is the ordinary one (number, retry, abort); the tree's selection finds it running and starts no
   * second request. Without a known project nothing starts here (the tree's way does it).
   */
  _boardSteckbriefFrueh(key) {
    const b = this._board;
    if (!b || typeof key !== 'string' || !key) return false;
    let projekt = (b.list?.projekte?.length ? this._boardProjekt() : null) || b.projekt || null;
    if (!projekt) {
      try {
        projekt = localStorage.getItem(BOARD_PROJEKT_KEY);
      } catch {
        projekt = null;
      }
    }
    if (!projekt) return false;
    if (b.steckbrief?.key === key && b.steckbrief.projekt === projekt) return true;
    this._boardSteckbriefStop?.(b.steckbrief);
    b.steckbrief = { key, data: null, error: null, projekt, frueh: true };
    this._boardSteckbriefLoad();
    return true;
  },

  /** An early run for a key the tree does not know (a wrong link): dropped without a word. */
  _boardSteckbriefFruehVerwerfen(key) {
    const b = this._board;
    const s = b?.steckbrief;
    if (!s?.frueh || s.key !== key) return;
    this._boardSteckbriefStop(s);
    b.steckbrief = null;
  },

  /** Ends what a profile still waits for: the watchdog, the request, and any answer of the run (it is overtaken). */
  _boardSteckbriefStop(s) {
    if (!s) return;
    clearTimeout(s.timer);
    s.timer = null;
    clearTimeout(s.nochmal);
    s.nochmal = null;
    s.ctl?.abort?.();
    s.ctl = null;
    s.laedt = false;
    s.lauf = (s.lauf || 0) + 1;
  },

  /**
   * The watchdog fired: no answer in time. Only for the profile that is still shown and still without data. The
   * first time one retry (the old request is aborted by the new run), the second time the error with its button.
   */
  _boardSteckbriefZeit(s, lauf) {
    const b = this._board;
    if (!b || b.steckbrief !== s || s.lauf !== lauf || s.data) return;
    // A closed page gets no retry: the point page is gone, the old profile panel is not shown either.
    if (b.view === 'baum' && !b.baum?.seite && !b.punktWartet) return;
    if (!s.wiederholt) {
      s.wiederholt = true;
      this._boardSteckbriefLoad({ neu: true });
      return;
    }
    this._boardSteckbriefStop(s);
    s.error = 'Konnte nicht laden';
    s.zeit = true;
    this._renderBoard();
  },

  /** The button "Neu laden": fetches only this profile again (the error and the retry mark are reset). */
  _boardSteckbriefNeuLaden() {
    const s = this._board?.steckbrief;
    if (!s) return;
    s.error = null;
    s.zeit = false;
    s.wiederholt = false;
    s.nichtDa = false;
    // The load first (it marks "loading"), then the redraw: the page must not start a second one itself.
    this._boardSteckbriefLoad({ neu: true });
    this._renderBoard();
  },

  /** "Konnte nicht laden · Neu laden": the line for a profile that did not come, with its button (44 px on a phone). */
  _boardSteckbriefFehlerEl() {
    const p = boardEl('p', 'pb-note pb-sb-fehler');
    p.append('Konnte nicht laden · ');
    const k = boardEl('button', 'pb-btn pb-sb-neu', 'Neu laden');
    k.type = 'button';
    k.onclick = () => this._boardSteckbriefNeuLaden();
    p.append(k);
    return p;
  },

  /**
   * The panel (appended by _boardRenderZiel while a profile is open). A redraw keeps what Joe
   * unfolded, where he scrolled and what had focus.
   */
  _boardSteckbriefEl() {
    const b = this._board;
    const s = b.steckbrief;
    const old = document.querySelector('.pb-sb');
    const keep = old && {
      open: new Set([...old.querySelectorAll('details[open]')].map((x) => x.dataset.sb)),
      scroll: old.querySelector('.pb-sb-body')?.scrollTop ?? 0,
      focus: [...old.querySelectorAll('button, [tabindex], summary')].indexOf(document.activeElement),
    };
    const wrap = boardEl('div', 'pb-sb-w');
    wrap.onclick = (ev) => {
      if (ev.target === wrap) this._boardSteckbriefClose();
    };
    const p = boardEl('section', 'pb-sb');
    p.setAttribute('role', 'dialog');
    p.setAttribute('aria-modal', 'true');
    p.setAttribute('aria-label', 'Steckbrief');
    const close = boardEl('button', 'pb-btn pb-sb-zu', '✕');
    close.type = 'button';
    close.title = 'Schließen (Esc)';
    close.setAttribute('aria-label', 'Steckbrief schließen');
    close.onclick = () => this._boardSteckbriefClose();
    const d = s.data;
    const head = boardEl('header', 'pb-sb-kopf');
    const ms = this._boardZielAllMs(b.karte || { bereiche: [], ohneBereich: { meilensteine: [] } }).find(
      (x) => x.key === s.key
    );
    const area = (b.karte?.bereiche || []).find((x) => x.key === (d?.bereich ?? ms?.bereich));
    if (area) head.style.setProperty('--zf', boardZielFarbe(area.farbe));
    head.append(boardEl('small', null, `Steckbrief${area ? ` · ${area.name}` : ''}`));
    head.append(boardEl('h2', null, d?.name ?? ms?.name ?? s.key));
    if (d) {
      head.append(
        boardEl(
          'span',
          `pb-sb-status ${d.status === 'fertig' ? 'fertig' : 'offen'}`,
          d.status === 'fertig' ? 'fertig' : 'offen'
        )
      );
    }
    head.append(close);
    p.append(head);
    const body = boardEl('div', 'pb-sb-body');
    p.append(body);
    wrap.append(p);
    if (!d) {
      body.append(s.error ? this._boardSteckbriefFehlerEl() : boardEl('p', 'pb-note', 'Lädt den Steckbrief …'));
      return wrap;
    }
    const lightbox = (list, k) => this._boardOpenLightbox?.(list, k);
    const msSrc = (id) =>
      boardUrl(
        `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}/kopie/${encodeURIComponent(id)}`
      );

    // The sentence for Joe.
    if (d.joe) {
      const j = this._boardBText
        ? this._boardBText('p', 'pb-sb-joe', d.joe.wert, { ohne: d.thema ? `punkt:${d.key}` : null })
        : boardEl('p', 'pb-sb-joe', d.joe.wert);
      j.append(boardEl('small', null, ` – ${d.joe.autor}, vor ${boardAge(d.joe.ts)}`));
      body.append(j);
    }

    // A theme: text state, "Stimmt so", who answers (board-thema-ui.js).
    this._boardThemaKopf?.(body, d);

    // Current pictures with their parts.
    const media = boardEl('div', 'pb-sb-bilder');
    if (d.bilder) {
      media.append(boardTeileEl(`ms:${d.projekt}:${d.key}`, d.bilder.teile, d.bilder.refs, lightbox, msSrc));
      media.append(boardEl('small', 'pb-sb-her', `Bilder von ${d.bilder.autor}, ${boardTime(d.bilder.ts, true)}`));
    } else media.append(boardEl('div', 'pb-teil-ohne pb-sb-leer', 'Noch kein Bild vom aktuellen Stand.'));
    body.append(media);

    // Parts the project's cards show under this milestone's part names.
    if (d.kartenTeile?.length) {
      const sec = boardEl('div', 'pb-sb-kt');
      sec.append(boardEl('h3', null, 'Teile aus Karten'));
      // One list over all parts with a picture or video: the arrows page through them.
      const ktSrc = (t) => boardUrl(`/api/board/${encodeURIComponent(t.task)}/kopie/${encodeURIComponent(t.bild)}`);
      const mitBild = d.kartenTeile.filter((t) => t.bild && /^(image|video)\//.test(t.mime || ''));
      const ktList = mitBild.map((t) => ({
        kind: t.mime.startsWith('video/') ? 'video' : 'bild',
        name: t.name,
        title: boardKurzTitel(t.title),
        src: ktSrc(t),
        ...(t.text ? { hinweis: t.text } : {}),
      }));
      for (const t of d.kartenTeile) {
        const row = boardEl('div', 'pb-sb-kteil');
        const pic = boardEl('span', 'pb-sb-kbild');
        if (t.bild && t.mime?.startsWith('image/')) {
          const src = boardUrl(`/api/board/${encodeURIComponent(t.task)}/kopie/${encodeURIComponent(t.bild)}`);
          const img = boardEl('img');
          img.alt = t.name;
          img.setAttribute('loading', 'lazy');
          img.src = src;
          img.tabIndex = 0;
          img.setAttribute('role', 'button');
          img.title = 'Groß ansehen';
          img.onclick = () => lightbox(ktList, Math.max(0, mitBild.indexOf(t)));
          img.onkeydown = (ev) => {
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault();
              img.onclick();
            }
          };
          pic.append(img);
        } else if (t.bild && t.mime?.startsWith('video/')) {
          const v = boardEl('button', 'pb-teil-ohne pb-sb-kvideo', '▶ Video');
          v.type = 'button';
          v.title = 'Groß ansehen';
          v.onclick = () => lightbox(ktList, Math.max(0, mitBild.indexOf(t)));
          pic.append(v);
        } else pic.append(boardEl('span', 'pb-teil-ohne', t.bild ? '▶ Video' : 'kein Bild'));
        const tx = boardEl('div', 'pb-sb-ktx');
        const st = BOARD_TEIL_ST[t.zustand] ?? BOARD_TEIL_ST.offen;
        const line = boardEl('div');
        line.append(boardEl('b', null, t.name), boardEl('span', `pb-teil-st ${st.cls}`, st.label));
        tx.append(line);
        if (t.text) tx.append(boardEl('p', null, t.text));
        const go = boardEl('button', 'pb-link', `aus Karte „${boardKurzTitel(t.title)}“`);
        go.type = 'button';
        go.title = t.title;
        go.onclick = () => this._boardSteckbriefToCard(t.task, d.bereich);
        tx.append(go, boardEl('small', null, ` · vor ${boardAge(t.ts)}`));
        row.append(pic, tx);
        sec.append(row);
      }
      body.append(sec);
    }

    // Fields in the area's order; an empty one says so.
    const dl = boardEl('dl', 'pb-sb-felder');
    for (const f of d.felder) {
      const dt = boardEl(
        'dt',
        null,
        f.key === 'beispiel' && d.beispielLevel?.name ? `Am Beispiel ${d.beispielLevel.name}` : f.label
      );
      const dd = boardEl('dd', f.aktuell ? null : 'offen');
      dd.dataset.feld = f.key;
      if (f.aktuell) {
        dd.append(this._boardFeldWert ? this._boardFeldWert(f, d) : boardEl('span', 'pb-sb-wert', f.aktuell.wert));
        if (f.aktuell.uebersteuert) dd.append(boardEl('span', 'pb-sb-mark', 'Fachbegriffe übersteuert'));
        dd.append(boardEl('small', 'pb-sb-her', `${f.aktuell.autor}, vor ${boardAge(f.aktuell.ts)}`));
      } else dd.append(boardEl('span', 'pb-sb-wert', 'noch offen'));
      const older = f.aktuell ? f.verlauf.slice(1) : f.verlauf;
      if (older.length) dd.append(this._boardSteckbriefVerlauf(older, f.key));
      dl.append(dt, dd);
    }
    body.append(dl);

    if (d.konzept) {
      const k = boardEl('p', 'pb-sb-konzept');
      k.append(boardEl('b', null, 'Konzept: '), document.createTextNode(d.konzept));
      body.append(k);
    }

    // A theme: Joe's words, how it came about, the questions about it.
    this._boardThemaFuss?.(body, d);
    // Section bar, wiki excerpts, open proposals (board-plus-ui.js).
    this._boardSteckbriefPlus?.(body, d);

    // Decisions filed under this milestone (index, Block 7): Joe's clicks and answers apart from
    // what was recorded automatically (import, extractor), which never reads as his click.
    if (d.entscheide?.length) {
      const sec = boardEl('div', 'pb-sb-ents');
      sec.append(boardEl('h3', null, `Entscheidungen (${d.entscheide.length})`));
      for (const e of d.entscheide.slice(0, 30)) {
        const her = boardIndexHerkunft(e);
        const row = boardEl('div', `pb-sb-ent ${her.cls}`);
        row.append(boardEl('p', null, e.text));
        const meta = boardEl('small', 'pb-sb-her', `${her.label} · ${boardTime(e.ts, true)}`);
        if (her.warn) meta.append(boardEl('span', 'pb-sb-mark', her.warn));
        row.append(meta);
        if (e.task) {
          const go = boardEl('button', 'pb-link', 'zur Karte');
          go.type = 'button';
          go.onclick = () => this._boardSteckbriefToCard(e.task, d.bereich);
          row.append(go);
        }
        sec.append(row);
      }
      body.append(sec);
    }

    // Cards that belong here.
    const kc = boardEl('div', 'pb-sb-karten');
    kc.append(boardEl('h3', null, `Karten (${d.karten.length})`));
    if (!d.karten.length) kc.append(boardEl('p', 'pb-note', 'Noch keine Karte zugeordnet.'));
    for (const c of d.karten) {
      const card = (b.list?.cards || []).find((x) => x.task === c.task);
      const st = this._boardZielSt(card || { category: c.category });
      const btn = boardEl('button', `pb-sb-karte st-${st}`);
      btn.type = 'button';
      btn.title = c.title;
      btn.append(boardEl('span', 'pb-sb-kt-t', boardKurzTitel(c.title)));
      btn.append(boardEl('small', null, `${BOARD_ZIEL_ST[st]}${c.warum === 'teil' ? ' · über einen Teil' : ''}`));
      btn.onclick = () => this._boardSteckbriefToCard(c.task, d.bereich);
      kc.append(btn);
    }
    body.append(kc);

    if (d.joeVerlauf.length > 1 || d.bilderVerlauf.length) {
      const more = boardEl('details', 'pb-sb-mehr');
      more.dataset.sb = 'mehr';
      more.append(boardEl('summary', null, 'Früher'));
      for (const j of d.joeVerlauf.slice(1)) {
        const q = boardEl('p', 'pb-sb-joe alt', j.wert);
        q.append(boardEl('small', null, ` – ${j.autor}, ${boardTime(j.ts, true)}`));
        more.append(q);
      }
      for (const set of d.bilderVerlauf) {
        more.append(boardEl('small', 'pb-sb-her', `Bilder von ${set.autor}, ${boardTime(set.ts, true)}`));
        more.append(boardTeileEl(`ms:${d.projekt}:${d.key}:${set.ts}`, set.teile, set.refs, lightbox, msSrc));
      }
      body.append(more);
    }
    if (keep) {
      for (const det of p.querySelectorAll('details')) det.open = keep.open.has(det.dataset.sb);
      // After _boardRenderZiel has put the panel in place.
      queueMicrotask(() => {
        body.scrollTop = keep.scroll;
        if (keep.focus >= 0) p.querySelectorAll('button, [tabindex], summary')[keep.focus]?.focus?.();
      });
    } else queueMicrotask(() => close.focus?.());
    body.append(
      boardEl(
        'p',
        'pb-quelle',
        `${d.eintraege} Einträge von Agenten (codeman agent board meilenstein-info). Kein Eintrag hier ist Joes Wort.`
      )
    );
    return wrap;
  },

  /** A field's earlier values, folded. */
  _boardSteckbriefVerlauf(list, key) {
    const det = boardEl('details', 'pb-sb-verlauf');
    det.dataset.sb = `v-${key}`;
    det.append(boardEl('summary', null, `Verlauf (${list.length})`));
    const ul = boardEl('ul');
    for (const v of list) {
      const li = boardEl('li', v.wert ? null : 'leer', v.wert || 'geleert');
      li.append(boardEl('small', null, ` – ${v.autor}, ${boardTime(v.ts, true)}`));
      ul.append(li);
    }
    det.append(ul);
    return det;
  },

  _boardSteckbriefToCard(task, bereich) {
    this._board.steckbrief = null;
    this._boardZielGo(3, bereich ?? null, task);
  },
});

/**
 * How an index entry came about, in Joe's words: his click on the board, his answer at a card,
 * a decision a session recorded, or one recorded automatically (always named as such, with its
 * source, e.g. "automatisch erfasst, Quelle tw:<uuid>"). `warn` marks what needs a second look.
 */
function boardIndexHerkunft(e) {
  if (e.art === 'klick') {
    const was = e.unterart === 'nachbessern' ? 'Nachbessern' : 'Abnahme';
    const schwach = e.herkunft === 'api' || /api|lokal/.test(e.quelle || '');
    return {
      cls: 'joe',
      label: `${was}, Board-Klick von Joe${e.quelle ? ` (${e.quelle})` : ''}`,
      warn: schwach ? 'nicht über die Oberfläche' : null,
    };
  }
  if (e.art === 'board-entscheidung')
    return {
      cls: 'joe',
      label: 'Joes Antwort an der Karte',
      warn: e.herkunft === 'api' ? 'nicht über die Oberfläche' : null,
    };
  if (e.art === 'beziehung')
    return {
      cls: e.automatisch ? 'auto' : 'sess',
      label: `Beziehung (${e.herkunft})`,
      warn: e.belegt ? null : 'Vorschlag',
    };
  const unbelegt = e.belegt === false ? 'Vorschlag, unbelegt' : null;
  if (e.automatisch) return { cls: 'auto', label: `automatisch erfasst, Quelle ${e.quelle}`, warn: unbelegt };
  return { cls: 'sess', label: `von einer Session erfasst, Quelle ${e.quelle}`, warn: unbelegt };
}
