import type { OwnAiEnd } from "../core/adapters";
import { object } from "./agentCommand";
import { codexPlanLimitSaid, extractOwnAiLimit } from "./ownAiLimit";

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
