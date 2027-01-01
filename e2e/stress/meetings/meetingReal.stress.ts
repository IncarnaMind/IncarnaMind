import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { CoreBridge } from "../../../src/core/api";
import { listParts, meetingFolder } from "../../../src/core/meetings/audioFiles";
import { parseClockTime } from "../../../src/shared/clock";
import { openFromAllByKey } from "../../all";
import {
  addDocuments,
  dismissChatSetup,
  newMind,
  noteCheck,
  openMeetingSheet,
  pointAndClick,
  recordMeeting,
  setWindowSize,
  stopMeeting,
} from "../../app";
import { writeOwnAiCheckConfig } from "../../ownAiStandIn";
import { buildLongCallTurns, compareTranscriptToScript, type RenderedTurn } from "./audio";
import { collectedMemory } from "./collectedMemory";
import {
  closeMeetingApp,
  configureLocalMeetings,
  connectOwnAiClaude,
  createStressFolder,
  installOwnAiClaudeShim,
  installScriptedCapture,
  launchMeetingApp,
  playTurnRealtime,
  readSavedVtt,
  removeStressFolder,
  sampleAppMetrics,
  seedSpeechModels,
  waitForMeetingSaved,
} from "./harness";
import { meetingGrowth, meetingHeapLimit } from "./meetingGrowth";
import { visibleTranscriptLines } from "./visibleTranscript";

const MINUTES = Number(process.env.MEETING_REAL_MINUTES ?? "5");
if (!Number.isInteger(MINUTES) || MINUTES < 1 || MINUTES > 180)
  throw new Error("MEETING_REAL_MINUTES must be a whole number from 1 to 180.");
const REPORT = join(process.cwd(), "test-results", "meeting-real", "metrics.json");
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));
const median = (numbers: number[]) => {
  const sorted = numbers.toSorted((a, b) => a - b);
  const at = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return null;
  return sorted.length % 2 ? (sorted[at] ?? null) : ((sorted[at - 1] ?? 0) + (sorted[at] ?? 0)) / 2;
};

type Metric = Awaited<ReturnType<typeof sampleAppMetrics>> & {
  wallMs: number;
  latestSpeechMs: number;
  speechAdvanced: boolean;
  latestCueMs: number;
  lagMs: number | null;
  lagSource: "screen" | "saved";
  keyMs: number | null;
  screenLines: number;
  windowHidden: boolean;
  collected: { heapBytes: number; domNodes: number } | null;
};

async function keyTime(window: Page): Promise<number> {
  const editor = window.locator('[data-testid="mind-editor"]:visible').first();
  await editor.click();
  await window.keyboard.press("ControlOrMeta+End");
  await window.evaluate(() => {
    const state = globalThis as unknown as { keyMeasured: Promise<number> };
    state.keyMeasured = new Promise((resolve, reject) => {
      let started = 0;
      const timeout = setTimeout(
        () => reject(new Error("The typed letter did not appear.")),
        10_000,
      );
      document.addEventListener(
        "keydown",
        () => {
          started = performance.now();
        },
        { once: true },
      );
      document.addEventListener(
        "input",
        () =>
          requestAnimationFrame(() => {
            clearTimeout(timeout);
            resolve(performance.now() - started);
          }),
        { once: true },
      );
    });
  });
  await window.keyboard.type("x");
  return window.evaluate(
    () => (globalThis as unknown as { keyMeasured: Promise<number> }).keyMeasured,
  );
}

async function save(payload: unknown) {
  await mkdir(join(process.cwd(), "test-results", "meeting-real"), { recursive: true });
  await writeFile(REPORT, `${JSON.stringify(payload, null, 2)}\n`);
}

