/**
 * The providers of #178 (DeepSeek, Qwen, Kimi, GLM, SiliconFlow, Mistral, xAI and
 * OpenRouter), each added with a key, listed, and asked a Question with a
 * Citation, through the real AI SDK providers against a fake endpoint: what the
 * tests check is what each package puts on the wire. A live smoke test per
 * provider is tests/live/providers.live.test.ts.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ChatProviderKind } from "../../src/core/api";
import { catalogModel } from "../../src/core/providers/catalog";
import { catalogProvider, endpointOf } from "../../src/core/providers/catalog/providers";
import { type ChatModelSpec, createAiSdkChatModel } from "../../src/core/providers/models";
import { setUpWithDocuments } from "../helpers/citations";
import { fakeProvider, type Loose } from "../helpers/fakeProvider";
import { replyingModel } from "../helpers/models";

afterEach(() => vi.unstubAllGlobals());

interface Case {
  kind: ChatProviderKind;
  /** The endpoint to add it on; its first when left out. */
  endpoint?: string;
  protocol: "chat" | "responses";
  /** The path of the chat endpoint under the base URL. */
  chatPath: string;
  /** The path (and query) of the model list. */
  listPath: string;
  /** Whether the request asks for streamed usage. */
  streamsUsage: boolean;
  /** The provider sends usage on the last chunk, not in one of its own. */
  usageOnLastChunk?: boolean;
  /** What else every request to it carries. */
  carries?(body: Loose): void;
}

/** The catalog's provider and endpoint for a case. */
function where(each: Case) {
  const provider = catalogProvider(each.kind);
  if (!provider) throw new Error(`The catalog has no ${each.kind}.`);
  const endpoint = endpointOf(provider, each.endpoint);
  if (!endpoint) throw new Error(`${each.kind} has no endpoint.`);
  const url = new URL(endpoint.baseUrl);
  return { provider, endpoint, url, base: endpoint.baseUrl };
}

describe("Regions", () => {
  test("Qwen's regions are separate providers, each with its own key, models and endpoint", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    const beijing = await core.saveChatProvider({
      kind: "qwen",
      apiKey: "key-beijing",
      modelId: "qwen3.7-plus",
    });
    const singapore = await core.saveChatProvider({
      kind: "qwen",
      endpoint: "intl",
      apiKey: "key-singapore",
      modelId: "qwen3.7-plus",
    });

    expect(beijing).toMatchObject({
      endpoint: "cn",
      service: { id: "https://dashscope.aliyuncs.com", name: "Qwen (Alibaba Cloud Model Studio)" },
    });
    expect(singapore.id).not.toBe(beijing.id);
    expect(singapore).toMatchObject({
      endpoint: "intl",
      hasApiKey: true,
      service: { id: "https://dashscope-intl.aliyuncs.com" },
    });
    expect(await core.listChatProviders()).toHaveLength(3);

    // Saving a region again finds its row and keeps its key.
    const again = await core.saveChatProvider({
      kind: "qwen",
      endpoint: "intl",
      modelId: "qwen3.8-max",
    });
    expect(again.id).toBe(singapore.id);
    expect(await core.listChatProviders()).toHaveLength(3);

    // Each region's models are asked of its own host with its own key.
    await core.allowDataFlow("chat", "https://dashscope.aliyuncs.com");
    await core.allowDataFlow("chat", "https://dashscope-intl.aliyuncs.com");
    const seen: { url: string; authorization: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        seen.push({ url, authorization: new Headers(init?.headers).get("authorization") });
        return Response.json({ data: [{ id: "qwen3.7-plus" }] });
      }),
    );
    await core.listChatModels();
    expect(seen).toEqual(
      expect.arrayContaining([
        {
          url: "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
          authorization: "Bearer key-beijing",
        },
        {
          url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
          authorization: "Bearer key-singapore",
        },
      ]),
    );
  });

  test("a region the provider doesn't have is refused, as is a region for a provider without any", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    await expect(
      core.saveChatProvider({
        kind: "qwen",
        endpoint: "mars",
        apiKey: "k",
        modelId: "qwen3.7-plus",
      }),
    ).rejects.toThrow(/no endpoint "mars"/);
    await expect(
      core.saveChatProvider({
        kind: "openai-compatible",
        baseUrl: "http://127.0.0.1:1/v1",
        endpoint: "cn",
        modelId: "local",
      }),
    ).rejects.toThrow(/no endpoints to choose/);
  });

  test("a key is needed for a region, and another region's key is not used", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    await core.saveChatProvider({ kind: "kimi", apiKey: "key-cn", modelId: "kimi-k2.6" });
    await expect(
      core.saveChatProvider({ kind: "kimi", endpoint: "intl", modelId: "kimi-k2.6" }),
    ).rejects.toThrow(/Enter an API key/);
  });

  test("each region has the model facts of its own site: Qwen in yuan in Beijing and dollars in Singapore", () => {
    const beijing = catalogModel("qwen", "qwen3.7-plus");
    expect(beijing?.price).toMatchObject({ currency: "CNY", input: 2, output: 8 });
    const singapore = catalogModel("qwen/intl", "qwen3.7-plus");
    expect(singapore?.price).toMatchObject({ currency: "USD", input: 0.276, output: 1.101 });
  });
});

