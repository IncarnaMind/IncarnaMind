import type { OwnAiFailure } from "../core/adapters";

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

export const claudeEndedOf = (result: Record<string, unknown>): OwnAiFailure | null =>
  result.terminal_reason === "prompt_too_long"
    ? "too-long"
    : claudeFailureOf(result.api_error_code) === "org-plan-off"
      ? "org-plan-off"
      : null;

/** What Claude Code wrote itself of a request that failed, never the model's words. */
export const failedWordsOf = (
  error: unknown,
  parts: readonly Record<string, unknown>[],
): string | null =>
  typeof error === "string" ? String(parts.find(({ type }) => type === "text")?.text ?? "") : null;
