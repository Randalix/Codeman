/**
 * @fileoverview Where a project's board data lives (downstream, Randalix fork; src/board/).
 *
 * One closed folder per project (Joe 29.11.: Projekt = "ganzes Vorhaben", "eigene Datei je
 * Projekt"), so a project can be backed up, restored, archived or removed on its own:
 *
 *   <data>/board/projekte/<projekt>/
 *     karten/<task>.jsonl                 card protocol (append-only)
 *     dateien/<task>/<id>                 copies and plan attachments of a card
 *     meilensteine/<key>.jsonl, <key>.files/<id>   milestone profiles (Steckbrief)
 *     entscheide.jsonl                    recorded decisions with bezug[]
 *     punkte.jsonl                        points (sub-points, places) beside board.json's milestones
 *     beziehungen.jsonl                   relations between points, cards, decisions, areas
 *     index.json                          cache, rebuildable
 *   <data>/board/projekte/_ohne/          cards whose project is unclear, until someone moves them
 *
 * Every path is built from a checked project key, so input can never reach `..` or a separator.
 */

import { join } from 'node:path';
import { BoardInputError } from './board-store.js';

/** The folder for cards without a clear project. Not a valid board.json key (leading `_`). */
export const OHNE = '_ohne';

/** A board.json project key, or `_ohne`. */
export const PROJEKT_DIR_RE = /^(?:[a-z][a-z0-9_-]{0,31}|_ohne)$/;

export function validProjekt(projekt: string): void {
  if (typeof projekt !== 'string' || !PROJEKT_DIR_RE.test(projekt)) {
    throw new BoardInputError('projekt must be a project key (a-z, 0-9, _ -) or _ohne');
  }
}

/** `<root>/projekte` */
export function projekteRoot(root: string): string {
  return join(root, 'projekte');
}

/** `<root>/projekte/<projekt>` */
export function projektDir(root: string, projekt: string): string {
  validProjekt(projekt);
  return join(root, 'projekte', projekt);
}

export function kartenDir(root: string, projekt: string): string {
  return join(projektDir(root, projekt), 'karten');
}

export function dateienDir(root: string, projekt: string): string {
  return join(projektDir(root, projekt), 'dateien');
}

export function meilensteineDir(root: string, projekt: string): string {
  return join(projektDir(root, projekt), 'meilensteine');
}
