import type { messages as english } from "../../en/error/conversation";

export const messages = {
  "error.conversation.notFound": "这个对话不存在或已删除。",
} satisfies Record<keyof typeof english, string>;
