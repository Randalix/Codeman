/**
 * @fileoverview Level map routes: the address check, the switch (absolute path only), bounded probing (an
 * unanswering folder is 503, never "missing"), real-path confinement, size limits, the whitelist, the PNG
 * (type, nosniff, ETag, 304, range) and that there is no SVG route.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const probe = vi.hoisted(() => ({ unknown: null as string | null }));
vi.mock('../../src/utils/bounded-path-probe.js', async (orig) => {
  const m = await orig<typeof import('../../src/utils/bounded-path-probe.js')>();
  return {
    ...m,
    probePathKind: async (p: string, o?: unknown) =>
      probe.unknown && p.includes(probe.unknown) ? 'unknown' : m.probePathKind(p, o as never),
  };
});

import { registerBoardLevelkarteRoutes } from '../../src/web/routes/board-levelkarte-routes.js';

const FX = new URL('../fixtures/levelkarten/', import.meta.url).pathname;

describe('level map routes', () => {
  let app: FastifyInstance;
  let root: string;
  let wert: string | undefined;
  beforeEach(async () => {
    probe.unknown = null;
    root = mkdtempSync(join(tmpdir(), 'lk-'));
    cpSync(FX, root, { recursive: true });
    wert = root;
    app = Fastify();
    registerBoardLevelkarteRoutes(app, { levelkarten: () => wert });
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });

  it('serves the checked map of a level', async () => {
    const r = await get('/api/board/levelkarte/L07');
    expect(r.statusCode).toBe(200);
    const k = r.json();
    expect(k.lv).toBe('L07');
    expect(k.bild.px_per_m).toBe(2);
    expect(k.objective).toBe('SHAKE');
    expect(k.route[0]).toEqual([0, 242.19, 865]);
  });

  it.each(['L1', 'L001', 'l01', 'LAB', '..%2Fx', '..%2FL01'])('refuses the address %s with 400', async (lv) => {
    expect((await get(`/api/board/levelkarte/${lv}`)).statusCode).toBe(400);
    expect((await get(`/api/board/levelkarte/${lv}/bild`)).statusCode).toBe(400);
  });

  it('never resolves a dot-dot address (the router itself answers 404 for %2e%2e)', async () => {
    for (const u of [
      '/api/board/levelkarte/%2e%2e',
      '/api/board/levelkarte/%2e%2e/bild',
      '/api/board/levelkarte/../L01',
    ]) {
      const c = (await get(u)).statusCode;
      expect([400, 404]).toContain(c);
    }
  });

  it('is off without an absolute folder', async () => {
    for (const v of [undefined, '', 'relativ/pfad', '  ']) {
      wert = v;
      const r = await get('/api/board/levelkarte/L01');
      expect(r.statusCode).toBe(404);
      expect(r.json()).toEqual({ error: 'levelkarten aus' });
      expect((await get('/api/board/levelkarte/L01/bild')).statusCode).toBe(404);
    }
  });

  it('answers 404 "karte fehlt" for a missing map and a missing folder', async () => {
    const r = await get('/api/board/levelkarte/L11');
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: 'karte fehlt', lv: 'L11' });
    wert = join(root, 'gibt-es-nicht');
    expect((await get('/api/board/levelkarte/L01')).json().error).toBe('karte fehlt');
  });

  it('answers 503, never "missing", when the folder does not answer', async () => {
    probe.unknown = root;
    const r = await get('/api/board/levelkarte/L01');
    expect(r.statusCode).toBe(503);
    expect(r.json()).toEqual({ error: 'levelkarten nicht lesbar' });
    expect((await get('/api/board/levelkarte/L01/bild')).statusCode).toBe(503);
    probe.unknown = null;
    probe.unknown = join(root, 'L01');
    expect((await get('/api/board/levelkarte/L01')).statusCode).toBe(503);
    expect((await get('/api/board/levelkarte/L07')).statusCode).toBe(200);
  });

  it('rejects a folder or file that is a link to outside the maps folder', async () => {
    const aussen = mkdtempSync(join(tmpdir(), 'lk-aussen-'));
    try {
      cpSync(join(FX, 'L01'), join(aussen, 'L01'), { recursive: true });
      symlinkSync(join(aussen, 'L01'), join(root, 'L02'));
      const a = await get('/api/board/levelkarte/L02');
      expect(a.statusCode).toBe(404);
      expect(a.body).not.toContain('route');
      // a single file linking out
      mkdirSync(join(root, 'L03'));
      symlinkSync(join(aussen, 'L01', 'L01.json'), join(root, 'L03', 'L03.json'));
      expect((await get('/api/board/levelkarte/L03')).statusCode).toBe(404);
      symlinkSync(join(aussen, 'L01', 'L01.png'), join(root, 'L03', 'L03.png'));
      expect((await get('/api/board/levelkarte/L03/bild')).statusCode).toBe(404);
    } finally {
      rmSync(aussen, { recursive: true, force: true });
    }
  });

  it('refuses a file that is too big before parsing it', async () => {
    writeFileSync(join(root, 'L01', 'L01.json'), `{"x":"${'a'.repeat(2 * 1024 * 1024)}"}`);
    const r = await get('/api/board/levelkarte/L01');
    expect(r.statusCode).toBe(413);
    expect(r.json()).toEqual({ error: 'zu gross' });
    writeFileSync(join(root, 'L07', 'transform.json'), `{"x":"${'a'.repeat(70 * 1024)}"}`);
    expect((await get('/api/board/levelkarte/L07')).statusCode).toBe(413);
  });

  it('answers 422 for a file that is not a map', async () => {
    writeFileSync(join(root, 'L01', 'L01.json'), 'kein json');
    expect((await get('/api/board/levelkarte/L01')).statusCode).toBe(422);
    writeFileSync(join(root, 'L01', 'L01.json'), '{"level":1}');
    expect((await get('/api/board/levelkarte/L01')).statusCode).toBe(422);
  });

  it('works without a transform.json (the map file carries the same numbers)', async () => {
    rmSync(join(root, 'L01', 'transform.json'));
    const r = await get('/api/board/levelkarte/L01');
    expect(r.statusCode).toBe(200);
    expect(r.json().bild.px_per_m).toBe(1.25);
  });

  it('serves the PNG with type, nosniff and an ETag, and 304 for the same tag', async () => {
    const r = await get('/api/board/levelkarte/L01/bild');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const etag = String(r.headers.etag);
    expect(etag).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    expect(r.rawPayload.equals(readFileSync(join(root, 'L01', 'L01.png')))).toBe(true);
    const again = await get('/api/board/levelkarte/L01/bild', { 'if-none-match': etag });
    expect(again.statusCode).toBe(304);
    const teil = await get('/api/board/levelkarte/L01/bild', { range: 'bytes=0-7' });
    expect(teil.statusCode).toBe(206);
    expect(teil.rawPayload.length).toBe(8);
  });

  it('has no SVG route and never serves the SVG', async () => {
    writeFileSync(join(root, 'L01', 'L01.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    for (const u of ['/api/board/levelkarte/L01/svg', '/api/board/levelkarte/L01/L01.svg']) {
      const r = await get(u);
      expect(r.statusCode).toBe(404);
      expect(r.body).not.toContain('<script>');
    }
    // "L01.svg" is no level address at all
    const r = await get('/api/board/levelkarte/L01.svg');
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toContain('<script>');
  });

  it('the PNG limit of 15 MB applies', async () => {
    writeFileSync(join(root, 'L01', 'L01.png'), Buffer.alloc(15 * 1024 * 1024 + 1));
    expect((await get('/api/board/levelkarte/L01/bild')).statusCode).toBe(413);
  });
});
