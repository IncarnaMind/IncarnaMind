import { constants, existsSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { ALL_SHARED_ID, type CoreBridge, type Meeting } from "../../../src/core/api";
import { type Cue, readVtt, type TranscriptGap } from "../../../src/core/documents/formats/vtt";
import { HELP_SHORTCUTS } from "../../../src/shared/meetingHelp";
import { type LaunchOptions, launchApp, type RunningApp, removeDataFolder } from "../../app";
import { type RenderedTurn, SAMPLE_RATE } from "./audio";

export const REPO_ROOT = resolve(__dirname, "../../..");
export const STRESS_TMP_ROOT = resolve(REPO_ROOT, "eval/results/stress-meetings-tmp");
export const OWN_AI_DRIVER_PATH = resolve(__dirname, "../noteOwnAiDriver.mjs");
export const AUDIO_CACHE_DIR = join(STRESS_TMP_ROOT, "audio-cache");
export const SPEECH_MODEL_DIRS = [
  "qwen3-asr-0.6b-int8",
  "silero-vad-v5",
  "streaming-zipformer-zh-en-int8",
  "3dspeaker-campplus-zh-en",
  "pyannote-segmentation-3.0",
] as const;

export async function createStressFolder(prefix: string): Promise<string> {
  await mkdir(STRESS_TMP_ROOT, { recursive: true });
  return mkdtemp(join(tmpdir(), `${prefix}-`));
}

export async function removeStressFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
}

/** Installs a POSIX shell shim invoking e2e/stress/noteOwnAiDriver.mjs as the User's own Claude Code CLI. */
export async function installOwnAiClaudeShim(binDir: string): Promise<string> {
  const shim = join(binDir, "claude");
  const sq = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  await writeFile(shim, `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(OWN_AI_DRIVER_PATH)} "$@"\n`);
  await chmod(shim, 0o755);
  return shim;
}

/**
 * Connects the scripted Claude Code CLI stand-in with no built-in model set up in the app (#4256).
 * Returns the connected pairing id and verifies `listChatProviders()` is empty.
 */
export async function connectOwnAiClaude(
  window: Page,
  folderIds: readonly string[] = [ALL_SHARED_ID],
): Promise<string> {
  const result = await window.evaluate(
    async ({ ids }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      const providers = await core.listChatProviders();
      if (providers.length > 0) {
        throw new Error(`Expected no built-in chat provider, found ${providers.length}`);
      }
      await core.setAgentsEnabled(true);
      const existing = (await core.getAgents()).pairings.find((p) => p.client === "claude-code");
      if (existing) {
        await core.updateAgent(existing.id, { folderIds: [...ids], propose: true });
        return existing.id;
      }
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [...ids],
        propose: true,
      });
      return pairing.id;
    },
    { ids: folderIds },
  );
  return result;
}

/** APFS copy-on-write clone of local speech/speaker models from cache (zero network download). */
export async function seedSpeechModels(dataDir: string): Promise<void> {
  const cacheRoot =
    process.env.INCARNAMIND_MODEL_CACHE ?? join(homedir(), ".cache", "incarnamind-eval");
  const sourceModels = join(cacheRoot, "models");
  if (!existsSync(sourceModels)) {
    throw new Error(`No cached models at ${sourceModels}; set INCARNAMIND_MODEL_CACHE.`);
  }
  const destModels = join(dataDir, "models");
  await mkdir(destModels, { recursive: true });
  for (const name of SPEECH_MODEL_DIRS) {
    const src = join(sourceModels, name);
    if (!existsSync(src)) continue;
    await cp(src, join(destModels, name), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
    });
  }
}

/** Asserts that no built-in chat provider is set up in the app (#4256). */
export async function assertNoBuiltInChatModel(window: Page): Promise<void> {
  const count = await window.evaluate(async () => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listChatProviders()).length;
  });
  if (count !== 0) {
    throw new Error(`Expected no built-in chat provider in the app, found ${count}`);
  }
}

export async function launchMeetingApp(
  dataDir: string,
  options: LaunchOptions = {},
): Promise<RunningApp> {
  const running = await launchApp(dataDir, {
    real: ["transcriber"],
    ...options,
  });
  await assertNoBuiltInChatModel(running.window);
  return running;
}

export async function closeMeetingApp(app: ElectronApplication | undefined, dataDir: string) {
  if (app) await app.close().catch(() => undefined);
  await removeDataFolder(dataDir);
}

/** Forces local transcription only, no cloud route, notice accepted, no floating panel stealing focus. */
export async function configureLocalMeetings(window: Page): Promise<void> {
  await assertNoBuiltInChatModel(window);
  await window.evaluate(
    async ({ keys }) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      await core.updateSettings({
        device: {
          meetingNoticeAccepted: true,
          transcriptionRoute: "local",
          meetingSystemAudio: true,
          meetingPanel: false,
          meetingHelpKeys: Object.fromEntries(keys.map((each) => [each, ""])),
        },
      });
    },
    { keys: [...HELP_SHORTCUTS] },
  );
}

