/**
 * @fileoverview The matrix "Abgenommener Stand" of an area (downstream, Randalix fork; board/board-abnahme.ts; fahrzeug-abnahme-plan.md):
 *
 *   GET /api/board/projekt/:projekt/bereich/:bereich/abnahme   rows = the area's top points, columns = their check points (child
 *                                                              points `<top>-<name>`), cells = the look stage of the child point
 *
 * Reading only, no new way to write: the approval button of a cell calls the existing look route of the child point (Joe in the browser,
 * `lookRueckgaengigErlaubt` decides the undo). The code names no area and no kind of thing; the order of the columns is the option
 * `spalten` of the block `abnahme` in the area's `seite`. Same rights as the other GET routes of the board. 404 for an unknown project
 * or area, 400 for a bad key.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { BoardService } from '../../board/board-service.js';
import { KEY_RE, type BoardProject } from '../../board/board-projects.js';
import { startPunkte, type PunktStore } from '../../board/board-punkte.js';
import { abnahmeMatrix, type AbnahmeMatrix } from '../../board/board-abnahme.js';
import { seiteFuer, seiteHatLook } from '../../board/board-seite.js';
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
      if (!p || !b) return null;
      const punkte = deps.punkte.punkte(p.key, startPunkte(p));
      // The page rule of the look (the same `seiteFuer` + `kopf.stand`), asked for the CHILD point of each cell.
      const hatLook = (key: string) => seiteHatLook(seiteFuer(key, b.seite ?? null));
      const spalten = b.seite?.find((a) => a.baustein === 'abnahme')?.spalten;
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
    if (!m) return nein(reply, 404, ApiErrorCode.NOT_FOUND, 'no such project or area');
    return { success: true, data: m };
  });
}
