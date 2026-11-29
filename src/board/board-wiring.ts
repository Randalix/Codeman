/**
 * @fileoverview Builds the problem board's store, Taskwarrior source and service for the web
 * server (downstream, Randalix fork). Kept apart so server.ts carries one line.
 */

import type { Session } from '../session.js';
import { BoardStore } from './board-store.js';
import { BoardService, type BoardSessionView } from './board-service.js';
import { TwSource } from './tw-source.js';
import { MsInfoStore } from './board-ms-info.js';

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
  koordinator: (projekt?: string | null) => BoardSessionView | null;
  gf: (projekt?: string | null) => BoardSessionView | null;
} {
  const store = new BoardStore();
  const views = () => [...sessions()].map(sessionView);
  const service = new BoardService(store, new TwSource(), views);
  const msInfo = new MsInfoStore();
  service.msInfo = msInfo;
  // Per project and read per use (board.json changes apply without a restart); never across projects.
  return {
    store,
    service,
    msInfo,
    koordinator: (projekt?: string | null) => service.koordinatorOf(projekt),
    gf: (projekt?: string | null) => service.gfOf(projekt),
  };
}
