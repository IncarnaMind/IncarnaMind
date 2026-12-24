import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import { createDataFolder, launchApp, panelOf, removeDataFolder } from "./app";

type Bridged = { incarnamind: CoreBridge };

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** How long the main window takes to close: a slow computer's, long enough for the Meeting to change. */
const SLOW_CLOSE_MS = 1500;

test("IncarnaMind quits while a Meeting records, however slowly its window closes, and keeps the Meeting (#1741)", async () => {
  const { app, window } = await launchApp(dataDir);
  await window.evaluate(async (closeMs) => {
    addEventListener("pagehide", () => {
      const end = performance.now() + closeMs;
      while (performance.now() < end);
    });
    const core = (globalThis as unknown as Bridged).incarnamind;
    await core.updateSettings({ device: { meetingNoticeAccepted: true } });
    const { id } = await core.createMeeting();
    await core.startMeeting({ meetingId: id });
  }, SLOW_CLOSE_MS);
  await panelOf(app);
  await app.close();

  const next = await launchApp(dataDir);
  const meetings = await next.window.evaluate(() =>
    (globalThis as unknown as Bridged).incarnamind.listMeetings(),
  );
  expect(meetings.map((meeting) => meeting.status)).toEqual(["paused"]);
  expect(meetings[0]?.recordedMs).toBeGreaterThan(0);
  await next.app.close();
});
