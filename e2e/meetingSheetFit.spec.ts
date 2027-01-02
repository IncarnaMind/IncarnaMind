import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge, Meeting } from "../src/core/api";
import { SHOW_AGENT_CONNECTION } from "../src/shared/agentConnection";
import {
  acceptPlainTextKeys,
  closeSettings,
  coreOf,
  createDataFolder,
  dismissChatSetup,
  expectSheetFootOneRow,
  firstTranscriptLine,
  forceQuit,
  launchApp,
  motionSettled,
  openMeetingSheet,
  openSettings,
  openTranscriptBeside,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  slideSelect,
  stopMeeting,
  transcriptSaved,
} from "./app";
import {
  askNoteOwnAi,
  assertNoBuiltInChatModel,
  connectOwnAiStandIn,
  launchWithOwnAi,
  writeOwnAiScenario,
} from "./ownAiStandIn";

/**
 * A call's control and its Transcript sheet in a real window (#3762): the time a paused call's
 * tab holds, Write notes as a button of its own over the control, the sheet's foot at any width
 * and its words that stay under the pointer. Set INCARNAMIND_SCREENSHOTS to keep stills.
 */
const SCREENSHOTS = process.env.INCARNAMIND_SCREENSHOTS;
async function shot(window: Page, name: string): Promise<void> {
  if (!SCREENSHOTS) return;
  await mkdir(SCREENSHOTS, { recursive: true });
  await window.screenshot({ path: join(SCREENSHOTS, `${name}.png`) });
}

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

/** "1:05" in seconds. */
const secondsOf = (clock: string | null) => {
  const [minutes, seconds] = (clock ?? "").split(":").map(Number);
  return (minutes ?? 0) * 60 + (seconds ?? 0);
};

/** Seconds as the tab says them: "0:07", "1:05". */
const clockOf = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// protects=a paused call's tab says the time recorded until it records again, however the core's
// updates come while it pauses; fails_when=the tab shows 0:00 or any time short of what was
// recorded while paused; no_claim=the time's ticking while it records, which the window's other specs cover.
test("a paused call's tab holds the time it recorded, by its key and by the core, and goes on from it", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  // What the window hears of the call, kept to say which update a wrong time came from.
  await window.evaluate(() => {
    const scope = globalThis as unknown as { incarnamind: CoreBridge; heard: string[] };
    scope.heard = [];
    scope.incarnamind.on("meetings.changed", (list) => {
      for (const each of list)
        scope.heard.push(`${each.status} ${each.recordedMs} ${each.recordingSince ?? "-"}`);
    });
  });
  const heard = () => window.evaluate(() => (globalThis as unknown as { heard: string[] }).heard);
  await mkdir(test.info().outputDir, { recursive: true });
  // Paused by its key after a few seconds, by the core after a few, and by the core at once.
  for (const [language, pause, after] of [
    ["en", "key", 3],
    ["zh-CN", "core", 3],
    ["en", "core", 0],
  ] as const) {
    await setLanguage(window, language);
    const control = await recordMeeting(window);
    const tab = window.locator('[data-testid="mind-tab"]:has([data-testid="mind-tab-recording"])');
    const time = tab.locator("..").getByTestId("mind-tab-time");
    if (after > 0) await expect(time).toHaveText(/^0:0[3-9]$/, { timeout: 30_000 });
    if (pause === "key") await window.keyboard.press("ControlOrMeta+Shift+KeyP");
    else {
      const [live] = (await meetingsOf(window)).filter((each) => each.status === "recording");
      await window.evaluate(
        (meetingId) =>
          (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.pauseMeeting(
            meetingId,
          ),
        live?.id ?? "",
      );
    }
    await expect(control).toHaveAttribute("data-status", "paused");
    const [paused] = (await meetingsOf(window)).filter((each) => each.status === "paused");
    const recorded = Math.floor((paused?.recordedMs ?? 0) / 1000);
    expect(recorded).toBeGreaterThanOrEqual(after);
    await writeFile(
      test.info().outputPath(`meetings-changed-${language}-${pause}-${after}.txt`),
      (await heard()).join("\n"),
    );
    await expect(time).toHaveText(clockOf(recorded));
    // The sheet's head says the same time.
    const sheet = await openMeetingSheet(window);
    await expect(sheet.getByTestId("meeting-sheet-time").getByRole("timer")).toHaveText(
      clockOf(recorded),
    );
    await shot(window, `meeting-paused-time-${language}`);
    await expect(time).toHaveText(clockOf(recorded));
    await window.keyboard.press("ControlOrMeta+Shift+KeyP");
    await expect(control).toHaveAttribute("data-status", "recording");
    await expect.poll(async () => secondsOf(await time.textContent())).toBeGreaterThan(recorded);
    await stopMeeting(window);
  }
  await app.close();
});

