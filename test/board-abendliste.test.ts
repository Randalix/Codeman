/**
 * @fileoverview The evening list (src/board/board-abendliste.ts) with a fixed, injected clock,
 * no timers and no real push: one list per day over all projects, none on a day without clicks,
 * one catch-up after a restart, off with null, a bad time falls back to 21:00 with a warning,
 * and a copy for the coordinator's mailbox.
 */
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BoardStore } from '../src/board/board-store.js';
import { abendTitel } from '../src/board/board-wiring.js';
import {
  ABENDLISTE_EVENT,
  Abendliste,
  formatListe,
  herkunftKurz,
  letzteFaelligkeit,
  parseAbendzeit,
  sammleKlicks,
} from '../src/board/board-abendliste.js';
import type { BoardConfig } from '../src/board/tw-source.js';

const A = '3f2a91c0-1111-4111-8111-000000000001';
const B = '8c41d2e7-2222-4222-8222-000000000002';
const C = '9d52e3f8-3333-4333-8333-000000000003';
const KOORD_NEON = 'kkkkkkkk-neon';
const KOORD_X = 'kkkkkkkk-x';

/** Local wall-clock time, so the test holds in any server timezone. */
const at = (d: string, hm: string) => {
  const [y, m, day] = d.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  return new Date(y, m - 1, day, h, mi, 0, 0);
};

