/**
 * Edge cases of the Answer engine (`src/core/answers/engine.ts`) reached through live-call help
 * (`core.askMeetingQuestion`) and claim checking (`core.checkClaim`): reasoning, rambling abort,
 * set-aside recovery, turn-check retry/fallback, temperature and structured-output refusals,
 * truncated JSON, plain-stream errors, failed searches, and small-call rewrite/translation fallbacks.
 */
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ConversationAnswer, Core, CoreEvents } from "../../src/core";
import { answerEnded } from "../helpers/citations";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, writeSourceFile } from "../helpers/documents";
import { judgesNothing, scriptedModel } from "../helpers/models";
import { transcribingCore } from "../helpers/transcription";

const TIDES = {
  name: "Tides.md",
  contents: "# Tides\n\nSpring tides come at new and full moon.\n",
};
const HARBOUR = {
  name: "Harbour.md",
  contents: "# Harbour\n\nSpring tides raise the harbour level by four metres.\n",
};
const CHINESE_TIDES = {
  name: "潮汐.md",
  contents: "# 潮汐记录\n\n大潮发生在新月和满月，潮差可达四点二米，港务局提前三天发布通知。\n",
};

afterEach(() => {
  vi.restoreAllMocks();
});

async function startCallCore(
  model: MockLanguageModelV4,
  files: readonly { name: string; contents: string }[],
  extra: { reranker?: () => Promise<never>; kind?: "ollama" | "anthropic" } = {},
) {
  const dataDir = await createTempDataFolder();
  const sources = await createTempDataFolder();
  const { core } = await transcribingCore(dataDir, {
    model,
    ...(extra.reranker && { adapters: { reranker: extra.reranker } }),
  });
  if (extra.kind === "anthropic") {
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-ant-test",
      modelId: "claude-sonnet-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);
  } else {
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  }
  if (files.length > 0) {
    const paths = await Promise.all(
      files.map((file) => writeSourceFile(sources, file.name, file.contents)),
    );
    await addAndProcess(core, paths);
  }
  const meeting = await core.createMeeting();
  await core.startMeeting({ meetingId: meeting.id });
  return { core, meetingId: meeting.id };
}

async function askCall(
  core: Core,
  meetingId: string,
  text: string,
  conversationId?: string,
): Promise<{ event: string; answer: ConversationAnswer; conversationId: string }> {
  const result = await core.askMeetingQuestion({
    meetingId,
    text,
    ...(conversationId && { conversationId }),
  });
  if (!result.asked) throw new Error(`Not asked: ${JSON.stringify(result)}`);
  const ended = await answerEnded(core, result.answerId);
  const { messages } = await core.getConversation(result.conversation.id);
  const answer = messages.find((message) => message.id === result.answerId);
  if (answer?.kind !== "answer") throw new Error("No Answer.");
  return { event: ended.event, answer, conversationId: result.conversation.id };
}

