import { expect, type Page, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  newMind,
  pointAndClick,
  removeDataFolder,
  runFromPalette,
  setWindowSize,
  slideSelect,
  useLocalChatModel,
} from "./app";

/*
 * Built-in assistant "Address with the assistant" comment test split out of e2e/comments.spec.ts
 * (#4256): exercises the old assistant's inline edit flow on comments (belongs in List 2 for #4257
 * until comment addressing is wired to the User's own AI).
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const card = (window: Page) => window.locator('[data-testid^="comment-card-"]');

async function foldAssistant(window: Page) {
  const assistant = window.getByTestId("assistant");
  if (await assistant.getAttribute("data-folded")) return;
  const direct = window.getByTestId("assistant-fold");
  if (
    await direct
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await pointAndClick(window, direct.first());
  } else {
    await pointAndClick(window, window.getByTestId("assistant-more"));
    const item = window.getByTestId("assistant-menu-fold");
    if ((await item.count()) > 0) await pointAndClick(window, item);
    else {
      await window.keyboard.press("Escape");
      await runFromPalette(window, "Assistant: Fold");
    }
  }
  await expect(assistant).toHaveAttribute("data-folded", "true");
}

test("Address with the assistant answers the comment in the text, with one Undo, and replies to it", async () => {
  const { app, window } = await launchApp(dataDir, { fakeChat: true, assistantPanel: true });
  await setWindowSize(app, window, 1800, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);
  await foldAssistant(window);
  await newMind(window);
  const editor = window.getByTestId("mind-editor");
  await editor.click();
  await window.keyboard.type("The tides here are strong.");
  await motionSettled(window);
  await slideSelect(window, editor.locator("p").first(), "tides here");
  await pointAndClick(window, window.getByTestId("selection-comment"));
  await expect(window.locator(".comment-field").first()).toBeFocused();
  await window.keyboard.type("Make this about waves.");
  await pointAndClick(window, window.getByTestId("comment-save"));

  await pointAndClick(window, window.locator('[data-testid^="comment-menu-"]').first());
  await pointAndClick(window, window.getByRole("menuitem", { name: "Address with the assistant" }));
  // The scripted model changes the passage the comment is on, and the thread says it did.
  await expect(editor.locator("p").first()).toContainText("(edited)");
  await expect(card(window)).toContainText("Answered in the text.");

  // One Undo: the edit goes, and the comment can then be resolved.
  await editor.focus();
  await window.keyboard.press("ControlOrMeta+z");
  await expect(editor.locator("p").first()).toHaveText("The tides here are strong.");
  await app.close();
});
