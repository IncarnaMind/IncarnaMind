import type { messages as english } from "../../en/error/chatgpt";

export const messages = {
  "error.chatgpt.notPlanModel": "你的 ChatGPT 订阅里没有这个模型。",
} satisfies Record<keyof typeof english, string>;
