import type { OwnAiEnd, OwnAiFailure } from "../core/adapters";
import { object } from "./agentCommand";
import { codexPlanLimitSaid, extractOwnAiLimit } from "./ownAiLimit";
import type { ServiceTry } from "./serviceTries";

/** Why Codex says a request failed, as IncarnaMind words it; null for a reason it doesn't. */
export function codexFailureOf(error: unknown): OwnAiFailure | null {
  const info = object(error).codexErrorInfo;
  if (info === "unauthorized") return "signed-out";
  if (info === "usageLimitExceeded" || info === "sessionBudgetExceeded") return "plan-limit";
  if (info === "contextWindowExceeded") return "too-long";
  const { httpConnectionFailed, responseStreamConnectionFailed, responseStreamDisconnected } =
    object(info);
  const connection =
    httpConnectionFailed ?? responseStreamConnectionFailed ?? responseStreamDisconnected;
  if (connection === undefined) return null;
  const status = object(connection).httpStatusCode;
  // No status means no answer came back at all. Codex 0.170.0 signed out ends on a 401 (#5179).
  if (status == null) return "offline";
  return status === 401 ? "signed-out" : null;
}

/** How `followTries` reads the app-server of a Note's conversation. */
export const codexTries = {
  tries: ({ method, params }: Record<string, unknown>): ServiceTry | null =>
    method === "error" && object(params).willRetry === true
      ? { failed: codexFailureOf(object(params).error) }
      : null,
  answers: ({ method, params }: Record<string, unknown>): boolean =>
    String(method).startsWith("item/") && object(object(params).item).type !== "userMessage",
};

/** How it reads `codex exec`, which says of a try only that it failed, in words. */
export const codexExecTries = {
  tries: ({ type, item }: Record<string, unknown>): ServiceTry | null =>
    type === "error" ? { failed: "unsaid" } : object(item).type === "error" ? "begins" : null,
  answers: ({ type }: Record<string, unknown>): boolean => String(type).startsWith("item."),
};

/** Why a request failed, by Codex's own sentence where it gives no category; null where that names nothing. */
export function codexFailureSaid(said: unknown): Extract<OwnAiEnd, { kind: "failed" }> | null {
  const words = typeof said === "string" ? said : "";
  if (codexPlanLimitSaid(words)) {
    const limit = extractOwnAiLimit([words]);
    return { kind: "failed", reason: "plan-limit", ...(limit && { limit }) };
  }
  return /unauthorized|invalid[_ ]api[_ ]key|authentication failed|not logged in/i.test(words)
    ? { kind: "failed", reason: "signed-out" }
    : null;
}

/** A step before the turn that Codex refused: why, where its error says so; the step itself failed otherwise. */
export function codexRefused(error: unknown, step: string): OwnAiEnd {
  const named = codexFailureSaid(object(error).message);
  if (named) return named;
  throw new Error(step);
}
