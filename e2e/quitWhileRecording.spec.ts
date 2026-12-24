import { expect, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import {
  createDataFolder,
  heldGlobalKeys,
  launchApp,
  panelOf,
  removeDataFolder,
  setMeetingKeys,
} from "./app";

type Bridged = { incarnamind: CoreBridge };

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

const MIC_KEYS = "Ctrl+Alt+Shift+M";
/** How long the main window takes to close, as on a slow computer. */
const SLOW_CLOSE_MS = 1500;

test("IncarnaMind quits while a Meeting records, however slowly its window closes, and keeps the Meeting (#1741)", async () => {
  const { app, window } = await launchApp(dataDir);
  await setMeetingKeys(window, { mic: MIC_KEYS });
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
  await expect.poll(() => heldGlobalKeys(app, MIC_KEYS)).toBe(true);
  // The Meeting changes after the panel has closed and before the main window has.
  await app.evaluate(({ BrowserWindow }) => {
    const { incarnamindPressHelpKeys } = globalThis as unknown as {
      incarnamindPressHelpKeys(kind: string): void;
    };
    BrowserWindow.getAllWindows()
      .find((each) => each.webContents.getURL().includes("meetingPanel.html"))
      ?.once("closed", () => setImmediate(() => incarnamindPressHelpKeys("mic")));
  });
  await app.close();

  const next = await launchApp(dataDir);
  const meetings = await next.window.evaluate(() =>
    (globalThis as unknown as Bridged).incarnamind.listMeetings(),
  );
  expect(meetings.map((meeting) => meeting.status)).toEqual(["paused"]);
  expect(meetings[0]?.recordedMs).toBeGreaterThan(0);
  await next.app.close();
});
