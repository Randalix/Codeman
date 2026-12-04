/**
 * @fileoverview Page builder, G0a (downstream, Randalix fork; seitenbaukasten-plan.md §4.2): the page of a milestone
 * that belongs to an area is put together from building blocks in the order board.json names (`bereiche[].seite`,
 * checked by the server's `seiteOf`, carried in the area list as `seite`), or from the standard page when the area
 * names none. Comments (G0b): a picture carries "Kommentar" and "✎ Änderung wünschen" (the drawing view), a filled
 * feature row "Kommentar" and "Änderung wünschen", an empty feature a button of its own, all through the existing
 * dialog of board-levelkommentar-ui.js. Comments whose picture, field or block is not on the page stay visible in
 * "Mehr" under "Weitere Kommentare".
 *
 * `BOARD_BAUSTEINE[name] = { titel, bau(ctx, cfg) }`: `bau` returns the section element (`ctx.sec(cfg, titel)` makes it
 * with the unique id of the section, `pbPs-<id>`, and its heading) or null: then there is no section, no heading and
 * no entry in the jump bar. A block knows nothing of the page type. `ctx = { app, n, hit, d, laedt, fehler, bereich,
 * offen, sec, seite }`; `d` is the milestone profile already loaded for the page (`b.steckbrief.data`), else null.
 * The old sections (jetzt, unterpunkte, karten, fragen, bezuege, verlauf, chat, rechte) are only hooked in: they call
 * the unchanged `_boardPunkt_<id>(sec, n)` of board-punkt-ui.js. A section's number for the jump bar comes from that
 * call (kept in `sec.dataset.zahl`).
 *
 * The point page's weiche (`_boardPunktRender`) sends a milestone with an area here, after the checks for the level
 * pages (`lv-NN`, collection points), which stay as they are until G1. Everything else keeps today's page.
 * Everything from the server goes in through textContent (boardEl) and createElement, never as markup.
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardAge), board-media-ui.js (boardUrl, _boardOpenLightbox),
 *   board-punkt-ui.js (the sections, PUNKT_SEITE_RECHTE), board-punkt-verlauf-ui.js (_boardPunktVeraltetFelder),
 *   board-steckbrief-ui.js (_boardSteckbriefLoad, _boardSteckbriefVerlauf)
 * @loadorder after board-punkt-ui.js and board-punkt-verlauf-ui.js
 */

/** What `mehr` holds on the standard page; `steckbrief` is the old profile renderer, so nothing it shows is lost. */
const BOARD_SEITE_MEHR_STANDARD = ['steckbrief', 'karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'];
/** The standard page (an area without a valid `seite`). Mirrors STANDARD_SEITE of src/board/board-seite.ts. */
const BOARD_SEITE_STANDARD = [
  { id: 'kopf', baustein: 'kopf' },
  { id: 'arbeit', baustein: 'arbeit' },
  { id: 'jetzt', baustein: 'jetzt' },
  { id: 'bilder', baustein: 'bilder' },
  { id: 'merkmale', baustein: 'merkmale' },
  { id: 'kinder', baustein: 'kinder' },
  { id: 'unterpunkte', baustein: 'unterpunkte' },
  { id: 'mehr', baustein: 'mehr', inhalt: BOARD_SEITE_MEHR_STANDARD },
];

/**
 * The level page (template `level` of src/board/board-seite.ts `SEITE_VORLAGEN`, resolved): one column, the map, the
 * pictures by metre, the concept, the key data, the old sections folded into "Mehr". A test holds it to the server's.
 */
const BOARD_SEITE_LEVEL = [
  { id: 'kopf', baustein: 'kopf', leiste: false },
  { id: 'arbeit', baustein: 'arbeit' },
  { id: 'karte', baustein: 'karte' },
  { id: 'bilder', baustein: 'bilder', sortiert: 'm' },
  { id: 'konzept', baustein: 'konzept' },
  { id: 'eckdaten', baustein: 'eckdaten' },
  { id: 'mehr', baustein: 'mehr', inhalt: ['karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'] },
];
/**
 * The chapter page (template `kapitel` of src/board/board-seite.ts `SEITE_VORLAGEN`, resolved, C-2): the notes (concept, story), the
 * instruction field, the work, the levels below, the pictures. A test holds it to the server's.
 */
const BOARD_SEITE_KAPITEL = [
  { id: 'kopf', baustein: 'kopf' },
  { id: 'merkmale', baustein: 'merkmale' },
  { id: 'anweisung', baustein: 'anweisung' },
  { id: 'arbeit', baustein: 'arbeit' },
  { id: 'kinder', baustein: 'kinder' },
  { id: 'bilder', baustein: 'bilder' },
  { id: 'mehr', baustein: 'mehr', inhalt: ['karten', 'fragen', 'bezuege', 'verlauf', 'chat', 'rechte'] },
];
const BOARD_SEITE_KAPITEL_RE = /^kap-\d{1,2}$/;
const BOARD_SEITE_LEVEL_RE = /^lv-\d{2}$/;

