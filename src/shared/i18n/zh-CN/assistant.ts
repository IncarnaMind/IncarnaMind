import type { messages as english } from "../en/assistant";

export const messages = {
  "assistant.clear": "清空此对话",
  "assistant.cleared": "已清空“{title}”",
  "assistant.log": "对话“{title}”",
  "assistant.question.quote": "针对：",
  "assistant.question.quoteGone": "（已删除）",
  "assistant.searchesAll": "搜索全部文档",
  "assistant.youAsked": "你的问题：",
} satisfies Record<keyof typeof english, string>;
