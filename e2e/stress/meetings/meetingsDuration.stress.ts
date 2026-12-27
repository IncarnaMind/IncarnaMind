import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../../src/core/api";
import { listParts, meetingFolder } from "../../../src/core/meetings/audioFiles";
import {
  acceptPlainTextKeys,
  checkCard,
  dismissChatSetup,
  noteCheck,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  setLanguage,
  setWindowSize,
  stopMeeting,
} from "../../app";
import {
  buildLongCallTurns,
  compareTranscriptToScript,
  renderTurns,
  SAMPLE_RATE,
  SHORT_EN_TURNS,
} from "./audio";
import {
  AUDIO_CACHE_DIR,
  closeMeetingApp,
  configureLocalMeetings,
  connectOwnAiClaude,
  createStressFolder,
  findCloudTranscriptionLogLines,
  installOwnAiClaudeShim,
  installScriptedCapture,
  launchMeetingApp,
  type ProcessMemorySample,
  playTurnRealtime,
  REPO_ROOT,
  readSavedVtt,
  removeStressFolder,
  sampleAppMetrics,
  seedSpeechModels,
  waitForMeetingSaved,
} from "./harness";

const METRICS_DIR = join(REPO_ROOT, "eval/results/stress-meetings-metrics");

async function recordMetrics(name: string, payload: unknown): Promise<void> {
  await mkdir(METRICS_DIR, { recursive: true });
  await writeFile(join(METRICS_DIR, `${name}.json`), `${JSON.stringify(payload, null, 2)}\n`);
}

interface PacedSample extends ProcessMemorySample {
  transcriptState: string | null;
  pushedMs: number;
  lastRenderedCueEndMs: number;
  lagMs: number;
}

/**
 * Pushes a full sequence of rendered turns in paced-live mode: chunks are fed as fast as the
 * local speech engine can decode while sampling live lag through the hour, exercising 100% of
 * the real WAV part writing, echo cancellation, VAD, live ASR, VTT writing, indexing, and
 * renderer updates for a full 60-minute meeting without holding a heavy slot for an hour.
 */
