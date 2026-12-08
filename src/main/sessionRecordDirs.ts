/** Per-client session record folder names stored beside conversation folders (#3959, #4049). */
export const CODEX_THREADS = ".codex-threads";
export const OPENCODE_SESSIONS = ".opencode-sessions";
export const QWEN_SESSIONS = ".qwen-sessions";
export const KIMI_SESSIONS = ".kimi-sessions";
export const ANTIGRAVITY_SESSIONS = ".antigravity-sessions";
export const GEMINI_SESSIONS = ".gemini-sessions";
export const GOOSE_SESSIONS = ".goose-sessions";
export const COPILOT_CLI_SESSIONS = ".copilot-cli-sessions";
export const CUSTOM_ACP_SESSIONS = ".custom-acp-sessions";

export const SESSION_RECORD_DIRS = [
  CODEX_THREADS,
  OPENCODE_SESSIONS,
  QWEN_SESSIONS,
  KIMI_SESSIONS,
  ANTIGRAVITY_SESSIONS,
  GEMINI_SESSIONS,
  GOOSE_SESSIONS,
  COPILOT_CLI_SESSIONS,
  CUSTOM_ACP_SESSIONS,
] as const;
