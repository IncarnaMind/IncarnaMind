import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { createFolderTooLong, documentsInAll, openAll } from "./all";
import {
  acceptPlainTextKeys,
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
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`), animations: "disabled" });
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

test("meetings: clean meeting start shows no error, error notices clear recording controls and transcript header, transcript follows theme, and missing-AI fill offers Connect your AI until an AI is set up", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, {
    systemColours: true,
  });
  try {
    await dismissChatSetup(window);
    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到深色");

    // Indexing pauses while recording, so add the document before starting the meeting.
    const sample = join(sources, "Harbour.txt");
    await writeFile(sample, "Morning crossing departs at 07:40.\n");
    await addDocuments(window, [sample]);

    const foot = await recordMeeting(window);
    await expect(foot).toBeVisible();
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    await shot(window, "meeting-live-zh-dark-900");

    await openAll(window);
    await createFolderTooLong(window, documentsInAll(window).first());
    const notice = window.getByTestId("error-notice");
    await expect(notice).toBeVisible();
    await window.keyboard.press("ControlOrMeta+w");
    await expect(foot).toBeVisible();
    await shot(window, "meeting-notice-zh-dark-900");

    const noticeBox900 = await notice.boundingBox();
    const footBox900 = await foot.boundingBox();
    await setWindowSize(app, window, 1300, 780);
    await setLanguage(window, "en");
    await runCommand(window, "appearance.switch", "Switch to Light");
    await shot(window, "meeting-notice-en-light-1300");
    const noticeBox1300 = await notice.boundingBox();
    const footBox1300 = await foot.boundingBox();

    await pointAndClick(window, window.getByTestId("meeting-foot-transcript"));
    const sheet = window.getByTestId("meeting-sheet");
    await expect(sheet).toBeVisible();
    const hideBtn = sheet.getByTestId("meeting-sheet-hide");
    const sheetHead = sheet.locator(".meeting-sheet-head");
    const noticeSheet1300 = await notice.boundingBox();
    const headBox1300 = await sheetHead.boundingBox();
    const hideBox1300 = await hideBtn.boundingBox();

    await setWindowSize(app, window, 900, 720);
    await runCommand(window, "appearance.switch", "Switch to Dark");
    await expect(notice).toBeVisible();
    const noticeSheet900 = await notice.boundingBox();
    const headBox900 = await sheetHead.boundingBox();
    const hideBox900 = await hideBtn.boundingBox();

    expect(
      noticeBox900 !== null && footBox900 !== null && rectsOverlap(noticeBox900, footBox900),
      "notice must not cover meeting footer at 900px",
    ).toBe(false);
    expect(
      noticeBox1300 !== null && footBox1300 !== null && rectsOverlap(noticeBox1300, footBox1300),
      "notice must not cover meeting footer at 1300px",
    ).toBe(false);
    expect(
      noticeSheet1300 !== null &&
        headBox1300 !== null &&
        rectsOverlap(noticeSheet1300, headBox1300),
      "notice must not cover transcript header at 1300px",
    ).toBe(false);
    expect(
      noticeSheet1300 !== null &&
        hideBox1300 !== null &&
        rectsOverlap(noticeSheet1300, hideBox1300),
      "notice must not cover transcript Hide button at 1300px",
    ).toBe(false);
    expect(
      noticeSheet900 !== null && headBox900 !== null && rectsOverlap(noticeSheet900, headBox900),
      "notice must not cover transcript header at 900px",
    ).toBe(false);
    expect(
      noticeSheet900 !== null && hideBox900 !== null && rectsOverlap(noticeSheet900, hideBox900),
      "notice must not cover transcript Hide button at 900px",
    ).toBe(false);

    await pointAndClick(window, hideBtn);
    await expect(sheet).toHaveCount(0);
    await pointAndClick(window, notice.getByTestId("error-notice-dismiss"));
    await pointAndClick(window, window.getByTestId("meeting-foot-transcript"));
    await expect(sheet).toBeVisible();

    const transcriptLines = sheet.getByTestId("transcript-line");
    await expect(transcriptLines.first()).toBeVisible({ timeout: 20_000 });
    await pointAndClick(window, window.getByTestId("meeting-foot-stop"));
    await expect(foot).toHaveAttribute("data-status", "stopped", { timeout: 20_000 });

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

    const darkBg = parseRgb(darkTranscriptColors.pageBg);
    const darkFg = parseRgb(darkTranscriptColors.textColor);
    expect(darkBg.r, "dark transcript page bg should be dark").toBeLessThanOrEqual(55);
    expect(darkBg.g, "dark transcript page bg should be dark").toBeLessThanOrEqual(55);
    expect(darkBg.b, "dark transcript page bg should be dark").toBeLessThanOrEqual(55);
    expect(darkFg.r, "dark transcript text should be light").toBeGreaterThanOrEqual(180);

    await expect(fillLine.getByTestId("meeting-fill-connect")).toBeVisible();
    await expect(fillLine.getByTestId("meeting-fill-again")).toHaveCount(0);
    await pointAndClick(window, fillLine.getByTestId("meeting-fill-connect"));
    await expect(window.getByTestId("settings-page-ai")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(window.getByTestId("settings")).toBeHidden();

    await connectLocalChatModel(window);
    await expect(fillLine.getByTestId("meeting-fill-connect")).toHaveCount(0);
    await expect(fillLine.getByTestId("meeting-fill-again")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("settings: Privacy and Meetings rows, summary consent before save, and unavailable-AI recovery", async () => {
  test.setTimeout(120_000);
  const { app, window } = await launchApp(dataDir, { systemColours: true });
  try {
    await dismissChatSetup(window);
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1300, 780);

    const privacy = await openSettings(window, "privacy");
    const noneRow = privacy.getByTestId("data-flows-none");
    await expect(noneRow).toBeVisible();
    await shot(window, "privacy-en-light-1300");
    const noneTextEn = (await noneRow.textContent()) ?? "";
    const localMovedRow = privacy.getByTestId("local-mode-moved");
    const localValEnOff = await localMovedRow.getByTestId("local-mode-moved-value").count();
    await expect(localMovedRow).not.toContainText("Moved to Settings");
    const meetingsPrivacyEn = privacy.getByTestId("meetings-privacy-note");
    await meetingsPrivacyEn.scrollIntoViewIfNeeded();
    await expect(meetingsPrivacyEn).toContainText("newly confirmed transcript lines");
    await expect(meetingsPrivacyEn).toContainText("Each meeting’s transcriber is told");
    await shot(window, "privacy-lower-en-light-1300");

    await window.keyboard.press("Escape");
    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await runCommand(window, "appearance.switch", "切换到深色");
    await window.keyboard.press("ControlOrMeta+,");
    const privacyZh = await showSettingsPage(window, "privacy");
    await expect(privacyZh.getByTestId("data-flows-none")).toBeVisible();
    await expect(privacyZh.getByTestId("local-mode-moved")).not.toContainText("已移到");
    await shot(window, "privacy-zh-dark-900");
    const noneTextZh = (await privacyZh.getByTestId("data-flows-none").textContent()) ?? "";
    const meetingsPrivacyZh = privacyZh.getByTestId("meetings-privacy-note");
    await meetingsPrivacyZh.scrollIntoViewIfNeeded();
    await expect(meetingsPrivacyZh).toContainText("新确认的转写内容");
    await expect(meetingsPrivacyZh).toContainText("每场会议的转写会用到你的名字");
    await shot(window, "privacy-lower-zh-dark-900");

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
    await expect(privacyCheck.getByTestId("meetings-privacy-note")).not.toContainText(
      "A cloud service you transcribe with gets them with the audio.",
    );
    await window.evaluate(async () => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.setLocalOnly(false);
    });
    await expect(privacyCheck.getByTestId("local-mode-moved-value")).toHaveText("Off");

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
    expect(offText).toContain(
      "Off: new recordings stay on this computer and are deleted a day after the meeting ends.",
    );
    expect(offText).not.toContain("A meeting’s audio is deleted a day after it ends.");
    const audioSwitch = section.getByTestId("meetings-keep-audio");
    await pointAndClick(window, audioSwitch);
    await expect(section).toContainText(
      "On: new recordings stay on this computer until you delete them.",
    );
    await expect(section).not.toContainText("deleted a day after the meeting ends");
    await pointAndClick(window, audioSwitch);
    await expect(section).toContainText(
      "Off: new recordings stay on this computer and are deleted a day after the meeting ends.",
    );

    const help = meetingsCheck.getByTestId("help-settings");
    await help.scrollIntoViewIfNeeded();
    await expect(help.getByTestId("call-help-agent-route")).toHaveCount(0);
    await expect(help.getByTestId("call-help-agent-no-ai")).toContainText("No AI set up yet.");
    const connectBtn = help.getByTestId("call-help-connect-ai");
    await expect(connectBtn).toHaveText("Connect your AI");
    await pointAndClick(window, connectBtn);
    await expect(window.getByTestId("settings-page-ai")).toBeVisible();

    const claudeId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await bridge.setAgentsEnabled(true);
      const connected = await bridge.connectAgent({ name: "Claude Code", client: "claude-code" });
      return connected.pairing.id;
    });
    const meetingsConnected = await showSettingsPage(window, "meetings");
    await meetingsConnected.getByTestId("meetings-settings").scrollIntoViewIfNeeded();
    const route = meetingsConnected.getByTestId("meeting-summary-route");
    await expect(route).toBeEnabled();
    await expect(route.locator(`option[value="${claudeId}"]`)).toHaveText("Claude Code");

    await route.selectOption(claudeId);
    const consent = meetingsConnected.getByTestId("meeting-summary-consent");
    await expect(consent).toBeVisible();
    await expect(consent).toContainText("Claude Code receives newly confirmed transcript lines");
    await shot(window, "meetings-summary-consent-en-light-1300");

    const beforeAllow = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getSettings()).device;
    });
    expect(beforeAllow.meetingSummaryRoute).toBeNull();
    expect(beforeAllow.meetingNotesAgentId).toBeNull();

    const setAppearance = (appearance: "light" | "dark") =>
      window.evaluate(async (value) => {
        document.documentElement.dataset.theme = value;
        await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.updateSettings({
          device: { appearance: value },
        });
      }, appearance);
    await setWindowSize(app, window, 900, 720);
    await setAppearance("dark");
    await meetingsConnected.getByTestId("meetings-settings").scrollIntoViewIfNeeded();
    await expect(consent).toBeVisible();
    await shot(window, "meetings-summary-consent-en-dark-900");

    await setLanguage(window, "zh-CN");
    await expect(consent).toContainText("Claude Code 会收到新确认的转写内容");
    await shot(window, "meetings-summary-consent-zh-dark-900");

    await setWindowSize(app, window, 1300, 780);
    await setAppearance("light");
    await shot(window, "meetings-summary-consent-zh-light-1300");

    await pointAndClick(window, meetingsConnected.getByTestId("meeting-summary-cancel"));
    await expect(consent).toHaveCount(0);
    await expect(route).toHaveValue("");
    const afterCancel = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.getSettings()).device;
    });
    expect(afterCancel.meetingSummaryRoute).toBeNull();
    expect(afterCancel.meetingNotesAgentId).toBeNull();

    await setLanguage(window, "en");
    await route.selectOption(claudeId);
    await pointAndClick(window, meetingsConnected.getByTestId("meeting-summary-allow"));
    await expect(consent).toHaveCount(0);
    await expect
      .poll(async () =>
        window.evaluate(async () => {
          const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const device = (await bridge.getSettings()).device;
          return {
            summary: device.meetingSummaryRoute,
            notes: device.meetingNotesAgentId,
          };
        }),
      )
      .toEqual({ summary: claudeId, notes: claudeId });

    await window.evaluate(async (id) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.disconnectAgent(id);
    }, claudeId);
    await expect(meetingsConnected.getByTestId("meeting-summary-unavailable")).toHaveText(
      "Claude Code isn’t connected.",
    );
    const notesAgentSelect = meetingsConnected.getByLabel("AI for meeting notes");
    await expect(notesAgentSelect).toContainText("Claude Code (not connected)");
    await expect(notesAgentSelect.locator(`option[value="${claudeId}"]`)).toBeDisabled();
    await expect(meetingsConnected.getByTestId("meeting-notes-agent-connect-ai")).toBeVisible();
    await expect(meetingsConnected.getByTestId("meeting-summary-connect-ai")).toBeVisible();
    await expect(meetingsConnected.getByTestId("meeting-summary-route")).toHaveCount(0);
    await shot(window, "meetings-summary-unavailable-en-light-1300");

    await setWindowSize(app, window, 900, 720);
    await setLanguage(window, "zh-CN");
    await setAppearance("dark");
    await expect(meetingsConnected.getByTestId("meeting-summary-unavailable")).toHaveText(
      "Claude Code 未连接。",
    );
    await expect(meetingsConnected.getByLabel("整理会议笔记的 AI")).toContainText(
      "Claude Code（未连接）",
    );
    await shot(window, "meetings-summary-unavailable-zh-dark-900");

    // Each way to connect one opens Settings › AI, also beside the AIs still connected.
    const opensAi = async (button: string) => {
      await pointAndClick(window, meetingsConnected.getByTestId(button));
      await expect(window.getByTestId("settings-page-ai")).toBeVisible();
      await showSettingsPage(window, "meetings");
    };
    await opensAi("meeting-notes-agent-connect-ai");
    await opensAi("meeting-summary-connect-ai");
    const codexId = await window.evaluate(async () => {
      const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await bridge.connectAgent({ name: "Codex", client: "codex" })).pairing.id;
    });
    await expect(meetingsConnected.getByTestId("meeting-summary-route")).toBeVisible();
    await opensAi("meeting-summary-connect-ai");
    await window.evaluate(async (id) => {
      await (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.disconnectAgent(id);
    }, codexId);
    await pointAndClick(window, meetingsConnected.getByTestId("meeting-summary-turn-off"));
    await expect(meetingsConnected.getByTestId("meeting-summary-unavailable")).toHaveCount(0);
    await expect(meetingsConnected.getByTestId("meeting-summary-off")).toBeVisible();
  } finally {
    await app.close();
  }
});
