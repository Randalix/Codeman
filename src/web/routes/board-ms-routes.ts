/**
 * @fileoverview Milestone profiles (Steckbrief) on the project map (downstream, Randalix fork;
 * see board-ms-info.ts).
 *
 *   GET    /api/board/projekt/:projekt/meilenstein/:key              the profile
 *   POST   /api/board/projekt/:projekt/meilenstein/:key/info         {felder, joe?, refs?, teile?, trotzdem?}
 *   POST   /api/board/projekt/:projekt/meilenstein/:key/kopie        multipart "datei": a copy for the next entry
 *   DELETE /api/board/projekt/:projekt/meilenstein/:key/kopie/:id    take back a copy no entry names
 *   GET    /api/board/projekt/:projekt/meilenstein/:key/kopie/:id    a copy an entry names
 *
 * Writing needs a Codeman session (the CLI `codeman agent board meilenstein-info`); Joe reads. The
 * milestone must be on the project's map, its fields are its area's (`steckbrief_felder`, else
 * the level set). Every text Joe reads goes through the jargon check (--trotzdem marks it).
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { KOPIE_MIME, MAX_ANHANG_BYTES, normalizeTeile, sniffOk } from '../../board/board-store.js';
import { KEY_RE } from '../../board/board-projects.js';
import { PUNKT_KEY_RE, startPunkte } from '../../board/board-punkte.js';
import { parseTextLinks } from '../../board/board-textlinks.js';
import { BEISPIEL_LEVEL_FELD, Themen } from '../../board/board-themen.js';
import {
  MAX_MS_BYTES,
  normalizeAbschnitte,
  normalizeFelder,
  felderAusWiki,
  namedKopie,
  type MsFeldDef,
  type MsInfoStore,
} from '../../board/board-ms-info.js';
import type { MsKommentarStore } from '../../board/board-ms-kommentar.js';
import type { LookDienst } from './board-look-routes.js';
import type { FamilieDienst } from './board-familie-routes.js';
import type { StrasseDienst } from './board-strasse-dienst.js';
import type { ArbeitDienst } from './board-arbeit-dienst.js';
import { MsPending } from '../../board/board-ms-pending.js';
import { jargonIn } from '../../board/joe-text.js';
import { pruefeBildStaende } from '../../board/board-bild-stand-pruefung.js';
import { standPflichtAn } from '../../board/board-stand-pflicht.js';
import { loadBoardConfig } from '../../board/tw-source.js';
import { konzeptDaten, registerBoardKonzeptRoutes } from './board-ms-konzept-routes.js';
import { sendFileBody } from './file-routes.js';
import { BOARD_UPDATED_EVENT, storeError, type BoardRouteDeps } from './board-routes.js';

/** A text as Joe reads it: links shown by their word. */
const sichtbar = (t: string): string =>
  parseTextLinks(t)
    .teile.map((x) => (typeof x === 'string' ? x : x.wort))
    .join('');

/** What the server says for a point's picture without a state (the CLI spells the same options). */
export const MS_BILD_STAND_PFLICHT =
  'jedes Bild braucht einen Stand: ein Sidecar (<bild>.stand.json), --sha <stand>, --stand <datei>=<sha>, oder für Konzeptbilder --ohne-stand "<Grund>" / --ohne-stand-fuer <datei>="<Grund>"';

/** sha256 of a stored copy (the bytes as uploaded); null when it cannot be read. */
const kopieHash = (pfad: string): Promise<string | null> =>
  new Promise((resolve) => {
    const h = createHash('sha256');
    const st = createReadStream(pfad);
    st.on('data', (c) => h.update(c));
    st.on('end', () => resolve(h.digest('hex')));
    st.on('error', () => resolve(null));
  });

