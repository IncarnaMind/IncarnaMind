import type { Logger } from "../adapters";
import type { ScopeRefusal } from "../answers/checks/chosenScopeReach";
import { type CheckShare, releaseUnlanded } from "../answers/checks/judgedOutside";
import type {
  AgentPairing,
  MindCheckEarly,
  OwnAiCheckProgress,
  OwnAiCheckStart,
  OwnAiCheckStarted,
} from "../api";
import { NotFoundError } from "../errors";
import { monotonicProgress, type ProgressFloor } from "./noteCheckShares";

export type OwnCheckShareChangeKind = "drawn" | "landed" | "given-back";

export type EarlyCheckSentence = MindCheckEarly["sentences"][number];

export interface OwnCheckFeedback {
  /** Seeds `0 / total` as soon as the run knows how many sentences it will judge (#4036). */
  seedInitial(total: number): ProgressFloor | undefined;
  /** Latest monotonic `{ done, total }` for hydrating windows opened mid-check. */
  currentProgress(): ProgressFloor | undefined;
  /** Currently held checking marks for hydrating windows opened mid-check (#4036). */
  currentEarly(): MindCheckEarly | undefined;
  /** Re-reads the share's progress and emits `agents.ownCheckProgress` if the count moved. */
  syncProgress(): ProgressFloor | null;
  /** Re-reads held unlanded sentences and emits `mindCheck.early` if the shown set changed. */
  syncEarly(): void;
  /** Handles a draw, land or give-back on the shared Check immediately (before the next draw). */
  onShareChanged(kind: OwnCheckShareChangeKind): void;
  /** Syncs progress after a check Tool call finishes and wakes sibling runs if work remains. */
  onToolDone(call: { tool: string; outcome: string }, onMore: (total: number) => void): void;
  /** Releases unlanded tasks owned by one finished/crashed worker and refreshes checking marks. */
  releaseWorkerTasks(tasks: ReadonlySet<string>): void;
  /** Unsubscribes from Note edits and clears any checking marks owned by this run. */
  clear(): void;
}

function earlyKeyOf(sentences: readonly EarlyCheckSentence[]): string {
  return sentences
    .map(
      (each) =>
        `${each.from.blockId}:${each.from.offset}:${each.to.offset}:${each.occurrence ?? ""}:${each.text ?? ""}`,
    )
    .join("\u0001");
}

