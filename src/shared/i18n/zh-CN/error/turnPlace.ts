import type { messages as english } from "../../en/error/turnPlace";

export const messages = {
  "error.turnPlace": "需要知道这是在哪篇笔记或哪个对话中。",
} satisfies Record<keyof typeof english, string>;
