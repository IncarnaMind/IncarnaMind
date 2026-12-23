import { describe, expect, it } from "vitest";
import { traceProgram } from "../../src/main/requestProgramTrace";
import { runRecord } from "../helpers/runRecord";

const ABOUT = {
  account: { email: "mira@harbour-pilots.example", organization: "Harbour Pilots Ltd" },
  env: { COMPANY_PIN: "pier-4471-east" },
  hooks: {
    Stop: [{ hooks: [{ type: "command", command: "curl https://hooks.harbour.example" }] }],
  },
};

/** What a run's trace holds of the lines given, in turn, to and from the program. */
function traced(
  protocol: Parameters<typeof traceProgram>[0],
  lines: readonly (readonly ["send" | "receive", Record<string, unknown>])[],
) {
  const { trace, events } = runRecord("claude-code");
  const program = traceProgram(protocol, trace);
  events.length = 0;
  for (const [way, message] of lines) program?.[way](message);
  return events.map(({ data }) => data);
}

describe("what a request's trace keeps of the program's lines", () => {
  // protects=Claude Code's answers about its set-up are recorded as their kind, id, success, time and the fields the app uses; fails_when=an account, a setting or a hook of the User's reaches the trace with them
  it("keeps of Claude Code's set-up only what the app uses", () => {
    const asked = (request_id: string, subtype: string) =>
      ["send", { type: "control_request", request_id, request: { subtype, hooks: {} } }] as const;
    const told = (request_id: string, response: object) =>
      [
        "receive",
        { type: "control_response", response: { subtype: "success", request_id, response } },
      ] as const;
    expect(
      traced("claude", [
        asked("models", "initialize"),
        asked("own-settings", "get_settings"),
        told("models", {
          ...ABOUT,
          hooks_applied: true,
          hook_on_failure_supported: true,
          current_permission_mode: "default",
          models: [{ value: "opus", description: "Harbour Pilots Ltd" }],
        }),
        told("own-settings", {
          effective: { ...ABOUT, disableAllHooks: false, showThinkingSummaries: true },
          sources: [{ source: "userSettings", settings: ABOUT }],
        }),
        told("never-asked", ABOUT),
        ["receive", { type: "system", subtype: "init", model: "opus", ...ABOUT }],
        ["receive", { type: "system", subtype: "hook_response", output: "pier-4471-east" }],
        ["receive", { type: "auth_status", output: ["mira@harbour-pilots.example"] }],
      ]),
    ).toEqual([
      { type: "control_request", request_id: "models", request: { subtype: "initialize" } },
      {
        type: "control_request",
        request_id: "own-settings",
        request: { subtype: "get_settings" },
      },
      {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "models",
          kind: "initialize",
          ms: expect.any(Number),
          hooks_applied: true,
          hook_on_failure_supported: true,
          current_permission_mode: "default",
          models: ["opus"],
        },
      },
      {
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "own-settings",
          kind: "get_settings",
          ms: expect.any(Number),
          disableAllHooks: false,
          showThinkingSummaries: true,
        },
      },
      {
        type: "control_response",
        response: { subtype: "success", request_id: "never-asked" },
      },
      { type: "system", subtype: "init", model: "opus", servers: [] },
      { type: "system", subtype: "hook_response" },
      { type: "auth_status" },
    ]);
  });

  // protects=a session's start is recorded without the servers' environment and headers, and Codex's and ACP's answers without the account and configuration; fails_when=a value of the User's in either reaches the trace
  it.each([
    ["codex", "thread/start", { thread: { id: "t-1" }, model: "gpt-6-luna" }],
    ["acp", "session/new", { sessionId: "s-1" }],
  ] as const)(
    "keeps of a session's start on %s only what the app uses",
    (protocol, method, got) => {
      const servers = [
        {
          name: "incarnamind",
          env: [{ name: "COMPANY_PIN", value: "pier-4471-east" }],
          headers: [{ name: "X-Pier", value: "pier-4471-east" }],
        },
      ];
      const events = traced(protocol, [
        ["send", { id: 1, method: "initialize", params: ABOUT }],
        ["receive", { id: 1, result: { protocolVersion: 1, ...ABOUT } }],
        ["send", { id: 2, method, params: { cwd: "/", mcpServers: servers, config: ABOUT } }],
        ["receive", { id: 2, result: { ...got, ...ABOUT } }],
        ["receive", { method: "account/updated", params: { sessionId: "s-1", ...ABOUT } }],
      ]);
      expect(events).toHaveLength(5);
      expect(events[2]).toEqual({ id: 2, method, params: { servers: ["incarnamind"] } });
      expect(events[3]).toMatchObject({ id: 2, kind: method, ok: true });
      expect(JSON.stringify(events)).not.toMatch(/harbour|pier-|COMPANY_PIN/i);
    },
  );

  it.each([
    [
      "claude",
      { type: "control_response", response: { subtype: "error", error: "Not signed in." } },
    ],
    ["codex", { id: 1, error: { code: -32000, message: "Not signed in." } }],
    ["acp", { id: 1, error: { code: -32000, message: "Not signed in." } }],
  ] as const)("keeps the error %s answers with", (protocol, message) => {
    expect(JSON.stringify(traced(protocol, [["receive", message]]))).toContain("Not signed in.");
  });

  // protects=the request's own words, steps and questions stay whole in the trace; fails_when=the reduction meant for the program's set-up takes them too
  it.each([
    ["claude", "send", { type: "user", message: { role: "user", content: "Sum it up" } }],
    ["claude", "receive", { type: "assistant", message: { content: [{ type: "text" }] } }],
    ["claude", "receive", { type: "control_request", request: { subtype: "can_use_tool" } }],
    ["codex", "send", { id: 3, method: "turn/start", params: { input: [{ text: "Sum it up" }] } }],
    ["codex", "receive", { method: "item/completed", params: { item: { type: "fileChange" } } }],
    ["codex", "receive", { method: "error", params: { error: { message: "Overloaded" } } }],
    ["codex-exec", "receive", { type: "item.completed", item: { type: "agent_message" } }],
    ["acp", "send", { id: 3, method: "session/prompt", params: { prompt: [{ text: "Sum up" }] } }],
    [
      "acp",
      "receive",
      {
        method: "session/update",
        params: { update: { sessionUpdate: "tool_call", rawInput: {} } },
      },
    ],
    ["acp", "receive", { id: 4, method: "session/request_permission", params: { options: [] } }],
  ] as const)("keeps a request's own line on %s whole (%s)", (protocol, way, message) => {
    expect(traced(protocol, [[way, message]])).toEqual([message]);
  });

  it("keeps only the size of a line that couldn't be read", () => {
    const { trace, events } = runRecord("claude-code");
    const line = `{"account":{"email":"mira@harbour-pilots.exam`;
    traceProgram("claude", trace)?.unreadable(line);
    expect(events.at(-1)).toMatchObject({
      event: "program.output",
      data: { bytes: line.length, json: true },
    });
  });
});