export function createOwnCheckFeedback(options: {
  readonly mindId: string;
  readonly pairingId: string;
  readonly requestId: string;
  readonly share: CheckShare;
  readonly wholeNote: boolean;
  readonly progressOf: () => { done: number; total: number; pending?: number } | null;
  readonly heldEarly?: (mindId: string, share: CheckShare) => EarlyCheckSentence[];
  readonly progressed?: (progress: OwnAiCheckProgress) => void;
  readonly checkingEarly?: (event: MindCheckEarly) => void;
  readonly onMindUpdate?: (mindId: string, listener: () => void) => () => void;
  readonly publishObservation: (progress: ProgressFloor) => void;
  readonly log: Logger;
}): OwnCheckFeedback {
  let progressFloor: ProgressFloor | undefined;
  let lastProgress: ProgressFloor | undefined;
  let lastEarly: EarlyCheckSentence[] = [];
  let lastEarlyKey = "";
  let syncedOnLand = false;
  let active = true;

  const emitProgress = (next: ProgressFloor): ProgressFloor => {
    options.publishObservation(next);
    if (
      options.wholeNote &&
      (!lastProgress || lastProgress.done !== next.done || lastProgress.total !== next.total)
    ) {
      lastProgress = next;
      options.progressed?.({
        mindId: options.mindId,
        pairingId: options.pairingId,
        done: next.done,
        total: next.total,
      });
    }
    return next;
  };

  const syncProgress = (): ProgressFloor | null => {
    const now = options.progressOf();
    if (!now) return null;
    progressFloor = monotonicProgress(progressFloor, now);
    return emitProgress(progressFloor);
  };

  const syncEarly = (): void => {
    if (!active || !options.wholeNote || !options.heldEarly || !options.checkingEarly) return;
    let sentences: EarlyCheckSentence[];
    try {
      sentences = options.heldEarly(options.mindId, options.share);
    } catch (error) {
      if (error instanceof NotFoundError) return;
      options.log.warn("agents.ownCheckEarly", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return;
    }
    const key = earlyKeyOf(sentences);
    if (key === lastEarlyKey) return;
    lastEarlyKey = key;
    lastEarly = sentences;
    options.checkingEarly({
      mindId: options.mindId,
      requestId: options.requestId,
      sentences,
    });
  };

  const offMindUpdate =
    options.wholeNote && options.onMindUpdate
      ? options.onMindUpdate(options.mindId, () => syncEarly())
      : () => undefined;

  return {
    seedInitial(total: number): ProgressFloor | undefined {
      if (!active || total <= 0) return undefined;
      progressFloor = monotonicProgress(progressFloor, { done: 0, total });
      // `OwnAiCheckStart`, `agents.ownCheckStarted`, and `listRunningChecks()` already carry
      // `0 / total` at start; leave `agents.ownCheckProgress` for tool/land syncs so callers
      // that learn `targetId` from `core.checkItem` still receive `0 / total` on draw 0 with no
      // duplicate event (#4036, #4374).
      options.publishObservation(progressFloor);
      return progressFloor;
    },
    currentProgress(): ProgressFloor | undefined {
      return progressFloor;
    },
    currentEarly(): MindCheckEarly | undefined {
      if (!active || !options.wholeNote || lastEarly.length === 0) return undefined;
      return {
        mindId: options.mindId,
        requestId: options.requestId,
        sentences: [...lastEarly],
      };
    },
    syncProgress,
    syncEarly,
    onShareChanged(kind: OwnCheckShareChangeKind): void {
      if (!active) return;
      if (kind === "landed") {
        syncProgress();
        syncedOnLand = true;
      } else {
        syncedOnLand = false;
      }
      syncEarly();
    },
    onToolDone(call: { tool: string; outcome: string }, onMore: (total: number) => void): void {
      if (
        call.outcome !== "done" ||
        (call.tool !== "check_mind_yourself" && call.tool !== "report_check")
      )
        return;
      const reuseLanded =
        call.tool === "report_check" && syncedOnLand && progressFloor !== undefined;
      syncedOnLand = false;
      const now = reuseLanded ? (progressFloor ?? null) : syncProgress();
      if (now && options.wholeNote && options.share.left > 0) onMore(now.total);
    },
    releaseWorkerTasks(tasks: ReadonlySet<string>): void {
      if (!active || tasks.size === 0) return;
      if (releaseUnlanded(options.share, tasks)) syncEarly();
    },
    clear(): void {
      if (!active) return;
      active = false;
      offMindUpdate();
      lastEarly = [];
      if (lastEarlyKey !== "") {
        lastEarlyKey = "";
        options.checkingEarly?.({
          mindId: options.mindId,
          requestId: options.requestId,
          sentences: [],
        });
      }
    },
  };
}

/** Wires core events and outside-check readers into `createOwnAiChecks` (#4036). */
export function ownCheckCoreFeedback(
  events: {
    emit(name: "mindCheck.early", event: MindCheckEarly): void;
    emit(name: "agents.ownCheckProgress", progress: OwnAiCheckProgress): void;
    on(name: "mind.update", listener: (ev: { mindId: string }) => void): () => void;
  },
  checks: {
    emptyScope(mindId: string, allDocuments: boolean, reach?: Set<string>): ScopeRefusal | null;
    toJudgeOutside(mindId: string): number;
    progressOutside(
      mindId: string,
      share: CheckShare,
    ): { done: number; total: number; pending?: number };
    heldEarlyOutside(mindId: string, share: CheckShare): EarlyCheckSentence[];
    finalizeUnkeptOutside(mindId: string, share: CheckShare | undefined, runPrefix: string): number;
  },
  checkReach: (pairingId: string, mindId: string) => Set<string>,
) {
  return {
    emptyScope: (mindId: string, allDocuments: boolean, pairing: { id: string }) =>
      checks.emptyScope(mindId, allDocuments, checkReach(pairing.id, mindId)),
    toJudge: (mindId: string) => checks.toJudgeOutside(mindId),
    progress: (mindId: string, share: CheckShare) => checks.progressOutside(mindId, share),
    heldEarly: (mindId: string, share: CheckShare) => checks.heldEarlyOutside(mindId, share),
    checkingEarly: (event: MindCheckEarly) => events.emit("mindCheck.early", event),
    progressed: (progress: OwnAiCheckProgress) => events.emit("agents.ownCheckProgress", progress),
    onMindUpdate: (mindId: string, listener: () => void) =>
      events.on("mind.update", (ev) => {
        if (ev.mindId === mindId) listener();
      }),
    finalizeUnkept: (mindId: string, share: CheckShare | undefined, runPrefix: string) =>
      checks.finalizeUnkeptOutside(mindId, share, runPrefix),
  };
}

/** Seeds initial `0 / total` progress, notifies callers/events, and triggers sibling workers (#4036). */
export function startOwnCheckFeedback(
  deps: {
    readonly started?: (event: OwnAiCheckStarted) => void;
  },
  args: {
    readonly mindId: string;
    readonly wholeNote: boolean;
    /** The sentences it is to judge, where they are counted. */
    readonly total: number | undefined;
    readonly pairing: AgentPairing;
    readonly at: string;
    readonly feedback?: OwnCheckFeedback;
    readonly told: (start: OwnAiCheckStart) => void;
    readonly runsFor: (total: number) => void;
  },
): void {
  const { total } = args;
  const progress = total !== undefined && total > 0 ? { done: 0, total } : undefined;
  args.told({ kind: "started", pairing: args.pairing, ...(progress && { progress }) });
  if (args.wholeNote) {
    deps.started?.({
      mindId: args.mindId,
      pairing: args.pairing,
      at: args.at,
      ...(progress && { progress }),
    });
  }
  if (total !== undefined) {
    args.feedback?.seedInitial(total);
    args.runsFor(total);
  }
}

/** Collects active whole-Note background Checks with their current progress and checking marks (#4036). */
export function collectRunningOwnChecks(
  entries: Iterable<{
    readonly kind: string;
    readonly narrow?: unknown;
    readonly begun: boolean;
    readonly mindId: string;
    readonly pairing: AgentPairing;
    readonly at: string;
    stopping?(): boolean;
    progress(): { done: number; total: number } | undefined;
    early?(): MindCheckEarly | undefined;
  }>,
): OwnAiCheckStarted[] {
  const list: OwnAiCheckStarted[] = [];
  for (const entry of entries) {
    if (entry.kind !== "note" || entry.narrow || !entry.begun || entry.stopping?.()) continue;
    const progress = entry.progress();
    const early = entry.early?.();
    list.push({
      mindId: entry.mindId,
      pairing: entry.pairing,
      at: entry.at,
      ...(progress && { progress }),
      ...(early && { early }),
    });
  }
  return list;
}

/** Bundles `createOwnCheckFeedback` creation with safe `progressOf` reading for `ownRun.ts`. */
export function createSharedCheckFeedback(
  deps: {
    readonly progress: (
      mindId: string,
      share: CheckShare,
    ) => { done: number; total: number; pending?: number };
    readonly heldEarly?: (mindId: string, share: CheckShare) => EarlyCheckSentence[];
    readonly progressed?: (progress: OwnAiCheckProgress) => void;
    readonly checkingEarly?: (event: MindCheckEarly) => void;
    readonly onMindUpdate?: (mindId: string, listener: () => void) => () => void;
    readonly log: Logger;
  },
  run: {
    readonly mindId: string;
    readonly pairingId: string;
    readonly requestId: string;
    readonly share: CheckShare | undefined;
    readonly wholeNote: boolean;
    readonly publishObservation: (progress: ProgressFloor) => void;
  },
): {
  progressOf: () => { done: number; total: number; pending?: number } | null;
  feedback: OwnCheckFeedback | undefined;
} {
  const { share } = run;
  const { progress, ...feedbackDeps } = deps;
  const progressOf = () => {
    if (!share) return null;
    try {
      return progress(run.mindId, share);
    } catch (error) {
      if (error instanceof NotFoundError) return null;
      deps.log.warn("agents.ownCheckProgress", {
        error: error instanceof Error ? error.name : "unknown",
      });
      return null;
    }
  };
  const feedback = share
    ? createOwnCheckFeedback({ ...run, ...feedbackDeps, share, progressOf })
    : undefined;
  return { progressOf, feedback };
}
