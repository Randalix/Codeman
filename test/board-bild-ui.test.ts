/**
 * @fileoverview Pictures from Joe on a board entry (board-bild-ui.js): the picker in the
 * Nachbessern/Abnehmen panel and the comment composer, upload before the click, nothing sent when
 * an upload fails, the limit of 6, paste, removing a tile, and the small previews of an entry.
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
const T = '3f2a91c0-1111-4222-8333-444455556666';
const KOPIE = { id: 'c0c0c0c0-1111-4222-8333-444455556666', mime: 'image/png', size: 9 };

const anfrage = {
  id: 'a1',
  station: 'abnahme',
  lane: 0,
  parents: [],
  title: 'Kegel ohne Ringe',
  text: 'Sind die Ringe weg?',
  autor: { name: 'welt-w2', session: 'gone' },
  refs: [],
  state: 'wait',
  anfrage: { aenderung: 'Kegel ohne Ringe', frage: 'Sind die Ringe weg?' },
};

function boot(fetchImpl: (url: string, init: any) => Promise<any>, extra: Record<string, unknown>[] = []) {
  const dom = new JSDOM(
    `<!doctype html><body><div id="pbDetail"></div><div id="pbComments"></div><div id="pbFuer"></div></body>`,
    {
      url: 'http://localhost/',
      runScripts: 'outside-only',
    }
  );
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.URL.createObjectURL = vi.fn((f: any) => `blob:${f.name}`);
  win.URL.revokeObjectURL = vi.fn();
  win.fetch = vi.fn(fetchImpl);
  win.eval(
    `class CodemanApp {}\n${[
      'board-ui.js',
      'board-plan-ui.js',
      'board-media-ui.js',
      'board-comment-ui.js',
      'board-bild-ui.js',
      'board-decision-ui.js',
      'board-fuerdich-ui.js',
    ]
      .map(read)
      .join('\n')}\nwindow.__App = CodemanApp;`
  );
  const app = Object.create(win.__App.prototype);
  const card = {
    task: T,
    title: 'Kegel-Ringe',
    titelJoe: null,
    owner: { name: 'welt-w2' },
    wartet: { art: 'abnahme', text: 'Sind die Ringe weg?', ts: '2026-11-29T09:00:00Z', id: 'a1' },
  };
  const nodes = [anfrage, ...extra];
  app.sessions = new Map();
  app._board = { list: { cards: [card], projekte: [] }, task: T, nid: 'a1', open: true, view: 'fuer', fuerAt: 0 };
  app._boardCurrent = () => ({ card, flow: { nodes, notes: [], waitNodeId: 'a1' }, kommentare: [] });
  app._boardToast = vi.fn();
  app.loadBoard = vi.fn(async () => {});
  app._renderBoard = vi.fn();
  return { app, win, doc: win.document as Document };
}

/** "Für dich" on the waiting card with the reason panel ("↩ Nachbessern") open. */
const fuerPanel = (app: any) => {
  app._boardRenderFuer();
  app._boardFuerOpen('grund');
};
const sendGrund = (doc: Document) =>
  (doc.querySelector('.pb-fuer-text button[type=submit]') as HTMLButtonElement).click();

const png = (win: any, name = 'a.png', size = 10) => {
  const f = new win.File(['x'], name, { type: 'image/png' });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};
const pick = (win: any, doc: Document, files: unknown[]) => {
  const input = doc.querySelector('.pb-bild input[type=file]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new win.Event('change'));
};
const ok = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });
const urls = (win: any) => win.fetch.mock.calls.map((c: any[]) => c[0]);

/**
 * The card no longer answers (K1): the reason panel with the picker lives in "Für dich"
 * (board-fuerdich-ui.js, "↩ Nachbessern"). Same upload and limit rules, so the tests moved there.
 */
