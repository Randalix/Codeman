/**
 * @fileoverview Level maps: the check of foreign JSON (`pruefeLevelkarte`) and the browser's map maths
 * (welt→px, m→xz, xz→m). Fixtures are small copies of L01 and L07 (test/fixtures/levelkarten).
 */
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { pruefeLevelkarte, type LevelkarteDaten } from '../src/board/board-levelkarte.js';

const fx = (lv: string, f: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/levelkarten/${lv}/${f}`, import.meta.url), 'utf8'));
const read = (f: string) => readFileSync(new URL(`../src/web/public/${f}`, import.meta.url), 'utf-8');

function ok(raw: unknown, tr?: unknown): LevelkarteDaten {
  const k = pruefeLevelkarte(raw, tr);
  if ('error' in k) throw new Error(k.error);
  return k;
}

function browser() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const win = dom.window as any;
  win.eval(
    `class CodemanApp {}\n${read('board-ui.js')}\n${read('board-media-ui.js')}\n${read('board-levelkarte-ui.js')}`
  );
  return win;
}

describe('pruefeLevelkarte', () => {
  it('keeps the whitelist of a real map and thins the route to about 10 m', () => {
    const k = ok(fx('L01', 'L01.json'), fx('L01', 'transform.json'));
    expect(k.level).toBe(1);
    expect(k.objective).toBe('REACH');
    expect(k.platzhalter).toBe(false);
    expect(k.route[0][0]).toBe(0);
    expect(k.route.length).toBeGreaterThan(10);
    expect(k.tunnel[0].id).toBe('all.hw.h3t.t1');
    // Real ids carry a "#" (all.dd.exit#1): they must survive.
    expect(k.bruecken.map((b) => b.id)).toContain('all.dd.exit#1');
    expect(k.choreo_abschnitte[0]).toEqual({
      id: 'l1_puls_a',
      m_from: 198,
      m_to: 378,
      start_xz: [-715.4, -418.1],
      cars: 2,
    });
    expect(k.roads_json_md5).toBe('70e80f0eebeb1f10182ea3eabb5c888a');
    expect(Object.keys(k).sort()).toEqual(
      [
        'level',
        'objective',
        'platzhalter',
        'route_length_m',
        'bild',
        'welt',
        'route',
        'start',
        'ziel',
        'tunnel',
        'bruecken',
        'sperren',
        'kurvenfenster',
        'choreo_abschnitte',
        'kartenversion',
        'roads_json_md5',
      ].sort()
    );
  });

  it('drops unknown fields, an unknown objective and keeps platzhalter', () => {
    const raw = { ...fx('L07', 'L07.json'), objective: 'unbekannt', geheim: 'x', luecken: 'y' };
    const k = ok(raw, { ...fx('L07', 'transform.json'), platzhalter: true });
    expect(k.objective).toBeUndefined();
    expect(k.platzhalter).toBe(true);
    expect(JSON.stringify(k)).not.toContain('geheim');
    expect(k.sperren[0]).toEqual({ id: 'l7_sperre', form: 'vollsperre', m: 455, xz: [-190.1, 912.3] });
  });

  it('drops elements with non-finite numbers or bad ids, not the map', () => {
    const raw = fx('L07', 'L07.json');
    raw.sperren.push(
      { id: 'x', form: 'a', m: Infinity, xz: [1, 2] },
      { id: 'a'.repeat(61), form: 'a', m: 1, xz: [1, 2] }
    );
    raw.sperren.push({ id: 'bad id', form: 'a', m: 1, xz: [1, 2] }, { id: 'ok', form: 'a', m: 1, xz: [1, 'x'] });
    raw.kurvenfenster.push({ m_from: 'a', m_to: 2 }, { m_from: NaN, m_to: 2 });
    raw.tunnel.push({
      id: 'z',
      road: 'r',
      polyline: [
        [1, 2],
        [3, null],
      ],
    });
    const k2 = ok(raw);
    expect(k2.sperren.map((s) => s.id)).toEqual(['l7_sperre']);
    expect(k2.kurvenfenster.length).toBe(4);
    expect(k2.tunnel.map((t) => t.id)).not.toContain('z');
  });

  it('bounds lists, polylines and the raw route', () => {
    const raw = fx('L07', 'L07.json');
    raw.choreo_abschnitte = Array.from({ length: 80 }, (_, i) => ({
      id: `a${i}`,
      m_from: 1,
      m_to: 2,
      start_xz: [0, 0],
      cars: 1,
    }));
    raw.tunnel = [{ id: 't', road: 'r', polyline: Array.from({ length: 2001 }, (_, i) => [i, i]) }];
    const k = ok(raw);
    expect(k.choreo_abschnitte.length).toBe(64);
    expect(k.tunnel.length).toBe(0);
    const lang = fx('L07', 'L07.json');
    lang.route_m_xzy.punkte = Array.from({ length: 40_001 }, (_, i) => [i, 0, 0, 0]);
    expect(pruefeLevelkarte(lang)).toEqual({ error: 'route zu lang' });
    // thinned beyond 5000 points (a 60 km route): an error, never a silent cut
    const lang2 = fx('L07', 'L07.json');
    lang2.route_m_xzy.punkte = Array.from({ length: 39_000 }, (_, i) => [i * 10, 0, 0, 0]);
    expect(pruefeLevelkarte(lang2)).toEqual({ error: 'route zu lang' });
  });

  it('lets transform.json win and cleans stand_hinweis', () => {
    const tr = {
      ...fx('L01', 'transform.json'),
      px_per_m: 3,
      y_offset_px: 7,
      kartenversion: { stand_hinweis: `vorlaeufig\u0007${'x'.repeat(300)}` },
    };
    const k = ok(fx('L01', 'L01.json'), tr);
    expect(k.bild.px_per_m).toBe(3);
    expect(k.bild.y_offset_px).toBe(7);
    expect(k.kartenversion.stand_hinweis.length).toBe(200);
    expect([...k.kartenversion.stand_hinweis].some((c) => c.charCodeAt(0) < 32)).toBe(false);
  });

  it('refuses a map without scale or route', () => {
    expect(pruefeLevelkarte({})).toEqual({ error: 'karte unvollstaendig' });
    expect(pruefeLevelkarte('x')).toEqual({ error: 'karte ungueltig' });
    const raw = fx('L01', 'L01.json');
    delete raw.route_m_xzy;
    expect(pruefeLevelkarte(raw)).toEqual({ error: 'route fehlt' });
  });
});

describe('map maths in the browser', () => {
  for (const lv of ['L01', 'L07']) {
    it(`${lv}: start and goal land on their picture pixel (±2 px)`, () => {
      const win = browser();
      const raw = fx(lv, `${lv}.json`);
      const k = ok(raw, fx(lv, 'transform.json'));
      for (const art of ['start', 'ziel'] as const) {
        const [px, py] = win.boardLkWeltZuPx(k, ...k[art]!.xz);
        const [ex, ey] = raw.pruefung_start_ziel[art].bild_px;
        expect(Math.abs(px - ex)).toBeLessThanOrEqual(2);
        expect(Math.abs(py - ey)).toBeLessThanOrEqual(2);
      }
      expect(k.bild.y_offset_px).not.toBe(0);
    });
  }
  it('uses a scale other than 1.25 (L07: 2 px/m)', () => {
    expect(ok(fx('L07', 'L07.json'), fx('L07', 'transform.json')).bild.px_per_m).toBe(2);
  });

  it('m → xz interpolates on the route, xz → m snaps within 40 m only', () => {
    const win = browser();
    const k = {
      route: [
        [0, 0, 0],
        [10, 10, 0],
        [20, 10, 10],
      ],
    };
    expect(win.boardLkMZuXz(k, 5)).toEqual([5, 0]);
    expect(win.boardLkMZuXz(k, 15)).toEqual([10, 5]);
    expect(win.boardLkMZuXz(k, -3)).toEqual([0, 0]);
    expect(win.boardLkMZuXz(k, 99)).toEqual([10, 10]);
    expect(win.boardLkMZuXz({ route: [] }, 1)).toBeNull();
    expect(win.boardLkXzZuM(k, 5, 3)).toBeCloseTo(5, 5);
    expect(win.boardLkXzZuM(k, 10, 8)).toBeCloseTo(18, 5);
    expect(win.boardLkXzZuM(k, 5, -39)).toBeCloseTo(5, 5);
    expect(win.boardLkXzZuM(k, 5, -41)).toBeNull();
    expect(win.boardLkXzZuM(k, NaN, 0)).toBeNull();
  });
});

describe('shared zoom helper on the map', () => {
  it('double click and wheel zoom the map element, the "+/−/◻" buttons too, and it stays inside 1…max', () => {
    const win = browser();
    const doc = win.document as Document;
    const k = pruefeLevelkarte(fx('L07', 'L07.json'), fx('L07', 'transform.json')) as LevelkarteDaten;
    const el = win.boardLevelkarteEl({ karte: { ...k, lv: 'L07' }, bildUrl: '/b.png' }) as HTMLElement;
    doc.body.append(el);
    const stage = el.querySelector('.pb-lk-stage') as HTMLElement;
    const zoom = el.querySelector('.pb-lk-zoom') as HTMLElement;
    stage.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true, clientX: 0, clientY: 0 }));
    expect(zoom.style.transform).toContain('scale(2.5)');
    expect(stage.classList.contains('zoom')).toBe(true);
    stage.dispatchEvent(new win.MouseEvent('dblclick', { bubbles: true }));
    expect(zoom.style.transform).toBe('');
    stage.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 }));
    expect(zoom.style.transform).toContain('scale(1.25)');
    for (let i = 0; i < 20; i++)
      stage.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 }));
    expect(zoom.style.transform).toContain('scale(6)');
    (el.querySelector('.pb-lk-zk[title="Ganze Strecke"]') as HTMLElement).click();
    expect(zoom.style.transform).toBe('');
  });
});
