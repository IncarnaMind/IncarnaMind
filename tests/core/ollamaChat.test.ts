/**
 * Chat with local models through Ollama's own API (see
 * src/core/providers/ollamaChat.ts and ollamaModels.ts): the context window
 * chosen per model from its KV cache and this computer's memory, the settings
 * every request carries, the models offered, and Ollama's address. Against a
 * stub of Ollama's API: nothing here needs Ollama.
 */
import { describe, expect, test } from "vitest";
import {
  defaultOllamaUrl,
  OLLAMA_DEFAULT_URL,
  ollamaHostUrl,
} from "../../src/core/providers/kinds";
import { chatOptions, shapeChatRequest } from "../../src/core/providers/ollamaChat";
import {
  CONTEXT_SIZES,
  chooseNumCtx,
  citingMode,
  DEFAULT_OLLAMA_SETTINGS,
  kvBytesPerToken,
  kvCacheBytes,
  parameterCount,
  profileOf,
  SMALL_MODEL_PARAMETERS,
  thinkFor,
} from "../../src/core/providers/ollamaModels";
import {  BGE_M3, GIB, MISTRAL, QWEN35, setUpLocalModel } from "../helpers/localModels";
import { startOllamaServer } from "../helpers/ollama";

describe("The context window, num_ctx", () => {
  /** Qwen3-4B's model_info, as `/api/show` gives it. */
  const QWEN3_INFO = {
    "general.architecture": "qwen3",
    "qwen3.block_count": 36,
    "qwen3.attention.head_count": 32,
    "qwen3.attention.head_count_kv": 8,
    "qwen3.attention.key_length": 128,
    "qwen3.attention.value_length": 128,
    "qwen3.context_length": 262_144,
  };

  test("the KV cache is estimated from the layers, KV heads and head size /api/show gives", () => {
    // 36 layers × 8 KV heads × (128 + 128) values × 2 bytes.
    expect(kvBytesPerToken(QWEN3_INFO)).toBe(147_456);
    // At the model's own 262,144 tokens, about 38.7 GB: more than a 32 GB computer has.
    expect(kvCacheBytes(kvBytesPerToken(QWEN3_INFO), 262_144) / 1e9).toBeCloseTo(38.65, 1);
    // At 16,384, 2.4 GB.
    expect(kvCacheBytes(kvBytesPerToken(QWEN3_INFO), 16_384) / 1e9).toBeCloseTo(2.42, 1);
  });

  test("only layers with full attention keep a KV cache; the head size falls back to the embedding's share", () => {
    // Llama 3.2 3B: 28 layers × 8 KV heads × (128 + 128) values × 2 bytes.
    expect(
      kvBytesPerToken({
        "general.architecture": "llama",
        "llama.block_count": 28,
        "llama.attention.head_count_kv": 8,
        "llama.attention.key_length": 128,
        "llama.attention.value_length": 128,
      }),
    ).toBe(114_688);
    // Mistral 7B gives no head size: 4096 / 32 heads = 128.
    expect(kvBytesPerToken(MISTRAL.modelInfo ?? {})).toBe(32 * 8 * 256 * 2);
    expect(
      kvBytesPerToken({
        "general.architecture": "qwen35",
        "qwen35.block_count": 32,
        "qwen35.attention.head_count_kv": 4,
        "qwen35.attention.key_length": 256,
        "qwen35.attention.value_length": 256,
        "qwen35.full_attention_interval": 4,
      }),
    ).toBe(8 * 4 * 512 * 2);
  });

  test("the KV cache stays within a tenth of the memory and half of what is free, the model within half", () => {
    const qwen35 = { weightsBytes: 3_973_305_013, kvBytesPerToken: kvBytesPerToken({}) };
    const window = (totalGb: number, freeGb = totalGb) =>
      chooseNumCtx({
        ...qwen35,
        contextLength: 262_144,
        memoryBytes: totalGb * GIB,
        freeBytes: freeGb * GIB,
      });
    expect(window(64)).toBe(32_768);
    expect(window(32)).toBe(16_384);
    expect(window(16)).toBe(8_192);
    expect(window(8)).toBe(8_192);
    // Little free memory, e.g. other apps or another model loaded: the smallest window.
    expect(window(32, 2)).toBe(8_192);
    // A model trained for less keeps its own.
    expect(chooseNumCtx({ ...qwen35, contextLength: 4_096, memoryBytes: 32 * GIB })).toBe(4_096);
  });

  test("never inherits a huge context: a 256K model on a 256 GB computer gets 32,768", () => {
    const tag = { name: "qwen3:4b", size: 2_497_293_931, digest: "d" };
    const show = { capabilities: ["completion", "tools", "thinking"], model_info: QWEN3_INFO };
    expect(profileOf(tag, show, { totalBytes: 256 * GIB }).settings.numCtx).toBe(
      Math.max(...CONTEXT_SIZES),
    );
    // On a 32 GB Mac with 7 GB free: 16,384.
    expect(profileOf(tag, show, { totalBytes: 32 * GIB, freeBytes: 7 * GIB }).settings.numCtx).toBe(
      16_384,
    );
    expect(DEFAULT_OLLAMA_SETTINGS.numCtx).toBe(8_192);
  });

  test("a cloud model's window is its own length whatever the free memory; a local model's still follows it", () => {
    const show = {
      capabilities: ["completion", "tools"],
      model_info: { "general.architecture": "gptoss", "gptoss.context_length": 131_072 },
    };
    const busy = { totalBytes: 8 * GIB, freeBytes: 1 * GIB };
    const byHost = { name: "glm:latest", size: 400, remote_host: "https://ollama.com:443" };
    const byName = { name: "gpt-oss:20b-cloud", size: 400 };
    expect(profileOf(byHost, show, busy).settings.numCtx).toBe(131_072);
    expect(profileOf(byName, show, busy).settings.numCtx).toBe(131_072);
    expect(profileOf(byName, show, { totalBytes: 256 * GIB }).settings.numCtx).toBe(131_072);
    expect(profileOf({ name: "gpt-oss:20b", size: 400 }, show, busy).settings.numCtx).toBe(8_192);
    expect(profileOf(byName, { capabilities: ["completion"] }, busy).settings.numCtx).toBe(
      Math.max(...CONTEXT_SIZES),
    );
  });
});

