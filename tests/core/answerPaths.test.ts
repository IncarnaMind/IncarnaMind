/**
 * The faster Answer paths beside the catalog (#489): a model told to write first writes the
 * Answer, then cites it; no model is listed now (#2720). Every other model is sent what main sends
 * it (./unlistedRequests.test.ts).
 */
import { describe, expect, test } from "vitest";
import {
  answersInOneReply,
  retrievesFirst,
  writesThenCites,
} from "../../src/core/providers/catalog/answerPaths";



describe("The Answer paths beside the catalog", { timeout: 30_000 }, () => {
  // protects=only the models whose gate passed answer call help in one reply, and only in call help (#3354); fails_when=Claude Haiku 5.5 or Sonnet 5.5, which missed it, are listed, Sol answers any other flow in one reply, or a dated model id isn't read as its model; no_claim=the gate's numbers, in eval/speed/gates/call-help-one-reply.md.
  test("GPT-6.1 Sol answers call help in one reply, on OpenAI and OpenRouter; the Claude models and other flows don't", () => {
    for (const sol of [
      { catalogId: "openai", modelId: "gpt-6.1-sol" },
      { catalogId: "openai", modelId: "gpt-6.1-sol-2026-09-30" },
      { catalogId: "openrouter", modelId: "openai/gpt-6.1-sol" },
    ]) {
      expect(answersInOneReply(sol, "call-help")).toBe(true);
      for (const flow of ["question", "outside-agent", "task-answer", "check"] as const) {
        expect(answersInOneReply(sol, flow)).toBe(false);
      }
    }
    for (const modelId of ["claude-haiku-5-5", "claude-sonnet-5-5"]) {
      expect(answersInOneReply({ catalogId: "anthropic", modelId }, "call-help")).toBe(false);
    }
    expect(answersInOneReply({ catalogId: null, modelId: "gpt-6.1-sol" }, "call-help")).toBe(false);
  });

  test("no model writes then cites by the list, in any flow, Claude Haiku 5.5 included", () => {
    for (const flow of [
      "question",
      "outside-agent",
      "task-answer",
      "check",
      "call-help",
    ] as const) {
      expect(writesThenCites({ catalogId: "anthropic", modelId: "claude-haiku-5-5" }, flow)).toBe(
        false,
      );
      expect(writesThenCites({ catalogId: "anthropic", modelId: "claude-sonnet-5-5" }, flow)).toBe(
        false,
      );
    }
  });

  test("no model retrieves first by the list, in any flow; an override still can", () => {
    const haiku = { catalogId: "anthropic", modelId: "claude-haiku-5-5" };
    for (const flow of [
      "question",
      "outside-agent",
      "task-answer",
      "check",
      "call-help",
    ] as const) {
      expect(retrievesFirst(haiku, flow)).toBe(false);
      expect(retrievesFirst({ catalogId: "anthropic", modelId: "claude-sonnet-5-5" }, flow)).toBe(
        false,
      );
    }
    expect(retrievesFirst(haiku, "question", { retrievesFirst: () => true })).toBe(true);
  });

  test("an override decides over the list, and one that says nothing leaves it to the list", () => {
    const haiku = { catalogId: "anthropic", modelId: "claude-haiku-5-5" };
    const other = { catalogId: null, modelId: "local-model" };
    expect(writesThenCites(haiku, "question", { writesThenCites: () => false })).toBe(false);
    expect(writesThenCites(haiku, "question", { writesThenCites: () => undefined })).toBe(false);
    expect(writesThenCites(other, "question", { writesThenCites: () => true })).toBe(true);
  });


});
