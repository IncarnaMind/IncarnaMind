import type { messages as english } from "../en/document";

export const messages = {
  "document.openMind": "打开对应的笔记",
  "document.peek": "预览",
  "document.tags": "标签…",
} satisfies Record<keyof typeof english, string>;
