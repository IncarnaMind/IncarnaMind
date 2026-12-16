import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { UnitText } from "../../shared/units";
import type { Mind } from "../api";
import { collectSyncDocuments } from "./conversationFilesLayout";
import {
  type ConversationFileDocMeta,
  type ConversationFileNoteMeta,
  type ConversationFileUnreadyMeta,
  formatDocumentUnitsText,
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
  const collected = await collectSyncDocuments({
    allDocs: input.documents,
    documentIds: input.reach.documentIds,
    folderMap: input.folderByDocument,
    maybeYield: input.maybeYield,
    abandoned: input.abandoned,
  });
  if (!collected) return null;
  const { documents, unreadyDocuments } = collected;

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
      size: 0,
    });
  }
  return { documents, unreadyDocuments, notes, noteTexts };
}

/** A Document's text as its copy holds it: its units, else its Passages page by page. */
export function documentTextOf(
  source: {
    readUnits(documentId: string): readonly UnitText[];
    readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
  },
  documentId: string,
): string {
  const units = source.readUnits(documentId);
  if (units.length > 0) return formatDocumentUnitsText(units);
  const fallback = source.readFallbackPassages?.(documentId) ?? [];
  return fallback
    .map((each) =>
      each.page !== null && each.page !== undefined
        ? `[Page ${each.page}]\n${each.text}`
        : each.text,
    )
    .join("\n\n");
}
