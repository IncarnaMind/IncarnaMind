import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { Document, Mind, SearchScope } from "../api";
import type {
  ConversationFileSyncItem,
  ConversationFilesAdapter,
} from "./conversationFilesAdapter";
import { utf8BytesOf } from "./conversationFilesFormat";
import { clearManySettled } from "./conversationFilesHooks";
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
      const noteTexts = new Map<string, string>();
      for (const mind of deps.minds()) {
        if (mind.id === mindId || !isListedMind(mind) || !reach.mindIds.has(mind.id)) continue;
        // Hash live Note markdown so copies refresh right after every edit even while updatedAt stands still (#4392).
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

      let plannedDir = libraryDir;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const plan = planConversationFiles({
          libraryDir: plannedDir,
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
              : (noteTexts.get(entry.mindId) ?? ""),
        }));
        const synced = await deps.store.sync(
          conversationId,
          items,
          (sizes) => plan.renderIndex(sizes),
          plannedDir,
        );
        if ((generations.get(conversationId) ?? 0) !== genAtStart) {
          plans.delete(conversationId);
          return null;
        }
        const actualDir = synced?.libraryDir ?? plannedDir;
        if (actualDir !== plannedDir) {
          if (attempt === 0) {
            plannedDir = actualDir;
            continue;
          }
          throw new Error(
            `Mirrored library layout landed in ${actualDir}, expected ${plannedDir}.`,
          );
        }
        plans.set(conversationId, { plan, libraryDir: actualDir, roots });
        return { libraryDir: actualDir };
      }
      throw new Error("Mirrored library layout did not settle on a folder.");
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
      return clearManySettled(conversationIds, (id) => deps.store.clear(id));
    },

    clearAll(): Promise<void> {
      for (const id of [...plans.keys(), ...generations.keys()]) bump(id);
      plans.clear();
      return deps.store.clearAll();
    },
  };
}

export { createCoreConversationFilesLifecycle } from "./conversationFilesCleanup";
export {
  createConversationFilesCleaner,
  createCoreConversationFilesHooks,
} from "./conversationFilesHooks";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;
