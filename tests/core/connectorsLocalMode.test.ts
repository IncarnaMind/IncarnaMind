import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { translate } from "../../src/shared/i18n";
import { testProcesses,  } from "../helpers/connectors";
import { createTempDataFolder, startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { type FakeRemote, startFakeRemote } from "../helpers/remoteMcp";

/**
 * "Keep everything on this computer" and Connectors: one on another computer
 * isn't connected to or offered to Answers, and says why; programs on this
 * computer and servers at a loopback address keep working. The server on
 * "another computer" is a fake on this one, reached under a name that is not
 * a loopback address (the test stands in for DNS).
 */

const FAR_HOST = "wiki.example.test";
const SEARCH = "wiki__search_wiki";

/** A model that uses `tool` when it is offered, then says what it got; else says it can't. */
function usingModel(tool: string, input: unknown): MockLanguageModelV4 {
  return scriptedModel((call: ModelCall) => {
    if (!call.tools.includes(tool)) return { text: "No such Tool." };
    const got = call.results.find((result) => result.tool === tool);
    if (!got) return { text: "Let me look.", calls: [{ tool, input }] };
    return { text: `Got: ${got.text}` };
  });
}

/** fetch as if `FAR_HOST` were the fake service, and the names it was asked for. */
function standInForDns(fake: FakeRemote) {
  const asked: string[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== FAR_HOST) return real(input, init);
    asked.push(url.href);
    const here = new URL(fake.url);
    url.protocol = here.protocol;
    url.hostname = here.hostname;
    url.port = here.port;
    return real(url, init);
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return {
    asked,
    url: `https://${FAR_HOST}:${new URL(fake.url).port}${new URL(fake.url).pathname}`,
  };
}

async function setUp(model: MockLanguageModelV4) {
  const core = startCore(await createTempDataFolder(), {
    createChatModel: scriptedModels(model).createChatModel,
    processes: testProcesses(),
  });
  await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
  const mind = await core.createMind({ title: "Tides" });
  const client = await connectToMind(core, mind.id);
  return { core, mind, client };
}


describe("A Connector on another computer in Local mode", { timeout: 30_000 }, () => {


  // protects=signing in to a paused Connector is refused, since the browser and the server would be reached; fails_when=a sign-in starts, or the server hears anything; no_claim=none beyond protects.
  test("signing in to it is refused", async () => {
    const fake = await startFakeRemote();
    onTestFinished(() => fake.close());
    const far = standInForDns(fake);
    const { core } = await setUp(usingModel(SEARCH, {}));
    await core.setLocalOnly(true);
    const added = await core.addConnector({ name: "Wiki", url: far.url });

    await expect(core.signInToConnector(added.id)).rejects.toThrow(/Connector paused/);

    expect(far.asked).toEqual([]);
    expect(fake.requests).toEqual([]);
  });
});


describe("Why a Connector is paused, in words", () => {
  // protects=the row says why in English and Chinese, as the issue words it; fails_when=either wording changes; no_claim=none beyond protects.
  test("the state reads as the reason", () => {
    expect(translate("en", "connectors.state.paused")).toBe(
      "Not used while everything stays on this computer",
    );
    expect(translate("zh-CN", "connectors.state.paused")).toBe(
      "所有内容都留在这台电脑上时不会使用",
    );
  });
});
