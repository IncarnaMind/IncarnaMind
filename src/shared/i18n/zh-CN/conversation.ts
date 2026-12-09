import type { messages as english } from "../en/conversation";

export const messages = {
  "conversation.untitled": "新对话",
  "conversation.readOnly": "较早的对话 · 只读",
  "conversation.close": "关闭",
  "conversation.readOnly.empty": "这个对话里还没有消息。",
  "conversation.readOnly.noAnswer": "这条回答未能完成。",
} satisfies Record<keyof typeof english, string>;
