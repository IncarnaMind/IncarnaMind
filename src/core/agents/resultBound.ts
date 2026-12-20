import { estimateTokens, tokenParts, tokensOfParts } from "../answers/context";
import { DEFAULT_RESULT_BOUND, type ResultBound } from "./hostResultLimits";

export {
  ANTIGRAVITY_RESULT_BYTES,
  CODEX_MIN_EXEC_OUTPUT_TOKENS,
  CODEX_STARTED_PART_BOUND,
  DEFAULT_RESULT_BOUND,
  MIN_OPENCODE_TOOL_OUTPUT_VERSION,
  OPENCODE_PART_HEADROOM_BYTES,
  OPENCODE_TOOL_OUTPUT,
  opencodeHonoursToolOutput,
  partBoundFor,
  RESULT_BYTES,
  RESULT_TOKENS,
  type ResultBound,
  requestBytesFor,
  resultBoundFor,
  transcriptPreloadBytesFor,
} from "./hostResultLimits";

/**
 * The most tokens text of these counts takes in practice, in any script: one for every two ASCII
 * characters and two for any other, Chinese, emoji and accented letters alike (#3970).
 */
export function ceilingOfParts(wide: number, other: number, ascii: number): number {
  return Math.ceil(ascii / 2) + 2 * (wide + other - ascii);
}

/** `text`'s tokens as `bound` counts them. */
export function tokensFor(text: string, bound?: ResultBound): number {
  if (!bound?.ceiling) return estimateTokens(text);
  const { wide, other, ascii } = tokenParts(text);
  return ceilingOfParts(wide, other, ascii);
}

/** Counts lines in `text` without counting an empty trailing line after a final `\n`. */
export function countLines(text: string): number {
  if (text === "") return 0;
  let count = 1;
  for (
    let index = text.indexOf("\n");
    index !== -1 && index < text.length - 1;
    index = text.indexOf("\n", index + 1)
  ) {
    count++;
  }
  return count;
}

const encoder = new TextEncoder();

/** A result's size as `bound` counts it: tokens, UTF-8 bytes, characters and lines. */
export function resultSize(
  result: object,
  bound?: ResultBound,
): { tokens: number; bytes: number; chars: number; lines: number } {
  const text = JSON.stringify(result);
  return {
    tokens: tokensFor(text, bound),
    bytes: encoder.encode(text).length,
    chars: text.length,
    lines: countLines(text),
  };
}

export function resultFits(result: object, bound: ResultBound = DEFAULT_RESULT_BOUND): boolean {
  const { tokens, bytes, lines } = resultSize(result, bound);
  return (
    tokens <= bound.tokens &&
    bytes <= bound.bytes &&
    (bound.maxLines === undefined || lines <= bound.maxLines)
  );
}

/** A JSON text's size in counts that add up exactly when JSON texts are joined end to end. */
export interface JsonSize {
  readonly wide: number;
  readonly other: number;
  /** Of `other`, those that are ASCII. */
  readonly ascii: number;
  readonly bytes: number;
}

export function jsonSize(value: object): JsonSize {
  const text = JSON.stringify(value);
  return { ...tokenParts(text), bytes: encoder.encode(text).length };
}

/** The size of the JSON texts of `sizes` joined end to end: each count added up (#3948). */
export function sizesAdded(sizes: readonly JsonSize[]): JsonSize {
  let wide = 0;
  let other = 0;
  let ascii = 0;
  let bytes = 0;
  for (const size of sizes) {
    wide += size.wide;
    other += size.other;
    ascii += size.ascii;
    bytes += size.bytes;
  }
  return { wide, other, ascii, bytes };
}

/**
 * The tokens of the JSON texts of `sizes` joined end to end, as `bound` counts them. Their
 * characters are added up before the token estimate rounds, since a sum of each text's rounded
 * estimate can be a token or more over the joined text's (#3948).
 */
export function joinedTokens(
  sizes: readonly JsonSize[],
  bound: ResultBound = DEFAULT_RESULT_BOUND,
): number {
  const { wide, other, ascii } = sizesAdded(sizes);
  return bound.ceiling ? ceilingOfParts(wide, other, ascii) : tokensOfParts(wide, other);
}

/** `resultFits` of the JSON texts of `sizes` joined end to end, from their sizes alone (#3948). */
export function joinedFits(
  sizes: readonly JsonSize[],
  bound: ResultBound = DEFAULT_RESULT_BOUND,
): boolean {
  if (bound.maxLines !== undefined && bound.maxLines < 1) return false;
  const joined = sizesAdded(sizes);
  return joinedTokens([joined], bound) <= bound.tokens && joined.bytes <= bound.bytes;
}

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
 * The result `build` makes of the most of a list, from its first item, that still fits `bound`;
 * `build` is given how many to take, and a result grows with each one taken. With none fitting it
 * is the result of none.
 */
export function fitWhile<R extends object>(
  total: number,
  build: (count: number) => R,
  bound: ResultBound = DEFAULT_RESULT_BOUND,
): { result: R; count: number } {
  const whole = build(total);
  if (total === 0 || resultFits(whole, bound)) return { result: whole, count: total };
  let low = 0;
  let high = total - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (resultFits(build(middle), bound)) low = middle;
    else high = middle - 1;
  }
  return { result: build(low), count: low };
}

const FIRST_PAGE_WINDOW = 32;