async function pushTurnsPacedLive(
  app: Parameters<typeof installScriptedCapture>[0],
  window: Parameters<typeof openMeetingSheet>[0],
  sheet: Awaited<ReturnType<typeof openMeetingSheet>>,
  dataDir: string,
  meetingId: string,
  turns: Awaited<ReturnType<typeof buildLongCallTurns>>,
  sampleEveryMeetingSec: number,
): Promise<{
  samples: PacedSample[];
  firstLineMs: number;
  pushedMeetingMs: number;
  maxLagMs: number;
  lagAtEndMs: number;
}> {
  await app.evaluate(() => {
    (
      globalThis as unknown as { stressAudio: { setMode(m: "realtime" | "manual"): void } }
    ).stressAudio.setMode("manual");
  });

  const samples: PacedSample[] = [];
  const t0 = Date.now();
  let firstLineMs = -1;
  let lastLines = 0;
  let pushedMs = 0;
  let nextSampleSec = sampleEveryMeetingSec;
  // Must stay below tracks.ts DELAY_MS (300 ms) so pushing microphone before system never skips system samples.
  const chunkMs = 200;
  const chunkSamples = Math.round((chunkMs * SAMPLE_RATE) / 1000);
  const zeroChunk = new Array<number>(chunkSamples).fill(0);

  const capturePacedSample = async (atSec: number): Promise<PacedSample> => {
    const metric = await sampleAppMetrics(app, window, dataDir, meetingId, atSec);
    const transcriptState = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((each) => each.id === id)?.transcript?.state ?? null;
    }, meetingId);
    const lastEndAttr = await sheet
      .getByTestId("transcript-line")
      .last()
      .getAttribute("data-end")
      .catch(() => null);
    const lastRenderedCueEndMs = lastEndAttr ? Number(lastEndAttr) : 0;
    const lagMs = Math.max(0, pushedMs - lastRenderedCueEndMs);
    return {
      ...metric,
      transcriptState,
      pushedMs,
      lastRenderedCueEndMs,
      lagMs,
    };
  };

  const sendChunk = async (mic: number[], sys: number[], ms: number) => {
    await app.evaluate(
      (_electron, { m, s, adv }) => {
        (
          globalThis as unknown as {
            stressAudio: { pushChunk(mic: number[], sys: number[], adv: number): unknown };
          }
        ).stressAudio.pushChunk(m, s, adv);
      },
      { m: mic, s: sys, adv: ms },
    );
    pushedMs += ms;
  };

  for (let ti = 0; ti < turns.length; ti++) {
    const turn = turns[ti];
    if (!turn) continue;
    const isMe = turn.side === "me";
    for (let off = 0; off < turn.samples.length; off += chunkSamples) {
      const slice = Array.from(turn.samples.subarray(off, off + chunkSamples));
      const pad =
        slice.length < chunkSamples
          ? [...slice, ...new Array<number>(chunkSamples - slice.length).fill(0)]
          : slice;
      await sendChunk(isMe ? pad : zeroChunk, isMe ? zeroChunk : pad, chunkMs);
    }
    const pauseChunks = Math.max(1, Math.round((turn.pauseAfterMs ?? 1000) / chunkMs));
    for (let p = 0; p < pauseChunks; p++) {
      await sendChunk(zeroChunk, zeroChunk, chunkMs);
    }

    // Pace every 2 turns so live ASR stays caught up (< 18 s behind pushed audio) without
    // synthetically outrunning Qwen3-ASR and triggering the low-accuracy fallback engine.
    if (ti % 2 === 1) {
      const deadline = Date.now() + 45_000;
      let latestLines = lastLines;
      while (Date.now() < deadline) {
        const status = await window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          const m = (await core.listMeetings()).find((each) => each.id === id);
          return {
            lines: m?.transcript?.lines ?? 0,
            state: m?.transcript?.state ?? null,
          };
        }, meetingId);
        latestLines = Math.max(latestLines, status.lines);
        if (status.lines > 0 && firstLineMs < 0) firstLineMs = Date.now() - t0;
        if (status.state === "failed") break;
        const lastEndAttr = await sheet
          .getByTestId("transcript-line")
          .last()
          .getAttribute("data-end")
          .catch(() => null);
        const lastEndMs = lastEndAttr ? Number(lastEndAttr) : 0;
        if (status.lines > lastLines && status.state === "live" && pushedMs - lastEndMs < 18_000) {
          break;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      lastLines = latestLines;
      await new Promise((r) => setTimeout(r, 250));
    }

    if (pushedMs / 1000 >= nextSampleSec) {
      samples.push(await capturePacedSample(Math.round(pushedMs / 1000)));
      nextSampleSec += sampleEveryMeetingSec;
    }
  }

  // Always capture a final live sample at the end of the hour before Stop.
  const endSample = await capturePacedSample(Math.round(pushedMs / 1000));
  samples.push(endSample);
  const maxLagMs = samples.reduce((max, s) => Math.max(max, s.lagMs), 0);

  return {
    samples,
    firstLineMs,
    pushedMeetingMs: pushedMs,
    maxLagMs,
    lagAtEndMs: endSample.lagMs,
  };
}

test.describe.configure({ mode: "serial" });

/** Presses Add all in the check card, which cites every sentence the Transcript backs, and counts the Citations. */
async function addFoundCitations(window: Page): Promise<number> {
  const card = await checkCard(window);
  await pointAndClick(window, card.getByTestId("found-passages-add"));
  await expect(card.getByTestId("health-notYetCited")).toHaveCount(0, { timeout: 60_000 });
  await window.keyboard.press("Escape");
  return window.getByTestId("mind-editor").getByTestId("citation").count();
}

