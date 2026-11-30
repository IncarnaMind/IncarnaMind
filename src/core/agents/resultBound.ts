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
