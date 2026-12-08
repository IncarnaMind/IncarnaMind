/** Per-client launch environment keys, ACP mode configs, and local session record stores (#4049). */
import type { OwnAiClient } from "../core/adapters";
import { ANTIGRAVITY_ACP_PROGRAM } from "./antigravityAcp";
import {
  ANTIGRAVITY_SESSIONS,
  COPILOT_CLI_SESSIONS,
  CUSTOM_ACP_SESSIONS,
  GEMINI_SESSIONS,
  GOOSE_SESSIONS,
  KIMI_SESSIONS,
  QWEN_SESSIONS,
} from "./conversationsFolder";
import { COPILOT_CLI_ACP_PROGRAM } from "./copilotAcp";
import { GEMINI_ACP_PROGRAM } from "./geminiAcp";
import { GOOSE_ACP_PROGRAM } from "./gooseAcp";
import { KIMI_ACP_PROGRAM } from "./kimiAcp";
import { OPENCODE_ACP_PROGRAM } from "./opencodeAcp";
import { QWEN_ACP_PROGRAM } from "./qwenAcp";

export const OWN_AI_CLIENT_ENV_KEYS: Record<OwnAiClient, readonly string[]> = {
  "claude-code": ["CLAUDE_CONFIG_DIR"],
  codex: ["CODEX_HOME", "OPENAI_BASE_URL"],
  opencode: ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT"],
  "qwen-code": ["QWEN_HOME", "QWEN_CONFIG_DIR"],
  "kimi-code": ["KIMI_CODE_HOME"],
  antigravity: [],
  "gemini-cli": ["GEMINI_CLI_HOME", "GEMINI_CLI_SYSTEM_SETTINGS_PATH", "GEMINI_RESTRICTED_MODE"],
  goose: ["GOOSE_PROVIDER", "GOOSE_MODEL", "GOOSE_MODE"],
  "copilot-cli": ["COPILOT_HOME"],
  "custom-acp": [],
};

export const OWN_AI_ACP_MODES: Partial<
  Record<OwnAiClient, typeof OPENCODE_ACP_PROGRAM.permissionModes>
> = {
  opencode: OPENCODE_ACP_PROGRAM.permissionModes,
  "qwen-code": QWEN_ACP_PROGRAM.permissionModes,
  "kimi-code": KIMI_ACP_PROGRAM.permissionModes,
  antigravity: ANTIGRAVITY_ACP_PROGRAM.permissionModes,
  "gemini-cli": GEMINI_ACP_PROGRAM.permissionModes,
  goose: GOOSE_ACP_PROGRAM.permissionModes,
  "copilot-cli": COPILOT_CLI_ACP_PROGRAM.permissionModes,
};

export const LOCAL_ACP_RECORD_STORES = [
  [QWEN_SESSIONS, "Qwen Code"],
  [KIMI_SESSIONS, "Kimi Code"],
  [ANTIGRAVITY_SESSIONS, "Antigravity"],
  [GEMINI_SESSIONS, "Gemini CLI"],
  [GOOSE_SESSIONS, "Goose"],
  [COPILOT_CLI_SESSIONS, "GitHub Copilot CLI"],
  [CUSTOM_ACP_SESSIONS, "Custom ACP"],
] as const;
