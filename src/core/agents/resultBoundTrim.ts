/**
 * Trimming helpers and whole-key protection for `ensureResultFits` (#3941, #4339).
 */
import type { ResultBound } from "./hostResultLimits";

/** A prefix of `text` of at most `chars` code units, never splitting a UTF-16 surrogate pair. */
export function safeSlice(text: string, chars: number): string {
  let end = Math.max(0, Math.min(text.length, chars));
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Keys holding IDs, cursors, continuation handles, counts or enum labels that `ensureResultFits`
 * must never shorten (#3941).
 */
const PROTECTED_KEYS = new Set([
  "id",
  "mindId",
  "documentId",
  "passageId",
  "fileId",
  "canvasId",
  "folderId",
  "runId",
  "requestId",
  "version",
  "status",
  "kind",
  "check",
  "result",
  "task",
  "cite",
  "ref",
  "updatedAt",
  "started",
  "transcript",
  "lastParagraph",
  "group",
  "cell",
  "after",
  "next",
  "nextSlides",
  "nextOffset",
  "nextFrom",
  "nextFromShape",
  "from",
  "written",
  "shown",
  "verdict",
  "left",
  "state",
  "more",
]);

/**
 * Keys `ensureResultFits` never shortens, not even to fit: a check's rules (`how`), and its
 * continuation `task`, `more`, and `mindId` beside them, are given whole or refused (#4339).
 */
export const WHOLE_KEYS = new Set(["how"]);
export const CHECK_WHOLE_KEYS = new Set(["how", "task", "more", "mindId"]);

export class ResultBoundError extends Error {
  constructor(bound: ResultBound, chars: number) {
    super(
      `A result's how of ${chars} characters doesn't fit its bound of ${bound.bytes} bytes whole.`,
    );
    this.name = "ResultBoundError";
  }
}

const keeps = (
  key: string | null,
  clipProtected: boolean,
  wholeKeys: ReadonlySet<string>,
): boolean => key !== null && (wholeKeys.has(key) || (!clipProtected && PROTECTED_KEYS.has(key)));

export function mapValue(
  value: unknown,
  key: string | null,
  parentKey: string | null,
  stringCap: number | null,
  arrayCap: number | null,
  cutFields: Set<string>,
  wholeKeys: ReadonlySet<string>,
  clipProtected = false,
): unknown {
  if (typeof value === "string") {
    if (stringCap === null) return value;
    if (keeps(key, clipProtected, wholeKeys)) return value;
    if (value.length <= stringCap) return value;
    cutFields.add(key ?? parentKey ?? "text");
    return stringCap === 0 ? "…" : `${safeSlice(value, stringCap)}…`;
  }
  if (Array.isArray(value)) {
    const trimmed = arrayCap !== null && value.length > arrayCap;
    if (trimmed) cutFields.add(key ?? parentKey ?? "items");
    const sliced = trimmed ? value.slice(0, arrayCap) : value;
    return sliced.map((item) =>
      mapValue(
        item,
        null,
        key ?? parentKey,
        stringCap,
        arrayCap,
        cutFields,
        wholeKeys,
        clipProtected,
      ),
    );
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = mapValue(
        v,
        k,
        key ?? parentKey,
        stringCap,
        arrayCap,
        cutFields,
        wholeKeys,
        clipProtected,
      );
    }
    return out;
  }
  return value;
}

export function maxLengths(
  value: unknown,
  key: string | null,
  wholeKeys: ReadonlySet<string>,
  includeProtected = false,
): { str: number; arr: number } {
  if (typeof value === "string") {
    if (keeps(key, includeProtected, wholeKeys)) return { str: 0, arr: 0 };
    return { str: value.length, arr: 0 };
  }
  if (Array.isArray(value)) {
    let str = 0;
    let arr = value.length;
    for (const item of value) {
      const sub = maxLengths(item, null, wholeKeys, includeProtected);
      if (sub.str > str) str = sub.str;
      if (sub.arr > arr) arr = sub.arr;
    }
    return { str, arr };
  }
  if (value !== null && typeof value === "object") {
    let str = 0;
    let arr = 0;
    for (const [k, v] of Object.entries(value)) {
      const sub = maxLengths(v, k, wholeKeys, includeProtected);
      if (sub.str > str) str = sub.str;
      if (sub.arr > arr) arr = sub.arr;
    }
    return { str, arr };
  }
  return { str: 0, arr: 0 };
}

export function wholeChars(value: unknown, key: string | null, wholeKeys = WHOLE_KEYS): number {
  if (typeof value === "string") return key !== null && wholeKeys.has(key) ? value.length : 0;
  if (Array.isArray(value)) {
    return value.reduce((most, item) => Math.max(most, wholeChars(item, key, wholeKeys)), 0);
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).reduce(
      (most, [k, v]) => Math.max(most, wholeChars(v, k, wholeKeys)),
      0,
    );
  }
  return 0;
}

/** Where the full value lives when `ensureResultFits` had to shorten a field (#3941). */
export function defaultCutNotice(
  fields: readonly string[],
  target: Record<string, unknown>,
): string {
  const list = fields.join(", ");
  const where =
    "mindId" in target || "folders" in target
      ? "Read the full note with read_mind or see the full name in IncarnaMind."
      : "documentId" in target ||
          "passageId" in target ||
          "passages" in target ||
          "slides" in target
        ? "Read the full Document with read_passages or read_deck, or open it in IncarnaMind."
        : "canvasId" in target
          ? "Read the full Canvas with read_canvas or see it in IncarnaMind."
          : "See the full item in IncarnaMind.";
  return `Shortened ${list} to fit the result size limit. ${where}`;
}

/**
 * The field a cut notice joins: a check's `more` or a report's `next`, whose `left` is a count and
 * not text (#3974), else `left`.
 */
export function noticeSlotOf(rec: Record<string, unknown>): string {
  if (typeof rec.left === "number" || "sentences" in rec || "marked" in rec) {
    return "next" in rec ? "next" : "more";
  }
  return "left";
}

export function withCutNotice<R extends object>(
  shaped: R,
  cutFields: ReadonlySet<string>,
  describeCut: (fields: readonly string[], target: Record<string, unknown>) => string,
): R {
  if (cutFields.size === 0) return shaped;
  const rec = shaped as Record<string, unknown>;
  const notice = describeCut([...cutFields], rec);
  const slot = noticeSlotOf(rec);
  const prior = typeof rec[slot] === "string" && rec[slot] !== "" ? (rec[slot] as string) : null;
  return { ...rec, [slot]: prior ? `${prior} ${notice}` : notice } as R;
}

export const ACK_KEYS = [
  "mindId",
  "canvasId",
  "documentId",
  "fileId",
  "requestId",
  "status",
  "waiting",
  "waitingInNote",
  "version",
  "marked",
  "task",
  "sheetsNext",
  "title",
  "folder",
  "path",
] as const;
