#!/usr/bin/env node
/**
 * Cuts a README film take folder into the 1920 × 1080 MP4 (no sound) and the README GIF
 * (1280 wide, 15 fps, under 5 MB), in English and Simplified Chinese, from one readable list of
 * cut points (`CUT_SEGMENTS`).
 *
 * Usage:
 *   node e2e/demo/cutFilm.mjs <takeDir> [--out <outDir>] [--name <prefix>]
 *
 * `<takeDir>` either holds `agent/` and `meeting/` directly (single language) or holds language
 * subfolders (`en/`, `zh-CN/`), each with `agent/` and `meeting/`.
 */
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  parseStreamEvents,
  renderTerminalCanvas,
  TERMINAL_HEIGHT,
  TERMINAL_WIDTH,
  terminalStateAt,
} from "./terminalPane.mjs";

const execFileAsync = promisify(execFile);

export const OUT_WIDTH = 1920;
export const OUT_HEIGHT = 1080;
export const OUT_FPS = 30;
export const GIF_WIDTH = 1280;
export const GIF_FPS = 15;
export const MAX_GIF_BYTES = 4_950_000;

/**
 * The cut list for the ~45-second README film. Every cut point lands where the pointer rests;
 * long AI waits (Check, Fix, Write notes) are removed between consecutive resting marks.
 */
export const CUT_SEGMENTS = [
  {
    id: "a1-ask-and-draft",
    label: "a. Side by side: ask Claude Code, stream MCP tools, memo appears in app",
    part: "agent-side",
    from: { mark: "turn-1", offset: -0.4 },
    to: { mark: "turn-1-end", offset: 0.9 },
    compressIdle: { maxGapSeconds: 1.1, keepGapSeconds: 0.65 },
  },
  {
    id: "a2-open-memo",
    label: "a. Side by side: open the new credit memo tab showing its leverage chart",
    part: "agent-side",
    from: { mark: "reach", offset: -0.2 },
    to: { mark: "side-end", offset: 0 },
    maxDuration: 3.4,
  },
  {
    id: "b1-press-check",
    label: "b. App alone: press Check in the Note (wait cut while pointer rests)",
    part: "agent-main",
    from: { mark: "main-start", offset: 0.2 },
    to: { mark: "check-wait", offset: 0.3 },
    maxDuration: 2.6,
  },
  {
    id: "b2-open-mark",
    label: "b. App alone: one sentence needs a look; open its margin mark and read why",
    part: "agent-main",
    from: { mark: "check-done", offset: 0.1 },
    to: { mark: "card-open", offset: 2.2 },
    maxDuration: 5.4,
  },
  {
    id: "b3a-click-source",
    label: "b. App alone: press the quoted source link (loading frame cut while pointer rests)",
    part: "agent-main",
    from: { mark: "source-reach", offset: -0.15 },
    to: { mark: "source-click", offset: 0.15 },
    maxDuration: 1.6,
  },
  {
    id: "b3b-source-open",
    label: "b. App alone: source PDF painted and highlighted at its quoted place",
    part: "agent-main",
    from: { mark: "source-ready", offset: 0 },
    to: { mark: "source-open", offset: 2.1 },
    maxDuration: 2.8,
  },
  {
    id: "b4-return-and-fix",
    label: "b. App alone: return to the Note and ask Claude Code to correct the sentence",
    part: "agent-main",
    from: { mark: "return-reach", offset: -0.15 },
    to: { mark: "fix-wait", offset: 0.3 },
    maxDuration: 3.8,
  },
  {
    id: "b5-mark-cleared",
    label: "b. App alone: corrected sentence lands in place and the mark clears",
    part: "agent-main",
    from: { mark: "fixed", offset: 0 },
    to: { mark: "fixed", offset: 1.2 },
    maxDuration: 1.4,
  },
  {
    id: "b6-recheck",
    label: "b. App alone: press Check again after the fix (wait cut while pointer rests)",
    part: "agent-main",
    from: { mark: "recheck-reach", offset: -0.15 },
    to: { mark: "recheck-wait", offset: 0.25 },
    maxDuration: 1.8,
  },
  {
    id: "b7-recheck-done",
    label: "b. App alone: memo reaches Checked with no unchecked rows left",
    part: "agent-main",
    from: { mark: "recheck-done", offset: 0.05 },
    to: { mark: "recheck-done", offset: 1.2 },
    maxDuration: 1.4,
  },
  {
    id: "c1-export-word",
    label: "c. App alone: save the checked memo as a Word file and show where it landed",
    part: "agent-main",
    from: { mark: "export-reach", offset: -0.15 },
    to: { mark: "exported", offset: 2.1 },
    maxDuration: 5.2,
  },
  {
    id: "d1-start-meeting",
    label: "d. App alone: start recording a meeting from the prep Note",
    part: "meeting",
    from: { mark: "plus", offset: -0.3 },
    to: { mark: "recording", offset: 0.5 },
    maxDuration: 2.8,
  },
  {
    id: "d2-live-transcript",
    label: "d. App alone: open live transcript as lines arrive",
    part: "meeting",
    from: { mark: "to-transcript", offset: -0.2 },
    to: { mark: "transcript-shown", offset: 1.6 },
    compressIdle: { maxGapSeconds: 1.2, keepGapSeconds: 0.6 },
    maxDuration: 3.4,
  },
  {
    id: "d3-stop-recording",
    label: "d. App alone: hide transcript and stop recording",
    part: "meeting",
    from: { mark: "to-notes", offset: -0.15 },
    to: { mark: "stop", offset: 0.35 },
    maxDuration: 2.4,
  },
  {
    id: "d4-write-notes",
    label: "d. App alone: press Write notes (wait cut while pointer rests)",
    part: "meeting",
    from: { mark: "ready", offset: 0.3 },
    to: { mark: "asked", offset: 0.35 },
    maxDuration: 2.0,
  },
  {
    id: "d5-open-quote",
    label: "d. App alone: cited notes written; open a quote to show the transcript words",
    part: "meeting",
    from: { mark: "cited", offset: 0.2 },
    to: { mark: "quote-card", offset: 2.5 },
    maxDuration: 4.4,
  },
];

