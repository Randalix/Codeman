/**
 * @fileoverview The progress of a card on the board (F1 "Stand" and F4 "neuestes Bild"; downstream, Randalix fork;
 * fortschritt-f1-auftrag.md; server: src/board/board-stand.ts, `standAnzeige` and `bildNeu` of the card).
 *
 * The browser calculates NOTHING about the progress: the server's `card.standAnzeige` says which lines there are, how old they
 * are and which chip belongs (`alterStufe`: neutral under 12 h, orange from 12 h, red from 24 h, `kein` = "kein Stand"; none at
 * all for a card Joe stopped or that waits: `hinweis` "angehalten" / "wartet" instead, neutral, never "wartet auf Joe"); the page
 * only writes "vor 3 h" from `ts`. On the card: on top the card's own newest picture or video (F4: a board copy of one of ITS
 * entries, never a point's picture; none = nothing, no place holder), then the block "Stand" with the lines that are filled
 * (Fertig, Läuft gerade, Als Nächstes, Wartet auf; empty ones are left out), the chip and "von <session>". An old note that starts
 * with "Stand:" shows as a whole sentence marked "aus Notiz". In the list: one line ("Läuft: …", about 80 characters) with the
 * chip; the list carries no picture. Joe has no way to write a progress line here (comments only).
 * Everything from the server goes in through textContent, never as markup; colours only from the board's `--pb-` variables.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge, boardUrl via board-media-ui.js, _boardOpenLightbox)
 * @loadorder any time after board-ui.js (the callers use optional chaining)
 */

const BOARD_STAND_ZEILEN = [
  ['fertig', 'Fertig'],
  ['laeuft', 'Läuft gerade'],
  ['naechstes', 'Als Nächstes'],
  ['wartet', 'Wartet auf'],
];
const BOARD_STAND_HINWEIS = { angehalten: 'angehalten', wartet: 'wartet' };
const BOARD_STAND_STATION = { beleg: 'Beleg', abnahme: 'Abnahme', nachbessern: 'Nachbessern', anfrage: 'Anfrage' };

/** "vor 3 h" for a time, or "von gerade eben" under an hour. */
function boardStandAlter(ts) {
  if (!ts) return '';
  return Date.now() - Date.parse(ts) < 3600000 ? 'von gerade eben' : `vor ${boardAge(ts)}`;
}

/** The chip of a progress line (neutral / orange / red by age; `kein` = "kein Stand"), or null when none belongs. */
function boardStandChip(a) {
  if (!a?.alterStufe) return null;
  const chip = boardEl(
    'span',
    `pb-pill pb-stand-chip ${a.alterStufe === 'kein' ? 'orange' : a.alterStufe}`,
    a.alterStufe === 'kein' ? 'kein Stand' : `Stand ${boardStandAlter(a.ts)}`
  );
  chip.dataset.stufe = a.alterStufe;
  return chip;
}

/** The neutral note for a card Joe stopped or that waits (no age colour), or null. */
function boardStandHinweis(a) {
  const t = a?.hinweis ? BOARD_STAND_HINWEIS[a.hinweis] : null;
  return t ? boardEl('span', 'pb-pill pb-stand-hinweis', t) : null;
}

