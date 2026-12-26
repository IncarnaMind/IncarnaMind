import { execFile } from "node:child_process";
import { mkdir, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import type { SystemCalendarEvent } from "../../../src/core/adapters";
import type { CoreBridge } from "../../../src/core/api";
import { listParts, meetingFolder } from "../../../src/core/meetings/audioFiles";
import { translate } from "../../../src/shared/i18n";
import { openFromAllByKey } from "../../all";
import {
  acceptPlainTextKeys,
  checkCard,
  closeSettings,
  coreOf,
  dismissChatSetup,
  firstTranscriptLine,
  launchApp,
  noteCheck,
  openMeetingSheet,
  openSettings,
  openTranscriptBeside,
  panelOf,
  pointAndClick,
  pressHelpPrompt,
  recordMeeting,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "../../app";
import { assertDisplayFrameBudget, seedDatabase } from "../windowHarness";
import {
  type ArrivingLine,
  frameGaps,
  openLiveTranscript,
  scrollThroughTranscript,
} from "./arrivingLine";
import {
  compareScriptedTranscriptExact,
  compareTranscriptToScript,
  renderTurns,
  SAMPLE_RATE,
  SHORT_EN_TURNS,
  SHORT_ZH_TURNS,
} from "./audio";
import {
  AUDIO_CACHE_DIR,
  closeMeetingApp,
  configureLocalMeetings,
  connectOwnAiClaude,
  createStressFolder,
  findCloudTranscriptionLogLines,
  findTranscriberProcess,
  installOwnAiClaudeShim,
  installScriptedCapture,
  launchMeetingApp,
  playTurnRealtime,
  REPO_ROOT,
  readSavedVtt,
  removeStressFolder,
  sampleAppMetrics,
  seedSpeechModels,
  waitForMeetingSaved,
} from "./harness";

const execFileAsync = promisify(execFile);
const METRICS_DIR = join(REPO_ROOT, "eval/results/stress-meetings-metrics");
const OWN_AI_STILLS_DIR = join(REPO_ROOT, "eval/results/meetings-own-ai-stills");

function at<T>(items: readonly T[], index: number): T {
  const value = items[index];
  if (value === undefined) throw new Error(`Missing item at index ${index}`);
  return value;
}

async function recordMetrics(name: string, payload: unknown): Promise<void> {
  await mkdir(METRICS_DIR, { recursive: true });
  await writeFile(join(METRICS_DIR, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`);
}

function toneSamples(durationMs: number, hertz: number, level: number): Int16Array {
  const count = Math.round((durationMs * SAMPLE_RATE) / 1000);
  const out = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = Math.round(Math.sin((2 * Math.PI * hertz * i) / SAMPLE_RATE) * level);
  }
  return out;
}

test("M1-scripted: scripted stand-in recogniser exact line-by-line check (text, side, order, nothing missing or doubled)", async () => {
  test.setTimeout(3 * 60_000);
  const dataDir = await createStressFolder("m1-scripted-exact");
  const meLines = [
    "Rotterdam solar roof reduced electricity usage by twenty-two percent.",
    "We agreed to keep the leverage cap at three point two five.",
    "Send the signed compliance certificate before Friday afternoon.",
  ];
  const theirLines = [
    "Third quarter revenue reached forty-eight point two million dollars.",
    "Operating margin improved to eighteen point four percent this quarter.",
    "Confirmed, legal will review the addendum tomorrow morning.",
  ];
  // 8 deterministic alternating bursts: the 6 unique lines, then the first line of each cycle again.
  const expectedAll = [
    { side: "me" as const, text: at(meLines, 0) },
    { side: "them" as const, text: at(theirLines, 0) },
    { side: "me" as const, text: at(meLines, 1) },
    { side: "them" as const, text: at(theirLines, 1) },
    { side: "me" as const, text: at(meLines, 2) },
    { side: "them" as const, text: at(theirLines, 2) },
    { side: "me" as const, text: at(meLines, 0) },
    { side: "them" as const, text: at(theirLines, 0) },
  ];
  const { app, window } = await launchApp(dataDir, {
    transcriber: { lines: meLines, theirLines },
  });
  try {
    await setWindowSize(app, window, 1100, 760);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    const sheet = await openMeetingSheet(window);
    const meBurst = toneSamples(600, 440, 6000);
    const themBurst = toneSamples(600, 660, 3000);
    for (const turn of expectedAll) {
      await playTurnRealtime(app, {
        side: turn.side,
        voice: "tone",
        text: turn.text,
        samples: turn.side === "me" ? meBurst : themBurst,
        durationMs: 600,
        pauseAfterMs: 700,
      });
    }
    await expect
      .poll(async () => sheet.getByTestId("transcript-line").count(), { timeout: 30_000 })
      .toBe(expectedAll.length);
    await stopMeeting(window);
    await waitForMeetingSaved(window, meetingId);

    const { cues, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
    const exact = compareScriptedTranscriptExact(expectedAll, cues, rawNonMonotonicCount);
    expect(rawNonMonotonicCount).toBe(0);
    expect(cues).toHaveLength(expectedAll.length);
    expect(exact).toMatchObject({
      exact: true,
      missing: [],
      extra: [],
      mismatches: [],
      rawNonMonotonicCount: 0,
    });
    await recordMetrics("m1-scripted-exact", {
      expectedCues: expectedAll.length,
      totalCues: cues.length,
      rawNonMonotonicCount,
      exact,
    });
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

test("M1 + M14: short everyday meeting (both sides, en & zh-CN, 1100 & 1600) with local-only transcription and script comparison", async () => {
  test.setTimeout(10 * 60_000);
  const results: Record<string, unknown> = {};

  for (const config of [
    { lang: "en" as const, width: 1600, height: 900, turns: SHORT_EN_TURNS },
    { lang: "zh-CN" as const, width: 1100, height: 760, turns: SHORT_ZH_TURNS },
  ]) {
    const dataDir = await createStressFolder(`m1-${config.lang}`);
    const rendered = await renderTurns(AUDIO_CACHE_DIR, config.turns);
    await seedSpeechModels(dataDir);
    const { app, window } = await launchMeetingApp(dataDir);
    try {
      await setWindowSize(app, window, config.width, config.height);
      await dismissChatSetup(window);
      await configureLocalMeetings(window);
      if (config.lang !== "en") await setLanguage(window, config.lang);
      await installScriptedCapture(app);

      const t0 = Date.now();
      await recordMeeting(window);
      const meetingId = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
      });
      expect(meetingId).toBeTruthy();

      const sheet = await openMeetingSheet(window);
      const lineLoc = sheet.getByTestId("transcript-line");
      let firstVisibleMs = -1;
      const playTask = (async () => {
        for (const turn of rendered) {
          await playTurnRealtime(app, turn);
        }
      })();
      await expect
        .poll(
          async () => {
            const count = await lineLoc.count();
            if (count > 0 && firstVisibleMs < 0) firstVisibleMs = Date.now() - t0;
            return count;
          },
          { timeout: 120_000 },
        )
        .toBeGreaterThan(0);
      await playTask;
      // Allow trailing silence for final VAD endpoint.
      await new Promise((r) => setTimeout(r, 4000));
      const beforeStopMem = await sampleAppMetrics(
        app,
        window,
        dataDir,
        meetingId,
        Math.round((Date.now() - t0) / 1000),
      );
      await stopMeeting(window);
      const saved = await waitForMeetingSaved(window, meetingId);
      const totalMs = Date.now() - t0;

      const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
      const comparison = compareTranscriptToScript(rendered, cues, rawNonMonotonicCount);
      const cloudLines = await findCloudTranscriptionLogLines(dataDir);

      results[`${config.lang}-${config.width}`] = {
        firstVisibleMs,
        totalMs,
        recordedMs: saved.recordedMs,
        transcriptState: saved.transcript?.state,
        cues: cues.length,
        gaps,
        comparison,
        memory: beforeStopMem,
        cloudLines,
        sampleLines: cues.map((c) => `[${c.startMs}-${c.endMs}] ${c.speaker}: ${c.text}`),
      };

      expect(cloudLines).toEqual([]);
      expect(comparison.meCueCount).toBeGreaterThan(0);
      expect(comparison.themCueCount).toBeGreaterThan(0);
      expect(comparison.nonMonotonicCount).toBe(0);
      expect(comparison.wrongSideCues).toEqual([]);
      expect(comparison.doubledCues).toEqual([]);
      expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.75);
    } finally {
      await closeMeetingApp(app, dataDir);
    }
  }
  await recordMetrics("m1-m14-everyday", results);
});

test("M4: pause and resume microphone 5 times mid-recording (en), zero Me leak during mute, Them uninterrupted", async () => {
  test.setTimeout(8 * 60_000);
  const dataDir = await createStressFolder("m4-mic-pause");
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 760);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    const mutedSecretTurns = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "me",
        voice: "Samantha",
        text: "Confidential private whisper avocado pineapple umbrella during mute.",
        pauseAfterMs: 600,
        keywords: ["avocado", "pineapple", "umbrella"],
      },
    ]);
    const themTurns = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "them",
        voice: "Daniel",
        text: "The external speaker keeps explaining the quarterly shipping schedule clearly.",
        pauseAfterMs: 600,
        keywords: ["shipping", "schedule"],
      },
    ]);
    const unmutedMeTurns = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "me",
        voice: "Samantha",
        text: "I am back on the microphone now and confirm the budget figures.",
        pauseAfterMs: 800,
        keywords: ["microphone", "budget"],
      },
    ]);

    const t0 = Date.now();
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    const sheet = await openMeetingSheet(window);
    const micBtn = sheet.getByTestId("meeting-sheet-mic");

    // Initial unmuted speech on both sides
    await playTurnRealtime(app, at(unmutedMeTurns, 0));
    await playTurnRealtime(app, at(themTurns, 0));

    let firstToggleMs = -1;
    // Pause and resume 5 times, playing secret Me speech + live Them speech during each pause
    for (let cycle = 1; cycle <= 5; cycle++) {
      const tClick = Date.now();
      await pointAndClick(window, micBtn);
      await expect(micBtn).toHaveAttribute("aria-pressed", "true");
      if (firstToggleMs < 0) firstToggleMs = Date.now() - tClick;

      // Play secret speech on mic (must NOT be recorded/transcribed) AND Them speech (must be recorded)
      await Promise.all([
        playTurnRealtime(app, at(mutedSecretTurns, 0)),
        playTurnRealtime(app, at(themTurns, 0)),
      ]);

      await pointAndClick(window, micBtn);
      await expect(micBtn).toHaveAttribute("aria-pressed", "false");
      if (cycle === 1 || cycle === 5) {
        await playTurnRealtime(app, at(unmutedMeTurns, 0));
      } else {
        await new Promise((r) => setTimeout(r, 800));
      }
    }

    await new Promise((r) => setTimeout(r, 3500));
    await stopMeeting(window);
    const saved = await waitForMeetingSaved(window, meetingId);
    const { cues, gaps } = await readSavedVtt(dataDir, meetingId);
    const allText = cues
      .map((c) => c.text)
      .join(" ")
      .toLowerCase();
    const leaked = ["avocado", "pineapple", "umbrella"].filter((w) => allText.includes(w));
    const mutedGaps = gaps.filter((g) => g.reason === "muted");

    await recordMetrics("m4-mic-pause", {
      firstToggleMs,
      totalMs: Date.now() - t0,
      recordedMs: saved.recordedMs,
      cycles: 5,
      mutedGapsCount: mutedGaps.length,
      mutedGaps,
      leakedWords: leaked,
      meCues: cues.filter((c) => c.speaker === "Me").length,
      themCues: cues.filter((c) => c.speaker !== "Me").length,
      cues: cues.map((c) => `[${c.startMs}-${c.endMs}] ${c.speaker}: ${c.text}`),
    });

    expect(leaked).toEqual([]);
    expect(mutedGaps.length).toBeGreaterThanOrEqual(5);
    expect(cues.filter((c) => c.speaker === "Me").length).toBeGreaterThanOrEqual(2);
    expect(cues.filter((c) => c.speaker !== "Me").length).toBeGreaterThanOrEqual(5);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

test("M5: Transcript sheet while recording — scroll up, follow/jump to live, Mark, search & jump, open beside", async () => {
  test.setTimeout(8 * 60_000);
  const dataDir = await createStressFolder("m5-sheet-interaction");
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 700);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    const rendered = await renderTurns(AUDIO_CACHE_DIR, [
      ...SHORT_EN_TURNS,
      {
        side: "them",
        voice: "Daniel",
        text: "Now let us review the logistics warehouse expansion across Antwerp and Hamburg.",
        pauseAfterMs: 800,
        keywords: ["Antwerp", "Hamburg"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Please check the customs clearance lead time for temperature controlled containers.",
        pauseAfterMs: 800,
        keywords: ["customs", "containers"],
      },
      {
        side: "them",
        voice: "Daniel",
        text: "Customs clearance averaged fourteen hours last month with zero spoilage incidents.",
        pauseAfterMs: 800,
        keywords: ["fourteen", "spoilage"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Let us also verify cold storage standby power generators at all three ports.",
        pauseAfterMs: 800,
        keywords: ["generators", "ports"],
      },
      {
        side: "them",
        voice: "Daniel",
        text: "All backup diesel generators passed load testing on October ninth without faults.",
        pauseAfterMs: 800,
        keywords: ["generators", "October"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Great, next review the port crane scheduling window for weekend arrivals.",
        pauseAfterMs: 800,
        keywords: ["crane", "weekend"],
      },
      {
        side: "them",
        voice: "Daniel",
        text: "Weekend berth allocations are reserved with priority unloading for perishable cargo.",
        pauseAfterMs: 800,
        keywords: ["berth", "perishable"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Excellent. Let us lock the carrier tariff before the end of November.",
        pauseAfterMs: 1200,
        keywords: ["tariff", "November"],
      },
    ]);

    const t0 = Date.now();
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    const sheet = await openMeetingSheet(window);

    // Play first 9 turns so the sheet reliably overflows by >150px
    for (let i = 0; i < 9; i++) {
      await playTurnRealtime(app, at(rendered, i));
    }
    await expect
      .poll(() => sheet.getByTestId("transcript-line").count(), { timeout: 90_000 })
      .toBeGreaterThanOrEqual(8);

    // Drop a Mark while recording and assert the timestamped bullet lands in the Note
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-mark"));
    await expect(window.getByTestId("mind-editor").locator("li p[data-meeting-time]")).toHaveCount(
      1,
    );

    // Scroll up inside the Transcript sheet and confirm auto-follow pauses + follow button shows
    const scroller = sheet.getByTestId("viewer-transcript");
    const scrollMetrics = await scroller.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    }));
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight + 60);
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    await expect(sheet.getByTestId("transcript-follow")).toBeVisible({ timeout: 5000 });
    const followShown = true;
    // Play next turn while scrolled up — scrollTop must NOT jump to bottom
    await playTurnRealtime(app, at(rendered, 9));
    await new Promise((r) => setTimeout(r, 2500));
    const afterIncomingTop = await scroller.evaluate((el) => el.scrollTop);
    const stayedScrolledUp = afterIncomingTop < 40;
    // Click Follow / Jump to live
    await pointAndClick(window, sheet.getByTestId("transcript-follow"));
    await expect(sheet.getByTestId("transcript-follow")).toBeHidden({ timeout: 5000 });

    // Play remaining turns
    for (let i = 10; i < rendered.length; i++) {
      await playTurnRealtime(app, at(rendered, i));
    }

    // Live in-Transcript Find (⌘F) inside the open Transcript sheet
    await window.keyboard.press("ControlOrMeta+f");
    const findBar = sheet.getByTestId("transcript-find-bar");
    await expect(findBar).toBeVisible();
    const findField = findBar.getByTestId("transcript-find-field");
    await expect(findField).toBeFocused();
    await findField.fill("Rotterdam");
    await expect(findBar.getByTestId("transcript-find-count")).toContainText("1");
    await window.keyboard.press("Escape");
    await expect(findBar).toHaveCount(0);

    // Search via ⌘K for a spoken word while still recording and jump to the Transcript match
    await new Promise((r) => setTimeout(r, 3000));
    const searchHits = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return core.searchDocumentText("Rotterdam");
    });
    await window.keyboard.press("ControlOrMeta+k");
    await expect(window.getByTestId("palette-search")).toBeFocused();
    await window.keyboard.type("Rotterdam");
    const paletteItem = window.getByTestId("palette-item").first();
    const paletteFound = await paletteItem
      .waitFor({ state: "visible", timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (paletteFound) {
      await window.keyboard.press("Enter");
    } else {
      await window.keyboard.press("Escape");
    }

    // Test Open beside while recording
    if (await sheet.isHidden().catch(() => true)) {
      await openMeetingSheet(window);
    }
    await openTranscriptBeside(window);
    await expect(
      window.locator('[data-testid="viewer-transcript"]:not([data-testid="meeting-sheet"] *)'),
    ).toBeVisible();

    await stopMeeting(window);
    await waitForMeetingSaved(window, meetingId);
    const { cues } = await readSavedVtt(dataDir, meetingId);
    const comparison = compareTranscriptToScript(rendered, cues);

    await recordMetrics("m5-sheet-interaction", {
      totalMs: Date.now() - t0,
      scrollMetrics,
      followShown,
      stayedScrolledUp,
      liveSearchHitsForRotterdam: searchHits.length,
      paletteFound,
      totalCues: cues.length,
      comparison,
    });

    expect(followShown).toBe(true);
    expect(stayedScrolledUp).toBe(true);
    expect(searchHits.length).toBeGreaterThan(0);
    expect(paletteFound).toBe(true);
    expect(cues.length).toBeGreaterThanOrEqual(10);
    expect(comparison.wrongSideCues).toEqual([]);
    expect(comparison.doubledCues).toEqual([]);
    expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.75);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

test("M7-own-ai: whole meeting on User's own AI alone (Call Help, AI Quick Summary, Write notes, Check, and post-stop states)", async () => {
  test.setTimeout(8 * 60_000);
  await mkdir(OWN_AI_STILLS_DIR, { recursive: true });
  const dataDir = await createStressFolder("m7-own-ai-full");
  const binDir = await realpath(await createStressFolder("m7-own-ai-bin"));
  const homeDir = await realpath(await createStressFolder("m7-own-ai-home"));
  const claudeShim = await installOwnAiClaudeShim(binDir);
  const rendered = await renderTurns(AUDIO_CACHE_DIR, SHORT_EN_TURNS);
  await seedSpeechModels(dataDir);

  const { app, window } = await launchMeetingApp(dataDir, {
    home: homeDir,
    ownAi: claudeShim,
    extraEnv: { STRESS_TARGET_CITATIONS: "8" },
  });
  try {
    await setWindowSize(app, window, 1100, 760);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    // Connect ONLY the User's own AI stand-in; assert zero built-in chat providers.
    const pairingId = await connectOwnAiClaude(window);
    // Enable floating Call Help panel and grant consent for AI Quick Summary through Settings › Meetings.
    await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.updateSettings({ device: { meetingPanel: true } });
    });
    const settings = await openSettings(window, "meetings");
    await settings.getByTestId("meeting-summary-route").selectOption(pairingId);
    await settings.getByTestId("meeting-summary-allow").click();
    await closeSettings(window);

    const t0 = Date.now();
    await recordMeeting(window);
    const { id: meetingId, mindId } = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const m = (await core.listMeetings()).find((each) => each.status === "recording");
      return { id: m?.id ?? "", mindId: m?.mindId ?? "" };
    });
    expect(meetingId).toBeTruthy();

    // Play the real meeting turns so confirmed cues arrive on both sides.
    for (const turn of rendered) {
      await playTurnRealtime(app, turn);
    }
    await expect
      .poll(
        () =>
          window.evaluate(async (id) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await core.listMeetings()).find((m) => m.id === id)?.transcript?.lines ?? 0;
          }, meetingId),
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(4);

    // 1. Live Call Help on User's own AI: "Say no politely" + typed question return verified time-cited lines.
    const panel = await panelOf(app);
    await pressHelpPrompt(panel, translate("en", "meetings.help.no"));
    await expect(panel.getByTestId("help-suggestion").first()).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByTestId("help-option").first()).toBeVisible({ timeout: 30_000 });
    const firstHelpText = await panel.getByTestId("help-suggestion").first().innerText();
    expect(firstHelpText.trim().length).toBeGreaterThan(10);

    // Document-searching button ("Check what was said") is intentionally tool-free on own-AI path -> insufficient.
    await pressHelpPrompt(panel, translate("en", "meetings.help.check"));
    await expect(panel.getByTestId("help-suggestion").first()).toContainText(
      translate("en", "meetings.help.agent.insufficient"),
      { timeout: 30_000 },
    );

    // Typed question in Call Help field about spoken figures -> verified time-cited answer.
    await pointAndClick(panel, panel.getByTestId("quick-note-field"));
    await panel.keyboard.type("What did we agree about Rotterdam solar?");
    await panel.keyboard.press("Enter");
    await expect(
      panel.getByTestId("help-suggestion").first().getByTestId("help-heading"),
    ).toHaveText("What did we agree about Rotterdam solar?", { timeout: 30_000 });
    await expect(panel.getByTestId("help-suggestion").first()).toHaveAttribute(
      "data-status",
      "done",
      { timeout: 30_000 },
    );
    await expect(panel.getByTestId("help-option").first()).toBeVisible({ timeout: 30_000 });

    await new Promise((r) => setTimeout(r, 3000));
    await stopMeeting(window);
    const saved = await waitForMeetingSaved(window, meetingId);
    expect(saved.transcript?.state).toBe("saved");

    // 2. AI Quick Summary on User's own AI: summary text + decisions/actions with original speech source.
    const summaryText = window.getByTestId("meeting-summary-text");
    await expect(summaryText).toBeVisible({ timeout: 45_000 });
    const summaryItems = window.getByTestId("meeting-summary-items");
    await expect(summaryItems).toBeVisible({ timeout: 45_000 });
    await summaryItems.locator("summary").click();
    await expect(summaryItems.getByTestId("meeting-summary-item").first()).toBeVisible({
      timeout: 15_000,
    });

    // 3. Post-stop: NO "Filling in the note on this computer…" auto-fill line; "Write notes" shows instead.
    await expect(window.getByTestId("meeting-fill-line")).toHaveCount(0);
    const writeNotesBtn = window.getByTestId("meeting-write-notes");
    await expect(writeNotesBtn).toBeVisible({ timeout: 30_000 });
    await window.screenshot({
      path: join(OWN_AI_STILLS_DIR, "stopped-own-ai-en-1100.png"),
      animations: "disabled",
    });

    // 4. Press "Write notes" -> Note fills, automatic Check runs on User's own AI, and Add all lands the Transcript Citations (#4392).
    const tWrite0 = Date.now();
    await pointAndClick(window, writeNotesBtn);
    await expect(writeNotesBtn).toHaveCount(0);
    await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 90_000,
    });
    const editor = window.getByTestId("mind-editor");
    const checkBtn = noteCheck(window);
    await expect(checkBtn).toHaveAttribute("data-state", "checked", { timeout: 90_000 });
    const card = await checkCard(window);
    const addAll = card.getByTestId("found-passages-add");
    await expect(addAll).toBeVisible({ timeout: 30_000 });
    await pointAndClick(window, addAll);
    await expect(card.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 15_000 });
    await window.keyboard.press("Escape");
    await expect
      .poll(() => editor.getByTestId("citation").count(), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(6);
    const writeAndCheckMs = Date.now() - tWrite0;
    const citationCount = await editor.getByTestId("citation").count();
    await window.screenshot({
      path: join(OWN_AI_STILLS_DIR, "filled-and-checked-own-ai-en-1100.png"),
      animations: "disabled",
    });

    await recordMetrics("m7-own-ai-full", {
      totalMs: Date.now() - t0,
      writeAndCheckMs,
      mindId,
      meetingId,
      citationCount,
      checkState: await checkBtn.getAttribute("data-state"),
      summaryChars: ((await summaryText.textContent()) ?? "").length,
      summaryItemCount: await summaryItems.getByTestId("meeting-summary-item").count(),
    });
  } finally {
    await closeMeetingApp(app, dataDir);
    await removeStressFolder(binDir);
    await removeStressFolder(homeDir);
  }

  // 5. Capture & assert what a person sees after Stop with (a) no AI connected and (b) own AI not shared with the Note.
  for (const mode of ["no-ai", "unshared-own-ai"] as const) {
    const dir = await createStressFolder(`m7-${mode}`);
    const bin = await realpath(await createStressFolder(`m7-${mode}-bin`));
    const home = await realpath(await createStressFolder(`m7-${mode}-home`));
    const shim = mode === "unshared-own-ai" ? await installOwnAiClaudeShim(bin) : undefined;
    const { app: a2, window: w2 } = await launchApp(dir, {
      home,
      ...(shim ? { ownAi: shim } : {}),
      transcriber: {
        live: true,
        lines: ["Rotterdam solar roof cut warehouse electricity use by twenty-two percent."],
      },
    });
    try {
      await setWindowSize(a2, w2, 1100, 760);
      await acceptPlainTextKeys(w2);
      await dismissChatSetup(w2);
      await configureLocalMeetings(w2);
      if (mode === "unshared-own-ai") {
        const otherFolder = await w2.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const folder = await core.createLibraryGroup({ name: "Other folder", description: "" });
          return folder.id;
        });
        await connectOwnAiClaude(w2, [otherFolder]);
      }
      await recordMeeting(w2);
      await firstTranscriptLine(w2);
      await stopMeeting(w2);
      const fillLine = w2.getByTestId("meeting-fill-line");
      await expect(fillLine).toBeVisible({ timeout: 30_000 });
      await expect(w2.getByTestId("meeting-write-notes")).toHaveCount(0);
      if (mode === "no-ai") {
        await expect(fillLine).toContainText(translate("en", "meetings.fill.problem.noModel"));
        await expect(fillLine.getByTestId("meeting-fill-connect")).toHaveText(
          translate("en", "agents.install.connectYourAi"),
        );
      } else {
        await expect(fillLine).toContainText(
          translate("en", "meetings.fill.problem.agentUnreached", { agent: "Claude Code" }),
        );
        await expect(fillLine.getByTestId("meeting-fill-connect")).toHaveText(
          translate("en", "meetings.notesAgent.settings"),
        );
      }
      await w2.screenshot({
        path: join(OWN_AI_STILLS_DIR, `stopped-${mode}-en-1100.png`),
        animations: "disabled",
      });
      if (mode === "unshared-own-ai") {
        await w2.evaluate(async () => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const [meeting] = await core.listMeetings();
          const folder = (await core.getLibrary()).groups.find(
            ({ name }) => name === "Other folder",
          );
          if (!meeting || !folder) throw new Error("No meeting or no Folder.");
          await core.moveToFolder({ mindIds: [meeting.mindId], folderId: folder.id });
        });
        await expect(w2.getByTestId("meeting-write-notes")).toBeVisible();
        await expect(fillLine).toHaveCount(0);
      }
    } finally {
      await closeMeetingApp(a2, dir);
      await removeStressFolder(bin);
      await removeStressFolder(home);
    }
  }

  // Voice memo with only the User's own AI connected: shows memo ready line + Write notes (not "connect your AI first"), writes cited notes, and auto-checks.
  {
    const dir = await createStressFolder("m7-memo-own-ai");
    const home = await realpath(await createStressFolder("m7-memo-own-ai-home"));
    const bin = await realpath(await createStressFolder("m7-memo-own-ai-bin"));
    const shim = await installOwnAiClaudeShim(bin);
    const { app: a3, window: w3 } = await launchApp(dir, {
      home,
      ownAi: shim,
      transcriber: {
        live: true,
        lines: ["Rotterdam solar roof cut warehouse electricity use by twenty-two percent."],
      },
      extraEnv: { STRESS_TARGET_CITATIONS: "4" },
    });
    try {
      await setWindowSize(a3, w3, 1100, 760);
      await acceptPlainTextKeys(w3);
      await dismissChatSetup(w3);
      await configureLocalMeetings(w3);
      await connectOwnAiClaude(w3);

      await pointAndClick(w3, w3.getByTestId("plus-menu"));
      await pointAndClick(w3, w3.getByTestId("plus-record-memo"));
      await expect
        .poll(
          async () =>
            w3.evaluate(async () => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (
                (await core.listMeetings()).find((m) => m.kind === "memo")?.transcript?.lines ?? 0
              );
            }),
          { timeout: 30_000 },
        )
        .toBeGreaterThanOrEqual(1);
      await pointAndClick(w3, w3.getByTestId("meeting-bar").getByTestId("meeting-stop"));
      const agentLine = w3.getByTestId("meeting-agent-notes");
      await expect(agentLine).toBeVisible({ timeout: 30_000 });
      await expect(w3.getByTestId("meeting-fill-line")).toHaveCount(0);
      await expect(agentLine).toContainText(translate("en", "memos.notesAgent.ready"));
      await expect(agentLine).toContainText(translate("en", "meetings.foot.writeNotes"));
      await w3.screenshot({
        path: join(OWN_AI_STILLS_DIR, "stopped-memo-own-ai-en-1100.png"),
        animations: "disabled",
      });

      await pointAndClick(
        w3,
        agentLine.getByRole("button", {
          name: translate("en", "meetings.foot.writeNotes"),
        }),
      );
      await expect(w3.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 60_000,
      });
      await expect(agentLine).toHaveCount(0);
      await expect(noteCheck(w3)).toHaveAttribute("data-state", "checked", { timeout: 60_000 });
      const memoCard = await checkCard(w3);
      const memoAddAll = memoCard.getByTestId("found-passages-add");
      await expect(memoAddAll).toBeVisible({ timeout: 30_000 });
      await pointAndClick(w3, memoAddAll);
      await expect(memoCard.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 15_000 });
      await w3.keyboard.press("Escape");
      expect(await w3.getByTestId("mind-editor").getByTestId("citation").count()).toBeGreaterThan(
        0,
      );
    } finally {
      await closeMeetingApp(a3, dir);
      await removeStressFolder(bin);
      await removeStressFolder(home);
    }
  }
});

test("M7b-own-ai-ungrounded: Check flags ungrounded meeting notes as 'look' with the count", async () => {
  test.setTimeout(3 * 60_000);
  const dataDir = await createStressFolder("m7b-own-ai-ungrounded");
  const binDir = await realpath(await createStressFolder("m7b-own-ai-ungrounded-bin"));
  const homeDir = await realpath(await createStressFolder("m7b-own-ai-ungrounded-home"));
  const claudeShim = await installOwnAiClaudeShim(binDir);
  const { app, window } = await launchApp(dataDir, {
    home: homeDir,
    ownAi: claudeShim,
    computerSound: "silent",
    transcriber: {
      live: true,
      lines: [
        "Third quarter revenue reached 48 million dollars.",
        "Operating margin improved to 18 percent after the solar roof upgrade finished in August.",
      ],
    },
    extraEnv: {
      STRESS_TARGET_CITATIONS: "4",
      STRESS_MEETING_FILL_UNGROUNDED: "1",
    },
  });
  try {
    await setWindowSize(app, window, 1100, 760);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await connectOwnAiClaude(window);

    const expectedLines = [
      "Third quarter revenue reached 48 million dollars.",
      "Operating margin improved to 18 percent after the solar roof upgrade finished in August.",
    ];
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings())[0]?.id ?? "";
    });
    await firstTranscriptLine(window);
    await expect
      .poll(
        () =>
          window.evaluate(async () => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            return (await core.listMeetings())[0]?.transcript?.lines ?? 0;
          }),
        { timeout: 30_000 },
      )
      .toBeGreaterThanOrEqual(2);
    await stopMeeting(window);
    await waitForMeetingSaved(window, meetingId);
    const { cues } = await readSavedVtt(dataDir, meetingId);
    expect(cues.length).toBeGreaterThanOrEqual(2);
    expect(cues.every((cue) => expectedLines.includes(cue.text))).toBe(true);
    const writeNotesBtn = window.getByTestId("meeting-write-notes");
    await expect(writeNotesBtn).toBeVisible({ timeout: 30_000 });
    await pointAndClick(window, writeNotesBtn);
    await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 90_000,
    });
    const checkBtn = noteCheck(window);
    await expect(checkBtn).toHaveAttribute("data-state", "look", { timeout: 90_000 });
    // Ungrounded fill always emits targetCitations (4) "Point 1..4" bullets plus 1 ungrounded intro and 1 ungrounded follow-up;
    // every saved cue is one of the two numeric lines (48 / 18), so all 6 sentences need a look regardless of cue count.
    await expect(checkBtn).toHaveAttribute("title", "6 need a look");
    await pointAndClick(window, checkBtn);
    await expect(window.getByRole("dialog")).toContainText("6 need a look");
  } finally {
    await closeMeetingApp(app, dataDir);
    await removeStressFolder(binDir);
    await removeStressFolder(homeDir);
  }
});

test("M8: prepare next meeting from an earlier meeting and Folder Documents on User's own AI (en & zh-CN)", async () => {
  test.setTimeout(5 * 60_000);
  const results: Record<string, unknown> = {};
  for (const lang of ["en", "zh-CN"] as const) {
    const dataDir = await createStressFolder(`m8-brief-${lang}`);
    const binDir = await realpath(await createStressFolder(`m8-brief-bin-${lang}`));
    const homeDir = await realpath(await createStressFolder(`m8-brief-home-${lang}`));
    const claudeShim = await installOwnAiClaudeShim(binDir);
    const zh = lang === "zh-CN";
    const title = zh ? "北桥季度评审" : "Northbridge quarterly review";
    const tomorrow = Date.now() + 180_000;
    const makeEvent = (id: string, name: string, at: number): SystemCalendarEvent => ({
      calendarId: "stress-cal",
      id,
      externalId: id,
      occurrence: null,
      title: name,
      start: new Date(at).toISOString(),
      end: new Date(at + 60_000).toISOString(),
      allDay: false,
      status: "confirmed",
      organizer: null,
      attendees: [{ name: "Lee", email: "lee@northbridge.test", self: false, status: "accepted" }],
      url: null,
      notes: "",
      location: null,
    });
    const past = makeEvent("past-call", zh ? "上次条款讨论" : "Initial terms", tomorrow - 600_000);
    const next = makeEvent("next-call", title, tomorrow);
    const speech = zh ? "我周五带样品过来。" : "I will bring the samples on Friday.";
    const docLines = zh
      ? ["年费为五百四十元。", "付款期限为三十天。"]
      : ["The annual rate is $540.", "Payment is due within 30 days."];
    const docFile = join(dataDir, `${title}.txt`);
    await writeFile(docFile, docLines.join("\n"));

    const { app, window } = await launchMeetingApp(dataDir, {
      real: [],
      home: homeDir,
      ownAi: claudeShim,
      computerSound: "silent",
      transcriber: { live: true, lines: [speech] },
      systemCalendar: {
        access: "allowed",
        calendars: [{ id: "stress-cal", title: "Work", source: "local", kind: "local" }],
        events: [past, next],
      },
    });
    try {
      const t0 = Date.now();
      await setWindowSize(app, window, 1440, 900);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      if (zh) await setLanguage(window, lang);
      await connectOwnAiClaude(window);
      const bridge = await coreOf(window);
      const meetingId = await bridge.evaluate(
        async (c, { file, start, end, priorTitle }) => {
          await c.updateSettings({ device: { meetingNoticeAccepted: true, meetingPanel: false } });
          await c.addDocuments([file]);
          await c.connectCalendar("mac");
          const events = await c.listCalendarEvents({ from: start, to: end });
          const previous = events.find((e) => e.title === priorTitle);
          if (!previous) throw new Error("Missing prior event");
          const note = await c.takeEventNotes(previous.id);
          const call = await c.createMeeting({ mindId: note.mindId });
          await c.startMeeting({ meetingId: call.id, systemAudio: false });
          return call.id;
        },
        { file: docFile, start: past.start, end: next.end, priorTitle: past.title },
      );

      await expect
        .poll(
          () =>
            bridge.evaluate(
              async (c, id) =>
                (await c.listMeetings()).find((m) => m.id === id)?.transcript?.lines ?? 0,
              meetingId,
            ),
          { timeout: 30_000 },
        )
        .toBeGreaterThan(0);
      await bridge.evaluate((c, id) => c.stopMeeting(id), meetingId);
      await expect
        .poll(
          () =>
            bridge.evaluate(
              async (c) => (await c.listDocuments()).filter((d) => d.status === "ready").length,
            ),
          { timeout: 30_000 },
        )
        .toBeGreaterThanOrEqual(2);

      await window.getByTestId("sidebar-home").click();
      const row = window.getByTestId("home-meeting").filter({ hasText: title });
      await row.getByTestId("home-take-notes").click();
      await bridge.evaluate(async (c, name) => {
        const mind = (await c.listMinds()).find((m) => m.title === name);
        const doc = (await c.listDocuments()).find((d) => d.name === name);
        if (!mind || !doc) throw new Error("Missing meeting Note or Document");
        const group = await c.createLibraryGroup({ name: "Brief Folder", description: "" });
        await c.moveToFolder({ mindIds: [mind.id], documentIds: [doc.id], folderId: group.id });
      }, title);

      const tBriefStart = Date.now();
      const eventBar = window.getByTestId("event-bar");
      await eventBar
        .getByRole("button", { name: translate(lang, "meetings.brief.title"), exact: true })
        .click();
      await eventBar
        .getByRole("button", { name: zh ? /准备简报/ : /Prepare with Claude Code/ })
        .click();
      const questions = window.getByTestId("meeting-brief-questions");
      await expect(questions.getByRole("listitem")).toHaveCount(3, { timeout: 30_000 });
      const briefReadyMs = Date.now() - tBriefStart;

      for (const expectedLine of [...docLines, speech]) {
        await expect(questions).toContainText(expectedLine);
      }
      await window
        .getByTestId("meeting-brief")
        .getByRole("button", { name: translate(lang, "meetings.brief.keep"), exact: true })
        .click();
      await expect(window.getByTestId("mind-editor")).toContainText(speech);
      results[lang] = { briefReadyMs, totalMs: Date.now() - t0, passed: true };
    } finally {
      await closeMeetingApp(app, dataDir);
      await removeStressFolder(binDir);
      await removeStressFolder(homeDir);
    }
  }
  await recordMetrics("m8-prepare-next", results);
});

test("M9: two meetings in a row (zero cross-talk) and refusing a second while one records", async () => {
  test.setTimeout(8 * 60_000);
  const dataDir = await createStressFolder("m9-two-in-a-row");
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    const call1 = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "them",
        voice: "Daniel",
        text: "First meeting covers the Helsinki harbour expansion budget.",
        pauseAfterMs: 1200,
        keywords: ["Helsinki", "harbour"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Understood, Helsinki phase one starts in February.",
        pauseAfterMs: 1200,
        keywords: ["Helsinki", "February"],
      },
    ]);
    const call2 = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "them",
        voice: "Daniel",
        text: "Second meeting covers the Kyoto robotics supplier audit.",
        pauseAfterMs: 1200,
        keywords: ["Kyoto", "robotics"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Confirmed, Kyoto quality checks finish next Tuesday.",
        pauseAfterMs: 1200,
        keywords: ["Kyoto", "Tuesday"],
      },
    ]);

    const t0 = Date.now();
    // Meeting 1
    await recordMeeting(window);
    const id1 = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    for (const turn of call1) await playTurnRealtime(app, turn);

    // Attempt to start a second meeting while Meeting 1 is recording -> must refuse
    const refusedMessage = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      try {
        const m = await core.createMeeting({});
        await core.startMeeting({ meetingId: m.id });
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    });
    expect(refusedMessage).toBeTruthy();

    await new Promise((r) => setTimeout(r, 3000));
    await stopMeeting(window);
    await waitForMeetingSaved(window, id1);

    // Meeting 2 immediately after
    await recordMeeting(window);
    const id2 = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    expect(id2).toBeTruthy();
    expect(id2).not.toBe(id1);
    for (const turn of call2) await playTurnRealtime(app, turn);
    await new Promise((r) => setTimeout(r, 3500));
    await stopMeeting(window);
    await waitForMeetingSaved(window, id2);

    const vtt1 = await readSavedVtt(dataDir, id1);
    const vtt2 = await readSavedVtt(dataDir, id2);
    const text1 = vtt1.cues.map((c) => c.text).join(" ");
    const text2 = vtt2.cues.map((c) => c.text).join(" ");

    await recordMetrics("m9-two-in-a-row", {
      totalMs: Date.now() - t0,
      refusedMessage,
      meeting1: { id: id1, cues: vtt1.cues.length, text: text1 },
      meeting2: { id: id2, cues: vtt2.cues.length, text: text2 },
      crossTalk1HasKyoto: /kyoto/i.test(text1),
      crossTalk2HasHelsinki: /helsinki/i.test(text2),
    });

    expect(text1).toMatch(/Helsinki/i);
    expect(text1).not.toMatch(/Kyoto/i);
    expect(text2).toMatch(/Kyoto/i);
    expect(text2).not.toMatch(/Helsinki/i);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

test("M10: close Note tab and reopen mid-recording without losing audio or Transcript lines", async () => {
  test.setTimeout(6 * 60_000);
  const dataDir = await createStressFolder("m10-close-reopen");
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1100, 760);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    const turns = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "them",
        voice: "Daniel",
        text: "Before closing the tab, Lisbon freight volume rose nine percent.",
        pauseAfterMs: 1200,
        keywords: ["Lisbon", "freight"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "While the tab is closed, confirm the Antwerp depot lease renewal.",
        pauseAfterMs: 1200,
        keywords: ["Antwerp", "lease"],
      },
      {
        side: "them",
        voice: "Daniel",
        text: "After reopening the tab, Zurich insurance coverage is finalized.",
        pauseAfterMs: 1400,
        keywords: ["Zurich", "insurance"],
      },
    ]);

    const t0 = Date.now();
    await recordMeeting(window);
    const { id: meetingId, mindId } = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const m = (await core.listMeetings()).find((each) => each.status === "recording");
      return { id: m?.id ?? "", mindId: m?.mindId ?? "" };
    });
    await playTurnRealtime(app, at(turns, 0));

    // Close the active Note tab mid-recording
    const tab = window.locator(`[data-testid="mind-tab"][data-mind-id="${mindId}"]`);
    await tab.hover();
    await pointAndClick(window, tab.locator("..").getByTestId("tab-close"));
    await expect(tab).toHaveCount(0);

    // Play speech while tab is closed — recording must keep going!
    await playTurnRealtime(app, at(turns, 1));
    const statusWhileClosed = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.id === id)?.status ?? null;
    }, meetingId);
    expect(statusWhileClosed).toBe("recording");

    // Reopen the Note from All page
    await openFromAllByKey(window, `mind:${mindId}`);
    await expect(window.getByTestId("meeting-foot")).toHaveAttribute("data-status", "recording");

    await playTurnRealtime(app, at(turns, 2));
    await new Promise((r) => setTimeout(r, 3500));
    await stopMeeting(window);
    await waitForMeetingSaved(window, meetingId);

    const { cues, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
    const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);
    await recordMetrics("m10-close-reopen", {
      totalMs: Date.now() - t0,
      statusWhileClosed,
      comparison,
      cues: cues.map((c) => `[${c.startMs}-${c.endMs}] ${c.speaker}: ${c.text}`),
    });

    expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.8);
    expect(comparison.wrongSideCues).toEqual([]);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

test("M11: graceful quit, hard kill (SIGKILL), and transcription utility crash mid-recording", async () => {
  test.setTimeout(10 * 60_000);
  const report: Record<string, unknown> = {};

  // Part A: Kill transcription utility process mid-recording -> must auto-restart & fill gap after Stop
  {
    const dataDir = await createStressFolder("m11a-utility-kill");
    await seedSpeechModels(dataDir);
    const { app, window } = await launchMeetingApp(dataDir);
    try {
      await setWindowSize(app, window, 1600, 900);
      await dismissChatSetup(window);
      await configureLocalMeetings(window);
      await installScriptedCapture(app);

      const turns = await renderTurns(AUDIO_CACHE_DIR, [
        {
          side: "them",
          voice: "Daniel",
          text: "Before the speech process stops, Oslo shipment revenue is twenty million.",
          pauseAfterMs: 1200,
          keywords: ["Oslo", "revenue"],
        },
        {
          side: "me",
          voice: "Samantha",
          text: "Right during the speech crash, Bergen cold storage stays fully booked.",
          pauseAfterMs: 1200,
          keywords: ["Bergen", "storage"],
        },
        {
          side: "them",
          voice: "Daniel",
          text: "After automatic recovery, Stockholm delivery targets remain on track.",
          pauseAfterMs: 1500,
          keywords: ["Stockholm", "targets"],
        },
      ]);

      await recordMeeting(window);
      const meetingId = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
      });
      await playTurnRealtime(app, at(turns, 0));
      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await core.listMeetings()).find((m) => m.id === id)?.transcript?.lines ?? 0;
            }, meetingId),
          { timeout: 60_000 },
        )
        .toBeGreaterThan(0);

      // Identify the exact transcription utility process via ProcessMetric.name ("IncarnaMind transcription").
      const transcriberProc = await findTranscriberProcess(app);
      expect(transcriberProc).not.toBeNull();
      expect(transcriberProc?.name).toBe("IncarnaMind transcription");
      if (transcriberProc) process.kill(transcriberProc.pid, "SIGKILL");

      // Speak turn 1 ("Bergen") during the crash/restart window.
      await playTurnRealtime(app, at(turns, 1));

      // Wait for automatic restart of a NEW "IncarnaMind transcription" PID and live state BEFORE speaking turn 2.
      let restartedProc: { pid: number; name: string; serviceName: string } | null = null;
      await expect
        .poll(
          async () => {
            restartedProc = await findTranscriberProcess(app);
            if (!restartedProc || restartedProc.pid === transcriberProc?.pid) return null;
            const state = await window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (
                (await core.listMeetings()).find((m) => m.id === id)?.transcript?.state ?? null
              );
            }, meetingId);
            return state === "live" || state === "behind" ? restartedProc.pid : null;
          },
          { timeout: 60_000 },
        )
        .not.toBeNull();

      // Speak turn 2 ("Stockholm") after restart and verify it appears LIVE in the Transcript sheet
      // while STILL recording (proving live crash recovery independently of Stop's post-call catch-up).
      const sheet = await openMeetingSheet(window);
      await playTurnRealtime(app, at(turns, 2));
      await expect
        .poll(
          async () => {
            const lines = await sheet.getByTestId("transcript-line").allInnerTexts();
            const meeting = await window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await core.listMeetings()).find((m) => m.id === id) ?? null;
            }, meetingId);
            return {
              hasStockholm: lines.some((text) => /stockholm|delivery|targets/i.test(text)),
              lines,
              transcriptState: meeting?.transcript?.state ?? null,
              transcriptLines: meeting?.transcript?.lines ?? 0,
              problem: meeting?.transcript?.problem ?? null,
            };
          },
          { timeout: 30_000 },
        )
        .toMatchObject({ hasStockholm: true });
      const stillRecordingBeforeStop = await window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.id === id)?.status ?? null;
      }, meetingId);
      expect(stillRecordingBeforeStop).toBe("recording");

      await stopMeeting(window);
      const saved = await waitForMeetingSaved(window, meetingId);
      const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
      const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);
      report.utilityCrash = {
        killedPid: transcriberProc?.pid ?? null,
        killedName: transcriberProc?.name ?? null,
        restartedPid: (restartedProc as { pid: number } | null)?.pid ?? null,
        recoveredLiveBeforeStop: stillRecordingBeforeStop === "recording",
        savedState: saved.transcript?.state,
        gaps,
        comparison,
        cues: cues.map((c) => `[${c.startMs}-${c.endMs}] ${c.speaker}: ${c.text}`),
      };
      expect(comparison.nonMonotonicCount).toBe(0);
      expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.65);
    } finally {
      await closeMeetingApp(app, dataDir);
    }
  }

  // Part B: Hard SIGKILL of main Electron process mid-recording (>12s so >=1 WAV part is on disk)
  {
    const dataDir = await createStressFolder("m11b-sigkill-main");
    await seedSpeechModels(dataDir);
    const first = await launchMeetingApp(dataDir);
    let meetingId = "";
    const turns = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "them",
        voice: "Daniel",
        text: "First stretch before kill covers the Dublin warehouse lease terms and quarterly pricing.",
        pauseAfterMs: 1200,
        keywords: ["Dublin", "warehouse"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "Confirming Dublin pallet rates stay fixed through December thirty first.",
        pauseAfterMs: 1200,
        keywords: ["Dublin", "December"],
      },
      {
        side: "them",
        voice: "Daniel",
        text: "After relaunch and resume, Munich customs clearance is approved.",
        pauseAfterMs: 1500,
        keywords: ["Munich", "customs"],
      },
    ]);
    try {
      await setWindowSize(first.app, first.window, 1600, 900);
      await dismissChatSetup(first.window);
      await configureLocalMeetings(first.window);
      await installScriptedCapture(first.app);

      await recordMeeting(first.window);
      meetingId = await first.window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
      });
      await playTurnRealtime(first.app, at(turns, 0));
      await playTurnRealtime(first.app, at(turns, 1));
      // Wait until at least one 10s part is written to disk
      await expect
        .poll(() => listParts(meetingFolder(dataDir, meetingId)).length, { timeout: 30_000 })
        .toBeGreaterThanOrEqual(2);
      // Plant a simulated half-written .writing file to verify recovery cleans it
      await writeFile(
        join(meetingFolder(dataDir, meetingId), "microphone-0000090000.wav.writing"),
        Buffer.alloc(1024),
      );

      // SIGKILL our own main Electron process!
      const mainPid = first.app.process().pid;
      expect(mainPid).toBeTruthy();
      if (mainPid) process.kill(mainPid, "SIGKILL");
      await new Promise((r) => setTimeout(r, 1500));
    } catch {
      // Expected disconnect on SIGKILL
    }

    // Relaunch on the same dataDir -> must recover paused/interrupted, clean .writing, keep parts & lines
    const second = await launchMeetingApp(dataDir);
    try {
      await setWindowSize(second.app, second.window, 1600, 900);
      await installScriptedCapture(second.app);
      const recovered = await second.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.id === id) ?? null;
      }, meetingId);
      const remainingFiles = await readdir(meetingFolder(dataDir, meetingId)).catch(() => []);
      const leftoverWriting = remainingFiles.filter((f) => f.endsWith(".writing"));

      // Resume recording, speak turn 3, stop, and check saved Transcript
      await second.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.resumeMeeting(id);
      }, meetingId);
      await playTurnRealtime(second.app, at(turns, 2));
      await new Promise((r) => setTimeout(r, 3500));
      await second.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.stopMeeting(id);
      }, meetingId);
      const finalMeeting = await waitForMeetingSaved(second.window, meetingId);
      const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
      const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);

      report.hardKillRecovery = {
        recoveredStatus: recovered?.status,
        recoveredPausedBy: recovered?.pausedBy,
        leftoverWriting,
        keptPartsBeforeResume: remainingFiles.filter((f) => f.endsWith(".wav")).length,
        finalStatus: finalMeeting.status,
        finalRecordedMs: finalMeeting.recordedMs,
        gaps,
        comparison,
        cues: cues.map((c) => `[${c.startMs}-${c.endMs}] ${c.speaker}: ${c.text}`),
      };

      expect(recovered?.status).toBe("paused");
      expect(recovered?.pausedBy).toBe("interrupted");
      expect(leftoverWriting).toEqual([]);
      expect(gaps.some((g) => g.reason === "interrupted")).toBe(true);
      expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.65);
    } finally {
      await closeMeetingApp(second.app, dataDir);
    }
  }

  // Part C: Graceful quit mid-recording -> relaunch -> recover & finish
  {
    const dataDir = await createStressFolder("m11c-graceful-quit");
    await seedSpeechModels(dataDir);
    const first = await launchMeetingApp(dataDir);
    let meetingId = "";
    const turns = await renderTurns(AUDIO_CACHE_DIR, SHORT_EN_TURNS.slice(0, 2));
    try {
      await setWindowSize(first.app, first.window, 1600, 900);
      await dismissChatSetup(first.window);
      await configureLocalMeetings(first.window);
      await installScriptedCapture(first.app);
      await recordMeeting(first.window);
      meetingId = await first.window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
      });
      await playTurnRealtime(first.app, at(turns, 0));
      await playTurnRealtime(first.app, at(turns, 1));
      await first.app.close();
    } catch {
      await first.app.close().catch(() => undefined);
    }

    const second = await launchMeetingApp(dataDir);
    try {
      const recovered = await second.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.id === id) ?? null;
      }, meetingId);
      await second.window.evaluate(async (id) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.stopMeeting(id);
      }, meetingId);
      const saved = await waitForMeetingSaved(second.window, meetingId);
      const { cues, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
      const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);
      report.gracefulQuit = {
        recoveredStatus: recovered?.status,
        recoveredPausedBy: recovered?.pausedBy,
        savedState: saved.transcript?.state,
        cues: cues.length,
        comparison,
        text: cues.map((c) => c.text),
      };
      expect(recovered?.status).toBe("paused");
      expect(cues.length).toBeGreaterThan(0);
      expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.75);
      expect(comparison.wrongSideCues).toEqual([]);
    } finally {
      await closeMeetingApp(second.app, dataDir);
    }
  }

  await recordMetrics("m11-interruptions", report);
});

test("M12: disk nearly full mid-recording (real ENOSPC on mounted small volume)", async () => {
  test.skip(process.platform !== "darwin", "Small mounted disk image uses macOS hdiutil");
  test.setTimeout(5 * 60_000);
  const workDir = await createStressFolder("m12-disk-full");
  const dataDir = join(workDir, "data");
  const dmgPath = join(workDir, "tiny.dmg");
  const mountPoint = join(dataDir, "meetings");
  await mkdir(mountPoint, { recursive: true });
  await seedDatabase(dataDir, {});
  let mounted = false;
  try {
    await execFileAsync("hdiutil", [
      "create",
      "-size",
      "4m",
      "-fs",
      "HFS+",
      "-volname",
      "IMStressDisk",
      "-type",
      "UDIF",
      "-ov",
      dmgPath,
    ]);
    await execFileAsync("hdiutil", ["attach", "-nobrowse", "-mountpoint", mountPoint, dmgPath]);
    mounted = true;

    // Fill the 4 MiB volume leaving ~380 KB free (enough for 1 part, then ENOSPC on the 2nd!)
    const fillerPath = join(mountPoint, ".stress-filler");
    await writeFile(fillerPath, Buffer.alloc(3_500_000));

    await seedSpeechModels(dataDir);
    const { app, window } = await launchMeetingApp(dataDir);
    try {
      await setWindowSize(app, window, 1100, 760);
      await dismissChatSetup(window);
      await configureLocalMeetings(window);
      await installScriptedCapture(app);

      const turns = await renderTurns(AUDIO_CACHE_DIR, SHORT_EN_TURNS.slice(0, 3));
      await recordMeeting(window);
      const meetingId = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
      });

      // Play >12s of audio so 10s WAV writes fire and hit ENOSPC
      for (const turn of turns) await playTurnRealtime(app, turn);

      // Verify core reports saveError === "full" AND UI shows disk-full notice without crashing
      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await core.listMeetings()).find((m) => m.id === id)?.saveError ?? null;
            }, meetingId),
          { timeout: 30_000 },
        )
        .toBe("full");

      const sheet = await openMeetingSheet(window);
      const expectedFullLine = translate("en", "meetings.line.saveFailed.full");
      await expect(sheet.getByTestId("meeting-line-save")).toHaveText(expectedFullLine);

      // Free space by removing filler, play two turns -> saveError must clear!
      await rm(fillerPath, { force: true });
      await playTurnRealtime(app, at(turns, 0));
      await playTurnRealtime(app, at(turns, 1));

      await expect
        .poll(
          () =>
            window.evaluate(async (id) => {
              const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
              return (await core.listMeetings()).find((m) => m.id === id)?.saveError ?? null;
            }, meetingId),
          { timeout: 30_000 },
        )
        .toBeNull();

      await stopMeeting(window);
      const saved = await waitForMeetingSaved(window, meetingId);
      const { cues, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
      const partsOnDisk = listParts(meetingFolder(dataDir, meetingId)).length;
      const playedTurns = [...turns, at(turns, 0), at(turns, 1)];
      const comparison = compareTranscriptToScript(playedTurns, cues, rawNonMonotonicCount);

      await recordMetrics("m12-disk-full", {
        hitEnospc: true,
        expectedFullLineShown: true,
        recoveredAfterFreeingSpace: true,
        savedState: saved.transcript?.state,
        cues: cues.length,
        partsOnDisk,
        comparison,
      });

      expect(saved.transcript?.state).toBe("saved");
      expect(saved.saveError ?? null).toBeNull();
      expect(cues.length).toBeGreaterThanOrEqual(2);
      expect(partsOnDisk).toBeGreaterThanOrEqual(2);
      expect(comparison.nonMonotonicCount).toBe(0);
      expect(comparison.wrongSideCues).toEqual([]);
      expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.75);
    } finally {
      await app.close().catch(() => undefined);
    }
  } finally {
    if (mounted) {
      await execFileAsync("hdiutil", ["detach", "-force", mountPoint]).catch(() => undefined);
    }
    await removeStressFolder(workDir);
  }
});

test("M13: system sleep and wake mid-recording (powerMonitor suspend/resume)", async () => {
  test.setTimeout(6 * 60_000);
  const dataDir = await createStressFolder("m13-sleep-wake");
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    const turns = await renderTurns(AUDIO_CACHE_DIR, [
      {
        side: "them",
        voice: "Daniel",
        text: "Before sleep, our London distribution center opened on schedule.",
        pauseAfterMs: 1200,
        keywords: ["London", "distribution"],
      },
      {
        side: "me",
        voice: "Samantha",
        text: "After waking up, our Berlin inventory counts are verified.",
        pauseAfterMs: 1400,
        keywords: ["Berlin", "inventory"],
      },
    ]);

    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    await playTurnRealtime(app, at(turns, 0));
    await new Promise((r) => setTimeout(r, 1500));

    // Simulate OS suspend
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("suspend");
    });
    await new Promise((r) => setTimeout(r, 4000));

    // Simulate OS wake
    await app.evaluate(({ powerMonitor }) => {
      powerMonitor.emit("resume");
    });
    await new Promise((r) => setTimeout(r, 1000));

    await playTurnRealtime(app, at(turns, 1));
    await new Promise((r) => setTimeout(r, 3500));
    await stopMeeting(window);
    const saved = await waitForMeetingSaved(window, meetingId);
    const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
    const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);

    await recordMetrics("m13-sleep-wake", {
      recordedMs: saved.recordedMs,
      meetingGaps: saved.gaps,
      vttGaps: gaps,
      comparison,
      cues: cues.map((c) => `[${c.startMs}-${c.endMs}] ${c.speaker}: ${c.text}`),
    });

    expect(saved.gaps.some((g) => g.reason === "sleep")).toBe(true);
    expect(gaps.some((g) => g.reason === "sleep")).toBe(true);
    expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.75);
    expect(comparison.nonMonotonicCount).toBe(0);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

// protects=a line arriving in a live Transcript of an hour's meeting costs a few milliseconds of style and layout, measured at 100, 300, 600 and 1,200 turns, and no frame is dropped while lines arrive or the person scrolls up and down (#4351); fails_when=the style plus layout time of an arriving line at 1,200 turns passes 6 ms, or a frame is dropped while lines arrive or while the person scrolls up from the newest line, on a real Mac display; no_claim=hosted macOS, whose virtual display and shared CPU are only recorded, or the speed of speech recognition.
test("M15: a line arriving in a live Transcript of 1,200 turns costs under 6 ms and drops no frame", async () => {
  test.setTimeout(15 * 60_000);
  const live = await openLiveTranscript(1_300);
  try {
    const per: Record<number, ArrivingLine> = {};
    for (const turns of [100, 300, 600, 1_200]) per[turns] = await live.measureAt(turns);
    const arriving = await frameGaps(live.window, () => live.growTo(1_215));
    const scrolling = await frameGaps(live.window, () => scrollThroughTranscript(live.sheet));
    await recordMetrics("m15-long-live-transcript", { per, arriving, scrolling });

    const longest = per[1_200] as ArrivingLine;
    assertDisplayFrameBudget(() => {
      expect(longest.totalMs, "style + layout ms per arriving line at 1,200 turns").toBeLessThan(6);
      expect(arriving.droppedFrames, "frames dropped while lines arrive").toBe(0);
      expect(scrolling.droppedFrames, "frames dropped while scrolling").toBe(0);
    });
  } finally {
    await live.close();
  }
});