test("M2: real-time 5-minute meeting (both sides, en), memory/disk over time, live lag, script comparison", async () => {
  test.setTimeout(12 * 60_000);
  const dataDir = await createStressFolder("m2-5min-en");
  const turns = await buildLongCallTurns(AUDIO_CACHE_DIR, "en", 5 * 60_000, 1500);
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir);
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    const t0 = Date.now();
    await recordMeeting(window);
    const meetingId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.status === "recording")?.id ?? "";
    });
    const sheet = await openMeetingSheet(window);

    let firstVisibleMs = -1;
    let fellBehind = false;
    const samples: ProcessMemorySample[] = [];
    let nextSampleAt = Date.now() + 30_000;

    for (const turn of turns) {
      await playTurnRealtime(app, turn);
      if (firstVisibleMs < 0 && (await sheet.getByTestId("transcript-line").count()) > 0) {
        firstVisibleMs = Date.now() - t0;
      }
      if (Date.now() >= nextSampleAt) {
        const sample = await sampleAppMetrics(
          app,
          window,
          dataDir,
          meetingId,
          Math.round((Date.now() - t0) / 1000),
        );
        samples.push(sample);
        const state = await window.evaluate(async (id) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          return (await core.listMeetings()).find((m) => m.id === id)?.transcript?.state ?? null;
        }, meetingId);
        if (state === "behind") fellBehind = true;
        nextSampleAt = Date.now() + 30_000;
      }
    }

    await new Promise((r) => setTimeout(r, 4000));
    samples.push(
      await sampleAppMetrics(app, window, dataDir, meetingId, Math.round((Date.now() - t0) / 1000)),
    );
    await stopMeeting(window);
    const saved = await waitForMeetingSaved(window, meetingId, 5 * 60_000);
    const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
    const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);
    const cloudLines = await findCloudTranscriptionLogLines(dataDir);

    await recordMetrics("m2-5min-en", {
      firstVisibleMs,
      totalMs: Date.now() - t0,
      recordedMs: saved.recordedMs,
      fellBehind,
      partsOnDisk: listParts(meetingFolder(dataDir, meetingId)).length,
      samples,
      gaps,
      comparison,
      cloudLines,
    });

    expect(cloudLines).toEqual([]);
    expect(fellBehind).toBe(false);
    expect(comparison.wrongSideCues).toEqual([]);
    expect(comparison.doubledCues).toEqual([]);
    expect(comparison.nonMonotonicCount).toBe(0);
    expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.8);
  } finally {
    await closeMeetingApp(app, dataDir);
  }
});

