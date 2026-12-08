import type { AgentClientId } from "./api";

export const AI_PROGRAMS = [
  "claude-desktop",
  "claude-code",
  "codex",
  "cursor",
  "vscode",
  "opencode",
  "openclaw",
  "antigravity",
  "gemini-cli",
  "devin",
  "cline",
  "kilo-code",
  "zed",
  "trae",
  "qoder",
  "codebuddy",
  "qwen-code",
  "kimi-code",
  "goose",
  "copilot-cli",
  "workbuddy",
  "minimax-code",
  "custom-acp",
  "other",
] as const satisfies readonly AgentClientId[];

export type AiProgram = (typeof AI_PROGRAMS)[number];

export const CHECK_PROGRAMS = [...AI_PROGRAMS, "in-app"] as const;
export type CheckProgram = (typeof CHECK_PROGRAMS)[number];
