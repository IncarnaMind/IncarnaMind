/** The streams of a Meeting's audio a Transcript is made from: live ones, and those read back from disk. */

import type { CloudStream } from "../adapters";
import type { AudioSource, CloudTranscriptionRoute } from "../api";
import type { CloudAudioMeter } from "../transcription/cloud/routes";
import type { FailedSpeech } from "./failedSpeech";
import type { SonioxReplay } from "./sonioxReplay";
import { createTracks, type TrackedAudio, type Tracks } from "./tracks";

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

export interface Live {
  stream: string;
  engine: "local" | CloudTranscriptionRoute;
  /** `aheadMs`: audio counted against the cap and not sent yet. */
  cloud: { stream: CloudStream; meter: CloudAudioMeter; aheadMs: number; openMs: number } | null;
  /** Where to transcribe is being worked out: the audio waits meanwhile. */
  choosing: boolean;
  tracks: Tracks;
  /** The streams opened, each with its source's first audio: the computer's sound may come later, or never. */
  streams: Partial<Record<AudioSource, LiveStream>>;
  /** The microphone's streams opened since `stream` began: each pause ends one and the next audio starts another. */
  microphoneStreams: number;
  /** Microphone streams a pause ended, until their last lines are in: a closed gate drops them too. */
  finishing: Finishing[];
  started: boolean;
  /** The engine let its models go while idle: the next audio starts it again (#2673). */
  unloaded: boolean;
  /** Audio waiting for the engine to start. */
  held: TrackedAudio[];
  /** How far audio has gone to the engine, and how far its text is final on every stream, in the Meeting's time. */
  pushedMs: number;
  doneMs: number;
  /**
   * How far the engine has answered for on every stream: at least `doneMs`. A cloud service that
   * answers while nothing is final yet (a long silence, a long sentence) is keeping up, and so is
   * this computer's engine while a long turn is still being said (#2902).
   */
  heardMs: number;
  /** Audio from here on isn't transcribed live: it is transcribed after Stop. Null while it is. */
  pendingFrom: number | null;
  waitedForModel: boolean;
  /**
   * Where the audio that waited for the engine to start ends: until the engine
   * is done with it, only audio after it counts towards falling behind.
   */
  backlogEnd: number;
  callSound(): boolean;
}

export interface Reading {
  baseMs: number;
  source: AudioSource;
  speaker(): string | null;
  separateAfterStop?: boolean;
  doneMs?: number;
  /** A cloud stream lost before its last lines came. */
  lost?: boolean;
  /** What the engine fails on again, on a second try. */
  again?: FailedSpeech[];
}

export interface Heard {
  startMs: number;
  endMs: number;
  text: string;
  id: number | null;
  speaker: string | null;
}

/** A fresh live transcription session starting at `offsetMs`, preserving a paused microphone. */
export function createLive(
  stream: string,
  offsetMs: number,
  choosing: boolean,
  callSound: () => boolean,
  microphonePaused = false,
): Live {
  return {
    stream,
    engine: "local",
    cloud: null,
    choosing,
    tracks: createTracks(offsetMs, { microphonePaused }),
    streams: {},
    microphoneStreams: 0,
    finishing: [],
    started: false,
    unloaded: false,
    held: [],
    pushedMs: offsetMs,
    doneMs: offsetMs,
    heardMs: offsetMs,
    pendingFrom: null,
    waitedForModel: false,
    backlogEnd: offsetMs,
    callSound,
  };
}

/** Resumes the microphone and advances live progress when no computer sound ran during the pause. */
export function resumeQuietMicrophone(live: Live, atMs: number): TrackedAudio | null {
  const audio = live.tracks.resumeMicrophone(atMs);
  if (
    !live.tracks.hasSystem &&
    live.started &&
    live.pendingFrom === null &&
    Object.keys(live.streams).length === 0
  ) {
    live.doneMs = Math.max(live.doneMs, atMs);
    live.heardMs = Math.max(live.heardMs, atMs);
    live.pushedMs = Math.max(live.pushedMs, atMs);
  }
  return audio;
}