Object.assign(CodemanApp.prototype, {
  /**
   * The block "Stand" of a card (`c.standAnzeige`), or null when there is nothing to say: no line, no note, no chip. The lines
   * that are empty are left out; the chip sits beside the heading, "von …" below.
   */
  _boardStandBlockEl(c) {
    const a = c?.standAnzeige;
    if (!a) return null;
    const chip = boardStandChip(a);
    const hinweis = boardStandHinweis(a);
    const hatZeilen = a.quelle === 'stand' && a.stand && BOARD_STAND_ZEILEN.some(([k]) => a.stand[k]);
    const hatNotiz = a.quelle === 'notiz' && a.notiz;
    if (!hatZeilen && !hatNotiz && !chip && !hinweis) return null;
    const box = boardEl('section', 'pb-stand');
    box.setAttribute('aria-label', 'Stand');
    const kopf = boardEl('div', 'pb-stand-kopf');
    kopf.append(boardEl('h3', 'pb-stand-h', 'Stand'));
    if (chip) kopf.append(chip);
    if (hinweis) kopf.append(hinweis);
    if (hatNotiz) kopf.append(boardEl('span', 'pb-pill pb-stand-notiz', 'aus Notiz'));
    box.append(kopf);
    if (hatZeilen) {
      const dl = boardEl('dl', 'pb-stand-zeilen');
      for (const [k, label] of BOARD_STAND_ZEILEN) {
        if (!a.stand[k]) continue;
        const dt = boardEl('dt', null, label);
        const dd = boardEl('dd', null, a.stand[k]);
        dd.dataset.feld = k;
        dl.append(dt, dd);
      }
      box.append(dl);
    } else if (hatNotiz) {
      box.append(boardEl('p', 'pb-stand-notiztext', a.notiz));
    } else if (!hinweis) {
      box.append(boardEl('p', 'pb-note', 'Noch nichts über den Stand geschrieben.'));
    }
    if (a.von && (hatZeilen || hatNotiz)) box.append(boardEl('p', 'pb-note pb-stand-von', `von ${a.von}`));
    return box;
  },

  /** The one line of a list row ("Läuft: …") with the chip or the note; null when the row has nothing to add. */
  _boardStandListeEl(c) {
    const a = c?.standAnzeige;
    if (!a) return null;
    const chip = boardStandChip(a);
    const hinweis = boardStandHinweis(a);
    if (!a.zeile && !chip && !hinweis) return null;
    const zeile = boardEl('span', 'pb-stand-liste');
    if (a.zeile) zeile.append(boardEl('span', 'pb-stand-text', a.zeile));
    if (a.quelle === 'notiz') zeile.append(boardEl('span', 'pb-pill pb-stand-notiz', 'aus Notiz'));
    if (chip) zeile.append(chip);
    if (hinweis) zeile.append(hinweis);
    return zeile;
  },

  /**
   * F4: the card's own newest picture or video (`c.bildNeu`, a board copy of one of its entries), medium size, a click opens it
   * big like every picture; small below: from which entry and when. Null without one (no place holder).
   */
  _boardKartenBildEl(c) {
    const b = c?.bildNeu;
    if (!b || typeof boardUrl !== 'function') return null;
    const src = boardUrl(`/api/board/${encodeURIComponent(c.task)}/kopie/${encodeURIComponent(b.kopie)}`);
    const video = b.mime.startsWith('video/');
    const fig = boardEl('figure', 'pb-kartenbild');
    const rahmen = boardEl('div', 'pb-kartenbild-rahmen');
    let med;
    if (video) {
      med = boardEl('video', 'pb-kartenbild-medium');
      med.controls = true;
      med.preload = 'metadata';
      med.playsInline = true;
      med.src = src;
    } else {
      med = boardEl('img', 'pb-kartenbild-medium');
      med.alt = `Neuestes Bild der Karte (${BOARD_STAND_STATION[b.station] ?? b.station})`;
      med.decoding = 'async';
      med.src = src;
      med.tabIndex = 0;
      med.setAttribute('role', 'button');
      med.title = 'Groß ansehen';
      const gross = () =>
        this._boardOpenLightbox?.([{ kind: 'bild', src, name: BOARD_STAND_STATION[b.station] ?? b.station }], 0);
      med.onclick = gross;
      med.onkeydown = (ev) => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        gross();
      };
    }
    rahmen.append(med);
    fig.append(
      rahmen,
      boardEl(
        'figcaption',
        'pb-note pb-kartenbild-unter',
        `aus ${BOARD_STAND_STATION[b.station] ?? b.station}, ${boardStandAlter(b.ts)}`
      )
    );
    return fig;
  },
});

/** The class of a working light: the board's colours by meaning, always with its word. */
const BOARD_AMPEL_KLASSE = {
  wartet_joe: 'wait',
  abgenommen: 'ok',
  geparkt: 'ruht',
  fertig: 'ok',
  wartet: 'ruht',
  in_arbeit: 'run',
  geplant: 'ruht',
  haengt: 'warn',
};

/** The pill of a card's working light, e.g. "in Arbeit"; the word is always there, the colour only helps. */
function boardAmpelEl(ampel) {
  const el = boardEl('span', `pb-pill pb-ampel ${BOARD_AMPEL_KLASSE[ampel?.wert] ?? 'ruht'}`, ampel?.text ?? '');
  el.dataset.ampel = ampel?.wert ?? '';
  return el;
}

