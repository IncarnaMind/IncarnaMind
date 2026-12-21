import type { messages as english } from "../en/plans";

export const messages = {
  "plans.chatgpt.title": "ChatGPT Plus 或 Pro",
  "plans.claude.title": "Claude Pro、Max 或 Team",
  "plans.copilot.line": "模型请求会计入订阅的用量限额。",
  "plans.copilot.title": "GitHub Copilot Pro、Pro+、Business 或 Enterprise",
} satisfies Record<keyof typeof english, string>;
