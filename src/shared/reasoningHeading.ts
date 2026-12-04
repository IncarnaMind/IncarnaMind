/**
 * Extracts and guards a single-line heading from a model's reasoning summary for the live
 * working line, so Codex's section headings replace bare "Thinking" without leaking raw internal
 * details (Tool names, ids, paragraph markers, version hashes or file paths; #3918).
 */

const MAX_HEADING_CHARS = 120;

const CONTROL_OR_BIDI = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

const INTERNAL_LEAK = new RegExp(
  [
    "¶\\d+",
    "\\b(?:mindId|folderId|passageId|documentId|toolCallId|pairingId|conversationId|threadId)\\b",
    "\\b(?:read_mind|list_minds|propose_changes|create_mind|read_passages|check_mind|check_mind_yourself|report_check|check_citations|read_request|save_as_word|hand_over_file|list_sorting|propose_sorting|publish_canvas|update_canvas|read_canvas|read_deck|propose_deck_changes|run_analysis|show_citation|ToolSearch)\\b",
    "\\bmcp__",
    "\\bincarnamind[_-]note\\b",
    "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    "\\bversion\\s+[a-z0-9]{6,}\\b",
    "\\[cite:",
    "(?:^|\\s)(?:~/|/(?:Users|home|tmp|var|private|etc|opt|Applications)/|[A-Za-z]:\\\\)",
  ].join("|"),
  "i",
);

/**
 * Returns a clean single-line heading suitable for the live working line, or `""` when empty or
 * containing internal tool/id/path references.
 */
export function sanitizeReasoningHeading(summary: string | null | undefined): string {
  if (!summary) return "";
  const cleaned = summary.replace(CONTROL_OR_BIDI, " ").replace(/\s+/gu, " ").trim();
  if (cleaned === "" || INTERNAL_LEAK.test(cleaned)) return "";
  if (cleaned.length <= MAX_HEADING_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_HEADING_CHARS - 1).trimEnd()}…`;
}

/**
 * Extracts the latest completed Markdown bold heading (`**Heading**`) from a Codex reasoning
 * summary stream, or `null` until a clean heading is present.
 */
export function extractReasoningHeading(summary: string): string | null {
  let latest: string | null = null;
  for (const line of summary.split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = /^\*\*([^*\n]+)\*\*(?:\s|$)/.exec(trimmed);
    if (!match?.[1]) continue;
    const clean = sanitizeReasoningHeading(match[1]);
    if (clean !== "") latest = clean;
  }
  return latest;
}
