/**
 * @fileoverview Stand-Sperren S2a Nachtrag 5/6, the parts that need no server: the switch function (`standPflichtAn`: absent / true / false /
 * invalid, one log line per distinct bad value), `--option-bild` in the CLI (K11-like split with the KEY first, `-` for "no option", a picture
 * for several options, K16 contradiction, the rule from two pictures, unknown key / file, nothing uploaded on rc 2, the body with the copies'
 * ids), the UI (the pictures under the options, Joe's choice highlighted, the red note "Stand-Pflicht aus" only when OFF, "Stand fehlt" in the
 * Verlauf rows) and the rollback proof at today's live reader for `optionen[].bilder`, `ohneOption` and `nachpruefung`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentBoardEntscheidung, parseOptionBild } from '../src/cli-agent-board.js';
import { standPflichtAn } from '../src/board/board-stand-pflicht.js';
import { BoardStore as StoreNeu } from '../src/board/board-store.js';
import type { AgentDeps, RequestOptions } from '../src/cli-agent.js';

describe('standPflichtAn', () => {
  it('absent: ON; true: ON; false: OFF; no board.json at all (null): ON', () => {
    expect(standPflichtAn(null)).toBe(true);
    expect(standPflichtAn({})).toBe(true);
    expect(standPflichtAn({ stand_pflicht: true })).toBe(true);
    expect(standPflichtAn({ stand_pflicht: false })).toBe(false);
  });
  it('an invalid value is ON and logged ONCE per distinct value', () => {
    const w: string[] = [];
    for (const v of ['nein', 'nein', 0, null])
      expect(standPflichtAn({ stand_pflicht: v } as never, (m) => w.push(m))).toBe(true);
    expect(w).toHaveLength(3);
    expect(w[0]).toContain('stand_pflicht');
  });
});

describe('parseOptionBild', () => {
  const dat = ['/w/a.png', '/w/b.png', '/w/c.png'];
  const keys = ['a', 'b'];
  it('the key comes first (before the FIRST "="): a picture for option a, one for none; a picture may go to several options', () => {
    const r = parseOptionBild(['a=a.png', 'b=a.png', 'b=b.png', '-=c.png'], keys, dat, '/w');
    expect(r).toEqual({
      zu: new Map([
        ['a', ['/w/a.png']],
        ['b', ['/w/a.png', '/w/b.png']],
      ]),
      ohne: ['/w/c.png'],
    });
  });
  it('a file name with a "=" after the key is the file; unknown key, unknown file, no "=", no value: refused', () => {
    expect(parseOptionBild(['a=x=y.png'], keys, ['/w/x=y.png'], '/w')).toMatchObject({ zu: expect.any(Map) });
    expect(parseOptionBild(['z=a.png'], keys, dat, '/w')).toMatchObject({
      error: expect.stringContaining('keine Option dieses Aufrufs'),
    });
    expect(parseOptionBild(['a=fremd.png'], keys, dat, '/w')).toMatchObject({
      error: expect.stringContaining('keine Datei dieses Aufrufs'),
    });
    for (const bad of ['a.png', 'a=', '=a.png'])
      expect(parseOptionBild([bad], keys, dat, '/w')).toMatchObject({ error: expect.stringContaining('so angeben') });
  });
  it('K16: the same picture under an option AND under "-" is refused', () => {
    expect(parseOptionBild(['a=a.png', '-=a.png', 'b=b.png', 'a=c.png'], keys, dat, '/w')).toMatchObject({
      error: expect.stringContaining('UND unter "-"'),
    });
  });
  it('from the FIRST picture on every picture must be named (the unnamed files are listed), also a single one (BK F1)', () => {
    const r = parseOptionBild(['a=a.png'], keys, dat, '/w');
    expect(r).toMatchObject({ error: expect.stringContaining('b.png, c.png') });
    expect(parseOptionBild(undefined, keys, ['/w/a.png'], '/w')).toMatchObject({
      error: 'a.png: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei> (gehört zu keiner Option)',
    });
    expect(parseOptionBild(undefined, keys, [], '/w')).toEqual({ zu: new Map(), ohne: [] });
  });
});

describe('board entscheidung --option-bild', () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
  let n = 0;
  function stub() {
    const calls: RequestOptions[] = [];
    const err: string[] = [];
    const d: AgentDeps = {
      ctx: { apiUrl: 'http://localhost:1', selfId: 'aaaaaaaa-1111-4111-8111-111111111111' },
      json: false,
      now: () => 0,
      io: { out: () => undefined, err: (l) => err.push(l) },
      request: async (_c, o) => {
        calls.push(o);
        if (o.path.endsWith('/kopie'))
          return {
            status: 200,
            text: '',
            json: {
              success: true,
              data: {
                kopie: { id: `c0c0c0c0-1111-4222-8333-${String(++n).padStart(12, '0')}`, mime: 'image/png', size: 8 },
              },
            } as never,
          };
        return {
          status: 200,
          text: '',
          json: { success: true, data: { id: 'e1', task: '3f2a91c0-1111-4111-8111-000000000001' } } as never,
        };
      },
    };
    return { d, calls, err };
  }
  const basis = (namen: string[], extra: Record<string, unknown> = {}) => ({
    task: '3f2a',
    frage: 'Welche Farbe?',
    optionen: ['a=Blau', 'b=Rot'],
    cwd: '/w',
    dateien: namen.map((x) => `/w/${x}`),
    ohneStand: 'Konzept',
    fileExists: () => true,
    fileSize: () => 8,
    readFile: () => PNG,
    ...extra,
  });
  it('two pictures without a mapping: rc 2, the file names, nothing uploaded (the state may be off, the rule stays)', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, basis(['a.png', 'b.png']))).toBe(2);
    expect(x.err.join('\n')).toContain('a.png, b.png');
    expect(x.calls).toHaveLength(0);
  });
  it('one picture to a, one to "-": ok; the body carries the copies\' ids (`optionen[].bilder`, `ohneOption`)', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, basis(['a.png', 'b.png'], { optionBild: ['a=a.png', '-=b.png'] }))).toBe(
      0
    );
    const post = x.calls.find((c) => c.path.endsWith('/entscheidung'))!.body as any;
    const ids = post.refs.map((r: any) => r.kopie.id);
    expect(post.optionen).toEqual([
      { key: 'a', text: 'Blau', bilder: [ids[0]] },
      { key: 'b', text: 'Rot' },
    ]);
    expect(post.ohneOption).toEqual([ids[1]]);
  });
  it('one picture: refused without a mapping (exit 2, nothing uploaded); with `a=a.png` the body carries `bilder`', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, basis(['a.png']))).toBe(2);
    expect(x.err.join('\n')).toContain('a.png: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei>');
    expect(x.calls).toHaveLength(0);
    const y = stub();
    expect(await agentBoardEntscheidung(y.d, basis(['a.png'], { optionBild: ['a=a.png'] }))).toBe(0);
    const post = y.calls.find((c) => c.path.endsWith('/entscheidung'))!.body as any;
    expect(post.ohneOption).toBeUndefined();
    expect(post.optionen[0].bilder).toHaveLength(1);
    expect(post.optionen[1].bilder).toBeUndefined();
  });
  it('an unknown option key, an unknown file and K16 are rc 2 before any upload', async () => {
    for (const bad of [['z=a.png'], ['a=zzz.png'], ['a=a.png', '-=a.png', 'b=b.png']]) {
      const x = stub();
      expect(await agentBoardEntscheidung(x.d, basis(['a.png', 'b.png'], { optionBild: bad })), bad.join()).toBe(2);
      expect(x.calls).toHaveLength(0);
    }
  });
  it('a decision with one picture and NO mapping: exit 2 naming the file, nothing uploaded (the request stub stays empty), also when `stand_pflicht` is off', async () => {
    const x = stub();
    const code = await agentBoardEntscheidung(x.d, basis(['a.png']));
    expect(code).toBe(2);
    expect(x.err.join('\n')).toContain(
      'a.png: keiner Option zugeordnet. --option-bild <key>=<datei> oder -=<datei> (gehört zu keiner Option)'
    );
    expect(x.calls).toHaveLength(0);
  });
  it("a picture of a --teil counts too: a part's picture without a mapping is refused", async () => {
    const x = stub();
    const code = await agentBoardEntscheidung(x.d, basis([], { teile: ['L6|ok|t.png|Kurve'] }));
    expect(code).toBe(2);
    expect(x.err.join('\n')).toContain('t.png: keiner Option zugeordnet');
    expect(x.calls).toHaveLength(0);
  });
  it('one picture with `a=a.png`: ok; the body names it under option a; with `-=a.png`: ok, `ohneOption`', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, basis(['a.png'], { optionBild: ['a=a.png'] }))).toBe(0);
    const p1 = x.calls.find((c) => c.path.endsWith('/entscheidung'))!.body as any;
    expect(p1.optionen[0].bilder).toEqual([p1.refs[0].kopie.id]);
    const y = stub();
    expect(await agentBoardEntscheidung(y.d, basis(['a.png'], { optionBild: ['-=a.png'] }))).toBe(0);
    const p2 = y.calls.find((c) => c.path.endsWith('/entscheidung'))!.body as any;
    expect(p2.ohneOption).toEqual([p2.refs[0].kopie.id]);
  });
  it('a decision without any picture needs no mapping', async () => {
    const x = stub();
    expect(await agentBoardEntscheidung(x.d, basis([]))).toBe(0);
  });
  it('--help names the rule: "from the FIRST picture on"', async () => {
    const { Command } = await import('commander');
    const { registerBoardCommands } = await import('../src/cli-agent-board.js');
    const agent = new Command().command('agent');
    registerBoardCommands(agent, async () => 0);
    const cmd = (agent.commands.find((c) => c.name() === 'board')?.commands ?? []).find(
      (c) => c.name() === 'entscheidung'
    )!;
    const opt = cmd.options.find((o) => o.long === '--option-bild')!;
    expect(opt.description).toContain('REQUIRED from the FIRST picture on');
    expect(opt.description).not.toContain('optional for one picture');
  });
});

// ─── UI ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const pub = (f: string) => readFileSync(join(__dirname, '..', 'src', 'web', 'public', f), 'utf8');
function boot(extra = '') {
  const dom = new JSDOM('<!doctype html><body><div id="pbBanner"></div></body>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const win = dom.window as any;
  win.matchMedia = () => ({ matches: false });
  win.eval(
    `class CodemanApp {}\n${['board-ui.js', 'board-media-ui.js', 'board-stand-ui.js', 'board-decision-ui.js', 'board-verlauf-ui.js'].map(pub).join('\n')}\n${extra}\nwindow.__f = { opt: boardOptionBilderEl };\nwindow.__app = new CodemanApp();`
  );
  return win;
}
const kopie = (n: number) => ({
  id: `c0c0c0c0-1111-4222-8333-${String(n).padStart(12, '0')}`,
  mime: 'image/png',
  size: 8,
});
const refs = [1, 2, 3].map((n) => ({ art: 'datei', host: 'h', pfad: `/x/bild${n}.png`, kopie: kopie(n) }));

describe('the pictures under the options (N6)', () => {
  it('a group per option with pictures ("a) Blau: Bild 1, 3") and one "ohne Option"; thumbnails; Joe\'s choice highlights its pictures', () => {
    const win = boot();
    const e = {
      optionen: [
        { key: 'a', text: 'Blau', bilder: [kopie(1).id, kopie(3).id] },
        { key: 'b', text: 'Rot', bilder: [kopie(2).id] },
      ],
      ohneOption: [kopie(3).id],
      refs,
      antwort: { option: 'b', text: 'Rot' },
    };
    const box = win.__f.opt('3f2a', e);
    const namen = [...box.querySelectorAll('.pb-opt-bilder-name')].map((x: Element) => x.textContent);
    expect(namen).toEqual(['a) Blau: Bild 1, 3', 'b) Rot: Bild 2', 'ohne Option: Bild 3']);
    expect(box.querySelectorAll('img')).toHaveLength(4);
    expect(box.querySelector('img')!.getAttribute('src')).toContain(`/api/board/3f2a/kopie/${kopie(1).id}`);
    expect(box.querySelector('.opt.gewaehlt')!.getAttribute('data-key')).toBe('b');
    expect(box.querySelectorAll('.gewaehlt')).toHaveLength(1);
    expect(box.querySelector('.ohne')!.classList.contains('gewaehlt')).toBe(false);
  });
  it('nothing without a mapping (an old decision, one picture); markup in an option text stays text', () => {
    const win = boot();
    expect(win.__f.opt('3f2a', { optionen: [{ key: 'a', text: 'x' }], refs })).toBeNull();
    const b = win.__f.opt('3f2a', {
      optionen: [{ key: 'a', text: '<img src=x onerror=alert(1)>', bilder: [kopie(1).id] }],
      refs,
    });
    expect(b.querySelector('.pb-opt-bilder-name')!.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(b.querySelectorAll('img')).toHaveLength(1);
  });
  it('the stylesheet: only the board variables for colours', () => {
    const css = pub('board.css');
    const teil = css.slice(css.indexOf('.pb-opt-bilder {'));
    expect(teil).toContain('.pb-opt-bilder-gruppe.gewaehlt');
    expect(teil).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);
  });
});

describe('the Verlauf row: pictures of an option and "ohne Option"', () => {
  it('shows "Bild n" at the option and a note "ohne Option: Bild n"', () => {
    const win = boot();
    const el = win.document.createElement('div');
    win.__app._boardVerlaufOptionenEl(el, {
      optionen: [
        { key: 'a', text: 'Blau', bilder: [kopie(2).id] },
        { key: 'b', text: 'Rot' },
      ],
      ohneOption: [kopie(1).id],
      bilder: { refs },
      wahl: { option: 'a', text: 'Blau', ueberApi: false },
    });
    expect(el.querySelector('li[data-key="a"] .pb-vl-option-bilder')!.textContent).toBe('Bild 2');
    expect(el.querySelector('li[data-key="b"] .pb-vl-option-bilder')).toBeNull();
    expect(el.querySelector('.pb-vl-ohne-option')!.textContent).toBe('ohne Option: Bild 1');
  });
  it('"Stand fehlt" under the pictures of an old decision row and of an old request row without a state; nothing under a request row that has a state', () => {
    const win = boot();
    const ohne = win.__app._boardVerlaufBilderEl({ task: '3f2a', art: 'entscheidung', bilder: { refs } });
    expect([...ohne.querySelectorAll('.pb-bild-stand-zeile.fehlt')]).toHaveLength(3);
    const anf = win.__app._boardVerlaufBilderEl({ task: '3f2a', art: 'abnahme', stand: null, bilder: { refs } });
    expect(anf.querySelectorAll('.pb-bild-stand-zeile.fehlt')).toHaveLength(3);
    const mit = win.__app._boardVerlaufBilderEl({
      task: '3f2a',
      art: 'abnahme',
      stand: { sha: 'a'.repeat(40) },
      bilder: { refs },
    });
    expect(mit.querySelector('.pb-bild-stand-zeile')).toBeNull();
  });
});

describe('the red note "Stand-Pflicht aus"', () => {
  const lauf = async (antwort: unknown) => {
    const win = boot();
    const app = win.__app;
    app._board = { open: true };
    let fragen = 0;
    app._api = async () => {
      fragen++;
      return antwort === 'fehler' ? null : { ok: true, json: async () => ({ success: true, data: antwort }) };
    };
    app._boardRenderView = () => true;
    app._renderBoard();
    await new Promise((r) => setTimeout(r, 10));
    const el = win.document.getElementById('pbStandPflicht');
    return { win, app, el, fragen: () => fragen };
  };
  it('OFF (`an: false`): one red line "Stand-Pflicht aus" over the page, role alert, text only', async () => {
    const { el } = await lauf({ an: false });
    expect(el.hidden).toBe(false);
    expect(el.textContent).toBe('Stand-Pflicht aus');
    expect(el.getAttribute('role')).toBe('alert');
    expect(el.nextElementSibling!.id).toBe('pbBanner');
  });
  it('ON, an error or a strange answer: nothing is shown; the question is asked at most every 30 s', async () => {
    for (const a of [{ an: true }, 'fehler', { an: 'nein' }, {}]) {
      const { el, app, fragen } = await lauf(a);
      expect(el.hidden, JSON.stringify(a)).toBe(true);
      app._renderBoard();
      app._renderBoard();
      expect(fragen()).toBe(1);
    }
  });
  it('the note follows a switch: shown after an OFF answer, hidden again when the next answer says ON', async () => {
    const { win, app, el } = await lauf({ an: false });
    expect(el.hidden).toBe(false);
    app._board.standPflichtAt = 0;
    app._api = async () => ({ ok: true, json: async () => ({ success: true, data: { an: true } }) });
    app._renderBoard();
    await new Promise((r) => setTimeout(r, 10));
    expect(win.document.getElementById('pbStandPflicht').hidden).toBe(true);
  });
  it('the stylesheet: red from the board variables, hidden really hides', () => {
    const css = pub('board.css');
    expect(css).toMatch(/\.pb-standpflicht-aus \{[^}]*var\(--pb-bad\)/);
    expect(css).toMatch(/\.pb-standpflicht-aus\[hidden\] \{\s*display: none;/);
  });
});

// ─── Rollback at today's live reader ───────────────────────────────────────────────────────────────────────────────────────────────────────
const LIVE = '6741ba954'; // GEPRUEFT_AB of this Gang: the reader the rollback is proven against
const hat = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${LIVE}^{commit}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
let TMP = '';
const REPO = join(__dirname, '..');
const TASK = '3f2a91c0-1111-4111-8111-000000000001';

describe.skipIf(!hat)(`rollback at the live reader ${LIVE}: option → picture and the note on a click`, () => {
  let storeAlt: typeof import('../src/board/board-store.js');
  beforeAll(async () => {
    TMP = mkdtempSync(join(tmpdir(), 'board-rueckweg-'));
    const src = execFileSync('git', ['show', `${LIVE}:src/board/board-store.ts`], { encoding: 'utf8' })
      .replace(/from '\.\//g, `from '${REPO}/src/board/`)
      .replace(/from '\.\.\//g, `from '${REPO}/src/`);
    writeFileSync(join(TMP, 'alt-board-store.ts'), src);
    storeAlt = await import(/* @vite-ignore */ join(TMP, 'alt-board-store.ts'));
  });
  afterAll(() => rmSync(TMP, { recursive: true, force: true }));
  it('a decision with `optionen[].bilder` and `ohneOption`, and a click with `nachpruefung`: all entries stay, the new fields fall away', () => {
    const dir = mkdtempSync(join(tmpdir(), 'n5n6-rueck-'));
    try {
      const neu = new StoreNeu(dir, { now: () => new Date('2026-12-04T21:00:00Z') });
      const autor = { session: 'aaaaaaaa-1111-4111-8111-111111111111', name: 'welt-w2' };
      const q = neu.append({
        task: TASK,
        station: 'entscheidung',
        text: 'Welche Farbe?',
        autor,
        refs: [
          { art: 'datei', host: 'h', pfad: '/x/a.png', kopie: kopie(1) },
          { art: 'datei', host: 'h', pfad: '/x/b.png', kopie: kopie(2) },
        ],
        entscheidung: {
          optionen: [
            { key: 'a', text: 'Blau', bilder: [kopie(1).id] },
            { key: 'b', text: 'Rot' },
          ],
          ohneOption: [kopie(2).id],
        },
      } as never).entry;
      neu.append({
        task: TASK,
        station: 'entschieden',
        text: 'a',
        ref: q.id,
        wahl: { option: 'a', text: 'Blau' },
        nachpruefung: { grund: 'stand-fehlt' },
        autor: null,
        klick: { quelle: 'browser-ui' },
      } as never);
      const alte = new storeAlt.BoardStore(dir).read(TASK) as unknown as {
        station: string;
        refs: unknown[];
        entscheidung?: { optionen: Record<string, unknown>[]; ohneOption?: unknown };
        nachpruefung?: unknown;
      }[];
      expect(alte).toHaveLength(2);
      expect(alte[0].entscheidung!.optionen).toHaveLength(2);
      expect(alte[0].entscheidung!.optionen[0].bilder).toBeUndefined();
      expect(alte[0].entscheidung!.ohneOption).toBeUndefined();
      expect(alte[0].refs).toHaveLength(2);
      expect(alte[1].nachpruefung).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
