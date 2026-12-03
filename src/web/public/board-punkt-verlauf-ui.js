/**
 * @fileoverview Plan Board "Punkt-Seite": head, numbers, history and hints (vertrag-punktseite §2–§4, §7,
 * §12; split from board-punkt-ui.js at its size limit; the history section with filters is part P3).
 *
 * History: GET …/knoten/punkt:<key>/verlauf (newest first, 100 per page, "Mehr" with the cursor), filter
 * chips Alles · Joes Worte · Entscheidungen · Arbeit · Texte (the server filters, `art=`); each entry says
 * who: Joe's click, "erfasst, nicht dein Klick", automatic, or the session; "über Karte/…" when not at the
 * point; "abgelöst durch" only from relations of kind `ersetzt` (a proposal grey with ✓/✕).
 * Hints "veraltet?" (§4): a field-exact one red at its field, a point-wide one once under "Jetzt wichtig"
 * and a small "?" at the fields; never written, never clicked away. Place: `ort` from …/punkte as text.
 *
 * Head: "← Baum", crumbs (points open their page, folders and areas are text, the project goes back),
 * ‹ n/m › siblings in the order of the tree GET, name and pills, "liegt auch in" / "gehört zu", who is
 * in charge (the area's lead and its session), four numbers and the "Verwalten" bar (existing buttons).
 * Server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime, _boardAgentEl, _boardAgentJump), board-baum-ui.js (BAUM_ART,
 *   BAUM_STAND), board-punkt-ui.js (_boardPunktNachbarn, _boardPunktKarten, _boardPunktOeffnen, …)
 * @loadorder after board-punkt-ui.js
 */

const PUNKT_VERLAUF_FILTER = [
  ['', 'Alles'],
  ['worte', 'Joes Worte'],
  ['entscheidungen', 'Entscheidungen'],
  ['arbeit', 'Arbeit'],
  ['texte', 'Texte'],
];
const PUNKT_VERLAUF_ART = {
  feld: 'Feld',
  'joe-satz': 'Satz für Joe',
  bilder: 'Bilder',
  konzept: 'Konzept',
  entscheid: 'Entscheidung',
  klick: 'Klick',
  'board-entscheidung': 'Antwort',
  beziehung: 'Bezug',
  bestaetigt: 'Bezug bestätigt',
  karte: 'Karte',
  punkt: 'Punkt',
  stimmt: 'Stimmt so',
  ablage: 'Ablage',
  kommentar: 'Kommentar',
};
const PUNKT_VERLAUF_SEITE = 100;

