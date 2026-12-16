import type { UnitText } from "../../shared/units";
import type { Logger } from "../adapters";
import type { DocumentFileStatus, DocumentKind, DocumentStatus, Mind, SearchScope } from "../api";
import type { ConversationFilesAdapter } from "./conversationFilesAdapter";
import { syncItemsOf } from "./conversationFilesAssemble";
import { createKeptBindings } from "./conversationFilesBindingsKept";
import { clearManySettled } from "./conversationFilesClearMany";
import { relPathBudgetFor } from "./conversationFilesFormat";
import { documentTextOf, gatherConversationFiles } from "./conversationFilesGather";
import { createCoreSliceYielder } from "./conversationFilesLayout";
import {
  bindingsToRecord,
  type ConversationBindingsMap,
  lookupHistoricalBinding,
} from "./conversationFilesPaths";
import {
  CONVERSATION_LIBRARY_DIR,
  type ConversationFileFolderMeta,
  type ConversationFileLookup,
  type ConversationFilePlan,
  lookupConversationFile,
  planConversationFiles,
} from "./conversationFilesPlan";

export interface ConversationReachSnapshot {
  readonly nothingShared: boolean;
  readonly documentIds: ReadonlySet<string>;
  readonly mindIds: ReadonlySet<string>;
  readonly notSharedCount: number;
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
  reach(pairingId: string, mindId: string, scope?: SearchScope): ConversationReachSnapshot;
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

type LaidOut = { readonly libraryDir: string; readonly documentCount: number };

/**
 * Coordinates per-conversation mirrored Library files in core without Node built-ins (#4392):
 * computes live reach, plans Windows-safe unique paths and `library/INDEX.txt`, slices large
 * prepares so the event loop stays responsive, delegates incremental disk writes and cleanup to
 * `ConversationFilesAdapter`, and retains each conversation's live path map during requests.
 */
export function createConversationFilesSync(deps: ConversationFilesSyncDeps) {
  const plans = new Map<string, SavedConversationPlan>();
  const kept = createKeptBindings();
  const generations = new Map<string, number>();
  const inFlight = new Map<string, number>();
  const running = new Map<string, Set<Promise<unknown>>>();
  const newest = new Map<string, Promise<LaidOut | null>>();

  const bump = (id: string) => {
    generations.set(id, (generations.get(id) ?? 0) + 1);
  };

  const readDocumentText = (id: string, notRead?: string) => documentTextOf(deps, id, notRead);

  const dropState = (conversationId: string): void => {
    plans.delete(conversationId);
    kept.forget(conversationId);
  };

  const clearAfterFailure = async (conversationId: string): Promise<void> => {
    bump(conversationId);
    dropState(conversationId);
    await deps.store.clear(conversationId).catch((error: unknown) => {
      deps.log?.warn("agents.conversationFiles.clearAfterFailureFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    });
  };

  const prepare = (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope?: SearchScope,
    stillAllowed?: () => boolean,
    usedAt = deps.nowMs?.(),
  ): Promise<LaidOut | null> => {
    const runs = running.get(conversationId) ?? new Set<Promise<unknown>>();
    running.set(conversationId, runs);
    let run: Promise<LaidOut | null> | undefined;
    const overtaken = () => newest.get(conversationId) !== run;
    run = layOut(conversationId, pairingId, mindId, scope, stillAllowed, usedAt, overtaken);
    newest.set(conversationId, run);
    runs.add(run);
    const forget = () => {
      runs.delete(run);
      if (runs.size === 0 && running.get(conversationId) === runs) running.delete(conversationId);
    };
    run.then(forget, forget);
    return run;
  };

  const layOut = async (
    conversationId: string,
    pairingId: string,
    mindId: string,
    scope: SearchScope | undefined,
    stillAllowed: (() => boolean) | undefined,
    usedAt: number | undefined,
    overtaken: () => boolean,
  ): Promise<LaidOut | null> => {
    const genAtStart = generations.get(conversationId) ?? 0;
    const isStale = () => (generations.get(conversationId) ?? 0) !== genAtStart;
    const abandoned = () => isStale() || stillAllowed?.() === false;
    inFlight.set(conversationId, (inFlight.get(conversationId) ?? 0) + 1);
    try {
      const target = await deps.store.resolveTarget?.(conversationId);
      if (abandoned()) return null;
      const libraryDir = target?.libraryDir ?? CONVERSATION_LIBRARY_DIR;
      const roots = target
        ? [...new Set([target.conversationDir, target.realConversationDir].filter((p) => p !== ""))]
        : [];
      const maybeYield = createCoreSliceYielder();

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

      const gathered = await gatherConversationFiles({
        reach,
        documents: allDocs,
        folderByDocument: folderMap,
        minds: deps.minds(),
        ownMindId: mindId,
        readNoteText: deps.readNoteText,
        maybeYield,
        abandoned,
      });
      if (!gathered) return null;
      const { documents, unreadyDocuments, notes, noteTexts } = gathered;

      const bindings = kept.before(conversationId, target);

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
          previousBindings: bindingsToRecord(bindings.merged),
          ...(bindings.reservedPaths && { reservedPaths: bindings.reservedPaths }),
        });
        await maybeYield();
        if (abandoned()) return null;
        const nextBindingsMap = bindings.next(plan.entries);
        const items = syncItemsOf(plan, (entry) =>
          entry.kind === "document"
            ? readDocumentText(entry.documentId, entry.notRead)
            : (noteTexts.get(entry.mindId) ?? ""),
        );
        // An overtaken layout writes nothing: its reach may be older than a removal made since
        // (#4392).
        if (overtaken()) return (await newest.get(conversationId)) ?? null;
        const synced = await deps.store.sync(
          conversationId,
          items,
          (sizes) => plan.renderIndex(sizes),
          plannedDir,
          usedAt,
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
        kept.keep(conversationId, nextBindingsMap, bindings.reserved);
        plans.set(conversationId, {
          plan,
          libraryDir: actualDir,
          roots,
          pairingId,
          mindId,
          scope,
          usedAt,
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
      const left = (inFlight.get(conversationId) ?? 1) - 1;
      if (left > 0) inFlight.set(conversationId, left);
      else inFlight.delete(conversationId);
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

    saved: (conversationId: string): SavedConversationPlan | undefined => plans.get(conversationId),

    plannedIds: (): string[] => [...plans.keys()],

    /** Swaps in `next` only while `base` is still the conversation's plan (#4392). */
    replacePlan(conversationId: string, base: ConversationFilePlan, next: ConversationFilePlan) {
      const saved = plans.get(conversationId);
      if (saved?.plan === base) plans.set(conversationId, { ...saved, plan: next });
    },

    /** Settles when no layout of this conversation is running, whatever it came to. */
    async whenPrepared(conversationId: string): Promise<void> {
      for (let runs = running.get(conversationId); runs; runs = running.get(conversationId)) {
        await Promise.allSettled([...runs]);
      }
    },

    readDocumentText,

    inFlightIds(): ReadonlySet<string> {
      return new Set(inFlight.keys());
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
      kept.forgetAll();
      return deps.store.clearAll();
    },
  };
}

export { createCoreConversationFilesLifecycle } from "./conversationFilesCleanup";
export { createConversationFilesCleaner } from "./conversationFilesClearMany";
export { createCoreConversationFilesHooks } from "./conversationFilesHooks";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;
