import type { messages as english } from "../../en/error/verify";

export const messages = {
  "error.verify.notVerifying": "这篇笔记没有在核对文档。",
} satisfies Record<keyof typeof english, string>;
