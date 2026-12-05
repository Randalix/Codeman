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
        // S1 (K1): every field says when it last changed (a field carried over from an older line keeps its older time).
        if (a.feldTs?.[k]) dd.append(' ', boardEl('small', 'pb-stand-alter', boardStandAlter(a.feldTs[k])));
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
 * ja" never stands without it), "nein" is yellow, a click on the short sha copies the full one. No commit: "Stand unklar" (an old
 * request, grey), or with `ohneStand` ("kein Code-Stand: <Grund>", the reason as text only).
 */
function boardCommitEl(c, ohneStand, stand, refs) {
  const p = boardEl('p', 'pb-commit');
  // Stand-Sperren S2a: a request whose pictures stand at several states (or say "no code" for different reasons) has no commit of its own;
  // `stand` is the server's statement about the whole (the states stand under each picture). One state for all: it reads like a commit.
  if ((!c || !c.sha) && !ohneStand && stand && typeof stand === 'object') {
    if (stand.mehrere === true) {
      p.classList.add('ohne');
      p.textContent = 'mehrere Stände: der Stand steht unter jedem Bild';
      return p;
    }
    if (stand.ohneStand && stand.ohneStand.mehrere === true) {
      p.classList.add('ohne');
      p.textContent = 'kein Code-Stand (je Bild): die Gründe stehen unter jedem Bild';
      return p;
    }
    if (stand.ohneStand && typeof stand.ohneStand.grund === 'string') ohneStand = stand.ohneStand;
    else if (typeof stand.sha === 'string') c = stand;
  }
  if (!c || !c.sha) {
    p.classList.add('ohne');
    p.textContent =
      ohneStand && typeof ohneStand.grund === 'string' ? `kein Code-Stand: ${ohneStand.grund}` : 'Stand unklar';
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
  // K28: a state that came from a SIDECAR never checked "in dev" (devRef and inDev are null): "ungeprüft", like under the picture (K8), not "unbekannt".
  const ausSidecar =
    (stand && stand.quelle === 'sidecar') ||
    (refs || []).some((r) => r.stand && r.stand.quelle === 'sidecar' && r.stand.sha === c.sha);
  const ungeprueft = ausSidecar && c.devRef === null && c.inDev === null;
  const dev = c.inDev === true ? 'ja' : c.inDev === false ? 'nein' : ungeprueft ? 'ungeprüft' : 'unbekannt';
  const zeit = String(c.geprueftAm || '')
    .slice(0, 16)
    .replace('T', ' ');
  const devEl = boardEl('span', `pb-commit-dev${c.inDev === false ? ' nein' : ''}`, `in dev: ${dev}`);
  p.append('Stand: ', kurz, ` (${c.branch}, ${c.repo}) · `, devEl, ` (vom Agenten geprüft, ${zeit})`);
  return p;
}

/**
 * The line under ONE picture (Stand-Sperren S2a): the twin of the server's `bildStandText` (board-commit.ts). The working tree is told ONLY
 * by `dirty` (true: "nicht committet, Patch <8>", null: "Arbeitsbaum nicht geprüft", false: nothing); a snapshot (`head_sha` is not `sha`)
 * always says "Snapshot von <7>" and never stands for "dirty"; a state from a sidecar never checked "in dev": "in dev: ungeprüft".
 */
function boardBildStandText(s) {
  const teile = [`Stand ${String(s.sha).slice(0, 7)} (${s.branch}, ${s.repo})`];
  if (s.head_sha && s.head_sha !== s.sha) teile.push(`Snapshot von ${String(s.head_sha).slice(0, 7)}`);
  if (s.dirty === true) teile.push(`nicht committet, Patch ${String(s.patch_sha256 || '').slice(0, 8)}`);
  else if (s.dirty === null) teile.push('Arbeitsbaum nicht geprüft');
  if (s.quelle === 'sidecar' && s.devRef === null && s.inDev === null) teile.push('in dev: ungeprüft');
  else if (s.quelle === 'git' || s.quelle === 'nachgereicht')
    teile.push(`in dev: ${s.inDev === true ? 'ja' : s.inDev === false ? 'nein' : 'unbekannt'}`);
  return teile.join(' · ');
}

/** The rest of a picture's sidecar (`extra`), small: a short scalar as `Schlüssel: Wert`, a long or multi-line text foldable, nothing cut. */
function boardBildExtraEl(extra) {
  const box = boardEl('div', 'pb-bild-stand-extra');
  for (const [k, v] of Object.entries(extra || {})) {
    const text = v === null ? 'null' : String(v);
    if (typeof v === 'string' && (v.length > 80 || v.includes('\n'))) {
      const d = boardEl('details', 'pb-bild-stand-lang');
      d.append(boardEl('summary', null, k));
      d.append(boardEl('pre', 'pb-bild-stand-pre', text));
      box.append(d);
    } else box.append(boardEl('p', 'pb-bild-stand-feld', `${k}: ${text}`));
  }
  return box;
}

/**
 * The state of one picture as a block under it: the line (`stand`: the picture's own state, `ohneStand`: why it has no code), warning
 * colour for "not committed" and "working tree not checked", the extras small below. A picture with neither says "Stand fehlt" (warning
 * colour) when `fehlt` is set: a picture of a decision or request made before the state was required, which nothing else covers (Nachtrag 5,
 * K13); nothing is guessed. An event WITHOUT a picture keeps "Stand unklar". Text only.
 */
function boardBildStandEl(ref, opts) {
  // "Stand fehlt" comes from the server per picture (`ref.standFehlt`, true or false, worked out on delivery: Stand fehlt je Bild). Only a ref that
  // has no such field (an older server, or a ref the server did not mark) falls back to the caller's own `opts.fehlt`.
  const fehlt = ref && typeof ref.standFehlt === 'boolean' ? ref.standFehlt : !!(opts && opts.fehlt);
  if (!ref || (!(ref.stand || ref.ohneStand) && !fehlt)) return null;
  const box = boardEl('div', 'pb-bild-stand');
  if (ref.stand) {
    const warn = ref.stand.dirty !== false;
    box.append(boardEl('p', `pb-bild-stand-zeile${warn ? ' warn' : ''}`, boardBildStandText(ref.stand)));
    if (ref.stand.extra && Object.keys(ref.stand.extra).length) box.append(boardBildExtraEl(ref.stand.extra));
  } else if (ref.ohneStand)
    box.append(boardEl('p', 'pb-bild-stand-zeile ohne', `kein Code-Stand: ${ref.ohneStand.grund}`));
  else box.append(boardEl('p', 'pb-bild-stand-zeile fehlt', 'Stand fehlt'));
  // S4: how far Joe's pick of this picture is in the game (board-spielstand-ui.js); nothing for a picture without a pick.
  const sp =
    ref.kopie && typeof boardSpielstandZeileEl === 'function'
      ? boardSpielstandZeileEl(ref.kopie.id, opts && opts.ereignis)
      : null;
  if (sp) box.append(sp);
  return box;
}

/** A line per picture (a copy) under a gallery, named by its file when there are several. Null when there is nothing to say. */
function boardBilderStandEl(refs, opts) {
  const pics = (refs || []).filter((r) => r.art === 'datei' && r.kopie && r.kopie.id);
  const wrap = boardEl('div', 'pb-bilder-stand');
  for (const r of pics) {
    const b = boardBildStandEl(r, opts);
    if (!b) continue;
    if (pics.length > 1)
      b.prepend(
        boardEl(
          'p',
          'pb-bild-stand-name',
          String(r.pfad || '')
            .split('/')
            .pop() || ''
        )
      );
    wrap.append(b);
  }
  return wrap.children.length ? wrap : null;
}

/**
 * Which picture belongs to which option (Nachtrag 6): under the options a group per option that has pictures ("a) Blau: Bild 1, 3" with small
 * thumbnails) and one "ohne Option" group; Joe's choice highlights the pictures of its option. A picture is numbered by its place among the
 * stored copies of the decision (the same numbers the CLI names). Null without any mapping (an old decision, one picture). Text and
 * <img> only; the thumbnails are the board's own copies.
 */
function boardOptionBilderEl(task, e) {
  const mitBild = (e.optionen || []).filter((o) => o.bilder && o.bilder.length);
  const ohne = e.ohneOption || [];
  if (!mitBild.length && !ohne.length) return null;
  const pics = (e.refs || []).filter((r) => r.art === 'datei' && r.kopie && r.kopie.id);
  const nr = (id) => pics.findIndex((r) => r.kopie.id === id) + 1;
  const wahl = e.antwort && e.antwort.option;
  const box = boardEl('div', 'pb-opt-bilder');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Zuordnung der Bilder zu den Optionen');
  const gruppe = (cls, titel, ids, gewaehlt, key) => {
    const g = boardEl('div', `pb-opt-bilder-gruppe ${cls}${gewaehlt ? ' gewaehlt' : ''}`);
    if (key) g.dataset.key = key;
    const nummern = ids.map(nr).filter((n) => n > 0);
    g.append(boardEl('span', 'pb-opt-bilder-name', `${titel}: Bild ${nummern.join(', ')}`));
    for (const id of ids) {
      if (nr(id) < 1) continue;
      const img = boardEl('img', 'pb-opt-bilder-bild');
      img.alt = `Bild ${nr(id)}`;
      img.setAttribute('loading', 'lazy');
      img.src = boardUrl(`/api/board/${encodeURIComponent(task)}/kopie/${encodeURIComponent(id)}`);
      g.append(img);
    }
    return g;
  };
  for (const o of mitBild) box.append(gruppe('opt', `${o.key}) ${o.text}`, o.bilder, wahl === o.key, o.key));
  if (ohne.length) box.append(gruppe('ohne', 'ohne Option', ohne, false, ''));
  return box;
}

/** The finding text of a row shows this much before "mehr" (characters / lines). */
const BOARD_BEFUND_ZEICHEN = 400;
const BOARD_BEFUND_ZEILEN = 6;

/** D: "an lv-04 › Verkehr" for a card of a sub-point. */
function boardArbeitHerkunft(k) {
  if (k.unter?.pfad?.length) return `an ${k.unter.pfad.join(' › ')}`;
  if (k.ueber?.startsWith('sammel:')) return `über Sammelpunkt ${k.ueber.slice(7)}`;
  return '';
}

Object.assign(CodemanApp.prototype, {
  /**
   * One row of "Arbeit jetzt" (D): title, light, who, where it hangs, the one line; "Details" opens the Stand box, the newest
   * finding or test in plain text (`pre-wrap`, cut with "mehr"), the commit line and the card's newest picture. Reading only: no
   * button of Joe's. Everything through textContent.
   */
  _boardArbeitZeile(ctx, k) {
    const li = boardEl('li', 'pb-arbeit-zeile');
    li.dataset.task = k.task;
    const kopf = boardEl('div', 'pb-arbeit-kopf');
    const titel = boardEl('button', 'pb-link pb-arbeit-titel', k.titel);
    titel.type = 'button';
    titel.onclick = () => ctx.app._boardPunktZurKarte?.(k.task);
    kopf.append(titel, boardAmpelEl(k.ampel));
    if (k.owner && ctx.app._boardAgentEl) kopf.append(ctx.app._boardAgentEl(k.owner, { knopf: true }));
    li.append(kopf);
    const herkunft = boardArbeitHerkunft(k);
    if (herkunft) li.append(boardEl('p', 'pb-note pb-arbeit-herkunft', herkunft));
    if (k.zeile || k.ts) {
      const stand = boardEl('p', 'pb-note pb-arbeit-stand');
      if (k.zeile) stand.append(k.zeile);
      if (k.quelle === 'notiz') stand.append(' ', boardEl('span', 'pb-pill pb-stand-notiz', 'aus Notiz'));
      if (k.ts)
        stand.append(k.zeile ? ' · ' : '', `${k.quelle ? 'Stand ' : 'Letzte Änderung '}${boardStandAlter(k.ts)}`);
      li.append(stand);
    }
    if (!(k.standAnzeige || k.befund || k.commit || k.bild)) return li;
    const knopf = boardEl('button', 'pb-link pb-arbeit-auf', 'Details');
    knopf.type = 'button';
    knopf.setAttribute('aria-expanded', 'false');
    const body = boardEl('div', 'pb-arbeit-details');
    body.hidden = true;
    knopf.onclick = () => {
      const auf = body.hidden;
      body.hidden = !auf;
      knopf.setAttribute('aria-expanded', String(auf));
      if (auf && !body.dataset.gebaut) {
        body.dataset.gebaut = '1';
        this._boardArbeitDetails(body, k);
      }
    };
    li.append(knopf, body);
    return li;
  },

  _boardArbeitDetails(body, k) {
    const box = k.standAnzeige ? this._boardStandBlockEl?.({ standAnzeige: k.standAnzeige }) : null;
    body.append(box ?? boardEl('p', 'pb-note pb-arbeit-kein-stand', 'kein Stand'));
    if (k.befund) {
      const sec = boardEl('section', 'pb-arbeit-befund');
      const name =
        BOARD_STAND_STATION[k.befund.station] ?? { befund: 'Befund', fix: 'Fix' }[k.befund.station] ?? k.befund.station;
      // D5': an entry of a session that is not the card's owner says who it came from ("QA: Befund · vor 2 h").
      sec.append(
        boardEl('h4', null, `${k.befund.fremd ? `${k.befund.fremd}: ` : ''}${name} · ${boardStandAlter(k.befund.ts)}`)
      );
      const voll = String(k.befund.text);
      const zeilen = voll.split('\n');
      const kurz = zeilen.length > BOARD_BEFUND_ZEILEN || voll.length > BOARD_BEFUND_ZEICHEN;
      const text = boardEl('p', 'pb-arbeit-befund-text');
      text.textContent = kurz
        ? `${zeilen.slice(0, BOARD_BEFUND_ZEILEN).join('\n').slice(0, BOARD_BEFUND_ZEICHEN)} …`
        : voll;
      sec.append(text);
      if (kurz || k.befund.gekuerzt) {
        const mehr = boardEl('button', 'pb-link', 'mehr');
        mehr.type = 'button';
        mehr.onclick = () => {
          text.textContent = voll;
          mehr.remove();
          if (k.befund.gekuerzt)
            sec.append(boardEl('p', 'pb-note', 'Der Text ist hier gekürzt, die Karte hat ihn ganz.'));
        };
        sec.append(mehr);
      }
      body.append(sec);
    } else
      body.append(boardEl('p', 'pb-note pb-arbeit-kein-befund', 'Noch kein Befund, Fix oder Beleg auf der Karte.'));
    if (k.commit && typeof boardCommitEl === 'function') body.append(boardCommitEl(k.commit));
    const bild = k.bild ? this._boardKartenBildEl?.({ task: k.task, bildNeu: k.bild }) : null;
    if (bild) body.append(bild);
  },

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
    for (const k of a.karten) ul.append(this._boardArbeitZeile(ctx, k));
    sec.append(ul);
    // D (K3): the walk over the sub-points hit its bound.
    if (a.unterAbgeschnitten)
      sec.append(
        boardEl(
          'p',
          'pb-note pb-arbeit-unter-grenze',
          'Unterpunkte nicht vollständig (zu viele): die Liste kann Karten tieferer Punkte auslassen.'
        )
      );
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
