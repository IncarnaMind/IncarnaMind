import type { messages as english } from "../en/gettingStarted";

export const messages = {
  "gettingStarted.done": "已完成：",
  "gettingStarted.step.documents": "添加你的文档",
} satisfies Record<keyof typeof english, string>;
