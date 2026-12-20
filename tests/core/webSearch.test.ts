/**
 * Web search in an Answer (#128): the model's provider searches, the pages
 * the Answer reads are saved as Web page Documents and cited like any other,
 * a page the search didn't return is refused, and nothing is searched
 * unless the User turned it on, allowed the provider, and asked for the web.
 * A local server stands in for the web (../helpers/web).
 */
import { readFileSync } from "node:fs";
import type { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test } from "vitest";
import type {
  
  
  
  
  CoreAdapters,
  
} from "../../src/core";
import { createTempDataFolder,  startCore } from "../helpers/core";
import { connectToMind } from "../helpers/mindClient";
import {
  judgesNothing,
  
  
  scriptedModel,
} from "../helpers/models";
import { connectorTo, startWeb, webSearchingModel } from "../helpers/web";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/web/${name}`, import.meta.url), "utf8");


const TEA = "http://encyclopedia.example/tea";
const MEMBERS = "http://news.example/members";
const FOUND = [
  { url: TEA, title: "Tea - The Open Encyclopedia" },
  { url: MEMBERS, title: "Tea's history, for members" },
];



/** Called each time the test web serves the tea page. */
let servingTea = () => {};


/** A core with `model` on Anthropic, Questions allowed to go there, web search on and allowed. */
async function setUp(
  model: MockLanguageModelV4,
  {
    webSearch = true,
    allowSearch = true,
    gate,
  }: {
    webSearch?: boolean;
    allowSearch?: boolean;
    /** Holds every connection web search makes until `open`, and says when the first is asked for. */
    gate?: { open: Promise<void>; reached(): void };
  } = {},
  overrides: Partial<CoreAdapters> = {},
) {
  const web = await startWeb({
    "/tea": () => {
      servingTea();
      return { status: 200, body: fixture("article.html") };
    },
    "/members": () => ({ status: 200, body: fixture("login.html") }),
  });
  const dataDir = await createTempDataFolder();
  const connect = connectorTo(web.port);
  const adapters = gate
    ? {
        web: {
          ...web.adapters.web,
          connector: (lookup: Parameters<typeof connect>[0]) => {
            const inner = connect(lookup);
            return (...args: Parameters<typeof inner>) => {
              gate.reached();
              void gate.open.then(() => inner(...args));
            };
          },
        },
      }
    : web.adapters;
  const core = startCore(dataDir, { createChatModel: () => model, ...adapters, ...overrides });
  const provider = await core.saveChatProvider({
    kind: "anthropic",
    apiKey: "sk-ant-test",
    modelId: "claude-haiku-5-5",
  });
  if (!provider.service) throw new Error("Anthropic has a service.");
  await core.allowDataFlow("chat", provider.service.id);
  const asked: string[] = [];
  core.on("consent.requested", (request) => {
    asked.push(`${request.flow.id} ${request.flow.service.name}`);
    void core.respondToConsent(request.requestId, allowSearch);
  });
  await core.updateSettings({ user: { webSearch } });
  const folder = await core.createLibraryGroup({ name: "Tea", description: "" });
  const mind = await core.createMind({ title: "Tea in Europe", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  return { core, dataDir, web, provider, asked, folder, mind, client };
}



describe("Web search in an Answer", { timeout: 30_000 }, () => {
















  test("a User's save into a Folder deleted while it is saved files nowhere and says so", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let fetching = () => {};
    const userFetching = new Promise<void>((resolve) => {
      fetching = resolve;
    });
    const userFetch = async (address: string) => {
      fetching();
      await held;
      const bytes = new TextEncoder().encode(fixture("article.html"));
      return {
        url: address,
        status: 200,
        ok: true,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === "content-type" ? "text/html; charset=utf-8" : null,
        },
        body: Object.assign(
          (async function* () {
            yield bytes;
          })(),
          { cancel: async () => {} },
        ),
      };
    };
    const { model } = webSearchingModel(
      scriptedModel(() => ({ text: "Nothing to do." }), { generate: judgesNothing }),
      FOUND,
    );
    const { core } = await setUp(model, {}, { webPages: { fetch: userFetch } });
    const other = await core.createLibraryGroup({ name: "Other", description: "" });

    const saving = core.saveWebPage({ address: TEA, folderId: other.id });
    await userFetching;
    await core.deleteLibraryGroup(other.id);
    release();
    const saved = await saving;
    if (saved.outcome !== "saved") throw new Error("The User's page wasn't saved.");

    expect(saved.notFiled).toBe(true);
    const { assignments } = await core.getLibrary();
    expect(
      assignments.find((each) => each.documentId === saved.document.id)?.groupId ?? null,
    ).toBeNull();
  });












});
