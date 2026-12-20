import { describe, expect, test } from "vitest";
import type { Consent } from "../../src/core/consent";
import { ConsentRevokedError, LocalModeError } from "../../src/core/errors";
import {
  inheritPreload,
  lazyLanguageModel,
  lazyRerankingModel,
} from "../../src/core/providers/lazyModel";
import { createSendGate } from "../../src/core/sendGate";
import { replyingModel,  } from "../helpers/models";

const OPENAI = "https://api.openai.com";







describe("A key test's model at the gate", () => {
  const prompt = [{ role: "user" as const, content: [{ type: "text" as const, text: "Hi" }] }];
  const consent = { onThisComputer: () => false } as unknown as Consent;
  const service = { id: OPENAI, name: "OpenAI" };

  test("is stopped in Local mode, streamed or not, before the model sees a request, and by nothing else", async () => {
    let localOnly = true;
    const gate = createSendGate(consent, () => localOnly);
    const model = replyingModel();
    const tested = gate.testModel(model, service);

    await expect(tested.doGenerate({ prompt })).rejects.toThrow(LocalModeError);
    await expect(tested.doStream({ prompt })).rejects.toThrow(LocalModeError);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(model.doStreamCalls).toHaveLength(0);

    localOnly = false;
    await tested.doGenerate({ prompt });
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  test("a model on this computer is not wrapped", () => {
    const gate = createSendGate(consent, () => true);
    const model = replyingModel();

    expect(gate.testModel(model, null)).toBe(model);
  });

  // protects=revoking consent while a lazy provider's first import is pending blocks the request before delegation to the inner model; fails_when=sendGate only checks before the lazy import awaits
  test("re-checks consent after a lazy provider finishes its first load", async () => {
    let allowed = true;
    const revocable = {
      onThisComputer: () => false,
      allows: () => allowed,
      isBackground: () => false,
      dataFlow: (id: string, target: { id: string; name: string }) => ({
        id,
        service: target,
        sends: [],
      }),
    } as unknown as Consent;
    const gate = createSendGate(revocable, () => false);

    let releaseRerank: (() => void) | undefined;
    const rerankCalls: string[] = [];
    const lazyRerank = lazyRerankingModel("cohere.reranking", "rerank-v3.5", async () => {
      await new Promise<void>((resolve) => {
        releaseRerank = resolve;
      });
      return {
        specificationVersion: "v4",
        provider: "cohere.reranking",
        modelId: "rerank-v3.5",
        doRerank: async ({ query }) => {
          rerankCalls.push(query);
          return { ranking: [] };
        },
      };
    });
    const gatedRerank = gate.rerankingModel(lazyRerank, "rerank", service);
    const pendingRerank = gatedRerank.doRerank({
      documents: { type: "text", values: ["a", "b"] },
      query: "q",
    });
    allowed = false;
    releaseRerank?.();
    await expect(pendingRerank).rejects.toThrow(ConsentRevokedError);
    expect(rerankCalls).toEqual([]);

    allowed = true;
    let releaseChat: (() => void) | undefined;
    let markChatStarted: (() => void) | undefined;
    const chatLoadStarted = new Promise<void>((resolve) => {
      markChatStarted = resolve;
    });
    const innerChat = replyingModel();
    const lazyChat = lazyLanguageModel("openai.responses", "gpt-5.4-mini", async () => {
      markChatStarted?.();
      await new Promise<void>((resolve) => {
        releaseChat = resolve;
      });
      return innerChat;
    });
    const outerChat = inheritPreload({ ...lazyChat }, lazyChat);
    const gatedChat = gate.model(outerChat, "chat", service);
    const pendingChat = gatedChat.doGenerate({ prompt });
    await chatLoadStarted;
    allowed = false;
    releaseChat?.();
    await expect(pendingChat).rejects.toThrow(ConsentRevokedError);
    expect(innerChat.doGenerateCalls).toHaveLength(0);
  });
});
