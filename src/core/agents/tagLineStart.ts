/** Where a removed tag started a line of a reply: what keeps the rest of that line as text (#4392). */

import { FENCE_LINE, MATH_BLOCK, startsBlock } from "../answers/markdownLines";

export const restOfLine = (source: string, from: number): string => {
  const nl = source.indexOf("\n", from);
  const raw = nl === -1 ? source.slice(from) : source.slice(from, nl);
  return raw.endsWith("\r") ? raw.slice(0, -1) : raw;
};

/** Only list markers, quote markers and spaces: where a line's own text starts. */
export const CONTAINER_ONLY = /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*$/;

const CONTAINER_PREFIX = /^(?:[ \t]*>)*[ \t]*/;

/** Whether a fence opened by `marker` on the line ending at `lineEnd` is closed further down. */
function fenceClosesLater(source: string, lineEnd: number, marker: string): boolean {
  const close = new RegExp(`^${marker[0] === "~" ? "~" : "`"}{${marker.length},}[ \\t]*$`);
  return source
    .slice(lineEnd)
    .split("\n")
    .slice(1)
    .some((line) => close.test(line.replace(/\r$/, "").replace(CONTAINER_PREFIX, "")));
}

/**
 * Where a removed tag started a line's text in a reply, skips the spaces after it and escapes a
 * marker there, so the rest of the line stays text rather than becoming a list item, a quote, a
 * heading or an unclosed code block (#4392). A formula, or a code block closed further down, was
 * meant as one and is kept.
 */
export function keepLineAsText(source: string, from: number): { escape: string; next: number } {
  let next = from;
  while (next < source.length && (source[next] === " " || source[next] === "\t")) next++;
  const line = restOfLine(source, next);
  if (!startsBlock(line) || MATH_BLOCK.test(line)) return { escape: "", next };
  const fence = FENCE_LINE.exec(line)?.[2];
  if (fence && fenceClosesLater(source, next + line.length, fence)) return { escape: "", next };
  const number = /^\d{1,9}(?=[.)])/.exec(line)?.[0];
  return number ? { escape: `${number}\\`, next: next + number.length } : { escape: "\\", next };
}
