/**
 * @fileoverview Level maps for the level page (downstream, Randalix fork; see board-levelkarte.ts, levelseite-plan.md §4.2).
 *
 *   GET /api/board/levelkarte/:lv          the checked map data (route, start/goal, tunnels, bridges, traffic …)
 *   GET /api/board/levelkarte/:lv/bild     the map picture (PNG only; there is no SVG route, on purpose)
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
  MAX_PNG_BYTES,
  MAX_TRANSFORM_BYTES,
  leseBegrenzt,
  levelkartenRoot,
  oeffneKartendatei,
  pruefeLevelkarte,
  type DateiFehler,
} from '../../board/board-levelkarte.js';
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

export function registerBoardLevelkarteRoutes(app: FastifyInstance, deps: LevelkartenDeps): void {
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
}
