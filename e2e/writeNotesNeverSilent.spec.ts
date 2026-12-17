import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge, Meeting } from "../src/core/api";
import {
  createDataFolder,
  dismissChatSetup,
  motionSettled,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";
import { connectOwnAiStandIn, launchWithOwnAi } from "./ownAiStandIn";

/**
 * A press of Write notes that no AI can take never ends in silence (#4319): with “Keep everything
 * on this computer” on, the notice says so, with the way to change it. Set INCARNAMIND_SCREENSHOTS
 * to keep stills.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

const PAUSED = {
  en: "Your AI is paused: “Keep everything on this computer” is on.",
  "zh-CN": "你的 AI 已暂停：已开启“所有内容都留在这台电脑上”。",
} as const;

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const meetingsOf = (window: Page): Promise<Meeting[]> =>
  window.evaluate(() =>
    (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
  );

for (const language of ["en", "zh-CN"] as const) {
  // protects=Write notes pressed with “Keep everything on this computer” on says why nothing went, in a notice with the way to change it, and writes nothing (#4319); fails_when=the press ends with no word at all, or names the AI as not connected while it is only paused; no_claim=the states that keep the press's line with its reason, which tests/core/writeNotesOneLine.test.ts covers.
  test(`Write notes with “Keep everything on this computer” on says why (${language})`, async () => {
    const { app, window } = await launchWithOwnAi(dataDir);
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await connectOwnAiStandIn(window);
      await setLanguage(window, language);
      await recordMeeting(window);
      await expect
        .poll(async () => (await meetingsOf(window))[0]?.transcript?.lines ?? 0, {
          timeout: 20_000,
        })
        .toBeGreaterThanOrEqual(1);
      await stopMeeting(window);
      const writeNotes = window.getByTestId("meeting-write-notes");
      await expect(writeNotes).toBeVisible({ timeout: 30_000 });
      await window.evaluate(() =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true),
      );
      const before = await window.getByTestId("mind-editor").innerText();
      await pointAndClick(window, writeNotes);
      const notice = window.getByTestId("error-notice");
      await expect(notice).toBeVisible({ timeout: 15_000 });
      await expect(notice.getByTestId("error-notice-message")).toContainText(PAUSED[language]);
      await expect(notice.getByRole("button").first()).toBeVisible();
      await expect(window.getByTestId("note-ask-no-ai")).toContainText(PAUSED[language]);
      await expect(window.getByTestId("meeting-agent-unavailable")).toHaveCount(0);
      expect(await window.getByTestId("mind-editor").innerText()).toBe(before);
      await shot(window, `write-notes-local-mode-${language}-1440`);
    } finally {
      await app.close();
    }
  });
}
