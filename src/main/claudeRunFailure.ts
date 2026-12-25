import type { OwnAiEnd, OwnAiFailure, OwnAiLimit } from "../core/adapters";
import type { OwnAiProgress } from "../core/agents/ownAiProgress";
import { object } from "./agentCommand";
import {
  claudeEndedOf,
  claudeFailureOf,
  claudeUnansweredOf,
  claudeUnreached,
  failedRequestOf,
  failedWordsOf,
} from "./claudeFailures";
import { extractOwnAiLimit, mergeOwnAiLimit } from "./ownAiLimit";
import { programSaid } from "./programSaid";
import { createReach } from "./serviceTries";

/** What the stream of one run of Claude Code says of its requests that failed, for how the run ends. */
export function createRunFailure(tell: (step: OwnAiProgress) => void) {
  // The category of the request that failed last, if Claude Code named one IncarnaMind words.
  let failure: OwnAiFailure | null = null;
  let limit: OwnAiLimit | undefined;
  let words: string | null = null;
  const reach = createReach(tell);
  const named = (message: Record<string, unknown>) => {
    failure = claudeFailureOf(message.error);
    return failure === "plan-limit";
  };
  const end = (reason: OwnAiFailure, extra?: unknown): OwnAiEnd => {
    const limited =
      reason === "plan-limit" ? mergeOwnAiLimit(limit, extractOwnAiLimit([extra])) : undefined;
    const said = reason === "other" ? programSaid(words) : null;
    return { kind: "failed", reason, ...(limited && { limit: limited }), ...(said && { said }) };
  };
  return {
    reason: (): OwnAiFailure | null => failure,
    limit: (): OwnAiLimit | undefined => limit,
    /** Why a run that got nowhere was stopped: stuck retrying, the User reads what it retried for. */
    stuck: (): OwnAiFailure => failure ?? reach.why() ?? "stalled",
    end,
    /** The end of a run whose result is an error. */
    ended(result: Record<string, unknown>): OwnAiEnd {
      console.warn("A request of the User's own Claude Code failed:", failedRequestOf(result));
      return end(claudeEndedOf(result) ?? failure ?? claudeUnansweredOf(result) ?? "other", result);
    },
    rateLimit(message: Record<string, unknown>) {
      limit = mergeOwnAiLimit(limit, extractOwnAiLimit([message]));
      if (object(message.rate_limit_info).status === "rejected") failure = "plan-limit";
    },
    retries(message: Record<string, unknown>) {
      reach.failed(claudeUnreached(message) ? "offline" : null);
      if (named(message)) limit = mergeOwnAiLimit(limit, extractOwnAiLimit([message]));
    },
    /** The service answers: words come from it. */
    answers: reach.answered,
    /**
     * A whole reply, which ends whatever an earlier retry was about. Returns whether its words are
     * Claude Code's own of a request that failed, never the model's.
     */
    replied(message: Record<string, unknown>, parts: readonly Record<string, unknown>[]): boolean {
      limit = named(message) ? mergeOwnAiLimit(limit, extractOwnAiLimit([message])) : undefined;
      words = failedWordsOf(message, parts);
      return words !== null;
    },
    reset() {
      reach.answered();
      failure = null;
      words = null;
      limit = undefined;
    },
  };
}