test("M7: a Meeting in real time", async () => {
  test.setTimeout((MINUTES + 60) * 60_000);
  const dataDir = await createStressFolder("m7-data");
  const home = await realpath(await createStressFolder("m7-home"));
  const bin = await realpath(await createStressFolder("m7-bin"));
  const scenario = await realpath(await createStressFolder("m7-scenario"));
  const audio =
    process.env.MEETING_REAL_AUDIO_DIR ?? join(process.cwd(), "eval/results/meeting-real-audio");
  const en = await buildLongCallTurns(audio, "en", 60_000, 0, { requireCached: true });
  const zh = await buildLongCallTurns(audio, "zh-CN", 60_000, 0, { requireCached: true });
  const pool = en.flatMap((turn, at) => [
    turn,
    ...(zh[at % zh.length] ? [zh[at % zh.length]] : []),
  ]);
  if (pool.length === 0) throw new Error("The speech script is empty.");
  await seedSpeechModels(dataDir);
  const { app, window } = await launchMeetingApp(dataDir, {
    home,
    ownAi: await installOwnAiClaudeShim(bin),
    extraEnv: { INCARNAMIND_STRESS_SCENARIO_DIR: scenario },
  });
  let reopened: Awaited<ReturnType<typeof launchMeetingApp>> | undefined;
  const samples: Metric[] = [];
  const spoken: { turn: RenderedTurn; start: number; end: number; recordedStart: number }[] = [];
  const events: { name: string; wallMs: number }[] = [];
  let paused = false;
  let muted = false;
  let hidden = false;
  let pauseStart = 0;
  let pausedMs = 0;
  let muteStart = 0;
  let mutedMs = 0;
  const muteRanges: { start: number; end: number }[] = [];
  let active: Promise<void> = Promise.resolve();
  try {
    await setWindowSize(app, window, 1600, 900);
    await dismissChatSetup(window);
    await configureLocalMeetings(window);
    await installScriptedCapture(app);
    await connectOwnAiClaude(window);
    const checkedSentences = join(scenario, "checked.jsonl");
    await writeOwnAiCheckConfig(scenario, {
      batchDelayMs: 2000,
      logFile: checkedSentences,
      truth: [{ match: "", verdict: "not found" }],
    });
    const source = join(scenario, "ferry.md");
    await writeFile(source, "# Ferry\n\nThe ferry carried 412 passengers.\n");
    await addDocuments(window, [source]);
    await newMind(window);
    await window.keyboard.type("The ferry carried 412 passengers.");
    const shortId = await window.evaluate(
      () =>
        document.activeElement
          ?.closest('[data-testid="mind-pane"]')
          ?.getAttribute("data-mind-id") ?? "",
    );
    if (!shortId) throw new Error("The short Note did not open.");
    await recordMeeting(window);
    const meeting = await window.evaluate(async () => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((each) => each.status === "recording") ?? null;
    });
    if (!meeting) throw new Error("The Meeting did not start.");
    const { id: meetingId, mindId } = meeting;
    const processIds = await app.evaluate(({ BrowserWindow }) => ({
      main: process.pid,
      window:
        BrowserWindow.getAllWindows()
          .find((each) => each.isVisible())
          ?.webContents.getOSProcessId() ?? 0,
      windowId: BrowserWindow.getAllWindows().find((each) => each.isVisible())?.id ?? 0,
    }));
    if (!processIds.window) throw new Error("The window process was not found.");
    const cdp = await window.context().newCDPSession(window);
    await cdp.send("Performance.enable");
    const start = Date.now();
    const until = start + MINUTES * 60_000;
    let latestSpeechMs = 0;
    let activeSpeech: { start: number; durationMs: number; side: RenderedTurn["side"] } | null =
      null;
    const currentSpeech = () => activeSpeech;
    let nextLongPause = 30 * 60_000;
    let running = true;
    const playing = (async () => {
      for (let at = 0; running && Date.now() < until; at++) {
        if (paused) {
          await sleep(250);
          continue;
        }
        const turn = pool[at % pool.length];
        if (!turn) throw new Error("A speech turn is missing.");
        if (Date.now() + turn.durationMs >= until) break;
        const began = Date.now();
        const meetingStart = began - start - pausedMs;
        activeSpeech = { start: meetingStart, durationMs: turn.durationMs, side: turn.side };
        active = playTurnRealtime(app, { ...turn, pauseAfterMs: 0 });
        await active;
        const ended = Date.now();
        if (!muted || turn.side === "them") latestSpeechMs = meetingStart + turn.durationMs;
        activeSpeech = null;
        spoken.push({
          turn,
          start: began - start,
          end: ended - start,
          recordedStart: meetingStart,
        });
        let silence = 1500;
        if (ended - start >= nextLongPause && until - ended > 125_000) {
          silence = 120_000;
          nextLongPause += 60 * 60_000;
        }
        await sleep(Math.min(silence, Math.max(0, until - Date.now())));
      }
    })();
    for (let minute = 1; minute <= MINUTES; minute++) {
      await sleep(start + minute * 60_000 - Date.now());
      const mark = (name: string) => events.push({ name, wallMs: Date.now() - start });
      if (minute === 2) {
        await openFromAllByKey(window, `mind:${shortId}`);
        mark("other Note");
      }
      if (minute === 3) {
        await openFromAllByKey(window, `mind:${mindId}`);
        mark("meeting Note");
      }
      if (minute === 4) {
        await openFromAllByKey(window, `mind:${shortId}`);
        await pointAndClick(window, noteCheck(window));
        await expect(noteCheck(window)).toHaveAttribute("data-state", "checking", {
          timeout: 30_000,
        });
        await expect(noteCheck(window)).not.toHaveAttribute("data-state", "checking", {
          timeout: 60_000,
        });
        await expect
          .poll(async () =>
            existsSync(checkedSentences) ? readFile(checkedSentences, "utf8") : "",
          )
          .toContain("The ferry carried 412 passengers.");
        await openFromAllByKey(window, `mind:${mindId}`);
        mark("checked short Note");
      }
      if (minute === 6) {
        paused = true;
        await active;
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-pause"));
        pauseStart = Date.now();
        mark("paused");
      }
      if (minute === 11 && paused) {
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-resume"));
        pausedMs += Date.now() - pauseStart;
        paused = false;
        mark("resumed");
      }
      if (minute === 12) {
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-mic"));
        muted = true;
        muteStart = Date.now();
        mark("microphone muted");
      }
      if (minute === 13 && muted) {
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-mic"));
        muted = false;
        mutedMs += Date.now() - muteStart;
        muteRanges.push({ start: muteStart - start, end: Date.now() - start });
        mark("microphone unmuted");
      }
      if (minute === 30) {
        await app.evaluate(
          ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.hide(),
          processIds.windowId,
        );
        hidden = true;
        mark("window hidden");
      }
      if (minute === 50 && hidden) {
        await app.evaluate(
          ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.show(),
          processIds.windowId,
        );
        hidden = false;
        mark("window shown");
      }
      if (!hidden && minute % 10 === 1) {
        const sheet = await openMeetingSheet(window);
        await pointAndClick(window, sheet.getByTestId("meeting-sheet-hide"));
        await openMeetingSheet(window);
        mark("Transcript reopened");
      }
      const keyMs = hidden ? null : await keyTime(window);
      if (!hidden && minute % 5 === 0) await window.keyboard.type(" Meeting notes.");
      const collected =
        minute % 10 === 0 ? await collectedMemory({ send: (method) => cdp.send(method) }) : null;
      const metric = await sampleAppMetrics(app, window, dataDir, meetingId, minute * 60);
      const { cues } = await readSavedVtt(dataDir, meetingId);
      const sheet = window.getByTestId("meeting-sheet");
      const visibleLines =
        !hidden && (await sheet.isVisible())
          ? await sheet.evaluate(
              visibleTranscriptLines,
              await window.evaluate(() => ({ width: innerWidth, height: innerHeight })),
            )
          : { count: 0, latest: 0 };
      const latestCueMs =
        visibleLines.latest || cues.reduce((max, cue) => Math.max(max, cue.endMs), 0);
      const speech = currentSpeech();
      const soundMs =
        speech && (!muted || speech.side === "them")
          ? Math.max(
              latestSpeechMs,
              Math.min(speech.start + speech.durationMs, Date.now() - start - pausedMs),
            )
          : latestSpeechMs;
      samples.push({
        ...metric,
        wallMs: Date.now() - start,
        latestSpeechMs: soundMs,
        speechAdvanced: soundMs > (samples.at(-1)?.latestSpeechMs ?? 0),
        latestCueMs,
        lagMs: soundMs > 0 ? Math.max(0, soundMs - latestCueMs) : null,
        lagSource: visibleLines.latest ? "screen" : "saved",
        keyMs,
        screenLines: visibleLines.count,
        windowHidden: hidden,
        collected,
      });
      await save({ minutes: MINUTES, processIds, samples, events });
      if (minute % 10 === 0) console.log(`M7 minute ${minute}: ${JSON.stringify(samples.at(-1))}`);
    }
    running = false;
    if (paused) {
      const sheet = await openMeetingSheet(window);
      await pointAndClick(window, sheet.getByTestId("meeting-sheet-resume"));
      pausedMs += Date.now() - pauseStart;
    }
    await playing;
    if (hidden)
      await app.evaluate(
        ({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.show(),
        processIds.windowId,
      );
    await openFromAllByKey(window, `mind:${mindId}`);
    const stopAt = Date.now();
    await stopMeeting(window);
    await expect
      .poll(
        () =>
          window.evaluate(async (id) => {
            const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
            const current = (await core.listMeetings()).find((each) => each.id === id);
            return [current?.status, current?.transcript?.state];
          }, meetingId),
        { timeout: 60_000 },
      )
      .toEqual(["stopped", "saved"]);
    const saveMs = Date.now() - stopAt;
    const saved = await waitForMeetingSaved(window, meetingId, 60_000, {
      waitForSpeakers: false,
    });
    const { cues, gaps, rawNonMonotonicCount } = await readSavedVtt(dataDir, meetingId);
    const expectedSpoken = spoken.filter(
      (each) =>
        each.turn.side !== "me" ||
        !muteRanges.some((range) => each.start < range.end && each.end > range.start),
    );
    const comparison = compareTranscriptToScript(
      expectedSpoken.map((each) => each.turn),
      cues,
      rawNonMonotonicCount,
    );
    const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ");
    const lostTurns = expectedSpoken.flatMap((each) => {
      const nearby = normalize(
        cues
          .filter(
            (cue) =>
              cue.endMs >= each.recordedStart - 5000 &&
              cue.startMs <= each.recordedStart + each.turn.durationMs + 5000,
          )
          .map((cue) => cue.text)
          .join(" "),
      );
      return (each.turn.keywords ?? []).every((word) => nearby.includes(normalize(word)))
        ? []
        : [{ side: each.turn.side, text: each.turn.text, recordedStart: each.recordedStart }];
    });
    const parts = listParts(meetingFolder(dataDir, meetingId));
    const audioMs = Object.fromEntries(
      ["microphone", "system"].map((side) => [
        side,
        parts
          .filter((part) => part.source === side)
          .reduce((sum, part) => sum + part.durationMs, 0),
      ]),
    );
    const byHour = [0, 1, 2].flatMap((hour) => {
      const within = samples.filter(
        (sample) => sample.atSec > hour * 3600 && sample.atSec <= (hour + 1) * 3600,
      );
      if (!within.length) return [];
      const memory = (pid: number) =>
        median(
          within.flatMap((sample) =>
            sample.processes.filter((p) => p.pid === pid).map((p) => p.rssKb / 1024),
          ),
        );
      const growth = (pid: number) => {
        const startSec = Math.max(15 * 60, hour * 3600);
        const first = samples.find((sample) => sample.atSec >= startSec);
        const last = samples.find((sample) => sample.atSec >= (hour + 1) * 3600);
        const firstKb = first?.processes.find((p) => p.pid === pid)?.rssKb;
        const lastKb = last?.processes.find((p) => p.pid === pid)?.rssKb;
        return first && last && firstKb !== undefined && lastKb !== undefined
          ? (lastKb - firstKb) / 1024 / ((last.wallMs - first.wallMs) / 3_600_000)
          : null;
      };
      return [
        {
          hour: hour + 1,
          mainMb: memory(processIds.main),
          windowMb: memory(processIds.window),
          mainGrowthMbPerHour: growth(processIds.main),
          windowGrowthMbPerHour: growth(processIds.window),
          lagMs: median(
            within.flatMap((sample) =>
              sample.lagMs === null || sample.lagSource !== "screen" || !sample.speechAdvanced
                ? []
                : [sample.lagMs],
            ),
          ),
          keyMs: median(within.flatMap((sample) => (sample.keyMs === null ? [] : [sample.keyMs]))),
        },
      ];
    });
    const heapLimit = meetingHeapLimit(MINUTES, process.platform);
    const growth = heapLimit === null ? null : meetingGrowth(samples, processIds);
    await save({
      minutes: MINUTES,
      processIds,
      samples,
      events,
      saveMs,
      pausedMs,
      mutedMs,
      muteRanges,
      audioMs,
      recordedMs: saved.recordedMs,
      comparison,
      script: spoken.map((each) => ({
        side: each.turn.side,
        text: each.turn.text,
        start: each.start,
        end: each.end,
        recordedStart: each.recordedStart,
        excludedForMute: !expectedSpoken.includes(each),
      })),
      cues,
      lostTurns,
      gaps,
      byHour,
      growth,
    });
    expect.soft(saveMs, "the Meeting is saved within one minute").toBeLessThanOrEqual(60_000);
    expect
      .soft(
        Math.abs(saved.recordedMs - (stopAt - start - pausedMs)),
        "recorded time against the clock",
      )
      .toBeLessThan(5000);
    expect
      .soft(
        Math.abs((audioMs.system ?? 0) - saved.recordedMs),
        "computer audio length against recorded time",
      )
      .toBeLessThan(5000);
    expect
      .soft(
        Math.abs((audioMs.microphone ?? 0) - (saved.recordedMs - mutedMs)),
        "microphone audio length against recorded time",
      )
      .toBeLessThan(5000);
    expect
      .soft(comparison.keywordRecall, "every spoken turn outside the mute is in the Transcript")
      .toBe(1);
    expect.soft(lostTurns, "each spoken turn is present near its recorded time").toEqual([]);
    expect.soft(comparison.wrongSideCues).toEqual([]);
    expect.soft(comparison.nonMonotonicCount).toBe(0);
    for (const hour of byHour)
      expect.soft(hour.keyMs, `hour ${hour.hour}: median key latency`).toBeLessThanOrEqual(100);
    if (MINUTES >= 180) {
      expect
        .soft(
          (byHour[2]?.lagMs ?? Infinity) - (byHour[0]?.lagMs ?? 0),
          "third-hour lag above first-hour median",
        )
        .toBeLessThanOrEqual(2000);
      expect.soft(growth?.mainMbPerHour, "main RSS growth per hour").toBeLessThanOrEqual(150);
      expect.soft(growth?.windowMbPerHour, "window RSS growth per hour").toBeLessThanOrEqual(150);
      expect.soft(growth?.nodesPerLine, "DOM nodes per line").toBeLessThanOrEqual(15);
    }
    if (heapLimit !== null)
      expect
        .soft(growth?.heapBytesPerLine, "collected heap bytes per line")
        .toBeLessThanOrEqual(heapLimit);
    await app.close();
    reopened = await launchMeetingApp(dataDir, { home });
    await dismissChatSetup(reopened.window);
    await openFromAllByKey(reopened.window, `mind:${mindId}`);
    const sheet = await openMeetingSheet(reopened.window);
    const last = sheet.getByTestId("transcript-line").last();
    await expect(last).toBeVisible({ timeout: 30_000 });
    const at = Number(await last.getAttribute("data-end"));
    expect(at, "the last line is in the last recorded minute").toBeGreaterThan(
      saved.recordedMs - 60_000,
    );
    await pointAndClick(reopened.window, last.locator("[data-word]").first());
    await expect(reopened.window.getByTestId("transcript-player")).toHaveAttribute(
      "data-playing",
      "true",
      { timeout: 30_000 },
    );
    const playerTime = reopened.window.getByTestId("transcript-player-time");
    await expect
      .poll(async () => parseClockTime((await playerTime.innerText()).split(" / ")[0] ?? "") ?? -1)
      .toBeGreaterThan(saved.recordedMs - 61_000);
    const report = JSON.parse(await readFile(REPORT, "utf8"));
    await save({ ...report, reopenedAndPlayed: true });
  } catch (error) {
    const report = existsSync(REPORT)
      ? JSON.parse(await readFile(REPORT, "utf8"))
      : { minutes: MINUTES, samples, events };
    await save({ ...report, failure: error instanceof Error ? error.message : String(error) });
    const log = join(dataDir, "logs", "incarnamind.log");
    if (existsSync(log))
      await test.info().attach("app-log", { path: log, contentType: "text/plain" });
    throw error;
  } finally {
    if (reopened) await reopened.app.close();
    await closeMeetingApp(app, dataDir);
    await Promise.all([home, bin, scenario].map(removeStressFolder));
  }
});
