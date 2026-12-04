/**
 * @fileoverview Joe's pictures (POST /api/board/:task/joe-bild and `bilder` on klick/kommentar):
 * magic bytes decide, metadata is stripped, a session never uploads, ids are card- and origin-bound,
 * the entry carries kopie refs the existing copy route serves, the mailbox line names the paths.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyMultipart from '@fastify/multipart';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { registerBoardRoutes } from '../../src/web/routes/board-routes.js';
import { BoardStore, MAX_KARTE_BYTES } from '../../src/board/board-store.js';
import { BoardService } from '../../src/board/board-service.js';
import { TwSource } from '../../src/board/tw-source.js';
import { sessionView } from '../../src/board/board-wiring.js';
import { formatListe, sammleKlicks } from '../../src/board/board-abendliste.js';
import { agentInbox } from '../../src/web/agent-inbox.js';
import { installRouteErrorHandler } from '../../src/web/route-error-handler.js';
import { multipartFile } from '../../src/cli-agent-board.js';
import { createMockRouteContext } from '../mocks/index.js';
import { GPS_TEXT, jpegWithMeta, pngPlain, pngWithMeta, webpWithMeta } from '../board-bild-fixtures.js';

const AGENT = 'aaaaaaaa-1111-4111-8111-111111111111';
const T1 = '3f2a91c0-1111-4111-8111-000000000001';
const T2 = '8c41d2e7-2222-4222-8222-000000000002';
const asAgent = { 'x-codeman-parent-session': AGENT };
const asUi = { 'x-codeman-board-ui': '1', 'sec-fetch-site': 'same-origin', 'user-agent': 'TestBrowser/1' };

/** One file as multipart, field `bild` (a picture from Joe's browser). */
function bildPart(name: string, mime: string, data: Buffer, field = 'bild') {
  const boundary = `----t-${randomBytes(8).toString('hex')}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`
  );
  return {
    payload: Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)]),
    'content-type': `multipart/form-data; boundary=${boundary}`,
  };
}

