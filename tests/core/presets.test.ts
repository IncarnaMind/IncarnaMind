/**
 * Presets: hosted services that speak OpenAI's API, each one catalog row on
 * the shared "openai-compatible" kind. Every hosted preset in the catalog goes
 * through the same path; a row of the test's own is added only to show that a
 * row is all a preset needs. The ones on this computer are in localPresets.test.ts.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError } from "../../src/core";
import type { CatalogProvider } from "../../src/core/providers/catalog";
import { createAiSdkChatModel } from "../../src/core/providers/models";
import { ANSWER_PROBLEMS } from "../../src/renderer/src/problems";
import { translate } from "../../src/shared/i18n";
import { setUpWithDocuments } from "../helpers/citations";
import { fakeProvider, type RecordedRequest } from "../helpers/fakeProvider";
import { note, writeMind } from "../helpers/minds";
import { replyingModel } from "../helpers/models";

vi.mock("../../src/core/providers/catalog/presets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/core/providers/catalog/presets")>();
  const tideCloud: CatalogProvider = {
    id: "tide-cloud",
    name: { en: "Tide Cloud", zh: "潮汐云" },
    support: "best-effort",
    group: "international",
    adapter: "openai-compatible",
    endpoints: [
      { id: "global", label: { en: "Global", zh: "全球" }, baseUrl: "https://api.tide.test/v1" },
    ],
    apiKey: "required",
    keyUrl: "https://tide.test/keys",
    roles: { answers: "tide-1" },
    dataUse: { training: "unknown", summary: { en: "Tide Cloud.", zh: "潮汐云。" } },
    checked: "2026-10-14",
  };
  return { PRESETS: [...actual.PRESETS, tideCloud] };
});

afterEach(() => vi.unstubAllGlobals());

const posts = (requests: RecordedRequest[]) => requests.filter((each) => each.method === "POST");

describe("Presets on the shared OpenAI-compatible path", () => {
  test("two presets are two providers with their own keys and their own consent", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    const chatConsent = async (origin: string) =>
      (await core.listDataFlows()).find(
        (each) => each.flow.id === "chat" && each.flow.service.id === origin,
      )?.consent ?? "not-asked";
    const groq = await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "groq",
      apiKey: "key-groq",
      modelId: "openai/gpt-oss-120b",
    });
    expect(await chatConsent("https://api.groq.com")).toBe("accepted");
    expect(await chatConsent("https://api.tide.test")).toBe("not-asked");

    const tide = await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "tide-cloud",
      apiKey: "key-tide",
      modelId: "tide-1",
    });
    expect(tide.id).not.toBe(groq.id);
    expect(tide.service).toEqual({ id: "https://api.tide.test", name: "Tide Cloud" });
    await core.revokeConsent("chat", "https://api.groq.com");
    expect(await chatConsent("https://api.tide.test")).toBe("accepted");
    expect(await core.getChatReadiness()).toMatchObject({
      ready: true,
      consent: "accepted",
      provider: { id: tide.id },
    });

    const again = await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "groq",
      modelId: "openai/gpt-oss-20b",
    });
    expect(again).toMatchObject({ id: groq.id, hasApiKey: true });
    const saved = await core.listChatProviders();
    expect(saved.filter((each) => each.catalogId === "groq")).toHaveLength(1);
    expect(saved.filter((each) => each.catalogId === "tide-cloud")).toHaveLength(1);
  });

  test("testing a preset's connection without a key uses the key saved for that preset, and no other", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "groq",
      apiKey: "key-groq",
      modelId: "openai/gpt-oss-120b",
    });
    await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "tide-cloud",
      apiKey: "key-tide",
      modelId: "tide-1",
    });
    const requests = fakeProvider("api.groq.com", {
      protocol: "chat",
      models: { data: [] },
      query: "",
      records: () => [],
      answer: "OK",
    });
    const result = await core.testChatConnection({
      kind: "openai-compatible",
      catalogId: "groq",
      modelId: "openai/gpt-oss-120b",
    });
    expect(result.ok).toBe(true);
    expect(posts(requests).length).toBeGreaterThan(0);
    for (const request of posts(requests)) {
      expect(request.url).toBe("https://api.groq.com/openai/v1/chat/completions");
      expect(request.headers.authorization).toBe("Bearer key-groq");
    }
  });

  test("each value of an address field is a provider of its own, with its own origin and consent; a missing or wrong value is refused", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    const chatConsent = async (origin: string) =>
      (await core.listDataFlows()).find(
        (each) => each.flow.id === "chat" && each.flow.service.id === origin,
      )?.consent ?? "not-asked";
    const bedrock = (region?: string) =>
      core.saveChatProvider({
        kind: "openai-compatible",
        catalogId: "bedrock",
        ...(region !== undefined && { endpointValue: region }),
        apiKey: "key-bedrock",
        modelId: "openai.gpt-oss-120b",
      });
    const ireland = await bedrock("eu-west-1");
    expect(ireland).toMatchObject({
      baseUrl: "https://bedrock-mantle.eu-west-1.api.aws/v1",
      service: { id: "https://bedrock-mantle.eu-west-1.api.aws", name: "Amazon Bedrock" },
    });
    expect(await chatConsent("https://bedrock-mantle.us-east-1.api.aws")).toBe("not-asked");
    const virginia = await bedrock("us-east-1");
    expect(virginia.id).not.toBe(ireland.id);
    expect(await chatConsent("https://bedrock-mantle.eu-west-1.api.aws")).toBe("accepted");
    expect(await chatConsent("https://bedrock-mantle.us-east-1.api.aws")).toBe("accepted");
    expect((await bedrock("eu-west-1")).id).toBe(ireland.id);

    await expect(bedrock()).rejects.toThrow(InvalidInputError);
    await expect(bedrock("evil.example.com/x")).rejects.toThrow(InvalidInputError);
    await expect(
      core.saveChatProvider({
        kind: "openai-compatible",
        catalogId: "cloudflare",
        endpointValue: "not-an-account",
        apiKey: "key",
        modelId: "@cf/openai/gpt-oss-120b",
      }),
    ).rejects.toThrow(InvalidInputError);
  });

  test("a server the User gives is still its own provider, beside a preset", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    const groq = await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "groq",
      apiKey: "key-groq",
      modelId: "openai/gpt-oss-120b",
    });
    const server = await core.saveChatProvider({
      kind: "openai-compatible",
      baseUrl: "https://llm.example.com/v1",
      modelId: "local-model",
    });
    expect(server.id).not.toBe(groq.id);
    expect(server).toMatchObject({
      catalogId: "openai-compatible",
      baseUrl: "https://llm.example.com/v1",
      service: { id: "https://llm.example.com", name: "llm.example.com" },
    });
  });

  test("a preset takes no server address, only the shared kind takes one, and an unknown one is refused", async () => {
    const { core } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    const groq = { catalogId: "groq", apiKey: "key", modelId: "openai/gpt-oss-120b" };
    await expect(
      core.saveChatProvider({
        kind: "openai-compatible",
        ...groq,
        baseUrl: "https://elsewhere.example.com/v1",
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(core.saveChatProvider({ kind: "openai", ...groq })).rejects.toThrow(
      InvalidInputError,
    );
    await expect(
      core.saveChatProvider({ kind: "openai-compatible", ...groq, catalogId: "nowhere" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      core.saveChatProvider({ kind: "openai-compatible", catalogId: "groq", modelId: "x" }),
    ).rejects.toThrow();
  });

  // protects=a User whose Settings or Note still use a withdrawn model sees the app's existing model-not-found message, not an unknown error (#4903); fails_when=removing the model from the catalog makes a saved Settings or Note request fail as unknown or crash.
  test("a User whose Settings or Note already use a withdrawn model sees the app's existing message for it, not an unknown error", async () => {
    const withdrawn = "deepseek-ai/DeepSeek-V4-Flash-0731";
    const { core, mind, client } = await setUpWithDocuments(replyingModel(), [], {
      createChatModel: createAiSdkChatModel,
    });
    const paragraph = note("The harbour opens at dawn.");
    writeMind(client, [paragraph]);
    const blockId = String(paragraph.attrs?.id ?? "");
    const together = await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "together",
      apiKey: "key-together",
      modelId: withdrawn,
    });
    const original = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://api.together.ai/v1/chat/completions") {
          return Response.json(
            {
              error: {
                message: `Unable to access model ${withdrawn}.`,
                type: "invalid_request_error",
                code: "model_not_found",
              },
            },
            { status: 404 },
          );
        }
        return original(input, init);
      }),
    );

    const tested = await core.testChatConnection({
      kind: "openai-compatible",
      catalogId: "together",
      modelId: withdrawn,
    });
    expect(tested).toMatchObject({ ok: false, error: { kind: "model", status: 404 } });
    expect(translate("en", "providers.test.model")).toContain("doesn’t know this model");
    expect(translate("zh-CN", "providers.test.model")).toContain("找不到这个模型");

    const fromSettings = await core.editWithAi({
      requestId: "req-settings",
      mindId: mind.id,
      from: { blockId, offset: 0 },
      to: { blockId, offset: 26 },
      text: "The harbour opens at dawn.",
      action: "improve",
    });
    expect(fromSettings).toMatchObject({ kind: "failed", error: { kind: "model", status: 404 } });

    // Even after Settings moves to the new default, a Note keeping the withdrawn model gets the same message.
    await core.saveChatProvider({
      kind: "openai-compatible",
      catalogId: "together",
      modelId: "zai-org/GLM-5.3-Flash",
    });
    const fromNote = await core.editWithAi({
      requestId: "req-note",
      mindId: mind.id,
      from: { blockId, offset: 0 },
      to: { blockId, offset: 26 },
      text: "The harbour opens at dawn.",
      action: "improve",
      model: { providerId: together.id, modelId: withdrawn },
    });
    expect(fromNote).toMatchObject({ kind: "failed", error: { kind: "model", status: 404 } });
    const kind = fromNote.kind === "failed" ? fromNote.error.kind : "unknown";
    expect(ANSWER_PROBLEMS[kind].line).toBe("answer.error.model");
    expect(
      translate("en", ANSWER_PROBLEMS[kind].line, { service: "Together AI", model: withdrawn }),
    ).toBe(`Together AI doesn’t know ${withdrawn}`);
    expect(
      translate("zh-CN", ANSWER_PROBLEMS[kind].line, { service: "Together AI", model: withdrawn }),
    ).toBe(`Together AI 找不到 ${withdrawn}`);
  });
});