export interface ProcessMemorySample {
  atSec: number;
  totalRssKb: number;
  byType: Record<string, number>;
  diskBytes: number;
  partCount: number;
  transcriptLines: number;
  meetingRecordedMs: number;
}

export async function folderBytesAndParts(
  dataDir: string,
  meetingId: string,
): Promise<{ diskBytes: number; partCount: number }> {
  let diskBytes = 0;
  let partCount = 0;
  const dirs = [join(dataDir, "meetings", meetingId), join(dataDir, "Transcripts")];
  for (const dir of dirs) {
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      const info = await stat(join(dir, name)).catch(() => null);
      if (!info?.isFile()) continue;
      diskBytes += info.size;
      if (name.endsWith(".wav")) partCount++;
    }
  }
  return { diskBytes, partCount };
}

export async function sampleAppMetrics(
  app: ElectronApplication,
  window: Page,
  dataDir: string,
  meetingId: string,
  atSec: number,
): Promise<ProcessMemorySample> {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((m) => ({
      type: m.serviceName || m.type,
      rssKb: m.memory.workingSetSize,
    })),
  );
  const byType: Record<string, number> = {};
  let totalRssKb = 0;
  for (const m of metrics) {
    totalRssKb += m.rssKb;
    byType[m.type] = (byType[m.type] ?? 0) + m.rssKb;
  }
  const { diskBytes, partCount } = await folderBytesAndParts(dataDir, meetingId);
  const meeting = await window.evaluate(async (id) => {
    const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
    return (await core.listMeetings()).find((m) => m.id === id) ?? null;
  }, meetingId);
  return {
    atSec,
    totalRssKb,
    byType,
    diskBytes,
    partCount,
    transcriptLines: meeting?.transcript?.lines ?? 0,
    meetingRecordedMs: meeting?.recordedMs ?? 0,
  };
}

/**
 * Installs a controllable fake audio driver on `globalThis.incarnamindFakeAudio` that plays
 * scripted turns on microphone (`me`) and system (`them`) channels in real time, OR lets the
 * caller push arbitrary stretches directly for paced 60-minute runs.
 */
export async function installScriptedCapture(app: ElectronApplication): Promise<void> {
  await app.evaluate(
    (_electron, { rate }) => {
      interface Sink {
        audio(source: "microphone" | "system", samples: Int16Array, at: number): void;
        state(source: "microphone" | "system", state: string): void;
      }
      interface Driver {
        activeSink: Sink | null;
        microphoneOn: boolean;
        systemWanted: boolean;
        queues: { microphone: number[]; system: number[] };
        timer: ReturnType<typeof setInterval> | null;
        mode: "realtime" | "manual";
        virtualNow: number;
        enqueue(side: "microphone" | "system", samples: number[]): void;
        pushChunk(
          micSamples: number[],
          sysSamples: number[],
          advanceMs: number,
        ): { microphoneOn: boolean };
        setMode(mode: "realtime" | "manual"): void;
      }
      const holder = globalThis as unknown as {
        incarnamindFakeAudio: {
          start(
            request: { systemAudio: boolean },
            sink: Sink,
          ): { setMicrophone(on: boolean): void; stop(): Promise<void> };
        };
        stressAudio?: Driver;
      };
      const driver: Driver = {
        activeSink: null,
        microphoneOn: true,
        systemWanted: true,
        queues: { microphone: [], system: [] },
        timer: null,
        mode: "realtime",
        virtualNow: Date.now(),
        enqueue(side, samples) {
          const q = driver.queues[side];
          for (const s of samples) q.push(s);
        },
        pushChunk(micSamples, sysSamples, advanceMs) {
          if (!driver.activeSink) return { microphoneOn: driver.microphoneOn };
          driver.virtualNow += advanceMs;
          if (driver.microphoneOn && micSamples.length > 0) {
            driver.activeSink.audio("microphone", Int16Array.from(micSamples), driver.virtualNow);
          }
          if (driver.systemWanted && sysSamples.length > 0) {
            driver.activeSink.audio("system", Int16Array.from(sysSamples), driver.virtualNow);
          }
          return { microphoneOn: driver.microphoneOn };
        },
        setMode(mode) {
          driver.mode = mode;
          if (mode === "manual" && driver.timer) {
            clearInterval(driver.timer);
            driver.timer = null;
          }
        },
      };
      holder.stressAudio = driver;

      const tickMs = 100;
      const perTick = Math.round((tickMs * rate) / 1000);
      holder.incarnamindFakeAudio.start = (request, sink) => {
        driver.activeSink = sink;
        driver.microphoneOn = true;
        driver.systemWanted = request.systemAudio;
        driver.virtualNow = Date.now();
        sink.state("microphone", "recording");
        if (request.systemAudio) sink.state("system", "recording");
        if (driver.timer) clearInterval(driver.timer);
        if (driver.mode === "realtime") {
          let due = Date.now();
          driver.timer = setInterval(() => {
            if (driver.activeSink !== sink || driver.mode !== "realtime") return;
            for (const now = Date.now(); due <= now; due += tickMs) {
              for (const source of request.systemAudio
                ? (["microphone", "system"] as const)
                : (["microphone"] as const)) {
                const taken = driver.queues[source].splice(0, perTick);
                const buf = new Int16Array(perTick);
                buf.set(taken);
                if (source !== "microphone" || driver.microphoneOn) {
                  sink.audio(source, buf, due);
                }
              }
            }
          }, tickMs);
        }
        return {
          setMicrophone(on) {
            driver.microphoneOn = on;
          },
          stop: async () => {
            if (driver.timer) {
              clearInterval(driver.timer);
              driver.timer = null;
            }
            if (driver.activeSink === sink) driver.activeSink = null;
          },
        };
      };
    },
    { rate: SAMPLE_RATE },
  );
}

