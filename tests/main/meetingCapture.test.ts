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
