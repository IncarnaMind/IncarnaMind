import type { OwnAiFailure } from "../adapters";
import type { NoteTurnProblem, OwnAiCheckProblem } from "../api";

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
  missing: "failed",
  other: "failed",
  "too-much": "too-much",
  "too-long": "failed",
};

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
      return problem;
    default:
      return "failed";
  }
}
