/**
 * @fileoverview Level maps for the level page (downstream, Randalix fork; see board-levelkarte.ts, levelseite-plan.md §4.2).
 *
 *   GET /api/board/levelkarte/:lv          the checked map data (route, start/goal, tunnels, bridges, traffic …)
 *   GET /api/board/levelkarte/:lv/bild     the map picture (PNG only; there is no SVG route, on purpose)
 *   GET /api/board/levelkarte/:lv/ebene/:ebene/bild   a layer picture of the map (`Lxx_<ebene>.png`; the layers are the fixed list EBENEN)
 *   GET /api/board/levelkarte/:lv/ebene/:ebene        its figures (`Lxx_<ebene>.json`, checked field by field) and the file times
 *
 * Read only, same auth as the other board GETs. `:lv` is `L` and two digits. The folder is board.json
 * `levelkarten` (an absolute path; anything else switches the routes off with 404 "levelkarten aus").
 * A folder that does not answer is 503, never "map missing".
 */

import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  LEVEL_RE,
  MAX_JSON_BYTES,
  MAX_KENNZAHLEN_BYTES,
  EBENEN,
  istEbene,
  pngHatAlpha,
  pngKopf,
  pruefeKennzahlen,
  type Ebene,
  MAX_PNG_BYTES,
  MAX_TRANSFORM_BYTES,
  leseBegrenzt,
  levelkartenRoot,
  oeffneKartendatei,
  pruefeLevelkarte,
  type DateiFehler,
} from '../../board/board-levelkarte.js';
import { MAX_CHOREO_JSON_BYTES, pruefeChoreo } from '../../board/board-levelkarte-choreo.js';
import { sendFileBody } from './file-routes.js';

export interface LevelkartenDeps {
  /** board.json `levelkarten`, read per request (changes apply without a restart). */
  levelkarten?: () => string | undefined | null;
}

function fehler(reply: FastifyReply, f: DateiFehler, lv: string) {
  if (f === 'unlesbar') return reply.code(503).send({ error: 'levelkarten nicht lesbar' });
  // A path that leaves the folder is answered like a missing map: nothing says what lies there.
  return reply.code(404).send({ error: 'karte fehlt', lv });
}

/** Both pictures must be PNGs of the same pixel size (the transform of the map is the layer's too); nothing is scaled. */
async function ebenenBild(
  reply: FastifyReply,
  root: string,
  lv: string,
  ebene: Ebene
): Promise<{ pfad: string; size: number; mtimeMs: number } | null> {
  const p = await oeffneKartendatei(root, lv, `${ebene}_png`);
  if (!p.ok) {
    if (p.fehler === 'unlesbar') reply.code(503).send({ error: 'levelkarten nicht lesbar' });
    else reply.code(404).send({ error: 'ebene fehlt', lv, ebene });
    return null;
  }
  if (p.size > MAX_PNG_BYTES) {
    reply.code(413).send({ error: 'zu gross' });
    return null;
  }
  const karte = await oeffneKartendatei(root, lv, 'png');
  if (!karte.ok) {
    fehler(reply, karte.fehler, lv);
    return null;
  }
  const [a, b] = await Promise.all([pngKopf(karte.pfad), pngKopf(p.pfad)]);
  if (!a || !b) {
    reply.code(422).send({ error: 'kein png' });
    return null;
  }
  if (a.breite !== b.breite || a.hoehe !== b.hoehe) {
    reply.code(422).send({ error: 'groesse passt nicht' });
    return null;
  }
  return p;
}

