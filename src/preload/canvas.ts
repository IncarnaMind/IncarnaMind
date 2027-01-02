/**
 * The preload of a Canvas an outside agent wrote (#3406), in a world of its own beside the page's:
 * when the User presses a Citation's marker (one IncarnaMind wrote in when it served the page), it
 * sends the marker's token on `CANVAS_CHANNEL`. Only the User's own click or key counts: a page's
 * script can make no event that does, and it gets nothing from here. The main process checks the
 * message again, and the app opens a token only from that Canvas's own Citations.
 *
 * For the Canvas's check (#4170) the main process alone asks, on `CANVAS_IN_CHANNEL`: for the text
 * the page shows now, its scripts run, or to bring a sentence into view and light it a moment. The
 * page keeps no mark: the light is an animation that ends, nothing written into the page.
 */
import { ipcRenderer } from "electron";
import {
  CANVAS_CHANNEL,
  CANVAS_IN_CHANNEL,
  CANVAS_STORAGE_EVENT,
  CANVAS_STORAGE_FLUSH_EVENT,
  CANVAS_STORAGE_TAG,
  CANVAS_TEXT_LIMITS,
  type CanvasLine,
  type CanvasStorageDelta,
  mergeCanvasStorageDelta,
  readCanvasAsk,
  readCanvasMessage,
} from "../shared/canvases";

const MARKER = "incarnamind-cite[data-token]";
/** A chart: drawn on a canvas, or a picture drawn in SVG at least this big. */
const CHART_SIZE = { width: 120, height: 80 };
/** Changes to a Canvas's `localStorage` gather over this window so rapid writes stay well below the channel limit. */
const STORAGE_GATHER_MS = 300;
/** Keep headroom under main's 30/s limit so gathered storage updates never get dropped. */
const PRELOAD_MESSAGES_A_SECOND = 25;

let sentAt: number[] = [];

function sendOut(message: unknown): void {
  const now = Date.now();
  sentAt = sentAt.filter((at) => now - at < 1000);
  sentAt.push(now);
  ipcRenderer.send(CANVAS_CHANNEL, message);
}

function pressed(event: Event): void {
  if (!event.isTrusted || !(event.target instanceof Element)) return;
  const marker = event.target.closest(MARKER);
  if (!marker) return;
  event.preventDefault();
  event.stopPropagation();
  sendOut({ kind: "cite", token: marker.getAttribute("data-token") });
}

const squeezed = (text: string) => text.replace(/\s+/g, " ").trim();

/** The page's text as it shows it, a line to each line it draws, within the check's limits. */
function pageText(): { lines: CanvasLine[]; charts: number } {
  const body = document.body;
  if (!body) return { lines: [], charts: 0 };
  const headings = new Set(
    [...body.querySelectorAll("h1, h2, h3, h4, h5, h6, [role=heading]")].map((each) =>
      squeezed(each instanceof HTMLElement ? each.innerText : (each.textContent ?? "")),
    ),
  );
  const lines: CanvasLine[] = [];
  let characters = 0;
  for (const line of body.innerText.split("\n")) {
    const text = squeezed(line).slice(0, CANVAS_TEXT_LIMITS.lineCharacters);
    if (text === "") continue;
    if (lines.length === CANVAS_TEXT_LIMITS.lines) break;
    characters += text.length;
    if (characters > CANVAS_TEXT_LIMITS.characters) break;
    lines.push({ text, heading: headings.has(text) });
  }
  const charts = [...body.querySelectorAll("canvas, svg")].filter((each) => {
    if (each.parentElement?.closest("svg")) return false;
    const box = each.getBoundingClientRect();
    return box.width >= CHART_SIZE.width && box.height >= CHART_SIZE.height;
  }).length;
  return { lines, charts };
}

/** The innermost element whose text holds the sentence; null when none does. */
function holding(sentence: string): HTMLElement | null {
  const wanted = squeezed(sentence);
  const holds = (element: Element) =>
    element instanceof HTMLElement && squeezed(element.innerText).includes(wanted);
  if (wanted === "" || !document.body || !holds(document.body)) return null;
  let found: HTMLElement = document.body;
  for (;;) {
    const inner = [...found.children].find(holds);
    if (!(inner instanceof HTMLElement)) return found;
    found = inner;
  }
}

