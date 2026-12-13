import type { messages as english } from "../../en/error/load";

export const messages = {
  "error.load": "IncarnaMind 无法加载你的数据：{message}",
} satisfies Record<keyof typeof english, string>;
