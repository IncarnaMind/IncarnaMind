import type { messages as english } from "../../en/agents/folders";

export const messages = {
  "agents.folders.sharedWith": "已随“{folder}”共享",
} satisfies Record<keyof typeof english, string>;