describe("What a local model can do, from its capabilities", () => {
  test("it cites with Tools when it can call them, else with structured output", () => {
    expect(citingMode(["completion", "tools", "thinking"])).toBe("tools");
    expect(citingMode(["completion"])).toBe("structured-output");
    expect(citingMode(["embedding"])).toBe("none");
    expect(citingMode(null)).toBeNull();
  });

  test("a small model cites with structured output even when it can call Tools; 7 billion parameters and up, or an unknown size, keeps the Tool loop", () => {
    const tools = ["completion", "vision", "thinking", "tools"];
    expect(citingMode(tools, 4_538_986_496)).toBe("structured-output");
    expect(citingMode(tools, SMALL_MODEL_PARAMETERS - 1)).toBe("structured-output");
    expect(citingMode(tools, SMALL_MODEL_PARAMETERS)).toBe("tools");
    expect(citingMode(tools, 9_653_104_368)).toBe("tools");
    expect(citingMode(tools, null)).toBe("tools");
    expect(citingMode(["completion"], 70_000_000_000)).toBe("structured-output");
    expect(citingMode(["embedding"], 566_700_000)).toBe("none");
  });

  test("the size is /api/show's parameter count, else its parameter size", () => {
    // qwen3.5:4b, an MLX build: /api/tags gives no parameter size, /api/show both.
    const tag = { name: "qwen3.5:4b", size: 3_973_305_013, details: { parameter_size: "" } };
    const show = {
      capabilities: ["completion", "vision", "thinking", "tools"],
      details: { parameter_size: "4.5B" },
      model_info: { "general.architecture": "qwen3_5", "general.parameter_count": 4_538_986_496 },
    };
    const profile = profileOf(tag, show, { totalBytes: 32 * GIB });
    expect(profile).toMatchObject({ parameters: 4_538_986_496, support: "structured-output" });
    expect(parameterCount({}, { parameter_size: "3.2B" })).toBe(3.2e9);
    expect(parameterCount({}, { parameter_size: "751.63M" })).toBeCloseTo(751_630_000);
    expect(parameterCount({}, { parameter_size: "" })).toBeNull();
    expect(parameterCount({}, {})).toBeNull();
    // Only /api/tags says (an older server): its details count.
    expect(
      profileOf(
        { name: "llama3.2:latest", details: { parameter_size: "3.2B" } },
        { capabilities: ["completion", "tools"] },
        { totalBytes: 32 * GIB },
      ),
    ).toMatchObject({ parameters: 3.2e9, support: "structured-output" });
    // Neither says: the Tool loop, as before.
    expect(
      profileOf(
        { name: "a-model" },
        { capabilities: ["completion", "tools"] },
        { totalBytes: GIB },
      ),
    ).toMatchObject({ parameters: null, support: "tools" });
  });

  test("thinking stays off, unless the model can only think", () => {
    expect(thinkFor({ thinking: { values: [false, true], default: true } })).toBe(false);
    expect(thinkFor({ thinking: { values: [true], default: true } })).toBe(true);
    expect(thinkFor({})).toBe(false);
    const thinkingOnly = profileOf(
      { name: "qwen3:4b", size: 2_497_293_931 },
      {
        capabilities: ["completion", "tools", "thinking"],
        thinking: { values: [true], default: true },
      },
      { totalBytes: 32 * GIB },
    );
    expect(thinkingOnly.settings.think).toBe(true);
    // Its reasoning counts against the output cap: it gets half the window for it.
    expect(thinkingOnly.settings.outputTokens).toBe(thinkingOnly.settings.numCtx / 2);
  });
});

