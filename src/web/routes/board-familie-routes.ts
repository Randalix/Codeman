/**
 * @fileoverview Families and the picture board of an area (G2b; downstream, Randalix fork; see board-familie.ts and
 * seitenbaukasten-g2b-auftrag.md with its Nachtrag). Read only, no new way to write:
 *
 *   `familie` in GET /api/board/projekt/:p/meilenstein/:key       for a milestone whose page has the block `familie`
 *   GET /api/board/projekt/:p/bereich/:b/tafel                    an area with `uebersicht: "tafel"`: the picture board
 *
 * A comment or a drawing at a tile goes to the MEMBER's point through the existing comment route (anchor `bild` with the
 * member's own copy id): nothing here accepts a write. The look of a member is its OWN stage (no inheritance). Each member
 * costs one read of its own file; the answers are bounded (40 members of a family; 12 folders and 60 milestones of a board)
 * and say how many were left out (`weitere`).
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import type { Baum } from '../../board/board-baum.js';
import type { BoardBereich, BoardProject } from '../../board/board-projects.js';
import { KEY_RE } from '../../board/board-projects.js';
import type { BoardService } from '../../board/board-service.js';
import type { Ordnung, OrdnungStore } from '../../board/board-ordnung.js';
import { MS_FELDER_LEVEL, type MsInfoStore } from '../../board/board-ms-info.js';
import type { LookStand, MsLookStore } from '../../board/board-ms-look.js';
import { miniProfilFuer, type StrassenprofileDatei } from '../../board/board-strassenprofile.js';
import type { StrasseDienst } from './board-strasse-dienst.js';
import { seiteFuer, seiteHatFamilie, seiteHatLook } from '../../board/board-seite.js';
import {
  MAX_FAMILIE_MITGLIEDER,
  MAX_TAFEL_MEILENSTEINE,
  MAX_TAFEL_ORDNER,
  elternTyp,
  feldAktuell,
  findeFamilie,
  kachelBild,
  leitsatz,
  tafelStruktur,
  type FamilieMitglied,
  type OrdnerRef,
} from '../../board/board-familie.js';

/** The tree as the routes of the points build it (filled by registerBoardPunkteRoutes, read at request time). */
export interface BaumHolder {
  baumVon: ((p: BoardProject, ordnung?: Ordnung) => Promise<Baum | null>) | null;
}

export interface FamilieAntwort {
  ordner: OrdnerRef;
  /** The parent type's key, or null: a family without rules. */
  eltern: string | null;
  gemeinsam: string | null;
  warnung?: string;
  /** How many members were left out (more than 40). */
  weitere?: number;
  mitglieder: FamilieMitglied[];
}

export interface TafelAntwort {
  zahlen: { typen: number; mitBild: number; lookAbgenommen: number };
  familien: {
    ordner: OrdnerRef;
    eltern: string | null;
    leitsatz?: string;
    warnung?: string;
    mitglieder: FamilieMitglied[];
  }[];
  ohneOrdner: FamilieMitglied[];
  weitere?: number;
}

export interface FamilieDienst {
  fuer: (projekt: string, key: string) => Promise<FamilieAntwort | null>;
  tafel: (projekt: string, bereich: string) => Promise<TafelAntwort | null>;
}

export interface FamilieDeps {
  service: Pick<BoardService, 'projects'>;
  msInfo: MsInfoStore;
  looks: MsLookStore;
  ordnung?: OrdnungStore;
  baum: BaumHolder;
  /** G2c: the road profiles; a member then carries `profil` and `breite`. */
  strasse?: StrasseDienst;
}

