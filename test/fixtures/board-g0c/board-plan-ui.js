/**
 * @fileoverview Problem board, plan phase and V1 extras (downstream, Randalix fork; see board-ui.js).
 *
 * - Drafts: Joe writes a draft (title, text, department, attachments, links to other cards),
 *   assigns it (coordinator by default, or a live session), the recipient accepts it with
 *   `codeman agent board annehmen` and creates the Taskwarrior task with its own wrapper.
 *   An assignment is an ordinary order, never Joe's word for merge, deploy or deletion.
 * - Ctrl+K quick search; j/k move through the list, a = approve (with the confirm tap),
 *   n = send back (focuses the reason).
 * - Before/after: two belege side by side.
 *
 * Same rules as board-ui.js: server text only through textContent, writes only with the
 * `X-Codeman-Board-Ui: 1` marker (an origin claim, not proof).
 *
 * @mixin Extends CodemanApp.prototype via Object.assign
 * @dependency board-ui.js (boardEl, boardTime, BOARD_ST_LABEL, this._board)
 * @loadorder after board-ui.js
 */

const BOARD_ABTEILUNGEN = ['welt', 'fahrzeuge', 'gameplay', 'ui', 'qa', 'plattform'];
const BOARD_UPLOAD_MAX = 10 * 1024 * 1024;
const BOARD_UPLOAD_COUNT = 10;
const BOARD_UPLOAD_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,application/pdf,text/plain';
const BOARD_ORIGIN_TEXT = {
  'browser-ui': 'Board im Browser (Angabe, kein Beweis)',
  api: 'direkter API-Aufruf (ohne Board-Kennung)',
};

async function boardPost(path, body) {
  let res = null;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Codeman-Board-Ui': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    res = null;
  }
  let json = null;
  try {
    json = res ? await res.json() : null;
  } catch {
    json = null;
  }
  return res && res.ok && json?.success
    ? { ok: true, data: json.data }
    : { ok: false, error: json?.error || 'Server nicht erreichbar' };
}

async function boardUpload(task, file) {
  const fd = new FormData();
  fd.append('datei', file, file.name);
  let res = null;
  try {
    res = await fetch(`/api/board/${encodeURIComponent(task)}/anhang`, {
      method: 'POST',
      headers: { 'X-Codeman-Board-Ui': '1' },
      body: fd,
    });
  } catch {
    res = null;
  }
  let json = null;
  try {
    json = res ? await res.json() : null;
  } catch {
    json = null;
  }
  return res && res.ok && json?.success ? { ok: true } : { ok: false, error: json?.error || 'Server nicht erreichbar' };
}

