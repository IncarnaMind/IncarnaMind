import { expect, type Page, test } from "@playwright/test";
import {
  askInAssistant,
  assistantAnswers,
  createDataFolder,
  dismissChatSetup,
  enterContent,
  launchApp,
  nameMind,
  newMind,
  removeDataFolder,
  setWindowSize,
  useLocalChatModel,
} from "./app";

type Panel = "window" | "sidebar" | "card" | "assistant" | "overlays";
const fail = (window: Page, panel: Panel) =>
  window.evaluate((name) => {
    (
      globalThis as unknown as {
        incarnamindTestHooks: { failPanel(name: string): void };
      }
    ).incarnamindTestHooks.failPanel(name);
  }, panel);

const failed = (window: Page, panel: Panel) =>
  window.locator(`[data-testid="panel-failed"][data-panel="${panel}"]`);

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const NOTE = "The harbour master logs the spring tides.";

async function writeNote(window: Page): Promise<void> {
  await newMind(window);
  await enterContent(window);
  await nameMind(window, "Tide log");
  await window.keyboard.type(NOTE);
  await expect(window.getByTestId("mind-editor").locator("p")).toHaveText([NOTE]);
}

test("the assistant fails alone, and its conversation and composer draft stay through card, assistant and window Reload", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await setWindowSize(app, window, 1440, 900);
  await writeNote(window);
  await askInAssistant(window, "Which tide is the highest?");
  await window.keyboard.press("ControlOrMeta+j");
  await window.keyboard.type("A draft for the next Question");

  await fail(window, "card");
  await expect(failed(window, "card")).toBeVisible();
  await expect(window.getByTestId("assistant")).toBeVisible();
  await window.getByTestId("card").getByTestId("panel-reload").click();
  await expect(window.getByTestId("composer-input")).toHaveValue("A draft for the next Question");

  await fail(window, "assistant");
  const notice = failed(window, "assistant");
  await expect(notice).toBeVisible();
  await expect(window.getByTestId("mind-editor").locator("p")).toHaveText([NOTE]);
  await notice.getByTestId("panel-reload").click();
  await expect(notice).toHaveCount(0);
  await expect(assistantAnswers(window)).toHaveCount(1);
  await expect(window.getByTestId("composer-input")).toHaveValue("A draft for the next Question");

  await fail(window, "window");
  const winNotice = failed(window, "window");
  await expect(winNotice).toBeVisible();
  await winNotice.getByTestId("panel-reload").click();
  await expect(assistantAnswers(window)).toHaveCount(1);
  await expect(window.getByTestId("composer-input")).toHaveValue("A draft for the next Question");
  await app.close();
});
