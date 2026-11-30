/**
 * @fileoverview More in the Steckbrief (Projektbaum v4b, B4, B5 and the proposals of §10; downstream,
 * Randalix fork; see board-steckbrief-ui.js).
 *
 *   - Abschnittsleiste (`abschnitte`, contract §8): a level's profile shows "Verkehr in <Level>" as a
 *     bar of its sections (U/B/E/K or a short word), as wide as the stretch is long; a tap on a
 *     section with a theme jumps to that theme in the tree.
 *   - "Aus dem Wiki · Stand <mtime>" (`wiki`, §9): an excerpt a lead filed, read only, shown as
 *     paragraphs and lists by `boardMiniMarkdown` (no HTML, no links, no pictures from the wiki),
 *     marked "veraltet" when the server says so.
 *   - Proposals (`vorschlaege`, §10): computed relations that count only after a lead confirmed
 *     them, listed apart with "Vorschlag" and a button to confirm (POST …/beziehung/:id/bestaetigen;
 *     the server decides who may).
 *
 * Same rules as board-ui.js: server text only through textContent, never innerHTML.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime), board-plan-ui.js (boardPost), board-baum-ui.js (_boardBaumGoto),
 *   board-steckbrief-ui.js (_boardSteckbriefLoad)
 * @loadorder after board-wege-ui.js
 */

/**
 * The wiki's Markdown as blocks: paragraphs (lines up to a blank line, joined), lists (`-`, `*`, `+`
 * or `1.` lines) and headings (`#…`, shown as a bold line). Everything else is text as it stands.
 * `[{ typ: 'p' | 'kopf', text } | { typ: 'ul' | 'ol', items: string[] }]`
 */
function boardMiniMarkdown(text) {
  const blocks = [];
  let para = [];
  let list = null;
  const flush = () => {
    if (para.length) blocks.push({ typ: 'p', text: para.join(' ') });
    para = [];
    if (list) blocks.push(list);
    list = null;
  };
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const kopf = /^#{1,6}\s+(.*)$/.exec(line);
    if (kopf) {
      flush();
      blocks.push({ typ: 'kopf', text: kopf[1] });
      continue;
    }
    const ul = /^[-*+]\s+(.*)$/.exec(line);
    const ol = /^\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const typ = ul ? 'ul' : 'ol';
      if (para.length) {
        blocks.push({ typ: 'p', text: para.join(' ') });
        para = [];
      }
      if (list && list.typ !== typ) {
        blocks.push(list);
        list = null;
      }
      (list ||= { typ, items: [] }).items.push((ul || ol)[1]);
      continue;
    }
    if (list) {
      blocks.push(list);
      list = null;
    }
    para.push(line);
  }
  flush();
  return blocks;
}

/** The mtime of a wiki page as shown: an ISO string, or epoch seconds/milliseconds. */
function boardWikiStand(mtime) {
  if (typeof mtime === 'number' && Number.isFinite(mtime))
    return new Date(mtime < 1e12 ? mtime * 1000 : mtime).toISOString();
  return typeof mtime === 'string' ? mtime : null;
}

