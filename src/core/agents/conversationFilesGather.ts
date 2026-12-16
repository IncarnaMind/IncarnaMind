import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { DocumentFileStatus, DocumentKind, DocumentStatus, Mind, SearchScope } from "../api";
import { utf8BytesOf } from "./conversationFilesFormat";
import { unreadyReasonOf } from "./conversationFilesLayout";
import type {
  ConversationFileDocMeta,
  ConversationFileFolderMeta,
  ConversationFileNoteMeta,
  ConversationFileUnreadyMeta,
} from "./conversationFilesPlan";

export interface ConversationReachSnapshot {
  readonly nothingShared: boolean;
  readonly documentIds: ReadonlySet<string>;
  readonly mindIds: ReadonlySet<string>;
  readonly notSharedCount: number;
}

export interface ConversationFileSourceDoc {
  readonly id: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly folderId: string | null;
  readonly contentHash: string;
  readonly updatedAt: string;
  readonly status: DocumentStatus;
  readonly fileStatus: DocumentFileStatus;
  readonly failureReason: string | null;
}

export interface ConversationFilesGatherDeps {
  reach(pairingId: string, mindId: string, scope?: SearchScope): ConversationReachSnapshot;
  folders(): readonly ConversationFileFolderMeta[];
  folderByDocument?(): ReadonlyMap<string, string>;
  documents(): readonly ConversationFileSourceDoc[];
  minds(): readonly Mind[];
  readNoteText(mindId: string, inScopeDocumentIds: ReadonlySet<string>): string;
}

/** Everything a conversation's layout is planned from, read from the Library as it is now. */
export interface ConversationFilesInputs {
  readonly reach: ConversationReachSnapshot;
  readonly folders: readonly ConversationFileFolderMeta[];
  readonly documents: ConversationFileDocMeta[];
  readonly unreadyDocuments: ConversationFileUnreadyMeta[];
  readonly notes: ConversationFileNoteMeta[];
  readonly noteTexts: ReadonlyMap<string, string>;
}

/** Reads a layout's inputs in slices; null once `abandoned` says the layout is no longer wanted. */
export async function gatherConversationFiles(
  deps: ConversationFilesGatherDeps,
  pairingId: string,
  mindId: string,
  scope: SearchScope | undefined,
  maybeYield: () => Promise<void>,
  abandoned: () => boolean,
): Promise<ConversationFilesInputs | null> {
  const reach = deps.reach(pairingId, mindId, scope);
  await maybeYield();
  if (abandoned()) return null;
  const folders = deps.folders();
  const folderMap = deps.folderByDocument?.();
  await maybeYield();
  if (abandoned()) return null;
  const allDocs = deps.documents();
  await maybeYield();
  if (abandoned()) return null;

  const documents: ConversationFileDocMeta[] = [];
  const unreadyDocuments: ConversationFileUnreadyMeta[] = [];
  for (let i = 0; i < allDocs.length; i += 1) {
    if (i > 0 && i % 500 === 0) {
      await maybeYield();
      if (abandoned()) return null;
    }
    const doc = allDocs[i];
    if (!doc || !reach.documentIds.has(doc.id)) continue;
    const folderId = folderMap?.get(doc.id) ?? doc.folderId;
    const reason = unreadyReasonOf(doc);
    if (reason !== null) {
      unreadyDocuments.push({ id: doc.id, name: doc.name, kind: doc.kind, folderId, reason });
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
  const allMinds = deps.minds();
  for (let i = 0; i < allMinds.length; i += 1) {
    if (i > 0 && i % 10 === 0) {
      await maybeYield();
      if (abandoned()) return null;
    }
    const mind = allMinds[i];
    if (!mind || mind.id === mindId || !isListedMind(mind) || !reach.mindIds.has(mind.id)) {
      continue;
    }
    const text = deps.readNoteText(mind.id, reach.documentIds);
    noteTexts.set(mind.id, text);
    notes.push({
      id: mind.id,
      title: mind.title || mind.autoTitle || "Untitled",
      folderId: mind.folderId,
      contentKey: `note:${mind.title}:${mind.autoTitle}:${text.length}:${targetHash(text)}`,
      size: utf8BytesOf(text),
    });
  }
  return { reach, folders, documents, unreadyDocuments, notes, noteTexts };
}

/**
 * The inputs as one string: equal strings plan the same files with the same contents, so a layout
 * made while the User typed still holds at Send when this hasn't changed (#4392).
 */
export function conversationFilesInputsKey(
  inputs: ConversationFilesInputs,
  libraryDir: string,
): string {
  const { reach } = inputs;
  return JSON.stringify([
    libraryDir,
    reach.nothingShared,
    reach.notSharedCount,
    inputs.folders,
    inputs.documents,
    inputs.unreadyDocuments,
    inputs.notes,
  ]);
}
