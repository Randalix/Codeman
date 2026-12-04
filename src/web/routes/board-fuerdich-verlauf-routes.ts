/**
 * @fileoverview `GET /api/board/verlauf` (downstream, Randalix fork; fuerdich-verlauf-plan.md, review K1, K2): the "Verlauf" of "Für dich",
 * every past decision, approval and verdict, newest first. Read only, the same auth as the other board GETs.
 *
 *   projekt  optional: one project; without it all projects (each row names its project). An unknown project is 400.
 *   abt      a department: one the chosen project has, or without `projekt` one that at least one project has (400 otherwise). The filter is the
 *            card's own department (`z.abt === abt`) over one project or all.
 *   art      entscheidung | abnahme | nachbessern, several comma-separated; anything else 400.
 *   q        at most 100 characters, searched without case in question, title, background, options, choice, reason, card title.
 *   vor      the cursor `<ISO time>|<uuid>` of the last row seen, strictly checked (400); n is 1-100 (default 50).
 * Answer: `{ zeilen, weiter, gesamt }`; `weiter` is the cursor for the next page or null, `gesamt` the number of rows that match.
 */
import type { FastifyInstance } from 'fastify';
import type { BoardService } from '../../board/board-service.js';
import {
  VERLAUF_ARTEN,
  VERLAUF_N_MAX,
  VERLAUF_N_STANDARD,
  VERLAUF_Q_MAX,
  filtereVerlauf,
  leseCursor,
  seiteVerlauf,
  vergleicheVerlauf,
  type VerlaufArt,
} from '../../board/board-fuerdich-verlauf.js';

const einzeln = (v: unknown): string | null | undefined =>
  v === undefined ? undefined : typeof v === 'string' ? v : null;

export function registerBoardVerlaufRoute(app: FastifyInstance, service: BoardService): void {
  app.get('/api/board/verlauf', async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const fehler = (error: string) => reply.code(400).send({ success: false, error, errorCode: 'INVALID_INPUT' });
    const projekt = einzeln(q.projekt);
    const abt = einzeln(q.abt);
    const text = einzeln(q.q);
    const vor = einzeln(q.vor);
    const nRoh = einzeln(q.n);
    if (projekt === null || abt === null || text === null || vor === null || nRoh === null)
      return fehler('each parameter once, as text');
    const views = service.projectViews();
    const view = projekt ? views.find((p) => p.key === projekt) : undefined;
    if (projekt && !view) return fehler('projekt: unknown project');
    // `abt` is valid when a project in scope has that department: the chosen project, or (without `projekt`) at least one project. The FILTER
    // itself is always the card's department (`filtereVerlauf`: `z.abt === abt`), over one project or all; only the validity comes from the projects.
    if (abt) {
      if (view) {
        if (!view.abteilungen.includes(abt)) return fehler(`abt: ${view.key} has no such department`);
      } else if (!views.some((p) => p.abteilungen.includes(abt))) {
        return fehler(`abt: no visible project has department ${abt}`);
      }
    }
    const artListe = (Array.isArray(q.art) ? q.art : q.art === undefined ? [] : [q.art]).flatMap((a) =>
      typeof a === 'string' ? a.split(',') : [null]
    );
    for (const a of artListe)
      if (!VERLAUF_ARTEN.includes(a as VerlaufArt)) return fehler(`art: ${VERLAUF_ARTEN.join(', ')}`);
    if (text !== undefined && text.length > VERLAUF_Q_MAX) return fehler(`q: at most ${VERLAUF_Q_MAX} characters`);
    const cursor = vor === undefined ? null : leseCursor(vor);
    if (vor !== undefined && !cursor) return fehler('vor: <ISO time>|<uuid>');
    let n = VERLAUF_N_STANDARD;
    if (nRoh !== undefined) {
      if (!/^\d{1,3}$/.test(nRoh) || Number(nRoh) < 1 || Number(nRoh) > VERLAUF_N_MAX)
        return fehler(`n: 1 to ${VERLAUF_N_MAX}`);
      n = Number(nRoh);
    }
    const keys = view ? [view.key] : views.map((p) => p.key);
    const alle = [...(await service.verlaufVonProjekte(keys)).values()].flat();
    if (keys.length > 1) alle.sort(vergleicheVerlauf);
    const passend = filtereVerlauf(alle, {
      art: artListe as VerlaufArt[],
      ...(abt ? { abt } : {}),
      ...(text ? { q: text } : {}),
    });
    const seite = seiteVerlauf(passend, cursor, n);
    return { success: true, data: { zeilen: seite.zeilen, weiter: seite.weiter, gesamt: passend.length } };
  });
}
