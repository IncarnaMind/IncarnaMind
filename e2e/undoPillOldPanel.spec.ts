import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import {
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  nameMind,
  newMind,
  placeAssistant,
  removeDataFolder,
  renameInTab,
  saveProvider,
  setSidebarShown,
  setWindowSize,
} from "./app";

/*
 * Old-panel-only undo pill cases split from e2e/undoPill.spec.ts (#4256, List 2):
 * left-docked assistant composer clearance and the Ask pill clearance at first open.
 * Stays untouched with assistantPanel: true until #4257 removes the old panel.
 */

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const boxOf = async (target: Locator) => {
  const box = await target.boundingBox();
  if (!box) throw new Error("The element isn't drawn.");
  return box;
};

const overlaps = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("the pill stays clear of the assistant's composer docked on the left", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, { assistantPanel: true });
  try {
    await dismissChatSetup(window);
    await saveProvider(window, { kind: "ollama", modelId: "fake-model" });
    await setWindowSize(app, window, 1600, 900);
    await newMind(window);
    await nameMind(window, "Tides");
    await placeAssistant(window, { dock: "left" });
    await setSidebarShown(window, false);
    await renameInTab(window, "Tides on the left");
    const pill = window.getByTestId("undo-pill");
    await expect(pill).toBeVisible();
    await motionSettled(window);
    const [pillBox, composerBox] = await Promise.all([
      boxOf(pill),
      boxOf(window.getByTestId("assistant-composer")),
    ]);
    expect(overlaps(pillBox, composerBox)).toBe(false);
    expect(pillBox.x).toBeGreaterThan(composerBox.x + composerBox.width);
    if (SCREENSHOTS) {
      await window.screenshot({ path: join(SCREENSHOTS, "undo-pill-en-1600-left.png") });
    }
  } finally {
    await app.close();
  }
});

test("at 900 px with the first open's Ask pill, the pill sits beside it, at the same foot", async () => {
  test.setTimeout(180_000);
  const sources = await createDataFolder();
  await writeFile(join(sources, "Tides note.txt"), "Tides and the moon.\n");
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    fakeChat: true,
    assistantPanel: true,
  });
  try {
    await dismissChatSetup(window);
    // The Ask pill asks IncarnaMind's own model, so it floats only where one is set up (#3791).
    await connectLocalChatModel(window);
    await setWindowSize(app, window, 900, 700);
    await setSidebarShown(window, false);
    // A Document added at the first open is a change Undo takes back.
    await window
      .getByTestId("add-documents-input")
      .setInputFiles([join(sources, "Tides note.txt")]);
    const pill = window.getByTestId("undo-pill");
    const ask = window.getByTestId("ask-pill");
    await expect(pill).toBeVisible();
    await expect(ask).toBeVisible();
    await motionSettled(window);
    const [pillBox, askBox] = await Promise.all([boxOf(pill), boxOf(ask)]);
    // Neither covers the other: the pill is at the foot's left end, the Ask pill in the middle.
    expect(overlaps(pillBox, askBox)).toBe(false);
    expect(pillBox.x + pillBox.width).toBeLessThan(askBox.x);
    if (SCREENSHOTS) {
      await window.screenshot({ path: join(SCREENSHOTS, "undo-pill-en-900-ask.png") });
    }
  } finally {
    await app.close();
    await removeDataFolder(sources);
  }
});
