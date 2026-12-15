import type { OwnAiFailure } from "../adapters";
import type { NoteTurnProblem, OwnAiCheckProblem } from "../api";
import type { RunCall } from "./askedChecks";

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
  "no-answer": "no-answer",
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
      return problem;
    default:
      return "failed";
  }
}
