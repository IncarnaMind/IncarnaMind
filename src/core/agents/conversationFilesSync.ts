import { isListedMind } from "../../shared/listedMinds";
import { targetHash } from "../../shared/proposals";
import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { DocumentFileStatus, DocumentKind, DocumentStatus, Mind, SearchScope } from "../api";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import { type ConversationScopeNotice, relPathBudgetFor } from "./conversationFilesFormat";
import { clearManySettled } from "./conversationFilesHooks";
import {
  buildConversationSyncItems,
  collectSyncDocuments,
  createCoreSliceYielder,
} from "./conversationFilesLayout";
import {
  bindingsToRecord,
  type ConversationBindingsMap,
  lookupHistoricalBinding,
  mergeConversationBindings,
  updateDocumentBindings,
} from "./conversationFilesPaths";
import {
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileFolderMeta,
  type ConversationFileLookup,
  type ConversationFileNoteMeta,
  type ConversationFilePlan,
  formatDocumentUnitsText,
  lookupConversationFile,
  planConversationFiles,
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
  log?: Logger;
}

/**
 * Coordinates per-conversation mirrored Library files in core without Node built-ins (#4392):
 * computes live reach, plans Windows-safe unique paths and `library/INDEX.txt`, slices large
 * prepares so the event loop stays responsive, delegates incremental disk writes and cleanup to
 * `ConversationFilesAdapter`, and retains each conversation's live path map during requests.
 */
export function createConversationFilesSync(deps: ConversationFilesSyncDeps) {
  const plans = new Map<
    string,
    {
      plan: ConversationFilePlan;
      libraryDir: string;
      roots: readonly string[];
      bindings: ConversationBindingsMap;
    }
  >();
  const bindingsByConv = new Map<string, ConversationBindingsMap>();
  const reservedByConv = new Map<string, Set<string>>();
  const generations = new Map<string, number>();
  const inFlight = new Set<string>();
  const bump = (id: string) => generations.set(id, (generations.get(id) ?? 0) + 1);
  const readDocumentText = (documentId: string): string => {
    const units = deps.readUnits(documentId);
    if (units.length > 0) return formatDocumentUnitsText(units);
    return (deps.readFallbackPassages?.(documentId) ?? [])
      .map((each) => (each.page != null ? `[Page ${each.page}]\n${each.text}` : each.text))
      .join("\n\n");
  };

  const dropState = (conversationId: string) => {
    plans.delete(conversationId);
    bindingsByConv.delete(conversationId);
    reservedByConv.delete(conversationId);
  };
  const clearAfterFailure = async (conversationId: string): Promise<void> => {
    bump(conversationId);
    dropState(conversationId);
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
    stillAllowed?: () => boolean,
    allDocuments?: boolean,
  ): Promise<{ libraryDir: string; documentCount: number } | null> => {
    const genAtStart = generations.get(conversationId) ?? 0;
    const isStale = () => (generations.get(conversationId) ?? 0) !== genAtStart;
    const abandoned = () => isStale() || stillAllowed?.() === false;
    inFlight.add(conversationId);
    try {
      const target = await deps.store.resolveTarget?.(conversationId);
      if (abandoned()) return null;
      const libraryDir = target?.libraryDir ?? CONVERSATION_LIBRARY_DIR;
      const roots = target
        ? [...new Set([target.conversationDir, target.realConversationDir].filter((p) => p !== ""))]
        : [];
      const maybeYield = createCoreSliceYielder();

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

      const mergedBindings = mergeConversationBindings(
        bindingsByConv.get(conversationId),
        target?.bindings,
      );
      const previousBindings = bindingsToRecord(mergedBindings);
      const mergedReserved = new Set<string>(reservedByConv.get(conversationId) ?? []);
      for (const path of target?.reservedPaths ?? []) mergedReserved.add(path);
      const reservedPaths = mergedReserved.size > 0 ? [...mergedReserved] : undefined;

      let plannedDir = libraryDir;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await maybeYield();
        if (abandoned()) return null;
        const budget = target
          ? relPathBudgetFor(target.conversationDir, target.realConversationDir, plannedDir)
          : undefined;
        const plan = planConversationFiles({
          libraryDir: plannedDir,
          ...(budget && {
            maxRelPathChars: budget.maxRelPathChars,
            maxDirChars: budget.maxDirChars,
          }),
          folders,
          documents,
          unreadyDocuments,
          notes,
          notSharedCount: reach.notSharedCount,
          nothingShared: reach.nothingShared,
          scopeNotice: reach.scopeNotice,
          ownTranscriptId: reach.ownTranscriptId,
          previousBindings,
          ...(reservedPaths && { reservedPaths }),
        });
        await maybeYield();
        if (abandoned()) return null;
        const nextBindingsMap = updateDocumentBindings(mergedBindings, plan.entries);
        const items = buildConversationSyncItems(plan, readDocumentText, noteTexts);
        const synced = await deps.store.sync(
          conversationId,
          items,
          (sizes) => plan.renderIndex(sizes),
          plannedDir,
          deps.nowMs?.(),
          bindingsToRecord(nextBindingsMap),
        );
        if (isStale()) {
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
        bindingsByConv.set(conversationId, nextBindingsMap);
        if (mergedReserved.size > 0) reservedByConv.set(conversationId, mergedReserved);
        plans.set(conversationId, {
          plan,
          libraryDir: actualDir,
          roots,
          bindings: nextBindingsMap,
        });
        await deps.afterLayout?.(conversationId);
        return stillAllowed?.() === false
          ? null
          : { libraryDir: actualDir, documentCount: documents.length };
      }
      throw new Error("Mirrored library layout did not settle on a folder.");
    } catch (error) {
      if (stillAllowed?.() === false) return null;
      await clearAfterFailure(conversationId);
      throw error;
    } finally {
      inFlight.delete(conversationId);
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
      options?: { readonly allowRelative?: boolean; readonly includeHistorical?: boolean },
    ): ConversationFileLookup | null {
      const saved = plans.get(conversationId);
      if (!saved) return null;
      const live = lookupConversationFile(saved.plan, rawPath, {
        roots: saved.roots,
        allowRelative: options?.allowRelative,
      });
      if (live || !options?.includeHistorical) return live;
      return lookupHistoricalBinding(saved.bindings, saved.libraryDir, rawPath, {
        roots: saved.roots,
        allowRelative: options.allowRelative,
      });
    },

    forgetPlan: dropState,
    inFlightIds(): ReadonlySet<string> {
      return inFlight;
    },
    clear(conversationId: string): Promise<void> {
      bump(conversationId);
      dropState(conversationId);
      return deps.store.clear(conversationId);
    },
    clearMany(conversationIds: readonly string[]): Promise<void> {
      for (const id of conversationIds) {
        bump(id);
        dropState(id);
      }
      return clearManySettled(conversationIds, (id) => deps.store.clear(id));
    },
    clearAll(): Promise<void> {
      for (const id of [...plans.keys(), ...generations.keys()]) bump(id);
      plans.clear();
      bindingsByConv.clear();
      reservedByConv.clear();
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