describe('abendliste', () => {
  let dir: string;
  let store: BoardStore;
  let clock: Date;
  let cfg: BoardConfig | null;
  let pushes: Array<{ event: string; data: Record<string, unknown> }>;
  let posts: Array<{ to: string; text: string }>;
  let warns: string[];
  let list: Abendliste;
  const titles: Record<string, string> = { [A]: 'Kegel-Ringe', [B]: 'L7 Kurve', [C]: 'Ampel' };

  /** A click entry written straight into a card's protocol, with a chosen time. */
  const click = (
    task: string,
    station: 'abnahme' | 'nachbessern',
    when: Date,
    klick: { quelle: 'browser-ui' | 'api'; weg?: 'domain' | 'lokal' },
    projekt = 'neon'
  ) => {
    const { entry } = store.append({
      task,
      station,
      text: station === 'abnahme' ? 'Board-Abnahme' : 'zu bunt',
      autor: null,
      ort: 'Board',
      klick,
      projekt,
    });
    // append stamps the store's clock; move the line to the wanted time
    const file = join(dir, 'projekte', projekt, 'karten', `${task}.jsonl`);
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const last = JSON.parse(lines[lines.length - 1]);
    last.ts = when.toISOString();
    lines[lines.length - 1] = JSON.stringify(last);
    writeFileSync(file, lines.join('\n') + '\n');
    store = new BoardStore(dir);
    list = build();
    return entry;
  };

  const build = () =>
    new Abendliste({
      store,
      config: () => cfg,
      titel: (t) => titles[t] ?? '',
      koordinatorId: (p) => (p === 'neon' ? KOORD_NEON : p === 'x' ? KOORD_X : null),
      post: (to, text) => void posts.push({ to, text }),
      push: (event, data) => void pushes.push({ event, data }),
      root: dir,
      now: () => clock,
      warn: (m) => void warns.push(m),
    });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'board-abend-'));
    store = new BoardStore(dir);
    cfg = {};
    pushes = [];
    posts = [];
    warns = [];
    clock = at('2026-11-29', '20:59');
    list = build();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('parses the time: default, null, valid, invalid', () => {
    expect(parseAbendzeit(undefined)).toEqual({ minuten: 21 * 60 });
    expect(parseAbendzeit(null)).toEqual({ minuten: null });
    expect(parseAbendzeit('07:05')).toEqual({ minuten: 7 * 60 + 5 });
    expect(parseAbendzeit('25:00')).toMatchObject({ minuten: 21 * 60, warnung: expect.stringContaining('21:00') });
    expect(parseAbendzeit('abends')).toMatchObject({ minuten: 21 * 60 });
    expect(parseAbendzeit(2100)).toMatchObject({ minuten: 21 * 60, warnung: expect.any(String) });
  });

  it('due time: today after the time, yesterday before it', () => {
    expect(letzteFaelligkeit(at('2026-11-29', '21:00'), 21 * 60)).toEqual(at('2026-11-29', '21:00'));
    expect(letzteFaelligkeit(at('2026-11-29', '20:59'), 21 * 60)).toEqual(at('2026-11-28', '21:00'));
  });

  it('21:00: one push with every click since the last list, over all projects', () => {
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    click(B, 'abnahme', at('2026-11-29', '12:00'), { quelle: 'browser-ui', weg: 'domain' }, 'x');
    click(C, 'nachbessern', at('2026-11-29', '15:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-29', '21:00');
    const r = list.tick();
    expect(r.art).toBe('gesendet');
    expect(pushes).toHaveLength(1);
    expect(pushes[0].event).toBe(ABENDLISTE_EVENT);
    expect(pushes[0].data.text).toBe('Heute abgenommen: Kegel-Ringe, L7 Kurve · nachgebessert: Ampel');
  });

  it('names the origin only when it was not the UI through the domain (api / lokal / unbekannt)', () => {
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'api', weg: 'lokal' });
    click(B, 'abnahme', at('2026-11-29', '11:00'), { quelle: 'browser-ui', weg: 'lokal' });
    click(C, 'abnahme', at('2026-11-29', '12:00'), { quelle: 'browser-ui' });
    clock = at('2026-11-29', '21:00');
    list.tick();
    const t = String(pushes[0].data.text);
    expect(t).toContain('Kegel-Ringe (direkter API-Aufruf, lokal)');
    expect(t).toContain('L7 Kurve (Oberfläche, lokal)');
    expect(t).toContain('Ampel (Oberfläche, Weg unbekannt)');
    expect(herkunftKurz({ quelle: 'browser-ui', weg: 'domain' })).toBeNull();
  });

  it('a day without clicks sends no push and no mail', () => {
    clock = at('2026-11-29', '21:00');
    expect(list.tick().art).toBe('leer');
    expect(pushes).toEqual([]);
    expect(posts).toEqual([]);
  });

  it('not due before the time; only once per day; the next day sends the new clicks only', () => {
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    // first ever run at 20:59 catches up the 24h before 21:00 of the 28th: the click of the 29th is not in it
    expect(list.tick().art).toBe('leer');
    expect(pushes).toHaveLength(0);
    clock = at('2026-11-29', '21:00');
    expect(list.tick().art).toBe('gesendet');
    expect(pushes).toHaveLength(1);
    clock = at('2026-11-29', '21:01');
    expect(list.tick().art).toBe('nicht-faellig');
    clock = at('2026-11-29', '23:59');
    expect(list.tick().art).toBe('nicht-faellig');
    click(B, 'abnahme', at('2026-11-30', '09:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-30', '21:00');
    list.tick();
    expect(pushes).toHaveLength(2);
    expect(pushes[1].data.text).toBe('Heute abgenommen: L7 Kurve');
  });

  it('restart after 21:00 without a list: caught up exactly once, a click after 21:00 waits for the next list', () => {
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    click(B, 'abnahme', at('2026-11-29', '22:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-29', '23:00'); // server was down at 21:00
    const fresh = build(); // "restart": a new object over the same state file
    expect(fresh.tick().art).toBe('gesendet');
    expect(pushes).toHaveLength(1);
    expect(pushes[0].data.text).toBe('Heute abgenommen: Kegel-Ringe');
    expect(build().tick().art).toBe('nicht-faellig'); // a second restart: no second list
    expect(pushes).toHaveLength(1);
    clock = at('2026-11-30', '21:00');
    build().tick();
    expect(pushes[1].data.text).toBe('Heute abgenommen: L7 Kurve');
  });

  it('abendliste null: never', () => {
    cfg = { abendliste: null };
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-29', '21:30');
    expect(list.tick().art).toBe('aus');
    expect(pushes).toEqual([]);
  });

  it('invalid time: warns once, still runs at 21:00', () => {
    cfg = { abendliste: 'um neun' };
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-29', '20:00');
    list.tick();
    list.tick();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('21:00');
    clock = at('2026-11-29', '21:00');
    expect(list.tick().art).toBe('gesendet');
  });

  it('a configured time other than 21:00 applies, read fresh at every tick', () => {
    cfg = { abendliste: '18:30' };
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-29', '18:30');
    expect(list.tick().art).toBe('gesendet');
  });

  it('copies the list to each project coordinator once (no coordinator, no mail)', () => {
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' }, 'neon');
    click(C, 'nachbessern', at('2026-11-29', '11:00'), { quelle: 'browser-ui', weg: 'domain' }, 'neon');
    click(B, 'abnahme', at('2026-11-29', '12:00'), { quelle: 'browser-ui', weg: 'domain' }, 'x');
    clock = at('2026-11-29', '21:00');
    list.tick();
    expect(posts.map((p) => p.to).sort()).toEqual([KOORD_NEON, KOORD_X].sort());
    for (const p of posts) expect(p.text).toBe(`[Board-Abendliste] ${String(pushes[0].data.text)}`);
  });

  it('a project without a coordinator gets no mail, the push still goes', () => {
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' }, '_ohne');
    clock = at('2026-11-29', '21:00');
    list.tick();
    expect(posts).toEqual([]);
    expect(pushes).toHaveLength(1);
  });

  it('the extension place: extra lines are asked only on a day with clicks', () => {
    const asked: number[] = [];
    const l = new Abendliste({
      store,
      config: () => cfg,
      titel: () => 'X',
      koordinatorId: () => null,
      post: () => undefined,
      push: (e, d) => void pushes.push({ event: e, data: d }),
      root: dir,
      now: () => clock,
      zusatz: [() => (asked.push(1), 'ins Wiki geschrieben: –')],
    });
    clock = at('2026-11-29', '21:00');
    l.tick();
    expect(asked).toEqual([]);
    click(A, 'abnahme', at('2026-11-30', '09:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-30', '21:00');
    l.tick();
    expect(String(pushes[0].data.text)).toMatch(/ · ins Wiki geschrieben: –$/);
  });

  it('a broken state file counts as no list yet; a failing push does not stop the mails', () => {
    writeFileSync(join(dir, 'abendliste.json'), '{nope');
    expect(list.letzte()).toBeNull();
    click(A, 'abnahme', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    const l = new Abendliste({
      store,
      config: () => cfg,
      titel: () => 'X',
      koordinatorId: () => KOORD_NEON,
      post: (to, text) => void posts.push({ to, text }),
      push: () => {
        throw new Error('push down');
      },
      root: dir,
      now: () => clock,
    });
    clock = at('2026-11-29', '21:00');
    expect(l.tick().art).toBe('gesendet');
    expect(posts).toHaveLength(1);
  });

  it('formatListe: only nachbessern reads "Heute nachgebessert"', () => {
    const k = {
      task: A,
      art: 'nachbessern' as const,
      ts: 'x',
      quelle: 'browser-ui' as const,
      weg: 'domain' as const,
      projekt: 'neon',
    };
    expect(formatListe([k], () => 'T')).toBe('Heute nachgebessert: T');
  });

  it('Prüfpunkte W2: a point sent back is in the list ("Prüfpunkt zurück: T P2"); ok verdicts are not', () => {
    const k = {
      task: A,
      art: 'pruefpunkt' as const,
      punkt: 'p2',
      ts: 'x',
      quelle: 'browser-ui' as const,
      weg: 'domain' as const,
      projekt: 'neon',
    };
    expect(formatListe([k], () => 'Kegel')).toBe('Heute Prüfpunkt zurück: Kegel P2');
    expect(formatListe([{ ...k, weg: 'lokal' as const }], () => 'Kegel')).toMatch(
      /^Heute Prüfpunkt zurück: Kegel P2 \(/
    );
    const d = mkdtempSync(join(tmpdir(), 'abend-pruef-'));
    try {
      const st = new BoardStore(d);
      const { entry: beleg } = st.append({ task: A, station: 'beleg', text: 'E', autor: { session: 's', name: 'w' } });
      for (const wert of ['ok', 'nachbessern'] as const)
        st.append({
          task: A,
          station: 'urteil',
          text: `p2 ${wert}`,
          autor: null,
          ref: beleg.id,
          urteil: { punkt: 'p2', wert },
          klick: { quelle: 'browser-ui', weg: 'domain' },
        });
      const got = sammleKlicks(st, new Date(0), new Date(Date.now() + 60_000));
      expect(got).toEqual([expect.objectContaining({ task: A, art: 'pruefpunkt', punkt: 'p2' })]);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('K3: a list caught up over several days says "Seit <Datum>", not "Heute"', () => {
    click(A, 'abnahme', at('2026-11-27', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-27', '21:00');
    list.tick(); // list of the 27th sent
    click(B, 'abnahme', at('2026-11-28', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    click(C, 'nachbessern', at('2026-11-29', '10:00'), { quelle: 'browser-ui', weg: 'domain' });
    clock = at('2026-11-30', '21:30'); // server was down for three days
    pushes.length = 0;
    list.tick();
    expect(pushes).toHaveLength(1);
    expect(pushes[0].data.text).toBe('Seit 27.11. abgenommen: L7 Kurve · nachgebessert: Ampel');
  });
});

describe('abendTitel (Nachprüfung N1: titles once Taskwarrior is off)', () => {
  const K = '44444444-4444-4444-8444-444444444444';
  const mk = (entries: Record<string, unknown>[], title: string) => ({
    store: { read: () => entries } as never,
    service: { cardNow: () => ({ card: { twMissing: true, title }, entries }) } as never,
  });
  it('trusts a head from the import or from Joe, marks an agent head', () => {
    const kopf = { station: 'karte', karte: { titel: 'Kran baut' } };
    expect(abendTitel(mk([{ ...kopf, autor: { session: 'tw-import', name: 'Import' } }], 'Kran baut'), K)).toBe(
      'Kran baut'
    );
    expect(abendTitel(mk([{ ...kopf, autor: null }], 'Kran baut'), K)).toBe('Kran baut');
    expect(abendTitel(mk([{ ...kopf, autor: { session: 'a', name: 'w1' } }], 'Kran baut'), K)).toBe(
      'Kran baut (Titel vom Agenten)'
    );
  });
  it("trusts Joe's plan; marks a bare agent title; nothing for the uuid fallback", () => {
    expect(abendTitel(mk([{ station: 'plan' }], 'Plan A'), K)).toBe('Plan A');
    expect(abendTitel(mk([{ station: 'notiz' }], 'eigener'), K)).toBe('eigener (Titel vom Agenten)');
    expect(abendTitel(mk([], 'Task 44444444'), K)).toBe('');
  });
});
