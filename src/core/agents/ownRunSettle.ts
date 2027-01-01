import type { Logger, OwnAiClient, OwnAiEnd } from "../adapters";
import type {
  AgentPairing,
  OwnAiCheckEnd,
  OwnAiCheckProblem,
  OwnAiCheckStart,
  ReplyCheckEnd,
} from "../api";
import { type CheckTarget, type observeCheck, targetHasLink } from "./ownRunPrompts";
import { traceError } from "./requestTrace";

type CheckObservation = ReturnType<typeof observeCheck>;

export interface OwnCheckEndEmitters {
  readonly ended: (end: OwnAiCheckEnd) => void;
  readonly replyEnded?: (end: ReplyCheckEnd) => void;
}

/** Returns a guard that yields `true` only on its first call. */
export function createOnceClaimer(): () => boolean {
  let claimed = false;
  return () => {
    if (claimed) return false;
    claimed = true;
    return true;
  };
}

/** Tells the caller how a run ended before reaching the model. */
export function tellPreStartOutcome(args: {
  readonly target: CheckTarget;
  readonly client: OwnAiClient;
  readonly pairing: AgentPairing;
  readonly outcome: { outcome: string; problem: OwnAiCheckProblem | null };
  readonly firstEnd: OwnAiEnd | null;
  readonly lost: OwnAiCheckProblem | null;
  readonly said: { said?: string };
  readonly countFailed: () => void;
  readonly told: (start: OwnAiCheckStart) => void;
  readonly log: Logger;
}): void {
  if (args.outcome.outcome === "stopped") {
    args.told({ kind: "stopped" });
  } else if (
    args.firstEnd?.kind === "failed" &&
    args.firstEnd.reason === "unsupported" &&
    !args.lost
  ) {
    if (targetHasLink(args.target, args.client)) {
      args.log.info("agents.ownCheckByLink", { client: args.client });
      args.told({ kind: "link" });
    } else {
      args.log.warn("agents.ownCheckEnded", { problem: "check-unsupported" });
      args.told({ kind: "problem", pairing: args.pairing, problem: "check-unsupported" });
    }
  } else {
    args.log.warn("agents.ownCheckEnded", { problem: args.outcome.problem ?? "failed" });
    args.countFailed();
    args.told({
      kind: "problem",
      pairing: args.pairing,
      problem: args.outcome.problem ?? "failed",
      ...args.said,
    });
  }
}

/** Emits the check's end event to windows (reply or whole-Note) at most once. */
export function emitOwnCheckEnd(
  target: CheckTarget,
  wholeNote: boolean,
  end: OwnAiCheckEnd,
  emitters: OwnCheckEndEmitters,
): void {
  if (target.kind === "reply") {
    emitters.replyEnded?.({
      turnId: target.turnId,
      conversationId: target.conversationId,
      ...end,
    });
  } else if (wholeNote) {
    emitters.ended(end);
  }
}

/** Logs, counts, and emits a begun own-AI check's terminal end event; returns the Note end event if any. */
export function reportBegunOwnCheckEnd(args: {
  readonly target: CheckTarget;
  readonly pairing: AgentPairing;
  readonly wholeNote: boolean;
  readonly outcome: { outcome: "landed" | "stopped" | "failed"; problem: OwnAiCheckProblem | null };
  readonly said: { said?: string };
  readonly failedProblem: OwnAiCheckProblem | null;
  readonly runs: number;
  readonly notChecked: number;
  readonly count: (kind: "done" | "stopped" | "failed") => void;
  readonly claimEndEmit: () => boolean;
  readonly emitters: OwnCheckEndEmitters;
  readonly log: Logger;
}): OwnAiCheckEnd | undefined {
  args.count(args.outcome.outcome === "landed" ? "done" : args.outcome.outcome);
  if (args.outcome.outcome === "failed" || args.failedProblem !== null) {
    args.log.warn("agents.ownCheckEnded", {
      problem: args.outcome.problem ?? args.failedProblem ?? "failed",
      runs: args.runs,
      notChecked: args.notChecked,
    });
  } else {
    args.log.info("agents.ownCheckEnded", {
      outcome: args.outcome.outcome,
      runs: args.runs,
      notChecked: args.notChecked,
    });
  }
  const endEvent: OwnAiCheckEnd = {
    mindId: args.target.scopeMindId,
    pairingId: args.pairing.id,
    ...args.outcome,
    ...(args.target.kind === "reply" ? {} : args.said),
  };
  if (args.claimEndEmit()) emitOwnCheckEnd(args.target, args.wholeNote, endEvent, args.emitters);
  return args.target.kind === "reply" ? undefined : endEvent;
}

/**
 * Fallback settlement when `finish()` throws in `ownRun.ts`: still notifies windows (`ended` /
 * `replyEnded`) if the run had begun and hadn't emitted an end yet, so no working sign sticks.
 */
export function wrapOwnCheckFinish(
  finish: () => Promise<void>,
  args: {
    readonly target: CheckTarget;
    readonly pairing: AgentPairing;
    readonly wholeNote: boolean;
    readonly begun: () => boolean;
    readonly claimEndEmit: () => boolean;
    readonly emitters: OwnCheckEndEmitters;
    readonly told: (start: OwnAiCheckStart) => void;
    readonly observation: CheckObservation;
    readonly trace?: { close(outcome: string, detail?: unknown): void };
    readonly log: Logger;
  },
): () => void {
  return () => {
    void finish().catch((error: unknown) =>
      settleOwnCheckFinishError(error, { ...args, begun: args.begun() }),
    );
  };
}

export function settleOwnCheckFinishError(
  error: unknown,
  args: {
    readonly target: CheckTarget;
    readonly pairing: AgentPairing;
    readonly wholeNote: boolean;
    readonly begun: boolean;
    readonly claimEndEmit: () => boolean;
    readonly emitters: OwnCheckEndEmitters;
    readonly told: (start: OwnAiCheckStart) => void;
    readonly observation: CheckObservation;
    readonly trace?: { close(outcome: string, detail?: unknown): void };
    readonly log: Logger;
  },
): void {
  args.trace?.close("failed", traceError(error));
  args.log.warn("agents.ownCheckFinishFailed", {
    mindId: args.target.scopeMindId,
    error: error instanceof Error ? error.name : "unknown",
  });
  if (!args.begun) {
    args.told({ kind: "problem", pairing: args.pairing, problem: "failed" });
    return;
  }
  const fallbackEnd: OwnAiCheckEnd = {
    mindId: args.target.scopeMindId,
    pairingId: args.pairing.id,
    outcome: "failed",
    problem: "failed",
  };
  if (args.claimEndEmit()) emitOwnCheckEnd(args.target, args.wholeNote, fallbackEnd, args.emitters);
  args.observation.settle({ kind: "complete", pairing: args.pairing, end: fallbackEnd });
}
