/**
 * @fileoverview The history of one point (vertrag-punktseite.md §3, Punkt-Seite P1):
 *
 *   GET /api/board/projekt/:projekt/knoten/:id/verlauf?art=worte,entscheidungen,arbeit,texte&limit=&vor=<ts>|<id>
 *
 * Read only: no write, no rights check beyond reading the board. Only `punkt:<key>` (bereich, karte,
 * entscheid, wiki → 400); an unknown point or project → 404. Besides the page of entries it answers
 * `veraltet` (fields older than a confirmed decision), `ersetzt` (the chain "abgelöst durch") and
 * `gekuerzt` (more than 50 cards at the point). The logic is board-verlauf.ts.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { ApiErrorCode } from '../../types.js';
import type { BoardProject } from '../../board/board-projects.js';
import { MS_FELDER_LEVEL } from '../../board/board-ms-info.js';
import { MsKommentarStore } from '../../board/board-ms-kommentar.js';
import { bereichVonPunkt, normRef, type Punkt, type PunktStore } from '../../board/board-punkte.js';
import { deriveVerlauf, verlaufAbfrage, verlaufSeite } from '../../board/board-verlauf.js';
import type { BoardRouteDeps } from './board-routes.js';

export function registerBoardVerlaufRoute(
  app: FastifyInstance,
  deps: BoardRouteDeps & {
    punkte: PunktStore;
    base: string;
    projectOf: (projekt: string) => BoardProject | null;
    punkteOf: (p: BoardProject) => Punkt[];
    fail: (reply: FastifyReply, code: number, err: ApiErrorCode, msg: string) => unknown;
  }
): void {
  const { base, projectOf, punkteOf, fail } = deps;
  const msInfo = deps.msInfo;
  const kommentare = msInfo ? new MsKommentarStore((p, k) => msInfo.dateiPfad(p, k)) : null;

  app.get(`${base}/knoten/:id/verlauf`, async (req, reply) => {
    const { projekt, id } = req.params as { projekt: string; id: string };
    const p = projectOf(projekt);
    if (!p) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
    const ref = normRef(id, true);
    if ('error' in ref || !ref.ref.startsWith('punkt:'))
      return fail(reply, 400, ApiErrorCode.INVALID_INPUT, 'Einen Verlauf gibt es nur für punkt:<key>.');
    const a = verlaufAbfrage((req.query ?? {}) as Record<string, unknown>);
    if ('error' in a) return fail(reply, 400, ApiErrorCode.INVALID_INPUT, a.error);
    const key = ref.ref.slice('punkt:'.length);

    const quelle = await deps.service.baumQuelle(p.key);
    if (!quelle) return fail(reply, 404, ApiErrorCode.NOT_FOUND, 'Dieses Projekt gibt es nicht.');
    // The points as the tree sees them: the project's own, plus milestones only the map knows.
    const punkte = punkteOf(p);
    const da = new Set(punkte.map((x) => x.key));
    for (const ms of [...quelle.map.bereiche.flatMap((b) => b.meilensteine), ...quelle.map.ohneBereich.meilensteine])
      if (!da.has(ms.key)) {
        da.add(ms.key);
        punkte.push({
          key: ms.key,
          art: 'meilenstein',
          name: ms.name,
          bereich: ms.bereich,
          eltern: null,
          ort: null,
          zustand: null,
          autor: null,
          quelle: ms.quelle,
          ts: null,
          aus: 'board.json',
          thema: false,
          alias: [],
          joe: [],
        });
      }
    if (!da.has(key)) return fail(reply, 404, ApiErrorCode.NOT_FOUND, `Den Punkt ${key} gibt es nicht.`);

    const bereich = bereichVonPunkt(key, punkte);
    const v = deriveVerlauf({
      key,
      punkte,
      bereiche: p.bereiche.map((b) => b.key),
      felder: p.bereiche.find((b) => b.key === bereich)?.steckbriefFelder ?? MS_FELDER_LEVEL,
      msInfo: deps.msInfo?.read(p.key, key) ?? [],
      konzept: deps.msInfo?.readKonzept(p.key, key) ?? [],
      entscheide: deps.entscheide?.read(p.key) ?? [],
      beziehungen: deps.punkte.beziehungen(p.key),
      karten: quelle.karten.map((k) => ({ task: k.task, meilenstein: k.meilenstein })),
      protokoll: (task) => deps.store.read(task),
      geaendert: (task) => deps.store.geaendert(task),
      punktZeilen: deps.punkte.zeilenVon(p.key, key),
      stimmt: deps.punkte.stimmtAlle(p.key),
      ordnung: deps.ordnung?.zeilen(p.key) ?? [],
      kommentare: kommentare?.alle(p.key, key) ?? [],
    });
    const seite = verlaufSeite(v.eintraege, a);
    return {
      success: true,
      data: {
        knoten: v.knoten,
        ...seite,
        veraltet: v.veraltet,
        ersetzt: v.ersetzt,
        gekuerzt: v.gekuerzt,
      },
    };
  });
}