export function registerBoardLevelkarteRoutes(app: FastifyInstance, deps: LevelkartenDeps): void {
  const ebeneWurzel = (reply: FastifyReply, lv: string, ebene: string): { root: string; ebene: Ebene } | null => {
    if (!istEbene(ebene)) {
      reply.code(400).send({ error: `ebene: ${EBENEN.join(' oder ')}` });
      return null;
    }
    const root = wurzel(reply, lv);
    return root ? { root, ebene } : null;
  };
  const wurzel = (reply: FastifyReply, lv: string): string | null => {
    if (!LEVEL_RE.test(lv)) {
      reply.code(400).send({ error: 'level: L und zwei Ziffern' });
      return null;
    }
    const root = levelkartenRoot(deps.levelkarten?.());
    if (!root) {
      reply.code(404).send({ error: 'levelkarten aus' });
      return null;
    }
    return root;
  };

  app.get('/api/board/levelkarte/:lv', async (req, reply) => {
    const { lv } = req.params as { lv: string };
    const root = wurzel(reply, lv);
    if (!root) return reply;
    const j = await oeffneKartendatei(root, lv, 'json');
    if (!j.ok) return fehler(reply, j.fehler, lv);
    const t = await oeffneKartendatei(root, lv, 'transform');
    // transform.json is optional here (Lxx.json carries the same numbers); when present it wins.
    if (!t.ok && t.fehler === 'unlesbar') return fehler(reply, 'unlesbar', lv);
    const jsonText = await leseBegrenzt(j.pfad, j.size, MAX_JSON_BYTES);
    const tText = t.ok ? await leseBegrenzt(t.pfad, t.size, MAX_TRANSFORM_BYTES) : null;
    if (jsonText === 'zu gross' || tText === 'zu gross') return reply.code(413).send({ error: 'zu gross' });
    let raw: unknown;
    let tr: unknown;
    try {
      raw = JSON.parse(jsonText);
      tr = tText === null ? undefined : JSON.parse(tText);
    } catch {
      return reply.code(422).send({ error: 'karte ungueltig' });
    }
    const karte = pruefeLevelkarte(raw, tr);
    if ('error' in karte) return reply.code(422).send(karte);
    reply.header('Cache-Control', 'private, no-cache');
    return { lv, ...karte };
  });

  app.get('/api/board/levelkarte/:lv/bild', async (req, reply) => {
    const { lv } = req.params as { lv: string };
    const root = wurzel(reply, lv);
    if (!root) return reply;
    const p = await oeffneKartendatei(root, lv, 'png');
    if (!p.ok) return fehler(reply, p.fehler, lv);
    if (p.size > MAX_PNG_BYTES) return reply.code(413).send({ error: 'zu gross' });
    const etag = `W/"${Math.round(p.mtimeMs).toString(16)}-${p.size.toString(16)}"`;
    reply
      .header('Content-Type', 'image/png')
      .header('X-Content-Type-Options', 'nosniff')
      .header('ETag', etag)
      .header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    sendFileBody(reply, p.size, req.headers.range, (range) => ({ content: createReadStream(p.pfad, range) }));
    return reply;
  });

  app.get('/api/board/levelkarte/:lv/ebene/:ebene/bild', async (req, reply) => {
    const { lv, ebene: e } = req.params as { lv: string; ebene: string };
    const w = ebeneWurzel(reply, lv, e);
    if (!w) return reply;
    const p = await ebenenBild(reply, w.root, lv, w.ebene);
    if (!p) return reply;
    const etag = `W/"${Math.round(p.mtimeMs).toString(16)}-${p.size.toString(16)}"`;
    reply
      .header('Content-Type', 'image/png')
      .header('X-Content-Type-Options', 'nosniff')
      .header('ETag', etag)
      .header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    sendFileBody(reply, p.size, req.headers.range, (range) => ({ content: createReadStream(p.pfad, range) }));
    return reply;
  });

  // The strip under the choreography map (`Lxx_choreo_band.png`): the same guards as a layer picture, but no size check against the map
  // (it is a strip). Only `choreo` has one: `lauf/band` and every other layer is 400, and it never falls through to `/bild`.
  app.get('/api/board/levelkarte/:lv/ebene/:ebene/band', async (req, reply) => {
    const { lv, ebene: e } = req.params as { lv: string; ebene: string };
    const w = ebeneWurzel(reply, lv, e);
    if (!w) return reply;
    if (w.ebene !== 'choreo') return reply.code(400).send({ error: 'band: nur choreo' });
    const p = await oeffneKartendatei(w.root, lv, 'choreo_band');
    if (!p.ok) {
      if (p.fehler === 'unlesbar') return reply.code(503).send({ error: 'levelkarten nicht lesbar' });
      return reply.code(404).send({ error: 'band fehlt', lv });
    }
    if (p.size > MAX_PNG_BYTES) return reply.code(413).send({ error: 'zu gross' });
    if (!(await pngKopf(p.pfad))) return reply.code(422).send({ error: 'kein png' });
    const etag = `W/"${Math.round(p.mtimeMs).toString(16)}-${p.size.toString(16)}"`;
    reply
      .header('Content-Type', 'image/png')
      .header('X-Content-Type-Options', 'nosniff')
      .header('ETag', etag)
      .header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    sendFileBody(reply, p.size, req.headers.range, (range) => ({ content: createReadStream(p.pfad, range) }));
    return reply;
  });

  app.get('/api/board/levelkarte/:lv/ebene/:ebene', async (req, reply) => {
    const { lv, ebene: e } = req.params as { lv: string; ebene: string };
    const w = ebeneWurzel(reply, lv, e);
    if (!w) return reply;
    const p = await ebenenBild(reply, w.root, lv, w.ebene);
    if (!p) return reply;
    const stand = Math.round(p.mtimeMs);
    reply.header('Cache-Control', 'private, no-cache');
    const j = await oeffneKartendatei(w.root, lv, `${w.ebene}_json`);
    if (!j.ok && j.fehler === 'unlesbar') return reply.code(503).send({ error: 'levelkarten nicht lesbar' });
    // What every answer says about the layer's two files (K19): `abgleich` is "<png mtime ms>-<png size>|<json mtime ms>-<json size>"
    // ("-" for no figures file), the page's cheap check for "a new run is there". `stand` / `standKennzahlen` stay the file times (K10).
    const abgleich = `${stand}-${p.size}|${j.ok ? `${Math.round(j.mtimeMs)}-${j.size}` : '-'}`;
    const alpha = await pngHatAlpha(p.pfad);
    // `choreo` also says whether its strip `Lxx_choreo_band.png` is there (a failing check is "not there": the page just shows no strip).
    const band =
      w.ebene === 'choreo'
        ? { band: (await oeffneKartendatei(w.root, lv, 'choreo_band')).ok }
        : ({} as { band?: boolean });
    const basis = { stand, alpha, abgleich, ...band };
    // No figures file (or one that leaves the folder): the picture still shows; the page says so.
    if (!j.ok)
      return {
        lv,
        ebene: w.ebene,
        stand,
        standKennzahlen: null,
        kennzahlen: null,
        ungueltig: [],
        alpha,
        abgleich,
        ...band,
      };
    // The picture stays visible in every case: the answer names the time of the picture with each refusal.
    // The run's file may weigh 64 KiB, the choreography's 256 KiB: two constants, not to be mixed up (K21).
    const grenze = w.ebene === 'choreo' ? MAX_CHOREO_JSON_BYTES : MAX_KENNZAHLEN_BYTES;
    if (j.size > grenze) return reply.code(413).send({ error: 'kennzahlen zu gross', ...basis });
    const text = await leseBegrenzt(j.pfad, j.size, grenze);
    // K12: the file grew between the size check and the read: the same answer as the size check, never "ungueltig".
    if (text === 'zu gross') return reply.code(413).send({ error: 'kennzahlen zu gross', ...basis });
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    // `choreo`: its own schema (head, figures, legend: board-levelkarte-choreo.ts); the answer carries it as `choreo`, `kennzahlen` stays null.
    if (w.ebene === 'choreo') {
      const c = pruefeChoreo(raw, { ebene: `${lv}_choreo.png`, band: `${lv}_choreo_band.png` });
      if (!c) return reply.code(422).send({ error: 'kennzahlen ungueltig', ...basis });
      return {
        lv,
        ebene: w.ebene,
        stand,
        standKennzahlen: Math.round(j.mtimeMs),
        kennzahlen: null,
        ungueltig: c.ungueltig,
        choreo: c,
        alpha,
        abgleich,
        ...band,
      };
    }
    const k = pruefeKennzahlen(raw);
    if (!k) return reply.code(422).send({ error: 'kennzahlen ungueltig', ...basis });
    return {
      lv,
      ebene: w.ebene,
      stand,
      standKennzahlen: Math.round(j.mtimeMs),
      kennzahlen: k.kennzahlen,
      ungueltig: k.ungueltig,
      alpha,
      abgleich,
      ...band,
    };
  });
}
