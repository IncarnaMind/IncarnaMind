import { readFile } from "node:fs/promises";
import { SPEAKER_ME, SPEAKER_THEM, SPEAKER_UNKNOWN } from "../../shared/speakers";
import type { AudioSource } from "../api";
import type { AudioPart } from "./audioFiles";
import type { Range } from "./ranges";
import type { SonioxReplay } from "./sonioxReplay";
import type { MeetingWords } from "./words";

export const SAMPLE_RATE_MS = 16;
const WAV_HEADER_BYTES = 44;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const NO_WORDS: MeetingWords = { sent: [], here: [], parts: [] };

export const SOURCES: readonly AudioSource[] = ["microphone", "system"];

export const streamName = (prefix: string, source: AudioSource, generation = 0) =>
  generation === 0 ? `${prefix}:${source}` : `${prefix}:${source}:${generation}`;

/** Who a line is said by, as it comes: in a voice memo, no one is named. */
export const speakerOf = (source: AudioSource, callSound: boolean, memo: boolean): string | null =>
  memo ? null : source === "system" ? SPEAKER_THEM : callSound ? SPEAKER_ME : SPEAKER_UNKNOWN;

export const msOf = (chunks: readonly Int16Array[]) =>
  chunks.reduce((sum, samples) => sum + samples.length / SAMPLE_RATE_MS, 0);

/** The engine couldn't start, or stopped, while what was left was being transcribed. */
export class EngineError extends Error {}

/** A part's samples, from our own WAV files. */
export async function samplesOf(part: AudioPart): Promise<Int16Array> {
  const bytes = await readFile(part.path);
  const body = bytes.subarray(WAV_HEADER_BYTES);
  const copy = new Uint8Array(body.byteLength - (body.byteLength % 2));
  copy.set(body.subarray(0, copy.byteLength));
  return new Int16Array(copy.buffer);
}

/** What is kept in "<meeting>.json". */
export interface Saved {
  documentId: string | null;
  /** How far live text got, in the Meeting's time: everything before has its final text. */
  doneMs: number;
  /** Stretches to transcribe once the Meeting stops. */
  pending: Range[];
  savedPath: string | null;
  /** Stopped with nothing transcribed. */
  empty?: boolean;
  /** The number each speaker a cloud service told apart has, by stream and its own label. */
  voices?: Record<string, number>;
  /** The speaker pass (#138): it runs after the save, again after a quit cut it short. */
  speakers?: "due" | "done" | "failed";
  /**
   * The computer's sound has had sound in it: it is being recorded, so the microphone is the
   * User's alone. Until then a macOS that isn't allowing it can't be told from a quiet call.
   */
  callHeard?: boolean;
}

export interface LiveStream {
  stream: string;
  baseMs: number;
  doneMs: number;
  heardMs: number;
  /** A cloud stream's audio held in the core until its connection opens; absent once it has. */
  waiting?: Int16Array[];
  replay?: SonioxReplay;
  separateAfterStop?: boolean;
  retryTimeout?: ReturnType<typeof setTimeout>;
}

export interface Finishing {
  stream: string;
  reading: Reading;
  /** Settles once its last lines are in, or it is dropped. */
  done: Promise<void>;
  drop(): void;
}

export interface Reading {
  baseMs: number;
  source: AudioSource;
  speaker(): string | null;
  separateAfterStop?: boolean;
  doneMs?: number;
  /** A cloud stream lost before its last lines came. */
  lost?: boolean;
}

export interface Heard {
  startMs: number;
  endMs: number;
  text: string;
  id: number | null;
  speaker: string | null;
}
