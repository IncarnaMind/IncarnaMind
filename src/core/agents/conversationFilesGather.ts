import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { UnitText } from "../../shared/units";
import type { DocumentFileStatus, DocumentKind, DocumentStatus, Mind, SearchScope } from "../api";
import type { Database } from "../storage";
import type { ConversationScopeNotice } from "./conversationFilesFormat";
import { collectSyncDocuments } from "./conversationFilesLayout";
import {
  type ConversationFileDocMeta,
  type ConversationFileFolderMeta,
  type ConversationFileNoteMeta,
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

export interface ConversationFilesGatherDeps {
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
  readNoteText(mindId: string, inScopeDocumentIds: ReadonlySet<string>): string;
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
  allDocuments: boolean | undefined,
  maybeYield: () => Promise<void>,
  abandoned: () => boolean,
): Promise<ConversationFilesInputs | null> {
  const reach = deps.reach(pairingId, mindId, scope, allDocuments);
  await maybeYield();
  if (abandoned()) return null;
  const folders = deps.folders();
  const folderMap = deps.folderByDocument?.();
  await maybeYield();
  if (abandoned()) return null;
  const allDocs = deps.documents();
  await maybeYield();
  if (abandoned()) return null;

  const collected = await collectSyncDocuments({
    allDocs,
    documentIds: reach.documentIds,
    folderMap,
    maybeYield,
    abandoned,
  });
  if (!collected) return null;
  const { documents, unreadyDocuments } = collected;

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
      contentKey: `note:${targetHash(`${mind.title}\n${mind.autoTitle}`)}:${text.length}:${targetHash(text)}`,
      size: 0,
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
    reach.scopeNotice ?? null,
    reach.ownTranscriptId ?? null,
    inputs.folders,
    inputs.documents,
    inputs.unreadyDocuments,
    inputs.notes,
  ]);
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
