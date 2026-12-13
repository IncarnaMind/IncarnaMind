import type { messages as english } from "../../en/error/answer";

export const messages = {
  "error.answer.notInConversation": "这个回答不在此对话中。",
  "error.answer.questionGone": "这个回答对应的问题已删除。",
} satisfies Record<keyof typeof english, string>;