describe("Every chat request to Ollama", () => {

  test("a request that may call no Tool goes without them; the output limit never passes the model's cap", () => {
    const settings = { ...DEFAULT_OLLAMA_SETTINGS };
    const shaped = shapeChatRequest(
      { model: "m", tools: [{ type: "function" }], tool_choice: "none", temperature: 0.2 },
      settings,
    );
    expect(shaped).toMatchObject({ keep_alive: "30m", truncate: false });
    expect(shaped).not.toHaveProperty("tools");
    expect(shaped).not.toHaveProperty("tool_choice");
    expect(chatOptions(settings, { maxOutputTokens: 64, temperature: 0.2 })).toEqual({
      num_ctx: 8_192,
      num_predict: 64,
      temperature: 0.2,
    });
    expect(chatOptions(settings, { maxOutputTokens: 100_000 }).num_predict).toBe(
      settings.outputTokens,
    );
  });
});

describe("Ollama's models and address", () => {
  test("the picker leaves out models that can't chat, such as embedding models", async () => {
    const ollama = await startOllamaServer({
      models: [QWEN35, MISTRAL, BGE_M3],
      reply: () => ({ content: "" }),
    });
    const { core } = await setUpLocalModel(ollama, QWEN35.name);

    const [group] = await core.listChatModels();

    expect(group?.models).toEqual([QWEN35.name, "mistral:latest"]);
  });


  test("OLLAMA_HOST is read as Ollama reads it", () => {
    expect(ollamaHostUrl(undefined)).toBeNull();
    expect(ollamaHostUrl("")).toBeNull();
    expect(ollamaHostUrl("0.0.0.0")).toBe("http://127.0.0.1:11434");
    expect(ollamaHostUrl("0.0.0.0:11500")).toBe("http://127.0.0.1:11500");
    expect(ollamaHostUrl("gpu-box.local")).toBe("http://gpu-box.local:11434");
    // With a scheme and no port, the scheme's own port (which a URL leaves out).
    expect(ollamaHostUrl("http://gpu-box.local")).toBe("http://gpu-box.local");
    expect(ollamaHostUrl("https://ollama.example.com/base/")).toBe(
      "https://ollama.example.com/base",
    );
    expect(ollamaHostUrl("[::1]:11435")).toBe("http://[::1]:11435");
    expect(ollamaHostUrl("ftp://nope")).toBeNull();
    expect(defaultOllamaUrl({ OLLAMA_HOST: "127.0.0.1:11500" })).toBe("http://127.0.0.1:11500");
    expect(defaultOllamaUrl({})).toBe(OLLAMA_DEFAULT_URL);
  });
});
