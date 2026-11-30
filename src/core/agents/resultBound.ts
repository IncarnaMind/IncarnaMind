import { estimateTokens } from "../answers/context";

/**
 * The most one Tool result may be for the connected AI program, as its JSON is sent (#3941):
 * within what that program keeps of one result whole. Claude Code saves a result over 50,000
 * characters or 25,000 tokens to a file and its model needs a shell command to read it; Codex
 * counts UTF-8 bytes / 4 against 10,000 tokens by default and cuts the middle out; OpenCode
 * keeps the first 51,200 bytes.
 */
export interface ResultBound {
  readonly tokens: number;
  readonly bytes: number;
}

export const RESULT_TOKENS = 8_000;
/**
 * The hard cap that holds the line across every script: `estimateTokens` undercounts Russian,
 * Hindi, Thai, emoji and id-heavy text several times over, while UTF-8 bytes stay exact (#3941).
 */
export const RESULT_BYTES = 32_000;

export const DEFAULT_RESULT_BOUND: ResultBound = {
  tokens: RESULT_TOKENS,
  bytes: RESULT_BYTES,
};

const PROGRAM_BOUNDS: Readonly<Record<string, ResultBound>> = {
  "claude-code": DEFAULT_RESULT_BOUND,
  codex: DEFAULT_RESULT_BOUND,
  opencode: DEFAULT_RESULT_BOUND,
};

/**
 * The bound for the connected AI program (`pairing.client`): in #3941 every program starts at the
 * shared default so no app truncates any Tool result; #3970 tunes per-program part sizes.
 */
export function resultBoundFor(client: string | null | undefined): ResultBound {
  return (client ? PROGRAM_BOUNDS[client] : undefined) ?? DEFAULT_RESULT_BOUND;
}

const encoder = new TextEncoder();

/** A result's size as each agent's app counts it: estimated tokens, UTF-8 bytes and characters. */
export function resultSize(result: object): { tokens: number; bytes: number; chars: number } {
  const text = JSON.stringify(result);
  return { tokens: estimateTokens(text), bytes: encoder.encode(text).length, chars: text.length };
}

export function resultFits(result: object, bound: ResultBound = DEFAULT_RESULT_BOUND): boolean {
  const { tokens, bytes } = resultSize(result);
  return tokens <= bound.tokens && bytes <= bound.bytes;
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

/** Keys holding IDs, cursors or enum labels that must stay intact while oversized prose/names shrink. */
const KEPT_KEYS = new Set([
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
]);

const HARD_KEPT_KEYS = new Set(["status", "kind", "check", "result", "shown"]);

function mapValue(
  value: unknown,
  key: string | null,
  stringCap: number | null,
  arrayCap: number | null,
  keepIds: boolean,
): unknown {
  if (typeof value === "string") {
    if (stringCap === null) return value;
    const exempt = keepIds ? KEPT_KEYS : HARD_KEPT_KEYS;
    if (key !== null && exempt.has(key)) return value;
    if (value.length <= stringCap) return value;
    return stringCap === 0 ? "…" : `${safeSlice(value, stringCap)}…`;
  }
  if (Array.isArray(value)) {
    const sliced = arrayCap === null || value.length <= arrayCap ? value : value.slice(0, arrayCap);
    return sliced.map((item) => mapValue(item, null, stringCap, arrayCap, keepIds));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = mapValue(v, k, stringCap, arrayCap, keepIds);
    }
    return out;
  }
  return value;
}

function maxLengths(
  value: unknown,
  key: string | null,
  keepIds: boolean,
): { str: number; arr: number } {
  if (typeof value === "string") {
    const exempt = keepIds ? KEPT_KEYS : HARD_KEPT_KEYS;
    if (key !== null && exempt.has(key)) return { str: 0, arr: 0 };
    return { str: value.length, arr: 0 };
  }
  if (Array.isArray(value)) {
    let str = 0;
    let arr = value.length;
    for (const item of value) {
      const sub = maxLengths(item, null, keepIds);
      if (sub.str > str) str = sub.str;
      if (sub.arr > arr) arr = sub.arr;
    }
    return { str, arr };
  }
  if (value !== null && typeof value === "object") {
    let str = 0;
    let arr = 0;
    for (const [k, v] of Object.entries(value)) {
      const sub = maxLengths(v, k, keepIds);
      if (sub.str > str) str = sub.str;
      if (sub.arr > arr) arr = sub.arr;
    }
    return { str, arr };
  }
  return { str: 0, arr: 0 };
}

/**
 * Guarantees a Tool result stays within `bound` even when a fixed field (a huge Document name,
 * Note title, Folder name, or long list of Folders/Tags) exceeds the bound on its own (#3941).
 * Preserves the exact schema shape and touches nothing when `result` already fits.
 */
export function ensureResultFits<R extends object>(
  result: R,
  bound: ResultBound = DEFAULT_RESULT_BOUND,
): R {
  if (resultFits(result, bound)) return result;
  const { str: maxStr, arr: maxArr } = maxLengths(result, null, true);
  if (maxStr > 0) {
    const byStrings = fitWhile(
      maxStr,
      (cap) => mapValue(result, null, cap, null, true) as R,
      bound,
    );
    if (resultFits(byStrings.result, bound)) return byStrings.result;
  }
  if (maxArr > 0) {
    const byArrays = fitWhile(
      maxArr,
      (cap) => mapValue(result, null, Math.min(maxStr, 256), cap, true) as R,
      bound,
    );
    if (resultFits(byArrays.result, bound)) return byArrays.result;
    const byArraysTight = fitWhile(
      maxArr,
      (cap) => mapValue(result, null, 0, cap, true) as R,
      bound,
    );
    if (resultFits(byArraysTight.result, bound)) return byArraysTight.result;
  }
  const { str: anyStr } = maxLengths(result, null, false);
  return fitWhile(anyStr, (cap) => mapValue(result, null, cap, 0, false) as R, bound).result;
}
