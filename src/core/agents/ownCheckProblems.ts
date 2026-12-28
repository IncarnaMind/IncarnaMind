import type { OwnAiEnd, OwnAiFailure, OwnAiRunner } from "../adapters";
import type { NoteTurnProblem, OwnAiCheckEnd, OwnAiCheckProblem, OwnAiCheckSaid } from "../api";
import type { CheckRefusalCause, RunCall } from "./askedChecks";

export const PROBLEM_OF: Record<OwnAiFailure, OwnAiCheckProblem> = {
  "signed-out": "signed-out",
  "git-bash": "git-bash",
  "plan-limit": "plan-limit",
  billing: "billing",
  "org-plan-off": "org-plan-off",
  timeout: "timeout",
  "no-answer": "no-answer",
  isolation: "isolation",
  "lost-conversation": "failed",
  stalled: "stalled",
  compaction: "compaction",
  unsupported: "failed",
  "check-unsupported": "check-unsupported",
  "managed-settings": "managed-settings",
  "settings-unreadable": "settings-unreadable",
  "settings-invalid": "settings-invalid",
  "unsafe-settings": "failed",
  "standing-server": "failed",
  "restricted-mode": "failed",
  outside: "outside",
  unreadable: "unreadable",
  service: "service",
  offline: "offline",
  certificate: "certificate",
  safety: "safety",
  update: "failed",
  "bad-config": "bad-config",
  "tools-unavailable": "tools-unavailable",
  "unusable-path": "failed",
  // A check works in a folder of the run's own, never a conversation's.
  folder: "failed",
  unmoved: "failed",
  missing: "failed",
  other: "failed",
  "too-much": "too-much",
  "too-long": "failed",
};

/** The failures that name no cause of their own: offline, the lost connection is the likely one. */
const UNNAMED: ReadonlySet<OwnAiFailure> = new Set<OwnAiFailure>(["service", "stalled", "other"]);

/** Whether a run that failed so is told as a lost connection: the computer has none as it ends. */
export const lostConnection = (failure: OwnAiFailure, runner: OwnAiRunner | undefined) =>
  failure === "offline" || (UNNAMED.has(failure) && runner?.online?.() === false);

/** What the program said of the problem its check ended with, for the User alone (#4995). */
export const saidOf = (
  end: Extract<OwnAiEnd, { kind: "failed" }> | null,
  problem: OwnAiCheckProblem | null,
): OwnAiCheckSaid =>
  end === null || problem !== PROBLEM_OF[end.reason]
    ? {}
    : { ...(end.limit && { limit: end.limit }), ...(end.said && { said: end.said }) };

/** The run's end as its trace keeps it: without the program's own sentence. */
export const tracedEnd = (end: OwnAiEnd): OwnAiEnd =>
  end.kind === "failed" ? { ...end, said: undefined } : end;

/** Whether a call of a Note's Check brought marks back, or found nothing left to check. */
export const checkCameBack = (call: RunCall): boolean =>
  call.outcome === "done" &&
  ((call.tool === "report_check" && call.summary !== "unread-sheet-parts") ||
    (call.tool === "check_mind_yourself" && call.nothingLeft === true));

/** Why a check can't go on after this call, if it can't. */
export function haltOf(call: RunCall): "beyond-reach" | "disk-full" | null {
  if (call.checkReport?.diskFull) return "disk-full";
  return call.tool === "check_mind_yourself" &&
    call.outcome === "refused" &&
    call.problem === "outside-scope"
    ? "beyond-reach"
    : null;
}

/** What a check says of a Note conversation turn that ended without its marks. */
export function toCheckProblem(problem: NoteTurnProblem | null | undefined): OwnAiCheckProblem {
  switch (problem) {
    case "signed-out":
    case "git-bash":
    case "plan-limit":
    case "billing":
    case "org-plan-off":
    case "timeout":
    case "stalled":
    case "no-answer":
    case "access":
    case "beyond-reach":
    case "isolation":
    case "too-old":
    case "missing":
    case "unreachable":
    case "no-marks":
    case "newer-version":
    case "offline":
    case "certificate":
    case "safety":
      return problem;
    default:
      return "failed";
  }
}

export interface OwnCheckOutcomeState {
  lost: OwnAiCheckProblem | null;
  stoppedNewerVersion: boolean;
  aborted: boolean;
  outOfTime: boolean;
  landed: boolean;
  marks: boolean;
  sharedStillHeld: boolean;
  judgedAll: boolean;
  failed: OwnAiFailure | null;
  /** The computer had no network connection as the run failed. */
  offline: boolean;
  anyRefused: boolean;
  refusedProblem: CheckRefusalCause | null;
  unkept: number;
  notChecked: number;
}

export function resolveOwnCheckOutcome(
  state: OwnCheckOutcomeState,
): Pick<OwnAiCheckEnd, "outcome" | "problem" | "unkept" | "marked"> {
  const marked = state.marks ? { marked: true as const } : {};
  if (state.lost) return { outcome: "failed", problem: state.lost };
  if (state.stoppedNewerVersion) {
    return state.landed || state.marks
      ? { outcome: "stopped", problem: "newer-version", ...marked }
      : { outcome: "failed", problem: "newer-version" };
  }
  if (state.aborted && !state.outOfTime) return { outcome: "stopped", problem: null };
  if ((state.landed || state.sharedStillHeld) && state.judgedAll) {
    return { outcome: "landed", problem: null, ...(state.unkept > 0 && { unkept: state.unkept }) };
  }
  if (state.outOfTime) return { outcome: "failed", problem: "no-new-results", ...marked };
  if (state.failed) {
    const problem = state.offline ? "offline" : PROBLEM_OF[state.failed];
    return { outcome: "failed", problem, ...marked };
  }
  if (state.landed && state.anyRefused) {
    return {
      outcome: "failed",
      problem: "partly-checked",
      ...(state.notChecked > 0 && { unkept: state.notChecked }),
    };
  }
  if (state.landed || state.sharedStillHeld) {
    return { outcome: "landed", problem: null, ...(state.unkept > 0 && { unkept: state.unkept }) };
  }
  if (state.anyRefused) return { outcome: "failed", problem: state.refusedProblem ?? "failed" };
  return { outcome: "failed", problem: "no-marks" };
}
