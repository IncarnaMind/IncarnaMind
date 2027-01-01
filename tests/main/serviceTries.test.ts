import { describe, expect, it } from "vitest";
import type { OwnAiProgress } from "../../src/core/agents/ownAiProgress";
import { acpTries, opencodeTries, qwenTries } from "../../src/main/acpTries";
import { codexExecTries, codexTries } from "../../src/main/codexSaid";
import { followTries } from "../../src/main/serviceTries";

/** Each program's messages as recorded with no network, and with an answer of its AI (#5179). */
const update = (sessionUpdate: string, more: object) => ({
  method: "session/update",
  params: { update: { sessionUpdate, ...more } },
});
const opencode = {
  begins: update("session_info_update", { _meta: { "opencode/retry": null } }),
  failed: (attempt: number, type = "provider.transport") =>
    update("session_info_update", {
      _meta: { "opencode/retry": { attempt, error: { type, message: "Unable to connect" } } },
    }),
};
const qwenPart = (executionLifecycle: object) =>
  update("agent_message_chunk", {
    content: { type: "text", text: "" },
    _meta: { executionLifecycle },
  });
const words = update("agent_message_chunk", { content: { type: "text", text: "Station 1" } });
const codexError = (httpStatusCode: number | null, willRetry = true) => ({
  method: "error",
  params: {
    willRetry,
    error: {
      message: "Reconnecting... 2/5",
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode } },
    },
  },
});

function follow(reads: Parameters<typeof followTries>[1]) {
  const told: OwnAiProgress[] = [];
  const tries = followTries((step) => told.push(step), reads);
  return {
    stuck: tries.stuck,
    counts: (messages: object[]) =>
      messages.map((message) => tries.progressed(message as Record<string, unknown>)),
    unreached: () => told.flatMap((step) => (step.kind === "unreached" ? [step.now] : [])),
  };
}

describe("a program's own tries at its AI service", () => {
  // protects=no program's own tries count as progress, so the stall limit ends them, the User is told from the third in a row that it can't reach its service and until its AI's words come, and it ends as a lost connection only where the program types it as one; fails_when=a request without a network shows a working line until its longest limit, or a program's words decide why it ended
  it.each([
    [
      "OpenCode",
      acpTries(opencodeTries),
      [1, 2, 3].flatMap((n) => [opencode.begins, opencode.failed(n)]),
      words,
      "offline",
    ],
    [
      "Qwen Code",
      acpTries(qwenTries),
      [1, 2, 3].flatMap(() => [
        qwenPart({ phase: "started" }),
        qwenPart({ phase: "ended", outcome: "error" }),
      ]),
      words,
      "stalled",
    ],
    [
      "Codex in a conversation",
      codexTries,
      [1, 2, 3].map(() => codexError(null)),
      { method: "item/started", params: { item: { type: "agentMessage", id: "a" } } },
      "offline",
    ],
    [
      "Codex in a check",
      codexExecTries,
      [
        { type: "error", message: "Reconnecting... 5/5" },
        { type: "item.completed", item: { type: "error", message: "Falling back to HTTPS" } },
        { type: "error", message: "Reconnecting... 1/5" },
        { type: "error", message: "Reconnecting... 2/5" },
      ],
      { type: "item.completed", item: { type: "agent_message", text: "Done." } },
      "stalled",
    ],
  ])("%s", (_program, reads, tries, answer, stuck) => {
    const run = follow(reads);
    expect(run.counts(tries.slice(0, -1))).toEqual(tries.slice(1).map(() => false));
    expect(run.unreached()).toEqual([]);
    expect(run.counts(tries.slice(-1))).toEqual([false]);
    expect(run.unreached()).toEqual([true]);
    expect(run.stuck()).toBe(stuck);
    expect(run.counts([answer])).toEqual([true]);
    expect(run.unreached()).toEqual([true, false]);
    expect(run.stuck()).toBe("stalled");
  });

  // protects=a service that answers, if only to refuse, is never told as one the program can't reach; fails_when=a sign-in that ended or a busy service reads as no connection
  it("doesn't take a service that answers for a lost connection", () => {
    const codex = follow(codexTries);
    codex.counts(Array.from({ length: 9 }, () => codexError(401)));
    expect(codex.unreached()).toEqual([]);
    expect(codex.stuck()).toBe("signed-out");
    const busy = follow(acpTries(opencodeTries));
    busy.counts([1, 2, 3, 4].map((n) => opencode.failed(n, "provider.rate_limit")));
    expect(busy.unreached()).toEqual([]);
    expect(busy.stuck()).toBe("stalled");
  });
});