describe('pictures from Joe: reason panel in "Für dich"', () => {
  it('the picker takes png/jpeg/webp, several, no capture; tiles show blob URLs', () => {
    const { app, win, doc } = boot(async () => ok({}));
    fuerPanel(app);
    const input = doc.querySelector('.pb-bild input[type=file]') as HTMLInputElement;
    expect(input.accept).toBe('image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp');
    expect(input.multiple).toBe(true);
    expect(input.hasAttribute('capture')).toBe(false);
    expect((doc.querySelector('.pb-bild-btn') as HTMLElement).textContent).toBe('Bild anhängen');
    pick(win, doc, [png(win, 'a.png'), png(win, 'b.png')]);
    const imgs = [...doc.querySelectorAll('.pb-bild-tile img')] as HTMLImageElement[];
    expect(imgs.map((i) => i.getAttribute('src'))).toEqual(['blob:a.png', 'blob:b.png']);
  });

  it('uploads each picture first, then sends the klick with the ids', async () => {
    let n = 0;
    const { app, win, doc } = boot(async (url) =>
      url.endsWith('/joe-bild') ? ok({ id: `id-${++n}`, mime: 'image/png', size: 1 }) : ok({ posted: { ok: true } })
    );
    fuerPanel(app);
    pick(win, doc, [png(win, 'a.png'), png(win, 'b.png')]);
    (doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value = 'bei 0:13 noch sichtbar';
    sendGrund(doc);
    await vi.waitFor(() => expect(win.fetch.mock.calls.length).toBe(3));
    expect(urls(win)).toEqual([`/api/board/${T}/joe-bild`, `/api/board/${T}/joe-bild`, `/api/board/${T}/klick`]);
    const first = win.fetch.mock.calls[0][1];
    expect(first.headers).toEqual({ 'X-Codeman-Board-Ui': '1' });
    expect(first.body.get('bild').name).toBe('a.png');
    const klick = JSON.parse(win.fetch.mock.calls[2][1].body);
    expect(klick).toMatchObject({ art: 'nachbessern', text: 'bei 0:13 noch sichtbar', bilder: ['id-1', 'id-2'] });
    // after the save the draft is released
    await vi.waitFor(() => expect(win.URL.revokeObjectURL).toHaveBeenCalledTimes(2));
  });

  it('a file without a type goes by its extension (Android file managers; review K7)', () => {
    const { app, win, doc } = boot(async () => ok({}));
    fuerPanel(app);
    const untyped = (name: string) => {
      const f = new win.File(['x'], name, { type: '' });
      Object.defineProperty(f, 'size', { value: 10 });
      return f;
    };
    pick(win, doc, [untyped('c.JPG'), untyped('d.gif')]);
    expect(doc.querySelectorAll('.pb-bild-tile img')).toHaveLength(1);
    expect(app._boardToast).toHaveBeenCalledWith('Nur PNG, JPEG oder WebP.');
  });

  it('after a failed send the next send uploads again (the server may have dropped the file; review K3)', async () => {
    let n = 0;
    let klicks = 0;
    const { app, win, doc } = boot(async (url) => {
      if (url.endsWith('/joe-bild')) return ok({ id: `id-${++n}` });
      klicks++;
      return klicks === 1
        ? { ok: false, status: 409, json: async () => ({ success: false, error: 'veraltet' }) }
        : ok({ posted: { ok: true } });
    });
    fuerPanel(app);
    pick(win, doc, [png(win, 'a.png')]);
    (doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value = 'noch sichtbar';
    sendGrund(doc);
    await vi.waitFor(() => expect(klicks).toBe(1));
    // A failed click re-renders the board (mocked here) and "Für dich" draws the panel again, the draft survives.
    await vi.waitFor(() => expect(app._renderBoard).toHaveBeenCalled());
    await vi.waitFor(() => expect(doc.getElementById('pbFuer-grund')).not.toBeNull());
    (doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value = 'noch sichtbar';
    sendGrund(doc);
    await vi.waitFor(() => expect(klicks).toBe(2));
    expect(n).toBe(2);
    expect(JSON.parse(win.fetch.mock.calls.at(-1)[1].body).bilder).toEqual(['id-2']);
  });

  it('an upload older than 50 minutes is sent again before the klick (review K3)', async () => {
    let n = 0;
    const { app, win, doc } = boot(async (url) => (url.endsWith('/joe-bild') ? ok({ id: `id-${++n}` }) : ok({})));
    fuerPanel(app);
    pick(win, doc, [png(win, 'a.png')]);
    const draft = Object.values(app._board.bildDrafts)[0] as { items: { id?: string; at?: number }[] };
    draft.items[0].id = 'alt';
    draft.items[0].at = Date.now() - 51 * 60 * 1000;
    (doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value = 'x';
    sendGrund(doc);
    await vi.waitFor(() => expect(urls(win).filter((u: string) => u.endsWith('/klick'))).toHaveLength(1));
    expect(JSON.parse(win.fetch.mock.calls.at(-1)[1].body).bilder).toEqual(['id-1']);
  });

  it('Abnehmen in "Für dich" carries no pictures (they go with "Zurückgeben")', async () => {
    const { app, win, doc } = boot(async (url) => (url.endsWith('/joe-bild') ? ok({ id: 'i1' }) : ok({})));
    fuerPanel(app);
    pick(win, doc, [png(win)]);
    const abn = doc.getElementById('pbFuerApprove') as HTMLButtonElement;
    abn.click();
    abn.click();
    await vi.waitFor(() => expect(urls(win)).toContain(`/api/board/${T}/klick`));
    expect(urls(win)).not.toContain(`/api/board/${T}/joe-bild`);
    const body = JSON.parse(win.fetch.mock.calls.at(-1)[1].body);
    expect(body).toMatchObject({ art: 'abnahme', ort: 'Board (Für dich)' });
    expect(body.bilder).toBeUndefined();
  });

  it('a failed upload sends nothing and says why', async () => {
    const { app, win, doc } = boot(async () => ({
      ok: false,
      status: 413,
      json: async () => ({ success: false, error: 'Bild zu groß' }),
    }));
    fuerPanel(app);
    pick(win, doc, [png(win)]);
    (doc.getElementById('pbFuer-grund') as HTMLTextAreaElement).value = 'Grund';
    const send = doc.querySelector('.pb-fuer-text button[type=submit]') as HTMLButtonElement;
    send.click();
    await vi.waitFor(() => expect(app._boardToast).toHaveBeenCalled());
    expect(urls(win)).toEqual([`/api/board/${T}/joe-bild`]);
    expect(app._boardToast.mock.calls[0][0]).toContain('Bild zu groß');
    expect(app._boardToast.mock.calls[0][0]).toContain('nichts gesendet');
    expect(send.disabled).toBe(false);
    // the picture stays in the draft for a retry
    expect(doc.querySelectorAll('.pb-bild-tile').length).toBe(1);
  });

  it('at most 6 pictures, nothing over 10 MB, only png/jpeg/webp', () => {
    const { app, win, doc } = boot(async () => ok({}));
    fuerPanel(app);
    pick(
      win,
      doc,
      Array.from({ length: 7 }, (_, i) => png(win, `p${i}.png`))
    );
    expect(doc.querySelectorAll('.pb-bild-tile').length).toBe(6);
    expect(app._boardToast).toHaveBeenCalledWith('Höchstens 6 Bilder.');
    expect((doc.querySelector('.pb-bild-btn') as HTMLButtonElement).disabled).toBe(true);
    const fresh = boot(async () => ok({}));
    fuerPanel(fresh.app);
    pick(fresh.win, fresh.doc, [png(fresh.win, 'big.png', 10 * 1024 * 1024 + 1)]);
    expect(fresh.doc.querySelectorAll('.pb-bild-tile').length).toBe(0);
    expect(fresh.app._boardToast).toHaveBeenCalledWith('Das Bild ist größer als 10 MB.');
    pick(fresh.win, fresh.doc, [new fresh.win.File(['x'], 'a.gif', { type: 'image/gif' })]);
    expect(fresh.app._boardToast).toHaveBeenCalledWith('Nur PNG, JPEG oder WebP.');
  });

  it('paste of an image goes into the draft; pasted text is left alone', () => {
    const { app, win, doc } = boot(async () => ok({}));
    fuerPanel(app);
    const ta = doc.getElementById('pbFuer-grund')!;
    const file = png(win, 'clip.png');
    const ev = new win.Event('paste', { bubbles: true, cancelable: true });
    (ev as any).clipboardData = { items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }] };
    ta.dispatchEvent(ev);
    expect(doc.querySelectorAll('.pb-bild-tile').length).toBe(1);
    expect(ev.defaultPrevented).toBe(true);
    const text = new win.Event('paste', { bubbles: true, cancelable: true });
    (text as any).clipboardData = { items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }] };
    ta.dispatchEvent(text);
    expect(doc.querySelectorAll('.pb-bild-tile').length).toBe(1);
    expect(text.defaultPrevented).toBe(false);
  });

  it('removing a tile revokes its URL; the draft survives a re-render', () => {
    const { app, win, doc } = boot(async () => ok({}));
    fuerPanel(app);
    pick(win, doc, [png(win, 'a.png'), png(win, 'b.png')]);
    app._boardRenderFuer();
    expect(doc.querySelectorAll('.pb-bild-tile').length).toBe(2);
    (doc.querySelector('.pb-bild-x') as HTMLButtonElement).click();
    expect(win.URL.revokeObjectURL).toHaveBeenCalledWith('blob:a.png');
    expect(doc.querySelectorAll('.pb-bild-tile').length).toBe(1);
    app.closeBoard();
    expect(win.URL.revokeObjectURL).toHaveBeenCalledWith('blob:b.png');
  });
});

