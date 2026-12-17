import type * as Y from "yjs";
import { decisionsOn, pendingProposals } from "../../shared/proposals";
import type { NoteTurnChange, NoteTurnReading } from "../api";
import type { LiveDocumentLookup } from "./readCoverage";

/** Refreshes a persisted reading summary's Document names against live readable/unreadable titles. */
export function refreshReadingNames(
  reading: NoteTurnReading | null,
  liveDocuments:
    | ((pairingId: string, mindId: string, documentIds: readonly string[]) => LiveDocumentLookup)
    | undefined,
  pairingId: string,
  mindId: string,
): NoteTurnReading | null {
  if (!reading || !liveDocuments || pairingId === "") return reading;
  const refreshIds = [
    ...new Set([
      ...reading.documents.map((doc) => doc.documentId),
      ...(reading.alsoRead ?? []).map((doc) => doc.documentId),
      ...(reading.unreadable ?? []).map((doc) => doc.documentId),
    ]),
  ];
  if (refreshIds.length === 0) return reading;
  const lookup = liveDocuments(pairingId, mindId, refreshIds);
  if (lookup.readable.size === 0 && lookup.unreadable.size === 0) return reading;
  const nameOf = (documentId: string): string | null =>
    lookup.readable.get(documentId)?.name ?? lookup.unreadable.get(documentId)?.name ?? null;
  const rename = <T extends { documentId: string; name: string }>(list: readonly T[]): T[] =>
    list.map((doc) => {
      const name = nameOf(doc.documentId);
      return name !== null ? { ...doc, name } : doc;
    });
  return {
    ...reading,
    documents: rename(reading.documents),
    ...(reading.alsoRead && { alsoRead: rename(reading.alsoRead) }),
    ...(reading.unreadable && { unreadable: rename(reading.unreadable) }),
  };
}

/** Hydrates one persisted Note-change card with live title, waiting count, and accepted count. */
export function hydrateNoteChangeCard(
  card: NoteTurnChange,
  statusOf: (mindId: string, fallback: string) => { title: string; deleted: boolean },
  mindBlocks: (<T>(mindId: string, look: (blocks: Y.XmlFragment) => T) => T) | undefined,
): NoteTurnChange {
  const noteInfo = statusOf(card.mindId, card.title);
  if (noteInfo.deleted || !mindBlocks) return { ...card, title: noteInfo.title };
  const hasLanded =
    card.changed > 0 ||
    card.added > 0 ||
    card.removed > 0 ||
    card.tablesAdded > 0 ||
    card.tablesRemoved > 0;
  const wReqs = card.waitingRequests ?? (hasLanded ? [] : card.requests);
  if (wReqs.length === 0) return { ...card, title: noteInfo.title };
  try {
    const reqSet = new Set(wReqs);
    const live = mindBlocks(card.mindId, (blocks) => {
      const liveWaiting = pendingProposals(blocks).filter((ref) => reqSet.has(ref.request)).length;
      const doc = blocks.doc;
      const accepted = doc
        ? wReqs.reduce((sum, req) => sum + decisionsOn(doc, req).accepted, 0)
        : 0;
      return { liveWaiting, accepted };
    });
    return {
      ...card,
      title: noteInfo.title,
      changed: card.changed + live.accepted,
      waiting: live.liveWaiting,
      ...(live.accepted > 0 && { accepted: live.accepted }),
      ...(card.waitingRequests && { waitingRequests: card.waitingRequests }),
    };
  } catch {
    return { ...card, title: noteInfo.title };
  }
}
