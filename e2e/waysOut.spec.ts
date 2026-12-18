import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge, SaveChatProviderInput } from "../src/core/api";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openSettings,
  removeDataFolder,
  setWindowSize,
} from "./app";

/*
 * A new User's dead ends lead somewhere (#765): a refused key opens its field
 * in Settings and the Question is asked again once a new one is saved; a
 * model that can't add Citations says so with a way to another model; and a
 * saved provider that local mode stops says why, with the way to turn it off.
 * Set INCARNAMIND_SCREENSHOTS to a folder to also save screenshots there.
 */

/** Nothing listens here: as if Ollama weren't on this computer. */
const NO_OLLAMA = "http://127.0.0.1:9";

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

const saveProvider = (window: Page, input: SaveChatProviderInput) =>
  window.evaluate(
    async (provider) =>
      (
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.saveChatProvider(
          provider,
        )
      ).id,
    input,
  );

const setLocalMode = (window: Page, on: boolean) =>
  window.evaluate(
    (value) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(value),
    on,
  );

test("with local mode on, a saved hosted provider's key can still be changed: its field stays usable beside the line", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    ollama: NO_OLLAMA,
  });
  await dismissChatSetup(window);
  await setWindowSize(app, window, 1440, 900);
  await acceptPlainTextKeys(window);
  await saveProvider(window, {
    kind: "anthropic",
    apiKey: "sk-ant-first-0000",
    modelId: "claude-haiku-5-5",
  });
  await setLocalMode(window, true);

  const settings = await openSettings(window, "ai");
  await settings.getByTestId("provider-row").first().click();
  const page = settings.getByTestId("provider-page");
  await expect(page.getByTestId("local-mode-unavailable")).toBeVisible();
  const key = page.getByTestId("provider-page-key");
  await expect(key).toBeEditable();
  await key.fill("sk-ant-second-0000");
  const save = page.getByTestId("provider-page-save-key");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(key).toHaveValue("");
  await expect(page.getByTestId("provider-page-key-error")).toHaveCount(0);
  await app.close();
});
