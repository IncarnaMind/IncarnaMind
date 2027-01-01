/**
 * Recovery helpers for on-device speech decoding and live backlog bounds (#1741).
 */
import type { HeardWord } from "../../shared/wordTimes";
import { MEETING_SAMPLE_RATE } from "../adapters";
import { toldTokens } from "./context";
import { repeatedTail } from "./speechText";
import { spokenUnits } from "./spokenLanguage";

/** Finds speech in one stream. Samples are in [-1, 1], at `MEETING_SAMPLE_RATE`. */
export interface VoiceDetector {
  accept(samples: Float32Array): void;
  /** Speech has started and hasn't ended yet. */
  speaking(): boolean;
  /** Earliest sample of active or held speech, when earlier than `received - LEAD_IN_MS` (#4843). */
  speechStart?(): number | null;
  /** The next stretch of speech that has ended: where it starts in the stream, in samples, and its samples. */
  next(): { start: number; samples: Float32Array } | null;
  /** Ends the speech in progress, so `next` returns it. */
  flush(): void;
}

/**
 * Qwen3-ASR's limits, sherpa-onnx's own defaults set here so the log can say when a reading
 * reaches one (#1031).
 */
export const MAX_NEW_TOKENS = 128;
export const MAX_TOTAL_TOKENS = 512;
const HEADER_TOKENS = 3;
const PROMPT_TOKENS = 15;
const AUDIO_TOKENS_PER_SECOND = 13;

/** Minimum stretch length checked for a skipped leading or trailing span of speech. */
const MIN_SKIP_STRETCH_MS = 6_000;
/** Minimum active speech duration missing before the first or after the last transcribed word. */
const MIN_SKIP_SPEECH_MS = 3_000;
/** Window size and RMS floor for counting active speech in leveled audio (`TARGET_PEAK = 0.5`). */
const ENERGY_WINDOW_MS = 100;
const ACTIVE_SPEECH_RMS = 0.015;
/** Extra spoken units a two-part retry must recover before replacing the first reading. */
const MIN_RECOVERED_UNITS = 4;

const TOKEN_RE = /\p{Script=Han}|[\p{L}\p{N}]+/gu;

export const replacementOnly = (text: string): boolean =>
  text.includes("\uFFFD") && spokenUnits(text) === 0;

