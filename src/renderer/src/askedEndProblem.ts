import type { AskedCheckEnd, OwnAiCheckEnd } from "../../core/api";
import type { OwnCheckFailure } from "./ownCheckWords";

export interface CheckEndProblem extends OwnCheckFailure {
  marked?: true;
}

/** Failure details recorded on a background own-AI Check when it ends without finishing whole. */
export function ownCheckEndProblem(end: OwnAiCheckEnd): CheckEndProblem | null {
  if (end.outcome === "failed") {
    return {
      problem: end.problem ?? "failed",
      ...(end.unkept !== undefined && end.unkept > 0 && { count: end.unkept }),
      ...(end.marked && { marked: true as const }),
      ...(end.limit && { limit: end.limit }),
      ...(end.said !== undefined && { said: end.said }),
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
