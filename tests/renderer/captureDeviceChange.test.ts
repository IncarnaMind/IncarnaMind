import { expect, test, vi } from "vitest";
import type { CaptureBridge } from "../../src/shared/capture";

test("a default input change during microphone permission is applied to the granted track", async () => {
  const permission = Promise.withResolvers<void>();
  const firstRequest = Promise.withResolvers<void>();
  const opened: string[] = [];
  const closed: string[] = [];
  const constraints: MediaStreamConstraints[] = [];
  let defaultInput = "laptop";
  const devices = Object.assign(new EventTarget(), {
    enumerateDevices: async () => [{ kind: "audioinput", deviceId: defaultInput }],
    async getUserMedia(requested: MediaStreamConstraints) {
      constraints.push(requested);
      const deviceId = defaultInput;
      opened.push(deviceId);
      if (opened.length === 1) {
        firstRequest.resolve();
        await permission.promise;
      }
      const track = {
        readyState: "live",
        muted: false,
        getSettings: () => ({ deviceId }),
        stop: () => closed.push(deviceId),
      };
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    },
  });
  const onStart = vi.fn<CaptureBridge["onStart"]>();
  const onStop = vi.fn<CaptureBridge["onStop"]>();
  const stopped = Promise.withResolvers<void>();
  vi.stubGlobal("navigator", { mediaDevices: devices });
  vi.stubGlobal("window", {
    incarnamindCapture: {
      onStart,
      onStop,
      stopped: stopped.resolve,
      state: vi.fn(),
      onMicrophone: vi.fn(),
      onScreenStart: vi.fn(),
      onScreenStop: vi.fn(),
      onScreenGrab: vi.fn(),
    },
  });
  vi.stubGlobal(
    "MediaStreamTrackProcessor",
    class {
      readable = new ReadableStream({ start: (stream) => stream.close() });
    },
  );

  try {
    await import("../../src/renderer/capture/capture");
    const start = onStart.mock.calls[0]?.[0];
    const stop = onStop.mock.calls[0]?.[0];
    if (!start || !stop) throw new Error("Expected the recording controls.");
    start({ microphone: true, microphoneOn: true, systemAudio: false });
    await firstRequest.promise;
    defaultInput = "headset";
    devices.dispatchEvent(new Event("devicechange"));
    permission.resolve();
    await vi.waitFor(() => expect(opened).toEqual(["laptop", "headset"]));
    expect(constraints).toEqual([
      { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
      { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
    ]);
    expect(closed).toEqual(["laptop"]);
    stop();
    await stopped.promise;
    expect(closed).toEqual(["laptop", "headset"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

/** The recording page, on devices the test takes away and gives back, and what it told the app. */
async function recordingPage() {
  vi.resetModules();
  const there = { microphone: true, system: true };
  const tracks: Record<string, { onended: (() => void) | null; stop(): void }> = {};
  const told: string[] = [];
  /** Which source sent audio, or changed, last. */
  const sent: string[] = [];
  /** Each track gives one loud block of 250 ms, and its audio ends as it is stopped. */
  const audio = new Map<object, ReadableStream>();
  const open = (source: "microphone" | "system") => {
    if (!there[source]) throw new DOMException("Gone", "NotFoundError");
    const track = { readyState: "live", muted: false, onended: null, stop: () => {} };
    const heard = new ReadableStream({
      start(stream) {
        track.stop = () => stream.close();
        stream.enqueue({
          timestamp: 0,
          numberOfChannels: 1,
          numberOfFrames: 12_000,
          sampleRate: 48_000,
          copyTo: (samples: Float32Array) => samples.fill(0.5),
          close: () => {},
        });
      },
    });
    audio.set(track, heard);
    tracks[source] = track;
    return {
      getTracks: () => [track],
      getAudioTracks: () => [track],
      getVideoTracks: () => [],
    };
  };
  const devices = Object.assign(new EventTarget(), {
    enumerateDevices: async () => [],
    getUserMedia: async () => open("microphone"),
    getDisplayMedia: async () => open("system"),
  });
  const onStart = vi.fn<CaptureBridge["onStart"]>();
  const onStop = vi.fn<CaptureBridge["onStop"]>();
  const onMicrophone = vi.fn<CaptureBridge["onMicrophone"]>();
  const stopped = Promise.withResolvers<void>();
  vi.stubGlobal("navigator", { mediaDevices: devices });
  vi.stubGlobal(
    "MediaStream",
    class {
      constructor(readonly tracks: unknown[]) {}
      getTracks = () => this.tracks;
      getAudioTracks = () => this.tracks;
    },
  );
  vi.stubGlobal("window", {
    incarnamindCapture: {
      onStart,
      onStop,
      onMicrophone,
      stopped: stopped.resolve,
      state(source: string, state: string) {
        told.push(`${source} ${state}`);
        sent.push(`${source} ${state}`);
      },
      audio: (source: string) => sent.push(`${source} audio`),
      onScreenStart: vi.fn(),
      onScreenStop: vi.fn(),
      onScreenGrab: vi.fn(),
    },
  });
  vi.stubGlobal(
    "MediaStreamTrackProcessor",
    class {
      readonly readable: ReadableStream | undefined;
      constructor({ track }: { track: object }) {
        this.readable = audio.get(track);
      }
    },
  );
  await import("../../src/renderer/capture/capture");
  const start = onStart.mock.calls[0]?.[0];
  const stop = onStop.mock.calls[0]?.[0];
  const setMicrophone = onMicrophone.mock.calls[0]?.[0];
  if (!start || !stop || !setMicrophone) throw new Error("Expected the recording controls.");
  return {
    told,
    sent,
    setMicrophone,
    start: () => start({ microphone: true, microphoneOn: true, systemAudio: true }),
    goes(source: "microphone" | "system") {
      there[source] = false;
      tracks[source]?.onended?.();
    },
    comes(source: "microphone" | "system") {
      there[source] = true;
      devices.dispatchEvent(new Event("devicechange"));
    },
    comesUnsaid(source: "microphone" | "system") {
      there[source] = true;
    },
    stop,
    stopped: stopped.promise,
  };
}

const RECORDING = ["microphone recording", "system recording"];

// protects=a call goes on being recorded when its only microphone is plugged in again, or the computer's sound comes back; fails_when=a source that went once stays gone until the recording is stopped and started, or is said to record again by the last of its audio
test("a source that went is recorded again once it is back", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const page = await recordingPage();
    page.start();
    await vi.waitFor(() => expect(page.told).toEqual(RECORDING));

    page.goes("microphone");
    await vi.waitFor(() => expect(page.told.at(-1)).toBe("microphone unavailable"));
    page.comes("microphone");
    await vi.waitFor(() => expect(page.told.at(-1)).toBe("microphone recording"));

    // The computer's sound comes back without a word; tried meanwhile, it is said to be gone once.
    page.goes("system");
    await vi.advanceTimersByTimeAsync(11_000);
    expect(page.told.slice(4)).toEqual(["system ended"]);
    expect(page.sent.slice(-2)).toEqual(["system audio", "system ended"]);
    page.comesUnsaid("system");
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(page.told.at(-1)).toBe("system recording"));

    // One that went while the User has it paused waits for the User.
    page.setMicrophone(false);
    page.comes("microphone");
    await vi.advanceTimersByTimeAsync(6000);
    expect(page.told.at(-1)).toBe("system recording");

    page.stop();
    await page.stopped;
    const { length } = page.told;
    await vi.advanceTimersByTimeAsync(11_000);
    expect(page.told).toHaveLength(length);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
