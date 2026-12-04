/**
 * @fileoverview The matrix "Abgenommener Stand" of an area (downstream, Randalix fork; board/board-abnahme.ts; fahrzeug-abnahme-plan.md):
 *
 *   GET /api/board/projekt/:projekt/bereich/:bereich/abnahme   rows = the area's top points, columns = their check points (child
 *                                                              points `<top>-<name>`), cells = the look stage of the child point
 *
 * Reading only, no new way to write: the approval button of a cell calls the existing look route of the child point (Joe in the browser,
 * `lookRueckgaengigErlaubt` decides the undo). The code names no area and no kind of thing; the order of the columns is the option
 * `abnahme.spalten` of the area (board.json, with `uebersicht: "abnahme"`). Same rights as the other GET routes of the board. 404 for an unknown project
 * or area OR an area without the overview `uebersicht: "abnahme"`, 400 for a bad key.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { BoardService } from '../../board/board-service.js';
import { KEY_RE, type BoardProject } from '../../board/board-projects.js';
import { startPunkte, type PunktStore } from '../../board/board-punkte.js';
import { abnahmeMatrix, type AbnahmeMatrix } from '../../board/board-abnahme.js';
import { seiteFuer, seiteLookFuer } from '../../board/board-seite.js';
import type { MsLookStore } from '../../board/board-ms-look.js';

export interface AbnahmeDienst {
  matrix: (projekt: string, bereich: string) => Promise<AbnahmeMatrix | null>;
}

export function abnahmeDienst(deps: {
  service: Pick<BoardService, 'projects'>;
  punkte: Pick<PunktStore, 'punkte'>;
  looks: Pick<MsLookStore, 'stand'>;
}): AbnahmeDienst {
  return {
    matrix: async (projektKey, bereichKey) => {
      const p: BoardProject | undefined = deps.service.projects().list.find((x) => x.key === projektKey);
      const b = p?.bereiche.find((x) => x.key === bereichKey);
      // Like the picture board: only an area that has the overview `uebersicht: "abnahme"` (a board.json script sets it) has a matrix.
      if (!p || !b || b.uebersicht !== 'abnahme') return null;
      const punkte = deps.punkte.punkte(p.key, startPunkte(p));
      const artVon = new Map(punkte.map((x) => [x.key, x.art]));
      // The page rule of the look (`seiteLookFuer`: the stage, and with `look: 'nur-unterpunkte'` only for sub-points), asked for the CHILD point.
      const hatLook = (key: string) => seiteLookFuer(seiteFuer(key, b.seite ?? null), artVon.get(key) ?? 'unterpunkt');
      const spalten = b.abnahmeSpalten;
      const m = abnahmeMatrix({
        bereich: b.key,
        punkte,
        ...(spalten ? { spalten } : {}),
        look: (key) => (hatLook(key) ? deps.looks.stand(p.key, key) : null),
      });
      // Whether the area's page has a look stage at all (the first check point decides what a cell may become).
      const erster = m.zeilen.flatMap((z) => z.zellen).find((c) => c.gilt && c.key);
      return { ...m, lookStufe: erster?.key ? hatLook(erster.key) : false };
    },
  };
}

export function registerBoardAbnahmeRoutes(app: FastifyInstance, dienst: AbnahmeDienst): void {
  const nein = (reply: FastifyReply, code: number, errorCode: ApiErrorCode, text: string) => {
    reply.code(code);
    return createErrorResponse(errorCode, text);
  };
  app.get('/api/board/projekt/:projekt/bereich/:bereich/abnahme', async (req, reply) => {
    const { projekt, bereich } = req.params as { projekt: string; bereich: string };
    if (!KEY_RE.test(projekt) || !KEY_RE.test(bereich))
      return nein(reply, 400, ApiErrorCode.INVALID_INPUT, 'projekt and bereich must be keys');
    const m = await dienst.matrix(projekt, bereich);
    if (!m)
      return nein(
        reply,
        404,
        ApiErrorCode.NOT_FOUND,
        'no matrix for this area (unknown project or area, or no uebersicht abnahme)'
      );
    return { success: true, data: m };
  });
}