function resolveMark(marks, ref) {
  const base = marks?.[ref.mark];
  if (typeof base !== "number" || !Number.isFinite(base)) return null;
  return Math.max(0, base + (ref.offset ?? 0));
}

/**
 * Builds piecewise time spans inside `[start, end]`, collapsing idle stretches longer than
 * `maxGapSeconds` (relative to `activityTimes`) down to `keepGapSeconds`.
 */
export function compressIdleSpans(start, end, activityTimes, { maxGapSeconds, keepGapSeconds }) {
  const anchors = [
    start,
    ...activityTimes.filter((t) => t > start && t < end).sort((a, b) => a - b),
    end,
  ];
  const spans = [];
  for (let i = 0; i + 1 < anchors.length; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const gap = b - a;
    if (gap <= 0.001) continue;
    if (gap > maxGapSeconds) {
      const head = Math.min(keepGapSeconds * 0.6, gap / 2);
      const tail = Math.min(keepGapSeconds * 0.4, gap - head);
      spans.push([a, a + head]);
      if (tail > 0.01) spans.push([b - tail, b]);
    } else {
      spans.push([a, b]);
    }
  }
  return mergeAdjacentSpans(spans);
}

function mergeAdjacentSpans(spans) {
  const merged = [];
  for (const [s, e] of spans) {
    if (e - s <= 0.001) continue;
    const prev = merged.at(-1);
    if (prev && Math.abs(prev[1] - s) < 0.02) {
      prev[1] = e;
    } else {
      merged.push([s, e]);
    }
  }
  return merged;
}

/** Validates that a take finished with its expected outcome and every mark required by `CUT_SEGMENTS`. */
export function validateTakeMarks(take, label, expectedOutcome, parts) {
  if (!take || typeof take !== "object") {
    throw new Error(`Missing ${label} take.`);
  }
  if (typeof take.outcome === "string" && take.outcome !== expectedOutcome) {
    throw new Error(
      `Incomplete ${label} take: expected outcome "${expectedOutcome}", got "${take.outcome}".`,
    );
  }
  const required = new Set();
  for (const segment of CUT_SEGMENTS) {
    if (!parts.includes(segment.part)) continue;
    required.add(segment.from.mark);
    required.add(segment.to.mark);
  }
  const missing = [...required].filter(
    (name) => typeof take.marks?.[name] !== "number" || !Number.isFinite(take.marks[name]),
  );
  if (missing.length > 0) {
    throw new Error(`Incomplete ${label} take: missing required mark(s): ${missing.join(", ")}.`);
  }
}