Object.assign(CodemanApp.prototype, {
  // ── Modal ────────────────────────────────────────────────────────────────

  _boardModal(title, wide) {
    this._boardCloseModal();
    const root = document.getElementById('problemBoard');
    const back = boardEl('div', 'pb-modal-back');
    const m = boardEl('div', `pb-modal${wide ? ' wide' : ''}`);
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-label', title);
    const h = boardEl('div', 'pb-modal-h');
    h.append(boardEl('h2', null, title));
    const x = boardEl('button', 'pb-chip', 'Schließen ✕');
    x.type = 'button';
    x.onclick = () => this._boardCloseModal();
    h.append(x);
    const body = boardEl('div', 'pb-modal-b');
    m.append(h, body);
    back.append(m);
    back.addEventListener('mousedown', (ev) => {
      if (ev.target === back) this._boardCloseModal();
    });
    root?.append(back);
    this._boardModalEl = back;
    return body;
  },

  _boardCloseModal() {
    if (!this._boardModalEl) return false;
    this._boardModalEl.remove();
    this._boardModalEl = null;
    return true;
  },

  // ── Draft form ───────────────────────────────────────────────────────────

  /**
   * New draft, or edit `card` (a draft not yet accepted). `vor` (the project map's "+ Aufgabe", key
   * N): the draft prefilled from where Joe stands: {projekt, abt, meilensteine: [{key, name}], ms,
   * an: {id, name} | null}. Saved, it relates to the chosen milestone and goes to `an` (the area's
   * lead), else to the coordinator.
   */
  _boardOpenDraft(card, vor) {
    const b = this._board;
    const editing = !!card;
    const body = this._boardModal(editing ? 'Plan bearbeiten' : vor ? '+ Aufgabe' : 'Neuer Plan');
    const form = boardEl('form', 'pb-form');
    const field = (label, input) => {
      const l = boardEl('label', 'pb-label', label);
      l.append(input);
      form.append(l);
      return input;
    };
    const titel = field('Titel (eine Zeile)', boardEl('input', 'pb-input'));
    titel.maxLength = 120;
    titel.required = true;
    const text = field('Was ist los? (optional)', boardEl('textarea', 'pb-textarea'));
    text.maxLength = 4000;
    // Project first: its departments fill the next field (each project has its own).
    const projekte = b.list?.projekte ?? [];
    const projekt = field('Projekt', boardEl('select', 'pb-input'));
    for (const p of projekte) {
      const o = boardEl('option', null, p.name);
      o.value = p.key;
      projekt.append(o);
    }
    projekt.value = (editing ? card.projekt : null) || this._boardProjekt?.() || '';
    if (projekte.length < 2) projekt.closest('label').hidden = true;
    const abt = field('Abteilung', boardEl('select', 'pb-input'));
    const fillAbt = (keep) => {
      const p = projekte.find((x) => x.key === projekt.value);
      const list = p?.abteilungen ?? BOARD_ABTEILUNGEN;
      abt.replaceChildren(boardEl('option', null, '– offen –'));
      abt.options[0].value = '';
      for (const a of keep && !list.includes(keep) ? [...list, keep] : list) {
        const o = boardEl('option', null, a);
        o.value = a;
        abt.append(o);
      }
      abt.value = keep && [...abt.options].some((o) => o.value === keep) ? keep : '';
    };
    fillAbt(null);
    projekt.onchange = () => fillAbt(abt.value || null);
    let msSel = null;
    if (vor) {
      if (vor.projekt) projekt.value = vor.projekt;
      fillAbt(vor.abt || null);
      projekt.disabled = true;
      if (vor.meilensteine?.length) {
        msSel = field('Gehört zu Meilenstein', boardEl('select', 'pb-input'));
        msSel.append(boardEl('option', null, '– keiner –'));
        msSel.options[0].value = '';
        for (const x of vor.meilensteine) {
          const o = boardEl('option', null, x.name);
          o.value = x.key;
          msSel.append(o);
        }
        msSel.value = vor.ms || '';
      }
      form.append(
        boardEl(
          'p',
          'pb-note',
          vor.an ? `Geht an die Leitung des Bereichs: ${vor.an.name}.` : 'Geht an den Koordinator des Projekts.'
        )
      );
    }
    // "+ Aufgabe hier" in the tree: the node Joe stands on is the relation of the new card (bezug[]), each
    // one a box he may clear. A milestone chosen above already makes its own relation.
    let bezugBox = null;
    if (vor?.bezug?.length) {
      bezugBox = boardEl('fieldset', 'pb-links pb-bezug');
      bezugBox.append(boardEl('legend', null, 'Bezug (die Aufgabe hängt an)'));
      for (const x of vor.bezug) {
        const l = boardEl('label', 'pb-check');
        const cb = boardEl('input');
        cb.type = 'checkbox';
        cb.value = x.ref;
        cb.checked = true;
        l.append(cb, boardEl('span', null, x.name));
        bezugBox.append(l);
      }
      form.append(bezugBox);
    }
    const plan = editing ? card.plan : null;
    if (editing) {
      // Joe's own plan title, not a title an agent entry may have set on the card.
      const node = b.detail?.flow.nodes.find((n) => n.station === 'plan');
      titel.value = node?.title || card.title;
      if (node?.text && node.text !== titel.value) text.value = node.text;
      fillAbt(card.abt || null);
    }
    // Links: other cards, undirected ("gehört zusammen mit").
    const links = boardEl('fieldset', 'pb-links');
    links.append(boardEl('legend', null, 'Verbinden mit (gehört zusammen)'));
    const chosen = new Set(plan?.verbunden ?? []);
    // The plan's own project first (links across projects stay possible).
    const own = projekt.value;
    const others = (b.list?.cards ?? [])
      .filter((c) => !editing || (c.task !== card.task && c.entwurf !== card.entwurf))
      .sort((x, y) => (x.projekt === own ? 0 : 1) - (y.projekt === own ? 0 : 1));
    // Already linked cards always show (an edit must not drop a link past the cap); then the rest.
    const isChosen = (c) => chosen.has(c.entwurf || c.task);
    const shown = [...others.filter(isChosen), ...others.filter((c) => !isChosen(c)).slice(0, 60)];
    for (const c of shown) {
      const id = c.entwurf || c.task;
      const l = boardEl('label', 'pb-check');
      const cb = boardEl('input');
      cb.type = 'checkbox';
      cb.value = id;
      cb.checked = chosen.has(id);
      l.append(cb, boardEl('span', null, `${c.title} `), boardEl('span', 'pb-mono', id.slice(0, 8)));
      links.append(l);
    }
    if (others.length) form.append(links);
    let files = null;
    if (!editing) {
      files = field(
        `Anhänge (Bild, Video, PDF, Text · je ≤ 10 MB, bis ${BOARD_UPLOAD_COUNT})`,
        boardEl('input', 'pb-input')
      );
      files.type = 'file';
      files.multiple = true;
      files.accept = BOARD_UPLOAD_ACCEPT;
    }
    const send = boardEl('button', 'pb-btn primary', editing ? 'Speichern' : 'Plan anlegen');
    send.type = 'submit';
    form.append(
      send,
      boardEl(
        'p',
        'pb-note',
        'Ein Plan hat noch keinen Task. Den legt der Empfänger beim Annehmen über seinen Wrapper an.'
      )
    );
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const picked = files ? [...files.files] : [];
      if (picked.length > BOARD_UPLOAD_COUNT) return this._boardToast(`Höchstens ${BOARD_UPLOAD_COUNT} Anhänge.`);
      const big = picked.find((f) => f.size > BOARD_UPLOAD_MAX);
      if (big) return this._boardToast(`${big.name} ist größer als 10 MB.`);
      send.disabled = true;
      const payload = {
        titel: titel.value,
        text: text.value,
        abt: abt.value || undefined,
        ...(projekt.value ? { projekt: projekt.value } : {}),
        verbunden: [...links.querySelectorAll('input:checked')].map((x) => x.value),
      };
      const r = await boardPost(
        editing ? `/api/board/${encodeURIComponent(card.entwurf)}/entwurf` : '/api/board/entwurf',
        payload
      );
      if (!r.ok) {
        send.disabled = false;
        return this._boardToast(`Nicht gespeichert: ${r.error}`);
      }
      const task = r.data.task;
      const failed = [];
      for (const f of picked) {
        const u = await boardUpload(task, f);
        if (!u.ok) failed.push(`${f.name}: ${u.error}`);
      }
      if (vor && projekt.value) {
        if (msSel?.value) {
          // The milestone itself (the draft shows in its column at once) and the relation for the index.
          const ms = await boardPost(`/api/board/${encodeURIComponent(task)}/meilenstein`, {
            meilenstein: msSel.value,
          });
          if (!ms.ok) failed.push(`Meilenstein: ${ms.error}`);
          const z = await boardPost(`/api/board/projekt/${encodeURIComponent(projekt.value)}/beziehung`, {
            von: `karte:${task}`,
            art: 'bezieht_sich_auf',
            nach: `punkt:${msSel.value}`,
          });
          if (!z.ok) failed.push(`Bezug: ${z.error}`);
        }
        for (const cb of bezugBox ? bezugBox.querySelectorAll('input:checked') : []) {
          if (msSel?.value && cb.value === `punkt:${msSel.value}`) continue;
          const z = await boardPost(`/api/board/projekt/${encodeURIComponent(projekt.value)}/beziehung`, {
            von: `karte:${task}`,
            art: 'bezieht_sich_auf',
            nach: cb.value,
          });
          if (!z.ok) failed.push(`Bezug: ${z.error}`);
        }
        const a = await boardPost(`/api/board/${encodeURIComponent(task)}/zuweisen`, vor.an ? { an: vor.an.id } : {});
        if (!a.ok) failed.push(`Zuweisen: ${a.error}`);
      }
      this._boardCloseModal();
      if (projekt.value) this._boardSetProjekt?.(projekt.value, true);
      b.task = task;
      b.nid = null;
      // In the project view the saved plan opens as its card (Stufe 3), not behind the map.
      if (b.view === 'projekt') b.zielStufe = 3;
      b.filter = 'alle';
      this._boardToast(failed.length ? `Plan gespeichert. Nicht geklappt: ${failed.join('; ')}` : 'Plan gespeichert.');
      await this.loadBoard();
    };
    body.append(form);
    setTimeout(() => titel.focus(), 0);
  },

  // ── Draft detail (right panel) ───────────────────────────────────────────

  _boardRenderPlanDetail(box, d, n) {
    const b = this._board;
    const c = d.card;
    const p = c.plan || {};
    const accepted = !!p.angenommen;
    box.append(boardEl('div', 'pb-panel-h', accepted ? 'Plan · angenommen, jetzt ein Task' : 'Plan'));
    box.append(boardEl('h3', null, n.title));
    if (n.text) box.append(boardEl('p', 'pb-text', n.text));
    const kv = boardEl('dl', 'pb-kv');
    const row = (k, v) => kv.append(boardEl('dt', null, k), boardEl('dd', null, v));
    row('Von', `Joe · ${n.via || 'Board'}`);
    if (n.klick) row('Herkunft', BOARD_ORIGIN_TEXT[n.klick] || n.klick);
    if (n.ts) row('Zeit', boardTime(n.ts, true));
    const pj = (b.list?.projekte ?? []).find((x) => x.key === c.projekt);
    if (pj && (b.list?.projekte ?? []).length > 1) row('Projekt', pj.name);
    if (p.abt) row('Abteilung', p.abt);
    row('Plan-ID', c.entwurf || c.task);
    if (p.an) row('Zugewiesen', `${p.an.name}${p.assignedAt ? ` · seit ${boardTime(p.assignedAt, true)}` : ''}`);
    if (accepted) row('Angenommen', `${p.angenommen.name} · ${boardTime(p.angenommen.ts, true)}`);
    if (p.tw) row('Task', p.tw);
    box.append(kv);
    if (p.ueberfaellig)
      box.append(
        boardEl(
          'p',
          'pb-note warn',
          `Seit über 2 h nicht angenommen.${p.erinnert ? ' Der Koordinator wurde einmal erinnert.' : ''}`
        )
      );

    // Attachments: served only by the board, with the uploader's origin.
    const files = n.anhaenge || [];
    if (files.length) {
      box.append(boardEl('div', 'pb-panel-h', `Anhänge (${files.length})`));
      const r = boardEl('div', 'pb-refs');
      for (const a of files) {
        const url = `/api/board/${encodeURIComponent(c.task)}/anhang/${encodeURIComponent(a.id)}`;
        const link = boardEl('a', 'pb-file');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        if (a.mime.startsWith('image/')) {
          const img = boardEl('img', 'pb-anhang-img');
          img.src = url;
          img.alt = a.name;
          img.loading = 'lazy';
          link.append(img);
        } else {
          link.append(boardEl('span', `pb-thumb big ${a.mime.startsWith('video/') ? 'video' : 'datei'}`));
        }
        const kb = Math.max(1, Math.round(a.size / 1024));
        link.append(
          boardEl(
            'span',
            'pb-cap',
            `${a.name} · ${kb} KB${a.quelle ? ` · ${BOARD_ORIGIN_TEXT[a.quelle] || a.quelle}` : ''}`
          )
        );
        r.append(link);
      }
      box.append(r);
    }

    if (p.verbunden?.length) {
      box.append(boardEl('div', 'pb-panel-h', 'Gehört zusammen mit'));
      const chips = boardEl('div', 'pb-chips');
      for (const id of p.verbunden) {
        const target = (this._board.list?.cards ?? []).find((x) => x.task === id || x.entwurf === id);
        const chip = boardEl('button', 'pb-chip', target ? target.title : id.slice(0, 8));
        chip.type = 'button';
        chip.disabled = !target;
        chip.onclick = () => {
          if (target.projekt && target.projekt !== this._boardProjekt?.()) {
            this._boardSetProjekt?.(target.projekt, true);
            if (this._board.filter !== 'alle' && target.category !== this._board.filter) this._board.filter = 'alle';
            this._renderBoardTop?.();
          }
          this._board.task = target.task;
          this._board.nid = null;
          this._renderBoardList();
          this._loadBoardDetail();
        };
        chips.append(chip);
      }
      box.append(chips);
    }

    if (accepted) {
      box.append(boardEl('p', 'pb-note', 'Angenommen: Das ist jetzt ein Task, Änderungen laufen über ihn.'));
      return;
    }
    const acts = boardEl('div', 'pb-actions');
    const edit = boardEl('button', 'pb-btn', 'Bearbeiten');
    edit.type = 'button';
    edit.onclick = () => this._boardOpenDraft(c);
    const add = boardEl('button', 'pb-btn', 'Datei anhängen');
    add.type = 'button';
    add.disabled = files.length >= BOARD_UPLOAD_COUNT;
    add.onclick = () => {
      const inp = boardEl('input');
      inp.type = 'file';
      inp.accept = BOARD_UPLOAD_ACCEPT;
      inp.onchange = async () => {
        const f = inp.files?.[0];
        if (!f) return;
        if (f.size > BOARD_UPLOAD_MAX) return this._boardToast(`${f.name} ist größer als 10 MB.`);
        const u = await boardUpload(c.entwurf || c.task, f);
        this._boardToast(u.ok ? 'Anhang gespeichert.' : `Nicht hochgeladen: ${u.error}`);
        if (u.ok) this.loadBoard();
      };
      inp.click();
    };
    acts.append(edit, add);
    box.append(acts);

    box.append(boardEl('div', 'pb-panel-h', p.an ? 'Neu zuweisen' : 'Zuweisen'));
    // An unclear card has no coordinator (never the standard project's) and no folder pre-filter.
    const proj = c.projektUnklar ? null : ((b.list?.projekte ?? []).find((x) => x.key === c.projekt) ?? null);
    const lab = boardEl('label', 'pb-label', 'An');
    const sel = boardEl('select', 'pb-input');
    sel.id = 'pbAssign';
    // The card's own project's coordinator; none there → pick an agent (never another project's).
    const def = boardEl(
      'option',
      null,
      proj?.koordinator
        ? `${proj.koordinator} · Koordinator (Standard)`
        : `${
            c.projektUnklar
              ? 'Projekt unklar, kein Koordinator'
              : proj?.koordinatorEingetragen
                ? proj.koordinatorMehrdeutig
                  ? 'Koordinator-Name mehrdeutig: mehrere Sessions heißen so, keine hat die Rolle'
                  : 'Koordinator ohne Session'
                : `kein Koordinator in ${proj?.name ?? 'diesem Projekt'}`
          } – Agent wählen –`
    );
    def.value = '';
    def.disabled = !proj?.koordinator;
    sel.append(def);
    // Pre-filter: agents working in the project's folders (board.json `ordner`); "alle" lifts it.
    const ordner = proj?.ordner ?? [];
    // Unknown directory is no proof of another project; the project's coordinator always shows.
    const inProject = (s) =>
      !s.workingDir ||
      ordner.some((f) => String(s.workingDir).includes(f)) ||
      (proj?.koordinatorId && s.id === proj.koordinatorId);
    const live = [...(this.sessions?.values?.() ?? [])]
      .filter((s) => s && s.id && s.status !== 'stopped')
      .filter((s) => b.assignAll || !ordner.length || inProject(s))
      .sort((a, z) => String(a.name || '').localeCompare(String(z.name || '')));
    for (const s of live) {
      const o = boardEl('option', null, `${s.name || s.id.slice(0, 8)} · ${s.id.slice(0, 8)}`);
      o.value = s.id;
      sel.append(o);
    }
    // Without a coordinator nothing is preselected: the placeholder stays until Joe picks an agent.
    if (def.disabled) sel.value = '';
    lab.append(sel);
    if (ordner.length) {
      const all = boardEl('label', 'pb-check');
      const cb = boardEl('input');
      cb.type = 'checkbox';
      cb.checked = !!b.assignAll;
      cb.onchange = () => {
        b.assignAll = cb.checked;
        this._renderBoardDetail();
      };
      all.append(cb, boardEl('span', null, `alle Agenten (sonst nur ${proj.name})`));
      lab.append(all);
    }
    const go = boardEl('button', 'pb-btn primary', 'Zuweisen');
    go.type = 'button';
    go.onclick = async () => {
      if (!sel.value && def.disabled) return this._boardToast('Bitte zuerst einen Agenten wählen.');
      go.disabled = true;
      const r = await boardPost(
        `/api/board/${encodeURIComponent(c.entwurf || c.task)}/zuweisen`,
        sel.value ? { an: sel.value } : {}
      );
      if (!r.ok) {
        go.disabled = false;
        return this._boardToast(`Nicht zugewiesen: ${r.error}`);
      }
      const to = r.data.an?.name ?? 'Empfänger';
      const cc = r.data.cc?.ok ? ', Kopie an den Koordinator' : '';
      this._boardToast(
        r.data.posted?.ok
          ? `Zugewiesen an ${to}: Auftrag in der Mailbox${cc}.`
          : `Zugewiesen an ${to}, aber kein Mailbox-Post möglich.`
      );
      this.loadBoard();
    };
    box.append(lab, go);
    box.append(
      boardEl(
        'p',
        'pb-note',
        'Eine Zuweisung ist ein normaler Auftrag (Mailbox-Post, Kopie an den Koordinator des Projekts), nie Joes Wort für Merge, Deploy oder Löschen. Ohne Annahme nach 2 h: Karte gelb, eine Erinnerung an den Koordinator.'
      )
    );
  },

  // ── Before/after (board head) ─────────────────────────────────────────────

  _boardRenderExtras(h, d) {
    const bar = boardEl('div', 'pb-extras');
    const belege = d.flow.nodes.filter((n) => n.station === 'beleg' && !n.empty);
    if (belege.length >= 2) {
      const vn = boardEl('button', 'pb-btn', 'Vorher / Nachher');
      vn.type = 'button';
      vn.onclick = () => this._boardOpenCompare(d);
      bar.append(vn);
    }
    if (d.card.neuSeitAbnahme) bar.append(boardEl('span', 'pb-pill wait', 'neu seit Abnahme'));
    if (bar.childNodes.length) h.append(bar);
  },

  /** Two belege side by side (default: the first and the newest). */
  _boardOpenCompare(d) {
    const belege = d.flow.nodes.filter((n) => n.station === 'beleg' && !n.empty);
    const body = this._boardModal('Vorher / Nachher', true);
    const grid = boardEl('div', 'pb-compare');
    const col = (initial) => {
      const wrap = boardEl('div', 'pb-compare-col');
      const sel = boardEl('select', 'pb-input');
      belege.forEach((n, i) => {
        const o = boardEl('option', null, `${boardTime(n.ts, true)} · ${n.title}`);
        o.value = String(i);
        sel.append(o);
      });
      sel.value = String(initial);
      const view = boardEl('div');
      const show = () => {
        const n = belege[Number(sel.value)];
        view.replaceChildren();
        view.append(boardEl('h3', null, n.title));
        if (n.text) view.append(boardEl('p', 'pb-text', n.text));
        view.append(boardEl('p', 'pb-note', `${n.autor?.name ?? '?'} · ${boardTime(n.ts, true)}`));
        const sid = n.autor?.session && this.sessions?.has?.(n.autor.session) ? n.autor.session : null;
        for (const f of (n.refs || []).filter((r) => r.art === 'datei')) {
          const kind = boardFileKind(f.pfad);
          const src = sid
            ? `/api/sessions/${encodeURIComponent(sid)}/file-raw?path=${encodeURIComponent(f.pfad)}`
            : null;
          if (src && kind === 'bild') {
            const img = boardEl('img', 'pb-compare-media');
            img.src = src;
            img.alt = f.pfad;
            view.append(img);
          } else if (src && kind === 'video') {
            const v = boardEl('video', 'pb-compare-media');
            v.src = src;
            v.controls = true;
            v.preload = 'metadata';
            view.append(v);
          }
          const cap = boardEl('button', 'pb-file');
          cap.type = 'button';
          cap.append(boardEl('span', 'pb-cap', `${f.host}:${f.pfad}`));
          cap.disabled = !sid;
          cap.title = sid ? 'In der Datei-Vorschau öffnen' : 'Die Session des Autors gibt es nicht mehr';
          if (sid) cap.onclick = () => this.openFilePreview(f.pfad, sid);
          view.append(cap);
        }
      };
      sel.onchange = show;
      show();
      wrap.append(sel, view);
      return wrap;
    };
    grid.append(col(0), col(belege.length - 1));
    body.append(grid);
  },

  // ── Quick search and keys ────────────────────────────────────────────────

  _boardOpenSearch() {
    const b = this._board;
    const body = this._boardModal('Suchen');
    const q = boardEl('input', 'pb-input');
    q.type = 'search';
    q.placeholder = 'Titel, Abteilung, Owner oder ID';
    q.setAttribute('aria-label', 'Tasks und Pläne durchsuchen');
    const out = boardEl('div', 'pb-search');
    let hits = [];
    let at = 0;
    const pick = (c) => {
      this._boardCloseModal();
      if (c.projekt && c.projekt !== this._boardProjekt?.()) this._boardSetProjekt?.(c.projekt, true);
      b.task = c.task;
      b.nid = null;
      if (b.filter !== 'alle' && c.category !== b.filter) b.filter = 'alle';
      if (b.view === 'projekt') b.zielStufe = 3;
      this._renderBoard();
      this._loadBoardDetail();
    };
    const draw = () => {
      const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
      hits = (b.list?.cards ?? []).filter((c) => {
        const hay = `${c.title} ${c.abt ?? ''} ${c.owner?.name ?? ''} ${c.task} ${c.entwurf ?? ''}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      });
      at = Math.min(at, Math.max(0, hits.length - 1));
      out.replaceChildren();
      hits.slice(0, 30).forEach((c, i) => {
        const r = boardEl('button', 'pb-hit');
        r.type = 'button';
        r.setAttribute('aria-selected', String(i === at));
        r.append(boardEl('span', null, c.title), boardEl('span', 'pb-mono', ` ${c.task.slice(0, 8)}`));
        r.onclick = () => pick(c);
        out.append(r);
      });
      if (!hits.length) out.append(boardEl('p', 'pb-note', 'Nichts gefunden.'));
    };
    q.oninput = () => {
      at = 0;
      draw();
    };
    q.onkeydown = (ev) => {
      if (ev.key === 'ArrowDown') at = Math.min(at + 1, hits.length - 1);
      else if (ev.key === 'ArrowUp') at = Math.max(at - 1, 0);
      else if (ev.key === 'Enter' && hits[at]) return pick(hits[at]);
      else return;
      ev.preventDefault();
      draw();
    };
    body.append(q, out);
    draw();
    setTimeout(() => q.focus(), 0);
  },

  /** Board keys while it is open: Ctrl+K search, j/k next/previous card, a approve, n send back. */
  _boardKeys(ev) {
    const b = this._board;
    if (!b?.open) return false;
    // Normally the app's capture listener already routed Ctrl+K here (openCommandPalette); this
    // covers a rebound or disabled palette shortcut.
    if (!ev.defaultPrevented && (ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 'k') {
      ev.preventDefault();
      this._boardOpenSearch();
      return true;
    }
    if (ev.key === 'Escape' && this._boardCloseModal()) return true;
    // A point page (board-punkt-ui.js) takes Esc and Alt+←/→ before the tree and closeBoard().
    if (!this._boardModalEl && b.view === 'baum' && b.baum?.seite && this._boardPunktKeys)
      return this._boardPunktKeys(ev);
    // Folder keys in the tree (F, F2, Entf, Alt+arrows, Shift+arrows, Ctrl+Z, Ctrl+G; board-baum-ordner-ui.js).
    if (!this._boardModalEl && b.view === 'baum' && this._boardBaumOrdnerTaste?.(ev)) return true;
    if (this._boardModalEl || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
    const t = ev.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return false;
    if (b.view === 'baum' && this._boardBaumKeys) return this._boardBaumKeys(ev);
    if (b.view === 'fuer' && this._boardFuerKeys) return this._boardFuerKeys(ev);
    if (this._boardZielKeys?.(ev)) return true;
    if (ev.key === 'j' || ev.key === 'k') {
      const cards = this._boardVisibleCards();
      if (!cards.length) return true;
      const i = cards.findIndex((c) => c.task === b.task);
      const next = cards[Math.max(0, Math.min(cards.length - 1, i + (ev.key === 'j' ? 1 : -1)))];
      if (next && next.task !== b.task) {
        b.task = next.task;
        b.nid = null;
        this._renderBoardList();
        this._loadBoardDetail();
      }
      return true;
    }
    if (ev.key === 'a' || ev.key === 'n') {
      const w = this._boardCurrent()?.flow.nodes.find((n) => n.state === 'wait');
      if (!w) {
        this._boardToast('Hier gibt es nichts zu entscheiden.');
        return true;
      }
      if (ev.key === 'a') {
        // Same two steps as the button: the first press arms, the second confirms.
        document.getElementById('pbHeadApprove')?.click();
      } else {
        b.nid = w.id;
        this._renderBoard();
        setTimeout(() => document.getElementById('pbReason')?.focus(), 0);
      }
      return true;
    }
    return false;
  },
});
