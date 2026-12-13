import { expect, test } from "@playwright/test";
import {
  createDataFolder,
  focusRingShows,
  launchApp,
  newMind,
  removeDataFolder,
  saveProvider,
  setWindowSize,
  tabTo,
} from "./app";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("the assistant's resize handle shows the focus ring when a key reaches it", async () => {
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await setWindowSize(app, window, 1440, 900);
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await newMind(window);
    const handle = window.getByTestId("assistant-resize");
    await expect(handle).toBeVisible();
    await tabTo(window, handle, 120);
    expect(await focusRingShows(window), "assistant-resize shows the ring").toBe(true);
  } finally {
    await app.close();
  }
});
