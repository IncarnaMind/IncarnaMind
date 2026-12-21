/**
 * An `AudioCapture` with no devices, for the tests and the smoke tests: the
 * microphone makes a 440 Hz tone, the computer's sound a quieter 660 Hz one
 * (or silence, or a recording played once, for checking transcription by
 * hand). The tests push audio by hand; the smoke tests' copy makes it in real
 * time (`realTime`). Never the real microphone.
 */
import {
  type AudioCapture,
  type AudioSink,
  type CaptureState,
  MEETING_SAMPLE_RATE,
} from "../adapters";
import type { AudioSource } from "../api";

export interface FakeCaptureOptions {
  /** This computer can record its own sound (true by default). */
  systemAudio?: boolean;
  /** What the computer's sound does when asked for: plays, is denied, or gives only silence. */
  system?: "allowed" | "denied" | "silent";
  /** What the microphone does when asked for: records (by default), is denied, gives silence, opens and gives no audio at all, or waits for the system's permission prompt. */
  microphone?: "allowed" | "denied" | "silent" | "nothing" | "waiting";
  /** Makes audio by itself, as captured, every `realTime` ms. */
  realTime?: number;
  /** The computer's sound plays these samples once, then silence; the microphone is quiet meanwhile, or plays `microphoneRecording`. */
  recording?: Int16Array;
  /** With `recording`, the microphone plays these samples once beside it: a call with both sides. */
  microphoneRecording?: Int16Array;
  /** The clock its frames are stamped with, the one the core's `now` reads: `Date.now` by default. */
  now?: () => number;
}

/** A WAV file's samples: 16-bit PCM, mono, at `MEETING_SAMPLE_RATE`, as a recording to play. */
export function wavSamples(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = String.fromCharCode(...bytes.subarray(at, at + 4));
    const size = view.getUint32(at + 4, true);
    if (id === "data") {
      const start = at + 8;
      const dataBytes = Math.min(size, view.byteLength - start);
      const samples = new Int16Array(Math.floor(dataBytes / 2));
      for (let index = 0; index < samples.length; index++) {
        samples[index] = view.getInt16(start + index * 2, true);
      }
      return samples;
    }
    at += 8 + size + (size % 2);
  }
  throw new Error("The recording has no audio.");
}

export interface FakeCapture extends AudioCapture {
  /** The system's microphone permission was answered: it records from now, or is denied. */
  answerPermission(allowed?: boolean): void;
  /** Sends `ms` of audio from a source while a capture runs; `quiet`: silence, as when no one speaks into it. */
  push(source: AudioSource, ms: number, quiet?: boolean): void;
  /** Reports a source's state while a capture runs. */
  report(source: AudioSource, state: CaptureState): void;
  /**
   * The default microphone changes: no samples for a moment, then the new
   * device's, as the desktop capture does.
   */
  changeDevice(pauseMs?: number): void;
  /** The next capture to start gets nothing from the microphone for its first `ms`, as a headset still waking gives. */
  holdMicrophone(ms: number): void;
  /** How many captures have started, and whether one runs now. */
  readonly started: number;
  readonly running: boolean;
  readonly microphoneOn: boolean;
  /** The sources the System Settings link was opened for. */
  readonly settingsOpened: readonly AudioSource[];
}

export function createFakeCapture(options: FakeCaptureOptions = {}): FakeCapture {
  const systemAudio = options.systemAudio ?? true;
  const system = options.system ?? "allowed";
  let microphone = options.microphone ?? "allowed";
  let waiting = microphone === "waiting";
  let micOn = true;
  let systemWanted = false;
  let sink: AudioSink | null = null;
  let started = 0;
  /** Samples made so far per source, so the tone carries on across pushes. */
  const made: Record<AudioSource, number> = { microphone: 0, system: 0 };
  let wanted: Record<AudioSource, boolean> = { microphone: false, system: false };
  let micQuietUntil = 0;
  let heldMs = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const settingsOpened: AudioSource[] = [];

  const samplesOf = (source: AudioSource, ms: number, quiet: boolean): Int16Array => {
    const count = Math.round((ms * MEETING_SAMPLE_RATE) / 1000);
    const samples = new Int16Array(count);
    if (quiet || (source === "system" && system === "silent")) return samples;
    if (source === "microphone" && microphone === "silent") return samples;
    if (options.recording) {
      const played = source === "system" ? options.recording : options.microphoneRecording;
      if (played) samples.set(played.subarray(made[source], made[source] + count));
      made[source] += count;
      return samples;
    }
    const [hertz, level] = source === "microphone" ? [440, 6000] : [660, 3000];
    for (let i = 0; i < count; i++) {
      const t = (made[source] + i) / MEETING_SAMPLE_RATE;
      samples[i] = Math.round(level * Math.sin(2 * Math.PI * hertz * t));
    }
    made[source] += count;
    return samples;
  };

  const now = options.now ?? Date.now;
  const push = (source: AudioSource, ms: number, quiet = false) => {
    const muted =
      !wanted[source] ||
      (source === "microphone" && (microphone === "nothing" || Date.now() < micQuietUntil));
    if (!sink || muted) {
      // A recording plays on while a side is muted, as a call does: the two stay in step.
      if (sink && options.recording) made[source] += Math.round((ms * MEETING_SAMPLE_RATE) / 1000);
      return;
    }
    sink.audio(source, samplesOf(source, ms, quiet), now());
  };

  return {
    systemAudio,
    get started() {
      return started;
    },
    get running() {
      return sink !== null;
    },
    get microphoneOn() {
      return wanted.microphone;
    },
    settingsOpened,

    start(request, given) {
      started++;
      sink = given;
      if (heldMs > 0) micQuietUntil = Date.now() + heldMs;
      heldMs = 0;
      micOn = true;
      systemWanted = request.systemAudio && system !== "denied";
      wanted = {
        microphone: !waiting && microphone !== "denied",
        system: !waiting && systemWanted,
      };
      given.state(
        "microphone",
        waiting ? "waiting" : microphone === "denied" ? "denied" : "recording",
      );
      if (request.systemAudio && !waiting) {
        given.state("system", system === "denied" ? "denied" : "recording");
      }
      const tick = options.realTime;
      if (tick) {
        let last = Date.now();
        timer = setInterval(() => {
          // A late tick sends the time it was late too, as a device's buffer does: a busy
          // machine would otherwise lose audio a real microphone keeps.
          const now = Date.now();
          push("microphone", now - last);
          push("system", now - last);
          last = now;
        }, tick);
      }
      return {
        setMicrophone(on) {
          micOn = on;
          if (sink !== given || waiting || wanted.microphone === on) return;
          wanted = { ...wanted, microphone: on };
          if (on) given.state("microphone", "recording");
        },
        stop: async () => {
          if (timer) clearInterval(timer);
          timer = null;
          if (sink === given) sink = null;
        },
      };
    },

    async openSettings(source) {
      settingsOpened.push(source);
    },

    answerPermission(allowed = true) {
      if (!waiting) return;
      waiting = false;
      microphone = allowed ? "allowed" : "denied";
      if (!sink) return;
      wanted = { microphone: allowed && micOn, system: systemWanted };
      sink.state("microphone", allowed ? "recording" : "denied");
      if (systemWanted) sink.state("system", "recording");
    },

    push,

    report(source, state) {
      sink?.state(source, state);
    },

    changeDevice(pauseMs = 1500) {
      micQuietUntil = Date.now() + pauseMs;
    },

    holdMicrophone(ms) {
      heldMs = ms;
    },
  };
}