/** Whether a page carries the look stage (G2a): a `kopf` with `stand: "look"`. The twin of `seiteHatLook` in board-seite.ts. */
function boardSeiteHatLook(seite) {
  return Array.isArray(seite) && seite.some((a) => a?.baustein === 'kopf' && a.stand === 'look');
}

/**
 * Whether a point of kind `art` (`punktArt` of the tree node: `meilenstein`, `unterpunkt`, …) has a look stage on this page: the twin of
 * `seiteLookFuer` in board-seite.ts. The page carries one, and with `kopf.look: 'nur-unterpunkte'` only a sub-point does.
 * Where the kind is NOT known (`art` absent: a node that carries none) the browser does not guess: the server decides, and its decision
 * is the profile answer itself, which carries `look` only for a point that has a stage (`lookDienst.fuer`, from the kind in the point store).
 * A page opens only through a tree node (`_boardPunktOeffnen`) and every point node carries `punktArt` (board-baum.ts), so this is the
 * safety net, not the usual path.
 */
function boardSeiteLookFuer(seite, art) {
  if (!boardSeiteHatLook(seite)) return false;
  const nurUnter = seite.some((a) => a?.baustein === 'kopf' && a.stand === 'look' && a.look === 'nur-unterpunkte');
  if (!nurUnter) return true;
  return art === undefined || art === null ? true : art === 'unterpunkt';
}

/** The level number of a point (`L07` for `lv-07`) when it is a level milestone, else null (no level files needed). */
function boardSeiteLevelNr(n) {
  if (!n || n.art !== 'meilenstein' || n.haupt === false || !n.id?.startsWith('punkt:')) return null;
  const m = /^lv-(\d{2})$/.exec(n.id.slice(6));
  return m ? `L${m[1]}` : null;
}
const BOARD_SEITE_SAMMEL_RE = /^lv-\d{1,2}-\d{1,2}$/;

/**
 * THE rule which page a point gets, the twin of `seiteFuer` in src/board/board-seite.ts (a test holds them together): a
 * collection point always the standard page; else the area's valid list; else, as a TRANSITION (remove only after talking
 * to the owner), a level point `lv-NN` the level page; else the standard page.
 */
function boardSeiteFuer(key, seite) {
  if (BOARD_SEITE_SAMMEL_RE.test(key)) return boardMitArbeit(BOARD_SEITE_STANDARD);
  // C-2 (C3a): a chapter `kap-N` always has the chapter page (like a collection point: before the area's own page).
  if (BOARD_SEITE_KAPITEL_RE.test(key)) return boardMitArbeit(BOARD_SEITE_KAPITEL);
  if (Array.isArray(seite) && seite.length) return boardMitArbeit(seite);
  if (BOARD_SEITE_LEVEL_RE.test(key)) return boardMitArbeit(BOARD_SEITE_LEVEL); // TRANSITION (G1)
  return boardMitArbeit(BOARD_SEITE_STANDARD);
}

/** D (K2): the twin of `mitArbeit` (board-seite.ts): a page without "Arbeit jetzt" gets it directly under `kopf`, else at the top. */
function boardMitArbeit(seite) {
  if (seite.some((a) => a?.baustein === 'arbeit')) return seite;
  const ids = new Set(seite.map((a) => a?.id));
  let id = 'arbeit';
  for (let i = 2; ids.has(id); i++) id = `arbeit-${i}`;
  const nach = seite.findIndex((a) => a?.baustein === 'kopf') + 1;
  return [...seite.slice(0, nach), { id, baustein: 'arbeit' }, ...seite.slice(nach)];
}

/** An old section as a block: the existing `_boardPunkt_<name>(sec, n)` fills the section, its return value is the number. */
function boardSeiteAlt(name, titel, opt) {
  return {
    titel,
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, titel);
      const o = opt?.(ctx);
      const zahl = ctx.app[`_boardPunkt_${name}`]?.(sec, ctx.n, o) ?? null;
      // A block that asked for it drops the whole section when there is nothing to show.
      if (o?.leerWeg && !zahl) return null;
      if (zahl != null && zahl !== 0) {
        sec.querySelector(':scope > h2')?.append(boardEl('span', 'pb-ps-n', ` ${zahl}`));
        sec.dataset.zahl = String(zahl);
      }
      return sec;
    },
  };
}

/** The pictures of the milestone's newest picture entry that carry a picture, in their order. */
function boardSeiteBilder(d) {
  const kopien = new Map(
    (d?.bilder?.refs || []).filter((r) => r.art === 'datei' && r.kopie?.id).map((r) => [r.kopie.id, r.kopie.mime || ''])
  );
  return (d?.bilder?.teile || [])
    .filter((t) => t.bild)
    .map((t) => ({
      id: t.bild,
      name: t.name,
      text: t.text || '',
      bildart: t.bildart === 'spiel' || t.bildart === 'schema' ? t.bildart : '',
      kind: kopien.get(t.bild)?.startsWith('video/') ? 'video' : 'bild',
    }));
}

