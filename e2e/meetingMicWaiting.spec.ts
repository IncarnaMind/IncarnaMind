import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../src/core/api";
import type { FakeCapture } from "../src/core/meetings/fakeCapture";
import {
  createDataFolder,
  dismissChatSetup,
  launchApp,
  openTranscriptBeside,
  recordMeeting,
  removeDataFolder,
  setLanguage,
  setWindowSize,
  stopMeeting,
  transcriptSaved,
} from "./app";
import { assertNoBuiltInChatModel } from "./ownAiStandIn";

/**
 * A microphone late at the start, as a headset still waking is, with the fake capture every smoke
 * test gets: the computer's sound comes from the first moment, the microphone's only once its hold
 * ends. Pause and Resume open the capture again, so each round holds it anew. The stills are kept
 * with the test's results.
 */

let dataDir: string;
test.beforeEach(async () => {
  dataDir = await createDataFolder();
});
test.afterEach(async () => {
  await removeDataFolder(dataDir);
});

/** The next capture to start gets nothing from the microphone for its first `ms`. */
const holdMicrophone = (app: ElectronApplication, ms: number) =>
  app.evaluate((_electron, held) => {
    const fake = (globalThis as { incarnamindFakeAudio?: FakeCapture }).incarnamindFakeAudio;
    if (!fake) throw new Error("The app isn't recording with the fake capture.");
    fake.holdMicrophone(held);
  }, ms);

const still = (window: Page, name: string) =>
  window.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** Notes whether the line over the meeting's control about the microphone shows from now on. */
async function watchMicLine(window: Page): Promise<() => Promise<boolean>> {
  await window.evaluate(() => {
    const seen = { shown: false };
    (globalThis as { micLineSeen?: typeof seen }).micLineSeen = seen;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="meeting-foot-problem"]')) seen.shown = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () =>
    window.evaluate(
      () => (globalThis as { micLineSeen?: { shown: boolean } }).micLineSeen?.shown ?? false,
    );
}

/** Pauses the meeting, then resumes it with the microphone held for `ms`, in `language` at `width`. */
async function resumeHeld(
  app: ElectronApplication,
  window: Page,
  ms: number,
  { width, height, language }: Round,
): Promise<void> {
  const id = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    const [meeting] = await core.listMeetings();
    if (meeting) await core.pauseMeeting(meeting.id);
    return meeting?.id ?? "";
  });
  await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "paused");
  await setWindowSize(app, window, width, height);
  await setLanguage(window, language);
  await holdMicrophone(app, ms);
  await window.evaluate(
    (meetingId) =>
      (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind.resumeMeeting(meetingId),
    id,
  );
  await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");
}

/** Stops the meeting with its Transcript open beside, opened while it records: its gaps that say no sound came in, once saved. */
async function stopWithGaps(window: Page): Promise<Locator> {
  await openTranscriptBeside(window);
  await stopMeeting(window);
  await transcriptSaved(window);
  return window
    .getByTestId("viewer-transcript")
    .locator('[data-testid="transcript-gap"][data-reason="stalled"]');
}

interface Round {
  width: number;
  height: number;
  language: "en" | "zh-CN";
}
const WAITING = { en: "Waiting for your mic…", "zh-CN": "正在等待麦克风…" } as const;
const NOT_HEARD = { en: "Your mic isn’t heard", "zh-CN": "听不到你的麦克风" } as const;
const GAP = { en: "no sound came in", "zh-CN": "没有收到声音" } as const;
const WIDE: Round = { width: 1440, height: 900, language: "en" };
const NARROW: Round = { width: 900, height: 700, language: "zh-CN" };

