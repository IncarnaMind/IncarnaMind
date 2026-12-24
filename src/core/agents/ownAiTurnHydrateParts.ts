import type * as Y from "yjs";
import { decisionsOn, pendingProposals } from "../../shared/proposals";
import type { NoteAction, NoteTurnChange, NoteTurnReading } from "../api";
import type { Database } from "../storage";
import { hydrateClosedOurTool } from "./ourToolAskTarget";
import type { LiveDocumentLookup } from "./readCoverage";

/** Hydrates closed permission questions for `rows`, refreshing Note titles and visible Document names (#4862, #4887). */
export function hydrateClosedQuestions(
  db: Database,
  rows: readonly { id: string; conversation_id: string; mind_id: string }[],
  pairingIdByConversation: ReadonlyMap<string, string>,
  statusOf: (mindId: string, fallback: string) => { title: string; deleted: boolean },
  liveDocuments:
    | ((pairingId: string, mindId: string, documentIds: readonly string[]) => LiveDocumentLookup)
    | undefined,
): Map<string, NoteAction[]> {
  const closed = new Map<string, NoteAction[]>();
  if (rows.length === 0) return closed;
  const turnIds = rows.map((row) => row.id);
  const rowByTurnId = new Map(rows.map((row) => [row.id, row]));
  for (const each of db.all<{
    turn_id: string;
    kind: NoteAction["kind"];
    value: string;
    server: string | null;
    our_tool: string | null;
  }>(
    `SELECT q.turn_id, q.kind, q.value, q.server, q.our_tool FROM own_ai_questions q
     WHERE q.turn_id IN (SELECT value FROM json_each(?))
       AND q.answer = 'closed' AND q.deleted_at IS NULL
     ORDER BY q.created_at, q.rowid`,
    [JSON.stringify(turnIds)],
  )) {
    const turnRow = rowByTurnId.get(each.turn_id);
    const turnPairingId = turnRow
      ? (pairingIdByConversation.get(turnRow.conversation_id) ?? "")
      : "";
    const documentNames = (docIds: readonly string[]): readonly string[] | null => {
      if (!liveDocuments || !turnRow || turnPairingId === "") return null;
      const lookup = liveDocuments(turnPairingId, turnRow.mind_id, docIds);
      return docIds.map(
        (id) => lookup.readable.get(id)?.name ?? lookup.unreadable.get(id)?.name ?? "",
      );
    };
    const ourTool = hydrateClosedOurTool(
      each.our_tool,
      statusOf,
      { kind: each.kind, value: each.value, server: each.server },
      documentNames,
    );
    const action: NoteAction = {
      kind: each.kind,
      value: each.value,
      ...(each.server !== null && { server: each.server }),
      ...(ourTool !== undefined && { ourTool }),
    };
    closed.set(each.turn_id, [...(closed.get(each.turn_id) ?? []), action]);
  }
  return closed;
}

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