/** How many decoded or loading pictures the page keeps for the next drawing. */
const BOARD_SEITE_BILD_MAX = 40;
/** The first pictures of a block load at once; the rest wait until they are near (lazy). */
const BOARD_SEITE_BILD_EAGER = 2;

/**
 * A picture of the `bilder` block: a surface of a fixed shape (16:9, a background and "lädt …", never an empty field)
 * with the <img> in it. The <img> is KEPT across redraws of the page (`app._boardSeiteBilder`, by block and URL): a redraw
 * builds the page again, and a new <img> every time would drop a picture that is half loaded and start it over
 * (measured on the live board: five redraws in the first 12 s). `error` is handled once per picture (a flag), shows
 * "Bild nicht ladbar: name" and never reloads; leaving the page forgets the pictures, so opening it again retries.
 */
function boardSeiteBildFlaeche(app, blockId, x, src, i, auf) {
  const cache = (app._boardSeiteBilder ??= new Map());
  // Per block: a picture shown in two blocks needs two elements.
  const schluessel = `${blockId}|${src}`;
  const flaeche = boardEl('div', 'pb-seite-flaeche');
  let img = cache.get(schluessel);
  if (!img) {
    img = boardEl('img', 'pb-seite-medium');
    img.alt = x.name;
    img.decoding = 'async';
    img.setAttribute('loading', i < BOARD_SEITE_BILD_EAGER ? 'eager' : 'lazy');
    img.addEventListener('load', () => {
      img.__flaeche?.classList.remove('fehler');
      img.__flaeche?.classList.add('geladen');
    });
    img.addEventListener('error', () => {
      if (img.__fehler) return;
      img.__fehler = true;
      boardSeiteBildFehler(img.__flaeche, x.name);
    });
    img.src = src;
    cache.set(schluessel, img);
    // Oldest first out when the page holds many pictures.
    while (cache.size > BOARD_SEITE_BILD_MAX) cache.delete(cache.keys().next().value);
  }
  img.__flaeche = flaeche;
  img.tabIndex = 0;
  img.setAttribute('role', 'button');
  img.title = 'Groß ansehen';
  img.onclick = auf;
  img.onkeydown = (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    ev.preventDefault();
    auf();
  };
  flaeche.append(boardEl('span', 'pb-seite-lade', 'lädt …'), img);
  if (img.__fehler) boardSeiteBildFehler(flaeche, x.name);
  else if (img.complete && img.naturalWidth > 0) flaeche.classList.add('geladen');
  return flaeche;
}

function boardSeiteBildFehler(flaeche, name) {
  if (!flaeche) return;
  flaeche.classList.remove('geladen');
  flaeche.classList.add('fehler');
  flaeche.querySelector('.pb-seite-lade')?.remove();
  if (!flaeche.querySelector('.pb-seite-fehler'))
    flaeche.append(boardEl('span', 'pb-seite-fehler', `Bild nicht ladbar: ${name}`));
}

