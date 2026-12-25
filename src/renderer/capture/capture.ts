/**
 * The hidden capture window's page (ADR-0015). Started by the main process, it
 * opens the microphone (`getUserMedia`) and, if asked, the computer's sound
 * (`getDisplayMedia`, which the main process answers with loopback audio and
 * this window's own page as the video, stopped at once). Each track is read as
 * its device gives it, mixed to mono and resampled to 16 kHz (`./frames`), and
 * its frames go to the main process as 16-bit PCM. The microphone is opened
 * again when the default input changes or its device goes, and closed while the
 * User has paused it, so nothing opens or hears it then. A source that is gone
 * is tried again until the recording ends: a device comes back.
 */
import type { AudioSource } from "../../core/api";
import {
  CAPTURE_BRIDGE_KEY,
  type CaptureBridge,
  type CaptureStart,
  type CaptureWindowState,
  toPcm16,
} from "../../shared/capture";
import { createFrames } from "./frames";
import { createMicrophone, isRecordingDefaultMicrophone, startMicrophone } from "./microphone";
import { serveScreen } from "./screen";

const found = (window as unknown as Partial<Record<string, CaptureBridge>>)[CAPTURE_BRIDGE_KEY];
if (!found) throw new Error("The capture window's preload didn't load.");
const bridge: CaptureBridge = found;

declare global {
  // Chromium's MediaStreamTrackProcessor, which TypeScript's DOM types don't have.
  var MediaStreamTrackProcessor: new (init: {
    track: MediaStreamTrack;
    maxBufferSize?: number;
  }) => { readonly readable: ReadableStream<AudioData> };
}

/**
 * About five seconds of the 10 ms blocks a device gives. The page reads each as it comes, so only
 * a page held up that long would lose any.
 */
const QUEUED_BLOCKS = 500;
const QUEUED_MS = QUEUED_BLOCKS * 10;

interface Open {
  stream: MediaStream;
  /** It has given some sound: a track that ends before any was most likely refused. */
  heard: boolean;
  /** Resolves once its track's audio has ended and what was held has been sent. */
  flushed: Promise<void>;
}

/** How often a source that is gone is tried again; a device that comes is tried at once. */
const AGAIN_EVERY_MS = 5000;

const open = new Map<AudioSource, Open>();
let running = false;
/** The computer's sound was heard in this recording, so it isn't refused. */
let systemHeard = false;
let openingSystem = false;
let again: ReturnType<typeof setInterval> | undefined;

const reported = new Map<AudioSource, CaptureWindowState>();
function report(source: AudioSource, state: CaptureWindowState): void {
  // Tried again and still gone is nothing new; recording again is a new track.
  if (state !== "recording" && reported.get(source) === state) return;
  reported.set(source, state);
  bridge.state(source, state);
}

function stateOf(error: unknown): CaptureWindowState {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "unavailable";
  return "ended";
}

function channelsOf(block: AudioData): Float32Array[] {
  const channels: Float32Array[] = [];
  for (let planeIndex = 0; planeIndex < block.numberOfChannels; planeIndex++) {
    const samples = new Float32Array(block.numberOfFrames);
    block.copyTo(samples, { planeIndex, format: "f32-planar" });
    channels.push(samples);
  }
  return channels;
}

/**
 * Reads a track's audio as its device gives it. An audio context would take it at the pace of its
 * output, a device's or a timer's: an output that is slow to open held the microphone back, one
 * that failed captured nothing (#3248), and a timer that runs late lost what it didn't take, half
 * of everything on a macOS virtual machine (#3000).
 */
function connect(source: AudioSource, stream: MediaStream): Open {
  const [track] = stream.getAudioTracks();
  if (!track) throw new Error(`The ${source} stream has no audio track.`);
  const reader = new MediaStreamTrackProcessor({
    track,
    maxBufferSize: QUEUED_BLOCKS,
  }).readable.getReader();
  const entry: Open = { stream, heard: false, flushed: Promise.resolve() };
  // A block's stamp counts on the page's clock from an origin of its own: the quickest any block
  // came counts as no wait, and one that came later than that was captured that much earlier.
  let quickest = Number.POSITIVE_INFINITY;
  let capturedAt = Date.now();
  const frames = createFrames((frame) => {
    if (!entry.heard) entry.heard = frame.some((sample) => sample !== 0);
    bridge.audio(source, toPcm16(frame), capturedAt);
  });
  entry.flushed = (async () => {
    for (;;) {
      const { value: block, done } = await reader.read();
      if (done) break;
      try {
        const took =
          performance.now() -
          block.timestamp / 1000 -
          (1000 * block.numberOfFrames) / block.sampleRate;
        quickest = Math.min(quickest, took);
        capturedAt = Math.round(Date.now() - Math.min(took - quickest, QUEUED_MS));
        frames.push(channelsOf(block), block.sampleRate);
      } finally {
        block.close();
      }
    }
  })()
    .catch((error: unknown) => {
      console.error(error);
      if (open.get(source) === entry) report(source, "ended");
    })
    .finally(() => frames.flush());
  open.set(source, entry);
  return entry;
}