export function registerBoardMsRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & {
    msInfo: MsInfoStore;
    kommentare?: MsKommentarStore;
    pending?: MsPending;
    /** The look stage (G2a): the stage joins the profile answer of a point that has one. */
    look?: LookDienst;
    /** Families (G2b): a page with the block `familie` gets the field `familie` in the profile answer. */
    familie?: FamilieDienst;
    /** The road profile of a type (G2c): `strasse` joins the profile answer of a point whose page draws it. */
    strasse?: StrasseDienst;
    /** F2: the cards at a point with their light: `arbeit` joins the profile answer of a page with the block. */
    arbeit?: ArbeitDienst;
    take: (key: string) => boolean;
    caller: (req: FastifyRequest) => string | undefined;
  }
): void {
  const ms = deps.msInfo;
  const themen = deps.punkte
    ? new Themen({ service: deps.service, punkte: deps.punkte, msInfo: deps.msInfo, entscheide: deps.entscheide })
    : null;
  /** Copies uploaded for a milestone and not yet named by an entry (as for cards). */
  const pending = deps.pending ?? new MsPending(deps.kommentare ?? null);
  const base = '/api/board/projekt/:projekt/meilenstein/:key';

  /** The milestone of the request, or a sent 404/400. */
  const known = async (req: FastifyRequest, reply: FastifyReply) => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key)) {
      reply.code(400);
      return { error: createErrorResponse(ApiErrorCode.INVALID_INPUT, 'projekt and milestone must be keys') };
    }
    const found = await deps.service.meilensteinOf(projekt, key);
    if (!found) {
      reply.code(404);
      return { error: createErrorResponse(ApiErrorCode.NOT_FOUND, `no milestone ${key} in project ${projekt}`) };
    }
    return { projekt, key, felder: found.felder };
  };

  app.get(base, async (req, reply) => {
    const { projekt, key } = req.params as { projekt: string; key: string };
    if (!KEY_RE.test(projekt) || !PUNKT_KEY_RE.test(key)) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'projekt and milestone must be keys');
    }
    const sb = await deps.service.steckbrief(projekt, key);
    const pr = deps.service.projects().list.find((x) => x.key === projekt);
    const s = sb && themen && pr ? await themen.anreichern(pr, sb) : sb;
    if (!s) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, `no milestone ${key} in project ${projekt}`);
    }
    // Section "Entscheidungen": everything the index files under the milestone except bare relations.
    const entscheide = deps.index?.zu(projekt, `punkt:${key}`).filter((e) => e.art !== 'beziehung');
    const kommentare = deps.kommentare?.fuerSeite(projekt, key);
    // Only a point whose page has a look stage carries the field (no second request per page).
    const look = await deps.look?.fuer(projekt, key);
    const familie = await deps.familie?.fuer(projekt, key);
    // The cross-section and "Wo im Spiel" (G2c): only a point whose page has the block; never a reason to fail the answer.
    let strasse: Awaited<ReturnType<StrasseDienst['fuer']>> = null;
    try {
      strasse = (await deps.strasse?.fuer(projekt, key, s.bereich)) ?? null;
    } catch {
      strasse = null;
    }
    // "Arbeit jetzt" (F2): only a point whose page has the block; never a reason to fail the answer.
    let arbeit: Awaited<ReturnType<ArbeitDienst['fuer']>> = null;
    try {
      arbeit = (await deps.arbeit?.fuer(projekt, key, s.bereich)) ?? null;
    } catch {
      arbeit = null;
    }
    return {
      success: true,
      data: {
        ...s,
        ...(entscheide ? { entscheide } : {}),
        ...konzeptDaten(ms, projekt, key),
        ...(kommentare ? { kommentare } : {}),
        ...(look ? { look } : {}),
        ...(familie ? { familie } : {}),
        ...(strasse ? { strasse } : {}),
        ...(arbeit ? { arbeit } : {}),
      },
    };
  });

  registerBoardKonzeptRoutes(app, ctx, deps, known);

  app.post(`${base}/info`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'profiles come from a Codeman session (codeman agent board)');
    }
    const k = await known(req, reply);
    if ('error' in k) return k.error;
    const body = (req.body ?? {}) as {
      felder?: unknown;
      felderAusWiki?: unknown;
      joe?: unknown;
      refs?: unknown;
      teile?: unknown;
      trotzdem?: unknown;
    };
    // The example's level is a hidden field of every area that has an example: a point key of the project.
    const erlaubt: readonly MsFeldDef[] = k.felder.some((f) => f.key === 'beispiel')
      ? [...k.felder, { key: BEISPIEL_LEVEL_FELD, label: 'Beispiel-Level', max: 64 }]
      : k.felder;
    // C-2: fields filled from a wiki extract the point already holds (`board wiki-auszug`); the server takes the stored text.
    let felderRoh = body.felder;
    let quellen: Record<string, string> | undefined;
    if (body.felderAusWiki !== undefined) {
      const w = felderAusWiki(ms.readWiki(k.projekt, k.key), body.felderAusWiki, erlaubt);
      if ('error' in w) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, w.error);
      }
      const eigene = body.felder && typeof body.felder === 'object' && !Array.isArray(body.felder) ? body.felder : {};
      const doppelt = Object.keys(w.felder).find((f) => Object.hasOwn(eigene, f));
      if (doppelt) {
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          `${doppelt}: entweder --feld oder --feld-aus-wiki, nicht beides`
        );
      }
      felderRoh = { ...eigene, ...w.felder };
      quellen = w.quellen;
    }
    const nf = normalizeFelder(felderRoh, erlaubt);
    if ('error' in nf) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, nf.error);
    }
    const level = nf.felder[BEISPIEL_LEVEL_FELD];
    if (level) {
      const pr = deps.service.projects().list.find((x) => x.key === k.projekt);
      const da = pr && deps.punkte?.punkte(k.projekt, startPunkte(pr)).some((x) => x.key === level);
      if (!da) {
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          `${BEISPIEL_LEVEL_FELD}: den Punkt ${level} gibt es im Projekt nicht`
        );
      }
    }
    const teile = body.teile === undefined ? [] : normalizeTeile(body.teile);
    if ('error' in teile) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, teile.error);
    }
    if (body.joe !== undefined && typeof body.joe !== 'string') {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'joe must be a sentence');
    }
    const joe = body.joe ?? '';
    const words = [
      ...new Set(
        // A link's markup holds keys and ids, not words for Joe: only its visible word is checked.
        jargonIn(
          [
            ...Object.entries(nf.felder)
              .filter(([k2]) => k2 !== BEISPIEL_LEVEL_FELD)
              .map(([, v]) => sichtbar(v)),
            joe,
            ...teile.map((t) => `${t.name} ${t.text ?? ''}`),
          ].join(' \n ')
        )
      ),
    ];
    if (words.length && body.trotzdem !== true) {
      reply.code(400);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        `Fachbegriffe: ${words.join(', ')} (Alltagssprache, oder --trotzdem, dann markiert)`
      );
    }
    // Copies: each one this session uploaded for this milestone, named once, type and size as stored.
    const refs = Array.isArray(body.refs) ? body.refs : body.refs === undefined ? [] : null;
    if (!refs) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'refs must be a list');
    }
    const named: string[] = [];
    for (const ref of refs) {
      const kk = (ref as { kopie?: { id?: unknown; mime?: unknown; size?: unknown } } | null)?.kopie;
      const p = typeof kk?.id === 'string' ? pending.get(kk.id) : undefined;
      if (
        !p ||
        p.ms !== `${k.projekt}/${k.key}` ||
        p.von !== `session:${from}` ||
        p.mime !== kk?.mime ||
        p.size !== kk?.size ||
        named.includes(kk.id as string)
      ) {
        reply.code(400);
        return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'a ref names no copy this session uploaded here');
      }
      named.push(kk.id as string);
    }
    // S2b (N7 / N9 W1): EVERY picture of a point has its own state (a sidecar's, `--sha`, `--stand`) or says why it has none, as in an approval;
    // the switch `stand_pflicht` off lifts only the requirement. A state that is sent is always checked, its `bild_sha256` against the stored copy (K17).
    const pruefung = pruefeBildStaende({
      refs,
      verb: 'abnahme',
      pflichtFehler: MS_BILD_STAND_PFLICHT,
      pflicht: deps.standPflicht ? deps.standPflicht() : standPflichtAn(loadBoardConfig()),
    });
    if ('error' in pruefung) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, pruefung.error);
    }
    for (const r of pruefung.refs) {
      if (r.art !== 'datei' || !r.kopie || !r.stand?.bild_sha256) continue;
      if ((await kopieHash(ms.kopiePath(k.projekt, k.key, r.kopie.id))) !== r.stand.bild_sha256) {
        reply.code(400);
        return createErrorResponse(
          ApiErrorCode.INVALID_INPUT,
          `Bild passt nicht zu seinem Stand (bild_sha256 weicht vom gespeicherten Bild ab): ${r.pfad.split('/').pop() || r.pfad}`
        );
      }
    }
    // The state of a part is the state of its picture, copied here (never taken from the client's part).
    const teileMitStand = teile.map((t) => {
      const r = t.bild ? pruefung.refs.find((x) => x.art === 'datei' && x.kopie?.id === t.bild) : undefined;
      if (!r || r.art !== 'datei') return t;
      return { ...t, ...(r.stand ? { stand: r.stand } : r.ohneStand ? { ohneStand: r.ohneStand } : {}) };
    });
    if (!deps.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    const session = ctx.sessions.get(from);
    try {
      const e = ms.append({
        projekt: k.projekt,
        key: k.key,
        felder: nf.felder,
        ...(quellen ? { quellen } : {}),
        ...(joe ? { joe } : {}),
        // The CHECKED refs (normalized, as the approval stores them), never the raw ones of the body (K37).
        refs: pruefung.refs,
        ...(body.teile !== undefined ? { teile: teileMitStand } : {}),
        ...(words.length ? { uebersteuert: words } : {}),
        autor: { session: from, name: session?.name ?? from.slice(0, 8) },
      });
      for (const id of named) pending.delete(id);
      ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${k.projekt}/${k.key}` });
      return { success: true, data: { id: e.id, projekt: k.projekt, key: k.key } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // The stretches of a level (v4b): a new list replaces the old one, an empty list clears it. A topic a stretch names must exist.
  app.post(`${base}/abschnitte`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(
        ApiErrorCode.FORBIDDEN,
        'Abschnitte kommen von einer Codeman-Session (codeman agent board abschnitte).'
      );
    }
    const k = await known(req, reply);
    if ('error' in k) return k.error;
    const punkte = deps.punkte
      ? deps.punkte.punkte(k.projekt, startPunkte(deps.service.projects().list.find((x) => x.key === k.projekt)!))
      : [];
    const n = normalizeAbschnitte(
      (req.body as { abschnitte?: unknown } | null)?.abschnitte,
      new Set(punkte.filter((x) => x.thema).map((x) => x.key))
    );
    if ('error' in n) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, n.error);
    }
    if (!deps.take(from)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many board entries from this session (30 per 10 min)');
    }
    try {
      const e = ms.appendAbschnitte({
        projekt: k.projekt,
        key: k.key,
        liste: n.liste,
        autor: { session: from, name: ctx.sessions.get(from)?.name ?? from.slice(0, 8) },
      });
      ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${k.projekt}/${k.key}` });
      return { success: true, data: { id: e.id, projekt: k.projekt, key: k.key, abschnitte: n.liste.length } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  app.post(`${base}/kopie`, async (req, reply) => {
    const from = deps.caller(req);
    if (!from) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'copies come from a Codeman session (codeman agent board)');
    }
    if (!String(req.headers['content-type'] ?? '').includes('multipart/form-data')) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected multipart/form-data with field "datei"');
    }
    const k = await known(req, reply);
    if ('error' in k) return k.error;
    // Abandoned uploads of this milestone (expired, or from before a restart) leave the budget first; what
    // still waits (a session's copies and Joe's drawing views) and what comments name is kept (Z1).
    ms.sweep(k.projekt, k.key, pending.pendingFor(k.projekt, k.key));
    const used = () => ms.filesBytes(k.projekt, k.key);
    const declared = Number(req.headers['content-length'] ?? 0);
    if (used() + Math.min(Number.isFinite(declared) ? declared : 0, MAX_ANHANG_BYTES) > MAX_MS_BYTES) {
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'milestone limit 50 MB reached');
    }
    if (!deps.take(`${from}:kopie`)) {
      reply.code(429);
      return createErrorResponse(ApiErrorCode.RATE_LIMITED, 'too many copies from this session (30 per 10 min)');
    }
    let part: import('@fastify/multipart').MultipartFile | undefined;
    try {
      part = await req.file({ limits: { fileSize: MAX_ANHANG_BYTES, files: 1 }, throwFileSizeLimit: false });
    } catch {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'invalid multipart payload');
    }
    if (!part || part.fieldname !== 'datei') {
      if (part) part.file.resume();
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'expected one file in field "datei"');
    }
    const mime = (part.mimetype || '').toLowerCase().split(';')[0].trim();
    if (!KOPIE_MIME.has(mime)) {
      part.file.resume();
      reply.code(415);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, `type not allowed: ${[...KOPIE_MIME].join(', ')}`);
    }
    const id = randomUUID();
    const path = ms.kopiePath(k.projekt, k.key, id);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      await pipeline(part.file, createWriteStream(path, { mode: 0o600, flags: 'wx' }));
    } catch {
      rmSync(path, { force: true });
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not store the file');
    }
    let size = 0;
    let head = Buffer.alloc(0);
    try {
      size = statSync(path).size;
      const buf = Buffer.alloc(16);
      const fd = openSync(path, 'r');
      try {
        head = buf.subarray(0, readSync(fd, buf, 0, 16, 0));
      } finally {
        closeSync(fd);
      }
    } catch {
      rmSync(path, { force: true });
      reply.code(500);
      return createErrorResponse(ApiErrorCode.OPERATION_FAILED, 'could not read the stored file');
    }
    if (part.file.truncated || size === 0 || !sniffOk(mime, head)) {
      rmSync(path, { force: true });
      reply.code(part.file.truncated ? 413 : 415);
      return createErrorResponse(
        ApiErrorCode.INVALID_INPUT,
        part.file.truncated ? 'file larger than 10 MB' : 'file content does not match its type'
      );
    }
    if (used() > MAX_MS_BYTES) {
      rmSync(path, { force: true });
      reply.code(409);
      return createErrorResponse(ApiErrorCode.CONFLICT, 'milestone limit 50 MB reached');
    }
    pending.add(id, { ms: `${k.projekt}/${k.key}`, von: `session:${from}`, mime, size });
    return { success: true, data: { projekt: k.projekt, key: k.key, kopie: { id, mime, size } } };
  });

  app.delete(`${base}/kopie/:id`, async (req, reply) => {
    const { projekt, key, id } = req.params as { projekt: string; key: string; id: string };
    const from = deps.caller(req);
    const p = pending.get(id);
    if (!from || !p || p.von !== `session:${from}` || p.ms !== `${projekt}/${key}`) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such pending copy of this session');
    }
    pending.delete(id);
    try {
      rmSync(ms.kopiePath(projekt, key, id), { force: true });
    } catch {
      /* the id passed the upload's own check */
    }
    return { success: true, data: { projekt, key, id } };
  });

  app.get(`${base}/kopie/:id`, async (req, reply) => {
    const { projekt, key, id } = req.params as { projekt: string; key: string; id: string };
    let path = '';
    let kopie = null;
    try {
      kopie = namedKopie(ms.read(projekt, key), id) ?? deps.kommentare?.ansichtKopie(projekt, key, id) ?? null;
      path = kopie ? ms.kopiePath(projekt, key, id) : '';
    } catch {
      path = '';
    }
    if (!kopie || !path || !existsSync(path)) {
      reply.code(404);
      return createErrorResponse(ApiErrorCode.NOT_FOUND, 'no such copy');
    }
    reply
      .header('Content-Type', kopie.mime)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Content-Disposition', 'inline')
      .header('Cache-Control', 'private, max-age=86400, immutable');
    sendFileBody(reply, statSync(path).size, req.headers.range, (range) => ({
      content: createReadStream(path, range),
    }));
    return reply;
  });
}
