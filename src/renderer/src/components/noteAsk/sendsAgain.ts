import type { NoteTurnProblem } from "../../../../core/api";

/** The ways a run stops part way that sending it again can mend. */
const RETRIED: ReadonlySet<NoteTurnProblem> = new Set<NoteTurnProblem>([
  "signed-out",
  "git-bash",
  "too-old",
  "plan-limit",
  "timeout",
  "stalled",
  "no-answer",
  "compaction",
  "failed",
  "outside",
  "unreadable",
  "service",
  "offline",
  "too-much",
  "no-reply",
  "background-stopped",
  "tools-unavailable",
  "unreachable",
  "folder",
  "unmoved",
  "app-closed",
  "kept-yours",
]);

/** Whether a request that stopped with `problem` offers Try again (none is read as "failed"). */
export const sendsAgain = (problem: NoteTurnProblem | null): boolean =>
  RETRIED.has(problem ?? "failed");
