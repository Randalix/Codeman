/**
 * @fileoverview Builds the problem board's store, Taskwarrior source and service for the web
 * server (downstream, Randalix fork). Kept apart so server.ts carries one line.
 */

import type { Session } from '../session.js';
import { BoardStore } from './board-store.js';
import { BoardService, type BoardSessionView } from './board-service.js';
import { TwSource, loadBoardConfig } from './tw-source.js';
import { EntscheidStore } from './board-entscheide.js';
import { PunktStore, startPunkte } from './board-punkte.js';
import { BoardIndex } from './board-index.js';
import { Melder } from './board-melder.js';
import { Abendliste, sammleStimmt } from './board-abendliste.js';
import { dataPath } from '../config/instance.js';
import { MsInfoStore } from './board-ms-info.js';
import { WegStore } from './board-wege.js';
import { OrdnungStore } from './board-ordnung.js';
import { IMPORT_AUTOR } from './board-import.js';

export function sessionView(s: Session): BoardSessionView {
  const view: BoardSessionView = {
    id: s.id,
    name: s.name,
    status: s.status,
    suspended: s.suspendedAt !== undefined,
  };
  if (s.remote?.hostId) view.host = s.remote.hostId;
  return view;
}

export function createBoard(sessions: () => Iterable<Session>): {
  store: BoardStore;
  service: BoardService;
  msInfo: MsInfoStore;
  entscheide: EntscheidStore;
  punkte: PunktStore;
  wege: WegStore;
  ordnung: OrdnungStore;
  index: BoardIndex;
  koordinator: (projekt?: string | null) => BoardSessionView | null;
  koordinatoren: (projekt?: string | null) => BoardSessionView[];
  gf: (projekt?: string | null) => BoardSessionView | null;
  levelkarten: () => string | undefined;
} {
  const store = new BoardStore();
  const views = () => [...sessions()].map(sessionView);
  const service = new BoardService(store, new TwSource(), views);
  // D (W2): the built cards are reused for a few seconds (every point page and level profile builds them all); `board:updated` drops them.
  service.kartenCacheMs = 4000;
  const msInfo = new MsInfoStore();
  service.msInfo = msInfo;
  const entscheide = new EntscheidStore();
  const punkte = new PunktStore();
  const wege = new WegStore();
  const ordnung = new OrdnungStore();
  const index = new BoardIndex({ store, entscheide, punkte });
  // A card's first write lands in the project the board shows it in; unclear ones in _ohne.
  // A card the board does not know yet (a new draft without a project) goes to the standard one.
  store.projektFor = (task) => {
    const c = service.cardNow(task)?.card;
    if (!c) return service.projects().standard;
    return c.projektUnklar ? null : c.projekt;
  };
  // Per project and read per use (board.json changes apply without a restart); never across projects.
  return {
    store,
    service,
    msInfo,
    entscheide,
    punkte,
    wege,
    ordnung,
    index,
    koordinator: (projekt?: string | null) => service.koordinatorOf(projekt),
    koordinatoren: (projekt?: string | null) => service.koordinatorenOf(projekt),
    gf: (projekt?: string | null) => service.gfOf(projekt),
    // Read per request, like the rest of board.json: an absolute folder switches the level maps on.
    levelkarten: () => loadBoardConfig()?.levelkarten,
  };
}

/**
 * A card's title for Joe's evening push (Nachprüfung N1). An agent-set title must not speak there as
 * if it were Joe's: trusted are Taskwarrior's, a head from the import or from Joe (author null), and
 * Joe's plan. Any other title is shown marked, so the list still says what was done.
 */
export function abendTitel(board: Pick<ReturnType<typeof createBoard>, 'store' | 'service'>, task: string): string {
  const c = board.service.cardNow(task)?.card;
  if (!c) return '';
  if (!c.twMissing) return c.title;
  const entries = board.store.read(task);
  const head = entries.find((e) => e.station === 'karte' && e.karte);
  if (head?.karte) {
    const vonImportOderJoe = head.autor === null || head.autor?.session === IMPORT_AUTOR.session;
    return vonImportOderJoe ? head.karte.titel : `${head.karte.titel} (Titel vom Agenten)`;
  }
  // Without a head, the title is Joe's plan if there is one (an agent's --titel never replaces it).
  if (entries.some((e) => e.station === 'plan')) return c.title;
  return c.title && !c.title.startsWith('Task ') ? `${c.title} (Titel vom Agenten)` : '';
}

/** The browser notification "Board: wartet auf dich" over this board's own files (no Taskwarrior). */
export function createMelder(
  board: Pick<ReturnType<typeof createBoard>, 'store' | 'service'>,
  io: { push: (event: string, data: Record<string, unknown>) => void | Promise<void> }
): Melder {
  return new Melder({
    store: board.store,
    config: () => loadBoardConfig(),
    standard: () => board.service.projects().standard ?? null,
    push: io.push,
    root: dataPath('board'),
    now: () => new Date(),
  });
}

/** How often the server looks at the clock for the evening list (it decides itself what is due). */
export const ABENDLISTE_TICK_MS = 60_000;

/** The evening list over this board; the server calls `tick()` on its own interval and stops it with its cleanup. */
export function createAbendliste(
  board: Pick<ReturnType<typeof createBoard>, 'store' | 'service' | 'koordinator'> &
    Partial<Pick<ReturnType<typeof createBoard>, 'punkte'>>,
  io: {
    push: (event: string, data: Record<string, unknown>) => void | Promise<void>;
    post: (to: string, text: string) => void;
  }
): Abendliste {
  return new Abendliste({
    store: board.store,
    config: () => loadBoardConfig(),
    titel: (task) => abendTitel(board, task),
    koordinatorId: (projekt) => (projekt ? (board.koordinator(projekt)?.id ?? null) : null),
    stimmt: (von, bis) => {
      const punkte = board.punkte;
      if (!punkte) return [];
      return sammleStimmt(
        board.service.projects().list.map((p) => ({
          projekt: p.key,
          zeilen: punkte.stimmtZeilen(p.key),
          name: (knoten) => punkte.punkte(p.key, startPunkte(p)).find((x) => `punkt:${x.key}` === knoten)?.name ?? '',
        })),
        von,
        bis
      );
    },
    post: io.post,
    push: io.push,
    root: dataPath('board'),
    now: () => new Date(),
  });
}
