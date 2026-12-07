import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  closeSettings,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  organizeRow,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

/*
 * Settings › AI › Organize and Tags (#2835): one model for Organize, Tags and meeting hints, in
 * one picker grouped by who pays. Under Automatic the picker shows what sorts now. Ollama is a
 * stand-in at its own address, with a local decision model and a chat model installed; the chat
 * model is the scripted one.
 */

let dataDir: string;
let ollama: Server;
let ollamaUrl: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
  ollama = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/tags") {
      response.end(
        JSON.stringify({ models: [{ name: "tev1:0.8b" }, { name: "fake-model:latest" }] }),
      );
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
});
test.afterEach(async () => {
  ollama.closeAllConnections();
  await new Promise((resolve) => ollama.close(resolve));
  await removeDataFolder(dataDir);
});

/** A chat model in the stand-in Ollama, as the setup screen would save it. */
async function addOllama(window: Page, baseUrl: string): Promise<void> {
  await window.evaluate(async (url) => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.saveChatProvider({ kind: "ollama", baseUrl: url, modelId: "fake-model" });
  }, baseUrl);
}

const libraryOf = (window: Page) =>
  window.evaluate(
    async () =>
      (await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.getLibrary())
        .settings,
  );

// protects=Organize and Tags shows what sorts now under Automatic, offers the models on this computer under that heading, and keeps the one chosen; fails_when=the picker shows nothing under Automatic, a choice isn't saved, or isn't shown when Settings opens again; no_claim=which model Automatic prefers.
test("Organize and Tags shows what sorts now; another model is chosen from the picker and kept", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await addOllama(window, ollamaUrl);
    const settings = await openSettings(window, "ai");
    const { picker } = organizeRow(settings);

    // Automatic picks the local decision models; automatic background sorting is frozen (#4169).
    await expect(picker.locator("option:checked")).toHaveText(
      "Tev1 and Clef-Flash, picked per Document",
    );
    await expect(settings.getByTestId("ai-organize-hints")).toHaveText("Also gives meeting hints");
    await expect(settings.getByTestId("ai-organize-automatic")).toHaveCount(0);
    // The AI model runs on this computer, so it is offered under that heading.
    const local = picker.locator('optgroup[label="On this computer · free"] option');
    // The AI model set up, by its name.
    await expect(local.filter({ hasText: /^Use / })).toHaveCount(1);

    // Choosing the chat model saves it at once; a chat model gives no meeting hints.
    const chat = await local.filter({ hasText: /^Use / }).getAttribute("value");
    if (!chat) throw new Error("No chat model to choose.");
    await picker.selectOption(chat);
    await expect
      .poll(async () => (await libraryOf(window)).classifier)
      .toMatchObject({ kind: "chat", choice: { modelId: "fake-model" } });
    await expect(settings.getByTestId("ai-organize-hints")).toHaveText(
      "No meeting hints with this model",
    );
    await closeSettings(window);

    const again = organizeRow(await openSettings(window, "ai"));
    await expect(again.picker).toHaveValue(chat);
  } finally {
    await app.close();
  }
});

test("in Chinese: 整理和标签, with what sorts now and the picker's groups", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  try {
    await dismissChatSetup(window);
    await addOllama(window, ollamaUrl);
    // Settings' button is named in English until the language is changed inside it.
    const settings = await openSettings(window, "ai");
    await setLanguage(window, "zh-CN");
    const { picker } = organizeRow(settings);
    await expect(
      settings.getByTestId("ai-jobs").getByText("整理和标签", { exact: true }),
    ).toBeVisible();
    await expect(picker.locator('optgroup[label="在这台电脑上 · 免费"]')).toHaveCount(1);
    await expect(settings.getByTestId("ai-organize-hints")).toHaveText("也提供会议提示");
    await expect(settings.getByTestId("ai-organize-automatic")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