export function timedWords(tokens: readonly string[], timestamps: readonly number[]): HeardWord[] {
  if (tokens.length !== timestamps.length) return [];
  const words: HeardWord[] = [];
  for (const [at, token] of tokens.entries()) {
    const text = token.trim();
    const time = timestamps[at];
    if (!text || time === undefined || !Number.isFinite(time) || time < 0) continue;
    const previous = words.at(-1);
    if (
      previous &&
      token === text &&
      /^[\p{Script=Latin}\p{N}'’]/u.test(text) &&
      /[\p{Script=Latin}\p{N}'’]$/u.test(previous.text)
    ) {
      previous.text += text;
    } else {
      words.push({ text, ms: time * 1000 });
    }
  }
  return words;
}

/**
 * Drains ready stretches from a detector, skipping any held earlier stretch that ended at or
 * before `cutAt` when a later stretch follows so it never steals the active stretch's id or live
 * words (#4520).
 */
export function readyStretches(
  detector: VoiceDetector,
  cutAt: number,
): { start: number; samples: Float32Array }[] {
  const ended: { start: number; samples: Float32Array }[] = [];
  for (let found = detector.next(); found; found = detector.next()) ended.push(found);
  return ended.filter(
    (found, index) => found.start + found.samples.length > cutAt || index === ended.length - 1,
  );
}

/** Where speech in progress starts when `detector` first reports `speaking()` (#4843). */
export function speechStartOf(
  stream: { detector: VoiceDetector; received: number; cutAt: number },
  leadInSamples: number,
): number {
  const defaultStart = stream.received - leadInSamples;
  return Math.max(
    stream.cutAt,
    Math.min(defaultStart, stream.detector.speechStart?.() ?? defaultStart),
  );
}

/** Shifts stream-relative live word timestamps into coordinates relative to `startMs`. */
export function relativeHeardWords(
  words: readonly HeardWord[] | undefined,
  startMs: number,
): HeardWord[] | undefined {
  if (!words?.length) return undefined;
  return words.map((word) => ({ text: word.text, ms: Math.max(0, word.ms - startMs) }));
}

function tokensOf(text: string): string[] {
  return (text.toLocaleLowerCase().match(TOKEN_RE) ?? []).filter(Boolean);
}

/** Milliseconds of active speech (`rms >= ACTIVE_SPEECH_RMS`) in `[fromMs, toMs]` of `samples`. */
export function activeSpeechMs(samples: Float32Array, fromMs: number, toMs: number): number {
  const step = Math.round((ENERGY_WINDOW_MS * MEETING_SAMPLE_RATE) / 1000);
  const start = Math.max(0, Math.floor((fromMs * MEETING_SAMPLE_RATE) / 1000));
  const end = Math.min(samples.length, Math.ceil((toMs * MEETING_SAMPLE_RATE) / 1000));
  let active = 0;
  for (let at = start; at + step <= end; at += step) {
    let sum = 0;
    for (let i = at; i < at + step; i++) {
      const value = samples[i] ?? 0;
      sum += value * value;
    }
    if (Math.sqrt(sum / step) >= ACTIVE_SPEECH_RMS) active += ENERGY_WINDOW_MS;
  }
  return active;
}

/**
 * Whether `text` dropped a multi-second leading or trailing span of active speech in `samples`
 * (e.g., Qwen3-ASR skipping the first speaker in a back-to-back handoff and starting from the
 * second speaker's sentence, #1741).
 */
export function skippedSpeechSpan(
  text: string,
  samples: Float32Array,
  heardWords?: readonly HeardWord[],
): boolean {
  const durationMs = (samples.length / MEETING_SAMPLE_RATE) * 1000;
  if (durationMs < MIN_SKIP_STRETCH_MS || !heardWords || heardWords.length < 2) return false;
  const textTokens = tokensOf(text);
  if (textTokens.length < 2) return false;
  const heardTokens = heardWords.flatMap((word) =>
    tokensOf(word.text).map((token) => ({ token, ms: word.ms })),
  );
  if (heardTokens.length < 2) return false;

  const firstPair = [textTokens[0], textTokens[1]];
  let startIndex = -1;
  for (let i = 0; i + 1 < heardTokens.length; i++) {
    if (heardTokens[i]?.token === firstPair[0] && heardTokens[i + 1]?.token === firstPair[1]) {
      startIndex = i;
      break;
    }
  }
  if (startIndex >= 0) {
    const startMs = heardTokens[startIndex]?.ms ?? 0;
    if (
      startMs >= MIN_SKIP_SPEECH_MS &&
      activeSpeechMs(samples, 0, startMs) >= MIN_SKIP_SPEECH_MS
    ) {
      return true;
    }
  }

  const lastPair = [textTokens.at(-2), textTokens.at(-1)];
  let endIndex = -1;
  for (let i = heardTokens.length - 1; i >= 1; i--) {
    if (heardTokens[i - 1]?.token === lastPair[0] && heardTokens[i]?.token === lastPair[1]) {
      endIndex = i;
      break;
    }
  }
  if (endIndex >= 0) {
    const endMs = heardTokens[endIndex]?.ms ?? durationMs;
    if (
      durationMs - endMs >= MIN_SKIP_SPEECH_MS &&
      activeSpeechMs(samples, endMs, durationMs) >= MIN_SKIP_SPEECH_MS
    ) {
      return true;
    }
  }
  return false;
}

/** Whether `parts` keeps enough of `plain`'s own words to be a recovery rather than a rewrite. */
function sharesWordsWithFirst(plain: string, parts: string): boolean {
  const plainTokens = tokensOf(plain);
  if (plainTokens.length === 0) return false;
  const counts = new Map<string, number>();
  for (const token of tokensOf(parts)) counts.set(token, (counts.get(token) ?? 0) + 1);
  let shared = 0;
  for (const token of plainTokens) {
    const left = counts.get(token) ?? 0;
    if (left > 0) {
      shared++;
      counts.set(token, left - 1);
    }
  }
  const needed = Math.min(plainTokens.length, Math.max(2, Math.ceil(plainTokens.length / 2)));
  return shared >= needed;
}

/** Whether a two-part retry recovered substantial real speech over `plain`. */
export function shouldKeepPartsRecovery(plain: string, parts: string): boolean {
  if (!parts.trim() || parts.includes("\uFFFD") || repeatedTail(parts)) return false;
  if (spokenUnits(parts) < spokenUnits(plain) + MIN_RECOVERED_UNITS) return false;
  return sharesWordsWithFirst(plain, parts);
}

/**
 * CPU threads for offline speech decoding: leaves two cores for the app, capture, and OS on 4+
 * core machines, and one core on 3-core machines so live decoding still keeps up (#1741).
 */
export function transcriptionThreads(cores: number): number {
  return Math.max(1, Math.min(4, cores <= 3 ? cores - 1 : cores - 2));
}

/**
 * Whether a reading reached one of Qwen3-ASR's limits, its words cut short, and says so in the log:
 * counted from the `tokens` its words took and the audio it read, erring high. None of its words
 * are logged.
 */
export function atLimit(
  samples: Float32Array,
  words: readonly string[],
  tokens: number,
  newTokens: number,
): boolean {
  const written = tokens + HEADER_TOKENS;
  const seconds = samples.length / MEETING_SAMPLE_RATE;
  const total =
    PROMPT_TOKENS + toldTokens(words) + Math.ceil(seconds * AUDIO_TOKENS_PER_SECOND) + written;
  if (written < newTokens && total < MAX_TOTAL_TOKENS) return false;
  // The process has no logger of its own: its output goes to the app's log.
  console.warn(
    "A reading of the speech model reached its token limit; its words may be cut short.",
    {
      limit: written >= newTokens ? newTokens : MAX_TOTAL_TOKENS,
      seconds: Math.round(seconds * 10) / 10,
      written,
      total,
    },
  );
  return true;
}

/** Logs the distinct outcome of a skipped-speech two-part retry without logging spoken words (#1741). */
export function logSkippedSpanRetry(
  outcome: "kept" | "rejected",
  seconds: number,
  cutAt: number,
  reason?: string,
): void {
  console.warn("A stretch that skipped live speech was retried in two parts.", {
    outcome,
    ...(reason && { reason }),
    seconds,
    cutAt,
  });
}
