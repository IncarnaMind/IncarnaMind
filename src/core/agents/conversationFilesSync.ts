import type { SearchScope } from "../api";
import { createKeptBindings } from "./conversationFilesBindingsKept";
import { createSlots, throwSettled } from "./conversationFilesClearMany";
import { documentTextOf } from "./conversationFilesGather";
import { lookupSavedFile, lookupSavedPlace } from "./conversationFilesLook";
import type { ConversationFilePlan } from "./conversationFilesPlan";
import {
  type ConversationFilesSyncDeps,
  createConversationLayOut,
  type HeldLayout,
  LAYOUT_STOPPED,
} from "./conversationFilesPublish";
import { createConversationFilesRegistry, type WaitingRemoval } from "./conversationFilesRegistry";
import { savedDocuments, savedFileOf } from "./conversationFilesSaved";

export type {
  ConversationFileSourceDoc,
  ConversationReachSnapshot,
} from "./conversationFilesGather";
export type {
  ConversationFilesSyncDeps,
  HeldLayout as SavedConversationPlan,
} from "./conversationFilesPublish";

/**
 * Coordinates per-conversation mirrored Library files in core without Node built-ins (#4392):
 * computes live reach, plans Windows-safe unique paths and `library/INDEX.txt`, slices large
 * prepares so the event loop stays responsive, delegates incremental disk writes and cleanup to
 * `ConversationFilesAdapter`, and retains each conversation's live path map during requests.
 */
