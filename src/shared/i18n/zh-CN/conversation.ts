import type { messages as english } from "../en/conversation";

export const messages = {
  "conversation.untitled": "新对话",
} satisfies Record<keyof typeof english, string>;
