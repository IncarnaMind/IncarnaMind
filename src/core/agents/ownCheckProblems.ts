import type { OwnAiFailure } from "../adapters";
import type { NoteTurnProblem, OwnAiCheckEnd, OwnAiCheckProblem } from "../api";
import type { CheckRefusalCause, RunCall } from "./askedChecks";

export const PROBLEM_OF: Record<OwnAiFailure, OwnAiCheckProblem> = {
  "signed-out": "signed-out",
  "plan-limit": "plan-limit",
  billing: "billing",
  timeout: "timeout",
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

/** Whether a call of a Note's Check brought marks back, or found nothing left to check. */
export const checkCameBack = (call: RunCall): boolean =>
  call.outcome === "done" &&
  ((call.tool === "report_check" && call.summary !== "unread-sheet-parts") ||
    (call.tool === "check_mind_yourself" && call.nothingLeft === true));

/** What a check says of a Note conversation turn that ended without its marks. */
export function toCheckProblem(problem: NoteTurnProblem | null | undefined): OwnAiCheckProblem {
  switch (problem) {
    case "signed-out":
    case "plan-limit":
    case "billing":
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
  if (state.outOfTime) return { outcome: "failed", problem: PROBLEM_OF.timeout, ...marked };
  if (state.failed) return { outcome: "failed", problem: PROBLEM_OF[state.failed], ...marked };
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