describe("Answer engine edge cases", { timeout: 60_000 }, () => {
  test("toolLoop streams reasoning, recovers set-aside text on an empty follow-up, and aborts rambling replies", async () => {
    // 1. Reasoning delta in toolLoop + setAside fallback when follow-up turn writes nothing.
    {
      let step = 0;
      const model = scriptedModel(
        () => {
          step++;
          if (step === 1) {
            return {
              reasoning: "Checking the harbour tide schedule.",
              text: "Spring tides come at new and full moon.",
              calls: [
                {
                  tool: "cite",
                  input: {
                    records: [
                      {
                        marker: 1,
                        passage: "P1",
                        location: "§ Tides",
                        quote: "Spring tides come at new and full moon.",
                      },
                    ],
                  },
                },
              ],
            };
          }
          return {};
        },
        { generate: judgesNothing },
      );
      const { core, meetingId } = await startCallCore(model, [TIDES], { kind: "anthropic" });
      const reasoned: CoreEvents["answer.reasoning"][] = [];
      core.on("answer.reasoning", (event) => reasoned.push(event));

      const { event, answer } = await askCall(core, meetingId, "When do spring tides happen?");
      expect(event).toBe("finished");
      expect(answer.text).toContain("Spring tides come at new and full moon.");
      expect(reasoned.map((each) => each.text).join("")).toContain(
        "Checking the harbour tide schedule.",
      );
    }

    // 2. Rambling past RUNAWAY_CHARS without a citation marker aborts and retracts text.
    {
      let step = 0;
      const model = scriptedModel(
        () => {
          step++;
          if (step === 1) {
            return { calls: [{ tool: "search_documents", input: { query: "spring tides" } }] };
          }
          return { text: "Word ".repeat(2600) };
        },
        { generate: judgesNothing },
      );
      const { core, meetingId } = await startCallCore(model, [TIDES]);

      const { event, answer } = await askCall(core, meetingId, "When do spring tides happen?");
      expect(event).toBe("failed");
      expect(answer.errorKind).toBe("no-answer");
      expect(answer.text).toBe("");
    }
  });

  test("toolLoop nudges via turnChecks on checkClaim and falls back to the standing reply when the retry is refused", async () => {
    let step = 0;
    const model = scriptedModel(
      () => {
        step++;
        if (step === 1) {
          return {
            text: "Verdict: not found\nExplanation: The summary does not state this.\nEvidence: []",
          };
        }
        return { error: { status: 400, message: "this model does not support tools" } };
      },
      { generate: judgesNothing },
    );
    const dataDir = await createTempDataFolder();
    const sources = await createTempDataFolder();
    const core = startCore(dataDir, { createChatModel: () => model });
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    await addAndProcess(core, [await writeSourceFile(sources, TIDES.name, TIDES.contents)]);

    const result = await core.checkClaim({ claim: "Spring tides come at new and full moon." });
    expect(step).toBe(2);
    expect(result.verdict).toBe("unsupported");
  });

  test("tempered retries without temperature after a refusal and remembers it on the next question", async () => {
    const temperatures: (number | undefined)[] = [];
    let calls = 0;
    const model = scriptedModel(
      (call) => {
        temperatures.push(call.options.temperature);
        calls++;
        if (calls === 1) {
          return {
            error: {
              status: 400,
              message: "temperature is not supported for this model",
            },
          };
        }
        return { text: "Spring tides come at full moon." };
      },
      { generate: judgesNothing },
    );
    const { core, meetingId } = await startCallCore(model, [TIDES]);

    const first = await askCall(core, meetingId, "When do spring tides happen?");
    expect(first.event).toBe("finished");
    expect(first.answer.text).toContain("Spring tides come at full moon.");
    expect(temperatures[0]).toBeDefined();
    expect(temperatures[1]).toBeUndefined();

    const second = await askCall(core, meetingId, "And neap tides?", first.conversationId);
    expect(second.event).toBe("finished");
    expect(temperatures[2]).toBeUndefined();
  });

  test("structured handles structured-output refusal via refusalOf and retracts incomplete JSON", async () => {
    // 1. Tools refused -> structured refuses response_format -> refusalOf returns unsupported -> plain succeeds.
    {
      const modes: { tools: number; json: boolean }[] = [];
      const model = scriptedModel(
        (call) => {
          modes.push({ tools: call.tools.length, json: call.json });
          if (call.tools.length > 0) {
            return { error: { status: 400, message: "this model does not support tools" } };
          }
          if (call.json) {
            return {
              error: { status: 400, message: "response_format is not supported by this model" },
            };
          }
          return { text: "Spring tides come at new and full moon." };
        },
        { generate: judgesNothing },
      );
      const { core, meetingId } = await startCallCore(model, [TIDES]);

      const { event, answer } = await askCall(core, meetingId, "When do spring tides happen?");
      expect(event).toBe("finished");
      expect(answer.text).toContain("Spring tides come at new and full moon.");
      expect(modes).toEqual([
        { tools: 3, json: false },
        { tools: 0, json: true },
        { tools: 0, json: false },
      ]);
    }

    // 2. Truncated JSON in structured retracts emitted text and fails with no-answer.
    {
      const model = scriptedModel(
        (call) => {
          if (call.tools.length > 0) {
            return { error: { status: 400, message: "this model does not support tools" } };
          }
          return { text: '{"answer":"Partial tides' };
        },
        { generate: judgesNothing },
      );
      const { core, meetingId } = await startCallCore(model, [TIDES]);

      const { event, answer } = await askCall(core, meetingId, "When do spring tides happen?");
      expect(event).toBe("failed");
      expect(answer.errorKind).toBe("no-answer");
      expect(answer.text).toBe("");
    }
  });

  test("plain catches thrown stream errors, retrying temperature refusal via refusalOf and failing provider errors", async () => {
    // 1. Stream rejects with a temperature refusal -> refusalOf retries without temperature -> succeeds.
    {
      const temperatures: (number | undefined)[] = [];
      let attempt = 0;
      const model = new MockLanguageModelV4({
        doStream: async (options) => {
          temperatures.push(options.temperature);
          attempt++;
          if (attempt === 1) {
            return {
              stream: new ReadableStream({
                start(controller) {
                  controller.error(
                    new APICallError({
                      message: "temperature is not supported for this model",
                      url: "https://api.example.com/v1/chat/completions",
                      requestBodyValues: {},
                      statusCode: 400,
                      isRetryable: false,
                    }),
                  );
                },
              }),
            };
          }
          return {
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: "text-start", id: "t1" });
                controller.enqueue({ type: "text-delta", id: "t1", delta: "Plain answer." });
                controller.enqueue({ type: "text-end", id: "t1" });
                controller.enqueue({
                  type: "finish",
                  finishReason: { unified: "stop", raw: undefined },
                  usage: {
                    inputTokens: {
                      total: 5,
                      noCache: 5,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: { total: 2, text: 2, reasoning: undefined },
                  },
                });
                controller.close();
              },
            }),
          };
        },
      });
      const { core, meetingId } = await startCallCore(model, []);
      const { event, answer } = await askCall(core, meetingId, "Hello?");
      expect(event).toBe("finished");
      expect(answer.text).toContain("Plain answer.");
      expect(temperatures[0]).toBeDefined();
      expect(temperatures[1]).toBeUndefined();
    }

    // 2. Stream rejects with a 500 provider error -> fails as provider error.
    {
      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: new ReadableStream({
            start(controller) {
              controller.error(
                new APICallError({
                  message: "Internal server error",
                  url: "https://api.example.com/v1/chat/completions",
                  requestBodyValues: {},
                  statusCode: 500,
                  isRetryable: false,
                }),
              );
            },
          }),
        }),
      });
      const { core, meetingId } = await startCallCore(model, []);
      const { event, answer } = await askCall(core, meetingId, "Hello?");
      expect(event).toBe("failed");
      expect(answer.errorKind).toBe("provider");
    }
  });

  test("searchOnce catches a failed Document search and lets the Answer continue", async () => {
    const failingReranker = async () => {
      throw new APICallError({
        message: "Invalid API key.",
        url: "https://api.cohere.com/v2/rerank",
        requestBodyValues: {},
        statusCode: 401,
        isRetryable: false,
      });
    };

    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let seenSystem = "";
    const model = scriptedModel(
      (call) => {
        if (call.tools.length > 0) {
          return { error: { status: 400, message: "this model does not support tools" } };
        }
        seenSystem = call.system;
        return {
          text: JSON.stringify({ answer: "I could not search your Documents.", citations: [] }),
        };
      },
      { generate: judgesNothing },
    );
    const { core, meetingId } = await startCallCore(model, [TIDES, HARBOUR], {
      reranker: failingReranker,
    });

    const { event, answer } = await askCall(core, meetingId, "When do spring tides happen?");
    expect(event).toBe("finished");
    expect(seenSystem).toContain("The search of the User's Documents failed.");
    expect(answer.toolCalls[0]).toMatchObject({
      tool: "search_documents",
      status: "failed",
      error: { kind: "auth" },
    });
    expect(errors).toHaveBeenCalled();
  });

  test("searchQuery, translatedQuery, and logEmptySmallCall fall back cleanly on empty and failed small calls", async () => {
    // 1. Empty translation -> logEmptySmallCall + null; empty follow-up rewrite -> logEmptySmallCall + original question.
    {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const model = scriptedModel(
        (call) => {
          if (call.tools.length > 0) {
            return { error: { status: 400, message: "this model does not support tools" } };
          }
          return {
            text: JSON.stringify({
              answer: "Spring tides occur at new and full moon.",
              citations: [],
            }),
          };
        },
        {
          generate: (call) => {
            if (call.question) return judgesNothing(call);
            return { text: "" };
          },
        },
      );
      const { core, meetingId } = await startCallCore(model, [CHINESE_TIDES]);

      const first = await askCall(core, meetingId, "When do spring tides happen?");
      expect(first.event).toBe("finished");
      expect(first.answer.toolCalls).toHaveLength(1);
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining("The search query's translation came back empty"),
      );

      const second = await askCall(core, meetingId, "And neap tides?", first.conversationId);
      expect(second.event).toBe("finished");
      expect(second.answer.toolCalls[0]?.input).toEqual({ query: "And neap tides?" });
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining("The search rewrite came back empty"),
      );
    }

    // 2. Failed translation -> translatedQuery catch logs error and continues with one search.
    {
      const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const model = scriptedModel(
        (call) => {
          if (call.tools.length > 0) {
            return { error: { status: 400, message: "this model does not support tools" } };
          }
          return {
            text: JSON.stringify({ answer: "Spring tides occur at full moon.", citations: [] }),
          };
        },
        {
          generate: (call) => {
            if (call.question) return judgesNothing(call);
            return { error: { status: 500, message: "translator unavailable" } };
          },
        },
      );
      const { core, meetingId } = await startCallCore(model, [CHINESE_TIDES]);

      const first = await askCall(core, meetingId, "When do spring tides happen?");
      expect(first.event).toBe("finished");
      expect(first.answer.toolCalls).toHaveLength(1);
      expect(errors).toHaveBeenCalledWith(
        expect.stringContaining("The search query couldn't be translated"),
      );
    }
  });
});
