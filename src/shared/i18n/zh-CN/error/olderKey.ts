import type { messages as english } from "../../en/error/olderKey";

export const messages = {
  "error.olderKey.job": "只有文档搜索和“最相关的排在前面”有自己的密钥。",
} satisfies Record<keyof typeof english, string>;
