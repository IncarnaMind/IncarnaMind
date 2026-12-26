import type { WebContents } from "electron";
import { afterEach, expect, test, vi } from "vitest";
import type { AudioSink } from "../../src/core";
import type { CaptureWindows, CaptureWindowUse } from "../../src/main/meetings/captureWindow";
import { CAPTURE_CHANNELS } from "../../src/shared/capture";
import { recordingLog } from "../helpers/log";

type Listener = (event: { sender: unknown }, ...args: unknown[]) => void;

const electron = vi.hoisted(() => {
  const listeners = new Map<string, Set<Listener>>();
  const asking: ((allowed: boolean) => void)[] = [];
  const microphone = {
    status: "granted",
    answer(allowed: boolean) {
      microphone.status = allowed ? "granted" : "denied";
      for (const resolve of asking.splice(0)) resolve(allowed);
    },
  };
  return {
    listeners,
    microphone,
    module: {
      ipcMain: {
        on(channel: string, listener: Listener) {
          const set = listeners.get(channel) ?? new Set();
          set.add(listener);
          listeners.set(channel, set);
        },
        off: (channel: string, listener: Listener) => listeners.get(channel)?.delete(listener),
      },
      systemPreferences: {
        getMediaAccessStatus: () => microphone.status,
        askForMediaAccess: () => new Promise<boolean>((resolve) => asking.push(resolve)),
      },
      shell: { openExternal: async () => undefined },
    },
  };
});
vi.mock("electron", () => electron.module);

const { createElectronAudioCapture } = await import("../../src/main/meetings/capture");

const realPlatform = process.platform;
afterEach(() => {
  Object.defineProperty(process, "platform", { configurable: true, value: realPlatform });
  electron.listeners.clear();
  electron.microphone.status = "granted";
});

/** The hidden capture window, still loading: what it was sent, and how many hold it. */
function loadingWindow() {
  const sent: string[] = [];
  let users = 0;
  let load = () => {};
  const loaded = new Promise<void>((resolve) => {
    load = resolve;
  });
  const contents = {
    isDestroyed: () => false,
    send(channel: string) {
      sent.push(channel);
      if (channel === CAPTURE_CHANNELS.stop) queueMicrotask(() => say(CAPTURE_CHANNELS.stopped));
    },
  };
  const say = (channel: string, ...args: unknown[]) => {
    for (const listener of electron.listeners.get(channel) ?? []) {
      listener({ sender: contents }, ...args);
    }
  };
  const windows: CaptureWindows = {
    chooseScreen: () => undefined,
    use(): CaptureWindowUse {
      users++;
      let released = false;
      return {
        contents: contents as unknown as WebContents,
        loaded,
        onGone: () => undefined,
        release() {
          if (released) return;
          released = true;
          users--;
        },
      };
    },
  };
  return { windows, sent, load, say, users: () => users };
}

function heard() {
  const audio: number[] = [];
  const states: string[] = [];
  const sink: AudioSink = {
    audio: (_source, samples) => audio.push(samples.length),
    state: (source, state) => states.push(`${source} ${state}`),
  };
  return { sink, audio, states };
}

const listening = () =>
  [...electron.listeners.values()].reduce((count, set) => count + set.size, 0);

for (const mac of [false, true]) {
  // protects=a recording stopped before its capture window loaded sends neither its start nor its stop, so the next recording in that window keeps its microphone (#1741); fails_when=the stopped session still starts the window, or its stop reaches the next session, or the window is still held
  test(`a recording stopped before its window loaded never starts it, and the next one records${mac ? ", with the microphone prompt open" : ""}`, async () => {
    if (mac) {
      Object.defineProperty(process, "platform", { configurable: true, value: "darwin" });
      electron.microphone.status = "not-determined";
    }
    const window = loadingWindow();
    const capture = createElectronAudioCapture(window.windows, recordingLog().log);
    const first = heard();
    const second = heard();

    const stopped = capture.start({ systemAudio: false }, first.sink);
    // Without a prompt it is already waiting for the page to load when it stops.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stopping = stopped.stop();
    const session = capture.start({ systemAudio: false }, second.sink);
    // No sound reaches the sink before start returns: the window's sound comes in later messages.
    expect(second.audio).toEqual([]);
    if (mac) electron.microphone.answer(true);
    window.load();
    await stopping;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(window.sent).toEqual([CAPTURE_CHANNELS.start]);
    expect(window.users()).toBe(1);
    window.say(CAPTURE_CHANNELS.audio, "microphone", new Int16Array(160), Date.now());
    expect(first.audio).toEqual([]);
    expect(second.audio).toEqual([160]);
    expect(first.states).toEqual(mac ? ["microphone waiting"] : []);

    await session.stop();
    expect(window.sent).toEqual([CAPTURE_CHANNELS.start, CAPTURE_CHANNELS.stop]);
    expect(window.users()).toBe(0);
    expect(listening()).toBe(0);
  });
}