/** Plays a rendered turn in real time (1× speed) on the configured side, then waits `pauseAfterMs`. */
export async function playTurnRealtime(
  app: ElectronApplication,
  turn: RenderedTurn,
): Promise<void> {
  const side: "microphone" | "system" = turn.side === "me" ? "microphone" : "system";
  // Send in 16,000-sample (1s) IPC chunks to avoid large structured-clone pauses.
  const chunkSize = SAMPLE_RATE;
  for (let offset = 0; offset < turn.samples.length; offset += chunkSize) {
    const slice = Array.from(turn.samples.subarray(offset, offset + chunkSize));
    await app.evaluate(
      (_electron, { s, data }) => {
        (
          globalThis as unknown as {
            stressAudio: { enqueue(side: "microphone" | "system", samples: number[]): void };
          }
        ).stressAudio.enqueue(s, data);
      },
      { s: side, data: slice },
    );
  }
  await new Promise((r) => setTimeout(r, turn.durationMs + (turn.pauseAfterMs ?? 0)));
}

/** Parses raw VTT cue start timestamps in file order BEFORE readVtt sorts them. */
export function countRawNonMonotonicVtt(raw: string): number {
  const cueLine = /^(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s+-->\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})/;
  let prevStart = -1;
  let nonMonotonic = 0;
  for (const line of raw.split(/\r?\n/)) {
    const m = cueLine.exec(line.trim());
    if (!m) continue;
    const startMs = ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
    if (prevStart >= 0 && startMs < prevStart) nonMonotonic++;
    prevStart = startMs;
  }
  return nonMonotonic;
}

/** Reads the saved VTT cues, gaps, and raw-file monotonic violations for a meeting from disk. */
export async function readSavedVtt(
  dataDir: string,
  meetingId: string,
): Promise<{ cues: Cue[]; gaps: TranscriptGap[]; rawNonMonotonicCount: number }> {
  const path = join(dataDir, "Transcripts", `${meetingId}.vtt`);
  if (!existsSync(path)) return { cues: [], gaps: [], rawNonMonotonicCount: 0 };
  const raw = await readFile(path, "utf8");
  const rawNonMonotonicCount = countRawNonMonotonicVtt(raw);
  const parsed = readVtt(raw);
  return { cues: parsed.cues, gaps: parsed.gaps, rawNonMonotonicCount };
}

/** Finds the exact live transcription utility process by Electron's ProcessMetric name (`IncarnaMind transcription`). */
export async function findTranscriberProcess(
  app: ElectronApplication,
): Promise<{ pid: number; name: string; serviceName: string } | null> {
  return app.evaluate(({ app: electronApp }) => {
    const match = electronApp
      .getAppMetrics()
      .find(
        (m) =>
          m.name === "IncarnaMind transcription" || m.serviceName === "IncarnaMind transcription",
      );
    return match
      ? { pid: match.pid, name: match.name ?? "", serviceName: match.serviceName ?? "" }
      : null;
  });
}

/** Waits until the meeting's Transcript is saved and speaker pass finished (or failed). */
export async function waitForMeetingSaved(
  window: Page,
  meetingId: string,
  timeoutMs = 5 * 60_000,
): Promise<Meeting> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const meeting = await window.evaluate(async (id) => {
      const core = (globalThis as unknown as { incarnamind: CoreBridge }).incarnamind;
      return (await core.listMeetings()).find((m) => m.id === id) ?? null;
    }, meetingId);
    if (
      meeting &&
      meeting.status === "stopped" &&
      meeting.transcript?.state === "saved" &&
      !meeting.transcript.separating
    ) {
      return meeting;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for meeting ${meetingId} to save and separate speakers.`);
}

/** Reads the app log and returns any lines indicating outbound cloud transcription attempts. */
export async function findCloudTranscriptionLogLines(dataDir: string): Promise<string[]> {
  const logFile = join(dataDir, "logs", "incarnamind.log");
  if (!existsSync(logFile)) return [];
  const text = await readFile(logFile, "utf8");
  return text
    .split("\n")
    .filter((line) =>
      /cloud.*transcri|soniox|deepgram|assemblyai|wss:\/\/api\.openai|dashscope.*asr/i.test(line),
    );
}
