import { expect, test } from "vitest";
import type { EmbeddingProvider } from "../../src/core/api";
import { sameEmbeddingInput } from "../../src/renderer/src/components/providers/shared";

const ollama: EmbeddingProvider = {
  kind: "ollama",
  baseUrl: "http://127.0.0.1:11434",
  modelId: "bge-m3",
  hasApiKey: false,
  dimensions: 1024,
  service: null,
};

test("Ollama chosen without an address is the same model as Ollama at its default address", () => {
  expect(sameEmbeddingInput({ kind: "ollama", modelId: "bge-m3" }, ollama)).toBe(true);
  expect(sameEmbeddingInput({ kind: "ollama", modelId: "nomic-embed-text" }, ollama)).toBe(false);
  expect(
    sameEmbeddingInput(
      { kind: "ollama", modelId: "bge-m3" },
      { ...ollama, baseUrl: "http://192.168.1.4:11434" },
    ),
  ).toBe(false);
});
