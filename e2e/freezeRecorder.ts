import type { ElectronApplication, Page } from "@playwright/test";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Frame {
  functionName: string;
  url: string;
  location: { lineNumber: number; columnNumber: number };
}

/**
 * For the window that stopped answering once as the microphone was paused and resumed (#1741): the
 * returned check fails with what the window was running when it doesn't answer for six seconds.
 */
export async function recordFreezes(app: ElectronApplication, window: Page) {
  await app.evaluate(async ({ BrowserWindow }) => {
    const stacks: string[] = [];
    Object.assign(globalThis, { frozenStacks: stacks });
    for (const { webContents } of BrowserWindow.getAllWindows()) {
      webContents.debugger.attach("1.3");
      webContents.debugger.on("message", (_event, method, params) => {
        if (method !== "Debugger.paused") return;
        const frames = (params.callFrames as Frame[]).slice(0, 40);
        stacks.push(
          frames
            .map(
              ({ functionName, url, location }) =>
                `${functionName || "(anonymous)"} ${url.split("/").pop()}:${location.lineNumber + 1}:${location.columnNumber}`,
            )
            .join("\n"),
        );
      });
      await webContents.debugger.sendCommand("Debugger.enable");
    }
  });
  const tell = (command: "Debugger.pause" | "Debugger.resume") =>
    app.evaluate(({ BrowserWindow }, sent) => {
      for (const { webContents } of BrowserWindow.getAllWindows())
        void webContents.debugger.sendCommand(sent).catch(() => undefined);
    }, command);

  return async () => {
    const answered = await Promise.race([
      window.evaluate(() => true),
      pause(6_000).then(() => false),
    ]);
    if (answered) return;
    for (let look = 0; look < 6; look++) {
      await tell("Debugger.pause");
      await pause(700);
      await tell("Debugger.resume");
    }
    const { stacks, busy } = await app.evaluate(({ app: electron }) => ({
      stacks: (globalThis as unknown as { frozenStacks: string[] }).frozenStacks,
      busy: electron
        .getAppMetrics()
        .map((each) => `${each.type} ${each.cpu.percentCPUUsage.toFixed(0)}%`),
    }));
    throw new Error(
      `The window stopped answering (#1741).\nProcessors: ${busy.join(", ")}\n${stacks.join("\n\n") || "It ran no script."}`,
    );
  };
}
