import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  acceptPlainTextKeys,
  coreOf,
  createDataFolder,
  launchApp,
  openSettings,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";

let dataDir: string;

test.beforeEach(async () => {
  dataDir = await createDataFolder();
});

test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("a saved key that can't be opened says so where it is entered", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true });
  await setWindowSize(app, window, 1280, 800);
  // No chat model's key is added in IncarnaMind (#3767): a profile's provider is saved by the bridge.
  await acceptPlainTextKeys(window);
  const provider = await (await coreOf(window)).evaluate((bridge) =>
    bridge.saveChatProvider({
      kind: "openai",
      apiKey: "sk-test-0123456789-unreadable",
      modelId: "gpt-5.4-mini",
    }),
  );
  const settings = await openSettings(window, "ai");
  await settings.locator(`[data-provider-id="${provider.id}"]`).click();
  const page = settings.getByTestId("provider-page");
  await expect(page.getByTestId("provider-page-key")).toHaveAttribute("placeholder", "Key saved");

  // A value the system store can't open, as after the keyring that saved it changed.
  await writeFile(
    join(dataDir, "secrets.json"),
    JSON.stringify({ [`chat-provider:${provider.id}:api-key`]: "bm90LWEtcmVhbC1jaXBoZXJ0ZXh0" }),
    { mode: 0o600 },
  );

  await window.reload();
  await window.getByTestId("plus-menu").waitFor();
  const reopened = await openSettings(window, "ai");
  await expect(
    reopened.getByText(
      "The saved API key for OpenAI on this device can’t be read. Enter it again.",
    ),
  ).toBeVisible();
  // The row says so where its state is, and reads as a problem to fix.
  const state = reopened.getByTestId("provider-row").first().getByTestId("account-state");
  await expect(state).toHaveText("Can’t be read");
  await expect(state).toHaveAttribute("data-tone", "problem");
  await reopened.locator(`[data-provider-id="${provider.id}"]`).click();
  const unreadable = reopened.getByTestId("provider-page");
  await expect(unreadable.getByTestId("provider-key-unreadable")).toHaveText(
    "The saved key can’t be read. Enter it again.",
  );

  await setLanguage(window, "zh-CN");
  await expect(unreadable.getByTestId("provider-key-unreadable")).toHaveText(
    "无法读取已保存的密钥。请重新输入。",
  );
  await unreadable.getByTestId("models-back").click();
  await expect(
    reopened.getByText("无法读取这台设备上保存的 OpenAI API 密钥。请重新输入。"),
  ).toBeVisible();
  await expect(
    reopened.getByTestId("provider-row").first().getByTestId("account-state"),
  ).toHaveText("无法读取");
  await app.close();
});