/** The User's own AI writes this call's notes: connected, and chosen in Settings › Meetings. */
async function notesByOwnAi(window: Page): Promise<void> {
  const agent = await window.evaluate(async () => {
    const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    await bridge.setAgentsEnabled(true);
    const group = await bridge.createLibraryGroup({ name: "Shipping", description: "" });
    const { pairing } = await bridge.connectAgent({
      name: "VS Code",
      client: "vscode",
      folderIds: [group.id],
    });
    return pairing.id;
  });
  const settings = await openSettings(window, "meetings");
  await settings.getByLabel("AI for meeting notes").selectOption(agent);
  await closeSettings(window);
}

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Not drawn.");
  return box;
};

// protects=after Stop, Write notes is the design system's primary button, standing a clear step
// (16px on the spacing scale) over the control, on its left edge, at 1,440 and 900 px in English
// and Chinese; fails_when=it reads as a tip on the control: touching it, smaller than a primary
// button or off its edge; no_claim=the column's centred case, which the stills measure.
for (const language of ["en", "zh-CN"] as const) {
  test(`after Stop, Write notes is a primary button a clear step over the control (${language})`, async () => {
    test.setTimeout(120_000);
    const { app, window } = await launchApp(dataDir);
    // Connecting the AI keeps its key: a computer with no keyring keeps it as plain text.
    await acceptPlainTextKeys(window);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await notesByOwnAi(window);
    await setLanguage(window, language);
    const control = await recordMeeting(window);
    await firstTranscriptLine(window);
    await stopMeeting(window);
    const write = window.getByTestId("meeting-write-notes");
    await expect(write).toHaveText(language === "en" ? "Write notes" : "整理笔记", {
      timeout: 30_000,
    });
    for (const width of [1440, 900]) {
      await setWindowSize(app, window, width, 900);
      await window.mouse.move(1, 1);
      const button = await boxOf(write);
      const pill = await boxOf(control);
      expect(Math.round(button.height)).toBe(32);
      expect(await write.evaluate((element) => getComputedStyle(element).borderRadius)).toBe("6px");
      expect(Math.round(pill.y - (button.y + button.height))).toBe(16);
      // On the control's left edge beside the input; centred on it where the control stands alone.
      const alone = await window
        .locator(".meeting-foot-ask")
        .evaluate((ask) => ask.childElementCount === 0);
      if (alone)
        expect(
          Math.abs(button.x + button.width / 2 - (pill.x + pill.width / 2)),
        ).toBeLessThanOrEqual(1);
      else expect(Math.abs(button.x - pill.x)).toBeLessThanOrEqual(1);
      await shot(window, `meeting-write-notes-${language}-${width}`);
    }
    await app.close();
  });
}

// protects=the sheet's foot is one row inside the sheet in a narrow Note: in a 1,100px window,
// and with the Transcript open beside from 1,600 to 1,000 px, in English and Chinese;
// its words give way to icons by the foot's own width, and come back where they fit; fails_when=a
// button or word overflows the sheet or wraps, or the words never show in a wide sheet.
test("the sheet's foot fits a narrow Note: its words give way to icons, never overflow", async () => {
  test.setTimeout(300_000);
  const { app, window } = await launchWithOwnAi(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  const sheet = await (async () => {
    await recordMeeting(window);
    await firstTranscriptLine(window);
    return openMeetingSheet(window);
  })();
  const words = sheet.locator('[data-testid="meeting-sheet-foot"] .meeting-button-word');
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    // Wide, the foot says what each button does.
    await setWindowSize(app, window, 1600, 900);
    await expectSheetFootOneRow(sheet);
    await expect(words.first()).toBeVisible();
    // Narrower 1,100px window.
    await setWindowSize(app, window, 1100, 800);
    await window.mouse.move(1, 1);
    await expectSheetFootOneRow(sheet);
    await shot(window, `meeting-sheet-foot-narrow-${language}`);
  }
  // The Transcript open beside, in a split of its own, the window from 1,600 to 1,000 px.
  await setWindowSize(app, window, 1600, 900);
  await openTranscriptBeside(window);
  await expect(window.getByTestId("tab-group")).toHaveCount(2);
  await openMeetingSheet(window);
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    for (let width = 1600; width >= 1000; width -= 100) {
      await setWindowSize(app, window, width, 800);
      await window.mouse.move(1, 1);
      await expectSheetFootOneRow(sheet);
    }
    await shot(window, `meeting-sheet-foot-beside-${language}`);
  }
  // After Stop, the same: Resume, Review speakers… and ⋯ on one row.
  await stopMeeting(window);
  await transcriptSaved(window);
  await openMeetingSheet(window);
  for (let width = 1600; width >= 1000; width -= 200) {
    await setWindowSize(app, window, width, 800);
    await expectSheetFootOneRow(sheet);
  }
  await app.close();
});

