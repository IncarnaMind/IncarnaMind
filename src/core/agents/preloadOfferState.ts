import type { Effect } from "../api";
import type { AgentCheckTask } from "./access";
import type { ConversationHears } from "./askedChecks";
import {
  createPreparedPreloadDelivery,
  type PreparedPreloadDelivery,
  resolvePreparedPreloadDelivery,
} from "./preloadCheckPassages";
import {
  buildOfferPreloadState,
  type PendingPreloadOffer,
  type SilentPreloadState,
} from "./preloadCheckTask";

export interface PreloadOfferActivity {
  pairingId: string;
  tool: "check_mind_yourself";
  summary: string;
  outcome: "done";
  problem: null;
  count: number;
  documentIds: string[];
  effects: Effect[];
  durationMs: 0;
}

export function createPreloadOfferState<R>(deps: {
  pairingId: string;
  readDocumentsEffect: Effect;
  clipSummary: (title: string) => string;
  liveReach: () => ReadonlySet<string>;
  recordDisclosure: (docIds: readonly string[]) => void;
  recordActivity: (entry: PreloadOfferActivity) => void;
  reportError: (error: unknown) => void;
}) {
  let nextSilent: SilentPreloadState<AgentCheckTask> | undefined;
  let pending: PendingPreloadOffer<R> | null = null;
  let prepared: PreparedPreloadDelivery<R> | null = null;
  let seq = 0;

  return {
    takeSilent: (): SilentPreloadState<AgentCheckTask> | undefined => {
      const current = nextSilent;
      nextSilent = undefined;
      return current;
    },
    pending: () => pending,
    clearPendingFor: (mindId: string) => {
      if (pending?.mindId === mindId) pending = null;
    },
    clearPending: () => {
      pending = null;
    },
    async preload(
      mindId: string,
      preloadChecks: ReturnType<NonNullable<ConversationHears["preloadChecks"]>> | undefined,
      runCheck: () => Promise<AgentCheckTask>,
    ): Promise<string | null> {
      if (preloadChecks?.peekShare?.(mindId)) return null;
      const state = buildOfferPreloadState<R>(
        mindId,
        `o${++seq}`,
        preloadChecks?.checkNumbering?.(mindId),
      );
      let plainFallback: { task: object; sent: R | undefined } | null = null;
      state.setPlainFallback = (task, sent) => {
        plainFallback = { task, sent: sent as R | undefined };
      };
      nextSilent = state;
      try {
        const task = await runCheck();
        if (!state.accepted) return null;
        prepared = createPreparedPreloadDelivery(mindId, task, plainFallback);
        pending = state.accepted;
        return prepared.taskJson;
      } finally {
        nextSilent = undefined;
      }
    },
    deliver(record = true): string | null {
      if (!prepared) return null;
      const current = prepared;
      return resolvePreparedPreloadDelivery(
        current,
        deps.liveReach(),
        {
          onFallback: (plainSent) => {
            if (pending?.mindId === current.mindId) pending = { ...pending, sent: plainSent };
          },
          onDisclose: (docIds, count) => {
            deps.recordDisclosure(docIds);
            try {
              deps.recordActivity({
                pairingId: deps.pairingId,
                tool: "check_mind_yourself",
                summary: deps.clipSummary(current.mindTitle),
                outcome: "done",
                problem: null,
                count,
                documentIds: [...docIds],
                effects: [
                  { action: "read", scope: { kind: "mind", mindId: current.mindId } },
                  deps.readDocumentsEffect,
                ],
                durationMs: 0,
              });
            } catch (error) {
              deps.reportError(error);
            }
          },
        },
        record,
      );
    },
  };
}
