import type { messages as english } from "../../en/agents/sentence";

export const messages = {
  "agents.sentence.codex": "ChatGPT 应用或 Codex",
  "agents.sentence.other": "你的智能体",
} satisfies Record<keyof typeof english, string>;