Object.assign(CodemanApp.prototype, {
  /** Called by the Steckbrief for every profile; draws what the answer carries. */
  _boardSteckbriefPlus(body, d) {
    this._boardAbschnitteEl(body, d);
    this._boardWikiEl(body, d);
    this._boardVorschlaegeEl(body, d);
  },

  /** B4: the section bar of a level. */
  _boardAbschnitteEl(body, d) {
    const a = d.abschnitte;
    const liste = Array.isArray(a?.liste)
      ? a.liste.filter((x) => Number.isFinite(x?.von) && Number.isFinite(x?.bis) && x.bis > x.von)
      : [];
    if (!liste.length) return;
    const sec = boardEl('div', 'pb-abschn');
    sec.append(boardEl('h3', null, `Verkehr in ${d.name}`));
    const leiste = boardEl('div', 'pb-abschn-leiste');
    leiste.setAttribute('role', 'group');
    leiste.setAttribute('aria-label', `Abschnitte von ${d.name}`);
    for (const x of liste) {
      const art = String(x.art ?? '').slice(0, 12);
      const b = boardEl('button', `pb-abschn-s art-${/^[A-Za-z]$/.test(art) ? art.toUpperCase() : 'x'}`);
      b.type = 'button';
      b.style.flexGrow = String(Math.max(1, Math.round(x.bis - x.von)));
      b.append(boardEl('span', null, art));
      b.title = `${x.name ? `${x.name} · ` : ''}${art} · ${x.von}–${x.bis} m${x.thema ? '' : ' · ohne Thema'}`;
      b.setAttribute('aria-label', b.title);
      if (x.thema) {
        b.dataset.thema = x.thema;
        b.onclick = () => this._boardBaumGoto?.(`punkt:${x.thema}`);
      } else b.disabled = true;
      leiste.append(b);
    }
    sec.append(leiste);
    body.append(sec);
  },

  /** B5: wiki excerpts, read only. */
  _boardWikiEl(body, d) {
    const liste = Array.isArray(d.wiki) ? d.wiki : [];
    for (const w of liste) {
      const sec = boardEl('div', 'pb-wiki');
      const stand = boardWikiStand(w.mtime);
      const kopf = boardEl('h3', null, `Aus dem Wiki${stand ? ` · Stand ${boardTime(stand, true)}` : ''}`);
      sec.append(kopf);
      const quelle = boardEl('p', 'pb-note pb-wiki-quelle');
      quelle.append(document.createTextNode(`${w.pfad ?? ''}${w.abschnitt ? ` · ${w.abschnitt}` : ''}`));
      if (w.veraltet === true) {
        quelle.append(boardEl('span', 'pb-pill warn pb-wiki-veraltet', 'veraltet'));
        quelle.append(boardEl('span', 'pb-wiki-hinweis', 'Seite seitdem geändert'));
      }
      if (w.seitenStatus) quelle.append(boardEl('span', 'pb-pill', String(w.seitenStatus)));
      sec.append(quelle);
      // Who filed the excerpt (the lead's session name), never presented as the wiki's own word.
      if (typeof w.autor === 'string' && w.autor.trim())
        sec.append(boardEl('small', 'pb-wiki-autor', `abgelegt von ${w.autor.trim()}`));
      const text = boardEl('div', 'pb-wiki-text');
      for (const bl of boardMiniMarkdown(w.text)) {
        if (bl.typ === 'ul' || bl.typ === 'ol') {
          const l = boardEl(bl.typ);
          for (const it of bl.items) l.append(boardEl('li', null, it));
          text.append(l);
        } else if (bl.typ === 'kopf') text.append(boardEl('p', 'pb-wiki-kopf', bl.text));
        else text.append(boardEl('p', null, bl.text));
      }
      sec.append(text);
      sec.append(boardEl('small', 'pb-sb-her', 'Nur gelesen: Auszug der Leitung, nicht live aus dem Wiki.'));
      body.append(sec);
    }
  },

  /** §10: open proposals, apart from what counts, with a confirm button. */
  _boardVorschlaegeEl(body, d) {
    const liste = Array.isArray(d.vorschlaege) ? d.vorschlaege : [];
    if (!liste.length) return;
    const sec = boardEl('div', 'pb-vorschlaege');
    sec.append(boardEl('h3', null, `Vorschläge (${liste.length})`));
    sec.append(boardEl('p', 'pb-note', 'Noch nicht bestätigt: Sie zählen erst, wenn eine Leitung zustimmt.'));
    const projektVon = (d) => d.projekt ?? this._boardProjekt?.();
    const post = async (v, was, ok, ab, meldung) => {
      ok.disabled = true;
      ab.disabled = true;
      const r = await boardPost(
        `/api/board/projekt/${encodeURIComponent(projektVon(d))}/beziehung/${encodeURIComponent(v.id)}/${was}`,
        {}
      );
      if (!r.ok) {
        ok.disabled = false;
        ab.disabled = false;
        this._boardToast?.(`Nicht gespeichert: ${r.error}`);
        return;
      }
      this._boardToast?.(meldung);
      this._boardSteckbriefLoad?.();
    };
    for (const v of liste) {
      const row = boardEl('div', 'pb-vorschlag');
      row.append(boardEl('span', 'pb-pill warn', 'Vorschlag'));
      // The proposal ties another node (a card, a decision) to this theme: its name leads, a card jumps.
      const id = typeof v.von === 'string' ? v.von : null;
      const art = v.vonArt === 'entscheidung' ? 'Entscheidung' : v.vonArt === 'karte' ? 'Karte' : '';
      const go = boardEl('button', 'pb-link', `${art ? `${art}: ` : ''}${v.vonName ?? v.von ?? '?'}`);
      go.type = 'button';
      if (id && id.startsWith('karte:')) go.onclick = () => this._boardBaumGoto?.(id);
      else go.disabled = true;
      row.append(go);
      if (v.warum) row.append(boardEl('small', 'pb-vorschlag-warum', v.warum));
      const ok = boardEl('button', 'pb-btn pb-vorschlag-ok', 'Bestätigen');
      ok.type = 'button';
      const ab = boardEl('button', 'pb-btn pb-vorschlag-ab', 'Ablehnen');
      ab.type = 'button';
      ok.onclick = () => post(v, 'bestaetigen', ok, ab, 'Bestätigt: der Bezug zählt jetzt.');
      ab.onclick = () => post(v, 'ablehnen', ok, ab, 'Abgelehnt: der Vorschlag kommt nicht wieder.');
      row.append(ok, ab);
      sec.append(row);
    }
    body.append(sec);
  },
});
