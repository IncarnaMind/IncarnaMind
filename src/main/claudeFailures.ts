import type { OwnAiFailure } from "../core/adapters";
import type { OwnAiProgress } from "../core/agents/ownAiProgress";

/**
 * The CLI's own categories of a failed request, for words IncarnaMind says; others say nothing.
 * A request it retries gives one in `system/api_retry`, one it doesn't on its assistant message's
 * `error`, as a signed-out `claude -p` shows.
 */
const FAILURE_OF: Record<string, OwnAiFailure> = {
  authentication_failed: "signed-out",
  rate_limit: "plan-limit",
  billing_error: "billing",
  // As Claude Code 2.1.348 names it on its assistant message, and on its result.
  oauth_org_not_allowed: "org-plan-off",
  oauth_not_allowed_for_organization: "org-plan-off",
};

export const claudeFailureOf = (category: unknown): OwnAiFailure | null =>
  typeof category === "string" ? (FAILURE_OF[category] ?? null) : null;

/**
 * Whether the model's safety rules ended it, by 2.1.348's fields: a refusal gives a null status, as
 * a service never reached does, and a block by the service's filter is a 400 like any other.
 */
const refusedBySafety = ({ stop_reason, api_error_status, result }: Record<string, unknown>) =>
  stop_reason === "refusal" ||
  (api_error_status === 400 && /\bcontent filtering policy\b/i.test(String(result ?? "")));

export const claudeEndedOf = (result: Record<string, unknown>): OwnAiFailure | null =>
  result.terminal_reason === "prompt_too_long"
    ? "too-long"
    : claudeFailureOf(result.api_error_code) === "org-plan-off"
      ? "org-plan-off"
      : refusedBySafety(result)
        ? "safety"
        : null;

/** An authority the program doesn't trust, as where a company's proxy signs what passes it. */
const UNTRUSTED_AUTHORITY =
  /\((?:DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|UNABLE_TO_VERIFY_LEAF_SIGNATURE)\)/;

/** Statuses the network itself answers with, before a request gets to the service. */
const NETWORK_OWN: ReadonlySet<unknown> = new Set([407, 511]);

/**
 * Why a request got no answer from the AI's service, where Claude Code names no category for it:
 * 2.1.348 gives a null status when it never got there, whatever answered in the service's place,
 * and the network's own refusals have statuses of their own.
 */
export const claudeUnansweredOf = (result: Record<string, unknown>): OwnAiFailure | null => {
  if (result.terminal_reason !== "api_error") return null;
  const status = result.api_error_status;
  if (status === null)
    return UNTRUSTED_AUTHORITY.test(String(result.result ?? "")) ? "certificate" : "offline";
  if (NETWORK_OWN.has(status)) return "offline";
  return status === 401 ? "signed-out" : null;
};

/** Why a request failed as the log keeps it: its status and code, never words a page may have given. */
export const failedRequestOf = ({ api_error_status, result }: Record<string, unknown>): string => {
  const status = typeof api_error_status === "number" ? api_error_status : "none";
  const code = /\(([A-Z][A-Z0-9_]{3,60})\)/.exec(String(result ?? ""))?.[1] ?? "none";
  return `status ${status}, code ${code}`;
};

/** It tries a request 10 times over some minutes: the first two are over in seconds. */
const TOLD_FROM_ATTEMPT = 3;

/** Whether Claude Code can't reach its service now, told once it has tried for a while. */
export function createReach(tell: (step: OwnAiProgress) => void) {
  let lost = false;
  let told = false;
  const say = (now: boolean) => {
    if (told === now) return;
    told = now;
    tell({ kind: "unreached", now });
  };
  return {
    lost: () => lost,
    retries({ error_status, attempt }: Record<string, unknown>) {
      lost = error_status === null || NETWORK_OWN.has(error_status);
      if (!lost) say(false);
      else if (Number(attempt) >= TOLD_FROM_ATTEMPT) say(true);
    },
    answered() {
      lost = false;
      say(false);
    },
  };
}

/** What Claude Code wrote itself of a request that failed, never the model's words. */
export const failedWordsOf = (
  { error, is_api_error_message, isApiErrorMessage }: Record<string, unknown>,
  parts: readonly Record<string, unknown>[],
): string | null =>
  typeof error === "string" || is_api_error_message === true || isApiErrorMessage === true
    ? String(parts.find(({ type }) => type === "text")?.text ?? "")
    : null;
