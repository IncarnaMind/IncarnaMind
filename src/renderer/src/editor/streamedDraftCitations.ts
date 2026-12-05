/** Keeps raw Citation tags out of a streamed Note draft until the change lands (#4046, #4153). */

import {
  isIncompleteCitationPrefix,
  rewriteInlineQuoteTags,
} from "../../../core/agents/inlineCitations";

const COMPLETE_CITE = /[ \t]*\[cite:[^\]]*\]/g;
const MAX_PENDING_CITE = 300;

// The write's own scanner, so the draft reads as the change will land: handles and unclosed
// `[cite:` tags are dropped.
function stripAsTheWriteWill(text: string): string {
  if (!text.includes("[:") && !text.includes("[cite:")) return text;
  const stripped = rewriteInlineQuoteTags([text], (tag) =>
    tag.raw.startsWith("[:") || tag.kind === "malformed" ? null : tag.raw,
  );
  return stripped[0] ?? text;
}

function halfTypedCitationAt(text: string): number {
  const at = text.lastIndexOf("[");
  if (at < 0 || text.length - at > MAX_PENDING_CITE) return -1;
  const tail = text.slice(at);
  if (tail.includes("]") || tail.includes("\n")) return -1;
  return isIncompleteCitationPrefix(tail) ? at : -1;
}

/**
 * Strips `[cite:…]` tokens and `[:P.Sxx]` handles from draft text; when `open` is true, also trims
 * one still being typed at the end.
 */
export function stripStreamedCitations(text: string, open: boolean): string {
  const cleaned = stripAsTheWriteWill(text.replace(COMPLETE_CITE, ""));
  const at = open ? halfTypedCitationAt(cleaned) : -1;
  if (at < 0) return cleaned;
  let start = at;
  while (start > 0 && (cleaned[start - 1] === " " || cleaned[start - 1] === "\t")) start--;
  if (start === 0 || cleaned[start - 1] === "\n") start = at;
  return cleaned.slice(0, start);
}

/**
 * On a live fenced-code line, holds back only a tag still being typed: complete ones stay literal,
 * as `propose_changes` leaves code untouched.
 */
export function holdTrailingPartialCitation(text: string): string {
  const at = halfTypedCitationAt(text);
  return at < 0 ? text : text.slice(0, at);
}
