/**
 * Recovery helpers for on-device speech decoding and live backlog bounds (#1741).
 */
import type { HeardWord } from "../../shared/wordTimes";
import { MEETING_SAMPLE_RATE } from "../adapters";
import { repeatedTail } from "./speechText";
import { spokenUnits } from "./spokenLanguage";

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
function activeSpeechMs(samples: Float32Array, fromMs: number, toMs: number): number {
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
  const lastPair = [textTokens.at(-2), textTokens.at(-1)];
  let endIndex = -1;
  for (let i = heardTokens.length - 1; i >= 1; i--) {
    if (heardTokens[i - 1]?.token === lastPair[0] && heardTokens[i]?.token === lastPair[1]) {
      endIndex = i;
      break;
    }
  }
  if (startIndex < 0 || endIndex <= startIndex) return false;

  const startMs = heardTokens[startIndex]?.ms ?? 0;
  const endMs = heardTokens[endIndex]?.ms ?? durationMs;
  if (startMs >= MIN_SKIP_SPEECH_MS && activeSpeechMs(samples, 0, startMs) >= MIN_SKIP_SPEECH_MS) {
    return true;
  }
  if (
    durationMs - endMs >= MIN_SKIP_SPEECH_MS &&
    activeSpeechMs(samples, endMs, durationMs) >= MIN_SKIP_SPEECH_MS
  ) {
    return true;
  }
  return false;
}

/** Whether a two-part retry recovered substantial real speech over `plain`. */
export function shouldKeepPartsRecovery(plain: string, parts: string): boolean {
  if (!parts.trim() || replacementOnly(parts) || repeatedTail(parts)) return false;
  return spokenUnits(parts) >= spokenUnits(plain) + MIN_RECOVERED_UNITS;
}

/**
 * CPU threads for offline speech decoding: leaves two cores for the app, capture, and OS on 4+
 * core machines, and one core on 3-core machines so live decoding still keeps up (#1741).
 */
export function transcriptionThreads(cores: number): number {
  return Math.max(1, Math.min(4, cores <= 3 ? cores - 1 : cores - 2));
}
