import { join } from "node:path";
import { app, type WebPreferences } from "electron";
import { CANVAS_PARTITION, CANVAS_SCHEME } from "../shared/canvases";

/** A page using more than this is stopped: far past what a report or a dashboard needs. */
export const CANVAS_MEMORY_LIMIT_MB = 1024;

/** Content Security Policy shared by every shown Canvas and unseen Canvas probe. */
export const canvasPolicy = (host: string): string => {
  const own = `${CANVAS_SCHEME}://${host}`;
  return [
    // Scripts, forms (stopped from leaving by form-action 'none'), and new windows so their
    // addresses reach the handler that refuses them.
    "sandbox allow-scripts allow-forms allow-popups",
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' ${own}`,
    `style-src 'unsafe-inline' ${own}`,
    `img-src ${own} data: blob:`,
    `font-src ${own} data:`,
    `media-src ${own} data: blob:`,
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
};

const FEATURES_OFF = [
  "camera",
  "microphone",
  "geolocation",
  "display-capture",
  "clipboard-read",
  "clipboard-write",
  "fullscreen",
  "payment",
  "usb",
  "serial",
  "hid",
  "bluetooth",
  "midi",
  "publickey-credentials-get",
  "screen-wake-lock",
  "web-share",
  "xr-spatial-tracking",
  "idle-detection",
  "local-fonts",
  "window-management",
]
  .map((feature) => `${feature}=()`)
  .join(", ");

export const canvasResponseHeaders = (host: string, type: string) => ({
  "Content-Type": type,
  "Content-Security-Policy": canvasPolicy(host),
  "Permissions-Policy": FEATURES_OFF,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
});

/** WebPreferences shared by every shown Canvas `<webview>` and unseen Canvas probe. */
export const canvasWebPreferences = (): WebPreferences => ({
  preload: join(__dirname, "../preload/canvas.js"),
  partition: CANVAS_PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webviewTag: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  plugins: false,
  javascript: true,
  disableDialogs: true,
  navigateOnDragDrop: false,
  spellcheck: false,
  // Opaque white base for the guest WebContents so unstyled Canvases render on white paper in
  // both themes while Chromium still paints its dark canvas for dark color-scheme documents.
  transparent: false,
  devTools: !app.isPackaged,
  autoplayPolicy: "document-user-activation-required",
  // A DNS prefetch hint would look a name up through the User's resolver, past every proxy.
  additionalArguments: ["--blink-settings=dnsPrefetchingEnabled=false"],
});