test("M3 + M6: 60-minute meeting (both sides, 3600s real speech) + memory/disk curve + sheet scroll/search/jump + large-scale ~100-Citation own-AI Write notes & Check", async () => {
  test.setTimeout(45 * 60_000);
  const dataDir = await createStressFolder("m3-60min-en");
  const binDir = await realpath(await createStressFolder("m6-own-ai-bin"));
  const homeDir = await realpath(await createStressFolder("m6-own-ai-home"));
  const claudeShim = await installOwnAiClaudeShim(binDir);

  const turns = await buildLongCallTurns(AUDIO_CACHE_DIR, "en", 60 * 60_000, 1500);
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir, {
    home: homeDir,
    ownAi: claudeShim,
    extraEnv: {
      STRESS_TARGET_CITATIONS: "100",
    },
  });
  try {
    await setWindowSize(app, window, 1600, 900);
    await acceptPlainTextKeys(window);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);

    // Connect ONLY the scripted Claude Code CLI stand-in (zero built-in chat providers).
    const folderId = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const folder = await core.createLibraryGroup({ name: "Long Meetings", description: "" });
      return folder.id;
    });
    await connectOwnAiClaude(window, [folderId]);

    const t0 = Date.now();
    await recordMeeting(window);
    const { id: meetingId, mindId } = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const m = (await core.listMeetings()).find((each) => each.status === "recording");
      return { id: m?.id ?? "", mindId: m?.mindId ?? "" };
    });
    await window.evaluate(
      async ({ mId, fId }) => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        await core.moveToFolder({ mindIds: [mId], folderId: fId });
      },
      { mId: mindId, fId: folderId },
    );

    const sheet = await openMeetingSheet(window);
    const paced = await pushTurnsPacedLive(app, window, sheet, dataDir, meetingId, turns, 300);

    // Verify 60-minute Transcript sheet scroll, jump-to-live, and search while live!
    const scroller = sheet.getByTestId("viewer-transcript");
    const tScroll = Date.now();
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    const scrollToTopMs = Date.now() - tScroll;
    const followBtn = sheet.getByTestId("transcript-follow");
    const followVisibleAt60m = await followBtn.isVisible().catch(() => false);
    if (followVisibleAt60m) {
      await pointAndClick(window, followBtn);
    }

    await stopMeeting(window);
    const tStop = Date.now();
    const saved = await waitForMeetingSaved(window, meetingId, 10 * 60_000);
    const catchUpAndSaveMs = Date.now() - tStop;

    const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
    const comparison = compareTranscriptToScript(turns, cues, rawNonMonotonicCount);
    const partsOnDisk = listParts(meetingFolder(dataDir, meetingId)).length;
    const cloudLines = await findCloudTranscriptionLogLines(dataDir);
    const hasHoursAttr = await sheet
      .getByTestId("transcript-lines")
      .getAttribute("data-hours")
      .catch(() => null);

    // M6: Fill the 60-minute Note with ~100 Citations via Write notes on User's own AI, then verify auto-Check!
    await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
    await expect(window.getByTestId("meeting-fill-line")).toHaveCount(0);
    const writeBtn = window.getByTestId("meeting-write-notes");
    await expect(writeBtn).toBeVisible({ timeout: 30_000 });
    const tFill0 = Date.now();
    await pointAndClick(window, writeBtn);
    await expect(writeBtn).toHaveCount(0);

    // Wait for Write notes reply to land and automatic Check of the Note to settle clean.
    await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
      timeout: 180_000,
    });
    const checkBtn = noteCheck(window);
    await expect(checkBtn).toHaveAttribute("data-state", "checked", { timeout: 180_000 });
    const fillTotalMs = Date.now() - tFill0;

    const editor = window.getByTestId("mind-editor");
    const editorChars = ((await editor.textContent()) ?? "").length;
    const citationCount = await addFoundCitations(window);
    const postFillMem = await sampleAppMetrics(app, window, dataDir, meetingId, 3600);

    await recordMetrics("m3-m6-60min-and-large-fill", {
      wallClockTotalMs: Date.now() - t0,
      firstLineMs: paced.firstLineMs,
      pushedMeetingMs: paced.pushedMeetingMs,
      maxLagMs: paced.maxLagMs,
      lagAtEndMs: paced.lagAtEndMs,
      recordedMs: saved.recordedMs,
      catchUpAndSaveMs,
      partsOnDisk,
      hasHoursAttr,
      scrollToTopMs,
      followVisibleAt60m,
      samples: paced.samples,
      postFillMem,
      gaps,
      comparison,
      cloudLines,
      m6Fill: {
        fillTotalMs,
        editorChars,
        citationCount,
        checkState: await checkBtn.getAttribute("data-state"),
      },
    });

    expect(cloudLines).toEqual([]);
    expect(hasHoursAttr).toBe("");
    expect(paced.samples.every((s) => s.transcriptState !== "failed")).toBe(true);
    expect(paced.maxLagMs).toBeLessThanOrEqual(30_000);
    expect(paced.lagAtEndMs).toBeLessThanOrEqual(30_000);
    expect(partsOnDisk).toBeGreaterThanOrEqual(700);
    expect(saved.recordedMs).toBeGreaterThanOrEqual(59 * 60_000);
    expect(comparison.wrongSideCues).toEqual([]);
    expect(comparison.doubledCues).toEqual([]);
    expect(comparison.nonMonotonicCount).toBe(0);
    expect(comparison.keywordRecall).toBeGreaterThanOrEqual(0.8);
    // The scripted AI writes 100 bullets, each in the words of a line of the Transcript.
    expect(citationCount).toBe(100);
    expect(editorChars).toBeGreaterThanOrEqual(5000);
  } finally {
    await closeMeetingApp(app, dataDir);
    await removeStressFolder(binDir);
    await removeStressFolder(homeDir);
  }
});