const BOARD_BAUSTEINE = {
  // The head is always drawn at the top of the page by _boardPunktRender; in the list it is only a place holder.
  kopf: { titel: '', bau: () => null },
  jetzt: boardSeiteAlt('jetzt', 'Jetzt wichtig'),
  unterpunkte: boardSeiteAlt('unterpunkte', 'Unterpunkte', (ctx) => ({
    // With a `kinder` section on the page the milestones stand there, so here only the others (G0a-3).
    nur: ctx.seite.some((a) => a.baustein === 'kinder') ? 'ohne-meilensteine' : undefined,
    leerWeg: true,
  })),
  karten: boardSeiteAlt('karten', 'Karten'),
  fragen: boardSeiteAlt('fragen', 'Fragen und Entscheidungen'),
  bezuege: boardSeiteAlt('bezuege', 'Bezüge und Wege'),
  verlauf: boardSeiteAlt('verlauf', 'Verlauf'),
  chat: boardSeiteAlt('chat', 'Chat'),
  rechte: boardSeiteAlt('rechte', 'Wer darf was'),
  steckbrief: boardSeiteAlt('steckbrief', 'Steckbrief (alles)'),

  kinder: {
    titel: 'Meilensteine darunter',
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, this.titel);
      const zahl = ctx.app._boardPunkt_unterpunkte(sec, ctx.n, { nur: 'meilensteine', stand: true, leerWeg: true });
      if (!zahl) return null;
      sec.querySelector(':scope > h2')?.append(boardEl('span', 'pb-ps-n', ` ${zahl}`));
      sec.dataset.zahl = String(zahl);
      return sec;
    },
  },

  bilder: {
    titel: 'Bilder',
    bau(ctx, cfg) {
      // On the level page (`sortiert: 'm'` and a level context): the pictures along the route, numbered for the map.
      if (cfg.sortiert === 'm' && ctx.level) return ctx.app._boardSeiteLevelBilder(ctx);
      if (!ctx.d) {
        if (ctx.fehler) return null;
        const sec = ctx.sec(cfg, this.titel);
        sec.append(boardEl('p', 'pb-note', 'Lädt …'));
        return sec;
      }
      const bilder = boardSeiteBilder(ctx.d);
      if (!bilder.length) return null;
      const d = ctx.d;
      const src = (id) =>
        boardUrl(
          `/api/board/projekt/${encodeURIComponent(d.projekt)}/meilenstein/${encodeURIComponent(d.key)}/kopie/${encodeURIComponent(id)}`
        );
      const sec = ctx.sec(cfg, this.titel);
      // What the dialog and the drawing view take: the copy, its name (the place in words), the source.
      const item = bilder.map((x) => ({ id: x.id, name: x.name, ortName: x.name, src: src(x.id) }));
      const liste = bilder.map((x, i) => ({
        kind: x.kind,
        src: item[i].src,
        name: x.name,
        title: '',
        ...(x.text ? { hinweis: x.text } : {}),
        // The big view carries the same two actions as the card.
        ...(ctx.app._boardKmBildDialog
          ? {
              aktionen: [
                { text: 'Kommentar', onClick: () => ctx.app._boardKmBildDialog(sec, item[i]) },
                ...(ctx.app._boardZeichnen
                  ? [{ text: '✎ Änderung wünschen', onClick: () => ctx.app._boardZeichnen(item[i]) }]
                  : []),
              ],
            }
          : {}),
      }));
      sec.dataset.zahl = String(bilder.length);
      sec.querySelector(':scope > h2')?.append(boardEl('span', 'pb-ps-n', ` ${bilder.length}`));
      const grid = boardEl('div', `pb-seite-bilder ${cfg.anordnung === 'tafel' ? 'tafel' : 'raster'}`);
      bilder.forEach((x, i) => {
        const fig = boardEl('figure', 'pb-seite-bild');
        fig.dataset.bild = x.id;
        let med;
        if (x.kind === 'video') {
          med = boardEl('video', 'pb-seite-medium');
          med.controls = true;
          med.preload = 'metadata';
          med.playsInline = true;
          med.src = liste[i].src;
        } else
          med = boardSeiteBildFlaeche(ctx.app, cfg.id, x, liste[i].src, i, () =>
            ctx.app._boardOpenLightbox?.(liste, i)
          );
        const cap = boardEl('figcaption', 'pb-seite-unter');
        const kopf = boardEl('div', 'pb-seite-bildkopf');
        kopf.append(boardEl('b', null, x.name));
        if (x.bildart)
          kopf.append(boardEl('span', `pb-pill pb-lv-art ${x.bildart}`, x.bildart === 'spiel' ? 'Spiel' : 'Schema'));
        // The look stage (G2a): the candidate's and the approved picture carry a mark (board-look-ui.js).
        const marke = ctx.app._boardLookBildMarke?.(x.id, ctx.seite, ctx.n?.punktArt);
        if (marke) kopf.append(marke);
        cap.append(kopf);
        if (x.text) cap.append(boardEl('p', 'pb-seite-satz', x.text));
        // Comment and change request (G0b): the level page's dialog and drawing view, the picture's name as its place.
        const akt = boardEl('div', 'pb-seite-akt');
        ctx.app._boardSeiteBildKnoepfe(akt, fig, item[i]);
        if (akt.children.length) {
          cap.append(akt);
          const wunsch = ctx.app._boardKmWunschZeile?.((k) => k.anker?.teil === 'bild' && k.anker.bild === x.id);
          if (wunsch) cap.append(wunsch);
        }
        ctx.gezeigt.bilder.add(x.id);
        fig.append(med, cap);
        grid.append(fig);
      });
      sec.append(grid);
      return sec;
    },
  },

  // G2b: the family of a type (its parent type's common rules and its siblings as tiles), built by board-familie-ui.js.
  familie: {
    titel: 'Familie',
    bau(ctx, cfg) {
      return ctx.app._boardFamilieBau?.(ctx, cfg) ?? null;
    },
  },

  // G2c: the cross-section drawn from the road profile, and where the type is in the game (board-querschnitt-ui.js).
  zeichnung: {
    titel: 'Querschnitt',
    bau(ctx, cfg) {
      return ctx.app._boardZeichnungBau?.(ctx, cfg) ?? null;
    },
  },
  // F2 (Paket C-1): the cards at the point with their working light and progress line (board-stand-ui.js).
  arbeit: {
    titel: 'Arbeit jetzt',
    bau(ctx, cfg) {
      return ctx.app._boardArbeitBau?.(ctx, cfg) ?? null;
    },
  },
  // C-2 (C3c): the chapter's instruction field and the instructions so far (comments with the anchor `punkt`).
  anweisung: {
    titel: 'Anweisung an das Kapitel',
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, this.titel);
      ctx.gezeigt.punkt = true;
      if (!ctx.d) {
        sec.append(boardEl('p', 'pb-note', ctx.fehler ? 'Die Anweisungen konnten nicht geladen werden.' : 'Lädt …'));
        return sec;
      }
      const app = ctx.app;
      const task = `punkt-${ctx.d.key}`;
      const form = boardEl('div', 'pb-anw-form');
      const ta = boardEl('textarea', 'pb-anw-text');
      ta.rows = 4;
      ta.placeholder = 'Was soll dieses Kapitel tun oder anders machen? Die Leitung bekommt es.';
      ta.setAttribute('aria-label', 'Anweisung an das Kapitel');
      // The draft: kept in the memory and in `localStorage` (the helpers of Kleinpaket A); no silent `maxLength`, a counter with the server's limit.
      ta.value = app._boardEntwurfText?.(task, 'anweisung') ?? '';
      const senden = boardEl('button', 'pb-btn primary pb-anw-senden', 'Anweisung abschicken');
      senden.type = 'button';
      const fehler = boardEl('p', 'pb-note pb-anw-fehler');
      fehler.hidden = true;
      let zuLang = false;
      const pruefe = () => {
        senden.disabled = zuLang || !ta.value.trim();
      };
      const zaehler =
        typeof boardZaehlerEl === 'function' ? boardZaehlerEl(ta, 500, (zu) => ((zuLang = zu), pruefe())) : null;
      ta.addEventListener('input', () => {
        app._boardEntwurfSetzen?.(task, 'anweisung', ta.value);
        pruefe();
      });
      pruefe();
      senden.onclick = async () => {
        const basis = app._boardKmBasis?.();
        if (!basis || !ta.value.trim() || zuLang) return;
        senden.disabled = true;
        const r = await boardPost(boardUrl(`${basis}/kommentar`), {
          text: ta.value.trim(),
          typ: 'kommentar',
          anker: { teil: 'punkt' },
        });
        if (!r.ok) {
          fehler.textContent = `Nicht gespeichert: ${r.error}`;
          fehler.hidden = false;
          pruefe();
          return;
        }
        fehler.hidden = true;
        app._boardEntwurfWeg?.(task, 'anweisung');
        ta.value = '';
        zaehler?.aktualisiere?.();
        pruefe();
        app._boardKmUndoToast?.(r.data.id);
        app._boardSteckbriefLoad?.();
      };
      form.append(ta);
      if (zaehler) form.append(zaehler);
      form.append(senden, fehler);
      sec.append(form);
      // The instructions so far (with the answers), newest last; the taken-back ones are gone.
      const bisher = (app._boardKmListe?.() || []).filter(
        (k) => k.status !== 'zurueckgezogen' && k.anker?.teil === 'punkt'
      );
      const liste = boardEl('div', 'pb-anw-liste');
      for (const k of bisher) liste.append(app._boardKmEintrag(k, null));
      if (!bisher.length) liste.append(boardEl('p', 'pb-note pb-anw-leer', 'Noch keine Anweisung.'));
      else sec.dataset.zahl = String(bisher.length);
      sec.append(liste);
      return sec;
    },
  },

  imspiel: {
    titel: 'Wo im Spiel',
    bau(ctx, cfg) {
      return ctx.app._boardImSpielBau?.(ctx, cfg) ?? null;
    },
  },

  merkmale: {
    titel: 'Merkmale',
    /**
     * The ONE line for fields nobody described yet: "Noch nicht beschrieben: Fahrbahn, Material". Each name is a button
     * that opens the comment dialog for that field (G0b); a field with comments carries its counter beside the name.
     */
    leerZeile(ctx, leer) {
      const p = boardEl('p', 'pb-note pb-seite-leer pb-seite-zeile');
      p.append('Noch nicht beschrieben: ');
      leer.forEach((f, i) => {
        if (i) p.append(', ');
        if (!ctx.app._boardKmDialog) {
          p.append(f.label);
          return;
        }
        const b = boardEl('button', 'pb-link pb-seite-leer-feld', f.label);
        b.type = 'button';
        b.title = `Kommentar zu „${f.label}“`;
        b.onclick = () => {
          p.scrollIntoView?.({ block: 'center' });
          ctx.app._boardKmDialog({
            host: p,
            anker: { teil: 'merkmal', ref: f.key },
            ort: `Neuer Kommentar zu Merkmal „${f.label}“`,
          });
        };
        p.append(b);
        const n = (ctx.app._boardKmListe?.() || []).filter(
          (k) => k.status !== 'zurueckgezogen' && k.anker?.teil === 'merkmal' && k.anker.ref === f.key
        );
        if (n.length) {
          const z = boardEl(
            'button',
            'pb-link pb-km-zahl',
            ` ${n.some((x) => x.typ === 'aenderung') ? '✎' : '💬'}${n.length}`
          );
          z.type = 'button';
          z.title = `${n.length} ${n.length === 1 ? 'Kommentar' : 'Kommentare'} zu diesem Merkmal`;
          z.onclick = () => ctx.app._boardKmKarte(p, n, {});
          p.append(z);
        }
      });
      return p;
    },
    bau(ctx, cfg) {
      const sec = ctx.sec(cfg, this.titel);
      const d = ctx.d;
      if (!d) {
        sec.append(boardEl('p', 'pb-note', ctx.fehler ? 'Die Merkmale konnten nicht geladen werden.' : 'Lädt …'));
        return sec;
      }
      // The area's fields in its order, or the subset the block names, in the block's order.
      const alle = d.felder || [];
      const felder = cfg.felder ? cfg.felder.map((k) => alle.find((f) => f.key === k)).filter(Boolean) : alle;
      // D2: a field whose value is empty is "not described yet", never an empty row.
      const hatWert = (f) => !!f.aktuell && String(f.aktuell.wert ?? '').trim() !== '';
      const gefuellt = felder.filter(hatWert);
      const leer = felder.filter((f) => !hatWert(f));
      if (gefuellt.length) {
        const dl = boardEl('dl', 'pb-sb-felder pb-seite-felder');
        for (const f of gefuellt) {
          const dt = boardEl('dt', null, f.label);
          const dd = boardEl('dd');
          dd.dataset.feld = f.key;
          // Running text (a chapter's concept and story): the line breaks stay (`pre-wrap`, text nodes only).
          if (f.mehrzeilig) dd.classList.add('pb-mehrzeilig');
          dd.append(
            ctx.app._boardFeldWert ? ctx.app._boardFeldWert(f, d) : boardEl('span', 'pb-sb-wert', f.aktuell.wert)
          );
          dd.append(boardEl('small', 'pb-sb-her', `${f.aktuell.autor}, vor ${boardAge(f.aktuell.ts)}`));
          // Taken from a wiki extract: the source stands small under the field ("aus Wiki <seite>#<abschnitt>").
          if (f.aktuell.quelle) dd.append(boardEl('small', 'pb-sb-quelle', f.aktuell.quelle));
          const aelter = f.verlauf.slice(1);
          if (aelter.length && ctx.app._boardSteckbriefVerlauf)
            dd.append(ctx.app._boardSteckbriefVerlauf(aelter, f.key));
          // Comment and change request on this row (G0b), and Joe's newest open wish under it.
          dd.classList.add('pb-seite-zeile');
          if (ctx.app._boardKmMerkmalKnoepfe) {
            const akt = boardEl('div', 'pb-seite-akt');
            ctx.app._boardKmMerkmalKnoepfe(akt, dd, f.key, f.label);
            dd.append(akt);
            const wunsch = ctx.app._boardKmWunschZeile?.((k) => k.anker?.teil === 'merkmal' && k.anker.ref === f.key);
            if (wunsch) dd.append(wunsch);
          }
          dl.append(dt, dd);
        }
        // The "veraltet?" marks stay (board-punkt-verlauf-ui.js looks for the `dd[data-feld]` inside).
        ctx.app._boardPunktVeraltetFelder?.(dl);
        sec.append(dl);
      }
      // Fields nobody has described yet: ONE line, never one row each.
      if (leer.length) {
        const zeile = this.leerZeile(ctx, leer);
        // D2: a point with work ("Arbeit jetzt" above has cards) folds the empty ones into one line that opens.
        if (d.arbeit?.karten?.length) {
          zeile.hidden = true;
          const zu = boardEl('p', 'pb-note pb-merkmale-zu');
          const knopf = boardEl(
            'button',
            'pb-link',
            `${leer.length} ${leer.length === 1 ? 'Merkmal' : 'Merkmale'} noch nicht beschrieben`
          );
          knopf.type = 'button';
          knopf.setAttribute('aria-expanded', 'false');
          knopf.onclick = () => {
            zeile.hidden = !zeile.hidden;
            knopf.setAttribute('aria-expanded', String(!zeile.hidden));
          };
          zu.append(knopf);
          sec.append(zu, zeile);
        } else sec.append(zeile);
      }
      for (const f of felder) ctx.gezeigt.felder.add(f.key);
      if (!felder.length) return null;
      return sec;
    },
  },

  mehr: {
    titel: 'Mehr',
    bau(ctx, cfg) {
      const inhalt = (cfg.inhalt || []).filter((x) => BOARD_BAUSTEINE[x]);
      // The one-column layout (the level page): "Mehr" as the point page always built it.
      if (ctx.einspaltig && ctx.level && ctx.app._boardLevelMehrEl)
        return ctx.app._boardLevelMehrEl(ctx.n, null, inhalt);
      if (!inhalt.length && !ctx.weitere.length) return null;
      const det = boardEl('details', 'pb-ps-sec pb-seite-mehr');
      det.id = `pbPs-${cfg.id}`;
      det.dataset.ps = cfg.id;
      det.append(boardEl('summary', null, cfg.titel || this.titel));
      for (const name of inhalt) {
        // Each part is the old section under its own heading; it never stands in the jump bar.
        const sub = BOARD_BAUSTEINE[name].bau(ctx, { id: name, baustein: name });
        if (!sub) continue;
        sub.classList.replace('pb-ps-sec', 'pb-ps-sub');
        det.append(sub);
      }
      if (ctx.weitere.length) det.append(ctx.app._boardSeiteWeitere(ctx.weitere));
      return det;
    },
  },
};

