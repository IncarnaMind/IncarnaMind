import { estimateTokens, tokenParts, tokensOfParts } from "../answers/context";

/**
 * The most one Tool result may be for the connected AI program, as its JSON is sent (#3941):
 * within what that program keeps of one result whole, as `HOST_LIMITS` says for each.
 */
export interface ResultBound {
  readonly tokens: number;
  readonly bytes: number;
  /** Maximum lines a host keeps of one Tool result without truncating (#4043). */
  readonly maxLines?: number;
  /** Tokens counted at their most, as `ceilingOfParts` counts them, in place of the estimate. */
  readonly ceiling?: true;
  /**
   * The characters the Tool tells the host one result of it may take, past the host's own limit
   * (Claude Code's `anthropic/maxResultSizeChars`); `bytes` stays under it.
   */
  readonly declaredChars?: number;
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

/**
 * OpenCode's per-run `tool_output` limits (#4043): one source of truth shared with
 * `src/main/opencode.ts` and the started part bound below. Above `max_bytes`, OpenCode cuts a
 * one-line JSON result to "showing 0 lines of 1".
 */
export const OPENCODE_TOOL_OUTPUT = {
  max_bytes: 307_200,
  max_lines: 20_000,
} as const;

export const OPENCODE_PART_HEADROOM_BYTES = 19_200;

/**
 * Lowest OpenCode version verified on the real binary through the ACP User path to honour
 * `tool_output` (`max_bytes` and `max_lines`; introduced in OpenCode 1.14.23, #4043).
 */
export const MIN_OPENCODE_TOOL_OUTPUT_VERSION = "2.4.2";

const OPENCODE_STARTED_PART_BOUND: ResultBound = {
  tokens: Number.POSITIVE_INFINITY,
  bytes: OPENCODE_TOOL_OUTPUT.max_bytes - OPENCODE_PART_HEADROOM_BYTES,
  maxLines: OPENCODE_TOOL_OUTPUT.max_lines,
};

/**
 * Part bound for a Note conversation started on Codex once the active delivery path is verified
 * (`tool_output_token_limit: 200_000` direct MCP call, or `exec` script with covering
 * `max_output_tokens` and no yielded `wait`; #3948).
 */
export const CODEX_STARTED_PART_BOUND: ResultBound = {
  tokens: 144_000,
  bytes: 288_000,
  ceiling: true,
};

/**
 * Minimum `exec` `max_output_tokens` required to cover `CODEX_STARTED_PART_BOUND` (288,000 bytes / 4
 * = 72,000 Codex tokens plus wrapper headroom; #3948).
 */
export const CODEX_MIN_EXEC_OUTPUT_TOKENS = 80_000;

const CANONICAL_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function parseStableSemver(version: string | null | undefined): [number, number, number] | null {
  if (typeof version !== "string") return null;
  const match = CANONICAL_SEMVER.exec(version);
  if (!match) return null;
  const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return parts.every(Number.isSafeInteger) ? parts : null;
}

/** Whether an OpenCode version reported at ACP `initialize` is verified to honour `tool_output`. */
export function opencodeHonoursToolOutput(version: string | null | undefined): boolean {
  const parsed = parseStableSemver(version);
  const floor = parseStableSemver(MIN_OPENCODE_TOOL_OUTPUT_VERSION);
  if (!parsed || !floor) return false;
  for (let i = 0; i < 3; i++) {
    if (parsed[i] !== floor[i]) return (parsed[i] ?? 0) > (floor[i] ?? 0);
  }
  return true;
}

/** What a host keeps whole of any Tool result, and of a part of many Documents' text (#3970). */
interface HostLimits {
  readonly result: ResultBound;
  readonly parts: ResultBound;
  /** A part's, where IncarnaMind starts the program for a Note's conversation (#3970). */
  readonly started?: ResultBound;
}

/**
 * Each host's limits, by the program the User connected (`pairing.client`): no host declares its
 * limit as it connects, so each number is the host's own, with where it comes from. A part takes
 * what the host keeps whole, less a margin; a host not listed gets the default for both.
 */
const HOST_LIMITS: Readonly<Record<string, HostLimits>> = {
  // Over 50,000 characters or over 25,000 tokens (MAX_MCP_OUTPUT_TOKENS), a result is saved to a
  // file the model needs a shell command to read (Claude Code's MCP documentation; #3941). UTF-8
  // bytes are never fewer than characters, and it counts tokens only past 50,000 characters,
  // which the ceiling keeps under its cap should that change.
  "claude-code": {
    result: DEFAULT_RESULT_BOUND,
    parts: { tokens: 24_000, bytes: 48_000, ceiling: true },
    // A Tool may declare up to 500,000 characters (Claude Code 2.1.98 and later; a Note's
    // conversation starts none older than 2.1.248). Ten long Documents then come in two parts, not
    // eleven, each far inside the 1M tokens its models hold by default (#3970).
    started: { tokens: 144_000, bytes: 288_000, ceiling: true, declaredChars: 300_000 },
  },
  // Past `tool_output_token_limit`, 10,000 tokens counted as UTF-8 bytes / 4, the middle of a
  // result is cut out, and Codex 0.170.0 caps default `exec` and yielded `wait` at 10,000 tokens
  // (~40 kB; #3941, #3948). Outside runs and unverified Codex paths keep `DEFAULT_RESULT_BOUND`;
  // started Codex conversations use `CODEX_STARTED_PART_BOUND` only when delivery is verified.
  codex: {
    result: DEFAULT_RESULT_BOUND,
    parts: DEFAULT_RESULT_BOUND,
    started: CODEX_STARTED_PART_BOUND,
  },
  // By default the first 51,200 bytes and 2,000 lines of a result are kept (#3941); when
  // IncarnaMind starts OpenCode with `OPENCODE_TOOL_OUTPUT` and ACP `initialize` reports a
  // verified version, parts scale with `OPENCODE_STARTED_PART_BOUND` (#4043).
  opencode: {
    result: DEFAULT_RESULT_BOUND,
    parts: { tokens: Number.POSITIVE_INFINITY, bytes: 48_000 },
    started: OPENCODE_STARTED_PART_BOUND,
  },
};

/** The bound for the connected AI program (`pairing.client`): the default for every host. */
export function resultBoundFor(client: string | null | undefined): ResultBound {
  return (client ? HOST_LIMITS[client]?.result : undefined) ?? DEFAULT_RESULT_BOUND;
}

/**
 * The bound of a part of Documents' text for the connected AI program (#3970); `started`:
 * IncarnaMind started it for a Note's conversation, rather than the User in their own terminal.
 * `startedVersion`: OpenCode's version reported at `initialize` (#4043). `deliveryVerified`:
 * Codex's active delivery path is verified to carry the larger part without `exec`/`wait` cutting
 * it (#3948).
 */
export function partBoundFor(
  client: string | null | undefined,
  started = false,
  startedVersion?: string | null,
  deliveryVerified = false,
): ResultBound {
  const limits = client ? HOST_LIMITS[client] : undefined;
  const useStarted =
    started &&
    limits?.started !== undefined &&
    (client !== "opencode" || opencodeHonoursToolOutput(startedVersion)) &&
    (client !== "codex" || deliveryVerified);
  return (useStarted ? limits?.started : undefined) ?? limits?.parts ?? resultBoundFor(client);
}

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

function mapValue(
  value: unknown,
  key: string | null,
  parentKey: string | null,
  stringCap: number | null,
  arrayCap: number | null,
  cutFields: Set<string>,
  clipProtected = false,
): unknown {
  if (typeof value === "string") {
    if (stringCap === null) return value;
    if (!clipProtected && key !== null && PROTECTED_KEYS.has(key)) return value;
    if (value.length <= stringCap) return value;
    cutFields.add(key ?? parentKey ?? "text");
    return stringCap === 0 ? "…" : `${safeSlice(value, stringCap)}…`;
  }
  if (Array.isArray(value)) {
    const trimmed = arrayCap !== null && value.length > arrayCap;
    if (trimmed) cutFields.add(key ?? parentKey ?? "items");
    const sliced = trimmed ? value.slice(0, arrayCap) : value;
    return sliced.map((item) =>
      mapValue(item, null, key ?? parentKey, stringCap, arrayCap, cutFields, clipProtected),
    );
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = mapValue(v, k, key ?? parentKey, stringCap, arrayCap, cutFields, clipProtected);
    }
    return out;
  }
  return value;
}

