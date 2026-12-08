import type { OwnAiFailure } from "../adapters";
import type { OwnAiCheckProblem } from "../api";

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
  "autorun-cleanup": "failed",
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
