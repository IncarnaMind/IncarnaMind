import type { SearchScope } from "../api";
import { syncItemsOf } from "./conversationFilesAssemble";
import { createKeptBindings } from "./conversationFilesBindingsKept";
import { clearManySettled } from "./conversationFilesClearMany";
import { relPathBudgetFor } from "./conversationFilesFormat";
import {
  type ConversationFileSourceDoc,
  type ConversationFilesSyncDeps,
  type ConversationReachSnapshot,
  documentTextOf,
  gatherConversationFiles,
  type SavedConversationPlan,
} from "./conversationFilesGather";
import { createCoreSliceYielder } from "./conversationFilesLayout";
import { lookupSavedFile, lookupSavedPlace } from "./conversationFilesLook";
import { bindingsToRecord } from "./conversationFilesPaths";
import {
  CONVERSATION_LIBRARY_DIR,
  type ConversationFilePlan,
  planConversationFiles,
} from "./conversationFilesPlan";
import { savedDocuments, savedFileOf } from "./conversationFilesSaved";
import { leftReach } from "./conversationFilesTakenAway";

export type {
  ConversationFileSourceDoc,
  ConversationFilesSyncDeps,
  ConversationReachSnapshot,
  SavedConversationPlan,
};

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

  const inUse = (id: string): boolean =>
    inFlight.has(id) || deps.activeConversationIds?.().has(id) === true;

  /**
   * The conversations in use first, then the most recently used, so their copies go soonest
   * (#4392). `wereInUse` holds those in use when the change began, as a revoke stops them first.
   */
  const byUse = (ids: readonly string[], wereInUse?: ReadonlySet<string>): string[] => {
    const first = (id: string) => inUse(id) || wereInUse?.has(id) === true;
    return [...ids].sort(
      (a, b) =>
        Number(first(b)) - Number(first(a)) ||
        (plans.get(b)?.usedAt ?? 0) - (plans.get(a)?.usedAt ?? 0),
    );
  };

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
    options?: { readonly allDocuments?: boolean; readonly usedAt?: number },
  ): Promise<LaidOut | null> => {
    const usedAt = options?.usedAt ?? deps.nowMs?.();
    const allDocuments = options?.allDocuments;
    const runs = running.get(conversationId) ?? new Set<Promise<unknown>>();
    running.set(conversationId, runs);
    let run: Promise<LaidOut | null> | undefined;
    const overtaken = () => newest.get(conversationId) !== run;
    run = layOut(
      conversationId,
      pairingId,
      mindId,
      scope,
      stillAllowed,
      usedAt,
      allDocuments,
      overtaken,
    );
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
    allDocuments: boolean | undefined,
    overtaken: () => boolean,
  ): Promise<LaidOut | null> => {
    const genAtStart = generations.get(conversationId) ?? 0;
    const isStale = () => (generations.get(conversationId) ?? 0) !== genAtStart;
    const abandoned = () =>
      isStale() || stillAllowed?.() === false || deps.closing?.aborted === true;
    inFlight.set(conversationId, (inFlight.get(conversationId) ?? 0) + 1);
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
      const liveTranscripts = deps.liveTranscripts?.();
      await maybeYield();
      if (abandoned()) return null;

      const gathered = await gatherConversationFiles({
        reach,
        documents: allDocs,
        folderByDocument: folderMap,
        liveTranscripts,
        minds: deps.minds(),
        ownMindId: mindId,
        readNoteText: deps.readNoteText,
        maybeYield,
        abandoned,
      });
      if (!gathered) return null;
      const { documents, unreadyDocuments, notes, noteTexts, liveTexts, pendingOwnTranscript } =
        gathered;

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
          scopeNotice: reach.scopeNotice,
          ownTranscriptId: reach.ownTranscriptId,
          pendingOwnTranscript,
          previousBindings: bindingsToRecord(bindings.merged),
          ...(bindings.reservedPaths && { reservedPaths: bindings.reservedPaths }),
        });
        await maybeYield();
        if (abandoned()) return null;
        const nextBindingsMap = bindings.next(plan.entries);
        const items = syncItemsOf(plan, (entry) =>
          entry.kind === "document"
            ? (liveTexts.get(entry.documentId) ?? readDocumentText(entry.documentId, entry.notRead))
            : (noteTexts.get(entry.mindId) ?? ""),
        );
        // An overtaken layout writes nothing: its reach may be older than a removal made since
        // (#4392).
        if (overtaken()) return (await newest.get(conversationId)) ?? null;
        // Taken away while this was planned: never written, planned again with the reach now.
        if (leftReach(plan.entries, reach, deps.reach(pairingId, mindId, scope, allDocuments))) {
          const args = [scope, stillAllowed, usedAt, allDocuments, overtaken] as const;
          return layOut(conversationId, pairingId, mindId, ...args);
        }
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
        // A closing store writes nothing and says so with no result: no folder to hand on (#1741).
        if (synced === undefined && deps.closing?.aborted) return null;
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

    lookup: (
      conversationId: string,
      rawPath: string,
      options?: { readonly allowRelative?: boolean; readonly includeHistorical?: boolean },
    ) => lookupSavedFile(plans.get(conversationId), rawPath, options),

    lookupPlace: (
      conversationId: string,
      rawPath: string,
      options?: { readonly allowRelative?: boolean },
    ) => lookupSavedPlace(plans.get(conversationId), rawPath, options),

    fileOf: (conversationId: string, documentId: string): string | null =>
      savedFileOf(plans.get(conversationId), documentId),
    documentsLaidOut: (conversationId: string) => savedDocuments(plans.get(conversationId)),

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
    inUse,
    byUse,
    clear(conversationId: string): Promise<void> {
      bump(conversationId);
      dropState(conversationId);
      return deps.store.clear(conversationId);
    },
    /** Clears the conversations in use first, then the most recently used (#4392). */
    clearMany(conversationIds: readonly string[], wereInUse?: ReadonlySet<string>): Promise<void> {
      const ordered = byUse(conversationIds, wereInUse);
      for (const id of ordered) {
        bump(id);
        dropState(id);
      }
      return clearManySettled(ordered, (id) => deps.store.clear(id));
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
export {
  createConversationFilesCleaner,
  createCoreConversationFilesHooks,
} from "./conversationFilesHooks";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;
