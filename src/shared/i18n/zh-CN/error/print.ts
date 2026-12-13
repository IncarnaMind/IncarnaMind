import type { messages as english } from "../../en/error/print";

export const messages = {
  "error.print.failed": "无法打印这篇笔记。",
  "error.print.noPrinter": "这个版本的 IncarnaMind 无法打印。",
} satisfies Record<keyof typeof english, string>;
