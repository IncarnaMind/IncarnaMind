/**
 * Per-host Tool result bounds, by the program the User connected (`pairing.client`): no host
 * declares its limit as it connects, so each number is the host's own, with where it comes from.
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
 * Antigravity cuts MCP tool results above 10,000 UTF-8 bytes of the result's `text`
 * (`JSON.stringify(result)`, excluding `structuredContent`; measured on Antigravity 1.5.20:
 * 22/22 whole at <= 10,000 B, cut to ~4,848 B at >= 12,000 B across English, numbers, and
 * Chinese, #4339).
 */
export const ANTIGRAVITY_RESULT_BYTES = 10_000;

const ANTIGRAVITY_RESULT_BOUND: ResultBound = {
  tokens: RESULT_TOKENS,
  bytes: ANTIGRAVITY_RESULT_BYTES,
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
  /**
   * Exclusive UTF-8 byte limit that a stopped meeting's Transcript, as a Write notes request
   * carries it with its sentence handles, stays strictly under (#4341); none: it goes only when
   * `result` holds it whole.
   */
  readonly transcriptPreload?: number;
  /** Exclusive UTF-8 byte limit that a whole request stays strictly under, past which the program cuts it without saying (#4341). */
  readonly request?: number;
}

/**
 * Each host's limits, by the program the User connected (`pairing.client`): a part takes what the
 * host keeps whole, less a margin; a host not listed gets the default for both.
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
    // It took every request whole up to 512 kB, English and Chinese alike (#4341).
    transcriptPreload: 288_000,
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
  // Antigravity keeps MCP tool results whole up to 10,000 UTF-8 bytes of result text and cuts
  // larger results to ~4,848 bytes (#4339); keep both single-call results and parts inside
  // `ANTIGRAVITY_RESULT_BYTES`.
  // A request, though, it took whole up to 176 kB and cut silently from 192 kB, the same in
  // English and Chinese at the same bytes (Antigravity 1.5.20, #4341).
  antigravity: {
    result: ANTIGRAVITY_RESULT_BOUND,
    parts: ANTIGRAVITY_RESULT_BOUND,
    transcriptPreload: 120_000,
    request: 160_000,
  },
};

/** The bound for the connected AI program (`pairing.client`), or `DEFAULT_RESULT_BOUND` when unlisted. */
export function resultBoundFor(client: string | null | undefined): ResultBound {
  return (client ? HOST_LIMITS[client]?.result : undefined) ?? DEFAULT_RESULT_BOUND;
}

/**
 * Exclusive UTF-8 byte limit that a stopped meeting's Transcript, between its tags as the Write
 * notes request carries it, stays strictly under for the connected AI program (#4341); undefined:
 * it goes when `resultBoundFor` holds it whole. A Transcript of this many bytes or more is read
 * with `read_passages` instead.
 */
export function transcriptPreloadBytesFor(client: string | null | undefined): number | undefined {
  return client ? HOST_LIMITS[client]?.transcriptPreload : undefined;
}

/**
 * Exclusive UTF-8 byte limit that a whole request to the connected AI program stays strictly under,
 * as it is first sent with its instructions (#4341); undefined: the program takes any request
 * IncarnaMind makes whole.
 */
export function requestBytesFor(client: string | null | undefined): number | undefined {
  return client ? HOST_LIMITS[client]?.request : undefined;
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
