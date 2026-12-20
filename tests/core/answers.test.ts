import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  createTempDataFolder,
  
  
  saveProviderUnasked,
  startCore,
} from "../helpers/core";
import { startModelListStub, startOllamaStub, unusedLocalUrl } from "../helpers/ollama";













describe("Choosing the model", () => {

  test("the model picker lists each saved provider's models, the default first", async () => {
    const core = startCore(await createTempDataFolder());
    const ollama = await startOllamaStub({
      models: ["llama3.2:latest", "nomic-embed-text:latest", "qwen3:4b"],
      capabilities: {
        "llama3.2:latest": ["completion", "tools"],
        "nomic-embed-text:latest": ["embedding"],
      },
    });
    const server = await startModelListStub(["deepseek-reasoner", "deepseek-chat"]);
    const local = await core.saveChatProvider({
      kind: "ollama",
      baseUrl: ollama.baseUrl,
      modelId: "qwen3:4b",
    });
    const compatible = await core.saveChatProvider({
      kind: "openai-compatible",
      baseUrl: server.baseUrl,
      apiKey: "sk-local",
      modelId: "deepseek-chat",
    });

    expect(await core.listChatModels()).toMatchObject([
      // Embedding models can't answer, so they aren't offered. Ollama says what llama3.2 can
      // do; nothing says what the others can.
      {
        provider: local,
        models: ["llama3.2:latest", "qwen3:4b"],
        names: {},
        other: [],
        added: [],
        unknown: ["qwen3:4b"],
        cloud: [],
      },
      {
        provider: compatible,
        models: ["deepseek-chat", "deepseek-reasoner"],
        names: {},
        other: [],
        added: [],
        unknown: ["deepseek-chat", "deepseek-reasoner"],
        cloud: [],
      },
    ]);
    expect(server.authorizations).toEqual(["Bearer sk-local"]);
  });

  test("a cloud provider isn't asked for its models before the User allows the chat flow to it", async () => {
    const core = startCore(await createTempDataFolder());
    const provider = await saveProviderUnasked(core, {
      kind: "openai",
      apiKey: "sk-test",
      modelId: "gpt-test",
    });
    const fetch = vi.spyOn(globalThis, "fetch");
    onTestFinished(() => fetch.mockRestore());

    expect(await core.listChatModels()).toMatchObject([
      {
        provider,
        models: ["gpt-test"],
        names: {},
        other: [],
        added: [],
        unknown: ["gpt-test"],
        cloud: [],
      },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  test("a provider that can't be reached offers only its default model", async () => {
    const core = startCore(await createTempDataFolder());
    const provider = await core.saveChatProvider({
      kind: "ollama",
      baseUrl: await unusedLocalUrl(),
      modelId: "qwen3:4b",
    });

    expect(await core.listChatModels()).toMatchObject([
      {
        provider,
        models: ["qwen3:4b"],
        names: {},
        other: [],
        added: [],
        unknown: ["qwen3:4b"],
        cloud: [],
      },
    ]);
  });
});