// protects=a normal start shows no line over the control and leaves no gap; fails_when=a line flashes while the microphone comes at once, or a gap is listed for it
test("a normal start shows nothing over the control and leaves no gap in the Transcript", async () => {
  const { window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  const shown = await watchMicLine(window);
  await recordMeeting(window);
  await expect(window.getByTestId("mind-tab-time")).toHaveText(/^0:0[4-9]$/, { timeout: 20_000 });
  const gaps = await stopWithGaps(window);
  expect(await shown()).toBe(false);
  await expect(gaps).toHaveCount(0);
});

// protects=a microphone 1.5 seconds late shows no line, as a headset a moment slow should not, and its wait is the same Transcript gap a stall in the middle leaves; fails_when=the late start's first words go with nothing said, or a line shows under two seconds
test("a microphone 1.5 seconds late shows no line, and its wait is a gap in the Transcript", async () => {
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  const shown = await watchMicLine(window);
  await holdMicrophone(app, 1500);
  await recordMeeting(window);
  await expect(window.getByTestId("mind-tab-time")).toHaveText(/^0:0[4-9]$/, { timeout: 20_000 });
  const gaps = await stopWithGaps(window);
  expect(await shown()).toBe(false);
  await expect(gaps).toHaveCount(1);
  await expect(gaps).toContainText(GAP.en);
});

// protects=a microphone 5 seconds late, at the start and after Resume, says it is waited for in the place the microphone's problem takes, quietly, without the computer's sound hiding it, and the line goes when its sound comes, with nothing moving either time; each wait is a Transcript gap, in both languages; fails_when=the start says nothing, the line moves the control, stays after the sound comes, or offers System Settings
test("a microphone 5 seconds late is waited for over the control until its sound comes, in both languages and at both widths", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, WIDE.width, WIDE.height);
  await holdMicrophone(app, 5000);
  const control = await recordMeeting(window);
  const line = window.getByTestId("meeting-foot-problem");
  const captureLine = window.getByTestId("meeting-capture-line");
  const rounds: Round[] = [
    WIDE,
    NARROW,
    { ...WIDE, language: "zh-CN" },
    { ...NARROW, language: "en" },
  ];
  for (const [index, round] of rounds.entries()) {
    if (index > 0) await resumeHeld(app, window, 5000, round);
    const before = await control.boundingBox();
    await expect(line).toHaveText(WAITING[round.language]);
    await expect(line.getByRole("status")).toHaveCount(1);
    await expect(line.getByRole("button")).toHaveCount(0);
    await expect(captureLine).toHaveCount(0);
    expect(await control.boundingBox()).toEqual(before);
    await still(window, `mic-waiting-5s-${round.width}-${round.language}`);
    await expect(line).toHaveCount(0, { timeout: 10_000 });
    expect(await control.boundingBox()).toEqual(before);
  }
  // Under 1,000px the Transcript opens over the Note, not beside it: the wide window keeps Stop in sight.
  await setWindowSize(app, window, WIDE.width, WIDE.height);
  const gaps = await stopWithGaps(window);
  await setLanguage(window, "zh-CN");
  await expect(gaps).toHaveCount(rounds.length);
  await expect(gaps.first()).toContainText(GAP["zh-CN"]);
});

// protects=a microphone 20 seconds late is waited for, then said not to be heard at 15 seconds with the way to its settings, as before, and the line goes when its sound comes; fails_when=the line stays after the sound, or the wait never turns into the problem
test("a microphone 20 seconds late is waited for, isn't heard from 15 seconds, and the line goes when its sound comes", async () => {
  test.setTimeout(150_000);
  const { app, window } = await launchApp(dataDir);
  await dismissChatSetup(window);
  await assertNoBuiltInChatModel(window);
  await setWindowSize(app, window, WIDE.width, WIDE.height);
  await holdMicrophone(app, 20_000);
  const control = await recordMeeting(window);
  const line = window.getByTestId("meeting-foot-problem");
  for (const [index, round] of [WIDE, NARROW].entries()) {
    if (index > 0) await resumeHeld(app, window, 20_000, round);
    await expect(line).toHaveText(WAITING[round.language]);
    const before = await control.boundingBox();
    await expect(line).toContainText(NOT_HEARD[round.language], { timeout: 20_000 });
    await expect(line.getByTestId("meeting-foot-problem-settings")).toBeVisible();
    expect(await control.boundingBox()).toEqual(before);
    await still(window, `mic-not-heard-20s-${round.width}-${round.language}`);
    await expect(line).toHaveCount(0, { timeout: 15_000 });
    expect(await control.boundingBox()).toEqual(before);
  }
  await setWindowSize(app, window, WIDE.width, WIDE.height);
  await expect(await stopWithGaps(window)).toHaveCount(2);
});
