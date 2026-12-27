import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import {
  capture,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  launchApp,
  openMeetingSheet,
  panelOf,
  pointAndClick,
  pressToClose,
  recordMeeting,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  transcriptSaved,
} from "./app";

/*
 * A call from its settings to its Transcript, each of the smaller controls pressed as a person
 * would and looked at for what it did (#332), at the width of a small laptop. It records with the
 * fake microphone, and the one window it reads is a page of the test's own.
 */

const SHARED = `<!doctype html><title>Pricing deck</title>
<body style="font: 40px sans-serif; padding: 60px">Enterprise plan: $45 per seat a month</body>`;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

const theMeeting = async (window: Page) =>
  (await coreOf(window)).evaluate(async (core) => (await core.listMeetings())[0] ?? null);
for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=the first recording's ×, a shared window chosen, read and stopped, Mark, the templates, the Transcript beside, its line added and its details from ⌘K, and the floating panel's × and Stop; fails_when=a press does nothing, × records, Cancel reads a window, or the details stay out of sight.
  test(`a call's sheet, shared window, templates, Transcript and floating panel (${language})`, async () => {
    test.setTimeout(150_000);
    const page = join(sources, "deck.html");
    await writeFile(page, SHARED);
    const { app, window } = await launchApp(dataDir, { sharedWindow: page });
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);

      // The first recording's sheet: × records nothing.
      await window.getByTestId("plus-menu").click();
      await window.getByTestId("plus-record-meeting").click();
      const first = window.getByTestId("first-recording");
      await expect(first).toBeVisible();
      await capture(window, `first-recording-${language}`);
      await pointAndClick(window, first.getByRole("button", { name: t("meetings.foot.tipClose") }));
      await expect(first).toBeHidden();
      expect(await theMeeting(window)).toBeNull();
      const control = await recordMeeting(window);

      // It asks once about a shared screen: refused, the sheet's own button still offers it.
      const line = window.getByTestId("meeting-screen-line");
      const picker = window.getByTestId("screen-picker");
      await expect(line).toHaveAttribute("data-state", "ask");
      await capture(window, `shared-screen-asked-${language}`);
      await pointAndClick(window, line.getByTestId("meeting-screen-choose"));
      await expect(picker.getByTestId("screen-picker-window")).toHaveText("Pricing deck");
      await capture(window, `window-picker-${language}`);
      await pointAndClick(
        window,
        picker.getByRole("button", { name: t("meetings.screen.picker.cancel") }),
      );
      await expect(picker).toBeHidden();
      await pointAndClick(window, line.getByTestId("meeting-screen-decline"));
      await expect(line).toHaveCount(0);

      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-screen"));
      const choice = picker.getByTestId("screen-picker-window");
      await pointAndClick(window, choice);
      await expect(choice.getByRole("radio")).toBeChecked();
      await pointAndClick(window, picker.getByTestId("screen-picker-read"));
      await expect(picker).toBeHidden();
      await expect(line).toHaveAttribute("data-state", "reading");
      await expect(line).toContainText("Pricing deck");
      await capture(window, `window-read-${language}`);
      await pointAndClick(window, line.getByTestId("meeting-screen-stop"));
      await expect(line).toHaveCount(0);

      // Mark leaves an empty line with the call's time in the notes.
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-mark"));
      const notes = window.getByTestId("mind-editor");
      await expect(notes.locator("li p[data-meeting-time]")).toHaveCount(1);

      for (const [template, name] of [
        ["sales", "meetings.template.sales"],
        ["team", "meetings.template.team"],
        ["none", "meetings.template.none"],
      ] as const) {
        const label = t("meetings.template.command", { name: t(name) });
        await runCommand(window, `meeting.template-${template}`, label);
        const wanted = template === "none" ? null : template;
        await expect.poll(async () => (await theMeeting(window))?.helpTemplate).toBe(wanted);
      }

      // The recording details show wherever they are asked from, the sheet up or down.
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
      await expect(sheet).toBeHidden();
      await runCommand(window, "meeting.details", t("meetings.health.show"));
      await expect(sheet.getByTestId("meeting-details")).toBeVisible();
      // Every line of them, however many words the call has said.
      await expect(sheet.getByTestId("meeting-details-line").last()).toBeInViewport({ ratio: 1 });
      await capture(window, `recording-details-${language}`);
      await runCommand(window, "meeting.details", t("meetings.health.hide"));
      await expect(sheet.getByTestId("meeting-details")).toHaveCount(0);

      await firstTranscriptLine(window);
      await runCommand(window, "meeting.transcriptBeside", t("meetings.views.besideCommand"));
      const transcript = window.getByTestId("viewer-transcript");
      await expect(transcript).toBeVisible();
      const viewer = window.getByTestId("viewer").last();
      await pointAndClick(window, viewer.getByTestId("transcript-find-button"));
      await expect(window.getByTestId("transcript-find-field")).toBeFocused();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("transcript-find-bar")).toHaveCount(0);
      await expect
        .poll(() => transcript.evaluate((each) => each.scrollHeight > each.clientHeight + 1), {
          timeout: 30_000,
        })
        .toBe(true);
      await transcript.hover();
      await window.mouse.wheel(0, -5000);
      await expect.poll(() => transcript.evaluate((each) => each.scrollTop)).toBe(0);
      const firstLine = transcript.getByTestId("transcript-line").first();
      await pointAndClick(window, firstLine);
      await expect(firstLine).toBeFocused();
      await runCommand(window, "meeting.addLine", t("meetings.command.addLine"));
      await expect(window.getByTestId("transcript-added")).toBeVisible();
      await expect(notes.getByTestId("citation")).toHaveCount(1);

      // The floating panel closes by its ×, and folded, its level bars stop the call.
      let panel = await panelOf(app);
      await pressToClose(panel, panel.getByTestId("panel-close"));
      await runCommand(window, "meeting.panel", t("meetings.callHelp.show"));
      panel = await panelOf(app);
      await pointAndClick(panel, panel.getByTestId("panel-collapse"));
      await pointAndClick(panel, panel.getByTestId("panel-pill").getByTestId("level-stop"));
      await expect.poll(async () => (await theMeeting(window))?.status).toBe("stopped");
      await transcriptSaved(window);
      await expect(control).toHaveCount(1);
    } finally {
      await app.close();
    }
  });
}
