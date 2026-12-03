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
 *   …/ordnung/…                                                    folders and order (board-ordnung-routes.ts)
 *
 * Joe writes from the board UI; sessions with `codeman agent board punkt|beziehung`. Rights and
 * herkunft per role: see board-punkte.ts.
 */

import type { BaumHolder } from './board-familie-routes.js';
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
import { normalizeWeg, type WegStore } from '../../board/board-wege.js';
import { normalizeWiki } from '../../board/board-ms-info.js';
import type { Ordnung, OrdnungStore } from '../../board/board-ordnung.js';
import { registerBoardOrdnungRoutes } from './board-ordnung-routes.js';
import { registerBoardVerlaufRoute } from './board-verlauf-routes.js';
import { BOARD_UPDATED_EVENT, clickOrigin, parentHeader, storeError, type BoardRouteDeps } from './board-routes.js';

export function registerBoardPunkteRoutes(
  app: FastifyInstance,
  ctx: SessionPort & EventPort,
  deps: BoardRouteDeps & {
    punkte: PunktStore;
    entscheide?: EntscheidStore;
    /** Paths and "Kenne ich" (v4b); their routes exist only when given. */
    wege?: WegStore;
    /** Folders and order (vertrag-ordner.md); their routes exist only when given. */
    ordnung?: OrdnungStore;
    /** Families and the picture board read the tree through this (G2b): filled here, read when a request comes. */
    baumHolder?: BaumHolder;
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
    if (deps.service.istKoordinator(p.key, w.session)) return 'koordinator';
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

  /** gibtEs, and an `entscheid:` end may also be a card's question or answer (§12 W4); another card entry is refused. */
  const gibtEsAuch = async (p: BoardProject, ref: string, punkte: Punkt[]): Promise<string | null> => {
    const miss = gibtEs(p, ref, punkte);
    if (!miss || !ref.startsWith('entscheid:')) return miss;
    const was = await themen.kartenEntscheid(p, ref.slice('entscheid:'.length));
    if (was === 'antwort' || was === 'frage') return null;
    if (was === 'keine-antwort') return `${ref}: dieser Karten-Eintrag ist keine Antwort auf eine Entscheidung`;
    return miss;
  };

  const sessionLimit = (w: NonNullable<ReturnType<typeof wer>>) =>
    'joe' in w ? deps.take('browser') : deps.take(w.session);

  app.get(`${base}/punkte`, async (req, reply) => {
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    // C-2 (C3f): the project's area keys too, so a client counts "another area" (`elternGrund`) as the server does.
    return {
      success: true,
      data: { punkte: punkteOf(p), bezugsarten: p.bezugsarten, bereiche: p.bereiche.map((b) => b.key) },
    };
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

  registerBoardVerlaufRoute(app, {
    ...deps,
    base,
    projectOf,
    punkteOf,
    fail,
  });

  /** The tree; with an order as it shows, without it as the tree puts every node by default. */
  const baumVon = async (p: BoardProject, ordnung?: Ordnung) => {
    const quelle = await deps.service.baumQuelle(p.key);
    if (!quelle) return null;
    // The links in topic texts are relations too (derived now, never stored); the text state comes along.
    const lage = await themen.lage(p);
    return deriveBaum({
      projekt: p,
      map: quelle.map,
      punkte: punkteOf(p),
      beziehungen: [...deps.punkte.beziehungen(p.key), ...(await themen.textBeziehungen(p, new Date().toISOString()))],
      karten: quelle.karten,
      textStand: lage.stand,
      ...(ordnung?.zeilen ? { ordnung } : {}),
    });
  };

  if (deps.baumHolder) deps.baumHolder.baumVon = baumVon;

  // The project tree: read only, derived from points, relations, cards and the order. Writes nothing.
  app.get(`${base}/baum`, async (req, reply) => {
    const p = projectOf((req.params as { projekt: string }).projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    const baum = await baumVon(p, deps.ordnung?.ordnung(p.key));
    if (!baum) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project');
    return { success: true, data: baum };
  });

  if (deps.ordnung)
    registerBoardOrdnungRoutes(app, ctx, {
      ordnung: deps.ordnung,
      projectOf,
      wer,
      rolleIn,
      takeSession: (session) => deps.take(session),
      klick: (req) => ({ quelle: 'browser-ui', weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host) }),
      baum: baumVon,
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
    // `ersetzt` (§12 W4): only between two decisions (recorded ones or answers at cards).
    if (art === 'ersetzt' && !(von.ref.startsWith('entscheid:') && nach.ref.startsWith('entscheid:')))
      return fail(
        reply,
        400,
        ApiErrorCode.INVALID_INPUT,
        'ersetzt verbindet zwei Entscheidungen: von entscheid:<neu> nach entscheid:<alt>'
      );
    const punkte = punkteOf(p);
    for (const r of [von.ref, nach.ref]) {
      const miss = await gibtEsAuch(p, r, punkte);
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

  /**
   * A proposal from words (v4b, id `ber:<sha1>`): confirm it (a real relation line, origin berechnet,
   * confirmed) or reject it (written down, it does not come back). Same rights as for any relation:
   * Joe, the coordinator, a lead of the area of both ends (a card lies in its milestone's area, a
   * card decision in its card's).
   */
  const bereichKnoten = async (p: BoardProject, ref: string, punkte: Punkt[]): Promise<string | null | undefined> => {
    if (ref.startsWith('entscheid:')) {
      const task = await themen.entscheidKarte(p, ref.slice('entscheid:'.length));
      return task ? bereichVon(p, `karte:${task}`, punkte) : undefined;
    }
    return bereichVon(p, ref, punkte);
  };
  const berAktion = async (req: FastifyRequest, reply: FastifyReply, aktion: 'bestaetigen' | 'ablehnen') => {
    const w = wer(req);
    if (!w) return fail(reply, 403, ApiErrorCode.FORBIDDEN, 'Das geht vom Board aus oder mit einer Codeman-Session.');
    const { projekt, id } = req.params as { projekt: string; id: string };
    const p = projectOf(projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
    const v = (await themen.vorschlaege(p)).find((x) => x.id === id);
    if (!v) return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Vorschlag ${id} gibt es nicht (mehr).`);
    const punkte = punkteOf(p);
    const rolle = rolleIn(p, w, [await bereichKnoten(p, v.von, punkte), await bereichKnoten(p, v.nach, punkte)]);
    if (rolle === 'agent')
      return fail(
        reply,
        403,
        ApiErrorCode.FORBIDDEN,
        `${aktion === 'ablehnen' ? 'Ablehnen' : 'Bestätigen'} dürfen Joe, der Koordinator und die Leitung des Bereichs.`
      );
    if (!sessionLimit(w))
      return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'Zu viele Schreibzugriffe, bitte kurz warten.');
    const autor = 'joe' in w ? null : w.autor;
    // Joe's click leaves its trace (origin and way, as "Stimmt so"); a session stays an author as before.
    const klick =
      'joe' in w
        ? ({ quelle: 'browser-ui', weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host) } as const)
        : undefined;
    try {
      if (aktion === 'ablehnen') {
        deps.punkte.ablehnen(p.key, { id: v.id, von: v.von, nach: v.nach, art: v.art, quelle: v.quelle }, autor, klick);
        ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, beziehung: v.id });
        return { success: true, data: { abgelehnt: v.id } };
      }
      const neu = deps.punkte.addBeziehung(
        p.key,
        {
          von: v.von,
          nach: v.nach,
          art: v.art,
          herkunft: 'berechnet',
          quelle: v.quelle,
          warum: null,
          ...(klick ? { klick } : {}),
        },
        autor
      );
      const r = deps.punkte.bestaetigen(p.key, neu.beziehung.id, autor, klick);
      ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, beziehung: r.id });
      return { success: true, data: { beziehung: r } };
    } catch (err) {
      return storeError(err, reply);
    }
  };

  app.post(`${base}/beziehung/:id/ablehnen`, async (req, reply) => {
    if (!(req.params as { id: string }).id.startsWith('ber:'))
      return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'Ablehnen gibt es nur für Vorschläge (ber:<id>).');
    return berAktion(req, reply, 'ablehnen');
  });

  app.post(`${base}/beziehung/:id/bestaetigen`, async (req, reply) => {
    if ((req.params as { id: string }).id.startsWith('ber:')) return berAktion(req, reply, 'bestaetigen');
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
    // Joe's click leaves its origin (the history shows it as his, §12 K3), as for a proposal from words.
    const klick =
      'joe' in e.w
        ? ({ quelle: 'browser-ui', weg: klickWeg(req.raw.socket.remoteAddress, req.headers.host) } as const)
        : undefined;
    const r = deps.punkte.bestaetigen(e.p.key, e.b.id, 'joe' in e.w ? null : e.w.autor, klick);
    ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: e.p.key, beziehung: r.id });
    return { success: true, data: { beziehung: r } };
  });

  // --- v4b: paths through the tree, "Kenne ich", wiki extracts ---------------------------------

  const wegeStore = deps.wege;
  if (wegeStore) {
    app.get(`${base}/wege`, async (req, reply) => {
      const p = projectOf((req.params as { projekt: string }).projekt);
      if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
      const liste = wegeStore.wege(p.key);
      const anzeige = await themen.knotenAnzeige(p, [
        ...new Set(liste.flatMap((x) => x.schritte.map((s) => s.knoten))),
      ]);
      return {
        success: true,
        data: liste.map((x) => ({
          key: x.key,
          name: x.name,
          ziel: x.ziel,
          schritte: x.schritte.map((s) => ({
            knoten: s.knoten,
            abstecher: s.abstecher === true,
            name: anzeige.get(s.knoten)?.name ?? s.knoten,
            art: anzeige.get(s.knoten)?.art ?? null,
          })),
        })),
      };
    });

    // Write a path, or take it back ({key, loesch: true}): Joe, the coordinator, or the lead of the area of EVERY step.
    app.post(`${base}/weg`, async (req, reply) => {
      const w = wer(req);
      if (!w) return fail(reply, 403, ApiErrorCode.FORBIDDEN, 'Wege legen Joe im Board oder eine Codeman-Session an.');
      const p = projectOf((req.params as { projekt: string }).projekt);
      if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
      const b = (req.body ?? {}) as Record<string, unknown>;
      const punkte = punkteOf(p);
      const autor = 'joe' in w ? null : w.autor;
      if (b.loesch === true) {
        const key = typeof b.key === 'string' ? b.key.trim().toLowerCase() : '';
        const alt = wegeStore.wege(p.key).find((x) => x.key === key);
        if (!alt) return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Weg ${key || '(leer)'} gibt es nicht.`);
        const enden = [...alt.schritte.map((s) => s.knoten), ...(alt.ziel ? [alt.ziel] : [])];
        const rolle = rolleIn(p, w, await Promise.all(enden.map((k) => bereichKnoten(p, k, punkte))));
        if (rolle === 'agent')
          return fail(
            reply,
            403,
            ApiErrorCode.FORBIDDEN,
            'Wegnehmen dürfen Joe, der Koordinator und die Leitung des Bereichs aller Schritte.'
          );
        if (!sessionLimit(w))
          return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'Zu viele Schreibzugriffe, bitte kurz warten.');
        wegeStore.loescheWeg(p.key, key, autor);
        ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, weg: key });
        return { success: true, data: { key, geloescht: true } };
      }
      const n = normalizeWeg(b, await themen.knotenPruefer(p));
      if ('error' in n) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, n.error);
      const enden = [...n.schritte.map((s) => s.knoten), ...(n.ziel ? [n.ziel] : [])];
      const rolle = rolleIn(p, w, await Promise.all(enden.map((k) => bereichKnoten(p, k, punkte))));
      if (rolle === 'agent')
        return fail(
          reply,
          403,
          ApiErrorCode.FORBIDDEN,
          'Wege legen Joe, der Koordinator und die Leitung des Bereichs aller Schritte an.'
        );
      if (!sessionLimit(w))
        return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'Zu viele Schreibzugriffe, bitte kurz warten.');
      try {
        const r = wegeStore.setWeg(p.key, n, autor);
        ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, weg: n.key });
        return {
          success: true,
          data: { key: n.key, name: n.name, schritte: n.schritte.length, ziel: n.ziel, neu: r.neu },
        };
      } catch (err) {
        return storeError(err, reply);
      }
    });

    app.get(`${base}/kenne`, async (req, reply) => {
      const p = projectOf((req.params as { projekt: string }).projekt);
      if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
      return { success: true, data: wegeStore.kenne(p.key) };
    });

    // "Kenne ich": only Joe's browser click, with its own budget per way (as "Stimmt so").
    app.post(`${base}/kenne`, async (req, reply) => {
      if (parentHeader(req) || clickOrigin(req) !== 'browser-ui')
        return fail(reply, 403, ApiErrorCode.FORBIDDEN, 'Das „Kenne ich“ gibt nur Joe im Browser.');
      const p = projectOf((req.params as { projekt: string }).projekt);
      if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
      const b = (req.body ?? {}) as { knoten?: unknown; an?: unknown };
      if (typeof b.an !== 'boolean') return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'an: true oder false.');
      const n = normRef(b.knoten, true);
      if ('error' in n || n.ref.startsWith('wiki:'))
        return fail(
          reply,
          400,
          ApiErrorCode.INVALID_INPUT,
          'knoten: punkt:<key>, bereich:<key>, karte:<uuid> oder entscheid:<id>.'
        );
      const z = (await themen.knotenPruefer(p))(n.ref);
      if ('error' in z) return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Knoten ${n.ref} gibt es nicht.`);
      const weg = klickWeg(req.raw.socket.remoteAddress, req.headers.host);
      if (!!wegeStore.kenne(p.key)[z.ref] !== b.an) {
        if (!deps.take(`kenne:browser-ui:${weg}`))
          return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'Zu viele Klicks auf dem Board, bitte kurz warten.');
        wegeStore.setKenne(p.key, z.ref, b.an, weg);
        ctx.broadcast(BOARD_UPDATED_EVENT, { projekt: p.key, kenne: z.ref });
      }
      return { success: true, data: { knoten: z.ref, an: b.an } };
    });
  }

  // A section of a wiki page the lead put on a point (the CLI read the page; the service never reads the wiki).
  if (deps.msInfo) {
    const msInfo = deps.msInfo;
    app.post(`${base}/meilenstein/:key/wiki`, async (req, reply) => {
      const w = wer(req);
      if (!w || 'joe' in w)
        return fail(
          reply,
          403,
          ApiErrorCode.FORBIDDEN,
          'Wiki-Auszüge legt die Leitung mit der CLI ab (codeman agent board wiki-auszug).'
        );
      const { projekt, key } = req.params as { projekt: string; key: string };
      const p = projectOf(projekt);
      if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
      if (!PUNKT_KEY_RE.test(key) || !(await deps.service.meilensteinOf(p.key, key)))
        return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Punkt ${key} mit Steckbrief gibt es im Projekt nicht.`);
      const punkte = punkteOf(p);
      // Rights as for points: the coordinator, or the lead of the point's area.
      const rolle = rolleIn(p, w, [bereichVonPunkt(key, punkte)]);
      if (rolle === 'agent')
        return fail(
          reply,
          403,
          ApiErrorCode.FORBIDDEN,
          'Wiki-Auszüge legen der Koordinator und die Leitung des Bereichs ab.'
        );
      const n = normalizeWiki(req.body);
      if ('error' in n) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, n.error);
      const ziel = normRef(`wiki:${n.pfad}`, true);
      if ('error' in ziel) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, ziel.error);
      if (!sessionLimit(w))
        return fail(reply, 429, ApiErrorCode.RATE_LIMITED, 'Zu viele Schreibzugriffe, bitte kurz warten.');
      try {
        const e = msInfo.appendWiki({ projekt: p.key, key, wiki: n, autor: w.autor });
        const bz = deps.punkte.addBeziehung(
          p.key,
          {
            von: `punkt:${key}`,
            nach: ziel.ref,
            art: 'bezieht_sich_auf',
            herkunft: herkunftFuer(rolle, false),
            quelle: 'Wiki-Auszug',
            warum: null,
          },
          w.autor
        );
        ctx.broadcast(BOARD_UPDATED_EVENT, { meilenstein: `${p.key}/${key}` });
        return {
          success: true,
          data: { id: e.id, projekt: p.key, key, pfad: n.pfad, abschnitt: n.abschnitt, beziehungNeu: bz.neu },
        };
      } catch (err) {
        return storeError(err, reply);
      }
    });
  }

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
