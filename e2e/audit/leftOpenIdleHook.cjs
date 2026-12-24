// Loaded into the app's main process by leftOpenIdle.spec.ts (-r), with no
// Playwright attached: its focus emulation would keep a hidden window awake.
const { appendFileSync, readFileSync } = require("node:fs");

const out = process.env.LEFT_OPEN_IDLE_OUT;
if (out) {
  appendFileSync(out, `${JSON.stringify({ title: "loaded" })}\n`);
  const fires = new Map();
  let counting = false;
  const at = (stack) =>
    (stack ?? "")
      .split("\n")
      .slice(2, 6)
      .map((line) =>
        line
          .trim()
          .replace(/^at /, "")
          .replace(/\(?[^\s(]*[/\\]out[/\\]/, "(out/"),
      )
      .filter((line) => !line.includes("node:internal"))
      .slice(0, 2)
      .join(" < ");
  for (const name of ["setInterval", "setTimeout"]) {
    const original = globalThis[name];
    const wrapped = (callback, ms, ...rest) => {
      const from = `${name} ${ms ?? 0} ${at(new Error().stack)}`;
      return original(
        function fired(...given) {
          if (counting) fires.set(from, (fires.get(from) ?? 0) + 1);
          return callback.apply(this, given);
        },
        ms,
        ...rest,
      );
    };
    Object.assign(wrapped, original);
    for (const key of Object.getOwnPropertySymbols(original)) wrapped[key] = original[key];
    globalThis[name] = wrapped;
  }

  const { app, BrowserWindow } = require("electron");
  const wait = (ms) => new Promise((done) => process.nextTick(() => realTimeout(done, ms)));
  const realTimeout = require("node:timers").setTimeout;
  const tell = (value) => appendFileSync(out, `${JSON.stringify(value)}\n`);

  const patchPage = `(() => {
    const fires = {}; globalThis.leftOpenFires = fires;
    const from = () => (new Error().stack || "").split("\\n").slice(3, 6).map((l) => l.trim().replace(/^at /, "").replace(/\\(?file:.*\\/out\\//, "(out/")).join(" < ");
    const count = (key) => { fires[key] = (fires[key] || 0) + 1; };
    for (const name of ["setInterval", "setTimeout"]) {
      const original = globalThis[name];
      globalThis[name] = (callback, ms, ...rest) => { const key = name + " " + (ms || 0) + " " + from(); return original((...given) => { count(key); return typeof callback === "function" ? callback(...given) : undefined; }, ms, ...rest); };
    }
    const frame = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (callback) => { const key = "frame " + from(); return frame((time) => { count(key); callback(time); }); };
  })()`;

  const processes = () => {
    const read = {};
    for (const each of app.getAppMetrics()) {
      const entry = {
        cpuS: Math.round((each.cpu.cumulativeCPUUsage ?? 0) * 1000) / 1000,
        wakesPerS: each.cpu.idleWakeupsPerSecond,
        mb: Math.round(each.memory.workingSetSize / 1024),
      };
      if (process.platform === "linux") {
        try {
          entry.writtenKB = Math.round(
            Number(/^write_bytes: (\d+)/m.exec(readFileSync(`/proc/${each.pid}/io`, "utf8"))?.[1]) /
              1024,
          );
          let switches = 0;
          for (const task of require("node:fs").readdirSync(`/proc/${each.pid}/task`))
            switches += Number(
              /^voluntary_ctxt_switches:\s+(\d+)/m.exec(
                readFileSync(`/proc/${each.pid}/task/${task}/status`, "utf8"),
              )?.[1] ?? 0,
            );
          entry.switches = switches;
        } catch {
          entry.gone = true;
        }
      }
      read[`${each.name || each.serviceName || each.type} ${each.pid}`] = entry;
    }
    return read;
  };

  const stretch = async (title, window, ms) => {
    fires.clear();
    await window.webContents.executeJavaScript(
      "for (const key of Object.keys(globalThis.leftOpenFires || {})) delete globalThis.leftOpenFires[key]; document.visibilityState",
    );
    const usage = process.resourceUsage();
    const before = processes();
    counting = true;
    await wait(ms);
    counting = false;
    const after = processes();
    const now = process.resourceUsage();
    const page = await window.webContents.executeJavaScript(
      "({ fires: globalThis.leftOpenFires || {}, state: document.visibilityState, animations: document.getAnimations().filter((each) => each.playState === 'running').length })",
    );
    const top = (entries) =>
      entries
        .sort((a, b) => b[1] - a[1])
        .slice(0, 25)
        .map(([key, count]) => `${count} x ${key}`);
    tell({
      title,
      minutes: ms / 60_000,
      visibility: page.state,
      focused: window.isFocused(),
      animations: page.animations,
      mainWrites: now.fsWrite - usage.fsWrite,
      processes: Object.fromEntries(
        Object.entries(after).map(([name, each]) => {
          const was = before[name] ?? { cpuS: 0, writtenKB: 0, switches: 0 };
          return [
            name,
            {
              ...each,
              cpuS: Math.round((each.cpuS - was.cpuS) * 1000) / 1000,
              ...(each.writtenKB !== undefined && { writtenKB: each.writtenKB - was.writtenKB }),
              ...(each.switches !== undefined && { switches: each.switches - was.switches }),
            },
          ];
        }),
      ),
      mainTimers: top([...fires]),
      pageTimers: top(Object.entries(page.fires)),
    });
  };

  const profile = async (title, ms) => {
    const { Session } = require("node:inspector/promises");
    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    await wait(ms);
    const { profile: taken } = await session.post("Profiler.stop");
    session.disconnect();
    const own = new Map();
    const names = new Map(taken.nodes.map((node) => [node.id, node.callFrame]));
    taken.samples.forEach((id, index) => {
      const frame = names.get(id);
      const key = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").at(-1)}:${frame.lineNumber}`;
      own.set(key, (own.get(key) ?? 0) + (taken.timeDeltas[index] ?? 0));
    });
    tell({
      title,
      profile: [...own]
        .filter(([key]) => !/^\((idle|program)\)/.test(key))
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([key, us]) => `${Math.round(us / 100) / 10} ms ${key}`),
    });
  };

  app.whenReady().then(async () => {
    const settleMs = Number(process.env.LEFT_OPEN_SETTLE_MS);
    const idleMs = Number(process.env.LEFT_OPEN_IDLE_MS);
    let window;
    while (!window) {
      window = BrowserWindow.getAllWindows().find((each) =>
        /index\.html\?.*window=/.test(each.webContents.getURL()),
      );
      await wait(100);
    }
    try {
      window.webContents.debugger.attach("1.3");
      await window.webContents.debugger.sendCommand("Page.enable");
      await window.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
        source: patchPage,
      });
      await wait(8_000);
      window.webContents.reload();
      await wait(8_000);
      window.webContents.debugger.detach();
      window.show();
      window.focus();
      await wait(settleMs);
      await stretch("front", window, idleMs);
      await profile("front, one minute of the main process", 60_000);
      window.hide();
      await wait(20_000);
      await stretch("hidden", window, idleMs);
      await profile("hidden, one minute of the main process", 60_000);
      tell({ title: "done" });
    } catch (error) {
      tell({ title: "failed", error: String(error?.stack ?? error) });
    }
    app.quit();
  });
}
