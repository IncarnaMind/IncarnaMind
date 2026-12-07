import { expect, test } from "@playwright/test";
import {
  createDataFolder,
  expectSheetFootOneRow,
  firstTranscriptLine,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "./app";

const MOD = process.platform === "darwin" ? "Meta" : "Control";

test.describe("Find in Transcript (⌘F and find button)", () => {
  for (const language of ["en", "zh-CN"] as const) {
    test(`finds and steps through matches in the live Transcript sheet and open-beside viewer (${language})`, async () => {
      const dataDir = await createDataFolder();
      const { app, window } = await launchApp(dataDir);
      try {
        await setWindowSize(app, window, 1100, 760);
        if (language === "zh-CN") await setLanguage(window, "zh-CN");
        await recordMeeting(window);
        const sheet = await openMeetingSheet(window);
        await firstTranscriptLine(window);

        // Wait until at least two Me cues containing "launch" are visible in the live Transcript sheet.
        await expect
          .poll(async () => sheet.getByTestId("transcript-line").count(), { timeout: 15_000 })
          .toBeGreaterThanOrEqual(4);

        // All 4 header icons have a non-empty tip and accessible name, and foot fits on one row at 1100px.
        for (const id of [
          "meeting-sheet-find",
          "meeting-details-toggle",
          "meeting-sheet-beside",
          "meeting-sheet-hide",
        ]) {
          const btn = sheet.getByTestId(id);
          await expect(btn).toHaveAttribute("aria-label", /\S+/);
          await expect(btn).toHaveAttribute("title", /\S+/);
        }
        await expect(sheet.getByTestId("meeting-sheet-pause")).toHaveText(
          language === "zh-CN" ? "暂停录制" : "Pause recording",
        );
        await expectSheetFootOneRow(sheet);

        // Copy transcript lives in the sheet's more menu and copies timestamped lines.
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
        await pointAndClick(window, window.getByTestId("meeting-sheet-copy"));
        await expect(sheet.getByTestId("transcript-added")).toHaveText(
          language === "zh-CN" ? "已复制转写稿" : "Transcript copied",
        );

        const query = "launch";

        // ⌘F while the Transcript sheet is open opens Transcript Find, NOT the Note's Find bar behind it.
        await window.keyboard.press(`${MOD}+f`);
        const sheetFindBar = sheet.getByTestId("transcript-find-bar");
        await expect(sheetFindBar).toBeVisible();
        await expect(window.getByTestId("find-bar")).toHaveCount(0);

        const field = sheetFindBar.getByTestId("transcript-find-field");
        await expect(field).toBeFocused();
        await field.fill(query);
        await expect(sheetFindBar.getByTestId("transcript-find-count")).toContainText(
          /1 \/ [2-9]|1 of [2-9]|第 1 \/ [2-9]|1\/[2-9]/,
        );
        await expect(sheet.locator('[data-find-current="true"]')).toHaveCount(1);

        // Stepping with Enter advances to match 2.
        await field.press("Enter");
        await expect(sheetFindBar.getByTestId("transcript-find-count")).toContainText(
          /2 \/ [2-9]|2 of [2-9]|第 2 \/ [2-9]|2\/[2-9]/,
        );

        // First Escape closes only the Find bar; the Transcript sheet stays open.
        await window.keyboard.press("Escape");
        await expect(sheetFindBar).toHaveCount(0);
        await expect(sheet).toBeVisible();

        // Clicking the header Find button opens it again.
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-find"));
        await expect(sheetFindBar).toBeVisible();

        // Close Find bar, then open Transcript beside and verify ⌘F works in the standalone viewer tab.
        await pointAndClick(window, sheetFindBar.getByTestId("transcript-find-close"));
        await expect(sheetFindBar).toHaveCount(0);

        await stopMeeting(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-beside"));
        const viewer = window.locator('[data-testid="viewer-transcript"]').last();
        await expect(viewer).toBeVisible();
        await viewer.click();
        await window.keyboard.press(`${MOD}+f`);
        const viewerFindBar = window.getByTestId("transcript-find-bar").last();
        await expect(viewerFindBar).toBeVisible();
        await viewerFindBar.getByTestId("transcript-find-field").fill(query);
        await expect(viewerFindBar.getByTestId("transcript-find-count")).toContainText(
          /1 \/ [2-9]|1 of [2-9]|第 1 \/ [2-9]|1\/[2-9]/,
        );
      } finally {
        await app.close();
        await removeDataFolder(dataDir);
      }
    });
  }
});