/** Stops a source's track and sends what it still holds. */
async function close(source: AudioSource): Promise<void> {
  const entry = open.get(source);
  if (!entry) return;
  open.delete(source);
  for (const track of entry.stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
  await entry.flushed;
}

let deviceChange = 0;

async function openMicrophone(stillWanted: () => boolean): Promise<void> {
  if (!stillWanted()) return;
  const atOpen = deviceChange;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      // No echo cancellation: the others' voices come from another app, which it can't see.
      // No browser auto-gain: Chromium's AGC pumps the opening 0.5–3 s by 4–5× and crushes
      // trailing speech before our own leveler runs, causing Qwen3-ASR to drop words (#1741).
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (error) {
    report("microphone", stateOf(error));
    return;
  }
  // A pause can arrive while the User is still being asked, or the page is starting.
  if (!stillWanted()) {
    for (const track of stream.getTracks()) track.stop();
    return;
  }
  try {
    connect("microphone", stream);
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
  report("microphone", "recording");
  const [track] = stream.getAudioTracks();
  if (track) {
    track.onended = () => void microphone.reopen(() => activeMicrophone() === track);
    if (atOpen !== deviceChange) void checkMicrophone(track, deviceChange);
  }
}

const microphone = createMicrophone({
  isOpen: () => open.has("microphone"),
  open: openMicrophone,
  close: () => close("microphone"),
});

async function openSystemAudio(): Promise<void> {
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
  } catch (error) {
    report("system", systemHeard ? "ended" : stateOf(error));
    return;
  }
  // Chromium grants loopback audio only with a video track: this page's, never looked at.
  for (const track of stream.getVideoTracks()) track.stop();
  const [track] = stream.getAudioTracks();
  if (!running || !track || track.readyState === "ended") {
    if (track) track.stop();
    if (running) report("system", systemHeard ? "ended" : "denied");
    return;
  }
  const entry = connect("system", new MediaStream([track]));
  report("system", "recording");
  // macOS gives a refused Core Audio tap as a track that ends: before any sound, that's a refusal.
  // What it still held goes first: audio after "ended" would say it is back.
  track.onended = () => {
    void close("system").then(() => {
      systemHeard ||= entry.heard;
      if (running) report("system", systemHeard ? "ended" : "denied");
    });
  };
}

/** Opens what was recorded and is gone: its device may be back. What was refused isn't asked for again. */
function openAgain(): void {
  if (!running) return;
  const isGone = (state?: CaptureWindowState) => state === "ended" || state === "unavailable";
  if (isGone(reported.get("microphone"))) void microphone.openIfWanted();
  if (!isGone(reported.get("system")) || !systemHeard || openingSystem) return;
  openingSystem = true;
  openSystemAudio()
    .catch((error: unknown) => console.error(error))
    .finally(() => {
      openingSystem = false;
    });
}

async function start(request: CaptureStart): Promise<void> {
  running = true;
  systemHeard = false;
  reported.clear();
  clearInterval(again);
  again = setInterval(openAgain, AGAIN_EVERY_MS);
  // Queued before anything is awaited: a pause that follows is never behind this open.
  await startMicrophone(microphone, request);
  if (request.systemAudio) await openSystemAudio();
}

async function stop(): Promise<void> {
  running = false;
  clearInterval(again);
  await microphone.stop();
  await Promise.all([close("microphone"), close("system")]);
  bridge.stopped();
}

function activeMicrophone(): MediaStreamTrack | undefined {
  return open.get("microphone")?.stream.getAudioTracks()[0];
}

async function checkMicrophone(track: MediaStreamTrack, change: number): Promise<void> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (isRecordingDefaultMicrophone(track, devices)) return;
  } catch (error) {
    console.warn("Could not check the default microphone after a device change", error);
  }
  await microphone.reopen(() => change === deviceChange && activeMicrophone() === track);
}

navigator.mediaDevices.addEventListener("devicechange", () => {
  deviceChange++;
  const track = activeMicrophone();
  if (track) void checkMicrophone(track, deviceChange);
  openAgain();
});

bridge.onMicrophone((on) => {
  void microphone.set(on);
});
bridge.onStart((request) => {
  start(request).catch((error: unknown) => {
    console.error(error);
    report("microphone", "ended");
  });
});
bridge.onStop(() => {
  stop().catch((error: unknown) => {
    console.error(error);
    bridge.stopped();
  });
});
serveScreen(bridge);