function maxLengths(
  value: unknown,
  key: string | null,
  includeProtected = false,
): { str: number; arr: number } {
  if (typeof value === "string") {
    if (!includeProtected && key !== null && PROTECTED_KEYS.has(key)) return { str: 0, arr: 0 };
    return { str: value.length, arr: 0 };
  }
  if (Array.isArray(value)) {
    let str = 0;
    let arr = value.length;
    for (const item of value) {
      const sub = maxLengths(item, null, includeProtected);
      if (sub.str > str) str = sub.str;
      if (sub.arr > arr) arr = sub.arr;
    }
    return { str, arr };
  }
  if (value !== null && typeof value === "object") {
    let str = 0;
    let arr = 0;
    for (const [k, v] of Object.entries(value)) {
      const sub = maxLengths(v, k, includeProtected);
      if (sub.str > str) str = sub.str;
      if (sub.arr > arr) arr = sub.arr;
    }
    return { str, arr };
  }
  return { str: 0, arr: 0 };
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
 * Note title, Folder name, or long list of Folders/Tags) exceeds the bound on its own (#3941).
 * Never shortens counts, cursors, `from`/`nextFrom`, IDs, or `requestId`; names every field it
 * shortens in the result along with where the whole lives, and touches nothing when `result` fits.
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
  const build = (stringCap: number | null, arrayCap: number | null): R => {
    const cutFields = new Set<string>();
    const mapped = mapValue(result, null, null, stringCap, arrayCap, cutFields) as R;
    return withCutNotice(mapped, cutFields, describeCut);
  };
  const { str: maxStr, arr: maxArr } = maxLengths(result, null);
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
  const { str: maxAllStr } = maxLengths(result, null, true);
  if (maxAllStr > 0) {
    const byAllStrings = fitWhile(
      maxAllStr,
      (cap) => {
        const cutFields = new Set<string>();
        const mapped = mapValue(result, null, null, cap, 0, cutFields, true) as R;
        return withCutNotice(mapped, cutFields, describeCut);
      },
      bound,
    );
    if (resultFits(byAllStrings.result, bound)) return byAllStrings.result;
  }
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
