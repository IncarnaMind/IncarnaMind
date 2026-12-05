import type { messages as english } from "../../en/agents/citation";

export const messages = {
  "agents.citation.outsideReach": "来自此智能体共享范围以外的文档",
} satisfies Record<keyof typeof english, string>;
