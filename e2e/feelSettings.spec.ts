import { expect, test } from "@playwright/test";
import { createFakeOpenAI } from "../tests/helpers/fakeOpenAI";
import {
  createDataFolder,
  dismissChatSetup,
  pointAndClick,
  removeDataFolder,
  setWindowSize,
  signInWithChatGpt,
} from "./app";
import { endFeel, startFeel } from "./feel";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("Settings: each page, change language and model, close with focus back", async () => {
  test.setTimeout(120_000);
  const openai = await createFakeOpenAI();
  try {
    const run = await startFeel(dataDir, "settings", { chatGpt: openai.endpoints.issuer });
    const { app, window, feel } = run;
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await signInWithChatGpt(app, window, openai);

    const settingsButton = window.getByRole("button", { name: "Settings" });
    const settings = window.getByTestId("settings");

    await feel.step("open Settings", async () => {
      await pointAndClick(window, settingsButton);
      await expect(settings).toBeVisible();
      await expect(settings).toHaveAttribute("data-page", "general");
    });

    await feel.step("change interface language", async () => {
      await pointAndClick(window, settings.getByTestId("language-choice"));
      await pointAndClick(
        window,
        settings
          .getByTestId("language-choice-menu")
          .getByRole("menuitemradio", { name: "简体中文", exact: true }),
      );
      await expect(settings.getByTestId("settings-nav-general")).toHaveText("通用");
      await pointAndClick(window, settings.getByTestId("language-choice"));
      await pointAndClick(
        window,
        settings
          .getByTestId("language-choice-menu")
          .getByRole("menuitemradio", { name: "English", exact: true }),
      );
      await expect(settings.getByTestId("settings-nav-general")).toHaveText("General");
    });

    await feel.step("open AI page", async () => {
      await pointAndClick(window, settings.getByTestId("settings-nav-ai"));
      await expect(settings).toHaveAttribute("data-page", "ai");
      await expect(settings.getByTestId("provider-row")).toBeVisible();
    });

    await feel.step("change the model", async () => {
      const model = settings.getByRole("combobox", { name: "Checks, edits and meetings" });
      await model.selectOption({ label: "GPT-6 Luna · ChatGPT plan" });
      await expect(model).toHaveValue(/\ngpt-6-luna$/);
    });

    await feel.step("open sign-in account page", async () => {
      await pointAndClick(window, settings.getByTestId("provider-row"));
      await expect(settings.getByTestId("chatgpt-settings")).toBeVisible();
      await pointAndClick(window, settings.getByTestId("models-back"));
      await expect(settings.getByTestId("provider-row")).toBeVisible();
    });

    await feel.step("open Meetings page", async () => {
      await pointAndClick(window, settings.getByTestId("settings-nav-meetings"));
      await expect(settings).toHaveAttribute("data-page", "meetings");
    });

    await feel.step("open Privacy page", async () => {
      await pointAndClick(window, settings.getByTestId("settings-nav-privacy"));
      await expect(settings).toHaveAttribute("data-page", "privacy");
    });

    await feel.step("close Settings", async () => {
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();
    });
    await feel.expectFocus("close Settings", settingsButton);

    await endFeel(run);
  } finally {
    await openai.close();
  }
});
