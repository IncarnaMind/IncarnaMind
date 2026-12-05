/**
 * Extracts and guards a single-line heading from a model's reasoning summary for the live
 * working line, so Codex's section headings replace bare "Thinking" without leaking raw internal
 * details (Tool or server names, ids, Citation handles, paragraph markers, version hashes, or file
 * paths; #3918).
 */

import { REGISTERED_SERVER_NAMES } from "../core/agents/clientDefinitions";
import { SHORT_CITE_BIGRAM_SET } from "../core/agents/shortCiteHandles";
import { AGENT_TOOLS } from "../core/api";
import { RESERVED_TOOL_NAMES } from "../core/tools/index";

const MAX_HEADING_CHARS = 120;

const CONTROL_OR_BIDI = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ALL_TOOL_NAMES = [
  ...new Set([
    ...AGENT_TOOLS,
    ...RESERVED_TOOL_NAMES,
    "ToolSearch",
    "exec_command",
    "shell_command",
    "apply_patch",
    "write_stdin",
    "view_image",
    "multi_tool_use",
  ]),
];

const EXPLICIT_TOOL_IDENTIFIERS = ALL_TOOL_NAMES.filter((name) => /[_-]|[A-Z]/.test(name));
const PLAIN_WORD_TOOLS = ALL_TOOL_NAMES.filter((name) => !/[_-]|[A-Z]/.test(name));
const EXPLICIT_SERVER_NAMES = REGISTERED_SERVER_NAMES.filter((name) => /[_-]/.test(name));
const PLAIN_SERVER_NAMES = REGISTERED_SERVER_NAMES.filter((name) => !/[_-]/.test(name));

const plainToolsAlt = PLAIN_WORD_TOOLS.map(escapeRegExp).join("|");
const plainServersAlt = PLAIN_SERVER_NAMES.map(escapeRegExp).join("|");

const INTERNAL_LEAK = new RegExp(
  [
    "¶\\d+",
    "\\b(?:mindId|folderId|passageId|documentId|toolCallId|pairingId|conversationId|threadId|turnId|itemId|requestId|blockId|callId|sessionId|canvasId)\\b",
    `\\b(?:${[...EXPLICIT_TOOL_IDENTIFIERS, ...EXPLICIT_SERVER_NAMES].map(escapeRegExp).join("|")})\\b`,
    ...(plainToolsAlt !== ""
      ? [
          `\`(?:${plainToolsAlt})\``,
          `\\b(?:${plainToolsAlt})\\s*\\(`,
          `(?:[./\\\\]|::)(?:${plainToolsAlt})\\b`,
          `\\b(?:call|calling|called|invoke|invoking|run|running|use|using|execute|executing)\\s+(?:the\\s+)?(?:${plainToolsAlt})\\b`,
          `\\b(?:${plainToolsAlt})\\s+tool\\b`,
        ]
      : []),
    ...(plainServersAlt !== ""
      ? [
          `\`(?:${plainServersAlt})\``,
          `\\b(?:${plainServersAlt})\\s+(?:mcp|server)\\b`,
          `\\b(?:mcp|server)\\s+(?:${plainServersAlt})\\b`,
          `\\b(?:${plainServersAlt})(?:[./\\\\]|::)`,
        ]
      : []),
    "\\bmcp__",
    "\\[cite:",
    "\\[:",
    "\\bcite:",
    "\\b[A-Za-z][A-Za-z0-9_-]{0,12}=[A-Za-z0-9_.:-]+",
    "\\b[SPC][:#]\\d+\\b",
    "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    "\\bversion\\s+[a-z0-9]{6,}\\b",
    "\\b(?:doc|mind|folder|group|psg|passage|conv|turn|msg|call|req|pair|plan|cite|blk|block|tab|chk|run|rs|item)[_-][a-z0-9_-]{2,}\\b",
    "\\b(?=[a-z0-9]*\\d)(?=[a-z0-9]*[a-z])[a-z0-9]{8,}\\b",
    "(?:^|[\\s\"'(\\[{`])~?/[^\\s]",
    "[\\p{L}\\p{N}_.-]+/[\\p{L}\\p{N}_.-]+",
    "\\\\[^\\s]|[^\\s]\\\\",
    "\\b[A-Za-z]:(?:[\\\\/\\S]|$)",
    "[\\p{L}\\p{N}_-]+(?:\\.[\\p{L}\\p{N}_-]+)*\\.[A-Za-z][A-Za-z0-9]{1,5}(?![\\p{L}\\p{N}_])",
  ].join("|"),
  "iu",
);

const LOWERCASE_SERVER_NAME =
  plainServersAlt !== "" ? new RegExp(`\\b(?:${plainServersAlt})\\b`) : null;

const SENTENCE_HANDLE = /\b[a-z2-9]{5,6}\.[1-9]\d{0,4}\b/;
const SHORT_HANDLE_CANDIDATE = /\b[1-9]\d*\.[1-9]\d*([a-z]{2})\b/g;

function hasShortCiteHandle(text: string): boolean {
  for (const match of text.matchAll(SHORT_HANDLE_CANDIDATE)) {
    if (match[1] !== undefined && SHORT_CITE_BIGRAM_SET.has(match[1])) return true;
  }
  return false;
}

/**
 * Returns a clean single-line heading suitable for the live working line, or `""` when empty or
 * containing internal tool/server/id/handle/path references.
 */
export function sanitizeReasoningHeading(summary: string | null | undefined): string {
  if (!summary) return "";
  const cleaned = summary.replace(CONTROL_OR_BIDI, " ").replace(/\s+/gu, " ").trim();
  if (
    cleaned === "" ||
    INTERNAL_LEAK.test(cleaned) ||
    (LOWERCASE_SERVER_NAME?.test(cleaned) ?? false) ||
    SENTENCE_HANDLE.test(cleaned) ||
    hasShortCiteHandle(cleaned)
  ) {
    return "";
  }
  const chars = Array.from(cleaned);
  if (chars.length <= MAX_HEADING_CHARS) return cleaned;
  return `${chars
    .slice(0, MAX_HEADING_CHARS - 1)
    .join("")
    .trimEnd()}…`;
}

/**
 * Extracts the latest completed Markdown bold heading (`**Heading**`) from a Codex reasoning
 * summary stream: returns `null` when no completed heading has appeared yet, the sanitized heading
 * when clean, or `""` when the newest completed heading was rejected (so the live line resets to
 * neutral "Thinking" rather than keeping an older heading).
 */
export function extractReasoningHeading(summary: string): string | null {
  let latestRaw: string | null = null;
  for (const line of summary.split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = /^\*\*([^*\n]+)\*\*(?:\s|$)/.exec(trimmed);
    if (!match?.[1]) continue;
    latestRaw = match[1];
  }
  if (latestRaw === null) return null;
  return sanitizeReasoningHeading(latestRaw);
}
