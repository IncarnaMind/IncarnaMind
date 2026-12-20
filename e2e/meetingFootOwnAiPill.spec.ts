import { realpath } from "node:fs/promises";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/*
 * In a first run's small window (1024×677) with an outside-app AI connected so the Note's own Ask
 * pill stands at its foot, a recorded call's control never collides with the pill: the chevron
 * stays uncovered and opens the Transcript in English and Chinese, and no Ask pill floats over
 * Home (#3762, #4670).
 */

test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");

let dataDir: string;
let homeDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  homeDir = await realpath(await createDataFolder());
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(homeDir);
});

/** Whether a press at the middle of `target` reaches it, with nothing lying over it. */
const pressable = (target: Locator) =>
  target.evaluate((element) => {
    const at = element.getBoundingClientRect();
    const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
    return hit !== null && (element.contains(hit) || hit.contains(element));
  });

async function sheetFromChevron(window: Page, chevron: Locator): Promise<void> {
  expect(await pressable(chevron)).toBe(true);
  const sheet = await openMeetingSheet(window);
  await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
  await expect(sheet).toBeHidden();
}

async function expectNoOverlap(control: Locator, pill: Locator): Promise<void> {
  const [controlBox, pillBox] = await Promise.all([control.boundingBox(), pill.boundingBox()]);
  if (!controlBox || !pillBox) throw new Error("The meeting control or Ask pill has no box.");
  const separatedVertically =
    controlBox.y + controlBox.height <= pillBox.y + 1 ||
    pillBox.y + pillBox.height <= controlBox.y + 1;
  const separatedHorizontally =
    controlBox.x + controlBox.width <= pillBox.x + 1 ||
    pillBox.x + pillBox.width <= controlBox.x + 1;
  expect(separatedVertically || separatedHorizontally).toBe(true);
}

test("in a first run's small window the outside-app Ask pill stays clear of a call's control, whose chevron opens the Transcript, and never floats over Home", async () => {
  const { app, window } = await launchApp(dataDir, {
    examples: true,
    home: homeDir,
  });
  try {
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await window.evaluate(async (allSharedId) => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setAgentsEnabled(true);
      await bridge.connectAgent({
        name: "Claude",
        client: "claude-desktop",
        folderIds: [allSharedId],
      });
    }, ALL_SHARED_ID);
    await setWindowSize(app, window, 1024, 677);

    const control = await recordMeeting(window);
    const chevron = control.getByTestId("meeting-foot-transcript");
    const pill = window.getByTestId("own-ai-pill");
    await expect(window.getByTestId("ask-pill")).toHaveCount(0);
    await expect(pill).toBeVisible();
    await expectNoOverlap(control, pill);
    await sheetFromChevron(window, chevron);

    await setLanguage(window, "zh-CN");
    await expect(chevron).toHaveAccessibleName(/^显示转写稿/);
    await expect(pill).toBeVisible();
    await expectNoOverlap(control, pill);
    await sheetFromChevron(window, chevron);

    // Home has no floating Ask pill over it; the old assistant panel's pill is gone.
    await pointAndClick(window, window.getByTestId("sidebar-home"));
    await expect(window.getByTestId("home")).toBeVisible();
    await expect(window.getByTestId("ask-pill")).toHaveCount(0);
    await expect(window.getByTestId("own-ai-pill")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