Object.assign(CodemanApp.prototype, {
  /** Head: back, crumbs, ‹ n/m ›, name and pills, who is in charge, the four numbers, "Verwalten". */
  /**
   * "Kapitel N – <Name>" as a link to the chapter page, for a point whose tree parent is a chapter `kap-N` (the tree already applied
   * the rule of `eltern`). When the level's concept names another chapter number, a small note says "laut Konzept Kapitel X" (a display
   * only; nothing moves). Null for any other point.
   */
  _boardKapitelZeileEl(n, hit) {
    const eltern = hit?.parent;
    const m = /^punkt:kap-(\d{1,2})$/.exec(eltern?.id ?? '');
    if (!m || n.id === eltern.id) return null;
    const nr = Number(m[1]);
    const z = boardEl('p', 'pb-ps-kapitel');
    const a = boardEl('button', 'pb-link pb-ps-kapitel-link', `Kapitel ${nr} – ${eltern.name}`);
    a.type = 'button';
    a.onclick = () => this._boardPunktOeffnen(eltern.id.slice(6), { weg: 'push' });
    z.append(a);
    const konzept = this._boardLevelKonzept?.(this._board?.steckbrief?.data)?.kapitel;
    if (konzept && Number.isFinite(konzept.nr) && konzept.nr !== nr)
      z.append(boardEl('small', 'pb-note pb-ps-kapitel-konzept', ` laut Konzept Kapitel ${konzept.nr}`));
    return z;
  },

  _boardPunktKopf(n, hit) {
    const b = this._board;
    const s = b.baum;
    const kopf = boardEl('header', 'pb-ps-kopf');
    const zeile = boardEl('div', 'pb-ps-zeile');
    const zurueck = boardEl('button', 'pb-btn pb-ps-zurueck', '← Baum');
    zurueck.type = 'button';
    zurueck.title = 'Zurück in den Baum (Esc)';
    zurueck.onclick = () => this._boardPunktSchliessen();
    const krumen = boardEl('nav', 'pb-ps-krumen');
    krumen.setAttribute('aria-label', 'Brotkrumen');
    const projekt = boardEl('button', 'pb-link', s.data.name);
    projekt.type = 'button';
    projekt.onclick = () => this._boardPunktSchliessen();
    krumen.append(projekt);
    const vorfahren = [];
    for (let p = hit.parent; p; p = s.idx.byKey.get(p.key)?.parent) vorfahren.unshift(p);
    for (const p of vorfahren) {
      krumen.append(boardEl('span', 'pb-ps-sep', ' › '));
      if (p.id.startsWith('punkt:')) {
        const a = boardEl('button', 'pb-link', p.name);
        a.type = 'button';
        a.onclick = () => this._boardPunktOeffnen(p.id.slice(6), { weg: 'replace' });
        krumen.append(a);
      } else krumen.append(boardEl('span', 'pb-ps-krume', p.name));
    }
    const { liste, i } = this._boardPunktNachbarn(s.seite.key);
    const nach = boardEl('div', 'pb-ps-nachbarn');
    const knopf = (txt, d, ziel) => {
      const k = boardEl('button', 'pb-btn', txt);
      k.type = 'button';
      k.disabled = !ziel;
      k.title = ziel ? `${ziel.name} (Alt+${d < 0 ? '←' : '→'})` : '';
      k.onclick = () => this._boardPunktGeschwister(d);
      return k;
    };
    nach.append(
      knopf('‹', -1, liste[i - 1]),
      boardEl('span', 'pb-mono', liste.length ? `${i + 1}/${liste.length}` : ''),
      knopf('›', 1, liste[i + 1])
    );
    zeile.append(zurueck, krumen, nach);
    kopf.append(zeile);

    const h1 = boardEl('h1', 'pb-ps-titel', n.name);
    kopf.append(h1);
    // C-2 (C3d): a point under a chapter (`eltern` kap-N, as the tree shows it) says so, with the link to the chapter's page.
    const kapZeile = this._boardKapitelZeileEl?.(n, hit);
    if (kapZeile) kopf.append(kapZeile);
    const bereich = vorfahren.find((p) => p.art === 'bereich');
    // A level: pills for state, length, play type, lead and cards instead of numbers and the button row.
    if (this._boardLevelLv?.(n)) {
      this._boardLevelNav?.(nach, n);
      // The board's light/dark switch (G1 C) in the head of the level page too.
      if (this._boardThemaSchalterEl) zeile.append(this._boardThemaSchalterEl());
      kopf.append(this._boardLevelPillen(n, bereich));
      const wz = this._boardWartetZeileEl?.(n);
      if (wz) kopf.append(wz);
      return kopf;
    }
    const pills = boardEl('div', 'pb-baum-pills');
    pills.append(boardEl('span', 'pb-pill', n.artName ?? BAUM_ART[n.art] ?? n.art));
    if (bereich) pills.append(boardEl('span', 'pb-pill', bereich.name));
    if (n.status) pills.append(boardEl('span', 'pb-pill', n.status));
    if (n.thema) {
      pills.append(boardEl('span', 'pb-pill pb-thema-badge', 'Thema'));
      if (n.textStand)
        pills.append(boardEl('span', `pb-pill stand-${n.textStand}`, BAUM_STAND[n.textStand] ?? n.textStand));
    }
    // G2c: a road type with a profile carries its width in the head ("Breite 18 m · 4 Spuren").
    const breite = this._boardQuerschnittKopfEl?.(n);
    if (breite) pills.append(breite);
    kopf.append(pills);
    // The look stage (G2a, board-look-ui.js): only a page whose `kopf` says `stand: "look"` shows it.
    const lookZeile = this._boardLookKopfEl?.(n, hit);
    if (lookZeile) kopf.append(lookZeile);
    const wartetZeile = this._boardWartetZeileEl?.(n);
    if (wartetZeile) kopf.append(wartetZeile);
    const auch = [];
    if (n.liegtAuch?.length)
      auch.push(`Liegt auch in: ${n.liegtAuch.map((id) => this._boardPunktName(id)).join(', ')}`);
    const heim = this._boardPunktGehoertZu(n, hit);
    if (heim) auch.push(`Gehört zu ${heim}`);
    if (auch.length) kopf.append(boardEl('p', 'pb-note', auch.join(' · ')));
    kopf.append(this._boardPunktZustaendig(bereich));
    const ort = s.seite.ort;
    if (ort && Number.isFinite(ort.x) && Number.isFinite(ort.y))
      kopf.append(boardEl('p', 'pb-ps-ort', `Ort: ${Math.round(ort.x)}, ${Math.round(ort.y)} (Karte ${ort.karte})`));
    kopf.append(this._boardPunktZahlen(n));
    const verw = boardEl('div', 'pb-ps-verwalten');
    // The existing buttons (+ Aufgabe hier, + Punkt darunter, + Bezug) with their rights and forms.
    this._boardBaumNeuKnoepfe?.(verw, n);
    this._boardBaumBezugEl?.(verw, n);
    const rechte = boardEl('button', 'pb-btn', 'Wer darf was?');
    rechte.type = 'button';
    rechte.onclick = () => this._boardPunktSpringe('rechte');
    (verw.querySelector('.pb-baum-neu') ?? verw).append(rechte);
    kopf.append(verw);
    return kopf;
  },

  /** A node's name by id (a folder, a point), else the id. */
  _boardPunktName(id) {
    const s = this._board.baum;
    return s.idx.byKey.get(s.idx.byId.get(id))?.node?.name ?? id;
  },

  /** A point living in a folder: the point it belongs to by meaning (its ↗ row under that point, §13). */
  _boardPunktGehoertZu(n, hit) {
    if (!hit.parent || hit.parent.art !== 'ordner') return null;
    const s = this._board.baum;
    for (const { node, parent } of s.idx.byKey.values())
      if (node.art === 'verweis' && node.ziel === n.id && parent?.id.startsWith('punkt:')) return parent.name;
    return null;
  },

  /** "Zuständig": the lead of the area (board.json) and its session's state, with a jump to it. */
  _boardPunktZustaendig(bereich) {
    const b = this._board;
    const p = boardEl('p', 'pb-ps-zust');
    const key = bereich?.id?.startsWith('bereich:') ? bereich.id.slice(8) : null;
    const leitung = (b.karte?.bereiche || []).find((x) => x.key === key)?.leitung ?? null;
    p.append(boardEl('span', 'pb-ps-lbl', 'Zuständig: '));
    if (!leitung) {
      p.append(boardEl('span', null, 'keine Leitung eingetragen'));
      return p;
    }
    // The same role rule as the server (board-ui.js): an id in board.json finds its session by prefix; the name is shown.
    const a = boardRolleAnzeige(leitung, this.sessions?.values?.());
    const owner = {
      name: a.name,
      ...(a.session ? { session: a.session } : {}),
      ...(a.mehrdeutig ? { mehrdeutig: a.mehrdeutig } : {}),
    };
    p.append(this._boardAgentEl?.(owner) ?? boardEl('span', null, leitung), boardEl('span', 'pb-mono', ' (Leitung) '));
    if (this._boardAgentJump) p.append(this._boardAgentJump(owner));
    return p;
  },

  /** Karten offen · wartet auf dich · Entscheidungen · zuletzt passiert. */
  _boardPunktZahlen(n) {
    const b = this._board;
    const karten = this._boardPunktKarten(n);
    const cards = new Map((b.list?.cards || []).map((c) => [c.task, c]));
    const offen = karten.filter((k) => k.status !== 'fertig' && !k.erledigtTw && k.gruppe !== 'erledigt');
    const fragen = this._boardFragen?.(`punkt:${n.id.slice(6)}`);
    const liste = fragen?.liste || [];
    const wartet =
      offen.filter((k) => cards.get(k.id.slice(6))?.category === 'wait').length +
      liste.filter((e) => !e.antwort).length;
    const zuletzt = this._board.baum.seite?.zuletzt;
    const box = boardEl('div', 'pb-ps-zahlen');
    const zahl = (wert, text, cls) => {
      const z = boardEl('div', `pb-ps-zahl${cls ? ` ${cls}` : ''}`);
      z.append(boardEl('b', null, wert), boardEl('small', null, text));
      box.append(z);
    };
    zahl(String(offen.length), 'Karten offen');
    zahl(String(wartet), 'wartet auf dich', wartet ? 'warn' : '');
    zahl(fragen?.laedt ? '…' : String(liste.length), 'Entscheidungen, Abnahmen');
    zahl(zuletzt ? boardTime(zuletzt, true) : '–', 'zuletzt passiert');
    return box;
  },

  // ── History, hints, place (P3) ─────────────────────────────────────────

  /** Load the history (`mehr`: the next page after the cursor), the hints and the place; then render. */
  async _boardPunktVerlaufLaden(mehr = false) {
    const b = this._board;
    const s = b?.baum?.seite;
    const projekt = this._boardProjekt?.();
    if (!s || !projekt) return;
    const v = (s.verlauf ??= { filter: '', eintraege: [], weiter: null, gesamt: 0, veraltet: [], ersetzt: [] });
    if (mehr && (!v.weiter || v.laedt)) return;
    v.laedt = true;
    const q = new URLSearchParams({ limit: String(PUNKT_VERLAUF_SEITE) });
    if (v.filter) q.set('art', v.filter);
    if (mehr) q.set('vor', v.weiter);
    const base = `/api/board/projekt/${encodeURIComponent(projekt)}`;
    const [d, pk] = await Promise.all([
      this._apiJson(`${base}/knoten/${encodeURIComponent(`punkt:${s.key}`)}/verlauf?${q}`),
      mehr ? null : this._apiJson(`${base}/punkte`),
    ]);
    if (b.baum?.seite !== s || s.verlauf !== v) return;
    v.laedt = false;
    if (!d) {
      v.fehler = true;
      this._renderBoard();
      return;
    }
    v.fehler = false;
    v.eintraege = mehr ? [...v.eintraege, ...(d.eintraege || [])] : d.eintraege || [];
    v.weiter = d.weiter ?? null;
    v.gesamt = d.gesamt ?? v.eintraege.length;
    v.veraltet = d.veraltet || [];
    v.ersetzt = d.ersetzt || [];
    v.gekuerzt = !!d.gekuerzt;
    if (!v.filter && !mehr) s.zuletzt = v.eintraege[0]?.ts ?? null;
    if (pk) s.ort = (pk.punkte || []).find((x) => x.key === s.key)?.ort ?? null;
    this._renderBoard();
  },

  /** A filter chip: the history reloads with `art=` (the hints come along unchanged). */
  _boardPunktVerlaufFilter(f) {
    const s = this._board?.baum?.seite;
    if (!s?.verlauf || s.verlauf.filter === f) return;
    s.verlauf = { ...s.verlauf, filter: f, eintraege: [], weiter: null, gesamt: 0 };
    this._boardPunktVerlaufLaden();
  },

  _boardPunkt_verlauf(sec) {
    const v = this._board.baum.seite?.verlauf;
    const chips = boardEl('div', 'pb-ps-filter');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Verlauf filtern');
    for (const [f, label] of PUNKT_VERLAUF_FILTER) {
      const c = boardEl('button', 'pb-btn pb-ps-chip', label);
      c.type = 'button';
      c.dataset.filter = f;
      c.setAttribute('aria-pressed', String((v?.filter ?? '') === f));
      c.onclick = () => this._boardPunktVerlaufFilter(f);
      chips.append(c);
    }
    sec.append(chips);
    if (!v || (v.laedt && !v.eintraege.length)) {
      sec.append(boardEl('p', 'pb-note', 'Lädt …'));
      return null;
    }
    if (v.fehler) {
      sec.append(boardEl('p', 'pb-note', 'Der Verlauf konnte nicht geladen werden.'));
      return null;
    }
    if (!v.eintraege.length) {
      sec.append(boardEl('p', 'pb-note', v.filter ? 'Nichts in diesem Filter.' : 'Noch nichts passiert.'));
      return null;
    }
    if (v.gekuerzt) sec.append(boardEl('p', 'pb-note', 'Nur die 50 zuletzt geänderten Karten sind hier aufgenommen.'));
    const ul = boardEl('ol', 'pb-ps-verlauf');
    for (const e of v.eintraege) ul.append(this._boardPunktVerlaufEintrag(e, v));
    sec.append(ul);
    if (v.weiter) {
      const m = boardEl('button', 'pb-btn pb-ps-mehr', `Mehr (${v.eintraege.length} von ${v.gesamt})`);
      m.type = 'button';
      m.disabled = !!v.laedt;
      m.onclick = () => this._boardPunktVerlaufLaden(true);
      sec.append(m);
    }
    return v.gesamt || null;
  },

  /** One history entry: time, kind, text, who (Joe's click only from the browser), over which card. */
  _boardPunktVerlaufEintrag(e, v) {
    const li = boardEl('li', `pb-ps-ve art-${e.art}${e.joeKlick ? ' joe' : ''}`);
    li.dataset.id = e.id;
    const kopf = boardEl('div', 'pb-ps-ve-kopf');
    kopf.append(
      boardEl('time', 'pb-mono', boardTime(e.ts, true)),
      boardEl('span', 'pb-pill', PUNKT_VERLAUF_ART[e.art] ?? e.art)
    );
    if (e.feld) kopf.append(boardEl('span', 'pb-mono', e.feld));
    const wer = e.joeKlick
      ? ['Joe (Klick)', 'joe']
      : e.erfasst
        ? ['erfasst, nicht dein Klick', 'erfasst']
        : e.automatisch
          ? ['automatisch', 'auto']
          : [e.wer?.name ?? 'Board', 'wer'];
    kopf.append(boardEl('span', `pb-ps-ve-wer ${wer[1]}`, wer[0]));
    if (e.ueber) {
      const ueber = e.ueber.startsWith('sammel:')
        ? `über ${this._boardPunktName(`punkt:${e.ueber.slice(7)}`)}`
        : `über Karte ${this._boardPunktKarteName(e.ueber.slice(6))}`;
      kopf.append(boardEl('span', 'pb-ps-ve-ueber', ueber));
    }
    li.append(kopf);
    const text = e.art === 'feld' && e.text === '' ? '(geleert)' : e.text;
    li.append(boardEl('p', 'pb-ps-ve-text', `${text}${e.unveraendert ? ' (bestätigt, unverändert)' : ''}`));
    if (e.datum) li.append(boardEl('small', 'pb-mono', `gesagt am ${e.datum}`));
    // A changed answer stays in the history, marked; it no longer counts for "veraltet?".
    if (e.ersetztDurch) li.append(boardEl('small', 'pb-mono', `ersetzt durch ${e.ersetztDurch.slice(0, 8)}`));
    // "abgelöst durch" only from `ersetzt` relations (never guessed from times); a proposal grey with ✓/✕.
    // An answer at a card is the end of a chain by its answer id or by its question id (P1).
    const enden = (x) =>
      x.art === 'entscheid'
        ? [x.id]
        : x.art === 'board-entscheidung' && x.ersetztDurch
          ? []
          : x.art === 'board-entscheidung'
            ? [`entscheid:${x.id.slice(6)}`, ...(x.frage ? [`entscheid:${x.frage}`] : [])]
            : [];
    const eigene = enden(e);
    for (const k of v.ersetzt.filter((x) => eigene.includes(x.nach))) {
      const neu = v.eintraege.find((x) => enden(x).includes(k.von));
      const zeile = boardEl(
        'p',
        `pb-ps-abgeloest${k.gilt ? '' : ' vorschlag'}`,
        `${k.gilt ? '' : 'Vorschlag: '}abgelöst durch ${neu ? `„${neu.text}“` : k.von}`
      );
      if (!k.gilt && this._boardPunktVorschlag) zeile.append(this._boardPunktVorschlag({ id: k.id }));
      li.append(zeile);
    }
    return li;
  },

  /** A card's name for "über Karte …": its title in the board list, else the id's start. */
  _boardPunktKarteName(task) {
    const c = this._board.list?.cards?.find((x) => x.task === task);
    const titel = c?.titelJoe?.text || c?.title;
    return titel ? `„${titel}“` : task.slice(0, 8);
  },

  /** Point-wide "veraltet?" hints, one per decision: "Neuere Entscheidung seit dem Steckbrief-Stand: … (n Felder)". */
  _boardPunktVeraltetPunktweit() {
    const v = this._board.baum.seite?.verlauf;
    const je = new Map();
    for (const h of v?.veraltet || []) {
      if (h.feldgenau) continue;
      const x = je.get(h.durch.id) ?? { durch: h.durch, felder: [] };
      x.felder.push(h.feld);
      je.set(h.durch.id, x);
    }
    return [...je.values()].map((x) => ({
      text: `Neuere Entscheidung seit dem Steckbrief-Stand: ${x.durch.text} (betrifft ${x.felder.length} ${x.felder.length === 1 ? 'Feld' : 'Felder'})`,
    }));
  },

  /** At the fields of the embedded profile: red with text when the decision names the field, else a small "?". */
  _boardPunktVeraltetFelder(sb) {
    const v = this._board.baum.seite?.verlauf;
    for (const h of v?.veraltet || []) {
      const dd = sb.querySelector(`dd[data-feld="${boardCssEsc(h.feld)}"]`);
      if (!dd) continue;
      if (h.feldgenau) {
        dd.classList.add('pb-ps-veraltet');
        dd.append(boardEl('span', 'pb-ps-veraltet-t', `veraltet? Neuere Entscheidung: ${h.durch.text}`));
      } else {
        const q = boardEl('span', 'pb-ps-veraltet-q', '?');
        q.title = `Neuere Entscheidung seit diesem Stand: ${h.durch.text}`;
        dd.append(q);
      }
    }
  },
});
