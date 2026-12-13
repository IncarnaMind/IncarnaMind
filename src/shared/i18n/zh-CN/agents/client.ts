import type { messages as english } from "../../en/agents/client";

export const messages = {
  "agents.client.codex": "ChatGPT",
  "agents.client.other": "其他智能体",
} satisfies Record<keyof typeof english, string>;
