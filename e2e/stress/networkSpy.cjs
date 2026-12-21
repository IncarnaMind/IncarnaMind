const { appendFileSync } = require("node:fs");
const diagnostics = require("node:diagnostics_channel");
const { createRequire } = require("node:module");
const { join } = require("node:path");
const { app, session } = require("electron");

const logPath = process.env.INCARNAMIND_TEST_NET_LOG;
const record = (entry) => {
  if (!logPath) return;
  appendFileSync(logPath, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
};

diagnostics.subscribe("undici:request:create", (message) => {
  const req = message?.request;
  if (!req || typeof req.origin !== "string") return;
  if (!/^https?:\/\//.test(req.origin)) return;
  record({ via: "undici", method: req.method || "GET", url: `${req.origin}${req.path || ""}` });
});

diagnostics.subscribe("http.client.request.start", (message) => {
  const req = message?.request;
  if (!req) return;
  const host = (typeof req.getHeader === "function" && req.getHeader("host")) || req.host || "";
  if (!host) return;
  const proto = req.protocol || "http:";
  record({ via: "http", method: req.method || "GET", url: `${proto}//${host}${req.path || ""}` });
});

const watched = new WeakSet();
const watchSession = (ses, hookBeforeRequest) => {
  if (!ses || watched.has(ses)) return;
  watched.add(ses);
  // Passive hooks on every Electron session (including partitions like "electron-updater")
  // without clobbering any session's blocking onBeforeRequest handler.
  ses.webRequest.onSendHeaders((details) => {
    if (/^https?:\/\//.test(details.url)) {
      record({ via: "session", method: details.method, url: details.url });
    }
  });
  ses.webRequest.onErrorOccurred((details) => {
    if (/^https?:\/\//.test(details.url) && details.error !== "net::ERR_BLOCKED_BY_CLIENT") {
      record({ via: "session-err", method: details.method, url: details.url });
    }
  });
  if (hookBeforeRequest) {
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (/^https?:\/\//.test(details.url)) {
        record({ via: "session-before", method: details.method, url: details.url });
      }
      callback({});
    });
  }
};

app.on("session-created", (ses) => watchSession(ses, false));
app.on("ready", () => {
  watchSession(session.defaultSession, true);
  watchSession(session.fromPartition("electron-updater", { cache: false }), true);
});

if (process.env.INCARNAMIND_TEST_UPDATE_URL && process.env.INCARNAMIND_TEST_APP_ROOT) {
  const appRoot = process.env.INCARNAMIND_TEST_APP_ROOT;
  Object.defineProperty(app, "isPackaged", { value: true });
  Object.defineProperty(process, "resourcesPath", { value: join(appRoot, "resources") });
  const fromApp = createRequire(join(appRoot, "package.json"));
  const { autoUpdater } = fromApp("electron-updater");
  autoUpdater.forceDevUpdateConfig = true;
  if (process.env.INCARNAMIND_TEST_UPDATE_CONFIG) {
    autoUpdater.updateConfigPath = process.env.INCARNAMIND_TEST_UPDATE_CONFIG;
  }
  autoUpdater.setFeedURL({ provider: "generic", url: process.env.INCARNAMIND_TEST_UPDATE_URL });
  autoUpdater.autoDownload = false;
}
