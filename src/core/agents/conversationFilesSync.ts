import { isListedMind } from "../../shared/listedMinds";
import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { Document, Mind, SearchScope } from "../api";
import type { Footnote } from "../mindText";
import type { Database } from "../storage";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import {
  CONVERSATION_LIBRARY_DIR,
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
  log?: Logger;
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
  const plans = new Map<
    string,
    { plan: ConversationFilePlan; libraryDir: string; roots: readonly string[] }
  >();
  const generations = new Map<string, number>();

  const bump = (id: string) => {
    generations.set(id, (generations.get(id) ?? 0) + 1);
  };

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

  const clearAfterFailure = async (conversationId: string): Promise<void> => {
    bump(conversationId);
    plans.delete(conversationId);
    try {
      await deps.store.clear(conversationId);
    } catch (error) {
      deps.log?.warn("agents.conversationFiles.clearAfterFailureFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
  };

  const prepare = async (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
  ): Promise<{ libraryDir: string } | null> => {
    const genAtStart = generations.get(conversationId) ?? 0;
    try {
      const target = await deps.store.resolveTarget?.(conversationId);
      if ((generations.get(conversationId) ?? 0) !== genAtStart) return null;
      const libraryDir = target?.libraryDir ?? CONVERSATION_LIBRARY_DIR;
      const roots = target
        ? [...new Set([target.conversationDir, target.realConversationDir].filter((p) => p !== ""))]
        : [];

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
        libraryDir,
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

      await deps.store.sync(conversationId, items, (sizes) => plan.renderIndex(sizes), libraryDir);
      if ((generations.get(conversationId) ?? 0) !== genAtStart) {
        plans.delete(conversationId);
        return null;
      }
      plans.set(conversationId, { plan, libraryDir, roots });
      return { libraryDir };
    } catch (error) {
      await clearAfterFailure(conversationId);
      throw error;
    }
  };

  return {
    prepare,

    libraryDir(conversationId: string): string | null {
      return plans.get(conversationId)?.libraryDir ?? null;
    },

    lookup(
      conversationId: string,
      rawPath: string,
      options?: { readonly allowRelative?: boolean },
    ): ConversationFileLookup | null {
      const saved = plans.get(conversationId);
      if (!saved) return null;
      return lookupConversationFile(saved.plan, rawPath, {
        roots: saved.roots,
        allowRelative: options?.allowRelative,
      });
    },

    clear(conversationId: string): Promise<void> {
      bump(conversationId);
      plans.delete(conversationId);
      return deps.store.clear(conversationId);
    },

    clearMany(conversationIds: readonly string[]): Promise<void> {
      for (const id of conversationIds) {
        bump(id);
        plans.delete(id);
      }
      return Promise.all(conversationIds.map((id) => deps.store.clear(id))).then(() => undefined);
    },

    clearAll(): Promise<void> {
      for (const id of [...plans.keys(), ...generations.keys()]) bump(id);
      plans.clear();
      return deps.store.clearAll();
    },
  };
}

export { createCoreConversationFilesLifecycle } from "./conversationFilesCleanup";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;

/** Builds the `ConversationFilesTurnHooks` wired from `core.ts` into `createOwnAiConversations` (#4392). */
export function createCoreConversationFilesHooks(deps: {
  adapters: {
    conversationFiles?: boolean;
    conversationFilesStore?: ConversationFilesAdapter;
    log?: Logger;
  };
  db: Database;
  agents: {
    conversationReach(
      pairingId: string,
      mindId: string,
      chosenScope?: SearchScope | null,
      explicitScopeDocs?: readonly string[] | null,
    ): ConversationReachSnapshot;
    recordFileRead(pairingId: string, documentId: string, name: string): void;
  };
  mindScope(mindId: string): SearchScope | null;
  resolveScope(scope: SearchScope, mindId: string): readonly string[] | null;
  library: { folders(): readonly ConversationFileFolderMeta[] };
  documents: {
    list(): readonly Document[];
    readUnits(documentId: string): { units: readonly UnitText[] };
    passagesCovering(
      documentId: string,
      from: number | null,
      to: number | null,
    ): readonly { page?: number | null; text: string }[];
  };
  minds: { list(): readonly Mind[] };
  mindMarkdown(mindId: string, footnote: (attributes: Record<string, unknown>) => Footnote): string;
}): ConversationFilesTurnHooks | undefined {
  if (deps.adapters.conversationFiles !== true) return undefined;
  const hasScope = (s: SearchScope) =>
    s.folderIds.length > 0 || s.documentIds.length > 0 || s.tagIds.length > 0;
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
  const sync = deps.adapters.conversationFilesStore
    ? createConversationFilesSync({
        store: deps.adapters.conversationFilesStore,
        reach: (pairingId, mindId, scope) =>
          deps.agents.conversationReach(
            pairingId,
            mindId,
            scope ?? deps.mindScope(mindId),
            scope && hasScope(scope) ? (deps.resolveScope(scope, mindId) ?? []) : null,
          ),
        folders: () => deps.library.folders(),
        folderByDocument,
        documents: () => deps.documents.list(),
        minds: () => deps.minds.list(),
        readUnits: (documentId) => deps.documents.readUnits(documentId).units,
        readFallbackPassages: (documentId) =>
          deps.documents.passagesCovering(documentId, null, null),
        readNoteText: (mindId) =>
          deps.mindMarkdown(mindId, () => ({ source: "", unverified: false })),
        log: deps.adapters.log,
      })
    : null;
  return {
    prepare: async (conversationId, pairingId, mindId, scope) =>
      sync ? sync.prepare(conversationId, pairingId, mindId, scope) : null,
    libraryDir: (conversationId) => sync?.libraryDir(conversationId) ?? null,
    lookup: (conversationId, rawPath, options) =>
      sync?.lookup(conversationId, rawPath, options) ?? null,
    clear: (conversationId) => (sync ? sync.clear(conversationId) : Promise.resolve()),
    clearMany: (conversationIds) => (sync ? sync.clearMany(conversationIds) : Promise.resolve()),
    clearAll: () => (sync ? sync.clearAll() : Promise.resolve()),
    recordFileRead: deps.agents.recordFileRead,
  };
}