/**
 * How many of a `total`-long list a page holds, fitted by `within` from the first 32, 64, ... of
 * them while the page holds them all: a page of a long list costs about what the page holds
 * (#1741). The list is cut only where more than as many again lie beyond, so the whole list,
 * which says nothing of what is left, can't fit where the window's page didn't.
 */
export function fitInWindows(total: number, within: (window: number) => number): number {
  const after = (window: number) => {
    const next = window === 0 ? FIRST_PAGE_WINDOW : window * 2;
    return total <= next * 2 ? total : next;
  };
  for (let window = after(0); ; window = after(window)) {
    const count = within(window);
    if (count < window || window === total) return count;
  }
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
const WHOLE_KEYS = new Set(["how"]);
const CHECK_WHOLE_KEYS = new Set(["how", "task", "more", "mindId"]);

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

function mapValue(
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

function maxLengths(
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

function wholeChars(value: unknown, key: string | null, wholeKeys = WHOLE_KEYS): number {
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
function noticeSlotOf(rec: Record<string, unknown>): string {
  if (typeof rec.left === "number" || "sentences" in rec || "marked" in rec) {
    return "next" in rec ? "next" : "more";
  }
  return "left";
}

function withCutNotice<R extends object>(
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

const ACK_KEYS = [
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

/**
 * Guarantees a Tool result stays within `bound` even when a fixed field (a huge Document name,
 * Note title, Folder name, or long list of Folders) exceeds the bound on its own (#3941).
 * Never shortens counts, cursors, `from`/`nextFrom`, IDs, or `requestId`; names every field it
 * shortens in the result along with where the whole lives, and touches nothing when `result` fits.
 * Throws when a `how` can't fit whole, rather than send part of it.
 */
export function ensureResultFits<R extends object>(
  result: R,
  bound: ResultBound = DEFAULT_RESULT_BOUND,
  describeCut: (
    fields: readonly string[],
    target: Record<string, unknown>,
  ) => string = defaultCutNotice,
): R {
  if (resultFits(result, bound)) return result;
  const howLen = wholeChars(result, null, WHOLE_KEYS);
  const wholeKeys = howLen > 0 ? CHECK_WHOLE_KEYS : WHOLE_KEYS;
  const build = (stringCap: number | null, arrayCap: number | null): R => {
    const cutFields = new Set<string>();
    const mapped = mapValue(result, null, null, stringCap, arrayCap, cutFields, wholeKeys) as R;
    return withCutNotice(mapped, cutFields, describeCut);
  };
  const { str: maxStr, arr: maxArr } = maxLengths(result, null, wholeKeys);
  if (maxStr > 0) {
    const byStrings = fitWhile(maxStr, (cap) => build(cap, null), bound);
    if (resultFits(byStrings.result, bound)) return byStrings.result;
  }
  if (maxArr > 0) {
    const byArrays = fitWhile(maxArr, (cap) => build(Math.min(maxStr, 256), cap), bound);
    if (resultFits(byArrays.result, bound)) return byArrays.result;
    const byArraysTight = fitWhile(maxArr, (cap) => build(0, cap), bound);
    if (resultFits(byArraysTight.result, bound)) return byArraysTight.result;
  }
  const min = build(0, 0);
  if (resultFits(min, bound)) return min;
  // Even the minimum shape exceeded `bound` (for instance an oversized protected string): first
  // keep the exact schema shape while shortening oversized protected strings so MCP outputSchema
  // validation still holds; only if even that overflows, fall back to a compact acknowledgement.
  const { str: maxAllStr } = maxLengths(result, null, wholeKeys, true);
  if (maxAllStr > 0) {
    const byAllStrings = fitWhile(
      maxAllStr,
      (cap) => {
        const cutFields = new Set<string>();
        const mapped = mapValue(result, null, null, cap, 0, cutFields, wholeKeys, true) as R;
        return withCutNotice(mapped, cutFields, describeCut);
      },
      bound,
    );
    if (resultFits(byAllStrings.result, bound)) return byAllStrings.result;
  }
  if (howLen > 0) throw new ResultBoundError(bound, howLen);
  // Preserve resource identity and write status so committed writes are never retried (#3941).
  const rec = result as Record<string, unknown>;
  const noticeSlot = noticeSlotOf(rec);
  const allKeys = Object.keys(rec);
  const rawNotice = describeCut(allKeys.length > 0 ? allKeys : ["result"], rec);
  const ack: Record<string, unknown> = {};
  for (const key of ACK_KEYS) {
    if (!(key in rec)) continue;
    const val = rec[key];
    if (
      typeof val === "number" ||
      typeof val === "boolean" ||
      val === null ||
      typeof val === "string"
    ) {
      const candidate = { ...ack, [key]: val };
      if (resultFits(candidate, bound)) ack[key] = val;
    }
  }
  const withNotice = (chars: number): Record<string, unknown> => ({
    ...ack,
    [noticeSlot]:
      chars >= rawNotice.length ? rawNotice : chars > 0 ? `${safeSlice(rawNotice, chars)}…` : "…",
  });
  if (resultFits(withNotice(rawNotice.length), bound)) return withNotice(rawNotice.length) as R;
  const fittedNotice = fitWhile(rawNotice.length, withNotice, bound);
  if (resultFits(fittedNotice.result, bound)) return fittedNotice.result as R;
  if (resultFits(ack, bound)) return ack as R;
  return { [noticeSlot]: "…" } as R;
}
