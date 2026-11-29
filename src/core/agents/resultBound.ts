import { estimateTokens } from "../answers/context";

/**
 * The most one Tool result may be, as its JSON is sent (#3941): within what every agent's app
 * keeps of one result whole. Claude Code saves a result over 50,000 characters or 25,000 tokens
 * to a file and its model needs a shell command to read it; Codex counts UTF-8 bytes / 4 against
 * 10,000 tokens by default and cuts the middle out; OpenCode keeps the first 51,200 bytes.
 * A larger read part measured worse, not better: slower, and fewer facts kept.
 */
export const RESULT_TOKENS = 8_000;
export const RESULT_BYTES = 32_000;

const encoder = new TextEncoder();

/** A result's size as each agent's app counts it: estimated tokens, UTF-8 bytes and characters. */
export function resultSize(result: object): { tokens: number; bytes: number; chars: number } {
  const text = JSON.stringify(result);
  return { tokens: estimateTokens(text), bytes: encoder.encode(text).length, chars: text.length };
}

export function resultFits(result: object): boolean {
  const { tokens, bytes } = resultSize(result);
  return tokens <= RESULT_TOKENS && bytes <= RESULT_BYTES;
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
 * The result `build` makes of the most of a list, from its first item, that still fits; `build`
 * is given how many to take, and a result grows with each one taken. With none fitting it is the
 * result of none.
 */
export function fitWhile<R extends object>(
  total: number,
  build: (count: number) => R,
): { result: R; count: number } {
  const whole = build(total);
  if (total === 0 || resultFits(whole)) return { result: whole, count: total };
  let low = 0;
  let high = total - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (resultFits(build(middle))) low = middle;
    else high = middle - 1;
  }
  return { result: build(low), count: low };
}
