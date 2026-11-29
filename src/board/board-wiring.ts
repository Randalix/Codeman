/**
 * @fileoverview Builds the problem board's store, Taskwarrior source and service for the web
 * server (downstream, Randalix fork). Kept apart so server.ts carries one line.
 */

import type { Session } from '../session.js';
import { BoardStore } from './board-store.js';
import { BoardService, matchOwner, type BoardSessionView } from './board-service.js';
import { loadBoardConfig, TwSource } from './tw-source.js';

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
  koordinator: () => BoardSessionView | null;
  gf: () => BoardSessionView | null;
} {
  const store = new BoardStore();
  const views = () => [...sessions()].map(sessionView);
  const service = new BoardService(store, new TwSource(), views);
  // Read per use (a rework click is rare): a changed board.json applies without a restart.
  const byName = (key: 'koordinator' | 'gf') => () => {
    const name = loadBoardConfig()?.[key];
    return typeof name === 'string' && name.trim() ? matchOwner(name.trim(), views()) : null;
  };
  return { store, service, koordinator: byName('koordinator'), gf: byName('gf') };
}