// protects=a saved Transcript's words stay where they are while the pointer moves over them and
// rests, so a click lands on the word under it, in English and Chinese; fails_when=resting on a
// line moves any line, or a word's click lands beside it.
for (const language of ["en", "zh-CN"] as const) {
  test(`the sheet's words hold still under the pointer and a click lands on its word (${language})`, async () => {
    test.setTimeout(150_000);
    const { app, window } = await launchApp(dataDir);
    await setWindowSize(app, window, 1440, 900);
    await dismissChatSetup(window);
    await assertNoBuiltInChatModel(window);
    await setLanguage(window, language);
    await recordMeeting(window);
    await expect
      .poll(async () => (await meetingsOf(window))[0]?.transcript?.lines ?? 0, { timeout: 30_000 })
      .toBeGreaterThanOrEqual(4);
    await stopMeeting(window);
    await transcriptSaved(window);
    // Its speakers told apart, a word's click puts the caret before it.
    await expect
      .poll(async () => (await meetingsOf(window))[0]?.transcript?.separating, { timeout: 60_000 })
      .toBe(false);
    const sheet = await openMeetingSheet(window);
    const lines = sheet.getByTestId("transcript-line");
    await expect(lines.nth(3)).toBeVisible();
    const tops = () =>
      lines.evaluateAll((all) => all.map((line) => Math.round(line.getBoundingClientRect().top)));
    const before = await tops();
    const count = Math.min(before.length, 6);
    for (let index = 0; index < count; index++) {
      const line = lines.nth(index);
      const box = await boxOf(line);
      await window.mouse.move(box.x + 8, box.y + box.height / 2, { steps: 4 });
      await expect(line).toHaveAttribute("data-aimed", "");
      expect(await tops()).toEqual(before);
    }
    const word = lines.nth(1).locator("[data-word]").nth(1);
    const box = await boxOf(word);
    await window.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    await window.mouse.down();
    await window.mouse.up();
    await expect(word).toHaveAttribute("data-caret", "true");
    await app.close();
  });
}

// protects=after Stop the sheet's ⋯ holds the template the notes were filled in with, checked, and
// Fill in again, as the call's old chip did; fails_when=the stopped sheet has no way to the template
// or to fill in again.
test("after Stop the sheet's ⋯ shows the template used and Fill in again", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchWithOwnAi(dataDir);
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  const bridge = await coreOf(window);
  const id = await bridge.evaluate(async (core) => {
    const made = await core.createSkill({
      name: "fixture-template",
      description: "A fixture Meeting template.",
      steps: "## Sections\n\n- Decisions",
      meetingTemplate: true,
    });
    if (!made.ok) throw new Error("Couldn't create the fixture template.");
    return made.skill.id;
  });
  await recordMeeting(window);
  await bridge.evaluate(async (core, templateId) => {
    const [meeting] = await core.listMeetings();
    if (meeting) await core.setMeetingWriteupTemplate(meeting.id, templateId);
  }, id);
  await firstTranscriptLine(window);
  await stopMeeting(window);
  await expect
    .poll(async () => (await meetingsOf(window))[0]?.fill?.state, { timeout: 30_000 })
    .toBe("own-ai");
  const sheet = await openMeetingSheet(window);
  await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
  await expect(window.getByTestId("meeting-writeup-fixture-template")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  const again = window.getByTestId("meeting-writeup-again");
  await expect(again).toHaveText("Fill in again");
  await shot(window, "meeting-sheet-template-stopped-en");
  await pointAndClick(window, again);
  // Choosing Fill in again folds the sheet back to the notes.
  await expect(sheet).toBeHidden();
  await app.close();
});

