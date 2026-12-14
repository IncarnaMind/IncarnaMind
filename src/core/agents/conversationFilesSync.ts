import { isListedMind } from "../../shared/listedMinds";
import type { UnitText } from "../../shared/units";
import type { Document, Mind, SearchScope } from "../api";
import type { Footnote } from "../mindText";
import type { Database } from "../storage";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import {
  type ConversationFileDocMeta,
  type ConversationFileFolderMeta,
  type ConversationFileLookup,
  type ConversationFileNoteMeta,
  type ConversationFilePlan,
  type ConversationFileUnreadyMeta,
  formatDocumentUnitsText,
  lookupConversationFile,
  planConversationFiles,
} from "./conversationFilesPlan";
import type { ConversationFilesTurnHooks } from "./conversationFilesTurn";

export interface ConversationReachSnapshot {
  readonly nothingShared: boolean;
  readonly documentIds: ReadonlySet<string>;
  readonly mindIds: ReadonlySet<string>;
  readonly notSharedCount: number;
}

export interface ConversationFilesSyncDeps {
  readonly store: ConversationFilesAdapter;
  reach(pairingId: string, mindId: string, scope?: SearchScope): ConversationReachSnapshot;
  folders(): readonly ConversationFileFolderMeta[];
  folderByDocument?(): ReadonlyMap<string, string>;
  documents(): readonly Document[];
  minds(): readonly Mind[];
  readUnits(documentId: string): readonly UnitText[];
  readFallbackPassages?(documentId: string): readonly { page?: number | null; text: string }[];
  readNoteText(mindId: string, inScopeDocumentIds: ReadonlySet<string>): string;
}

function unreadyReasonOf(doc: Document): ConversationFileUnreadyMeta["reason"] | null {
  if (doc.fileStatus === "missing") return "missing";
  if (doc.status === "queued" || doc.status === "extracting") return "reading";
  if (doc.status === "no-text") return "no-text";
  if (doc.status === "failed") {
    const partialPdf =
      doc.failure?.reason === "pages-unread" || doc.failure?.reason === "forms-unread";
    return partialPdf ? null : "failed";
  }
  return null;
}

/**
 * Coordinates per-conversation mirrored Library files in core without Node built-ins (#4392):
 * computes live reach, plans safe unique paths and `library/INDEX.txt`, delegates incremental disk
 * writes and immediate cleanup to `ConversationFilesAdapter`, and retains each conversation's live
 * path map for step naming, reading coverage, Activity, and `report_check` file quotes.
 */
