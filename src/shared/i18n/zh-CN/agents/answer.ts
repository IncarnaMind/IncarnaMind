import type { messages as english } from "../../en/agents/answer";

export const messages = {
  "agents.answer.notFound": "[未找到引文]",
} satisfies Record<keyof typeof english, string>;
