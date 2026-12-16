import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { Mind } from "../api";
import { utf8BytesOf } from "./conversationFilesFormat";
import { unreadyReasonOf } from "./conversationFilesLayout";
import type {
  ConversationFileDocMeta,
  ConversationFileNoteMeta,
  ConversationFileUnreadyMeta,
} from "./conversationFilesPlan";
import type { ConversationFileSourceDoc, ConversationReachSnapshot } from "./conversationFilesSync";

/**
 * The Documents and other Notes a conversation's program may read, as file metadata, with each
 * Note's text read once; null once `abandoned` says the layout was given up (#4392).
 */
export async function gatherConversationFiles(input: {
  readonly reach: ConversationReachSnapshot;
  readonly documents: readonly ConversationFileSourceDoc[];
  readonly folderByDocument: ReadonlyMap<string, string> | undefined;
  readonly minds: readonly Mind[];
  readonly ownMindId: string;
  readNoteText(mindId: string, inScopeDocumentIds: ReadonlySet<string>): string;
  maybeYield(): Promise<void>;
  abandoned(): boolean;
}): Promise<{
  readonly documents: ConversationFileDocMeta[];
  readonly unreadyDocuments: ConversationFileUnreadyMeta[];
  readonly notes: ConversationFileNoteMeta[];
  readonly noteTexts: Map<string, string>;
} | null> {
  const documents: ConversationFileDocMeta[] = [];
  const unreadyDocuments: ConversationFileUnreadyMeta[] = [];
  for (let i = 0; i < input.documents.length; i += 1) {
    if (i > 0 && i % 500 === 0) {
      await input.maybeYield();
      if (input.abandoned()) return null;
    }
    const doc = input.documents[i];
    if (!doc || !input.reach.documentIds.has(doc.id)) continue;
    const folderId = input.folderByDocument?.get(doc.id) ?? doc.folderId;
    const reason = unreadyReasonOf(doc);
    if (reason !== null) {
      unreadyDocuments.push({
        id: doc.id,
        name: doc.name,
        kind: doc.kind,
        folderId,
        reason,
      });
      continue;
    }
    documents.push({
      id: doc.id,
      name: doc.name,
      kind: doc.kind,
      folderId,
      contentHash: doc.contentHash,
      contentKey: `${doc.contentHash}:${doc.updatedAt}:${doc.status}`,
      size: 0,
    });
  }

  const notes: ConversationFileNoteMeta[] = [];
  const noteTexts = new Map<string, string>();
  for (let i = 0; i < input.minds.length; i += 1) {
    if (i > 0 && i % 10 === 0) {
      await input.maybeYield();
      if (input.abandoned()) return null;
    }
    const mind = input.minds[i];
    if (
      !mind ||
      mind.id === input.ownMindId ||
      !isListedMind(mind) ||
      !input.reach.mindIds.has(mind.id)
    ) {
      continue;
    }
    const text = input.readNoteText(mind.id, input.reach.documentIds);
    noteTexts.set(mind.id, text);
    notes.push({
      id: mind.id,
      title: mind.title || mind.autoTitle || "Untitled",
      folderId: mind.folderId,
      contentKey: `note:${targetHash(`${mind.title}\n${mind.autoTitle}`)}:${text.length}:${targetHash(text)}`,
      size: utf8BytesOf(text),
    });
  }
  return { documents, unreadyDocuments, notes, noteTexts };
}
