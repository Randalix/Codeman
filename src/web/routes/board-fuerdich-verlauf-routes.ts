/**
 * @fileoverview `GET /api/board/verlauf` and `GET /api/board/ereignis/:id` (downstream, Randalix fork; fuerdich-verlauf-plan.md, review K1, K2;
 * abnahme-sha-pflicht-plan.md Nachtrag 1, 2, 4): the "Verlauf" of "Für dich", every past decision, approval and verdict. Read only, the same
 * auth as the other board GETs (the board has no per-user visibility of projects).
 *
 *   projekt  optional: one project; without it all projects (each row names its project). An unknown project is 400.
 *   abt      a department: one the chosen project has, or without `projekt` one that at least one project has (400 otherwise). The filter is the
 *            card's own department (`z.abt === abt`) over one project or all.
 *   art      entscheidung | abnahme | nachbessern, several comma-separated; anything else 400. (`form=ereignisse` also takes `urteil`.)
 *   q        at most 100 characters, searched without case in question, title, background, options, choice, reason, card title.
 *   seit     an ISO date or time: only rows/events AT OR AFTER it (`>=`: one of the same millisecond is never skipped; whoever reads on from the
 *            last one it saw removes doubles by the row's `id`, an event's `ereignis_id`); invalid is 400.
 *   vor      the cursor `<ISO time>|<uuid>` of the last row seen, strictly checked (400); n is 1-100 (default 50).
 * Answer: `{ zeilen, weiter, gesamt }`; `weiter` is the cursor for the next page or null, `gesamt` the number of rows that match. The rows of
 * a request (abnahme, nachbessern, verdicts) carry `stand`: `{ sha, branch, repo, devRef, inDev, geprueftAm }`, `{ ohneStand }` or null.
 *
 *   form=ereignisse   EVERY Joe event (not the condensed rows), oldest first, with BK's export fields (`verlaufEreignisse`): `{ ereignisse,
 *                     weiter, weiterNach, gesamt }`. Paging goes UP: `nach=<ISO time>|<uuid>` (strictly after) with `weiterNach`, or
 *                     `seit=<weiter>` (`>=`, remove doubles by `ereignis_id`). `vor` is not used here (400).
 *   GET /api/board/ereignis/:id   one event by its full id or a prefix of at least 8 characters, with the question, options, answer, source,
 *                     time and the state; 0 hits 404, several 409 with the candidates, a shorter prefix 400.
 */
import type { FastifyInstance } from 'fastify';
import type { BoardService } from '../../board/board-service.js';
import {
  EREIGNIS_TYPEN,
  VERLAUF_ARTEN,
  VERLAUF_N_MAX,
  VERLAUF_N_STANDARD,
  VERLAUF_Q_MAX,
  ereignisExport,
  filtereEreignisse,
  filtereVerlauf,
  leseCursor,
  seiteEreignisse,
  seiteVerlauf,
  vergleicheVerlauf,
  type EreignisTyp,
  type VerlaufArt,
} from '../../board/board-fuerdich-verlauf.js';

const einzeln = (v: unknown): string | null | undefined =>
  v === undefined ? undefined : typeof v === 'string' ? v : null;

/** The state of the pick of one picture of an event (S4), by `ereignis|kopie`. */
export type SpielstandSicht = (() => Map<
  string,
  { gewaehlt: boolean | null; anzeige: unknown; standMeldung?: { ok: boolean; grund?: string; seit: string } }
>) & {
  /** Events whose click came over the API: `stand_meldung` { ok: false, grund: 'ueber-api' } (the list of checks finds them). */
  vermerke?: () => Map<string, { ok: false; grund: string }>;
};

/** `bilder[].spielstand` (only where a pick exists, so an event without one is as it was): whether Joe chose the picture and how far it is in the game. */
function mitSpielstand<T extends { ereignis_id: string; bilder: { board_kopie: string | null }[] }>(
  e: T,
  karte: ReturnType<SpielstandSicht> | null,
  vermerke?: Map<string, { ok: false; grund: string }>
): T {
  if (!karte) return e;
  let geaendert = false;
  const meldung = vermerke?.get(e.ereignis_id);
  const bilder = e.bilder.map((b) => {
    const s = b.board_kopie ? karte.get(`${e.ereignis_id}|${b.board_kopie}`) : undefined;
    if (!s) return b;
    geaendert = true;
    // `stand_meldung` (per picture): did the line of the mark reach a mailbox; the list of checks reads it (Plan N1 F2). Not the same as "markiert".
    return {
      ...b,
      spielstand: { gewaehlt: s.gewaehlt, ...(s.anzeige ? { zustand: s.anzeige } : {}) },
      ...(s.standMeldung ? { stand_meldung: s.standMeldung } : {}),
    };
  });
  const mitBildern = geaendert ? { ...e, bilder } : e;
  return meldung ? { ...mitBildern, stand_meldung: meldung } : mitBildern;
}

