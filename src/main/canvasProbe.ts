/**
 * Opens a newly published or updated Canvas version once, unseen, under the exact guards a shown
 * Canvas has (same session, content policy, preload and memory limit) for at most 1.5 seconds, so
 * the AI hears up to three uncaught script errors met while opening.
 */
import { app, BaseWindow, WebContentsView } from "electron";
import type { Logger } from "../core";
import type { CanvasLoadProbe } from "../core/adapters";
import {
  boundCanvasProbeErrors,
  CANVAS_PROBE_ERROR_CHARS,
  CANVAS_PROBE_MAX_ERRORS,
} from "../core/agents/canvasProbeResult";
import { CANVAS_MEMORY_LIMIT_MB, canvasWebPreferences } from "./canvasPolicy";

const PROBE_TIMEOUT_MS = 1_500;
const SETTLE_AFTER_LOAD_MS = 150;
const MEMORY_CHECK_MS = 200;
const UNCAUGHT = /^Uncaught\b/;

export interface CanvasProbeOptions {
  log: Logger;
  memoryLimitMb?: number;
  /** Resolves once `serveCanvases` has configured the Canvas session and protocol. */
  sessionReady: Promise<void>;
}

export function createCanvasLoadProbe(options: CanvasProbeOptions): CanvasLoadProbe {
  const { log, sessionReady } = options;
  const limitKb = (options.memoryLimitMb ?? CANVAS_MEMORY_LIMIT_MB) * 1024;

  return {
    async probe(url: string): Promise<string[]> {
      const deadline = Date.now() + PROBE_TIMEOUT_MS;
      let readyTimer: ReturnType<typeof setTimeout> | undefined;
      const ready = await Promise.race([
        sessionReady.then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          readyTimer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(readyTimer);
      const remainingMs = deadline - Date.now();
      if (!ready || remainingMs <= 0) return [];
      const errors: string[] = [];
      const window = new BaseWindow({ show: false, width: 900, height: 800 });
      const view = new WebContentsView({
        webPreferences: {
          ...canvasWebPreferences(),
          backgroundThrottling: false,
        },
      });
      window.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: 900, height: 800 });
      const contents = view.webContents;
      contents.setAudioMuted(true);
      contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("will-frame-navigate", (event) => {
        if (!event.isSameDocument) event.preventDefault();
      });
      contents.on("will-navigate", (event) => event.preventDefault());
      contents.on("will-redirect", (event) => event.preventDefault());
      contents.on("will-attach-webview", (event) => event.preventDefault());
      contents.on("console-message", (event) => {
        if (event.level !== "error" || errors.length >= CANVAS_PROBE_MAX_ERRORS) return;
        if (!UNCAUGHT.test(event.message)) return;
        const cleaned = event.message
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, CANVAS_PROBE_ERROR_CHARS);
        if (cleaned !== "" && !errors.includes(cleaned)) errors.push(cleaned);
      });

      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      let memTimer: ReturnType<typeof setInterval> | undefined;
      try {
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          hardTimer = setTimeout(done, remainingMs);
          memTimer = setInterval(() => {
            if (contents.isDestroyed()) return;
            const pid = contents.getOSProcessId();
            const kb =
              app.getAppMetrics().find((each) => each.pid === pid)?.memory.workingSetSize ?? 0;
            if (kb > limitKb) {
              contents.forcefullyCrashRenderer();
              done();
            }
          }, MEMORY_CHECK_MS);
          memTimer.unref?.();
          contents.once("did-finish-load", () => {
            settleTimer = setTimeout(done, SETTLE_AFTER_LOAD_MS);
          });
          contents.once("did-fail-load", () => done());
          contents.once("render-process-gone", () => done());
          contents.loadURL(url).catch(() => done());
        });
      } finally {
        clearTimeout(hardTimer);
        clearTimeout(settleTimer);
        clearInterval(memTimer);
        if (!contents.isDestroyed()) contents.close();
        if (!window.isDestroyed()) window.destroy();
      }
      const bounded = boundCanvasProbeErrors(errors);
      log.info("canvas.probed", { errors: bounded.length });
      return bounded;
    },
  };
}
