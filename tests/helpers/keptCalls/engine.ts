/**
 * A speech engine that hears which words were said (#5203), from the audio it is given and nothing
 * else: a stretch read again, or from the recording, gives its own words again. It cuts long speech
 * where the real engine does, and takes `slowness` times as long as the speech it reads.
 */
import { MEETING_SAMPLE_RATE } from "../../../src/core/adapters";
import type { SpeechEngine, VoiceDetector } from "../../../src/core/transcription/speech";
import { lineOf, type Word, wordsIn } from "./speech";

const FRAME = MEETING_SAMPLE_RATE / 50;
/** Louder than a room's noise once the host has raised it. */
const LEVEL = 0.02;
/** Speech ends after half a second of quiet, as the real detector has it. */
const QUIET_FRAMES = 25;
/** The most the real engine reads at once (src/core/transcription/sherpa.ts). */
const LONGEST_MS = 15_000;

function detector(): VoiceDetector {
  let position = 0;
  let speech: { start: number; frames: Float32Array[]; quiet: number } | null = null;
  let rest = new Float32Array(0);
  const ended: { start: number; samples: Float32Array }[] = [];
  const end = () => {
    if (!speech) return;
    const kept = speech.frames.slice(0, speech.frames.length - speech.quiet);
    const samples = new Float32Array(kept.reduce((sum, each) => sum + each.length, 0));
    let at = 0;
    for (const each of kept) {
      samples.set(each, at);
      at += each.length;
    }
    if (samples.length > 0) ended.push({ start: speech.start, samples });
    speech = null;
  };
  const take = (frame: Float32Array) => {
    let sum = 0;
    for (const sample of frame) sum += sample * sample;
    const loud = Math.sqrt(sum / frame.length) > LEVEL;
    if (loud && !speech) speech = { start: position, frames: [], quiet: 0 };
    if (speech) {
      speech.frames.push(frame);
      speech.quiet = loud ? 0 : speech.quiet + 1;
      if (speech.quiet >= QUIET_FRAMES) end();
    }
    position += frame.length;
  };
  return {
    accept(samples) {
      const all = new Float32Array(rest.length + samples.length);
      all.set(rest);
      all.set(samples, rest.length);
      let at = 0;
      for (; at + FRAME <= all.length; at += FRAME) take(all.slice(at, at + FRAME));
      rest = all.slice(at);
    },
    speaking: () => speech !== null,
    next: () => ended.shift() ?? null,
    flush() {
      if (rest.length > 0) take(rest);
      rest = new Float32Array(0);
      end();
    },
  };
}

/** The words the engine read together: a line, or several. */
export type Reading = readonly Word[];

export interface Hearing {
  /** How many times as long as the speech a reading takes: over 1 falls behind. */
  slowness: number;
  /** Speech it can't read, though it hears it. */
  fails: boolean;
  /** What it fails on now it can't read later either. */
  forGood: boolean;
  /** How many more times its models won't load. */
  unloadable: number;
  /** The words of the speech it couldn't read, each time it couldn't. */
  unread: Word[];
  /** Every reading so far. */
  readings: Reading[];
}

export async function hearingEngine(
  words: readonly Word[],
  hearing: Hearing,
): Promise<SpeechEngine> {
  if (hearing.unloadable > 0) {
    hearing.unloadable--;
    throw new Error("The model couldn't be loaded.");
  }
  const never = new Set<Word>();
  return {
    detector,
    longestMs: LONGEST_MS,
    recognizer: {
      async decode(samples) {
        const ms = (hearing.slowness * samples.length * 1000) / MEETING_SAMPLE_RATE;
        if (ms >= 1) await new Promise((resolve) => setTimeout(resolve, ms));
        const heard = wordsIn(samples).flatMap(({ id }) => words[id] ?? []);
        if (hearing.fails && hearing.forGood) for (const word of heard) never.add(word);
        if (hearing.fails || heard.some((word) => never.has(word))) {
          hearing.unread.push(...heard);
          throw new Error("The model couldn't read this.");
        }
        if (heard.length > 0) hearing.readings.push(heard);
        return lineOf(heard.map((word) => word.text));
      },
    },
    close() {},
  };
}
