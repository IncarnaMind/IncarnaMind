/** Keeps raw Citation tags out of a streamed Note draft until the change lands (#4046, #4153, #4383). */

import {
  type InlineScanOptions,
  isIncompleteCitationPrefix,
  rewriteInlineQuoteTags,
  trimIncompleteCitationTail,
} from "../../../core/agents/inlineCitations";

const COMPLETE_CITE = /[ \t]*(?:(`{1,2})[ \t]?\[cite:[a-z0-9]{1,32}\][ \t]?\1|\[cite:[^\]]*\])/g;
const MAX_PENDING_CITE = 300;
const DRAFT_WRAP_OPTIONS: InlineScanOptions = {
  isGivenCodeSpanHandle: () => true,
  isGivenCodeSpanPassage: () => true,
};

// The write's own scanner, so the draft reads as the change will land: handles (bare or wrapped in
// inline code spans), passage quote tags, and unclosed `[cite:` tags are dropped while literal code
// stays intact.
function stripAsTheWriteWill(text: string): string {
  if (!text.includes("[:") && !text.includes("[cite:")) return text;
  const stripped = rewriteInlineQuoteTags(
    [text],
    (tag) =>
      tag.raw.startsWith("[:") || tag.kind === "malformed" || tag.kind === "passage"
        ? null
        : tag.raw,
    DRAFT_WRAP_OPTIONS,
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
 * Strips `[cite:…]` tokens and `[:P.Sxx]` handles (including inline-code-wrapped ones) from draft
 * text; when `open` is true, also trims one still being typed at the end without leaving a lone
 * backtick behind.
 */
export function stripStreamedCitations(text: string, open: boolean): string {
  const withoutOpenTail = open ? trimIncompleteCitationTail(text) : text;
  const stripped = stripAsTheWriteWill(withoutOpenTail);
  const cleaned = stripped.replace(COMPLETE_CITE, "");
  if (!open) return cleaned;
  const at = halfTypedCitationAt(cleaned);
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
