import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { SystemCalendarEvent } from "../src/core/adapters";
import { translate } from "../src/shared/i18n";
import type { MessageKey, MessageParams } from "../src/shared/i18n/types";
import {
  addDocuments,
  capture,
  catchCopies,
  confirmFirstRecording,
  copied,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  frontMindName,
  interceptSkillPicker,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  removeDataFolder,
  runCommand,
  setLanguage,
  setWindowSize,
  showSettingsPage,
  stopMeeting,
  transcriptSaved,
} from "./app";

/*
 * What a User sets before a meeting, each of the smaller controls pressed as a person would and
 * looked at for what it did (#332), at the width of a small laptop: the calendars behind Coming
 * up, the switches of Settings › Meetings and the meeting templates.
 */

const HOUR = 3_600_000;

const BOARD = `---
name: harbour-board
description: Harbour boards
metadata:
  incarnamind-kind: meeting-template
---

Record the resolutions.
`;

let dataDir: string;
let sources: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
  sources = await createDataFolder();
});
test.afterEach(async () => {
  for (const dir of [dataDir, sources]) await removeDataFolder(dir);
});

const event = (calendarId: string, title: string, inHours: number): SystemCalendarEvent => ({
  calendarId,
  id: title,
  externalId: title,
  occurrence: null,
  title,
  start: new Date(Date.now() + inHours * HOUR).toISOString(),
  end: new Date(Date.now() + (inHours + 1) * HOUR).toISOString(),
  allDay: false,
  status: "confirmed",
  organizer: null,
  attendees: [],
  url: null,
  notes: null,
  location: null,
});

const deviceSettings = async (window: Page) =>
  (await coreOf(window)).evaluate(async (core) => (await core.getSettings()).device);

