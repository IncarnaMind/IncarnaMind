import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  focusSettled,
  launchApp,
  motionSettled,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  useLocalChatModel as selectLocalChatModel,
  setWindowSize,
} from "./app";

/*
 * Built-in-model-only case split from e2e/noteUndoAcrossTabs.spec.ts (#4256, List 2):
 * automatic core meeting-note fill (`core/meetings/fill.ts`, `fill.state === "filled"`) after
 * Stop from ⌘K while the tab is hidden. Stays untouched with fakeChat and assistantPanel: true
 * until #4257 removes the old panel and built-in model path.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const shownEditor = (window: Page) =>
  window.locator('[data-testid="tab-group"][data-focused] [data-testid="mind-editor"]:visible');
const paragraphs = (editor: Locator) => editor.locator(":scope > p");

async function showNewTab(window: Page) {
  const tabs = window.getByTestId("mind-tab");
  const count = await tabs.count();
  await window.keyboard.press("ControlOrMeta+t");
  await expect(tabs).toHaveCount(count + 1);
  await expect(shownEditor(window)).toBeFocused();
  await motionSettled(window);
}

async function backTo(window: Page, tab: Locator) {
  await pointAndClick(window, tab);
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(shownEditor(window)).toBeFocused();
  await focusSettled(window, shownEditor(window));
}

const fillState = (window: Page) =>
  window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listMeetings()).at(-1)?.fill?.state ?? null;
  });

// protects=the core writing into a Note while its tab is hidden, a call's notes filled in after Stop from ⌘K, is no step of the tab's: back on the Note, ⌘Z takes back the User's own last typing and the filled-in notes stay (#3115); fails_when=⌘Z after coming back takes back the fill, or loses the User's typing; no_claim=the fill's own Undo, which meetingFillTabs.spec.ts holds.
test("the core fills a call's notes while its tab is hidden: ⌘Z after coming back takes back only the User's typing", async () => {
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: {
      lines: ["We confirmed the launch date"],
      theirLines: ["We discussed the release checklist"],
    },
    assistantPanel: true,
  });
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    await selectLocalChatModel(window);
    await recordMeeting(window);
    await firstTranscriptLine(window);
    const notes = shownEditor(window);
    await pointAndClick(window, notes);
    await focusSettled(window, notes);
    await window.keyboard.type("Launch date");
    await window.keyboard.press("Enter");
    await window.keyboard.type("UK fee");
    const typed = await paragraphs(notes).allTextContents();
    const note = window.getByTestId("mind-tab").first();
    await showNewTab(window);
    await runCommand(window, "meeting.stop", "Stop recording");
    await expect.poll(() => fillState(window), { timeout: 30_000 }).toBe("filled");

    await backTo(window, note);
    const back = shownEditor(window);
    const written = back.locator(".generated-text");
    const filled = await written.allTextContents();
    expect(filled.length).toBeGreaterThan(0);
    expect(typed.length).toBeGreaterThan(0);
    await back.focus();
    await window.keyboard.press("ControlOrMeta+z");
    await expect(back.getByText("UK fee")).toHaveCount(0);
    await expect(written).toHaveText(filled);
    expect(await fillState(window)).toBe("filled");
    await window.keyboard.press("ControlOrMeta+Shift+z");
    await expect(back.getByText("UK fee")).toHaveCount(1);
  } finally {
    await app.close();
  }
});
