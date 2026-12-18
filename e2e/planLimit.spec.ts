import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { createFakeOpenAI, type FakeOpenAIServer } from "../tests/helpers/fakeOpenAI";
import { expectDocumentTagging } from "./all";
import {
  addDocuments,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  makeTagOnDocument,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  signInWithChatGpt,
} from "./app";

/*
 * On a ChatGPT plan, a model whose usage limit is used up (#551): the Problem
 * line under the Answer names it and when it resets, and offers the plan's
 * next model with limit left; one click asks the same Question again in place
 * with it, and the model chip says which model answers, until when. The
 * limits last the session: reopened, the app says "for now". Tagging or
 * Organize that meets the plan's limit waits: one line in the sidebar says
 * until when, with no way to a key, which isn't added in IncarnaMind
 * (#3767), and the work goes on by itself at the reset. Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots,
 * narrow and wide, in English and Chinese.
 */

const WIDE = { width: 1600, height: 720 };

const LUNA = "gpt-6-luna";

let dataDir: string;
let home: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  home = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(home);
});

/** The plan refuses `model` for its usage limit, which resets in `hours`. Returns when (epoch ms). */
function usedUp(openai: FakeOpenAIServer, model: string, hours: number): number {
  const resetsAt = Math.round(Date.now() / 1000 + hours * 3600);
  openai.replyFor[model] = {
    kind: "error",
    status: 429,
    body: {
      error: {
        code: "subscription_sharing_usage_limit_exceeded",
        message: "Limit reached.",
        resets_at: resetsAt,
      },
    },
  };
  return resetsAt * 1000;
}

/** The minutes of a time, as the interface writes them on either clock: "14:05", "2:05 pm". */
const minutesOf = (at: number) => String(new Date(at).getMinutes()).padStart(2, "0");

async function invoices(sources: string, names: readonly string[]): Promise<string[]> {
  const paths = names.map((name) => join(sources, `${name}.txt`));
  for (const path of paths) await writeFile(path, "An invoice for the harbour works.\n");
  return paths;
}

test("an Organize the User runs on the plan, while Automatic tagging goes to another service, names the plan in its line, in English and Chinese", async () => {
  const openai = await createFakeOpenAI();
  openai.reply = {
    kind: "answer",
    text: JSON.stringify({ groupId: "__unsorted__", tags: [] }),
  };
  const sources = await createDataFolder();
  const { app, window } = await launchApp(dataDir, {
    chatGpt: openai.endpoints.issuer,
    home,
  });
  try {
    await setWindowSize(app, window, WIDE.width, WIDE.height);
    await dismissChatSetup(window);
    await signInWithChatGpt(app, window, openai);
    // Automatic tags with the chat model's service, a server; Organize has the plan's model.
    // Automatic tagging is stopped, so only the Organize the User runs sends.
    await window.evaluate(async (model) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const plan = (await core.listChatProviders()).find((each) => each.kind === "chatgpt");
      if (!plan) throw new Error("The ChatGPT plan isn't set up.");
      const server = await core.saveChatProvider({
        kind: "openai-compatible",
        baseUrl: "https://llm.example.com/v1",
        modelId: "example-model",
      });
      await core.updateSettings({
        user: { chatModel: { providerId: server.id, modelId: "example-model" } },
      });
      await core.createLibraryGroup({ name: "Invoices", description: "Invoices" });
      await core.saveLibrarySettings({
        classifier: { kind: "chat", choice: { providerId: plan.id, modelId: model } },
        automatic: false,
      });
      await core.setTaggingWithAi(null, false);
    }, LUNA);
    await addDocuments(window, await invoices(sources, ["Invoice 91"]));
    await makeTagOnDocument(window, "Invoice 91");

    const resets = usedUp(openai, LUNA, 1);
    await window.evaluate(() =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.classifyDocuments(),
    );
    await expectDocumentTagging(window, "Invoice 91", "waiting-for-provider");
    const label = window
      .getByTestId("sidebar-status")
      .getByTestId("tagging-paused")
      .getByTestId("status-label");
    await expect(label).toHaveText(
      new RegExp(`^Your ChatGPT plan’s limit is reached until .*:${minutesOf(resets)}`),
    );
    await setLanguage(window, "zh-CN");
    await expect(label).toHaveText(
      new RegExp(`^ChatGPT 订阅额度已用完，.*:${minutesOf(resets)}.* 恢复$`),
    );
  } finally {
    await app.close();
    await openai.close();
    await removeDataFolder(sources);
  }
});
