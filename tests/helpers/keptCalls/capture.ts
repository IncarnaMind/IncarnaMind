/**
 * The devices of a made call (#5203): they hear what is said, 100 ms at a time as the desktop
 * capture sends it, and do what devices do: change, go, give silence, stall. It keeps what each
 * gave the core and when, which is what a Transcript can be held to.
 */
import {
  type AudioCapture,
  type AudioSink,
  type CaptureState,
  MEETING_SAMPLE_RATE,
} from "../../../src/core/adapters";
import type { AudioSource } from "../../../src/core/api";
import { speak, type Word, wordsOf } from "./speech";

export const FRAME = MEETING_SAMPLE_RATE / 10;
export const FRAME_MS = 100;
const SOURCES = ["microphone", "system"] as const;

/** What a source gives: sound, nothing but zeros, no samples at all though it is open, or it isn't open. */
type Device = "on" | "mute" | "stalled" | "closed";

/** A stretch of the call, in its samples, one source gave samples in: nothing but zeros while `mute`. */
export interface Heard {
  source: AudioSource;
  from: number;
  to: number;
  mute: boolean;
}

/** What each device's clock gains on the computer's, in parts per million. */
export type Clocks = Record<AudioSource, number>;

export function madeCapture(words: readonly Word[], clocks: Clocks) {
  const said = { microphone: wordsOf(words, "microphone"), system: wordsOf(words, "system") };
  const devices: Record<AudioSource, Device> = { microphone: "on", system: "on" };
  /** The system hasn't opened the source before this sample. */
  const opensAt: Record<AudioSource, number> = { microphone: 0, system: 0 };
  const told: Record<AudioSource, CaptureState | null> = { microphone: null, system: null };
  /** Since when the capture says so. */
  const toldAt: Record<AudioSource, number> = { microphone: 0, system: 0 };
  const heard: Heard[] = [];
  /** The part of a sample each device's clock has gained and not given yet. */
  const gained: Record<AudioSource, number> = { microphone: 0, system: 0 };
  let sink: AudioSink | null = null;
  let wantsSystem = false;
  let microphoneOn = true;
  let at = 0;
  /** Time gone by, whatever the computer's clock says. */
  let elapsedMs = 0;
  /** What a busy app hasn't taken yet. */
  let late: (() => void)[] | null = null;

  const wanted = (source: AudioSource) =>
    sink !== null && (source === "microphone" ? microphoneOn : wantsSystem);

  function tell(source: AudioSource, state: CaptureState): void {
    told[source] = state;
    toldAt[source] = at;
    sink?.state(source, state);
  }

  function open(source: AudioSource, delayMs: number): void {
    opensAt[source] = at + (delayMs * MEETING_SAMPLE_RATE) / 1000;
    told[source] = null;
  }

  /** The same sound, in as many samples as the device's own clock makes of it. */
  function paced(source: AudioSource, samples: Int16Array): Int16Array {
    gained[source] += (FRAME * clocks[source]) / 1e6;
    const more = Math.trunc(gained[source]);
    if (more === 0) return samples;
    gained[source] -= more;
    const length = FRAME + more;
    return Int16Array.from({ length }, (_, i) => {
      const at = (i * FRAME) / length;
      const before = samples[Math.floor(at)] ?? 0;
      const after = samples[Math.min(FRAME - 1, Math.floor(at) + 1)] ?? 0;
      return Math.round(before + (after - before) * (at % 1));
    });
  }

  function samplesOf(source: AudioSource): Int16Array {
    const samples = new Int16Array(FRAME);
    if (devices[source] === "mute") return samples;
    speak(samples, said[source], at);
    if (source === "microphone") {
      // A room is never quite silent.
      for (let i = 0; i < samples.length; i += 2) samples[i] = (samples[i] ?? 0) + 1;
    }
    return samples;
  }

  const capture: AudioCapture = {
    systemAudio: true,
    start(request, given) {
      sink = given;
      wantsSystem = request.systemAudio;
      microphoneOn = true;
      for (const source of SOURCES) open(source, 200);
      return {
        setMicrophone(on) {
          if (microphoneOn === on) return;
          microphoneOn = on;
          if (on) open("microphone", 200);
        },
        async stop() {
          if (sink === given) sink = null;
        },
      };
    },
    elapsed: () => elapsedMs,
    async openSettings() {},
  };

  return {
    capture,
    heard: heard as readonly Heard[],
    toldAt: toldAt as Readonly<Record<AudioSource, number>>,

    /** The next 100 ms, which end now by the computer's clock. */
    hear(): void {
      elapsedMs += FRAME_MS;
      const capturedAt = Date.now();
      for (const source of SOURCES) {
        if (!wanted(source) || at < opensAt[source]) continue;
        const device = devices[source];
        if (device === "closed") continue;
        if (told[source] !== "recording") tell(source, "recording");
        if (device === "stalled") continue;
        const samples = paced(source, samplesOf(source));
        const given = sink;
        const from = at;
        const give = () => {
          if (!given || given !== sink) return;
          given.audio(source, samples, capturedAt);
          const mute = device === "mute";
          const last = heard.findLast((each) => each.source === source);
          if (last?.to === from && last.mute === mute) last.to = from + FRAME;
          else heard.push({ source, from, to: from + FRAME, mute });
        };
        if (late) late.push(give);
        else give();
      }
      at += FRAME;
    },

    /** Time goes on and nothing is captured: the computer sleeps. */
    skip(samples: number, ms: number): void {
      at += samples;
      elapsedMs += ms;
    },

    /** The source does something else from now. `state`: what the capture says of it, when it says anything. */
    turn(source: AudioSource, device: Device, state?: CaptureState): void {
      const closed = devices[source] === "closed";
      devices[source] = device;
      if (closed && device !== "closed") open(source, 0);
      if (state && wanted(source)) tell(source, state);
    },

    /** The default device changed: the track closes, and the new one's opens `ms` later. */
    change(source: AudioSource, ms: number): void {
      open(source, ms);
    },

    /** The app is too busy to take audio until `free`, which gives it all it missed. */
    busy(): void {
      late ??= [];
    },
    free(): void {
      const waiting = late ?? [];
      late = null;
      for (const give of waiting) give();
    },

    get at() {
      return at;
    },
  };
}

export type MadeCapture = ReturnType<typeof madeCapture>;
