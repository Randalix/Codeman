/**
 * @fileoverview A theme in the Steckbrief (Projektbaum v4a, B1 and B6; downstream, Randalix fork).
 *
 * A theme is an ordinary milestone or sub-point with `thema: true`. The Steckbrief answer (contract
 * §2/§3) carries `textStand`, `fassung`, `alias`, `zustaendig`, `joeWorte` and per field `teile`
 * (text and links). This module draws what a theme adds to the profile:
 *
 *   - head: the text state as a pill, "Stimmt so" (Joe's click, asked twice, POST …/stimmt with the
 *     `fassung` he read), who is responsible;
 *   - field texts with their links (a link jumps in the tree) and the terms that unfold;
 *   - "Joes Wort", "Wie es dazu kam" (his words and the questions as a timeline);
 *   - "Fragen dazu": a history list with one entry type per `art` (`entscheidung`, `abnahme`; the
 *     chat will add `chat` to the same registry), read only.
 *
 * Joe's words are only ever quoted from their source (the server resolves the references); a
 * missing source shows as such. Same rules as board-ui.js: server text only through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime), board-plan-ui.js (boardPost), board-begriffe-ui.js,
 *   board-baum-ui.js (_boardBaumGoto), board-steckbrief-ui.js (_boardSteckbriefLoad)
 * @loadorder after board-begriffe-ui.js
 */

const THEMA_STAND = {
  entwurf: { label: 'Text: Entwurf, unbestätigt', cls: 'warn' },
  luecke: { label: 'Text: Lücke', cls: 'warn' },
  joe_ok: { label: 'Joe: stimmt so', cls: 'ok' },
};

/**
 * One entry type per `art` of "Fragen dazu". `(app, e) => HTMLElement`; the chat adds its own here
 * (`art: 'chat'`) without touching the list. An unknown art shows as a plain line.
 */
const BOARD_VERLAUF_ARTEN = {
  entscheidung: (app, e) => boardVerlaufFrage(app, e, 'Entscheidung'),
  abnahme: (app, e) => boardVerlaufFrage(app, e, 'Abnahme'),
};

function boardVerlaufFrage(app, e, name) {
  const el = boardEl('div', `pb-verlauf-e art-${e.art}`);
  const kopf = boardEl('div', 'pb-verlauf-kopf');
  kopf.append(boardEl('b', null, `${name} ${String(e.id).slice(0, 8)}`));
  if (e.ts) kopf.append(boardEl('span', 'pb-mono', boardTime(e.ts, true)));
  el.append(kopf, app._boardBText('p', 'pb-verlauf-frage', e.frage ?? ''));
  if (e.optionen?.length) {
    const ul = boardEl('ul', 'pb-verlauf-opt');
    for (const o of e.optionen) {
      const gewaehlt = e.antwort?.option && o.key === e.antwort.option;
      const li = boardEl('li', gewaehlt ? 'gewaehlt' : null, `${o.key ? `${o.key}: ` : ''}${o.text ?? ''}`);
      ul.append(li);
    }
    el.append(ul);
  }
  if (e.antwort) {
    // Only a click in the browser is Joe's own; anything else came by a direct call.
    const joe = e.antwort.quelle === 'browser-ui';
    const a = boardEl('div', `pb-verlauf-antwort${joe ? ' joe' : ''}`);
    a.append(boardEl('p', null, e.antwort.text ?? ''));
    a.append(
      boardEl(
        'small',
        null,
        `${joe ? 'Joe' : 'Antwort (direkter API-Aufruf)'}${e.antwort.ts ? ` · ${boardTime(e.antwort.ts, true)}` : ''}`
      )
    );
    el.append(a);
  } else if (e.zurueckgezogen)
    el.append(
      boardEl('p', 'pb-note', `Zurückgezogen von ${e.zurueckgezogen.von ?? 'einer Session'}: ${e.zurueckgezogen.grund}`)
    );
  else el.append(boardEl('p', 'pb-note', 'Noch keine Antwort.'));
  return el;
}

