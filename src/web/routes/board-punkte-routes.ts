/**
 * @fileoverview Points and relations of a project (downstream, Randalix fork; see board-punkte.ts).
 *
 *   GET    /api/board/projekt/:projekt/punkte                      {punkte, bezugsarten}
 *   POST   /api/board/projekt/:projekt/punkt                       {key, name, art?, bereich?, eltern?, ort?, zustand?, quelle?}
 *   GET    /api/board/projekt/:projekt/beziehungen?ref=punkt:lv-06 {beziehungen} (with ref: those touching it)
 *   POST   /api/board/projekt/:projekt/beziehung                   {von, art, nach, warum?, quelle?}
 *   POST   /api/board/projekt/:projekt/beziehung/:id/bestaetigen
 *   DELETE /api/board/projekt/:projekt/beziehung/:id
 *
 *   GET    /api/board/projekt/:projekt/baum                        the project tree (read only, board-baum.ts)
 *
 * Joe writes from the board UI; sessions with `codeman agent board punkt|beziehung`. Rights and
 * herkunft per role: see board-punkte.ts.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { EventPort, SessionPort } from '../ports/index.js';
import { KEY_RE, type BoardProject } from '../../board/board-projects.js';
import { UUID_RE } from '../../board/board-store.js';
import { deriveKarte } from '../../board/board-karte.js';
import { abteilungOf } from '../../board/board-projects.js';
import type { EntscheidStore } from '../../board/board-entscheide.js';
import { deriveBaum } from '../../board/board-baum.js';
import {
  bereichVonPunkt,
  herkunftFuer,
  normalizePunkt,
  normRef,
  startPunkte,
  type BoardAutor,
  type PunktStore,
  type Punkt,
  type Rolle,
} from '../../board/board-punkte.js';
import { klickWeg } from '../../board/board-leitplanke.js';
import { fassungOf } from '../../board/board-thema.js';
import { Themen } from '../../board/board-themen.js';
import { PUNKT_KEY_RE } from '../../board/board-punkte.js';
import { BOARD_UPDATED_EVENT, clickOrigin, parentHeader, storeError, type BoardRouteDeps } from './board-routes.js';

export function registerBoardPunkteRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & {
    punkte: PunktStore;
    entscheide?: EntscheidStore;
    take: (key: string) => boolean;
    caller: (req: FastifyRequest) => string | undefined;
  }
): void {
  const base = '/api/board/projekt/:projekt';
  const themen = new Themen({
    service: deps.service,
    punkte: deps.punkte,
    msInfo: deps.msInfo,
    entscheide: deps.entscheide,
  });
  const projectOf = (projekt: string): BoardProject | null =>
    (KEY_RE.test(projekt) && deps.service.projects().list.find((p) => p.key === projekt)) || null;
  const punkteOf = (p: BoardProject): Punkt[] => deps.punkte.punkte(p.key, startPunkte(p));

  const fail = (reply: FastifyReply, code: number, err: ApiErrorCode, msg: string) => {
    reply.code(code);
    return createErrorResponse(err, msg);
  };

  /** Who is writing: Joe from the UI, else a session (null: neither → 403). */
  const wer = (req: FastifyRequest): { joe: true } | { session: string; autor: BoardAutor } | null => {
    const from = deps.caller(req);
    if (from) {
      const s = ctx.sessions.get(from) as { name?: string } | undefined;
      return { session: from, autor: { session: from, name: s?.name || from.slice(0, 8) } };
    }
    return clickOrigin(req) === 'browser-ui' ? { joe: true } : null;
  };

  /**
   * The role of a writer for things with these ends (coordinator anywhere). A lead only when every
   * end lies in an area it leads (Review W2/W3): an end of unknown area (`undefined`) or of
   * no area (`null`) leaves it a plain agent.
   */
  const rolleIn = (
    p: BoardProject,
    w: NonNullable<ReturnType<typeof wer>>,
    bereiche: (string | null | undefined)[]
  ): Rolle => {
    if ('joe' in w) return 'joe';
    if (deps.service.koordinatorOf(p.key)?.id === w.session) return 'koordinator';
    if (bereiche.length && bereiche.every((b) => !!b && deps.service.istLeitung(p.key, b, w.session))) return 'leitung';
    return 'agent';
  };

  /**
   * The area a reference lies in; null: none (an entscheid, a wiki page). A card lies in the area of
   * its milestone (Nachprüfung N3, BK: leads confirm relations of their area's cards); a card
   * without a milestone, or of another project, is `undefined`: no lead speaks for it.
   */
  const bereichVon = async (p: BoardProject, ref: string, punkte: Punkt[]): Promise<string | null | undefined> => {
    const [art, key] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
    if (art === 'bereich') return key;
    if (art === 'punkt') return bereichVonPunkt(key, punkte);
    if (art === 'karte') {
      const o = await deps.service.karteOrt(key);
      return (o?.projekt === p.key && o.meilenstein && bereichVonPunkt(o.meilenstein, punkte)) || undefined;
    }
    return null;
  };

  /** Whether a session writes from a card of its own: the card is in this project and the session owns it or is of its department (Review W1). */
  const eigeneKarte = (p: BoardProject, w: NonNullable<ReturnType<typeof wer>>, ref: string): boolean => {
    if ('joe' in w || !ref.startsWith('karte:')) return false;
    const task = ref.slice('karte:'.length);
    if (!UUID_RE.test(task) || deps.store.projektOf(task) !== p.key) return false;
    const z = deriveKarte(deps.store.read(task));
    if (!z) return false;
    if (z.zustaendig?.session === w.session) return true;
    const abt = abteilungOf(p, { id: w.session, name: ctx.sessions.get(w.session)?.name ?? '' });
    return !!z.kopf.abt && abt === z.kopf.abt;
  };

  /** Whether a reference names something of this project (wiki: only by form). */
  const gibtEs = (p: BoardProject, ref: string, punkte: Punkt[]): string | null => {
    const i = ref.indexOf(':');
    const [art, key] = [ref.slice(0, i), ref.slice(i + 1)];
    if (art === 'punkt' && !punkte.some((x) => x.key === key)) return `Punkt ${key} gibt es im Projekt nicht`;
    if (art === 'bereich' && !p.bereiche.some((b) => b.key === key)) return `Bereich ${key} gibt es im Projekt nicht`;
    if (art === 'karte' && !UUID_RE.test(key)) return `karte:${key}: die volle uuid angeben`;
    if (art === 'entscheid' && !deps.entscheide?.read(p.key).some((e) => e.id === key))
      return `Entscheid ${key} gibt es im Projekt nicht`;
    return null;
  };

  const sessionLimit = (w: NonNullable<ReturnType<typeof wer>>) =>
    'joe' in w ? deps.take('browser') : deps.take(w.session);

  app.get(`${base}/punkte`, async (req, reply) => {
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    return { success: true, data: { punkte: punkteOf(p), bezugsarten: p.bezugsarten } };
  });

  app.post(`${base}/punkt`, async (req, reply) => {
    const w = wer(req);
    if (!w) return fail(reply, 403, ApiErrorCode.FORBIDDEN, 'points are set from the board or by a Codeman session');
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    const punkte = punkteOf(p);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const n = normalizePunkt(body, {
      bereiche: p.bereiche.map((b) => b.key),
      punkte,
      ...(body.joe !== undefined ? { joeRef: await themen.joeRefPruefer(p) } : {}),
    });
    if ('error' in n) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, n.error);
    // Review W3: the area of the point as it stands (and of its parent) counts too, not only the new one.
    const alt = punkte.some((x) => x.key === n.key) ? bereichVonPunkt(n.key, punkte) : n.bereich;
    const vonEltern = n.eltern ? bereichVonPunkt(n.eltern, punkte) : n.bereich;
    const rolle = rolleIn(p, w, [n.bereich ?? vonEltern, alt, vonEltern]);
    if (rolle === 'agent')
      return fail(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        n.bereich
          ? `Punkte im Bereich ${n.bereich} setzen Joe, der Koordinator und die Leitung des Bereichs`
          : 'Punkte ohne Bereich setzen Joe und der Koordinator'
      );
    if (!sessionLimit(w)) return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board writes from this session');
    try {
      const r = deps.punkte.setPunkt(p.key, n, 'joe' in w ? null : w.autor, startPunkte(p));
      ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, punkt: n.key });
      // A reference to something that is not Joe's wording (an agent's comment, an API click, an
      // unanswered decision) is stored as asked, but the sender hears that no wording will show.
      const warnungen =
        body.joe !== undefined
          ? (await themen.joeWorte(p, n.joe))
              .filter((x) => x.text === null)
              .map((x) =>
                x.ts === null
                  ? `${x.ref}: gibt es nicht (mehr), es wird kein Wortlaut gezeigt.`
                  : `${x.ref}: stammt nicht von Joe oder ist noch unbeantwortet, es wird kein Wortlaut gezeigt.`
              )
          : [];
      return { success: true, data: { ...r, ...(warnungen.length ? { warnungen } : {}) } };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  // Joe's click "Stimmt so" on a topic's text: only the browser, only for the newest version.
  app.post(`${base}/punkt/:key/stimmt`, async (req, reply) => {
    if (parentHeader(req) || clickOrigin(req) !== 'browser-ui')
      return fail(reply, 403, ApiErrorCode.FORBIDDEN, 'Das „Stimmt so“ gibt nur Joe im Browser.');
    const { projekt, key } = req.params as { projekt: string; key: string };
    const p = projectOf(projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
    const punkt = PUNKT_KEY_RE.test(key) ? punkteOf(p).find((x) => x.key === key) : undefined;
    if (!punkt) return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Punkt ${key} gibt es im Projekt nicht.`);
    if (!punkt.thema) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, `${key} ist kein Thema.`);
    const fassung = (req.body as { fassung?: unknown } | null)?.fassung;
    if (typeof fassung !== 'string' || !fassung)
      return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'fassung: die Id der Textfassung, die Joe gesehen hat.');
    const neueste = fassungOf(deps.msInfo?.read(p.key, key) ?? []);
    if (!neueste) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'Zu diesem Thema gibt es noch keinen Text.');
    if (fassung !== neueste) return fail(reply, 409, ApiErrorCode.CONFLICT, 'Der Text hat sich inzwischen geändert.');
    const knoten = `punkt:${key}`;
    if (deps.punkte.stimmtFassung(p.key, knoten) !== neueste) {
      // Its own budget (not the browser's writes), kept apart per origin and way like the clicks.
      const weg = klickWeg(req.raw.socket.remoteAddress, req.headers.host);
      if (!deps.take(`stimmt:browser-ui:${weg}`))
        return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'Zu viele Klicks auf dem Board, bitte kurz warten.');
      deps.punkte.setStimmt(p.key, knoten, neueste, weg);
      ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, punkt: key });
    }
    return { success: true, data: { knoten, fassung: neueste, textStand: 'joe_ok' } };
  });

  // Words that open a small card in the browser: one entry per alias of every topic.
  app.get(`${base}/begriffe`, async (req, reply) => {
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
    return { success: true, data: await themen.begriffe(p) };
  });

  // "Fragen dazu": the decisions and approvals of a node (point, area, card or one decision), oldest first.
  app.get(`${base}/knoten/:id/fragen`, async (req, reply) => {
    const { projekt, id } = req.params as { projekt: string; id: string };
    const p = projectOf(projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
    const ref = normRef(id, true);
    if ('error' in ref || ref.ref.startsWith('wiki:'))
      return fail(
        reply,
        400,
        ApiErrorCode.INVALID_INPUT,
        'Der Knoten muss punkt:<key>, bereich:<key>, karte:<uuid> oder entscheid:<id> heißen.'
      );
    if (ref.ref.startsWith('entscheid:') && !/^entscheid:[0-9a-f-]{8,36}$/.test(ref.ref))
      return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'Die Entscheidungs-Id braucht mindestens 8 Zeichen (hex).');
    const liste = await themen.fragen(p, ref.ref);
    if (!liste) return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Knoten ${ref.ref} gibt es nicht.`);
    return { success: true, data: liste };
  });

  // The project tree: read only, derived from points, relations and cards. Writes nothing.
  app.get(`${base}/baum`, async (req, reply) => {
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    const quelle = await deps.service.baumQuelle(p.key);
    if (!quelle) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    // The links in topic texts are relations too (derived now, never stored); the text state comes along.
    const lage = await themen.lage(p);
    return {
      success: true,
      data: deriveBaum({
        projekt: p,
        map: quelle.map,
        punkte: punkteOf(p),
        beziehungen: [
          ...deps.punkte.beziehungen(p.key),
          ...(await themen.textBeziehungen(p, new Date().toISOString())),
        ],
        karten: quelle.karten,
        textStand: lage.stand,
      }),
    };
  });

  app.get(`${base}/beziehungen`, async (req, reply) => {
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    const q = (req.query ?? {}) as { ref?: string };
    if (q.ref) {
      const r = normRef(q.ref, true);
      if ('error' in r) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, r.error);
      return { success: true, data: { beziehungen: deps.punkte.beziehungenZu(p.key, r.ref) } };
    }
    return { success: true, data: { beziehungen: deps.punkte.beziehungen(p.key) } };
  });

  app.post(`${base}/beziehung`, async (req, reply) => {
    const w = wer(req);
    if (!w) return fail(reply, 403, ApiErrorCode.FORBIDDEN, 'relations are set from the board or by a Codeman session');
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (b.herkunft !== undefined)
      return fail(
        reply,
        400,
        ApiErrorCode.INVALID_INPUT,
        'Die Herkunft einer Beziehung setzt der Server; „text“ entsteht nur aus Links im Text.'
      );
    const von = normRef(b.von, false);
    if ('error' in von) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, `von: ${von.error}`);
    const nach = normRef(b.nach, true);
    if ('error' in nach) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, `nach: ${nach.error}`);
    const art = typeof b.art === 'string' ? b.art.trim() : '';
    if (!p.bezugsarten.some((a) => a.key === art))
      return fail(reply, 400, ApiErrorCode.INVALID_INPUT, `art: ${p.bezugsarten.map((a) => a.key).join(', ')}`);
    const punkte = punkteOf(p);
    for (const r of [von.ref, nach.ref]) {
      const miss = gibtEs(p, r, punkte);
      if (miss) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, miss);
    }
    const warum = typeof b.warum === 'string' && b.warum.trim() ? b.warum.replace(/\s+/g, ' ').trim() : null;
    if (warum && warum.length > 300)
      return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'warum: höchstens 300 Zeichen');
    const quelle = typeof b.quelle === 'string' && b.quelle.trim() ? b.quelle.trim().slice(0, 300) : null;
    const rolle = rolleIn(p, w, [await bereichVon(p, von.ref, punkte), await bereichVon(p, nach.ref, punkte)]);
    if (!sessionLimit(w)) return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board writes from this session');
    try {
      const r = deps.punkte.addBeziehung(
        p.key,
        {
          von: von.ref,
          nach: nach.ref,
          art,
          herkunft: herkunftFuer(rolle, eigeneKarte(p, w, von.ref), b.berechnet === true),
          quelle,
          warum,
        },
        'joe' in w ? null : w.autor
      );
      if (r.neu || r.bestaetigt) ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, beziehung: r.beziehung.id });
      return { success: true, data: r };
    } catch (err) {
      return storeError(err, reply);
    }
  });

  /** A relation by id and the writer's role for it; or the reply already sent. */
  const eigene = async (req: FastifyRequest, reply: FastifyReply) => {
    const w = wer(req);
    if (!w) return { out: fail(reply, 403, ApiErrorCode.FORBIDDEN, 'from the board or by a Codeman session') };
    const { projekt, id } = req.params as { projekt: string; id: string };
    const p = projectOf(projekt);
    if (!p) return { out: fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project') };
    const b = deps.punkte.beziehungen(p.key).find((x) => x.id === id);
    if (!b) return { out: fail(reply, 404, ApiErrorCode.NOT_FOUND, `Beziehung ${id} gibt es nicht (mehr)`) };
    const punkte = punkteOf(p);
    const rolle = rolleIn(p, w, [await bereichVon(p, b.von, punkte), await bereichVon(p, b.nach, punkte)]);
    return { w, p, b, rolle };
  };

  app.post(`${base}/beziehung/:id/bestaetigen`, async (req, reply) => {
    const e = await eigene(req, reply);
    if ('out' in e) return e.out;
    if (e.rolle === 'agent')
      return fail(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        'bestätigen dürfen Joe, der Koordinator und die Leitung des Bereichs'
      );
    if (!sessionLimit(e.w))
      return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board writes from this session');
    const r = deps.punkte.bestaetigen(e.p.key, e.b.id, 'joe' in e.w ? null : e.w.autor);
    ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: e.p.key, beziehung: r.id });
    return { success: true, data: { beziehung: r } };
  });

  app.delete(`${base}/beziehung/:id`, async (req, reply) => {
    const e = await eigene(req, reply);
    if ('out' in e) return e.out;
    const selbst = !('joe' in e.w) && e.b.autor?.session === e.w.session;
    if (e.rolle === 'agent' && !selbst)
      return fail(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        'weg nehmen dürfen Joe, der Koordinator, die Leitung des Bereichs und wer sie geschrieben hat'
      );
    if (!sessionLimit(e.w))
      return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'too many board writes from this session');
    deps.punkte.loeschen(e.p.key, e.b.id, 'joe' in e.w ? null : e.w.autor);
    ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: e.p.key, beziehung: e.b.id });
    return { success: true, data: { weg: e.b.id } };
  });
}