export function registerBoardVerlaufRoute(
  app: FastifyInstance,
  service: BoardService,
  spielstand?: SpielstandSicht
): void {
  app.get('/api/board/verlauf', async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const fehler = (error: string) => reply.code(400).send({ success: false, error, errorCode: 'INVALID_INPUT' });
    const projekt = einzeln(q.projekt);
    const abt = einzeln(q.abt);
    const text = einzeln(q.q);
    const vor = einzeln(q.vor);
    const nach = einzeln(q.nach);
    const seitRoh = einzeln(q.seit);
    const form = einzeln(q.form);
    const nRoh = einzeln(q.n);
    if (
      projekt === null ||
      abt === null ||
      text === null ||
      vor === null ||
      nach === null ||
      seitRoh === null ||
      form === null ||
      nRoh === null
    )
      return fehler('each parameter once, as text');
    if (form !== undefined && form !== 'ereignisse') return fehler('form: ereignisse');
    const ereignisse = form === 'ereignisse';
    const views = service.projectViews();
    const view = projekt ? views.find((p) => p.key === projekt) : undefined;
    if (projekt && !view) return fehler('projekt: unknown project');
    // `abt` is valid when a project in scope has that department: the chosen project, or (without `projekt`) at least one project. The FILTER
    // itself is always the card's department (`z.abt === abt`), over one project or all; only the validity comes from the projects.
    if (abt) {
      if (view) {
        if (!view.abteilungen.includes(abt)) return fehler(`abt: ${view.key} has no such department`);
      } else if (!views.some((p) => p.abteilungen.includes(abt))) {
        return fehler(`abt: no visible project has department ${abt}`);
      }
    }
    const erlaubt: readonly string[] = ereignisse ? EREIGNIS_TYPEN : VERLAUF_ARTEN;
    const artListe = (Array.isArray(q.art) ? q.art : q.art === undefined ? [] : [q.art]).flatMap((a) =>
      typeof a === 'string' ? a.split(',') : [null]
    );
    for (const a of artListe) if (!erlaubt.includes(a as string)) return fehler(`art: ${erlaubt.join(', ')}`);
    if (text !== undefined && text.length > VERLAUF_Q_MAX) return fehler(`q: at most ${VERLAUF_Q_MAX} characters`);
    let seit: number | undefined;
    if (seitRoh !== undefined) {
      const t = Date.parse(seitRoh);
      if (!/^\d{4}-\d{2}-\d{2}/.test(seitRoh) || !Number.isFinite(t)) return fehler('seit: an ISO date or time');
      seit = t;
    }
    let n = VERLAUF_N_STANDARD;
    if (nRoh !== undefined) {
      if (!/^\d{1,3}$/.test(nRoh) || Number(nRoh) < 1 || Number(nRoh) > VERLAUF_N_MAX)
        return fehler(`n: 1 to ${VERLAUF_N_MAX}`);
      n = Number(nRoh);
    }
    const keys = view ? [view.key] : views.map((p) => p.key);

    if (ereignisse) {
      if (vor !== undefined) return fehler('vor: not for form=ereignisse (it pages upwards: nach=<ISO time>|<uuid>)');
      const cursor = nach === undefined ? null : leseCursor(nach);
      if (nach !== undefined && !cursor) return fehler('nach: <ISO time>|<uuid>');
      const alle = await service.ereignisseVonProjekte(keys);
      const passend = filtereEreignisse(alle, {
        art: artListe as EreignisTyp[],
        ...(abt ? { abt } : {}),
        ...(text ? { q: text } : {}),
        ...(seit !== undefined ? { seit } : {}),
      });
      const s = seiteEreignisse(passend, cursor, n);
      return {
        success: true,
        data: {
          ereignisse: (() => {
            const karte = spielstand ? spielstand() : null;
            const vermerke = spielstand?.vermerke?.();
            return s.ereignisse.map((e) => mitSpielstand(ereignisExport(e), karte, vermerke));
          })(),
          weiter: s.weiter,
          weiterNach: s.weiterNach,
          gesamt: passend.length,
        },
      };
    }

    if (nach !== undefined) return fehler('nach: only for form=ereignisse');
    const cursor = vor === undefined ? null : leseCursor(vor);
    if (vor !== undefined && !cursor) return fehler('vor: <ISO time>|<uuid>');
    const alle = [...(await service.verlaufVonProjekte(keys)).values()].flat();
    if (keys.length > 1) alle.sort(vergleicheVerlauf);
    const passend = filtereVerlauf(alle, {
      art: artListe as VerlaufArt[],
      ...(abt ? { abt } : {}),
      ...(text ? { q: text } : {}),
      ...(seit !== undefined ? { seit } : {}),
    });
    const seite = seiteVerlauf(passend, cursor, n);
    return { success: true, data: { zeilen: seite.zeilen, weiter: seite.weiter, gesamt: passend.length } };
  });

  // One event by its id (or a unique prefix of at least 8 characters): the question, the options, the answer, the source, the time, the state.
  app.get('/api/board/ereignis/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const fehler = (error: string) => reply.code(400).send({ success: false, error, errorCode: 'INVALID_INPUT' });
    const kennung = id.trim().toLowerCase();
    if (!/^[0-9a-f-]{8,36}$/.test(kennung)) return fehler('id: an event id or a prefix of at least 8 hex characters');
    const keys = service.projectViews().map((p) => p.key);
    // The same remembered result as the export and the page: no second pass over every protocol per call.
    const alle = await service.ereignisseVonProjekte(keys);
    const treffer = alle.filter((e) => e.ereignis_id === kennung);
    const hits = treffer.length ? treffer : alle.filter((e) => e.ereignis_id.startsWith(kennung));
    if (hits.length === 0)
      return reply.code(404).send({ success: false, error: `no event ${kennung}`, errorCode: 'NOT_FOUND' });
    if (hits.length > 1)
      return reply.code(409).send({
        success: false,
        error: `${hits.length} events start with ${kennung}: give more characters`,
        errorCode: 'CONFLICT',
        kandidaten: hits.slice(0, 20).map((e) => ({
          ereignis_id: e.ereignis_id,
          karte_titel: e.karte_titel,
          typ: e.typ,
          datum_iso: e.datum_iso,
        })),
      });
    const e = mitSpielstand(hits[0], spielstand ? spielstand() : null, spielstand?.vermerke?.());
    return {
      success: true,
      data: { ...e, quelle: { herkunft: e.herkunft, klickweg: e.klickweg }, zeit: e.datum_iso },
    };
  });
}