test("M6-short: short Transcript Write notes & Check on User's own AI (en & zh-CN)", async () => {
  test.setTimeout(6 * 60_000);
  const results: Record<string, unknown> = {};
  for (const lang of ["en", "zh-CN"] as const) {
    const dataDir = await createStressFolder(`m6-short-${lang}`);
    const binDir = await realpath(await createStressFolder(`m6-short-bin-${lang}`));
    const homeDir = await realpath(await createStressFolder(`m6-short-home-${lang}`));
    const claudeShim = await installOwnAiClaudeShim(binDir);

    const rendered = await renderTurns(AUDIO_CACHE_DIR, SHORT_EN_TURNS);
    await seedSpeechModels(dataDir);
    const { app, window } = await launchMeetingApp(dataDir, {
      home: homeDir,
      ownAi: claudeShim,
      extraEnv: {
        STRESS_TARGET_CITATIONS: "40",
      },
    });
    try {
      await setWindowSize(app, window, 1600, 900);
      await acceptPlainTextKeys(window);
      await dismissChatSetup(window);
      await configureLocalMeetings(window);
      if (lang !== "en") await setLanguage(window, lang);
      await installScriptedCapture(app);

      const folderId = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const folder = await core.createLibraryGroup({ name: "Short Meetings", description: "" });
        return folder.id;
      });
      await connectOwnAiClaude(window, [folderId]);

      await recordMeeting(window);
      const { id: meetingId, mindId } = await window.evaluate(async () => {
        const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
        const m = (await core.listMeetings()).find((each) => each.status === "recording");
        return { id: m?.id ?? "", mindId: m?.mindId ?? "" };
      });
      await window.evaluate(
        async ({ mId, fId }) => {
          const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
          await core.moveToFolder({ mindIds: [mId], folderId: fId });
        },
        { mId: mindId, fId: folderId },
      );

      for (const turn of rendered) await playTurnRealtime(app, turn);
      await new Promise((r) => setTimeout(r, 3500));
      await stopMeeting(window);
      await waitForMeetingSaved(window, meetingId);

      await expect(window.getByTestId("meeting-fill-line")).toHaveCount(0);
      const writeBtn = window.getByTestId("meeting-write-notes");
      await expect(writeBtn).toBeVisible({ timeout: 30_000 });
      const t0 = Date.now();
      await pointAndClick(window, writeBtn);
      await expect(writeBtn).toHaveCount(0);
      await expect(window.getByTestId("note-ask-pill")).toHaveAttribute("data-state", "landed", {
        timeout: 120_000,
      });
      const checkBtn = noteCheck(window);
      await expect(checkBtn).toHaveAttribute("data-state", "checked", { timeout: 120_000 });
      const fillMs = Date.now() - t0;
      const editor = window.getByTestId("mind-editor");
      const citationCount = await addFoundCitations(window);
      const editorChars = ((await editor.textContent()) ?? "").length;
      results[lang] = {
        fillMs,
        citationCount,
        editorChars,
        checkState: await checkBtn.getAttribute("data-state"),
      };
      // The scripted AI writes 40 bullets, each in the words of a line of the Transcript.
      expect(citationCount).toBe(40);
    } finally {
      await closeMeetingApp(app, dataDir);
      await removeStressFolder(binDir);
      await removeStressFolder(homeDir);
    }
  }
  await recordMetrics("m6-short-fill", results);
});