describe('pictures from Joe: comment composer and display', () => {
  it('a comment with refs (server form, store path included) shows the preview tiles', () => {
    const { app, doc } = boot(async () => ok({}));
    const card = app._boardCurrent().card;
    const flow = app._boardCurrent().flow;
    app._boardCurrent = () => ({
      card,
      flow,
      kommentare: [
        {
          id: 'k9',
          task: T,
          ts: '2026-11-30T08:00:00Z',
          text: 'Hier',
          ref: null,
          autor: null,
          status: 'offen',
          erledigt: null,
          antworten: [],
          zugestellt: null,
          bilder: ['/x'],
          kopien: [KOPIE],
          refs: [{ art: 'datei', host: 'albus', pfad: '/x', kopie: KOPIE }],
        },
      ],
    });
    app._boardRenderComments();
    expect((doc.querySelector('.pb-k .pb-bild-refs img') as HTMLImageElement).getAttribute('src')).toBe(
      `/api/board/${T}/kopie/${KOPIE.id}`
    );
  });

  it('a comment uploads first and carries bilder', async () => {
    const { app, win, doc } = boot(async (url) =>
      url.endsWith('/joe-bild') ? ok({ id: 'k1' }) : ok({ an: 'welt-w2' })
    );
    app._boardRenderComments();
    pick(win, doc, [png(win)]);
    (doc.getElementById('pbKText') as HTMLTextAreaElement).value = 'Schau mal';
    (doc.querySelector('.pb-k-new') as HTMLFormElement).dispatchEvent(new win.Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(urls(win)).toContain(`/api/board/${T}/kommentar`));
    expect(urls(win)[0]).toBe(`/api/board/${T}/joe-bild`);
    expect(JSON.parse(win.fetch.mock.calls.at(-1)[1].body)).toMatchObject({ text: 'Schau mal', bilder: ['k1'] });
  });

  it('an entry with a copy and no path shows a small preview and joins the card media', () => {
    const joe = {
      id: 'j1',
      station: 'abnahme',
      lane: 0,
      parents: [],
      title: 'Nachbessern',
      refs: [{ art: 'datei', kopie: KOPIE }],
      state: 'bad',
    };
    const { app, doc } = boot(async () => ok({}), [joe]);
    app._board.nid = 'j1';
    expect(app._boardNodeMedia(joe, T)).toEqual([
      { kind: 'bild', name: 'Bild von Joe', src: `/api/board/${T}/kopie/${KOPIE.id}` },
    ]);
    app._renderBoardDetail();
    const img = doc.querySelector('#pbDetail .pb-bild-refs img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`/api/board/${T}/kopie/${KOPIE.id}`);
    expect(doc.querySelector('#pbDetail .pb-file')).toBeNull();
  });

  it('a click entry whose ref also carries the store path (server form) still shows the preview tile', () => {
    const joe = {
      id: 'j2',
      station: 'abnahme',
      lane: 0,
      parents: [],
      title: 'Nachbessern',
      autor: null,
      refs: [{ art: 'datei', host: 'albus', pfad: `/data/board/projekte/neon/dateien/${T}/${KOPIE.id}`, kopie: KOPIE }],
      state: 'bad',
    };
    const { app, doc } = boot(async () => ok({}), [joe]);
    app._board.nid = 'j2';
    app._renderBoardDetail();
    expect((doc.querySelector('#pbDetail .pb-bild-refs img') as HTMLImageElement).getAttribute('src')).toBe(
      `/api/board/${T}/kopie/${KOPIE.id}`
    );
    expect(doc.querySelector('#pbDetail .pb-file')).toBeNull();
  });
});
