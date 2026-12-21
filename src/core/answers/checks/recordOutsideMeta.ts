import type * as Y from "yjs";
import {
  hasStaleCheckRead,
  pruneCheckRead,
  recordCheckReach,
  recordCheckRead,
} from "../../../shared/checkRead";
import { recordCheckUnread } from "../../../shared/unreadFiles";
import { MIND_CHECK_UNREAD_FIELD, type SearchScope, type UnreadFile } from "../../api";
import { type MarkedSentence, markedSentences } from "./sentences";

export type UnreadInScope = (scope: SearchScope | null) => UnreadFile[];

export function recordUnreadForBlocks(
  blocks: Y.XmlFragment,
  request: string,
  files: readonly UnreadFile[],
): void {
  if (!blocks.doc) return;
  const unreadMap = blocks.doc.getMap(MIND_CHECK_UNREAD_FIELD);
  const needsPrune = [...unreadMap.keys()].some((key) => key !== request);
  if (files.length === 0 && !needsPrune) return;
  const requests = needsPrune
    ? new Set(markedSentences(blocks).map(({ check }) => check.request))
    : new Set<string>();
  recordCheckUnread(blocks.doc, request, files, requests);
}

/**
 * Records the metadata kept beside a Mind's Blocks when an outside check lands marks: what
 * Documents the scope couldn't read (#740), what Documents the connected AI read (#4050), and what
 * Documents a standing connection could reach (#4837). Never scans `markedSentences` for read/reach
 * inside an open transaction so per-Block and workbook caches stay intact (#3948); returns true
 * when multiple interned sets exist and the caller should prune after the transaction commits.
 */
export function recordOutsideMeta(
  blocks: Y.XmlFragment,
  request: string,
  sessionReadIds: readonly string[] | null | undefined,
  unread?: readonly UnreadFile[],
  standingReachIds?: readonly string[] | null,
): boolean {
  if (!blocks.doc) return false;
  const unreadMap = blocks.doc.getMap(MIND_CHECK_UNREAD_FIELD);
  const needsPruneUnread =
    unread !== undefined && [...unreadMap.keys()].some((key) => key !== request);
  const needsUnread = unread !== undefined && (unread.length > 0 || needsPruneUnread);
  const needsRead = sessionReadIds != null;
  const needsReach = standingReachIds != null;
  if (!needsUnread && !needsRead && !needsReach) return false;
  if (needsUnread) {
    const requests = needsPruneUnread
      ? new Set(markedSentences(blocks).map(({ check }) => check.request))
      : new Set<string>();
    recordCheckUnread(blocks.doc, request, unread, requests);
  }
  let shouldPruneRead = false;
  if (needsRead && recordCheckRead(blocks.doc, request, sessionReadIds)) {
    shouldPruneRead = true;
  }
  if (needsReach && recordCheckReach(blocks.doc, request, standingReachIds)) {
    shouldPruneRead = true;
  }
  return shouldPruneRead;
}

/**
 * Returns the live outside-reported request ids when `MIND_CHECK_READ_FIELD` holds stale entries
 * that can be pruned after a commit, or null when nothing needs pruning (#4837).
 */
export function staleCheckReadRequests(
  blocks: Y.XmlFragment,
  marksAfter: readonly MarkedSentence[],
): Set<string> | null {
  if (!blocks.doc) return null;
  const liveOutside = new Set(
    marksAfter
      .filter(({ check }) => check.outside === true && check.providerId === null)
      .map(({ check }) => check.request),
  );
  return hasStaleCheckRead(blocks.doc, liveOutside) ? liveOutside : null;
}

/** Prunes stale `req:` / `reach:` entries in `MIND_CHECK_READ_FIELD` after a commit. */
export function pruneOutsideCheckRead(
  blocks: Y.XmlFragment,
  liveRequests: ReadonlySet<string>,
): void {
  if (blocks.doc) pruneCheckRead(blocks.doc, liveRequests);
}
