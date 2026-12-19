import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, onTestFinished, test } from "vitest";
import { type Core, type DecisionHost, type SaveChatProviderInput } from "../../src/core";
import { createMemoryKeychain, createTempDataFolder, startCore } from "../helpers/core";
import { replyingModel, scriptedModels } from "../helpers/models";

/*
 * Decision models on the hosts other than TypeSafe (#1907), through the core as Settings ›
 * Models drives it. Every host's requests go to one local fake that answers
 * each host's path in that host's own shape: TypeSafe's protocol for OpenRouter, Perplexity,
 * Liquid, Cloudflare (wrapped in its REST envelope) and Alibaba Cloud, and OpenAI's own.
 */

const KEYS = {
  openrouter: "sk-or-test",
  openai: "sk-openai-test",
  qwen: "sk-qwen-test",
  liquid: "liquid_test",
  perplexity: "pplx-test",
  cloudflare: "cf-token-test",
};
const ACCOUNT = "0123456789abcdef0123456789abcdef";

const LOCAL: SaveChatProviderInput = { kind: "ollama", modelId: "local-model" };
const PROVIDERS = {
  openrouter: { kind: "openrouter", apiKey: KEYS.openrouter, modelId: "openai/gpt-6-luna" },
  openai: { kind: "openai", apiKey: KEYS.openai, modelId: "gpt-6-luna" },
  qwen: { kind: "qwen", endpoint: "cn", apiKey: KEYS.qwen, modelId: "qwen3.7-plus" },
} satisfies Record<string, SaveChatProviderInput>;

interface HostRequest {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

type Question = { type: string; instructions: string; criteria?: Record<string, string> };

/** Every host's decision endpoint on one server, each checked and answered as its docs say. */
async function startFakeHosts() {
  const requests: HostRequest[] = [];
  /** OpenRouter's model listing, asked for: its own count, as it sends nothing of the User's. */
  const listings: (string | undefined)[] = [];
  const probability = (instructions: string) =>
    instructions.includes("connection check") ? 0.9 : 0.02;
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = JSON.parse(text || "{}") as Record<string, unknown>;
    const path = request.url ?? "";
    const send = (status: number, payload: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    // OpenRouter's public listing: a model released since this copy, and a free variant.
    if (request.method === "GET" && path === "/api/v1/models?output_modalities=decisions") {
      listings.push(request.headers.authorization);
      send(200, {
        data: [
          {
            id: "perplexity/pplx-decider-v1.2",
            name: "Perplexity: Decider V1.2",
            pricing: { prompt: "0.00000002" },
          },
          { id: "newco/decide-9", name: "NewCo: Decide 9", pricing: { prompt: "0.00000003" } },
          { id: "newco/decide-9:free", name: "NewCo: Decide 9 (free)", pricing: { prompt: "0" } },
        ],
      });
      return;
    }
    requests.push({ path, authorization: request.headers.authorization, body });
    const bearer = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
    if (!Object.values(KEYS).includes(bearer)) {
      send(401, { error: { message: "Invalid API key." } });
      return;
    }
    if (body.model === "gone-model") {
      send(400, { detail: "Unknown model: gone-model" });
      return;
    }
    if (path === "/v1/decisions" && Array.isArray(body.questions)) {
      // OpenAI: a list of named questions, answered as a list in the same order.
      send(200, {
        model: body.model,
        answers: (body.questions as (Question & { name: string })[]).map((question) =>
          question.type === "predicate"
            ? {
                type: "predicate",
                name: question.name,
                probability: probability(question.instructions),
              }
            : { type: "refusal", name: question.name },
        ),
        usage: { input_tokens: 10, output_tokens: 0 },
      });
      return;
    }
    const questions = (body.questions ?? {}) as Record<string, Question>;
    if (path === "/api/v1/systemone") {
      const lacking = Object.values(questions).some(
        (question) =>
          question.type === "noul" && (!question.criteria?.true || !question.criteria?.false),
      );
      if (lacking) {
        send(400, { error: { message: "invalid_union" } });
        return;
      }
    }
    if (path === "/compatible-mode/v1/systemone" && Object.keys(questions).length > 16) {
      send(400, { error: { message: "At most 16 questions." } });
      return;
    }
    const known =
      path === "/api/v1/systemone" ||
      path === "/v1/decisions" ||
      path === "/decisions/v1/systemone" ||
      path === "/compatible-mode/v1/systemone" ||
      path.startsWith(`/client/v4/accounts/${ACCOUNT}/ai/run/@cf/cloudflare/`);
    if (!known) {
      send(404, { detail: "Not Found" });
      return;
    }
    const answers = Object.fromEntries(
      Object.entries(questions).map(([id, question]) => [
        id,
        question.type === "choice"
          ? { type: "choice", choice: Object.keys(question.criteria ?? {})[0] }
          : { type: "noul", noul: probability(question.instructions) },
      ]),
    );
    const answer = { model: body.model, answers, usage: { input_tokens: 10, output_tokens: 0 } };
    // Cloudflare's REST API may wrap what the model answers.
    send(
      200,
      path.startsWith("/client/v4/") ? { result: answer, success: true, errors: [] } : answer,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    listings,
  };
}

async function startWithHosts() {
  const hosts = await startFakeHosts();
  const keychain = createMemoryKeychain();
  const origins = Object.fromEntries(
    (["openrouter", "perplexity", "liquid", "cloudflare", "openai", "alibaba"] as const).map(
      (host) => [host, hosts.url],
    ),
  );
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(replyingModel()).createChatModel,
    keychain,
    decisionOrigins: origins,
  });
  await core.saveChatProvider(LOCAL);
  return { core, hosts, keychain };
}