/**
 * The state an approval request hangs on (C2): "Stand: abc1234 (branch, repo) · in dev: ja | nein | unbekannt (vom Agenten
 * geprüft, <Zeit>)" - the same words as the server's commitZeile (board-commit.ts); the time of the check is always there ("in dev:
 * ja" never stands without it), "nein" is yellow, a click on the short sha copies the full one. No commit: "ohne Commit", grey.
 */
function boardCommitEl(c) {
  const p = boardEl('p', 'pb-commit');
  if (!c || !c.sha) {
    p.classList.add('ohne');
    p.textContent = 'ohne Commit';
    return p;
  }
  const kurz = boardEl('button', 'pb-commit-sha', c.sha.slice(0, 7));
  kurz.type = 'button';
  kurz.title = 'Vollen Hash kopieren';
  kurz.addEventListener('click', () => {
    try {
      navigator.clipboard?.writeText(c.sha);
      kurz.dataset.kopiert = '1';
    } catch {
      /* no clipboard: the full hash stays in the tooltip */
    }
  });
  kurz.title = `Vollen Hash kopieren: ${c.sha}`;
  const dev = c.inDev === true ? 'ja' : c.inDev === false ? 'nein' : 'unbekannt';
  const zeit = String(c.geprueftAm || '')
    .slice(0, 16)
    .replace('T', ' ');
  const devEl = boardEl('span', `pb-commit-dev${c.inDev === false ? ' nein' : ''}`, `in dev: ${dev}`);
  p.append('Stand: ', kurz, ` (${c.branch}, ${c.repo}) · `, devEl, ` (vom Agenten geprüft, ${zeit})`);
  return p;
}

Object.assign(CodemanApp.prototype, {
  /**
   * The block `arbeit` ("Arbeit jetzt", F2): the cards at the point from the profile answer's `arbeit` (the server sorted and
   * cut them: waits for Joe first, "+ n weitere" says what was left out). Per row: the title (opens the card), the light, the
   * one line of the progress and its age. No data yet: no section (the page draws again when the profile is there);
   * an empty list: "Keine Arbeit am Punkt.".
   */
  _boardArbeitBau(ctx, cfg) {
    const a = ctx.d?.arbeit;
    if (!a) return null;
    const sec = ctx.sec(cfg, 'Arbeit jetzt');
    sec.dataset.zahl = String(a.karten.length + (a.weitere || 0));
    if (!a.karten.length) {
      sec.append(boardEl('p', 'pb-note pb-arbeit-leer', 'Keine Arbeit am Punkt.'));
      return sec;
    }
    const ul = boardEl('ul', 'pb-arbeit-liste');
    for (const k of a.karten) {
      const li = boardEl('li', 'pb-arbeit-zeile');
      li.dataset.task = k.task;
      const kopf = boardEl('div', 'pb-arbeit-kopf');
      const titel = boardEl('button', 'pb-link pb-arbeit-titel', k.titel);
      titel.type = 'button';
      titel.onclick = () => ctx.app._boardPunktZurKarte?.(k.task);
      kopf.append(titel, boardAmpelEl(k.ampel));
      li.append(kopf);
      if (k.zeile || k.ts) {
        const stand = boardEl('p', 'pb-note pb-arbeit-stand');
        if (k.zeile) stand.append(k.zeile);
        if (k.quelle === 'notiz') stand.append(' ', boardEl('span', 'pb-pill pb-stand-notiz', 'aus Notiz'));
        if (k.ts)
          stand.append(k.zeile ? ' · ' : '', `${k.quelle ? 'Stand ' : 'Letzte Änderung '}${boardStandAlter(k.ts)}`);
        li.append(stand);
      }
      ul.append(li);
    }
    sec.append(ul);
    if (a.weitere > 0) {
      const mehr = boardEl('p', 'pb-note pb-arbeit-weitere');
      const link = boardEl('button', 'pb-link', `+ ${a.weitere} weitere`);
      link.type = 'button';
      // The full list of the point's cards stands in its section "Karten".
      link.onclick = () => ctx.app._boardPunktSpringe?.('karten');
      mehr.append(link);
      sec.append(mehr);
    }
    return sec;
  },
});