describe("Small calls skip thinking", () => {
  const spec = (kind: ChatProviderKind, modelId: string, thinking?: "off", endpoint?: string) => ({
    kind,
    baseUrl: null,
    apiKey: "key",
    modelId,
    ...(endpoint && { endpoint }),
    ...(thinking && { thinking }),
  });

  const bodyOf = async (
    kind: ChatProviderKind,
    modelId: string,
    thinking?: "off",
    thinkingOff?: ChatModelSpec["thinkingOff"],
    endpoint?: string,
  ) => {
    const { provider, url } = where({
      kind,
      endpoint,
      protocol: "chat",
      chatPath: "",
      listPath: "",
      streamsUsage: false,
    });
    const requests = fakeProvider(url.host, {
      protocol: kind === "xai" || kind === "openai" ? "responses" : "chat",
      models: { data: [] },
      query: "",
      records: () => [],
      answer: "",
    });
    const { generateText } = await import("ai");
    await generateText({
      model: createAiSdkChatModel({
        ...spec(kind, modelId, thinking, endpoint),
        ...(thinkingOff && { thinkingOff }),
      }),
      prompt: "Hi",
      maxRetries: 0,
    });
    expect(provider.id).toBe(kind);
    return requests[0]?.body ?? {};
  };

  test.each([
    ["deepseek", "deepseek-flash", "thinking", { type: "disabled" }],
    ["qwen", "qwen3.8-flash", "enable_thinking", false],
    ["kimi", "kimi-k2.6", "thinking", { type: "disabled" }],
    ["glm", "glm-4.7-flash", "thinking", { type: "disabled" }],
    ["siliconflow", "Qwen/Qwen3-8B", "enable_thinking", false],
    ["openrouter", "openai/gpt-6-luna", "reasoning", { effort: "none" }],
    ["openrouter", "anthropic/claude-haiku-5.5", "reasoning", { effort: "none" }],
    ["xai", "grok-4.3", "reasoning", { effort: "none" }],
    // On the Organize evaluation, GPT-6 Luna tagged as well with reasoning off.
    ["openai", "gpt-6-luna", "reasoning", { effort: "none" }],
    ["openai", "gpt-5.4-nano", "reasoning", { effort: "none" }],
    ["mistral", "mistral-small-2603", "reasoning_effort", "none"],
  ] as const)("%s (%s) asks for no thinking", async (kind, modelId, field, value) => {
    expect((await bodyOf(kind, modelId, "off"))[field]).toEqual(value);
    afterEachStub();
    expect((await bodyOf(kind, modelId))[field]).not.toEqual(value);
  });

  test("GLM-5.3 can't turn thinking off, so it is not asked to", async () => {
    expect((await bodyOf("glm", "glm-5.3-flash", "off")).thinking).toBeUndefined();
  });

  // protects=Kimi K3 models always think, so a small call sends reasoning_effort "low" and no thinking field on both regions, while K2.6 still sends thinking disabled (#4903); fails_when=a K3 small call sends thinking: disabled or omits reasoning_effort: low.
  test.each(["cn", "intl"] as const)(
    "Kimi K3 small calls on %s send reasoning_effort low and no thinking, while K2.6 sends thinking disabled",
    async (endpoint) => {
      for (const modelId of ["kimi-k3.1-pro", "kimi-k3", "kimi-k3.1-pro-highspeed"]) {
        const body = await bodyOf("kimi", modelId, "off", undefined, endpoint);
        expect(body.reasoning_effort, `${endpoint}/${modelId}`).toBe("low");
        expect(body.thinking, `${endpoint}/${modelId}`).toBeUndefined();
        afterEachStub();
      }
      const answerBody = await bodyOf("kimi", "kimi-k3.1-pro", undefined, undefined, endpoint);
      expect(answerBody.reasoning_effort).toBeUndefined();
      expect(answerBody.thinking).toBeUndefined();
      afterEachStub();

      const k26 = await bodyOf("kimi", "kimi-k2.6", "off", undefined, endpoint);
      expect(k26.thinking).toEqual({ type: "disabled" });
      expect(k26.reasoning_effort).toBeUndefined();
    },
  );

  // protects=mandatory reasoning uses the catalog's lowest accepted effort; fails_when=Sonnet is sent none; no_claim=reasoning quality.
  test.each([
    "anthropic/claude-sonnet-5.5",
    "anthropic/claude-opus-5.5",
    "anthropic/claude-fable-5.1",
    "openai/gpt-6.1-sol",
  ])("OpenRouter mandatory reasoning for %s uses its listed effort", async (id) => {
    expect(await bodyOf("openrouter", id, "off")).toMatchObject({
      reasoning: { effort: "low" },
      provider: { data_collection: "deny", require_parameters: true },
    });
  });

  test.each([{ effort: "minimal" }, { effort: "high" }, { enabled: true }])(
    "OpenRouter uses server small-call options on the wire (%j)",
    async (reasoning) => {
      expect(
        await bodyOf("openrouter", "anthropic/claude-opus-5.5", "off", {
          openrouter: { reasoning },
        }),
      ).toMatchObject({
        reasoning,
        provider: { data_collection: "deny", require_parameters: true },
      });
    },
  );

  // protects=GPT-6.1 Sol, which refuses "none", is asked for "low" on a small call, as OpenRouter asks for it (#3354), and an Answer keeps its default; fails_when=Sol's small call is sent no setting or "none", or its Answer is sent "low"; no_claim=the latency.
  test("OpenAI's GPT-6.1 Sol thinks at low on a small call, as on OpenRouter, and at its default in an Answer", async () => {
    expect(await bodyOf("openai", "gpt-6.1-sol", "off")).toMatchObject({
      store: false,
      reasoning: { effort: "low" },
    });
    afterEachStub();
    expect((await bodyOf("openai", "gpt-6.1-sol")).reasoning?.effort).toBeUndefined();
  });

  test.each(["gpt-6-astra", "gpt-5", "gpt-5-nano", "gpt-5-2025-08-07"])(
    "OpenAI's %s refuses reasoning effort none, so it is not asked to",
    async (modelId) => {
      expect((await bodyOf("openai", modelId, "off")).reasoning).toBeUndefined();
    },
  );

  test("OpenAI keeps storing nothing with reasoning off", async () => {
    expect(await bodyOf("openai", "gpt-6-luna", "off")).toMatchObject({
      store: false,
      reasoning: { effort: "none" },
    });
  });
});

function afterEachStub() {
  vi.unstubAllGlobals();
}
