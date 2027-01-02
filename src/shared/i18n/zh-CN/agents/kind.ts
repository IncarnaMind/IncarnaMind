import type { messages as english } from "../../en/agents/kind";

export const messages = {
  "agents.kind.chat": "桌面聊天应用",
  "agents.kind.code": "编程工具",
  "agents.kind.codex": "桌面应用和 Codex",
  "agents.kind.other": "列表里没有的 AI 应用：把设置复制进去",
} satisfies Record<keyof typeof english, string>;
