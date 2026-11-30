/**
 * @fileoverview Terms that unfold in the text (Projektbaum v4a, B2; downstream, Randalix fork).
 *
 * A project's themes have aliases (`GET /api/board/projekt/:p/begriffe`, one entry per alias, the
 * theme's own name counts too). In the texts Joe reads (a decision's question, title, background
 * and options, Joe's sentences, the Steckbrief fields, "Für dich") a whole-word hit becomes a
 * dotted link; a click opens a small card (Zettel) directly below that text: the sentence (kurz),
 * the picture, the example, "Öffnen ›" (jumps in the tree) and the text state. "Kenne ich" is
 * v4b and stays hidden.
 *
 * `boardBegriffeTeile(text, begriffe)` is pure: whole words only, the longest hit first, at most the
 * first hit of each term per text, nothing inside a link part. Everything the page shows goes
 * through textContent.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl), board-baum-ui.js (_boardBaumGoto)
 * @loadorder after board-baum-ui.js
 */

const BEGRIFFE_BUCHSTABE = /[\p{L}\p{N}_]/u;

/**
 * Split a text (a string, or parts: strings and `{ ziel, wort }` links) into text and term hits:
 * `[string | { wort, begriff }]`. A link part stays as it is.
 */
function boardBegriffeTeile(text, begriffe) {
  const parts = Array.isArray(text) ? text : [text];
  const liste = (begriffe || [])
    .filter((b) => b && typeof b.alias === 'string' && b.alias.trim())
    .sort((a, b) => b.alias.length - a.alias.length);
  if (!liste.length) return parts.map((p) => p);
  const gesehen = new Set();
  const out = [];
  for (const part of parts) {
    if (typeof part !== 'string') {
      out.push(part);
      continue;
    }
    const lower = part.toLowerCase();
    const treffer = [];
    // Longest alias first: its hit is placed before a shorter alias can take part of it.
    for (const b of liste) {
      const key = `${b.knoten}|${b.alias.toLowerCase()}`;
      if (gesehen.has(key)) continue;
      const a = b.alias.toLowerCase();
      for (let i = lower.indexOf(a); i >= 0; i = lower.indexOf(a, i + 1)) {
        const vor = i > 0 ? part[i - 1] : '';
        const nach = i + a.length < part.length ? part[i + a.length] : '';
        if ((vor && BEGRIFFE_BUCHSTABE.test(vor)) || (nach && BEGRIFFE_BUCHSTABE.test(nach))) continue;
        if (treffer.some((t) => i < t.bis && i + a.length > t.von)) continue;
        treffer.push({ von: i, bis: i + a.length, begriff: b });
        gesehen.add(key);
        break;
      }
    }
    treffer.sort((x, y) => x.von - y.von);
    let at = 0;
    for (const t of treffer) {
      if (t.von > at) out.push(part.slice(at, t.von));
      out.push({ wort: part.slice(t.von, t.bis), begriff: t.begriff });
      at = t.bis;
    }
    if (at < part.length) out.push(part.slice(at));
  }
  return out.filter((p) => p !== '');
}

const BEGRIFFE_STAND = {
  entwurf: 'Text: Entwurf, unbestätigt',
  luecke: 'Text: Lücke',
  joe_ok: 'Joe: stimmt so',
};