Object.assign(CodemanApp.prototype, {
  /** The key of the area a milestone belongs to (a tree ancestor of art `bereich`), or null. */
  _boardSeiteBereichKey(n, hit) {
    if (!n || n.art !== 'meilenstein' || n.haupt === false || !n.id?.startsWith('punkt:')) return null;
    const s = this._board?.baum;
    let b = hit?.parent;
    while (b && b.art !== 'bereich') b = s?.idx?.byKey.get(b.key)?.parent ?? null;
    return b?.id?.startsWith('bereich:') ? b.id.slice(8) : null;
  },

  /** The sections of a point's page: `boardSeiteFuer` (the area's valid `seite`, the level transition, the standard page). */
  _boardSeiteListe(key, bereichKey) {
    const b = (this._board?.karte?.bereiche || []).find((x) => x.key === bereichKey);
    return boardSeiteFuer(key, b?.seite ?? null);
  },

  /** The same buttons at every picture of every page: "Kommentar" (the dialog) and "✎ Änderung wünschen" (the drawing view). */
  _boardSeiteBildKnoepfe(akt, fig, item) {
    this._boardKmBildKnoepfe?.(akt, fig, item);
    this._boardZeBildKnoepfe?.(akt, fig, item);
  },

  /**
   * The profile data of this milestone for the page. Without it (a direct call of `#/p/<key>`, a closed profile) it is
   * loaded ONCE and the page draws again when it is there; a failed load is not tried again by a redraw.
   */
  _boardSeiteDaten(n) {
    const b = this._board;
    const key = n.id.slice(6);
    if (!b.steckbrief || b.steckbrief.key !== key) {
      this._boardSteckbriefStop?.(b.steckbrief);
      b.steckbrief = { key, data: null, error: null };
      this._boardSteckbriefLoad?.();
    }
    const s = b.steckbrief;
    // A page that was closed ended its request (and its watchdog) and left the profile without data: opened again,
    // it asks again. A running load (`laedt`) or a failed one (`error`, with its button) is never started again by a redraw.
    if (!s.data && !s.laedt && !s.error) this._boardSteckbriefLoad?.();
    return { d: s.data ?? null, fehler: !!s.error };
  },

  /**
   * The comments no block of this page shows (B2): a picture that is not on the page, a field it does not list, a kind
   * (`karte`, `konzept`) a block page does not have. Taken-back ones are gone, done ones stay (grey).
   */
  _boardSeiteWaisen(ctx) {
    if (!ctx.d) return [];
    return (this._boardKmListe?.() || []).filter((k) => {
      if (k.status === 'zurueckgezogen') return false;
      const a = k.anker || {};
      if (a.teil === 'bild') return !ctx.gezeigt.bilder.has(a.bild);
      if (a.teil === 'merkmal') return !ctx.gezeigt.felder.has(a.ref);
      if (a.teil === 'querschnitt') return !ctx.gezeigt.querschnitt;
      // A comment on the whole point stands in the block `anweisung`; a page without one shows it under "Weitere Kommentare".
      if (a.teil === 'punkt') return !ctx.gezeigt.punkt;
      return true;
    });
  },

  /** "Weitere Kommentare" with the place of each comment in words. */
  _boardSeiteWeitere(liste) {
    const sub = boardEl('section', 'pb-ps-sub pb-seite-weitere');
    sub.dataset.ps = 'weitere-kommentare';
    sub.append(boardEl('h2', null, `Weitere Kommentare (${liste.length})`));
    for (const k of liste) sub.append(this._boardKmEintrag(k, null));
    return sub;
  },

  /**
   * The page's body for milestone `n` with an area: `{ leib, main, nav }` (nav: the jump bar, chips on a phone), or
   * null when `n` is not such a milestone (today's page then). `abschnitt`: the section the address names.
   */
  _boardSeiteBau(n, hit, abschnitt) {
    const bereichKey = this._boardSeiteBereichKey(n, hit);
    const key = n?.id?.startsWith('punkt:') ? n.id.slice(6) : '';
    // A level point shows its page without an area too (today's rule, a transition); anything else needs an area.
    if (!bereichKey && !boardSeiteLevelNr(n)) return null;
    const seite = this._boardSeiteListe(key, bereichKey);
    const einspaltig = seite.some((a) => a.baustein === 'kopf' && a.leiste === false);
    // The pictures are kept over redraws of ONE page; another page (or opening it again) starts afresh.
    if (this._boardSeiteBilderFuer !== n.id) {
      this._boardSeiteBilder?.clear();
      this._boardSeiteBilderFuer = n.id;
    }
    const { d, fehler } = this._boardSeiteDaten(n);
    const bereich = (this._board?.karte?.bereiche || []).find((x) => x.key === bereichKey) ?? null;
    const ctx = {
      app: this,
      n,
      hit,
      d,
      fehler,
      bereich,
      seite,
      einspaltig,
      main: null,
      level: null,
      // What the blocks showed (pictures, fields), and the comments none of them shows.
      gezeigt: { bilder: new Set(), felder: new Set(), querschnitt: false, punkt: false },
      weitere: [],
      sec: (cfg, titel) => {
        const sec = boardEl('section', 'pb-ps-sec');
        sec.id = `pbPs-${cfg.id}`;
        sec.dataset.ps = cfg.id;
        sec.append(boardEl('h2', null, cfg.titel || titel));
        return sec;
      },
    };
    // The level page keeps its own shape (a one-column `pb-lv`), every other page the builder's.
    const lvNr = boardSeiteLevelNr(n);
    const hatLevelBausteine = seite.some(
      (a) => a.baustein === 'karte' || a.baustein === 'konzept' || a.baustein === 'eckdaten' || a.sortiert === 'm'
    );
    const main = boardEl('div', lvNr && hatLevelBausteine ? 'pb-ps-main pb-lv' : 'pb-ps-main pb-seite');
    if (lvNr && hatLevelBausteine) main.dataset.lv = lvNr;
    else main.dataset.bereich = bereichKey ?? '';
    ctx.main = main;
    if (lvNr && hatLevelBausteine && this._boardSeiteLevelKontext) ctx.level = this._boardSeiteLevelKontext(ctx);
    // The profile did not come (no answer twice, or an error): the line with "Neu laden", never "Lädt …" for good.
    if (fehler && this._boardSteckbriefFehlerEl) main.append(this._boardSteckbriefFehlerEl());
    const nav = boardEl('nav', 'pb-ps-nav');
    nav.setAttribute('aria-label', 'Abschnitte');
    // Every block builds its section; `mehr` last, because it also holds the comments no block shows (B2).
    const baue = (cfg) => {
      const art = BOARD_BAUSTEINE[cfg.baustein];
      if (!art) return null;
      try {
        return art.bau(ctx, cfg);
      } catch {
        // One broken block never takes the page down.
        return null;
      }
    };
    // The map first: the blocks that hang on it (pictures, concept) find its element, whatever the order of the list.
    const karteZuerst = new Map();
    for (const cfg of seite) if (cfg.baustein === 'karte') karteZuerst.set(cfg, baue(cfg));
    const fertig = seite.map((cfg) => ({
      cfg,
      sec: cfg.baustein === 'mehr' ? null : karteZuerst.has(cfg) ? karteZuerst.get(cfg) : baue(cfg),
    }));
    // The level page shows every comment in its own parts; elsewhere what no block shows goes to "Weitere Kommentare".
    ctx.weitere = ctx.level?.karte ? [] : this._boardSeiteWaisen(ctx);
    for (const e of fertig) if (e.cfg.baustein === 'mehr') e.sec = baue(e.cfg);
    // No `mehr` on the page: the comments no block shows still must not vanish.
    if (ctx.weitere.length && !fertig.some((e) => e.sec && e.cfg.baustein === 'mehr')) {
      const det = boardEl('details', 'pb-ps-sec pb-seite-mehr');
      det.id = 'pbPs-weitere';
      det.dataset.ps = 'weitere';
      det.append(boardEl('summary', null, 'Weitere Kommentare'), this._boardSeiteWeitere(ctx.weitere));
      fertig.push({ cfg: { id: 'weitere', baustein: 'mehr' }, sec: det, ohneChip: true });
    }
    for (const { cfg, sec, ohneChip } of fertig) {
      if (!sec) continue;
      main.append(sec);
      if (ohneChip || einspaltig) continue;
      const titel = cfg.titel || BOARD_BAUSTEINE[cfg.baustein].titel;
      // The section's own id (a level block keeps the ids of the old level page, `lv-karte`).
      const ps = sec.dataset.ps || cfg.id;
      const a = boardEl('button', 'pb-ps-sprung', titel);
      a.type = 'button';
      a.dataset.ps = ps;
      if (sec.dataset.zahl) a.append(boardEl('span', 'pb-ps-n', sec.dataset.zahl));
      if (abschnitt === ps) a.classList.add('aktiv');
      a.onclick = () => this._boardPunktSpringe(ps);
      nav.append(a);
    }
    // One column (`kopf { leiste: false }`): no jump bar and no chips, the sections only.
    if (einspaltig) return { leib: main, main, nav: null };
    const leib = boardEl('div', 'pb-ps-leib');
    leib.append(nav, main);
    return { leib, main, nav };
  },
});
