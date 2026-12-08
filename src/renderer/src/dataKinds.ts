import type { DataKind } from "../../core/api";
import type { MessageKey } from "../../shared/i18n";

/** Where a flow sends more under a kind than its usual words say. */
const FLOW_WORDS: Readonly<Record<string, Partial<Record<DataKind, MessageKey>>>> = {
  // During a recorded meeting a Question also goes with the newest of its transcript, whatever
  // it asks, and the text of the window the User chose to read (#144, ADR-0031).
  chat: { passages: "consent.data.chat.passages" },
};

/** Where an agent's own words for what a Note's conversation sends differ from Claude Code's (#3653). */
const CLIENT_WORDS: Readonly<Record<string, Partial<Record<DataKind, MessageKey>>>> = {
  codex: {
    "note-requests": "consent.data.note-requests.codex",
    "own-ai-context": "consent.data.own-ai-context.codex",
  },
  opencode: {
    "note-requests": "consent.data.note-requests.opencode",
    "own-ai-context": "consent.data.own-ai-context.opencode",
  },
  "qwen-code": {
    "note-requests": "consent.data.note-requests.qwen-code",
    "own-ai-context": "consent.data.own-ai-context.qwen-code",
  },
  "kimi-code": {
    "note-requests": "consent.data.note-requests.kimi-code",
    "own-ai-context": "consent.data.own-ai-context.kimi-code",
  },
  antigravity: {
    "note-requests": "consent.data.note-requests.antigravity",
    "own-ai-context": "consent.data.own-ai-context.antigravity",
  },
  "gemini-cli": {
    "note-requests": "consent.data.note-requests.gemini-cli",
    "own-ai-context": "consent.data.own-ai-context.gemini-cli",
  },
  goose: {
    "note-requests": "consent.data.note-requests.goose",
    "own-ai-context": "consent.data.own-ai-context.goose",
  },
  "copilot-cli": {
    "note-requests": "consent.data.note-requests.copilot-cli",
    "own-ai-context": "consent.data.own-ai-context.copilot-cli",
  },
  "custom-acp": {
    "note-requests": "consent.data.note-requests.custom-acp",
    "own-ai-context": "consent.data.own-ai-context.custom-acp",
  },
};

/**
 * The words for what a flow sends of a kind, in Settings › Privacy and the consent dialog;
 * `client`: the agent a connected agent's service starts.
 */
export const dataKindKey = (flowId: string | null, kind: DataKind, client?: string): MessageKey =>
  (client === undefined ? undefined : CLIENT_WORDS[client]?.[kind]) ??
  (flowId === null ? undefined : FLOW_WORDS[flowId]?.[kind]) ??
  `consent.data.${kind}`;