// protects=at 900 wide, with the Note's conversation opened upward from its input, what the meeting
// says over its control (the first tip with its ✕, the microphone's card, the shared screen's line)
// stands clear of the conversation, whole and pressable, in English and Chinese; fails_when=the open
// conversation covers a card or its ✕.
for (const language of ["en", "zh-CN"] as const) {
  test(`at 900 wide the cards over the control stand clear of the conversation opened upward (${language})`, async () => {
    test.skip(!SHOW_AGENT_CONNECTION, "Your AI is hidden while SHOW_AGENT_CONNECTION is false.");
    test.setTimeout(120_000);
    const { app, window } = await launchWithOwnAi(dataDir);
    try {
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await setLanguage(window, language);
      await setWindowSize(app, window, 900, 760);
      const folderId = await window.evaluate(async () => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await bridge.createLibraryGroup({ name: "Kestrel Bay", description: "" });
        await bridge.setAgentsEnabled(true);
        await bridge.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [folder.id],
          propose: true,
        });
        return folder.id;
      });
      await recordMeeting(window);
      await window.evaluate(async (folder) => {
        const bridge = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const [recording] = (await bridge.listMeetings()).filter(
          (each) => each.status === "recording",
        );
        if (recording) await bridge.moveToFolder({ mindIds: [recording.mindId], folderId: folder });
      }, folderId);
      const tip = window.locator(".meeting-foot-card", {
        has: window.getByTestId("meeting-capture-line"),
      });
      await expect(tip).toBeVisible();
      await pointAndClick(window, window.getByTestId("note-ask-input"));
      await window.keyboard.insertText(
        language === "en" ? "What does this count?" : "这统计的是什么？",
      );
      await window.keyboard.press("Enter");
      await expect(window.getByTestId("note-ask-pill-open")).toBeVisible({ timeout: 30_000 });
      await pointAndClick(window, window.getByTestId("note-ask-handle-toggle"));
      await expect(window.getByTestId("note-ask-panel")).toBeVisible();
      const box = await boxOf(window.getByTestId("note-ask-box"));
      const cards = window.locator(".meeting-foot-over > :not(:empty)");
      expect(await cards.count()).toBeGreaterThan(0);
      for (const card of await cards.all()) {
        await expect(card).toBeInViewport({ ratio: 1 });
        const at = await boxOf(card);
        const apart =
          at.y + at.height <= box.y ||
          at.x + at.width <= box.x ||
          at.x >= box.x + box.width ||
          at.y >= box.y + box.height;
        expect(apart).toBe(true);
        // Nothing lies over it.
        expect(
          await card.evaluate((element) => {
            const shown = element.getBoundingClientRect();
            return element.contains(
              document.elementFromPoint(shown.left + shown.width / 2, shown.top + shown.height / 2),
            );
          }),
        ).toBe(true);
      }
      // A press on a card keeps the conversation open, so the card stays under the pointer.
      const bottomOf = async () => {
        const at = await boxOf(tip);
        return at.y + at.height;
      };
      const standing = await bottomOf();
      await pointAndClick(window, tip.getByTestId("meeting-capture-line"));
      await expect(window.getByTestId("note-ask-panel")).toBeVisible();
      expect(await bottomOf()).toBe(standing);
      await shot(window, `meeting-cards-over-conversation-${language}-900`);
    } finally {
      await app.close();
    }
  });
}

