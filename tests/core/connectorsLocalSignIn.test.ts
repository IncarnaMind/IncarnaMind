import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import type { Connector, RemoteConnector } from "../../src/core";
import { translate } from "../../src/shared/i18n";
import { waitForState } from "../helpers/connectors";
import {
  createMemoryKeychain,
  createTempDataFolder,
  manualClock,
  startCore,
  type TestAdapters,
} from "../helpers/core";
import { type ModelCall, scriptedModel, scriptedModels } from "../helpers/models";
import { createFakeBrowser, type FakeRemote, startFakeRemote } from "../helpers/remoteMcp";

/**
 * "Keep everything on this computer" and a Connector whose MCP server is on
 * this computer but whose sign-in is with a server elsewhere (the MCP server
 * names it): its sign-in isn't renewed or started while Local mode is on, it
 * waits for a sign-in saying why, and it goes on without signing in again once
 * Local mode is off. The server "elsewhere" is a fake on this one, reached
 * under a name that is not a loopback address (the test stands in for DNS).
 */

const FAR_HOST = "auth.example.test";
const SEARCH = "wiki__search_wiki";

/** A model that searches the wiki when it can, then says what it got; else says it can't. */
function wikiModel(): MockLanguageModelV4 {
  return scriptedModel((call: ModelCall) => {
    if (!call.tools.includes(SEARCH)) return { text: "No such Tool." };
    const got = call.results.find((result) => result.tool === SEARCH);
    if (!got) return { text: "Let me look.", calls: [{ tool: SEARCH, input: { query: "tides" } }] };
    return { text: `Got: ${got.text}` };
  });
}

/** The fake's authorization server at `FAR_HOST`, which this test forwards to it, and the names it was asked for. */
function authorizationServerElsewhere(fake: FakeRemote) {
  const far = `https://${FAR_HOST}:${new URL(fake.issuer).port}`;
  fake.authorizationServer = far;
  const asked: string[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: Request | URL | string, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== FAR_HOST) return real(input, init);
    asked.push(url.href);
    const here = new URL(fake.issuer);
    url.protocol = here.protocol;
    url.hostname = here.hostname;
    url.port = here.port;
    return real(url, init);
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return { far, asked };
}

const heardByAuthorizationServer = (fake: FakeRemote) =>
  fake.requests.filter((request) => request.path.startsWith("auth:"));

const remote = (connector: Connector | undefined): RemoteConnector => {
  if (connector?.transport !== "http") throw new Error("Not a remote Connector.");
  return connector;
};

/** A core with the fake as its browser and a model, a Connector "Wiki" signed in to it with Local mode off, and a clock to move. */
async function signedInWiki(fake: FakeRemote) {
  const clock = manualClock();
  const keychain = createMemoryKeychain();
  const dataDir = await createTempDataFolder();
  const overrides: TestAdapters = {
    keychain,
    now: clock.now,
    paths: { dataDir },
    browser: createFakeBrowser(fake),
    createChatModel: scriptedModels(wikiModel()).createChatModel,
  };
  const start = async () => {
    const core = startCore(dataDir, overrides);
    await core.saveChatProvider({ kind: "ollama", modelId: "local-model" });
    return core;
  };
  const core = await start();
  const added = await core.addConnector({ name: "Wiki", url: fake.url });
  await waitForState(core, added.id, "needs-sign-in");
  expect(await core.signInToConnector(added.id)).toMatchObject({
    ok: true,
    connector: { state: "ready" },
  });
  return { core, id: added.id, clock, start };
}

describe("A Connector on this computer with its sign-in on another, in Local mode", {
  timeout: 40_000,
}, () => {
  // protects=signing in to a held-back Connector is refused with the reason, and nothing is sent or opened; fails_when=a browser opens, or the far server hears anything; no_claim=none beyond protects.
  test("signing in to it starts nothing", async () => {
    const fake = await startFakeRemote();
    onTestFinished(() => fake.close());
    const { asked } = authorizationServerElsewhere(fake);
    const setup = await signedInWiki(fake);
    await setup.core.setLocalOnly(true);
    setup.core.close();
    setup.clock.advance(2 * 3600_000);
    const core = await setup.start();
    await core.restartConnector(setup.id);
    await waitForState(core, setup.id, "needs-sign-in");
    const heard = heardByAuthorizationServer(fake).length;
    const opened = fake.authorizeRequests.length;
    asked.length = 0;

    const result = await core.signInToConnector(setup.id);

    expect(result).toMatchObject({ ok: false, error: { kind: "held-back" } });
    expect(remote((await core.listConnectors())[0]).signIn.error).toBeNull();
    expect(asked).toEqual([]);
    expect(heardByAuthorizationServer(fake)).toHaveLength(heard);
    expect(fake.authorizeRequests).toHaveLength(opened);
  });

  // protects=the Privacy page doesn't list the far authorization server as traffic while it isn't used, and lists it again when it is; fails_when=it is listed in Local mode, or missing outside it; no_claim=none beyond protects.
  test("the Privacy page lists the authorization server only while it is used", async () => {
    const fake = await startFakeRemote();
    onTestFinished(() => fake.close());
    const { far } = authorizationServerElsewhere(fake);
    const { core } = await signedInWiki(fake);
    const traffic = async () =>
      (await core.listNetworkTraffic())
        .filter((each) => each.id === "remote-connectors")
        .map((each) => each.service.id);

    expect(await traffic()).toEqual([fake.mcpOrigin, far]);
    await core.setLocalOnly(true);
    expect(await traffic()).toEqual([fake.mcpOrigin]);
    await core.setLocalOnly(false);
    expect(await traffic()).toEqual([fake.mcpOrigin, far]);
  });
});

describe("Why a sign-in is held back, in words", () => {
  // protects=the Connector's page says why in English and Chinese; fails_when=either wording goes; no_claim=none beyond protects.
  test("the notice names the setting and what happens when it is off", () => {
    expect(translate("en", "remoteConnectors.signIn.heldBack.details")).toContain(
      "“Keep everything on this computer” is on",
    );
    expect(translate("zh-CN", "remoteConnectors.signIn.heldBack.details")).toContain(
      "已开启“所有内容都留在这台电脑上”",
    );
  });
});