Object.assign(CodemanApp.prototype, {
  /** The project's terms, read once and again after a board update; a failed read keeps the old list. */
  async _boardBegriffeLaden() {
    const b = this._board;
    const projekt = this._boardProjekt?.();
    if (!b || !projekt) return;
    const liste = await this._apiJson(`/api/board/projekt/${encodeURIComponent(projekt)}/begriffe`);
    if (!b.open || projekt !== this._boardProjekt?.() || !Array.isArray(liste)) return;
    const json = JSON.stringify(liste);
    if (b.begriffe?.json === json) return;
    b.begriffe = { json, liste };
    // Texts already drawn gain their links.
    this._renderBoard?.();
  },

  /**
   * An element with `text` in it: plain, or with term hits as buttons. `opts.ohne`: a knoten id whose
   * own terms are left out (the theme's own text), `opts.keine`: no links at all (inside a button).
   */
  _boardBText(tag, cls, text, opts = {}) {
    const el = boardEl(tag, cls);
    this._boardBFill(el, text, opts);
    return el;
  },

  _boardBFill(el, text, opts = {}) {
    const liste = (this._board?.begriffe?.liste || []).filter((x) => !opts.ohne || x.knoten !== opts.ohne);
    const teile = opts.keine || !liste.length ? [text] : boardBegriffeTeile(text, liste);
    for (const t of teile) {
      if (typeof t === 'string') {
        el.append(document.createTextNode(t));
      } else if (t.begriff) {
        // Inside a button (an answer option) a term is a span: a tap opens the card and never answers.
        const btn = boardEl(opts.inButton ? 'span' : 'button', 'pb-begriff', t.wort);
        if (!opts.inButton) btn.type = 'button';
        btn.setAttribute('aria-expanded', 'false');
        btn.onclick = (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          this._boardZettelUmschalten(opts.anker?.() ?? el, el, btn, t.begriff);
        };
        el.append(btn);
      } else if (t.ziel !== undefined) {
        el.append(this._boardTextLink?.(t) ?? document.createTextNode(t.wort));
      }
    }
  },

  /** Open the card for a term directly below the text; a second click on the same term closes it. */
  _boardZettelUmschalten(anker, textEl, btn, begriff) {
    const alt = anker.nextElementSibling?.classList.contains('pb-zettel') ? anker.nextElementSibling : null;
    const gleich = alt && alt.dataset.knoten === begriff.knoten && alt.dataset.alias === begriff.alias;
    // Any card of this text closes first; the buttons of the text say so.
    alt?.remove();
    for (const x of textEl.querySelectorAll('.pb-begriff')) x.setAttribute('aria-expanded', 'false');
    if (gleich) return;
    btn.setAttribute('aria-expanded', 'true');
    const z = boardEl('div', 'pb-zettel');
    z.dataset.knoten = begriff.knoten;
    z.dataset.alias = begriff.alias;
    z.setAttribute('role', 'region');
    z.setAttribute('aria-label', begriff.name);
    const kopf = boardEl('div', 'pb-zettel-kopf');
    kopf.append(boardEl('b', null, begriff.name));
    if (begriff.textStand)
      kopf.append(
        boardEl('span', `pb-pill stand-${begriff.textStand}`, BEGRIFFE_STAND[begriff.textStand] ?? begriff.textStand)
      );
    const zu = boardEl('button', 'pb-btn pb-zettel-zu', '✕');
    zu.type = 'button';
    zu.setAttribute('aria-label', 'Zettel schließen');
    zu.onclick = () => {
      z.remove();
      btn.setAttribute('aria-expanded', 'false');
      btn.focus?.();
    };
    kopf.append(zu);
    z.append(kopf);
    const inhalt = boardEl('div', 'pb-zettel-inhalt');
    const src = this._boardZettelBild(begriff.bild, begriff.knoten);
    if (src) {
      const img = boardEl('img');
      img.alt = begriff.name;
      img.setAttribute('loading', 'lazy');
      img.src = src;
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.onclick = () => this._boardOpenLightbox?.([{ kind: 'bild', name: begriff.name, src }], 0);
      inhalt.append(img);
    }
    const tx = boardEl('div', 'pb-zettel-text');
    tx.append(boardEl('p', null, begriff.kurz || 'Noch kein Satz dazu.'));
    if (begriff.beispiel) tx.append(boardEl('p', 'pb-zettel-beispiel', begriff.beispiel));
    inhalt.append(tx);
    z.append(inhalt);
    const aktionen = boardEl('div', 'pb-zettel-akt');
    const auf = boardEl('button', 'pb-btn', 'Öffnen ›');
    auf.type = 'button';
    auf.onclick = () => this._boardBaumGoto?.(begriff.knoten);
    aktionen.append(auf);
    z.append(aktionen);
    anker.after(z);
  },

  /**
   * The picture of a term: a milestone copy id of the theme (`GET …/meilenstein/:key/kopie/:id`, what
   * the server sends), or a board copy as `<task>/<copy id>`.
   */
  _boardZettelBild(bild, knoten) {
    if (typeof bild !== 'string' || !bild) return null;
    if (bild.includes('/')) {
      const [task, id] = bild.split('/');
      if (!task || !id) return null;
      return boardUrl(`/api/board/${encodeURIComponent(task)}/kopie/${encodeURIComponent(id)}`);
    }
    const projekt = this._boardProjekt?.();
    if (!projekt || typeof knoten !== 'string' || !knoten.startsWith('punkt:')) return null;
    return boardUrl(
      `/api/board/projekt/${encodeURIComponent(projekt)}/meilenstein/${encodeURIComponent(knoten.slice(6))}/kopie/${encodeURIComponent(bild)}`
    );
  },
});
