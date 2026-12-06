import type { messages as english } from "../../en/error/mindCheck";

export const messages = {
  "error.mindCheck.request": "无法读取这个核对笔记的请求。",
} satisfies Record<keyof typeof english, string>;