describe('Joe pictures', () => {
  let app: FastifyInstance;
  let dir: string;
  let store: BoardStore;
  let service: BoardService;
  let clock: { t: number };
  const nudges: string[] = [];

  beforeEach(async () => {
    agentInbox.resetForTests();
    dir = mkdtempSync(join(tmpdir(), 'board-joebild-'));
    app = Fastify({ logger: false });
    await app.register(fastifyMultipart);
    const ctx = createMockRouteContext({ sessionId: AGENT });
    (ctx.sessions.get(AGENT) as unknown as { name: string }).name = 'welt-w2';
    store = new BoardStore(dir);
    clock = { t: Date.parse('2026-11-29T10:00:00Z') };
    const tasks = [
      { uuid: T1, description: 'Kegel-Ringe', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
      { uuid: T2, description: 'Ampel', project: 'neon.welt', tags: ['problem'], owner: 'welt-w2' },
    ];
    const tw = new TwSource({
      loadConfig: () => ({ taskwarrior: { argv: ['/fake'] } }),
      now: () => clock.t,
      exec: async () => ({ code: 0, stdout: JSON.stringify({ ok: true, ergebnis: tasks }), stderr: '' }),
    });
    service = new BoardService(store, tw, () => [...ctx.sessions.values()].map((x) => sessionView(x as never)));
    registerBoardRoutes(app, ctx as never, {
      store,
      service,
      nudger: { schedule: (id: string) => void nudges.push(id) } as never,
      koordinator: () => null,
    });
    installRouteErrorHandler(app);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const upload = (
    data: Buffer,
    o: { task?: string; headers?: Record<string, string>; name?: string; mime?: string; field?: string } = {}
  ) => {
    const m = bildPart(o.name ?? 'foto.png', o.mime ?? 'image/png', data, o.field);
    return app.inject({
      method: 'POST',
      url: `/api/board/${o.task ?? T1}/joe-bild`,
      payload: m.payload,
      headers: { ...(o.headers ?? asUi), 'content-type': m['content-type'] },
    });
  };
  const filesOf = (task = T1) => {
    try {
      return readdirSync(join(dir, 'projekte', '_ohne', 'dateien', task));
    } catch {
      return [];
    }
  };
  /** The id of the approval request a click answers (a click names the one on screen). */
  let open = '';
  /** A card with an open approval request (as the agent writes it). */
  const openRequest = async () => {
    const e = (station: string, text: string, refs: unknown[] = []) =>
      app.inject({
        method: 'POST',
        url: `/api/board/${T1}/eintrag`,
        headers: asAgent,
        payload: { station, text, refs },
      });
    await e('ursache', 'U');
    await e('befund', 'B');
    await e('fix', 'F', [{ art: 'commit', sha: '9e1f2a7' }]);
    await e('beleg', 'E', [{ art: 'datei', host: 'albus', pfad: '/x/a.mp4' }]);
    const m = multipartFile('l6.png', 'image/png', pngPlain());
    const k = (
      await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/kopie`,
        payload: m.body,
        headers: { ...asAgent, 'content-type': m.contentType },
      })
    ).json().data.kopie;
    const a = await app.inject({
      method: 'POST',
      url: `/api/board/${T1}/anfrage`,
      headers: asAgent,
      payload: {
        aenderung: 'Kegel ohne Ringe',
        frage: 'Sind die Ringe weg?',
        refs: [{ art: 'datei', host: 'h', pfad: '/x/l6.png', kopie: k }],
        ohneStand: { grund: 'Test ohne Code' },
        pruefpunkte: [{ text: 'Sind die Ringe am Kegel weg?', bilder: [k.id] }],
      },
    });
    expect(a.statusCode).toBe(200);
    open = a.json().data.id as string;
    // Joe's ok on the check point (store, no click budget): these tests are about the pictures.
    store.append({
      task: T1,
      station: 'urteil',
      text: 'p1 ok',
      autor: null,
      ort: 'Board',
      ref: open,
      urteil: { punkt: 'p1', wert: 'ok' },
      klick: { quelle: 'browser-ui', weg: 'domain' },
    });
    return open;
  };
  const klick = (payload: Record<string, unknown>, headers: Record<string, string> = asUi) =>
    app.inject({ method: 'POST', url: `/api/board/${T1}/klick`, headers, payload: { anfrage: open, ...payload } });

  describe('upload', () => {
    it('stores a stripped picture under a uuid only, 0600 in a 0700 folder; answers {id, mime, size}', async () => {
      const res = await upload(jpegWithMeta(), { name: '../../etc/passwd.png', mime: 'text/plain' });
      expect(res.statusCode).toBe(200);
      const d = res.json().data;
      expect(Object.keys(d).sort()).toEqual(['id', 'mime', 'size']);
      expect(d.mime).toBe('image/jpeg'); // the bytes decide, not the name or the declared type
      expect(filesOf()).toEqual([d.id]);
      const path = join(dir, 'projekte', '_ohne', 'dateien', T1, d.id);
      const bytes = readFileSync(path);
      expect(bytes.length).toBe(d.size);
      expect(bytes.includes(GPS_TEXT)).toBe(false);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, 'projekte', '_ohne', 'dateien', T1)).mode & 0o777).toBe(0o700);
    });

    it('strips PNG and WEBP metadata too', async () => {
      for (const [data, mime] of [
        [pngWithMeta(), 'image/png'],
        [webpWithMeta(), 'image/webp'],
      ] as const) {
        const d = (await upload(data)).json().data;
        expect(d.mime).toBe(mime);
        const bytes = readFileSync(join(dir, 'projekte', '_ohne', 'dateien', T1, d.id));
        expect(bytes.includes(GPS_TEXT)).toBe(false);
      }
    });

    it('415 for SVG, GIF, a PNG-named text file; an extension or content type never decides', async () => {
      expect(
        (
          await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), {
            name: 'a.svg',
            mime: 'image/svg+xml',
          })
        ).statusCode
      ).toBe(415);
      expect(
        (await upload(Buffer.from('GIF89a\x01\0\x01\0\0\0\0;'), { name: 'a.gif', mime: 'image/gif' })).statusCode
      ).toBe(415);
      expect(
        (await upload(Buffer.from('<script>alert(1)</script>'), { name: 'a.png', mime: 'image/png' })).statusCode
      ).toBe(415);
      expect((await upload(Buffer.from('%PDF-1.4'), { name: 'a.png', mime: 'image/png' })).statusCode).toBe(415);
      expect(filesOf()).toEqual([]);
    });

    it('422 for a damaged picture (nothing stored); 413 above 10 MB; 400 for the wrong field', async () => {
      const p = pngWithMeta();
      expect((await upload(p.subarray(0, p.length - 5))).statusCode).toBe(422);
      const big = Buffer.concat([pngPlain().subarray(0, 8), Buffer.alloc(11 * 1024 * 1024)]);
      expect((await upload(big)).statusCode).toBe(413);
      expect((await upload(pngPlain(), { field: 'datei' })).statusCode).toBe(400);
      expect(filesOf()).toEqual([]);
    });

    it('a session header is 403, resolvable or not; nothing is stored', async () => {
      expect((await upload(pngPlain(), { headers: asAgent })).statusCode).toBe(403);
      expect((await upload(pngPlain(), { headers: { 'x-codeman-parent-session': 'nobody' } })).statusCode).toBe(403);
      expect(filesOf()).toEqual([]);
    });

    it('card quota: refused with 409 once the card holds 50 MB (as /kopie)', async () => {
      const first = (await upload(pngPlain())).json().data.id;
      writeFileSync(join(dir, 'projekte', '_ohne', 'dateien', T1, first), Buffer.alloc(MAX_KARTE_BYTES));
      const res = await upload(pngPlain());
      expect(res.statusCode).toBe(409);
      expect(filesOf()).toEqual([first]);
    });

    it('rate limited per origin and way (30 per 10 minutes)', async () => {
      let last = 0;
      for (let i = 0; i < 31; i++) last = (await upload(pngPlain())).statusCode;
      expect(last).toBe(429);
    });
  });

  describe('klick with bilder', () => {
    it('rework with pictures: entry refs have the copy shape, the mailbox line names the paths, the copy is served', async () => {
      await openRequest();
      const a = (await upload(jpegWithMeta())).json().data;
      const b = (await upload(pngWithMeta())).json().data;
      const res = await klick({ art: 'nachbessern', text: 'Ringe fehlen noch', ort: 'Board', bilder: [a.id, b.id] });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.bilder).toBe(2);
      const e = store.read(T1).find((x) => x.station === 'nachbessern')!;
      expect(e.refs).toEqual([
        {
          art: 'datei',
          host: expect.any(String),
          pfad: store.anhangPath(T1, a.id),
          kopie: { id: a.id, mime: a.mime, size: a.size },
        },
        {
          art: 'datei',
          host: expect.any(String),
          pfad: store.anhangPath(T1, b.id),
          kopie: { id: b.id, mime: b.mime, size: b.size },
        },
      ]);
      expect(e.klick).toMatchObject({ quelle: 'browser-ui' });
      expect(e.autor).toBeNull();
      // The agent's mailbox line carries the readable paths.
      const lines = agentInbox
        .read(AGENT, { receiver: false })
        .messages.map((m) => m.text)
        .join('\n');
      expect(lines).toContain(`Bilder: ${store.anhangPath(T1, a.id)}, ${store.anhangPath(T1, b.id)}`);
      // The existing copy route and the card's detail show them without a change.
      const get = await app.inject({ method: 'GET', url: `/api/board/${T1}/kopie/${a.id}` });
      expect(get.statusCode).toBe(200);
      expect(get.headers['content-type']).toBe('image/jpeg');
      expect(get.rawPayload.includes(GPS_TEXT)).toBe(false);
      const det = (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data;
      const node = det.flow.nodes.find((n: { id: string }) => n.id === e.id);
      expect(node.refs).toHaveLength(2);
    });

    it("Joe's answer to an approval request (abnahme with anfrage) can carry pictures too", async () => {
      const anfrage = await openRequest();
      const a = (await upload(webpWithMeta())).json().data;
      const res = await klick({ art: 'abnahme', ort: 'Board', anfrage, bilder: [a.id] });
      expect(res.statusCode).toBe(200);
      const e = store.read(T1).find((x) => x.station === 'abnahme')!;
      expect(e.refs[0]).toMatchObject({ art: 'datei', kopie: { id: a.id, mime: 'image/webp' } });
      expect((await app.inject({ method: 'GET', url: `/api/board/${T1}/kopie/${a.id}` })).statusCode).toBe(200);
    });

    it('foreign, unknown, expired, duplicate, too many or non-string ids are 400 and nothing is written', async () => {
      await openRequest();
      const own = (await upload(pngPlain())).json().data.id;
      const onT2 = (await upload(pngPlain(), { task: T2 })).json().data.id;
      const apiUp = (await upload(pngPlain(), { headers: { 'user-agent': 'curl' } })).json().data.id;
      const before = store.read(T1).length;
      const bad = async (bilder: unknown) => {
        const r = await klick({ art: 'nachbessern', text: 'x', ort: 'Board', bilder });
        expect(r.statusCode).toBe(400);
      };
      await bad([onT2]); // another card's picture
      await bad(['11111111-1111-4111-8111-111111111111']); // never uploaded
      await bad([apiUp]); // uploaded from another origin (direct API)
      await bad([own, own]);
      await bad('not-an-array');
      await bad([5]);
      await bad(Array.from({ length: 7 }, () => own));
      expect(store.read(T1).length).toBe(before);
      // The failures consumed nothing: the good id still works.
      expect((await klick({ art: 'nachbessern', text: 'x', ort: 'Board', bilder: [own] })).statusCode).toBe(200);
      // Once named, an id is gone from the map: a second click cannot reuse it.
      const again = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/kommentar`,
        headers: asUi,
        payload: { text: 'y', bilder: [own] },
      });
      expect(again.statusCode).toBe(400);
    });

    it('an id expires after an hour', async () => {
      await openRequest();
      const id = (await upload(pngPlain())).json().data.id;
      const real = Date.now;
      Date.now = () => real() + 3_700_000;
      try {
        expect((await klick({ art: 'nachbessern', text: 'x', ort: 'Board', bilder: [id] })).statusCode).toBe(400);
      } finally {
        Date.now = real;
      }
    });

    it('K2: an expired upload is removed from disk (swept by the next upload or claim)', async () => {
      await openRequest();
      const old = (await upload(pngPlain())).json().data.id;
      expect(filesOf()).toContain(old);
      const real = Date.now;
      Date.now = () => real() + 3_700_000;
      try {
        const fresh = (await upload(pngPlain())).json().data.id;
        expect(filesOf()).toContain(fresh);
        expect(filesOf()).not.toContain(old);
        // A claim of an expired id sweeps too.
        Date.now = () => real() + 2 * 3_700_000;
        expect((await klick({ art: 'nachbessern', text: 'x', ort: 'Board', bilder: [fresh] })).statusCode).toBe(400);
        expect(filesOf()).not.toContain(fresh);
      } finally {
        Date.now = real;
      }
    });

    it('K2: pictures of a click that fails afterwards are removed; named ones stay', async () => {
      const anfrage = await openRequest();
      const a = (await upload(pngPlain())).json().data.id;
      // A stale view (another request id): 409, the upload goes.
      const stale = await klick({ art: 'nachbessern', text: 'x', ort: 'Board', anfrage: 'stale', bilder: [a] });
      expect(stale.statusCode).toBe(409);
      expect(filesOf()).not.toContain(a);
      // The retry with the same id is now 400: the draft is gone, Joe attaches again.
      const b = (await upload(pngPlain())).json().data.id;
      expect((await klick({ art: 'nachbessern', text: 'x', ort: 'Board', anfrage, bilder: [b] })).statusCode).toBe(200);
      expect(filesOf()).toContain(b);
      // Decided already: a second click with a picture is refused before anything is claimed.
      const c = (await upload(pngPlain())).json().data.id;
      const again = await klick({ art: 'abnahme', ort: 'Board', anfrage, bilder: [c] });
      expect(again.statusCode).toBe(409);
      expect(filesOf()).toContain(c); // not claimed yet, still pending until its hour is over
    });

    it('K2: a comment refused after its pictures were claimed removes them', async () => {
      const a = (await upload(pngPlain())).json().data.id;
      // 30 comments per 10 minutes: the 31st is refused with 429 and its picture goes.
      for (let i = 0; i < 30; i++) {
        await app.inject({
          method: 'POST',
          url: `/api/board/${T1}/kommentar`,
          headers: asUi,
          payload: { text: `k${i}` },
        });
      }
      const r = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/kommentar`,
        headers: asUi,
        payload: { text: 'zu viel', bilder: [a] },
      });
      expect(r.statusCode).toBe(429);
      expect(filesOf()).not.toContain(a);
    });

    it('a session cannot click (403), with or without bilder', async () => {
      await openRequest();
      const id = (await upload(pngPlain())).json().data.id;
      expect((await klick({ art: 'nachbessern', text: 'x', bilder: [id] }, asAgent)).statusCode).toBe(403);
    });

    it('without bilder a click is as before (no refs)', async () => {
      await openRequest();
      expect((await klick({ art: 'nachbessern', text: 'nochmal', ort: 'Board' })).statusCode).toBe(200);
      expect(store.read(T1).find((x) => x.station === 'nachbessern')!.refs).toEqual([]);
    });

    it('the evening list shows "(N Bild/er)" beside the click and its origin', async () => {
      await openRequest();
      const a = (await upload(pngPlain())).json().data.id;
      const b = (await upload(pngPlain())).json().data.id;
      await klick({ art: 'nachbessern', text: 'x', ort: 'Board', bilder: [a, b] });
      const klicks = sammleKlicks(store, new Date(0), new Date(Date.now() + 1000));
      expect(klicks).toHaveLength(1);
      expect(klicks[0].bilder).toBe(2);
      const text = formatListe(klicks, () => 'Kegel-Ringe');
      expect(text).toMatch(/Kegel-Ringe \(.*2 Bilder\)/);
      const one = formatListe([{ ...klicks[0], bilder: 1, weg: 'domain' }], () => 'Kegel-Ringe');
      expect(one).toContain('Kegel-Ringe (1 Bild)');
    });
  });

  describe('kommentar with bilder', () => {
    it("Joe's comment carries them; the owner's line names the paths; a session cannot attach", async () => {
      const id = (await upload(pngWithMeta())).json().data.id;
      const res = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/kommentar`,
        headers: asUi,
        payload: { text: 'Hier fehlt etwas', bilder: [id] },
      });
      expect(res.statusCode).toBe(200);
      const e = store.read(T1).find((x) => x.station === 'kommentar')!;
      expect(e.autor).toBeNull();
      expect(e.refs[0]).toMatchObject({ art: 'datei', kopie: { id } });
      const list = (await app.inject({ method: 'GET', url: `/api/board/${T1}` })).json().data.kommentare;
      expect(list[0].refs).toEqual(e.refs);
      expect(list[0].kopien).toEqual([e.refs[0].art === 'datei' ? e.refs[0].kopie : null]);
      expect(e.klick).toMatchObject({ quelle: 'browser-ui' });
      expect((await app.inject({ method: 'GET', url: `/api/board/${T1}/kopie/${id}` })).statusCode).toBe(200);
      // A foreign id is 400, a session's attempt 403.
      const other = (await upload(pngPlain(), { task: T2 })).json().data.id;
      const r400 = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/kommentar`,
        headers: asUi,
        payload: { text: 'x', bilder: [other] },
      });
      expect(r400.statusCode).toBe(400);
      const r403 = await app.inject({
        method: 'POST',
        url: `/api/board/${T1}/kommentar`,
        headers: asAgent,
        payload: { text: 'x', bilder: [other] },
      });
      expect(r403.statusCode).toBe(403);
    });
  });
});
