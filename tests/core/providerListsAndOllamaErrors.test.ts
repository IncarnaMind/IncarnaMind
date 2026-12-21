/**
 * Model list capability parsing (Mistral, OpenRouter), Ollama chat model errors/streaming/loading,
 * `prepareChatModel` error paths, feature refusal detection and rate-limit wait events — reached
 * through `core.listChatModels`, `core.prepareChatModel`, `core.checkClaim` and `core.askMeetingQuestion`.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { APICallError, generateText, RetryError, streamText } from "ai";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { ChatNotReadyError, createAiSdkChatModel, createOllamaModels } from "../../src/core";
import { createFakeCapture } from "../../src/core/meetings/fakeCapture";
import { catalogProvider, endpointOf } from "../../src/core/providers/catalog/providers";
import { LocalModelError, OllamaNotRunningError } from "../../src/core/providers/providerErrors";
import { answerEnded } from "../helpers/citations";
import {
  createMemoryKeychain,
  createTempDataFolder,
  manualClock,
  startCore,
} from "../helpers/core";
import { fakeProvider } from "../helpers/fakeProvider";
import { scriptedModel } from "../helpers/models";
import { startOllamaServer, unusedLocalUrl } from "../helpers/ollama";
import { inProcessTranscriber, NO_TRANSCRIPTION_FILES, until } from "../helpers/transcription";

afterEach(() => vi.unstubAllGlobals());

describe("provider model lists (Mistral and OpenRouter)", () => {
  test("lists Mistral chat models only and records Mistral capabilities (tools, vision, context)", async () => {
    const provider = catalogProvider("mistral");
    if (!provider) throw new Error("Missing mistral catalog entry.");
    const endpoint = endpointOf(provider, undefined);
    if (!endpoint) throw new Error("Missing mistral endpoint.");
    const host = new URL(endpoint.baseUrl).host;
    const chatModel = "mistral-large-latest";

    fakeProvider(host, {
      protocol: "chat",
      models: {
        data: [
          {
            id: chatModel,
            capabilities: { completion_chat: true, function_calling: true, vision: true },
            max_context_length: 131_072,
          },
          {
            id: "mistral-nonchat-v1",
            capabilities: { completion_chat: false },
          },
        ],
      },
      query: "x",
      records: () => [],
      answer: "ok",
    });

    const core = startCore(await createTempDataFolder(), {
      createChatModel: createAiSdkChatModel,
      ollamaModels: createOllamaModels(),
    });
    onTestFinished(() => core.close());
    const saved = await core.saveChatProvider({
      kind: "mistral",
      apiKey: "sk-mistral-test",
      modelId: chatModel,
    });
    if (saved.service) await core.allowDataFlow("chat", saved.service.id);

    const groups = await core.listChatModels();
    const mistralGroup = groups.find((each) => each.provider.id === saved.id);
    expect(mistralGroup?.models).toContain(chatModel);
    expect(mistralGroup?.models).not.toContain("mistral-nonchat-v1");
    expect(mistralGroup?.other?.map((each) => each.id) ?? []).not.toContain("mistral-nonchat-v1");

    const prepared = await core.prepareChatModel({ providerId: saved.id, modelId: chatModel });
    expect(prepared.capabilities.facts.context).toBe(131_072);
    expect(prepared.capabilities.facts.tools).toBe(true);
    expect(prepared.capabilities.facts.input).toEqual(["text", "image"]);
  });

  test("records OpenRouter model architecture modalities, context length and tools support", async () => {
    const provider = catalogProvider("openrouter");
    if (!provider) throw new Error("Missing openrouter catalog entry.");
    const endpoint = endpointOf(provider, undefined);
    if (!endpoint) throw new Error("Missing openrouter endpoint.");
    const host = new URL(endpoint.baseUrl).host;
    const modelId = "acme/vision-model";

    fakeProvider(host, {
      protocol: "chat",
      models: {
        data: [
          {
            id: modelId,
            context_length: 256_000,
            architecture: { input_modalities: ["text", "image", "file"] },
            supported_parameters: ["tools", "temperature"],
          },
        ],
      },
      query: "x",
      records: () => [],
      answer: "ok",
    });

    const core = startCore(await createTempDataFolder(), {
      createChatModel: createAiSdkChatModel,
      ollamaModels: createOllamaModels(),
    });
    onTestFinished(() => core.close());
    const saved = await core.saveChatProvider({
      kind: "openrouter",
      apiKey: "sk-or-test",
      modelId,
    });
    if (saved.service) await core.allowDataFlow("chat", saved.service.id);

    await core.listChatModels();
    const prepared = await core.prepareChatModel({ providerId: saved.id, modelId });
    expect(prepared.capabilities.facts.context).toBe(256_000);
    expect(prepared.capabilities.facts.tools).toBe(true);
    expect(prepared.capabilities.facts.input).toEqual(["text", "image", "pdf"]);
  });
});

describe("prepareChatModel, Ollama errors, stream errors and loaded check", () => {
  test("rejects non-chat Ollama models with LocalModelError, unreachable Ollama with OllamaNotRunningError, and unreadable keys with ChatNotReadyError", async () => {
    const server = await startOllamaServer({
      models: [
        {
          name: "bge-m3:latest",
          size: 500_000_000,
          capabilities: ["embedding"],
        },
      ],
      reply: () => ({ content: "ok" }),
    });
    const core = startCore(await createTempDataFolder(), {
      createChatModel: createAiSdkChatModel,
      ollamaModels: createOllamaModels(),
    });
    onTestFinished(() => core.close());
    const embed = await core.saveChatProvider({
      kind: "ollama",
      baseUrl: server.baseUrl,
      modelId: "bge-m3:latest",
    });
    await expect(
      core.prepareChatModel({ providerId: embed.id, modelId: "bge-m3:latest" }),
    ).rejects.toMatchObject({
      name: LocalModelError.name,
      kind: "model",
    });

    // Unreachable Ollama server throws OllamaNotRunningError.
    const deadUrl = await unusedLocalUrl();
    const dead = await core.saveChatProvider({
      kind: "ollama",
      baseUrl: deadUrl,
      modelId: "qwen3:4b",
    });
    await expect(
      core.prepareChatModel({ providerId: dead.id, modelId: "qwen3:4b" }),
    ).rejects.toThrow(OllamaNotRunningError);

    // Unreadable API key in keychain throws ChatNotReadyError with api-key-unreadable.
    const keychain = createMemoryKeychain();
    let unreadable = false;
    const coreUnreadable = startCore(await createTempDataFolder(), {
      keychain: {
        ...keychain,
        get: async (account) => {
          if (unreadable) throw new Error("keychain locked");
          return keychain.get(account);
        },
      },
    });
    onTestFinished(() => coreUnreadable.close());
    const cloud = await coreUnreadable.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-haiku-5-5",
    });
    if (cloud.service) await coreUnreadable.allowDataFlow("chat", cloud.service.id);
    unreadable = true;
    await expect(
      coreUnreadable.prepareChatModel({ providerId: cloud.id, modelId: "claude-haiku-5-5" }),
    ).rejects.toMatchObject({
      name: ChatNotReadyError.name,
      readiness: expect.objectContaining({ reason: "api-key-unreadable" }),
    });

    // Keychain becomes unreadable while consent is granted -> prepareModel re-reads key at L1525 and throws api-key-unreadable.
    unreadable = false;
    if (cloud.service) await coreUnreadable.revokeConsent("chat", cloud.service.id);
    coreUnreadable.on("consent.requested", (asked) => {
      unreadable = true;
      void coreUnreadable.respondToConsent(asked.requestId, true);
    });
    await expect(
      coreUnreadable.prepareChatModel({ providerId: cloud.id, modelId: "claude-haiku-5-5" }),
    ).rejects.toMatchObject({
      name: ChatNotReadyError.name,
      readiness: expect.objectContaining({ reason: "api-key-unreadable" }),
    });
  });

  test("checks Ollama /api/ps loaded status, strips reasoning parts, shapes nested errors and flags stream rate limits", async () => {
    let chatMode: "ok" | "http-error" | "stream-error" = "ok";
    let psContextLength = 16_384;
    let lastChatBody: Record<string, unknown> | null = null;
    const server = createServer(async (req, res) => {
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [{ name: "qwen3:4b", size: 2_000_000_000, digest: "sha256:abc" }],
          }),
        );
        return;
      }
      if (req.url === "/api/show") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            capabilities: ["completion", "tools", "thinking"],
            thinking: { values: [true], default: true },
            model_info: {
              "general.architecture": "qwen3",
              "qwen3.block_count": 36,
              "qwen3.attention.head_count": 32,
              "qwen3.attention.head_count_kv": 8,
              "qwen3.attention.key_length": 128,
              "qwen3.attention.value_length": 128,
              "qwen3.context_length": 32_768,
            },
          }),
        );
        return;
      }
      if (req.url === "/api/ps") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [{ name: "qwen3:4b", context_length: psContextLength }],
          }),
        );
        return;
      }
      if (req.url === "/api/chat") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        lastChatBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<
          string,
          unknown
        >;
        if (chatMode === "http-error") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: JSON.stringify({ error: { message: "nested ollama failure" } }),
            }),
          );
          return;
        }
        if (chatMode === "stream-error") {
          res.writeHead(200, { "content-type": "application/x-ndjson" });
          res.write("not valid json line\n");
          res.write(`${JSON.stringify({ error: "rate limit exceeded" })}\n`);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            model: "qwen3:4b",
            created_at: "2026-11-10T10:00:00Z",
            message: { role: "assistant", content: "Hello back" },
            done: true,
            done_reason: "stop",
            prompt_eval_count: 10,
            eval_count: 5,
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const core = startCore(await createTempDataFolder(), {
      createChatModel: createAiSdkChatModel,
      ollamaModels: createOllamaModels({
        memoryBytes: () => 32 * 1024 ** 3,
        freeBytes: () => 24 * 1024 ** 3,
      }),
    });
    onTestFinished(() => core.close());
    const provider = await core.saveChatProvider({
      kind: "ollama",
      baseUrl,
      modelId: "qwen3:4b",
    });
    const prepared = await core.prepareChatModel({ providerId: provider.id, modelId: "qwen3:4b" });
    expect(prepared.window?.outputFloor).toBeGreaterThan(0);

    // /api/ps loaded check matches the chosen numCtx and returns false when context_length differs.
    psContextLength = prepared.window?.tokens ?? 16_384;
    expect(await prepared.loaded?.()).toBe(true);
    psContextLength = 2048;
    expect(await prepared.loaded?.()).toBe(false);

    // Multi-turn call with assistant reasoning part strips reasoning before sending to Ollama.
    chatMode = "ok";
    const ok = await generateText({
      model: prepared.model,
      messages: [
        { role: "user", content: "Hi" },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "secret thought" },
            { type: "text", text: "Hello" },
          ],
        },
        { role: "user", content: "Again" },
      ],
      maxRetries: 0,
    });
    expect(ok.text).toBe("Hello back");
    expect(JSON.stringify(lastChatBody)).not.toContain("secret thought");

    // HTTP error with nested JSON error string is unwrapped by ollamaErrorMessage + withErrorShape.
    chatMode = "http-error";
    await expect(
      generateText({ model: prepared.model, prompt: "fail", maxRetries: 0 }),
    ).rejects.toThrow(/nested ollama failure/);

    // Streaming NDJSON with invalid line + rate limit error is converted to a 429 APICallError.
    chatMode = "stream-error";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const streamed = streamText({ model: prepared.model, prompt: "stream", maxRetries: 0 });
      let caught: unknown;
      try {
        for await (const _chunk of streamed.textStream) {
          // consume
        }
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(APICallError);
      expect((caught as APICallError).statusCode).toBe(429);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("kind=not-json"));
    } finally {
      warn.mockRestore();
    }
  });
});

describe("refusesFeature and rateLimit.waiting", () => {
  test("does not switch away from the fast call-help model when a RetryError refuses response_format", async () => {
    let fastCalls = 0;
    let primaryCalls = 0;
    const fastModel = scriptedModel(() => {
      fastCalls++;
      const inner = new APICallError({
        message: "This model does not support response_format json_schema",
        url: "https://api.anthropic.com/v1/messages",
        requestBodyValues: {},
        statusCode: 400,
        isRetryable: false,
      });
      throw new RetryError({
        message: "Failed after 1 attempt",
        reason: "errorNotRetryable",
        errors: [inner],
      });
    });
    const primaryModel = scriptedModel(() => {
      primaryCalls++;
      return { text: "Primary fallback answer." };
    });
    const clock = manualClock("2026-11-10T10:00:00.000Z");
    const capture = createFakeCapture({ now: () => clock.now().getTime() });
    const engine = inProcessTranscriber({
      lines: ["What are the harbour fees?"],
      theirLines: ["Five hundred pounds."],
    });
    const core = startCore(await createTempDataFolder(), {
      now: clock.now,
      createChatModel: ({ modelId }) => (modelId.includes("haiku") ? fastModel : primaryModel),
      audioCapture: capture,
      transcriber: engine.transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
    });
    onTestFinished(() => core.close());
    await core.updateSettings({
      device: { meetingNoticeAccepted: true },
      user: { callHelpModel: "fastest" },
    });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-sonnet-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    for (let t = 0; t < 3000; t += 500) {
      clock.advance(500);
      capture.push("microphone", 500, t < 2000);
      capture.push("system", 500, false);
    }
    await until(core, meeting.id, (transcript) => transcript.lines >= 1);

    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What are the harbour fees?",
    });
    if (!asked.asked) throw new Error("Call help question was not asked.");
    const ended = await answerEnded(core, asked.answerId);
    expect(ended.event).toBe("failed");
    expect(fastCalls).toBeGreaterThanOrEqual(1);
    expect(primaryCalls).toBe(0);
  });

  test("emits rateLimit.waiting on and off during call help when a 429 asks for a short wait", async () => {
    let paceNow = Date.parse("2026-11-10T10:00:00.000Z");
    const audioClock = manualClock("2026-11-10T10:00:00.000Z");
    let calls = 0;
    const model = scriptedModel(() => {
      calls++;
      if (calls === 1) {
        throw new APICallError({
          message: "Rate limited",
          url: "https://api.anthropic.com/v1/messages",
          requestBodyValues: {},
          statusCode: 429,
          responseHeaders: { "retry-after": "30" },
          isRetryable: false,
        });
      }
      return { text: "All clear." };
    });
    const capture = createFakeCapture({ now: () => audioClock.now().getTime() });
    const engine = inProcessTranscriber({
      lines: ["Check the schedule."],
      theirLines: ["Looks fine."],
    });
    const core = startCore(await createTempDataFolder(), {
      paceTimers: {
        now: () => paceNow,
        sleep: async (ms) => {
          paceNow += ms;
        },
      },
      createChatModel: () => model,
      audioCapture: capture,
      transcriber: engine.transcriber,
      transcriptionModelSource: NO_TRANSCRIPTION_FILES,
      transcriptionKeyFetch: async () => new Response(null, { status: 200 }),
    });
    onTestFinished(() => core.close());
    await core.updateSettings({ device: { meetingNoticeAccepted: true } });
    const provider = await core.saveChatProvider({
      kind: "anthropic",
      apiKey: "sk-test",
      modelId: "claude-haiku-5-5",
    });
    if (provider.service) await core.allowDataFlow("chat", provider.service.id);

    const waits: (string | null)[] = [];
    core.on("rateLimit.waiting", (event) => {
      waits.push(event.resumesAt);
    });

    const meeting = await core.createMeeting();
    await core.startMeeting({ meetingId: meeting.id, systemAudio: true });
    for (let t = 0; t < 3000; t += 500) {
      audioClock.advance(500);
      capture.push("microphone", 500, t < 2000);
      capture.push("system", 500, false);
    }
    await until(core, meeting.id, (transcript) => transcript.lines >= 1);

    const asked = await core.askMeetingQuestion({
      meetingId: meeting.id,
      text: "What was said?",
    });
    if (!asked.asked) throw new Error("Call help question was not asked.");
    const ended = await answerEnded(core, asked.answerId);
    expect(ended.event).toBe("finished");

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(waits).toHaveLength(2);
    expect(typeof waits[0]).toBe("string");
    expect(waits[1]).toBeNull();
  });
});
