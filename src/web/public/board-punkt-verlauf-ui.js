/**
 * @fileoverview Plan Board "Punkt-Seite": head and numbers (vertrag-punktseite §2, §3, §7; split from
 * board-punkt-ui.js at its size limit; the history section with filters joins here in P3).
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

Object.assign(CodemanApp.prototype, {
  /** Head: back, crumbs, ‹ n/m ›, name and pills, who is in charge, the four numbers, "Verwalten". */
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
    const pills = boardEl('div', 'pb-baum-pills');
    pills.append(boardEl('span', 'pb-pill', n.artName ?? BAUM_ART[n.art] ?? n.art));
    const bereich = vorfahren.find((p) => p.art === 'bereich');
    if (bereich) pills.append(boardEl('span', 'pb-pill', bereich.name));
    if (n.status) pills.append(boardEl('span', 'pb-pill', n.status));
    if (n.thema) {
      pills.append(boardEl('span', 'pb-pill pb-thema-badge', 'Thema'));
      if (n.textStand)
        pills.append(boardEl('span', `pb-pill stand-${n.textStand}`, BAUM_STAND[n.textStand] ?? n.textStand));
    }
    kopf.append(pills);
    const auch = [];
    if (n.liegtAuch?.length)
      auch.push(`Liegt auch in: ${n.liegtAuch.map((id) => this._boardPunktName(id)).join(', ')}`);
    const heim = this._boardPunktGehoertZu(n, hit);
    if (heim) auch.push(`Gehört zu ${heim}`);
    if (auch.length) kopf.append(boardEl('p', 'pb-note', auch.join(' · ')));
    kopf.append(this._boardPunktZustaendig(bereich));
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
    const treffer = [...(this.sessions?.values?.() ?? [])].filter((x) => x.name === leitung);
    const sess = treffer.length === 1 ? treffer[0] : null;
    const owner = {
      name: leitung,
      ...(sess ? { session: { id: sess.id, name: sess.name, status: sess.status } } : {}),
      ...(treffer.length > 1 ? { mehrdeutig: treffer.length } : {}),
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
});
