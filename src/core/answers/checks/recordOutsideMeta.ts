import type * as Y from "yjs";
import { recordCheckReach, recordCheckRead } from "../../../shared/checkRead";
import { recordCheckUnread } from "../../../shared/unreadFiles";
import { MIND_CHECK_UNREAD_FIELD, type SearchScope, type UnreadFile } from "../../api";
import { markedSentences } from "./sentences";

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
 * Documents a standing connection could reach (#4837).
 */
export function recordOutsideMeta(
  blocks: Y.XmlFragment,
  request: string,
  sessionReadIds: readonly string[] | null | undefined,
  unread?: readonly UnreadFile[],
  standingReachIds?: readonly string[] | null,
): void {
  if (!blocks.doc) return;
  const unreadMap = blocks.doc.getMap(MIND_CHECK_UNREAD_FIELD);
  const needsPrune = unread !== undefined && [...unreadMap.keys()].some((key) => key !== request);
  const needsUnread = unread !== undefined && (unread.length > 0 || needsPrune);
  const needsRead = sessionReadIds != null;
  const needsReach = standingReachIds != null;
  if (!needsUnread && !needsRead && !needsReach) return;
  const marks = needsPrune || needsRead || needsReach ? markedSentences(blocks) : null;
  if (needsUnread) {
    recordCheckUnread(
      blocks.doc,
      request,
      unread,
      marks ? new Set(marks.map(({ check }) => check.request)) : new Set(),
    );
  }
  if ((!needsRead && !needsReach) || !marks) return;
  const liveOutside = new Set(
    marks
      .filter(({ check }) => check.outside === true && check.providerId === null)
      .map(({ check }) => check.request),
  );
  if (needsRead) recordCheckRead(blocks.doc, request, sessionReadIds, liveOutside);
  if (needsReach) recordCheckReach(blocks.doc, request, standingReachIds, liveOutside);
}