/**
 * Resolves `CUT_SEGMENTS` against actual `agentTake` and `meetingTake` marks and stream events.
 * Returns the exact list of timeline segments with source spans and cumulative output times.
 * Throws if a supplied take is missing required marks or failed before finishing.
 */
export function resolveCutPlan(agentTake, meetingTake, streamEvents = []) {
  validateTakeMarks(agentTake, "agent", "exported", ["agent-side", "agent-main"]);
  if (meetingTake !== null && meetingTake !== undefined) {
    validateTakeMarks(meetingTake, "meeting", "notes written, quote opened", ["meeting"]);
  }
  const turn1Mark = agentTake?.marks?.["turn-1"] ?? 0;
  const promptTypingEnd = turn1Mark + 2.2;
  const streamActivity = [
    turn1Mark,
    promptTypingEnd,
    ...streamEvents.map((event) => turn1Mark + event.at),
  ];
  const plan = [];
  let cursor = 0;
  const lastEndByPart = new Map();

  for (const segment of CUT_SEGMENTS) {
    const take = segment.part === "meeting" ? meetingTake : agentTake;
    if (!take?.marks) continue;
    let start = resolveMark(take.marks, segment.from);
    let end = resolveMark(take.marks, segment.to);
    if (start === null || end === null) continue;
    const prevEnd = lastEndByPart.get(segment.part);
    if (prevEnd !== undefined && start < prevEnd) start = prevEnd;
    if (end <= start + 0.05) continue;

    let spans = [[start, end]];
    if (segment.compressIdle) {
      const activity =
        segment.part === "agent-side"
          ? streamActivity
          : [start, take.marks.transcript ?? start, take.marks["transcript-shown"] ?? end, end];
      spans = compressIdleSpans(start, end, activity, segment.compressIdle);
    }

    if (segment.maxDuration) {
      let total = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
      if (total > segment.maxDuration) {
        const trimmed = [];
        let remaining = segment.maxDuration;
        // Keep the tail of a segment when trimming so the landing beat stays intact.
        for (let i = spans.length - 1; i >= 0 && remaining > 0.01; i--) {
          const [a, b] = spans[i];
          const dur = b - a;
          if (dur <= remaining) {
            trimmed.unshift([a, b]);
            remaining -= dur;
          } else {
            trimmed.unshift([b - remaining, b]);
            remaining = 0;
          }
        }
        spans = trimmed;
        total = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
      }
      end = spans.at(-1)?.[1] ?? end;
    }

    const duration = spans.reduce((sum, [a, b]) => sum + (b - a), 0);
    if (duration <= 0.05) continue;
    const finalEnd = spans.at(-1)?.[1] ?? end;
    lastEndByPart.set(segment.part, finalEnd);
    plan.push({
      id: segment.id,
      label: segment.label,
      part: segment.part,
      framing: segment.part === "agent-side" ? "side-by-side" : "app-alone",
      spans: spans.map(([a, b]) => [Number(a.toFixed(3)), Number(b.toFixed(3))]),
      outStart: Number(cursor.toFixed(3)),
      outEnd: Number((cursor + duration).toFixed(3)),
      duration: Number(duration.toFixed(3)),
    });
    cursor += duration;
  }

  return {
    totalSeconds: Number(cursor.toFixed(3)),
    segments: plan,
  };
}

function findFrameAt(frames, startedMs, seconds) {
  if (!frames.length) return null;
  const targetMs = startedMs + seconds * 1000;
  let lo = 0;
  let hi = frames.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].at <= targetMs) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return frames[best];
}