export function familieDienst(deps: FamilieDeps): FamilieDienst {
  const projekt = (key: string): BoardProject | null =>
    (KEY_RE.test(key) && deps.service.projects().list.find((p) => p.key === key)) || null;
  const baumDes = async (p: BoardProject): Promise<Baum | null> =>
    deps.baum.baumVon ? deps.baum.baumVon(p, deps.ordnung?.ordnung(p.key)) : null;

  /** One member: its own entries (one file), its own look, its tile picture, its two fields. */
  const mitgliedDaten = (
    p: BoardProject,
    b: BoardBereich | undefined,
    m: { key: string; name: string },
    profile: StrassenprofileDatei | null
  ) => {
    const entries = deps.msInfo.read(p.key, m.key);
    const defs = b?.steckbriefFelder ?? MS_FELDER_LEVEL;
    const hat = (k: string) => defs.some((f) => f.key === k);
    const gemeinsam = hat('gemeinsam') ? feldAktuell(entries, 'gemeinsam') : null;
    const unterschied = hat('unterschied') ? feldAktuell(entries, 'unterschied') : null;
    // The page rule of the look (the same `seiteFuer` + `kopf.stand`), inlined: every member is a milestone of this area.
    const look: LookStand | null = seiteHatLook(seiteFuer(m.key, b?.seite ?? null))
      ? deps.looks.stand(p.key, m.key)
      : null;
    const bild = kachelBild(entries, look);
    const profil = miniProfilFuer(profile, m.key);
    const mitglied: FamilieMitglied = {
      key: m.key,
      titel: m.name,
      ...(profil ? { profil, breite: profil.breite } : {}),
      ...(look ? { look } : {}),
      ...(bild ? { bild } : {}),
      ...(unterschied ? { unterschied } : {}),
    };
    return { mitglied, gemeinsam };
  };

  return {
    fuer: async (projektKey, key) => {
      const p = projekt(projektKey);
      if (!p) return null;
      const baum = await baumDes(p);
      const fam = baum ? findeFamilie(baum, key) : null;
      if (!fam) return null;
      const b = p.bereiche.find((x) => x.key === fam.bereich);
      if (!seiteHatFamilie(seiteFuer(key, b?.seite ?? null))) return null;
      const alle = fam.mitglieder.slice(0, MAX_FAMILIE_MITGLIEDER);
      const profile = (await deps.strasse?.datei(projektKey)) ?? null;
      const daten = alle.map((m) => mitgliedDaten(p, b, m, profile));
      const e = elternTyp(daten.map((d) => ({ key: d.mitglied.key, titel: d.mitglied.titel, gemeinsam: d.gemeinsam })));
      return {
        ordner: fam.ordner,
        eltern: e.eltern,
        gemeinsam: e.gemeinsam,
        ...(e.warnung ? { warnung: e.warnung } : {}),
        ...(fam.mitglieder.length > alle.length ? { weitere: fam.mitglieder.length - alle.length } : {}),
        mitglieder: daten.map((d) => d.mitglied),
      };
    },

    tafel: async (projektKey, bereich) => {
      const p = projekt(projektKey);
      const b = p?.bereiche.find((x) => x.key === bereich);
      if (!p || !b || b.uebersicht !== 'tafel') return null;
      const baum = await baumDes(p);
      if (!baum) return null;
      const profile = (await deps.strasse?.datei(projektKey)) ?? null;
      const s = tafelStruktur(baum, bereich);
      let rest = MAX_TAFEL_MEILENSTEINE;
      let weitere = 0;
      const nehmen = (liste: { key: string; name: string }[]) => {
        const k = liste.slice(0, Math.max(rest, 0));
        rest -= k.length;
        weitere += liste.length - k.length;
        return k;
      };
      const familien: TafelAntwort['familien'] = [];
      for (const f of s.familien) {
        if (familien.length >= MAX_TAFEL_ORDNER) {
          weitere += f.mitglieder.length;
          continue;
        }
        const daten = nehmen(f.mitglieder).map((m) => mitgliedDaten(p, b, m, profile));
        if (!daten.length) continue;
        const e = elternTyp(
          daten.map((d) => ({ key: d.mitglied.key, titel: d.mitglied.titel, gemeinsam: d.gemeinsam }))
        );
        const eltern = daten.find((d) => d.mitglied.key === e.eltern);
        const satz = e.eltern ? leitsatz(eltern?.mitglied.unterschied ?? null, e.gemeinsam) : null;
        familien.push({
          ordner: f.ordner,
          eltern: e.eltern,
          ...(satz ? { leitsatz: satz } : {}),
          ...(e.warnung ? { warnung: e.warnung } : {}),
          mitglieder: daten.map((d) => d.mitglied),
        });
      }
      const ohneOrdner = nehmen(s.ohneOrdner).map((m) => mitgliedDaten(p, b, m, profile).mitglied);
      const alle = [...familien.flatMap((f) => f.mitglieder), ...ohneOrdner];
      return {
        zahlen: {
          typen: alle.length + weitere,
          mitBild: alle.filter((m) => m.bild).length,
          lookAbgenommen: alle.filter((m) => m.look?.stufe === 'abgenommen').length,
        },
        familien,
        ohneOrdner,
        ...(weitere ? { weitere } : {}),
      };
    },
  };
}

/** The read route of the picture board. 404 without `uebersicht: "tafel"` or for an unknown project or area. */
export function registerBoardFamilieRoutes(app: FastifyInstance, dienst: FamilieDienst): void {
  const nein = (reply: FastifyReply, code: number, errorCode: ApiErrorCode, text: string) => {
    reply.code(code);
    return createErrorResponse(errorCode, text);
  };
  app.get('/api/board/projekt/:projekt/bereich/:bereich/tafel', async (req, reply) => {
    const { projekt, bereich } = req.params as { projekt: string; bereich: string };
    if (!KEY_RE.test(projekt) || !KEY_RE.test(bereich))
      return nein(reply, 400, ApiErrorCode.INVALID_INPUT, 'projekt and bereich must be keys');
    const t = await dienst.tafel(projekt, bereich);
    if (!t) return nein(reply, 404, ApiErrorCode.NOT_FOUND, 'no picture board for this area');
    return { success: true, data: t };
  });
}