for (const language of ["en", "zh-CN"] as const) {
  const t = (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  // protects=a calendar connected from Home, one of its calendars left out, its meetings from ⌘K, and Disconnect with Undo; fails_when=a press does nothing, the wrong calendar is left out, or Undo doesn't bring it back.
  test(`the calendars behind Coming up, from Home, Settings and ⌘K (${language})`, async () => {
    const { app, window } = await launchApp(dataDir, {
      systemCalendar: {
        access: "not-asked",
        answer: "allowed",
        calendars: [
          { id: "home", title: "Home", source: "iCloud", kind: "caldav" },
          { id: "work", title: "Work", source: "iCloud", kind: "caldav" },
        ],
        events: [event("home", "Dentist", 1), event("work", "Design review", 2)],
      },
    });
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);

      await pointAndClick(window, window.getByTestId("sidebar-home"));
      const comingUp = window.getByTestId("home-coming-up");
      const titles = comingUp.getByTestId("home-meeting-title");
      await expect(comingUp.getByTestId("home-coming-up-none")).toBeVisible();
      await pointAndClick(window, comingUp.getByTestId("calendar-connect-menu"));
      const choices = window.getByTestId("calendar-connect-choice");
      await expect(choices).toHaveCount(1);
      await capture(window, `connect-calendar-menu-${language}`);
      await pointAndClick(window, choices);
      await expect(titles).toHaveText(["Dentist", "Design review"]);
      await capture(window, `coming-up-${language}`);

      // One of the account's calendars left out, and Undo at its own section.
      await runCommand(window, "calendars.choose", t("comingUp.command.choose"));
      const settings = window.getByTestId("settings");
      const calendars = settings.getByTestId("calendar-settings");
      const detail = calendars.getByTestId("calendar-account-detail");
      await expect(detail).toHaveText(t("calendars.counted.mac", { counted: 2, total: 2 }));
      await pointAndClick(window, calendars.getByTestId("calendar-choose"));
      const home = calendars.getByTestId("calendar-choice").filter({ hasText: "Home" });
      await expect(home).toHaveAttribute("aria-checked", "true");
      await capture(window, `choose-calendars-${language}`);
      await pointAndClick(window, home);
      await expect(home).toHaveAttribute("aria-checked", "false");
      await expect(detail).toHaveText(t("calendars.counted.mac", { counted: 1, total: 2 }));
      await window.keyboard.press("Escape");
      await expect(home).toHaveCount(0);
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await expect(titles).toHaveText(["Design review"]);

      // ⌘K takes notes for the meeting it names.
      await runCommand(window, "comingUp.takeNotes1", "Design review");
      await expect(window.locator('[data-testid="event-bar"]:visible')).toBeVisible();
      await expect(window.locator('[data-testid="mind-tab"][aria-selected="true"]')).toContainText(
        "Design review",
      );

      await runCommand(window, "calendars.choose", t("comingUp.command.choose"));
      await pointAndClick(window, calendars.getByTestId("calendar-disconnect"));
      await expect(calendars.getByTestId("calendar-account")).toHaveCount(0);
      const undone = calendars.getByTestId("undo-message");
      await expect(undone).toContainText(
        t("calendars.disconnected", { service: t("calendars.service.mac") }),
      );
      await capture(window, `calendar-disconnected-${language}`);
      await pointAndClick(window, calendars.getByTestId("undo-action"));
      await expect(calendars.getByTestId("calendar-account")).toHaveCount(1);
      await pointAndClick(window, calendars.getByTestId("calendar-disconnect"));
      await expect(calendars.getByTestId("calendar-account")).toHaveCount(0);
      await window.keyboard.press("Escape");
      await expect(settings).toBeHidden();
      await runCommand(window, "calendars.connect", t("comingUp.command.connect"));
      await expect(calendars.getByTestId("calendar-connect-row")).toBeInViewport();
    } finally {
      await app.close();
    }
  });

  // protects=with no AI, an event's Note finds the file its title names, says an AI is needed and opens its settings, drops the brief, and offers the invited person as a line's speaker; fails_when=a press does nothing, the brief comes back, or the line keeps "Them".
  test(`a meeting from the calendar, its brief and its speakers (${language})`, async () => {
    test.setTimeout(150_000);
    const title = "Harbour lease";
    const call = event("work", title, 0.03);
    const { app, window } = await launchApp(dataDir, {
      systemCalendar: {
        access: "allowed",
        calendars: [{ id: "work", title: "Work", source: "iCloud", kind: "caldav" }],
        events: [
          {
            ...call,
            attendees: [
              { name: "Dana Lee", email: "dana@example.test", self: false, status: "accepted" },
            ],
          },
        ],
      },
    });
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const file = join(sources, `${title}.txt`);
      await writeFile(file, "The lease runs for five years.\n");
      await addDocuments(window, [file]);
      const core = await coreOf(window);
      await core.evaluate(async (bridge) => {
        await bridge.updateSettings({ device: { meetingNoticeAccepted: true } });
        await bridge.connectCalendar("mac");
      });
      await pointAndClick(window, window.getByTestId("sidebar-home"));
      const row = window.getByTestId("home-meeting").filter({ hasText: title });
      await pointAndClick(window, row.getByTestId("home-take-notes"));
      const bar = window.getByTestId("event-bar");
      await expect(bar).toBeVisible();
      await core.evaluate(async (bridge, name) => {
        const mind = (await bridge.listMinds()).find((each) => each.title === name);
        const document = (await bridge.listDocuments()).find((each) => each.name === name);
        if (!mind || !document) throw new Error("No Note or no file.");
        const folder = await bridge.createLibraryGroup({ name: "Harbour", description: "" });
        await bridge.moveToFolder({
          mindIds: [mind.id],
          documentIds: [document.id],
          folderId: folder.id,
        });
      }, title);

      const named = (key: MessageKey) => bar.getByRole("button", { name: t(key), exact: true });
      await pointAndClick(window, named("meetings.brief.title"));
      await capture(window, `brief-needs-ai-${language}`);
      await pointAndClick(window, bar.getByTestId("meeting-brief-connect-ai"));
      await expect(window.getByTestId("settings-page-ai")).toBeVisible();
      await window.keyboard.press("Escape");
      await expect(window.getByTestId("settings")).toBeHidden();
      await pointAndClick(window, named("meetings.brief.readInvite"));
      const brief = window.getByTestId("meeting-brief");
      await expect(brief).toContainText(t("meetings.brief.inInvite"));
      await expect(brief.getByRole("button", { name: title })).toBeVisible();
      await capture(window, `brief-found-${language}`);
      await pointAndClick(window, named("meetings.brief.dismiss"));
      await expect(brief).toHaveCount(0);

      await pointAndClick(window, bar.getByTestId("event-bar-record"));
      const control = window.getByTestId("meeting-foot");
      await expect(control).toHaveAttribute("data-status", "recording");
      const lines = async () =>
        core.evaluate(async (bridge) => (await bridge.listMeetings())[0]?.transcript?.lines ?? 0);
      await expect.poll(lines, { timeout: 30_000 }).toBeGreaterThanOrEqual(6);
      await stopMeeting(window);
      await transcriptSaved(window);
      const sheet = await openMeetingSheet(window);
      const speakers = sheet.getByTestId("transcript-speaker");
      const them = speakers.getByText(t("transcript.speaker.them"), { exact: true }).first();
      await expect(them).toBeVisible();
      const before = await speakers.allInnerTexts();
      await pointAndClick(window, them);
      const menu = window.locator('[data-testid="speaker-menu"]:popover-open');
      const invited = menu.getByTestId("speaker-invitee");
      await expect(invited).toHaveText("Dana Lee");
      await capture(window, `speaker-invited-${language}`);
      await pointAndClick(window, invited);
      await expect(menu).toHaveCount(0);
      const at = before.indexOf(t("transcript.speaker.them"));
      await expect(speakers.nth(at)).toHaveText("Dana Lee");
    } finally {
      await app.close();
    }
  });

  // protects=a recording that couldn't start leaves its block in the Note: why, what is recorded, the notice to send, Start recording, and × that keeps the Note; fails_when=the reason isn't said, a press does nothing, or × loses the Note.
  test(`a recording that couldn't start is started again, or left for a note (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    const capturing = (works: boolean) =>
      app.evaluate((_electron, works) => {
        const { incarnamindFakeAudio: fake } = globalThis as unknown as {
          incarnamindFakeAudio: { start?: unknown };
        };
        // Its own start is the object's: a start that fails stands before it until it is taken away.
        const held = fake as { start?: unknown; works?: unknown };
        held.works ??= held.start;
        held.start = works
          ? held.works
          : () => {
              throw new Error("The sound device didn't open.");
            };
      }, works);
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await catchCopies(window);
      await capturing(false);
      await runCommand(window, "meeting.record", t("meetings.record"));
      await confirmFirstRecording(window);
      const block = window.getByTestId("meeting-start");
      await expect(block.getByTestId("meeting-start-problem")).not.toHaveText("");
      await capture(window, `meeting-not-started-${language}`);
      await pointAndClick(window, block.getByTestId("meeting-start-copy-notice"));
      await expect(block.getByRole("status")).toHaveText(t("meetings.start.copied"));
      expect(await copied(window)).toBe(
        `${t("meetings.start.noticeText")} ${t("meetings.start.noticeText.screen")}`,
      );
      await block.getByTestId("meeting-start-audio").selectOption("me");
      await capturing(true);
      await pointAndClick(window, block.getByTestId("meeting-start-record"));
      await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
      await expect(block).toHaveCount(0);
      const meetings = async () =>
        (await coreOf(window)).evaluate(async (core) =>
          (await core.listMeetings()).map(({ status, systemAudio }) => ({ status, systemAudio })),
        );
      expect(await meetings()).toEqual([{ status: "recording", systemAudio: false }]);
      await stopMeeting(window);

      await capturing(false);
      await runCommand(window, "meeting.record", t("meetings.record"));
      await expect(block).toBeVisible();
      const name = await frontMindName(window).innerText();
      await pointAndClick(window, block.getByTestId("meeting-start-dismiss"));
      await expect(block).toHaveCount(0);
      await expect(frontMindName(window)).toHaveText(name);
      expect(await meetings()).toHaveLength(1);
      await window.keyboard.type("Berth nine");
      await expect(window.getByText("Berth nine", { exact: true })).toBeVisible();
      await capture(window, `meeting-left-for-a-note-${language}`);
    } finally {
      await app.close();
    }
  });

  // protects=the switches and the number of Settings › Meetings are kept, and the templates' folder import, its Cancel, its reason, filling and Restore do what they say; fails_when=a setting isn't kept, Cancel imports, or a removed template stays gone.
  test(`Settings › Meetings: its switches, the pictures of a meeting and the templates (${language})`, async () => {
    const { app, window } = await launchApp(dataDir);
    try {
      await setWindowSize(app, window, 1024, 700);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await pointAndClick(
        window,
        window.getByTestId("sidebar-footer").getByRole("button", { name: t("sidebar.settings") }),
      );
      const page = await showSettingsPage(window, "meetings");

      const { meetingScreenAsk, meetingPanel } = await deviceSettings(window);
      const screen = page.getByTestId("meetings-screen-ask");
      await pointAndClick(window, screen);
      await expect
        .poll(async () => (await deviceSettings(window)).meetingScreenAsk)
        .toBe(!meetingScreenAsk);
      await expect(screen).toHaveAttribute("aria-checked", `${!meetingScreenAsk}`);
      const panel = page.getByTestId("help-panel-setting");
      await pointAndClick(window, panel);
      await expect
        .poll(async () => (await deviceSettings(window)).meetingPanel)
        .toBe(!meetingPanel);
      await expect(panel).toHaveAttribute("aria-checked", `${!meetingPanel}`);

      const pictures = page.getByLabel(t("meetings.settings.pictureLimit"));
      await pictures.fill("12");
      await pictures.press("Tab");
      const limit = async () => (await deviceSettings(window)).meetingScreenPictureLimit;
      await expect.poll(limit).toBe(12);
      await pictures.fill("-3");
      await pictures.press("Tab");
      await expect(pictures).toHaveValue("12");
      expect(await limit()).toBe(12);
      await capture(window, `meeting-settings-${language}`);

      // A template from a folder: looked at and left, then a folder with none says why.
      await pointAndClick(window, page.getByTestId("meeting-templates-disclosure"));
      const section = page.getByTestId("skills-meetings");
      const templates = section.getByTestId("skill-item");
      const all = await templates.count();
      const board = join(sources, "harbour-board");
      await mkdir(board);
      await writeFile(join(board, "SKILL.md"), BOARD);
      const choose = async (folder: string) => {
        await interceptSkillPicker(window, folder);
        await pointAndClick(window, section.getByTestId("skill-import"));
        await pointAndClick(window, section.getByTestId("skill-import-folder"));
      };
      await choose(board);
      const preview = section.getByTestId("skill-preview");
      await expect(preview.getByTestId("skill-preview-description")).toHaveText("Harbour boards");
      await capture(window, `template-preview-${language}`);
      await pointAndClick(
        window,
        preview.getByRole("button", { name: t("skills.preview.cancel") }),
      );
      await expect(preview).toHaveCount(0);
      await expect(templates).toHaveCount(all);
      const empty = join(sources, "Empty");
      await mkdir(empty);
      await choose(empty);
      const problem = section.getByTestId("skill-import-error");
      await pointAndClick(window, problem.getByText(t("skills.error.details"), { exact: true }));
      await expect(problem.locator("details p")).not.toHaveText("");
      await capture(window, `template-refused-${language}`);

      const sales = section.locator('[data-skill-name="meeting-sales"]');
      const fill = section.getByTestId("meeting-template-fill-uncovered");
      await pointAndClick(window, sales.getByTestId("skill-menu"));
      const filled = (await fill.getAttribute("aria-checked")) === "true";
      await capture(window, `template-menu-${language}`);
      await pointAndClick(window, fill);
      await expect(fill).toHaveCount(0);
      await pointAndClick(window, sales.getByTestId("skill-menu"));
      await expect(fill).toHaveAttribute("aria-checked", `${!filled}`);
      await pointAndClick(window, section.getByTestId("skill-remove"));
      await expect(sales).toHaveCount(0);
      const restore = section.getByTestId("skill-restore-built-ins");
      await capture(window, `template-removed-${language}`);
      await pointAndClick(window, restore);
      await expect(sales).toHaveCount(1);
      await expect(restore).toHaveCount(0);
    } finally {
      await app.close();
    }
  });
}
