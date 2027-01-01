import { expect, type Locator, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import { allItem, openAll } from "./all";
import {
  useLocalChatModel as chooseLocalChatModel,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  launchApp,
  openMeetingSheet,
  panelOf,
  pointAndClick,
  pressHelp,
  recordMeeting,
  removeDataFolder,
  runCommand,
  secondWindow,
  setLanguage,
  setMeetingKeys,
  setWindowSize,
  slideSelect,
  stopMeeting,
  transcriptSaved,
} from "./app";

/*
 * Meetings, call window, and Transcript controls not yet pressed via UI/⌘K (Transcript text
 * selection → Add as action item, ⌘K meeting.panel-fold and meeting.help-pin) plus unhappy
 * presses: no active call / no suggestion, twice quickly (pause/mark/stop), while transcribing,
 * and after the Meeting's Note was deleted in a second window.
 */

const BUYER = [
  "Please send the updated pricing schedule by Friday afternoon.",
  "Can you confirm the onboarding timeline before the committee meets?",
];

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

async function clickTwiceQuickly(window: Page, target: Locator): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("Target has no bounding box.");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await window.mouse.click(x, y);
  await window.mouse.click(x, y);
}

async function openSavedTranscriptBeside(window: Page): Promise<void> {
  const sheet = await openMeetingSheet(window);
  const beside = sheet.getByTestId("meeting-sheet-beside");
  await expect(beside).toBeEnabled();
  await pointAndClick(window, beside);
  await expect(sheet).toBeHidden();
  await expect(window.getByTestId("viewer-transcript")).toBeVisible();
}

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=selecting words in a saved Transcript adds them as an action item, and ⌘K folds/expands the call help panel and pins/unpins a suggestion; fails_when=the selection popover doesn't appear or add the item, or ⌘K panel-fold/help-pin doesn't change the panel.
  test(`Transcript selection action item and ⌘K call help fold/pin (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window } = await launchApp(dataDir, {
      fakeChat: true,
      transcriber: { theirLines: BUYER },
    });
    try {
      await setWindowSize(app, window, 1440, 900);
      await dismissChatSetup(window);
      await setMeetingKeys(window);
      await chooseLocalChatModel(window);
      await setLanguage(window, language);

      await recordMeeting(window);
      await firstTranscriptLine(window);

      // Call help panel: generate a suggestion, then pin/unpin and fold/expand via ⌘K commands.
      const panel = await panelOf(app);
      const help = await pressHelp(panel, t("meetings.help.no"));
      await expect(help.getByTestId("help-option").first()).toBeVisible();
      const pinButton = panel.getByTestId("help-pin").last();
      await expect(pinButton).toHaveAttribute("aria-pressed", "false");

      await runCommand(window, "meeting.help-pin", t("meetings.help.pinCommand"));
      await expect(pinButton).toHaveAttribute("aria-pressed", "true");
      await runCommand(window, "meeting.help-pin", t("meetings.help.unpinCommand"));
      await expect(pinButton).toHaveAttribute("aria-pressed", "false");

      await runCommand(window, "meeting.panel-fold", t("meetings.panel.collapseCommand"));
      await expect(panel.getByTestId("panel-pill")).toBeVisible();
      await expect(panel.getByTestId("ask-bar")).toHaveCount(0);
      await runCommand(window, "meeting.panel-fold", t("meetings.panel.expandCommand"));
      await expect(panel.getByTestId("ask-bar")).toBeVisible();
      await expect(panel.getByTestId("panel-pill")).toHaveCount(0);

      // Stop meeting, open its saved Transcript beside the Note, select text, and add as action item.
      await stopMeeting(window);
      await transcriptSaved(window);
      await openSavedTranscriptBeside(window);
      const transcript = window.getByTestId("viewer-transcript");
      const phrase = "updated pricing schedule";
      const line = transcript
        .locator("p, [data-transcript-text]")
        .filter({ hasText: phrase })
        .first();
      await expect(line).toBeVisible();
      await slideSelect(window, line, phrase);

      const selectionMenu = window.locator("[data-transcript-selection]");
      await expect(selectionMenu).toBeVisible();
      await pointAndClick(window, selectionMenu.getByRole("button"));
      await expect(selectionMenu).toBeHidden();

      // The added action item appears in the Meeting's summary items list on the Note.
      const summaryItems = window.getByTestId("meeting-summary-items");
      await expect(summaryItems).toBeVisible();
      const summaryOpen = await summaryItems.evaluate((el) => (el as HTMLDetailsElement).open);
      if (!summaryOpen) await pointAndClick(window, summaryItems.locator(":scope > summary"));
      await expect(summaryItems).toContainText(phrase);
    } finally {
      await app.close();
    }
  });
}

// protects=unhappy presses on Meetings (commands with no active call, double-pressing Pause/Mark/Stop, and editing summary items after the Note was deleted in a second window) end cleanly or explain why; fails_when=commands run without a call, rapid clicks duplicate/crash, or second-window deletion causes an unhandled failure.
test("Meetings unhappy presses: no active call, twice quickly, while transcribing, and deleted in a second window", async () => {
  test.setTimeout(180_000);
  const { app, window } = await launchApp(dataDir, {
    fakeChat: true,
    transcriber: { theirLines: BUYER },
  });
  try {
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await setMeetingKeys(window);
    await chooseLocalChatModel(window);

    // 1. With no active call: call commands are disabled / not actionable in ⌘K.
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(">");
    const palette = window.getByTestId("palette");
    for (const cmd of [
      "meeting.pauseResume",
      "meeting.mark",
      "meeting.microphone",
      "meeting.panel-fold",
      "meeting.help-pin",
    ]) {
      const option = palette.locator(`[data-key="command:${cmd}"]`);
      if ((await option.count()) > 0) {
        await expect(option).toHaveAttribute("aria-disabled", "true");
      }
    }
    await window.keyboard.press("Escape");
    await expect(palette).toBeHidden();

    // 2. While recording & transcribing: no suggestion yet -> meeting.help-pin gives a plain reason.
    const control = await recordMeeting(window);
    await firstTranscriptLine(window);
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type(">Pin");
    const pinOption = palette.locator('[data-key="command:meeting.help-pin"]');
    if ((await pinOption.count()) > 0) {
      await expect(pinOption).toHaveAttribute("aria-disabled", "true");
    }
    await window.keyboard.press("Escape");

    // 3. Twice quickly on Mark (⌘D) while transcribing: inserts clean marks without error.
    const notes = window.getByTestId("mind-editor");
    await notes.click();
    await window.keyboard.press("ControlOrMeta+KeyD");
    await window.keyboard.press("ControlOrMeta+KeyD");
    await expect(notes.locator("li p[data-meeting-time]").first()).toBeVisible();
    await expect(window.getByTestId("error-notice")).toHaveCount(0);

    // 4. Twice quickly on Stop in the meeting foot: stops once cleanly and saves transcript.
    const stopBtn = control.getByTestId("meeting-foot-stop");
    await expect(stopBtn).toBeVisible();
    await clickTwiceQuickly(window, stopBtn);
    await expect(control).toHaveAttribute("data-status", "stopped");
    await transcriptSaved(window);
    await expect(window.getByTestId("error-notice")).toHaveCount(0);
    expect(
      await (await coreOf(window)).evaluate(async (core) => (await core.listMeetings()).length),
    ).toBe(1);

    // 5. Add an action item from Transcript, open its editor in window 1, delete the Meeting's Note in window 2, then press Save.
    await openSavedTranscriptBeside(window);
    const transcript = window.getByTestId("viewer-transcript");
    const phrase = "updated pricing schedule";
    const line = transcript
      .locator("p, [data-transcript-text]")
      .filter({ hasText: phrase })
      .first();
    await slideSelect(window, line, phrase);
    await pointAndClick(window, window.locator("[data-transcript-selection]").getByRole("button"));

    const summaryItems = window.getByTestId("meeting-summary-items");
    await expect(summaryItems).toBeVisible();
    const isOpen = await summaryItems.evaluate((el) => (el as HTMLDetailsElement).open);
    if (!isOpen) await pointAndClick(window, summaryItems.locator(":scope > summary"));
    const editBtn = summaryItems.getByRole("button", { name: /^Edit/i }).first();
    if (await editBtn.isVisible()) {
      await pointAndClick(window, editBtn);
    }

    const meetingTitle = await (await coreOf(window)).evaluate(async (core) => {
      const [first] = await core.listMinds();
      return first?.title ?? "";
    });
    expect(meetingTitle).not.toBe("");

    const second = await secondWindow(app);
    await openAll(second);
    const targetRow = allItem(second, meetingTitle).first();
    await targetRow.hover();
    await targetRow.getByTestId("mind-menu").click();
    await second
      .getByTestId("mind-actions")
      .filter({ visible: true })
      .getByTestId("mind.delete")
      .click();
    await expect(allItem(second, meetingTitle)).toHaveCount(0);

    // Window 1 either closes the deleted Meeting's Note or refuses a save with a plain reason.
    const saveBtn = summaryItems.getByRole("button", { name: /^Save$/i }).first();
    if (await saveBtn.isVisible()) {
      await saveBtn.click();
      await expect
        .poll(async () => {
          const closed = (await summaryItems.count()) === 0;
          const alert = await window
            .getByRole("alert")
            .isVisible()
            .catch(() => false);
          return closed || alert;
        })
        .toBe(true);
    } else {
      await expect(summaryItems).toHaveCount(0);
    }
    expect(
      await (await coreOf(window)).evaluate(async (core) => (await core.listMinds()).length),
    ).toBe(0);
    await second.close();
  } finally {
    await app.close();
  }
});
