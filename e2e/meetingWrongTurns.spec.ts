import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import type { FakeCapture } from "../src/core/meetings/fakeCapture";
import { translate } from "../src/shared/i18n";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  stopMeeting,
} from "./app";

for (const language of ["en", "zh-CN"] as const) {
  test(`a refused microphone says what happened and opens its settings (${language})`, async () => {
    const dataDir = await createDataFolder();
    const { app, window } = await launchApp(dataDir, { microphone: "denied" });
    try {
      await dismissChatSetup(window);
      await setLanguage(window, language);
      const control = await recordMeeting(window);
      const line = (await openMeetingSheet(window)).getByTestId("meeting-line-microphone");
      await expect(line).toContainText(translate(language, "meetings.line.microphoneDenied"));
      await expect(control).toHaveAttribute("data-status", "recording");
      await pointAndClick(window, line.getByTestId("meeting-settings-microphone"));
      await expect
        .poll(() =>
          app.evaluate(
            () =>
              (globalThis as { incarnamindFakeAudio?: FakeCapture }).incarnamindFakeAudio
                ?.settingsOpened ?? [],
          ),
        )
        .toEqual(["microphone"]);
      await stopMeeting(window);
    } finally {
      await app.close();
      await removeDataFolder(dataDir);
    }
  });
}

test("a microphone lost during recording explains the problem and clears when it returns", async () => {
  const dataDir = await createDataFolder();
  const { app, window } = await launchApp(dataDir);
  try {
    await dismissChatSetup(window);
    const control = await recordMeeting(window);
    const sheet = await openMeetingSheet(window);
    await app.evaluate(() => {
      const fake = (globalThis as { incarnamindFakeAudio?: FakeCapture }).incarnamindFakeAudio;
      if (!fake) throw new Error("The fake capture is missing.");
      fake.changeDevice(30_000);
    });
    for (const [state, key] of [
      ["ended", "meetings.line.microphoneEnded"],
      ["unavailable", "meetings.line.microphoneUnavailable"],
      ["denied", "meetings.line.microphoneDenied"],
    ] as const) {
      await app.evaluate((_electron, next) => {
        const fake = (globalThis as { incarnamindFakeAudio?: FakeCapture }).incarnamindFakeAudio;
        if (!fake) throw new Error("The fake capture is missing.");
        fake.report("microphone", next);
      }, state);
      const line = sheet.getByTestId("meeting-line-microphone");
      await expect(line).toContainText(translate("en", key));
      await expect(line.getByTestId("meeting-settings-microphone")).toBeVisible();
      await expect(control).toHaveAttribute("data-status", "recording");
    }
    await app.evaluate(() => {
      const fake = (globalThis as { incarnamindFakeAudio?: FakeCapture }).incarnamindFakeAudio;
      if (!fake) throw new Error("The fake capture is missing.");
      fake.changeDevice(0);
      fake.report("microphone", "recording");
    });
    await expect(sheet.getByTestId("meeting-line-microphone")).toHaveCount(0);
    await stopMeeting(window);
  } finally {
    await app.close();
    await removeDataFolder(dataDir);
  }
});

test("an update after Stop keeps the recording while its Transcript finishes on the next start", async () => {
  test.setTimeout(120_000);
  const dataDir = await createDataFolder();
  const first = await launchApp(dataDir, {
    update: { version: "9.9.0", installable: true },
    transcriber: { decodeMs: 600_000 },
  });
  try {
    await dismissChatSetup(first.window);
    await expect(first.window.getByTestId("update-card")).toBeVisible();
    await recordMeeting(first.window);
    await expect(first.window.getByTestId("update-card")).toHaveCount(0);
    const sheet = first.window.getByTestId("meeting-foot");
    const transcriptSheet = await openMeetingSheet(first.window);
    const timer = transcriptSheet.getByTestId("meeting-sheet-time").getByRole("timer");
    await expect
      .poll(async () => {
        const time = await timer.innerText();
        if (!/^\d+(?::[0-5]\d){1,2}$/.test(time)) return 0;
        return time.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0);
      })
      .toBeGreaterThanOrEqual(3);
    await stopMeeting(first.window);
    await expect(sheet).toHaveAttribute("data-status", "stopped");
    const meetingId = await first.window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings())[0]?.id ?? "";
    });
    expect(meetingId).not.toBe("");
    await expect
      .poll(() =>
        first.window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listMeetings()).find((meeting) => meeting.id === id)?.transcript
            ?.state;
        }, meetingId),
      )
      .toBe("finishing");
    const process = first.app.process();
    const exited = new Promise<void>((resolve) => {
      if (process.exitCode !== null || process.signalCode !== null) resolve();
      else process.once("exit", () => resolve());
    });
    const restart = first.window.getByTestId("update-card").getByTestId("update-action");
    await expect(restart).toBeVisible();
    await restart.click({ noWaitAfter: true });
    await exited;

    const next = await launchApp(dataDir);
    try {
      await expect
        .poll(() =>
          next.window.evaluate(async (id) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const meeting = (await core.listMeetings()).find((each) => each.id === id);
            return {
              state: meeting?.transcript?.state,
              lines: meeting?.transcript?.lines ?? 0,
              audio: meeting?.audio.kept,
            };
          }, meetingId),
        )
        .toMatchObject({ state: "saved", lines: expect.any(Number), audio: true });
      const meetings = await next.window.evaluate(async () =>
        (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.listMeetings(),
      );
      expect(
        meetings.find((meeting) => meeting.id === meetingId)?.transcript?.lines,
      ).toBeGreaterThan(0);
    } finally {
      await next.app.close();
    }
  } finally {
    await first.app.close();
    await removeDataFolder(dataDir);
  }
});
