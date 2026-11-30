/**
 * @fileoverview Plan Board project view "Zielkarte" (downstream, Randalix fork; see board-ui.js).
 *
 * Three zoom levels over the project map (GET /api/board/projekt/:key/karte, board-map.ts):
 * - Stufe 1 "Bereiche": the game's areas with counters, a dot per card and the "baut auf" arrows
 *   towards the release. Areas without any arrow (they carry everything) sit in a strip below.
 *   Under it "Erledigt": what finished in the last days (Taskwarrior, else only board approvals).
 * - Stufe 2 "Meilensteine": one area opened. Finished milestones folded into one box, then a
 *   column per open milestone with its cards as tiles, then the cards without a milestone.
 *   Left the areas it builds on, right the ones it enables.
 * - Stufe 3 "Schritte": one card. The card's steps as a picture sequence (board-ui.js
 *   _renderBoardFlow), the left column says where it comes from and what depends on it.
 *
 * "im Projekt zeigen" (board-fuerdich-ui.js) sets `_board.zielFokus`; the map then opens at the
 * card's area with its tile marked. Keys (outside text fields): Escape or "-" zooms out; on the
 * map N opens "+ Aufgabe" (a draft prefilled from the area, to its lead or the coordinator) and
 * P "+ Punkt" (a point of the area, Stufe 1, Block 6b+).
 * A milestone head opens its profile (Steckbrief, board-steckbrief-ui.js) as a panel.
 * Same rules as board-ui.js: server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge, boardKurzTitelUi, BOARD_SVG_NS), board-media-ui.js (boardUrl),
 *   board-plan-ui.js (boardPost, _boardModal, _boardOpenDraft),
 *   board-fuerdich-ui.js (_boardRenderView calls _boardRenderZiel, _boardFuerThumb)
 * @loadorder after board-fuerdich-ui.js
 */

/** A card's state on the map: label and css class. */
const BOARD_ZIEL_ST = {
  joe: 'wartet auf dich',
  haengt: 'hängt > 48 h',
  laeuft: 'läuft',
  plan: 'Plan',
  ok: 'abgenommen',
};
const BOARD_ZIEL_ORDER = { joe: 0, haengt: 1, laeuft: 2, plan: 3, ok: 4 };
const BOARD_ZIEL_TITEL_MAX = 70;

/** A title cut for tiles and crumbs (board-ui.js boardKurzTitelUi). */
function boardKurzTitel(t) {
  return boardKurzTitelUi(t, BOARD_ZIEL_TITEL_MAX);
}

/** Attribute selector value (task uuids and area keys; CSS.escape where the browser has it). */
function boardCssEsc(v) {
  return window.CSS?.escape ? window.CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&');
}