export function createConversationFilesSync(deps: ConversationFilesSyncDeps) {
  const plans = new Map<string, HeldLayout>();
  const kept = createKeptBindings();
  const registry = createConversationFilesRegistry();
  const inFlight = new Set<string>();
  /** The newest layout asked for as the User types, per conversation, and what each one published was planned from. */
  const newestWarm = new Map<string, object>();
  const warmed = new Map<string, { inputsKey: string; generation: number }>();

  const slots = createSlots();

  const inUse = (id: string): boolean =>
    inFlight.has(id) || layouts.has(id) || deps.activeConversationIds?.().has(id) === true;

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

  /** Cancels what was asked for before; the clear's own job then runs in the lane. */
  const drop = (conversationId: string): void => {
    plans.delete(conversationId);
    warmed.delete(conversationId);
    kept.forget(conversationId);
  };

  /**
   * Cancels what was asked for before. Marked pending in the store, a write it is making stops at
   * its next step, so the clear waits for no long layout, and one cut short by a quit is finished
   * at the next start.
   */
  const forget = (conversationId: string): Promise<void> => {
    drop(conversationId);
    registry.cancel(conversationId);
    return markPending(conversationId);
  };

  /** A clear's mark; a mark the disk refuses is logged, and the clear still runs. */
  const markPending = (conversationId: string): Promise<void> =>
    (deps.store.markPendingClear?.(conversationId) ?? Promise.resolve()).catch((error: unknown) => {
      deps.log?.warn("agents.conversationFiles.markPendingClearFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    });

  const track = <T>(started: Promise<T>, conversation = ""): Promise<T> =>
    deps.filesWork ? deps.filesWork.track(started, conversation) : started;

  const clearInLane = (conversationId: string): Promise<void> => {
    const marked = forget(conversationId);
    return track(
      registry.queue(conversationId, () =>
        slots(async () => {
          drop(conversationId);
          await marked;
          await deps.store.clear(conversationId);
          registry.disown(conversationId);
        }),
      ),
      conversationId,
    );
  };

  const layOut = createConversationLayOut(deps, {
    plans,
    warmed,
    registry,
    inFlight,
    kept,
  });

  const asked = (conversationId: string, pairingId: string, mindId: string): number => {
    registry.own(conversationId, { mindId, pairingId });
    return registry.generation(conversationId);
  };

  /** Layouts queued or running per conversation; a queued clear is not one, so a sweep still clears it. */
  const layouts = new Map<string, number>();
  const queueLayout = <T>(
    conversationId: string,
    run: () => Promise<T | typeof LAYOUT_STOPPED>,
  ): Promise<T> => {
    layouts.set(conversationId, (layouts.get(conversationId) ?? 0) + 1);
    // Stopped by a removal, it runs again behind it, and its caller waits for that run (#4392).
    const attempt = (): Promise<T> =>
      registry
        .queue(conversationId, run)
        .then((result) => (result === LAYOUT_STOPPED ? attempt() : result));
    return track(
      attempt().finally(() => {
        const left = (layouts.get(conversationId) ?? 1) - 1;
        if (left > 0) layouts.set(conversationId, left);
        else layouts.delete(conversationId);
      }),
    );
  };

  /** Asks the layout running again, for removals already waiting: what they take may have grown. */
  const changedMeanwhile = (conversationId: string): void => {
    const layout = registry.running(conversationId);
    if (layout) registry.stopIfTaken(conversationId, layout);
  };

  return {
    /** Lays out for a Send, after every layout already asked for this conversation has finished. */
    prepare(
      conversationId: string,
      pairingId: string,
      mindId: string,
      scope?: SearchScope,
      stillAllowed?: () => boolean,
      options?: { readonly allDocuments?: boolean; readonly usedAt?: number },
    ): Promise<{ libraryDir: string; documentCount: number } | null> {
      const generation = asked(conversationId, pairingId, mindId);
      const usedAt = options?.usedAt ?? deps.nowMs?.();
      return queueLayout(conversationId, () =>
        layOut({
          conversationId,
          pairingId,
          mindId,
          scope,
          ...(options?.allDocuments && { allDocuments: true }),
          generation,
          warm: false,
          usedAt,
          superseded: () => stillAllowed?.() === false,
        }),
      );
    },

    /** Lays out ahead of a Send; a newer call for the same conversation takes over from an older one. */
    warm(
      conversationId: string,
      pairingId: string,
      mindId: string,
      scope?: SearchScope,
      allowed?: () => boolean,
    ): Promise<unknown> {
      const generation = asked(conversationId, pairingId, mindId);
      const token = {};
      newestWarm.set(conversationId, token);
      const superseded = () => newestWarm.get(conversationId) !== token;
      return queueLayout(conversationId, () =>
        layOut({
          conversationId,
          pairingId,
          mindId,
          scope,
          generation,
          warm: true,
          usedAt: deps.nowMs?.(),
          superseded,
          allowed,
        }),
      )
        .catch((error: unknown) => {
          deps.log?.warn("agents.conversationFiles.typedLayoutFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        })
        .finally(() => {
          if (!superseded()) newestWarm.delete(conversationId);
        });
    },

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

    forgetPlan(conversationId: string): void {
      plans.delete(conversationId);
      kept.forget(conversationId);
    },

    saved: (conversationId: string): HeldLayout | undefined => plans.get(conversationId),

    plannedIds: (): string[] => [...plans.keys()],

    /** Swaps in `next` only while `base` is still the conversation's plan (#4392). */
    replacePlan(conversationId: string, base: ConversationFilePlan, next: ConversationFilePlan) {
      const saved = plans.get(conversationId);
      if (saved?.plan === base) plans.set(conversationId, { ...saved, plan: next });
    },

    /**
     * A removal waits for its turn in the lane: each layout ahead of it, the one running and each
     * that starts before the removal's turn, stops at its next step if the removal takes from it,
     * and runs again behind it (#4392). Returns what ends the wait, once the removal's turn comes.
     */
    removalWaits(conversationId: string, removal: WaitingRemoval): () => void {
      const release = registry.removalWaits(conversationId, removal);
      changedMeanwhile(conversationId);
      return release;
    },

    changedMeanwhile,

    /**
     * Runs `job` in the conversation's lane, after every layout and clear asked for before it. It
     * holds no slot: its disk work takes one in `inSlot`, so a wait in it holds none (#4392).
     */
    inLane: <T>(conversationId: string, job: () => Promise<T>): Promise<T> =>
      registry.queue(conversationId, job),

    /** Runs `job` in one of the slots every conversation's disk work shares. */
    inSlot: <T>(job: () => Promise<T>): Promise<T> => slots(job),

    readDocumentText: (id: string, notRead?: string): string => documentTextOf(deps, id, notRead),

    documentText(conversationId: string, documentId: string, contentHash: string): string | null {
      const saved = plans.get(conversationId);
      if (!saved) return null;
      const entry = saved.plan.entries.find(
        (each) => each.kind === "document" && each.documentId === documentId,
      );
      if (entry?.kind !== "document" || entry.contentHash !== contentHash) return null;
      const liveText = saved.liveTexts?.get(documentId);
      if (liveText !== undefined) return liveText;
      if (deps.currentDocumentHash && deps.currentDocumentHash(documentId) !== contentHash) {
        return null;
      }
      return documentTextOf(deps, documentId, entry.notRead);
    },

    inFlightIds(): ReadonlySet<string> {
      return new Set([...inFlight, ...layouts.keys()]);
    },

    owned: registry.owned,

    clear: (conversationId: string): Promise<void> => clearInLane(conversationId),

    /**
     * Clears within the lane turn it is called from, so the layouts asked before it run after it
     * and lay out again, rather than before a clear queued behind them (#4392).
     */
    clearInTurn: (conversationId: string): Promise<void> =>
      track(
        slots(async () => {
          drop(conversationId);
          await markPending(conversationId);
          await deps.store.clear(conversationId);
          registry.disown(conversationId);
        }),
        conversationId,
      ),

    /** Cancels every layout asked for so far: each ends with nothing laid out. */
    cancelAsked: (conversationId: string): void => registry.cancel(conversationId),

    inUse,
    byUse,

    /** Clears the conversations in use first, then the most recently used (#4392). */
    async clearMany(
      conversationIds: readonly string[],
      wereInUse?: ReadonlySet<string>,
    ): Promise<void> {
      const ids = byUse([...new Set(conversationIds)], wereInUse);
      throwSettled(await Promise.allSettled(ids.map((id) => clearInLane(id))));
    },

    /**
     * Clears the conversations recorded by an earlier launch that, when each one's turn comes,
     * has no row and no layout asked for in this launch (#4392).
     */
    clearUnclaimed(
      conversationIds: readonly string[],
      hasRow: (conversationId: string) => boolean,
    ): Promise<void> {
      const claimed = (id: string) => registry.isOwned(id) || hasRow(id);
      return track(
        Promise.allSettled(
          [...new Set(conversationIds)].map((id) =>
            registry.queue(id, () =>
              slots(async () => {
                if (deps.closing?.aborted || claimed(id)) return;
                await deps.store.clear(id);
              }),
            ),
          ),
        ).then((results) => throwSettled(results)),
      );
    },

    /**
     * Clears every conversation in its own lane: each one with files asked for in this launch, and
     * each one left on disk that, when its turn comes, nothing in this launch owns (#4392). No
     * folder goes outside its conversation's lane, so one started meanwhile keeps its files. A
     * folder a move kept beside a conversation's own is cleared even then: its live copy is never
     * there.
     */
    clearAll(): Promise<void> {
      const ids = registry.ids();
      const asked = new Set(ids);
      const clears: Promise<void>[] = ids.map((id) => clearInLane(id));
      return track(
        (async () => {
          try {
            for (const { id, moved } of (await deps.store.onDisk?.()) ?? []) {
              if (asked.has(id) && moved.length === 0) continue;
              clears.push(
                registry.queue(id, () =>
                  slots(async () => {
                    const own = asked.has(id) || registry.isOwned(id) ? [] : [deps.store.clear(id)];
                    const each = moved.map((name) => deps.store.clearMoved?.(id, name));
                    throwSettled(await Promise.allSettled([...own, ...each]));
                  }),
                ),
              );
            }
          } catch (error: unknown) {
            clears.push(Promise.reject(error));
          }
          throwSettled(await Promise.allSettled(clears));
        })(),
      );
    },
  };
}

export { createConversationFilesCleaner } from "./conversationFilesCleaner";
export { createCoreConversationFilesLifecycle } from "./conversationFilesCleanup";
export { createCoreConversationFilesHooks } from "./conversationFilesHooks";
export type ConversationFilesSync = ReturnType<typeof createConversationFilesSync>;
