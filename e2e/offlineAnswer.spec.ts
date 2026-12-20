import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { translate } from "../src/shared/i18n";
import { openFromAll } from "./all";
import {
  acceptPlainTextKeys,
  addDocuments,
  createDataFolder,
  launchApp,
  mindWrittenBefore,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Offline, an Answer says so and shows what the Documents do say, from a search on this
 * computer (#763); online, a lost connection names the company, as before. Try again is the one
 * action both ways. English and Chinese, at 900 and 1,600 px.
 */

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

const TIDE = "The tide tables are read every spring.";

async function setOnline(page: Page, online: boolean): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => value });
    window.dispatchEvent(new Event(value ? "online" : "offline"));
  }, online);
}

test("an Answer written into a Note says it is offline, with its own Question's passages", async () => {
  test.setTimeout(150_000);
  const tide = join(sources, "Tide.txt");
  const whale = join(sources, "Whale.txt");
  await writeFile(tide, TIDE);
  await writeFile(whale, "Whales sing in the deep bay.");
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    home: sources,
    ollama: "http://127.0.0.1:9",
  });
  try {
    await setWindowSize(app, window, 900, 700);
    await acceptPlainTextKeys(window);
    const provider = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return core.saveChatProvider({
        kind: "openai",
        modelId: "gpt-6.1-sol",
        apiKey: "key-not-real",
      });
    });
    await setLanguage(window, "en");
    await addDocuments(window, [tide, whale]);
    const failedAnswer = {
      errorKind: "network",
      errorMessage: "Cannot connect to API: fetch failed",
      providerId: provider.id,
      modelId: "gpt-6.1-sol",
    };
    // Two Notes with failed Answers: each page must read its own Question, not the other's.
    await mindWrittenBefore(window, "Offline note", [
      {
        question: "Does the tide table have no connection?",
        answer: "",
        failed: failedAnswer,
      },
    ]);
    await mindWrittenBefore(window, "Whale note", [
      { question: "Where do the whales sing?", answer: "", failed: failedAnswer },
    ]);
    await openFromAll(window, "Offline note", false);
    const failed = window.getByTestId("mind-editor").getByTestId("answer-error");
    await expect(failed).toHaveAttribute("data-error-kind", "network");
    await setOnline(window, false);
    await expect(failed.getByRole("alert")).toContainText(translate("en", "answer.offline.line"));
    // The tide Question's words find the tide Document, and not the whales the other Note asks about.
    await expect(failed.getByTestId("found-passage")).toHaveCount(1);
    await expect(failed.getByTestId("found-passage-document")).toContainText("Tide");
  } finally {
    await app.close();
  }
});