/** A point key from its name: lower case, umlauts spelled out, a suffix when it is taken. */
function boardPunktKey(name, punkte) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  if (!base) return null;
  const taken = new Set((punkte || []).map((p) => p.key));
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}-${i}`;
  return key;
}

function boardZielFarbe(f) {
  return /^#[0-9a-f]{3,8}$/i.test(f || '') ? f : '#9fadba';
}

Object.assign(CodemanApp.prototype, {
  _boardZielStufe() {
    const b = this._board;
    if (b.zielStufe === 3 && b.task) return 3;
    return b.zielStufe === 2 ? 2 : 1;
  },

  _boardZielSt(c) {
    if (!c) return 'laeuft';
    if (c.wartet || c.category === 'wait') return 'joe';
    if (c.category === 'stuck') return 'haengt';
    if (c.category === 'plan') return 'plan';
    if (c.category === 'ok') return 'ok';
    return 'laeuft';
  },

  _boardZielCards() {
    return new Map(this._boardProjectCards().map((c) => [c.task, c]));
  },

  _boardZielAllMs(m) {
    return [...m.bereiche.flatMap((x) => x.meilensteine), ...m.ohneBereich.meilensteine];
  },

  /** Go to a zoom level. `bereich` null means "ohne Bereich" on Stufe 2. */
  /** `mark`: the card whose tile Stufe 2 highlights (and scrolls to); any other move clears it. */
  _boardZielGo(stufe, bereich, task, mark) {
    const b = this._board;
    // The overview levels (areas, milestones) are gone: the way there ends at the node in the tree.
    if (stufe < 3 && !b.zielAlt) {
      void this._boardZielGoBaum(bereich, mark);
      return;
    }
    b.steckbrief = null;
    // The card is the one thing the old project view still shows (K1): from the tree it takes the view.
    if (stufe === 3) b.view = 'projekt';
    b.zielStufe = stufe;
    b.zielMark = mark ?? null;
    if (stufe >= 2) b.zielBereich = bereich ?? null;
    if (stufe === 3 && task && task !== b.task) {
      b.task = task;
      b.nid = null;
      this._loadBoardDetail();
    }
    this._renderBoard();
    if (stufe < 3) document.getElementById('pbZiel')?.scrollTo?.(0, 0);
  },

  /** What an entry on level 1 or 2 means now: the tree, the card's node when one is marked, else the area. */
  _boardZielGoBaum(bereich, mark) {
    if (mark) return this._boardBaumZeigenKarte(mark);
    return this._boardBaumZeigen(bereich ? [`bereich:${bereich}`] : []);
  },

  /** A state left on level 1 or 2 (an open tab at the roll-out, a stray entry) is shown as the tree. */
  _boardZielZuBaum() {
    const b = this._board;
    const f = b.zielFokus;
    const mark = f?.task ?? b.zielMark ?? null;
    const bereich = f ? f.bereich : b.zielBereich;
    b.zielFokus = null;
    b.zielMark = null;
    b.zielStufe = 1;
    b.view = 'baum';
    b.steckbrief = null;
    void this._boardZielGoBaum(bereich, mark);
  },

  /**
   * The project view: crumbs and zoom, then Stufe 1/2 here (returns true) or Stufe 3, which
   * board-ui.js renders in its card layout (returns false).
   */
  _boardRenderZiel() {
    const b = this._board;
    const box = document.getElementById('pbZiel');
    const app = document.getElementById('pbApp');
    const filters = document.getElementById('pbFilters');
    if (b.zielFokus) {
      // "im Projekt zeigen": open at the card's area, its tile marked (once).
      const f = b.zielFokus;
      b.zielFokus = null;
      b.zielMark = f.task;
      b.zielStufe = 2;
      b.zielBereich = f.bereich ?? null;
    }
    if (filters) filters.hidden = true;
    this._boardRenderKrumen();
    const stufe = this._boardZielStufe();
    if (box) box.hidden = stufe === 3;
    if (app) app.hidden = stufe !== 3;
    // Stufe 3 renders elsewhere: no profile panel left behind in the hidden map.
    if (stufe === 3) box?.querySelector('.pb-sb-w')?.remove();
    if (stufe === 3 || !box) return false;
    this._renderBoardTop();
    box.replaceChildren();
    const m = b.karte;
    if (!b.list || !m) {
      box.append(boardEl('p', 'pb-note', b.error || 'Lädt die Zielkarte …'));
      return true;
    }
    if (stufe === 1) this._boardZielStufe1(box, m);
    else this._boardZielStufe2(box, m);
    if (b.steckbrief && this._boardSteckbriefEl) box.append(this._boardSteckbriefEl());
    return true;
  },

  _boardRenderKrumen() {
    const nav = document.getElementById('pbKrumen');
    if (!nav) return;
    const b = this._board;
    nav.hidden = b.view !== 'projekt';
    nav.replaceChildren();
    if (nav.hidden) return;
    const m = b.karte;
    const stufe = this._boardZielStufe();
    if (!b.zielAlt) {
      // The card: no tabs, no levels, one way back.
      const back = boardEl('button', 'pb-btn pb-karte-zurueck', '← Baum');
      back.type = 'button';
      back.title = 'Zurück in den Baum (Esc)';
      back.onclick = () => this._boardBaumZeigenKarte(b.task);
      const c = this._boardZielCards().get(b.task);
      nav.append(back, boardEl('span', 'pb-krume akt', boardKurzTitel(c?.title ?? b.task ?? '')));
      return;
    }
    const crumb = (txt, on, fn) => {
      const x = boardEl('button', `pb-krume${on ? ' akt' : ''}`, txt);
      x.type = 'button';
      x.onclick = fn;
      return x;
    };
    nav.append(crumb(m?.name ?? this._boardProject()?.name ?? 'Projekt', stufe === 1, () => this._boardZielGo(1)));
    const cardArea = b.task ? m?.zuordnung?.[b.task]?.bereich : undefined;
    const area = stufe === 3 && cardArea !== undefined ? cardArea : b.zielBereich;
    if (stufe >= 2) {
      const a = m?.bereiche.find((x) => x.key === area);
      nav.append(
        boardEl('span', 'pb-krume-sep', '›'),
        crumb(a ? a.name : 'ohne Bereich', stufe === 2, () => this._boardZielGo(2, area))
      );
    }
    if (stufe === 3) {
      const c = this._boardZielCards().get(b.task);
      nav.append(
        boardEl('span', 'pb-krume-sep', '›'),
        boardEl('span', 'pb-krume akt', boardKurzTitel(c?.title ?? b.task))
      );
    }
    if (m?.quelle === 'vorlaeufig') {
      const v = boardEl('span', 'pb-pill', 'vorläufig');
      v.title = 'Meilensteine aus board.json und dem Board, bis Taskwarrior sie liefert';
      nav.append(v);
    }
    const zoom = boardEl('span', 'pb-zoom');
    zoom.setAttribute('role', 'group');
    zoom.setAttribute('aria-label', 'Zoom');
    ['Bereiche', 'Meilensteine', 'Schritte'].forEach((t, i) => {
      const z = boardEl('button', 'pb-chip', `${i + 1} ${t}`);
      z.type = 'button';
      z.setAttribute('aria-pressed', String(stufe === i + 1));
      if (i === 2 && !b.task) {
        z.disabled = true;
        z.title = 'Erst eine Karte wählen';
      }
      z.onclick = () =>
        i === 0 ? this._boardZielGo(1) : i === 1 ? this._boardZielGo(2, area) : this._boardZielGo(3, area, b.task);
      zoom.append(z);
    });
    nav.append(zoom);
    if (stufe < 3) {
      const neu = (txt, title, fn) => {
        const x = boardEl('button', 'pb-chip', txt);
        x.type = 'button';
        x.title = title;
        x.onclick = fn;
        return x;
      };
      nav.append(
        neu('+ Aufgabe', 'Neue Aufgabe hier (Taste N)', () => this._boardZielNeuAufgabe()),
        neu('+ Punkt', 'Neuer Punkt hier (Taste P)', () => this._boardZielNeuPunkt())
      );
    }
  },

  // ── Stufe 1: areas ───────────────────────────────────────────────────────

  _boardZielStufe1(box, m) {
    const cards = this._boardZielCards();
    const into = new Map(m.bereiche.map((x) => [x.key, []]));
    for (const x of m.bereiche) for (const p of x.bautAuf || []) into.get(p.nach)?.push(x.key);
    // Column = longest "baut auf" path to the area, so the release ends up rightmost.
    const depth = new Map();
    const deep = (k, seen) => {
      if (depth.has(k)) return depth.get(k);
      if (seen.has(k)) return 0;
      seen.add(k);
      const d = Math.max(-1, ...(into.get(k) || []).map((p) => deep(p, seen))) + 1;
      depth.set(k, d);
      return d;
    };
    const linked = m.bereiche.filter((x) => (x.bautAuf || []).length || (into.get(x.key) || []).length);
    const loose = m.bereiche.filter((x) => !linked.includes(x));
    const grid = boardEl('div', 'pb-ziele');
    const rows = new Map();
    for (const x of linked) {
      const col = deep(x.key, new Set());
      const row = (rows.get(col) ?? 0) + 1;
      rows.set(col, row);
      const el = this._boardZielBereich(x, m, cards);
      el.style.gridColumn = String(col + 1);
      el.style.gridRow = String(row);
      grid.append(el);
    }
    const stage = boardEl('div', 'pb-buehne');
    stage.append(grid);
    box.append(stage);
    if (loose.length) {
      const strip = boardEl('div', 'pb-ziel-fund');
      for (const x of loose) strip.append(this._boardZielBereich(x, m, cards, true));
      strip.append(boardEl('span', 'pb-note', 'trägt alle Bereiche, darum ohne Pfeile'));
      box.append(strip);
    }
    if (m.ohneBereich.karten.length || m.ohneBereich.meilensteine.length) {
      const o = boardEl('button', 'pb-ziel-ohne');
      o.type = 'button';
      o.append(
        boardEl('b', null, 'Ohne Bereich'),
        boardEl(
          'span',
          null,
          `${m.ohneBereich.karten.length} Karten, ${m.ohneBereich.meilensteine.length} Meilensteine`
        )
      );
      o.onclick = () => this._boardZielGo(2, null);
      box.append(o);
    }
    box.append(this._boardZielErledigt(m, undefined));
    const paare = linked.flatMap((x) => (x.bautAuf || []).map((p) => ({ von: x.key, nach: p.nach })));
    this._boardZielArrows = () => this._boardZielPfeile(stage, paare);
    requestAnimationFrame(() => this._boardZielArrows?.());
  },

  _boardZielBereich(x, m, cards, flat = false) {
    const z = x.zaehler;
    const el = boardEl('button', `pb-bereich${z.wartet ? ' joe' : ''}${flat ? ' flach' : ''}`);
    el.type = 'button';
    el.dataset.n = x.key;
    el.style.setProperty('--zf', boardZielFarbe(x.farbe));
    el.onclick = () => this._boardZielGo(2, x.key);
    const pic = boardEl('span', 'pb-bereich-bild');
    let [t, k] = String(x.bild || '').split('/');
    if (!(t && k)) {
      // No picture set for the area: the newest picture of one of its cards stands in.
      const pick = Object.entries(m.zuordnung)
        .filter(([, v]) => v.bereich === x.key)
        .map(([task]) => cards.get(task))
        .filter((c) => c?.vorschau?.mime?.startsWith('image/'))
        .sort((a, c) => (c.lastActivity ?? '').localeCompare(a.lastActivity ?? ''))[0];
      if (pick) [t, k] = [pick.task, pick.vorschau.kopie];
    }
    if (t && k) {
      const img = boardEl('img');
      img.alt = '';
      img.setAttribute('loading', 'lazy');
      img.src = boardUrl(`/api/board/${encodeURIComponent(t)}/kopie/${encodeURIComponent(k)}`);
      img.onerror = () => img.remove();
      pic.append(img);
    }
    if (!flat) el.append(pic);
    const inner = boardEl('span', 'pb-bereich-in');
    inner.append(boardEl('b', null, x.name));
    const nums = boardEl('span', 'pb-zahlen');
    if (z.wartet) nums.append(boardEl('span', 'j', `✋ ${z.wartet} für dich`));
    if (z.haengt) nums.append(boardEl('span', 'h', `⛔ ${z.haengt} hängt`));
    nums.append(boardEl('span', null, `● ${z.laeuft} laufen`));
    nums.append(boardEl('span', 'e', `✓ ${z.meilensteineFertig}/${x.meilensteine.length} Meilensteine`));
    inner.append(nums);
    const ms = x.meilensteine.length || 1;
    const bar = boardEl('span', 'pb-balken');
    bar.title = 'Meilensteine fertig / offen';
    const done = boardEl('i');
    done.style.width = `${(100 * z.meilensteineFertig) / ms}%`;
    bar.append(done);
    inner.append(bar);
    const dots = boardEl('span', 'pb-punkte');
    const own = Object.entries(m.zuordnung)
      .filter(([, v]) => v.bereich === x.key)
      .map(([task]) => cards.get(task))
      .filter(Boolean)
      .sort((a, c) => BOARD_ZIEL_ORDER[this._boardZielSt(a)] - BOARD_ZIEL_ORDER[this._boardZielSt(c)]);
    for (const c of own) {
      const st = this._boardZielSt(c);
      const d = boardEl('span', `pb-pk st-${st}`);
      d.title = `${c.title} · ${BOARD_ZIEL_ST[st]}`;
      d.onclick = (ev) => {
        ev.stopPropagation();
        this._boardZielGo(3, x.key, c.task);
      };
      dots.append(d);
    }
    if (own.length) inner.append(dots);
    const nach = (x.bautAuf || []).map((p) => m.bereiche.find((y) => y.key === p.nach)).filter(Boolean);
    if (nach.length)
      inner.append(boardEl('span', 'pb-mobilpfeil', `→ baut auf für: ${nach.map((y) => y.kurz || y.name).join(', ')}`));
    el.append(inner);
    el.setAttribute('aria-label', `${x.name}: ${z.offen} offen, ${z.wartet} für dich`);
    return el;
  },

  /**
   * Finished in the last days; `bereich` undefined = the whole project, null = without an area. `onMs`: what a
   * finished milestone's click does (default: its Steckbrief; the project profile of the tree selects its node).
   */
  _boardZielErledigt(m, bereich, fertigeMs = [], onMs = null) {
    const b = this._board;
    const e = m.erledigt;
    const list = bereich === undefined ? e.karten : e.karten.filter((k) => m.zuordnung[k.task]?.bereich === bereich);
    const key = bereich === undefined ? '*' : String(bereich);
    const auf = b.zielErlAuf === key;
    const n = list.length + fertigeMs.length;
    const box = boardEl('div', 'pb-erl');
    box.dataset.n = 'erledigt-box';
    const head = boardEl('button', 'pb-erl-h');
    head.type = 'button';
    head.setAttribute('aria-expanded', String(auf));
    const parts = [];
    if (fertigeMs.length) parts.push(`${fertigeMs.length} Meilensteine fertig`);
    parts.push(`${list.length} Karten erledigt (${e.tage} Tage)`);
    head.textContent = `✓ ${parts.join(' · ')} ${auf ? '▾' : '▸'}`;
    head.onclick = () => {
      b.zielErlAuf = auf ? null : key;
      this._renderBoard();
    };
    box.append(head);
    if (auf) {
      const ul = boardEl('ul');
      for (const ms of fertigeMs) {
        const li = boardEl('li', 'pb-erl-ms');
        const open = boardEl('button', 'pb-link', `◆ ${ms.name}`);
        open.type = 'button';
        open.title = 'Steckbrief öffnen';
        open.onclick = () => (onMs ? onMs(ms) : this._boardSteckbriefOpen?.(ms.key));
        li.append(open);
        if (ms.quelle) li.append(boardEl('span', 'pb-quelle', ` ${ms.quelle}`));
        ul.append(li);
      }
      for (const k of list) {
        const li = boardEl('li', null, boardKurzTitel(k.title));
        li.title = k.title;
        if (k.end) li.append(boardEl('span', 'pb-mono', ` · vor ${boardAge(k.end)}`));
        ul.append(li);
      }
      if (!n) ul.append(boardEl('li', 'pb-note', 'Nichts in diesem Zeitraum.'));
      box.append(ul);
      box.append(
        boardEl(
          'p',
          'pb-quelle',
          e.state === 'ok'
            ? 'Aus Taskwarrior (erledigte Tasks).'
            : 'Nur Board-Abnahmen: Taskwarrior liefert erledigte Tasks noch nicht.'
        )
      );
    }
    return box;
  },

  // ── Stufe 2: milestones of one area ──────────────────────────────────────

  _boardZielStufe2(box, m) {
    const b = this._board;
    const key = b.zielBereich;
    const area = m.bereiche.find((x) => x.key === key) ?? null;
    const cards = this._boardZielCards();
    const alle = area ? area.meilensteine : m.ohneBereich.meilensteine;
    const fertig = alle.filter((x) => x.status === 'fertig');
    const offen = alle.filter((x) => x.status !== 'fertig');
    const pfad = m.releasePfad || [];
    if (offen.some((x) => pfad.includes(x.key)))
      offen.sort((a, c) => (pfad.indexOf(a.key) + 1 || 999) - (pfad.indexOf(c.key) + 1 || 999));
    const ohne = area ? area.ohneMeilenstein : m.ohneBereich.karten;
    const tiles = (tasks) =>
      tasks
        .map((t) => cards.get(t))
        .filter(Boolean)
        .sort((a, c) => BOARD_ZIEL_ORDER[this._boardZielSt(a)] - BOARD_ZIEL_ORDER[this._boardZielSt(c)])
        .map((c) => this._boardZielTile(c, key));
    const spalten = boardEl('div', 'pb-spalten');
    const erl = boardEl('div', 'pb-spalte');
    erl.append(this._boardZielErledigt(m, key, fertig));
    spalten.append(erl);
    for (const ms of offen) {
      const col = boardEl('div', 'pb-spalte');
      col.append(this._boardZielMsKopf(ms, cards));
      const t = tiles(ms.karten);
      col.append(...t);
      if (!t.length)
        col.append(
          boardEl('p', 'pb-note', ms.wartetAuf ? 'Kein Board-Knopf: Joes Wort in der Konsole.' : 'Noch keine Karte.')
        );
      spalten.append(col);
    }
    if (ohne.length) {
      const col = boardEl('div', 'pb-spalte');
      const h = boardEl('div', 'pb-msk ohne');
      h.append(boardEl('b', null, 'Ohne Meilenstein'), boardEl('span', 'pb-quelle', 'nach Abteilung einsortiert'));
      col.append(h, ...tiles(ohne));
      spalten.append(col);
    }
    const ghost = (x, links) => {
      const g = boardEl('button', 'pb-geist');
      g.type = 'button';
      g.append(boardEl('b', null, links ? `← ${x.kurz || x.name}` : `${x.kurz || x.name} →`));
      g.append(boardEl('span', null, `${x.zaehler.offen} offen`));
      g.onclick = () => this._boardZielGo(2, x.key);
      return g;
    };
    const vor = m.bereiche.filter((x) => (x.bautAuf || []).some((p) => p.nach === key));
    const nach = (area?.bautAuf || []).map((p) => m.bereiche.find((x) => x.key === p.nach)).filter(Boolean);
    const left = boardEl('div', 'pb-z2-seite');
    left.append(boardEl('p', 'pb-note', 'baut auf'));
    if (vor.length) left.append(...vor.map((x) => ghost(x, true)));
    else left.append(boardEl('div', 'pb-geist leer', area ? 'Anfang' : '–'));
    const right = boardEl('div', 'pb-z2-seite');
    right.append(boardEl('p', 'pb-note', 'ermöglicht'));
    if (nach.length) right.append(...nach.map((x) => ghost(x, false)));
    else right.append(boardEl('div', 'pb-geist leer', area ? 'Ziel des Projekts' : '–'));
    const stage = boardEl('div', 'pb-buehne');
    stage.append(spalten);
    const z2 = boardEl('div', 'pb-z2');
    z2.append(left, stage, right);
    box.append(z2);
    if (!alle.length && !ohne.length) stage.append(boardEl('p', 'pb-note', 'In diesem Bereich ist noch nichts.'));
    // Arrows: cards of this area that need or follow each other, and the release path.
    const here = new Set([...spalten.querySelectorAll('[data-n]')].map((e) => e.dataset.n));
    const paare = (m.pfeile || [])
      .filter((p) => here.has(p.von) && here.has(p.nach))
      .map((p) => ({ von: p.von, nach: p.nach, art: p.art }));
    const shown = pfad.filter((k) => offen.some((x) => x.key === k));
    for (let i = 1; i < shown.length; i++)
      paare.push({ von: `ms-${shown[i - 1]}`, nach: `ms-${shown[i]}`, art: 'folgt' });
    this._boardZielArrows = () => this._boardZielPfeile(stage, paare);
    requestAnimationFrame(() => {
      this._boardZielArrows?.();
      const mark = b.zielMark && stage.querySelector(`.pb-tk[data-n="${boardCssEsc(b.zielMark)}"]`);
      if (mark) mark.scrollIntoView?.({ block: 'nearest', inline: 'center' });
    });
  },

  _boardZielMsKopf(ms, cards) {
    const sts = ms.karten.map((t) => this._boardZielSt(cards.get(t)));
    const st = ['joe', 'haengt', 'laeuft', 'plan'].find((s) => sts.includes(s)) ?? null;
    const h = boardEl('div', `pb-msk${st ? ` st-${st}` : ''}${ms.steckbrief ? ' mit-sb' : ''}`);
    h.dataset.n = `ms-${ms.key}`;
    // The head opens the milestone's profile (Steckbrief).
    h.tabIndex = 0;
    h.setAttribute('role', 'button');
    h.title = ms.steckbrief ? 'Steckbrief öffnen' : 'Steckbrief öffnen (noch leer)';
    h.onclick = () => this._boardSteckbriefOpen?.(ms.key);
    h.onkeydown = (ev) => {
      if (ev.target === h && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        h.onclick();
      }
    };
    h.append(boardEl('b', null, ms.name));
    h.append(boardEl('span', 'pb-msk-sb', ms.steckbrief ? 'Steckbrief ›' : 'Steckbrief leer ›'));
    h.append(
      boardEl(
        'span',
        'pb-msk-st',
        `${st ? BOARD_ZIEL_ST[st] : 'noch nichts begonnen'}${ms.wartetAuf ? ` · ${ms.wartetAuf}` : ''}`
      )
    );
    const q = boardEl('span', 'pb-quelle');
    q.append(
      boardEl(
        'span',
        `pb-herkunft ${ms.vorlaeufig ? 'v' : ms.abgeleitet ? 'a' : 'l'}`,
        ms.herkunft === 'tw' ? 'Taskwarrior' : ms.abgeleitet ? 'abgeleitet' : ms.vorlaeufig ? 'vorläufig' : 'abgelesen'
      )
    );
    if (ms.quelle) q.append(document.createTextNode(` ${ms.quelle}`));
    if (ms.unbekannt) q.append(document.createTextNode(` · +${ms.unbekannt} ohne Karte`));
    if (ms.kartenFertig) q.append(document.createTextNode(` · ${ms.kartenFertig} fertig`));
    h.append(q);
    return h;
  },

  _boardZielTile(c, bereich) {
    const b = this._board;
    const st = this._boardZielSt(c);
    const t = boardEl('button', `pb-tk st-${st}${c.task === b.zielMark ? ' fokus' : ''}`);
    t.type = 'button';
    t.dataset.n = c.task;
    t.title = c.title;
    t.append(
      this._boardFuerThumb ? this._boardFuerThumb(c, 'pb-tk-bild') : boardEl('span', 'pb-tk-bild pb-fuer-ohne', '')
    );
    const tx = boardEl('span', 'pb-tk-t', boardKurzTitel(c.titelJoe?.text || c.title));
    const who = c.owner?.name || c.owner?.label || null;
    tx.append(
      boardEl('small', null, `${BOARD_ZIEL_ST[st]}${who ? ` · ${who}` : ''} · vor ${boardAge(c.lastActivity)}`)
    );
    t.append(tx);
    t.onclick = () => this._boardZielGo(3, bereich, c.task);
    return t;
  },

  /** Curved arrows between `[data-n]` boxes on the stage (none in the narrow layout). */
  _boardZielPfeile(stage, paare) {
    if (!stage.isConnected) return;
    stage.querySelector(':scope > svg.pb-pf')?.remove();
    if (window.matchMedia('(max-width: 760px)').matches || !paare.length) return;
    const svg = document.createElementNS(BOARD_SVG_NS, 'svg');
    svg.classList.add('pb-pf');
    const sb = stage.getBoundingClientRect();
    svg.setAttribute('width', String(stage.scrollWidth));
    svg.setAttribute('height', String(stage.scrollHeight));
    const defs = document.createElementNS(BOARD_SVG_NS, 'defs');
    const mk = document.createElementNS(BOARD_SVG_NS, 'marker');
    for (const [k, v] of [
      ['id', 'pbZielArr'],
      ['viewBox', '0 0 10 10'],
      ['refX', '9'],
      ['refY', '5'],
      ['markerWidth', '7'],
      ['markerHeight', '7'],
      ['orient', 'auto-start-reverse'],
    ])
      mk.setAttribute(k, v);
    const tip = document.createElementNS(BOARD_SVG_NS, 'path');
    tip.setAttribute('d', 'M0,0 L10,5 L0,10 z');
    tip.setAttribute('fill', 'var(--pb-edge)');
    mk.append(tip);
    defs.append(mk);
    svg.append(defs);
    const find = (n) => stage.querySelector(`[data-n="${boardCssEsc(n)}"]`);
    for (const p of paare) {
      const a = find(p.von);
      const z = find(p.nach);
      if (!a || !z) continue;
      const ra = a.getBoundingClientRect();
      const rz = z.getBoundingClientRect();
      const ox = stage.scrollLeft - sb.left;
      const oy = stage.scrollTop - sb.top;
      let d;
      if (rz.left >= ra.right - 5) {
        const x1 = ra.right + ox,
          y1 = ra.top + ra.height / 2 + oy,
          x2 = rz.left + ox - 2,
          y2 = rz.top + rz.height / 2 + oy,
          dx = Math.max(30, (x2 - x1) / 2);
        d = `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
      } else {
        const x1 = ra.left + ra.width / 2 + ox,
          y1 = ra.bottom + oy,
          x2 = rz.left + rz.width / 2 + ox,
          y2 = rz.top + oy - 2;
        d = `M${x1},${y1} C${x1},${y1 + 30} ${x2},${y2 - 30} ${x2},${y2}`;
      }
      const path = document.createElementNS(BOARD_SVG_NS, 'path');
      path.setAttribute('d', d);
      path.setAttribute('class', p.art || '');
      path.setAttribute('marker-end', 'url(#pbZielArr)');
      svg.append(path);
    }
    stage.prepend(svg);
  },

  // ── Stufe 3: where the card comes from, what depends on it ───────────────

  /** Stufe 3 left column (in place of the task list): "kommt von" and "davon hängt ab". */
  _boardRenderZielSeiten() {
    const b = this._board;
    if (b.view !== 'projekt' || this._boardZielStufe() !== 3) return false;
    const box = document.getElementById('pbList');
    if (!box) return false;
    box.replaceChildren();
    const m = b.karte;
    const cards = this._boardZielCards();
    const z = m?.zuordnung?.[b.task];
    const area = m?.bereiche.find((x) => x.key === z?.bereich) ?? null;
    const ghost = (title, sub, fn) => {
      const g = boardEl('button', 'pb-geist');
      g.type = 'button';
      g.append(boardEl('b', null, title));
      if (sub) g.append(boardEl('span', null, sub));
      g.onclick = fn;
      return g;
    };
    const card = (task, arrow, sub) => {
      const c = cards.get(task);
      return ghost(
        arrow === 'in' ? boardKurzTitel(c?.title ?? task) : `${boardKurzTitel(c?.title ?? task)} →`,
        sub,
        () => this._boardZielGo(3, m?.zuordnung?.[task]?.bereich ?? null, task)
      );
    };
    box.append(boardEl('h2', null, 'Kommt von'));
    if (!m) box.append(boardEl('p', 'pb-note', 'Lädt die Zielkarte …'));
    else {
      box.append(
        ghost(`Bereich: ${area ? area.kurz || area.name : 'ohne Bereich'}`, 'alle Meilensteine', () =>
          this._boardZielGo(2, z?.bereich ?? null)
        )
      );
      const ms = z?.meilenstein ? this._boardZielAllMs(m).find((x) => x.key === z.meilenstein) : null;
      if (ms)
        box.append(
          ghost(
            `Meilenstein: ${ms.name}`,
            ms.vorlaeufig ? 'vorläufig' : ms.abgeleitet ? 'abgeleitet' : 'abgelesen',
            () => this._boardBaumZeigen([`punkt:${z.meilenstein}`, z.bereich ? `bereich:${z.bereich}` : null])
          )
        );
      for (const p of m.pfeile.filter((x) => x.nach === b.task))
        box.append(card(p.von, 'in', p.art === 'braucht' ? 'wird gebraucht (Taskwarrior)' : 'daraus folgt diese'));
    }
    box.append(boardEl('h2', null, 'Davon hängt ab'));
    const raus = m ? m.pfeile.filter((x) => x.von === b.task) : [];
    for (const p of raus)
      box.append(card(p.nach, 'out', p.art === 'braucht' ? 'braucht diese (Taskwarrior)' : 'folgt aus dieser'));
    for (const n of (area?.bautAuf || []).map((p) => m.bereiche.find((x) => x.key === p.nach)).filter(Boolean))
      box.append(ghost(`${n.kurz || n.name} →`, 'Bereich, baut darauf auf', () => this._boardZielGo(2, n.key)));
    if (m && !raus.length && !(area?.bautAuf || []).length) box.append(boardEl('p', 'pb-note', 'Nichts bekannt.'));
    return true;
  },

  /** Window resize: redraw the arrows of Stufe 1/2 (Stufe 3 needs no layout). */
  _boardZielResize() {
    const b = this._board;
    if (b?.view === 'projekt' && this._boardZielStufe() < 3) this._boardZielArrows?.();
  },

  /** Keys in the project view; true when handled. */
  _boardZielKeys(ev) {
    const b = this._board;
    if (b.view !== 'projekt') return false;
    const stufe = this._boardZielStufe();
    // An open picture preview takes Escape for itself.
    if (document.getElementById('filePreviewOverlay')?.classList.contains('visible')) return false;
    // An open profile closes first, and keeps the other keys from acting behind it.
    if (b.steckbrief) {
      if (ev.key === 'Escape' || ev.key === '-') this._boardSteckbriefClose();
      return ['Escape', '-', 'j', 'k', 'a', 'n'].includes(ev.key);
    }
    if ((ev.key === 'Escape' || ev.key === '-') && stufe > 1) {
      const z = b.task ? b.karte?.zuordnung?.[b.task] : null;
      if (stufe === 3) this._boardZielGo(2, z ? z.bereich : b.zielBereich, null, b.task);
      else this._boardZielGo(1);
      return true;
    }
    // N / P on the map: "+ Aufgabe" and "+ Punkt" where Joe stands (on the card view n is send back).
    if (stufe < 3 && (ev.key === 'n' || ev.key === 'N')) {
      this._boardZielNeuAufgabe();
      return true;
    }
    if (stufe < 3 && (ev.key === 'p' || ev.key === 'P')) {
      this._boardZielNeuPunkt();
      return true;
    }
    // Card keys (j/k, a) act on the card view only.
    return stufe < 3 && ['j', 'k', 'a'].includes(ev.key);
  },

  // ── + Aufgabe / + Punkt (keys N and P) ───────────────────────────────────

  /** The area Joe stands in on the map (Stufe 2), or null; with its open milestones. */
  _boardZielHier() {
    const b = this._board;
    const m = b.karte;
    const stufe = this._boardZielStufe();
    const area = stufe === 2 ? (m?.bereiche.find((x) => x.key === b.zielBereich) ?? null) : null;
    const offen = (area ? area.meilensteine : stufe === 2 ? (m?.ohneBereich.meilensteine ?? []) : []).filter(
      (x) => x.status !== 'fertig'
    );
    return { m, area, offen };
  },

  /** The live session a board.json name or id prefix means (the area's lead), or null (none, or ambiguous). */
  _boardZielSession(wer) {
    const key = String(wer || '')
      .trim()
      .toLowerCase();
    if (!key) return null;
    const all = [...(this.sessions?.values?.() ?? [])];
    // Like the server's matchRolle: the exact name or the name without " (…)" / ": …"; two candidates = nobody.
    const kurz = (n) => {
      const l = String(n || '').toLowerCase();
      const cut = [l.indexOf(' ('), l.indexOf(':')].filter((i) => i >= 0);
      return (cut.length ? l.slice(0, Math.min(...cut)) : l).trim();
    };
    // An id-shaped entry means ids only: no session takes it by naming itself after the id.
    if (/^[0-9a-f-]{8,}$/.test(key)) {
      const byId = all.filter((s) => String(s.id).toLowerCase().startsWith(key));
      return byId.length === 1 ? { id: byId[0].id, name: byId[0].name || byId[0].id.slice(0, 8) } : null;
    }
    const byName = all.filter((s) => (s.name || '').toLowerCase() === key || kurz(s.name) === key);
    return byName.length === 1 ? { id: byName[0].id, name: byName[0].name } : null;
  },

  _boardZielNeuAufgabe() {
    const { m, area, offen } = this._boardZielHier();
    const lead = area?.leitung ? this._boardZielSession(area.leitung) : null;
    this._boardOpenDraft?.(null, {
      projekt: m?.projekt ?? this._boardProjekt?.(),
      abt: area?.abteilungen?.[0] ?? null,
      meilensteine: offen.map((x) => ({ key: x.key, name: x.name })),
      ms: offen.length === 1 ? offen[0].key : null,
      an: lead,
    });
  },

  /** "+ Punkt": a small dialog; the point lands in the area Joe stands in (or one he picks). */
  async _boardZielNeuPunkt(vor = {}) {
    const { m, area: hier } = this._boardZielHier();
    // From the tree ("+ Punkt darunter"): the area and the parent are given.
    const area = vor.bereich ? ((m?.bereiche ?? []).find((x) => x.key === vor.bereich) ?? null) : hier;
    const projekt = m?.projekt ?? this._boardProjekt?.();
    if (!projekt) return;
    const body = this._boardModal('+ Punkt');
    const form = boardEl('form', 'pb-form');
    const field = (label, input) => {
      const l = boardEl('label', 'pb-label', label);
      l.append(input);
      form.append(l);
      return input;
    };
    const name = field('Name (eine Zeile)', boardEl('input', 'pb-input'));
    name.maxLength = 120;
    name.required = true;
    const art = field('Art', boardEl('select', 'pb-input'));
    for (const [k, t] of [
      ['punkt', 'Punkt'],
      ['unterpunkt', 'Unterpunkt'],
      ['stelle', 'Stelle auf der Karte'],
    ]) {
      const o = boardEl('option', null, t);
      o.value = k;
      art.append(o);
    }
    const bereich = field('Bereich', boardEl('select', 'pb-input'));
    bereich.append(boardEl('option', null, '– ohne –'));
    bereich.options[0].value = '';
    for (const x of m?.bereiche ?? []) {
      const o = boardEl('option', null, x.name);
      o.value = x.key;
      bereich.append(o);
    }
    bereich.value = area?.key ?? '';
    const eltern = field(
      vor.eltern ? `Gehört zu (${vor.elternName ?? vor.eltern})` : 'Gehört zu (optional)',
      boardEl('select', 'pb-input')
    );
    const fillEltern = (punkte) => {
      eltern.replaceChildren(boardEl('option', null, '– nichts –'));
      eltern.options[0].value = '';
      for (const p of punkte.filter((x) => !bereich.value || x.bereich === bereich.value).slice(0, 200)) {
        const o = boardEl('option', null, p.name);
        o.value = p.key;
        eltern.append(o);
      }
      // The given parent is always there, whatever the area filter and the cap leave.
      if (vor.eltern && ![...eltern.options].some((o) => o.value === vor.eltern)) {
        const o = boardEl('option', null, vor.elternName ?? vor.eltern);
        o.value = vor.eltern;
        eltern.append(o);
      }
      if (vor.eltern) eltern.value = vor.eltern;
    };
    let punkte = [];
    fillEltern(punkte);
    bereich.onchange = () => fillEltern(punkte);
    const send = boardEl('button', 'pb-btn primary', 'Punkt anlegen');
    send.type = 'submit';
    form.append(send);
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const key = boardPunktKey(name.value, punkte);
      if (!key) return this._boardToast('Der Name braucht Buchstaben oder Ziffern.');
      send.disabled = true;
      const r = await boardPost(`/api/board/projekt/${encodeURIComponent(projekt)}/punkt`, {
        key,
        name: name.value,
        art: eltern.value && art.value === 'punkt' ? 'unterpunkt' : art.value,
        ...(bereich.value ? { bereich: bereich.value } : {}),
        ...(eltern.value ? { eltern: eltern.value } : {}),
      });
      if (!r.ok) {
        send.disabled = false;
        return this._boardToast(`Nicht gespeichert: ${r.error}`);
      }
      this._boardCloseModal();
      this._boardToast(`Punkt „${r.data.punkt.name}“ angelegt.`);
      vor.fertig?.(r.data.punkt);
    };
    body.append(form);
    setTimeout(() => name.focus(), 0);
    const d = await this._apiJson(`/api/board/projekt/${encodeURIComponent(projekt)}/punkte`).catch(() => null);
    punkte = d?.punkte ?? [];
    fillEltern(punkte);
    if (area && !vor.eltern) eltern.value = '';
  },
});