// protects=a finished call's Note in three groups, its outline open, keeps the whole input inside its
// group in English and Chinese, and writing in it moves nothing; fails_when=the input runs past the
// group's edge, under the next group or out of the window, or typing there scrolls the card aside.
test("in three narrow groups the call's input stays whole inside its group", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchWithOwnAi(dataDir);
  await setWindowSize(app, window, 1440, 800);
  await dismissChatSetup(window);
  await connectOwnAiStandIn(window);
  await recordMeeting(window);
  await firstTranscriptLine(window);
  await stopMeeting(window);
  await transcriptSaved(window);
  const groups = window.getByTestId("tab-group");
  for (const count of [2, 3]) {
    await window.keyboard.press("ControlOrMeta+Alt+Backslash");
    await expect(groups).toHaveCount(count);
  }
  const last = groups.nth(2);
  await pointAndClick(window, last.getByTestId("outline-button"));
  await expect(last.getByTestId("outline")).toBeVisible();
  for (const language of ["en", "zh-CN"] as const) {
    await setLanguage(window, language);
    await motionSettled(window);
    const group = await boxOf(last);
    for (const part of ["note-ask-input", "note-ask-send", "meeting-foot"]) {
      const box = await boxOf(last.getByTestId(part));
      expect(box.x, part).toBeGreaterThanOrEqual(group.x);
      expect(box.x + box.width, part).toBeLessThanOrEqual(group.x + group.width);
    }
    const before = await boxOf(groups.nth(0));
    await pointAndClick(window, last.getByTestId("note-ask-input"));
    await window.keyboard.type("What was agreed about the launch date?");
    expect(await boxOf(groups.nth(0))).toEqual(before);
    await shot(window, `meeting-foot-three-groups-${language}`);
    await last.getByTestId("note-ask-input").fill("");
    // In a narrow group, the Transcript sheet's title and "Copied transcript" status stay on one line (#5175).
    await pointAndClick(window, last.getByTestId("meeting-foot-transcript"));
    const sheet = last.getByTestId("meeting-sheet");
    await expect(sheet).toBeVisible();
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-more"));
    await pointAndClick(window, window.getByTestId("meeting-sheet-copy"));
    const status = sheet.getByTestId("transcript-added");
    await expect(status).toBeVisible();
    const head = await boxOf(sheet.locator(".meeting-sheet-head"));
    for (const part of [sheet.locator(".meeting-sheet-title"), status]) {
      const box = await boxOf(part);
      expect(box.y).toBeGreaterThanOrEqual(head.y);
      expect(box.y + box.height).toBeLessThanOrEqual(head.y + head.height);
      expect(box.height).toBeLessThanOrEqual(24);
    }
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
    await expect(sheet).toHaveCount(0);
  }
  await app.close();
});

