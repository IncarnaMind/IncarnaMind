import type { messages as english } from "../../en/error/askedChanges";

export const messages = {
  "error.askedChanges.answer": "无法确定这些修改属于哪个回答。请重试。",
  "error.askedChanges.input": "无法读取助手修改的请求。请重试。",
} satisfies Record<keyof typeof english, string>;
