import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OwnAiProgress } from "../../src/core/agents/ownAiProgress";
import { createRunFailure } from "../../src/main/claudeRunFailure";

const PAGE_TITLE = "Hotel Wi-Fi sign in";

/** As Claude Code 2.1.348 ends a request its service gave no answer to. */
const ended = (status: number | null, result: string) => ({
  type: "result",
  subtype: "success",
  is_error: true,
  terminal_reason: "api_error",
  api_error_status: status,
  result,
});
const itsError = (error: string | undefined, text: string) =>
  [
    { type: "assistant", ...(error && { error }), is_api_error_message: true },
    [{ type: "text", text }],
  ] as const;

describe("a request of Claude Code's that its AI service gave no answer to", () => {
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  // protects=a refused connection, a name not found, a sign-in page in the service's place and a certificate the program doesn't trust are each told as what they are, by the fields 2.1.348 gives, a 401 stays "sign in again", and none of them or a 403 or 503 page puts the program's raw line or a page's words on the card or in the log; fails_when=the User reads only that it stopped, a raw error, or a hotel's page as their plan or their sign-in
  test.each([
    [
      null,
      "server_error",
      "API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)",
      "offline",
    ],
    [
      null,
      "server_error",
      "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
      "offline",
    ],
    [
      null,
      "server_error",
      "API Error: Unable to connect to API: Self-signed certificate detected (DEPTH_ZERO_SELF_SIGNED_CERT). The certificate comes from an authority Claude Code doesn't trust",
      "certificate",
    ],
    [
      null,
      "unknown",
      "API Error: API returned an empty or malformed response (HTTP 200) — check for a proxy or gateway intercepting the request. Response: content-type html, body is an HTML page, 128 bytes",
      "offline",
    ],
    [511, "server_error", `API Error: 511 ${PAGE_TITLE}. This is a server-side issue`, "offline"],
    [407, undefined, `API Error: 407 ${PAGE_TITLE}`, "offline"],
    [401, undefined, `Failed to authenticate. API Error: 401 ${PAGE_TITLE}`, "signed-out"],
    [403, undefined, `API Error: 403 ${PAGE_TITLE}`, "other"],
    [503, "server_error", `API Error: 503 ${PAGE_TITLE}. This is a server-side issue`, "other"],
  ])("%s, %s: %s", (status, category, words, reason) => {
    const failure = createRunFailure(() => undefined);
    const [message, parts] = itsError(category, words);
    expect(failure.replied(message, parts)).toBe(true);
    expect(failure.ended(ended(status, words))).toEqual({ kind: "failed", reason });
    // The log keeps text alone, so the reason has to be text.
    expect(logged.mock.calls.flat()).toEqual([
      expect.any(String),
      `status ${status ?? "none"}, code ${/\(([A-Z_]+)\)/.exec(words)?.[1] ?? "none"}`,
    ]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(PAGE_TITLE);
  });

  // protects=a refusal by the model's safety rules, which 2.1.348 ends with the null status of a service never reached, and a block by the service's content filter, are told as that, with none of the program's raw line; any other 400 names no reason; fails_when=somebody with a medical file reads to check their Wi-Fi, or only that it stopped
  test("a refusal by the model's safety rules is never a service out of reach", () => {
    const refused =
      "API Error: Haiku 5.5 can't help with this. Start a new session to continue.\n\nLearn more: https://www.anthropic.com/legal/aup\n\nMessage ID: msg_1";
    const failure = createRunFailure(() => undefined);
    expect(failure.replied(...itsError("invalid_request", refused))).toBe(true);
    expect(
      failure.ended({ ...ended(null, refused), stop_reason: "refusal", safety_stops: 2 }),
    ).toEqual({ kind: "failed", reason: "safety" });

    for (const [words, reason] of [
      ["API Error: 400 Output blocked by content filtering policy", "safety"],
      ["API Error: 400 max_tokens: must be greater than 0", "other"],
    ] as const) {
      const blocked = createRunFailure(() => undefined);
      const [message, parts] = itsError("unknown", words);
      expect(blocked.replied({ ...message, api_error_status: 400 }, parts)).toBe(true);
      expect(blocked.ended({ ...ended(400, words), stop_reason: "stop_sequence" })).toEqual({
        kind: "failed",
        reason,
      });
    }
  });

  // protects=a run stopped while it retries a service it can't reach says that, and one stuck for no such reason says it stopped answering; fails_when=a User with no network reads that the program stopped answering
  test("a run stopped while it retries says what it retried for", () => {
    const failure = createRunFailure(() => undefined);
    expect(failure.stuck()).toBe("stalled");
    failure.retries({ attempt: 2, error_status: null, error: "unknown" });
    expect(failure.stuck()).toBe("offline");
    failure.answers();
    expect(failure.stuck()).toBe("stalled");
    failure.retries({ attempt: 1, error_status: 429, error: "rate_limit" });
    expect(failure.stuck()).toBe("plan-limit");
  });

  // protects=the User is told from the third attempt that the service can't be reached, once, and that it was as soon as words come; fails_when=two quick retries alarm them, minutes of retrying look like work, or the notice stays over a running check
  test("retries are told from the third, until words come", () => {
    const told: OwnAiProgress[] = [];
    const failure = createRunFailure((step) => told.push(step));
    const retry = (attempt: number, status: number | null = null) =>
      failure.retries({ attempt, error_status: status, error: "unknown" });
    retry(1);
    retry(2);
    expect(told).toEqual([]);
    retry(3);
    retry(4);
    expect(told).toEqual([{ kind: "unreached", now: true }]);
    failure.answers();
    failure.answers();
    expect(told).toEqual([
      { kind: "unreached", now: true },
      { kind: "unreached", now: false },
    ]);
    retry(5, 529);
    expect(told).toHaveLength(2);
  });

  // protects=a request queued behind one that never reached the service counts its own tries, and is told of them again; fails_when=the second request's minutes of retrying look like work, or its first quick retry alarms the User
  test("the next request in the same run counts its own retries", () => {
    const told: OwnAiProgress[] = [];
    const failure = createRunFailure((step) => told.push(step));
    const retry = (attempt: number) =>
      failure.retries({ attempt, error_status: null, error: "unknown" });
    for (const attempt of [1, 2, 3]) retry(attempt);
    failure.reset();
    expect(failure.stuck()).toBe("stalled");
    retry(1);
    retry(2);
    expect(told.at(-1)).toEqual({ kind: "unreached", now: false });
    retry(3);
    expect(told.at(-1)).toEqual({ kind: "unreached", now: true });
  });
});
