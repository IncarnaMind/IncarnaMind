import { expect, type Page, test } from "@playwright/test";
import { openFromAll } from "./all";
import {
  createDataFolder,
  dismissChatSetup,
  mindWrittenBefore,
  moveAssistant,
  pointAndClick,
  removeDataFolder,
  saveProvider,
  setWindowSize,
} from "./app";
import { endFeel, startFeel } from "./feel";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const LONG = Array.from({ length: 60 }, (_, index) => ({
  note: `Paragraph ${index + 1}: the harbour log for the week lists arrivals, tides, cargo and the weather at the pier, in the order they came.`,
}));

const tabNamed = (window: Page, title: string) =>
  window.locator(`[data-testid="mind-tab"][title=${JSON.stringify(title)}]`);

async function openMind(window: Page, title: string) {
  await openFromAll(window, title, false);
  await expect(tabNamed(window, title)).toHaveAttribute("aria-selected", "true");
}

test("the assistant folding and docking", async () => {
  const run = await startFeel(dataDir, "assistant-place", { assistantPanel: true });
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  // With no model and no AI there is no assistant (#3767).
  await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
  await mindWrittenBefore(window, "Harbour log", LONG);
  await openMind(window, "Harbour log");
  const assistant = window.getByTestId("assistant");

  await feel.step("fold", async () => {
    await pointAndClick(window, window.getByTestId("assistant-fold"));
    await expect(assistant).toHaveAttribute("data-folded", "true");
  });
  await feel.step("unfold with ⌘J", async () => {
    await window.keyboard.press("ControlOrMeta+j");
    await expect(assistant).not.toHaveAttribute("data-folded");
  });
  await feel.expectFocus("unfold with ⌘J", window.getByTestId("composer-input"));

  for (const place of ["bottom", "float", "left", "right"] as const) {
    await feel.step(`dock ${place}`, async () => {
      await moveAssistant(window, place);
      await expect(assistant).toHaveAttribute("data-chosen-dock", place);
    });
    await feel.expectFocus(`dock ${place}`, window.getByTestId("assistant-more"));
  }

  await feel.step("fold at the bottom", async () => {
    await moveAssistant(window, "bottom");
    await pointAndClick(window, window.getByTestId("assistant-fold"));
    await expect(assistant).toHaveAttribute("data-folded", "true");
  });

  await endFeel(run);
});
