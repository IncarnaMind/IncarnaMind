import type { Logger } from "../adapters";
import {
  CONVERSATION_FILES_IDLE_MS,
  CONVERSATION_FILES_SWEEP_INTERVAL_MS,
  type ConversationFilesAdapter,
  unverifiedFolderPathsOf,
} from "./conversationFilesAdapter";
import { clearPairingFilesWithRetry } from "./conversationFilesCleanup";
import type { FilesWork } from "./conversationFilesWork";

export interface CoreConversationFilesSweepOptions {
  readonly store?: ConversationFilesAdapter;
  readonly nowMs?: () => number;
  readonly onEvicted?: (conversationId: string) => void;
  /** Conversations with a layout queued or running: the sweep leaves them alone. */
  readonly inFlightIds?: () => ReadonlySet<string>;
  readonly isPairingConsented?: (pairingId: string) => boolean;
  readonly clearOnDataFlows?: boolean;
  readonly logAmbiguousOrphans?: boolean;
  readonly includeFolderPaths?: boolean;
  readonly onClearLeftBehind?: (folderPaths: readonly string[]) => void;
  /** Where each removal is tracked from its start, so a quit waits for all of it (#1741). */
  readonly work?: FilesWork;
}

/**
 * Coordinates conversation-files cleanup across Note deletion, consent revocation, Local mode,
 * and idle/failed-clear sweeps (#4392). Keeps failed revoke clears pending so later data-flow
 * changes and periodic sweeps retry them while consent stays off.
 */
