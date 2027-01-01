const { contextBridge } = require("electron");

/**
 * Runs before the capture window's page (./captureWindow.stress.ts): its microphones and the
 * computer's sound are made, and nothing of this computer is opened. Each gives a tone that steps
 * every half second and tells which half second it is, so what was kept can be told by its time.
 */
contextBridge.executeInMainWorld({
  func: () => {
    const RATE = 48_000;
    const BLOCK_MS = 10;
    const FRAMES = (RATE * BLOCK_MS) / 1000;
    const STEP_MS = 500;
    const STEPS = 100;
    const STEP_HZ = 20;
    const LOWEST = { microphone: 300, system: 2600 };

    let microphones = [{ deviceId: "a", groupId: "one", label: "Built-in microphone" }];
    let computerSound = true;
    const live = { microphone: new Set(), system: new Set() };
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function giving(source, device) {
      const track = new globalThis.MediaStreamTrackGenerator({ kind: "audio" });
      const writer = track.writable.getWriter();
      let ended = false;
      track.addEventListener("ended", () => {
        ended = true;
      });
      let at = Math.floor(Date.now() / BLOCK_MS) * BLOCK_MS;
      const pageClock = performance.now() - Date.now();
      let phase = 0;
      const timer = setInterval(() => {
        if (track.readyState === "ended") {
          clearInterval(timer);
          live[source].delete(entry);
          return;
        }
        for (; at + BLOCK_MS <= Date.now(); at += BLOCK_MS) {
          const hz = LOWEST[source] + (Math.floor(at / STEP_MS) % STEPS) * STEP_HZ;
          const data = new Float32Array(FRAMES);
          for (let i = 0; i < FRAMES; i++) {
            phase = (phase + hz / RATE) % 1;
            data[i] = 0.25 * Math.sin(2 * Math.PI * phase);
          }
          const block = new globalThis.AudioData({
            format: "f32",
            sampleRate: RATE,
            numberOfFrames: FRAMES,
            numberOfChannels: 1,
            timestamp: Math.round((at + pageClock) * 1000),
            data,
          });
          writer.write(block).catch(() => {});
        }
      }, BLOCK_MS);
      const settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), ...device });
      Object.defineProperty(track, "label", { value: device.label });
      Object.defineProperty(track, "muted", { value: false });
      const entry = {
        device,
        async end() {
          clearInterval(timer);
          live[source].delete(entry);
          await writer.close().catch(() => {});
          await wait(50);
          if (!ended) track.dispatchEvent(new Event("ended"));
        },
      };
      live[source].add(entry);
      return track;
    }

    const devices = navigator.mediaDevices;
    devices.getUserMedia = async () => {
      await wait(150);
      const [device] = microphones;
      if (!device) throw new DOMException("Requested device not found", "NotFoundError");
      return new MediaStream([
        giving("microphone", {
          ...device,
          deviceId: "default",
          label: `Default - ${device.label}`,
        }),
      ]);
    };
    devices.getDisplayMedia = async () => {
      await wait(200);
      if (!computerSound)
        throw new DOMException("Could not start audio source", "NotReadableError");
      return new MediaStream([
        giving("system", { deviceId: "loopback", groupId: "loopback", label: "System audio" }),
      ]);
    };
    devices.enumerateDevices = async () => {
      const [first] = microphones;
      const input = (device) => ({ kind: "audioinput", ...device });
      return first
        ? [
            input({ ...first, deviceId: "default", label: `Default - ${first.label}` }),
            ...microphones.map(input),
          ]
        : [];
    };
    const changed = () => devices.dispatchEvent(new Event("devicechange"));

    globalThis.madeDevices = {
      async unplugMicrophone() {
        microphones = [];
        const at = Date.now();
        for (const each of [...live.microphone]) void each.end();
        await wait(60);
        changed();
        return at;
      },
      plugMicrophone() {
        microphones = [{ deviceId: "a", groupId: "one", label: "Built-in microphone" }];
        changed();
        return Date.now();
      },
      /** Headphones with a microphone come: the system makes them the default. */
      plugHeadphones() {
        microphones = [{ deviceId: "b", groupId: "two", label: "Headphones" }, ...microphones];
        changed();
        return Date.now();
      },
      /** They go, and what was recorded from them ends with them. */
      unplugHeadphones() {
        microphones = microphones.filter((each) => each.deviceId !== "b");
        for (const each of [...live.microphone]) {
          if (each.device.groupId === "two") void each.end();
        }
        changed();
        return Date.now();
      },
      endComputerSound() {
        computerSound = false;
        for (const each of [...live.system]) void each.end();
        return Date.now();
      },
      returnComputerSound() {
        computerSound = true;
        changed();
        return Date.now();
      },
      /** The page can't do anything for `ms`. */
      hold(ms) {
        const until = performance.now() + ms;
        while (performance.now() < until);
        return Date.now();
      },
    };
  },
});