// protects=in a Meeting Note with waiting changes, the waiting-changes foot bar stands above the
// meeting bar and its Resume / Write notes / recording lines without overlapping them in English
// or Chinese, at the narrowest window (640x460) and at zoom level 4 (Seed 151); fails_when=the
// waiting-changes bar covers meeting-line-resume, meeting-write-notes, or meeting-foot.
test("waiting changes bar stays clear above paused, recording, and writing meeting bars", async () => {
  const testInfo = test.info();
  test.setTimeout(240_000);
  const scenarioDir = await createDataFolder();
  const checkClear = async (
    app: Awaited<ReturnType<typeof launchWithOwnAi>>["app"],
    window: Page,
    meetingLocators: readonly Locator[],
    options?: { captureName?: string; includeZoom?: boolean },
  ) => {
    const bw = await app.browserWindow(window);
    const footBar = window.getByTestId("changes-foot-bar");
    const sizes =
      options?.includeZoom === false
        ? ([[640, 460, 0, true]] as const)
        : ([
            [640, 460, 0, true],
            [1440, 900, 4, true],
            [1280, 800, 4, false],
            [640, 460, 4, false],
          ] as const);
    for (const language of ["en", "zh-CN"] as const) {
      await setLanguage(window, language);
      for (const [width, height, zoom, mustShowBar] of sizes) {
        await setWindowSize(app, window, width, height);
        if (zoom !== 0) {
          await bw.evaluate((win, level) => win.webContents.setZoomLevel(level), zoom);
          await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBeLessThan(width);
        }
        await motionSettled(window);
        await window.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        );
        if (mustShowBar) await expect(footBar).toBeVisible();
        const barVisible = await footBar.isVisible();
        if (barVisible) {
          const barBox = await boxOf(footBar);
          for (const target of meetingLocators) {
            if (!(await target.isVisible())) continue;
            const targetBox = await boxOf(target);
            expect(
              barBox.y + barBox.height,
              `${language} ${width}x${height} z=${zoom}`,
            ).toBeLessThanOrEqual(targetBox.y + 1);
          }
        }
        if (
          options?.captureName &&
          language === "en" &&
          width === 640 &&
          height === 460 &&
          zoom === 0
        ) {
          const shotPath = testInfo.outputPath(`${options.captureName}.png`);
          await window.screenshot({ path: shotPath });
          await testInfo.attach(options.captureName, { path: shotPath, contentType: "image/png" });
          await shot(window, options.captureName);
        }
        if (zoom !== 0) {
          await bw.evaluate((win) => win.webContents.setZoomLevel(0));
          await expect
            .poll(() => window.evaluate(() => globalThis.innerWidth))
            .toBeGreaterThanOrEqual(width - 2);
        }
      }
    }
  };

  try {
    const first = await launchWithOwnAi(dataDir, {
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    await setWindowSize(first.app, first.window, 1280, 800);
    await dismissChatSetup(first.window);
    const pairingId = await connectOwnAiStandIn(first.window);
    await (await coreOf(first.window)).evaluate(async (core, id) => {
      await core.updateSettings({ device: { meetingNotesAgentId: id } });
    }, pairingId);
    const control = await recordMeeting(first.window);
    await firstTranscriptLine(first.window);

    // Write four short lines, select words in the first, and have the stand-in AI propose three
    // separate rewrites outside the selection so three waiting cards and the foot bar always show.
    const editor = first.window.locator('[data-testid="mind-editor"]:visible');
    await pointAndClick(first.window, editor);
    await first.window.keyboard.type("Harbour watch note.");
    await first.window.keyboard.press("Enter");
    await first.window.keyboard.type("North quay lights are scheduled before winter.");
    await first.window.keyboard.press("Enter");
    await first.window.keyboard.type("The dredger returns on Monday morning.");
    await first.window.keyboard.press("Enter");
    await first.window.keyboard.type("Channel markers are checked every Friday.");
    await writeOwnAiScenario(scenarioDir, {
      mode: "propose-existing",
      separateCalls: true,
      changes: [
        {
          matchText: "North quay lights are scheduled",
          text: "North quay lighting order confirmed before winter.",
        },
        {
          matchText: "The dredger returns on Monday",
          text: "The dredger returns on Tuesday morning.",
        },
        {
          matchText: "Channel markers are checked",
          text: "Channel markers are inspected every Thursday.",
        },
      ],
    });
    await slideSelect(
      first.window,
      editor.locator("p", { hasText: "Harbour watch note." }),
      "Harbour watch",
    );
    await askNoteOwnAi(first.window, "Rewrite the three schedule lines clearly");
    await expect(first.window.getByTestId("changes-foot-bar")).toBeVisible({ timeout: 30_000 });

    // 1. Recording state at narrowest window (keep zoom=0 before forceQuit so Chromium Preferences
    //    never persists zoom=4 across the forced crash; zoomed recording is checked after Resume).
    await checkClear(
      first.app,
      first.window,
      [control, first.window.locator(".meeting-foot-over")],
      { includeZoom: false },
    );

    // 2. Paused (interrupted) state with Resume recording line (Seed 151)
    await forceQuit(first.app);
    const second = await launchWithOwnAi(dataDir, {
      extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenarioDir },
    });
    try {
      const resumedControl = second.window.getByTestId("meeting-foot");
      await expect(resumedControl).toHaveAttribute("data-status", "paused", { timeout: 30_000 });
      const resumeLine = second.window.getByTestId("meeting-line-resume");
      await expect(resumeLine).toBeVisible();
      await expect(second.window.getByTestId("changes-foot-bar")).toBeVisible({ timeout: 30_000 });
      await checkClear(
        second.app,
        second.window,
        [resumedControl, resumeLine, second.window.locator(".meeting-foot-over")],
        { captureName: "meeting-proposals-paused-narrow-en" },
      );

      // 3. Resumed recording state including zoom level 4
      await pointAndClick(second.window, second.window.getByTestId("meeting-line-resume"));
      await expect(resumedControl).toHaveAttribute("data-status", "recording", { timeout: 30_000 });
      await checkClear(second.app, second.window, [
        resumedControl,
        second.window.locator(".meeting-foot-over"),
      ]);

      // 4. Writing state (stopped with Write notes button)
      await stopMeeting(second.window);
      const writeBtn = second.window.getByTestId("meeting-write-notes");
      await expect(writeBtn).toBeVisible({ timeout: 30_000 });
      await checkClear(second.app, second.window, [resumedControl, writeBtn]);
    } finally {
      await second.app.close();
    }
  } finally {
    await removeDataFolder(scenarioDir);
  }
});