export function createConversationFilesSync(deps: ConversationFilesSyncDeps) {
  const plans = new Map<string, ConversationFilePlan>();

  const readDocumentText = (documentId: string): string => {
    const units = deps.readUnits(documentId);
    if (units.length > 0) return formatDocumentUnitsText(units);
    const fallback = deps.readFallbackPassages?.(documentId) ?? [];
    return fallback
      .map((each) =>
        each.page !== null && each.page !== undefined
          ? `[Page ${each.page}]\n${each.text}`
          : each.text,
      )
      .join("\n\n");
  };

  const prepare = async (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
  ): Promise<ConversationFilePlan> => {
    const reach = deps.reach(pairingId, mindId, scope);
    const folders = deps.folders();
    const folderMap = deps.folderByDocument?.();
    const allDocs = deps.documents();
    const documents: ConversationFileDocMeta[] = [];
    const unreadyDocuments: ConversationFileUnreadyMeta[] = [];

    for (const doc of allDocs) {
      if (!reach.documentIds.has(doc.id)) continue;
      const folderId = folderMap?.get(doc.id) ?? doc.folderId;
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
        size: doc.size,
      });
    }

    const notes: ConversationFileNoteMeta[] = [];
    for (const mind of deps.minds()) {
      if (mind.id === mindId || !isListedMind(mind) || !reach.mindIds.has(mind.id)) continue;
      notes.push({
        id: mind.id,
        title: mind.title || mind.autoTitle || "Untitled",
        folderId: mind.folderId,
        contentKey: `${mind.updatedAt}:${mind.title}:${mind.autoTitle}`,
        size: 0,
      });
    }

    const plan = planConversationFiles({
      folders,
      documents,
      unreadyDocuments,
      notes,
      notSharedCount: reach.notSharedCount,
      nothingShared: reach.nothingShared,
    });

    const items: ConversationFileSyncItem[] = plan.entries.map((entry) => ({
      relPath: entry.relPath,
      contentKey: entry.contentKey,
      readContent: () =>
        entry.kind === "document"
          ? readDocumentText(entry.documentId)
          : deps.readNoteText(entry.mindId, reach.documentIds),
    }));

    plans.set(conversationId, plan);
    await deps.store.sync(conversationId, items, plan.indexText);
    return plan;
  };

  return {
    prepare,

    lookup(conversationId: string, rawPath: string): ConversationFileLookup | null {
      const plan = plans.get(conversationId);
      return plan ? lookupConversationFile(plan, rawPath) : null;
    },

    async clear(conversationId: string): Promise<void> {
      plans.delete(conversationId);
      await deps.store.clear(conversationId);
    },

    async clearMany(conversationIds: readonly string[]): Promise<void> {
      for (const id of conversationIds) plans.delete(id);
      await Promise.all(conversationIds.map((id) => deps.store.clear(id)));
    },

    async clearAll(): Promise<void> {
      plans.clear();
      await deps.store.clearAll();
    },
  };
}

export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;

/** Builds the `ConversationFilesTurnHooks` wired from `core.ts` into `createOwnAiConversations` (#4392). */
export function createCoreConversationFilesHooks(deps: {
  enabled: boolean;
  db: Database;
  store?: ConversationFilesAdapter;
  reach(pairingId: string, mindId: string, scope?: SearchScope): ConversationReachSnapshot;
  folders(): readonly ConversationFileFolderMeta[];
  documents(): readonly Document[];
  minds(): readonly Mind[];
  readUnits(documentId: string): readonly UnitText[];
  readFallbackPassages(documentId: string): readonly { page?: number | null; text: string }[];
  mindMarkdown(mindId: string, footnote: (attributes: Record<string, unknown>) => Footnote): string;
  recordFileRead(pairingId: string, documentId: string, name: string): void;
}): ConversationFilesTurnHooks | undefined {
  if (!deps.enabled) return undefined;
  const folderByDocument = (): ReadonlyMap<string, string> => {
    const rows = deps.db.all<{ document_id: string; group_id: string }>(
      `SELECT a.document_id, a.group_id
         FROM document_groups a
         JOIN library_groups g ON g.id = a.group_id
        WHERE g.deleted_at IS NULL AND a.deleted_at IS NULL AND a.group_id IS NOT NULL`,
    );
    const out = new Map<string, string>();
    for (const row of rows) out.set(row.document_id, row.group_id);
    return out;
  };
  const sync = deps.store
    ? createConversationFilesSync({
        store: deps.store,
        reach: deps.reach,
        folders: deps.folders,
        folderByDocument,
        documents: deps.documents,
        minds: deps.minds,
        readUnits: deps.readUnits,
        readFallbackPassages: deps.readFallbackPassages,
        readNoteText: (mindId) =>
          deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
      })
    : null;
  return {
    prepare: async (conversationId, pairingId, mindId, scope) => {
      if (sync) await sync.prepare(conversationId, pairingId, mindId, scope);
    },
    lookup: (conversationId, rawPath) => sync?.lookup(conversationId, rawPath) ?? null,
    clear: async (conversationId) => {
      if (sync) await sync.clear(conversationId);
    },
    clearMany: async (conversationIds) => {
      if (sync) await sync.clearMany(conversationIds);
    },
    clearAll: async () => {
      if (sync) await sync.clearAll();
    },
    recordFileRead: deps.recordFileRead,
  };
}