// protects=a call goes on being recorded when its hidden window's process dies, with the microphone as the User left it; fails_when=both sides are lost for the rest of the call, or a paused microphone opens
test("a recording whose window died is recorded by another window", async () => {
  vi.useFakeTimers();
  try {
    const all: ReturnType<typeof loadingWindow>[] = [];
    const starts: unknown[] = [];
    let gone = () => {};
    const windows: CaptureWindows = {
      chooseScreen: () => undefined,
      use() {
        const next = loadingWindow();
        all.push(next);
        next.load();
        const use = next.windows.use();
        const send = use.contents.send.bind(use.contents);
        use.contents.send = (channel: string, ...args: unknown[]) => {
          if (channel === CAPTURE_CHANNELS.start) starts.push(args[0]);
          send(channel, ...args);
        };
        return {
          ...use,
          onGone(listener) {
            gone = listener;
          },
        };
      },
    };
    const { sink, audio, states } = heard();
    const session = createElectronAudioCapture(windows, recordingLog().log).start(
      { systemAudio: true },
      sink,
    );
    await vi.advanceTimersByTimeAsync(0);
    session.setMicrophone(false);
    gone();
    expect(states).toEqual(["microphone ended", "system ended"]);
    await vi.advanceTimersByTimeAsync(1000);

    expect(all.map((each) => each.users())).toEqual([0, 1]);
    expect(starts).toEqual([
      { microphone: true, microphoneOn: true, systemAudio: true },
      { microphone: true, microphoneOn: false, systemAudio: true },
    ]);
    all[1]?.say(CAPTURE_CHANNELS.audio, "system", new Int16Array(160), Date.now());
    expect(audio).toEqual([160]);

    // Stopped just after it died, no other opens.
    gone();
    await session.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(all).toHaveLength(2);
    expect(all[1]?.users()).toBe(0);
    expect(listening()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

// protects=a session started while the previous one is still stopping neither hears the first session's last audio/stopped signal nor starts before the first finishes; fails_when=trailing audio reaches the second session, or the first session's stopped signal resolves the second session's stop
test("a recording started while the previous one is still stopping waits until it finishes so last words stay with the first", async () => {
  vi.useFakeTimers();
  try {
    const sent: string[] = [];
    let users = 0;
    const loaded = Promise.resolve();
    const contents = {
      isDestroyed: () => false,
      send(channel: string) {
        sent.push(channel);
      },
    };
    const say = (channel: string, ...args: unknown[]) => {
      for (const listener of electron.listeners.get(channel) ?? []) {
        listener({ sender: contents }, ...args);
      }
    };
    const windows: CaptureWindows = {
      chooseScreen: () => undefined,
      use(): CaptureWindowUse {
        users++;
        let released = false;
        return {
          contents: contents as unknown as WebContents,
          loaded,
          onGone: () => undefined,
          release() {
            if (released) return;
            released = true;
            users--;
          },
        };
      },
    };

    const capture = createElectronAudioCapture(windows, recordingLog().log);
    const first = heard();
    const second = heard();

    const session1 = capture.start({ systemAudio: true }, first.sink);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([CAPTURE_CHANNELS.start]);

    // First session starts stopping, awaiting its window's final flush + `stopped`.
    const stop1 = session1.stop();
    expect(sent).toEqual([CAPTURE_CHANNELS.start, CAPTURE_CHANNELS.stop]);

    // Second session starts before the first finishes stopping.
    const session2 = capture.start({ systemAudio: true }, second.sink);
    await vi.advanceTimersByTimeAsync(0);
    // Must not send `start` yet while the first session is still stopping.
    expect(sent).toEqual([CAPTURE_CHANNELS.start, CAPTURE_CHANNELS.stop]);

    // First session's trailing audio and `stopped` arrive: only session 1 receives them.
    say(CAPTURE_CHANNELS.audio, "microphone", new Int16Array(320), Date.now());
    say(CAPTURE_CHANNELS.stopped);
    await stop1;
    await vi.advanceTimersByTimeAsync(0);

    expect(first.audio).toEqual([320]);
    expect(second.audio).toEqual([]);
    expect(sent).toEqual([CAPTURE_CHANNELS.start, CAPTURE_CHANNELS.stop, CAPTURE_CHANNELS.start]);

    // Now session 2 records and stops: it must wait for its OWN `stopped`, not return immediately.
    say(CAPTURE_CHANNELS.audio, "microphone", new Int16Array(160), Date.now());
    expect(second.audio).toEqual([160]);

    let stop2Settled = false;
    const stop2 = session2.stop().then(() => {
      stop2Settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(stop2Settled).toBe(false);
    // Trailing audio for session 2 still arrives before session 2's `stopped`.
    say(CAPTURE_CHANNELS.audio, "microphone", new Int16Array(240), Date.now());
    expect(second.audio).toEqual([160, 240]);
    say(CAPTURE_CHANNELS.stopped);
    await stop2;
    expect(stop2Settled).toBe(true);
    expect(users).toBe(0);
    expect(listening()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("a session stopped while waiting on the previous stop never starts or leaks the window", async () => {
  vi.useFakeTimers();
  try {
    const sent: string[] = [];
    let users = 0;
    const loaded = Promise.resolve();
    const contents = {
      isDestroyed: () => false,
      send(channel: string) {
        sent.push(channel);
      },
    };
    const say = (channel: string, ...args: unknown[]) => {
      for (const listener of electron.listeners.get(channel) ?? []) {
        listener({ sender: contents }, ...args);
      }
    };
    const windows: CaptureWindows = {
      chooseScreen: () => undefined,
      use(): CaptureWindowUse {
        users++;
        let released = false;
        return {
          contents: contents as unknown as WebContents,
          loaded,
          onGone: () => undefined,
          release() {
            if (released) return;
            released = true;
            users--;
          },
        };
      },
    };

    const capture = createElectronAudioCapture(windows, recordingLog().log);
    const session1 = capture.start({ systemAudio: false }, heard().sink);
    await vi.advanceTimersByTimeAsync(0);
    const stop1 = session1.stop();

    const session2 = capture.start({ systemAudio: false }, heard().sink);
    session2.setMicrophone(false);
    await session2.stop();

    // Even if session 1's window never replies, the 3s stop limit releases it cleanly.
    await vi.advanceTimersByTimeAsync(3000);
    await stop1;
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([CAPTURE_CHANNELS.start, CAPTURE_CHANNELS.stop]);
    expect(users).toBe(0);
    expect(listening()).toBe(0);
    void say;
  } finally {
    vi.useRealTimers();
  }
});

// protects=a window failure after waiting for the previous stop tells the sink and log and lets stop() settle without leaks; fails_when=the error becomes an unhandled rejection or leaves the Meeting thinking it is recording
test("a window failure after waiting on the previous stop notifies the sink and settles stop cleanly", async () => {
  vi.useFakeTimers();
  try {
    const sent: string[] = [];
    let users = 0;
    let calls = 0;
    const loaded = Promise.resolve();
    const contents = {
      isDestroyed: () => false,
      send(channel: string) {
        sent.push(channel);
      },
    };
    const say = (channel: string, ...args: unknown[]) => {
      for (const listener of electron.listeners.get(channel) ?? []) {
        listener({ sender: contents }, ...args);
      }
    };
    const windows: CaptureWindows = {
      chooseScreen: () => undefined,
      use(): CaptureWindowUse {
        calls++;
        if (calls === 2) throw new Error("Capture window failed to open.");
        users++;
        let released = false;
        return {
          contents: contents as unknown as WebContents,
          loaded,
          onGone: () => undefined,
          release() {
            if (released) return;
            released = true;
            users--;
          },
        };
      },
    };

    const logger = recordingLog();
    const capture = createElectronAudioCapture(windows, logger.log);
    const first = heard();
    const second = heard();

    const session1 = capture.start({ systemAudio: true }, first.sink);
    await vi.advanceTimersByTimeAsync(0);
    const stop1 = session1.stop();

    const session2 = capture.start({ systemAudio: true }, second.sink);
    say(CAPTURE_CHANNELS.stopped);
    await stop1;
    await vi.advanceTimersByTimeAsync(0);

    expect(second.states).toEqual(["microphone ended", "system ended"]);
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: "error",
        event: "meeting.captureFailed",
        fields: { message: "Capture window failed to open." },
      }),
    );

    await session2.stop();
    expect(users).toBe(0);
    expect(listening()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