export function createCoreConversationFilesLifecycle(
  enabled: boolean,
  ownAiConversations: {
    clearConversationFiles(): Promise<void>;
    markPairingConversationFilesPendingClear?(pairingId: string): Promise<void>;
    clearPairingConversationFiles(pairingId: string, inUse?: ReadonlySet<string>): Promise<void>;
    clearMindConversationFiles(mindId: string): Promise<void>;
    clearMindsConversationFiles(mindIds: readonly string[]): Promise<void>;
    pairingsWithConversations(): string[];
    stopPairing(pairingId: string, opts?: { skipFilesClear?: boolean }): Promise<void>;
    activeConversationIds(): ReadonlySet<string>;
  },
  agents: { recordFilesClearFailed(pairingId: string, folderPath?: string): void },
  lifetime: AbortSignal,
  log?: Logger,
  sweepOptions?: CoreConversationFilesSweepOptions,
) {
  let localClearPending = false;
  const revoking = new Set<string>();
  const pendingRevokeClear = new Set<string>();
  const loggedRevokeSweepFailed = new Set<string>();
  const store = sweepOptions?.store;
  const track = <T>(started: Promise<T>): Promise<T> =>
    sweepOptions?.work ? sweepOptions.work.track(started) : started;
  const clearOnDataFlows = sweepOptions?.clearOnDataFlows ?? enabled;

  const recordFailedWithPaths = (pairingIds: readonly string[], error: unknown): void => {
    if (lifetime.aborted) return;
    const paths = sweepOptions?.includeFolderPaths ? unverifiedFolderPathsOf(error) : [];
    if (paths.length > 0) sweepOptions?.onClearLeftBehind?.(paths);
    for (const pairingId of pairingIds) {
      if (paths.length > 0) {
        for (const path of paths) agents.recordFilesClearFailed(pairingId, path);
      } else {
        agents.recordFilesClearFailed(pairingId);
      }
    }
  };

  const retryPendingRevokes = async (): Promise<void> => {
    if (!enabled || pendingRevokeClear.size === 0 || lifetime.aborted) return;
    for (const pairingId of [...pendingRevokeClear]) {
      if (lifetime.aborted || revoking.has(pairingId)) continue;
      if (sweepOptions?.isPairingConsented?.(pairingId)) {
        pendingRevokeClear.delete(pairingId);
        loggedRevokeSweepFailed.delete(pairingId);
        continue;
      }
      try {
        await ownAiConversations.clearPairingConversationFiles(pairingId);
        pendingRevokeClear.delete(pairingId);
        loggedRevokeSweepFailed.delete(pairingId);
      } catch (error) {
        if (!loggedRevokeSweepFailed.has(pairingId)) {
          loggedRevokeSweepFailed.add(pairingId);
          log?.warn("agents.conversationFiles.sweepFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        }
      }
    }
  };

  let startupSweep: Promise<void> = Promise.resolve();
  let runSweepNow: () => Promise<void> = async () => undefined;

  if (sweepOptions && store?.evict && !lifetime.aborted) {
    const idleMs = store.bounds?.idleMs ?? CONVERSATION_FILES_IDLE_MS;
    const sweepMs = store.bounds?.sweepMs ?? CONVERSATION_FILES_SWEEP_INTERVAL_MS;
    const nowMs = sweepOptions.nowMs;
    const onEvicted = sweepOptions.onEvicted;
    let inFlight: Promise<void> | null = null;
    const runSweep = (): Promise<void> => {
      if (inFlight) return inFlight;
      if (lifetime.aborted || !store.evict) return Promise.resolve();
      const evict = store.evict;
      const run = (async () => {
        try {
          const busy = (key: string) =>
            ownAiConversations.activeConversationIds().has(key) ||
            sweepOptions.inFlightIds?.().has(key) === true;
          const protectKeys = new Set([
            ...ownAiConversations.activeConversationIds(),
            ...(sweepOptions.inFlightIds?.() ?? []),
          ]);
          await evict({
            nowMs: nowMs?.() ?? Date.now(),
            idleMs,
            protectKeys,
            isProtected: busy,
            onEvicted,
            ...(sweepOptions.logAmbiguousOrphans !== undefined && {
              logAmbiguousOrphans: sweepOptions.logAmbiguousOrphans,
            }),
          });
          await retryPendingRevokes();
        } catch (error) {
          log?.warn("agents.conversationFiles.sweepFailed", {
            error: error instanceof Error ? error.name : "unknown",
          });
        } finally {
          inFlight = null;
        }
      })();
      inFlight = track(run);
      return inFlight;
    };
    runSweepNow = async () => {
      if (inFlight) await inFlight;
      await runSweep();
    };
    startupSweep = runSweep();
    const timer = setInterval(() => {
      void runSweep();
    }, sweepMs);
    (timer as { unref?: () => void }).unref?.();
    lifetime.addEventListener("abort", () => clearInterval(timer), { once: true });
  }

  const revokePairing = async (
    flowId: unknown,
    serviceId: unknown,
    runDataFlowsChanged: () => Promise<void>,
  ): Promise<void> => {
    if (
      !enabled ||
      flowId !== "hosted-agents" ||
      typeof serviceId !== "string" ||
      !serviceId.startsWith("agent:")
    ) {
      await runDataFlowsChanged();
      return;
    }
    const pairingId = serviceId.slice("agent:".length);
    // Taken before the revoke stops its requests, so the conversation in use is cleared first.
    const inUse = new Set(ownAiConversations.activeConversationIds());
    revoking.add(pairingId);
    try {
      try {
        await ownAiConversations.markPairingConversationFilesPendingClear?.(pairingId);
      } catch (error) {
        log?.warn("agents.conversationFiles.markPendingClearFailed", {
          error: error instanceof Error ? error.name : "unknown",
        });
      }
      await runDataFlowsChanged();
    } finally {
      void track(
        clearPairingFilesWithRetry(
          () => ownAiConversations.clearPairingConversationFiles(pairingId, inUse),
          (error) => {
            pendingRevokeClear.add(pairingId);
            recordFailedWithPaths([pairingId], error);
          },
          log,
          () => {
            pendingRevokeClear.delete(pairingId);
            loggedRevokeSweepFailed.delete(pairingId);
          },
        ).finally(() => {
          revoking.delete(pairingId);
        }),
      );
    }
  };

  const onLocalMode = async (localOnly: boolean, toggled: boolean): Promise<void> => {
    if (!enabled) return;
    if (!localOnly) {
      localClearPending = false;
      return;
    }
    if (!toggled && !localClearPending) return;
    localClearPending = true;
    try {
      await ownAiConversations.clearConversationFiles();
      localClearPending = false;
    } catch (error) {
      log?.warn("agents.conversationFiles.clearOnLocalModeFailed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      recordFailedWithPaths(ownAiConversations.pairingsWithConversations(), error);
    }
  };

  return {
    startupSweep,
    sweepNow: runSweepNow,
    clearMind: enabled
      ? (mindId: string): Promise<void> =>
          track(ownAiConversations.clearMindsConversationFiles([mindId]))
      : undefined,
    clearMinds: enabled
      ? (mindIds: readonly string[]): Promise<void> =>
          track(ownAiConversations.clearMindsConversationFiles(mindIds))
      : undefined,
    onDataFlowsChanged(): void {
      for (const pairingId of ownAiConversations.pairingsWithConversations()) {
        if (sweepOptions?.isPairingConsented?.(pairingId)) {
          pendingRevokeClear.delete(pairingId);
          continue;
        }
        void track(
          ownAiConversations.stopPairing(pairingId, {
            skipFilesClear: !clearOnDataFlows || revoking.has(pairingId),
          }),
        );
      }
    },
    withRevokePairing(
      flowId: unknown,
      serviceId: unknown,
      runDataFlowsChanged: () => Promise<void>,
    ): Promise<void> {
      return track(revokePairing(flowId, serviceId, runDataFlowsChanged));
    },
    /** Clears mirrored files after cloud Answers stop; reports via Activity without rejecting (#4392). */
    onLocalMode: (localOnly: boolean, toggled: boolean): Promise<void> =>
      track(onLocalMode(localOnly, toggled)),
    /**
     * A start in Local mode owes the clear a quit, a crash or a power cut may have cut short: no
     * copy stays on disk while Local mode is on (#4392). It runs in the background, in the lanes.
     */
    resumeLocalMode(localOnly: boolean): void {
      if (!enabled || !localOnly) return;
      localClearPending = true;
      void track(onLocalMode(true, false));
    },
  };
}

/** Wires `createCoreConversationFilesLifecycle` with `core.ts`'s store, consent, and plan-eviction hooks (#4392). */
export function wireCoreConversationFilesLifecycle<
  TPairing extends { readonly id: string },
  TService,
>(deps: {
  readonly enabled: boolean;
  readonly clearOnDataFlows?: boolean;
  readonly ownAiConversations: Parameters<typeof createCoreConversationFilesLifecycle>[1];
  readonly agents: {
    recordFilesClearFailed(pairingId: string, folderPath?: string): void;
    settings(): { readonly pairings: readonly TPairing[] };
  };
  readonly consent: { allows(flowId: "hosted-agents", service: TService): boolean };
  readonly serviceOf: (pairing: TPairing) => TService;
  readonly store?: ConversationFilesAdapter;
  readonly nowMs: () => number;
  readonly conversationFiles?: {
    forgetPlan(conversationId: string): void;
    inFlightIds?(): ReadonlySet<string>;
  };
  readonly onClearLeftBehind?: (folderPaths: readonly string[]) => void;
  readonly lifetime: AbortSignal;
  readonly log?: Logger;
  readonly work?: FilesWork;
}) {
  return createCoreConversationFilesLifecycle(
    deps.enabled,
    deps.ownAiConversations,
    deps.agents,
    deps.lifetime,
    deps.log,
    {
      store: deps.store,
      nowMs: deps.nowMs,
      onEvicted: (id) => deps.conversationFiles?.forgetPlan(id),
      inFlightIds: () => deps.conversationFiles?.inFlightIds?.() ?? new Set<string>(),
      clearOnDataFlows: deps.clearOnDataFlows,
      logAmbiguousOrphans: deps.conversationFiles !== undefined,
      includeFolderPaths: deps.conversationFiles !== undefined,
      onClearLeftBehind: deps.conversationFiles !== undefined ? deps.onClearLeftBehind : undefined,
      work: deps.work,
      isPairingConsented: (id) => {
        const pairing = deps.agents.settings().pairings.find((each) => each.id === id);
        return Boolean(pairing && deps.consent.allows("hosted-agents", deps.serviceOf(pairing)));
      },
    },
  );
}
