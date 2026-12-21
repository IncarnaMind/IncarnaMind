import type { AskedCheckEnd, OwnAiCheckEnd, OwnAiCheckProblem } from "../../core/api";

export interface CheckEndProblem {
  problem: OwnAiCheckProblem;
  versions?: { found: string; lowest: string };
  count?: number;
  marked?: true;
}

/** Failure details recorded on a background own-AI Check when it ends without finishing whole. */
export function ownCheckEndProblem(end: OwnAiCheckEnd): CheckEndProblem | null {
  if (end.outcome === "failed") {
    return {
      problem: end.problem ?? "failed",
      ...(end.unkept !== undefined && end.unkept > 0 && { count: end.unkept }),
      ...(end.marked && { marked: true as const }),
    };
  }
  if (end.outcome === "stopped" && end.problem !== null) {
    return {
      problem: end.problem,
      ...(end.unkept !== undefined && end.unkept > 0 && { count: end.unkept }),
      ...(end.marked && { marked: true as const }),
    };
  }
  if (end.outcome === "landed" && end.unkept !== undefined && end.unkept > 0) {
    return { problem: "evidence-unkept", count: end.unkept };
  }
  return null;
}

/** Failure details recorded when an outside-chat asked Check ends without finishing whole. */
export function askedCheckEndProblem(end: AskedCheckEnd): CheckEndProblem | null {
  if (end.reason === "timeout") return { problem: "timeout" };
  if (end.reason === "refused" && end.cause && end.cause !== "failed") {
    return { problem: end.cause };
  }
  if (end.unkept !== undefined && end.unkept > 0) {
    return { problem: "evidence-unkept", count: end.unkept };
  }
  if (end.reason === "refused") return { problem: end.cause ?? "refused" };
  return null;
}
