/**
 * Where a Canvas an outside agent wrote is drawn (#3406): a `<webview>` in its tab, so the app's
 * menus and cards draw over it, as a guest of its own: its own renderer process and its own session,
 * held in memory, that serves nothing but its own scheme. Every response carries a content policy
 * that sandboxes the page, with scripts but no network; the session cancels every other request,
 * sends every connection it would make (WebRTC's TURN over TCP and preconnect hints among them) to a
 * proxy on this computer that closes it unread, and turns WebRTC's UDP off; DNS prefetch is off in
 * its renderer. Permissions, downloads, navigation, redirects, new windows and webviews of its own
 * are refused; a website it tries to open is only offered to the User. A Canvas past its memory is
 * stopped. Its one way out is `CANVAS_CHANNEL`, from its preload, each message checked by its
 * sender, its frame's address and its shape before the window hears it. The one way in is to its
 * preload, for its check: the window asks it for its text, or to show a sentence (./canvasAsks).
 */
import { createServer, type Server } from "node:net";
import {
  app,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  session,
  type WebContents,
  type WebPreferences,
} from "electron";
import type { Core, Logger } from "../core";
import { FILES_CHANNELS } from "../shared/bridge";
import {
  CANVAS_CHANNEL,
  CANVAS_IN_CHANNEL,
  CANVAS_PARTITION,
  CANVAS_SCHEME,
  type CanvasDrop,
  type CanvasFrameNews,
  canvasFrameUrl,
  canvasHostOf,
  canvasStorageDeltaChars,
  offeredLink,
  readCanvasMessage,
} from "../shared/canvases";
import { KEYS_FROM_CANVASES } from "../shared/commands";
import { keysForm } from "../shared/keyForms";
import {
  CANVAS_MEMORY_LIMIT_MB,
  canvasResponseHeaders,
  canvasWebPreferences,
} from "./canvasPolicy";
import { createCanvasRequests } from "./canvasRequests";

export { CANVAS_SCHEME_PRIVILEGES } from "./schemes";

const MEMORY_CHECK_MS = 1000;
/** Cap on flushing open Canvases' gathered `localStorage` before quit, so a hung page never blocks exit. */
const QUIT_FLUSH_MS = 250;
/** Messages a Canvas may send in a second; past it, they are dropped. */
const MESSAGES_A_SECOND = 30;
/** A drop's reason is logged once in this long for each Canvas, with how many there were. */
const DROPS_LOGGED_EVERY_MS = 10_000;

const MAC = process.platform === "darwin";

/** The window's own keys a Canvas passes on, in `keysForm`'s form. */
const WINDOW_KEYS = new Set(
  Object.values(KEYS_FROM_CANVASES).map((keys) =>
    keysForm(typeof keys === "string" ? keys : MAC ? keys.mac : keys.other, MAC),
  ),
);

const formOf = (input: Electron.Input) =>
  [
    input.meta && "meta",
    input.control && "ctrl",
    input.alt && "alt",
    input.shift && "shift",
    input.code,
  ]
    .filter(Boolean)
    .join("+");

/** What a Canvas's guest is, while it is drawn. */
interface Guest {
  contents: WebContents;
  /** It was stopped for its memory: its end says so. */
  stoppedForMemory: boolean;
  sent: number[];
  drops: Map<CanvasDrop, { count: number; loggedAt: number }>;
  storageWrites: number;
  storageChars: number;
}

export interface CanvasOptions {
  log: Logger;
  /** Whether a call comes from the app's own page. */
  trusted(event: IpcMainInvokeEvent): boolean;
  /** Test builds lower it, so a test sees a Canvas stopped without using a gigabyte. */
  memoryLimitMb?: number;
  /** A Canvas's own page begins to draw it (./stoppingItems). */
  drawing(contents: WebContents, canvasId: string | null): void;
}

/** A proxy on this computer that closes each connection it takes, reading nothing from it. */
async function startRefusingProxy(): Promise<Server> {
  const server = createServer((socket) => socket.destroy());
  server.on("error", () => undefined);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  server.unref();
  return server;
}

/**
 * Serves Canvases to the app's windows: their session and scheme, the guard on every guest, and the
 * one channel out of them. Called once the core has started, before a window can show one.
 */