function findFfmpeg() {
  if (process.env.FFMPEG_BIN && existsSync(process.env.FFMPEG_BIN)) return process.env.FFMPEG_BIN;
  if (existsSync("/opt/homebrew/bin/ffmpeg")) return "/opt/homebrew/bin/ffmpeg";
  return "ffmpeg";
}

async function readJson(file) {
  return JSON.parse(await readFile(file, "utf8"));
}

async function writeRawFramesToMp4(ffmpeg, mp4Path, frameGenerator) {
  await new Promise((resolveDone, rejectDone) => {
    const child = spawn(
      ffmpeg,
      [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "-s",
        `${OUT_WIDTH}x${OUT_HEIGHT}`,
        "-r",
        String(OUT_FPS),
        "-i",
        "pipe:0",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        mp4Path,
      ],
      { stdio: ["pipe", "inherit", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectDone);
    child.stdin.on("error", (error) => {
      if (error?.code !== "EPIPE") rejectDone(error);
    });
    child.on("close", (code) => {
      if (code === 0) resolveDone();
      else rejectDone(new Error(`ffmpeg mp4 encode failed (code ${code}): ${stderr}`));
    });
    (async () => {
      try {
        for await (const rawRgba of frameGenerator()) {
          if (!child.stdin.write(rawRgba)) {
            await new Promise((ready) => child.stdin.once("drain", ready));
          }
        }
        child.stdin.end();
      } catch (error) {
        child.kill();
        rejectDone(error);
      }
    })();
  });
}

async function encodeGifUnderLimit(ffmpeg, mp4Path, gifPath, openerPngPath = null) {
  const workDir = await mkdtemp(join(tmpdir(), "incarnamind-gif-"));
  const palettePath = join(workDir, "palette.png");
  const colorSteps = [256, 192, 160, 128, 96, 64];
  try {
    for (const maxColors of colorSteps) {
      if (openerPngPath) {
        // Open the README GIF on the contradicted sentence with its card open (frame 0 on GitHub),
        // then play the full story from the start.
        const prep =
          `[0:v]fps=${GIF_FPS},scale=${GIF_WIDTH}:${Math.round((GIF_WIDTH * OUT_HEIGHT) / OUT_WIDTH)}:flags=lanczos,setsar=1[open];` +
          `[1:v]fps=${GIF_FPS},scale=${GIF_WIDTH}:${Math.round((GIF_WIDTH * OUT_HEIGHT) / OUT_WIDTH)}:flags=lanczos,setsar=1[story];` +
          `[open][story]concat=n=2:v=1:a=0[v]`;
        await execFileAsync(ffmpeg, [
          "-y",
          "-loglevel",
          "error",
          "-loop",
          "1",
          "-t",
          "0.5",
          "-i",
          openerPngPath,
          "-i",
          mp4Path,
          "-filter_complex",
          `${prep};[v]palettegen=max_colors=${maxColors}:stats_mode=diff`,
          palettePath,
        ]);
        await execFileAsync(ffmpeg, [
          "-y",
          "-loglevel",
          "error",
          "-loop",
          "1",
          "-t",
          "0.5",
          "-i",
          openerPngPath,
          "-i",
          mp4Path,
          "-i",
          palettePath,
          "-filter_complex",
          `${prep};[v][2:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
          gifPath,
        ]);
      } else {
        await execFileAsync(ffmpeg, [
          "-y",
          "-loglevel",
          "error",
          "-i",
          mp4Path,
          "-vf",
          `fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos,palettegen=max_colors=${maxColors}:stats_mode=diff`,
          palettePath,
        ]);
        await execFileAsync(ffmpeg, [
          "-y",
          "-loglevel",
          "error",
          "-i",
          mp4Path,
          "-i",
          palettePath,
          "-lavfi",
          `fps=${GIF_FPS},scale=${GIF_WIDTH}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`,
          gifPath,
        ]);
      }
      const info = await stat(gifPath);
      if (info.size < MAX_GIF_BYTES) {
        return { bytes: info.size, maxColors };
      }
    }
    const finalSize = (await stat(gifPath)).size;
    throw new Error(
      `GIF stayed over ${MAX_GIF_BYTES} bytes (${finalSize} bytes) even at 64 colors.`,
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** Cuts one language's take folder (`<dir>/agent` and `<dir>/meeting`) into MP4 + GIF + cut plan. */
export async function cutLanguageTake({
  takeDir,
  outDir = join(takeDir, "cut"),
  prefix = "demo-agent",
  ffmpeg = findFfmpeg(),
}) {
  const agentDir = join(takeDir, "agent");
  const meetingDir = join(takeDir, "meeting");
  const agentTake = await readJson(join(agentDir, "take.json"));
  const meetingTake = existsSync(join(meetingDir, "take.json"))
    ? await readJson(join(meetingDir, "take.json"))
    : null;
  const language = agentTake.language ?? "en";

  const streamPath = join(agentDir, "turn-1.stream.jsonl");
  const timesPath = join(agentDir, "turn-1.times.json");
  const streamJsonl = existsSync(streamPath) ? await readFile(streamPath, "utf8") : "";
  const streamTimes = existsSync(timesPath) ? await readJson(timesPath) : [];
  const streamEvents = parseStreamEvents(streamJsonl, streamTimes);

  const sideDir = join(agentDir, "app-side");
  const mainDir = join(agentDir, "app-main");
  const meetingAppDir = join(meetingDir, "app");

  const sources = {
    "agent-side": {
      dir: sideDir,
      started: agentTake.started,
      frames: existsSync(join(sideDir, "frames.json"))
        ? await readJson(join(sideDir, "frames.json"))
        : [],
    },
    "agent-main": {
      dir: mainDir,
      started: agentTake.started,
      frames: existsSync(join(mainDir, "frames.json"))
        ? await readJson(join(mainDir, "frames.json"))
        : [],
    },
    meeting: {
      dir: meetingAppDir,
      started: meetingTake?.started ?? 0,
      frames:
        meetingTake && existsSync(join(meetingAppDir, "frames.json"))
          ? await readJson(join(meetingAppDir, "frames.json"))
          : [],
    },
  };

  const plan = resolveCutPlan(agentTake, meetingTake, streamEvents);
  if (plan.segments.length === 0) {
    throw new Error(`No cut segments resolved from ${takeDir}.`);
  }
  // Fail before encoding if any planned recording has no captured frames.
  const plannedParts = [...new Set(plan.segments.map((seg) => seg.part))];
  for (const part of plannedParts) {
    const source = sources[part];
    if (!source || source.frames.length === 0) {
      throw new Error(`Planned recording "${part}" has no frames in ${source?.dir ?? takeDir}.`);
    }
  }

  await mkdir(outDir, { recursive: true });
  const baseName = `${prefix}-${language}`;
  const mp4Path = join(outDir, `${baseName}.mp4`);
  const gifPath = join(outDir, `${baseName}.gif`);
  const planPath = join(outDir, `cut-plan-${language}.json`);
  await writeFile(planPath, JSON.stringify({ language, ...plan }, null, 2));

  const composite = createCanvas(OUT_WIDTH, OUT_HEIGHT);
  const ctx = composite.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  const turn1Start = agentTake.marks?.["turn-1"] ?? 0;
  const prompt = agentTake.turn1?.prompt ?? "";

  let cachedFile = "";
  let cachedImg = null;
  let cachedTermKey = "";
  let cachedTermCanvas = null;

  async function loadFrameImage(dir, file) {
    const full = join(dir, file);
    if (full === cachedFile && cachedImg) return cachedImg;
    cachedImg = await loadImage(full);
    cachedFile = full;
    return cachedImg;
  }

  async function* generateFrames() {
    for (const seg of plan.segments) {
      const source = sources[seg.part];
      if (!source || source.frames.length === 0) continue;
      for (const [spanStart, spanEnd] of seg.spans) {
        const frameCount = Math.max(1, Math.round((spanEnd - spanStart) * OUT_FPS));
        for (let i = 0; i < frameCount; i++) {
          const t = spanStart + i / OUT_FPS;
          const frame = findFrameAt(source.frames, source.started, t);
          if (!frame) continue;
          const img = await loadFrameImage(source.dir, frame.file);
          if (seg.framing === "side-by-side") {
            const elapsed = Math.max(0, t - turn1Start);
            const state = terminalStateAt(prompt, streamEvents, elapsed);
            const termKey = `${state.promptShown}|${state.typing}|${state.elapsedLabel}|${state.lines.length}`;
            if (termKey !== cachedTermKey || !cachedTermCanvas) {
              cachedTermCanvas = renderTerminalCanvas(state, {
                width: TERMINAL_WIDTH,
                height: TERMINAL_HEIGHT,
              });
              cachedTermKey = termKey;
            }
            ctx.drawImage(cachedTermCanvas, 0, 0, TERMINAL_WIDTH, TERMINAL_HEIGHT);
            ctx.drawImage(img, TERMINAL_WIDTH, 0, OUT_WIDTH - TERMINAL_WIDTH, OUT_HEIGHT);
          } else {
            ctx.drawImage(img, 0, 0, OUT_WIDTH, OUT_HEIGHT);
          }
          const imageData = ctx.getImageData(0, 0, OUT_WIDTH, OUT_HEIGHT);
          yield Buffer.from(
            imageData.data.buffer,
            imageData.data.byteOffset,
            imageData.data.byteLength,
          );
        }
      }
    }
  }

  await writeRawFramesToMp4(ffmpeg, mp4Path, generateFrames);
  const mp4Bytes = (await stat(mp4Path)).size;

  // Render the contradicted sentence with its card open as the GIF's opening frame.
  let openerPngPath = null;
  const openerWork = await mkdtemp(join(tmpdir(), "incarnamind-gif-open-"));
  try {
    const cardAt = agentTake.marks?.["card-open"];
    const mainSource = sources["agent-main"];
    if (typeof cardAt === "number" && mainSource?.frames.length > 0) {
      const cardFrame = findFrameAt(mainSource.frames, mainSource.started, cardAt + 0.5);
      if (cardFrame) {
        const img = await loadFrameImage(mainSource.dir, cardFrame.file);
        ctx.drawImage(img, 0, 0, OUT_WIDTH, OUT_HEIGHT);
        openerPngPath = join(openerWork, "opener.png");
        await writeFile(openerPngPath, composite.toBuffer("image/png"));
      }
    }
    const gif = await encodeGifUnderLimit(ffmpeg, mp4Path, gifPath, openerPngPath);
    return {
      language,
      totalSeconds: plan.totalSeconds,
      segments: plan.segments.length,
      mp4Path,
      mp4Bytes,
      gifPath,
      gifBytes: gif.bytes,
      gifColors: gif.maxColors,
      planPath,
    };
  } finally {
    await rm(openerWork, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  let takeDir = "";
  let outDir = "";
  let prefix = "demo-agent";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--out" && args[i + 1]) {
      outDir = resolve(args[++i]);
    } else if (args[i] === "--name" && args[i + 1]) {
      prefix = args[++i];
    } else if (!takeDir && !args[i].startsWith("--")) {
      takeDir = resolve(args[i]);
    }
  }
  if (!takeDir) {
    console.error("Usage: node e2e/demo/cutFilm.mjs <takeDir> [--out <outDir>] [--name <prefix>]");
    process.exit(1);
  }

  const targets = existsSync(join(takeDir, "agent", "take.json"))
    ? [takeDir]
    : ["en", "zh-CN"]
        .map((lang) => join(takeDir, lang))
        .filter((dir) => existsSync(join(dir, "agent", "take.json")));

  if (targets.length === 0) {
    console.error(`No take folder with agent/take.json found under ${takeDir}`);
    process.exit(1);
  }

  const results = [];
  for (const dir of targets) {
    const dest = outDir || join(takeDir, "cut");
    const result = await cutLanguageTake({ takeDir: dir, outDir: dest, prefix });
    results.push(result);
    console.log(
      `[${result.language}] ${result.totalSeconds}s (${result.segments} cuts) -> ` +
        `MP4 ${(result.mp4Bytes / 1024 / 1024).toFixed(2)} MB (${result.mp4Path}), ` +
        `GIF ${(result.gifBytes / 1024 / 1024).toFixed(2)} MB at ${result.gifColors} colors (${result.gifPath})`,
    );
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