function show(sentence: string): void {
  // A sentence the page splits across its elements is found by its start.
  const found = holding(sentence) ?? holding(sentence.slice(0, 40));
  if (!found) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  found.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
  found.animate(
    [
      { backgroundColor: "rgba(250, 204, 21, 0.45)", offset: 0 },
      { backgroundColor: "rgba(250, 204, 21, 0.45)", offset: 0.6 },
      { backgroundColor: "rgba(250, 204, 21, 0)", offset: 1 },
    ],
    { duration: 1600, easing: "ease-out" },
  );
}

window.addEventListener("click", pressed, true);
window.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Enter" || event.key === " ") pressed(event);
  },
  true,
);

let pendingStorage: CanvasStorageDelta | null = null;
let storageTimer: ReturnType<typeof setTimeout> | null = null;
let lastStorageSentAt = 0;
let pageHiding = false;

function flushStorage(force = false): void {
  if (storageTimer !== null) {
    clearTimeout(storageTimer);
    storageTimer = null;
  }
  const delta = pendingStorage;
  if (!delta) return;
  const now = Date.now();
  sentAt = sentAt.filter((at) => now - at < 1000);
  if (!force && sentAt.length >= PRELOAD_MESSAGES_A_SECOND) {
    // Keep gathering until the 1-second window has room so no storage value is ever dropped.
    const waitMs = Math.max(20, 1000 - (now - (sentAt[0] ?? now)) + 10);
    storageTimer = setTimeout(() => flushStorage(false), waitMs);
    return;
  }
  pendingStorage = null;
  lastStorageSentAt = now;
  sendOut({
    kind: "storage",
    clear: delta.clear,
    changes: delta.changes,
  });
}

function scheduleStorageFlush(): void {
  if (!pendingStorage) return;
  const elapsed = Date.now() - lastStorageSentAt;
  if (elapsed >= STORAGE_GATHER_MS) {
    flushStorage(false);
    return;
  }
  if (storageTimer === null) {
    storageTimer = setTimeout(() => flushStorage(false), STORAGE_GATHER_MS - elapsed);
  }
}

window.addEventListener(
  CANVAS_STORAGE_EVENT,
  (event) => {
    const target = event.target;
    if (!(target instanceof Element) || target.tagName.toLowerCase() !== CANVAS_STORAGE_TAG) return;
    const raw = target.textContent;
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    const read = readCanvasMessage(parsed);
    if ("dropped" in read || read.message.kind !== "storage") return;
    pendingStorage = mergeCanvasStorageDelta(pendingStorage, {
      clear: read.message.clear,
      changes: read.message.changes,
    });
    if (pageHiding) flushStorage(true);
    else scheduleStorageFlush();
  },
  true,
);

const flushTrusted = (event: Event) => {
  if (event.isTrusted) flushStorage(true);
};
window.addEventListener(
  "pagehide",
  (event) => {
    if (!event.isTrusted) return;
    pageHiding = true;
    flushStorage(true);
  },
  true,
);
window.addEventListener(
  "pageshow",
  (event) => {
    if (event.isTrusted) pageHiding = false;
  },
  true,
);
window.addEventListener("beforeunload", flushTrusted, true);
window.addEventListener("blur", flushTrusted, true);
document.addEventListener(
  "visibilitychange",
  (event) => {
    if (event.isTrusted && document.visibilityState === "hidden") flushStorage(true);
  },
  true,
);

ipcRenderer.on(CANVAS_IN_CHANNEL, (_event, value: unknown) => {
  const ask = readCanvasAsk(value);
  if (ask?.kind === "read") sendOut({ kind: "text", ...pageText() });
  else if (ask?.kind === "show") show(ask.text);
  else if (ask?.kind === "flush") {
    window.dispatchEvent(new Event(CANVAS_STORAGE_FLUSH_EVENT));
    flushStorage(true);
  }
});
