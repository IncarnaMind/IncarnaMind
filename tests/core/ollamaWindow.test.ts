/**
 * Answers from a local model kept within its context window by IncarnaMind's
 * own rules (see src/core/answers/window.ts), never cut by Ollama: against a
 * stub of Ollama's API that counts each request's tokens, refuses one over
 * `num_ctx` when it says `truncate: false`, and would otherwise cut it.
 */
import { APICallError } from "ai";
import { describe, expect, test } from "vitest";
import { classifyProviderError, contextOverflow } from "../../src/core/providers/providerErrors";


describe("Fitting an Answer into a local model's window", () => {




  test("Ollama's refusal of a request that is too long reads as too long, with its counts", () => {
    const refusal = new APICallError({
      message:
        "request (6029 tokens) exceeds the available context size (4096 tokens), try increasing it",
      url: "http://127.0.0.1:11434/api/chat",
      requestBodyValues: {},
      statusCode: 400,
      isRetryable: false,
    });
    expect(classifyProviderError(refusal).kind).toBe("too-long");
    expect(contextOverflow(refusal)).toEqual({ promptTokens: 6029, windowTokens: 4096 });
    expect(contextOverflow(new Error("exceeds the available context size"))).toBeNull();
  });
});
