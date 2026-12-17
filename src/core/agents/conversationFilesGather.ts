import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { DocumentFileStatus, DocumentKind, DocumentStatus, Mind, SearchScope } from "../api";
import type { Database } from "../storage";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import type { ConversationScopeNotice } from "./conversationFilesFormat";
import { collectSyncDocuments } from "./conversationFilesLayout";
import type { ConversationBindingsMap } from "./conversationFilesPaths";
import {
  type ConversationFileDocMeta,
  type ConversationFileFolderMeta,
  type ConversationFileNoteMeta,
  type ConversationFilePlan,
  type ConversationFileUnreadyMeta,
  formatDocumentUnitsText,
} from "./conversationFilesPlan";

export interface ConversationReachSnapshot {
  readonly nothingShared: boolean;
  readonly documentIds: ReadonlySet<string>;
  readonly mindIds: ReadonlySet<string>;
  readonly notSharedCount: number;
  readonly scopeNotice?: ConversationScopeNotice | null;
  readonly ownTranscriptId?: string | null;
}

export interface SavedConversationPlan {
  readonly plan: ConversationFilePlan;
  readonly libraryDir: string;
  readonly roots: readonly string[];
  readonly pairingId: string;
  readonly mindId: string;
  readonly scope: SearchScope | undefined;
  readonly usedAt: number | undefined;
  readonly bindings: ConversationBindingsMap;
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
  readonly notRead?: string | null;
}

export interface ConversationFilesSyncDeps {
  readonly store: ConversationFilesAdapter;
  reach(
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
    allDocuments?: boolean,
  ): ConversationReachSnapshot;
  folders(): readonly ConversationFileFolderMeta[];
  folderByDocument?(): ReadonlyMap<string, string>;
  documents(): readonly ConversationFileSourceDoc[];
  minds(): readonly Mind[];
  readUnits(documentId: string): readonly UnitText[];
  readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
  readNoteText(mindId: string, inScopeDocumentIds: ReadonlySet<string>): string;
  nowMs?(): number;
  afterLayout?(conversationId: string): Promise<void>;
  /** Aborted once the files start closing: a layout under way stops at its next step (#1741). */
  closing?: AbortSignal;
  /** Conversations with a request running now. */
  activeConversationIds?(): ReadonlySet<string>;
  log?: Logger;
}

export function readFolderByDocument(db: Database): ReadonlyMap<string, string> {
  const rows = db.all<{ document_id: string; group_id: string }>(
    `SELECT a.document_id, a.group_id
       FROM document_groups a
       JOIN library_groups g ON g.id = a.group_id
      WHERE g.deleted_at IS NULL AND a.deleted_at IS NULL AND a.group_id IS NOT NULL`,
  );
  const out = new Map<string, string>();
  for (const row of rows) out.set(row.document_id, row.group_id);
  return out;
}

export function readConversationSourceDocs(
  db: Database,
  rows: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: DocumentKind;
    readonly contentHash: string;
    readonly status: DocumentStatus;
    readonly fileStatus: DocumentFileStatus;
  }[],
  unreadPartial: readonly { readonly id: string; readonly notRead: string }[] = [],
): ConversationFileSourceDoc[] {
  const notReadById = new Map(unreadPartial.map((each) => [each.id, each.notRead]));
  const metaById = new Map(
    db
      .all<{
        id: string;
        folder_id: string | null;
        updated_at: string;
        failure_reason: string | null;
      }>("SELECT id, folder_id, updated_at, failure_reason FROM documents WHERE deleted_at IS NULL")
      .map((row) => [row.id, row]),
  );
  return rows.map((row) => {
    const meta = metaById.get(row.id);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      folderId: meta?.folder_id ?? null,
      contentHash: row.contentHash,
      updatedAt: meta?.updated_at ?? "",
      status: row.status,
      fileStatus: row.fileStatus,
      failureReason: meta?.failure_reason ?? null,
      notRead: notReadById.get(row.id) ?? null,
    };
  });
}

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

/** A Document's text as its copy holds it: its units, else its Passages page by page, under a `[Not read: …]` line when part of it wasn't read. */
export function documentTextOf(
  source: {
    readUnits(documentId: string): readonly UnitText[];
    readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
  },
  documentId: string,
  notRead?: string,
): string {
  const units = source.readUnits(documentId);
  const text =
    units.length > 0
      ? formatDocumentUnitsText(units)
      : (source.readFallbackPassages?.(documentId) ?? [])
          .map((each) =>
            each.page !== null && each.page !== undefined
              ? `[Page ${each.page}]\n${each.text}`
              : each.text,
          )
          .join("\n\n");
  if (!notRead) return text;
  return text !== "" ? `[Not read: ${notRead}]\n\n${text}` : `[Not read: ${notRead}]`;
}
