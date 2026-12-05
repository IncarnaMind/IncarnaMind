import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  addDocuments,
  useLocalChatModel as connectLocalChatModel,
  createDataFolder,
  dismissChatSetup,
  launchApp,
  motionSettled,
  openSettings,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  showSettingsPage,
} from "./app";

const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;

async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await motionSettled(window);
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

function parseRgb(css: string): { r: number; g: number; b: number } {
  const match = css.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (!match) throw new Error(`Unparsed RGB: ${css}`);
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
  await removeDataFolder(sources);
});

test("meetings: clean meeting start shows no error, error notices clear the recording footer, transcript follows theme, and missing-AI fill offers Connect your AI until an AI is set up", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    systemColours: true,
  });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到深色");

    // Add a sample document before recording (indexing pauses during recording) so we can later
    // trigger a deterministic error notice for 10.1 after verifying clean meeting start.
    const sample = join(sources, "Harbour.txt");
    await writeFile(sample, "Morning crossing departs at 07:40.\n");
    await addDocuments(window, [sample]);

    // Start a meeting cleanly first and verify no error notice appears.
    const foot = await recordMeeting(window);
    await expect(foot).toBeVisible();
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await shot(window, "meeting-live-zh-dark-900");

    // Trigger an unrelated core error notice (too-long Document rename in Library) while the meeting runs,
    // then return to the meeting tab so we can verify 10.1 (notice sits clear of recording controls).
    await window.getByTestId("open-library").click();
    const row = window.getByTestId("library-document").first();
    await row.locator("[data-row-main]").focus();
    await window.keyboard.press("F2");
    await row.getByRole("textbox").fill("x".repeat(501));
    await window.keyboard.press("Enter");
    const notice = window.getByTestId("error-notice");
    await expect(notice).toBeVisible();
    // Close the Library tab to return to the active meeting tab.
    await window.keyboard.press("ControlOrMeta+w");
    await expect(foot).toBeVisible();
    await shot(window, "meeting-notice-zh-dark-900");

    // Check 10.1 at narrow (900x720) and normal (1300x780).
    const noticeBox900 = await notice.boundingBox();
    const footBox900 = await foot.boundingBox();
    await setWindowSize(app, window, 1300, 780);
    await setLanguage(window, "en");
    await runCommand(window, "appearance.switch", "Switch to Light");
    await shot(window, "meeting-notice-en-light-1300");
    const noticeBox1300 = await notice.boundingBox();
    const footBox1300 = await foot.boundingBox();

    // Return to Dark 900 to open the transcript sheet while the notice is still visible.
    await setWindowSize(app, window, 900, 720);
    await runCommand(window, "appearance.switch", "Switch to Dark");
    await expect(notice).toBeVisible();
    const openSheetBtn = window.getByTestId("meeting-foot-transcript");
    const openBtnBox = await openSheetBtn.boundingBox();
    const noticeBoxCheck = await notice.boundingBox();
    const overlapNoticeFoot900 =
      noticeBox900 !== null && footBox900 !== null && rectsOverlap(noticeBox900, footBox900);
    const overlapNoticeFoot1300 =
      noticeBox1300 !== null && footBox1300 !== null && rectsOverlap(noticeBox1300, footBox1300);

    // Dismiss notice if it blocks clicking in the failing-first baseline so we can still capture 10.2 & 10.3 stills.
    const blocked =
      openBtnBox !== null && noticeBoxCheck !== null && rectsOverlap(openBtnBox, noticeBoxCheck);
    if (blocked) {
      await pointAndClick(window, notice.getByTestId("error-notice-dismiss"));
    }
    await pointAndClick(window, openSheetBtn);
    const sheet = window.getByTestId("meeting-sheet");
    await expect(sheet).toBeVisible();
    if (!blocked) {
      await pointAndClick(window, notice.getByTestId("error-notice-dismiss"));
    }

    // Wait for fake transcript lines, then stop recording.
    const transcriptLines = sheet.getByTestId("transcript-line");
    await expect(transcriptLines.first()).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, window.getByTestId("meeting-foot-stop"));
    await expect(foot).toHaveAttribute("data-status", "stopped", { timeout: 20_000 });

    // Capture 10.3 stills in Dark 900 EN/ZH and Light 1300 EN.
    await shot(window, "meeting-transcript-en-dark-900");
    const darkTranscriptColors = await sheet.locator(".transcript-page").evaluate((el) => {
      const text = el.querySelector(".transcript-text");
      return {
        pageBg: getComputedStyle(el).backgroundColor,
        textColor: text ? getComputedStyle(text).color : "",
      };
    });
    await setLanguage(window, "zh-CN");
    await shot(window, "meeting-transcript-zh-dark-900");
    await setWindowSize(app, window, 1300, 780);
    await runCommand(window, "appearance.switch", "切换到浅色");
    await shot(window, "meeting-transcript-zh-light-1300");

    // Hide transcript sheet to inspect the missing-AI fill line (10.2).
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
    await expect(sheet).toHaveCount(0);
    const fillLine = window.getByTestId("meeting-fill-line");
    await expect(fillLine).toBeVisible({ timeout: 20_000 });
    await setWindowSize(app, window, 900, 720);
    await shot(window, "meeting-fill-zh-light-900");
    await setLanguage(window, "en");
    await setWindowSize(app, window, 1300, 780);
    await shot(window, "meeting-fill-en-light-1300");
    await runCommand(window, "appearance.switch", "Switch to Dark");
    await shot(window, "meeting-fill-en-dark-1300");

    // Assert 10.1
    expect(overlapNoticeFoot900, "notice must not cover meeting footer at 900px").toBe(false);
    expect(overlapNoticeFoot1300, "notice must not cover meeting footer at 1300px").toBe(false);
    expect(blocked, "notice must not block clicking transcript toggle").toBe(false);

    // Assert 10.3
    const darkBg = parseRgb(darkTranscriptColors.pageBg);
    const darkFg = parseRgb(darkTranscriptColors.textColor);
    expect(darkBg.r, "dark transcript page bg should be dark").toBeLessThanOrEqual(55);
    expect(darkBg.g, "dark transcript page bg should be dark").toBeLessThanOrEqual(55);
    expect(darkBg.b, "dark transcript page bg should be dark").toBeLessThanOrEqual(55);
    expect(darkFg.r, "dark transcript text should be light").toBeGreaterThanOrEqual(180);

    // Assert 10.2: Connect your AI beside missing-AI line, no Retry until AI is set up.
    await expect(fillLine.getByTestId("meeting-fill-connect")).toBeVisible();
    await expect(fillLine.getByTestId("meeting-fill-again")).toHaveCount(0);
    await pointAndClick(window, fillLine.getByTestId("meeting-fill-connect"));
    await expect(window.getByTestId("settings-page-ai")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("settings")).toBeHidden();

    // Once an AI is set up, Retry appears instead of Connect your AI.
    await connectLocalChatModel(window);
    await expect(fillLine.getByTestId("meeting-fill-connect")).toHaveCount(0);
    await expect(fillLine.getByTestId("meeting-fill-again")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("settings: Privacy distinguishes no allowed services from local-only state, Approvals and Meetings disclosures are clear, audio retention has one live line, and Meetings AI rows offer Connect your AI when no AI is set up", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { systemColours: true });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 1300, 780);

    // Privacy: EN Light 1300 (top + lower sections) & EN Dark 900.
    const privacy = await openSettings(window, "privacy");
    const noneRow = privacy.getByTestId("data-flows-none");
    await expect(noneRow).toBeVisible();
    await shot(window, "privacy-en-light-1300");
    const noneTextEn = (await noneRow.textContent()) ?? "";
    const localMovedRow = privacy.getByTestId("local-mode-moved");
    const localValEnOff = await localMovedRow.getByTestId("local-mode-moved-value").count();
    await expect(localMovedRow).not.toContainText("Moved to Settings");
    const approvalsEn = privacy.getByTestId("approvals-settings");
    await expect(approvalsEn.getByTestId("approvals-none")).toHaveText("None changed");
    const meetingsPrivacyEn = privacy.getByTestId("meetings-privacy-note");
    await meetingsPrivacyEn.scrollIntoViewIfNeeded();
    await expect(meetingsPrivacyEn).toContainText("newly confirmed transcript lines");
    await expect(meetingsPrivacyEn).toContainText("Each meeting’s transcriber is told");
    await shot(window, "privacy-lower-en-light-1300");

    // ZH Dark 900 (top + lower sections) & ZH Light 1300.
    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到深色");
    await window.keyboard.press("ControlOrMeta+,");
    const privacyZh = await showSettingsPage(window, "privacy");
    await expect(privacyZh.getByTestId("data-flows-none")).toBeVisible();
    await expect(privacyZh.getByTestId("local-mode-moved")).not.toContainText("已移到");
    await expect(privacyZh.getByTestId("approvals-none")).toHaveText("尚未更改");
    await shot(window, "privacy-zh-dark-900");
    const noneTextZh = (await privacyZh.getByTestId("data-flows-none").textContent()) ?? "";
    const meetingsPrivacyZh = privacyZh.getByTestId("meetings-privacy-note");
    await meetingsPrivacyZh.scrollIntoViewIfNeeded();
    await expect(meetingsPrivacyZh).toContainText("新确认的转写内容");
    await expect(meetingsPrivacyZh).toContainText("每场会议的转写会用到你的名字");
    await shot(window, "privacy-lower-zh-dark-900");

    // Meetings settings: ZH Dark 900 (recording + words + help).
    const meetingsZh = await showSettingsPage(window, "meetings");
    await expect(meetingsZh.getByTestId("meetings-settings")).toBeVisible();
    await expect(meetingsZh.getByTestId("meeting-summary-off")).toHaveText("关闭");
    await expect(meetingsZh.getByTestId("meeting-summary-connect-ai")).toHaveText("连接你的 AI");
    await expect(meetingsZh.getByTestId("meetings-settings")).toContainText(
      "会议进行时由你的 AI 持续更新摘要。",
    );
    await expect(meetingsZh.getByTestId("meetings-settings")).not.toContainText("选择 Claude Code");
    await shot(window, "meetings-settings-zh-dark-900");
    const wordsZh = meetingsZh.getByTestId("meeting-words");
    await wordsZh.scrollIntoViewIfNeeded();
    await expect(wordsZh).toContainText("希望转写稿按你的写法写出的人名和术语。");
    await expect(wordsZh).not.toContainText("每场会议的转写会用到你的名字");
    await shot(window, "meetings-words-zh-dark-900");
    const helpSectionZh = meetingsZh.getByTestId("help-settings");
    await helpSectionZh.scrollIntoViewIfNeeded();
    await shot(window, "meetings-help-zh-dark-900");

    // Meetings settings: EN Dark 900 -> EN Light 1300.
    await window.keyboard.press("Escape");
    await setLanguage(window, "en");
    await window.keyboard.press("ControlOrMeta+,");
    const meetingsEnDark = await showSettingsPage(window, "meetings");
    await expect(meetingsEnDark.getByTestId("meetings-settings")).toBeVisible();
    await shot(window, "meetings-settings-en-dark-900");

    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 1300, 780);
    await runCommand(window, "appearance.switch", "Switch to Light");
    const meetingsEn = await openSettings(window, "meetings");
    const recordingSection = meetingsEn.getByTestId("meetings-settings");
    await expect(recordingSection).toBeVisible();
    await shot(window, "meetings-settings-en-light-1300");
    const wordsEn = meetingsEn.getByTestId("meeting-words");
    await wordsEn.scrollIntoViewIfNeeded();
    await expect(wordsEn).toContainText("Names and terms your transcripts should spell your way.");
    await expect(wordsEn).not.toContainText("Each meeting’s transcriber is told");
    await shot(window, "meetings-words-en-light-1300");
    const helpSectionEn = meetingsEn.getByTestId("help-settings");
    await helpSectionEn.scrollIntoViewIfNeeded();
    await shot(window, "meetings-help-en-light-1300");

    // Assert 11.1
    expect(noneTextEn.trim()).toBe("No services allowed yet");
    expect(noneTextZh.trim()).toBe("尚未允许任何服务");
    expect(localValEnOff, "local-mode row on Privacy should show its current value").toBe(1);
    await window.keyboard.press("Escape");
    const privacyCheck = await openSettings(window, "privacy");
    await expect(privacyCheck.getByTestId("local-mode-moved-value")).toHaveText("Off");
    await window.evaluate(async () => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(true);
    });
    await expect(privacyCheck.getByTestId("local-mode-moved-value")).toHaveText("On");
    await window.evaluate(async () => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(false);
    });
    await expect(privacyCheck.getByTestId("local-mode-moved-value")).toHaveText("Off");

    // Assert Automatic meeting summary (no AI -> Off + Connect your AI) & 11.2 audio retention line.
    await window.keyboard.press("Escape");
    const meetingsCheck = await openSettings(window, "meetings");
    const section = meetingsCheck.getByTestId("meetings-settings");
    await expect(section.getByTestId("meeting-summary-route")).toHaveCount(0);
    await expect(section.getByTestId("meeting-summary-off")).toHaveText("Off");
    await expect(section).toContainText(
      "A summary of the meeting that updates as it goes, written by your AI.",
    );
    await expect(section).not.toContainText("Choose Claude Code or Codex");
    await expect(section).not.toContainText("newly confirmed transcript lines");
    await pointAndClick(window, section.getByTestId("meeting-summary-connect-ai"));
    await expect(window.getByTestId("settings-page-ai")).toBeVisible();
    await showSettingsPage(window, "meetings");

    const offText = (await section.textContent()) ?? "";
    expect(offText).toContain("Audio stays on this computer; deleted within a day.");
    expect(offText).not.toContain("A meeting’s audio is deleted a day after it ends.");
    const audioSwitch = section.getByTestId("meetings-keep-audio");
    await pointAndClick(window, audioSwitch);
    await expect(section).toContainText("Audio stays on this computer until you delete it.");
    await expect(section).not.toContainText("deleted within a day");

    // Assert 11.3: In-call help shows no AI set up with Connect your AI instead of a missing model.
    const help = meetingsCheck.getByTestId("help-settings");
    await help.scrollIntoViewIfNeeded();
    await expect(help.getByTestId("call-help-agent-route")).toHaveCount(0);
    await expect(help.getByTestId("call-help-agent-no-ai")).toContainText("No AI set up yet.");
    const connectBtn = help.getByTestId("call-help-connect-ai");
    await expect(connectBtn).toHaveText("Connect your AI");
    await pointAndClick(window, connectBtn);
    await expect(window.getByTestId("settings-page-ai")).toBeVisible();
  } finally {
    await app.close();
  }
});
