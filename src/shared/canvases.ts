/**
 * A Canvas (#3406): a page an outside agent wrote, drawn in a `<webview>` of its own session and
 * scheme. What the main process, the Canvas's preload and the window share: its address, the
 * channel out of it and the messages it carries, the channel in and what it asks, and the limits
 * of what it holds.
 */

/** The scheme a Canvas is served from: its own, privileged only as standard (src/main/canvases.ts). */
export const CANVAS_SCHEME = "incarnamind-canvas";

/** The in-memory session every Canvas is drawn in, apart from the app's own. */
export const CANVAS_PARTITION = "canvas";

/** The one channel from a Canvas's preload to the main process. */
export const CANVAS_CHANNEL = "canvas:message";

/**
 * The one channel into a Canvas's preload, from the main process alone, for its check (#4170): the
 * page's script never hears it, and nothing is drawn on the page.
 */
export const CANVAS_IN_CHANNEL = "canvas:in";

/** A showing of a Canvas is known by a random host, minted for it, that no page can guess. */
const FRAME_HOST = /^[0-9a-f]{32}$/;

export const canvasFrameUrl = (host: string) => `${CANVAS_SCHEME}://${host}/`;

/** The showing an address belongs to, or null for one that isn't a Canvas's. */
export function canvasHostOf(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== `${CANVAS_SCHEME}:`) return null;
  return FRAME_HOST.test(parsed.hostname) && parsed.port === "" && parsed.username === ""
    ? parsed.hostname
    : null;
}

/** The limits of a Canvas's version: what `publish_canvas` and `update_canvas` refuse past them. */
export const CANVAS_LIMITS = {
  /** Its HTML, in UTF-8. */
  htmlBytes: 2 * 1024 * 1024,
  /** One file it uses. */
  fileBytes: 10 * 1024 * 1024,
  /** Its HTML and files together. */
  totalBytes: 25 * 1024 * 1024,
  files: 50,
  /** A file's name, as the HTML refers to it. */
  nameCharacters: 200,
} as const;

/** The most a Canvas's text for its check holds: lines, characters in a line, and in all. */
export const CANVAS_TEXT_LIMITS = { lines: 2_000, lineCharacters: 4_000, characters: 400_000 };

/** A line of the text a Canvas's page shows. */
export interface CanvasLine {
  text: string;
  heading: boolean;
}

/** The most characters of keys and values one Canvas's `localStorage` or `sessionStorage` holds. */
export const CANVAS_STORAGE_LIMIT_CHARS = 5_000_000;
/** Upper bound on entries carried in one storage batch message. */
export const CANVAS_STORAGE_MAX_KEYS = 50_000;
/** DOM event and temporary element tag used by the Canvas storage shim to hand deltas to preload. */
export const CANVAS_STORAGE_EVENT = "incarnamind-canvas-storage";
export const CANVAS_STORAGE_FLUSH_EVENT = "incarnamind-canvas-storage-flush";
export const CANVAS_STORAGE_TAG = "incarnamind-storage";

/** A batch of key changes from a Canvas's `localStorage`: `null` deletes that key. */
export interface CanvasStorageDelta {
  clear: boolean;
  changes: [string, string | null][];
}

/** Counts and total size after applying a Canvas storage batch, or `"quota"` when over the limit. */
export type CanvasStorageOutcome =
  | { ok: true; written: number; removed: number; totalChars: number }
  | { ok: false; reason: "quota" };

/**
 * What a Canvas sends: the User pressed the marker of the Citation with this token; the text its
 * page shows, with how many charts it draws, which the window asked of it to check it (#4170); or
 * a batch of changed keys from its `localStorage`.
 */
export type CanvasMessage =
  | { kind: "cite"; token: string }
  | { kind: "text"; lines: CanvasLine[]; charts: number }
  | ({ kind: "storage" } & CanvasStorageDelta);

/** What the window or main process asks of a Canvas: its text, to highlight a sentence, or to flush storage before quit. */
export type CanvasAsk = { kind: "read" } | { kind: "show"; text: string } | { kind: "flush" };

/** Why a message from a Canvas was dropped, as the log names it. */
export type CanvasDrop =
  | "unknown-sender"
  | "not-an-object"
  | "unknown-kind"
  | "extra-fields"
  | "bad-token"
  | "bad-text"
  | "bad-storage"
  | "too-many";

const TOKEN = /^[a-z0-9]{1,32}$/;

/** A message from a Canvas, checked by its shape alone: exactly its fields, each of its type. */
export function readCanvasMessage(
  value: unknown,
): { message: CanvasMessage } | { dropped: CanvasDrop } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { dropped: "not-an-object" };
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return { dropped: "not-an-object" };
  const record = value as Record<string, unknown>;
  if (record.kind === "text") return readText(record);
  if (record.kind === "storage") return readStorage(record);
  if (record.kind !== "cite") return { dropped: "unknown-kind" };
  if (Object.keys(record).length !== 2 || !("token" in record)) return { dropped: "extra-fields" };
  return typeof record.token === "string" && TOKEN.test(record.token)
    ? { message: { kind: "cite", token: record.token } }
    : { dropped: "bad-token" };
}

