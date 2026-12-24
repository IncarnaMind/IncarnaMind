/** Which programs take a whole check's rules into their instructions (#4036). */
import { expect, it, vi } from "vitest";
import type { OwnAiRunRequest } from "../../src/core/agents/ownAiRunRequest";
import { withCheckRules } from "../../src/main/checkRules";

const asked = (client: OwnAiRunRequest["client"], rules?: OwnAiRunRequest["rules"]) =>
  withCheckRules({
    client,
    server: { command: "server", args: [], env: {} },
    tools: [],
    instructions: "Check the note.",
    prompt: "Check it.",
    signal: new AbortController().signal,
    ...(rules && { rules }),
  });

// protects=only a program that reads its instructions from a file as the session's own gets the rules there; Codex is given them its own way, and one whose instructions are its first message keeps them on each page; fails_when=a program that may clear them from view is said to hold them
it.each([
  ["claude-code", true],
  ["opencode", true],
  ["qwen-code", true],
  ["codex", false],
  ["antigravity", false],
  ["gemini-cli", false],
  ["goose", false],
  ["kimi-code", false],
  ["custom-acp", false],
] as const)("gives %s the rules in its instructions: %s", (client, takes) => {
  const held = vi.fn();
  const request = asked(client, { text: "The rules.", held });
  expect(held).toHaveBeenCalledTimes(takes ? 1 : 0);
  expect(request.instructions).toBe(takes ? "Check the note.\n\nThe rules." : "Check the note.");
  expect(request.rules === undefined).toBe(takes);
  expect(asked(client).instructions).toBe("Check the note.");
});
