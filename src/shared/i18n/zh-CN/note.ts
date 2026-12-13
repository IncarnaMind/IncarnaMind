import type { messages as english } from "../en/note";

export const messages = {
  "note.chat": "这篇笔记的对话",
} satisfies Record<keyof typeof english, string>;