function readText(
  record: Record<string, unknown>,
): { message: CanvasMessage } | { dropped: CanvasDrop } {
  const { lines, charts } = record;
  if (Object.keys(record).length !== 3) return { dropped: "extra-fields" };
  if (!Array.isArray(lines) || lines.length > CANVAS_TEXT_LIMITS.lines)
    return { dropped: "bad-text" };
  if (typeof charts !== "number" || !Number.isInteger(charts) || charts < 0) {
    return { dropped: "bad-text" };
  }
  const read: CanvasLine[] = [];
  let characters = 0;
  for (const line of lines) {
    if (typeof line !== "object" || line === null || Object.keys(line).length !== 2) {
      return { dropped: "bad-text" };
    }
    const { text, heading } = line as Record<string, unknown>;
    if (typeof text !== "string" || typeof heading !== "boolean") return { dropped: "bad-text" };
    characters += text.length;
    if (text.length > CANVAS_TEXT_LIMITS.lineCharacters) return { dropped: "bad-text" };
    if (characters > CANVAS_TEXT_LIMITS.characters) return { dropped: "bad-text" };
    read.push({ text, heading });
  }
  return { message: { kind: "text", lines: read, charts } };
}

/** Total characters carried by a storage delta (keys plus non-null values). */
export function canvasStorageDeltaChars(delta: CanvasStorageDelta): number {
  let chars = 0;
  for (const [key, value] of delta.changes) {
    chars += key.length + (value === null ? 0 : value.length);
  }
  return chars;
}

/** Merges `next` onto `into` by key so gathered deltas keep the last write for every key. */
export function mergeCanvasStorageDelta(
  into: CanvasStorageDelta | null,
  next: CanvasStorageDelta,
): CanvasStorageDelta {
  if (!into || next.clear) {
    const map = new Map<string, string | null>();
    for (const [key, value] of next.changes) {
      if (next.clear && value === null) map.delete(key);
      else map.set(key, value);
    }
    return { clear: next.clear, changes: [...map.entries()] };
  }
  const map = new Map<string, string | null>(into.changes);
  for (const [key, value] of next.changes) {
    if (into.clear && value === null) map.delete(key);
    else map.set(key, value);
  }
  return { clear: into.clear, changes: [...map.entries()] };
}

function readStorage(
  record: Record<string, unknown>,
): { message: CanvasMessage } | { dropped: CanvasDrop } {
  const { clear, changes } = record;
  if (Object.keys(record).length !== 3 || !("clear" in record) || !("changes" in record)) {
    return { dropped: "extra-fields" };
  }
  if (typeof clear !== "boolean" || !Array.isArray(changes)) return { dropped: "bad-storage" };
  if (changes.length > CANVAS_STORAGE_MAX_KEYS || (!clear && changes.length === 0)) {
    return { dropped: "bad-storage" };
  }
  let chars = 0;
  const deduped = new Map<string, string | null>();
  for (const entry of changes) {
    if (!Array.isArray(entry) || entry.length !== 2) return { dropped: "bad-storage" };
    const [key, val] = entry as [unknown, unknown];
    if (typeof key !== "string" || (typeof val !== "string" && val !== null)) {
      return { dropped: "bad-storage" };
    }
    chars += key.length + (val === null ? 0 : val.length);
    if (chars > CANVAS_STORAGE_LIMIT_CHARS) return { dropped: "bad-storage" };
    if (clear && val === null) deduped.delete(key);
    else deduped.set(key, val);
  }
  return { message: { kind: "storage", clear, changes: [...deduped.entries()] } };
}

/** What the window asks of a Canvas, checked by its shape; null for anything else. */
export function readCanvasAsk(value: unknown): CanvasAsk | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, text } = value as Record<string, unknown>;
  if (kind === "read" || kind === "flush") return { kind };
  return kind === "show" && typeof text === "string" && text.length <= 4_000
    ? { kind, text }
    : null;
}

/**
 * What the main process tells the window about a Canvas it shows, by the showing's host: a Citation
 * the User pressed in it, the text it was asked for, or one of the window's own keys; a website it tried to open, which is only
 * offered to the User; or that it stopped, crashed or past its memory.
 */
export type CanvasFrameNews =
  | { host: string; kind: "cite"; token: string }
  | { host: string; kind: "text"; lines: CanvasLine[]; charts: number }
  | ({ host: string; kind: "key" } & CanvasKey)
  | { host: string; kind: "link"; url: string }
  | { host: string; kind: "stopped"; reason: "memory" | "crashed" };

/** A key pressed in a Canvas that is the window's own (`KEYS_FROM_CANVASES`, or Esc), to press there. */
export interface CanvasKey {
  key: string;
  code: string;
  meta: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

/** A website a Canvas may offer the User to open in their browser: web and mail addresses alone. */
export function offeredLink(url: string): string | null {
  const parsed = URL.parse(url);
  if (!parsed) return null;
  return parsed.protocol === "https:" ||
    parsed.protocol === "http:" ||
    parsed.protocol === "mailto:"
    ? parsed.href
    : null;
}