export async function serveCanvases(core: Core, options: CanvasOptions): Promise<void> {
  const { log } = options;
  const limitKb = (options.memoryLimitMb ?? CANVAS_MEMORY_LIMIT_MB) * 1024;
  const guests = new Map<number, Guest>();
  const canvasSession = session.fromPartition(CANVAS_PARTITION, { cache: false });

  const notFound = (host: string) =>
    new Response("Not found", { status: 404, headers: canvasResponseHeaders(host, "text/plain") });
  canvasSession.protocol.handle(CANVAS_SCHEME, async (request) => {
    const host = canvasHostOf(request.url) ?? "invalid";
    if (request.method !== "GET" || host === "invalid") return notFound(host);
    const served = await core.serveCanvas(host, new URL(request.url).pathname).catch((error) => {
      log.error("canvas.serveFailed", { message: error instanceof Error ? error.name : "unknown" });
      return null;
    });
    return served
      ? new Response(Buffer.from(served.bytes), {
          headers: canvasResponseHeaders(host, served.type),
        })
      : notFound(host);
  });
  // A page asks only for its own showing's address, never another Canvas's.
  const requests = createCanvasRequests((host) => core.canvasShowing(host) !== null, log);
  canvasSession.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !requests.allows(details) }),
  );
  canvasSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  canvasSession.setPermissionCheckHandler(() => false);
  canvasSession.setDevicePermissionHandler(() => false);
  canvasSession.setDisplayMediaRequestHandler((_request, callback) => callback(null));
  canvasSession.on("will-download", (event) => event.preventDefault());
  canvasSession.setSpellCheckerEnabled(false);
  const proxy = await startRefusingProxy();
  const address = proxy.address();
  const port = typeof address === "object" && address ? address.port : 0;
  // Loopback too goes through it: Chromium would reach this computer directly otherwise.
  await canvasSession.setProxy({
    proxyRules: `socks5://127.0.0.1:${port}`,
    proxyBypassRules: "<-loopback>",
  });
  app.once("will-quit", () => proxy.close());

  let flushingQuit = false;
  let flushedForQuit = false;
  const flushBeforeQuit = async () => {
    const live = [...guests.values()].filter((each) => !each.contents.isDestroyed());
    await Promise.allSettled(
      live.map((guest) => {
        guest.contents.send(CANVAS_IN_CHANNEL, { kind: "flush" });
        return Promise.race([
          guest.contents.executeJavaScript("0").catch(() => undefined),
          new Promise<void>((done) => setTimeout(done, QUIT_FLUSH_MS)),
        ]);
      }),
    );
  };
  app.on("before-quit", (event) => {
    if (event.defaultPrevented || flushedForQuit || guests.size === 0) return;
    event.preventDefault();
    if (flushingQuit) return;
    flushingQuit = true;
    void flushBeforeQuit().finally(() => {
      flushingQuit = false;
      flushedForQuit = true;
      setTimeout(() => {
        flushedForQuit = false;
      }, 2_000).unref?.();
      setTimeout(() => app.quit(), 0);
    });
  });

  const tell = (contents: WebContents, news: CanvasFrameNews) => {
    const window = contents.hostWebContents;
    if (window && !window.isDestroyed()) window.send(FILES_CHANNELS.canvasFrame, news);
  };
  const hostOf = (contents: WebContents) =>
    contents.isDestroyed() ? null : canvasHostOf(contents.getURL());

  /** A website the Canvas tried to open: the User is offered it, and the Canvas stays. */
  const offer = (contents: WebContents, url: string) => {
    const host = hostOf(contents);
    const link = offeredLink(url);
    if (host && link) tell(contents, { host, kind: "link", url: link });
  };

  const guard = (contents: WebContents) => {
    const guest: Guest = {
      contents,
      stoppedForMemory: false,
      sent: [],
      drops: new Map(),
      storageWrites: 0,
      storageChars: 0,
    };
    guests.set(contents.id, guest);
    contents.once("did-start-navigation", ({ url }) =>
      options.drawing(contents, core.canvasShowing(canvasHostOf(url) ?? "")),
    );
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(({ url }) => {
      offer(contents, url);
      return { action: "deny" };
    });
    contents.on("will-frame-navigate", (event) => {
      // A link to a place on the page stays on it.
      if (event.isSameDocument) return;
      event.preventDefault();
      if (event.isMainFrame) offer(contents, event.url);
    });
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-redirect", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    // The window's own shortcuts still work here; every other key is the page's. Esc is both: it
    // closes what the page has open, and what the window has.
    contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isAutoRepeat) return;
      const esc =
        input.key === "Escape" && !input.meta && !input.control && !input.alt && !input.shift;
      if (!esc && !WINDOW_KEYS.has(formOf(input))) return;
      const host = hostOf(contents);
      if (!host) return;
      if (!esc) event.preventDefault();
      tell(contents, {
        host,
        kind: "key",
        key: input.key,
        code: input.code,
        meta: input.meta,
        ctrl: input.control,
        alt: input.alt,
        shift: input.shift,
      });
    });
    contents.on("render-process-gone", (_event, details) => {
      const host = hostOf(contents);
      if (details.reason === "clean-exit" || !host) return;
      log.warn("canvas.stopped", { reason: guest.stoppedForMemory ? "memory" : details.reason });
      tell(contents, {
        host,
        kind: "stopped",
        reason: guest.stoppedForMemory ? "memory" : "crashed",
      });
    });
    contents.once("destroyed", () => {
      if (guest.storageWrites > 0) {
        log.info("canvas.storageSaved", {
          writes: guest.storageWrites,
          chars: guest.storageChars,
        });
      }
      guests.delete(contents.id);
      requests.forget(contents.id);
    });
    watchMemory();
  };

  let watching: ReturnType<typeof setInterval> | undefined;
  const watchMemory = () => {
    if (watching) return;
    watching = setInterval(() => {
      if (guests.size === 0) {
        clearInterval(watching);
        watching = undefined;
        return;
      }
      const metrics = app.getAppMetrics();
      for (const guest of guests.values()) {
        if (guest.contents.isDestroyed() || guest.stoppedForMemory) continue;
        const pid = guest.contents.getOSProcessId();
        const memory = metrics.find((each) => each.pid === pid)?.memory.workingSetSize ?? 0;
        if (memory > limitKb) {
          guest.stoppedForMemory = true;
          guest.contents.forcefullyCrashRenderer();
        }
      }
    }, MEMORY_CHECK_MS);
    watching.unref();
  };

  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() === "webview") guard(contents);
    else if (contents.session === canvasSession) {
      contents.once("destroyed", () => requests.forget(contents.id));
    }
  });

  const unknownDrops: Guest["drops"] = new Map();
  const dropped = (guest: Guest | null, reason: CanvasDrop) => {
    const now = Date.now();
    const drops = guest?.drops ?? unknownDrops;
    const seen = drops.get(reason) ?? { count: 0, loggedAt: 0 };
    seen.count += 1;
    if (now - seen.loggedAt >= DROPS_LOGGED_EVERY_MS) {
      log.warn("canvas.messageDropped", { reason, count: seen.count });
      seen.count = 0;
      seen.loggedAt = now;
    }
    drops.set(reason, seen);
  };

  ipcMain.on(CANVAS_CHANNEL, (event: IpcMainEvent, value: unknown) => {
    const guest = guests.get(event.sender.id) ?? null;
    // From the page at its own showing's address alone, never a frame inside it or a page it
    // went to: the guest's frame and address, not only its process, are what is trusted.
    const host =
      guest && event.senderFrame && event.senderFrame === event.sender.mainFrame
        ? canvasHostOf(event.senderFrame.url)
        : null;
    if (!guest || !host || host !== hostOf(event.sender) || core.canvasShowing(host) === null) {
      dropped(guest, "unknown-sender");
      return;
    }
    const now = Date.now();
    guest.sent = guest.sent.filter((at) => now - at < 1000);
    if (guest.sent.length >= MESSAGES_A_SECOND) {
      dropped(guest, "too-many");
      return;
    }
    guest.sent.push(now);
    const read = readCanvasMessage(value);
    if ("dropped" in read) {
      dropped(guest, read.dropped);
      return;
    }
    if (read.message.kind === "storage") {
      const delta = { clear: read.message.clear, changes: read.message.changes };
      const outcome = core.writeCanvasStorage(host, delta);
      if (outcome?.ok) {
        guest.storageWrites += 1;
        guest.storageChars = outcome.totalChars;
      } else if (outcome) {
        log.warn("canvas.storageQuota", { chars: canvasStorageDeltaChars(delta) });
      }
      return;
    }
    log.info(read.message.kind === "cite" ? "canvas.citationAsked" : "canvas.textRead");
    tell(event.sender, { host, ...read.message });
  });
}

/** Lets the app's window draw Canvases in `<webview>`, each with these preferences and no other. */
export function allowCanvases(
  window: BrowserWindow,
  core: () => Core | undefined,
  log: Logger,
): void {
  window.webContents.on("will-attach-webview", (event, preferences, params) => {
    const src = params.src ?? "";
    const host = canvasHostOf(src);
    const showing = host === null ? null : (core()?.canvasShowing(host) ?? null);
    if (!host || src !== canvasFrameUrl(host) || showing === null) {
      log.warn("canvas.viewRefused");
      event.preventDefault();
      return;
    }
    for (const key of Object.keys(preferences) as (keyof WebPreferences)[]) delete preferences[key];
    Object.assign(preferences, canvasWebPreferences());
  });
}