/** What stands where Joe's wording is missing: a question still open, a source that is not a click of his, or gone. */
function boardOhneWortlaut(w) {
  if (w.offen === true) return 'Noch nicht beantwortet.';
  return w.quelle ? 'Nicht von Joe bestätigt.' : 'Die Quelle gibt es nicht mehr.';
}

const BOARD_ERFASST_HERKUNFT = { session: 'Agent', import: 'Import', extraktor: 'Extraktor' };

/** "Erfasst von <wer|unbekannt> (<Agent|Import|Extraktor>)": who recorded it, never Joe. */
function boardErfasstLabel(e) {
  return `Erfasst von ${e.von || 'unbekannt'} (${BOARD_ERFASST_HERKUNFT[e.herkunft] ?? 'unbekannt'})`;
}

/** The node id a link or a field part points at (a string id, or an object with `id`/`knoten`). */
function boardZielId(z) {
  if (typeof z === 'string') return z;
  return typeof z?.id === 'string' ? z.id : typeof z?.knoten === 'string' ? z.knoten : null;
}

Object.assign(CodemanApp.prototype, {
  /** A link inside a field text: a button that jumps in the tree; a dead one is marked, not dropped. */
  _boardTextLink(t) {
    const id = boardZielId(t.ziel);
    if (!id) {
      const leer = boardEl('span', 'pb-link-leer', t.wort);
      leer.title = t.hinweis || 'Link ins Leere: dieses Ziel gibt es nicht';
      return leer;
    }
    const b = boardEl('button', 'pb-link pb-textlink', t.wort);
    b.type = 'button';
    b.dataset.ziel = id;
    const name = t.name || (typeof t.ziel === 'object' ? t.ziel?.name : null);
    if (name) b.title = name;
    b.onclick = () => this._boardBaumGoto?.(id);
    return b;
  },

  /** A field's value: its parts (text and links) with terms unfolding, except the theme's own. */
  _boardFeldWert(f, d) {
    const el = boardEl('span', 'pb-sb-wert');
    const teile = f.aktuell?.teile ?? f.teile;
    const eigen = d.thema ? `punkt:${d.key}` : null;
    if (Array.isArray(teile) && teile.length) {
      const liste = (this._board?.begriffe?.liste || []).filter((x) => x.knoten !== eigen);
      const mit = liste.length ? boardBegriffeTeile(teile, liste) : teile;
      for (const t of mit) {
        if (typeof t === 'string') el.append(document.createTextNode(t));
        else if (t.begriff) {
          // Reuse the text path for a hit: a one-part text.
          const tmp = boardEl('span');
          this._boardBFill(tmp, t.wort, { ohne: eigen });
          el.append(...tmp.childNodes);
        } else el.append(this._boardTextLink(t));
      }
    } else this._boardBFill(el, f.aktuell.wert, { ohne: eigen });
    return el;
  },

  /** The head of a theme's profile: text state, "Stimmt so", responsible, aliases. */
  _boardThemaKopf(body, d) {
    if (!d.thema) return;
    const stand = THEMA_STAND[d.textStand] ?? null;
    const kopf = boardEl('div', 'pb-thema-kopf');
    kopf.append(boardEl('span', 'pb-pill pb-thema-badge', 'Thema'));
    if (stand) kopf.append(boardEl('span', `pb-pill stand-${d.textStand} ${stand.cls}`, stand.label));
    if (d.textStand !== 'joe_ok' && d.fassung) kopf.append(this._boardStimmtSoKnopf(d));
    body.append(kopf);
    if (d.zustaendig) {
      const z = boardEl('p', 'pb-thema-zustaendig');
      z.append(boardEl('b', null, 'Zuständig: '));
      z.append(
        document.createTextNode(
          `${d.zustaendig.name}${d.zustaendig.rolle === 'leitung' ? ' (Leitung)' : ' (Koordinator)'}`
        )
      );
      body.append(z);
    }
    if (d.alias?.length) body.append(boardEl('p', 'pb-note pb-thema-alias', `Auch gesagt: ${d.alias.join(', ')}`));
  },

  /** "Stimmt so": only Joe's click, and asked twice; the text he read (`fassung`) travels with it. */
  _boardStimmtSoKnopf(d) {
    const btn = boardEl('button', 'pb-btn pb-stimmt', 'Stimmt so');
    btn.type = 'button';
    let scharf = false;
    let timer = null;
    btn.onclick = async () => {
      if (!scharf) {
        scharf = true;
        btn.classList.add('confirm');
        btn.textContent = 'Wirklich? Tippen = ja';
        timer = setTimeout(() => {
          scharf = false;
          btn.classList.remove('confirm');
          btn.textContent = 'Stimmt so';
        }, 4000);
        return;
      }
      clearTimeout(timer);
      btn.disabled = true;
      const r = await boardPost(
        `/api/board/projekt/${encodeURIComponent(d.projekt)}/punkt/${encodeURIComponent(d.key)}/stimmt`,
        { fassung: d.fassung }
      );
      if (!r.ok) {
        // A 409 says the text changed meanwhile: reload so Joe reads the new one first.
        this._boardToast?.(`Nicht gespeichert: ${r.error}`);
        btn.disabled = false;
        scharf = false;
        btn.classList.remove('confirm');
        btn.textContent = 'Stimmt so';
        this._boardSteckbriefLoad?.();
        return;
      }
      this._boardToast?.('Vermerkt: stimmt so. Keine Freigabe für Merge, Deploy oder Löschen.');
      this._boardSteckbriefLoad?.();
    };
    return btn;
  },

  /** Below the fields of a theme: Joe's words, how it came about, the questions about it. */
  _boardThemaFuss(body, d) {
    if (!d.thema) return;
    const alle = d.joeWorte || [];
    // An entry somebody else recorded (`erfasst`) is never Joe's word: it has its own section.
    const erfasst = alle.filter((w) => w.text == null && w.erfasst);
    const worte = alle.filter((w) => !(w.text == null && w.erfasst));
    if (worte.length) {
      const sec = boardEl('div', 'pb-thema-joe');
      sec.append(boardEl('h3', null, 'Joes Wort'));
      for (const w of worte) {
        const q = boardEl('blockquote', 'pb-thema-wort');
        if (w.text == null) q.append(boardEl('em', null, boardOhneWortlaut(w)));
        else q.append(this._boardBText('span', null, `„${w.text}“`, { ohne: `punkt:${d.key}` }));
        q.append(
          boardEl('small', null, ` ${[w.quelle, w.ts ? boardTime(w.ts, true) : null].filter(Boolean).join(' · ')}`)
        );
        sec.append(q);
      }
      body.append(sec);
    }
    if (erfasst.length) {
      // Under Joe's words, but apart: no quotation marks, so it never reads as his quote.
      const sec = boardEl('div', 'pb-thema-erfasst');
      sec.append(boardEl('h3', null, 'Erfasst von anderen'));
      for (const w of erfasst) {
        const e = boardEl('div', 'pb-thema-erfasst-e');
        e.append(boardEl('small', null, boardErfasstLabel(w.erfasst)));
        e.append(boardEl('p', null, w.erfasst.text ?? ''));
        if (w.ts) e.append(boardEl('small', null, boardTime(w.ts, true)));
        sec.append(e);
      }
      body.append(sec);
    }
    // What the texts of this theme point at, and what points at it (derived, origin Text).
    if (d.links?.length) {
      const sec = boardEl('div', 'pb-thema-links');
      sec.append(boardEl('h3', null, `Verweise (${d.links.length})`));
      for (const l of d.links) {
        const row = boardEl('div', 'pb-thema-link');
        const b = boardEl('button', 'pb-btn pb-baum-bzb');
        b.type = 'button';
        b.append(
          boardEl('span', null, `↗ ${l.artName}: ${l.zielName ?? l.hinweis ?? '?'}`),
          boardEl('small', null, `Text${l.quelle ? ` · ${l.quelle}` : ''}${l.zielArt ? ` · ${l.zielArt}` : ''}`)
        );
        const id = boardZielId(l.ziel);
        if (id) b.onclick = () => this._boardBaumGoto?.(id);
        else b.disabled = true;
        row.append(b);
        sec.append(row);
      }
      body.append(sec);
    }
    const knoten = `punkt:${d.key}`;
    const fragen = this._boardFragen(knoten);
    const zeit = [
      ...alle.map((w) => ({ ts: w.ts ?? '', typ: w.text == null && w.erfasst ? 'erfasst' : 'joe', w })),
      ...(fragen?.liste || []).map((e) => ({ ts: e.ts ?? '', typ: 'frage', e })),
    ].sort((a, b) => a.ts.localeCompare(b.ts));
    if (zeit.length) {
      const sec = boardEl('div', 'pb-thema-zeit');
      sec.append(boardEl('h3', null, 'Wie es dazu kam'));
      const ol = boardEl('ol', 'pb-thema-zeitleiste');
      for (const z of zeit) {
        const li = boardEl('li', `pb-zeit-${z.typ}`);
        const wann = z.ts ? boardTime(z.ts, true) : '';
        if (z.typ === 'erfasst') {
          li.append(boardEl('small', null, `${wann} · ${boardErfasstLabel(z.w.erfasst)}`));
          li.append(boardEl('p', null, z.w.erfasst.text ?? ''));
        } else if (z.typ === 'joe') {
          li.append(boardEl('small', null, `${wann}${z.w.quelle ? ` · ${z.w.quelle}` : ''}`));
          li.append(boardEl('p', null, z.w.text == null ? boardOhneWortlaut(z.w) : `„${z.w.text}“`));
        } else {
          li.append(
            boardEl(
              'small',
              null,
              `${wann} · ${z.e.art === 'abnahme' ? 'Abnahme' : 'Entscheidung'} ${String(z.e.id).slice(0, 8)}`
            )
          );
          li.append(boardEl('p', null, z.e.frage ?? ''));
        }
        ol.append(li);
      }
      sec.append(ol);
      body.append(sec);
    }
    const f = boardEl('div', 'pb-thema-fragen');
    f.append(boardEl('h3', null, `Fragen dazu${fragen?.liste ? ` (${fragen.liste.length})` : ''}`));
    if (!fragen || fragen.laedt) f.append(boardEl('p', 'pb-note', 'Lädt …'));
    else if (fragen.fehler) f.append(boardEl('p', 'pb-note', 'Die Fragen konnten nicht geladen werden.'));
    else if (!fragen.liste.length) f.append(boardEl('p', 'pb-note', 'Noch keine Frage hat mit diesem Thema zu tun.'));
    else {
      const verlauf = boardEl('div', 'pb-verlauf');
      for (const e of fragen.liste) {
        const bau = BOARD_VERLAUF_ARTEN[e.art];
        verlauf.append(
          bau ? bau(this, e) : boardEl('div', 'pb-verlauf-e', `${e.art ?? 'Eintrag'} ${String(e.id ?? '').slice(0, 8)}`)
        );
      }
      f.append(verlauf);
    }
    body.append(f);
  },

  /** The questions about a node, read once per project state (a board update reads them again). */
  _boardFragen(knoten) {
    const b = this._board;
    b.fragen = b.fragen || {};
    const s = b.fragen[knoten];
    if (s) return s;
    b.fragen[knoten] = { laedt: true, liste: null };
    this._boardFragenLaden(knoten);
    return b.fragen[knoten];
  },

  async _boardFragenLaden(knoten) {
    const b = this._board;
    const projekt = this._boardProjekt?.();
    if (!b || !projekt) return;
    const liste = await this._apiJson(
      `/api/board/projekt/${encodeURIComponent(projekt)}/knoten/${encodeURIComponent(knoten)}/fragen`
    );
    if (!b.open || !b.fragen) return;
    const neu = Array.isArray(liste) ? { liste } : { fehler: true, liste: [] };
    if (JSON.stringify(b.fragen[knoten]) === JSON.stringify(neu)) return;
    b.fragen[knoten] = neu;
    this._renderBoard?.();
  },
});
