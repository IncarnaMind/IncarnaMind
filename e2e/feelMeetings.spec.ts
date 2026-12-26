import { expect, test } from "@playwright/test";
import {
  createDataFolder,
  dismissChatSetup,
  firstTranscriptLine,
  focusSettled,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setWindowSize,
  stopMeeting,
  useLocalChatModel,
} from "./app";
import { endFeel, startFeel } from "./feel";

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

test("meeting: start, live transcript grows, stop, notes written", async () => {
  test.setTimeout(150_000);
  const run = await startFeel(dataDir, "meeting", {
    fakeChat: true,
    transcriber: { live: true },
  });
  const { app, window, feel } = run;
  await setWindowSize(app, window, 1440, 900);
  await dismissChatSetup(window);
  await useLocalChatModel(window);

  await feel.step("start a meeting", async () => {
    await recordMeeting(window);
  });

  const sheet = window.getByTestId("meeting-sheet");
  await feel.step("open live transcript", async () => {
    await openMeetingSheet(window);
    await firstTranscriptLine(window);
    await expect(
      sheet.getByTestId("viewer-transcript").getByTestId("transcript-line").first(),
    ).toBeVisible();
  });

  await feel.step("live transcript grows", async () => {
    const lines = sheet.getByTestId("viewer-transcript").getByTestId("transcript-line");
    const before = await lines.count();
    await expect
      .poll(() => lines.count(), { timeout: 25_000 })
      .toBeGreaterThanOrEqual(Math.max(2, before + 1));
  });

  await feel.step("close transcript sheet", async () => {
    await window.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });
  await feel.expectFocus("close transcript sheet", window.getByTestId("meeting-foot-transcript"));

  await feel.step(
    "type during the meeting",
    async () => {
      const editor = window.getByTestId("mind-editor");
      await pointAndClick(window, editor);
      await focusSettled(window, editor);
      await window.keyboard.type("Launch date");
      await expect(editor).toContainText("Launch date");
    },
    { actedOn: "mind-editor" },
  );

  await feel.step("stop and write notes", async () => {
    await stopMeeting(window);
    await expect(window.getByTestId("meeting-fill-line")).toContainText("Note filled in", {
      timeout: 30_000,
    });
  });

  await endFeel(run);
});