const status = async (core: Core, host: DecisionHost) =>
  (await core.listDecisionHosts()).find((each) => each.host === host);

describe("Decision model hosts (#1907)", { timeout: 30_000 }, () => {
  test("every host is listed, and a chat provider's key readies its host", async () => {
    const { core, hosts } = await startWithHosts();
    const listed = await core.listDecisionHosts();
    expect(listed.map((each) => `${each.host} ${each.key} ${each.ready}`)).toEqual([
      "openrouter provider false",
      "perplexity own false",
      "liquid own false",
      "cloudflare own false",
      "openai provider false",
      "alibaba provider false",
    ]);

    await core.saveChatProvider({ ...PROVIDERS.openrouter, keepDefault: true });
    expect(await status(core, "openrouter")).toMatchObject({
      hasKey: true,
      ready: true,
      service: { id: "https://openrouter.ai", name: "OpenRouter" },
    });
    expect(hosts.requests).toEqual([]);
  });

  test("OpenRouter's list is read only where a Question could go, without the key, and once for a while", async () => {
    const { core, hosts } = await startWithHosts();
    await core.listDecisionHosts();
    expect(hosts.listings).toEqual([]);

    await core.saveChatProvider({ ...PROVIDERS.openrouter, keepDefault: true });
    await core.listDecisionHosts();
    expect(hosts.listings).toEqual([undefined]);

    // With its chat flow withdrawn on the Privacy page, or in Local mode, it isn't asked for.
    const restricted = await startWithHosts();
    await restricted.core.saveChatProvider({ ...PROVIDERS.openrouter, keepDefault: true });
    await restricted.core.revokeConsent("chat", "https://openrouter.ai");
    expect((await status(restricted.core, "openrouter"))?.models).toHaveLength(9);
    const local = await startWithHosts();
    await local.core.saveChatProvider({ ...PROVIDERS.openrouter, keepDefault: true });
    await local.core.setLocalOnly(true);
    expect((await status(local.core, "openrouter"))?.models).toHaveLength(9);
    expect([restricted.hosts.listings, local.hosts.listings]).toEqual([[], []]);
  });

  test("a refused key is kept nowhere, and says why in words", async () => {
    const { core, keychain } = await startWithHosts();
    await expect(
      core.setDecisionKey({ host: "perplexity", apiKey: "a-wrong-key" }),
    ).rejects.toThrow("Perplexity didn’t accept this key: Invalid API key.");
    expect(keychain.secrets.has("decision:perplexity:api-key")).toBe(false);
    expect(await status(core, "perplexity")).toMatchObject({ hasKey: false, ready: false });
  });

  test("Remove forgets the host's own key, and its account", async () => {
    const { core, keychain } = await startWithHosts();
    await core.setDecisionKey({ host: "cloudflare", apiKey: KEYS.cloudflare, account: ACCOUNT });
    const changed = new Promise((resolve) => core.on("decisions.changed", resolve));

    const listed = await core.removeDecisionKey("cloudflare");

    expect(listed.find((each) => each.host === "cloudflare")).toMatchObject({
      hasKey: false,
      ready: false,
      account: { value: null },
    });
    expect(keychain.secrets.has("decision:cloudflare:api-key")).toBe(false);
    await changed;
  });
});
