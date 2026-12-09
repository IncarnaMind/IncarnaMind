import { expect, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  mindWrittenBefore,
  moveAssistant,
  removeDataFolder,
  saveProvider,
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

const LANGUAGES = ["en", "zh-CN"] as const;

for (const language of LANGUAGES) {
  test(`after Move assistant to a place, the focus is on the assistant's ⋯ in its new place (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, { assistantPanel: true });
    await dismissChatSetup(window);
    // With no model and no AI there is no assistant (#3767).
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setWindowSize(app, window, 1440, 900);
    await setLanguage(window, language);
    await mindWrittenBefore(window, "Harbour log", [{ note: "The harbour log for the week." }]);
    await openFromAll(window, "Harbour log");
    const assistant = window.getByTestId("assistant");

    for (const place of ["bottom", "float", "left", "right"] as const) {
      await moveAssistant(window, place);
      await expect(assistant).toHaveAttribute("data-chosen-dock", place);
      await expect(window.getByTestId("assistant-more")).toBeFocused();
    }
    await app.close();
  });
}

test("after Move assistant chosen with the keyboard, the focus is on the assistant's ⋯", async () => {
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  await dismissChatSetup(window);
  await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
  await setWindowSize(app, window, 1440, 900);
  await mindWrittenBefore(window, "Harbour log", [{ note: "The harbour log for the week." }]);
  await openFromAll(window, "Harbour log");

  await window.getByTestId("assistant-more").focus();
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("assistant-menu-move")).toBeFocused();
  await window.keyboard.press("ArrowRight");
  await window.getByTestId("assistant-menu-bottom").focus();
  await window.keyboard.press("Enter");
  await expect(window.getByTestId("assistant")).toHaveAttribute("data-chosen-dock", "bottom");
  await expect(window.getByTestId("assistant-more")).toBeFocused();
  await app.close();
});
